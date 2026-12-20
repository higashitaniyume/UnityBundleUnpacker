import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  FileJson,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  Info,
  Loader2,
  Save,
} from 'lucide-react';
import { ModalDialog } from '@/components/ui/modal-dialog';
import { bridge, type WorkspaceDirectoryCheck } from '@/lib/bridge';
import { formatShortTime, splitPathLeaf } from '@/lib/utils';
import { useUnpackerStore } from '@/store/useUnpackerStore';

interface NewWorkspaceDialogProps {
  open: boolean;
  onClose: () => void;
}

export function NewWorkspaceDialog({ open, onClose }: NewWorkspaceDialogProps) {
  const {
    workspaceDialogMode,
    pendingOpenSource,
    inputPath,
    outputDir,
    unpacking,
    decodingAudio,
    decodingVideo,
    settings,
    createWorkspace,
    openWorkspace,
    promoteSessionToWorkspace,
    continuePendingSourceAsTemporary,
    pickWorkspaceFolderAndOpen,
    pickWorkspaceManifestAndOpen,
  } = useUnpackerStore();

  const mode = workspaceDialogMode ?? 'create';
  const isSaveSession = mode === 'save-session';
  const isOpenSource = mode === 'open-source';
  const jobActive = unpacking || decodingAudio || decodingVideo;

  const [tab, setTab] = useState<'new' | 'existing'>('new');
  const [dirPath, setDirPath] = useState('');
  const [wsName, setWsName] = useState('');
  const [subfolderName, setSubfolderName] = useState('');
  const [copyExistingOutputs, setCopyExistingOutputs] = useState(true);
  const [deleteSourceAfterCopy, setDeleteSourceAfterCopy] = useState(false);
  const [check, setCheck] = useState<WorkspaceDirectoryCheck | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const recentWorkspaces = settings.recentWorkspaces ?? [];

  useEffect(() => {
    if (!open) {
      setCheck(null);
      setSubmitting(false);
      setTab('new');
      return;
    }

    setTab('new');
    setCopyExistingOutputs(true);
    setDeleteSourceAfterCopy(false);

    const sourceHint = isOpenSource ? pendingOpenSource?.path ?? '' : isSaveSession ? inputPath : '';
    if (sourceHint.trim()) {
      const { leaf } = splitPathLeaf(sourceHint);
      const cleanName = leaf.replace(/\.(zip|bundle|ab|unity3d|bnk|pck|wem|usm)$/i, '') || leaf;
      setWsName(cleanName);
    } else {
      setWsName('');
    }
  }, [open, mode, isOpenSource, isSaveSession, pendingOpenSource, inputPath]);

  async function inspect(rawPath: string) {
    const cleaned = rawPath.trim();
    if (!cleaned || !bridge.isHosted) {
      setCheck(null);
      return;
    }
    try {
      const res = await bridge.call<WorkspaceDirectoryCheck>('workspace.inspectDir', { path: cleaned });
      setCheck(res);
      if (!res.isEmpty && !res.isExistingWorkspace) {
        const preferred = wsName.trim()
          ? `${wsName.trim().replace(/[<>:"/\\|?*]/g, '_')}_ws`
          : res.suggestedSubfolderName;
        setSubfolderName((prev) => prev.trim() || preferred);
      } else {
        setSubfolderName('');
      }
      if (!wsName.trim()) {
        const leaf = res.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
        if (leaf) setWsName(leaf);
      }
    } catch {
      setCheck(null);
    }
  }

  async function pickDir() {
    if (!bridge.isHosted) return;
    const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFolder', {
      title: isSaveSession ? '选择空文件夹以保存当前会话为工作区' : '选择空文件夹（或父目录）作为工作区',
      initialDir: dirPath || undefined,
    });
    if (r.selected && r.path) {
      setDirPath(r.path);
      await inspect(r.path);
    }
  }

  const needsSubfolder = Boolean(check && check.exists && !check.isEmpty && !check.isExistingWorkspace);
  const effectivePath = (() => {
    const base = (check?.path || dirPath).trim().replace(/[\\/]+$/, '');
    if (!base) return '';
    if (needsSubfolder && subfolderName.trim()) return `${base}\\${subfolderName.trim()}`;
    return base;
  })();

  const canSubmitNew =
    Boolean(dirPath.trim()) &&
    !submitting &&
    !check?.isExistingWorkspace &&
    (!needsSubfolder || Boolean(subfolderName.trim()));

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmitNew) return;
    setSubmitting(true);
    try {
      const payload = {
        targetDir: dirPath.trim(),
        name: wsName.trim() || (needsSubfolder ? subfolderName.trim() : undefined),
        subfolderName: needsSubfolder ? subfolderName.trim() : undefined,
      };
      const ok = isSaveSession
        ? await promoteSessionToWorkspace({
            ...payload,
            copyExistingOutputs,
            deleteSourceAfterCopy,
          })
        : await createWorkspace(payload);
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleOpenExisting(path: string) {
    setSubmitting(true);
    try {
      const ok = await openWorkspace(path);
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  }

  const dialogTitle = isSaveSession
    ? '将当前会话保存到工作区'
    : isOpenSource
      ? '为待解包资源选择工作区'
      : '新建工作区 (New Workspace)';

  const dialogSubtitle = isSaveSession
    ? '把当前配置、日志与解包输出正式固化到独立工作区（ubu.json），后续可随时继续'
    : isOpenSource
      ? '推荐先指定一个空目录作为工作区，避免在源目录旁生成临时输出文件夹'
      : '所有解包输出、状态配置、缓存与任务日志均独立保存在所选工作区目录内，不污染源目录';

  return (
    <ModalDialog open={open} onClose={onClose} title={dialogTitle} subtitle={dialogSubtitle} widthClass="w-[570px]">
      <div className="min-w-0 space-y-3.5 text-[12px]">
        {/* Pending Source Banner for Option B */}
        {isOpenSource && pendingOpenSource && (
          <div className="flex items-start gap-2 rounded-xs border border-primary/35 bg-primary/8 px-3 py-2">
            <FolderKanban className="h-4 w-4 shrink-0 text-[var(--ide-focus)] mt-0.5" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-medium text-muted-foreground">待载入目标源</div>
              <div className="ide-mono text-[11.5px] text-foreground break-all">{pendingOpenSource.path}</div>
            </div>
          </div>
        )}

        {/* Active-Job Deferred Promotion Notice */}
        {isSaveSession && jobActive && (
          <div className="flex items-start gap-2 rounded-xs border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-[11.5px]">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-sky-400 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 flex-1 text-foreground/90 leading-relaxed">
              <span className="font-semibold text-sky-400">当前有任务正在运行：</span>
              确认后会立即初始化工作区结构，并在任务完成或停止后自动将全部已解包输出与实时日志安全迁入该工作区，不会中断当前进度。
            </div>
          </div>
        )}

        {/* Tab Switcher in Open-Source Mode (New Workspace vs Existing Workspace) */}
        {isOpenSource && (
          <div className="flex gap-1 rounded-xs border border-border bg-secondary p-0.5">
            <button
              type="button"
              onClick={() => setTab('new')}
              className={`flex-1 h-6.5 rounded-xs text-[11.5px] font-medium cursor-pointer ${
                tab === 'new' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              新建空白工作区（推荐）
            </button>
            <button
              type="button"
              onClick={() => setTab('existing')}
              className={`flex-1 h-6.5 rounded-xs text-[11.5px] font-medium cursor-pointer ${
                tab === 'existing' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              使用已有工作区{recentWorkspaces.length > 0 ? ` (${recentWorkspaces.length})` : ''}
            </button>
          </div>
        )}

        {tab === 'existing' && isOpenSource ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => pickWorkspaceFolderAndOpen()}
                className="inline-flex h-7.5 items-center gap-1.5 rounded-xs border border-border bg-secondary px-3 text-[11.5px] text-foreground hover:bg-accent cursor-pointer"
              >
                <FolderOpen className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                <span>浏览工作区文件夹...</span>
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => pickWorkspaceManifestAndOpen()}
                className="inline-flex h-7.5 items-center gap-1.5 rounded-xs border border-border bg-secondary px-3 text-[11.5px] text-foreground hover:bg-accent cursor-pointer"
              >
                <FileJson className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                <span>打开 ubu.json / udu.json...</span>
              </button>
            </div>

            {recentWorkspaces.length > 0 ? (
              <div className="rounded-xs border border-border overflow-hidden">
                <div className="flex items-center gap-1.5 border-b border-border bg-secondary px-2.5 py-1 text-[10.5px] font-semibold text-muted-foreground">
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  <span>最近工作区（点击直接绑定当前源并打开）</span>
                </div>
                <ul className="divide-y divide-border/50 max-h-48 scroller-y">
                  {recentWorkspaces.map((rw) => (
                    <li key={rw.rootDir}>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleOpenExisting(rw.rootDir)}
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent cursor-pointer"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-foreground truncate">{rw.name}</div>
                          <div className="ide-mono text-[10.5px] text-muted-foreground truncate">{rw.rootDir}</div>
                        </div>
                        <span className="ide-mono text-[10.5px] text-muted-foreground shrink-0">
                          {formatShortTime(rw.lastOpenedUtc)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="rounded-xs border border-border bg-secondary/35 p-4 text-center text-[11.5px] text-muted-foreground">
                暂无最近工作区记录，可点击上方按钮选择已有工作区，或切回「新建空白工作区」。
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-border">
              <button
                type="button"
                disabled={submitting}
                onClick={() => continuePendingSourceAsTemporary()}
                className="inline-flex h-7 items-center gap-1 rounded-xs px-2 text-[11.5px] text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
              >
                <span>暂不创建，以临时会话打开</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-7 items-center rounded-xs border border-border bg-secondary px-3 text-[11.5px] text-foreground hover:bg-accent cursor-pointer"
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3.5">
            {/* Folder Picker */}
            <div className="space-y-1.5">
              <label htmlFor="ws-dir-input" className="block text-[11.5px] font-medium text-foreground">
                目标目录（推荐选择空文件夹）
              </label>
              <div className="flex gap-1.5">
                <input
                  id="ws-dir-input"
                  type="text"
                  autoFocus
                  value={dirPath}
                  onChange={(e) => {
                    setDirPath(e.target.value);
                    setCheck(null);
                  }}
                  onBlur={() => inspect(dirPath)}
                  placeholder="例如 D:\UnpackWork\MyGame..."
                  className="h-7.5 flex-1 min-w-0 rounded-xs border border-border bg-muted px-2.5 ide-mono text-[11.5px] text-foreground focus:outline-none focus:border-primary"
                />
                <button
                  type="button"
                  onClick={pickDir}
                  className="inline-flex h-7.5 items-center gap-1.5 rounded-xs border border-border bg-secondary px-3 text-[11.5px] text-foreground hover:bg-accent cursor-pointer shrink-0"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                  <span>浏览...</span>
                </button>
              </div>
            </div>

            {/* Live Directory Inspection Feedback */}
            {check && check.isExistingWorkspace && (
              <div className="flex items-start justify-between gap-3 rounded-xs border border-sky-500/40 bg-sky-500/10 p-2.5 text-[11.5px]">
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <Info className="h-4 w-4 shrink-0 text-sky-400 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-foreground">该目录已经是一个工作区</div>
                    <div className="text-[11px] text-muted-foreground ide-mono break-all">
                      已检测到清单：{check.existingManifestPath}
                    </div>
                  </div>
                </div>
                {!isSaveSession && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleOpenExisting(check.existingManifestPath ?? check.path)}
                    className="inline-flex h-6.5 shrink-0 items-center rounded-xs bg-primary px-2.5 text-[11px] font-medium text-primary-foreground hover:opacity-90 cursor-pointer"
                  >
                    直接打开
                  </button>
                )}
              </div>
            )}

            {check && !check.isExistingWorkspace && check.isEmpty && (
              <div className="flex items-center gap-2 rounded-xs border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-2 text-[11.5px] text-emerald-400">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {check.exists ? '所选为空文件夹，可直接初始化工作区结构。' : '目录尚不存在，将自动创建为全新空工作区。'}
                </span>
              </div>
            )}

            {needsSubfolder && (
              <div className="space-y-2 rounded-xs border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11.5px]">
                <div className="flex items-start gap-2 text-amber-400">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0 flex-1 font-medium">
                    所选目录非空（已有 {check?.entryCount ?? 0} 个项目），将在其下新建独立干净子目录作为工作区：
                  </div>
                </div>
                <div className="space-y-1">
                  <label htmlFor="ws-sub-input" className="block text-[11px] text-muted-foreground">
                    新建子目录名称
                  </label>
                  <input
                    id="ws-sub-input"
                    type="text"
                    value={subfolderName}
                    onChange={(e) => setSubfolderName(e.target.value)}
                    placeholder="Workspace_..."
                    className="h-7 w-full rounded-xs border border-border bg-muted px-2 ide-mono text-[11.5px] text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
              </div>
            )}

            {/* Workspace Display Name */}
            <div className="space-y-1">
              <label htmlFor="ws-name-input" className="block text-[11.5px] font-medium text-foreground">
                工作区名称（可选）
              </label>
              <input
                id="ws-name-input"
                type="text"
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
                placeholder="留空则默认使用文件夹名称"
                className="h-7.5 w-full rounded-xs border border-border bg-muted px-2.5 text-[12px] text-foreground focus:outline-none focus:border-primary"
              />
            </div>

            {/* Migration Checkboxes when Saving Temporary Session */}
            {isSaveSession && (
              <div className="space-y-2 rounded-xs border border-border bg-secondary/35 px-3 py-2.5 text-[11.5px]">
                <label className="flex items-start gap-2 cursor-pointer select-none min-w-0">
                  <input
                    type="checkbox"
                    className="mt-0.5 shrink-0"
                    checked={copyExistingOutputs}
                    onChange={(e) => setCopyExistingOutputs(e.target.checked)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-foreground">迁入当前临时输出目录中的所有已解包文件</div>
                    {outputDir ? (
                      <div
                        className="mt-0.5 ide-mono text-[10.5px] text-muted-foreground break-all leading-snug"
                        title={outputDir}
                      >
                        {outputDir}
                      </div>
                    ) : null}
                  </div>
                </label>
                <label className="flex items-start gap-2 cursor-pointer select-none text-muted-foreground min-w-0">
                  <input
                    type="checkbox"
                    className="mt-0.5 shrink-0"
                    checked={deleteSourceAfterCopy}
                    disabled={!copyExistingOutputs}
                    onChange={(e) => setDeleteSourceAfterCopy(e.target.checked)}
                  />
                  <span className="min-w-0 flex-1">迁入完成后自动删除原临时输出目录</span>
                </label>
              </div>
            )}

            {/* Structure Preview */}
            {effectivePath && !check?.isExistingWorkspace && (
              <div className="rounded-xs border border-border bg-secondary/40 p-2.5 space-y-1 ide-mono text-[10.5px] text-muted-foreground break-words">
                <div className="font-sans text-[11px] font-medium text-foreground">将初始化以下工作区结构：</div>
                <div className="text-foreground truncate" title={effectivePath}>
                  {effectivePath}\
                </div>
                <div className="pl-3">├── ubu.json （工作区清单、源路径与配置状态）</div>
                <div className="pl-3">├── output\ （所有解包产物与 WAV / MP4 / WebM 输出）</div>
                <div className="pl-3">├── logs\ （每次扫描/解包/转码自动归档日志）</div>
                <div className="pl-3">└── cache\ （临时暂存与缓存，支持一键清理）</div>
              </div>
            )}

            {/* Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
              <div>
                {isOpenSource && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => continuePendingSourceAsTemporary()}
                    className="inline-flex h-7 items-center gap-1 rounded-xs px-2 text-[11.5px] text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
                  >
                    <span>暂不创建，以临时会话打开</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex h-7 items-center rounded-xs border border-border bg-secondary px-3 text-[11.5px] text-foreground hover:bg-accent cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!canSubmitNew}
                  className="inline-flex h-7 items-center gap-1.5 rounded-xs bg-primary px-3.5 text-[11.5px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer"
                >
                  {isSaveSession ? (
                    <>
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{submitting ? '正在保存...' : jobActive ? '预约保存到工作区' : '保存到工作区'}</span>
                    </>
                  ) : (
                    <>
                      <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{submitting ? '正在创建...' : isOpenSource ? '创建工作区并载入' : '创建并进入工作区'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </ModalDialog>
  );
}
