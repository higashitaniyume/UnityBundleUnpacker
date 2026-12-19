using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.Indexing;

public sealed class BundleIndexingService : IBundleIndexingService
{
    public ScanResult ScanAndIndex(string inputPath, Action<UnpackProgressEvent>? onProgress = null, CancellationToken ct = default)
        => BundleDependencyIndexer.ScanAndIndex(inputPath, onProgress, ct);
}
