using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.Browsing;

public static class OutputAssetBrowser
{
    private static bool IsInternalMetadataFile(string relPath)
    {
        if (relPath.Equals(BundleOutputIndexStore.IndexFileName, StringComparison.OrdinalIgnoreCase))
            return true;
        if (relPath.EndsWith(".tmp", StringComparison.OrdinalIgnoreCase))
            return true;
        return false;
    }

    public static List<OutputFileItem> ListFiles(string outputDir, string? category = null, string? query = null, int limit = 500)
    {
        if (string.IsNullOrWhiteSpace(outputDir) || !Directory.Exists(outputDir))
            return [];

        var results = new List<OutputFileItem>();
        var opts = new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true };

        foreach (string file in Directory.EnumerateFiles(outputDir, "*", opts))
        {
            string rel = Path.GetRelativePath(outputDir, file).Replace('\\', '/');
            if (IsInternalMetadataFile(rel)) continue;
            int slash = rel.IndexOf('/');
            string cat = slash > 0 ? rel[..slash] : "Root";

            if (!string.IsNullOrWhiteSpace(category) && !category.Equals("All", StringComparison.OrdinalIgnoreCase))
            {
                if (!cat.Equals(category, StringComparison.OrdinalIgnoreCase)) continue;
            }

            if (!string.IsNullOrWhiteSpace(query))
            {
                if (!rel.Contains(query, StringComparison.OrdinalIgnoreCase)) continue;
            }

            string ext = Path.GetExtension(file).ToLowerInvariant();
            string previewKind = ext switch
            {
                ".png" or ".jpg" or ".jpeg" or ".webp" or ".gif" or ".bmp" => "image",
                ".wav" or ".ogg" or ".mp3" or ".flac" => "audio",
                ".webm" or ".mp4" or ".ogv" or ".mov" => "video",
                ".json" or ".txt" or ".shader" or ".obj" or ".xml" or ".csv" or ".yaml" => "text",
                _ => "binary"
            };

            long size = 0;
            try { size = new FileInfo(file).Length; } catch { }

            results.Add(new OutputFileItem(rel, Path.GetFileName(file), cat, ext, size, previewKind));
            if (results.Count >= limit) break;
        }

        return results;
    }

    public static Dictionary<string, int> GetCategoryCounts(string outputDir)
    {
        var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(outputDir) || !Directory.Exists(outputDir))
            return counts;

        var opts = new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true };
        foreach (string file in Directory.EnumerateFiles(outputDir, "*", opts))
        {
            string rel = Path.GetRelativePath(outputDir, file).Replace('\\', '/');
            if (IsInternalMetadataFile(rel)) continue;
            int slash = rel.IndexOf('/');
            string cat = slash > 0 ? rel[..slash] : "Root";
            counts[cat] = counts.GetValueOrDefault(cat) + 1;
        }
        return counts.OrderByDescending(kv => kv.Value).ToDictionary(kv => kv.Key, kv => kv.Value);
    }
}
