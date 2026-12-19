using System.IO;
using System.Windows;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using UnityBundleUnpacker.App.Services;
using UnityBundleUnpacker.Core;

namespace UnityBundleUnpacker.App;

public sealed record AppLaunchContext(string? InitialInputPath);

public partial class App : Application
{
    private ServiceProvider? _serviceProvider;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        string? initialPath = e.Args.FirstOrDefault(arg =>
            !string.IsNullOrWhiteSpace(arg) && (Directory.Exists(arg) || File.Exists(arg)));

        var services = new ServiceCollection();
        services.AddLogging(b =>
        {
            b.SetMinimumLevel(LogLevel.Information);
            b.AddDebug();
        });
        services.AddUnpackerCore();
        services.AddSingleton(new AppLaunchContext(initialPath is not null ? Path.GetFullPath(initialPath) : null));
        services.AddSingleton<VirtualHostResourceHandler>();
        services.AddSingleton<NativeDialogService>();
        services.AddSingleton<WebViewRpcDispatcher>();
        services.AddSingleton<MainWindow>();

        _serviceProvider = services.BuildServiceProvider();
        var mainWindow = _serviceProvider.GetRequiredService<MainWindow>();
        MainWindow = mainWindow;
        mainWindow.Show();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _serviceProvider?.Dispose();
        base.OnExit(e);
    }
}
