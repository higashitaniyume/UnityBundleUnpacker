import { useMemo, useRef, useState } from 'react';
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  ArrowUpDown,
  ArrowUpRight,
  CheckCircle2,
  CheckSquare,
  Copy,
  Filter,
  Folder,
  FolderOpen,
  FolderSearch,
  Play,
  Square,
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
import { bridge, type BundleFileEntry } from '@/lib/bridge';
import {
  ALL_EXPORT_TYPE_KEYS,
  buildBundleOutputLookup,
  findBundleOutputRecord,
  findExcludedObjectTypes,
  formatExportFilterSummary,
  isPartialExportFilter,
} from '@/lib/bundleOutputs';
import { folderContainsPath } from '@/lib/fileTree';
import { formatBytes } from '@/lib/utils';
import { useUnpackerStore } from '@/store/useUnpackerStore';

export function BundleGridPanel() {
  const {
    scanResult,
    inputMeta,
    bundleOutputs,
    settings,
    selectedBundleFolder,
    selectedBundleId,
    checkedBundleIds,
    scanning,
    unpacking,
    decodingAudio,
    decodingVideo,
    env,
    outputDir,
    selectBundleFolder,
    selectBundle,
    toggleCheckedBundle,
    setCheckedBundles,
    openInputSource,
    runUnpack,
    jumpToBundleOutputs,
  } = useUnpackerStore();

  const isBusy = scanning || unpacking || decodingAudio || decodingVideo;
  const partialFilter = isPartialExportFilter(settings.exportTypes);
  const filterSummary = formatExportFilterSummary(settings.exportTypes);

  function copyVal(label: string, val: string) {
    navigator.clipboard?.writeText(val).then(() => toast.success(`已复制${label}`));
  }

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'unpacked' | 'pending'>('all');
  const [sorting, setSorting] = useState<SortingState>([{ id: 'fileSize', desc: true }]);

  const checkedSet = useMemo(() => new Set(checkedBundleIds), [checkedBundleIds]);
  const outputLookup = useMemo(() => buildBundleOutputLookup(bundleOutputs), [bundleOutputs]);

  const unpackedCountTotal = useMemo(() => {
    let count = 0;
    for (const b of scanResult?.bundles ?? []) {
      const rec = findBundleOutputRecord(b, outputLookup);
      if (rec && rec.exportedCount > 0) count++;
    }
    return count;
  }, [scanResult, outputLookup]);

  const data = useMemo(() => {
    const list = scanResult?.bundles ?? [];
    const q = query.trim().toLowerCase();
    return list.filter((b) => {
      if (selectedBundleFolder && !folderContainsPath(selectedBundleFolder, b.relativePath)) {
        return false;
      }
      if (statusFilter !== 'all') {
        const rec = findBundleOutputRecord(b, outputLookup);
        const isUnpacked = Boolean(rec && rec.exportedCount > 0);
        if (statusFilter === 'unpacked' && !isUnpacked) return false;
        if (statusFilter === 'pending' && isUnpacked) return false;
      }
      if (!q) return true;
      return (
        b.relativePath.toLowerCase().includes(q) ||
        b.catalogEntries.some((c) => c.primaryKey.toLowerCase().includes(q)) ||
        b.cabNames.some((c) => c.toLowerCase().includes(q))
      );
    });
  }, [scanResult, selectedBundleFolder, statusFilter, outputLookup, query]);

  const allVisibleChecked = data.length > 0 && data.every((b) => checkedSet.has(b.id));

  const columns = useMemo<ColumnDef<BundleFileEntry>[]>(
    () => [
      {
        id: 'select',
        header: () => (
          <input
            type="checkbox"
            aria-label="全选当前列表"
            checked={allVisibleChecked}
            onChange={(e) => {
              if (e.target.checked) {
                const merged = Array.from(new Set([...checkedBundleIds, ...data.map((b) => b.id)]));
                setCheckedBundles(merged);
              } else {
                const vis = new Set(data.map((b) => b.id));
                setCheckedBundles(checkedBundleIds.filter((id) => !vis.has(id)));
              }
            }}
            onClick={(e) => e.stopPropagation()}
          />
        ),
        size: 32,
        enableSorting: false,
        cell: ({ row }) => (
          <input
            type="checkbox"
            aria-label={`选择 ${row.original.fileName}`}
            checked={checkedSet.has(row.original.id)}
            onChange={() => toggleCheckedBundle(row.original.id)}
            onClick={(e) => e.stopPropagation()}
          />
        ),
      },
      {
        accessorKey: 'relativePath',
        header: '相对路径 (Path)',
        size: 250,
        cell: (i) => (
          <span className="ide-mono truncate block" title={i.getValue<string>()}>
            {i.getValue<string>()}
          </span>
        ),
      },
      {
        id: 'unpackStatus',
        accessorFn: (r) => {
          const rec = findBundleOutputRecord(r, outputLookup);
          if (!rec) return -1;
          return rec.exportedCount;
        },
        header: '状态',
        size: 106,
        cell: ({ row }) => {
          const b = row.original;
          const rec = findBundleOutputRecord(b, outputLookup);
          if (rec && rec.exportedCount > 0) {
            const breakdown = Object.entries(rec.exportedCounts ?? {})
              .slice(0, 4)
              .map(([k, v]) => `${k}×${v}`)
              .join(', ');
            return (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void jumpToBundleOutputs(b);
                }}
                title={`已导出 ${rec.exportedCount} 个资源${breakdown ? ` (${breakdown})` : ''} · 点击跳转到输出树对应资源`}
                className="inline-flex h-5 max-w-full items-center gap-1 rounded-xs border border-emerald-500/45 bg-emerald-500/15 px-1.5 ide-mono text-[10.5px] font-medium text-emerald-400 hover:bg-emerald-500/28 hover:text-emerald-300 cursor-pointer"
              >
                <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="tabular-nums truncate">已解包 {rec.exportedCount}</span>
                <ArrowUpRight className="h-2.5 w-2.5 shrink-0 opacity-80" aria-hidden="true" />
              </button>
            );
          }
          if (rec && rec.exportedCount === 0) {
            const excluded = findExcludedObjectTypes(rec.objectTypes ?? {}, rec.exportTypesUsed ?? []);
            const tip =
              excluded.length > 0
                ? `上次按 [${(rec.exportTypesUsed ?? []).join(', ')}] 筛选导出 0 文件；包内包含 ${excluded.slice(0, 4).join('、')}（点击右键可解包全部资源）`
                : '上次处理导出 0 个匹配资产';
            return (
              <span
                title={tip}
                className="inline-flex h-5 items-center rounded-xs border border-amber-500/35 bg-amber-500/10 px-1.5 ide-mono text-[10px] text-amber-400"
              >
                {excluded.length > 0 ? '已过滤' : '无输出'}
              </span>
            );
          }
          return <span className="ide-mono text-muted-foreground/60">-</span>;
        },
      },
      {
        accessorKey: 'fileSize',
        header: '大小',
        size: 80,
        cell: (i) => <span className="ide-mono tabular-nums">{formatBytes(i.getValue<number>())}</span>,
      },
      {
        accessorKey: 'headerOffset',
        header: '混淆头',
        size: 68,
        cell: (i) => {
          const v = i.getValue<number>();
          return v > 0 ? (
            <span className="ide-mono text-amber-400">+{v}B</span>
          ) : (
            <span className="ide-mono text-muted-foreground">0</span>
          );
        },
      },
      {
        accessorKey: 'unityVersion',
        header: 'Unity',
        size: 92,
        cell: (i) => <span className="ide-mono text-muted-foreground">{i.getValue<string | null>() ?? '-'}</span>,
      },
      {
        id: 'cabs',
        accessorFn: (r) => r.cabNames.length,
        header: 'CAB',
        size: 52,
        cell: (i) => <span className="ide-mono tabular-nums text-muted-foreground">{i.getValue<number>()}</span>,
      },
      {
        id: 'deps',
        accessorFn: (r) => r.transitiveDependencyIds.length,
        header: '链式依赖',
        size: 74,
        cell: ({ row }) => {
          const b = row.original;
          if (b.transitiveDependencyIds.length > 0) {
            return <span className="ide-mono text-sky-400">→ {b.transitiveDependencyIds.length}</span>;
          }
          if (b.missingCabRefs.length > 0) {
            return <span className="ide-mono text-red-400">缺 {b.missingCabRefs.length}</span>;
          }
          return <span className="ide-mono text-muted-foreground">-</span>;
        },
      },
      {
        id: 'catalog',
        accessorFn: (r) => r.catalogEntries[0]?.primaryKey ?? r.cabNames[0] ?? '',
        header: 'Addressables Key / 主 CAB',
        size: 220,
        cell: (i) => (
          <span className="ide-mono text-muted-foreground truncate block" title={i.getValue<string>()}>
            {i.getValue<string>() || '-'}
          </span>
        ),
      },
    ],
    [allVisibleChecked, checkedBundleIds, checkedSet, data, outputLookup, jumpToBundleOutputs, setCheckedBundles, toggleCheckedBundle]
  );

  const table = useReactTable({
    data,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const rows = table.getRowModel().rows;
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 24,
    overscan: 24,
  });

  return (
    <div className="flex h-full flex-col bg-card text-foreground">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary px-2 py-1 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <input
            aria-label="表内过滤"
            className="h-6 w-56 rounded-xs border border-border bg-muted px-2 text-[11.5px]"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="表内搜索路径 / CAB / Key..."
          />
          {scanResult && (
            <div className="inline-flex h-6 items-center rounded-xs border border-border bg-card p-0.5 text-[10.5px] shrink-0">
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'unpacked', label: `已解包 (${unpackedCountTotal})` },
                  { id: 'pending', label: '未解包' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatusFilter(opt.id)}
                  className={`h-5 rounded-xs px-1.5 cursor-pointer ${
                    statusFilter === opt.id
                      ? 'bg-primary text-primary-foreground font-medium'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
          {selectedBundleFolder && (
            <span className="inline-flex h-6 items-center gap-1 rounded-xs border border-primary/40 bg-primary/15 px-2 ide-mono text-[11px] text-foreground max-w-[260px]">
              <Folder className="h-3 w-3 shrink-0 text-amber-500" aria-hidden="true" />
              <span className="truncate" title={selectedBundleFolder}>{selectedBundleFolder}</span>
              <button
                type="button"
                onClick={() => selectBundleFolder(null)}
                aria-label="清除目录筛选"
                className="ml-0.5 hover:text-primary cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          )}
          {checkedBundleIds.length > 0 && (
            <button
              type="button"
              disabled={isBusy || !outputDir.trim() || !env?.readyToUnpack}
              onClick={() => runUnpack(checkedBundleIds, { exportTypesOverride: [...ALL_EXPORT_TYPE_KEYS] })}
              className="inline-flex h-6 items-center gap-1 rounded-xs bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer shrink-0"
              title="解包已勾选 Bundle 的全部类型资产"
            >
              <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
              <span>解包所选 ({checkedBundleIds.length})</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 ide-mono text-[11px] text-muted-foreground">
          <span>显示: {rows.length}</span>
          {scanResult && (
            <>
              <span>体积: {formatBytes(scanResult.totalBundleBytes)}</span>
              <span>混淆: {scanResult.obfuscatedBundleCount}</span>
              <span>链式: {scanResult.chainedBundleCount}</span>
              <span>目录表: {scanResult.catalogCount}</span>
            </>
          )}
        </div>
      </div>

      {/* Single-bundle missing CAB dependency hint */}
      {scanResult && inputMeta?.isFile && !scanResult.isZipInput && scanResult.missingExternalCabCount > 0 && inputMeta.parentDir && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11.5px] shrink-0"
        >
          <div className="flex items-center gap-2 text-amber-400 min-w-0">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              当前为单个 Bundle 文件，检测到 {scanResult.missingExternalCabCount} 个外部 CAB 依赖未加载，可能需要同目录的关联包才能完整导出跨包贴图/精灵。
            </span>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => openInputSource(inputMeta.parentDir!, { autoScan: true, enterWorkbench: true })}
            className="inline-flex min-h-[24px] shrink-0 items-center gap-1.5 rounded-xs border border-amber-500/45 bg-card px-2 text-[11px] font-medium text-foreground hover:bg-accent cursor-pointer disabled:opacity-40"
          >
            <FolderSearch className="h-3 w-3 text-amber-400" aria-hidden="true" />
            <span>改为扫描所在目录</span>
          </button>
        </div>
      )}

      <div ref={scrollRef} className="flex-1 scroller">
        <div className="sticky top-0 z-10 flex min-w-[760px] items-center border-b border-border bg-secondary text-[11px] font-semibold text-muted-foreground">
          {table.getHeaderGroups().map((hg) =>
            hg.headers.map((header) => {
              const canSort = header.column.getCanSort();
              const style = {
                width: header.getSize(),
                flex: header.id === 'relativePath' || header.id === 'catalog' ? '1 1 0' : '0 0 auto',
              };
              if (!canSort) {
                return (
                  <div
                    key={header.id}
                    style={style}
                    className="flex items-center justify-center border-r border-border/60 py-1"
                  >
                    {flexRender(header.column.columnDef.header, header.getContext())}
                  </div>
                );
              }
              return (
                <button
                  key={header.id}
                  type="button"
                  onClick={header.column.getToggleSortingHandler()}
                  style={style}
                  className="flex items-center gap-1 border-r border-border/60 px-2 py-1 text-left hover:text-foreground cursor-pointer select-none"
                >
                  {flexRender(header.column.columnDef.header, header.getContext())}
                  <ArrowUpDown className="h-3 w-3 opacity-40" aria-hidden="true" />
                </button>
              );
            })
          )}
        </div>

        {rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-10 text-center text-[12px] text-muted-foreground">
            {scanResult
              ? '当前目录或搜索条件下没有匹配的 Bundle。'
              : '将文件夹、单个 Bundle 或 ZIP 拖入窗口任意位置，或点击工具栏「目录 / 单文件 / ZIP」开始扫描。'}
          </div>
        ) : (
          <div className="min-w-[760px]" style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((vr) => {
              const row = rows[vr.index];
              const b = row.original;
              const selected = b.id === selectedBundleId;
              const isChecked = checkedSet.has(b.id);
              const outRec = findBundleOutputRecord(b, outputLookup);
              const hasOutputs = Boolean(outRec && outRec.exportedCount > 0);
              return (
                <ContextMenu key={row.id}>
                  <ContextMenuTrigger asChild>
                    <div
                      onClick={() => selectBundle(b.id)}
                      onContextMenu={() => selectBundle(b.id)}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: vr.size,
                        transform: `translateY(${vr.start}px)`,
                      }}
                      className={`flex items-center border-b border-border/40 cursor-pointer ${
                        selected ? 'bg-primary/25' : vr.index % 2 === 1 ? 'bg-secondary/25 hover:bg-accent' : 'hover:bg-accent'
                      }`}
                    >
                      {row.getVisibleCells().map((cell) => (
                        <div
                          key={cell.id}
                          style={{
                            width: cell.column.getSize(),
                            flex: cell.column.id === 'relativePath' || cell.column.id === 'catalog' ? '1 1 0' : '0 0 auto',
                          }}
                          className={cell.column.id === 'select' ? 'flex items-center justify-center' : 'px-2 min-w-0'}
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </div>
                      ))}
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
                      <span>{isChecked ? '取消勾选此行' : '勾选加入批量解包'}</span>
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
                    {b.catalogEntries[0]?.primaryKey && (
                      <ContextMenuItem onSelect={() => copyVal('Addressables Key', b.catalogEntries[0].primaryKey)}>
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制 Addressables Key</span>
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
