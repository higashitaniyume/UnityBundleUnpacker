using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using UnityBundleUnpacker.Core.Abstractions;

namespace UnityBundleUnpacker.Core.Workspace;

/// <summary>
/// Manages self-contained project workspaces (ubu.json / udu.json manifest + output/, logs/, cache/).
/// Enforces clean empty-directory initialization so source game folders are never polluted.
/// </summary>
public sealed partial class WorkspaceService : IWorkspaceService
{
    public const string CanonicalManifestFileName = "ubu.json";

    public static readonly string[] RecognizedManifestFileNames =
    [
        "ubu.json",
        "udu.json",
        "workspace.ubu.json"
    ];

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly Lock _gate = new();

    [GeneratedRegex(@"[<>:""/\\|?*\x00-\x1f]")]
    private static partial Regex InvalidNameCharsRegex();

    public bool IsWorkspaceManifestFile(string path)
    {
        if (string.IsNullOrWhiteSpace(path)) return false;
        string name = Path.GetFileName(path.Trim().Trim('"'));
        return RecognizedManifestFileNames.Any(m => name.Equals(m, StringComparison.OrdinalIgnoreCase));
    }

    public string? FindManifestInDirectory(string dirPath)
    {
        if (string.IsNullOrWhiteSpace(dirPath) || !Directory.Exists(dirPath)) return null;
        foreach (string name in RecognizedManifestFileNames)
        {
            string candidate = Path.Combine(dirPath, name);
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    public WorkspaceDirectoryCheck InspectDirectory(string dirPath)
    {
        string cleaned = (dirPath ?? "").Trim().Trim('"');
        string suggested = $"Workspace_{DateTime.Now:yyyyMMdd_HHmmss}";
        if (string.IsNullOrWhiteSpace(cleaned))
        {
            return new WorkspaceDirectoryCheck("", false, true, false, null, 0, suggested);
        }

        string full = Path.GetFullPath(cleaned);
        if (File.Exists(full))
        {
            if (IsWorkspaceManifestFile(full))
            {
                string parent = Path.GetDirectoryName(full) ?? full;
                return new WorkspaceDirectoryCheck(parent, true, false, true, full, 1, suggested);
            }
            string parentDir = Path.GetDirectoryName(full) ?? full;
            full = parentDir;
        }

        if (!Directory.Exists(full))
        {
            return new WorkspaceDirectoryCheck(full, false, true, false, null, 0, suggested);
        }

        string? existingManifest = FindManifestInDirectory(full);
        int count = 0;
        try
        {
            foreach (string _ in Directory.EnumerateFileSystemEntries(full))
            {
                count++;
                if (count >= 1000) break;
            }
        }
        catch
        {
            count = 1;
        }

        return new WorkspaceDirectoryCheck(
            Path: full,
            Exists: true,
            IsEmpty: count == 0,
            IsExistingWorkspace: existingManifest is not null,
            ExistingManifestPath: existingManifest,
            EntryCount: count,
            SuggestedSubfolderName: suggested
        );
    }

    public WorkspaceInfo Create(
        string targetDir,
        string? workspaceName = null,
        string? subfolderName = null,
        WorkspaceUnpackConfig? initialConfig = null)
    {
        if (string.IsNullOrWhiteSpace(targetDir))
            throw new ArgumentException("请选择一个目录以创建工作区。", nameof(targetDir));

        string baseFull = Path.GetFullPath(targetDir.Trim().Trim('"'));
        string rootDir = baseFull;

        if (!string.IsNullOrWhiteSpace(subfolderName))
        {
            string cleanSub = SanitizeFolderSegment(subfolderName);
            if (string.IsNullOrWhiteSpace(cleanSub))
                throw new ArgumentException("子目录名称无效。", nameof(subfolderName));
            rootDir = Path.GetFullPath(Path.Combine(baseFull, cleanSub));
            string normBase = baseFull.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if (!rootDir.StartsWith(normBase, StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("子目录名称不能包含路径穿越符号。", nameof(subfolderName));
        }

        if (Directory.Exists(rootDir))
        {
            if (FindManifestInDirectory(rootDir) is not null)
                throw new InvalidOperationException("所选目录已经是一个工作区，请使用「打开工作区」。");

            if (Directory.EnumerateFileSystemEntries(rootDir).Any())
                throw new InvalidOperationException("所选目录不是空文件夹。请选择一个空文件夹，或在其中指定一个干净的子文件夹名称来创建工作区。");
        }

        string finalName = !string.IsNullOrWhiteSpace(workspaceName)
            ? workspaceName.Trim()
            : Path.GetFileName(rootDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
        if (string.IsNullOrWhiteSpace(finalName)) finalName = "Workspace";

        string nowUtc = DateTime.UtcNow.ToString("O");
        var manifest = new WorkspaceManifest
        {
            SchemaVersion = 1,
            Name = finalName,
            CreatedUtc = nowUtc,
            UpdatedUtc = nowUtc,
            OutputSubdir = "output",
            LogsSubdir = "logs",
            CacheSubdir = "cache",
            Config = initialConfig ?? new WorkspaceUnpackConfig()
        };

        Directory.CreateDirectory(rootDir);
        string outputDir = Path.Combine(rootDir, manifest.OutputSubdir);
        string logsDir = Path.Combine(rootDir, manifest.LogsSubdir);
        string cacheDir = Path.Combine(rootDir, manifest.CacheSubdir);
        Directory.CreateDirectory(outputDir);
        Directory.CreateDirectory(logsDir);
        Directory.CreateDirectory(cacheDir);

        string manifestPath = Path.Combine(rootDir, CanonicalManifestFileName);
        var info = new WorkspaceInfo(rootDir, manifestPath, outputDir, logsDir, cacheDir, manifest);
        SaveManifest(info);
        return info;
    }

    public WorkspaceInfo Open(string pathOrManifestFile)
    {
        if (string.IsNullOrWhiteSpace(pathOrManifestFile))
            throw new ArgumentException("请指定工作区文件夹或 ubu.json 文件路径。", nameof(pathOrManifestFile));

        string full = Path.GetFullPath(pathOrManifestFile.Trim().Trim('"'));
        string rootDir;
        string manifestPath;

        if (File.Exists(full))
        {
            if (!IsWorkspaceManifestFile(full) && !full.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("所选文件不是有效的工作区清单（ubu.json / udu.json）。");
            manifestPath = full;
            rootDir = Path.GetDirectoryName(full) ?? throw new InvalidOperationException("无法解析工作区根目录。");
        }
        else if (Directory.Exists(full))
        {
            rootDir = full;
            manifestPath = FindManifestInDirectory(rootDir)
                ?? throw new FileNotFoundException($"目录 \"{rootDir}\" 中未找到工作区清单文件（ubu.json / udu.json）。");
        }
        else
        {
            throw new FileNotFoundException($"路径不存在：{full}");
        }

        WorkspaceManifest manifest;
        try
        {
            string raw = File.ReadAllText(manifestPath, Encoding.UTF8);
            manifest = JsonSerializer.Deserialize<WorkspaceManifest>(raw, JsonOpts)
                ?? throw new InvalidDataException("工作区清单内容为空。");
        }
        catch (Exception ex) when (ex is JsonException or InvalidDataException)
        {
            throw new InvalidOperationException($"工作区清单文件格式无效 ({Path.GetFileName(manifestPath)}): {ex.Message}", ex);
        }

        if (string.IsNullOrWhiteSpace(manifest.Name))
            manifest.Name = Path.GetFileName(rootDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
        if (string.IsNullOrWhiteSpace(manifest.OutputSubdir)) manifest.OutputSubdir = "output";
        if (string.IsNullOrWhiteSpace(manifest.LogsSubdir)) manifest.LogsSubdir = "logs";
        if (string.IsNullOrWhiteSpace(manifest.CacheSubdir)) manifest.CacheSubdir = "cache";
        manifest.Config ??= new WorkspaceUnpackConfig();
        manifest.UpdatedUtc = DateTime.UtcNow.ToString("O");

        string outputDir = ResolveSafeSubdir(rootDir, manifest.OutputSubdir, "output");
        string logsDir = ResolveSafeSubdir(rootDir, manifest.LogsSubdir, "logs");
        string cacheDir = ResolveSafeSubdir(rootDir, manifest.CacheSubdir, "cache");
        Directory.CreateDirectory(outputDir);
        Directory.CreateDirectory(logsDir);
        Directory.CreateDirectory(cacheDir);

        var info = new WorkspaceInfo(rootDir, manifestPath, outputDir, logsDir, cacheDir, manifest);
        SaveManifest(info);
        return info;
    }

    public WorkspaceInfo SaveManifest(WorkspaceInfo workspace)
    {
        lock (_gate)
        {
            workspace.Manifest.UpdatedUtc = DateTime.UtcNow.ToString("O");
            Directory.CreateDirectory(workspace.RootDir);
            string tmp = workspace.ManifestPath + ".tmp";
            string json = JsonSerializer.Serialize(workspace.Manifest, JsonOpts);
            File.WriteAllText(tmp, json, new UTF8Encoding(false));
            File.Move(tmp, workspace.ManifestPath, overwrite: true);
            return workspace;
        }
    }

    public List<WorkspaceLogFileEntry> ListLogs(string logsDir)
    {
        if (string.IsNullOrWhiteSpace(logsDir) || !Directory.Exists(logsDir)) return [];
        return Directory.EnumerateFiles(logsDir, "*.log", SearchOption.TopDirectoryOnly)
            .Select(p =>
            {
                var fi = new FileInfo(p);
                return new WorkspaceLogFileEntry(fi.Name, fi.FullName, fi.Length, fi.LastWriteTimeUtc.ToString("O"));
            })
            .OrderByDescending(x => x.ModifiedUtc, StringComparer.Ordinal)
            .Take(50)
            .ToList();
    }

    public long ClearCache(string cacheDir)
    {
        if (string.IsNullOrWhiteSpace(cacheDir) || !Directory.Exists(cacheDir)) return 0;
        long freed = 0;
        foreach (string entry in Directory.EnumerateFileSystemEntries(cacheDir))
        {
            try
            {
                if (Directory.Exists(entry))
                {
                    foreach (string f in Directory.EnumerateFiles(entry, "*", SearchOption.AllDirectories))
                    {
                        try { freed += new FileInfo(f).Length; } catch { }
                    }
                    Directory.Delete(entry, recursive: true);
                }
                else if (File.Exists(entry))
                {
                    freed += new FileInfo(entry).Length;
                    File.Delete(entry);
                }
            }
            catch
            {
                // skip locked temp files
            }
        }
        return freed;
    }

    public StreamWriter CreateTaskLogWriter(string logsDir, string taskKind, out string logFilePath)
    {
        Directory.CreateDirectory(logsDir);
        string safeKind = SanitizeFolderSegment(string.IsNullOrWhiteSpace(taskKind) ? "task" : taskKind);
        string fileName = $"{DateTime.Now:yyyyMMdd_HHmmss}_{safeKind}.log";
        logFilePath = Path.Combine(logsDir, fileName);
        var fs = new FileStream(logFilePath, FileMode.Create, FileAccess.Write, FileShare.Read);
        return new StreamWriter(fs, new UTF8Encoding(false)) { AutoFlush = true };
    }

    public string? WriteSessionLog(string logsDir, IReadOnlyList<string> lines, string taskKind = "session")
    {
        if (string.IsNullOrWhiteSpace(logsDir) || lines.Count == 0) return null;
        using var writer = CreateTaskLogWriter(logsDir, taskKind, out string path);
        writer.WriteLine($"# UnityBundleUnpacker Session Log | {DateTime.Now:yyyy-MM-dd HH:mm:ss}");
        writer.WriteLine();
        foreach (string line in lines)
        {
            writer.WriteLine(line);
        }
        return path;
    }

    public async Task<WorkspaceMigrationResult> MigrateOutputDirectoryAsync(
        string sourceOutputDir,
        string targetOutputDir,
        bool deleteSourceAfterCopy,
        Action<int, int, string>? onProgress = null,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(sourceOutputDir) || !Directory.Exists(sourceOutputDir))
            return new WorkspaceMigrationResult(0, 0, false);

        string srcFull = Path.GetFullPath(sourceOutputDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        string dstFull = Path.GetFullPath(targetOutputDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

        if (srcFull.Equals(dstFull, StringComparison.OrdinalIgnoreCase))
            return new WorkspaceMigrationResult(0, 0, false);

        // Guard against copying a directory into its own descendant
        if (dstFull.StartsWith(srcFull + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("目标工作区不能位于当前临时输出目录内部。");

        Directory.CreateDirectory(dstFull);

        var files = Directory.EnumerateFiles(srcFull, "*", new EnumerationOptions
        {
            RecurseSubdirectories = true,
            IgnoreInaccessible = true
        }).ToList();

        if (files.Count == 0)
            return new WorkspaceMigrationResult(0, 0, false);

        int copied = 0;
        long bytes = 0;
        foreach (string srcFile in files)
        {
            ct.ThrowIfCancellationRequested();
            string rel = Path.GetRelativePath(srcFull, srcFile);
            string dstFile = Path.Combine(dstFull, rel);
            string? parent = Path.GetDirectoryName(dstFile);
            if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);

            await using (var s = new FileStream(srcFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 256 * 1024, useAsync: true))
            await using (var d = new FileStream(dstFile, FileMode.Create, FileAccess.Write, FileShare.None, 256 * 1024, useAsync: true))
            {
                await s.CopyToAsync(d, 256 * 1024, ct).ConfigureAwait(false);
                bytes += s.Length;
            }
            copied++;
            if (copied % 25 == 0 || copied == files.Count)
            {
                onProgress?.Invoke(copied, files.Count, rel.Replace('\\', '/'));
            }
        }

        bool deleted = false;
        if (deleteSourceAfterCopy)
        {
            try
            {
                Directory.Delete(srcFull, recursive: true);
                deleted = true;
            }
            catch
            {
                deleted = false;
            }
        }

        return new WorkspaceMigrationResult(copied, bytes, deleted);
    }

    private static string ResolveSafeSubdir(string rootDir, string rel, string fallback)
    {
        string clean = rel.Replace('/', Path.DirectorySeparatorChar).Trim().TrimStart(Path.DirectorySeparatorChar);
        string full = Path.GetFullPath(Path.Combine(rootDir, string.IsNullOrWhiteSpace(clean) ? fallback : clean));
        string normRoot = Path.GetFullPath(rootDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        return full.StartsWith(normRoot, StringComparison.OrdinalIgnoreCase)
            ? full
            : Path.Combine(rootDir, fallback);
    }

    private static string SanitizeFolderSegment(string raw)
    {
        string cleaned = InvalidNameCharsRegex().Replace(raw.Trim(), "_").Trim('.');
        if (cleaned is "." or ".." || string.IsNullOrWhiteSpace(cleaned)) return "";
        return cleaned;
    }
}
