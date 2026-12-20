using UnityBundleUnpacker.Core.Models;
using UnityBundleUnpacker.Core.Settings;
using UnityBundleUnpacker.Core.Workspace;

namespace UnityBundleUnpacker.Core.Abstractions;

public interface IBundleIndexingService
{
    ScanResult ScanAndIndex(string inputPath, Action<UnpackProgressEvent>? onProgress = null, CancellationToken ct = default);
}

public interface IPythonEnvironmentService
{
    string AppDataRoot { get; }
    string AppVenvPath { get; }
    string AppVenvPythonPath { get; }
    string UserPluginsDir { get; }
    string? FindWorkerScriptPath();
    string? FindRequirementsPath();
    string? FindVgmstreamPath();
    string? FindFfmpegPath(string? customFfmpegPath = null);
    string? FindFfprobePath(string? ffmpegPath = null);
    List<DecryptPluginInfo> ListDecryptPlugins();
    Task<EnvStatus> InspectAsync(
        string? customPythonPath = null,
        bool useSystemDirectly = false,
        CancellationToken ct = default,
        string? customFfmpegPath = null);
    Task<(bool Success, string Log)> SetupAppVenvAsync(
        string systemPythonPath,
        string mirrorKeyOrUrl = "tsinghua",
        string? offlineWheelDir = null,
        Action<string>? onLog = null,
        CancellationToken ct = default);
}

public interface IWwiseAudioService
{
    Task<List<AudioTrackManifestEntry>> DecodeAllAsync(
        IReadOnlyList<string> bnkPaths,
        IReadOnlyList<LooseAudioEntry> looseAudioFiles,
        string outputRoot,
        string vgmstreamCliPath,
        bool ignoreLoops,
        int maxConcurrency,
        Action<UnpackProgressEvent>? onProgress,
        CancellationToken ct,
        Action<UnpackLogEvent>? onLog = null);
}

public interface IUsmVideoService
{
    UsmProbeInfo Inspect(string usmPath);

    Task<List<VideoTranscodeManifestEntry>> DecodeAllAsync(
        IReadOnlyList<string> usmPaths,
        IReadOnlyList<LooseVideoEntry> looseVideoFiles,
        string outputRoot,
        string ffmpegPath,
        string? vgmstreamCliPath,
        string outputFormat,
        ulong? decryptKey,
        int maxConcurrency,
        Action<UnpackProgressEvent>? onProgress,
        CancellationToken ct,
        Action<UnpackLogEvent>? onLog = null);
}

public interface IUnpackOrchestrator
{
    Task<UnpackSummary> RunAsync(
        UnpackOptions options,
        ScanResult? precomputedScan = null,
        Action<UnpackProgressEvent>? onProgress = null,
        CancellationToken ct = default,
        Action<UnpackLogEvent>? onLog = null);
}

public interface IAssetBrowserService
{
    List<OutputFileItem> ListFiles(string outputDir, string? category = null, string? query = null, int limit = 5000);
    Dictionary<string, int> GetCategoryCounts(string outputDir);
    (string Text, bool Truncated, long TotalBytes) ReadTextPreview(string outputDir, string relativePath, int maxBytes = 65536);
    OutputFileItem RenameFile(string outputDir, string relativePath, string newFileName);
}

public interface ISettingsStore
{
    AppSettings Load();
    void Save(AppSettings settings);
}

public interface IWorkspaceService
{
    bool IsWorkspaceManifestFile(string path);
    string? FindManifestInDirectory(string dirPath);
    WorkspaceDirectoryCheck InspectDirectory(string dirPath);
    WorkspaceInfo Create(string targetDir, string? workspaceName = null, string? subfolderName = null, WorkspaceUnpackConfig? initialConfig = null);
    WorkspaceInfo Open(string pathOrManifestFile);
    WorkspaceInfo SaveManifest(WorkspaceInfo workspace);
    List<WorkspaceLogFileEntry> ListLogs(string logsDir);
    long ClearCache(string cacheDir);
    StreamWriter CreateTaskLogWriter(string logsDir, string taskKind, out string logFilePath);
    string? WriteSessionLog(string logsDir, IReadOnlyList<string> lines, string taskKind = "session");
    Task<WorkspaceMigrationResult> MigrateOutputDirectoryAsync(
        string sourceOutputDir,
        string targetOutputDir,
        bool deleteSourceAfterCopy,
        Action<int, int, string>? onProgress = null,
        CancellationToken ct = default);
}
