using System.CommandLine;
using System.Text;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using UnityBundleUnpacker.Cli.Commands;
using UnityBundleUnpacker.Core;
using UnityBundleUnpacker.Core.Abstractions;

namespace UnityBundleUnpacker.Cli;

internal static class Program
{
    public static async Task<int> Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;

        var services = new ServiceCollection();
        services.AddLogging(b =>
        {
            b.SetMinimumLevel(LogLevel.Warning);
            b.AddSimpleConsole(o => o.SingleLine = true);
        });
        services.AddUnpackerCore();

        await using var sp = services.BuildServiceProvider();

        var root = BuildRootCommand(sp);
        return await root.Parse(args).InvokeAsync();
    }

    internal static RootCommand BuildRootCommand(IServiceProvider sp)
    {
        var root = new RootCommand("UnityBundleUnpacker — 通用 Unity AssetBundle 链式解包与 Wwise 音频解码工具 (.NET 10 + UnityPy + vgmstream)");
        root.Add(EnvCommand.Build(sp.GetRequiredService<IPythonEnvironmentService>()));
        root.Add(SetupVenvCommand.Build(sp.GetRequiredService<IPythonEnvironmentService>()));
        root.Add(ScanCommand.Build(sp.GetRequiredService<IBundleIndexingService>()));
        root.Add(UnpackCommand.Build(sp.GetRequiredService<IUnpackOrchestrator>()));
        return root;
    }
}
