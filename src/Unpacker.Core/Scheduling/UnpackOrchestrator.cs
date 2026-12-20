using System.Diagnostics;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Audio;
using UnityBundleUnpacker.Core.Browsing;
using UnityBundleUnpacker.Core.Indexing;
using UnityBundleUnpacker.Core.Models;
using UnityBundleUnpacker.Core.RuntimeEnv;
using UnityBundleUnpacker.Core.Video;
using UnityBundleUnpacker.Core.WorkerBridge;

namespace UnityBundleUnpacker.Core.Scheduling;

/// <summary>
/// High-level end-to-end unpack orchestrator:
///   1. Environment validation
///   2. Optional local staging for ZIP / slow network drives
///   3. Fast C# CAB indexing + chained dependency graph (or reuse pre-scan)
///   4. Dependency-aware persistent Python UnityPy worker pool execution
///   5. C# Wwise (.bnk/.pck/.wem) HIRC + vgmstream audio decoding
///   6. Structured manifest generation
/// </summary>
public sealed class UnpackOrchestrator : IUnpackOrchestrator
{
    private readonly IPythonEnvironmentService _envManager;
    private readonly IBundleIndexingService _indexer;
    private readonly IWwiseAudioService _audioService;
    private readonly IUsmVideoService _videoService;
    private readonly ILogger<UnpackOrchestrator> _logger;

    public UnpackOrchestrator(
        IPythonEnvironmentService envManager,
        IBundleIndexingService? indexer = null,
        IWwiseAudioService? audioService = null,
        IUsmVideoService? videoService = null,
        ILogger<UnpackOrchestrator>? logger = null)
    {
        _envManager = envManager;
        _indexer = indexer ?? new BundleIndexingService();
        _audioService = audioService ?? new WwiseAudioService();
        _videoService = videoService ?? new UsmVideoService();
        _logger = logger ?? NullLogger<UnpackOrchestrator>.Instance;
    }

    public async Task<UnpackSummary> RunAsync(
        UnpackOptions options,
        ScanResult? precomputedScan = null,
        Action<UnpackProgressEvent>? onProgress = null,
        CancellationToken ct = default,
        Action<UnpackLogEvent>? onLog = null)
    {
        var sw = Stopwatch.StartNew();
        string? stagingDir = null;
        try
        {
            ct.ThrowIfCancellationRequested();

            var env = await _envManager.InspectAsync(
                options.CustomPythonPath,
                options.UseSystemPythonDirectly,
                ct,
                options.CustomFfmpegPath).ConfigureAwait(false);
            Directory.CreateDirectory(options.OutputDir);

            onLog?.Invoke(new("info", "Env",
                $"运行环境: Python={env.ActivePythonPath ?? "(未配置)"} | UnityPy={env.UnityPyVersion ?? "-"} | vgmstream={(env.VgmstreamReady ? "OK" : "未就绪")} | FFmpeg={(env.FfmpegReady ? (env.FfmpegVersion ?? "OK") : "未就绪")}"));

            string effectiveInput = options.InputPath;
            ScanResult scan;

            // Handle ZIP or slow network drive local staging seamlessly
            string stageBase = !string.IsNullOrWhiteSpace(options.CacheDir) ? options.CacheDir : Path.GetTempPath();
            bool isZip = File.Exists(options.InputPath) && options.InputPath.EndsWith(".zip", StringComparison.OrdinalIgnoreCase);
            var (isNet, _) = Discovery.BundleScanner.CheckSlowDrive(options.InputPath);

            if (isZip)
            {
                stagingDir = Path.Combine(stageBase, $"ubu_stage_{Guid.NewGuid():N}");
                Directory.CreateDirectory(stagingDir);
                await ExtractZipLocallyAsync(options.InputPath, stagingDir, isNet, onProgress, sw, ct).ConfigureAwait(false);
                effectiveInput = stagingDir;
                scan = _indexer.ScanAndIndex(effectiveInput, onProgress, ct);
            }
            else if (isNet && options.StageLocallyIfNetworkDrive)
            {
                stagingDir = Path.Combine(stageBase, $"ubu_stage_{Guid.NewGuid():N}");
                Directory.CreateDirectory(stagingDir);
                if (File.Exists(options.InputPath))
                {
                    effectiveInput = await CopySingleFileLocallyAsync(options.InputPath, stagingDir, onProgress, sw, ct).ConfigureAwait(false);
                }
                else
                {
                    await CopyDirectoryLocallyAsync(options.InputPath, stagingDir, onProgress, sw, ct).ConfigureAwait(false);
                    effectiveInput = stagingDir;
                }
                scan = _indexer.ScanAndIndex(effectiveInput, onProgress, ct);
            }
            else
            {
                scan = precomputedScan is not null && precomputedScan.InputPath.Equals(Path.GetFullPath(options.InputPath), StringComparison.OrdinalIgnoreCase) && !precomputedScan.IsZipInput
                    ? precomputedScan
                    : _indexer.ScanAndIndex(effectiveInput, onProgress, ct);
            }
            _logger.LogInformation("Indexed {Count} bundles ({Chained} chained) from {Input}", scan.TotalBundles, scan.ChainedBundleCount, options.InputPath);
            onLog?.Invoke(new("info", "Index",
                $"索引就绪: {scan.TotalBundles} 个 Bundle ({scan.TotalBundleBytes / (1024.0 * 1024.0):F1} MB), 链式依赖={scan.ChainedBundleCount}, 缺失外部CAB={scan.MissingExternalCabCount}, 混淆头={scan.ObfuscatedBundleCount}, 散装音频={scan.LooseAudioCount}, 散装USM={scan.LooseVideoCount}"));

            // Auto-resolve sibling chained dependencies when unpacking a single bundle with missing external CABs
            var bundleById = scan.Bundles.ToDictionary(b => b.Id, b => b, StringComparer.Ordinal);
            IEnumerable<BundleFileEntry> targetBundles = scan.Bundles;

            if (!isZip &&
                options.AutoResolveSingleBundleDeps &&
                options.OnlyBundleIds is null &&
                File.Exists(options.InputPath) &&
                scan.Bundles.Count == 1 &&
                scan.Bundles[0].MissingCabRefs.Count > 0)
            {
                string singleFull = Path.GetFullPath(options.InputPath);
                string? searchRoot = ResolveDependencySearchRoot(singleFull);
                if (!string.IsNullOrWhiteSpace(searchRoot) && Directory.Exists(searchRoot))
                {
                    var origMissing = scan.Bundles[0].MissingCabRefs;
                    onLog?.Invoke(new("warn", "Deps",
                        $"单包 {scan.Bundles[0].FileName} 缺失 {origMissing.Count} 个外部 CAB 依赖 ({string.Join(", ", origMissing.Take(4))})，正在扫描目录 {searchRoot} 自动补全链式依赖（仅导出当前目标包）..."));

                    var siblingScan = _indexer.ScanAndIndex(searchRoot, onProgress, ct);
                    var matchedTarget = siblingScan.Bundles.FirstOrDefault(b =>
                        b.SourcePath.Equals(singleFull, StringComparison.OrdinalIgnoreCase));

                    if (matchedTarget is not null)
                    {
                        scan = siblingScan;
                        bundleById = siblingScan.Bundles.ToDictionary(b => b.Id, b => b, StringComparer.Ordinal);
                        targetBundles = [matchedTarget];
                        onLog?.Invoke(new(
                            matchedTarget.MissingCabRefs.Count == 0 ? "ok" : "warn",
                            "Deps",
                            $"链式依赖补全完成: 共关联 {matchedTarget.TransitiveDependencyIds.Count} 个依赖包，剩余缺失外部 CAB={matchedTarget.MissingCabRefs.Count}"));
                    }
                    else
                    {
                        onLog?.Invoke(new("warn", "Deps", "未在所在目录索引中定位到目标单包，已回退为原始单包模式。"));
                    }
                }
            }

            // Copy discovered catalog files into output for reference
            foreach (string catPath in scan.CatalogPaths)
            {
                if (File.Exists(catPath))
                {
                    string dst = Path.Combine(options.OutputDir, Path.GetFileName(catPath));
                    if (!File.Exists(dst)) File.Copy(catPath, dst, overwrite: false);
                }
            }

            if (options.OnlyBundleIds is { Count: > 0 })
            {
                var filterSet = new HashSet<string>(options.OnlyBundleIds, StringComparer.Ordinal);
                targetBundles = targetBundles.Where(b => filterSet.Contains(b.Id));
            }

            // Schedule largest bundles first, clustering bundles that share heavy chained dependencies
            var orderedBundles = targetBundles
                .OrderByDescending(b => b.TransitiveDependencyIds.Count > 0 ? 1 : 0)
                .ThenBy(b => b.TransitiveDependencyIds.Count > 0 ? string.Join(",", b.TransitiveDependencyIds) : "")
                .ThenByDescending(b => b.FileSize)
                .ToList();

            var targetMissingCabSummary = new List<string>();
            int targetMissingCabCount = 0;
            foreach (var tb in orderedBundles)
            {
                if (tb.MissingCabRefs.Count > 0)
                {
                    targetMissingCabCount += tb.MissingCabRefs.Count;
                    if (targetMissingCabSummary.Count < 10)
                    {
                        targetMissingCabSummary.Add($"{tb.RelativePath} 缺失 {tb.MissingCabRefs.Count} 个外部 CAB ({string.Join(", ", tb.MissingCabRefs.Take(3))})");
                    }
                }
            }
            if (targetMissingCabCount > 0)
            {
                onLog?.Invoke(new("warn", "Deps",
                    $"检测到待解包目标仍缺失 {targetMissingCabCount} 个外部 CAB 链式依赖，跨包引用的贴图/精灵可能无法完整导出：{string.Join("；", targetMissingCabSummary.Take(3))}"));
            }

            var jobs = new List<WorkerJobRequest>(orderedBundles.Count);
            int chainedResolved = 0;
            var jobSizeById = new Dictionary<int, long>(orderedBundles.Count);
            var jobBundleById = new Dictionary<int, BundleFileEntry>(orderedBundles.Count);
            long totalBundleBytes = 0;
            for (int i = 0; i < orderedBundles.Count; i++)
            {
                var b = orderedBundles[i];
                int jobId = i + 1;
                jobSizeById[jobId] = b.FileSize;
                jobBundleById[jobId] = b;
                totalBundleBytes += b.FileSize;
                var depSpecs = new List<WorkerDepSpec>();
                foreach (string depId in b.TransitiveDependencyIds)
                {
                    if (bundleById.TryGetValue(depId, out var depBundle))
                    {
                        depSpecs.Add(new WorkerDepSpec(depBundle.SourcePath, depBundle.HeaderOffset));
                    }
                }
                if (depSpecs.Count > 0) chainedResolved++;

                jobs.Add(new WorkerJobRequest(
                    Type: "unpack",
                    JobId: i + 1,
                    BundlePath: b.SourcePath,
                    BundleName: b.FileName,
                    RelativePath: b.RelativePath,
                    HeaderOffset: b.HeaderOffset,
                    Deps: depSpecs,
                    CatalogEntries: b.CatalogEntries,
                    OutRoot: options.OutputDir,
                    ExportTypes: options.ExportTypes,
                    PngCompress: options.PngCompressionLevel,
                    KeepStrippedBundles: options.KeepStrippedBundles,
                    DecryptPlugin: options.DecryptPluginPath
                ));
            }

            if (jobs.Count > 0 && (!env.ReadyToUnpack || env.ActivePythonPath is null || env.WorkerScriptPath is null))
            {
                throw new InvalidOperationException(env.StatusMessage);
            }

            // Write decoded catalog_index.json
            var catalogIndex = scan.Bundles
                .Where(b => b.CatalogEntries.Count > 0)
                .ToDictionary(b => b.RelativePath, b => b.CatalogEntries);
            if (catalogIndex.Count > 0)
            {
                await File.WriteAllTextAsync(
                    Path.Combine(options.OutputDir, "catalog_index.json"),
                    JsonSerializer.Serialize(catalogIndex, new JsonSerializerOptions { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase }),
                    Encoding.UTF8,
                    ct).ConfigureAwait(false);
            }

            // Run persistent Python UnityPy worker pool
            int completedBundles = 0;
            int runningExported = 0;
            int runningErrors = 0;
            long processedBundleBytes = 0;
            var allExported = new Dictionary<string, int>(StringComparer.Ordinal);
            var allSkipped = new Dictionary<string, int>(StringComparer.Ordinal);
            var allObjectTypes = new Dictionary<string, int>(StringComparer.Ordinal);
            var extractedBanks = new List<string>();
            var extractedUsms = new List<string>();
            var allErrors = new List<UnpackError>();
            int failedBundles = 0;
            var partialResults = new System.Collections.Concurrent.ConcurrentBag<WorkerJobResult>();
            bool wasCancelled = false;

            List<WorkerJobResult> workerResults = [];
            if (jobs.Count > 0)
            {
                int workerCount = Math.Min(options.MaxWorkers, jobs.Count);
                onLog?.Invoke(new("info", "Unpack",
                    $"启动 {workerCount} 个 Python Worker | 导出类型=[{string.Join(", ", options.ExportTypes)}] | 待处理={jobs.Count} 包 ({totalBundleBytes / (1024.0 * 1024.0):F1} MB) | 链式依赖={chainedResolved} | Wwise转码={(options.DecodeWwiseAudio ? "开" : "关")} | USM转码={(options.DecodeUsmVideo ? $"开({options.UsmOutputFormat})" : "关")}"));
                onProgress?.Invoke(new UnpackProgressEvent(
                    Phase: "unpack",
                    Completed: 0,
                    Total: jobs.Count,
                    ExportedFiles: 0,
                    ErrorCount: 0,
                    ElapsedSeconds: sw.Elapsed.TotalSeconds,
                    CurrentItem: jobs[0].RelativePath,
                    Message: $"正在启动 {workerCount} 个 Python Worker 进程...",
                    ProcessedBytes: 0,
                    TotalBytes: totalBundleBytes,
                    ActiveWorkers: workerCount,
                    ActiveItems: jobs.Take(workerCount).Select((j, idx) => $"[W{idx + 1}] {j.RelativePath}").ToList(),
                    Detail: $"共 {jobs.Count} 个 Bundle，总计 {totalBundleBytes / (1024.0 * 1024.0):F1} MB"
                ));

                long lastHeartbeatTick = Environment.TickCount64;
                var inFlightExported = new int[jobs.Count + 1];
                try
                {
                    await using var pool = new PythonWorkerPool(env.ActivePythonPath!, env.WorkerScriptPath!, options.MaxWorkers);
                    workerResults = await pool.RunAllAsync(
                        jobs,
                        res =>
                        {
                            partialResults.Add(res);
                            int done = Interlocked.Increment(ref completedBundles);
                            int exp = res.Exported.Values.Sum();
                            int errs = res.Errors.Count;
                            int prevInFlight = res.JobId >= 0 && res.JobId < inFlightExported.Length
                                ? Interlocked.Exchange(ref inFlightExported[res.JobId], exp)
                                : 0;
                            int totExp = Interlocked.Add(ref runningExported, exp - prevInFlight);
                            int totErr = Interlocked.Add(ref runningErrors, errs);
                            long pb = Interlocked.Add(ref processedBundleBytes, jobSizeById.GetValueOrDefault(res.JobId));
                            var active = pool.GetActiveItemsSnapshot();
                            string breakdown = res.Exported.Count > 0
                                ? string.Join(", ", res.Exported.OrderByDescending(kv => kv.Value).Take(4).Select(kv => $"{kv.Key}×{kv.Value}"))
                                : "无可导出资产";

                            if (errs > 0)
                            {
                                onLog?.Invoke(new("err", "Bundle", $"[{done}/{jobs.Count}] {res.Bundle} 出现 {errs} 条错误: {res.Errors[0].Message}"));
                            }
                            else if (exp > 0)
                            {
                                onLog?.Invoke(new("ok", "Bundle", $"[{done}/{jobs.Count}] {res.Bundle} → {breakdown}"));
                            }
                            else if (jobs.Count <= 20)
                            {
                                string objSummary = res.ObjectTypes.Count > 0
                                    ? string.Join(", ", res.ObjectTypes.OrderByDescending(kv => kv.Value).Take(6).Select(kv => $"{kv.Key}×{kv.Value}"))
                                    : "空包";
                                string skipSummary = res.Skipped.Count > 0
                                    ? $" | 跳过: {string.Join(", ", res.Skipped.OrderByDescending(kv => kv.Value).Take(4).Select(kv => $"{kv.Key}×{kv.Value}"))}"
                                    : "";
                                onLog?.Invoke(new("warn", "Bundle", $"[{done}/{jobs.Count}] {res.Bundle} 未导出匹配资产（当前导出筛选=[{string.Join(", ", options.ExportTypes)}]） | 包内对象: {objSummary}{skipSummary}"));
                            }
                            else
                            {
                                long nowTick = Environment.TickCount64;
                                if (done % 100 == 0 || done == jobs.Count || nowTick - Interlocked.Read(ref lastHeartbeatTick) >= 2500)
                                {
                                    Interlocked.Exchange(ref lastHeartbeatTick, nowTick);
                                    double elapsedSec = Math.Max(0.1, sw.Elapsed.TotalSeconds);
                                    double mbps = pb / (1024.0 * 1024.0) / elapsedSec;
                                    double pct = jobs.Count > 0 ? done * 100.0 / jobs.Count : 0;
                                    onLog?.Invoke(new("info", "Unpack",
                                        $"批量进度 {done}/{jobs.Count} ({pct:F1}%) | {pb / (1024.0 * 1024.0):F1}/{totalBundleBytes / (1024.0 * 1024.0):F1} MB ({mbps:F1} MB/s) | 累计导出 {totExp} 文件 | 错误 {totErr}"));
                                }
                            }

                            onProgress?.Invoke(new UnpackProgressEvent(
                                Phase: "unpack",
                                Completed: done,
                                Total: jobs.Count,
                                ExportedFiles: totExp,
                                ErrorCount: totErr,
                                ElapsedSeconds: sw.Elapsed.TotalSeconds,
                                CurrentItem: res.Bundle,
                                Message: $"正在解包 Bundle ({done}/{jobs.Count})",
                                ProcessedBytes: pb,
                                TotalBytes: totalBundleBytes,
                                ActiveWorkers: active.Count,
                                ActiveItems: active,
                                Detail: $"刚完成 {res.Bundle}: {breakdown}"
                            ));
                        },
                        ct,
                        onJobStarted: (_, job, active) =>
                        {
                            int done = Volatile.Read(ref completedBundles);
                            int totExp = Volatile.Read(ref runningExported);
                            int totErr = Volatile.Read(ref runningErrors);
                            long pb = Volatile.Read(ref processedBundleBytes);
                            string depInfo = job.Deps.Count > 0 ? $"（加载 {job.Deps.Count} 个链式依赖）" : "";
                            onProgress?.Invoke(new UnpackProgressEvent(
                                Phase: "unpack",
                                Completed: done,
                                Total: jobs.Count,
                                ExportedFiles: totExp,
                                ErrorCount: totErr,
                                ElapsedSeconds: sw.Elapsed.TotalSeconds,
                                CurrentItem: job.RelativePath,
                                Message: $"正在解包 Bundle ({done}/{jobs.Count})",
                                ProcessedBytes: pb,
                                TotalBytes: totalBundleBytes,
                                ActiveWorkers: active.Count,
                                ActiveItems: active,
                                Detail: $"开始处理: {job.RelativePath}{depInfo}"
                            ));
                        },
                        onJobProgress: (_, prog, active) =>
                        {
                            int prev = prog.JobId >= 0 && prog.JobId < inFlightExported.Length
                                ? Interlocked.Exchange(ref inFlightExported[prog.JobId], prog.Exported)
                                : 0;
                            int totExp = Interlocked.Add(ref runningExported, prog.Exported - prev);
                            int totErr = Volatile.Read(ref runningErrors);

                            if (jobs.Count == 1)
                            {
                                long estBytes = prog.Stage == "export" && prog.Total > 0
                                    ? (long)(totalBundleBytes * Math.Clamp((double)prog.Completed / prog.Total, 0.0, 1.0))
                                    : 0;
                                string stageMsg = prog.Stage switch
                                {
                                    "load" => $"正在加载单包: {Path.GetFileName(prog.Bundle)}",
                                    "deps" => $"正在加载链式依赖 ({prog.Completed}/{prog.Total})",
                                    "scan" => $"正在解析包内对象 ({prog.Completed}/{prog.Total})",
                                    _ => prog.Total > 0
                                        ? $"正在解包单包资产 ({prog.Completed}/{prog.Total})"
                                        : $"正在解包单包: {Path.GetFileName(prog.Bundle)}"
                                };

                                long nowTick = Environment.TickCount64;
                                if (prog.Stage == "export" && prog.Total > 0 && nowTick - Interlocked.Read(ref lastHeartbeatTick) >= 2500)
                                {
                                    Interlocked.Exchange(ref lastHeartbeatTick, nowTick);
                                    double pct = prog.Completed * 100.0 / prog.Total;
                                    onLog?.Invoke(new("info", "Bundle",
                                        $"单包进度 {prog.Completed}/{prog.Total} ({pct:F1}%) | 已导出 {totExp} 文件 | {prog.CurrentAsset ?? prog.Bundle}"));
                                }

                                onProgress?.Invoke(new UnpackProgressEvent(
                                    Phase: "unpack",
                                    Completed: prog.Completed,
                                    Total: prog.Total,
                                    ExportedFiles: totExp,
                                    ErrorCount: totErr,
                                    ElapsedSeconds: sw.Elapsed.TotalSeconds,
                                    CurrentItem: prog.CurrentAsset ?? prog.Bundle,
                                    Message: stageMsg,
                                    ProcessedBytes: estBytes,
                                    TotalBytes: totalBundleBytes,
                                    ActiveWorkers: active.Count,
                                    ActiveItems: active,
                                    Detail: prog.Detail ?? prog.CurrentAsset ?? prog.Bundle
                                ));
                            }
                            else
                            {
                                int done = Volatile.Read(ref completedBundles);
                                long pb = Volatile.Read(ref processedBundleBytes);
                                onProgress?.Invoke(new UnpackProgressEvent(
                                    Phase: "unpack",
                                    Completed: done,
                                    Total: jobs.Count,
                                    ExportedFiles: totExp,
                                    ErrorCount: totErr,
                                    ElapsedSeconds: sw.Elapsed.TotalSeconds,
                                    CurrentItem: prog.CurrentAsset ?? prog.Bundle,
                                    Message: $"正在解包 Bundle ({done}/{jobs.Count})",
                                    ProcessedBytes: pb,
                                    TotalBytes: totalBundleBytes,
                                    ActiveWorkers: active.Count,
                                    ActiveItems: active,
                                    Detail: prog.Detail ?? $"{prog.Bundle} ({prog.Completed}/{prog.Total})"
                                ));
                            }
                        }).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    wasCancelled = true;
                    workerResults = partialResults.OrderBy(r => r.JobId).ToList();
                }
                if (ct.IsCancellationRequested) wasCancelled = true;
            }

            foreach (var r in workerResults)
            {
                foreach (var (k, v) in r.Exported) allExported[k] = allExported.GetValueOrDefault(k) + v;
                foreach (var (k, v) in r.Skipped) allSkipped[k] = allSkipped.GetValueOrDefault(k) + v;
                foreach (var (k, v) in r.ObjectTypes) allObjectTypes[k] = allObjectTypes.GetValueOrDefault(k) + v;
                extractedBanks.AddRange(r.ExtractedBanks);
                if (r.ExtractedUsms is { Count: > 0 }) extractedUsms.AddRange(r.ExtractedUsms);
                if (r.Errors.Count > 0)
                {
                    if (r.WorkerCrashed) failedBundles++;
                    foreach (var e in r.Errors)
                    {
                        allErrors.Add(new UnpackError("unpack", r.Bundle, e.AssetType, e.PathId, e.Message));
                    }
                }
            }

            if (jobs.Count > 0)
            {
                onLog?.Invoke(new("info", "Unpack",
                    $"Bundle 阶段{(wasCancelled ? "已停止" : "完成")}: 已处理 {workerResults.Count}/{jobs.Count} 包, 提取 Wwise Bank={extractedBanks.Count} 个, 提取 CRI USM={extractedUsms.Count} 个, 耗时 {sw.Elapsed.TotalSeconds:F2}s"));

                if (!wasCancelled && allExported.Values.Sum() == 0 && allObjectTypes.Count > 0)
                {
                    var excludedPresent = DescribeFilterExcludedTypes(allObjectTypes, options.ExportTypes);
                    if (excludedPresent.Count > 0)
                    {
                        onLog?.Invoke(new("warn", "Filter",
                            $"本轮共处理 {workerResults.Count} 个 Bundle 但导出 0 个文件：当前导出筛选仅勾选 [{string.Join(", ", options.ExportTypes)}]，但包内包含 {string.Join("、", excludedPresent)}。可在顶部工具栏调整导出筛选，或右键选择「立即解包全部资源」。"));
                    }
                }
            }

            // Decode Wwise (.bnk / .pck / .wem) audio via C# HIRC + vgmstream-cli
            // When targeting specific bundles (OnlyBundleIds), only decode SoundBanks extracted from those bundles — never unrelated loose audio in the directory.
            var audioTracks = new List<AudioTrackManifestEntry>();
            bool wantAudio = !wasCancelled && options.DecodeWwiseAudio && options.ExportTypes.Contains("Audio", StringComparer.OrdinalIgnoreCase);
            bool targetedBundleRun = options.OnlyBundleIds is { Count: > 0 };
            var looseAudio = options.IncludeLooseAudio && !targetedBundleRun ? scan.LooseAudioFiles : [];

            if (wantAudio && (extractedBanks.Count > 0 || looseAudio.Count > 0))
            {
                if (env.VgmstreamPath is not null)
                {
                    onProgress?.Invoke(new UnpackProgressEvent("audio", 0, extractedBanks.Count + looseAudio.Count, runningExported, runningErrors, sw.Elapsed.TotalSeconds, null, "正在解析 Wwise SoundBank 并解码音频..."));
                    try
                    {
                        audioTracks = await _audioService.DecodeAllAsync(
                            extractedBanks,
                            looseAudio,
                            options.OutputDir,
                            env.VgmstreamPath,
                            options.IgnoreAudioLoops,
                            Math.Min(options.MaxWorkers, 8),
                            onProgress,
                            ct,
                            onLog).ConfigureAwait(false);
                    }
                    catch (OperationCanceledException)
                    {
                        wasCancelled = true;
                    }
                    if (ct.IsCancellationRequested) wasCancelled = true;

                    int decodedOk = audioTracks.Count(t => t.Success);
                    if (decodedOk > 0)
                        allExported["WwiseDecoded(.wav)"] = decodedOk;
                    foreach (var failedTrack in audioTracks.Where(t => !t.Success))
                    {
                        allErrors.Add(new UnpackError("audio", failedTrack.SourceBankOrFile, "WwiseWEM", failedTrack.WemId?.ToString(), failedTrack.Error ?? "vgmstream decode failed"));
                    }
                }
                else
                {
                    allErrors.Add(new UnpackError("audio", "vgmstream", "ToolMissing", null, "未找到 vgmstream-cli.exe，已跳过 Wwise .bnk/.wem 解码。"));
                }
            }

            // Decode CRIWARE .usm videos via C# CRID demuxer + FFmpeg into VideoClip/Decoded/
            var videoTracks = new List<VideoTranscodeManifestEntry>();
            bool wantVideo = !wasCancelled && options.DecodeUsmVideo && options.ExportTypes.Contains("VideoClip", StringComparer.OrdinalIgnoreCase);
            var looseVideos = options.IncludeLooseVideo && !targetedBundleRun && scan.LooseVideoFiles is { Count: > 0 }
                ? scan.LooseVideoFiles
                : [];

            if (wantVideo && (extractedUsms.Count > 0 || looseVideos.Count > 0))
            {
                if (env.FfmpegPath is not null)
                {
                    ulong? decryptKey = null;
                    if (!string.IsNullOrWhiteSpace(options.UsmDecryptKey))
                    {
                        if (CriUsmDemuxer.TryParseKey(options.UsmDecryptKey, out ulong parsedKey))
                        {
                            decryptKey = parsedKey;
                        }
                        else
                        {
                            onLog?.Invoke(new("warn", "Video", $"无法解析 CRI 解密密钥 \"{options.UsmDecryptKey}\"，将尝试按未加密 USM 处理。"));
                        }
                    }

                    onProgress?.Invoke(new UnpackProgressEvent("video", 0, extractedUsms.Count + looseVideos.Count, runningExported, runningErrors, sw.Elapsed.TotalSeconds, null, "正在解复用并转码 CRI USM 视频..."));
                    try
                    {
                        videoTracks = await _videoService.DecodeAllAsync(
                            extractedUsms,
                            looseVideos,
                            options.OutputDir,
                            env.FfmpegPath,
                            env.VgmstreamPath,
                            options.UsmOutputFormat,
                            decryptKey,
                            Math.Min(options.MaxWorkers, 4),
                            onProgress,
                            ct,
                            onLog).ConfigureAwait(false);
                    }
                    catch (OperationCanceledException)
                    {
                        wasCancelled = true;
                    }
                    if (ct.IsCancellationRequested) wasCancelled = true;

                    int videosOk = videoTracks.Count(t => t.Success);
                    if (videosOk > 0)
                        allExported["UsmDecoded(.mp4/.webm)"] = videosOk;
                    foreach (var failedVideo in videoTracks.Where(t => !t.Success))
                    {
                        allErrors.Add(new UnpackError("video", failedVideo.SourceUsmFile, "CriUsm", null, failedVideo.Error ?? "FFmpeg transcode failed"));
                    }
                }
                else
                {
                    onLog?.Invoke(new("warn", "Video", $"已提取 {extractedUsms.Count + looseVideos.Count} 个 .usm 视频，但未检测到 FFmpeg，已跳过转码（安装或配置 ffmpeg.exe 后可在输出树右键一键转码为 MP4/WebM）。"));
                    allErrors.Add(new UnpackError("video", "ffmpeg", "ToolMissing", null, "未找到 ffmpeg.exe，已跳过 CRI USM 视频转码（原始 .usm 已保存在 VideoClip/CRI_USM/）。"));
                }
            }

            // Persist incremental bundle -> output provenance index (<outputDir>/bundle_outputs.json)
            if (workerResults.Count > 0)
            {
                try
                {
                    string nowUtc = DateTime.UtcNow.ToString("O");
                    var provenanceRecords = new List<BundleOutputRecord>(workerResults.Count);
                    foreach (var r in workerResults)
                    {
                        jobBundleById.TryGetValue(r.JobId, out var b);
                        string srcPath = b is not null && !b.FromZip && !isZip && stagingDir is null ? b.SourcePath : "";
                        provenanceRecords.Add(new BundleOutputRecord(
                            BundleId: b?.Id ?? r.Bundle,
                            SourcePath: srcPath,
                            RelativePath: b?.RelativePath ?? r.Bundle,
                            BundleName: b?.FileName ?? Path.GetFileName(r.Bundle),
                            LastUnpackedUtc: nowUtc,
                            ExportTypesUsed: [.. options.ExportTypes],
                            ExportedCount: r.Exported.Values.Sum(),
                            ExportedCounts: new Dictionary<string, int>(r.Exported, StringComparer.Ordinal),
                            ObjectTypes: new Dictionary<string, int>(r.ObjectTypes, StringComparer.Ordinal),
                            OutputDirs: r.OutputDirs is not null ? [.. r.OutputDirs] : [],
                            OutputFiles: r.ExportedFiles is not null ? [.. r.ExportedFiles] : [],
                            OutputFilesTruncated: r.ExportedFilesTruncated
                        ));
                    }
                    BundleOutputIndexStore.MergeAndSave(options.OutputDir, provenanceRecords);
                    if (audioTracks.Count > 0)
                    {
                        BundleOutputIndexStore.AttachDecodedWwiseTracks(options.OutputDir, audioTracks);
                    }
                    if (videoTracks.Count > 0)
                    {
                        BundleOutputIndexStore.AttachDecodedUsmVideos(options.OutputDir, videoTracks);
                    }
                }
                catch
                {
                    // Never fail an unpack run due to auxiliary UI index I/O
                }
            }

            sw.Stop();
            var summary = new UnpackSummary(
                InputPath: options.InputPath,
                OutputDir: options.OutputDir,
                Cancelled: wasCancelled,
                ElapsedSeconds: Math.Round(sw.Elapsed.TotalSeconds, 2),
                BundlesTotal: jobs.Count,
                BundlesProcessed: workerResults.Count,
                BundlesFailed: failedBundles,
                ChainedBundlesResolved: chainedResolved,
                AudioTracksDecoded: audioTracks.Count(t => t.Success),
                AudioTracksFailed: audioTracks.Count(t => !t.Success),
                ExportedCounts: allExported.OrderByDescending(kv => kv.Value).ToDictionary(kv => kv.Key, kv => kv.Value),
                SkippedCounts: allSkipped.OrderByDescending(kv => kv.Value).ToDictionary(kv => kv.Key, kv => kv.Value),
                AllUnityObjectTypes: allObjectTypes.OrderByDescending(kv => kv.Value).ToDictionary(kv => kv.Key, kv => kv.Value),
                ErrorCount: allErrors.Count,
                Errors: allErrors,
                AudioTracks: audioTracks,
                MissingExternalCabCount: targetMissingCabCount,
                MissingCabSummary: targetMissingCabSummary,
                ExportTypesUsed: [.. options.ExportTypes],
                VideosDecoded: videoTracks.Count(t => t.Success),
                VideosFailed: videoTracks.Count(t => !t.Success),
                VideoTracks: videoTracks
            );

            if (!wasCancelled)
            {
                await File.WriteAllTextAsync(
                    Path.Combine(options.OutputDir, "unpack_manifest.json"),
                    JsonSerializer.Serialize(summary, new JsonSerializerOptions { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase }),
                    Encoding.UTF8,
                    CancellationToken.None).ConfigureAwait(false);
            }

            onProgress?.Invoke(new UnpackProgressEvent(
                wasCancelled ? "cancelled" : "done",
                workerResults.Count,
                jobs.Count,
                allExported.Values.Sum(),
                allErrors.Count,
                sw.Elapsed.TotalSeconds,
                null,
                wasCancelled ? "解包任务已停止" : "全部解包完成"));
            return summary;
        }
        catch (OperationCanceledException)
        {
            sw.Stop();
            onProgress?.Invoke(new UnpackProgressEvent("cancelled", 0, 0, 0, 0, sw.Elapsed.TotalSeconds, null, "解包任务已停止"));
            return new UnpackSummary(
                InputPath: options.InputPath,
                OutputDir: options.OutputDir,
                Cancelled: true,
                ElapsedSeconds: Math.Round(sw.Elapsed.TotalSeconds, 2),
                BundlesTotal: 0,
                BundlesProcessed: 0,
                BundlesFailed: 0,
                ChainedBundlesResolved: 0,
                AudioTracksDecoded: 0,
                AudioTracksFailed: 0,
                ExportedCounts: new(),
                SkippedCounts: new(),
                AllUnityObjectTypes: new(),
                ErrorCount: 0,
                Errors: [],
                AudioTracks: [],
                ExportTypesUsed: [.. options.ExportTypes]
            );
        }
        finally
        {
            if (stagingDir is not null && Directory.Exists(stagingDir))
            {
                try { Directory.Delete(stagingDir, recursive: true); } catch { }
            }
        }
    }

    private static List<string> DescribeFilterExcludedTypes(
        Dictionary<string, int> objectTypes,
        IReadOnlyCollection<string> exportTypes)
    {
        var enabled = new HashSet<string>(exportTypes, StringComparer.OrdinalIgnoreCase);
        var map = new (string ObjectType, string ExportKey)[]
        {
            ("Sprite", "Sprite"),
            ("Texture2D", "Texture2D"),
            ("TextAsset", "TextAsset"),
            ("AudioClip", "Audio"),
            ("VideoClip", "VideoClip"),
            ("Font", "Font"),
            ("Mesh", "Mesh"),
            ("Cubemap", "Cubemap"),
            ("Shader", "Shader"),
            ("AnimationClip", "AnimationClip"),
            ("Material", "Material")
        };

        var excluded = new List<string>();
        foreach (var (objType, expKey) in map)
        {
            if (!enabled.Contains(expKey) && objectTypes.TryGetValue(objType, out int count) && count > 0)
            {
                excluded.Add($"{objType}×{count}");
            }
        }
        return excluded;
    }

    private static string? ResolveDependencySearchRoot(string singleFilePath)
    {
        string? parent = Path.GetDirectoryName(singleFilePath);
        if (string.IsNullOrWhiteSpace(parent)) return null;

        // Unity Addressables caches bundles as <AssetBundles>/<bundleKey>/<hash>/__data
        if (Path.GetFileName(singleFilePath).Equals("__data", StringComparison.OrdinalIgnoreCase))
        {
            var p1 = Directory.GetParent(parent);
            var p2 = p1 is not null ? Directory.GetParent(p1.FullName) : null;
            if (p2 is not null && p2.Parent is not null)
                return p2.FullName;
            if (p1 is not null && p1.Parent is not null)
                return p1.FullName;
        }

        // Avoid scanning an entire drive root (e.g. C:\)
        return Directory.GetParent(parent) is not null ? parent : null;
    }

    private static async Task ExtractZipLocallyAsync(
        string zipPath,
        string stagingDir,
        bool isNetworkDrive,
        Action<UnpackProgressEvent>? onProgress,
        Stopwatch sw,
        CancellationToken ct)
    {
        string localZip = zipPath;
        if (isNetworkDrive)
        {
            onProgress?.Invoke(new UnpackProgressEvent("stage", 0, 1, 0, 0, sw.Elapsed.TotalSeconds, Path.GetFileName(zipPath), "源压缩包在网络盘，正在顺序复制到本地临时盘..."));
            localZip = Path.Combine(stagingDir, "_source.zip");
            await using (var src = new FileStream(zipPath, FileMode.Open, FileAccess.Read, FileShare.Read, 1024 * 1024, useAsync: true))
            await using (var dst = new FileStream(localZip, FileMode.Create, FileAccess.Write, FileShare.None, 1024 * 1024, useAsync: true))
            {
                await src.CopyToAsync(dst, 1024 * 1024, ct).ConfigureAwait(false);
            }
        }

        string extractRoot = Path.Combine(stagingDir, "content");
        Directory.CreateDirectory(extractRoot);

        using var archive = ZipFile.OpenRead(localZip);
        int total = archive.Entries.Count;
        long totalBytes = archive.Entries.Sum(e => e.Length);
        long extractedBytes = 0;
        int done = 0;
        long lastTick = 0;
        foreach (var entry in archive.Entries)
        {
            ct.ThrowIfCancellationRequested();
            done++;
            if (entry.FullName.EndsWith('/')) continue;

            string dest = Path.GetFullPath(Path.Combine(extractRoot, entry.FullName.Replace('/', Path.DirectorySeparatorChar)));
            if (!dest.StartsWith(extractRoot, StringComparison.OrdinalIgnoreCase)) continue; // ZipSlip guard
            Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
            entry.ExtractToFile(dest, overwrite: true);
            extractedBytes += entry.Length;

            long now = Environment.TickCount64;
            if (done % 40 == 0 || done == total || now - lastTick >= 140)
            {
                lastTick = now;
                onProgress?.Invoke(new UnpackProgressEvent(
                    Phase: "stage",
                    Completed: done,
                    Total: total,
                    ExportedFiles: 0,
                    ErrorCount: 0,
                    ElapsedSeconds: sw.Elapsed.TotalSeconds,
                    CurrentItem: entry.FullName,
                    Message: $"正在解压压缩包到本地 ({done}/{total})",
                    ProcessedBytes: extractedBytes,
                    TotalBytes: totalBytes,
                    ActiveWorkers: 1,
                    ActiveItems: [entry.FullName],
                    Detail: $"解压条目: {entry.FullName}"
                ));
            }
        }

        if (isNetworkDrive && File.Exists(localZip))
        {
            try { File.Delete(localZip); } catch { }
        }
    }

    private static async Task<string> CopySingleFileLocallyAsync(
        string srcFile,
        string stagingDir,
        Action<UnpackProgressEvent>? onProgress,
        Stopwatch sw,
        CancellationToken ct)
    {
        string name = Path.GetFileName(srcFile);
        string dst = Path.Combine(stagingDir, name);
        onProgress?.Invoke(new UnpackProgressEvent("stage", 0, 1, 0, 0, sw.Elapsed.TotalSeconds, name, $"正在将网络盘单文件缓存到本地: {name}"));
        await using (var s = new FileStream(srcFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 256 * 1024, useAsync: true))
        await using (var d = new FileStream(dst, FileMode.Create, FileAccess.Write, FileShare.None, 256 * 1024, useAsync: true))
        {
            await s.CopyToAsync(d, 256 * 1024, ct).ConfigureAwait(false);
        }
        onProgress?.Invoke(new UnpackProgressEvent("stage", 1, 1, 0, 0, sw.Elapsed.TotalSeconds, name, "单文件本地缓存完成"));
        return dst;
    }

    private static async Task CopyDirectoryLocallyAsync(
        string srcDir,
        string stagingDir,
        Action<UnpackProgressEvent>? onProgress,
        Stopwatch sw,
        CancellationToken ct)
    {
        var files = Directory.EnumerateFiles(srcDir, "*", new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true }).ToList();
        int total = files.Count;
        long totalBytes = files.Sum(f => { try { return new FileInfo(f).Length; } catch { return 0L; } });
        long copiedBytes = 0;
        int done = 0;
        long lastTick = 0;

        foreach (string f in files)
        {
            ct.ThrowIfCancellationRequested();
            string rel = Path.GetRelativePath(srcDir, f);
            string dst = Path.Combine(stagingDir, rel);
            Directory.CreateDirectory(Path.GetDirectoryName(dst)!);
            await using (var s = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 256 * 1024, useAsync: true))
            await using (var d = new FileStream(dst, FileMode.Create, FileAccess.Write, FileShare.None, 256 * 1024, useAsync: true))
            {
                await s.CopyToAsync(d, 256 * 1024, ct).ConfigureAwait(false);
                copiedBytes += s.Length;
            }
            done++;
            long now = Environment.TickCount64;
            if (done % 25 == 0 || done == total || now - lastTick >= 140)
            {
                lastTick = now;
                onProgress?.Invoke(new UnpackProgressEvent(
                    Phase: "stage",
                    Completed: done,
                    Total: total,
                    ExportedFiles: 0,
                    ErrorCount: 0,
                    ElapsedSeconds: sw.Elapsed.TotalSeconds,
                    CurrentItem: rel,
                    Message: $"正在顺序缓存到本地 ({done}/{total})",
                    ProcessedBytes: copiedBytes,
                    TotalBytes: totalBytes,
                    ActiveWorkers: 1,
                    ActiveItems: [rel],
                    Detail: $"缓存文件: {rel}"
                ));
            }
        }
    }
}
