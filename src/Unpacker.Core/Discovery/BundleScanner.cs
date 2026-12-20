using System.IO.Compression;
using System.Text;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.Discovery;

public sealed record DiscoveredBundleCandidate(
    string Id,
    string SourcePath,
    string RelativePath,
    string FileName,
    long FileSize,
    int HeaderOffset,
    byte[] PrefixBytes,
    string Magic,
    bool FromZip,
    string? ZipEntryPath
);

public sealed record DiscoveryReport(
    string InputPath,
    bool IsZipInput,
    bool IsSlowOrNetworkDrive,
    string DriveWarning,
    List<DiscoveredBundleCandidate> Bundles,
    List<LooseAudioEntry> LooseAudioFiles,
    List<string> CatalogPaths,
    List<(string ZipEntryName, byte[] Content)> ZipCatalogs,
    List<string> Warnings,
    List<LooseVideoEntry>? LooseVideoFiles = null
);

public static class BundleScanner
{
    private const int MagicScanWindowBytes = 4096;

    private static readonly (byte[] Bytes, string Name)[] UnityMagics =
    [
        ("UnityFS\0"u8.ToArray(), "UnityFS"),
        ("UnityWeb\0"u8.ToArray(), "UnityWeb"),
        ("UnityRaw\0"u8.ToArray(), "UnityRaw"),
        ("UnityArchive\0"u8.ToArray(), "UnityArchive"),
    ];

    private static readonly HashSet<string> SkipExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".png", ".jpg", ".jpeg", ".bmp", ".gif", ".webp", ".tga", ".psd", ".dds",
        ".wav", ".mp3", ".ogg", ".flac", ".m4a", ".aac",
        ".mp4", ".webm", ".mkv", ".avi", ".mov",
        ".txt", ".md", ".xml", ".csv", ".yaml", ".yml", ".ini", ".cfg", ".log",
        ".cs", ".py", ".js", ".ts", ".html", ".css", ".exe", ".dll", ".pdb", ".so", ".dylib",
        ".ttf", ".otf", ".woff", ".woff2", ".obj", ".fbx", ".glb", ".gltf", ".shader", ".meta",
        ".zip", ".7z", ".rar", ".tar", ".gz", ".hash"
    };

    private static readonly HashSet<string> LooseAudioExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".bnk", ".pck", ".wem"
    };

    private static readonly HashSet<string> LooseVideoExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".usm"
    };

    public static (bool IsNetwork, string Warning) CheckSlowDrive(string path)
    {
        try
        {
            string full = Path.GetFullPath(path);
            if (full.StartsWith(@"\\", StringComparison.Ordinal))
            {
                return (true, "源路径位于 UNC 网络共享路径，建议启用「本地暂存」以获得数倍解包提速。");
            }

            string? root = Path.GetPathRoot(full);
            if (!string.IsNullOrEmpty(root))
            {
                var drive = new DriveInfo(root);
                if (drive.DriveType == DriveType.Network)
                {
                    return (true, $"源路径位于网络映射盘 ({root.TrimEnd('\\')})，小文件随机读写较慢，建议先顺序缓存到本地临时盘再解包。");
                }
            }
        }
        catch
        {
            // Ignore drive inspection errors on virtual paths
        }
        return (false, "");
    }

    public static (int Offset, string Magic)? FindUnityBundleMagic(ReadOnlySpan<byte> head)
    {
        foreach (var (magicBytes, magicName) in UnityMagics)
        {
            int idx = head.IndexOf(magicBytes);
            if (idx >= 0)
            {
                return (idx, magicName);
            }
        }
        return null;
    }

    public static DiscoveryReport Scan(
        string inputPath,
        CancellationToken ct = default,
        Action<string, int, int, int>? onFileVisited = null)
    {
        if (string.IsNullOrWhiteSpace(inputPath))
            throw new ArgumentException("Input path cannot be empty.", nameof(inputPath));

        string fullPath = Path.GetFullPath(inputPath);
        var (isNet, driveWarn) = CheckSlowDrive(fullPath);
        var bundles = new List<DiscoveredBundleCandidate>();
        var looseAudio = new List<LooseAudioEntry>();
        var looseVideo = new List<LooseVideoEntry>();
        var catalogPaths = new List<string>();
        var zipCatalogs = new List<(string, byte[])>();
        var warnings = new List<string>();

        if (File.Exists(fullPath) && fullPath.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
        {
            ScanZip(fullPath, bundles, looseAudio, looseVideo, zipCatalogs, warnings, ct, onFileVisited);
            return new DiscoveryReport(fullPath, true, isNet, driveWarn, bundles, looseAudio, catalogPaths, zipCatalogs, warnings, looseVideo);
        }

        if (File.Exists(fullPath))
        {
            // Single bundle, audio, or USM video file selected directly — bypass extension skip list so disguised bundles still open
            string parent = Path.GetDirectoryName(fullPath) ?? fullPath;
            onFileVisited?.Invoke(Path.GetFileName(fullPath), 1, 1, 0);
            InspectDiskFile(fullPath, parent, bundles, looseAudio, looseVideo, catalogPaths, warnings, singleFileMode: true);
            if (bundles.Count == 0 && looseAudio.Count == 0 && looseVideo.Count == 0 && catalogPaths.Count == 0)
            {
                warnings.Add($"文件 \"{Path.GetFileName(fullPath)}\" 前 {MagicScanWindowBytes} 字节内未检测到 Unity AssetBundle 文件头 (UnityFS/UnityWeb/UnityRaw)、Wwise 音频 (.bnk/.pck/.wem) 或 CRI USM 视频 (.usm)。");
            }
            return new DiscoveryReport(fullPath, false, isNet, driveWarn, bundles, looseAudio, catalogPaths, zipCatalogs, warnings, looseVideo);
        }

        if (!Directory.Exists(fullPath))
            throw new DirectoryNotFoundException($"Input path does not exist: {fullPath}");

        var enumOpts = new EnumerationOptions
        {
            RecurseSubdirectories = true,
            IgnoreInaccessible = true,
            AttributesToSkip = FileAttributes.ReparsePoint
        };

        int visited = 0;
        long lastTick = 0;
        foreach (string file in Directory.EnumerateFiles(fullPath, "*", enumOpts))
        {
            ct.ThrowIfCancellationRequested();
            InspectDiskFile(file, fullPath, bundles, looseAudio, looseVideo, catalogPaths, warnings);
            visited++;
            if (onFileVisited is not null)
            {
                long now = Environment.TickCount64;
                if (visited == 1 || visited % 64 == 0 || now - lastTick >= 140)
                {
                    lastTick = now;
                    string rel = Path.GetRelativePath(fullPath, file).Replace('\\', '/');
                    onFileVisited(rel, visited, 0, bundles.Count);
                }
            }
        }

        return new DiscoveryReport(fullPath, false, isNet, driveWarn, bundles, looseAudio, catalogPaths, zipCatalogs, warnings, looseVideo);
    }

    private static void InspectDiskFile(
        string file,
        string rootDir,
        List<DiscoveredBundleCandidate> bundles,
        List<LooseAudioEntry> looseAudio,
        List<LooseVideoEntry> looseVideo,
        List<string> catalogPaths,
        List<string> warnings,
        bool singleFileMode = false)
    {
        string name = Path.GetFileName(file);
        string ext = Path.GetExtension(name);
        string rel = Path.GetRelativePath(rootDir, file).Replace('\\', '/');

        if (name.StartsWith("catalog", StringComparison.OrdinalIgnoreCase) && ext.Equals(".json", StringComparison.OrdinalIgnoreCase))
        {
            catalogPaths.Add(file);
            return;
        }

        if (LooseAudioExtensions.Contains(ext))
        {
            try
            {
                var fi = new FileInfo(file);
                if (fi.Length > 16)
                {
                    looseAudio.Add(new LooseAudioEntry(file, rel, name, ext.ToLowerInvariant(), fi.Length));
                }
            }
            catch (Exception ex)
            {
                warnings.Add($"Skip audio {rel}: {ex.Message}");
            }
            return;
        }

        if (LooseVideoExtensions.Contains(ext))
        {
            try
            {
                var fi = new FileInfo(file);
                if (fi.Length >= 32)
                {
                    looseVideo.Add(new LooseVideoEntry(file, rel, name, ext.ToLowerInvariant(), fi.Length));
                }
            }
            catch (Exception ex)
            {
                warnings.Add($"Skip video {rel}: {ex.Message}");
            }
            return;
        }

        if (!singleFileMode && !string.IsNullOrEmpty(ext) && SkipExtensions.Contains(ext))
            return;

        try
        {
            var fi = new FileInfo(file);
            if (fi.Length < 32) return;

            byte[] buf = new byte[(int)Math.Min(MagicScanWindowBytes, fi.Length)];
            using (var fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                int read = fs.Read(buf, 0, buf.Length);
                var match = FindUnityBundleMagic(buf.AsSpan(0, read));
                if (match is null) return;

                byte[] prefix = match.Value.Offset > 0 ? buf[..match.Value.Offset] : [];
                string id = MakeStableId(rel);
                bundles.Add(new DiscoveredBundleCandidate(
                    Id: id,
                    SourcePath: file,
                    RelativePath: rel,
                    FileName: name,
                    FileSize: fi.Length,
                    HeaderOffset: match.Value.Offset,
                    PrefixBytes: prefix,
                    Magic: match.Value.Magic,
                    FromZip: false,
                    ZipEntryPath: null
                ));
            }
        }
        catch (Exception ex)
        {
            warnings.Add($"Failed to inspect {rel}: {ex.Message}");
        }
    }

    private static void ScanZip(
        string zipPath,
        List<DiscoveredBundleCandidate> bundles,
        List<LooseAudioEntry> looseAudio,
        List<LooseVideoEntry> looseVideo,
        List<(string, byte[])> zipCatalogs,
        List<string> warnings,
        CancellationToken ct,
        Action<string, int, int, int>? onFileVisited = null)
    {
        using var archive = ZipFile.OpenRead(zipPath);
        byte[] buf = new byte[MagicScanWindowBytes];
        int totalEntries = archive.Entries.Count;
        int visited = 0;
        long lastTick = 0;

        foreach (var entry in archive.Entries)
        {
            ct.ThrowIfCancellationRequested();
            visited++;
            if (onFileVisited is not null)
            {
                long now = Environment.TickCount64;
                if (visited == 1 || visited % 40 == 0 || visited == totalEntries || now - lastTick >= 140)
                {
                    lastTick = now;
                    onFileVisited(entry.FullName.Replace('\\', '/'), visited, totalEntries, bundles.Count);
                }
            }
            if (entry.Length < 16 || entry.FullName.EndsWith('/')) continue;

            string name = Path.GetFileName(entry.FullName);
            string ext = Path.GetExtension(name);
            string rel = entry.FullName.Replace('\\', '/');

            if (name.StartsWith("catalog", StringComparison.OrdinalIgnoreCase) && ext.Equals(".json", StringComparison.OrdinalIgnoreCase))
            {
                using var ms = new MemoryStream();
                using var es = entry.Open();
                es.CopyTo(ms);
                zipCatalogs.Add((rel, ms.ToArray()));
                continue;
            }

            if (LooseAudioExtensions.Contains(ext))
            {
                looseAudio.Add(new LooseAudioEntry(zipPath, rel, name, ext.ToLowerInvariant(), entry.Length));
                continue;
            }

            if (LooseVideoExtensions.Contains(ext))
            {
                if (entry.Length >= 32)
                    looseVideo.Add(new LooseVideoEntry(zipPath, rel, name, ext.ToLowerInvariant(), entry.Length));
                continue;
            }

            if (!string.IsNullOrEmpty(ext) && SkipExtensions.Contains(ext))
                continue;

            try
            {
                using var es = entry.Open();
                int totalRead = 0;
                int target = (int)Math.Min(MagicScanWindowBytes, entry.Length);
                while (totalRead < target)
                {
                    int r = es.Read(buf, totalRead, target - totalRead);
                    if (r <= 0) break;
                    totalRead += r;
                }

                var match = FindUnityBundleMagic(buf.AsSpan(0, totalRead));
                if (match is null) continue;

                byte[] prefix = match.Value.Offset > 0 ? buf[..match.Value.Offset] : [];
                bundles.Add(new DiscoveredBundleCandidate(
                    Id: MakeStableId(rel),
                    SourcePath: zipPath,
                    RelativePath: rel,
                    FileName: name,
                    FileSize: entry.Length,
                    HeaderOffset: match.Value.Offset,
                    PrefixBytes: prefix,
                    Magic: match.Value.Magic,
                    FromZip: true,
                    ZipEntryPath: entry.FullName
                ));
            }
            catch (Exception ex)
            {
                warnings.Add($"Zip entry {rel}: {ex.Message}");
            }
        }
    }

    public static string MakeStableId(string relativePath)
    {
        // Deterministic short hex ID derived from relative path
        uint hash = 2166136261u;
        foreach (byte b in Encoding.UTF8.GetBytes(relativePath.ToLowerInvariant()))
        {
            hash = (hash ^ b) * 16777619u;
        }
        return $"{hash:x8}_{Path.GetFileNameWithoutExtension(relativePath)}";
    }

    public static string? FormatPrefixAscii(byte[] prefix)
    {
        if (prefix.Length == 0) return null;
        var sb = new StringBuilder(prefix.Length);
        foreach (byte b in prefix)
        {
            sb.Append(b is >= 32 and <= 126 ? (char)b : '.');
        }
        return sb.ToString();
    }
}
