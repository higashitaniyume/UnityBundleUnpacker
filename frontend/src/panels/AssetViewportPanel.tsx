import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AudioLines,
  Box,
  Copy,
  ExternalLink,
  File,
  FileCode,
  Film,
  Folder,
  FolderOpen,
  Grid2x2,
  Image as ImageIcon,
  LayoutGrid,
  Maximize2,
  Music,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { bridge, previewUrl, type OutputFileItem, type UsmProbeInfo } from '@/lib/bridge';
import { matchBundleOutputFiles } from '@/lib/bundleOutputs';
import { folderContainsPath } from '@/lib/fileTree';
import { formatBytes, isCriUsmExt, isWwiseAudioExt, joinWindowsPath, splitFileName } from '@/lib/utils';
import { useUnpackerStore } from '@/store/useUnpackerStore';

export function AssetViewportPanel() {
  const {
    selectedFile,
    browserDir,
    browserFiles,
    outputBundleScope,
    selectedOutputFolder,
    viewportMode,
    scanning,
    unpacking,
    decodingAudio,
    decodingVideo,
    env,
    selectFile,
    selectOutputFolder,
    clearOutputBundleScope,
    setViewportMode,
    decodeAudioFiles,
    decodeUsmFiles,
    focusPanels,
  } = useUnpackerStore();

  const isBusy = scanning || unpacking || decodingAudio || decodingVideo;

  const [checker, setChecker] = useState(true);
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [textData, setTextData] = useState<{ text: string; truncated: boolean } | null>(null);
  const [usmInfo, setUsmInfo] = useState<UsmProbeInfo | null>(null);
  const [cols, setCols] = useState(4);
  const galleryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setZoom('fit');
    setNaturalSize(null);
    setUsmInfo(null);
    if (!selectedFile || !browserDir) {
      setTextData(null);
      return;
    }
    if (selectedFile.previewKind === 'text') {
      bridge
        .call<{ text: string; truncated: boolean }>('browser.readText', {
          outputDir: browserDir,
          relativePath: selectedFile.relativePath,
        })
        .then(setTextData)
        .catch(() => setTextData({ text: '读取文本预览失败。', truncated: false }));
      return;
    }
    setTextData(null);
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
  }, [selectedFile, browserDir]);

  // Responsive column count for virtualized thumbnail gallery
  useEffect(() => {
    const el = galleryRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 640;
      setCols(Math.max(2, Math.floor((w - 16) / 148)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewportMode]);

  const galleryFiles = useMemo(() => {
    if (outputBundleScope) {
      return matchBundleOutputFiles(outputBundleScope.record, browserFiles);
    }
    if (!selectedOutputFolder) return browserFiles;
    return browserFiles.filter((f) => folderContainsPath(selectedOutputFolder, f.relativePath));
  }, [browserFiles, outputBundleScope, selectedOutputFolder]);

  const galleryWwisePaths = useMemo(
    () => galleryFiles.filter((f) => isWwiseAudioExt(f.extension)).map((f) => f.relativePath),
    [galleryFiles]
  );

  const galleryUsmPaths = useMemo(
    () => galleryFiles.filter((f) => isCriUsmExt(f.extension)).map((f) => f.relativePath),
    [galleryFiles]
  );

  function copyTextVal(label: string, val: string) {
    navigator.clipboard?.writeText(val).then(() => toast.success(`已复制${label}`));
  }

  const rowCount = Math.ceil(galleryFiles.length / cols);
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => galleryRef.current,
    estimateSize: () => 152,
    overscan: 4,
  });

  function copyText() {
    if (!textData?.text) return;
    navigator.clipboard?.writeText(textData.text).then(() => toast.success('已复制文本内容'));
  }

  return (
    <div className="flex h-full flex-col bg-card text-foreground">
      {/* Header Bar */}
      <div className="flex h-7 items-center justify-between gap-2 border-b border-border bg-secondary px-2 shrink-0 text-[11.5px]">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {/* View mode switcher */}
          <div className="inline-flex rounded-xs border border-border bg-card p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setViewportMode('single')}
              className={`inline-flex h-5 items-center gap-1 rounded-xs px-1.5 text-[11px] cursor-pointer ${
                viewportMode === 'single' ? 'bg-primary text-primary-foreground font-medium' : 'text-muted-foreground hover:text-foreground'
              }`}
              title="单文件高清画布"
            >
              <ImageIcon className="h-3 w-3" aria-hidden="true" />
              <span>画布</span>
            </button>
            <button
              type="button"
              onClick={() => setViewportMode('gallery')}
              className={`inline-flex h-5 items-center gap-1 rounded-xs px-1.5 text-[11px] cursor-pointer ${
                viewportMode === 'gallery' ? 'bg-primary text-primary-foreground font-medium' : 'text-muted-foreground hover:text-foreground'
              }`}
              title="目录缩略图网格"
            >
              <LayoutGrid className="h-3 w-3" aria-hidden="true" />
              <span>网格 ({galleryFiles.length})</span>
            </button>
          </div>

          {viewportMode === 'gallery' ? (
            outputBundleScope ? (
              <span className="inline-flex h-5 items-center gap-1 rounded-xs border border-emerald-500/45 bg-emerald-500/15 px-1.5 ide-mono text-[11px] text-emerald-300 truncate">
                <Box className="h-3 w-3 shrink-0 text-emerald-400" aria-hidden="true" />
                <span className="truncate" title={outputBundleScope.record.relativePath}>
                  来源: {outputBundleScope.bundleName} ({galleryFiles.length})
                </span>
                <button
                  type="button"
                  onClick={() => clearOutputBundleScope()}
                  aria-label="清除 Bundle 筛选"
                  className="hover:text-foreground cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ) : selectedOutputFolder ? (
              <span className="inline-flex h-5 items-center gap-1 rounded-xs border border-primary/40 bg-primary/15 px-1.5 ide-mono text-[11px] text-foreground truncate">
                <Folder className="h-3 w-3 shrink-0 text-amber-500" aria-hidden="true" />
                <span className="truncate">{selectedOutputFolder}</span>
                <button
                  type="button"
                  onClick={() => selectOutputFolder(null)}
                  aria-label="显示全部输出目录"
                  className="hover:text-primary cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ) : (
              <span className="ide-mono text-[11px] text-muted-foreground truncate">
                全部输出缩略图（单击查看右侧属性，双击进入高清画布）
              </span>
            )
          ) : (
            <span className="ide-mono filename flex-1 text-muted-foreground">
              <span>{selectedFile ? selectedFile.relativePath : '在左侧「输出树」中选择文件或文件夹进行渲染'}</span>
            </span>
          )}
        </div>

        {/* Right controls for Gallery Mode */}
        {viewportMode === 'gallery' && (galleryWwisePaths.length > 0 || galleryUsmPaths.length > 0) && (
          <div className="flex items-center gap-1 shrink-0">
            {galleryWwisePaths.length > 0 && (
              <button
                type="button"
                disabled={isBusy || !env?.vgmstreamReady || !browserDir}
                onClick={() =>
                  decodeAudioFiles(galleryWwisePaths, {
                    label: `${selectedOutputFolder ?? '全部输出'} (${galleryWwisePaths.length} 个 Wwise 音频)`,
                  })
                }
                className="inline-flex h-5.5 items-center gap-1 rounded-xs bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer shrink-0"
                title="将当前视图中所有 .bnk / .pck / .wem 一键解码为 WAV"
              >
                <AudioLines className="h-3 w-3" aria-hidden="true" />
                <span>一键转码 WAV ({galleryWwisePaths.length})</span>
              </button>
            )}
            {galleryUsmPaths.length > 0 && (
              <button
                type="button"
                disabled={isBusy || !env?.ffmpegReady || !browserDir}
                onClick={() =>
                  decodeUsmFiles(galleryUsmPaths, {
                    format: 'mp4',
                    label: `${selectedOutputFolder ?? '全部输出'} (${galleryUsmPaths.length} 个 USM)`,
                  })
                }
                className="inline-flex h-5.5 items-center gap-1 rounded-xs bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer shrink-0"
                title="将当前视图中所有 .usm 一键转码为 MP4 到 VideoClip/Decoded"
              >
                <Film className="h-3 w-3" aria-hidden="true" />
                <span>一键转码 MP4 ({galleryUsmPaths.length})</span>
              </button>
            )}
          </div>
        )}

        {/* Right controls for Single Asset Canvas */}
        {viewportMode === 'single' && selectedFile && (
          <div className="flex items-center gap-1 shrink-0">
            {naturalSize && (
              <span className="ide-mono text-[10.5px] text-sky-400 mr-1">
                {naturalSize.w}×{naturalSize.h}
              </span>
            )}
            <span className="ide-mono text-[10.5px] text-muted-foreground mr-1">{formatBytes(selectedFile.sizeBytes)}</span>

            {selectedFile.previewKind === 'video' && (
              <button
                type="button"
                onClick={() => setChecker((v) => !v)}
                className={`h-5 px-1.5 rounded-xs cursor-pointer inline-flex items-center gap-1 ${
                  checker ? 'bg-primary text-primary-foreground' : 'hover:bg-accent'
                }`}
                title="切换透明棋盘格 / 纯黑背景（适合检查透明 WebM）"
                aria-label="切换透明棋盘格背景"
              >
                <Grid2x2 className="h-3 w-3" />
              </button>
            )}

            {selectedFile.previewKind === 'image' && (
              <>
                <button
                  type="button"
                  onClick={() => setChecker((v) => !v)}
                  className={`h-5 px-1.5 rounded-xs cursor-pointer inline-flex items-center gap-1 ${
                    checker ? 'bg-primary text-primary-foreground' : 'hover:bg-accent'
                  }`}
                  title="透明棋盘格背景"
                  aria-label="透明棋盘格背景"
                >
                  <Grid2x2 className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => (z === 'fit' ? 1 : Math.max(0.25, z - 0.25)))}
                  className="h-5 w-5 grid place-items-center rounded-xs hover:bg-accent cursor-pointer"
                  title="缩小"
                  aria-label="缩小"
                >
                  <ZoomOut className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom('fit')}
                  className="h-5 px-1.5 rounded-xs hover:bg-accent cursor-pointer ide-mono text-[10.5px]"
                  title="适应窗口"
                >
                  {zoom === 'fit' ? 'Fit' : `${Math.round(zoom * 100)}%`}
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => (z === 'fit' ? 1.25 : Math.min(4, z + 0.25)))}
                  className="h-5 w-5 grid place-items-center rounded-xs hover:bg-accent cursor-pointer"
                  title="放大"
                  aria-label="放大"
                >
                  <ZoomIn className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="h-5 w-5 grid place-items-center rounded-xs hover:bg-accent cursor-pointer"
                  title="原始尺寸 1:1"
                  aria-label="原始尺寸 1:1"
                >
                  <Maximize2 className="h-3 w-3" />
                </button>
              </>
            )}

            {selectedFile.previewKind === 'text' && textData?.text && (
              <button
                type="button"
                onClick={copyText}
                className="h-5 px-1.5 rounded-xs hover:bg-accent cursor-pointer inline-flex items-center gap-1 text-[11px]"
                title="复制文本"
              >
                <Copy className="h-3 w-3" />
              </button>
            )}

            {browserDir && (
              <button
                type="button"
                onClick={() =>
                  bridge.call('shell.openPath', {
                    path: `${browserDir}\\${selectedFile.relativePath.replace(/\//g, '\\')}`,
                    select: true,
                  })
                }
                className="h-5 px-1.5 rounded-xs hover:bg-accent cursor-pointer inline-flex items-center gap-1"
                title="在资源管理器中定位"
                aria-label="在资源管理器中定位"
              >
                <ExternalLink className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Main Rendering Body */}
      {viewportMode === 'gallery' ? (
        <div ref={galleryRef} className="flex-1 min-h-0 scroller-y p-2">
          {galleryFiles.length === 0 ? (
            <div className="flex h-full items-center justify-center text-[12px] text-muted-foreground">
              当前输出目录下没有可展示的资源文件
            </div>
          ) : (
            <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
              {rowVirtualizer.getVirtualItems().map((vr) => {
                const startIdx = vr.index * cols;
                const slice = galleryFiles.slice(startIdx, startIdx + cols);
                return (
                  <div
                    key={vr.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: vr.size,
                      transform: `translateY(${vr.start}px)`,
                      gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                    }}
                    className="grid gap-2 pb-2"
                  >
                    {slice.map((item) => (
                      <GalleryTile
                        key={item.relativePath}
                        item={item}
                        active={selectedFile?.relativePath === item.relativePath}
                        browserDir={browserDir}
                        canDecodeWwise={!isBusy && Boolean(env?.vgmstreamReady) && Boolean(browserDir)}
                        canDecodeUsm={!isBusy && Boolean(env?.ffmpegReady) && Boolean(browserDir)}
                        folderWwisePaths={galleryWwisePaths}
                        folderUsmPaths={galleryUsmPaths}
                        onSelect={() => selectFile(item, false)}
                        onOpen={() => selectFile(item, true)}
                        onDecodeSingle={() => decodeAudioFiles([item.relativePath], { label: item.name })}
                        onDecodeFolder={() =>
                          decodeAudioFiles(galleryWwisePaths, {
                            label: `${selectedOutputFolder ?? '当前视图'} (${galleryWwisePaths.length} 个音频)`,
                          })
                        }
                        onDecodeUsmSingle={(fmt) => decodeUsmFiles([item.relativePath], { format: fmt, label: item.name })}
                        onDecodeUsmFolder={(fmt) =>
                          decodeUsmFiles(galleryUsmPaths, {
                            format: fmt,
                            label: `${selectedOutputFolder ?? '当前视图'} (${galleryUsmPaths.length} 个 USM)`,
                          })
                        }
                        onCopy={copyTextVal}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div
          className={`flex-1 min-h-0 flex items-center justify-center p-3 scroller ${
            (selectedFile?.previewKind === 'image' || selectedFile?.previewKind === 'video') && checker ? 'checkerboard' : ''
          }`}
        >
          {!selectedFile && (
            <div className="text-center text-muted-foreground text-[12px] space-y-1.5">
              <div className="font-medium text-foreground/80">未选择待渲染资产</div>
              <div className="text-[11px] opacity-80">
                在左侧「输出树」中点击任意 PNG / Sprite、WAV、WebM / MP4 或 JSON / Shader / OBJ 进行预览
              </div>
              {browserFiles.length > 0 && (
                <button
                  type="button"
                  onClick={() => setViewportMode('gallery')}
                  className="mt-1 inline-flex h-6.5 items-center gap-1.5 rounded-xs border border-border bg-secondary px-2.5 text-[11.5px] text-foreground hover:bg-accent cursor-pointer"
                >
                  <LayoutGrid className="h-3.5 w-3.5 text-[var(--ide-focus)]" />
                  <span>打开输出缩略图网格 ({browserFiles.length})</span>
                </button>
              )}
            </div>
          )}
          {selectedFile?.previewKind === 'image' && (
            <img
              src={previewUrl(selectedFile.relativePath)}
              alt={selectedFile.name}
              onLoad={(e) => {
                const img = e.currentTarget;
                setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
              }}
              style={
                zoom === 'fit'
                  ? { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }
                  : { transform: `scale(${zoom})`, transformOrigin: 'center center' }
              }
            />
          )}
          {selectedFile?.previewKind === 'audio' && (
            <div className="flex flex-col items-center gap-3 w-full max-w-md rounded-xs border border-border bg-secondary/40 p-5">
              <Music className="h-9 w-9 text-amber-400" aria-hidden="true" />
              <div className="ide-mono text-center break-all text-foreground">{selectedFile.name}</div>
              <audio key={selectedFile.relativePath} controls autoPlay className="w-full" src={previewUrl(selectedFile.relativePath)} />
            </div>
          )}
          {selectedFile?.previewKind === 'video' && (
            <video
              key={selectedFile.relativePath}
              controls
              autoPlay
              loop
              className={`max-w-full max-h-full ${checker ? 'bg-transparent' : 'bg-black'}`}
              src={previewUrl(selectedFile.relativePath)}
            />
          )}
          {selectedFile?.previewKind === 'text' && (
            <pre
              className="w-full h-full m-0 p-2.5 ide-mono scroller-y whitespace-pre-wrap break-words select-text border border-border/60 rounded-xs"
              style={{ backgroundColor: 'var(--ide-bg)' }}
            >
              {textData?.text ?? 'Loading...'}
              {textData?.truncated ? '\n\n--- Truncated to 64 KB ---' : ''}
            </pre>
          )}
          {selectedFile?.previewKind === 'binary' && isWwiseAudioExt(selectedFile.extension) && (
            <div className="flex flex-col items-center gap-3 w-full max-w-md rounded-xs border border-violet-500/35 bg-secondary/45 p-6 text-center">
              <AudioLines className="h-10 w-10 text-violet-400" aria-hidden="true" />
              <div className="ide-mono text-[12.5px] font-medium text-foreground break-all">{selectedFile.name}</div>
              <div className="text-[11.5px] text-muted-foreground">
                Wwise 音频容器 ({selectedFile.extension.toUpperCase()} · {formatBytes(selectedFile.sizeBytes)})，可解析内部 WEM 音轨并还原事件名导出为标准 WAV。
              </div>
              <button
                type="button"
                disabled={isBusy || !env?.vgmstreamReady || !browserDir}
                onClick={() => decodeAudioFiles([selectedFile.relativePath], { label: selectedFile.name })}
                className="inline-flex h-8 items-center gap-1.5 rounded-xs bg-primary px-4 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer"
              >
                <AudioLines className="h-3.5 w-3.5" aria-hidden="true" />
                <span>一键解码为 WAV</span>
              </button>
              {!env?.vgmstreamReady && (
                <div className="text-[11px] text-amber-400">未检测到内置 vgmstream-cli.exe，无法转码。</div>
              )}
            </div>
          )}
          {selectedFile?.previewKind === 'binary' && isCriUsmExt(selectedFile.extension) && (
            <div className="flex flex-col items-center gap-3 w-full max-w-lg rounded-xs border border-fuchsia-500/35 bg-secondary/45 p-6 text-center">
              <Film className="h-10 w-10 text-fuchsia-400" aria-hidden="true" />
              <div className="ide-mono text-[12.5px] font-medium text-foreground break-all">{selectedFile.name}</div>
              <div className="text-[11.5px] text-muted-foreground">
                CRIWARE USM 视频容器 ({formatBytes(selectedFile.sizeBytes)})，可解复用并通过 FFmpeg 转码导出至 <code className="ide-mono">VideoClip/Decoded/</code>。
              </div>
              {usmInfo?.valid && (
                <div className="flex flex-wrap justify-center gap-1.5 ide-mono text-[10.5px]">
                  <span className="rounded-xs border border-border bg-card px-2 py-0.5 text-sky-400">
                    {usmInfo.displayWidth}×{usmInfo.displayHeight}
                    {usmInfo.codedWidth !== usmInfo.displayWidth || usmInfo.codedHeight !== usmInfo.displayHeight
                      ? ` (编码 ${usmInfo.codedWidth}×${usmInfo.codedHeight})`
                      : ''}
                  </span>
                  <span className="rounded-xs border border-border bg-card px-2 py-0.5 text-foreground">
                    {usmInfo.frameRate.toFixed(2).replace(/\.00$/, '')} fps · {usmInfo.totalFrames} 帧 · {usmInfo.durationSeconds.toFixed(2)}s
                  </span>
                  <span className="rounded-xs border border-border bg-card px-2 py-0.5 text-muted-foreground">
                    {usmInfo.videoCodec}
                  </span>
                  <span
                    className={`rounded-xs border px-2 py-0.5 ${
                      usmInfo.hasAlpha
                        ? 'border-fuchsia-500/45 bg-fuchsia-500/15 text-fuchsia-300'
                        : 'border-border bg-card text-muted-foreground'
                    }`}
                  >
                    {usmInfo.hasAlpha ? '双流透明 @SFV + @ALP' : '单流 @SFV'}
                  </span>
                  {usmInfo.audioStreamCount > 0 && (
                    <span className="rounded-xs border border-amber-500/40 bg-amber-500/12 px-2 py-0.5 text-amber-300">
                      音轨 ×{usmInfo.audioStreamCount} ({usmInfo.audioCodec ?? '@SFA'})
                    </span>
                  )}
                  {usmInfo.isEncrypted && (
                    <span className="rounded-xs border border-red-500/40 bg-red-500/12 px-2 py-0.5 text-red-300">
                      已加密（需 64 位 CRI 密钥）
                    </span>
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={isBusy || !env?.ffmpegReady || !browserDir}
                  onClick={() => decodeUsmFiles([selectedFile.relativePath], { format: 'mp4', label: selectedFile.name })}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xs bg-primary px-3.5 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer"
                >
                  <Film className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>一键转码为 MP4</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy || !env?.ffmpegReady || !browserDir}
                  onClick={() => decodeUsmFiles([selectedFile.relativePath], { format: 'webm', label: selectedFile.name })}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xs border border-border bg-card px-3 text-[12px] font-medium text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer"
                >
                  <Film className="h-3.5 w-3.5 text-fuchsia-400" aria-hidden="true" />
                  <span>转码为透明 WebM</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy || !env?.ffmpegReady || !browserDir}
                  onClick={() => decodeUsmFiles([selectedFile.relativePath], { format: 'auto', label: selectedFile.name })}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xs border border-border bg-card px-3 text-[12px] text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer"
                >
                  <span>智能转码</span>
                </button>
              </div>
              {!env?.ffmpegReady && (
                <div className="flex flex-col items-center gap-1.5 text-[11px] text-amber-400">
                  <span>未检测到 FFmpeg，无法转码 .usm 视频。</span>
                  <button
                    type="button"
                    onClick={() => focusPanels(['runtime'])}
                    className="rounded-xs border border-amber-500/45 bg-amber-500/12 px-2.5 py-0.5 text-[11px] text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                  >
                    前往「运行环境」配置 ffmpeg.exe
                  </button>
                </div>
              )}
            </div>
          )}
          {selectedFile?.previewKind === 'binary' && !isWwiseAudioExt(selectedFile.extension) && !isCriUsmExt(selectedFile.extension) && (
            <div className="text-center text-muted-foreground ide-mono text-xs">
              Binary Asset ({selectedFile.extension || 'raw'} · {formatBytes(selectedFile.sizeBytes)})
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function GalleryTile({
  item,
  active,
  browserDir,
  canDecodeWwise,
  canDecodeUsm,
  folderWwisePaths,
  folderUsmPaths,
  onSelect,
  onOpen,
  onDecodeSingle,
  onDecodeFolder,
  onDecodeUsmSingle,
  onDecodeUsmFolder,
  onCopy,
}: {
  item: OutputFileItem;
  active: boolean;
  browserDir: string;
  canDecodeWwise: boolean;
  canDecodeUsm: boolean;
  folderWwisePaths: string[];
  folderUsmPaths: string[];
  onSelect: () => void;
  onOpen: () => void;
  onDecodeSingle: () => void;
  onDecodeFolder: () => void;
  onDecodeUsmSingle: (fmt: 'auto' | 'mp4' | 'webm') => void;
  onDecodeUsmFolder: (fmt: 'auto' | 'mp4' | 'webm') => void;
  onCopy: (label: string, val: string) => void;
}) {
  const [stem, ext] = splitFileName(item.name);
  const isWwise = isWwiseAudioExt(item.extension);
  const isUsm = isCriUsmExt(item.extension);
  const fullPath = browserDir ? joinWindowsPath(browserDir, item.relativePath) : item.relativePath;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          onClick={onSelect}
          onDoubleClick={onOpen}
          onContextMenu={() => onSelect()}
          title={`${item.relativePath} (${formatBytes(item.sizeBytes)})`}
          className={`flex flex-col overflow-hidden rounded-xs border text-left cursor-pointer transition-colors ${
            active
              ? 'border-[var(--ide-focus)] bg-primary/18'
              : 'border-border bg-secondary/40 hover:border-muted-foreground/60 hover:bg-accent/60'
          }`}
        >
          <div
            className={`flex flex-1 min-h-0 w-full items-center justify-center overflow-hidden p-1.5 ${
              item.previewKind === 'image' ? 'checkerboard' : 'bg-background/60'
            }`}
          >
            {item.previewKind === 'image' ? (
              <img
                src={previewUrl(item.relativePath)}
                alt={item.name}
                loading="lazy"
                className="max-h-full max-w-full object-contain"
              />
            ) : item.previewKind === 'audio' ? (
              <Music className="h-7 w-7 text-amber-400" aria-hidden="true" />
            ) : isWwise ? (
              <AudioLines className="h-7 w-7 text-violet-400" aria-hidden="true" />
            ) : isUsm ? (
              <Film className="h-7 w-7 text-fuchsia-400" aria-hidden="true" />
            ) : item.previewKind === 'video' ? (
              <Film className="h-7 w-7 text-violet-400" aria-hidden="true" />
            ) : item.previewKind === 'text' ? (
              <FileCode className="h-7 w-7 text-sky-400" aria-hidden="true" />
            ) : (
              <File className="h-7 w-7 text-muted-foreground" aria-hidden="true" />
            )}
          </div>
          <div className="flex items-center justify-between gap-1 border-t border-border/70 bg-card px-1.5 py-1">
            <span className="filename ide-mono text-[10.5px] text-foreground">
              <span>{stem}</span>
              {ext}
            </span>
            <span className="ide-mono text-[9.5px] text-muted-foreground shrink-0 tabular-nums">
              {formatBytes(item.sizeBytes)}
            </span>
          </div>
        </button>
      </ContextMenuTrigger>

      <ContextMenuContent>
        <ContextMenuLabel>{item.name}</ContextMenuLabel>
        <ContextMenuSeparator />
        {isWwise && (
          <>
            <ContextMenuItem disabled={!canDecodeWwise} onSelect={onDecodeSingle}>
              <AudioLines className="h-3.5 w-3.5 text-violet-400" />
              <span>一键解码为 WAV</span>
            </ContextMenuItem>
            {folderWwisePaths.length > 1 && (
              <ContextMenuItem disabled={!canDecodeWwise} onSelect={onDecodeFolder}>
                <Music className="h-3.5 w-3.5 text-amber-400" />
                <span>解码当前目录全部 Wwise 音频 ({folderWwisePaths.length})</span>
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
          </>
        )}
        {isUsm && (
          <>
            <ContextMenuItem disabled={!canDecodeUsm} onSelect={() => onDecodeUsmSingle('mp4')}>
              <Film className="h-3.5 w-3.5 text-fuchsia-400" />
              <span>一键转码为 MP4</span>
            </ContextMenuItem>
            <ContextMenuItem disabled={!canDecodeUsm} onSelect={() => onDecodeUsmSingle('webm')}>
              <Film className="h-3.5 w-3.5 text-violet-400" />
              <span>一键转码为透明 WebM</span>
            </ContextMenuItem>
            <ContextMenuItem disabled={!canDecodeUsm} onSelect={() => onDecodeUsmSingle('auto')}>
              <Film className="h-3.5 w-3.5 text-sky-400" />
              <span>智能转码 (自动透明)</span>
            </ContextMenuItem>
            {folderUsmPaths.length > 1 && (
              <ContextMenuItem disabled={!canDecodeUsm} onSelect={() => onDecodeUsmFolder('mp4')}>
                <Film className="h-3.5 w-3.5 text-amber-400" />
                <span>批量转码当前视图全部 USM ({folderUsmPaths.length}) → MP4</span>
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem onSelect={onOpen}>
          <Maximize2 className="h-3.5 w-3.5" />
          <span>在画布中打开预览</span>
        </ContextMenuItem>
        {browserDir && (
          <>
            <ContextMenuItem onSelect={() => bridge.call('shell.openPath', { path: fullPath, select: true })}>
              <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
              <span>在资源管理器中定位</span>
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => bridge.call('shell.openPath', { path: fullPath, select: false })}>
              <ExternalLink className="h-3.5 w-3.5" />
              <span>用系统默认程序打开</span>
            </ContextMenuItem>
          </>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => onCopy('文件名', item.name)}>
          <Copy className="h-3.5 w-3.5" />
          <span>复制文件名</span>
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onCopy('相对路径', item.relativePath)}>
          <Copy className="h-3.5 w-3.5" />
          <span>复制相对路径</span>
        </ContextMenuItem>
        {browserDir && (
          <ContextMenuItem onSelect={() => onCopy('完整路径', fullPath)}>
            <Copy className="h-3.5 w-3.5" />
            <span>复制完整路径</span>
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
