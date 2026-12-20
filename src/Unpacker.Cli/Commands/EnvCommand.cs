using System.CommandLine;
using System.Text.Json;
using Spectre.Console;
using UnityBundleUnpacker.Core.Abstractions;

namespace UnityBundleUnpacker.Cli.Commands;

internal static class EnvCommand
{
    public static Command Build(IPythonEnvironmentService envService)
    {
        var pythonOpt = new Option<string?>("--python", "-p") { Description = "指定自定义 python.exe 路径进行检测" };
        var ffmpegOpt = new Option<string?>("--ffmpeg") { Description = "指定自定义 ffmpeg.exe 路径进行检测" };
        var useSysOpt = new Option<bool>("--use-system-python") { Description = "优先直接使用系统 Python 而非应用私有 venv" };
        var jsonOpt = new Option<bool>("--json") { Description = "以 JSON 格式输出结果" };

        var cmd = new Command("env", "检测系统 Python、应用私有 venv、UnityPy、Pillow、vgmstream 与 FFmpeg/FFprobe 运行环境状态");
        cmd.Add(pythonOpt);
        cmd.Add(ffmpegOpt);
        cmd.Add(useSysOpt);
        cmd.Add(jsonOpt);

        cmd.SetAction(async (parseResult, ct) =>
        {
            string? py = parseResult.GetValue(pythonOpt);
            string? ffmpeg = parseResult.GetValue(ffmpegOpt);
            bool useSys = parseResult.GetValue(useSysOpt);
            bool asJson = parseResult.GetValue(jsonOpt);

            var status = asJson
                ? await envService.InspectAsync(py, useSys, ct, ffmpeg)
                : await AnsiConsole.Status().StartAsync("正在检测系统 Python 与组件状态...", _ => envService.InspectAsync(py, useSys, ct, ffmpeg));

            if (asJson)
            {
                Console.WriteLine(JsonSerializer.Serialize(status, new JsonSerializerOptions { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase }));
                return status.ReadyToUnpack ? 0 : 1;
            }

            var table = new Table().Border(TableBorder.Rounded).Title("[bold cyan]运行环境状态[/]");
            table.AddColumn("组件");
            table.AddColumn("状态");
            table.AddColumn("路径 / 版本");

            if (status.BundledPythonPath is not null)
            {
                table.AddRow("内置 Python", status.BundledPythonReady ? "[green]就绪[/]" : "[yellow]缺少依赖[/]", Markup.Escape(status.BundledPythonPath));
            }
            table.AddRow("系统 Python", status.SystemPythonFound ? "[green]已检测[/]" : "[red]缺失[/]",
                Markup.Escape(status.SelectedSystemPython is { } sp ? $"Python {sp.Version} ({(sp.Is64Bit ? "64位" : "32位")}) - {sp.ExecutablePath}" : "未找到 Python 3.10+ (64位)"));
            table.AddRow("私有 venv", status.AppVenvReady ? "[green]就绪[/]" : "[yellow]未初始化[/]", Markup.Escape(status.AppVenvPath));
            table.AddRow("活动解释器", status.ActivePythonPath is not null ? "[green]就绪[/]" : "[red]未就绪[/]",
                Markup.Escape(status.ActivePythonPath is not null ? $"{status.ActivePythonPath} (UnityPy {status.UnityPyVersion})" : "-"));
            table.AddRow("vgmstream", status.VgmstreamReady ? "[green]就绪[/]" : "[yellow]未找到[/]", Markup.Escape(status.VgmstreamPath ?? "-"));
            string ffmpegCodecs = status.FfmpegReady
                ? $" ({(status.FfmpegHasLibx264 ? "libx264" : "无x264")}/{(status.FfmpegHasLibvpxVp9 ? "libvpx-vp9" : "无vp9")})"
                : "";
            table.AddRow("FFmpeg", status.FfmpegReady ? "[green]就绪[/]" : "[yellow]未找到[/]",
                Markup.Escape(status.FfmpegReady ? $"{status.FfmpegVersion ?? "detected"}{ffmpegCodecs} - {status.FfmpegPath}" : "未检测到（可选，用于 CRI USM 转码 MP4/WebM）"));
            table.AddRow("FFprobe", status.FfprobeReady ? "[green]就绪[/]" : "[dim]未找到[/]", Markup.Escape(status.FfprobePath ?? "-"));
            table.AddRow("Worker 脚本", status.WorkerScriptPath is not null ? "[green]就绪[/]" : "[red]缺失[/]", Markup.Escape(status.WorkerScriptPath ?? "-"));

            AnsiConsole.Write(table);

            if (status.DetectedPythons.Count > 1)
            {
                var pyTable = new Table().Border(TableBorder.Simple).Title("[dim]发现的所有系统 Python[/]");
                pyTable.AddColumn("版本");
                pyTable.AddColumn("架构");
                pyTable.AddColumn("UnityPy");
                pyTable.AddColumn("来源");
                pyTable.AddColumn("路径");
                foreach (var c in status.DetectedPythons)
                {
                    pyTable.AddRow(
                        Markup.Escape(c.Version),
                        c.Is64Bit ? "x64" : "[red]x86[/]",
                        c.HasUnityPy ? $"[green]{Markup.Escape(c.UnityPyVersion ?? "yes")}[/]" : "[dim]-[/]",
                        Markup.Escape(c.Source),
                        Markup.Escape(c.ExecutablePath));
                }
                AnsiConsole.Write(pyTable);
            }

            AnsiConsole.MarkupLine(status.ReadyToUnpack
                ? $"[green]✓ {Markup.Escape(status.StatusMessage)}[/]"
                : $"[yellow]! {Markup.Escape(status.StatusMessage)}[/]");

            return status.ReadyToUnpack ? 0 : 1;
        });

        return cmd;
    }
}
