using Microsoft.Extensions.DependencyInjection;
using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Audio;
using UnityBundleUnpacker.Core.Browsing;
using UnityBundleUnpacker.Core.Indexing;
using UnityBundleUnpacker.Core.RuntimeEnv;
using UnityBundleUnpacker.Core.Scheduling;
using UnityBundleUnpacker.Core.Settings;
using UnityBundleUnpacker.Core.Video;
using UnityBundleUnpacker.Core.Workspace;

namespace UnityBundleUnpacker.Core;

public static class ServiceCollectionExtensions
{
    public static IServiceCollection AddUnpackerCore(this IServiceCollection services)
    {
        services.AddSingleton<ISettingsStore, JsonSettingsStore>();
        services.AddSingleton<IBundleIndexingService, BundleIndexingService>();
        services.AddSingleton<IPythonEnvironmentService, PythonEnvironmentManager>();
        services.AddSingleton<IWwiseAudioService, WwiseAudioService>();
        services.AddSingleton<IUsmVideoService, UsmVideoService>();
        services.AddSingleton<IAssetBrowserService, AssetBrowserService>();
        services.AddSingleton<IWorkspaceService, WorkspaceService>();
        services.AddSingleton<IUnpackOrchestrator, UnpackOrchestrator>();
        return services;
    }
}
