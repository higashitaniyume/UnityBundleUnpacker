using System.Diagnostics;
using System.Text;
using System.Text.Json;
using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.RuntimeEnv;

/// <summary>
/// Discovers bundled embedded Python (if shipped in Full self-contained builds) and system Python
/// installations, manages the isolated app venv under %LOCALAPPDATA%\UnityBundleUnpacker\venv,
/// checks UnityPy/Pillow/vgmstream readiness, and discovers user decryptor plugins.
/// </summary>
public sealed class PythonEnvironmentManager : IPythonEnvironmentService
{
    public static readonly IReadOnlyDictionary<string, string> MirrorPresets = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        ["pypi"] = "https://pypi.org/simple",
        ["tsinghua"] = "https://pypi.tuna.tsinghua.edu.cn/simple",
        ["aliyun"] = "https://mirrors.aliyun.com/pypi/simple",
        ["tencent"] = "https://mirrors.cloud.tencent.com/pypi/simple",
    };

    public string AppDataRoot { get; }
    public string AppVenvPath { get; }
    public string AppVenvPythonPath { get; }
    public string UserPluginsDir { get; }
    public string BundledPythonPath { get; }

    public PythonEnvironmentManager(string? customAppDataRoot = null, string? customBundledPythonPath = null)
    {
        AppDataRoot = customAppDataRoot
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "UnityBundleUnpacker");
        AppVenvPath = Path.Combine(AppDataRoot, "venv");
        AppVenvPythonPath = Path.Combine(AppVenvPath, "Scripts", "python.exe");
        UserPluginsDir = Path.Combine(AppDataRoot, "plugins");
        BundledPythonPath = customBundledPythonPath
            ?? Path.Combine(AppContext.BaseDirectory, "runtime", "python", "python.exe");
    }

    public string? FindWorkerScriptPath()
    {
        string[] candidates =
        [
            Path.Combine(AppContext.BaseDirectory, "python", "worker_main.py"),
            Path.Combine(AppContext.BaseDirectory, "python", "unpacker_worker", "__main__.py"),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "python", "worker_main.py")),
            Path.Combine(Environment.CurrentDirectory, "python", "worker_main.py")
        ];
        return candidates.FirstOrDefault(File.Exists);
    }

    public string? FindRequirementsPath()
    {
        string? worker = FindWorkerScriptPath();
        if (worker is null) return null;
        string req = Path.Combine(Path.GetDirectoryName(worker)!, "requirements.txt");
        return File.Exists(req) ? req : null;
    }

    public string? FindVgmstreamPath()
    {
        string[] candidates =
        [
            Path.Combine(AppContext.BaseDirectory, "tools", "vgmstream", "vgmstream-cli.exe"),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "tools", "vgmstream", "vgmstream-cli.exe")),
            Path.Combine(Environment.CurrentDirectory, "tools", "vgmstream", "vgmstream-cli.exe"),
            Path.Combine(AppDataRoot, "tools", "vgmstream", "vgmstream-cli.exe")
        ];
        string? found = candidates.FirstOrDefault(File.Exists);
        if (found is not null) return found;

        // Also check PATH
        return FindOnPath("vgmstream-cli.exe");
    }

    public string? FindFfmpegPath(string? customFfmpegPath = null)
    {
        if (!string.IsNullOrWhiteSpace(customFfmpegPath))
        {
            try
            {
                string cleaned = Path.GetFullPath(customFfmpegPath.Trim().Trim('"'));
                if (File.Exists(cleaned)) return cleaned;
                if (Directory.Exists(cleaned))
                {
                    string inDir = Path.Combine(cleaned, "ffmpeg.exe");
                    if (File.Exists(inDir)) return inDir;
                    string inBin = Path.Combine(cleaned, "bin", "ffmpeg.exe");
                    if (File.Exists(inBin)) return inBin;
                }
            }
            catch { }
        }

        string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string[] candidates =
        [
            Path.Combine(AppContext.BaseDirectory, "tools", "ffmpeg", "ffmpeg.exe"),
            Path.Combine(AppContext.BaseDirectory, "tools", "ffmpeg", "bin", "ffmpeg.exe"),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "tools", "ffmpeg", "ffmpeg.exe")),
            Path.Combine(AppDataRoot, "tools", "ffmpeg", "ffmpeg.exe"),
            Path.Combine(AppDataRoot, "tools", "ffmpeg", "bin", "ffmpeg.exe"),
            Path.Combine(userProfile, "Documents", "AstralPartyReplays", "tools", "ffmpeg", "ffmpeg.exe"),
            Path.Combine(localAppData, "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
            @"C:\ProgramData\chocolatey\bin\ffmpeg.exe",
            @"C:\ffmpeg\bin\ffmpeg.exe",
            Path.Combine(userProfile, "scoop", "shims", "ffmpeg.exe"),
        ];

        string? found = candidates.FirstOrDefault(File.Exists);
        if (found is not null) return found;

        return FindOnPath("ffmpeg.exe");
    }

    public string? FindFfprobePath(string? ffmpegPath = null)
    {
        if (!string.IsNullOrWhiteSpace(ffmpegPath))
        {
            string? dir = Path.GetDirectoryName(ffmpegPath);
            if (!string.IsNullOrEmpty(dir))
            {
                string sibling = Path.Combine(dir, "ffprobe.exe");
                if (File.Exists(sibling)) return sibling;
            }
        }

        string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string[] candidates =
        [
            Path.Combine(AppContext.BaseDirectory, "tools", "ffmpeg", "ffprobe.exe"),
            Path.Combine(AppContext.BaseDirectory, "tools", "ffmpeg", "bin", "ffprobe.exe"),
            Path.Combine(AppDataRoot, "tools", "ffmpeg", "ffprobe.exe"),
            Path.Combine(AppDataRoot, "tools", "ffmpeg", "bin", "ffprobe.exe"),
            Path.Combine(userProfile, "Documents", "AstralPartyReplays", "tools", "ffmpeg", "ffprobe.exe"),
            Path.Combine(localAppData, "Microsoft", "WinGet", "Links", "ffprobe.exe"),
            @"C:\ProgramData\chocolatey\bin\ffprobe.exe",
            @"C:\ffmpeg\bin\ffprobe.exe",
            Path.Combine(userProfile, "scoop", "shims", "ffprobe.exe"),
        ];

        string? found = candidates.FirstOrDefault(File.Exists);
        if (found is not null) return found;

        return FindOnPath("ffprobe.exe");
    }

    public List<DecryptPluginInfo> ListDecryptPlugins()
    {
        var dirs = new List<string>();
        string? worker = FindWorkerScriptPath();
        if (worker is not null)
        {
            string builtIn = Path.Combine(Path.GetDirectoryName(worker)!, "plugins");
            if (Directory.Exists(builtIn)) dirs.Add(builtIn);
        }
        Directory.CreateDirectory(UserPluginsDir);
        dirs.Add(UserPluginsDir);

        var result = new List<DecryptPluginInfo>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (string dir in dirs)
        {
            foreach (string py in Directory.EnumerateFiles(dir, "*.py"))
            {
                string fileName = Path.GetFileName(py);
                if (fileName.StartsWith('_') || !seen.Add(py)) continue;

                string displayName = Path.GetFileNameWithoutExtension(py);
                string desc = "自定义 Python 解密插件";
                try
                {
                    foreach (string line in File.ReadLines(py).Take(20))
                    {
                        if (line.StartsWith("PLUGIN_NAME", StringComparison.Ordinal))
                        {
                            string val = ExtractQuotedString(line);
                            if (!string.IsNullOrEmpty(val)) displayName = val;
                        }
                        else if (line.StartsWith("PLUGIN_DESCRIPTION", StringComparison.Ordinal))
                        {
                            string val = ExtractQuotedString(line);
                            if (!string.IsNullOrEmpty(val)) desc = val;
                        }
                    }
                }
                catch { }

                result.Add(new DecryptPluginInfo(fileName, py, displayName, desc));
            }
        }

        return result;
    }

    public async Task<EnvStatus> InspectAsync(
        string? customPythonPath = null,
        bool useSystemDirectly = false,
        CancellationToken ct = default,
        string? customFfmpegPath = null)
    {
        var rawCandidates = new List<(string Exe, string Source)>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void AddCand(string? exe, string source)
        {
            if (string.IsNullOrWhiteSpace(exe)) return;
            try
            {
                string full = Path.GetFullPath(exe.Trim().Trim('"'));
                if (File.Exists(full) && seen.Add(full))
                    rawCandidates.Add((full, source));
            }
            catch { }
        }

        if (!string.IsNullOrWhiteSpace(customPythonPath))
            AddCand(customPythonPath, "自定义路径");

        // 1. Windows Python launcher (py -0p)
        foreach (string p in await QueryPyLauncherPathsAsync(ct).ConfigureAwait(false))
            AddCand(p, "Windows py 启动器");

        // 2. PATH
        AddCand(FindOnPath("python.exe"), "系统 PATH");
        AddCand(FindOnPath("python3.exe"), "系统 PATH");

        // 3. Common local install directories
        string localPyDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Python");
        if (Directory.Exists(localPyDir))
        {
            foreach (string sub in Directory.EnumerateDirectories(localPyDir, "Python3*"))
                AddCand(Path.Combine(sub, "python.exe"), "LocalAppData");
        }

        var probeTasks = rawCandidates.Select(c => ProbePythonAsync(c.Exe, c.Source, ct)).ToList();
        var probed = (await Task.WhenAll(probeTasks).ConfigureAwait(false))
            .Where(c => c is not null)
            .Select(c => c!)
            .OrderByDescending(c => c.Is64Bit)
            .ThenByDescending(c => c.HasUnityPy && c.HasPillow)
            .ThenByDescending(c => ParseVersionTuple(c.Version))
            .ToList();

        var selectedSystem = probed.FirstOrDefault(c => c.Is64Bit && IsAtLeastVersion(c.Version, 3, 10))
                          ?? probed.FirstOrDefault();

        PythonCandidate? bundledProbe = File.Exists(BundledPythonPath)
            ? await ProbePythonAsync(BundledPythonPath, "内置嵌入式 Python", ct).ConfigureAwait(false)
            : null;
        bool bundledReady = bundledProbe is not null && bundledProbe.HasUnityPy && bundledProbe.HasPillow;

        PythonCandidate? venvProbe = File.Exists(AppVenvPythonPath)
            ? await ProbePythonAsync(AppVenvPythonPath, "应用私有 venv", ct).ConfigureAwait(false)
            : null;

        bool venvReady = venvProbe is not null && venvProbe.HasUnityPy && venvProbe.HasPillow;

        PythonCandidate? customProbe = !string.IsNullOrWhiteSpace(customPythonPath)
            ? probed.FirstOrDefault(c => c.Source == "自定义路径")
            : null;

        string? activePython = null;
        string? unityPyVer = null;
        bool pillowReady = false;
        bool usingBundled = false;

        if (customProbe is not null && customProbe.HasUnityPy && customProbe.HasPillow)
        {
            activePython = customProbe.ExecutablePath;
            unityPyVer = customProbe.UnityPyVersion;
            pillowReady = true;
        }
        else if (useSystemDirectly && selectedSystem is not null && selectedSystem.HasUnityPy && selectedSystem.HasPillow)
        {
            activePython = selectedSystem.ExecutablePath;
            unityPyVer = selectedSystem.UnityPyVersion;
            pillowReady = true;
        }
        else if (bundledReady)
        {
            activePython = bundledProbe!.ExecutablePath;
            unityPyVer = bundledProbe.UnityPyVersion;
            pillowReady = true;
            usingBundled = true;
        }
        else if (venvReady)
        {
            activePython = venvProbe!.ExecutablePath;
            unityPyVer = venvProbe.UnityPyVersion;
            pillowReady = true;
        }
        else if (selectedSystem is not null && selectedSystem.HasUnityPy && selectedSystem.HasPillow)
        {
            // Fallback: system python already has UnityPy + Pillow ready to use right away
            activePython = selectedSystem.ExecutablePath;
            unityPyVer = selectedSystem.UnityPyVersion;
            pillowReady = true;
        }

        if (bundledProbe is not null && !probed.Any(p => p.ExecutablePath.Equals(bundledProbe.ExecutablePath, StringComparison.OrdinalIgnoreCase)))
        {
            probed.Insert(0, bundledProbe);
        }

        string? vgmPath = FindVgmstreamPath();
        string? workerPath = FindWorkerScriptPath();
        string? ffmpegPath = FindFfmpegPath(customFfmpegPath);
        string? ffprobePath = FindFfprobePath(ffmpegPath);
        var (ffmpegOk, ffmpegVersion, hasX264, hasVp9) = ffmpegPath is not null
            ? await ProbeFfmpegAsync(ffmpegPath, ct).ConfigureAwait(false)
            : (false, (string?)null, false, false);
        bool ready = activePython is not null && workerPath is not null;

        string pyLabel = usingBundled
            ? $"内置 Python {bundledProbe!.Version}"
            : activePython is not null
                ? $"Python ({Path.GetFileName(Path.GetDirectoryName(activePython))})"
                : "Python";

        var suiteParts = new List<string> { $"{pyLabel} / UnityPy {unityPyVer}" };
        if (vgmPath is not null) suiteParts.Add("vgmstream");
        if (ffmpegOk) suiteParts.Add($"FFmpeg {ffmpegVersion ?? "OK"}");
        var missingParts = new List<string>();
        if (vgmPath is null) missingParts.Add("vgmstream");
        if (!ffmpegOk) missingParts.Add("FFmpeg");

        string msg = ready
            ? $"环境就绪：{string.Join(" + ", suiteParts)}" + (missingParts.Count > 0 ? $"（可选套件未检测到：{string.Join(" / ", missingParts)}）" : "")
            : selectedSystem is null
                ? "未检测到内置或系统 Python 3.10+ (64位)，请先安装 Python 后重新检测。"
                : "已检测到系统 Python，但尚未安装 UnityPy / Pillow，请点击「一键初始化环境」。";

        return new EnvStatus(
            SystemPythonFound: selectedSystem is not null || bundledReady,
            SelectedSystemPython: selectedSystem ?? bundledProbe,
            DetectedPythons: probed,
            AppVenvPath: AppVenvPath,
            AppVenvPythonPath: AppVenvPythonPath,
            AppVenvReady: venvReady,
            ActivePythonPath: activePython,
            UnityPyVersion: unityPyVer,
            PillowReady: pillowReady,
            VgmstreamReady: vgmPath is not null,
            VgmstreamPath: vgmPath,
            WorkerScriptPath: workerPath,
            ReadyToUnpack: ready,
            StatusMessage: msg,
            BundledPythonReady: bundledReady,
            BundledPythonPath: File.Exists(BundledPythonPath) ? BundledPythonPath : null,
            FfmpegReady: ffmpegOk,
            FfmpegPath: ffmpegOk ? ffmpegPath : null,
            FfmpegVersion: ffmpegVersion,
            FfprobeReady: ffprobePath is not null,
            FfprobePath: ffprobePath,
            FfmpegHasLibx264: hasX264,
            FfmpegHasLibvpxVp9: hasVp9
        );
    }

    public async Task<(bool Success, string Log)> SetupAppVenvAsync(
        string systemPythonPath,
        string mirrorKeyOrUrl = "tsinghua",
        string? offlineWheelDir = null,
        Action<string>? onLog = null,
        CancellationToken ct = default)
    {
        var logSb = new StringBuilder();
        void Emit(string line)
        {
            logSb.AppendLine(line);
            onLog?.Invoke(line);
        }

        Directory.CreateDirectory(AppDataRoot);

        // 1. Create venv if missing
        if (!File.Exists(AppVenvPythonPath))
        {
            Emit($"[1/2] 正在使用系统 Python 创建隔离虚拟环境: {AppVenvPath}");
            int rc = await RunStreamingProcessAsync(systemPythonPath, ["-m", "venv", AppVenvPath], Emit, ct).ConfigureAwait(false);
            if (rc != 0 || !File.Exists(AppVenvPythonPath))
            {
                Emit($"创建 venv 失败 (exit={rc})。");
                return (false, logSb.ToString());
            }
        }
        else
        {
            Emit($"[1/2] 复用已有私有虚拟环境: {AppVenvPath}");
        }

        string? reqPath = FindRequirementsPath();
        var pipArgs = new List<string> { "-m", "pip", "install", "--upgrade" };
        if (reqPath is not null)
        {
            pipArgs.Add("-r");
            pipArgs.Add(reqPath);
        }
        else
        {
            pipArgs.Add("UnityPy>=1.20.0");
            pipArgs.Add("Pillow>=10.0.0");
        }

        if (!string.IsNullOrWhiteSpace(offlineWheelDir) && Directory.Exists(offlineWheelDir))
        {
            pipArgs.Add("--no-index");
            pipArgs.Add("--find-links");
            pipArgs.Add(offlineWheelDir);
            Emit($"[2/2] 离线安装依赖目录: {offlineWheelDir}");
        }
        else
        {
            string indexUrl = MirrorPresets.TryGetValue(mirrorKeyOrUrl, out string? preset) ? preset : mirrorKeyOrUrl;
            if (!string.IsNullOrWhiteSpace(indexUrl))
            {
                pipArgs.Add("-i");
                pipArgs.Add(indexUrl);
            }
            Emit($"[2/2] 正在安装 UnityPy 与 Pillow (源: {indexUrl})...");
        }

        int pipRc = await RunStreamingProcessAsync(AppVenvPythonPath, pipArgs, Emit, ct).ConfigureAwait(false);
        if (pipRc != 0)
        {
            Emit($"依赖安装失败 (exit={pipRc})。");
            return (false, logSb.ToString());
        }

        Emit("私有 Python 环境初始化完成！");
        return (true, logSb.ToString());
    }

    private static async Task<(bool Ok, string? Version, bool HasLibx264, bool HasLibvpxVp9)> ProbeFfmpegAsync(
        string ffmpegExe,
        CancellationToken ct)
    {
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = ffmpegExe,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8
            };
            psi.ArgumentList.Add("-version");

            using var proc = Process.Start(psi);
            if (proc is null) return (false, null, false, false);

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            string stdout = await proc.StandardOutput.ReadToEndAsync(timeout.Token).ConfigureAwait(false);
            await proc.WaitForExitAsync(timeout.Token).ConfigureAwait(false);
            if (proc.ExitCode != 0 || string.IsNullOrWhiteSpace(stdout))
                return (false, null, false, false);

            string firstLine = stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault()?.Trim() ?? "";
            string? version = null;
            const string marker = "ffmpeg version ";
            int idx = firstLine.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
            if (idx >= 0)
            {
                string rest = firstLine[(idx + marker.Length)..].Trim();
                int sp = rest.IndexOf(' ');
                version = sp > 0 ? rest[..sp] : rest;
            }

            bool hasX264 = stdout.Contains("--enable-libx264", StringComparison.OrdinalIgnoreCase);
            bool hasVp9 = stdout.Contains("--enable-libvpx", StringComparison.OrdinalIgnoreCase);
            return (true, version, hasX264, hasVp9);
        }
        catch
        {
            return (false, null, false, false);
        }
    }

    private static async Task<PythonCandidate?> ProbePythonAsync(string exePath, string source, CancellationToken ct)
    {
        const string probeCode = """
            import json, struct, sys
            info = {"ver": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}", "bits": struct.calcsize("P") * 8, "unitypy": None, "pillow": False}
            try:
                import UnityPy
                info["unitypy"] = getattr(UnityPy, "__version__", "installed")
            except Exception:
                pass
            try:
                import PIL
                info["pillow"] = True
            except Exception:
                pass
            print(json.dumps(info))
            """;

        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = exePath,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8
            };
            psi.ArgumentList.Add("-c");
            psi.ArgumentList.Add(probeCode);

            using var proc = Process.Start(psi);
            if (proc is null) return null;

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(8));

            string stdout = await proc.StandardOutput.ReadToEndAsync(timeout.Token).ConfigureAwait(false);
            await proc.WaitForExitAsync(timeout.Token).ConfigureAwait(false);
            if (proc.ExitCode != 0 || string.IsNullOrWhiteSpace(stdout)) return null;

            using var doc = JsonDocument.Parse(stdout.Trim());
            var root = doc.RootElement;
            string ver = root.GetProperty("ver").GetString() ?? "0.0.0";
            bool is64 = root.GetProperty("bits").GetInt32() == 64;
            string? upy = root.TryGetProperty("unitypy", out var u) && u.ValueKind == JsonValueKind.String ? u.GetString() : null;
            bool pil = root.TryGetProperty("pillow", out var p) && p.GetBoolean();

            return new PythonCandidate(exePath, ver, is64, upy is not null, upy, pil, source);
        }
        catch
        {
            return null;
        }
    }

    private static async Task<List<string>> QueryPyLauncherPathsAsync(CancellationToken ct)
    {
        var paths = new List<string>();
        string? pyExe = FindOnPath("py.exe");
        if (pyExe is null) return paths;

        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = pyExe,
                Arguments = "-0p",
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            using var proc = Process.Start(psi);
            if (proc is null) return paths;

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            string output = await proc.StandardOutput.ReadToEndAsync(timeout.Token).ConfigureAwait(false);
            await proc.WaitForExitAsync(timeout.Token).ConfigureAwait(false);

            foreach (string rawLine in output.Split('\n'))
            {
                string line = rawLine.Trim();
                int idx = line.IndexOf(":\\", StringComparison.Ordinal);
                if (idx >= 1)
                {
                    string candidate = line[(idx - 1)..].Trim().Trim('"');
                    if (File.Exists(candidate)) paths.Add(candidate);
                }
            }
        }
        catch { }
        return paths;
    }

    private static async Task<int> RunStreamingProcessAsync(
        string exe,
        IEnumerable<string> args,
        Action<string> onLine,
        CancellationToken ct)
    {
        var psi = new ProcessStartInfo
        {
            FileName = exe,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        foreach (string a in args) psi.ArgumentList.Add(a);
        psi.Environment["PYTHONUTF8"] = "1";

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException($"Cannot start {exe}");
        proc.OutputDataReceived += (_, e) => { if (e.Data is not null) onLine(e.Data); };
        proc.ErrorDataReceived += (_, e) => { if (e.Data is not null) onLine(e.Data); };
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();

        try
        {
            await proc.WaitForExitAsync(ct).ConfigureAwait(false);
            return proc.ExitCode;
        }
        catch (OperationCanceledException)
        {
            try { proc.Kill(entireProcessTree: true); } catch { }
            throw;
        }
    }

    private static string? FindOnPath(string fileName)
    {
        string? pathEnv = Environment.GetEnvironmentVariable("PATH");
        if (string.IsNullOrEmpty(pathEnv)) return null;
        foreach (string dir in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            try
            {
                string full = Path.Combine(dir.Trim().Trim('"'), fileName);
                if (File.Exists(full)) return full;
            }
            catch { }
        }
        return null;
    }

    private static (int Major, int Minor) ParseVersionTuple(string ver)
    {
        var parts = ver.Split('.');
        int maj = parts.Length > 0 && int.TryParse(parts[0], out int m) ? m : 0;
        int min = parts.Length > 1 && int.TryParse(parts[1], out int n) ? n : 0;
        return (maj, min);
    }

    private static bool IsAtLeastVersion(string ver, int minMajor, int minMinor)
    {
        var (maj, min) = ParseVersionTuple(ver);
        return maj > minMajor || (maj == minMajor && min >= minMinor);
    }

    private static string ExtractQuotedString(string line)
    {
        int eq = line.IndexOf('=');
        if (eq < 0) return "";
        return line[(eq + 1)..].Trim().Trim('"', '\'');
    }
}
