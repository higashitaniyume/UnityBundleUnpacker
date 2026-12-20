using System.Text;
using System.Text.Json;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.Browsing;

/// <summary>
/// Persists and merges per-bundle provenance records (&lt;outputDir&gt;/bundle_outputs.json)
/// so the UI can display unpacked status badges and jump directly from any source bundle
/// to its exported assets in the output tree.
/// </summary>
public static class BundleOutputIndexStore
{
    public const string IndexFileName = "bundle_outputs.json";
    public const int MaxTrackedFilesPerBundle = 500;

    private static readonly Lock Gate = new();

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    public static string GetIndexPath(string outputDir) => Path.Combine(outputDir, IndexFileName);

    public static BundleOutputIndex Load(string outputDir, bool verifyExistsOnDisk = false)
    {
        if (string.IsNullOrWhiteSpace(outputDir) || !Directory.Exists(outputDir))
            return new BundleOutputIndex();

        string path = GetIndexPath(outputDir);
        if (!File.Exists(path))
            return new BundleOutputIndex();

        BundleOutputIndex? loaded;
        lock (Gate)
        {
            try
            {
                string raw = File.ReadAllText(path, Encoding.UTF8);
                loaded = JsonSerializer.Deserialize<BundleOutputIndex>(raw, JsonOpts);
            }
            catch
            {
                return new BundleOutputIndex();
            }
        }

        if (loaded is null) return new BundleOutputIndex();
        loaded.Bundles ??= [];

        if (!verifyExistsOnDisk)
            return loaded;

        var verified = new List<BundleOutputRecord>(loaded.Bundles.Count);
        foreach (var rec in loaded.Bundles)
        {
            verified.Add(VerifyRecordOnDisk(outputDir, rec));
        }
        return new BundleOutputIndex
        {
            SchemaVersion = loaded.SchemaVersion,
            UpdatedUtc = loaded.UpdatedUtc,
            Bundles = verified
        };
    }

    public static BundleOutputIndex MergeAndSave(string outputDir, IReadOnlyList<BundleOutputRecord> incoming)
    {
        if (string.IsNullOrWhiteSpace(outputDir) || incoming.Count == 0)
            return Load(outputDir);

        Directory.CreateDirectory(outputDir);
        lock (Gate)
        {
            var existing = LoadUnlocked(outputDir);
            var list = new List<BundleOutputRecord>(existing.Bundles);
            var bySource = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var byRel = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);

            for (int i = 0; i < list.Count; i++)
            {
                IndexLookupEntry(list[i], i, bySource, byRel);
            }

            foreach (var inc in incoming)
            {
                int matchIdx = FindMatchIndex(inc, bySource, byRel);
                if (matchIdx >= 0)
                {
                    list[matchIdx] = MergeRecord(outputDir, list[matchIdx], inc);
                    IndexLookupEntry(list[matchIdx], matchIdx, bySource, byRel);
                }
                else
                {
                    int newIdx = list.Count;
                    list.Add(NormalizeRecord(inc));
                    IndexLookupEntry(list[newIdx], newIdx, bySource, byRel);
                }
            }

            var updated = new BundleOutputIndex
            {
                SchemaVersion = 1,
                UpdatedUtc = DateTime.UtcNow.ToString("O"),
                Bundles = list
            };
            SaveUnlocked(outputDir, updated);
            return updated;
        }
    }

    /// <summary>
    /// Links newly decoded Wwise WAV tracks back to whichever bundle extracted the originating .bnk file.
    /// </summary>
    public static void AttachDecodedWwiseTracks(string outputDir, IReadOnlyList<AudioTrackManifestEntry> tracks)
    {
        if (string.IsNullOrWhiteSpace(outputDir) || tracks.Count == 0) return;

        var okTracks = tracks
            .Where(t => t.Success && !string.IsNullOrWhiteSpace(t.OutputRelativePath) && !string.IsNullOrWhiteSpace(t.SourceBankOrFile))
            .ToList();
        if (okTracks.Count == 0) return;

        lock (Gate)
        {
            var index = LoadUnlocked(outputDir);
            if (index.Bundles.Count == 0) return;

            var byBankRel = new Dictionary<string, List<AudioTrackManifestEntry>>(StringComparer.OrdinalIgnoreCase);
            var byBankName = new Dictionary<string, List<AudioTrackManifestEntry>>(StringComparer.OrdinalIgnoreCase);
            string fullOut = Path.GetFullPath(outputDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                + Path.DirectorySeparatorChar;

            foreach (var tr in okTracks)
            {
                string src = tr.SourceBankOrFile;
                string bankFileName = Path.GetFileName(src);
                if (!string.IsNullOrWhiteSpace(bankFileName))
                {
                    if (!byBankName.TryGetValue(bankFileName, out var listByName))
                    {
                        listByName = [];
                        byBankName[bankFileName] = listByName;
                    }
                    listByName.Add(tr);
                }

                string normRel = src.Replace('\\', '/');
                if (Path.IsPathRooted(src))
                {
                    string fullSrc = Path.GetFullPath(src);
                    if (fullSrc.StartsWith(fullOut, StringComparison.OrdinalIgnoreCase))
                        normRel = Path.GetRelativePath(outputDir, fullSrc).Replace('\\', '/');
                }

                if (!byBankRel.TryGetValue(normRel, out var listByRel))
                {
                    listByRel = [];
                    byBankRel[normRel] = listByRel;
                }
                listByRel.Add(tr);
            }

            bool changed = false;
            for (int i = 0; i < index.Bundles.Count; i++)
            {
                var rec = index.Bundles[i];
                var matchedTracks = new List<AudioTrackManifestEntry>();
                var seenTrackPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                foreach (string file in rec.OutputFiles)
                {
                    if (!file.EndsWith(".bnk", StringComparison.OrdinalIgnoreCase)) continue;
                    string norm = file.Replace('\\', '/');
                    if (byBankRel.TryGetValue(norm, out var relMatches))
                    {
                        foreach (var m in relMatches)
                            if (seenTrackPaths.Add(m.OutputRelativePath)) matchedTracks.Add(m);
                    }
                    else
                    {
                        string fname = Path.GetFileName(norm);
                        if (byBankName.TryGetValue(fname, out var nameMatches))
                        {
                            foreach (var m in nameMatches)
                                if (seenTrackPaths.Add(m.OutputRelativePath)) matchedTracks.Add(m);
                        }
                    }
                }

                if (matchedTracks.Count == 0) continue;

                var mergedFiles = new List<string>(rec.OutputFiles);
                var existingFiles = new HashSet<string>(mergedFiles, StringComparer.OrdinalIgnoreCase);
                var mergedDirs = new List<string>(rec.OutputDirs);
                var existingDirs = new HashSet<string>(mergedDirs, StringComparer.OrdinalIgnoreCase);
                bool truncated = rec.OutputFilesTruncated;
                int added = 0;

                foreach (var tr in matchedTracks)
                {
                    string wavRel = tr.OutputRelativePath.Replace('\\', '/');
                    AddParentDir(wavRel, mergedDirs, existingDirs);
                    if (existingFiles.Add(wavRel))
                    {
                        added++;
                        if (mergedFiles.Count < MaxTrackedFilesPerBundle)
                            mergedFiles.Add(wavRel);
                        else
                            truncated = true;
                    }
                }

                if (added == 0) continue;

                var mergedCounts = new Dictionary<string, int>(rec.ExportedCounts, StringComparer.Ordinal);
                mergedCounts["WwiseDecoded(.wav)"] = mergedCounts.GetValueOrDefault("WwiseDecoded(.wav)") + added;

                index.Bundles[i] = rec with
                {
                    LastUnpackedUtc = DateTime.UtcNow.ToString("O"),
                    ExportedCount = truncated ? rec.ExportedCount + added : mergedFiles.Count,
                    ExportedCounts = mergedCounts,
                    OutputDirs = mergedDirs,
                    OutputFiles = mergedFiles,
                    OutputFilesTruncated = truncated
                };
                changed = true;
            }

            if (changed)
            {
                index.UpdatedUtc = DateTime.UtcNow.ToString("O");
                SaveUnlocked(outputDir, index);
            }
        }
    }

    /// <summary>
    /// Links newly transcoded CRI USM (.mp4 / .webm) videos back to whichever bundle extracted the originating .usm file.
    /// </summary>
    public static void AttachDecodedUsmVideos(string outputDir, IReadOnlyList<VideoTranscodeManifestEntry> tracks)
    {
        if (string.IsNullOrWhiteSpace(outputDir) || tracks.Count == 0) return;

        var okTracks = tracks
            .Where(t => t.Success && !string.IsNullOrWhiteSpace(t.OutputRelativePath) && !string.IsNullOrWhiteSpace(t.SourceUsmFile))
            .ToList();
        if (okTracks.Count == 0) return;

        lock (Gate)
        {
            var index = LoadUnlocked(outputDir);
            if (index.Bundles.Count == 0) return;

            var byUsmRel = new Dictionary<string, List<VideoTranscodeManifestEntry>>(StringComparer.OrdinalIgnoreCase);
            var byUsmName = new Dictionary<string, List<VideoTranscodeManifestEntry>>(StringComparer.OrdinalIgnoreCase);
            string fullOut = Path.GetFullPath(outputDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                + Path.DirectorySeparatorChar;

            foreach (var tr in okTracks)
            {
                string src = tr.SourceUsmFile;
                string usmFileName = Path.GetFileName(src);
                if (!string.IsNullOrWhiteSpace(usmFileName))
                {
                    if (!byUsmName.TryGetValue(usmFileName, out var listByName))
                    {
                        listByName = [];
                        byUsmName[usmFileName] = listByName;
                    }
                    listByName.Add(tr);
                }

                string normRel = src.Replace('\\', '/');
                if (Path.IsPathRooted(src))
                {
                    string fullSrc = Path.GetFullPath(src);
                    if (fullSrc.StartsWith(fullOut, StringComparison.OrdinalIgnoreCase))
                        normRel = Path.GetRelativePath(outputDir, fullSrc).Replace('\\', '/');
                }

                if (!byUsmRel.TryGetValue(normRel, out var listByRel))
                {
                    listByRel = [];
                    byUsmRel[normRel] = listByRel;
                }
                listByRel.Add(tr);
            }

            bool changed = false;
            for (int i = 0; i < index.Bundles.Count; i++)
            {
                var rec = index.Bundles[i];
                var matchedTracks = new List<VideoTranscodeManifestEntry>();
                var seenTrackPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                foreach (string file in rec.OutputFiles)
                {
                    if (!file.EndsWith(".usm", StringComparison.OrdinalIgnoreCase)) continue;
                    string norm = file.Replace('\\', '/');
                    if (byUsmRel.TryGetValue(norm, out var relMatches))
                    {
                        foreach (var m in relMatches)
                            if (seenTrackPaths.Add(m.OutputRelativePath)) matchedTracks.Add(m);
                    }
                    else
                    {
                        string fname = Path.GetFileName(norm);
                        if (byUsmName.TryGetValue(fname, out var nameMatches))
                        {
                            foreach (var m in nameMatches)
                                if (seenTrackPaths.Add(m.OutputRelativePath)) matchedTracks.Add(m);
                        }
                    }
                }

                if (matchedTracks.Count == 0) continue;

                var mergedFiles = new List<string>(rec.OutputFiles);
                var existingFiles = new HashSet<string>(mergedFiles, StringComparer.OrdinalIgnoreCase);
                var mergedDirs = new List<string>(rec.OutputDirs);
                var existingDirs = new HashSet<string>(mergedDirs, StringComparer.OrdinalIgnoreCase);
                bool truncated = rec.OutputFilesTruncated;
                int added = 0;

                foreach (var tr in matchedTracks)
                {
                    string vidRel = tr.OutputRelativePath.Replace('\\', '/');
                    AddParentDir(vidRel, mergedDirs, existingDirs);
                    if (existingFiles.Add(vidRel))
                    {
                        added++;
                        if (mergedFiles.Count < MaxTrackedFilesPerBundle)
                            mergedFiles.Add(vidRel);
                        else
                            truncated = true;
                    }
                }

                if (added == 0) continue;

                var mergedCounts = new Dictionary<string, int>(rec.ExportedCounts, StringComparer.Ordinal);
                mergedCounts["UsmDecoded(.mp4/.webm)"] = mergedCounts.GetValueOrDefault("UsmDecoded(.mp4/.webm)") + added;

                index.Bundles[i] = rec with
                {
                    LastUnpackedUtc = DateTime.UtcNow.ToString("O"),
                    ExportedCount = truncated ? rec.ExportedCount + added : mergedFiles.Count,
                    ExportedCounts = mergedCounts,
                    OutputDirs = mergedDirs,
                    OutputFiles = mergedFiles,
                    OutputFilesTruncated = truncated
                };
                changed = true;
            }

            if (changed)
            {
                index.UpdatedUtc = DateTime.UtcNow.ToString("O");
                SaveUnlocked(outputDir, index);
            }
        }
    }

    public static void UpdateRenamedFile(string outputDir, string oldRelativePath, string newRelativePath)
    {
        if (string.IsNullOrWhiteSpace(outputDir) ||
            string.IsNullOrWhiteSpace(oldRelativePath) ||
            string.IsNullOrWhiteSpace(newRelativePath))
            return;

        string oldNorm = oldRelativePath.Replace('\\', '/');
        string newNorm = newRelativePath.Replace('\\', '/');

        lock (Gate)
        {
            var index = LoadUnlocked(outputDir);
            if (index.Bundles.Count == 0) return;

            bool changed = false;
            for (int i = 0; i < index.Bundles.Count; i++)
            {
                var rec = index.Bundles[i];
                bool recChanged = false;
                var files = new List<string>(rec.OutputFiles.Count);
                foreach (string f in rec.OutputFiles)
                {
                    if (f.Replace('\\', '/').Equals(oldNorm, StringComparison.OrdinalIgnoreCase))
                    {
                        files.Add(newNorm);
                        recChanged = true;
                    }
                    else
                    {
                        files.Add(f);
                    }
                }

                if (recChanged)
                {
                    index.Bundles[i] = rec with { OutputFiles = files };
                    changed = true;
                }
            }

            if (changed)
            {
                index.UpdatedUtc = DateTime.UtcNow.ToString("O");
                SaveUnlocked(outputDir, index);
            }
        }
    }

    private static BundleOutputIndex LoadUnlocked(string outputDir)
    {
        string path = GetIndexPath(outputDir);
        if (!File.Exists(path)) return new BundleOutputIndex();
        try
        {
            string raw = File.ReadAllText(path, Encoding.UTF8);
            var loaded = JsonSerializer.Deserialize<BundleOutputIndex>(raw, JsonOpts);
            if (loaded is not null)
            {
                loaded.Bundles ??= [];
                return loaded;
            }
        }
        catch
        {
            // Corrupted index falls back cleanly to empty
        }
        return new BundleOutputIndex();
    }

    private static void SaveUnlocked(string outputDir, BundleOutputIndex index)
    {
        string path = GetIndexPath(outputDir);
        string tmp = path + ".tmp";
        string json = JsonSerializer.Serialize(index, JsonOpts);
        File.WriteAllText(tmp, json, new UTF8Encoding(false));
        File.Move(tmp, path, overwrite: true);
    }

    private static void IndexLookupEntry(
        BundleOutputRecord rec,
        int idx,
        Dictionary<string, int> bySource,
        Dictionary<string, int> byRel)
    {
        string normSrc = NormalizeSourceKey(rec.SourcePath);
        if (!string.IsNullOrEmpty(normSrc))
            bySource[normSrc] = idx;

        string normRel = NormalizeRelKey(rec.RelativePath);
        if (!string.IsNullOrEmpty(normRel))
            byRel[normRel] = idx;
    }

    private static int FindMatchIndex(
        BundleOutputRecord inc,
        Dictionary<string, int> bySource,
        Dictionary<string, int> byRel)
    {
        string normSrc = NormalizeSourceKey(inc.SourcePath);
        if (!string.IsNullOrEmpty(normSrc) && bySource.TryGetValue(normSrc, out int srcIdx))
            return srcIdx;

        string normRel = NormalizeRelKey(inc.RelativePath);
        if (!string.IsNullOrEmpty(normRel) && byRel.TryGetValue(normRel, out int relIdx))
            return relIdx;

        return -1;
    }

    private static BundleOutputRecord MergeRecord(string outputDir, BundleOutputRecord prev, BundleOutputRecord inc)
    {
        var livePrev = VerifyRecordOnDisk(outputDir, prev);

        // If a later filtered pass (e.g. Audio-only) exported 0 files for a bundle that already
        // has live exported assets on disk, preserve the existing outputs instead of erasing them.
        if (inc.ExportedCount == 0 && livePrev.ExportedCount > 0)
        {
            return livePrev with
            {
                BundleId = !string.IsNullOrWhiteSpace(inc.BundleId) ? inc.BundleId : livePrev.BundleId,
                SourcePath = !string.IsNullOrWhiteSpace(inc.SourcePath) ? inc.SourcePath : livePrev.SourcePath,
                RelativePath = !string.IsNullOrWhiteSpace(inc.RelativePath) ? inc.RelativePath : livePrev.RelativePath,
                ObjectTypes = inc.ObjectTypes.Count > 0 ? inc.ObjectTypes : livePrev.ObjectTypes,
                LastUnpackedUtc = inc.LastUnpackedUtc
            };
        }

        var mergedFiles = new List<string>(livePrev.OutputFiles.Count + inc.OutputFiles.Count);
        var seenFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var mergedDirs = new List<string>(livePrev.OutputDirs.Count + inc.OutputDirs.Count);
        var seenDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        bool truncated = livePrev.OutputFilesTruncated || inc.OutputFilesTruncated;

        void AddFile(string raw)
        {
            string norm = raw.Replace('\\', '/');
            AddParentDir(norm, mergedDirs, seenDirs);
            if (!seenFiles.Add(norm)) return;
            if (mergedFiles.Count < MaxTrackedFilesPerBundle)
                mergedFiles.Add(norm);
            else
                truncated = true;
        }

        foreach (string d in livePrev.OutputDirs)
        {
            string normD = d.Replace('\\', '/').Trim('/');
            if (!string.IsNullOrEmpty(normD) && seenDirs.Add(normD)) mergedDirs.Add(normD);
        }
        foreach (string d in inc.OutputDirs)
        {
            string normD = d.Replace('\\', '/').Trim('/');
            if (!string.IsNullOrEmpty(normD) && seenDirs.Add(normD)) mergedDirs.Add(normD);
        }
        foreach (string f in livePrev.OutputFiles) AddFile(f);
        foreach (string f in inc.OutputFiles) AddFile(f);

        var mergedTypes = new List<string>(livePrev.ExportTypesUsed);
        var seenTypes = new HashSet<string>(mergedTypes, StringComparer.OrdinalIgnoreCase);
        foreach (string t in inc.ExportTypesUsed)
        {
            if (seenTypes.Add(t)) mergedTypes.Add(t);
        }

        var mergedCounts = new Dictionary<string, int>(livePrev.ExportedCounts, StringComparer.Ordinal);
        foreach (var (k, v) in inc.ExportedCounts)
        {
            mergedCounts[k] = Math.Max(mergedCounts.GetValueOrDefault(k), v);
        }

        int finalCount = !truncated
            ? mergedFiles.Count
            : Math.Max(Math.Max(livePrev.ExportedCount, inc.ExportedCount), mergedFiles.Count);

        return new BundleOutputRecord(
            BundleId: !string.IsNullOrWhiteSpace(inc.BundleId) ? inc.BundleId : livePrev.BundleId,
            SourcePath: !string.IsNullOrWhiteSpace(inc.SourcePath) ? inc.SourcePath : livePrev.SourcePath,
            RelativePath: !string.IsNullOrWhiteSpace(inc.RelativePath) ? inc.RelativePath : livePrev.RelativePath,
            BundleName: !string.IsNullOrWhiteSpace(inc.BundleName) ? inc.BundleName : livePrev.BundleName,
            LastUnpackedUtc: inc.LastUnpackedUtc,
            ExportTypesUsed: mergedTypes,
            ExportedCount: finalCount,
            ExportedCounts: mergedCounts,
            ObjectTypes: inc.ObjectTypes.Count > 0 ? inc.ObjectTypes : livePrev.ObjectTypes,
            OutputDirs: mergedDirs,
            OutputFiles: mergedFiles,
            OutputFilesTruncated: truncated
        );
    }

    private static BundleOutputRecord NormalizeRecord(BundleOutputRecord rec)
    {
        var dirs = new List<string>();
        var seenDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var files = new List<string>();
        var seenFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        bool truncated = rec.OutputFilesTruncated;

        foreach (string d in rec.OutputDirs)
        {
            string normD = d.Replace('\\', '/').Trim('/');
            if (!string.IsNullOrEmpty(normD) && seenDirs.Add(normD)) dirs.Add(normD);
        }
        foreach (string f in rec.OutputFiles)
        {
            string normF = f.Replace('\\', '/');
            AddParentDir(normF, dirs, seenDirs);
            if (!seenFiles.Add(normF)) continue;
            if (files.Count < MaxTrackedFilesPerBundle) files.Add(normF);
            else truncated = true;
        }

        return rec with
        {
            OutputDirs = dirs,
            OutputFiles = files,
            OutputFilesTruncated = truncated
        };
    }

    private static BundleOutputRecord VerifyRecordOnDisk(string outputDir, BundleOutputRecord rec)
    {
        if (rec.ExportedCount <= 0 && rec.OutputFiles.Count == 0)
            return rec;

        string rootFull = Path.GetFullPath(outputDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
            + Path.DirectorySeparatorChar;

        var liveFiles = new List<string>(rec.OutputFiles.Count);
        foreach (string rel in rec.OutputFiles)
        {
            string full = Path.GetFullPath(Path.Combine(outputDir, rel.Replace('/', Path.DirectorySeparatorChar)));
            if (full.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase) && File.Exists(full))
            {
                liveFiles.Add(rel.Replace('\\', '/'));
            }
        }

        var liveDirs = new List<string>(rec.OutputDirs.Count);
        foreach (string dir in rec.OutputDirs)
        {
            string full = Path.GetFullPath(Path.Combine(outputDir, dir.Replace('/', Path.DirectorySeparatorChar)));
            if (full.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase) && Directory.Exists(full))
            {
                liveDirs.Add(dir.Replace('\\', '/'));
            }
        }

        int liveCount = rec.OutputFilesTruncated
            ? (liveFiles.Count > 0 || liveDirs.Count > 0 ? Math.Max(rec.ExportedCount, liveFiles.Count) : 0)
            : liveFiles.Count;

        return rec with
        {
            ExportedCount = liveCount,
            OutputFiles = liveFiles,
            OutputDirs = liveDirs
        };
    }

    private static void AddParentDir(string relPosix, List<string> dirs, HashSet<string> seenDirs)
    {
        int slash = relPosix.LastIndexOf('/');
        if (slash <= 0) return;
        string dir = relPosix[..slash];
        if (seenDirs.Add(dir)) dirs.Add(dir);
    }

    private static string NormalizeSourceKey(string? sourcePath)
    {
        if (string.IsNullOrWhiteSpace(sourcePath)) return "";
        if (sourcePath.Contains("ubu_stage_", StringComparison.OrdinalIgnoreCase)) return "";
        try
        {
            return Path.GetFullPath(sourcePath.Trim());
        }
        catch
        {
            return sourcePath.Trim();
        }
    }

    private static string NormalizeRelKey(string? relPath)
        => string.IsNullOrWhiteSpace(relPath) ? "" : relPath.Trim().Replace('\\', '/');
}
