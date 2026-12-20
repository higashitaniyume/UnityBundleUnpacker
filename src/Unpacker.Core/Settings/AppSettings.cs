using System.Text;
using System.Text.Json;
using UnityBundleUnpacker.Core.Abstractions;

namespace UnityBundleUnpacker.Core.Settings;

public sealed record RecentInputEntry(
    string Path,
    string Kind,
    string LastOpenedUtc,
    int? BundleCount = null,
    string? OutputDir = null
);

public sealed record RecentWorkspaceEntry(
    string RootDir,
    string Name,
    string LastOpenedUtc,
    string? LastInputPath = null
);

public sealed class AppSettings
{
    public string Theme { get; set; } = "auto";
    public string? CustomPythonPath { get; set; }
    public string? CustomFfmpegPath { get; set; }
    public bool UseSystemPythonDirectly { get; set; }
    public string PipMirror { get; set; } = "tsinghua";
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
    public string? LastWorkspaceDir { get; set; }
    public string? LastInputPath { get; set; }
    public string? LastOutputDir { get; set; }
    public List<RecentWorkspaceEntry> RecentWorkspaces { get; set; } = [];
    public List<RecentInputEntry> RecentInputs { get; set; } = [];
    public List<string> ExportTypes { get; set; } =
    [
        "Texture2D", "Sprite", "VideoClip", "TextAsset", "Audio",
        "Font", "Mesh", "Shader", "Cubemap", "AnimationClip", "Material"
    ];
}

public sealed class JsonSettingsStore : ISettingsStore
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly string _filePath;
    private readonly Lock _gate = new();

    public JsonSettingsStore(string? customFilePath = null)
    {
        _filePath = customFilePath ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "UnityBundleUnpacker",
            "settings.json");
    }

    public AppSettings Load()
    {
        lock (_gate)
        {
            if (!File.Exists(_filePath)) return new AppSettings();
            try
            {
                string json = File.ReadAllText(_filePath, Encoding.UTF8);
                return JsonSerializer.Deserialize<AppSettings>(json, JsonOpts) ?? new AppSettings();
            }
            catch
            {
                return new AppSettings();
            }
        }
    }

    public void Save(AppSettings settings)
    {
        lock (_gate)
        {
            string? dir = Path.GetDirectoryName(_filePath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            string tmp = _filePath + ".tmp";
            string json = JsonSerializer.Serialize(settings, JsonOpts);
            File.WriteAllText(tmp, json, new UTF8Encoding(false));
            File.Move(tmp, _filePath, overwrite: true);
        }
    }
}
