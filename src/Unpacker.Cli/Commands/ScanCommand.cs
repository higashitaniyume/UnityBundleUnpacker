using System.CommandLine;
using System.Text.Json;
using Spectre.Console;
using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Cli.Commands;

internal static class ScanCommand
{
    public static Command Build(IBundleIndexingService indexer)
    {
        var inputArg = new Argument<string>("input") { Description = "包含 Unity Bundle 的文件夹路径或 ZIP 压缩包路径" };
        var jsonOpt = new Option<bool>("--json") { Description = "以 JSON 格式输出完整扫描与依赖图结果" };

        var cmd = new Command("scan", "递归扫描目录或 ZIP：检测魔改头部偏移、解析 Catalog 并建立跨包链式 CAB 依赖图");
        cmd.Add(inputArg);
        cmd.Add(jsonOpt);

        cmd.SetAction((parseResult, ct) =>
        {
            string input = parseResult.GetValue(inputArg)!;
            bool asJson = parseResult.GetValue(jsonOpt);

            ScanResult scan;
            if (asJson)
            {
                scan = indexer.ScanAndIndex(input, ct: ct);
                Console.WriteLine(JsonSerializer.Serialize(scan, new JsonSerializerOptions { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase }));
                return Task.FromResult(0);
            }

            scan = AnsiConsole.Status().Start("正在扫描目录与 CAB 依赖图...", ctx =>
            {
                return indexer.ScanAndIndex(input, ev =>
                {
                    ctx.Status(Markup.Escape(ev.Message ?? $"[{ev.Phase}] {ev.Completed}/{ev.Total}"));
                }, ct);
            });

            var table = new Table().Border(TableBorder.Rounded).Title($"[bold cyan]扫描结果 ({scan.ScanElapsedSeconds:F2}s)[/]");
            table.AddColumn("指标");
            table.AddColumn("数值");
            table.AddRow("源路径", Markup.Escape(scan.InputPath));
            table.AddRow("发现 Bundle", $"{scan.TotalBundles} 个（{scan.TotalBundleBytes / 1024.0 / 1024.0:F2} MB）");
            table.AddRow("头部偏移 / 魔改", scan.ObfuscatedBundleCount > 0
                ? $"[yellow]{scan.ObfuscatedBundleCount}[/] ({Markup.Escape(string.Join(", ", scan.DetectedPrefixes.Select(kv => $"{kv.Key}={kv.Value}")))})"
                : "[green]0 (标准 UnityFS)[/]");
            table.AddRow("Unity 版本", Markup.Escape(string.Join(", ", scan.UnityVersions.Select(kv => $"{kv.Key}={kv.Value}"))));
            table.AddRow("Addressables Catalog", scan.CatalogCount.ToString());
            table.AddRow("跨包链式依赖", scan.ChainedBundleCount > 0
                ? $"[cyan]{scan.ChainedBundleCount} 个包[/]（缺失外部 CAB: {scan.MissingExternalCabCount}）"
                : "0");
            table.AddRow("散装 Wwise 音频", $"{scan.LooseAudioCount} 个 (.bnk/.pck/.wem)");
            table.AddRow("散装 CRI USM 视频", $"{scan.LooseVideoCount} 个 (.usm)");

            AnsiConsole.Write(table);

            if (!string.IsNullOrEmpty(scan.DriveWarning))
                AnsiConsole.MarkupLine($"[yellow]! {Markup.Escape(scan.DriveWarning)}[/]");

            return Task.FromResult(0);
        });

        return cmd;
    }
}
