using System.IO;
using System.Reflection;
using System.Text;
using Microsoft.Web.WebView2.Core;

namespace UnityBundleUnpacker.App.Services;

/// <summary>
/// Unified WebResourceRequested dispatcher for both virtual hosts:
///   - app.unpacker.localhost     (React SPA from disk WebUI or embedded resources)
///   - preview.unpacker.localhost (Active output directory with HTTP 206 Partial Content Range streaming)
/// </summary>
public sealed class VirtualHostResourceHandler
{
    public const string AppHost = "app.unpacker.localhost";
    public const string PreviewHost = "preview.unpacker.localhost";

    private volatile string? _previewRoot;
    private static readonly Lazy<Dictionary<string, string>> EmbeddedResourceLookup = new(() =>
    {
        var asm = Assembly.GetExecutingAssembly();
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (string rawName in asm.GetManifestResourceNames())
        {
            if (rawName.StartsWith("WebUI/", StringComparison.OrdinalIgnoreCase))
            {
                string norm = rawName.Replace('\\', '/');
                map[norm] = rawName;
            }
        }
        return map;
    });

    public string? PreviewRoot
    {
        get => _previewRoot;
        set => _previewRoot = string.IsNullOrWhiteSpace(value) ? null : Path.GetFullPath(value);
    }

    public void Attach(CoreWebView2 core)
    {
        core.AddWebResourceRequestedFilter($"https://{AppHost}/*", CoreWebView2WebResourceContext.All);
        core.AddWebResourceRequestedFilter($"https://{PreviewHost}/*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += (s, e) => OnWebResourceRequested(core, e);
    }

    private void OnWebResourceRequested(CoreWebView2 core, CoreWebView2WebResourceRequestedEventArgs e)
    {
        if (!Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var uri)) return;

        if (uri.Host.Equals(AppHost, StringComparison.OrdinalIgnoreCase))
            HandleAppResource(core, uri, e);
        else if (uri.Host.Equals(PreviewHost, StringComparison.OrdinalIgnoreCase))
            HandlePreviewResource(core, uri, e);
    }

    private static void HandleAppResource(CoreWebView2 core, Uri uri, CoreWebView2WebResourceRequestedEventArgs e)
    {
        string relPath = Uri.UnescapeDataString(uri.AbsolutePath).TrimStart('/');
        if (string.IsNullOrEmpty(relPath)) relPath = "index.html";

        if (relPath.Equals("favicon.ico", StringComparison.OrdinalIgnoreCase))
        {
            e.Response = core.Environment.CreateWebResourceResponse(
                new MemoryStream(Array.Empty<byte>()), 204, "No Content", "");
            return;
        }

        // 1. Check disk WebUI/ first (Debug / local override)
        string diskDir = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "WebUI"));
        string diskDirPrefix = diskDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        string diskPath = Path.GetFullPath(Path.Combine(diskDir, relPath.Replace('/', Path.DirectorySeparatorChar)));
        if (diskPath.StartsWith(diskDirPrefix, StringComparison.OrdinalIgnoreCase) && File.Exists(diskPath))
        {
            byte[] bytes = File.ReadAllBytes(diskPath);
            e.Response = core.Environment.CreateWebResourceResponse(
                new MemoryStream(bytes), 200, "OK", $"Content-Type: {GuessMimeType(diskPath)}");
            return;
        }

        // 2. Embedded resource lookup (normalizes Windows backslashes from MSBuild RecursiveDir)
        var asm = Assembly.GetExecutingAssembly();
        string normKey = "WebUI/" + relPath.Replace('\\', '/');
        if (EmbeddedResourceLookup.Value.TryGetValue(normKey, out string? actualResName))
        {
            using var stream = asm.GetManifestResourceStream(actualResName);
            if (stream is not null)
            {
                var ms = new MemoryStream();
                stream.CopyTo(ms);
                ms.Position = 0;
                e.Response = core.Environment.CreateWebResourceResponse(
                    ms, 200, "OK", $"Content-Type: {GuessMimeType(relPath)}");
                return;
            }
        }

        // 3. Only SPA-fallback to index.html for extensionless navigation routes (never for missing .js/.css assets)
        if (string.IsNullOrEmpty(Path.GetExtension(relPath)))
        {
            if (EmbeddedResourceLookup.Value.TryGetValue("WebUI/index.html", out string? idxRes))
            {
                using var fallback = asm.GetManifestResourceStream(idxRes);
                if (fallback is not null)
                {
                    var ms = new MemoryStream();
                    fallback.CopyTo(ms);
                    ms.Position = 0;
                    e.Response = core.Environment.CreateWebResourceResponse(ms, 200, "OK", "Content-Type: text/html; charset=utf-8");
                    return;
                }
            }

            string diskFallback = Path.Combine(diskDir, "index.html");
            if (File.Exists(diskFallback))
            {
                e.Response = core.Environment.CreateWebResourceResponse(
                    new MemoryStream(File.ReadAllBytes(diskFallback)), 200, "OK", "Content-Type: text/html; charset=utf-8");
                return;
            }
        }

        e.Response = core.Environment.CreateWebResourceResponse(
            new MemoryStream(Encoding.UTF8.GetBytes($"Not found: {relPath}")),
            404, "Not Found", "Content-Type: text/plain; charset=utf-8");
    }

    private void HandlePreviewResource(CoreWebView2 core, Uri uri, CoreWebView2WebResourceRequestedEventArgs e)
    {
        string? root = _previewRoot;
        if (string.IsNullOrWhiteSpace(root) || !Directory.Exists(root))
        {
            e.Response = core.Environment.CreateWebResourceResponse(null, 404, "Not Found", "");
            return;
        }

        string rel = Uri.UnescapeDataString(uri.AbsolutePath).TrimStart('/');
        string rootFull = root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        string targetFull = Path.GetFullPath(Path.Combine(rootFull, rel.Replace('/', Path.DirectorySeparatorChar)));

        if (!targetFull.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase) || !File.Exists(targetFull))
        {
            e.Response = core.Environment.CreateWebResourceResponse(null, 404, "Not Found", "");
            return;
        }

        string mime = GuessMimeType(targetFull);
        long totalLen = new FileInfo(targetFull).Length;
        if (totalLen == 0)
        {
            e.Response = core.Environment.CreateWebResourceResponse(
                new MemoryStream(Array.Empty<byte>()),
                200,
                "OK",
                $"Content-Type: {mime}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nContent-Length: 0");
            return;
        }

        string? rangeHeader = null;
        try { rangeHeader = e.Request.Headers.GetHeader("Range"); } catch { }

        if (!string.IsNullOrWhiteSpace(rangeHeader) && rangeHeader.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
        {
            string spec = rangeHeader["bytes=".Length..].Split(',')[0].Trim();
            string[] parts = spec.Split('-');
            if (parts.Length != 2)
            {
                e.Response = core.Environment.CreateWebResourceResponse(null, 416, "Range Not Satisfiable", $"Content-Range: bytes */{totalLen}");
                return;
            }

            long start;
            long end;
            if (string.IsNullOrEmpty(parts[0]))
            {
                if (!long.TryParse(parts[1], out long suffixLen) || suffixLen <= 0)
                {
                    e.Response = core.Environment.CreateWebResourceResponse(null, 416, "Range Not Satisfiable", $"Content-Range: bytes */{totalLen}");
                    return;
                }
                start = Math.Max(0, totalLen - suffixLen);
                end = totalLen - 1;
            }
            else
            {
                if (!long.TryParse(parts[0], out start) || start < 0 || start >= totalLen)
                {
                    e.Response = core.Environment.CreateWebResourceResponse(null, 416, "Range Not Satisfiable", $"Content-Range: bytes */{totalLen}");
                    return;
                }

                if (string.IsNullOrEmpty(parts[1]))
                {
                    end = Math.Min(start + 2 * 1024 * 1024 - 1, totalLen - 1);
                }
                else if (!long.TryParse(parts[1], out end) || end < start)
                {
                    e.Response = core.Environment.CreateWebResourceResponse(null, 416, "Range Not Satisfiable", $"Content-Range: bytes */{totalLen}");
                    return;
                }
                else
                {
                    end = Math.Min(end, totalLen - 1);
                }
            }

            const long maxChunkBytes = 4 * 1024 * 1024;
            if (end - start + 1 > maxChunkBytes)
                end = start + maxChunkBytes - 1;

            int chunkLen = (int)(end - start + 1);
            byte[] buf = new byte[chunkLen];
            using (var fs = new FileStream(targetFull, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                fs.Position = start;
                fs.ReadExactly(buf, 0, chunkLen);
            }

            string headers = $"Content-Type: {mime}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nContent-Range: bytes {start}-{end}/{totalLen}\r\nContent-Length: {chunkLen}";
            e.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(buf), 206, "Partial Content", headers);
            return;
        }

        byte[] allBytes = File.ReadAllBytes(targetFull);
        string okHeaders = $"Content-Type: {mime}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nContent-Length: {allBytes.Length}";
        e.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(allBytes), 200, "OK", okHeaders);
    }

    private static string GuessMimeType(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".html" or ".htm" => "text/html; charset=utf-8",
        ".js" or ".mjs" => "application/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" => "application/json; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".webp" => "image/webp",
        ".gif" => "image/gif",
        ".ico" => "image/x-icon",
        ".wav" => "audio/wav",
        ".ogg" => "audio/ogg",
        ".mp3" => "audio/mpeg",
        ".webm" => "video/webm",
        ".mp4" => "video/mp4",
        ".ogv" => "video/ogg",
        ".woff2" => "font/woff2",
        ".ttf" => "font/ttf",
        ".txt" or ".shader" or ".obj" or ".log" => "text/plain; charset=utf-8",
        _ => "application/octet-stream"
    };
}
