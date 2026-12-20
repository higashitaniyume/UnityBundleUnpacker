using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using UnityBundleUnpacker.App.Services;

namespace UnityBundleUnpacker.App;

public partial class MainWindow : Window
{
    private const int DwmwaUseImmersiveDarkMode = 20;
    private const int SmCxSizeFrame = 32;
    private const int SmCySizeFrame = 33;
    private const int SmCxPaddedBorder = 92;
    private const int WmNcLButtonDown = 0x00A1;
    private const int HtCaption = 2;
    private const uint MonitorDefaultToNearest = 2;

    private static readonly Dictionary<string, int> ResizeHitTests = new(StringComparer.OrdinalIgnoreCase)
    {
        ["left"] = 10,
        ["right"] = 11,
        ["top"] = 12,
        ["topLeft"] = 13,
        ["topRight"] = 14,
        ["bottom"] = 15,
        ["bottomLeft"] = 16,
        ["bottomRight"] = 17,
    };

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo
    {
        public int CbSize;
        public NativeRect RcMonitor;
        public NativeRect RcWork;
        public uint DwFlags;
    }

    [DllImport("dwmapi.dll", PreserveSig = true)]
    private static extern int DwmSetWindowAttribute(nint hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetricsForDpi(int nIndex, uint dpi);

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern nint SendMessage(nint hWnd, int msg, nint wParam, nint lParam);

    [DllImport("user32.dll")]
    private static extern nint MonitorFromWindow(nint hwnd, uint dwFlags);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetMonitorInfo(nint hMonitor, ref MonitorInfo lpmi);

    private readonly VirtualHostResourceHandler _resourceHandler;
    private readonly WebViewRpcDispatcher _rpcDispatcher;

    public MainWindow(
        VirtualHostResourceHandler resourceHandler,
        WebViewRpcDispatcher rpcDispatcher)
    {
        _resourceHandler = resourceHandler;
        _rpcDispatcher = rpcDispatcher;

        InitializeComponent();
        SourceInitialized += OnSourceInitialized;
        Loaded += OnLoaded;
        StateChanged += OnWindowStateChanged;
        Activated += (_, _) => EmitWindowActive(true);
        Deactivated += (_, _) => EmitWindowActive(false);
        Closing += (_, _) => _rpcDispatcher.CancelActiveJob();
        PreviewDragOver += OnDragOver;
        Drop += OnDrop;
    }

    private void OnSourceInitialized(object? sender, EventArgs e)
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd != 0)
        {
            int dark = 1;
            _ = DwmSetWindowAttribute(hwnd, DwmwaUseImmersiveDarkMode, ref dark, sizeof(int));
            FitInitialWindowToMonitorWorkArea(hwnd);
        }
        ApplyMaximizedBoundsCompensation();
    }

    protected override void OnDpiChanged(DpiScale oldDpi, DpiScale newDpi)
    {
        base.OnDpiChanged(oldDpi, newDpi);
        ApplyMaximizedBoundsCompensation();
        string json = JsonSerializer.Serialize(new
        {
            type = "event",
            @event = "windowDpi",
            data = new { scaleX = newDpi.DpiScaleX, scaleY = newDpi.DpiScaleY, pixelsPerInch = newDpi.PixelsPerInchX }
        });
        PostJson(json);
    }

    public void BeginNativeResize(string edge)
    {
        if (WindowState != WindowState.Normal) return;
        if (!ResizeHitTests.TryGetValue(edge, out int hitTest)) return;
        var hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd == 0) return;
        ReleaseCapture();
        SendMessage(hwnd, WmNcLButtonDown, (nint)hitTest, 0);
    }

    public void BeginNativeDrag()
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd == 0) return;
        ReleaseCapture();
        SendMessage(hwnd, WmNcLButtonDown, (nint)HtCaption, 0);
    }

    private void FitInitialWindowToMonitorWorkArea(nint hwnd)
    {
        if (WindowState != WindowState.Normal) return;
        var monitor = MonitorFromWindow(hwnd, MonitorDefaultToNearest);
        if (monitor == 0) return;

        var mi = new MonitorInfo { CbSize = Marshal.SizeOf<MonitorInfo>() };
        if (!GetMonitorInfo(monitor, ref mi)) return;

        var dpi = VisualTreeHelper.GetDpi(this);
        double scaleX = Math.Max(1.0, dpi.DpiScaleX);
        double scaleY = Math.Max(1.0, dpi.DpiScaleY);

        double workLeft = mi.RcWork.Left / scaleX;
        double workTop = mi.RcWork.Top / scaleY;
        double workW = (mi.RcWork.Right - mi.RcWork.Left) / scaleX;
        double workH = (mi.RcWork.Bottom - mi.RcWork.Top) / scaleY;

        if (workW <= 0 || workH <= 0) return;

        // Clamp MinWidth/MinHeight if screen work area is extremely tight (e.g. 200% DPI)
        if (MinWidth > workW - 32) MinWidth = Math.Max(640, workW - 32);
        if (MinHeight > workH - 32) MinHeight = Math.Max(420, workH - 32);

        double maxW = Math.Max(MinWidth, Math.Floor(workW * 0.92));
        double maxH = Math.Max(MinHeight, Math.Floor(workH * 0.92));

        bool adjusted = false;
        if (Width > maxW)
        {
            Width = maxW;
            adjusted = true;
        }
        if (Height > maxH)
        {
            Height = maxH;
            adjusted = true;
        }

        if (adjusted || Left < workLeft || Top < workTop || Left + Width > workLeft + workW || Top + Height > workTop + workH)
        {
            Left = workLeft + Math.Max(0, (workW - Width) / 2.0);
            Top = workTop + Math.Max(0, (workH - Height) / 2.0);
        }
    }

    private static int GetMetricForDpi(int index, uint dpi)
    {
        try { return GetSystemMetricsForDpi(index, dpi); }
        catch (EntryPointNotFoundException) { return GetSystemMetrics(index); }
    }

    public void ApplyDwmTheme(bool isDark)
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd != 0)
        {
            int dark = isDark ? 1 : 0;
            _ = DwmSetWindowAttribute(hwnd, DwmwaUseImmersiveDarkMode, ref dark, sizeof(int));
        }
    }

    private void OnWindowStateChanged(object? sender, EventArgs e)
    {
        ApplyMaximizedBoundsCompensation();
        string state = WindowState switch
        {
            WindowState.Maximized => "maximized",
            WindowState.Minimized => "minimized",
            _ => "normal"
        };
        string json = JsonSerializer.Serialize(new
        {
            type = "event",
            @event = "windowState",
            data = new { state, isMaximized = WindowState == WindowState.Maximized }
        });
        PostJson(json);
    }

    private void EmitWindowActive(bool active)
    {
        string json = JsonSerializer.Serialize(new
        {
            type = "event",
            @event = "windowActive",
            data = new { active }
        });
        PostJson(json);
    }

    private void ApplyMaximizedBoundsCompensation()
    {
        if (WindowState == WindowState.Maximized)
        {
            var dpi = VisualTreeHelper.GetDpi(this);
            uint dpiX = (uint)Math.Max(96, Math.Round(dpi.PixelsPerInchX));
            uint dpiY = (uint)Math.Max(96, Math.Round(dpi.PixelsPerInchY));
            int padX = GetMetricForDpi(SmCxPaddedBorder, dpiX);
            int padY = GetMetricForDpi(SmCxPaddedBorder, dpiY);
            double hx = (GetMetricForDpi(SmCxSizeFrame, dpiX) + padX) / Math.Max(1.0, dpi.DpiScaleX);
            double hy = (GetMetricForDpi(SmCySizeFrame, dpiY) + padY) / Math.Max(1.0, dpi.DpiScaleY);
            RootGrid.Margin = new Thickness(hx, hy, hx, hy);
        }
        else
        {
            RootGrid.Margin = new Thickness(0);
        }
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        try
        {
            string? ver = null;
            try { ver = CoreWebView2Environment.GetAvailableBrowserVersionString(); } catch { }
            if (string.IsNullOrWhiteSpace(ver))
            {
                var res = MessageBox.Show(
                    "未检测到 Microsoft Edge WebView2 运行时。\n是否立即打开微软官方下载页安装 Evergreen WebView2 Runtime？",
                    "缺少 WebView2 运行时",
                    MessageBoxButton.YesNo,
                    MessageBoxImage.Warning);
                if (res == MessageBoxResult.Yes)
                {
                    Process.Start(new ProcessStartInfo("https://developer.microsoft.com/microsoft-edge/webview2/") { UseShellExecute = true });
                }
                Close();
                return;
            }

            WebView.DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, 24, 24, 24);

            string userDataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "UnityBundleUnpacker",
                "WebView2");
            Directory.CreateDirectory(userDataDir);

            var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
            await WebView.EnsureCoreWebView2Async(env);

            var core = WebView.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreDevToolsEnabled = true;
            core.Settings.IsStatusBarEnabled = false;
            // Official WebView2 non-client region support (enables CSS app-region: drag / no-drag for custom title bar)
            core.Settings.IsNonClientRegionSupportEnabled = true;

            _resourceHandler.Attach(core);
            core.NavigationStarting += OnNavigationStarting;
            core.WebMessageReceived += OnWebMessageReceived;

            string? capturePath = Environment.GetEnvironmentVariable("UNPACKER_CAPTURE_SCREENSHOT");
            if (!string.IsNullOrWhiteSpace(capturePath))
            {
                core.NavigationCompleted += async (_, _) =>
                {
                    try
                    {
                        await Task.Delay(5000);
                        Directory.CreateDirectory(Path.GetDirectoryName(capturePath)!);
                        await using var fs = new FileStream(capturePath, FileMode.Create, FileAccess.Write, FileShare.None);
                        await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, fs);
                    }
                    finally
                    {
                        Close();
                    }
                };
            }

            string? devUrl = Environment.GetEnvironmentVariable("UNPACKER_DEV_URL");
            core.Navigate(!string.IsNullOrWhiteSpace(devUrl)
                ? devUrl
                : $"https://{VirtualHostResourceHandler.AppHost}/index.html");
        }
        catch (Exception ex)
        {
            MessageBox.Show($"初始化 WebView2 失败:\n{ex.Message}", "启动错误", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private static void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (e.Uri.StartsWith("file://", StringComparison.OrdinalIgnoreCase))
        {
            e.Cancel = true;
        }
    }

    private void OnDragOver(object sender, DragEventArgs e)
    {
        if (e.Data.GetDataPresent(DataFormats.FileDrop))
        {
            e.Effects = DragDropEffects.Copy;
            e.Handled = true;
        }
    }

    private void OnDrop(object sender, DragEventArgs e)
    {
        if (!e.Data.GetDataPresent(DataFormats.FileDrop)) return;
        if (e.Data.GetData(DataFormats.FileDrop) is string[] { Length: > 0 } files)
        {
            EmitDroppedPaths(files);
        }
    }

    private async void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        // Official WebView2 file/folder drag-and-drop bridge via postMessageWithAdditionalObjects
        if (e.AdditionalObjects is { Count: > 0 })
        {
            var droppedPaths = new List<string>();
            foreach (object? obj in e.AdditionalObjects)
            {
                if (obj is CoreWebView2File file && !string.IsNullOrWhiteSpace(file.Path))
                {
                    droppedPaths.Add(file.Path);
                }
            }
            if (droppedPaths.Count > 0)
            {
                EmitDroppedPaths([.. droppedPaths]);
                return;
            }
        }

        await _rpcDispatcher.HandleMessageAsync(this, e.WebMessageAsJson, PostJson);
    }

    private void EmitDroppedPaths(string[] paths)
    {
        string json = JsonSerializer.Serialize(new
        {
            type = "event",
            @event = "droppedPaths",
            data = new { paths }
        });
        PostJson(json);
    }

    private void PostJson(string json)
    {
        Dispatcher.InvokeAsync(() => WebView.CoreWebView2?.PostWebMessageAsJson(json));
    }
}
