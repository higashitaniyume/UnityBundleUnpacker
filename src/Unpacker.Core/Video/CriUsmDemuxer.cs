using System.Buffers.Binary;
using System.Globalization;
using System.Text;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.Video;

public sealed record UsmDemuxResult(
    UsmProbeInfo Info,
    string? VideoStreamPath,
    string? AlphaStreamPath,
    List<string> AudioStreamPaths
);

/// <summary>
/// Pure C# CRIWARE Sofdec2 (.usm / CRID) container inspector and demuxer.
/// Supports MPEG-1 (@SFV), H.264, VP9 (wrapped to IVF), dual-stream alpha (@ALP),
/// CRI audio (@SFA ADX/HCA), and optional 64-bit CRI XOR decryption.
/// </summary>
public static class CriUsmDemuxer
{
    public static bool TryParseKey(string? rawKey, out ulong key)
    {
        key = 0;
        if (string.IsNullOrWhiteSpace(rawKey)) return false;
        string s = rawKey.Trim();
        if (s.StartsWith("0x", StringComparison.OrdinalIgnoreCase))
            return ulong.TryParse(s[2..], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out key) && key != 0;
        if (s.Any(c => c is (>= 'a' and <= 'f') or (>= 'A' and <= 'F')))
            return ulong.TryParse(s, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out key) && key != 0;
        return ulong.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out key) && key != 0;
    }

    public static UsmProbeInfo Inspect(string usmPath)
    {
        if (string.IsNullOrWhiteSpace(usmPath) || !File.Exists(usmPath))
            return InvalidInfo("找不到 .usm 文件。", 0);

        long fileSize = 0;
        try
        {
            var fi = new FileInfo(usmPath);
            fileSize = fi.Length;
            if (fileSize < 64)
                return InvalidInfo("文件过小，不是有效的 CRI USM 视频。", fileSize);

            using var fs = new FileStream(usmPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            Span<byte> hdr = stackalloc byte[32];
            fs.ReadExactly(hdr);
            if (!hdr[..4].SequenceEqual("CRID"u8))
                return InvalidInfo("文件头不是 CRID，不是可识别的 CRI USM 视频。", fileSize);

            int codedW = 0, codedH = 0, dispW = 0, dispH = 0, totalFrames = 0;
            double fps = 0;
            byte mpegCodec = 0;
            bool hasAlpha = false;
            var audioChannels = new HashSet<int>();
            string? audioCodec = null;
            bool encryptedSuspected = false;
            bool checkedFirstVideoData = false;

            long pos = 0;
            int chunksScanned = 0;
            while (pos + 32 <= fileSize && chunksScanned < 2048)
            {
                fs.Position = pos;
                fs.ReadExactly(hdr);
                uint chunkSize = BinaryPrimitives.ReadUInt32BigEndian(hdr[4..8]);
                if (chunkSize < 24) break;
                long nextPos = pos + 8L + chunkSize;
                if (nextPos > fileSize) break;

                ushort dataOffset = BinaryPrimitives.ReadUInt16BigEndian(hdr[8..10]);
                ushort paddingSize = BinaryPrimitives.ReadUInt16BigEndian(hdr[10..12]);
                byte channel = hdr[12];
                byte dtype = hdr[15];
                int payloadLen = (int)(chunkSize - dataOffset - paddingSize);
                long payloadPos = pos + 8L + dataOffset;

                bool isSfv = hdr[..4].SequenceEqual("@SFV"u8);
                bool isAlp = hdr[..4].SequenceEqual("@ALP"u8);
                bool isSfa = hdr[..4].SequenceEqual("@SFA"u8);

                if (isAlp) hasAlpha = true;
                if (isSfa) audioChannels.Add(channel);

                if (dtype == 1 && payloadLen > 32 && payloadPos + payloadLen <= fileSize)
                {
                    if (isSfv)
                    {
                        byte[] buf = new byte[payloadLen];
                        fs.Position = payloadPos;
                        fs.ReadExactly(buf);
                        var row = ReadFirstUtfRow(buf);
                        if (row is not null)
                        {
                            codedW = GetInt(row, "width", codedW);
                            codedH = GetInt(row, "height", codedH);
                            dispW = GetInt(row, "disp_width", dispW);
                            dispH = GetInt(row, "disp_height", dispH);
                            if (dispW <= 0) dispW = GetInt(row, "mat_width", codedW);
                            if (dispH <= 0) dispH = GetInt(row, "mat_height", codedH);
                            totalFrames = GetInt(row, "total_frames", totalFrames);
                            mpegCodec = (byte)GetInt(row, "mpeg_codec", mpegCodec);
                            int frN = GetInt(row, "framerate_n", 0);
                            int frD = GetInt(row, "framerate_d", 1000);
                            if (frN > 0 && frD > 0) fps = Math.Round((double)frN / frD, 3);
                            if (GetInt(row, "alpha_type", 0) > 0) hasAlpha = true;
                        }
                    }
                    else if (isSfa)
                    {
                        byte[] buf = new byte[payloadLen];
                        fs.Position = payloadPos;
                        fs.ReadExactly(buf);
                        var row = ReadFirstUtfRow(buf);
                        if (row is not null)
                        {
                            int ac = GetInt(row, "audio_codec", -1);
                            audioCodec = ac switch
                            {
                                2 => "ADX",
                                4 => "HCA",
                                _ => audioCodec ?? "CRI Audio"
                            };
                        }
                    }
                }
                else if (dtype == 0 && isSfv && !checkedFirstVideoData && payloadLen >= 16 && payloadPos + payloadLen <= fileSize)
                {
                    checkedFirstVideoData = true;
                    int probeLen = Math.Min(payloadLen, 1024);
                    byte[] sample = new byte[probeLen];
                    fs.Position = payloadPos;
                    fs.ReadExactly(sample);

                    if (mpegCodec == 0)
                        mpegCodec = GuessCodecFromPayload(sample);

                    if (payloadLen >= 0x240 && mpegCodec is 1 or 5)
                    {
                        // Standard MPEG-1/H.264 streams have start codes (00 00 01) after byte 0x40;
                        // encrypted chunks scramble payload[0x40..].
                        bool hasStartCodeAfter40 = FindAnnexBOrMpegStartCode(sample.AsSpan(0x40));
                        bool startsWithStartCode = sample[0] == 0 && sample[1] == 0 && (sample[2] == 1 || (sample[2] == 0 && sample[3] == 1));
                        if (!startsWithStartCode && !hasStartCodeAfter40)
                            encryptedSuspected = true;
                    }
                }

                pos = nextPos;
                chunksScanned++;
                if (checkedFirstVideoData && (hasAlpha || chunksScanned > 32) && codedW > 0)
                {
                    // Scan slightly past header + first few frames to confirm @ALP / @SFA presence
                    if (chunksScanned >= 64) break;
                }
            }

            if (dispW <= 0) dispW = codedW;
            if (dispH <= 0) dispH = codedH;
            double duration = totalFrames > 0 && fps > 0 ? Math.Round(totalFrames / fps, 2) : 0;

            return new UsmProbeInfo(
                Valid: true,
                Error: null,
                CodedWidth: codedW,
                CodedHeight: codedH,
                DisplayWidth: dispW,
                DisplayHeight: dispH,
                FrameRate: fps,
                TotalFrames: totalFrames,
                DurationSeconds: duration,
                VideoCodec: CodecName(mpegCodec),
                HasAlpha: hasAlpha,
                AudioStreamCount: audioChannels.Count,
                AudioCodec: audioCodec,
                IsEncrypted: encryptedSuspected,
                FileSize: fileSize
            );
        }
        catch (Exception ex)
        {
            return InvalidInfo($"读取 USM 元数据失败: {ex.Message}", fileSize);
        }
    }

    public static UsmDemuxResult Demux(
        string usmPath,
        string workDir,
        ulong? decryptKey = null,
        CancellationToken ct = default)
    {
        var info = Inspect(usmPath);
        if (!info.Valid)
            throw new InvalidDataException(info.Error ?? "无效的 CRI USM 文件。");

        Directory.CreateDirectory(workDir);
        byte mpegCodec = info.VideoCodec switch
        {
            "MPEG-1" => 1,
            "H.264" => 5,
            "VP9" => 9,
            _ => 1
        };

        bool useDecrypt = decryptKey is > 0;
        byte[]? vMask1 = null;
        byte[]? vMask2 = null;
        byte[]? aMask = null;
        if (useDecrypt)
        {
            BuildCriMasks(decryptKey!.Value, out vMask1, out vMask2, out aMask);
        }

        string videoExt = mpegCodec switch
        {
            5 => ".264",
            9 => ".ivf",
            _ => ".m1v"
        };

        string videoOutPath = Path.Combine(workDir, "video" + videoExt);
        string alphaOutPath = Path.Combine(workDir, "alpha" + videoExt);

        FileStream? videoFs = null;
        FileStream? alphaFs = null;
        var audioStreams = new Dictionary<int, (FileStream Stream, string Path, bool ExtensionFinalized)>();
        int videoFrameCount = 0;
        int alphaFrameCount = 0;

        try
        {
            using var fs = new FileStream(usmPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 131072);
            long fileSize = fs.Length;
            byte[] hdr = new byte[32];
            long pos = 0;

            while (pos + 32 <= fileSize)
            {
                ct.ThrowIfCancellationRequested();
                fs.Position = pos;
                fs.ReadExactly(hdr, 0, 32);
                uint chunkSize = BinaryPrimitives.ReadUInt32BigEndian(hdr.AsSpan(4, 4));
                if (chunkSize < 24) break;
                long nextPos = pos + 8L + chunkSize;
                if (nextPos > fileSize) break;

                ushort dataOffset = BinaryPrimitives.ReadUInt16BigEndian(hdr.AsSpan(8, 2));
                ushort paddingSize = BinaryPrimitives.ReadUInt16BigEndian(hdr.AsSpan(10, 2));
                byte channel = hdr[12];
                byte dtype = hdr[15];
                int payloadLen = (int)(chunkSize - dataOffset - paddingSize);
                long payloadPos = pos + 8L + dataOffset;

                if (dtype == 0 && payloadLen > 0 && payloadPos + payloadLen <= fileSize)
                {
                    bool isSfv = hdr.AsSpan(0, 4).SequenceEqual("@SFV"u8);
                    bool isAlp = hdr.AsSpan(0, 4).SequenceEqual("@ALP"u8);
                    bool isSfa = hdr.AsSpan(0, 4).SequenceEqual("@SFA"u8);

                    if (isSfv || isAlp)
                    {
                        byte[] payload = new byte[payloadLen];
                        fs.Position = payloadPos;
                        fs.ReadExactly(payload, 0, payloadLen);

                        if (useDecrypt)
                            DecryptVideoPayload(payload, vMask1!, vMask2!);

                        if (isSfv)
                        {
                            if (videoFs is null)
                            {
                                videoFs = new FileStream(videoOutPath, FileMode.Create, FileAccess.Write, FileShare.None, 131072);
                                if (mpegCodec == 9) WriteIvfFileHeader(videoFs, info.CodedWidth, info.CodedHeight, info.FrameRate);
                            }
                            if (mpegCodec == 9) WriteIvfFrame(videoFs, payload, videoFrameCount);
                            else videoFs.Write(payload, 0, payload.Length);
                            videoFrameCount++;
                        }
                        else
                        {
                            if (alphaFs is null)
                            {
                                alphaFs = new FileStream(alphaOutPath, FileMode.Create, FileAccess.Write, FileShare.None, 131072);
                                if (mpegCodec == 9) WriteIvfFileHeader(alphaFs, info.CodedWidth, info.CodedHeight, info.FrameRate);
                            }
                            if (mpegCodec == 9) WriteIvfFrame(alphaFs, payload, alphaFrameCount);
                            else alphaFs.Write(payload, 0, payload.Length);
                            alphaFrameCount++;
                        }
                    }
                    else if (isSfa)
                    {
                        byte[] payload = new byte[payloadLen];
                        fs.Position = payloadPos;
                        fs.ReadExactly(payload, 0, payloadLen);

                        if (useDecrypt)
                            DecryptAudioPayload(payload, aMask!);

                        if (!audioStreams.TryGetValue(channel, out var entry))
                        {
                            string audioExt = GuessCriAudioExt(payload, info.AudioCodec);
                            string audioPath = Path.Combine(workDir, $"audio_ch{channel}{audioExt}");
                            var afs = new FileStream(audioPath, FileMode.Create, FileAccess.Write, FileShare.None, 65536);
                            entry = (afs, audioPath, true);
                            audioStreams[channel] = entry;
                        }
                        entry.Stream.Write(payload, 0, payload.Length);
                    }
                }

                pos = nextPos;
            }

            if (mpegCodec == 9)
            {
                if (videoFs is not null) PatchIvfFrameCount(videoFs, videoFrameCount);
                if (alphaFs is not null) PatchIvfFrameCount(alphaFs, alphaFrameCount);
            }
        }
        finally
        {
            videoFs?.Dispose();
            alphaFs?.Dispose();
            foreach (var entry in audioStreams.Values)
                entry.Stream.Dispose();
        }

        var audioPaths = audioStreams
            .OrderBy(kv => kv.Key)
            .Select(kv => kv.Value.Path)
            .Where(p => File.Exists(p) && new FileInfo(p).Length > 0)
            .ToList();

        string? finalVideo = File.Exists(videoOutPath) && new FileInfo(videoOutPath).Length > 0 ? videoOutPath : null;
        string? finalAlpha = File.Exists(alphaOutPath) && new FileInfo(alphaOutPath).Length > 0 ? alphaOutPath : null;

        return new UsmDemuxResult(info, finalVideo, finalAlpha, audioPaths);
    }

    private static UsmProbeInfo InvalidInfo(string error, long size)
        => new(false, error, 0, 0, 0, 0, 0, 0, 0, "Unknown", false, 0, null, false, size);

    private static string CodecName(byte codec) => codec switch
    {
        1 => "MPEG-1",
        5 => "H.264",
        9 => "VP9",
        _ => codec == 0 ? "MPEG-1" : $"Codec#{codec}"
    };

    private static byte GuessCodecFromPayload(ReadOnlySpan<byte> sample)
    {
        if (sample.Length >= 5 && sample[0] == 0 && sample[1] == 0 && sample[2] == 0 && sample[3] == 1)
            return 5; // H.264 Annex-B
        if (sample.Length >= 4 && sample[0] == 0 && sample[1] == 0 && sample[2] == 1 && (sample[3] == 0xB3 || sample[3] == 0x00 || sample[3] == 0xB8))
            return 1; // MPEG-1
        return 1;
    }

    private static bool FindAnnexBOrMpegStartCode(ReadOnlySpan<byte> data)
    {
        for (int i = 0; i <= data.Length - 4; i++)
        {
            if (data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1)
                return true;
        }
        return false;
    }

    private static string GuessCriAudioExt(ReadOnlySpan<byte> payload, string? codecHint)
    {
        if (payload.Length >= 4)
        {
            if ((payload[0] & 0x7F) == (byte)'H' && (payload[1] & 0x7F) == (byte)'C' && (payload[2] & 0x7F) == (byte)'A' && (payload[3] & 0x7F) == 0)
                return ".hca";
            if (payload[0] == 0x80 && payload[1] == 0x00)
                return ".adx";
        }
        if (string.Equals(codecHint, "HCA", StringComparison.OrdinalIgnoreCase)) return ".hca";
        if (string.Equals(codecHint, "ADX", StringComparison.OrdinalIgnoreCase)) return ".adx";
        return ".adx";
    }

    private static void WriteIvfFileHeader(Stream s, int width, int height, double fps)
    {
        Span<byte> header = stackalloc byte[32];
        header.Clear();
        "DKIF"u8.CopyTo(header[..4]);
        BinaryPrimitives.WriteUInt16LittleEndian(header[4..6], 0);   // version
        BinaryPrimitives.WriteUInt16LittleEndian(header[6..8], 32);  // header size
        "VP90"u8.CopyTo(header[8..12]);
        BinaryPrimitives.WriteUInt16LittleEndian(header[12..14], (ushort)Math.Max(1, width));
        BinaryPrimitives.WriteUInt16LittleEndian(header[14..16], (ushort)Math.Max(1, height));
        uint rateNum = fps > 0 ? (uint)Math.Max(1, Math.Round(fps * 1000.0)) : 30000u;
        BinaryPrimitives.WriteUInt32LittleEndian(header[16..20], rateNum);
        BinaryPrimitives.WriteUInt32LittleEndian(header[20..24], 1000u);
        BinaryPrimitives.WriteUInt32LittleEndian(header[24..28], 0u); // patched later
        s.Write(header);
    }

    private static void WriteIvfFrame(Stream s, ReadOnlySpan<byte> payload, int frameIndex)
    {
        Span<byte> fh = stackalloc byte[12];
        BinaryPrimitives.WriteUInt32LittleEndian(fh[..4], (uint)payload.Length);
        BinaryPrimitives.WriteUInt64LittleEndian(fh[4..12], (ulong)frameIndex);
        s.Write(fh);
        s.Write(payload);
    }

    private static void PatchIvfFrameCount(Stream s, int frameCount)
    {
        s.Position = 24;
        Span<byte> buf = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32LittleEndian(buf, (uint)frameCount);
        s.Write(buf);
    }

    // ============================== CRI 64-bit XOR Decryption ==============================

    private static void BuildCriMasks(ulong key, out byte[] videoMask1, out byte[] videoMask2, out byte[] audioMask)
    {
        uint k1 = (uint)(key & 0xFFFFFFFFUL);
        uint k2 = (uint)(key >> 32);

        Span<byte> t = stackalloc byte[32];
        t[0] = (byte)(k1 & 0xFF);
        t[1] = (byte)((k1 >> 8) & 0xFF);
        t[2] = (byte)((k1 >> 16) & 0xFF);
        t[3] = (byte)(((k1 >> 24) & 0xFF) - 0x34);
        t[4] = (byte)((k2 & 0xFF) + 0xF9);
        t[5] = (byte)(((k2 >> 8) & 0xFF) ^ 0x13);
        t[6] = (byte)(((k2 >> 16) & 0xFF) + 0x61);
        t[7] = (byte)(t[0] ^ 0xFF);
        t[8] = (byte)(t[1] + t[2]);
        t[9] = (byte)(t[1] - t[7]);
        t[10] = (byte)(t[2] ^ 0xFF);
        t[11] = (byte)(t[1] ^ 0xFF);
        t[12] = (byte)(t[11] + t[9]);
        t[13] = (byte)(t[8] - t[3]);
        t[14] = (byte)(t[13] ^ 0xFF);
        t[15] = (byte)(t[10] - t[11]);
        t[16] = (byte)(t[8] - t[15]);
        t[17] = (byte)(t[16] ^ t[7]);
        t[18] = (byte)(t[14] ^ 0xFF);
        t[19] = (byte)(t[3] ^ 0x10);
        t[20] = (byte)(t[4] - 0x32);
        t[21] = (byte)(t[5] + 0xED);
        t[22] = (byte)(t[6] ^ 0xF3);
        t[23] = (byte)(t[19] - t[15]);
        t[24] = (byte)(t[21] + t[7]);
        t[25] = (byte)(0x21 - t[19]);
        t[26] = (byte)(t[20] ^ t[25]);
        t[27] = (byte)(t[22] + t[23]);
        t[28] = (byte)(t[23] + t[26]);
        t[29] = (byte)(t[21] - t[28]);
        t[30] = (byte)(t[29] ^ t[24]);
        t[31] = (byte)(t[29] - t[27]);

        videoMask1 = new byte[32];
        videoMask2 = new byte[32];
        audioMask = new byte[32];
        ReadOnlySpan<byte> audioSalt = "URUC"u8;

        for (int i = 0; i < 32; i++)
        {
            videoMask1[i] = t[i];
            videoMask2[i] = (byte)(t[i] ^ 0xFF);
            audioMask[i] = (i & 1) == 0 ? (byte)(t[i] ^ 0xFF) : audioSalt[(i >> 1) & 3];
        }
    }

    private static void DecryptVideoPayload(Span<byte> payload, byte[] videoMask1, byte[] videoMask2)
    {
        int dataSize = payload.Length - 0x40;
        if (dataSize < 0x200) return;

        Span<byte> m1 = stackalloc byte[32];
        Span<byte> m2 = stackalloc byte[32];
        videoMask1.CopyTo(m1);
        videoMask2.CopyTo(m2);

        for (int i = 0x100; i < dataSize; i++)
        {
            payload[0x40 + i] ^= m2[i & 0x1F];
            m2[i & 0x1F] = (byte)(payload[0x40 + i] ^ m1[i & 0x1F]);
        }

        for (int i = 0; i < 0x100; i++)
        {
            m1[i & 0x1F] ^= payload[0x40 + 0x100 + i];
            payload[0x40 + i] ^= m1[i & 0x1F];
        }
    }

    private static void DecryptAudioPayload(Span<byte> payload, byte[] audioMask)
    {
        if (payload.Length <= 0x140) return;
        for (int i = 0x140; i < payload.Length; i++)
            payload[i] ^= audioMask[i & 0x1F];
    }

    // ============================== @UTF Table Parser ==============================

    private static Dictionary<string, object?>? ReadFirstUtfRow(ReadOnlySpan<byte> buf)
    {
        if (buf.Length < 32 || !buf[..4].SequenceEqual("@UTF"u8))
            return null;

        uint tableSize = BinaryPrimitives.ReadUInt32BigEndian(buf[4..8]);
        if (tableSize < 24 || 8L + tableSize > buf.Length)
            return null;

        uint rowsOffset = BinaryPrimitives.ReadUInt32BigEndian(buf[8..12]);
        uint stringsOffset = BinaryPrimitives.ReadUInt32BigEndian(buf[12..16]);
        ushort colCount = BinaryPrimitives.ReadUInt16BigEndian(buf[24..26]);
        uint rowCount = BinaryPrimitives.ReadUInt32BigEndian(buf[28..32]);
        if (colCount == 0 || rowCount == 0) return null;

        int strBase = 8 + (int)stringsOffset;
        int colCursor = 32;
        int rowCursor = 8 + (int)rowsOffset;
        if (strBase >= buf.Length || rowCursor > buf.Length) return null;

        var result = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);

        for (int c = 0; c < colCount; c++)
        {
            if (colCursor >= buf.Length) break;
            byte flag = buf[colCursor++];
            byte storage = (byte)(flag & 0xF0);
            byte type = (byte)(flag & 0x0F);

            string colName = $"col_{c}";
            if ((storage & 0x10) != 0)
            {
                if (colCursor + 4 > buf.Length) break;
                uint nameOff = BinaryPrimitives.ReadUInt32BigEndian(buf.Slice(colCursor, 4));
                colCursor += 4;
                colName = ReadCString(buf, strBase + (int)nameOff);
            }

            if ((storage & 0x20) != 0)
            {
                result[colName] = ReadUtfValue(buf, ref colCursor, type, strBase);
            }
            else if ((storage & 0x40) != 0)
            {
                result[colName] = ReadUtfValue(buf, ref rowCursor, type, strBase);
            }
            else
            {
                result[colName] = null;
            }
        }

        return result;
    }

    private static object? ReadUtfValue(ReadOnlySpan<byte> buf, ref int cursor, byte type, int strBase)
    {
        switch (type)
        {
            case 0: // UInt8
                if (cursor + 1 > buf.Length) return 0;
                return (long)buf[cursor++];
            case 1: // Int8
                if (cursor + 1 > buf.Length) return 0;
                return (long)(sbyte)buf[cursor++];
            case 2: // UInt16
                if (cursor + 2 > buf.Length) return 0;
                { long v = BinaryPrimitives.ReadUInt16BigEndian(buf.Slice(cursor, 2)); cursor += 2; return v; }
            case 3: // Int16
                if (cursor + 2 > buf.Length) return 0;
                { long v = BinaryPrimitives.ReadInt16BigEndian(buf.Slice(cursor, 2)); cursor += 2; return v; }
            case 4: // UInt32
                if (cursor + 4 > buf.Length) return 0;
                { long v = BinaryPrimitives.ReadUInt32BigEndian(buf.Slice(cursor, 4)); cursor += 4; return v; }
            case 5: // Int32
                if (cursor + 4 > buf.Length) return 0;
                { long v = BinaryPrimitives.ReadInt32BigEndian(buf.Slice(cursor, 4)); cursor += 4; return v; }
            case 6: // UInt64
                if (cursor + 8 > buf.Length) return 0;
                { ulong v = BinaryPrimitives.ReadUInt64BigEndian(buf.Slice(cursor, 8)); cursor += 8; return (long)Math.Min(v, long.MaxValue); }
            case 7: // Int64
                if (cursor + 8 > buf.Length) return 0;
                { long v = BinaryPrimitives.ReadInt64BigEndian(buf.Slice(cursor, 8)); cursor += 8; return v; }
            case 8: // Float
                if (cursor + 4 > buf.Length) return 0d;
                { double v = BinaryPrimitives.ReadSingleBigEndian(buf.Slice(cursor, 4)); cursor += 4; return v; }
            case 9: // Double
                if (cursor + 8 > buf.Length) return 0d;
                { double v = BinaryPrimitives.ReadDoubleBigEndian(buf.Slice(cursor, 8)); cursor += 8; return v; }
            case 10: // String
                if (cursor + 4 > buf.Length) return "";
                { uint off = BinaryPrimitives.ReadUInt32BigEndian(buf.Slice(cursor, 4)); cursor += 4; return ReadCString(buf, strBase + (int)off); }
            case 11: // Data (offset + size)
                if (cursor + 8 > buf.Length) return null;
                cursor += 8;
                return null;
            default:
                return null;
        }
    }

    private static string ReadCString(ReadOnlySpan<byte> buf, int offset)
    {
        if (offset < 0 || offset >= buf.Length) return "";
        int end = offset;
        while (end < buf.Length && buf[end] != 0) end++;
        return Encoding.UTF8.GetString(buf.Slice(offset, end - offset));
    }

    private static int GetInt(Dictionary<string, object?> row, string key, int fallback)
    {
        if (!row.TryGetValue(key, out object? val) || val is null) return fallback;
        try { return Convert.ToInt32(val); }
        catch { return fallback; }
    }
}
