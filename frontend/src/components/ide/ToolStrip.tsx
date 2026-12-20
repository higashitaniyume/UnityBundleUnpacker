import { ExternalLink, FileArchive, FileBox, FolderKanban, FolderOpen, Home, Loader2, Play, RotateCcw, Save, Search, Square, X } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { bridge } from '@/lib/bridge';
import { useUnpackerStore } from '@/store/useUnpackerStore';

interface ToolStripProps {
  onResetLayout: () => void;
}

const toolBtnCls =
  'inline-flex h-6 items-center gap-1 rounded-xs px-2 text-[12px] text-foreground hover:bg-accent disabled:opacity-40 disabled:pointer-events-none cursor-pointer shrink-0 border border-transparent hover:border-border';

export function ToolStrip({ onResetLayout }: ToolStripProps) {
  const {
    workspace,
    pendingWorkspaceSave,
    inputPath,
    outputDir,
    scanResult,
    scanning,
    unpacking,
    decodingAudio,
    env,
    autoScanOnSelect,
    openWorkspaceDialog,
    cancelPendingWorkspaceSave,
    setInputPath,
    setOutputDir,
    pickFolderAndOpen,
    pickSingleFileAndOpen,
    pickZipAndOpen,
    runScan,
    runUnpack,
    cancelUnpack,
    showWelcome,
  } = useUnpackerStore();

  const isBusy = scanning || unpacking || decodingAudio;
  const isAudioOnlyInput =
    (scanResult !== null && scanResult.totalBundles === 0 && scanResult.looseAudioCount > 0) ||
    /\.(bnk|pck|wem)$/i.test(inputPath.trim());
  const canRunUnpack = isAudioOnlyInput ? Boolean(env?.vgmstreamReady) : Boolean(env?.readyToUnpack);

  async function pickFolder() {
    await pickFolderAndOpen({ autoScan: autoScanOnSelect, enterWorkbench: true });
  }

  async function pickSingleFile() {
    await pickSingleFileAndOpen({ autoScan: autoScanOnSelect, enterWorkbench: true });
  }

  async function pickZip() {
    await pickZipAndOpen({ autoScan: autoScanOnSelect, enterWorkbench: true });
  }

  async function pickOutput() {
    const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFolder', {
      title: '选择输出目录',
      initialDir: outputDir || undefined,
    });
    if (r.selected && r.path) setOutputDir(r.path);
  }

  return (
    <div className="ide-toolstrip-container flex h-8.5 items-center gap-1 border-b border-border bg-card px-2 shrink-0 overflow-hidden">
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className={toolBtnCls} onClick={showWelcome} aria-label="返回欢迎页">
            <Home className="h-3.5 w-3.5 text-muted-foreground" />
          </button>
        </TooltipTrigger>
        <TooltipContent>返回欢迎界面</TooltipContent>
      </Tooltip>

      {workspace ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => bridge.call('shell.openPath', { path: workspace.rootDir })}
              className="inline-flex h-6 max-w-[140px] items-center gap-1 rounded-xs border border-primary/40 bg-primary/15 px-2 text-[11px] font-medium text-[var(--ide-focus)] hover:bg-primary/25 cursor-pointer shrink-0"
            >
              <FolderKanban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{workspace.manifest.name}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent>工作区根目录：{workspace.rootDir}（点击在资源管理器中打开）</TooltipContent>
        </Tooltip>
      ) : pendingWorkspaceSave ? (
        <div className="inline-flex h-6 max-w-[190px] items-center gap-1 rounded-xs border border-sky-500/45 bg-sky-500/15 pl-2 pr-1 text-[11px] font-medium text-sky-400 shrink-0">
          <Loader2 className="h-3 w-3 animate-spin shrink-0" aria-hidden="true" />
          <span className="truncate" title={`任务结束后自动保存到：${pendingWorkspaceSave.rootDir}`}>
            待保存 → {pendingWorkspaceSave.manifest.name}
          </span>
          <button
            type="button"
            onClick={() => cancelPendingWorkspaceSave()}
            title="取消预约保存"
            aria-label="取消预约保存"
            className="inline-flex h-4 w-4 items-center justify-center rounded-xs hover:bg-sky-500/25 cursor-pointer shrink-0"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => openWorkspaceDialog('save-session')}
              className="inline-flex h-6 items-center gap-1 rounded-xs border border-amber-500/45 bg-amber-500/12 px-2 text-[11px] font-medium text-amber-400 hover:bg-amber-500/20 cursor-pointer shrink-0"
            >
              <Save className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>保存到工作区</span>
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {unpacking || decodingAudio
              ? '当前为临时会话：现在即可预约保存到工作区，任务结束后自动迁入全部输出与日志 (Ctrl+S)'
              : '当前为临时会话：一键将配置、日志与已解包输出保存到独立工作区 (Ctrl+S)'}
          </TooltipContent>
        </Tooltip>
      )}

      <div className="h-4 w-px bg-border mx-0.5 shrink-0" />

      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className={toolBtnCls} onClick={pickFolder} disabled={isBusy} aria-label="打开目录">
            <FolderOpen className="h-3.5 w-3.5 text-amber-500" />
            <span className="ide-tool-label-hideable">目录</span>
          </button>
        </TooltipTrigger>
        <TooltipContent>打开包含 Unity Bundle 的文件夹 (Ctrl+O)</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className={toolBtnCls} onClick={pickSingleFile} disabled={isBusy} aria-label="打开单文件">
            <FileBox className="h-3.5 w-3.5 text-sky-400" />
            <span className="ide-tool-label-hideable">单文件</span>
          </button>
        </TooltipTrigger>
        <TooltipContent>打开单个 Bundle (__data / .bundle / .ab) 或 Wwise 音频 (Ctrl+Shift+O)</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className={toolBtnCls} onClick={pickZip} disabled={isBusy} aria-label="打开 ZIP">
            <FileArchive className="h-3.5 w-3.5 text-violet-400" />
            <span className="ide-tool-label-hideable">ZIP</span>
          </button>
        </TooltipTrigger>
        <TooltipContent>打开包含 Unity Bundle 的 ZIP 压缩包</TooltipContent>
      </Tooltip>

      <div className="h-4 w-px bg-border mx-0.5 shrink-0" />

      <div className="flex flex-1 min-w-0 items-center gap-1.5">
        <span className="text-[11px] text-muted-foreground shrink-0">源:</span>
        <input
          aria-label="源路径"
          className="h-6 flex-1 min-w-[110px] rounded-xs border border-border bg-muted px-2 ide-mono text-foreground focus:outline-none focus:border-primary"
          value={inputPath}
          onChange={(e) => setInputPath(e.target.value)}
          placeholder="拖入文件夹、单个 Bundle 或 ZIP 路径..."
        />
        <span className="text-[11px] text-muted-foreground shrink-0">输出:</span>
        <input
          aria-label="输出目录"
          className="ide-tool-out-field h-6 w-[30%] min-w-[110px] rounded-xs border border-border bg-muted px-2 ide-mono text-foreground focus:outline-none focus:border-primary disabled:opacity-75"
          value={outputDir}
          readOnly={Boolean(workspace)}
          title={workspace ? `当前已绑定工作区输出目录：${outputDir}` : outputDir}
          onChange={(e) => {
            if (!workspace) setOutputDir(e.target.value);
          }}
          placeholder="输出路径..."
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className={toolBtnCls}
              onClick={pickOutput}
              disabled={isBusy || Boolean(workspace)}
              aria-label="浏览输出目录"
            >
              <FolderOpen className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
          </TooltipTrigger>
          <TooltipContent>{workspace ? '输出目录已由当前工作区管理 (output/)' : '浏览输出目录'}</TooltipContent>
        </Tooltip>
      </div>

      <div className="h-4 w-px bg-border mx-0.5 shrink-0" />

      <button type="button" className={toolBtnCls} onClick={runScan} disabled={isBusy || !inputPath.trim()}>
        <Search className="h-3.5 w-3.5 text-sky-400" />
        <span>扫描</span>
      </button>

      {!(unpacking || decodingAudio) ? (
        <button
          type="button"
          className="inline-flex h-6 items-center gap-1 rounded-xs bg-primary px-2.5 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 disabled:pointer-events-none cursor-pointer shrink-0"
          onClick={() => runUnpack(null)}
          disabled={isBusy || !inputPath.trim() || !outputDir.trim() || !canRunUnpack}
        >
          <Play className="h-3 w-3 fill-current" />
          <span>{isAudioOnlyInput ? '转码' : '解包'}</span>
        </button>
      ) : (
        <button
          type="button"
          className="inline-flex h-6 items-center gap-1 rounded-xs bg-destructive px-2.5 text-[12px] font-medium text-destructive-foreground hover:opacity-90 cursor-pointer shrink-0"
          onClick={cancelUnpack}
        >
          <Square className="h-3 w-3 fill-current" />
          <span>停止</span>
        </button>
      )}

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={toolBtnCls}
            disabled={!outputDir.trim()}
            onClick={() => bridge.call('shell.openPath', { path: outputDir })}
            aria-label="打开输出目录"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent>在资源管理器中打开输出目录</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className={toolBtnCls} onClick={onResetLayout} aria-label="重置窗口布局">
            <RotateCcw className="h-3.5 w-3.5 text-muted-foreground" />
          </button>
        </TooltipTrigger>
        <TooltipContent>重置 Dock 面板布局</TooltipContent>
      </Tooltip>
    </div>
  );
}
