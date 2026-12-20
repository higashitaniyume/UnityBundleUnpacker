import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CheckCircle2,
  Clock,
  Cpu,
  FileArchive,
  FileAudio,
  FileBox,
  FileJson,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  GitBranch,
  KeyRound,
  LayoutGrid,
  Loader2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { RecentInputEntry } from '@/lib/bridge';
import { formatShortTime, splitFileName, splitPathLeaf } from '@/lib/utils';
import { useUnpackerStore } from '@/store/useUnpackerStore';

interface WelcomeViewProps {
  isDraggingOver: boolean;
}

function RecentKindBadge({ kind }: { kind: RecentInputEntry['kind'] }) {
  switch (kind) {
    case 'folder':
      return (
        <span className="inline-flex h-5 w-12 shrink-0 items-center justify-center rounded-xs border border-amber-500/35 bg-amber-500/12 ide-mono text-[10px] font-medium text-amber-500">
          DIR
        </span>
      );
    case 'zip':
      return (
        <span className="inline-flex h-5 w-12 shrink-0 items-center justify-center rounded-xs border border-violet-500/35 bg-violet-500/12 ide-mono text-[10px] font-medium text-violet-400">
          ZIP
        </span>
      );
    case 'audio':
      return (
        <span className="inline-flex h-5 w-12 shrink-0 items-center justify-center rounded-xs border border-emerald-500/35 bg-emerald-500/12 ide-mono text-[10px] font-medium text-emerald-400">
          WWISE
        </span>
      );
    case 'video':
      return (
        <span className="inline-flex h-5 w-12 shrink-0 items-center justify-center rounded-xs border border-fuchsia-500/35 bg-fuchsia-500/12 ide-mono text-[10px] font-medium text-fuchsia-400">
          USM
        </span>
      );
    default:
      return (
        <span className="inline-flex h-5 w-12 shrink-0 items-center justify-center rounded-xs border border-sky-500/35 bg-sky-500/12 ide-mono text-[10px] font-medium text-sky-400">
          BUNDLE
        </span>
      );
  }
}

export function WelcomeView({ isDraggingOver }: WelcomeViewProps) {
  const {
    settings,
    workspace,
    env,
    envLoading,
    scanning,
    unpacking,
    decodingAudio,
    decodingVideo,
    autoScanOnSelect,
    setAutoScanOnSelect,
    setNewWorkspaceDialogOpen,
    openWorkspace,
    pickWorkspaceFolderAndOpen,
    pickWorkspaceManifestAndOpen,
    removeRecentWorkspace,
    pickFolderAndOpen,
    pickSingleFileAndOpen,
    pickZipAndOpen,
    openInputSource,
    removeRecentInput,
    clearRecentInputs,
    enterWorkbench,
    setBrowserDir,
  } = useUnpackerStore();

  const [manualPath, setManualPath] = useState(settings.lastInputPath ?? '');
  const isBusy = scanning || unpacking || decodingAudio || decodingVideo;
  const recents = settings.recentInputs ?? [];
  const recentWorkspaces = settings.recentWorkspaces ?? [];

  async function handleManualSubmit(e: FormEvent) {
    e.preventDefault();
    if (!manualPath.trim() || isBusy) return;
    await openInputSource(manualPath, { autoScan: autoScanOnSelect, enterWorkbench: true });
  }

  return (
    <main className="flex-1 min-h-0 scroller-y bg-background text-foreground">
      <div className="mx-auto flex min-h-full w-full max-w-[980px] flex-col justify-center gap-4 px-7 py-6">
        {/* IDE Start Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <div
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xs border border-primary/50 bg-primary/12 text-primary"
            >
              <Boxes className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-[16px] font-semibold tracking-tight text-foreground leading-snug">
                Unity Bundle Unpacker
              </h1>
              <p className="ide-mono text-[11px] text-muted-foreground truncate">
                UnityFS 批量/单包解包 · 链式 CAB 依赖图 · Wwise 音频与 CRI USM 视频转码 · .NET 10 + UnityPy + vgmstream + FFmpeg
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => enterWorkbench('runtime')}
            className="ide-action-btn inline-flex min-h-[28px] items-center gap-2 rounded-xs border border-border bg-card px-2.5 py-1 text-[11.5px] hover:bg-accent cursor-pointer shrink-0"
          >
            {envLoading ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
                <span className="text-muted-foreground">检测运行环境...</span>
              </>
            ) : env?.readyToUnpack ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                <span className="ide-mono text-foreground">
                  UnityPy {env.unityPyVersion ?? 'OK'} · vgmstream {env.vgmstreamReady ? 'OK' : '缺失'} · FFmpeg {env.ffmpegReady ? 'OK' : '缺失'}
                </span>
              </>
            ) : (
              <>
                <AlertTriangle className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                <span className="text-amber-400 font-medium">配置 Python 运行环境</span>
                <ArrowRight className="h-3 w-3 text-amber-400" aria-hidden="true" />
              </>
            )}
          </button>
        </header>

        {/* Workspace Entry Section (Recommended Engineering Flow) */}
        <section className="rounded-xs border border-primary/35 bg-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary px-4 py-2">
            <div className="flex items-center gap-2 min-w-0">
              <FolderKanban className="h-4 w-4 shrink-0 text-[var(--ide-focus)]" aria-hidden="true" />
              <div className="min-w-0">
                <span className="text-[12.5px] font-semibold text-foreground">项目工作区 (Workspace)</span>
                <span className="ml-2 text-[11px] text-muted-foreground">
                  选择空目录集中存放输出、配置、缓存与历史日志，不污染游戏源目录
                </span>
              </div>
            </div>
            {workspace && (
              <button
                type="button"
                onClick={() => enterWorkbench()}
                className="inline-flex h-6 items-center gap-1 rounded-xs bg-primary/18 px-2 text-[11px] font-medium text-[var(--ide-focus)] hover:bg-primary/28 cursor-pointer shrink-0"
              >
                <span>返回工作区「{workspace.manifest.name}」</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 px-4 py-3">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setNewWorkspaceDialogOpen(true)}
              className="ide-action-btn inline-flex min-h-[30px] items-center gap-2 rounded-xs bg-primary px-3.5 py-1.5 text-[12px] font-medium text-primary-foreground hover:opacity-92 disabled:opacity-40 cursor-pointer"
            >
              <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>新建工作区（选空目录）...</span>
              <kbd className="rounded-xs bg-black/20 px-1 py-0.5 ide-mono text-[10px] text-primary-foreground/90">
                Ctrl+Shift+N
              </kbd>
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => pickWorkspaceFolderAndOpen()}
              className="ide-action-btn inline-flex min-h-[30px] items-center gap-2 rounded-xs border border-border bg-secondary px-3 py-1.5 text-[12px] font-medium text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
              <span>打开工作区文件夹...</span>
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => pickWorkspaceManifestAndOpen()}
              className="ide-action-btn inline-flex min-h-[30px] items-center gap-2 rounded-xs border border-border bg-secondary px-3 py-1.5 text-[12px] font-medium text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer"
            >
              <FileJson className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
              <span>打开 ubu.json / udu.json...</span>
            </button>
          </div>

          {recentWorkspaces.length > 0 && (
            <div className="border-t border-border/60 bg-secondary/35 px-4 py-2">
              <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">
                最近工作区
              </div>
              <div className="flex flex-wrap gap-1.5">
                {recentWorkspaces.slice(0, 5).map((rw) => (
                  <div
                    key={rw.rootDir}
                    className="group inline-flex max-w-full items-center rounded-xs border border-border bg-card text-[11.5px] hover:border-primary/60"
                  >
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => openWorkspace(rw.rootDir)}
                      title={`${rw.rootDir}${rw.lastInputPath ? `\n上次源: ${rw.lastInputPath}` : ''}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-left cursor-pointer min-w-0"
                    >
                      <FolderKanban className="h-3 w-3 shrink-0 text-[var(--ide-focus)]" aria-hidden="true" />
                      <span className="font-medium text-foreground truncate max-w-[160px]">{rw.name}</span>
                      <span className="ide-mono text-[10px] text-muted-foreground shrink-0">
                        {formatShortTime(rw.lastOpenedUtc)}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeRecentWorkspace(rw.rootDir)}
                      aria-label={`移除最近工作区 ${rw.name}`}
                      className="inline-flex h-6 w-5 items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer pr-1"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Quick Drop Zone & Direct Input Launcher */}
        <section className="rounded-xs border border-border bg-card overflow-hidden">
          <div
            className={`relative px-6 py-5 transition-colors ${
              isDraggingOver
                ? 'bg-primary/10'
                : 'bg-card'
            }`}
          >
            <div
              className={`relative flex flex-col items-center justify-center gap-3 rounded-xs border border-dashed px-6 py-5 text-center transition-colors ${
                isDraggingOver
                  ? 'border-primary bg-primary/8'
                  : 'border-border hover:border-primary/60'
              }`}
            >
              {/* Subtle technical corner marks */}
              <span aria-hidden="true" className="pointer-events-none absolute -top-px -left-px h-2.5 w-2.5 border-t-2 border-l-2 border-primary/70" />
              <span aria-hidden="true" className="pointer-events-none absolute -top-px -right-px h-2.5 w-2.5 border-t-2 border-r-2 border-primary/70" />
              <span aria-hidden="true" className="pointer-events-none absolute -bottom-px -left-px h-2.5 w-2.5 border-b-2 border-l-2 border-primary/70" />
              <span aria-hidden="true" className="pointer-events-none absolute -bottom-px -right-px h-2.5 w-2.5 border-b-2 border-r-2 border-primary/70" />

              <div
                aria-hidden="true"
                className="flex h-10 w-10 items-center justify-center rounded-xs border border-border bg-secondary text-primary"
              >
                <Upload className="h-5 w-5" />
              </div>

              <div className="space-y-1 max-w-[780px]">
                <h2 className={`text-[14px] font-semibold ${isDraggingOver ? 'text-[var(--ide-focus)]' : 'text-foreground'}`}>
                  {isDraggingOver
                    ? '松开鼠标，立即载入工作区或目标资源'
                    : '快捷打开：拖入工作区 (ubu.json / 文件夹)、Bundle 目录、单包或 ZIP'}
                </h2>
                <p className="ide-mono text-[11px] text-muted-foreground leading-relaxed">
                  工作区 ubu.json / udu.json · 文件夹递归 · 单个 UnityFS / __data / .bundle · .zip · Wwise .bnk/.pck/.wem · CRI .usm
                </p>
                <p className="text-[11px] text-muted-foreground/85">
                  自动检测并剥离前置混淆文件头，并自动建立跨包链式 CAB 依赖图
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => pickFolderAndOpen({ autoScan: autoScanOnSelect, enterWorkbench: true })}
                  className="ide-action-btn inline-flex min-h-[30px] items-center gap-2 rounded-xs bg-primary px-3.5 py-1.5 text-[12px] font-medium text-primary-foreground hover:opacity-92 disabled:opacity-40 cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>打开文件夹...</span>
                  <kbd className="rounded-xs bg-black/20 px-1 py-0.5 ide-mono text-[10px] text-primary-foreground/90">
                    Ctrl+O
                  </kbd>
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => pickSingleFileAndOpen({ autoScan: autoScanOnSelect, enterWorkbench: true })}
                  className="ide-action-btn inline-flex min-h-[30px] items-center gap-2 rounded-xs border border-border bg-secondary px-3.5 py-1.5 text-[12px] font-medium text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer"
                >
                  <FileBox className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                  <span>打开单个 Bundle / 音频...</span>
                  <kbd className="ide-kbd">Ctrl+Shift+O</kbd>
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => pickZipAndOpen({ autoScan: autoScanOnSelect, enterWorkbench: true })}
                  className="ide-action-btn inline-flex min-h-[30px] items-center gap-2 rounded-xs border border-border bg-secondary px-3 py-1.5 text-[12px] font-medium text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer"
                >
                  <FileArchive className="h-3.5 w-3.5 text-violet-400" aria-hidden="true" />
                  <span>打开 ZIP 压缩包...</span>
                </button>
              </div>
            </div>
          </div>

          {/* Direct path paste bar */}
          <form
            onSubmit={handleManualSubmit}
            className="flex flex-wrap items-center gap-2 border-t border-border bg-secondary/60 px-4 py-2.5"
          >
            <label
              htmlFor="welcome-path-input"
              className="text-[11.5px] font-medium text-muted-foreground shrink-0"
            >
              直接输入路径:
            </label>
            <input
              id="welcome-path-input"
              type="text"
              aria-describedby="welcome-path-hint"
              className="h-7 flex-1 min-w-[220px] rounded-xs border border-border bg-muted px-2.5 ide-mono text-foreground"
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
              placeholder="C:\Games\...\AssetBundles 或单个 __data / .bundle / .zip 路径"
            />
            <button
              type="submit"
              disabled={isBusy || !manualPath.trim()}
              className="ide-action-btn inline-flex min-h-[28px] items-center gap-1.5 rounded-xs border border-border bg-card px-3 text-[12px] font-medium text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer shrink-0"
            >
              <span>载入</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>

            <div className="flex w-full flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-muted-foreground">
              <span id="welcome-path-hint">
                支持直接粘贴资源管理器「复制文件地址」带引号路径，也可将文件夹/单包直接拖到本程序 EXE 图标启动
              </span>
              <label
                htmlFor="welcome-auto-scan"
                className="inline-flex items-center gap-1.5 text-foreground cursor-pointer select-none shrink-0"
              >
                <input
                  id="welcome-auto-scan"
                  type="checkbox"
                  checked={autoScanOnSelect}
                  onChange={(e) => setAutoScanOnSelect(e.target.checked)}
                />
                <span>载入后自动扫描并建立依赖图</span>
              </label>
            </div>
          </form>
        </section>

        {/* Lower Two-Column IDE Start Area: Recent Inputs + Workspace Reference */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[1.25fr_1fr]">
          {/* Recent Workspaces / Files */}
          <section className="flex flex-col rounded-xs border border-border bg-card overflow-hidden">
            <div className="flex items-center justify-between border-b border-border bg-secondary px-3 py-1.5">
              <div className="flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <h2 className="text-[12px] font-semibold text-foreground">最近打开</h2>
                {recents.length > 0 && (
                  <span className="ide-mono text-[10.5px] text-muted-foreground">({recents.length})</span>
                )}
              </div>
              {recents.length > 0 && (
                <button
                  type="button"
                  onClick={clearRecentInputs}
                  className="inline-flex min-h-[24px] items-center gap-1 rounded-xs px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  <span>清空</span>
                </button>
              )}
            </div>

            {recents.length === 0 ? (
              <div className="flex flex-1 flex-col items-start justify-start gap-2.5 px-4 py-4 text-[11.5px] text-muted-foreground">
                <p className="font-medium text-foreground/85">暂无最近打开记录</p>
                <p className="leading-relaxed">
                  打开过的 Bundle 文件夹、单个资源包（如 <code className="ide-mono">__data</code> / <code className="ide-mono">.bundle</code>）、ZIP 压缩包或 Wwise 音频会自动记录在这里，支持下次一键重新扫描。
                </p>
                <p className="text-[11px] text-muted-foreground/85 leading-relaxed">
                  提示：即使在进入 Dock 工作台后，也可以随时将新的文件夹或单个 Bundle 拖进窗口任意区域直接切换源路径。
                </p>
                {settings.lastOutputDir && (
                  <button
                    type="button"
                    onClick={() => {
                      setBrowserDir(settings.lastOutputDir!);
                      enterWorkbench('outputs');
                    }}
                    className="mt-1 inline-flex min-h-[26px] items-center gap-1.5 rounded-xs border border-border bg-secondary px-2.5 text-[11.5px] text-foreground hover:bg-accent cursor-pointer"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                    <span>浏览上次输出目录</span>
                  </button>
                )}
              </div>
            ) : (
              <ul className="divide-y divide-border/50 max-h-[228px] scroller-y">
                {recents.map((item) => {
                  const { leaf, parent } = splitPathLeaf(item.path);
                  const [stem, ext] = item.kind === 'folder' ? [leaf, ''] : splitFileName(leaf);
                  return (
                    <li key={item.path} className="ide-row flex items-center gap-1 pr-1.5 hover:bg-accent/70">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          openInputSource(item.path, {
                            autoScan: autoScanOnSelect,
                            enterWorkbench: true,
                            outputDirOverride: item.outputDir,
                          })
                        }
                        className="flex flex-1 min-w-0 items-center gap-2.5 px-3 py-2 text-left cursor-pointer disabled:opacity-40"
                      >
                        <RecentKindBadge kind={item.kind} />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="filename ide-mono text-[12px] font-medium text-foreground">
                              <span>{stem}</span>
                              {ext}
                            </span>
                            <span className="shrink-0 ide-mono text-[10.5px] text-muted-foreground tabular-nums">
                              {item.bundleCount != null ? `${item.bundleCount} 包 · ` : ''}
                              {formatShortTime(item.lastOpenedUtc)}
                            </span>
                          </div>
                          {parent && (
                            <div className="ide-mono text-[10.5px] text-muted-foreground truncate" title={item.path}>
                              {parent}
                            </div>
                          )}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => removeRecentInput(item.path)}
                        aria-label={`从最近记录中移除 ${leaf}`}
                        className="ide-row-actions inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-xs text-muted-foreground hover:bg-secondary hover:text-foreground cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Technical Capabilities & Direct IDE Panel Shortcuts */}
          <section className="flex flex-col rounded-xs border border-border bg-card overflow-hidden">
            <div className="flex items-center justify-between border-b border-border bg-secondary px-3 py-1.5">
              <div className="flex items-center gap-1.5">
                <LayoutGrid className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <h2 className="text-[12px] font-semibold text-foreground">工作台能力与快捷入口</h2>
              </div>
              <button
                type="button"
                onClick={() => enterWorkbench()}
                className="inline-flex min-h-[24px] items-center gap-1 rounded-xs px-1.5 text-[11px] font-medium text-[var(--ide-focus)] hover:bg-accent cursor-pointer"
              >
                <span>进入空工作台</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 divide-y divide-border/50 text-[11.5px]">
              <div className="flex items-start gap-2.5 px-3.5 py-2.5">
                <GitBranch className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="font-medium text-foreground">链式 CAB 依赖自动解析</div>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    C# 并行解析 <code className="ide-mono">m_Externals</code> 与 <code className="ide-mono">catalog*.json</code>；拖入单个 Bundle 发现外部依赖时，可一键扩展扫描所在目录。
                  </p>
                </div>
              </div>

              <div className="flex items-start justify-between gap-2 px-3.5 py-2.5">
                <div className="flex items-start gap-2.5 min-w-0">
                  <FileAudio className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">Wwise SoundBank / WEM 音频解码</div>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      内置 HIRC 事件名映射与 <code className="ide-mono">vgmstream-cli</code>，支持直接拖入单个 <code className="ide-mono">.bnk/.pck/.wem</code> 或从 Bundle 提取后转码 <code className="ide-mono">.wav</code>。
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <div className="flex items-start gap-2.5 min-w-0">
                  <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">自定义解密插件 &amp; 导出策略</div>
                    <p className="text-[11px] text-muted-foreground">
                      挂载 <code className="ide-mono">python/plugins/*.py</code> 与资产类型过滤
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => enterWorkbench('config')}
                  className="inline-flex min-h-[26px] shrink-0 items-center gap-1 rounded-xs border border-border bg-secondary px-2 text-[11px] text-foreground hover:bg-accent cursor-pointer"
                >
                  <span>配置</span>
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Cpu className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">Python 私有 venv 与依赖检查</div>
                    <p className="text-[11px] text-muted-foreground">
                      隔离安装 UnityPy / Pillow，不污染系统 Python
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => enterWorkbench('runtime')}
                  className="inline-flex min-h-[26px] shrink-0 items-center gap-1 rounded-xs border border-border bg-secondary px-2 text-[11px] text-foreground hover:bg-accent cursor-pointer"
                >
                  <span>环境</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-secondary/50 px-3.5 py-1.5 text-[10.5px] text-muted-foreground">
              <div className="flex items-center gap-2">
                <span><kbd className="ide-kbd">Ctrl+O</kbd> 目录</span>
                <span><kbd className="ide-kbd">Ctrl+Shift+O</kbd> 单文件</span>
                <span><kbd className="ide-kbd">F5</kbd> 扫描</span>
                <span><kbd className="ide-kbd">F6</kbd> 解包</span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
