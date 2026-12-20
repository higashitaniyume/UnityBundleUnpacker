namespace UnityBundleUnpacker.Core.Workspace;

public sealed class WorkspaceUnpackConfig
{
    public List<string> ExportTypes { get; set; } =
    [
        "Texture2D", "Sprite", "VideoClip", "TextAsset", "Audio",
        "Font", "Mesh", "Shader", "Cubemap", "AnimationClip", "Material"
    ];
    public int MaxWorkers { get; set; } = Math.Clamp(Environment.ProcessorCount, 2, 12);
    public int PngCompressionLevel { get; set; } = 3;
    public bool KeepStrippedBundles { get; set; }
    public bool DecodeWwiseAudio { get; set; } = true;
    public bool IgnoreAudioLoops { get; set; } = true;
    public bool StageLocallyIfNetworkDrive { get; set; } = true;
    public bool IncludeLooseAudio { get; set; } = true;
    public bool DecodeUsmVideo { get; set; } = true;
    public string UsmOutputFormat { get; set; } = "auto";
    public bool IncludeLooseVideo { get; set; } = true;
    public string? UsmDecryptKey { get; set; }
    public bool AutoResolveSingleBundleDeps { get; set; } = true;
    public string? DecryptPluginPath { get; set; }
}

public sealed record WorkspaceLastRunSnapshot(
    string CompletedUtc,
    string TaskKind,
    bool Cancelled,
    double ElapsedSeconds,
    int BundlesProcessed,
    int BundlesTotal,
    int ExportedTotal,
    int AudioDecoded,
    int ErrorCount,
    string? LogFileName
);

public sealed class WorkspaceManifest
{
    public int SchemaVersion { get; set; } = 1;
    public string Name { get; set; } = "";
    public string CreatedUtc { get; set; } = "";
    public string UpdatedUtc { get; set; } = "";
    public string? InputPath { get; set; }
    public string OutputSubdir { get; set; } = "output";
    public string LogsSubdir { get; set; } = "logs";
    public string CacheSubdir { get; set; } = "cache";
    public WorkspaceUnpackConfig Config { get; set; } = new();
    public WorkspaceLastRunSnapshot? LastRun { get; set; }
}

public sealed record WorkspaceInfo(
    string RootDir,
    string ManifestPath,
    string OutputDir,
    string LogsDir,
    string CacheDir,
    WorkspaceManifest Manifest
);

public sealed record WorkspaceDirectoryCheck(
    string Path,
    bool Exists,
    bool IsEmpty,
    bool IsExistingWorkspace,
    string? ExistingManifestPath,
    int EntryCount,
    string SuggestedSubfolderName
);

public sealed record WorkspaceLogFileEntry(
    string FileName,
    string FullPath,
    long SizeBytes,
    string ModifiedUtc
);

public sealed record WorkspaceMigrationResult(
    int CopiedFiles,
    long CopiedBytes,
    bool SourceDeleted
);
