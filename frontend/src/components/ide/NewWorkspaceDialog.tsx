import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, FolderOpen, FolderPlus, Info } from 'lucide-react';
import { ModalDialog } from '@/components/ui/modal-dialog';
import { bridge, type WorkspaceDirectoryCheck } from '@/lib/bridge';
import { useUnpackerStore } from '@/store/useUnpackerStore';

interface NewWorkspaceDialogProps {
  open: boolean;
  onClose: () => void;
}

export function NewWorkspaceDialog({ open, onClose }: NewWorkspaceDialogProps) {
  const { createWorkspace, openWorkspace } = useUnpackerStore();

  const [dirPath, setDirPath] = useState('');
  const [wsName, setWsName] = useState('');
  const [subfolderName, setSubfolderName] = useState('');
  const [check, setCheck] = useState<WorkspaceDirectoryCheck | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      setCheck(null);
      setSubmitting(false);
    }
  }, [open]);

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
        setSubfolderName((prev) => prev.trim() || res.suggestedSubfolderName);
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
      title: '选择空文件夹（或父目录）作为工作区',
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

  const canCreate =
    Boolean(dirPath.trim()) &&
    !submitting &&
    !check?.isExistingWorkspace &&
    (!needsSubfolder || Boolean(subfolderName.trim()));

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canCreate) return;
    setSubmitting(true);
    try {
      const ok = await createWorkspace({
        targetDir: dirPath.trim(),
        name: wsName.trim() || (needsSubfolder ? subfolderName.trim() : undefined),
        subfolderName: needsSubfolder ? subfolderName.trim() : undefined,
      });
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleOpenExisting() {
    if (!check?.existingManifestPath && !check?.path) return;
    setSubmitting(true);
    try {
      const ok = await openWorkspace(check.existingManifestPath ?? check.path);
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="新建工作区 (New Workspace)"
      subtitle="所有解包输出、状态配置、缓存与任务日志均独立保存在所选工作区目录内，不污染源目录"
      widthClass="w-[540px]"
    >
      <form onSubmit={handleSubmit} className="space-y-3.5 text-[12px]">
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
            <div className="flex items-start gap-2 min-w-0">
              <Info className="h-4 w-4 shrink-0 text-sky-400 mt-0.5" aria-hidden="true" />
              <div>
                <div className="font-medium text-foreground">该目录已经是一个工作区</div>
                <div className="text-[11px] text-muted-foreground ide-mono break-all">
                  已检测到清单：{check.existingManifestPath}
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={handleOpenExisting}
              className="inline-flex h-6.5 shrink-0 items-center rounded-xs bg-primary px-2.5 text-[11px] font-medium text-primary-foreground hover:opacity-90 cursor-pointer"
            >
              直接打开
            </button>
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
              <div>
                <div className="font-medium">
                  所选目录非空（已有 {check?.entryCount ?? 0} 个项目），为防止文件混淆，将在其下新建独立子目录作为工作区：
                </div>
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

        {/* Layout Preview */}
        {effectivePath && !check?.isExistingWorkspace && (
          <div className="rounded-xs border border-border bg-secondary/40 p-2.5 space-y-1 ide-mono text-[10.5px] text-muted-foreground">
            <div className="font-sans text-[11px] font-medium text-foreground">将初始化以下工作区结构：</div>
            <div className="text-foreground truncate" title={effectivePath}>
              {effectivePath}\
            </div>
            <div className="pl-3">├── ubu.json （工作区清单、源路径与配置状态）</div>
            <div className="pl-3">├── output\ （所有解包产物与 WAV 输出）</div>
            <div className="pl-3">├── logs\ （每次扫描/解包/转码自动归档日志）</div>
            <div className="pl-3">└── cache\ （临时暂存与缓存，支持一键清理）</div>
          </div>
        )}

        {/* Actions */}
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7 items-center rounded-xs border border-border bg-secondary px-3 text-[11.5px] text-foreground hover:bg-accent cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={!canCreate}
            className="inline-flex h-7 items-center gap-1.5 rounded-xs bg-primary px-3.5 text-[11.5px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 cursor-pointer"
          >
            <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{submitting ? '正在创建...' : '创建并进入工作区'}</span>
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
