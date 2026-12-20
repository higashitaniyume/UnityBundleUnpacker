using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Windows;
using Microsoft.Extensions.Logging;
using Microsoft.Web.WebView2.Core;
using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Browsing;
using UnityBundleUnpacker.Core.Models;
using UnityBundleUnpacker.Core.Settings;
using UnityBundleUnpacker.Core.Video;
using UnityBundleUnpacker.Core.Workspace;

namespace UnityBundleUnpacker.App.Services;

/// <summary>
/// Handles all JSON-RPC messages between the React/WebView2 frontend and .NET 10 Unpacker.Core services.
/// </summary>
public sealed class WebViewRpcDispatcher
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly IPythonEnvironmentService _envService;
    private readonly IBundleIndexingService _indexer;
    private readonly IUnpackOrchestrator _orchestrator;
    private readonly IWwiseAudioService _audioService;
    private readonly IUsmVideoService _videoService;
    private readonly IAssetBrowserService _browser;
    private readonly ISettingsStore _settingsStore;
    private readonly IWorkspaceService _workspaceService;
    private readonly VirtualHostResourceHandler _resourceHandler;
    private readonly NativeDialogService _dialogs;
    private readonly AppLaunchContext _launchContext;
    private readonly ILogger<WebViewRpcDispatcher> _logger;

    private sealed record PendingWorkspacePromotion(
        WorkspaceInfo Workspace,
        string? SourceOutputDir,
        bool CopyExistingOutputs,
        bool DeleteSourceAfterCopy,
        List<string> SessionLogsSnapshot
    );

    private ScanResult? _lastScan;
    private WorkspaceInfo? _activeWorkspace;
    private PendingWorkspacePromotion? _pendingPromotion;
    private CancellationTokenSource? _activeJobCts;
    private long _lastProgressTickMs;
    private string? _lastProgressPhase;

    public WebViewRpcDispatcher(
        IPythonEnvironmentService envService,
        IBundleIndexingService indexer,
        IUnpackOrchestrator orchestrator,
        IWwiseAudioService audioService,
        IUsmVideoService videoService,
        IAssetBrowserService browser,
        ISettingsStore settingsStore,
        IWorkspaceService workspaceService,
        VirtualHostResourceHandler resourceHandler,
        NativeDialogService dialogs,
        AppLaunchContext launchContext,
        ILogger<WebViewRpcDispatcher> logger)
    {
        _envService = envService;
        _indexer = indexer;
        _orchestrator = orchestrator;
        _audioService = audioService;
        _videoService = videoService;
        _browser = browser;
        _settingsStore = settingsStore;
        _workspaceService = workspaceService;
        _resourceHandler = resourceHandler;
        _dialogs = dialogs;
        _launchContext = launchContext;
        _logger = logger;
    }

    public void CancelActiveJob()
    {
        var cts = Volatile.Read(ref _activeJobCts);
        if (cts is not null)
        {
            try { cts.Cancel(); }
            catch (ObjectDisposedException) { }
        }
    }

    public async Task HandleMessageAsync(
        Window owner,
        string rawJson,
        Action<string> postJsonToWebView)
    {
        string? reqId = null;
        try
        {
            using var doc = JsonDocument.Parse(rawJson);
            var root = doc.RootElement;
            reqId = root.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
            string method = root.GetProperty("method").GetString() ?? "";
            JsonElement param = root.TryGetProperty("params", out var pEl) ? pEl : default;

            void EmitEvent(string name, object data)
            {
                string evJson = JsonSerializer.Serialize(new { type = "event", @event = name, data }, JsonOpts);
                postJsonToWebView(evJson);
            }

            object? result = method switch
            {
                "app.getLaunchContext" => new
                {
                    initialInputPath = _launchContext.InitialInputPath,
                    initialWorkspacePath = _launchContext.InitialWorkspacePath,
                    initialView = Environment.GetEnvironmentVariable("UNPACKER_INITIAL_VIEW")
                },
                "app.getAboutInfo" => await GetAboutInfoAsync(),
                "workspace.inspectDir" => _workspaceService.InspectDirectory(GetString(param, "path") ?? ""),
                "workspace.create" => CreateWorkspace(param),
                "workspace.open" => OpenWorkspace(param),
                "workspace.close" => CloseWorkspace(),
                "workspace.save" => SaveWorkspaceState(param),
                "workspace.promoteSession" => await PromoteSessionToWorkspaceAsync(param, EmitEvent),
                "workspace.cancelPendingPromotion" => CancelPendingPromotion(),
                "workspace.listLogs" => ListWorkspaceLogs(param),
                "workspace.clearCache" => ClearWorkspaceCache(param),
                "window.getState" => GetWindowState(owner),
                "window.minimize" => MinimizeWindow(owner),
                "window.toggleMaximize" => ToggleMaximizeWindow(owner),
                "window.close" => CloseWindow(owner),
                "window.resize" => ResizeWindow(owner, param),
                "window.drag" => DragWindow(owner),
                "window.setTitle" => SetWindowTitle(owner, param),
                "window.setTheme" => SetWindowTheme(owner, param),
                "settings.get" => _settingsStore.Load(),
                "settings.save" => SaveSettings(param),
                "env.inspect" => await _envService.InspectAsync(
                    GetString(param, "customPythonPath"),
                    GetBool(param, "useSystemDirectly"),
                    CancellationToken.None,
                    GetString(param, "customFfmpegPath")),
                "env.setupVenv" => await SetupVenvAsync(param, EmitEvent),
                "plugins.list" => _envService.ListDecryptPlugins(),
                "dialog.pickFolder" => ToDialogDto(_dialogs.PickFolder(owner, GetString(param, "title") ?? "选择文件夹", GetString(param, "initialDir"))),
                "dialog.pickFile" => ToDialogDto(_dialogs.PickFile(owner, GetString(param, "title") ?? "选择文件", GetString(param, "filter") ?? "所有文件 (*.*)|*.*")),
                "scan.run" => await RunScanAsync(param, EmitEvent),
                "unpack.start" => await RunUnpackAsync(param, EmitEvent),
                "unpack.cancel" => CancelJobDto(),
                "audio.decode" => await DecodeAudioAsync(param, EmitEvent),
                "video.inspectUsm" => InspectUsm(param),
                "video.decode" => await DecodeVideoAsync(param, EmitEvent),
                "browser.categories" => GetCategories(param),
                "browser.list" => ListFiles(param),
                "browser.bundleOutputs" => GetBundleOutputs(param),
                "browser.readText" => ReadText(param),
                "browser.renameFile" => RenameFile(param),
                "shell.inspectPath" => InspectPath(param),
                "shell.openPath" => new { ok = _dialogs.OpenInExplorer(GetString(param, "path") ?? "", GetBool(param, "select")) },
                "shell.openUrl" => OpenUrlDto(param),
                _ => throw new InvalidOperationException($"Unknown RPC method: {method}")
            };

            if (reqId is not null)
            {
                postJsonToWebView(JsonSerializer.Serialize(new { type = "response", id = reqId, result, error = (string?)null }, JsonOpts));
            }
        }
        catch (OperationCanceledException)
        {
            if (reqId is not null)
                postJsonToWebView(JsonSerializer.Serialize(new { type = "response", id = reqId, result = new { cancelled = true }, error = (string?)null }, JsonOpts));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "RPC dispatch failed");
            string firstFrame = ex.StackTrace?.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).FirstOrDefault() ?? "";
            string detail = string.IsNullOrEmpty(firstFrame)
                ? $"{ex.GetType().Name}: {ex.Message}"
                : $"{ex.GetType().Name}: {ex.Message} ({firstFrame})";
            postJsonToWebView(JsonSerializer.Serialize(new
            {
                type = "event",
                @event = "log",
                data = new UnpackLogEvent("err", "Host", detail)
            }, JsonOpts));
            if (reqId is not null)
                postJsonToWebView(JsonSerializer.Serialize(new { type = "response", id = reqId, result = (object?)null, error = ex.Message }, JsonOpts));
        }
    }

    private object SaveSettings(JsonElement param)
    {
        var settings = JsonSerializer.Deserialize<AppSettings>(param.GetRawText(), JsonOpts)
                       ?? throw new InvalidOperationException("无效的配置内容。");
        _settingsStore.Save(settings);
        return new { saved = true };
    }

    private async Task<object> SetupVenvAsync(JsonElement param, Action<string, object> emitEvent)
    {
        string py = GetString(param, "systemPythonPath") ?? "";
        string mirror = GetString(param, "mirror") ?? "tsinghua";
        string? wheelDir = GetString(param, "offlineWheelDir");
        if (string.IsNullOrWhiteSpace(py))
            throw new InvalidOperationException("请先选择一个系统 Python 解释器。");

        var (ok, log) = await _envService.SetupAppVenvAsync(py, mirror, wheelDir, line =>
        {
            emitEvent("envLog", new { line });
        });
        var env = await _envService.InspectAsync(py, false, CancellationToken.None, _settingsStore.Load().CustomFfmpegPath);
        return new { success = ok, log, env };
    }

    private async Task<ScanResult> RunScanAsync(JsonElement param, Action<string, object> emitEvent)
    {
        string inputPath = GetString(param, "inputPath") ?? "";
        if (string.IsNullOrWhiteSpace(inputPath))
            throw new InvalidOperationException("请先选择源文件夹、单个 Bundle 或 ZIP 压缩包。");

        var scan = await Task.Run(() => _indexer.ScanAndIndex(inputPath, ev => EmitThrottledProgress(ev, emitEvent)));
        _lastScan = scan;
        return scan;
    }

    private async Task<UnpackSummary> RunUnpackAsync(JsonElement param, Action<string, object> emitEvent)
    {
        if (_activeJobCts is not null)
            throw new InvalidOperationException("已有解包任务正在运行，请先等待或取消。");

        var opts = JsonSerializer.Deserialize<UnpackOptions>(param.GetRawText(), JsonOpts)
                   ?? throw new InvalidOperationException("无效的解包参数。");

        if (string.IsNullOrWhiteSpace(opts.InputPath))
            throw new InvalidOperationException("请先选择源文件夹、单个 Bundle 或 ZIP 压缩包。");
        if (string.IsNullOrWhiteSpace(opts.OutputDir))
            throw new InvalidOperationException("请指定输出目录。");

        _resourceHandler.PreviewRoot = opts.OutputDir;
        var activeWs = _activeWorkspace;
        if (activeWs is not null && string.IsNullOrWhiteSpace(opts.CacheDir))
        {
            opts.CacheDir = activeWs.CacheDir;
        }

        var cts = new CancellationTokenSource();
        if (Interlocked.CompareExchange(ref _activeJobCts, cts, null) is not null)
        {
            cts.Dispose();
            throw new InvalidOperationException("已有解包任务正在运行，请先等待或取消。");
        }
        var ct = cts.Token;

        StreamWriter? logWriter = null;
        string? logFilePath = null;
        var logLock = new Lock();
        var liveLogBuffer = activeWs is null ? new List<string>() : null;
        if (activeWs is not null)
        {
            try
            {
                logWriter = _workspaceService.CreateTaskLogWriter(activeWs.LogsDir, "unpack", out logFilePath);
                logWriter.WriteLine($"# UnityBundleUnpacker Task Log | {DateTime.Now:yyyy-MM-dd HH:mm:ss}");
                logWriter.WriteLine($"# Workspace: {activeWs.RootDir}");
                logWriter.WriteLine($"# Input: {opts.InputPath}");
                logWriter.WriteLine($"# Output: {opts.OutputDir}");
                logWriter.WriteLine();
            }
            catch
            {
                logWriter?.Dispose();
                logWriter = null;
            }
        }

        void EmitAndPersistLog(UnpackLogEvent log)
        {
            emitEvent("log", log);
            string formatted = $"[{DateTime.Now:HH:mm:ss}] [{log.Level.ToUpperInvariant()}] [{log.Source}] {log.Message}";
            if (logWriter is not null)
            {
                lock (logLock)
                {
                    try { logWriter.WriteLine(formatted); }
                    catch { }
                }
            }
            else if (liveLogBuffer is not null)
            {
                lock (logLock)
                {
                    if (liveLogBuffer.Count < 4000) liveLogBuffer.Add(formatted);
                }
            }
        }

        try
        {
            var summary = await _orchestrator.RunAsync(
                opts,
                _lastScan,
                ev => EmitThrottledProgress(ev, emitEvent),
                ct,
                EmitAndPersistLog);

            if (activeWs is not null)
            {
                try
                {
                    int exportedTotal = summary.ExportedCounts.Values.Sum();
                    activeWs.Manifest.InputPath = opts.InputPath;
                    activeWs.Manifest.LastRun = new WorkspaceLastRunSnapshot(
                        CompletedUtc: DateTime.UtcNow.ToString("O"),
                        TaskKind: "unpack",
                        Cancelled: summary.Cancelled,
                        ElapsedSeconds: summary.ElapsedSeconds,
                        BundlesProcessed: summary.BundlesProcessed,
                        BundlesTotal: summary.BundlesTotal,
                        ExportedTotal: exportedTotal,
                        AudioDecoded: summary.AudioTracksDecoded,
                        ErrorCount: summary.ErrorCount,
                        LogFileName: logFilePath is not null ? Path.GetFileName(logFilePath) : null
                    );
                    _workspaceService.SaveManifest(activeWs);
                }
                catch { }
            }
            else
            {
                var promoted = await FinalizePendingPromotionAsync(
                    opts.OutputDir,
                    opts.InputPath,
                    liveLogBuffer,
                    new WorkspaceLastRunSnapshot(
                        CompletedUtc: DateTime.UtcNow.ToString("O"),
                        TaskKind: "unpack",
                        Cancelled: summary.Cancelled,
                        ElapsedSeconds: summary.ElapsedSeconds,
                        BundlesProcessed: summary.BundlesProcessed,
                        BundlesTotal: summary.BundlesTotal,
                        ExportedTotal: summary.ExportedCounts.Values.Sum(),
                        AudioDecoded: summary.AudioTracksDecoded,
                        ErrorCount: summary.ErrorCount,
                        LogFileName: null
                    ),
                    emitEvent);
                if (promoted is not null)
                {
                    summary = summary with { OutputDir = promoted.OutputDir };
                }
            }

            return summary;
        }
        catch (OperationCanceledException)
        {
            return new UnpackSummary(
                InputPath: opts.InputPath,
                OutputDir: opts.OutputDir,
                Cancelled: true,
                ElapsedSeconds: 0,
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
                AudioTracks: []
            );
        }
        finally
        {
            if (logWriter is not null)
            {
                lock (logLock)
                {
                    try { logWriter.Dispose(); } catch { }
                    logWriter = null;
                }
            }
            var prev = Interlocked.Exchange(ref _activeJobCts, null);
            prev?.Dispose();
        }
    }

    private object CancelJobDto()
    {
        CancelActiveJob();
        return new { cancelled = true };
    }

    private async Task<object> DecodeAudioAsync(JsonElement param, Action<string, object> emitEvent)
    {
        string outputDir = GetString(param, "outputDir") ?? _resourceHandler.PreviewRoot ?? "";
        if (string.IsNullOrWhiteSpace(outputDir))
            throw new InvalidOperationException("请先指定有效的输出目录。");
        Directory.CreateDirectory(outputDir);

        string sourceDir = GetString(param, "sourceDir") ?? outputDir;
        if (string.IsNullOrWhiteSpace(sourceDir) || !Directory.Exists(sourceDir))
            throw new InvalidOperationException("源文件目录不存在。");

        string fullSourceRoot = Path.GetFullPath(sourceDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
            + Path.DirectorySeparatorChar;

        var relPaths = new List<string>();
        if (param.ValueKind == JsonValueKind.Object &&
            param.TryGetProperty("relativePaths", out var arr) &&
            arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var el in arr.EnumerateArray())
            {
                string? rp = el.GetString();
                if (!string.IsNullOrWhiteSpace(rp)) relPaths.Add(rp);
            }
        }
        if (relPaths.Count == 0)
            throw new InvalidOperationException("未指定需要解码的 Wwise 音频文件。");

        bool ignoreLoops = true;
        if (param.ValueKind == JsonValueKind.Object && param.TryGetProperty("ignoreLoops", out var ilEl) && ilEl.ValueKind is JsonValueKind.True or JsonValueKind.False)
        {
            ignoreLoops = ilEl.GetBoolean();
        }

        var bnkPaths = new List<string>();
        var looseEntries = new List<LooseAudioEntry>();
        foreach (string rel in relPaths)
        {
            string norm = rel.Replace('/', Path.DirectorySeparatorChar).TrimStart(Path.DirectorySeparatorChar);
            string candidate = Path.GetFullPath(Path.Combine(sourceDir, norm));
            if (!candidate.StartsWith(fullSourceRoot, StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException($"路径越界: {rel}");
            if (!File.Exists(candidate)) continue;

            string ext = Path.GetExtension(candidate).ToLowerInvariant();
            if (ext == ".bnk")
            {
                bnkPaths.Add(candidate);
            }
            else if (ext is ".pck" or ".wem")
            {
                var fi = new FileInfo(candidate);
                looseEntries.Add(new LooseAudioEntry(candidate, rel.Replace('\\', '/'), fi.Name, ext, fi.Length));
            }
        }

        if (bnkPaths.Count == 0 && looseEntries.Count == 0)
            throw new InvalidOperationException("所选文件中没有可解码的 .bnk / .pck / .wem 音频文件。");

        var env = await _envService.InspectAsync();
        if (string.IsNullOrWhiteSpace(env.VgmstreamPath) || !File.Exists(env.VgmstreamPath))
            throw new InvalidOperationException("未找到内置 vgmstream-cli.exe，无法解码 Wwise 音频。");

        var cts = new CancellationTokenSource();
        if (Interlocked.CompareExchange(ref _activeJobCts, cts, null) is not null)
        {
            cts.Dispose();
            throw new InvalidOperationException("已有解包或解码任务正在运行，请先等待或停止。");
        }

        var sw = Stopwatch.StartNew();
        _resourceHandler.PreviewRoot = outputDir;
        var activeWs = _activeWorkspace;
        StreamWriter? logWriter = null;
        string? logFilePath = null;
        var logLock = new Lock();
        var liveAudioLogs = activeWs is null ? new List<string>() : null;
        if (activeWs is not null)
        {
            try
            {
                logWriter = _workspaceService.CreateTaskLogWriter(activeWs.LogsDir, "audio_decode", out logFilePath);
                logWriter.WriteLine($"# UnityBundleUnpacker Wwise Decode Log | {DateTime.Now:yyyy-MM-dd HH:mm:ss}");
                logWriter.WriteLine($"# Output: {outputDir}");
                logWriter.WriteLine();
            }
            catch
            {
                logWriter?.Dispose();
                logWriter = null;
            }
        }

        void EmitAndPersistAudioLog(UnpackLogEvent log)
        {
            emitEvent("log", log);
            string formatted = $"[{DateTime.Now:HH:mm:ss}] [{log.Level.ToUpperInvariant()}] [{log.Source}] {log.Message}";
            if (logWriter is not null)
            {
                lock (logLock)
                {
                    try { logWriter.WriteLine(formatted); }
                    catch { }
                }
            }
            else if (liveAudioLogs is not null)
            {
                lock (logLock)
                {
                    if (liveAudioLogs.Count < 4000) liveAudioLogs.Add(formatted);
                }
            }
        }

        try
        {
            var tracks = await _audioService.DecodeAllAsync(
                bnkPaths,
                looseEntries,
                outputDir,
                env.VgmstreamPath,
                ignoreLoops,
                Math.Clamp(Environment.ProcessorCount, 2, 8),
                ev => EmitThrottledProgress(ev, emitEvent),
                cts.Token,
                EmitAndPersistAudioLog);

            sw.Stop();
            int decodedOk = tracks.Count(t => t.Success);
            int failed = tracks.Count(t => !t.Success);
            if (decodedOk > 0)
            {
                try { BundleOutputIndexStore.AttachDecodedWwiseTracks(outputDir, tracks); } catch { }
            }
            EmitThrottledProgress(
                new UnpackProgressEvent("done", tracks.Count, tracks.Count, decodedOk, failed, sw.Elapsed.TotalSeconds, null, $"Wwise 音频解码完成（成功 {decodedOk}，失败 {failed}）"),
                emitEvent);

            if (activeWs is null)
            {
                await FinalizePendingPromotionAsync(
                    outputDir,
                    null,
                    liveAudioLogs,
                    new WorkspaceLastRunSnapshot(
                        CompletedUtc: DateTime.UtcNow.ToString("O"),
                        TaskKind: "audio_decode",
                        Cancelled: false,
                        ElapsedSeconds: Math.Round(sw.Elapsed.TotalSeconds, 2),
                        BundlesProcessed: 0,
                        BundlesTotal: 0,
                        ExportedTotal: decodedOk,
                        AudioDecoded: decodedOk,
                        ErrorCount: failed,
                        LogFileName: null
                    ),
                    emitEvent);
            }

            return new
            {
                cancelled = false,
                elapsedSeconds = Math.Round(sw.Elapsed.TotalSeconds, 2),
                decodedOk,
                failed,
                outputFolder = "Audio/Decoded",
                tracks,
                logFileName = logFilePath is not null ? Path.GetFileName(logFilePath) : null
            };
        }
        catch (OperationCanceledException)
        {
            sw.Stop();
            EmitThrottledProgress(
                new UnpackProgressEvent("cancelled", 0, 0, 0, 0, sw.Elapsed.TotalSeconds, null, "Wwise 音频解码已停止"),
                emitEvent);
            return new
            {
                cancelled = true,
                elapsedSeconds = Math.Round(sw.Elapsed.TotalSeconds, 2),
                decodedOk = 0,
                failed = 0,
                outputFolder = "Audio/Decoded",
                tracks = Array.Empty<AudioTrackManifestEntry>()
            };
        }
        finally
        {
            if (logWriter is not null)
            {
                lock (logLock)
                {
                    try { logWriter.Dispose(); } catch { }
                    logWriter = null;
                }
            }
            var prev = Interlocked.Exchange(ref _activeJobCts, null);
            prev?.Dispose();
        }
    }

    private UsmProbeInfo InspectUsm(JsonElement param)
    {
        string? filePath = GetString(param, "filePath");
        string? targetFull = null;

        if (!string.IsNullOrWhiteSpace(filePath))
        {
            string full = Path.GetFullPath(filePath.Trim().Trim('"'));
            if (!full.EndsWith(".usm", StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("仅支持检测 .usm 文件。");
            targetFull = full;
        }
        else
        {
            string root = GetString(param, "sourceDir") ?? GetString(param, "outputDir") ?? _resourceHandler.PreviewRoot ?? "";
            string rel = GetString(param, "relativePath") ?? "";
            if (string.IsNullOrWhiteSpace(root) || string.IsNullOrWhiteSpace(rel))
                throw new ArgumentException("缺少有效的文件路径。");

            string rootFull = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                + Path.DirectorySeparatorChar;
            string norm = rel.Replace('/', Path.DirectorySeparatorChar).TrimStart(Path.DirectorySeparatorChar);
            string candidate = Path.GetFullPath(Path.Combine(root, norm));
            if (!candidate.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException($"路径越界: {rel}");
            targetFull = candidate;
        }

        return _videoService.Inspect(targetFull);
    }

    private async Task<object> DecodeVideoAsync(JsonElement param, Action<string, object> emitEvent)
    {
        string outputDir = GetString(param, "outputDir") ?? _resourceHandler.PreviewRoot ?? "";
        if (string.IsNullOrWhiteSpace(outputDir))
            throw new InvalidOperationException("请先指定有效的输出目录。");
        Directory.CreateDirectory(outputDir);

        string sourceDir = GetString(param, "sourceDir") ?? outputDir;
        if (string.IsNullOrWhiteSpace(sourceDir) || !Directory.Exists(sourceDir))
            throw new InvalidOperationException("源文件目录不存在。");

        string fullSourceRoot = Path.GetFullPath(sourceDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
            + Path.DirectorySeparatorChar;

        var relPaths = new List<string>();
        if (param.ValueKind == JsonValueKind.Object &&
            param.TryGetProperty("relativePaths", out var arr) &&
            arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var el in arr.EnumerateArray())
            {
                string? rp = el.GetString();
                if (!string.IsNullOrWhiteSpace(rp)) relPaths.Add(rp);
            }
        }
        if (relPaths.Count == 0)
            throw new InvalidOperationException("未指定需要转码的 CRI USM 视频文件。");

        string outputFormat = GetString(param, "outputFormat") ?? "auto";
        string? decryptKeyRaw = GetString(param, "decryptKey");
        string? customFfmpegPath = GetString(param, "customFfmpegPath") ?? _settingsStore.Load().CustomFfmpegPath;

        ulong? decryptKey = null;
        if (!string.IsNullOrWhiteSpace(decryptKeyRaw))
        {
            if (!CriUsmDemuxer.TryParseKey(decryptKeyRaw, out ulong parsedKey))
                throw new ArgumentException($"无法解析 CRI 解密密钥 \"{decryptKeyRaw}\"（支持十六进制如 0x0011223344556677 或十进制整数）。");
            decryptKey = parsedKey;
        }

        var usmPaths = new List<string>();
        foreach (string rel in relPaths)
        {
            string norm = rel.Replace('/', Path.DirectorySeparatorChar).TrimStart(Path.DirectorySeparatorChar);
            string candidate = Path.GetFullPath(Path.Combine(sourceDir, norm));
            if (!candidate.StartsWith(fullSourceRoot, StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException($"路径越界: {rel}");
            if (!File.Exists(candidate)) continue;

            if (Path.GetExtension(candidate).Equals(".usm", StringComparison.OrdinalIgnoreCase))
            {
                usmPaths.Add(candidate);
            }
        }

        if (usmPaths.Count == 0)
            throw new InvalidOperationException("所选文件中没有可转码的 .usm 视频文件。");

        var env = await _envService.InspectAsync(null, false, CancellationToken.None, customFfmpegPath);
        if (string.IsNullOrWhiteSpace(env.FfmpegPath) || !File.Exists(env.FfmpegPath))
            throw new InvalidOperationException("未找到可用的 ffmpeg.exe。请在「运行环境」面板安装 FFmpeg 或指定自定义 ffmpeg.exe 路径。");

        var cts = new CancellationTokenSource();
        if (Interlocked.CompareExchange(ref _activeJobCts, cts, null) is not null)
        {
            cts.Dispose();
            throw new InvalidOperationException("已有解包或转码任务正在运行，请先等待或停止。");
        }

        var sw = Stopwatch.StartNew();
        _resourceHandler.PreviewRoot = outputDir;
        var activeWs = _activeWorkspace;
        StreamWriter? logWriter = null;
        string? logFilePath = null;
        var logLock = new Lock();
        var liveVideoLogs = activeWs is null ? new List<string>() : null;
        if (activeWs is not null)
        {
            try
            {
                logWriter = _workspaceService.CreateTaskLogWriter(activeWs.LogsDir, "video_decode", out logFilePath);
                logWriter.WriteLine($"# UnityBundleUnpacker CRI USM Transcode Log | {DateTime.Now:yyyy-MM-dd HH:mm:ss}");
                logWriter.WriteLine($"# Output: {outputDir}");
                logWriter.WriteLine($"# Format: {outputFormat}");
                logWriter.WriteLine();
            }
            catch
            {
                logWriter?.Dispose();
                logWriter = null;
            }
        }

        void EmitAndPersistVideoLog(UnpackLogEvent log)
        {
            emitEvent("log", log);
            string formatted = $"[{DateTime.Now:HH:mm:ss}] [{log.Level.ToUpperInvariant()}] [{log.Source}] {log.Message}";
            if (logWriter is not null)
            {
                lock (logLock)
                {
                    try { logWriter.WriteLine(formatted); }
                    catch { }
                }
            }
            else if (liveVideoLogs is not null)
            {
                lock (logLock)
                {
                    if (liveVideoLogs.Count < 4000) liveVideoLogs.Add(formatted);
                }
            }
        }

        try
        {
            var tracks = await _videoService.DecodeAllAsync(
                usmPaths,
                [],
                outputDir,
                env.FfmpegPath,
                env.VgmstreamPath,
                outputFormat,
                decryptKey,
                Math.Clamp(Environment.ProcessorCount, 1, 4),
                ev => EmitThrottledProgress(ev, emitEvent),
                cts.Token,
                EmitAndPersistVideoLog);

            sw.Stop();
            int decodedOk = tracks.Count(t => t.Success);
            int failed = tracks.Count(t => !t.Success);
            if (decodedOk > 0)
            {
                try { BundleOutputIndexStore.AttachDecodedUsmVideos(outputDir, tracks); } catch { }
            }
            EmitThrottledProgress(
                new UnpackProgressEvent("done", tracks.Count, tracks.Count, decodedOk, failed, sw.Elapsed.TotalSeconds, null, $"CRI USM 转码完成（成功 {decodedOk}，失败 {failed}）"),
                emitEvent);

            if (activeWs is null)
            {
                await FinalizePendingPromotionAsync(
                    outputDir,
                    null,
                    liveVideoLogs,
                    new WorkspaceLastRunSnapshot(
                        CompletedUtc: DateTime.UtcNow.ToString("O"),
                        TaskKind: "video_decode",
                        Cancelled: false,
                        ElapsedSeconds: Math.Round(sw.Elapsed.TotalSeconds, 2),
                        BundlesProcessed: 0,
                        BundlesTotal: 0,
                        ExportedTotal: decodedOk,
                        AudioDecoded: 0,
                        ErrorCount: failed,
                        LogFileName: null
                    ),
                    emitEvent);
            }

            return new
            {
                cancelled = false,
                elapsedSeconds = Math.Round(sw.Elapsed.TotalSeconds, 2),
                decodedOk,
                failed,
                outputFolder = "VideoClip/Decoded",
                tracks,
                logFileName = logFilePath is not null ? Path.GetFileName(logFilePath) : null
            };
        }
        catch (OperationCanceledException)
        {
            sw.Stop();
            EmitThrottledProgress(
                new UnpackProgressEvent("cancelled", 0, 0, 0, 0, sw.Elapsed.TotalSeconds, null, "CRI USM 转码已停止"),
                emitEvent);
            return new
            {
                cancelled = true,
                elapsedSeconds = Math.Round(sw.Elapsed.TotalSeconds, 2),
                decodedOk = 0,
                failed = 0,
                outputFolder = "VideoClip/Decoded",
                tracks = Array.Empty<VideoTranscodeManifestEntry>()
            };
        }
        finally
        {
            if (logWriter is not null)
            {
                lock (logLock)
                {
                    try { logWriter.Dispose(); } catch { }
                    logWriter = null;
                }
            }
            var prev = Interlocked.Exchange(ref _activeJobCts, null);
            prev?.Dispose();
        }
    }

    private object GetCategories(JsonElement param)
    {
        string dir = GetString(param, "outputDir") ?? _resourceHandler.PreviewRoot ?? "";
        if (!string.IsNullOrWhiteSpace(dir)) _resourceHandler.PreviewRoot = dir;
        return _browser.GetCategoryCounts(dir);
    }

    private object ListFiles(JsonElement param)
    {
        string dir = GetString(param, "outputDir") ?? _resourceHandler.PreviewRoot ?? "";
        if (!string.IsNullOrWhiteSpace(dir)) _resourceHandler.PreviewRoot = dir;
        string? cat = GetString(param, "category");
        string? q = GetString(param, "query");
        int limit = param.ValueKind == JsonValueKind.Object && param.TryGetProperty("limit", out var lEl) && lEl.TryGetInt32(out int lv) ? lv : 20000;
        return _browser.ListFiles(dir, cat, q, limit);
    }

    private object GetBundleOutputs(JsonElement param)
    {
        string dir = GetString(param, "outputDir") ?? _resourceHandler.PreviewRoot ?? "";
        if (!string.IsNullOrWhiteSpace(dir)) _resourceHandler.PreviewRoot = dir;
        return BundleOutputIndexStore.Load(dir, verifyExistsOnDisk: true);
    }

    private object ReadText(JsonElement param)
    {
        string dir = GetString(param, "outputDir") ?? _resourceHandler.PreviewRoot ?? "";
        string rel = GetString(param, "relativePath") ?? "";
        var (text, truncated, totalBytes) = _browser.ReadTextPreview(dir, rel);
        return new { text, truncated, totalBytes };
    }

    private object RenameFile(JsonElement param)
    {
        string dir = GetString(param, "outputDir") ?? _resourceHandler.PreviewRoot ?? "";
        string rel = GetString(param, "relativePath") ?? "";
        string newName = GetString(param, "newFileName") ?? "";
        var updated = _browser.RenameFile(dir, rel, newName);
        try { BundleOutputIndexStore.UpdateRenamedFile(dir, rel, updated.RelativePath); } catch { }
        return updated;
    }

    private static object GetWindowState(Window owner)
    {
        string state = owner.WindowState switch
        {
            WindowState.Maximized => "maximized",
            WindowState.Minimized => "minimized",
            _ => "normal"
        };
        return new { state, isMaximized = owner.WindowState == WindowState.Maximized, active = owner.IsActive };
    }

    private static object MinimizeWindow(Window owner)
    {
        SystemCommands.MinimizeWindow(owner);
        return new { ok = true };
    }

    private static object ToggleMaximizeWindow(Window owner)
    {
        if (owner.WindowState == WindowState.Maximized)
            SystemCommands.RestoreWindow(owner);
        else
            SystemCommands.MaximizeWindow(owner);
        return GetWindowState(owner);
    }

    private static object CloseWindow(Window owner)
    {
        SystemCommands.CloseWindow(owner);
        return new { ok = true };
    }

    private static object ResizeWindow(Window owner, JsonElement param)
    {
        string edge = GetString(param, "edge") ?? "";
        if (owner is MainWindow mw && !string.IsNullOrWhiteSpace(edge))
        {
            owner.Dispatcher.BeginInvoke(() => mw.BeginNativeResize(edge));
        }
        return new { ok = true };
    }

    private static object DragWindow(Window owner)
    {
        if (owner is MainWindow mw)
        {
            owner.Dispatcher.BeginInvoke(mw.BeginNativeDrag);
        }
        return new { ok = true };
    }

    private static object SetWindowTitle(Window owner, JsonElement param)
    {
        string title = GetString(param, "title") ?? "Unity Bundle Unpacker";
        owner.Title = title;
        return new { ok = true };
    }

    private static object SetWindowTheme(Window owner, JsonElement param)
    {
        bool isDark = GetBool(param, "isDark");
        if (owner is MainWindow mw)
            mw.ApplyDwmTheme(isDark);
        return new { ok = true };
    }

    private async Task<object> GetAboutInfoAsync()
    {
        var asm = Assembly.GetExecutingAssembly();
        string rawVer = asm.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
            ?? asm.GetName().Version?.ToString(3)
            ?? "1.0.0";
        string version = rawVer.Split('+')[0];

        string? webView2Version = null;
        try { webView2Version = CoreWebView2Environment.GetAvailableBrowserVersionString(); } catch { }

        var env = await _envService.InspectAsync(null, false, CancellationToken.None, _settingsStore.Load().CustomFfmpegPath);
        string edition = env.BundledPythonReady ? "全自包含版 (Full Self-Contained)" : "依赖框架版 (Framework-Dependent)";

        string notices = "";
        string[] noticeCandidates =
        [
            Path.Combine(AppContext.BaseDirectory, "THIRD_PARTY_NOTICES.txt"),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "THIRD_PARTY_NOTICES.txt"))
        ];
        foreach (string p in noticeCandidates)
        {
            if (File.Exists(p))
            {
                try { notices = File.ReadAllText(p, Encoding.UTF8); break; } catch { }
            }
        }

        return new
        {
            appName = "UnityBundleUnpacker",
            version,
            edition,
            dotnetVersion = RuntimeInformation.FrameworkDescription,
            osVersion = RuntimeInformation.OSDescription,
            architecture = RuntimeInformation.ProcessArchitecture.ToString(),
            webView2Version = webView2Version ?? "Unknown",
            baseDirectory = AppContext.BaseDirectory,
            appDataRoot = _envService.AppDataRoot,
            repositoryUrl = "https://github.com/higashitaniyume/UnityBundleUnpacker",
            releasesUrl = "https://github.com/higashitaniyume/UnityBundleUnpacker/releases",
            license = "MIT",
            thirdPartyNotices = notices,
            ffmpegReady = env.FfmpegReady,
            ffmpegVersion = env.FfmpegVersion,
            ffmpegPath = env.FfmpegPath,
            ffprobeReady = env.FfprobeReady
        };
    }

    private WorkspaceInfo CreateWorkspace(JsonElement param)
    {
        string targetDir = GetString(param, "targetDir") ?? "";
        string? name = GetString(param, "name");
        string? subfolderName = GetString(param, "subfolderName");
        WorkspaceUnpackConfig? config = null;
        if (param.ValueKind == JsonValueKind.Object && param.TryGetProperty("config", out var cfgEl) && cfgEl.ValueKind == JsonValueKind.Object)
        {
            config = JsonSerializer.Deserialize<WorkspaceUnpackConfig>(cfgEl.GetRawText(), JsonOpts);
        }
        var ws = _workspaceService.Create(targetDir, name, subfolderName, config);
        _activeWorkspace = ws;
        _lastScan = null;
        _resourceHandler.PreviewRoot = ws.OutputDir;
        return ws;
    }

    private WorkspaceInfo OpenWorkspace(JsonElement param)
    {
        string path = GetString(param, "path") ?? "";
        var ws = _workspaceService.Open(path);
        _activeWorkspace = ws;
        _lastScan = null;
        _resourceHandler.PreviewRoot = ws.OutputDir;
        return ws;
    }

    private object CloseWorkspace()
    {
        _activeWorkspace = null;
        Interlocked.Exchange(ref _pendingPromotion, null);
        _lastScan = null;
        return new { closed = true };
    }

    private object CancelPendingPromotion()
    {
        Interlocked.Exchange(ref _pendingPromotion, null);
        return new { ok = true };
    }

    private async Task<object> PromoteSessionToWorkspaceAsync(JsonElement param, Action<string, object> emitEvent)
    {
        string targetDir = GetString(param, "targetDir") ?? "";
        string? name = GetString(param, "name");
        string? subfolderName = GetString(param, "subfolderName");
        string? inputPath = GetString(param, "inputPath");
        string? sourceOutputDir = GetString(param, "sourceOutputDir");
        bool copyExisting = true;
        if (param.ValueKind == JsonValueKind.Object && param.TryGetProperty("copyExistingOutputs", out var ceEl) && ceEl.ValueKind is JsonValueKind.True or JsonValueKind.False)
            copyExisting = ceEl.GetBoolean();
        bool deleteSource = GetBool(param, "deleteSourceAfterCopy");

        WorkspaceUnpackConfig? config = null;
        if (param.ValueKind == JsonValueKind.Object && param.TryGetProperty("config", out var cfgEl) && cfgEl.ValueKind == JsonValueKind.Object)
            config = JsonSerializer.Deserialize<WorkspaceUnpackConfig>(cfgEl.GetRawText(), JsonOpts);

        var sessionLogs = new List<string>();
        if (param.ValueKind == JsonValueKind.Object && param.TryGetProperty("sessionLogs", out var logsEl) && logsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var el in logsEl.EnumerateArray())
            {
                string? line = el.GetString();
                if (!string.IsNullOrEmpty(line)) sessionLogs.Add(line);
            }
        }

        // Guard before creating target folder so an invalid target inside sourceOutputDir never leaves an orphan directory
        if (copyExisting && !string.IsNullOrWhiteSpace(sourceOutputDir) && !string.IsNullOrWhiteSpace(targetDir))
        {
            string srcFull = Path.GetFullPath(sourceOutputDir.Trim().Trim('"'))
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string baseTarget = Path.GetFullPath(targetDir.Trim().Trim('"'));
            string projectedRoot = string.IsNullOrWhiteSpace(subfolderName)
                ? baseTarget
                : Path.GetFullPath(Path.Combine(baseTarget, subfolderName.Trim()));
            projectedRoot = projectedRoot.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (projectedRoot.Equals(srcFull, StringComparison.OrdinalIgnoreCase) ||
                projectedRoot.StartsWith(srcFull + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("目标工作区不能位于当前临时输出目录内部，请改选其他目录。");
            }
        }

        var ws = _workspaceService.Create(targetDir, name, subfolderName, config);
        ws.Manifest.InputPath = string.IsNullOrWhiteSpace(inputPath) ? null : inputPath;
        _workspaceService.SaveManifest(ws);

        bool jobActive = Volatile.Read(ref _activeJobCts) is not null;
        if (jobActive)
        {
            Interlocked.Exchange(ref _pendingPromotion, new PendingWorkspacePromotion(ws, sourceOutputDir, copyExisting, deleteSource, sessionLogs));
            emitEvent("log", new UnpackLogEvent("info", "Workspace", $"已预约保存到工作区「{ws.Manifest.Name}」({ws.RootDir})，当前任务结束后将自动迁入全部输出与日志。"));
            return new
            {
                workspace = ws,
                deferred = true,
                migratedFiles = 0,
                migratedBytes = 0L,
                sourceDeleted = false
            };
        }

        WorkspaceMigrationResult mig = new(0, 0, false);
        if (copyExisting && !string.IsNullOrWhiteSpace(sourceOutputDir) && Directory.Exists(sourceOutputDir))
        {
            emitEvent("log", new UnpackLogEvent("info", "Workspace", $"正在将临时输出目录迁入工作区 {ws.OutputDir}..."));
            mig = await _workspaceService.MigrateOutputDirectoryAsync(
                sourceOutputDir,
                ws.OutputDir,
                deleteSource,
                (done, total, rel) => emitEvent("progress", new UnpackProgressEvent("stage", done, total, done, 0, 0, rel, $"正在迁移已解包文件 ({done}/{total})")));
        }

        if (sessionLogs.Count > 0)
        {
            _workspaceService.WriteSessionLog(ws.LogsDir, sessionLogs, "session");
        }

        _activeWorkspace = ws;
        _resourceHandler.PreviewRoot = ws.OutputDir;
        _workspaceService.SaveManifest(ws);

        return new
        {
            workspace = ws,
            deferred = false,
            migratedFiles = mig.CopiedFiles,
            migratedBytes = mig.CopiedBytes,
            sourceDeleted = mig.SourceDeleted
        };
    }

    private async Task<WorkspaceInfo?> FinalizePendingPromotionAsync(
        string fallbackSourceOutputDir,
        string? inputPath,
        List<string>? liveTaskLogs,
        WorkspaceLastRunSnapshot lastRun,
        Action<string, object> emitEvent)
    {
        var pending = Interlocked.Exchange(ref _pendingPromotion, null);
        if (pending is null) return null;

        try
        {
            var ws = pending.Workspace;
            string srcOut = !string.IsNullOrWhiteSpace(pending.SourceOutputDir) ? pending.SourceOutputDir : fallbackSourceOutputDir;
            WorkspaceMigrationResult mig = new(0, 0, false);

            if (pending.CopyExistingOutputs && !string.IsNullOrWhiteSpace(srcOut) && Directory.Exists(srcOut))
            {
                emitEvent("log", new UnpackLogEvent("info", "Workspace", $"任务结束，正在将输出文件自动迁入工作区「{ws.Manifest.Name}」..."));
                mig = await _workspaceService.MigrateOutputDirectoryAsync(
                    srcOut,
                    ws.OutputDir,
                    pending.DeleteSourceAfterCopy,
                    (done, total, rel) => EmitThrottledProgress(
                        new UnpackProgressEvent("stage", done, total, done, 0, 0, rel, $"正在迁入工作区 ({done}/{total})"),
                        emitEvent));
            }

            var combinedLogs = new List<string>(pending.SessionLogsSnapshot);
            if (liveTaskLogs is { Count: > 0 }) combinedLogs.AddRange(liveTaskLogs);
            string? savedLogPath = combinedLogs.Count > 0
                ? _workspaceService.WriteSessionLog(ws.LogsDir, combinedLogs, lastRun.TaskKind)
                : null;

            if (!string.IsNullOrWhiteSpace(inputPath)) ws.Manifest.InputPath = inputPath;
            ws.Manifest.LastRun = lastRun with { LogFileName = savedLogPath is not null ? Path.GetFileName(savedLogPath) : null };
            _workspaceService.SaveManifest(ws);

            _activeWorkspace = ws;
            _resourceHandler.PreviewRoot = ws.OutputDir;

            emitEvent("log", new UnpackLogEvent("ok", "Workspace", $"已自动保存到工作区「{ws.Manifest.Name}」({ws.RootDir}，迁入 {mig.CopiedFiles} 个文件)"));
            emitEvent("workspacePromoted", new
            {
                workspace = ws,
                migratedFiles = mig.CopiedFiles,
                migratedBytes = mig.CopiedBytes,
                sourceDeleted = mig.SourceDeleted
            });
            return ws;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Deferred workspace promotion failed");
            emitEvent("log", new UnpackLogEvent("err", "Workspace", $"自动保存到工作区失败: {ex.Message}"));
            return null;
        }
    }

    private WorkspaceInfo SaveWorkspaceState(JsonElement param)
    {
        var ws = _activeWorkspace ?? throw new InvalidOperationException("当前没有已打开的工作区。");
        if (param.ValueKind == JsonValueKind.Object)
        {
            if (param.TryGetProperty("name", out var nEl) && nEl.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(nEl.GetString()))
                ws.Manifest.Name = nEl.GetString()!.Trim();
            if (param.TryGetProperty("inputPath", out var iEl))
                ws.Manifest.InputPath = iEl.ValueKind == JsonValueKind.String ? iEl.GetString() : null;
            if (param.TryGetProperty("config", out var cEl) && cEl.ValueKind == JsonValueKind.Object)
            {
                var parsed = JsonSerializer.Deserialize<WorkspaceUnpackConfig>(cEl.GetRawText(), JsonOpts);
                if (parsed is not null) ws.Manifest.Config = parsed;
            }
        }
        return _workspaceService.SaveManifest(ws);
    }

    private List<WorkspaceLogFileEntry> ListWorkspaceLogs(JsonElement param)
    {
        string? logsDir = GetString(param, "logsDir") ?? _activeWorkspace?.LogsDir;
        return string.IsNullOrWhiteSpace(logsDir) ? [] : _workspaceService.ListLogs(logsDir);
    }

    private object ClearWorkspaceCache(JsonElement param)
    {
        string? cacheDir = GetString(param, "cacheDir") ?? _activeWorkspace?.CacheDir;
        long freed = string.IsNullOrWhiteSpace(cacheDir) ? 0 : _workspaceService.ClearCache(cacheDir);
        return new { freedBytes = freed };
    }

    private object InspectPath(JsonElement param)
    {
        string raw = (GetString(param, "path") ?? "").Trim().Trim('"');
        if (string.IsNullOrWhiteSpace(raw))
        {
            return new { exists = false, isDirectory = false, isFile = false, kind = "unknown", name = "", parentDir = (string?)null, sizeBytes = 0L, fullPath = "" };
        }

        try
        {
            string full = Path.GetFullPath(raw);
            if (Directory.Exists(full))
            {
                string name = Path.GetFileName(full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
                if (string.IsNullOrEmpty(name)) name = full;
                bool isWs = _workspaceService.FindManifestInDirectory(full) is not null;
                return new
                {
                    exists = true,
                    isDirectory = true,
                    isFile = false,
                    kind = isWs ? "workspace" : "folder",
                    name,
                    parentDir = Path.GetDirectoryName(full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)),
                    sizeBytes = 0L,
                    fullPath = full
                };
            }

            if (File.Exists(full))
            {
                var fi = new FileInfo(full);
                string ext = fi.Extension.ToLowerInvariant();
                string kind = _workspaceService.IsWorkspaceManifestFile(full)
                    ? "workspace"
                    : ext switch
                    {
                        ".zip" => "zip",
                        ".bnk" or ".pck" or ".wem" => "audio",
                        ".usm" => "video",
                        _ => "bundle"
                    };
                return new
                {
                    exists = true,
                    isDirectory = false,
                    isFile = true,
                    kind,
                    name = fi.Name,
                    parentDir = fi.DirectoryName,
                    sizeBytes = fi.Length,
                    fullPath = full
                };
            }

            return new { exists = false, isDirectory = false, isFile = false, kind = "unknown", name = Path.GetFileName(full), parentDir = Path.GetDirectoryName(full), sizeBytes = 0L, fullPath = full };
        }
        catch
        {
            return new { exists = false, isDirectory = false, isFile = false, kind = "unknown", name = raw, parentDir = (string?)null, sizeBytes = 0L, fullPath = raw };
        }
    }

    private object OpenUrlDto(JsonElement param)
    {
        _dialogs.OpenHttpsUrl(GetString(param, "url") ?? "");
        return new { ok = true };
    }

    private void EmitThrottledProgress(UnpackProgressEvent ev, Action<string, object> emitEvent)
    {
        long now = Environment.TickCount64;
        string? prevPhase = Interlocked.Exchange(ref _lastProgressPhase, ev.Phase);
        bool phaseChanged = !string.Equals(prevPhase, ev.Phase, StringComparison.Ordinal);
        bool force = phaseChanged || ev.Completed == 0 || (ev.Total > 0 && ev.Completed >= ev.Total) || ev.Phase is "done" or "cancelled" or "discover";
        if (!force && now - Interlocked.Read(ref _lastProgressTickMs) < 110) return;
        Interlocked.Exchange(ref _lastProgressTickMs, now);
        emitEvent("progress", ev);
    }

    private static object ToDialogDto((bool Selected, string? Path) res) => new { selected = res.Selected, path = res.Path };

    private static string? GetString(JsonElement el, string prop)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    private static bool GetBool(JsonElement el, string prop)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.True;
}
