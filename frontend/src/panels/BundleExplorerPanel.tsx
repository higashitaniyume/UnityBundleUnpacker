import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowUpRight,
  AudioLines,
  Box,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Film,
  Filter,
  Folder,
  FolderOpen,
  FolderTree,
  Link2,
  List,
  Lock,
  Music,
  PackageSearch,
  Play,
  Square,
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
import { bridge, type BundleFileEntry, type LooseAudioEntry, type LooseVideoEntry } from '@/lib/bridge';
import {
  ALL_EXPORT_TYPE_KEYS,
  buildBundleOutputLookup,
  findBundleOutputRecord,
  formatExportFilterSummary,
  isPartialExportFilter,
} from '@/lib/bundleOutputs';
import {
  buildFileTree,
  collectAllFolderPaths,
  collectTopFolderPaths,
  flattenVisibleTree,
  folderContainsPath,
} from '@/lib/fileTree';
import { formatBytes, splitPathLeaf } from '@/lib/utils';
import { useUnpackerStore } from '@/store/useUnpackerStore';

type SourceTreeItem =
  | { kind: 'bundle'; bundle: BundleFileEntry }
  | { kind: 'audio'; audio: LooseAudioEntry }
  | { kind: 'video'; video: LooseVideoEntry };

export function BundleExplorerPanel() {
  const {
    scanResult,
    bundleOutputs,
    settings,
    outputDir,
    selectedBundleFolder,
    selectedBundleId,
    checkedBundleIds,
    scanning,
    unpacking,
    decodingAudio,
    decodingVideo,
    env,
    selectBundleFolder,
    selectBundle,
    toggleCheckedBundle,
    setCheckedBundles,
    runUnpack,
    jumpToBundleOutputs,
    decodeAudioFiles,
    decodeUsmFiles,
  } = useUnpackerStore();

  const isBusy = scanning || unpacking || decodingAudio || decodingVideo;
  const partialFilter = isPartialExportFilter(settings.exportTypes);
  const filterSummary = formatExportFilterSummary(settings.exportTypes);
  const checkedSet = useMemo(() => new Set(checkedBundleIds), [checkedBundleIds]);
  const outputLookup = useMemo(() => buildBundleOutputLookup(bundleOutputs), [bundleOutputs]);

  function copyVal(label: string, val: string) {
    navigator.clipboard?.writeText(val).then(() => toast.success(`已复制${label}`));
  }

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'chain' | 'obf' | 'miss'>('all');
  const [treeMode, setTreeMode] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const scrollRef = useRef<HTMLDivElement>(null);

  const filteredItems = useMemo<SourceTreeItem[]>(() => {
    const q = query.trim().toLowerCase();
    const result: SourceTreeItem[] = [];

    for (const b of scanResult?.bundles ?? []) {
      if (filter === 'chain' && b.transitiveDependencyIds.length === 0) continue;
      if (filter === 'obf' && b.headerOffset === 0) continue;
      if (filter === 'miss' && b.missingCabRefs.length === 0) continue;
      if (
        q &&
        !b.relativePath.toLowerCase().includes(q) &&
        !b.catalogEntries.some((c) => c.primaryKey.toLowerCase().includes(q)) &&
        !b.cabNames.some((c) => c.toLowerCase().includes(q))
      ) {
        continue;
      }
      result.push({ kind: 'bundle', bundle: b });
    }

    if (filter === 'all') {
      for (const a of scanResult?.looseAudioFiles ?? []) {
        if (q && !a.relativePath.toLowerCase().includes(q)) continue;
        result.push({ kind: 'audio', audio: a });
      }
      for (const v of scanResult?.looseVideoFiles ?? []) {
        if (q && !v.relativePath.toLowerCase().includes(q)) continue;
        result.push({ kind: 'video', video: v });
      }
    }
    return result;
  }, [scanResult, filter, query]);

  const treeRoot = useMemo(
    () =>
      buildFileTree(
        filteredItems,
        (it) =>
          it.kind === 'bundle'
            ? it.bundle.relativePath
            : it.kind === 'audio'
              ? `Wwise 音频/${it.audio.relativePath}`
              : `CRI USM 视频/${it.video.relativePath}`,
        (it) => (it.kind === 'bundle' ? it.bundle.fileSize : it.kind === 'audio' ? it.audio.fileSize : it.video.fileSize)
      ),
    [filteredItems]
  );

  // Auto-expand top level folders whenever a new scan arrives
  useEffect(() => {
    setExpanded(new Set(collectTopFolderPaths(treeRoot, 2)));
  }, [scanResult]);

  const forceExpand = query.trim().length > 0 || filter !== 'all';

  const visibleRows = useMemo(() => {
    if (!treeMode) {
      return filteredItems.map((it) => ({
        kind: 'file' as const,
        path: it.kind === 'bundle' ? it.bundle.relativePath : it.kind === 'audio' ? it.audio.relativePath : it.video.relativePath,
        name: it.kind === 'bundle' ? it.bundle.fileName : it.kind === 'audio' ? it.audio.fileName : it.video.fileName,
        depth: 0,
        sizeBytes: it.kind === 'bundle' ? it.bundle.fileSize : it.kind === 'audio' ? it.audio.fileSize : it.video.fileSize,
        item: it,
      }));
    }
    return flattenVisibleTree(treeRoot, expanded, forceExpand);
  }, [treeMode, filteredItems, treeRoot, expanded, forceExpand]);

  const virtualizer = useVirtualizer({
    count: visibleRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 24,
    overscan: 24,
  });

  function toggleFolder(path: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  return (
    <div className="flex h-full flex-col bg-card text-foreground">
      {/* Toolbar */}
      <div className="flex flex-col gap-1 border-b border-border bg-secondary p-1.5 shrink-0">
        <div className="flex items-center gap-1">
          <input
            aria-label="筛选资源树"
            className="h-6 flex-1 min-w-0 rounded-xs border border-border bg-muted px-2 text-[11.5px]"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="过滤文件夹 / Bundle / CAB..."
          />
          <button
            type="button"
            onClick={() => setTreeMode((v) => !v)}
            className="h-6 w-6 grid place-items-center rounded-xs hover:bg-accent cursor-pointer shrink-0 text-muted-foreground hover:text-foreground"
            title={treeMode ? '切换为平铺列表' : '切换为目录树状图'}
            aria-label={treeMode ? '切换为平铺列表' : '切换为目录树状图'}
          >
            {treeMode ? <FolderTree className="h-3.5 w-3.5 text-[var(--ide-focus)]" /> : <List className="h-3.5 w-3.5" />}
          </button>
          {treeMode && (
            <>
              <button
                type="button"
                onClick={() => setExpanded(new Set(collectAllFolderPaths(treeRoot)))}
                className="h-6 w-6 grid place-items-center rounded-xs hover:bg-accent cursor-pointer shrink-0 text-muted-foreground hover:text-foreground"
                title="展开全部文件夹"
                aria-label="展开全部文件夹"
              >
                <ChevronsUpDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setExpanded(new Set())}
                className="h-6 w-6 grid place-items-center rounded-xs hover:bg-accent cursor-pointer shrink-0 text-muted-foreground hover:text-foreground"
                title="折叠全部文件夹"
                aria-label="折叠全部文件夹"
              >
                <ChevronsDownUp className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-1 text-[11px]">
          {(
            [
              { id: 'all', label: `全部 (${scanResult?.totalBundles ?? 0})` },
              { id: 'chain', label: `链式 (${scanResult?.chainedBundleCount ?? 0})` },
              { id: 'obf', label: `混淆 (${scanResult?.obfuscatedBundleCount ?? 0})` },
              { id: 'miss', label: '缺依赖' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`px-1.5 py-0.5 rounded-xs cursor-pointer ${
                filter === f.id ? 'bg-primary text-primary-foreground font-medium' : 'hover:bg-accent text-muted-foreground'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Root selector bar when scanning has folders */}
      {scanResult && treeMode && treeRoot.folders.length > 0 && (
        <button
          type="button"
          onClick={() => selectBundleFolder(null)}
          className={`flex h-6 items-center justify-between border-b border-border/50 px-2 text-[11px] cursor-pointer shrink-0 ${
            selectedBundleFolder === null ? 'bg-primary/18 text-foreground font-medium' : 'bg-secondary/30 text-muted-foreground hover:bg-accent'
          }`}
        >
          <span className="truncate ide-mono">/ 全部源目录</span>
          <span className="ide-mono text-[10.5px] opacity-80">{scanResult.totalBundles}</span>
        </button>
      )}

      {/* Virtualized Tree / List */}
      <div ref={scrollRef} className="flex-1 scroller-y" role="tree" aria-label="源资源目录树">
        {visibleRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1.5 p-6 text-center text-[11.5px] text-muted-foreground">
            <PackageSearch className="h-5 w-5 opacity-50" aria-hidden="true" />
            <span>{scanResult ? '没有匹配的目录或 Bundle' : '尚未扫描源目录'}</span>
            {!scanResult && <span className="text-[11px] opacity-75">拖入文件夹、单包或点击「目录 / 单文件」</span>}
          </div>
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((vr) => {
              const row = visibleRows[vr.index];
              const indentPx = 6 + row.depth * 14;

              if (row.kind === 'folder') {
                const isSelectedFolder = selectedBundleFolder === row.path;
                const isAudioVirtual = row.path === 'Wwise 音频' || row.path.startsWith('Wwise 音频/');
                const isVideoVirtual = row.path === 'CRI USM 视频' || row.path.startsWith('CRI USM 视频/');
                const isVirtual = isAudioVirtual || isVideoVirtual;
                const folderBundleIds = !isVirtual
                  ? (scanResult?.bundles ?? [])
                      .filter((b) => folderContainsPath(row.path, b.relativePath))
                      .map((b) => b.id)
                  : [];
                const folderAudioFiles = isAudioVirtual
                  ? (scanResult?.looseAudioFiles ?? []).filter((a) => {
                      const vpath = `Wwise 音频/${a.relativePath}`;
                      return row.path === 'Wwise 音频' || folderContainsPath(row.path, vpath);
                    })
                  : [];
                const folderVideoFiles = isVideoVirtual
                  ? (scanResult?.looseVideoFiles ?? []).filter((v) => {
                      const vpath = `CRI USM 视频/${v.relativePath}`;
                      return row.path === 'CRI USM 视频' || folderContainsPath(row.path, vpath);
                    })
                  : [];

                return (
                  <ContextMenu key={`d:${row.path}`}>
                    <ContextMenuTrigger asChild>
                      <div
                        role="treeitem"
                        aria-expanded={row.expanded}
                        aria-selected={isSelectedFolder}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          height: vr.size,
                          transform: `translateY(${vr.start}px)`,
                          paddingLeft: indentPx,
                        }}
                        className={`flex items-center gap-1 pr-2 text-[11.5px] select-none ${
                          isSelectedFolder ? 'bg-primary/25 text-foreground' : 'hover:bg-accent text-foreground/90'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleFolder(row.path)}
                          aria-label={row.expanded ? `折叠 ${row.name}` : `展开 ${row.name}`}
                          className="inline-flex h-5 w-4 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          {row.expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (!isVirtual) selectBundleFolder(row.path);
                          }}
                          onDoubleClick={() => toggleFolder(row.path)}
                          className="flex flex-1 min-w-0 items-center gap-1.5 text-left cursor-pointer"
                          title={row.path}
                        >
                          {row.expanded ? (
                            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden="true" />
                          ) : (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500/85" aria-hidden="true" />
                          )}
                          <span className="truncate flex-1 font-medium">{row.name}</span>
                          <span className="ide-mono text-[10px] text-muted-foreground shrink-0 tabular-nums">
                            {row.fileCount}
                          </span>
                        </button>
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuLabel>{row.path}</ContextMenuLabel>
                      <ContextMenuSeparator />
                      {folderBundleIds.length > 0 && (
                        <>
                          <ContextMenuItem
                            disabled={isBusy || !outputDir.trim() || !env?.readyToUnpack}
                            onSelect={() =>
                              runUnpack(folderBundleIds, { exportTypesOverride: [...ALL_EXPORT_TYPE_KEYS] })
                            }
                          >
                            <Play className="h-3.5 w-3.5 text-sky-400" />
                            <span>一键解包此目录全部资源 ({folderBundleIds.length} 包)</span>
                          </ContextMenuItem>
                          {partialFilter && settings.exportTypes.length > 0 && (
                            <ContextMenuItem
                              disabled={isBusy || !outputDir.trim() || !env?.readyToUnpack}
                              onSelect={() => runUnpack(folderBundleIds)}
                            >
                              <Filter className="h-3.5 w-3.5 text-amber-400" />
                              <span>仅按当前筛选解包此目录 ({filterSummary})</span>
                            </ContextMenuItem>
                          )}
                          <ContextMenuItem
                            onSelect={() => setCheckedBundles(Array.from(new Set([...checkedBundleIds, ...folderBundleIds])))}
                          >
                            <CheckSquare className="h-3.5 w-3.5" />
                            <span>勾选此目录全部 Bundle</span>
                          </ContextMenuItem>
                          <ContextMenuItem
                            onSelect={() => {
                              const setIds = new Set(folderBundleIds);
                              setCheckedBundles(checkedBundleIds.filter((id) => !setIds.has(id)));
                            }}
                          >
                            <Square className="h-3.5 w-3.5" />
                            <span>取消勾选此目录</span>
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                          <ContextMenuItem onSelect={() => selectBundleFolder(row.path)}>
                            <Folder className="h-3.5 w-3.5 text-amber-500" />
                            <span>在数据列表中筛选此目录</span>
                          </ContextMenuItem>
                        </>
                      )}
                      {folderAudioFiles.length > 0 && !scanResult?.isZipInput && (
                        <>
                          <ContextMenuItem
                            disabled={isBusy || !outputDir.trim() || !env?.vgmstreamReady}
                            onSelect={() => {
                              if (!scanResult) return;
                              decodeAudioFiles(
                                folderAudioFiles.map((a) => a.relativePath),
                                {
                                  sourceDir: scanResult.inputPath,
                                  outputDir: outputDir.trim(),
                                  label: `${row.name} (${folderAudioFiles.length} 个音频)`,
                                }
                              );
                            }}
                          >
                            <AudioLines className="h-3.5 w-3.5 text-violet-400" />
                            <span>一键解码本目录 Wwise 音频 ({folderAudioFiles.length}) → WAV</span>
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                        </>
                      )}
                      {folderVideoFiles.length > 0 && !scanResult?.isZipInput && (
                        <>
                          <ContextMenuItem
                            disabled={isBusy || !outputDir.trim() || !env?.ffmpegReady}
                            onSelect={() => {
                              if (!scanResult) return;
                              decodeUsmFiles(
                                folderVideoFiles.map((v) => v.relativePath),
                                {
                                  sourceDir: scanResult.inputPath,
                                  outputDir: outputDir.trim(),
                                  format: 'mp4',
                                  label: `${row.name} (${folderVideoFiles.length} 个 USM)`,
                                }
                              );
                            }}
                          >
                            <Film className="h-3.5 w-3.5 text-fuchsia-400" />
                            <span>一键转码本目录 USM ({folderVideoFiles.length}) → MP4</span>
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={isBusy || !outputDir.trim() || !env?.ffmpegReady}
                            onSelect={() => {
                              if (!scanResult) return;
                              decodeUsmFiles(
                                folderVideoFiles.map((v) => v.relativePath),
                                {
                                  sourceDir: scanResult.inputPath,
                                  outputDir: outputDir.trim(),
                                  format: 'auto',
                                  label: `${row.name} (${folderVideoFiles.length} 个 USM)`,
                                }
                              );
                            }}
                          >
                            <Film className="h-3.5 w-3.5 text-sky-400" />
                            <span>智能转码本目录 USM ({folderVideoFiles.length} · 自动透明)</span>
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                        </>
                      )}
                      <ContextMenuItem onSelect={() => toggleFolder(row.path)}>
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>{row.expanded ? '折叠此目录' : '展开此目录'}</span>
                      </ContextMenuItem>
                      <ContextMenuItem onSelect={() => copyVal('目录路径', row.path)}>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制目录路径</span>
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                );
              }

              // File leaf node
              if (row.item.kind === 'audio') {
                const a = row.item.audio;
                const canDecodeLoose =
                  !isBusy && Boolean(outputDir.trim()) && Boolean(env?.vgmstreamReady) && !scanResult?.isZipInput;
                return (
                  <ContextMenu key={`a:${a.relativePath}`}>
                    <ContextMenuTrigger asChild>
                      <div
                        role="treeitem"
                        aria-selected={false}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          height: vr.size,
                          transform: `translateY(${vr.start}px)`,
                          paddingLeft: indentPx + (treeMode ? 16 : 0),
                        }}
                        className="flex items-center gap-1.5 pr-2 text-[11.5px] text-foreground/85 hover:bg-accent cursor-default"
                      >
                        <Music className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                        <span className="truncate flex-1 ide-mono" title={a.relativePath}>
                          {a.fileName}
                        </span>
                        <span className="ide-mono text-[10px] text-muted-foreground shrink-0 tabular-nums">
                          {formatBytes(a.fileSize)}
                        </span>
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuLabel>{a.fileName}</ContextMenuLabel>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        disabled={!canDecodeLoose}
                        onSelect={() => {
                          const { parent, leaf } = splitPathLeaf(a.sourcePath);
                          decodeAudioFiles([leaf], {
                            sourceDir: parent,
                            outputDir: outputDir.trim(),
                            label: a.fileName,
                          });
                        }}
                      >
                        <AudioLines className="h-3.5 w-3.5 text-violet-400" />
                        <span>一键解码为 WAV</span>
                      </ContextMenuItem>
                      {!scanResult?.isZipInput && (
                        <ContextMenuItem onSelect={() => bridge.call('shell.openPath', { path: a.sourcePath, select: true })}>
                          <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
                          <span>在资源管理器中定位</span>
                        </ContextMenuItem>
                      )}
                      <ContextMenuSeparator />
                      <ContextMenuItem onSelect={() => copyVal('文件名', a.fileName)}>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制文件名</span>
                      </ContextMenuItem>
                      <ContextMenuItem onSelect={() => copyVal('完整路径', a.sourcePath)}>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制完整路径</span>
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                );
              }

              if (row.item.kind === 'video') {
                const v = row.item.video;
                const canDecodeLoose =
                  !isBusy && Boolean(outputDir.trim()) && Boolean(env?.ffmpegReady) && !scanResult?.isZipInput;
                return (
                  <ContextMenu key={`v:${v.relativePath}`}>
                    <ContextMenuTrigger asChild>
                      <div
                        role="treeitem"
                        aria-selected={false}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          height: vr.size,
                          transform: `translateY(${vr.start}px)`,
                          paddingLeft: indentPx + (treeMode ? 16 : 0),
                        }}
                        className="flex items-center gap-1.5 pr-2 text-[11.5px] text-foreground/85 hover:bg-accent cursor-default"
                      >
                        <Film className="h-3.5 w-3.5 shrink-0 text-fuchsia-400" aria-hidden="true" />
                        <span className="truncate flex-1 ide-mono" title={v.relativePath}>
                          {v.fileName}
                        </span>
                        <span className="ide-mono text-[10px] text-muted-foreground shrink-0 tabular-nums">
                          {formatBytes(v.fileSize)}
                        </span>
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuLabel>{v.fileName}</ContextMenuLabel>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        disabled={!canDecodeLoose}
                        onSelect={() => {
                          const { parent, leaf } = splitPathLeaf(v.sourcePath);
                          decodeUsmFiles([leaf], {
                            sourceDir: parent,
                            outputDir: outputDir.trim(),
                            format: 'mp4',
                            label: v.fileName,
                          });
                        }}
                      >
                        <Film className="h-3.5 w-3.5 text-fuchsia-400" />
                        <span>一键转码为 MP4 (→ VideoClip/Decoded)</span>
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={!canDecodeLoose}
                        onSelect={() => {
                          const { parent, leaf } = splitPathLeaf(v.sourcePath);
                          decodeUsmFiles([leaf], {
                            sourceDir: parent,
                            outputDir: outputDir.trim(),
                            format: 'webm',
                            label: v.fileName,
                          });
                        }}
                      >
                        <Film className="h-3.5 w-3.5 text-violet-400" />
                        <span>一键转码为透明 WebM</span>
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={!canDecodeLoose}
                        onSelect={() => {
                          const { parent, leaf } = splitPathLeaf(v.sourcePath);
                          decodeUsmFiles([leaf], {
                            sourceDir: parent,
                            outputDir: outputDir.trim(),
                            format: 'auto',
                            label: v.fileName,
                          });
                        }}
                      >
                        <Film className="h-3.5 w-3.5 text-sky-400" />
                        <span>智能转码 (自动识别透明通道)</span>
                      </ContextMenuItem>
                      {!scanResult?.isZipInput && (
                        <ContextMenuItem onSelect={() => bridge.call('shell.openPath', { path: v.sourcePath, select: true })}>
                          <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
                          <span>在资源管理器中定位</span>
                        </ContextMenuItem>
                      )}
                      <ContextMenuSeparator />
                      <ContextMenuItem onSelect={() => copyVal('文件名', v.fileName)}>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制文件名</span>
                      </ContextMenuItem>
                      <ContextMenuItem onSelect={() => copyVal('完整路径', v.sourcePath)}>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制完整路径</span>
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                );
              }

              const b = row.item.bundle;
              const active = b.id === selectedBundleId;
              const isChecked = checkedSet.has(b.id);
              const outRec = findBundleOutputRecord(b, outputLookup);
              const hasOutputs = Boolean(outRec && outRec.exportedCount > 0);
              return (
                <ContextMenu key={`b:${b.id}`}>
                  <ContextMenuTrigger asChild>
                    <div
                      role="treeitem"
                      aria-selected={active}
                      onClick={() => selectBundle(b.id)}
                      onContextMenu={() => selectBundle(b.id)}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: vr.size,
                        transform: `translateY(${vr.start}px)`,
                        paddingLeft: indentPx + (treeMode ? 16 : 0),
                      }}
                      className={`flex items-center gap-1.5 pr-2 text-left text-[11.5px] cursor-pointer ${
                        active ? 'bg-primary/25 text-foreground' : 'hover:bg-accent text-foreground/90'
                      }`}
                    >
                      <Box className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
                      <span className="truncate flex-1 ide-mono" title={b.relativePath}>
                        {b.fileName}
                      </span>
                      {hasOutputs && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void jumpToBundleOutputs(b);
                          }}
                          title={`已导出 ${outRec!.exportedCount} 个文件 · 点击跳转到输出树`}
                          className="inline-flex h-4 items-center gap-0.5 rounded-xs border border-emerald-500/45 bg-emerald-500/15 px-1 ide-mono text-[9.5px] text-emerald-400 hover:bg-emerald-500/30 cursor-pointer shrink-0"
                        >
                          <CheckCircle2 className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          <span className="tabular-nums">{outRec!.exportedCount}</span>
                        </button>
                      )}
                      {b.headerOffset > 0 && (
                        <span title={`+${b.headerOffset}B 混淆前缀`} className="inline-flex shrink-0">
                          <Lock className="h-3 w-3 text-amber-400" aria-hidden="true" />
                        </span>
                      )}
                      {b.transitiveDependencyIds.length > 0 && (
                        <span title={`→ ${b.transitiveDependencyIds.length} 链式依赖`} className="inline-flex shrink-0">
                          <Link2 className="h-3 w-3 text-sky-400" aria-hidden="true" />
                        </span>
                      )}
                      <span className="ide-mono text-[10px] text-muted-foreground shrink-0 tabular-nums">
                        {formatBytes(b.fileSize)}
                      </span>
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuLabel>{b.fileName}</ContextMenuLabel>
                    <ContextMenuSeparator />
                    {hasOutputs && (
                      <>
                        <ContextMenuItem onSelect={() => void jumpToBundleOutputs(b)}>
                          <ArrowUpRight className="h-3.5 w-3.5 text-emerald-400" />
                          <span>跳转到输出树对应资源 ({outRec!.exportedCount})</span>
                        </ContextMenuItem>
                        <ContextMenuSeparator />
                      </>
                    )}
                    <ContextMenuItem
                      disabled={isBusy || !outputDir.trim() || !env?.readyToUnpack}
                      onSelect={() => runUnpack([b.id], { exportTypesOverride: [...ALL_EXPORT_TYPE_KEYS] })}
                    >
                      <Play className="h-3.5 w-3.5 text-sky-400" />
                      <span>立即解包全部资源</span>
                    </ContextMenuItem>
                    {partialFilter && settings.exportTypes.length > 0 && (
                      <ContextMenuItem
                        disabled={isBusy || !outputDir.trim() || !env?.readyToUnpack}
                        onSelect={() => runUnpack([b.id])}
                      >
                        <Filter className="h-3.5 w-3.5 text-amber-400" />
                        <span>仅按当前筛选解包 ({filterSummary})</span>
                      </ContextMenuItem>
                    )}
                    {checkedBundleIds.length > 0 && (
                      <ContextMenuItem
                        disabled={isBusy || !outputDir.trim() || !env?.readyToUnpack}
                        onSelect={() => runUnpack(checkedBundleIds, { exportTypesOverride: [...ALL_EXPORT_TYPE_KEYS] })}
                      >
                        <Play className="h-3.5 w-3.5 text-emerald-400" />
                        <span>解包已勾选 Bundle 全部资源 ({checkedBundleIds.length})</span>
                      </ContextMenuItem>
                    )}
                    <ContextMenuItem onSelect={() => toggleCheckedBundle(b.id)}>
                      {isChecked ? <Square className="h-3.5 w-3.5" /> : <CheckSquare className="h-3.5 w-3.5" />}
                      <span>{isChecked ? '取消勾选此包' : '勾选加入批量解包'}</span>
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    {!b.fromZip && (
                      <ContextMenuItem onSelect={() => bridge.call('shell.openPath', { path: b.sourcePath, select: true })}>
                        <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
                        <span>在资源管理器中定位</span>
                      </ContextMenuItem>
                    )}
                    <ContextMenuItem onSelect={() => copyVal('相对路径', b.relativePath)}>
                      <Copy className="h-3.5 w-3.5" />
                      <span>复制相对路径</span>
                    </ContextMenuItem>
                    {!b.fromZip && (
                      <ContextMenuItem onSelect={() => copyVal('完整路径', b.sourcePath)}>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制完整路径</span>
                      </ContextMenuItem>
                    )}
                    {b.cabNames[0] && (
                      <ContextMenuItem onSelect={() => copyVal('主 CAB 名称', b.cabNames[0])}>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制主 CAB 名称</span>
                      </ContextMenuItem>
                    )}
                  </ContextMenuContent>
                </ContextMenu>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
