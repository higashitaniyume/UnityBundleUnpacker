using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.Audio;

public sealed class WwiseAudioService : IWwiseAudioService
{
    public Task<List<AudioTrackManifestEntry>> DecodeAllAsync(
        IReadOnlyList<string> bnkPaths,
        IReadOnlyList<LooseAudioEntry> looseAudioFiles,
        string outputRoot,
        string vgmstreamCliPath,
        bool ignoreLoops,
        int maxConcurrency,
        Action<UnpackProgressEvent>? onProgress,
        CancellationToken ct,
        Action<UnpackLogEvent>? onLog = null)
        => WwiseAudioDecoder.DecodeAllAsync(bnkPaths, looseAudioFiles, outputRoot, vgmstreamCliPath, ignoreLoops, maxConcurrency, onProgress, ct, onLog);
}
