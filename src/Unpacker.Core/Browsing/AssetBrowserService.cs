using System.Text;
using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.Browsing;

public sealed class AssetBrowserService : IAssetBrowserService
{
    public List<OutputFileItem> ListFiles(string outputDir, string? category = null, string? query = null, int limit = 5000)
        => OutputAssetBrowser.ListFiles(outputDir, category, query, limit);

    public Dictionary<string, int> GetCategoryCounts(string outputDir)
        => OutputAssetBrowser.GetCategoryCounts(outputDir);

    public (string Text, bool Truncated, long TotalBytes) ReadTextPreview(string outputDir, string relativePath, int maxBytes = 65536)
    {
        if (string.IsNullOrWhiteSpace(outputDir) || string.IsNullOrWhiteSpace(relativePath))
            return ("", false, 0);

        string rootFull = Path.GetFullPath(outputDir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        string targetFull = Path.GetFullPath(Path.Combine(rootFull, relativePath.Replace('/', Path.DirectorySeparatorChar)));
        if (!targetFull.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase) || !File.Exists(targetFull))
            throw new FileNotFoundException("文件不存在。", relativePath);

        var fi = new FileInfo(targetFull);
        int toRead = (int)Math.Min(fi.Length, maxBytes);
        byte[] buf = new byte[toRead];
        using (var fs = new FileStream(targetFull, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
        {
            fs.ReadExactly(buf, 0, toRead);
        }
        return (Encoding.UTF8.GetString(buf), fi.Length > maxBytes, fi.Length);
    }

    public OutputFileItem RenameFile(string outputDir, string relativePath, string newFileName)
    {
        if (string.IsNullOrWhiteSpace(outputDir) || string.IsNullOrWhiteSpace(relativePath))
            throw new ArgumentException("输出目录与文件路径不能为空。");

        string trimmedName = (newFileName ?? "").Trim();
        if (string.IsNullOrEmpty(trimmedName) ||
            trimmedName is "." or ".." ||
            trimmedName.Contains('/') ||
            trimmedName.Contains('\\') ||
            trimmedName.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
        {
            throw new ArgumentException("文件名包含非法字符或路径分隔符。");
        }

        string rootFull = Path.GetFullPath(outputDir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        string srcFull = Path.GetFullPath(Path.Combine(rootFull, relativePath.Replace('/', Path.DirectorySeparatorChar)));
        if (!srcFull.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase) || !File.Exists(srcFull))
            throw new FileNotFoundException("源文件不存在。", relativePath);

        string parentDir = Path.GetDirectoryName(srcFull)!;
        string dstFull = Path.GetFullPath(Path.Combine(parentDir, trimmedName));
        if (!dstFull.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("不允许跨出输出目录重命名。");

        if (!string.Equals(srcFull, dstFull, StringComparison.OrdinalIgnoreCase))
        {
            if (File.Exists(dstFull))
                throw new IOException($"目标文件已存在：{trimmedName}");
            File.Move(srcFull, dstFull, overwrite: false);
        }
        else if (!string.Equals(Path.GetFileName(srcFull), trimmedName, StringComparison.Ordinal))
        {
            // Case-only rename on Windows NTFS requires a two-step move
            string tmp = dstFull + $".ren_{Guid.NewGuid():N}";
            File.Move(srcFull, tmp, overwrite: false);
            File.Move(tmp, dstFull, overwrite: false);
        }

        string rel = Path.GetRelativePath(outputDir, dstFull).Replace('\\', '/');
        int slash = rel.IndexOf('/');
        string cat = slash > 0 ? rel[..slash] : "Root";
        string ext = Path.GetExtension(dstFull).ToLowerInvariant();
        string previewKind = ext switch
        {
            ".png" or ".jpg" or ".jpeg" or ".webp" or ".gif" or ".bmp" => "image",
            ".wav" or ".ogg" or ".mp3" or ".flac" => "audio",
            ".webm" or ".mp4" or ".ogv" or ".mov" => "video",
            ".json" or ".txt" or ".shader" or ".obj" or ".xml" or ".csv" or ".yaml" => "text",
            _ => "binary"
        };
        long size = new FileInfo(dstFull).Length;
        return new OutputFileItem(rel, Path.GetFileName(dstFull), cat, ext, size, previewKind);
    }
}
