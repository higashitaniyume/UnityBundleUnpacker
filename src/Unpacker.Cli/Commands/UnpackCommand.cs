using System.CommandLine;
using System.Text.Json;
using Spectre.Console;
using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Cli.Commands;

internal static class UnpackCommand
{
    public static Command Build(IUnpackOrchestrator orchestrator)
    {
        var inputArg = new Argument<string>("input") { Description = "源文件夹或 ZIP 压缩包路径" };
        var outOpt = new Option<string?>("--output", "-o") { Description = "解包输出目录（默认同级 *_unpacked）" };
        var workersOpt = new Option<int>("--workers", "-w")
        {
            Description = "常驻 Python UnityPy Worker 进程数",
            DefaultValueFactory = _ => Math.Clamp(Environment.ProcessorCount, 2, 12)
        };
        workersOpt.Validators.Add(r =>
        {
            if (r.GetValueOrDefault<int>() is < 1 or > 32)
                r.AddError("--workers 必须在 1 到 32 之间");
        });

        var typesOpt = new Option<string?>("--types", "-t")
        {
            Description = "逗号分隔导出类型 (Texture2D,Sprite,VideoClip,TextAsset,Audio,Font,Mesh,Shader,Cubemap,AnimationClip,Material)"
        };
        var pngCompOpt = new Option<int>("--png-compress")
        {
            Description = "PNG 压缩级别 (1-6)",
            DefaultValueFactory = _ => 3
        };
        var keepStrippedOpt = new Option<bool>("--keep-stripped") { Description = "额外保留剥离前缀后的标准 UnityFS bundle" };
        var noAudioOpt = new Option<bool>("--no-audio-decode") { Description = "跳过 Wwise .bnk/.pck/.wem 解码" };
        var loopAudioOpt = new Option<bool>("--loop-audio") { Description = "保留 Wwise 循环点（默认 -i 单遍无循环解码）" };
        var noUsmOpt = new Option<bool>("--no-usm-decode") { Description = "跳过 CRIWARE .usm 视频转码（仅保留原始 .usm）" };
        var usmFormatOpt = new Option<string>("--usm-format")
        {
            Description = "CRI USM 转码输出格式: auto (有透明→WebM，无透明→MP4) | mp4 | webm",
            DefaultValueFactory = _ => "auto"
        };
        usmFormatOpt.Validators.Add(r =>
        {
            string? val = r.GetValueOrDefault<string>();
            if (!string.IsNullOrEmpty(val) &&
                !val.Equals("auto", StringComparison.OrdinalIgnoreCase) &&
                !val.Equals("mp4", StringComparison.OrdinalIgnoreCase) &&
                !val.Equals("webm", StringComparison.OrdinalIgnoreCase))
            {
                r.AddError("--usm-format 仅支持 auto、mp4 或 webm");
            }
        });
        var usmKeyOpt = new Option<string?>("--usm-key") { Description = "可选：64 位 CRI 解密密钥（十六进制如 0x0011223344556677 或十进制）" };
        var ffmpegOpt = new Option<string?>("--ffmpeg") { Description = "手动指定 ffmpeg.exe 路径" };
        var noLocalStageOpt = new Option<bool>("--no-local-stage") { Description = "禁用网络映射盘自动本地暂存" };
        var pluginOpt = new Option<string?>("--plugin") { Description = "自定义 Python 解密插件脚本路径 (.py)" };
        var pythonOpt = new Option<string?>("--python", "-p") { Description = "手动指定系统 python.exe" };
        var useSysOpt = new Option<bool>("--use-system-python") { Description = "直接使用已装好 UnityPy 的系统 Python" };
        var jsonOpt = new Option<bool>("--json") { Description = "以 JSON 输出最终解包汇总" };

        var cmd = new Command("unpack", "解包指定目录或 ZIP 中的所有 Unity Bundle（含链式依赖还原、Wwise 音频解码与 CRI USM 转码）");
        cmd.Add(inputArg);
        cmd.Add(outOpt);
        cmd.Add(workersOpt);
        cmd.Add(typesOpt);
        cmd.Add(pngCompOpt);
        cmd.Add(keepStrippedOpt);
        cmd.Add(noAudioOpt);
        cmd.Add(loopAudioOpt);
        cmd.Add(noUsmOpt);
        cmd.Add(usmFormatOpt);
        cmd.Add(usmKeyOpt);
        cmd.Add(ffmpegOpt);
        cmd.Add(noLocalStageOpt);
        cmd.Add(pluginOpt);
        cmd.Add(pythonOpt);
        cmd.Add(useSysOpt);
        cmd.Add(jsonOpt);

        cmd.SetAction(async (parseResult, ct) =>
        {
            string input = parseResult.GetValue(inputArg)!;
            string fullIn = Path.GetFullPath(input);
            string output = parseResult.GetValue(outOpt)
                ?? Path.Combine(Path.GetDirectoryName(fullIn) ?? Environment.CurrentDirectory, Path.GetFileNameWithoutExtension(fullIn) + "_unpacked");

            var opts = new UnpackOptions
            {
                InputPath = fullIn,
                OutputDir = Path.GetFullPath(output),
                MaxWorkers = parseResult.GetValue(workersOpt),
                PngCompressionLevel = Math.Clamp(parseResult.GetValue(pngCompOpt), 1, 6),
                KeepStrippedBundles = parseResult.GetValue(keepStrippedOpt),
                DecodeWwiseAudio = !parseResult.GetValue(noAudioOpt),
                IgnoreAudioLoops = !parseResult.GetValue(loopAudioOpt),
                DecodeUsmVideo = !parseResult.GetValue(noUsmOpt),
                UsmOutputFormat = parseResult.GetValue(usmFormatOpt) ?? "auto",
                UsmDecryptKey = parseResult.GetValue(usmKeyOpt),
                CustomFfmpegPath = parseResult.GetValue(ffmpegOpt),
                StageLocallyIfNetworkDrive = !parseResult.GetValue(noLocalStageOpt),
                DecryptPluginPath = parseResult.GetValue(pluginOpt),
                CustomPythonPath = parseResult.GetValue(pythonOpt),
                UseSystemPythonDirectly = parseResult.GetValue(useSysOpt),
            };

            string? typesStr = parseResult.GetValue(typesOpt);
            if (!string.IsNullOrWhiteSpace(typesStr))
            {
                opts.ExportTypes = typesStr.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
            }

            bool asJson = parseResult.GetValue(jsonOpt);
            UnpackSummary summary;

            if (asJson)
            {
                summary = await orchestrator.RunAsync(opts, ct: ct);
                Console.WriteLine(JsonSerializer.Serialize(summary, new JsonSerializerOptions { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase }));
                return summary.Cancelled ? 130 : (summary.ErrorCount == 0 ? 0 : 1);
            }

            summary = await AnsiConsole.Progress()
                .AutoClear(false)
                .Columns(
                    new TaskDescriptionColumn(),
                    new ProgressBarColumn(),
                    new PercentageColumn(),
                    new ElapsedTimeColumn(),
                    new SpinnerColumn())
                .StartAsync(async ctx =>
                {
                    var task = ctx.AddTask("[cyan]初始化解包任务...[/]", autoStart: true);
                    task.IsIndeterminate = true;

                    return await orchestrator.RunAsync(opts, onProgress: ev =>
                    {
                        task.Description = Markup.Escape($"[{ev.Phase}] {ev.Message ?? ""} (导出 {ev.ExportedFiles} · 错误 {ev.ErrorCount})");
                        if (ev.Total > 0)
                        {
                            task.IsIndeterminate = false;
                            task.MaxValue = ev.Total;
                            task.Value = Math.Min(ev.Completed, ev.Total);
                        }
                        else
                        {
                            task.IsIndeterminate = true;
                        }
                    }, ct: ct);
                });

            string title = summary.Cancelled
                ? $"[bold yellow]解包已停止 ({summary.ElapsedSeconds:F2}s)[/]"
                : $"[bold green]解包完成 ({summary.ElapsedSeconds:F2}s)[/]";
            var table = new Table().Border(TableBorder.Rounded).Title(title);
            table.AddColumn("资源类型 / 指标");
            table.AddColumn(new TableColumn("数量").RightAligned());

            table.AddRow("处理 Bundle", $"{summary.BundlesProcessed} / {summary.BundlesTotal}");
            table.AddRow("链式依赖还原", summary.ChainedBundlesResolved.ToString());
            table.AddRow("Wwise 音频解码", $"{summary.AudioTracksDecoded} (失败 {summary.AudioTracksFailed})");
            table.AddRow("CRI USM 视频转码", $"{summary.VideosDecoded} (失败 {summary.VideosFailed})");
            table.AddRow("错误总数", summary.ErrorCount == 0 ? "[green]0[/]" : $"[red]{summary.ErrorCount}[/]");
            table.AddEmptyRow();

            foreach (var (k, v) in summary.ExportedCounts)
                table.AddRow(Markup.Escape(k), v.ToString());

            AnsiConsole.Write(table);
            AnsiConsole.MarkupLine($"[cyan]输出目录:[/] {Markup.Escape(summary.OutputDir)}");
            return summary.Cancelled ? 130 : (summary.ErrorCount == 0 ? 0 : 1);
        });

        return cmd;
    }
}
