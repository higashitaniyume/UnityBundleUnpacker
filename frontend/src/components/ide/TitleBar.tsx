import * as Menubar from '@radix-ui/react-menubar';
import { Boxes } from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { splitPathLeaf } from '@/lib/utils';
import { useUnpackerStore } from '@/store/useUnpackerStore';

export interface PanelMenuSpec {
  id: string;
  title: string;
}

export type IdeLayoutPreset = 'standard' | 'split-preview';

interface IdeTitleBarProps {
  panels: PanelMenuSpec[];
  onFocusOrOpenPanel: (panelId: string) => void;
  onApplyLayoutPreset: (preset: IdeLayoutPreset) => void;
}

const triggerCls =
  'titlebar-no-drag px-2 h-6 inline-flex items-center text-[12px] text-foreground rounded-xs outline-none select-none cursor-pointer data-[highlighted]:bg-accent data-[state=open]:bg-accent';
const contentCls =
  'z-50 min-w-[220px] rounded-sm border border-border bg-popover p-1 text-popover-foreground shadow-lg text-[12px]';
const itemCls =
  'relative flex cursor-pointer select-none items-center justify-between gap-4 rounded-xs px-2.5 py-1 outline-none data-[highlighted]:bg-primary data-[highlighted]:text-primary-foreground data-[disabled]:opacity-40 data-[disabled]:pointer-events-none';
const sepCls = 'my-1 h-px bg-border';

export function IdeTitleBar({ panels, onFocusOrOpenPanel, onApplyLayoutPreset }: IdeTitleBarProps) {
  const {
    viewMode,
    workspace,
    pendingWorkspaceSave,
    inputPath,
    outputDir,
    scanning,
    unpacking,
    decodingAudio,
    decodingVideo,
    env,
    autoScanOnSelect,
    windowMaximized,
    windowActive,
    setNewWorkspaceDialogOpen,
    openWorkspaceDialog,
    saveActiveWorkspaceNow,
    setAboutDialogOpen,
    pickWorkspaceFolderAndOpen,
    pickWorkspaceManifestAndOpen,
    closeWorkspace,
    clearWorkspaceCache,
    pickFolderAndOpen,
    pickSingleFileAndOpen,
    pickZipAndOpen,
    setOutputDir,
    setBrowserDir,
    runScan,
    runUnpack,
    cancelUnpack,
    refreshEnv,
    patchSettings,
    showWelcome,
    enterWorkbench,
  } = useUnpackerStore();

  const isBusy = scanning || unpacking || decodingAudio || decodingVideo;

  const titleLabel = (() => {
    if (viewMode === 'welcome') return 'Unity Bundle Unpacker';
    const wsPrefix = workspace
      ? `[工作区: ${workspace.manifest.name}] `
      : pendingWorkspaceSave
        ? `[预约保存 → ${pendingWorkspaceSave.manifest.name}] `
        : '[临时会话] ';
    if (inputPath.trim()) {
      const { leaf } = splitPathLeaf(inputPath);
      return `${wsPrefix}${leaf} — Unity Bundle Unpacker`;
    }
    return `${wsPrefix}工作台 — Unity Bundle Unpacker`;
  })();

  async function pickOutput() {
    const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFolder', {
      title: '选择解包输出目录',
      initialDir: outputDir || undefined,
    });
    if (r.selected && r.path) {
      setOutputDir(r.path);
      setBrowserDir(r.path);
    }
  }

  return (
    <header
      className={`titlebar-drag flex h-8 items-center justify-between border-b border-border bg-secondary select-none shrink-0 transition-opacity ${
        windowActive ? 'opacity-100' : 'opacity-80'
      }`}
    >
      {/* Left: App Icon + Native-feeling Radix Menubar */}
      <div className="titlebar-no-drag flex h-full items-center pl-2 gap-1 shrink-0">
        <button
          type="button"
          onClick={viewMode === 'workbench' ? showWelcome : () => enterWorkbench()}
          aria-label="Unity Bundle Unpacker"
          title={viewMode === 'workbench' ? '返回欢迎页' : '进入工作台'}
          className="inline-flex h-6 w-6 items-center justify-center rounded-xs text-[var(--ide-focus)] hover:bg-accent cursor-pointer"
        >
          <Boxes className="h-4 w-4" aria-hidden="true" />
        </button>

        <Menubar.Root className="flex items-center gap-0.5">
          <Menubar.Menu>
            <Menubar.Trigger className={triggerCls}>文件 (File)</Menubar.Trigger>
            <Menubar.Portal>
              <Menubar.Content className={contentCls} align="start" sideOffset={2}>
                <Menubar.Item
                  className={itemCls}
                  onSelect={() => setNewWorkspaceDialogOpen(true)}
                  disabled={isBusy}
                >
                  <span>新建工作区 (选择空目录)...</span>
                  <span className="text-[11px] opacity-60">Ctrl+Shift+N</span>
                </Menubar.Item>
                <Menubar.Item
                  className={itemCls}
                  onSelect={() => pickWorkspaceFolderAndOpen()}
                  disabled={isBusy}
                >
                  <span>打开工作区文件夹...</span>
                </Menubar.Item>
                <Menubar.Item
                  className={itemCls}
                  onSelect={() => pickWorkspaceManifestAndOpen()}
                  disabled={isBusy}
                >
                  <span>打开工作区清单 (ubu.json / udu.json)...</span>
                </Menubar.Item>
                {workspace ? (
                  <>
                    <Menubar.Item
                      className={itemCls}
                      onSelect={() => saveActiveWorkspaceNow()}
                    >
                      <span>保存当前工作区状态 (ubu.json)</span>
                      <span className="text-[11px] opacity-60">Ctrl+S</span>
                    </Menubar.Item>
                    <Menubar.Item
                      className={itemCls}
                      onSelect={() => bridge.call('shell.openPath', { path: workspace.rootDir })}
                    >
                      <span>打开当前工作区根目录</span>
                    </Menubar.Item>
                    <Menubar.Item
                      className={itemCls}
                      onSelect={() => bridge.call('shell.openPath', { path: workspace.logsDir })}
                    >
                      <span>打开工作区日志目录 (logs/)</span>
                    </Menubar.Item>
                    <Menubar.Item
                      className={itemCls}
                      onSelect={() => closeWorkspace()}
                      disabled={isBusy}
                    >
                      <span>关闭当前工作区</span>
                    </Menubar.Item>
                  </>
                ) : (
                  <Menubar.Item
                    className={itemCls}
                    onSelect={() => openWorkspaceDialog('save-session')}
                    disabled={viewMode === 'welcome'}
                  >
                    <span>
                      {pendingWorkspaceSave
                        ? `修改预约保存目标 (${pendingWorkspaceSave.manifest.name})...`
                        : '将当前会话保存到工作区...'}
                    </span>
                    <span className="text-[11px] opacity-60">Ctrl+S</span>
                  </Menubar.Item>
                )}
                <Menubar.Separator className={sepCls} />
                <Menubar.Item
                  className={itemCls}
                  onSelect={() => pickFolderAndOpen({ autoScan: autoScanOnSelect, enterWorkbench: true })}
                  disabled={isBusy}
                >
                  <span>打开源 Bundle 文件夹...</span>
                  <span className="text-[11px] opacity-60">Ctrl+O</span>
                </Menubar.Item>
                <Menubar.Item
                  className={itemCls}
                  onSelect={() => pickSingleFileAndOpen({ autoScan: autoScanOnSelect, enterWorkbench: true })}
                  disabled={isBusy}
                >
                  <span>打开单个 Bundle / 音频 / USM 文件...</span>
                  <span className="text-[11px] opacity-60">Ctrl+Shift+O</span>
                </Menubar.Item>
                <Menubar.Item
                  className={itemCls}
                  onSelect={() => pickZipAndOpen({ autoScan: autoScanOnSelect, enterWorkbench: true })}
                  disabled={isBusy}
                >
                  <span>打开 ZIP 压缩包...</span>
                </Menubar.Item>
                <Menubar.Item className={itemCls} onSelect={pickOutput} disabled={isBusy || Boolean(workspace)}>
                  <span>{workspace ? '输出目录已由工作区管理 (output/)' : '设置输出目录...'}</span>
                </Menubar.Item>
                <Menubar.Separator className={sepCls} />
                {viewMode === 'workbench' ? (
                  <Menubar.Item className={itemCls} onSelect={showWelcome}>
                    <span>返回欢迎页 (Start Page)</span>
                  </Menubar.Item>
                ) : (
                  <Menubar.Item className={itemCls} onSelect={() => enterWorkbench()}>
                    <span>进入工作台</span>
                  </Menubar.Item>
                )}
                <Menubar.Item
                  className={itemCls}
                  disabled={!outputDir.trim()}
                  onSelect={() => bridge.call('shell.openPath', { path: outputDir })}
                >
                  <span>在资源管理器中打开输出目录</span>
                </Menubar.Item>
                <Menubar.Separator className={sepCls} />
                <Menubar.Item className={itemCls} onSelect={() => bridge.call('window.close')}>
                  <span>退出 (Exit)</span>
                  <span className="text-[11px] opacity-60">Alt+F4</span>
                </Menubar.Item>
              </Menubar.Content>
            </Menubar.Portal>
          </Menubar.Menu>

          <Menubar.Menu>
            <Menubar.Trigger className={triggerCls}>操作 (Build)</Menubar.Trigger>
            <Menubar.Portal>
              <Menubar.Content className={contentCls} align="start" sideOffset={2}>
                <Menubar.Item
                  className={itemCls}
                  onSelect={() => {
                    if (viewMode === 'welcome') enterWorkbench('grid');
                    runScan();
                  }}
                  disabled={isBusy || !inputPath.trim()}
                >
                  <span>扫描并建立 CAB 依赖图</span>
                  <span className="text-[11px] opacity-60">F5</span>
                </Menubar.Item>
                <Menubar.Item
                  className={itemCls}
                  onSelect={() => {
                    if (viewMode === 'welcome') enterWorkbench('grid');
                    runUnpack(null);
                  }}
                  disabled={isBusy || !inputPath.trim() || !outputDir.trim() || !env?.readyToUnpack}
                >
                  <span>执行全量解包 + 音频 / 视频转码</span>
                  <span className="text-[11px] opacity-60">F6</span>
                </Menubar.Item>
                <Menubar.Item className={itemCls} onSelect={cancelUnpack} disabled={!(unpacking || decodingAudio || decodingVideo)}>
                  <span>停止当前任务</span>
                </Menubar.Item>
              </Menubar.Content>
            </Menubar.Portal>
          </Menubar.Menu>

          <Menubar.Menu>
            <Menubar.Trigger className={triggerCls}>视图 (View)</Menubar.Trigger>
            <Menubar.Portal>
              <Menubar.Content className={contentCls} align="start" sideOffset={2}>
                {panels.map((p) => (
                  <Menubar.Item
                    key={p.id}
                    className={itemCls}
                    onSelect={() => {
                      if (viewMode === 'welcome') enterWorkbench(p.id);
                      else onFocusOrOpenPanel(p.id);
                    }}
                  >
                    <span>{p.title}</span>
                  </Menubar.Item>
                ))}
                <Menubar.Separator className={sepCls} />
                <Menubar.Item
                  className={itemCls}
                  onSelect={() => {
                    if (viewMode === 'welcome') enterWorkbench();
                    onApplyLayoutPreset('standard');
                  }}
                >
                  <span>布局：默认四区（目录树 / 主画布 / 属性预览 / 日志）</span>
                </Menubar.Item>
                <Menubar.Item
                  className={itemCls}
                  onSelect={() => {
                    if (viewMode === 'welcome') enterWorkbench();
                    onApplyLayoutPreset('split-preview');
                  }}
                >
                  <span>布局：中区双栏（数据表 + 预览画布并行）</span>
                </Menubar.Item>
                <Menubar.Separator className={sepCls} />
                <Menubar.Item className={itemCls} onSelect={() => patchSettings({ theme: 'dark' })}>
                  <span>主题：深色 (Dark)</span>
                </Menubar.Item>
                <Menubar.Item className={itemCls} onSelect={() => patchSettings({ theme: 'light' })}>
                  <span>主题：浅色 (Light)</span>
                </Menubar.Item>
                <Menubar.Item className={itemCls} onSelect={() => patchSettings({ theme: 'auto' })}>
                  <span>主题：跟随系统</span>
                </Menubar.Item>
              </Menubar.Content>
            </Menubar.Portal>
          </Menubar.Menu>

          <Menubar.Menu>
            <Menubar.Trigger className={triggerCls}>工具 (Tools)</Menubar.Trigger>
            <Menubar.Portal>
              <Menubar.Content className={contentCls} align="start" sideOffset={2}>
                <Menubar.Item className={itemCls} onSelect={() => refreshEnv()}>
                  <span>重新检测 Python / vgmstream / FFmpeg</span>
                </Menubar.Item>
                <Menubar.Item
                  className={itemCls}
                  onSelect={() => {
                    if (viewMode === 'welcome') enterWorkbench('runtime');
                    else onFocusOrOpenPanel('runtime');
                  }}
                >
                  <span>打开运行环境配置面板</span>
                </Menubar.Item>
                <Menubar.Separator className={sepCls} />
                {workspace && (
                  <Menubar.Item className={itemCls} onSelect={() => clearWorkspaceCache()} disabled={isBusy}>
                    <span>清理工作区缓存 (cache/)</span>
                  </Menubar.Item>
                )}
                <Menubar.Item className={itemCls} onSelect={() => onApplyLayoutPreset('standard')}>
                  <span>重置默认 Dock 布局</span>
                </Menubar.Item>
                <Menubar.Separator className={sepCls} />
                <Menubar.Item className={itemCls} onSelect={() => setAboutDialogOpen(true)}>
                  <span>关于 UnityBundleUnpacker...</span>
                </Menubar.Item>
              </Menubar.Content>
            </Menubar.Portal>
          </Menubar.Menu>
        </Menubar.Root>
      </div>

      {/* Center: Draggable Window Title Region (handled natively by WebView2 NonClientRegion) */}
      <div className="flex flex-1 min-w-0 h-full items-center justify-center px-4 pointer-events-none">
        <span className="truncate ide-mono text-[11.5px] text-muted-foreground">
          {titleLabel}
        </span>
      </div>

      {/* Right: Window Caption Buttons */}
      <div className="titlebar-no-drag flex h-full items-stretch shrink-0" role="group" aria-label="窗口控制">
        <button
          type="button"
          className="win-caption-btn"
          onClick={() => bridge.call('window.minimize').catch(() => {})}
          aria-label="最小化"
          title="最小化"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>

        <button
          type="button"
          className="win-caption-btn"
          onClick={() => bridge.call('window.toggleMaximize').catch(() => {})}
          aria-label={windowMaximized ? '向下还原' : '最大化'}
          title={windowMaximized ? '向下还原' : '最大化'}
        >
          {windowMaximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path
                d="M2.5 2.5V0.5h7v7h-2M0.5 2.5h7v7h-7z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1"
              />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1" />
            </svg>
          )}
        </button>

        <button
          type="button"
          className="win-caption-btn win-caption-close"
          onClick={() => bridge.call('window.close').catch(() => {})}
          aria-label="关闭"
          title="关闭"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1 1l8 8M9 1l-8 8" stroke="currentColor" strokeWidth="1.1" />
          </svg>
        </button>
      </div>
    </header>
  );
}
