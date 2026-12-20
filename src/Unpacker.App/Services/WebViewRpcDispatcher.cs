using System.IO;
using System.Text.Json;
using System.Windows;
using Microsoft.Extensions.Logging;
using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Models;
using UnityBundleUnpacker.Core.Settings;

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
    private readonly IAssetBrowserService _browser;
    private readonly ISettingsStore _settingsStore;
    private readonly VirtualHostResourceHandler _resourceHandler;
    private readonly NativeDialogService _dialogs;
    private readonly AppLaunchContext _launchContext;
    private readonly ILogger<WebViewRpcDispatcher> _logger;

    private ScanResult? _lastScan;
    private CancellationTokenSource? _activeJobCts;
    private long _lastProgressTickMs;

    public WebViewRpcDispatcher(
        IPythonEnvironmentService envService,
        IBundleIndexingService indexer,
        IUnpackOrchestrator orchestrator,
        IAssetBrowserService browser,
        ISettingsStore settingsStore,
        VirtualHostResourceHandler resourceHandler,
        NativeDialogService dialogs,
        AppLaunchContext launchContext,
        ILogger<WebViewRpcDispatcher> logger)
    {
        _envService = envService;
        _indexer = indexer;
        _orchestrator = orchestrator;
        _browser = browser;
        _settingsStore = settingsStore;
        _resourceHandler = resourceHandler;
        _dialogs = dialogs;
        _launchContext = launchContext;
        _logger = logger;
    }

    public void CancelActiveJob() => _activeJobCts?.Cancel();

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
                    initialView = Environment.GetEnvironmentVariable("UNPACKER_INITIAL_VIEW")
                },
                "window.getState" => GetWindowState(owner),
                "window.minimize" => MinimizeWindow(owner),
                "window.toggleMaximize" => ToggleMaximizeWindow(owner),
                "window.close" => CloseWindow(owner),
                "window.setTitle" => SetWindowTitle(owner, param),
                "window.setTheme" => SetWindowTheme(owner, param),
                "settings.get" => _settingsStore.Load(),
                "settings.save" => SaveSettings(param),
                "env.inspect" => await _envService.InspectAsync(GetString(param, "customPythonPath"), GetBool(param, "useSystemDirectly")),
                "env.setupVenv" => await SetupVenvAsync(param, EmitEvent),
                "plugins.list" => _envService.ListDecryptPlugins(),
                "dialog.pickFolder" => ToDialogDto(_dialogs.PickFolder(owner, GetString(param, "title") ?? "选择文件夹", GetString(param, "initialDir"))),
                "dialog.pickFile" => ToDialogDto(_dialogs.PickFile(owner, GetString(param, "title") ?? "选择文件", GetString(param, "filter") ?? "所有文件 (*.*)|*.*")),
                "scan.run" => await RunScanAsync(param, EmitEvent),
                "unpack.start" => await RunUnpackAsync(param, EmitEvent),
                "unpack.cancel" => CancelJobDto(),
                "browser.categories" => GetCategories(param),
                "browser.list" => ListFiles(param),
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
        var env = await _envService.InspectAsync(py, false);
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
        var cts = new CancellationTokenSource();
        if (Interlocked.CompareExchange(ref _activeJobCts, cts, null) is not null)
        {
            cts.Dispose();
            throw new InvalidOperationException("已有解包任务正在运行，请先等待或取消。");
        }
        var ct = cts.Token;

        try
        {
            return await _orchestrator.RunAsync(opts, _lastScan, ev => EmitThrottledProgress(ev, emitEvent), ct);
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
            var prev = Interlocked.Exchange(ref _activeJobCts, null);
            prev?.Dispose();
        }
    }

    private object CancelJobDto()
    {
        var cts = Volatile.Read(ref _activeJobCts);
        if (cts is not null)
        {
            try { cts.Cancel(); }
            catch (ObjectDisposedException) { }
        }
        return new { cancelled = true };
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
        return _browser.RenameFile(dir, rel, newName);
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

    private static object InspectPath(JsonElement param)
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
                return new
                {
                    exists = true,
                    isDirectory = true,
                    isFile = false,
                    kind = "folder",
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
                string kind = ext switch
                {
                    ".zip" => "zip",
                    ".bnk" or ".pck" or ".wem" => "audio",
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
        bool force = ev.Completed == 0 || ev.Completed >= ev.Total || ev.Phase is "done" or "cancelled" or "discover";
        if (!force && now - Interlocked.Read(ref _lastProgressTickMs) < 120) return;
        Interlocked.Exchange(ref _lastProgressTickMs, now);
        emitEvent("progress", ev);
    }

    private static object ToDialogDto((bool Selected, string? Path) res) => new { selected = res.Selected, path = res.Path };

    private static string? GetString(JsonElement el, string prop)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    private static bool GetBool(JsonElement el, string prop)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.True;
}
