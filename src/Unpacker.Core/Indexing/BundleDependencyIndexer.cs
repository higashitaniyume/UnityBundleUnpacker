using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO.Compression;
using AssetsTools.NET;
using AssetsTools.NET.Extra;
using UnityBundleUnpacker.Core.Discovery;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.Indexing;

/// <summary>
/// Fast C# parallel indexer using AssetsTools.NET v3.
/// Reads UnityFS headers, internal CAB names, and AssetsFile m_Externals to build the full chained
/// cross-bundle dependency graph (BFS transitive closure) before Python workers unpack assets.
/// </summary>
public static class BundleDependencyIndexer
{
    private sealed record IndexedBundleMeta(
        DiscoveredBundleCandidate Candidate,
        string? UnityVersion,
        List<string> CabNames,
        List<string> ExternalCabs,
        string? Warning
    );

    public static ScanResult ScanAndIndex(
        string inputPath,
        Action<UnpackProgressEvent>? onProgress = null,
        CancellationToken ct = default)
    {
        var sw = Stopwatch.StartNew();
        onProgress?.Invoke(new UnpackProgressEvent("discover", 0, 0, 0, 0, 0, Path.GetFileName(inputPath), "正在扫描目录与文件头...", Detail: inputPath));

        var discovery = BundleScanner.Scan(
            inputPath,
            ct,
            (rel, visited, totalEntries, foundBundles) =>
            {
                onProgress?.Invoke(new UnpackProgressEvent(
                    Phase: "discover",
                    Completed: visited,
                    Total: totalEntries,
                    ExportedFiles: foundBundles,
                    ErrorCount: 0,
                    ElapsedSeconds: sw.Elapsed.TotalSeconds,
                    CurrentItem: rel,
                    Message: totalEntries > 0
                        ? $"正在扫描压缩包条目 ({visited}/{totalEntries} · 已识别 {foundBundles} 个 Bundle)"
                        : $"正在扫描目录与文件头 (已检查 {visited} 项 · 已识别 {foundBundles} 个 Bundle)",
                    ActiveWorkers: 1,
                    ActiveItems: [rel],
                    Detail: rel
                ));
            });

        // 1. Parse all discovered Addressables catalogs
        var catalogByBundle = new Dictionary<string, List<CatalogAssetEntry>>(StringComparer.OrdinalIgnoreCase);
        var catalogDepsByBundle = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
        int validCatalogs = 0;

        foreach (string catPath in discovery.CatalogPaths)
        {
            ct.ThrowIfCancellationRequested();
            var parsed = AddressablesCatalogParser.TryParse(File.ReadAllBytes(catPath));
            if (parsed is not null)
            {
                validCatalogs++;
                MergeCatalog(parsed, catalogByBundle, catalogDepsByBundle);
            }
        }
        foreach (var (_, bytes) in discovery.ZipCatalogs)
        {
            ct.ThrowIfCancellationRequested();
            var parsed = AddressablesCatalogParser.TryParse(bytes);
            if (parsed is not null)
            {
                validCatalogs++;
                MergeCatalog(parsed, catalogByBundle, catalogDepsByBundle);
            }
        }

        // 2. Parallel CAB & m_Externals indexing
        int total = discovery.Bundles.Count;
        long indexTotalBytes = discovery.Bundles.Sum(b => b.FileSize);
        long processedBytes = 0;
        var indexed = new ConcurrentBag<IndexedBundleMeta>();
        int completed = 0;

        if (total > 0)
        {
            onProgress?.Invoke(new UnpackProgressEvent(
                Phase: "index",
                Completed: 0,
                Total: total,
                ExportedFiles: 0,
                ErrorCount: 0,
                ElapsedSeconds: sw.Elapsed.TotalSeconds,
                CurrentItem: discovery.Bundles[0].RelativePath,
                Message: $"正在构建 CAB 依赖图 (0/{total})",
                ProcessedBytes: 0,
                TotalBytes: indexTotalBytes,
                ActiveWorkers: discovery.IsZipInput ? 1 : Math.Clamp(Environment.ProcessorCount, 2, 12)
            ));
        }

        if (discovery.IsZipInput)
        {
            // ZipArchive is not thread-safe for concurrent entry reads; read entry bytes sequentially into parallel workers
            // For speed when scanning ZIP: read lightweight header + CABs in bounded parallel batches
            using var zip = ZipFile.OpenRead(discovery.InputPath);
            var entryLookup = zip.Entries.ToDictionary(e => e.FullName, e => e, StringComparer.Ordinal);
            long lastTick = 0;
            foreach (var cand in discovery.Bundles)
            {
                ct.ThrowIfCancellationRequested();
                if (cand.ZipEntryPath is null || !entryLookup.TryGetValue(cand.ZipEntryPath, out var ze))
                    continue;
                using var ms = new MemoryStream((int)Math.Min(cand.FileSize, int.MaxValue));
                using (var es = ze.Open()) es.CopyTo(ms);
                ms.Position = 0;
                indexed.Add(IndexFromSeekableStream(cand, ms));
                int c = Interlocked.Increment(ref completed);
                long pb = Interlocked.Add(ref processedBytes, cand.FileSize);
                long now = Environment.TickCount64;
                if (c % 10 == 0 || c == total || now - lastTick >= 140)
                {
                    lastTick = now;
                    onProgress?.Invoke(new UnpackProgressEvent(
                        Phase: "index",
                        Completed: c,
                        Total: total,
                        ExportedFiles: 0,
                        ErrorCount: 0,
                        ElapsedSeconds: sw.Elapsed.TotalSeconds,
                        CurrentItem: cand.RelativePath,
                        Message: $"正在索引依赖图 ({c}/{total})",
                        ProcessedBytes: pb,
                        TotalBytes: indexTotalBytes,
                        ActiveWorkers: 1,
                        ActiveItems: [cand.RelativePath],
                        Detail: $"解析 UnityFS 头与 CAB 引用: {cand.RelativePath}"
                    ));
                }
            }
        }
        else
        {
            int maxDop = Math.Clamp(Environment.ProcessorCount, 2, 12);
            var activeIndexing = new ConcurrentDictionary<int, string>();
            long lastTick = 0;
            Parallel.ForEach(
                discovery.Bundles,
                new ParallelOptions
                {
                    MaxDegreeOfParallelism = maxDop,
                    CancellationToken = ct
                },
                cand =>
                {
                    int tid = Environment.CurrentManagedThreadId;
                    activeIndexing[tid] = cand.RelativePath;
                    try
                    {
                        using var fs = new FileStream(cand.SourcePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 65536);
                        indexed.Add(IndexFromSeekableStream(cand, fs));
                    }
                    finally
                    {
                        activeIndexing.TryRemove(tid, out _);
                    }
                    int c = Interlocked.Increment(ref completed);
                    long pb = Interlocked.Add(ref processedBytes, cand.FileSize);
                    long now = Environment.TickCount64;
                    if (c % 15 == 0 || c == total || now - Interlocked.Read(ref lastTick) >= 140)
                    {
                        Interlocked.Exchange(ref lastTick, now);
                        var activeSnapshot = activeIndexing.ToArray();
                        var activeList = new List<string>(Math.Min(6, activeSnapshot.Length));
                        for (int idx = 0; idx < activeSnapshot.Length && activeList.Count < 6; idx++)
                            activeList.Add(activeSnapshot[idx].Value);
                        onProgress?.Invoke(new UnpackProgressEvent(
                            Phase: "index",
                            Completed: c,
                            Total: total,
                            ExportedFiles: 0,
                            ErrorCount: 0,
                            ElapsedSeconds: sw.Elapsed.TotalSeconds,
                            CurrentItem: cand.RelativePath,
                            Message: $"正在索引依赖图 ({c}/{total})",
                            ProcessedBytes: pb,
                            TotalBytes: indexTotalBytes,
                            ActiveWorkers: Math.Max(1, activeSnapshot.Length),
                            ActiveItems: activeList.Count > 0 ? activeList : [cand.RelativePath],
                            Detail: $"CAB 与 m_Externals 解析: {cand.RelativePath}"
                        ));
                    }
                });
        }

        // 3. Build CAB -> BundleId lookup & Name -> BundleId lookup
        var metaList = indexed.OrderBy(m => m.Candidate.RelativePath, StringComparer.OrdinalIgnoreCase).ToList();
        var cabToBundleId = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var nameToBundleId = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var warnings = new List<string>(discovery.Warnings);

        foreach (var m in metaList)
        {
            if (m.Warning is not null) warnings.Add(m.Warning);
            nameToBundleId.TryAdd(m.Candidate.FileName, m.Candidate.Id);
            foreach (string cab in m.CabNames)
            {
                cabToBundleId.TryAdd(cab, m.Candidate.Id);
            }
        }

        // 4. Resolve direct dependency edges (from both AssetsFile m_Externals AND Addressables catalog)
        var directDepsMap = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        var missingCabsMap = new Dictionary<string, List<string>>(StringComparer.Ordinal);

        foreach (var m in metaList)
        {
            var deps = new HashSet<string>(StringComparer.Ordinal);
            var missing = new List<string>();

            foreach (string extCab in m.ExternalCabs)
            {
                if (cabToBundleId.TryGetValue(extCab, out string? targetId))
                {
                    if (targetId != m.Candidate.Id) deps.Add(targetId);
                }
                else
                {
                    missing.Add(extCab);
                }
            }

            if (catalogDepsByBundle.TryGetValue(m.Candidate.FileName, out var catDeps))
            {
                foreach (string depName in catDeps)
                {
                    if (nameToBundleId.TryGetValue(depName, out string? targetId) && targetId != m.Candidate.Id)
                    {
                        deps.Add(targetId);
                    }
                }
            }

            directDepsMap[m.Candidate.Id] = deps.OrderBy(x => x, StringComparer.Ordinal).ToList();
            missingCabsMap[m.Candidate.Id] = missing.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        }

        // 5. BFS transitive closure for arbitrary chain depth (A -> B -> C -> D, cycle-safe)
        var bundles = new List<BundleFileEntry>(metaList.Count);
        var prefixCounts = new Dictionary<string, int>(StringComparer.Ordinal);
        var versionCounts = new Dictionary<string, int>(StringComparer.Ordinal);
        int obfuscatedCount = 0;
        int chainedCount = 0;
        int missingCabTotal = 0;
        long totalBytes = 0;

        foreach (var m in metaList)
        {
            var transitive = ComputeTransitiveDeps(m.Candidate.Id, directDepsMap);
            var direct = directDepsMap[m.Candidate.Id];
            var missing = missingCabsMap[m.Candidate.Id];

            if (transitive.Count > 0) chainedCount++;
            missingCabTotal += missing.Count;
            totalBytes += m.Candidate.FileSize;

            string? prefixHex = m.Candidate.PrefixBytes.Length > 0 ? Convert.ToHexString(m.Candidate.PrefixBytes) : null;
            string? prefixAscii = BundleScanner.FormatPrefixAscii(m.Candidate.PrefixBytes);
            if (m.Candidate.HeaderOffset > 0)
            {
                obfuscatedCount++;
                string pKey = prefixAscii ?? prefixHex ?? $"{m.Candidate.HeaderOffset}B";
                prefixCounts[pKey] = prefixCounts.GetValueOrDefault(pKey) + 1;
            }

            string verKey = string.IsNullOrWhiteSpace(m.UnityVersion) ? "unknown" : m.UnityVersion;
            versionCounts[verKey] = versionCounts.GetValueOrDefault(verKey) + 1;

            catalogByBundle.TryGetValue(m.Candidate.FileName, out var catEntries);

            bundles.Add(new BundleFileEntry(
                Id: m.Candidate.Id,
                SourcePath: m.Candidate.SourcePath,
                RelativePath: m.Candidate.RelativePath,
                FileName: m.Candidate.FileName,
                FileSize: m.Candidate.FileSize,
                HeaderOffset: m.Candidate.HeaderOffset,
                StrippedPrefixHex: prefixHex,
                StrippedPrefixAscii: prefixAscii,
                Magic: m.Candidate.Magic,
                UnityVersion: m.UnityVersion,
                FromZip: m.Candidate.FromZip,
                ZipEntryPath: m.Candidate.ZipEntryPath,
                CabNames: m.CabNames,
                ExternalCabRefs: m.ExternalCabs,
                DirectDependencyIds: direct,
                TransitiveDependencyIds: transitive,
                MissingCabRefs: missing,
                CatalogEntries: catEntries ?? []
            ));
        }

        sw.Stop();
        return new ScanResult(
            InputPath: discovery.InputPath,
            IsZipInput: discovery.IsZipInput,
            IsSlowOrNetworkDrive: discovery.IsSlowOrNetworkDrive,
            DriveWarning: discovery.DriveWarning,
            TotalBundles: bundles.Count,
            TotalBundleBytes: totalBytes,
            ObfuscatedBundleCount: obfuscatedCount,
            DetectedPrefixes: prefixCounts,
            UnityVersions: versionCounts,
            CatalogCount: validCatalogs,
            ChainedBundleCount: chainedCount,
            MissingExternalCabCount: missingCabTotal,
            LooseAudioCount: discovery.LooseAudioFiles.Count,
            ScanElapsedSeconds: Math.Round(sw.Elapsed.TotalSeconds, 2),
            Bundles: bundles,
            LooseAudioFiles: discovery.LooseAudioFiles,
            CatalogPaths: discovery.CatalogPaths,
            Warnings: warnings,
            LooseVideoCount: discovery.LooseVideoFiles?.Count ?? 0,
            LooseVideoFiles: discovery.LooseVideoFiles ?? []
        );
    }

    private static IndexedBundleMeta IndexFromSeekableStream(DiscoveredBundleCandidate cand, Stream rawStream)
    {
        var cabs = new List<string>();
        var externals = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string? unityVersion = null;

        try
        {
            using var sub = new OffsetSubStream(rawStream, cand.HeaderOffset, leaveOpen: true);
            var reader = new AssetsFileReader(sub);
            var abf = new AssetBundleFile();
            abf.Read(reader);
            unityVersion = abf.Header?.EngineVersion;

            var dirInfos = abf.BlockAndDirInfo?.DirectoryInfos;
            if (dirInfos is not null)
            {
                foreach (var di in dirInfos)
                {
                    if (!string.IsNullOrEmpty(di.Name))
                    {
                        cabs.Add(NormalizeCabName(di.Name));
                    }
                }

                // Read AssetsFile externals by unpacking bundle in memory (only if serialized files exist)
                bool hasSerialized = dirInfos.Any(d => (d.Flags & 4) != 0 || !d.Name.EndsWith(".resS", StringComparison.OrdinalIgnoreCase) && !d.Name.EndsWith(".resource", StringComparison.OrdinalIgnoreCase));
                if (hasSerialized)
                {
                    // Unpack bundle to read AssetsFileMetadata.Externals (LZ4 is fast in C#)
                    using var unpackedMem = new MemoryStream();
                    var workingBundle = abf;
                    if (abf.DataIsCompressed)
                    {
                        workingBundle = BundleHelper.UnpackBundleToStream(abf, unpackedMem, false);
                    }

                    var workingDirs = workingBundle.BlockAndDirInfo?.DirectoryInfos;
                    if (workingDirs is not null)
                    {
                        for (int i = 0; i < workingDirs.Count; i++)
                        {
                            var di = workingDirs[i];
                            if (di.Name.EndsWith(".resS", StringComparison.OrdinalIgnoreCase) ||
                                di.Name.EndsWith(".resource", StringComparison.OrdinalIgnoreCase))
                            {
                                continue;
                            }

                            try
                            {
                                if (!workingBundle.IsAssetsFile(i)) continue;
                                var af = BundleHelper.LoadAssetFromBundle(workingBundle, i);
                                if (af?.Metadata?.Externals is null) continue;
                                foreach (var ext in af.Metadata.Externals)
                                {
                                    string? path = !string.IsNullOrWhiteSpace(ext.PathName) ? ext.PathName : ext.OriginalPathName;
                                    if (string.IsNullOrWhiteSpace(path)) continue;
                                    // Skip Unity built-in library files (unity default resources / unity_builtin_extra)
                                    if (path.StartsWith("library/", StringComparison.OrdinalIgnoreCase) ||
                                        path.StartsWith("resources/", StringComparison.OrdinalIgnoreCase))
                                    {
                                        continue;
                                    }
                                    string norm = NormalizeCabName(path);
                                    if (!string.IsNullOrEmpty(norm) && !cabs.Contains(norm, StringComparer.OrdinalIgnoreCase))
                                    {
                                        externals.Add(norm);
                                    }
                                }
                            }
                            catch
                            {
                                // Non-fatal: some scene or custom entries may not be standard AssetsFiles
                            }
                        }
                    }
                }
            }

            return new IndexedBundleMeta(cand, unityVersion, cabs, externals.ToList(), null);
        }
        catch (Exception ex)
        {
            return new IndexedBundleMeta(cand, unityVersion, cabs, externals.ToList(), $"Index warning [{cand.RelativePath}]: {ex.Message}");
        }
    }

    private static List<string> ComputeTransitiveDeps(string rootId, Dictionary<string, List<string>> directDeps)
    {
        var visited = new HashSet<string>(StringComparer.Ordinal) { rootId };
        var result = new List<string>();
        var queue = new Queue<string>();

        if (directDeps.TryGetValue(rootId, out var first))
        {
            foreach (string dep in first)
            {
                if (visited.Add(dep))
                {
                    queue.Enqueue(dep);
                    result.Add(dep);
                }
            }
        }

        while (queue.Count > 0)
        {
            string curr = queue.Dequeue();
            if (!directDeps.TryGetValue(curr, out var nexts)) continue;
            foreach (string nxt in nexts)
            {
                if (visited.Add(nxt))
                {
                    queue.Enqueue(nxt);
                    result.Add(nxt);
                }
            }
        }

        return result;
    }

    public static string NormalizeCabName(string raw)
    {
        string s = raw.Replace('\\', '/').Trim();
        if (s.StartsWith("archive:/", StringComparison.OrdinalIgnoreCase))
            s = s["archive:/".Length..];
        int slash = s.LastIndexOf('/');
        if (slash >= 0) s = s[(slash + 1)..];
        return s.ToLowerInvariant();
    }

    private static void MergeCatalog(
        ParsedCatalog parsed,
        Dictionary<string, List<CatalogAssetEntry>> targetEntries,
        Dictionary<string, HashSet<string>> targetDeps)
    {
        foreach (var (k, v) in parsed.ByBundleName)
        {
            if (!targetEntries.TryGetValue(k, out var list))
            {
                list = [];
                targetEntries[k] = list;
            }
            list.AddRange(v);
        }

        foreach (var (k, v) in parsed.BundleDependenciesByName)
        {
            if (!targetDeps.TryGetValue(k, out var set))
            {
                set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                targetDeps[k] = set;
            }
            foreach (string dep in v) set.Add(dep);
        }
    }
}
