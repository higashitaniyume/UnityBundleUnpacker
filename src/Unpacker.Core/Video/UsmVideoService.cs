using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Text;
using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.Video;

/// <summary>
/// Demuxes CRIWARE .usm videos and transcodes them via FFmpeg into playable MP4 or transparent VP9 WebM
/// inside &lt;outputRoot&gt;/VideoClip/Decoded/.
/// </summary>
public sealed class UsmVideoService : IUsmVideoService
{
    public UsmProbeInfo Inspect(string usmPath) => CriUsmDemuxer.Inspect(usmPath);

    public async Task<List<VideoTranscodeManifestEntry>> DecodeAllAsync(
        IReadOnlyList<string> usmPaths,
        IReadOnlyList<LooseVideoEntry> looseVideoFiles,
        string outputRoot,
        string ffmpegPath,
        string? vgmstreamCliPath,
        string outputFormat,
        ulong? decryptKey,
        int maxConcurrency,
        Action<UnpackProgressEvent>? onProgress,
        CancellationToken ct,
        Action<UnpackLogEvent>? onLog = null)
    {
        var items = new List<(string SourcePath, string DisplayName)>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (string p in usmPaths)
        {
            if (File.Exists(p) && seen.Add(Path.GetFullPath(p)))
                items.Add((Path.GetFullPath(p), Path.GetFileName(p)));
        }
        foreach (var lv in looseVideoFiles)
        {
            if (File.Exists(lv.SourcePath) && seen.Add(Path.GetFullPath(lv.SourcePath)))
                items.Add((Path.GetFullPath(lv.SourcePath), lv.FileName));
        }

        if (items.Count == 0) return [];

        string decodedRoot = Path.Combine(outputRoot, "VideoClip", "Decoded");
        Directory.CreateDirectory(decodedRoot);

        string normalizedFormat = NormalizeFormat(outputFormat);
        int parallelism = Math.Clamp(maxConcurrency, 1, 4);
        var sw = Stopwatch.StartNew();
        var results = new ConcurrentBag<VideoTranscodeManifestEntry>();
        var activeSlots = new string?[parallelism];
        int completed = 0;
        int decodedOk = 0;
        int failed = 0;

        onLog?.Invoke(new("info", "Video",
            $"开始转码 {items.Count} 个 CRI USM 视频 (格式={normalizedFormat}, 并发={parallelism}) → {decodedRoot}"));
        onProgress?.Invoke(new UnpackProgressEvent(
            Phase: "video",
            Completed: 0,
            Total: items.Count,
            ExportedFiles: 0,
            ErrorCount: 0,
            ElapsedSeconds: 0,
            CurrentItem: items[0].DisplayName,
            Message: $"正在转码 CRI USM 视频 (0/{items.Count})",
            ActiveWorkers: Math.Min(parallelism, items.Count),
            ActiveItems: items.Take(parallelism).Select((x, idx) => $"[V{idx + 1}] {x.DisplayName}").ToList(),
            Detail: $"目标目录: VideoClip/Decoded ({normalizedFormat})"
        ));

        var queue = new ConcurrentQueue<(string SourcePath, string DisplayName)>(items);

        List<string> SnapshotActive()
        {
            var snap = new List<string>(activeSlots.Length);
            for (int i = 0; i < activeSlots.Length; i++)
            {
                string? v = Volatile.Read(ref activeSlots[i]);
                if (v is not null) snap.Add(v);
            }
            return snap;
        }

        var workers = Enumerable.Range(0, Math.Min(parallelism, items.Count)).Select(slotIdx => Task.Run(async () =>
        {
            while (!ct.IsCancellationRequested && queue.TryDequeue(out var item))
            {
                Volatile.Write(ref activeSlots[slotIdx], $"[V{slotIdx + 1}] {item.DisplayName}");
                onProgress?.Invoke(new UnpackProgressEvent(
                    Phase: "video",
                    Completed: Volatile.Read(ref completed),
                    Total: items.Count,
                    ExportedFiles: Volatile.Read(ref decodedOk),
                    ErrorCount: Volatile.Read(ref failed),
                    ElapsedSeconds: sw.Elapsed.TotalSeconds,
                    CurrentItem: item.DisplayName,
                    Message: $"正在转码 CRI USM 视频 ({Volatile.Read(ref completed)}/{items.Count})",
                    ActiveWorkers: SnapshotActive().Count,
                    ActiveItems: SnapshotActive(),
                    Detail: $"正在解复用并转码: {item.DisplayName}"
                ));

                VideoTranscodeManifestEntry entry;
                try
                {
                    entry = await TranscodeSingleAsync(
                        item.SourcePath,
                        outputRoot,
                        decodedRoot,
                        ffmpegPath,
                        vgmstreamCliPath,
                        normalizedFormat,
                        decryptKey,
                        ct).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    throw;
                }
                catch (Exception ex)
                {
                    entry = new VideoTranscodeManifestEntry(
                        SourceUsmFile: item.SourcePath,
                        OutputRelativePath: "",
                        Format: normalizedFormat,
                        OutputBytes: 0,
                        Success: false,
                        Width: 0,
                        Height: 0,
                        FrameRate: 0,
                        HasAlpha: false,
                        HasAudio: false,
                        Error: ex.Message
                    );
                }
                finally
                {
                    Volatile.Write(ref activeSlots[slotIdx], null);
                }

                results.Add(entry);
                int doneNow = Interlocked.Increment(ref completed);
                int okNow = entry.Success ? Interlocked.Increment(ref decodedOk) : Volatile.Read(ref decodedOk);
                int failNow = !entry.Success ? Interlocked.Increment(ref failed) : Volatile.Read(ref failed);

                if (entry.Success)
                {
                    string alphaTag = entry.HasAlpha ? (entry.Format == "webm" ? " · 透明Alpha" : " · 已合成黑底") : "";
                    string audioTag = entry.HasAudio ? " + 音轨" : "";
                    onLog?.Invoke(new("ok", "Video",
                        $"[{doneNow}/{items.Count}] {item.DisplayName} → {entry.OutputRelativePath} ({entry.Width}×{entry.Height}{alphaTag}{audioTag})"));
                }
                else
                {
                    onLog?.Invoke(new("err", "Video",
                        $"[{doneNow}/{items.Count}] {item.DisplayName} 转码失败: {entry.Error}"));
                }

                onProgress?.Invoke(new UnpackProgressEvent(
                    Phase: "video",
                    Completed: doneNow,
                    Total: items.Count,
                    ExportedFiles: okNow,
                    ErrorCount: failNow,
                    ElapsedSeconds: sw.Elapsed.TotalSeconds,
                    CurrentItem: item.DisplayName,
                    Message: $"正在转码 CRI USM 视频 ({doneNow}/{items.Count})",
                    ActiveWorkers: SnapshotActive().Count,
                    ActiveItems: SnapshotActive(),
                    Detail: entry.Success ? $"已完成: {entry.OutputRelativePath}" : $"失败: {item.DisplayName}"
                ));
            }
        }, ct)).ToList();

        await Task.WhenAll(workers).ConfigureAwait(false);
        return results.OrderBy(r => r.SourceUsmFile, StringComparer.OrdinalIgnoreCase).ToList();
    }

    private static async Task<VideoTranscodeManifestEntry> TranscodeSingleAsync(
        string usmPath,
        string outputRoot,
        string decodedRoot,
        string ffmpegPath,
        string? vgmstreamCliPath,
        string requestedFormat,
        ulong? decryptKey,
        CancellationToken ct)
    {
        string tempDir = Path.Combine(Path.GetTempPath(), $"ubu_usm_{Guid.NewGuid():N}");
        try
        {
            var demux = CriUsmDemuxer.Demux(usmPath, tempDir, decryptKey, ct);
            var info = demux.Info;
            if (string.IsNullOrWhiteSpace(demux.VideoStreamPath))
                throw new InvalidDataException("USM 容器中未找到有效的 @SFV 视频流（如已加密，请在配置中填入 64 位 CRI 解密密钥）。");

            bool hasAlpha = !string.IsNullOrWhiteSpace(demux.AlphaStreamPath);
            string targetFormat = requestedFormat switch
            {
                "mp4" => "mp4",
                "webm" => "webm",
                _ => hasAlpha ? "webm" : "mp4"
            };

            // Optional embedded @SFA audio decode via vgmstream-cli
            string? decodedWavPath = null;
            if (demux.AudioStreamPaths.Count > 0 && !string.IsNullOrWhiteSpace(vgmstreamCliPath) && File.Exists(vgmstreamCliPath))
            {
                string candWav = Path.Combine(tempDir, "audio.wav");
                var (aOk, _) = await RunProcessAsync(
                    vgmstreamCliPath,
                    ["-i", "-o", candWav, demux.AudioStreamPaths[0]],
                    ct).ConfigureAwait(false);
                if (aOk && File.Exists(candWav) && new FileInfo(candWav).Length > 44)
                    decodedWavPath = candWav;
            }

            string stem = SanitizeFileStem(Path.GetFileNameWithoutExtension(usmPath));
            string ext = targetFormat == "webm" ? ".webm" : ".mp4";
            string outPath = Path.Combine(decodedRoot, stem + ext);
            string tmpOut = outPath + ".tmp" + ext;

            int dispW = info.DisplayWidth > 0 ? info.DisplayWidth : info.CodedWidth;
            int dispH = info.DisplayHeight > 0 ? info.DisplayHeight : info.CodedHeight;
            int codedW = info.CodedWidth > 0 ? info.CodedWidth : dispW;
            int codedH = info.CodedHeight > 0 ? info.CodedHeight : dispH;
            double fps = info.FrameRate > 0 ? info.FrameRate : 30.0;

            bool needsCrop = dispW > 0 && dispH > 0 && (dispW < codedW || dispH < codedH);
            int evenW = dispW > 0 ? Math.Max(2, dispW & ~1) : 0;
            int evenH = dispH > 0 ? Math.Max(2, dispH & ~1) : 0;

            var args = new List<string> { "-y", "-hide_banner", "-loglevel", "error" };

            // Input 0: color video elementary stream
            if (demux.VideoStreamPath.EndsWith(".m1v", StringComparison.OrdinalIgnoreCase) ||
                demux.VideoStreamPath.EndsWith(".264", StringComparison.OrdinalIgnoreCase))
            {
                args.AddRange(["-r", fps.ToString("0.###", CultureInfo.InvariantCulture)]);
            }
            args.AddRange(["-i", demux.VideoStreamPath]);

            // Input 1 (optional): alpha video elementary stream
            int audioInputIdx = 1;
            if (hasAlpha)
            {
                if (demux.AlphaStreamPath!.EndsWith(".m1v", StringComparison.OrdinalIgnoreCase) ||
                    demux.AlphaStreamPath.EndsWith(".264", StringComparison.OrdinalIgnoreCase))
                {
                    args.AddRange(["-r", fps.ToString("0.###", CultureInfo.InvariantCulture)]);
                }
                args.AddRange(["-i", demux.AlphaStreamPath]);
                audioInputIdx = 2;
            }

            // Optional decoded audio input
            bool hasAudio = decodedWavPath is not null;
            if (hasAudio)
            {
                args.AddRange(["-i", decodedWavPath!]);
            }

            if (targetFormat == "webm")
            {
                if (hasAlpha)
                {
                    string cropExpr = needsCrop ? $",crop={dispW}:{dispH}:0:0" : "";
                    string filter = $"[0:v]format=rgb24[rgb];[1:v]scale=in_range=full:out_range=full,format=gray[a];[rgb][a]alphamerge{cropExpr},format=yuva420p[vout]";
                    args.AddRange(["-filter_complex", filter, "-map", "[vout]"]);
                }
                else
                {
                    if (needsCrop) args.AddRange(["-vf", $"crop={dispW}:{dispH}:0:0,format=yuv420p"]);
                    else args.AddRange(["-pix_fmt", "yuv420p"]);
                    args.AddRange(["-map", "0:v:0"]);
                }

                if (hasAudio)
                    args.AddRange(["-map", $"{audioInputIdx}:a:0", "-c:a", "libopus", "-b:a", "128k"]);
                else
                    args.Add("-an");

                args.AddRange([
                    "-c:v", "libvpx-vp9",
                    "-pix_fmt", hasAlpha ? "yuva420p" : "yuv420p",
                    "-crf", "24",
                    "-b:v", "0",
                    "-deadline", "good",
                    "-cpu-used", "2",
                    "-auto-alt-ref", "0",
                    "-shortest",
                    tmpOut
                ]);
            }
            else
            {
                // Standard MP4 (H.264 TV-range yuv420p + faststart for maximum player compatibility)
                if (hasAlpha)
                {
                    // Premultiply RGB with alpha over clean black background so edge bleed is masked cleanly
                    int outW = evenW > 0 ? evenW : (codedW & ~1);
                    int outH = evenH > 0 ? evenH : (codedH & ~1);
                    string cropExpr = outW > 0 && outH > 0 ? $",crop={outW}:{outH}:0:0" : "";
                    string filter = $"[0:v]format=rgb24[rgb];[1:v]scale=in_range=full:out_range=full,format=gray[a];[rgb][a]alphamerge{cropExpr}[fg];[fg]split[fg1][fg2];[fg1]drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill,format=rgb24[bg];[bg][fg2]overlay=shortest=1,scale=out_range=tv,format=yuv420p[vout]";
                    args.AddRange(["-filter_complex", filter, "-map", "[vout]"]);
                }
                else
                {
                    var vfParts = new List<string>();
                    if (evenW > 0 && evenH > 0 && (evenW != codedW || evenH != codedH))
                        vfParts.Add($"crop={evenW}:{evenH}:0:0");
                    else
                        vfParts.Add("pad=ceil(iw/2)*2:ceil(ih/2)*2");
                    vfParts.Add("scale=out_range=tv");
                    vfParts.Add("format=yuv420p");
                    args.AddRange(["-vf", string.Join(",", vfParts), "-map", "0:v:0"]);
                }

                if (hasAudio)
                    args.AddRange(["-map", $"{audioInputIdx}:a:0", "-c:a", "aac", "-b:a", "192k"]);
                else
                    args.Add("-an");

                args.AddRange([
                    "-c:v", "libx264",
                    "-pix_fmt", "yuv420p",
                    "-color_range", "tv",
                    "-crf", "18",
                    "-preset", "fast",
                    "-movflags", "+faststart",
                    "-shortest",
                    tmpOut
                ]);
            }

            var (ok, stderr) = await RunProcessAsync(ffmpegPath, args, ct).ConfigureAwait(false);
            if (!ok || !File.Exists(tmpOut) || new FileInfo(tmpOut).Length == 0)
            {
                throw new InvalidOperationException(string.IsNullOrWhiteSpace(stderr)
                    ? "FFmpeg 转码失败，未生成有效输出文件。"
                    : $"FFmpeg 转码失败: {stderr.Trim()}");
            }

            File.Move(tmpOut, outPath, overwrite: true);
            long outBytes = new FileInfo(outPath).Length;
            string rel = Path.GetRelativePath(outputRoot, outPath).Replace('\\', '/');

            return new VideoTranscodeManifestEntry(
                SourceUsmFile: usmPath,
                OutputRelativePath: rel,
                Format: targetFormat,
                OutputBytes: outBytes,
                Success: true,
                Width: targetFormat == "mp4" && evenW > 0 ? evenW : dispW,
                Height: targetFormat == "mp4" && evenH > 0 ? evenH : dispH,
                FrameRate: fps,
                HasAlpha: hasAlpha,
                HasAudio: hasAudio,
                Error: null
            );
        }
        finally
        {
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { }
        }
    }

    private static async Task<(bool Ok, string Stderr)> RunProcessAsync(
        string exe,
        IReadOnlyList<string> args,
        CancellationToken ct)
    {
        var psi = new ProcessStartInfo
        {
            FileName = exe,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardErrorEncoding = Encoding.UTF8
        };
        foreach (string a in args) psi.ArgumentList.Add(a);

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException($"无法启动进程: {exe}");
        var errTask = proc.StandardError.ReadToEndAsync(ct);
        var outTask = proc.StandardOutput.ReadToEndAsync(ct);

        try
        {
            await proc.WaitForExitAsync(ct).ConfigureAwait(false);
            string err = await errTask.ConfigureAwait(false);
            _ = await outTask.ConfigureAwait(false);
            return (proc.ExitCode == 0, err);
        }
        catch (OperationCanceledException)
        {
            try { proc.Kill(entireProcessTree: true); } catch { }
            throw;
        }
    }

    private static string NormalizeFormat(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "auto";
        return raw.Trim().ToLowerInvariant() switch
        {
            "mp4" => "mp4",
            "webm" => "webm",
            _ => "auto"
        };
    }

    private static string SanitizeFileStem(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "video";
        var sb = new StringBuilder(raw.Length);
        char[] invalid = Path.GetInvalidFileNameChars();
        foreach (char c in raw.Trim())
            sb.Append(Array.IndexOf(invalid, c) >= 0 ? '_' : c);
        string s = sb.ToString().Trim('.');
        return string.IsNullOrEmpty(s) ? "video" : s;
    }
}
