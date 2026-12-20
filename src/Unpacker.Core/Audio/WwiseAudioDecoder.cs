using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.Audio;

/// <summary>
/// Parses Wwise SoundBanks (.bnk: BKHD/DIDX/DATA/HIRC), Wwise File Packages (.pck: AKPK),
/// and loose .wem files, resolves FNV-1 event names via HIRC, and decodes all WEM codecs
/// (0x8311 PTADPCM, 0xFFFF Vorbis, IMA, Opus, PCM, etc.) to standard WAV via vgmstream-cli.
/// </summary>
public static partial class WwiseAudioDecoder
{
    private static readonly HashSet<byte> HircNodeTypes = [2, 5, 6, 7, 9, 10, 11, 12, 13];

    [GeneratedRegex(@"[<>:""/\\|?*\x00-\x1f]")]
    private static partial Regex InvalidCharsRegex();

    public static uint Fnv1Hash32(string name)
    {
        uint h = 2166136261u;
        foreach (byte b in Encoding.UTF8.GetBytes(name.ToLowerInvariant()))
        {
            h = unchecked((h * 16777619u) ^ b);
        }
        return h;
    }

    public sealed record ParsedBnk(
        string BankName,
        Dictionary<uint, byte[]> Media,
        Dictionary<uint, (byte Type, byte[] Payload)> HircObjects
    );

    public static ParsedBnk ParseBnk(string bankName, ReadOnlySpan<byte> data)
    {
        var didx = new List<(uint Id, int Offset, int Size)>();
        var hirc = new Dictionary<uint, (byte Type, byte[] Payload)>();
        int dataStart = -1;
        int pos = 0;

        while (pos + 8 <= data.Length)
        {
            var tag = data.Slice(pos, 4);
            int sz = BinaryPrimitives.ReadInt32LittleEndian(data.Slice(pos + 4, 4));
            int body = pos + 8;
            if (sz < 0 || body + sz > data.Length) break;

            if (tag.SequenceEqual("DIDX"u8))
            {
                for (int i = 0; i + 12 <= sz; i += 12)
                {
                    uint id = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(body + i, 4));
                    int off = BinaryPrimitives.ReadInt32LittleEndian(data.Slice(body + i + 4, 4));
                    int len = BinaryPrimitives.ReadInt32LittleEndian(data.Slice(body + i + 8, 4));
                    if (off >= 0 && len > 0) didx.Add((id, off, len));
                }
            }
            else if (tag.SequenceEqual("DATA"u8))
            {
                dataStart = body;
            }
            else if (tag.SequenceEqual("HIRC"u8) && sz >= 4)
            {
                uint count = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(body, 4));
                int p = body + 4;
                int end = body + sz;
                for (uint i = 0; i < count && p + 9 <= end; i++)
                {
                    byte otype = data[p];
                    int osize = BinaryPrimitives.ReadInt32LittleEndian(data.Slice(p + 1, 4));
                    if (osize < 4 || p + 5 + osize > end) break;
                    uint oid = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(p + 5, 4));
                    hirc[oid] = (otype, data.Slice(p + 9, osize - 4).ToArray());
                    p += 5 + osize;
                }
            }

            pos = body + sz;
        }

        var media = new Dictionary<uint, byte[]>();
        if (dataStart >= 0)
        {
            foreach (var (id, off, len) in didx)
            {
                if ((long)dataStart + off + len <= data.Length)
                {
                    media[id] = data.Slice(dataStart + off, len).ToArray();
                }
            }
        }

        return new ParsedBnk(bankName, media, hirc);
    }

    /// <summary>
    /// Extracts embedded .bnk and .wem entries from a Wwise AKPK (.pck) file package.
    /// </summary>
    public static (List<(uint Id, byte[] Data)> Banks, List<(uint Id, byte[] Data)> Wems) ParsePck(ReadOnlySpan<byte> data)
    {
        var banks = new List<(uint, byte[])>();
        var wems = new List<(uint, byte[])>();
        if (data.Length < 28 || !data[..4].SequenceEqual("AKPK"u8)) return (banks, wems);

        uint headerSize = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(4, 4));
        uint endianFlag = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(8, 4));
        if (endianFlag != 1) return (banks, wems); // Little-endian PC/mobile packages

        uint langMapSize = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(12, 4));
        uint bankTableSize = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(16, 4));
        uint streamTableSize = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(20, 4));

        int p = 28 + (int)langMapSize;
        if (p + 4 <= data.Length && bankTableSize >= 4)
        {
            uint bankCount = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(p, 4));
            int bp = p + 4;
            for (uint i = 0; i < bankCount && bp + 20 <= data.Length; i++)
            {
                uint id = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(bp, 4));
                uint mult = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(bp + 4, 4));
                uint size = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(bp + 8, 4));
                uint offBlock = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(bp + 12, 4));
                long absOff = (long)offBlock * Math.Max(1u, mult);
                if (absOff >= 0 && absOff + size <= data.Length && size > 0)
                    banks.Add((id, data.Slice((int)absOff, (int)size).ToArray()));
                bp += 20;
            }
        }

        int sp = 28 + (int)langMapSize + (int)bankTableSize;
        if (sp + 4 <= data.Length && streamTableSize >= 4)
        {
            uint streamCount = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(sp, 4));
            int ep = sp + 4;
            for (uint i = 0; i < streamCount && ep + 20 <= data.Length; i++)
            {
                uint id = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(ep, 4));
                uint mult = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(ep + 4, 4));
                uint size = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(ep + 8, 4));
                uint offBlock = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(ep + 12, 4));
                long absOff = (long)offBlock * Math.Max(1u, mult);
                if (absOff >= 0 && absOff + size <= data.Length && size > 0)
                    wems.Add((id, data.Slice((int)absOff, (int)size).ToArray()));
                ep += 20;
            }
        }

        _ = headerSize;
        return (banks, wems);
    }

    public static List<uint> ResolveEventWems(
        uint eventId,
        IReadOnlyDictionary<uint, (byte Type, byte[] Payload)> allObjects,
        HashSet<uint> allMediaIds)
    {
        var result = new List<uint>();
        if (!allObjects.TryGetValue(eventId, out var ev) || ev.Type != 4) return result;

        var seen = new HashSet<uint>();
        var stack = new Stack<uint>();

        foreach (uint aid in ReadEventActions(ev.Payload))
        {
            if (allObjects.TryGetValue(aid, out var action) && action.Type == 3 && action.Payload.Length >= 6)
            {
                stack.Push(BinaryPrimitives.ReadUInt32LittleEndian(action.Payload.AsSpan(2, 4)));
            }
        }

        while (stack.Count > 0)
        {
            uint nid = stack.Pop();
            if (!seen.Add(nid) || !allObjects.TryGetValue(nid, out var node)) continue;

            if (node.Type == 2 && node.Payload.Length >= 9)
            {
                uint src = BinaryPrimitives.ReadUInt32LittleEndian(node.Payload.AsSpan(5, 4));
                if (allMediaIds.Contains(src) && !result.Contains(src)) result.Add(src);
            }
            else
            {
                var payload = node.Payload;
                for (int off = 0; off + 4 <= payload.Length; off++)
                {
                    uint cand = BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(off, 4));
                    if (node.Type == 11 && allMediaIds.Contains(cand) && !result.Contains(cand))
                    {
                        result.Add(cand);
                    }
                    else if (!seen.Contains(cand) && allObjects.TryGetValue(cand, out var child) && HircNodeTypes.Contains(child.Type))
                    {
                        stack.Push(cand);
                    }
                }
            }
        }

        return result;
    }

    private static List<uint> ReadEventActions(byte[] payload)
    {
        var actions = new List<uint>();
        if (payload.Length == 0) return actions;

        byte cnt1 = payload[0];
        if (1 + cnt1 * 4 == payload.Length)
        {
            for (int i = 0; i < cnt1; i++)
                actions.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(1 + i * 4, 4)));
            return actions;
        }

        if (payload.Length >= 4)
        {
            uint cnt4 = BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(0, 4));
            if (4L + cnt4 * 4L == payload.Length)
            {
                for (int i = 0; i < (int)cnt4; i++)
                    actions.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(4 + i * 4, 4)));
            }
        }

        return actions;
    }

    public static async Task<List<AudioTrackManifestEntry>> DecodeAllAsync(
        IReadOnlyList<string> bnkPaths,
        IReadOnlyList<LooseAudioEntry> looseAudioFiles,
        string outputRoot,
        string vgmstreamCliPath,
        bool ignoreLoops,
        int maxConcurrency,
        Action<UnpackProgressEvent>? onProgress,
        CancellationToken ct,
        Action<UnpackLogEvent>? onLog = null)
    {
        var sw = Stopwatch.StartNew();
        var allHirc = new Dictionary<uint, (byte Type, byte[] Payload)>();
        var allMediaIds = new HashSet<uint>();
        var eventIdToName = new Dictionary<uint, string>();
        var bankMediaList = new List<(string GroupName, uint? WemId, byte[]? WemBytes, string? DirectWemPath)>();

        // Collect all .bnk files (both bundle-extracted and loose)
        var allBnkFiles = new HashSet<string>(bnkPaths, StringComparer.OrdinalIgnoreCase);
        foreach (var la in looseAudioFiles)
        {
            if (la.Extension.Equals(".bnk", StringComparison.OrdinalIgnoreCase) && File.Exists(la.SourcePath))
                allBnkFiles.Add(la.SourcePath);
        }

        // 1. Parse all .bnk files & companion .events.json
        var orderedBanks = allBnkFiles.OrderBy(x => x, StringComparer.OrdinalIgnoreCase).ToList();
        onLog?.Invoke(new("info", "Wwise", $"开始解析 Wwise 音频: {orderedBanks.Count} 个 .bnk, {looseAudioFiles.Count} 个散装文件 (ignoreLoops={ignoreLoops})"));
        for (int bi = 0; bi < orderedBanks.Count; bi++)
        {
            string bnkFile = orderedBanks[bi];
            ct.ThrowIfCancellationRequested();
            if (!File.Exists(bnkFile)) continue;

            string bname = Path.GetFileNameWithoutExtension(bnkFile);
            string bfileName = Path.GetFileName(bnkFile);
            onProgress?.Invoke(new UnpackProgressEvent(
                Phase: "audio",
                Completed: bi,
                Total: orderedBanks.Count,
                ExportedFiles: 0,
                ErrorCount: 0,
                ElapsedSeconds: sw.Elapsed.TotalSeconds,
                CurrentItem: bfileName,
                Message: $"正在解析 Wwise SoundBank ({bi + 1}/{orderedBanks.Count}): {bfileName}",
                ActiveWorkers: 1,
                ActiveItems: [bfileName],
                Detail: "读取 BKHD / DIDX / DATA / HIRC 索引与事件表"
            ));
            var parsed = ParseBnk(bname, await File.ReadAllBytesAsync(bnkFile, ct).ConfigureAwait(false));
            foreach (var (oid, obj) in parsed.HircObjects) allHirc[oid] = obj;
            foreach (var (wid, wemBytes) in parsed.Media)
            {
                allMediaIds.Add(wid);
                bankMediaList.Add((bname, wid, wemBytes, null));
            }

            int beforeEvents = eventIdToName.Count;
            string evJson = Path.ChangeExtension(bnkFile, ".events.json");
            if (File.Exists(evJson))
            {
                TryLoadEventNamesJson(evJson, eventIdToName);
            }
            int addedEvents = eventIdToName.Count - beforeEvents;
            onLog?.Invoke(new("info", "Wwise", $"解析 Bank: {bfileName} → WEM={parsed.Media.Count}, HIRC={parsed.HircObjects.Count}{(addedEvents > 0 ? $", 事件名=+{addedEvents}" : "")}"));
        }

        // 2. Parse any loose .pck (AKPK) and loose .wem files
        foreach (var la in looseAudioFiles)
        {
            ct.ThrowIfCancellationRequested();
            if (!File.Exists(la.SourcePath)) continue;

            if (la.Extension.Equals(".pck", StringComparison.OrdinalIgnoreCase))
            {
                string pckName = Path.GetFileNameWithoutExtension(la.SourcePath);
                var (pckBanks, pckWems) = ParsePck(await File.ReadAllBytesAsync(la.SourcePath, ct).ConfigureAwait(false));
                foreach (var (bid, bdata) in pckBanks)
                {
                    var parsed = ParseBnk($"{pckName}_{bid}", bdata);
                    foreach (var (oid, obj) in parsed.HircObjects) allHirc[oid] = obj;
                    foreach (var (wid, wemBytes) in parsed.Media)
                    {
                        allMediaIds.Add(wid);
                        bankMediaList.Add(($"{pckName}/{bid}", wid, wemBytes, null));
                    }
                }
                foreach (var (wid, wemBytes) in pckWems)
                {
                    allMediaIds.Add(wid);
                    bankMediaList.Add((pckName, wid, wemBytes, null));
                }
            }
            else if (la.Extension.Equals(".wem", StringComparison.OrdinalIgnoreCase))
            {
                uint? parsedId = uint.TryParse(Path.GetFileNameWithoutExtension(la.FileName), out uint wid) ? wid : null;
                if (parsedId.HasValue) allMediaIds.Add(parsedId.Value);
                bankMediaList.Add(("_loose_wem", parsedId, null, la.SourcePath));
            }
        }

        if (bankMediaList.Count == 0)
        {
            onLog?.Invoke(new("warn", "Wwise", "所选 SoundBank 中未包含可解码的 WEM 音频流（可能为纯事件/Init 索引库）。"));
            return [];
        }

        // 3. Map WemId -> Event names via HIRC
        var wemToEvents = new Dictionary<uint, List<string>>();
        foreach (var (eid, ename) in eventIdToName)
        {
            foreach (uint wid in ResolveEventWems(eid, allHirc, allMediaIds))
            {
                if (!wemToEvents.TryGetValue(wid, out var list))
                {
                    list = [];
                    wemToEvents[wid] = list;
                }
                if (!list.Contains(ename, StringComparer.OrdinalIgnoreCase)) list.Add(ename);
            }
        }

        onLog?.Invoke(new("info", "Wwise", $"共发现 {bankMediaList.Count} 条 WEM 音轨（HIRC 事件名命中 {wemToEvents.Count} 条），启动 vgmstream-cli 并发转码..."));

        string decodedRoot = Path.Combine(outputRoot, "Audio", "Decoded");
        string tempWemDir = Path.Combine(Path.GetTempPath(), $"ubu_wem_{Guid.NewGuid():N}");
        Directory.CreateDirectory(decodedRoot);
        Directory.CreateDirectory(tempWemDir);

        var results = new ConcurrentBag<AudioTrackManifestEntry>();
        int total = bankMediaList.Count;
        int done = 0;

        try
        {
            var jobs = new List<(string Group, uint? WemId, string WemPath, string WavPath, List<string> Events)>(total);
            var usedPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            for (int i = 0; i < bankMediaList.Count; i++)
            {
                var (group, wid, wemBytes, directPath) = bankMediaList[i];
                string wemPath;
                if (directPath is not null)
                {
                    wemPath = directPath;
                }
                else
                {
                    wemPath = Path.Combine(tempWemDir, $"{i}_{wid ?? 0}.wem");
                    await File.WriteAllBytesAsync(wemPath, wemBytes!, ct).ConfigureAwait(false);
                }

                List<string> events = wid.HasValue && wemToEvents.TryGetValue(wid.Value, out var evs)
                    ? evs.OrderBy(x => x, StringComparer.Ordinal).ToList()
                    : [];

                string baseName = events.Count > 0
                    ? $"{Sanitize(events[0])}__{wid}"
                    : wid.HasValue ? wid.Value.ToString() : Sanitize(Path.GetFileNameWithoutExtension(directPath ?? $"track_{i}"));

                string groupDir = Path.Combine(decodedRoot, SanitizePath(group));
                string wavPath = Path.Combine(groupDir, $"{baseName}.wav");
                int dup = 2;
                while (!usedPaths.Add(wavPath))
                {
                    wavPath = Path.Combine(groupDir, $"{baseName}_{dup++}.wav");
                }

                jobs.Add((group, wid, wemPath, wavPath, events));
            }

            int maxDop = Math.Clamp(maxConcurrency, 1, 8);
            var activeDecoding = new ConcurrentDictionary<int, string>();
            int failedCount = 0;
            int okCount = 0;

            await Parallel.ForEachAsync(
                jobs,
                new ParallelOptions
                {
                    MaxDegreeOfParallelism = maxDop,
                    CancellationToken = ct
                },
                async (job, token) =>
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(job.WavPath)!);
                    string label = $"{job.Group}/{Path.GetFileName(job.WavPath)}";
                    int tid = Environment.CurrentManagedThreadId;
                    activeDecoding[tid] = label;
                    try
                    {
                        var entry = await DecodeSingleWemAsync(vgmstreamCliPath, job.Group, job.WemId, job.WemPath, job.WavPath, outputRoot, job.Events, ignoreLoops, token).ConfigureAwait(false);
                        results.Add(entry);
                        int c = Interlocked.Increment(ref done);
                        int ok = entry.Success ? Interlocked.Increment(ref okCount) : Volatile.Read(ref okCount);
                        int err = entry.Success ? Volatile.Read(ref failedCount) : Interlocked.Increment(ref failedCount);
                        var activeSnapshot = activeDecoding.ToArray();
                        var activeList = new List<string>(Math.Min(6, activeSnapshot.Length));
                        for (int idx = 0; idx < activeSnapshot.Length && activeList.Count < 6; idx++)
                            activeList.Add(activeSnapshot[idx].Value);
                        onProgress?.Invoke(new UnpackProgressEvent(
                            Phase: "audio",
                            Completed: c,
                            Total: total,
                            ExportedFiles: ok,
                            ErrorCount: err,
                            ElapsedSeconds: sw.Elapsed.TotalSeconds,
                            CurrentItem: label,
                            Message: $"正在解码 Wwise 音频 ({c}/{total})",
                            ActiveWorkers: Math.Max(1, activeSnapshot.Length),
                            ActiveItems: activeList,
                            Detail: entry.Success
                                ? $"已解码: {Path.GetFileName(job.WavPath)} ({entry.Encoding ?? "WAV"} · {entry.Duration ?? "-"})"
                                : $"解码失败: {Path.GetFileName(job.WavPath)} ({entry.Error})"
                        ));
                        if (entry.Success)
                        {
                            onLog?.Invoke(new("ok", "Wwise", $"[{c}/{total}] ✓ {entry.OutputRelativePath} ({entry.SampleRate ?? "-"}, {entry.Channels ?? "-"}ch, {entry.Encoding ?? "WAV"}, {entry.Duration ?? "-"}, {entry.OutputBytes / 1024.0:F1} KB)"));
                        }
                        else
                        {
                            onLog?.Invoke(new("err", "Wwise", $"[{c}/{total}] ✗ {label}: {entry.Error}"));
                        }
                    }
                    finally
                    {
                        activeDecoding.TryRemove(tid, out _);
                    }
                }).ConfigureAwait(false);
        }
        finally
        {
            try { Directory.Delete(tempWemDir, recursive: true); } catch { }
        }

        var ordered = results.OrderBy(r => r.OutputRelativePath, StringComparer.OrdinalIgnoreCase).ToList();
        string manifestPath = Path.Combine(decodedRoot, "audio_manifest.json");
        string manifestJson = JsonSerializer.Serialize(new
        {
            totalTracks = ordered.Count,
            decodedOk = ordered.Count(x => x.Success),
            failed = ordered.Count(x => !x.Success),
            totalMb = Math.Round(ordered.Sum(x => x.OutputBytes) / (1024.0 * 1024.0), 2),
            tracks = ordered
        }, new JsonSerializerOptions { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase });
        await File.WriteAllTextAsync(manifestPath, manifestJson, Encoding.UTF8, ct).ConfigureAwait(false);

        return ordered;
    }

    private static async Task<AudioTrackManifestEntry> DecodeSingleWemAsync(
        string vgmstreamExe,
        string group,
        uint? wemId,
        string wemPath,
        string wavPath,
        string outputRoot,
        List<string> events,
        bool ignoreLoops,
        CancellationToken ct)
    {
        var psi = new ProcessStartInfo
        {
            FileName = vgmstreamExe,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        if (ignoreLoops) psi.ArgumentList.Add("-i");
        psi.ArgumentList.Add("-o");
        psi.ArgumentList.Add(wavPath);
        psi.ArgumentList.Add(wemPath);

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start vgmstream-cli.");
        var stdoutTask = proc.StandardOutput.ReadToEndAsync(ct);
        var stderrTask = proc.StandardError.ReadToEndAsync(ct);
        await proc.WaitForExitAsync(ct).ConfigureAwait(false);
        string stdout = await stdoutTask.ConfigureAwait(false);
        string stderr = await stderrTask.ConfigureAwait(false);

        bool ok = proc.ExitCode == 0 && File.Exists(wavPath) && new FileInfo(wavPath).Length > 44;
        if (!ok && File.Exists(wavPath))
        {
            try { File.Delete(wavPath); } catch { }
        }

        string? sr = null, ch = null, enc = null, dur = null;
        foreach (string line in stdout.Split('\n'))
        {
            int colon = line.IndexOf(':');
            if (colon <= 0) continue;
            string k = line[..colon].Trim();
            string v = line[(colon + 1)..].Trim();
            if (k.Equals("sample rate", StringComparison.OrdinalIgnoreCase)) sr = v;
            else if (k.Equals("channels", StringComparison.OrdinalIgnoreCase)) ch = v;
            else if (k.Equals("encoding", StringComparison.OrdinalIgnoreCase)) enc = v;
            else if (k.Equals("play duration", StringComparison.OrdinalIgnoreCase)) dur = v;
        }

        long bytes = ok ? new FileInfo(wavPath).Length : 0;
        string relOut = Path.GetRelativePath(outputRoot, wavPath).Replace('\\', '/');
        return new AudioTrackManifestEntry(
            SourceBankOrFile: group,
            WemId: wemId,
            EventNames: events,
            OutputRelativePath: relOut,
            OutputBytes: bytes,
            Success: ok,
            SampleRate: sr,
            Channels: ch,
            Encoding: enc,
            Duration: dur,
            Error: ok ? null : (string.IsNullOrWhiteSpace(stderr) ? stdout.Trim() : stderr.Trim())
        );
    }

    private static void TryLoadEventNamesJson(string jsonPath, Dictionary<uint, string> eventMap)
    {
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllBytes(jsonPath));
            if (doc.RootElement.TryGetProperty("eventNames", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var el in arr.EnumerateArray())
                {
                    string? name = el.GetString();
                    if (!string.IsNullOrWhiteSpace(name))
                        eventMap[Fnv1Hash32(name)] = name;
                }
            }
        }
        catch { }
    }

    private static string Sanitize(string s)
    {
        string cleaned = InvalidCharsRegex().Replace(s, "_").Trim().TrimEnd('.');
        return string.IsNullOrEmpty(cleaned) ? "unnamed" : cleaned;
    }

    private static string SanitizePath(string s)
    {
        var parts = s.Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries).Select(Sanitize);
        return Path.Combine(parts.ToArray());
    }
}
