import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AudioLines,
  Box,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  ExternalLink,
  File,
  FileCode,
  Film,
  Filter,
  Folder,
  FolderOpen,
  FolderTree,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Maximize2,
  Music,
  RefreshCw,
  X,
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
import { bridge } from '@/lib/bridge';
import {
  collectAncestorFolders,
  matchBundleOutputFiles,
  normalizeRelKey,
} from '@/lib/bundleOutputs';
import {
  buildFileTree,
  collectAllFolderPaths,
  collectTopFolderPaths,
  flattenVisibleTree,
  folderContainsPath,
} from '@/lib/fileTree';
import { formatBytes, isCriUsmExt, isWwiseAudioExt, joinWindowsPath, splitFileName } from '@/lib/utils';
import { useUnpackerStore } from '@/store/useUnpackerStore';

export function OutputFilesPanel() {
  const {
    browserDir,
    browserCategories,
    browserCategory,
    browserQuery,
    browserFiles,
    outputJumpTarget,
    outputBundleScope,
    selectedOutputFolder,
    selectedFile,
    scanning,
    unpacking,
    decodingAudio,
    decodingVideo,
    env,
    setBrowserDir,
    setBrowserCategory,
    setBrowserQuery,
    selectOutputFolder,
    selectFile,
    setOutputBundleTreeFilter,
    clearOutputBundleScope,
    refreshBrowser,
    decodeAudioFiles,
    decodeUsmFiles,
  } = useUnpackerStore();

  const isBusy = scanning || unpacking || decodingAudio || decodingVideo;
  const canDecodeWwise = !isBusy && Boolean(env?.vgmstreamReady) && Boolean(browserDir);
  const canDecodeUsm = !isBusy && Boolean(env?.ffmpegReady) && Boolean(browserDir);

  function copyVal(label: string, val: string) {
    navigator.clipboard?.writeText(val).then(() => toast.success(`已复制${label}`));
  }

  const [treeMode, setTreeMode] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [flashingPath, setFlashingPath] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastScrolledNonceRef = useRef<number>(0);

  const displayedFiles = useMemo(() => {
    if (outputBundleScope?.filterOutputTree) {
      return matchBundleOutputFiles(outputBundleScope.record, browserFiles);
    }
    return browserFiles;
  }, [browserFiles, outputBundleScope]);

  const highlightedSet = useMemo(() => {
    const paths = outputBundleScope?.record.outputFiles ?? outputJumpTarget?.highlightPaths ?? [];
    return new Set(paths.map(normalizeRelKey));
  }, [outputBundleScope, outputJumpTarget]);

  const treeRoot = useMemo(
    () => buildFileTree(displayedFiles, (f) => f.relativePath, (f) => f.sizeBytes),
    [displayedFiles]
  );

  useEffect(() => {
    const base = new Set(collectTopFolderPaths(treeRoot, 1));
    if (outputJumpTarget) {
      const target = outputJumpTarget.targetFilePath ?? outputJumpTarget.targetFolder;
      if (target) {
        const isFolder = !outputJumpTarget.targetFilePath;
        for (const anc of collectAncestorFolders(target, isFolder)) {
          base.add(anc);
        }
      }
    }
    setExpanded(base);
  }, [browserDir, browserCategory, displayedFiles.length, outputBundleScope?.filterOutputTree]);

  // Expand ancestors whenever a fresh bundle -> output jump arrives
  useEffect(() => {
    if (!outputJumpTarget) return;
    const target = outputJumpTarget.targetFilePath ?? outputJumpTarget.targetFolder;
    if (!target) return;
    const isFolder = !outputJumpTarget.targetFilePath;
    const ancestors = collectAncestorFolders(target, isFolder);
    if (outputJumpTarget.targetFolder) {
      for (const anc of collectAncestorFolders(outputJumpTarget.targetFolder, true)) {
        if (!ancestors.includes(anc)) ancestors.push(anc);
      }
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const a of ancestors) next.add(a);
      return next;
    });
  }, [outputJumpTarget?.nonce]);

  const forceExpand = browserQuery.trim().length > 0 || Boolean(outputBundleScope?.filterOutputTree);

  const visibleRows = useMemo(() => {
    if (!treeMode) {
      return displayedFiles.map((f) => ({
        kind: 'file' as const,
        path: f.relativePath,
        name: f.name,
        depth: 0,
        sizeBytes: f.sizeBytes,
        item: f,
      }));
    }
    return flattenVisibleTree(treeRoot, expanded, forceExpand);
  }, [treeMode, displayedFiles, treeRoot, expanded, forceExpand]);

  const virtualizer = useVirtualizer({
    count: visibleRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 24,
    overscan: 24,
  });

  // Scroll the virtualized tree straight to the jumped file or folder & pulse highlight
  useEffect(() => {
    if (!outputJumpTarget || outputJumpTarget.nonce === lastScrolledNonceRef.current) return;
    if (visibleRows.length === 0) return;

    const wantFile = outputJumpTarget.targetFilePath ? normalizeRelKey(outputJumpTarget.targetFilePath) : null;
    const wantFolder = outputJumpTarget.targetFolder ? normalizeRelKey(outputJumpTarget.targetFolder) : null;

    let idx = -1;
    if (wantFile) {
      idx = visibleRows.findIndex((r) => r.kind === 'file' && normalizeRelKey(r.path) === wantFile);
    }
    if (idx < 0 && wantFolder) {
      idx = visibleRows.findIndex((r) => r.kind === 'folder' && normalizeRelKey(r.path) === wantFolder);
    }
    if (idx < 0 && outputJumpTarget.highlightPaths.length > 0) {
      const firstSet = new Set(outputJumpTarget.highlightPaths.map(normalizeRelKey));
      idx = visibleRows.findIndex((r) => r.kind === 'file' && firstSet.has(normalizeRelKey(r.path)));
    }

    if (idx >= 0) {
      lastScrolledNonceRef.current = outputJumpTarget.nonce;
      const targetRow = visibleRows[idx];
      setFlashingPath(normalizeRelKey(targetRow.path));
      requestAnimationFrame(() => {
        virtualizer.scrollToIndex(idx, { align: 'center' });
      });
      const timer = window.setTimeout(() => setFlashingPath(null), 1600);
      return () => window.clearTimeout(timer);
    }
  }, [outputJumpTarget, visibleRows, virtualizer]);

  async function pickDir() {
    const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFolder', { title: '选择已解包输出目录' });
    if (r.selected && r.path) setBrowserDir(r.path);
  }

  function toggleFolder(path: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function iconFor(kind: string, ext: string) {
    if (isWwiseAudioExt(ext)) {
      return <AudioLines className="h-3.5 w-3.5 shrink-0 text-violet-400" aria-hidden="true" />;
    }
    if (isCriUsmExt(ext)) {
      return <Film className="h-3.5 w-3.5 shrink-0 text-fuchsia-400" aria-hidden="true" />;
    }
    switch (kind) {
      case 'image':
        return <ImageIcon className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />;
      case 'audio':
        return <Music className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />;
      case 'video':
        return <Film className="h-3.5 w-3.5 shrink-0 text-violet-400" aria-hidden="true" />;
      case 'text':
        return <FileCode className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />;
      default:
        return <File className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />;
    }
  }

  const totalCount = Object.values(browserCategories).reduce((a, b) => a + b, 0);

  return (
    <div className="flex h-full flex-col bg-card text-foreground">
      <div className="flex flex-col gap-1 border-b border-border bg-secondary p-1.5 shrink-0">
        <div className="flex items-center gap-1">
          <input
            aria-label="筛选输出文件"
            className="h-6 flex-1 min-w-0 rounded-xs border border-border bg-muted px-2 text-[11.5px]"
            value={browserQuery}
            onChange={(e) => setBrowserQuery(e.target.value)}
            placeholder="过滤已解包文件..."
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
                title="展开全部"
                aria-label="展开全部"
              >
                <ChevronsUpDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setExpanded(new Set())}
                className="h-6 w-6 grid place-items-center rounded-xs hover:bg-accent cursor-pointer shrink-0 text-muted-foreground hover:text-foreground"
                title="折叠全部"
                aria-label="折叠全部"
              >
                <ChevronsDownUp className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={pickDir}
            className="h-6 w-6 grid place-items-center rounded-xs hover:bg-accent cursor-pointer shrink-0"
            title="选择已解包输出目录"
            aria-label="选择已解包输出目录"
          >
            <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
          </button>
          <button
            type="button"
            onClick={refreshBrowser}
            className="h-6 w-6 grid place-items-center rounded-xs hover:bg-accent cursor-pointer shrink-0"
            title="刷新输出目录"
            aria-label="刷新输出目录"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>

        <select
          aria-label="按资产类别筛选"
          className="h-6 w-full rounded-xs border border-border bg-muted px-1.5 text-[11.5px] text-foreground"
          value={browserCategory}
          onChange={(e) => setBrowserCategory(e.target.value)}
        >
          <option value="All">全部类别 ({totalCount})</option>
          {Object.entries(browserCategories).map(([cat, cnt]) => (
            <option key={cat} value={cat}>
              {cat} ({cnt})
            </option>
          ))}
        </select>
      </div>

      {/* Active Bundle Jump / Provenance Banner */}
      {outputBundleScope && (
        <div className="flex items-center justify-between gap-1.5 border-b border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-[11px] shrink-0">
          <div className="flex items-center gap-1.5 min-w-0 flex-1 text-emerald-400">
            <Box className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate ide-mono" title={outputBundleScope.record.relativePath}>
              {outputBundleScope.bundleName} ({outputBundleScope.record.exportedCount})
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setOutputBundleTreeFilter(!outputBundleScope.filterOutputTree)}
              title={outputBundleScope.filterOutputTree ? '切回显示全部输出目录' : '仅显示此 Bundle 导出的文件'}
              className={`inline-flex h-5 items-center gap-1 rounded-xs border px-1.5 text-[10.5px] cursor-pointer ${
                outputBundleScope.filterOutputTree
                  ? 'border-emerald-500/60 bg-emerald-500/25 text-emerald-300 font-medium'
                  : 'border-border bg-card text-muted-foreground hover:text-foreground'
              }`}
            >
              <Filter className="h-2.5 w-2.5" aria-hidden="true" />
              <span>{outputBundleScope.filterOutputTree ? '仅此包' : '筛选'}</span>
            </button>
            <button
              type="button"
              onClick={() => clearOutputBundleScope()}
              aria-label="清除来源定位"
              title="清除来源定位"
              className="inline-flex h-5 w-5 items-center justify-center rounded-xs text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Root Gallery trigger */}
      {displayedFiles.length > 0 && treeMode && (
        <button
          type="button"
          onClick={() => selectOutputFolder(null)}
          className={`flex h-6 items-center justify-between border-b border-border/50 px-2 text-[11px] cursor-pointer shrink-0 ${
            selectedOutputFolder === null ? 'bg-primary/18 text-foreground font-medium' : 'bg-secondary/30 text-muted-foreground hover:bg-accent'
          }`}
        >
          <span className="truncate ide-mono">/ 全部输出（点目录在中间缩略图预览）</span>
          <span className="ide-mono text-[10.5px] opacity-80">{displayedFiles.length}</span>
        </button>
      )}

      <div ref={scrollRef} className="flex-1 scroller-y" role="tree" aria-label="输出文件树">
        {visibleRows.length === 0 ? (
          <div className="p-6 text-center text-[11.5px] text-muted-foreground">
            {browserDir ? '当前过滤条件下无文件' : '执行解包，或点右上角图标打开已解包目录'}
          </div>
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((vr) => {
              const row = visibleRows[vr.index];
              const indentPx = 6 + row.depth * 14;

              if (row.kind === 'folder') {
                const activeFolder = selectedOutputFolder === row.path;
                const isFlashingFolder = flashingPath === normalizeRelKey(row.path);
                const folderWwise = displayedFiles
                  .filter((f) => isWwiseAudioExt(f.extension) && folderContainsPath(row.path, f.relativePath))
                  .map((f) => f.relativePath);
                const folderUsm = displayedFiles
                  .filter((f) => isCriUsmExt(f.extension) && folderContainsPath(row.path, f.relativePath))
                  .map((f) => f.relativePath);
                const fullFolderPath = browserDir ? joinWindowsPath(browserDir, row.path) : row.path;
                return (
                  <ContextMenu key={`od:${row.path}`}>
                    <ContextMenuTrigger asChild>
                      <div
                        role="treeitem"
                        aria-expanded={row.expanded}
                        aria-selected={activeFolder}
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
                          isFlashingFolder ? 'ide-jump-highlight ' : ''
                        }${
                          activeFolder ? 'bg-primary/25 text-foreground' : 'hover:bg-accent text-foreground/90'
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
                          onClick={() => selectOutputFolder(row.path)}
                          onDoubleClick={() => toggleFolder(row.path)}
                          className="flex flex-1 min-w-0 items-center gap-1.5 text-left cursor-pointer"
                          title={`点击在中间画布以缩略图浏览 ${row.path}`}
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
                      {folderWwise.length > 0 && (
                        <>
                          <ContextMenuItem
                            disabled={!canDecodeWwise}
                            onSelect={() =>
                              decodeAudioFiles(folderWwise, {
                                label: `${row.name} (${folderWwise.length} 个 Wwise 音频)`,
                              })
                            }
                          >
                            <AudioLines className="h-3.5 w-3.5 text-violet-400" />
                            <span>一键解码本目录 Wwise 音频 ({folderWwise.length}) → WAV</span>
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                        </>
                      )}
                      {folderUsm.length > 0 && (
                        <>
                          <ContextMenuItem
                            disabled={!canDecodeUsm}
                            onSelect={() =>
                              decodeUsmFiles(folderUsm, {
                                format: 'mp4',
                                label: `${row.name} (${folderUsm.length} 个 USM)`,
                              })
                            }
                          >
                            <Film className="h-3.5 w-3.5 text-fuchsia-400" />
                            <span>一键转码本目录 USM ({folderUsm.length}) → MP4</span>
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={!canDecodeUsm}
                            onSelect={() =>
                              decodeUsmFiles(folderUsm, {
                                format: 'webm',
                                label: `${row.name} (${folderUsm.length} 个 USM)`,
                              })
                            }
                          >
                            <Film className="h-3.5 w-3.5 text-violet-400" />
                            <span>一键转码本目录 USM ({folderUsm.length}) → 透明 WebM</span>
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={!canDecodeUsm}
                            onSelect={() =>
                              decodeUsmFiles(folderUsm, {
                                format: 'auto',
                                label: `${row.name} (${folderUsm.length} 个 USM)`,
                              })
                            }
                          >
                            <Film className="h-3.5 w-3.5 text-sky-400" />
                            <span>智能转码本目录 USM ({folderUsm.length} · 自动透明)</span>
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                        </>
                      )}
                      <ContextMenuItem onSelect={() => selectOutputFolder(row.path)}>
                        <LayoutGrid className="h-3.5 w-3.5" />
                        <span>在中间画布以缩略图浏览</span>
                      </ContextMenuItem>
                      <ContextMenuItem onSelect={() => toggleFolder(row.path)}>
                        <Folder className="h-3.5 w-3.5 text-amber-500" />
                        <span>{row.expanded ? '折叠此目录' : '展开此目录'}</span>
                      </ContextMenuItem>
                      {browserDir && (
                        <ContextMenuItem onSelect={() => bridge.call('shell.openPath', { path: fullFolderPath, select: false })}>
                          <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
                          <span>在资源管理器中打开目录</span>
                        </ContextMenuItem>
                      )}
                      <ContextMenuSeparator />
                      <ContextMenuItem onSelect={() => copyVal('相对目录路径', row.path)}>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制相对路径</span>
                      </ContextMenuItem>
                      {browserDir && (
                        <ContextMenuItem onSelect={() => copyVal('完整目录路径', fullFolderPath)}>
                          <Copy className="h-3.5 w-3.5" />
                          <span>复制完整路径</span>
                        </ContextMenuItem>
                      )}
                    </ContextMenuContent>
                  </ContextMenu>
                );
              }

              const f = row.item;
              const [stem, ext] = splitFileName(f.name);
              const active = selectedFile?.relativePath === f.relativePath;
              const normFileKey = normalizeRelKey(f.relativePath);
              const isBundleMatch = highlightedSet.has(normFileKey);
              const isFlashingFile = flashingPath === normFileKey;
              const isWwise = isWwiseAudioExt(f.extension);
              const isUsm = isCriUsmExt(f.extension);
              const fullFilePath = browserDir ? joinWindowsPath(browserDir, f.relativePath) : f.relativePath;
              const parentDir = f.relativePath.includes('/') ? f.relativePath.slice(0, f.relativePath.lastIndexOf('/')) : '';
              const siblingWwise = isWwise
                ? displayedFiles
                    .filter((x) => {
                      if (!isWwiseAudioExt(x.extension)) return false;
                      const p = x.relativePath.includes('/') ? x.relativePath.slice(0, x.relativePath.lastIndexOf('/')) : '';
                      return p === parentDir;
                    })
                    .map((x) => x.relativePath)
                : [];
              const siblingUsm = isUsm
                ? displayedFiles
                    .filter((x) => {
                      if (!isCriUsmExt(x.extension)) return false;
                      const p = x.relativePath.includes('/') ? x.relativePath.slice(0, x.relativePath.lastIndexOf('/')) : '';
                      return p === parentDir;
                    })
                    .map((x) => x.relativePath)
                : [];
              return (
                <ContextMenu key={`of:${f.relativePath}`}>
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      role="treeitem"
                      aria-selected={active}
                      onClick={() => selectFile(f, true)}
                      onContextMenu={() => selectFile(f, false)}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: vr.size,
                        transform: `translateY(${vr.start}px)`,
                        paddingLeft: indentPx + (treeMode ? 16 : 0),
                      }}
                      className={`flex items-center gap-1.5 pr-2 text-left text-[11.5px] cursor-pointer min-w-0 ${
                        isFlashingFile ? 'ide-jump-highlight ' : ''
                      }${
                        active
                          ? 'bg-primary/25 text-foreground'
                          : isBundleMatch
                            ? 'bg-emerald-500/10 hover:bg-accent text-foreground'
                            : 'hover:bg-accent text-foreground/90'
                      }`}
                    >
                      {iconFor(f.previewKind, f.extension)}
                      <span className="filename flex-1 ide-mono" title={f.relativePath}>
                        <span>{stem}</span>
                        {ext}
                      </span>
                      {isBundleMatch && (
                        <span
                          title={`来自定位的 Bundle (${outputBundleScope?.bundleName ?? ''})`}
                          className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0"
                        />
                      )}
                      <span className="ide-mono text-[10px] text-muted-foreground shrink-0 tabular-nums">
                        {formatBytes(f.sizeBytes)}
                      </span>
                    </button>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuLabel>{f.name}</ContextMenuLabel>
                    <ContextMenuSeparator />
                    {isWwise && (
                      <>
                        <ContextMenuItem
                          disabled={!canDecodeWwise}
                          onSelect={() => decodeAudioFiles([f.relativePath], { label: f.name })}
                        >
                          <AudioLines className="h-3.5 w-3.5 text-violet-400" />
                          <span>一键解码为 WAV</span>
                        </ContextMenuItem>
                        {siblingWwise.length > 1 && (
                          <ContextMenuItem
                            disabled={!canDecodeWwise}
                            onSelect={() =>
                              decodeAudioFiles(siblingWwise, {
                                label: `${parentDir || '当前目录'} (${siblingWwise.length} 个音频)`,
                              })
                            }
                          >
                            <Music className="h-3.5 w-3.5 text-amber-400" />
                            <span>解码同目录全部 Wwise 音频 ({siblingWwise.length})</span>
                          </ContextMenuItem>
                        )}
                        <ContextMenuSeparator />
                      </>
                    )}
                    {isUsm && (
                      <>
                        <ContextMenuItem
                          disabled={!canDecodeUsm}
                          onSelect={() => decodeUsmFiles([f.relativePath], { format: 'mp4', label: f.name })}
                        >
                          <Film className="h-3.5 w-3.5 text-fuchsia-400" />
                          <span>一键转码为 MP4 (→ VideoClip/Decoded)</span>
                        </ContextMenuItem>
                        <ContextMenuItem
                          disabled={!canDecodeUsm}
                          onSelect={() => decodeUsmFiles([f.relativePath], { format: 'webm', label: f.name })}
                        >
                          <Film className="h-3.5 w-3.5 text-violet-400" />
                          <span>一键转码为透明 WebM</span>
                        </ContextMenuItem>
                        <ContextMenuItem
                          disabled={!canDecodeUsm}
                          onSelect={() => decodeUsmFiles([f.relativePath], { format: 'auto', label: f.name })}
                        >
                          <Film className="h-3.5 w-3.5 text-sky-400" />
                          <span>智能转码 (自动识别透明通道)</span>
                        </ContextMenuItem>
                        {siblingUsm.length > 1 && (
                          <ContextMenuItem
                            disabled={!canDecodeUsm}
                            onSelect={() =>
                              decodeUsmFiles(siblingUsm, {
                                format: 'mp4',
                                label: `${parentDir || '当前目录'} (${siblingUsm.length} 个 USM)`,
                              })
                            }
                          >
                            <Film className="h-3.5 w-3.5 text-amber-400" />
                            <span>批量转码同目录全部 USM ({siblingUsm.length}) → MP4</span>
                          </ContextMenuItem>
                        )}
                        <ContextMenuSeparator />
                      </>
                    )}
                    <ContextMenuItem onSelect={() => selectFile(f, true)}>
                      <Maximize2 className="h-3.5 w-3.5" />
                      <span>在中间画布打开预览</span>
                    </ContextMenuItem>
                    {browserDir && (
                      <>
                        <ContextMenuItem onSelect={() => bridge.call('shell.openPath', { path: fullFilePath, select: true })}>
                          <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
                          <span>在资源管理器中定位</span>
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={() => bridge.call('shell.openPath', { path: fullFilePath, select: false })}>
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span>用系统默认程序打开</span>
                        </ContextMenuItem>
                      </>
                    )}
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => copyVal('文件名', f.name)}>
                      <Copy className="h-3.5 w-3.5" />
                      <span>复制文件名</span>
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => copyVal('相对路径', f.relativePath)}>
                      <Copy className="h-3.5 w-3.5" />
                      <span>复制相对路径</span>
                    </ContextMenuItem>
                    {browserDir && (
                      <ContextMenuItem onSelect={() => copyVal('完整路径', fullFilePath)}>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制完整路径</span>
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
