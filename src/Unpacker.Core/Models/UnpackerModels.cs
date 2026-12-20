using System.Text.Json.Serialization;

namespace UnityBundleUnpacker.Core.Models;

public sealed record CatalogAssetEntry(
    string PrimaryKey,
    string ResourceType,
    string InternalId
);

public sealed record BundleFileEntry(
    string Id,
    string SourcePath,
    string RelativePath,
    string FileName,
    long FileSize,
    int HeaderOffset,
    string? StrippedPrefixHex,
    string? StrippedPrefixAscii,
    string Magic,
    string? UnityVersion,
    bool FromZip,
    string? ZipEntryPath,
    List<string> CabNames,
    List<string> ExternalCabRefs,
    List<string> DirectDependencyIds,
    List<string> TransitiveDependencyIds,
    List<string> MissingCabRefs,
    List<CatalogAssetEntry> CatalogEntries
);

public sealed record LooseAudioEntry(
    string SourcePath,
    string RelativePath,
    string FileName,
    string Extension,
    long FileSize
);

public sealed record LooseVideoEntry(
    string SourcePath,
    string RelativePath,
    string FileName,
    string Extension,
    long FileSize
);

public sealed record ScanResult(
    string InputPath,
    bool IsZipInput,
    bool IsSlowOrNetworkDrive,
    string DriveWarning,
    int TotalBundles,
    long TotalBundleBytes,
    int ObfuscatedBundleCount,
    Dictionary<string, int> DetectedPrefixes,
    Dictionary<string, int> UnityVersions,
    int CatalogCount,
    int ChainedBundleCount,
    int MissingExternalCabCount,
    int LooseAudioCount,
    double ScanElapsedSeconds,
    List<BundleFileEntry> Bundles,
    List<LooseAudioEntry> LooseAudioFiles,
    List<string> CatalogPaths,
    List<string> Warnings,
    int LooseVideoCount = 0,
    List<LooseVideoEntry>? LooseVideoFiles = null
);

public sealed class UnpackOptions
{
    public string InputPath { get; set; } = "";
    public string OutputDir { get; set; } = "";
    public List<string> ExportTypes { get; set; } =
    [
        "Texture2D",
        "Sprite",
        "VideoClip",
        "TextAsset",
        "Audio",
        "Font",
        "Mesh",
        "Shader",
        "Cubemap",
        "AnimationClip",
        "Material"
    ];
    public int MaxWorkers { get; set; } = Math.Clamp(Environment.ProcessorCount, 2, 12);
    public int PngCompressionLevel { get; set; } = 3;
    public bool KeepStrippedBundles { get; set; } = false;
    public bool DecodeWwiseAudio { get; set; } = true;
    public bool IgnoreAudioLoops { get; set; } = true;
    public bool StageLocallyIfNetworkDrive { get; set; } = true;
    public bool IncludeLooseAudio { get; set; } = true;
    public bool DecodeUsmVideo { get; set; } = true;
    public string UsmOutputFormat { get; set; } = "auto";
    public bool IncludeLooseVideo { get; set; } = true;
    public string? UsmDecryptKey { get; set; }
    public string? CustomFfmpegPath { get; set; }
    public bool AutoResolveSingleBundleDeps { get; set; } = true;
    public string? CacheDir { get; set; }
    public string? DecryptPluginPath { get; set; }
    public string? CustomPythonPath { get; set; }
    public bool UseSystemPythonDirectly { get; set; } = false;
    public List<string>? OnlyBundleIds { get; set; }
}

public sealed record UnpackError(
    string Stage,
    string Bundle,
    string? AssetType,
    string? PathId,
    string Message
);

public sealed record UnpackLogEvent(
    string Level,
    string Source,
    string Message
);

public sealed record UnpackProgressEvent(
    string Phase,
    int Completed,
    int Total,
    int ExportedFiles,
    int ErrorCount,
    double ElapsedSeconds,
    string? CurrentItem,
    string? Message,
    long ProcessedBytes = 0,
    long TotalBytes = 0,
    int ActiveWorkers = 0,
    List<string>? ActiveItems = null,
    string? Detail = null
);

public sealed record AudioTrackManifestEntry(
    string SourceBankOrFile,
    uint? WemId,
    List<string> EventNames,
    string OutputRelativePath,
    long OutputBytes,
    bool Success,
    string? SampleRate,
    string? Channels,
    string? Encoding,
    string? Duration,
    string? Error
);

public sealed record UsmProbeInfo(
    bool Valid,
    string? Error,
    int CodedWidth,
    int CodedHeight,
    int DisplayWidth,
    int DisplayHeight,
    double FrameRate,
    int TotalFrames,
    double DurationSeconds,
    string VideoCodec,
    bool HasAlpha,
    int AudioStreamCount,
    string? AudioCodec,
    bool IsEncrypted,
    long FileSize
);

public sealed record VideoTranscodeManifestEntry(
    string SourceUsmFile,
    string OutputRelativePath,
    string Format,
    long OutputBytes,
    bool Success,
    int Width,
    int Height,
    double FrameRate,
    bool HasAlpha,
    bool HasAudio,
    string? Error
);

public sealed record UnpackSummary(
    string InputPath,
    string OutputDir,
    bool Cancelled,
    double ElapsedSeconds,
    int BundlesTotal,
    int BundlesProcessed,
    int BundlesFailed,
    int ChainedBundlesResolved,
    int AudioTracksDecoded,
    int AudioTracksFailed,
    Dictionary<string, int> ExportedCounts,
    Dictionary<string, int> SkippedCounts,
    Dictionary<string, int> AllUnityObjectTypes,
    int ErrorCount,
    List<UnpackError> Errors,
    List<AudioTrackManifestEntry> AudioTracks,
    int MissingExternalCabCount = 0,
    List<string>? MissingCabSummary = null,
    List<string>? ExportTypesUsed = null,
    int VideosDecoded = 0,
    int VideosFailed = 0,
    List<VideoTranscodeManifestEntry>? VideoTracks = null
);

public sealed record PythonCandidate(
    string ExecutablePath,
    string Version,
    bool Is64Bit,
    bool HasUnityPy,
    string? UnityPyVersion,
    bool HasPillow,
    string Source
);

public sealed record EnvStatus(
    bool SystemPythonFound,
    PythonCandidate? SelectedSystemPython,
    List<PythonCandidate> DetectedPythons,
    string AppVenvPath,
    string AppVenvPythonPath,
    bool AppVenvReady,
    string? ActivePythonPath,
    string? UnityPyVersion,
    bool PillowReady,
    bool VgmstreamReady,
    string? VgmstreamPath,
    string? WorkerScriptPath,
    bool ReadyToUnpack,
    string StatusMessage,
    bool BundledPythonReady = false,
    string? BundledPythonPath = null,
    bool FfmpegReady = false,
    string? FfmpegPath = null,
    string? FfmpegVersion = null,
    bool FfprobeReady = false,
    string? FfprobePath = null,
    bool FfmpegHasLibx264 = false,
    bool FfmpegHasLibvpxVp9 = false
);

public sealed record DecryptPluginInfo(
    string FileName,
    string FullPath,
    string DisplayName,
    string Description
);

public sealed record OutputFileItem(
    string RelativePath,
    string Name,
    string Category,
    string Extension,
    long SizeBytes,
    string PreviewKind
);

public sealed record BundleOutputRecord(
    string BundleId,
    string SourcePath,
    string RelativePath,
    string BundleName,
    string LastUnpackedUtc,
    List<string> ExportTypesUsed,
    int ExportedCount,
    Dictionary<string, int> ExportedCounts,
    Dictionary<string, int> ObjectTypes,
    List<string> OutputDirs,
    List<string> OutputFiles,
    bool OutputFilesTruncated = false
);

public sealed class BundleOutputIndex
{
    public int SchemaVersion { get; set; } = 1;
    public string UpdatedUtc { get; set; } = "";
    public List<BundleOutputRecord> Bundles { get; set; } = [];
}
