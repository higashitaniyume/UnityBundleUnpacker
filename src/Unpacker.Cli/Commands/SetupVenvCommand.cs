using System.CommandLine;
using Spectre.Console;
using UnityBundleUnpacker.Core.Abstractions;

namespace UnityBundleUnpacker.Cli.Commands;

internal static class SetupVenvCommand
{
    public static Command Build(IPythonEnvironmentService envService)
    {
        var pythonOpt = new Option<string?>("--python", "-p") { Description = "用于创建私有 venv 的系统 python.exe（留空自动探测）" };
        var mirrorOpt = new Option<string>("--mirror", "-m")
        {
            Description = "PyPI 镜像源 (tsinghua | aliyun | tencent | pypi 或完整 URL)",
            DefaultValueFactory = _ => "tsinghua"
        };
        var wheelsOpt = new Option<string?>("--offline-wheels") { Description = "离线 wheelhouse 目录（无网机器离线安装）" };

        var cmd = new Command("setup-venv", "基于系统 Python 创建应用私有 venv 并安装 UnityPy 与 Pillow");
        cmd.Add(pythonOpt);
        cmd.Add(mirrorOpt);
        cmd.Add(wheelsOpt);

        cmd.SetAction(async (parseResult, ct) =>
        {
            string? py = parseResult.GetValue(pythonOpt);
            string mirror = parseResult.GetValue(mirrorOpt) ?? "tsinghua";
            string? wheels = parseResult.GetValue(wheelsOpt);

            if (string.IsNullOrWhiteSpace(py))
            {
                var status = await envService.InspectAsync(ct: ct);
                py = status.SelectedSystemPython?.ExecutablePath;
                if (string.IsNullOrWhiteSpace(py))
                {
                    AnsiConsole.MarkupLine("[red]未检测到系统 Python 3.10+ (64位)，请先安装或使用 --python 指定路径。[/]");
                    return 2;
                }
            }

            AnsiConsole.MarkupLine($"[cyan]使用解释器:[/] {Markup.Escape(py)}");
            var (ok, _) = await envService.SetupAppVenvAsync(py, mirror, wheels, line =>
            {
                AnsiConsole.WriteLine(line);
            }, ct);

            AnsiConsole.MarkupLine(ok ? "[green]✓ 私有 Python 环境初始化成功[/]" : "[red]✗ 私有 Python 环境初始化失败[/]");
            return ok ? 0 : 1;
        });

        return cmd;
    }
}
