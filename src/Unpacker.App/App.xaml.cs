using System.IO;
using System.Windows;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using UnityBundleUnpacker.App.Services;
using UnityBundleUnpacker.Core;
using UnityBundleUnpacker.Core.Workspace;

namespace UnityBundleUnpacker.App;

public sealed record AppLaunchContext(string? InitialInputPath, string? InitialWorkspacePath = null);

public partial class App : Application
{
    private ServiceProvider? _serviceProvider;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        string? initialArg = e.Args.FirstOrDefault(arg =>
            !string.IsNullOrWhiteSpace(arg) && (Directory.Exists(arg) || File.Exists(arg)));

        string? initialInput = null;
        string? initialWorkspace = null;
        if (initialArg is not null)
        {
            string full = Path.GetFullPath(initialArg);
            var wsProbe = new WorkspaceService();
            if (File.Exists(full) && wsProbe.IsWorkspaceManifestFile(full))
            {
                initialWorkspace = full;
            }
            else if (Directory.Exists(full) && wsProbe.FindManifestInDirectory(full) is not null)
            {
                initialWorkspace = full;
            }
            else
            {
                initialInput = full;
            }
        }

        var services = new ServiceCollection();
        services.AddLogging(b =>
        {
            b.SetMinimumLevel(LogLevel.Information);
            b.AddDebug();
        });
        services.AddUnpackerCore();
        services.AddSingleton(new AppLaunchContext(initialInput, initialWorkspace));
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
