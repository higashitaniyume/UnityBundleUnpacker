import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  AudioLines,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Film,
  FolderSearch,
  Maximize2,
  Music,
  Pencil,
  Play,
} from 'lucide-react';
import { toast } from 'sonner';
import { bridge, previewUrl, type BundleFileEntry, type UsmProbeInfo } from '@/lib/bridge';
import {
  ALL_EXPORT_TYPE_KEYS,
  buildBundleOutputLookup,
  findBundleOutputRecord,
  findExcludedObjectTypes,
  matchBundleOutputFiles,
} from '@/lib/bundleOutputs';
import { formatBytes, isCriUsmExt, isWwiseAudioExt, joinWindowsPath } from '@/lib/utils';
import { useUnpackerStore } from '@/store/useUnpackerStore';

export function InspectorPanel() {
  const {
    scanResult,
    inputMeta,
    summary,
    bundleOutputs,
    selectedBundleId,
    selectedFile,
    browserFiles,
    inspectorTarget,
    browserDir,
    unpacking,
    scanning,
    decodingAudio,
    decodingVideo,
    env,
    outputDir,
    selectBundle,
    selectFile,
    renameSelectedFile,
    openInputSource,
    runUnpack,
    jumpToBundleOutputs,
    decodeAudioFiles,
    decodeUsmFiles,
    focusPanels,
  } = useUnpackerStore();

  const isBusy = scanning || unpacking || decodingAudio || decodingVideo;

  const [draftName, setDraftName] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [imgDim, setImgDim] = useState<{ w: number; h: number } | null>(null);
  const [textSnippet, setTextSnippet] = useState<string | null>(null);
  const [usmInfo, setUsmInfo] = useState<UsmProbeInfo | null>(null);

  useEffect(() => {
    setDraftName(selectedFile?.name ?? '');
    setImgDim(null);
    setTextSnippet(null);
    setUsmInfo(null);

    if (inspectorTarget !== 'file' || !selectedFile || !browserDir) return;
    if (selectedFile.previewKind === 'text') {
      bridge
        .call<{ text: string }>('browser.readText', {
          outputDir: browserDir,
          relativePath: selectedFile.relativePath,
        })
        .then((r) => setTextSnippet(r.text.split(/\r?\n/).slice(0, 10).join('\n')))
        .catch(() => setTextSnippet(null));
      return;
    }
    if (isCriUsmExt(selectedFile.extension)) {
      let cancelled = false;
      bridge
        .call<UsmProbeInfo>('video.inspectUsm', {
          outputDir: browserDir,
          relativePath: selectedFile.relativePath,
        })
        .then((info) => {
          if (!cancelled) setUsmInfo(info);
        })
        .catch(() => {
          if (!cancelled) setUsmInfo(null);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [inspectorTarget, selectedFile, browserDir]);

  const bundleMap = useMemo(() => {
    const map = new Map<string, BundleFileEntry>();
    for (const b of scanResult?.bundles ?? []) map.set(b.id, b);
    return map;
  }, [scanResult]);

  const outputLookup = useMemo(() => buildBundleOutputLookup(bundleOutputs), [bundleOutputs]);
  const bundle = selectedBundleId ? bundleMap.get(selectedBundleId) ?? null : null;
  const bundleOutRec = bundle ? findBundleOutputRecord(bundle, outputLookup) : null;
  const bundleMatchedFiles = useMemo(
    () => (bundleOutRec ? matchBundleOutputFiles(bundleOutRec, browserFiles) : []),
    [bundleOutRec, browserFiles]
  );

  function copyValue(label: string, val: string) {
    navigator.clipboard?.writeText(val).then(() => toast.success(`已复制 ${label}`));
  }

  async function handleRenameSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedFile || !draftName.trim() || draftName.trim() === selectedFile.name) return;
    setRenaming(true);
    try {
      await renameSelectedFile(draftName.trim());
    } finally {
      setRenaming(false);
    }
  }

  // 1. Output Asset File Inspector (Live Preview + Editable Rename + Metadata)
  if (inspectorTarget === 'file' && selectedFile) {
    const dirtyName = draftName.trim().length > 0 && draftName.trim() !== selectedFile.name;
    const isWwise = isWwiseAudioExt(selectedFile.extension);
    const isUsm = isCriUsmExt(selectedFile.extension);
    const parentFolder = selectedFile.relativePath.includes('/')
      ? selectedFile.relativePath.slice(0, selectedFile.relativePath.lastIndexOf('/'))
      : '';
    const siblingWwisePaths = isWwise
      ? browserFiles
          .filter((f) => {
            if (!isWwiseAudioExt(f.extension)) return false;
            const folder = f.relativePath.includes('/')
              ? f.relativePath.slice(0, f.relativePath.lastIndexOf('/'))
              : '';
            return folder === parentFolder;
          })
          .map((f) => f.relativePath)
      : [];
    const siblingUsmPaths = isUsm
      ? browserFiles
          .filter((f) => {
            if (!isCriUsmExt(f.extension)) return false;
            const folder = f.relativePath.includes('/')
              ? f.relativePath.slice(0, f.relativePath.lastIndexOf('/'))
              : '';
            return folder === parentFolder;
          })
          .map((f) => f.relativePath)
      : [];
    const canDecodeWwise = !isBusy && Boolean(env?.vgmstreamReady) && Boolean(browserDir);
    const canDecodeUsm = !isBusy && Boolean(env?.ffmpegReady) && Boolean(browserDir);

    return (
      <div className="h-full scroller-y bg-card text-foreground text-[12px]">
        <div className="flex items-center justify-between border-b border-border bg-secondary px-2.5 py-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">资产预览与编辑</span>
          <button
            type="button"
            onClick={() => selectFile(selectedFile, true)}
            className="inline-flex h-5.5 items-center gap-1 rounded-xs border border-border bg-card px-1.5 text-[11px] hover:bg-accent cursor-pointer"
            title="在中间画布大图打开"
          >
            <Maximize2 className="h-3 w-3" aria-hidden="true" />
            <span>画布放大</span>
          </button>
        </div>

        {/* Inline Live Preview Box */}
        <div className="border-b border-border p-2.5">
          {selectedFile.previewKind === 'image' && (
            <div className="relative flex h-44 w-full items-center justify-center overflow-hidden rounded-xs border border-border checkerboard p-2">
              <img
                src={previewUrl(selectedFile.relativePath)}
                alt={selectedFile.name}
                onLoad={(e) => setImgDim({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                className="max-h-full max-w-full object-contain"
              />
              {imgDim && (
                <span className="absolute right-1.5 bottom-1.5 rounded-xs bg-black/75 px-1.5 py-0.5 ide-mono text-[10px] text-white">
                  {imgDim.w} × {imgDim.h} px
                </span>
              )}
            </div>
          )}
          {selectedFile.previewKind === 'audio' && (
            <div className="flex flex-col gap-2 rounded-xs border border-border bg-secondary/40 p-2.5">
              <div className="flex items-center gap-2 text-[11px] text-amber-400">
                <Music className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="ide-mono truncate">{selectedFile.name}</span>
              </div>
              <audio key={selectedFile.relativePath} controls className="w-full h-8" src={previewUrl(selectedFile.relativePath)} />
            </div>
          )}
          {selectedFile.previewKind === 'video' && (
            <video
              key={selectedFile.relativePath}
              controls
              className="max-h-44 w-full rounded-xs border border-border bg-black"
              src={previewUrl(selectedFile.relativePath)}
            />
          )}
          {selectedFile.previewKind === 'text' && (
            <pre
              className="m-0 max-h-40 overflow-hidden rounded-xs border border-border p-2 ide-mono text-[10.5px] leading-snug text-foreground/90 whitespace-pre-wrap break-all"
              style={{ backgroundColor: 'var(--ide-bg)' }}
            >
              {textSnippet ?? 'Loading preview...'}
            </pre>
          )}
          {selectedFile.previewKind === 'binary' && isWwise && (
            <div className="flex flex-col gap-2 rounded-xs border border-violet-500/35 bg-violet-500/8 p-2.5">
              <div className="flex items-center gap-2">
                <AudioLines className="h-4 w-4 shrink-0 text-violet-400" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="text-[11.5px] font-medium text-foreground">
                    {selectedFile.extension.toLowerCase() === '.bnk'
                      ? 'Wwise SoundBank (.bnk)'
                      : selectedFile.extension.toLowerCase() === '.pck'
                        ? 'Wwise File Package (.pck)'
                        : 'Wwise Audio Stream (.wem)'}
                  </div>
                  <div className="ide-mono text-[10.5px] text-muted-foreground">
                    {formatBytes(selectedFile.sizeBytes)} · 支持 HIRC 事件名还原与 WAV 转码
                  </div>
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  disabled={!canDecodeWwise}
                  onClick={() => decodeAudioFiles([selectedFile.relativePath], { label: selectedFile.name })}
                  className="inline-flex h-7 items-center justify-center gap-1.5 rounded-xs bg-primary px-2.5 text-[11.5px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer"
                >
                  <AudioLines className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>一键解码为 WAV</span>
                </button>
                {siblingWwisePaths.length > 1 && (
                  <button
                    type="button"
                    disabled={!canDecodeWwise}
                    onClick={() =>
                      decodeAudioFiles(siblingWwisePaths, {
                        label: `${parentFolder || '当前目录'} (${siblingWwisePaths.length} 个音频)`,
                      })
                    }
                    className="inline-flex h-6.5 items-center justify-center gap-1.5 rounded-xs border border-border bg-secondary px-2 text-[11px] text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer"
                  >
                    <Music className="h-3 w-3 text-violet-400" aria-hidden="true" />
                    <span>解码同目录全部 ({siblingWwisePaths.length} 个)</span>
                  </button>
                )}
              </div>
              {!env?.vgmstreamReady && (
                <div className="text-[10.5px] text-amber-400">未检测到内置 vgmstream-cli.exe，无法转码。</div>
              )}
            </div>
          )}
          {selectedFile.previewKind === 'binary' && isUsm && (
            <div className="flex flex-col gap-2 rounded-xs border border-fuchsia-500/35 bg-fuchsia-500/8 p-2.5">
              <div className="flex items-center gap-2">
                <Film className="h-4 w-4 shrink-0 text-fuchsia-400" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="text-[11.5px] font-medium text-foreground">CRIWARE USM 视频 (.usm)</div>
                  <div className="ide-mono text-[10.5px] text-muted-foreground">
                    {usmInfo?.valid
                      ? `${usmInfo.displayWidth}×${usmInfo.displayHeight} · ${usmInfo.frameRate.toFixed(2).replace(/\.00$/, '')}fps · ${usmInfo.videoCodec}${usmInfo.hasAlpha ? ' · 透明双流' : ''}`
                      : `${formatBytes(selectedFile.sizeBytes)} · 支持转码 MP4 / 透明 WebM`}
                  </div>
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  disabled={!canDecodeUsm}
                  onClick={() => decodeUsmFiles([selectedFile.relativePath], { format: 'mp4', label: selectedFile.name })}
                  className="inline-flex h-7 items-center justify-center gap-1.5 rounded-xs bg-primary px-2.5 text-[11.5px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer"
                >
                  <Film className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>一键转码为 MP4</span>
                </button>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    disabled={!canDecodeUsm}
                    onClick={() => decodeUsmFiles([selectedFile.relativePath], { format: 'webm', label: selectedFile.name })}
                    className="inline-flex h-6.5 items-center justify-center gap-1 rounded-xs border border-border bg-secondary px-2 text-[11px] text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer"
                  >
                    <span>透明 WebM</span>
                  </button>
                  <button
                    type="button"
                    disabled={!canDecodeUsm}
                    onClick={() => decodeUsmFiles([selectedFile.relativePath], { format: 'auto', label: selectedFile.name })}
                    className="inline-flex h-6.5 items-center justify-center gap-1 rounded-xs border border-border bg-secondary px-2 text-[11px] text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer"
                  >
                    <span>智能转码</span>
                  </button>
                </div>
                {siblingUsmPaths.length > 1 && (
                  <button
                    type="button"
                    disabled={!canDecodeUsm}
                    onClick={() =>
                      decodeUsmFiles(siblingUsmPaths, {
                        format: 'mp4',
                        label: `${parentFolder || '当前目录'} (${siblingUsmPaths.length} 个 USM)`,
                      })
                    }
                    className="inline-flex h-6.5 items-center justify-center gap-1.5 rounded-xs border border-border bg-secondary px-2 text-[11px] text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer"
                  >
                    <Film className="h-3 w-3 text-fuchsia-400" aria-hidden="true" />
                    <span>转码同目录全部 ({siblingUsmPaths.length} 个) → MP4</span>
                  </button>
                )}
              </div>
              {!env?.ffmpegReady && (
                <button
                  type="button"
                  onClick={() => focusPanels(['runtime'])}
                  className="text-left text-[10.5px] text-amber-400 hover:underline cursor-pointer"
                >
                  未检测到 FFmpeg，点击前往「运行环境」配置 ffmpeg.exe
                </button>
              )}
            </div>
          )}
          {selectedFile.previewKind === 'binary' && !isWwise && !isUsm && (
            <div className="flex h-20 items-center justify-center rounded-xs border border-border bg-secondary/30 ide-mono text-[11px] text-muted-foreground">
              Binary ({selectedFile.extension || 'raw'} · {formatBytes(selectedFile.sizeBytes)})
            </div>
          )}
        </div>

        {/* Editable Filename Field */}
        <form onSubmit={handleRenameSubmit} className="border-b border-border p-2.5 space-y-1.5">
          <label htmlFor="insp-rename-input" className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
            <Pencil className="h-3 w-3" aria-hidden="true" />
            <span>编辑文件名（磁盘实时重命名）</span>
          </label>
          <div className="flex items-center gap-1">
            <input
              id="insp-rename-input"
              type="text"
              className="h-6.5 flex-1 min-w-0 rounded-xs border border-border bg-muted px-2 ide-mono text-[11.5px] text-foreground"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              disabled={renaming}
            />
            <button
              type="submit"
              disabled={!dirtyName || renaming}
              className="inline-flex h-6.5 items-center gap-1 rounded-xs bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer shrink-0"
            >
              <Check className="h-3 w-3" aria-hidden="true" />
              <span>应用</span>
            </button>
          </div>
        </form>

        <SectionHeader title="文件元数据" />
        <KV label="类别" value={selectedFile.category} />
        <KV label="扩展名" value={selectedFile.extension || '(无)'} mono />
        {imgDim && <KV label="分辨率" value={`${imgDim.w} × ${imgDim.h} px`} mono />}
        {usmInfo?.valid && (
          <>
            <KV
              label="视频分辨率"
              value={`${usmInfo.displayWidth} × ${usmInfo.displayHeight}${usmInfo.codedWidth !== usmInfo.displayWidth || usmInfo.codedHeight !== usmInfo.displayHeight ? ` (编码 ${usmInfo.codedWidth}×${usmInfo.codedHeight})` : ''}`}
              mono
            />
            <KV
              label="帧率 / 时长"
              value={`${usmInfo.frameRate.toFixed(2).replace(/\.00$/, '')} fps · ${usmInfo.totalFrames} 帧 (${usmInfo.durationSeconds.toFixed(2)}s)`}
              mono
            />
            <KV
              label="视频流"
              value={`${usmInfo.videoCodec} · ${usmInfo.hasAlpha ? '双流透明 @SFV+@ALP' : '单流 @SFV'}${usmInfo.isEncrypted ? ' · 已加密' : ''}`}
              mono
            />
            {usmInfo.audioStreamCount > 0 && (
              <KV label="内嵌音轨" value={`${usmInfo.audioStreamCount} 条 (${usmInfo.audioCodec ?? '@SFA'})`} mono />
            )}
          </>
        )}
        <KV label="文件大小" value={`${formatBytes(selectedFile.sizeBytes)} (${selectedFile.sizeBytes.toLocaleString()} B)`} mono />
        <KV label="预览类型" value={selectedFile.previewKind} mono />
        <KV label="相对路径" value={selectedFile.relativePath} mono onCopy={() => copyValue('相对路径', selectedFile.relativePath)} />

        {browserDir && (
          <div className="p-2.5 flex gap-1.5">
            <button
              type="button"
              onClick={() =>
                bridge.call('shell.openPath', {
                  path: joinWindowsPath(browserDir, selectedFile.relativePath),
                  select: true,
                })
              }
              className="inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-xs border border-border bg-secondary px-2 text-[11.5px] hover:bg-accent cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              <span>资源管理器定位</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  // 2. Scanned Bundle Inspector
  if (bundle) {
    const excludedInPrev =
      bundleOutRec && bundleOutRec.exportedCount === 0
        ? findExcludedObjectTypes(bundleOutRec.objectTypes ?? {}, bundleOutRec.exportTypesUsed ?? [])
        : [];
    return (
      <div className="h-full scroller-y bg-card text-foreground text-[12px]">
        <div className="flex items-center justify-between border-b border-border bg-secondary px-2.5 py-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Bundle 属性检查器</span>
          <button
            type="button"
            disabled={isBusy || !outputDir.trim() || !env?.readyToUnpack}
            onClick={() => runUnpack([bundle.id], { exportTypesOverride: [...ALL_EXPORT_TYPE_KEYS] })}
            title="解包此 Bundle 中的全部类型资源"
            className="inline-flex h-5.5 items-center gap-1 rounded-xs bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer"
          >
            <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
            <span>全部解包</span>
          </button>
        </div>

        {/* Visual compact metric grid */}
        <div className="grid grid-cols-3 divide-x divide-border border-b border-border bg-secondary/25 text-center">
          <div className="py-1.5 px-1">
            <div className="ide-mono text-[12px] font-semibold text-foreground">{bundle.cabNames.length}</div>
            <div className="text-[10px] text-muted-foreground">内部 CAB</div>
          </div>
          <div className="py-1.5 px-1">
            <div className="ide-mono text-[12px] font-semibold text-sky-400">{bundle.transitiveDependencyIds.length}</div>
            <div className="text-[10px] text-muted-foreground">链式依赖</div>
          </div>
          <div className="py-1.5 px-1">
            <div className={`ide-mono text-[12px] font-semibold ${bundle.headerOffset > 0 ? 'text-amber-400' : 'text-muted-foreground'}`}>
              {bundle.headerOffset > 0 ? `+${bundle.headerOffset}B` : '0B'}
            </div>
            <div className="text-[10px] text-muted-foreground">混淆前缀</div>
          </div>
        </div>

        {/* Unpacked Provenance Jump Card */}
        {bundleOutRec && bundleOutRec.exportedCount > 0 && (
          <div className="border-b border-emerald-500/30 bg-emerald-500/8 p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-emerald-400 min-w-0">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">已解包 · 导出 {bundleOutRec.exportedCount} 个资源</span>
              </span>
              <button
                type="button"
                onClick={() => void jumpToBundleOutputs(bundle)}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-xs border border-emerald-500/50 bg-emerald-500/18 px-2 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/30 cursor-pointer"
              >
                <span>定位输出树</span>
                <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
            {Object.keys(bundleOutRec.exportedCounts ?? {}).length > 0 && (
              <div className="flex flex-wrap gap-1">
                {Object.entries(bundleOutRec.exportedCounts).map(([k, v]) => (
                  <span
                    key={k}
                    className="rounded-xs border border-border bg-card px-1.5 py-0.5 ide-mono text-[10px] text-muted-foreground"
                  >
                    {k}×{v}
                  </span>
                ))}
              </div>
            )}
            {bundleMatchedFiles.length > 0 && (
              <div className="space-y-0.5 pt-0.5">
                {bundleMatchedFiles.slice(0, 6).map((mf) => (
                  <button
                    key={mf.relativePath}
                    type="button"
                    onClick={() => selectFile(mf, true)}
                    title={mf.relativePath}
                    className="block w-full truncate rounded-xs px-1.5 py-0.5 text-left ide-mono text-[10.5px] text-foreground/90 hover:bg-accent cursor-pointer"
                  >
                    {mf.relativePath}
                  </button>
                ))}
                {bundleMatchedFiles.length > 6 && (
                  <div className="px-1.5 text-[10.5px] text-muted-foreground">
                    其余 {bundleMatchedFiles.length - 6} 个文件可点击「定位输出树」浏览
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {bundleOutRec && bundleOutRec.exportedCount === 0 && excludedInPrev.length > 0 && (
          <div className="border-b border-amber-500/35 bg-amber-500/10 p-2.5 space-y-1.5 text-[11px]">
            <div className="flex items-start gap-1.5 text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0 flex-1 leading-snug">
                上次仅按 [{(bundleOutRec.exportTypesUsed ?? []).join(', ')}] 筛选，未导出包内的 {excludedInPrev.slice(0, 4).join('、')}。
              </div>
            </div>
            <button
              type="button"
              disabled={isBusy || !outputDir.trim() || !env?.readyToUnpack}
              onClick={() => runUnpack([bundle.id], { exportTypesOverride: [...ALL_EXPORT_TYPE_KEYS] })}
              className="inline-flex h-6 w-full items-center justify-center gap-1 rounded-xs bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer"
            >
              <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
              <span>使用全部类型重新解包</span>
            </button>
          </div>
        )}

        <KV label="文件名" value={bundle.fileName} mono onCopy={() => copyValue('文件名', bundle.fileName)} />
        <KV label="相对路径" value={bundle.relativePath} mono onCopy={() => copyValue('相对路径', bundle.relativePath)} />
        <KV label="文件大小" value={formatBytes(bundle.fileSize)} mono />
        <KV label="Magic" value={bundle.magic} mono />
        <KV label="Unity 版本" value={bundle.unityVersion ?? '-'} mono />
        {bundle.headerOffset > 0 && (
          <KV
            label="剥离前缀"
            value={bundle.strippedPrefixAscii ?? bundle.strippedPrefixHex ?? '-'}
            mono
            onCopy={() => copyValue('前缀', bundle.strippedPrefixAscii ?? bundle.strippedPrefixHex ?? '')}
          />
        )}

        <SectionHeader title={`内部 CAB (${bundle.cabNames.length})`} />
        <div className="px-2.5 py-1.5 space-y-0.5 ide-mono text-[11px] select-text">
          {bundle.cabNames.length === 0 ? (
            <span className="text-muted-foreground">无</span>
          ) : (
            bundle.cabNames.map((c) => (
              <div key={c} className="flex items-center justify-between gap-1 group">
                <span className="truncate" title={c}>{c}</span>
                <button
                  type="button"
                  onClick={() => copyValue('CAB 名称', c)}
                  aria-label={`复制 ${c}`}
                  className="opacity-50 hover:opacity-100 cursor-pointer shrink-0"
                >
                  <Copy className="h-3 w-3" />
                </button>
              </div>
            ))
          )}
        </div>

        <SectionHeader title={`链式依赖包 (${bundle.transitiveDependencyIds.length})`} />
        <div className="px-2.5 py-1.5 space-y-1 ide-mono text-[11px]">
          {bundle.transitiveDependencyIds.length === 0 ? (
            <span className="text-muted-foreground">自包含（0 外部依赖）</span>
          ) : (
            bundle.transitiveDependencyIds.map((depId) => {
              const dep = bundleMap.get(depId);
              return (
                <button
                  key={depId}
                  type="button"
                  onClick={() => selectBundle(depId)}
                  className="block w-full truncate rounded-xs border border-border bg-secondary px-1.5 py-0.5 text-left text-sky-400 hover:bg-accent cursor-pointer"
                  title={dep?.relativePath ?? depId}
                >
                  → {dep?.fileName ?? depId}
                </button>
              );
            })
          )}
        </div>

        {bundle.missingCabRefs.length > 0 && (
          <>
            <SectionHeader title={`缺失外部 CAB (${bundle.missingCabRefs.length})`} />
            <div className="px-2.5 py-1.5 space-y-1.5 ide-mono text-[11px] text-red-400">
              {bundle.missingCabRefs.map((m) => (
                <div key={m} className="truncate" title={m}>{m}</div>
              ))}
              {inputMeta?.isFile && inputMeta.parentDir && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => openInputSource(inputMeta.parentDir!, { autoScan: true, enterWorkbench: true })}
                  className="mt-1 inline-flex h-6 w-full items-center justify-center gap-1.5 rounded-xs border border-amber-500/45 bg-amber-500/12 text-[11px] font-sans text-amber-400 hover:bg-amber-500/20 cursor-pointer"
                >
                  <FolderSearch className="h-3 w-3" aria-hidden="true" />
                  <span>扫描所在目录补全依赖</span>
                </button>
              )}
            </div>
          </>
        )}

        <SectionHeader title={`Addressables 目录条目 (${bundle.catalogEntries.length})`} />
        <div className="px-2.5 py-1.5 space-y-0.5 ide-mono text-[11px] select-text">
          {bundle.catalogEntries.length === 0 ? (
            <span className="text-muted-foreground">无 Addressables Catalog 记录</span>
          ) : (
            bundle.catalogEntries.slice(0, 40).map((c, idx) => (
              <div key={idx} className="truncate" title={`${c.primaryKey} [${c.resourceType}]`}>
                {c.primaryKey}
              </div>
            ))
          )}
        </div>
      </div>
    );
  }

  // 3. Workspace Summary Fallback
  return (
    <div className="h-full scroller-y bg-card text-foreground text-[12px]">
      <SectionHeader title="工作区概览" />
      <KV label="已扫描 Bundle" value={String(scanResult?.totalBundles ?? 0)} mono />
      <KV label="总文件体积" value={formatBytes(scanResult?.totalBundleBytes ?? 0)} mono />
      <KV label="混淆文件头" value={String(scanResult?.obfuscatedBundleCount ?? 0)} mono />
      <KV label="链式依赖包" value={String(scanResult?.chainedBundleCount ?? 0)} mono />
      <KV label="Catalog 配表" value={String(scanResult?.catalogCount ?? 0)} mono />
      <KV label="独立 Wwise 音频" value={String(scanResult?.looseAudioCount ?? 0)} mono />
      <KV label="独立 CRI USM 视频" value={String(scanResult?.looseVideoCount ?? 0)} mono />

      {summary && (
        <>
          <SectionHeader title={`${summary.cancelled ? '已停止解包统计' : '最近解包统计'} (${summary.elapsedSeconds ?? 0}s)`} />
          <KV label="已处理包" value={`${summary.bundlesProcessed ?? 0}/${summary.bundlesTotal ?? 0}`} mono />
          <KV label="链式解析" value={String(summary.chainedBundlesResolved ?? 0)} mono />
          <KV label="Wwise 解码" value={`${summary.audioTracksDecoded ?? 0} (失败 ${summary.audioTracksFailed ?? 0})`} mono />
          <KV label="USM 视频转码" value={`${summary.videosDecoded ?? 0} (失败 ${summary.videosFailed ?? 0})`} mono />
          <KV label="错误数" value={String(summary.errorCount ?? 0)} mono />
          {Object.entries(summary.exportedCounts ?? {}).map(([k, v]) => (
            <KV key={k} label={k} value={String(v)} mono />
          ))}
        </>
      )}
    </div>
  );
}

function SectionHeader({ title }: { title: string }) {
  return (
    <div className="border-y border-border bg-secondary px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
      {title}
    </div>
  );
}

function KV({
  label,
  value,
  mono,
  onCopy,
}: {
  label: string;
  value: string;
  mono?: boolean;
  onCopy?: () => void;
}) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)_auto] items-center gap-1.5 border-b border-border/40 px-2.5 py-1 hover:bg-accent/40">
      <span className="text-muted-foreground truncate text-[11.5px]">{label}</span>
      <span className={`truncate select-text ${mono ? 'ide-mono' : ''}`} title={value}>
        {value}
      </span>
      {onCopy ? (
        <button
          type="button"
          onClick={onCopy}
          aria-label={`复制 ${label}`}
          className="inline-flex h-5 w-5 items-center justify-center rounded-xs text-muted-foreground hover:bg-secondary hover:text-foreground cursor-pointer"
        >
          <Copy className="h-3 w-3" />
        </button>
      ) : (
        <span />
      )}
    </div>
  );
}
