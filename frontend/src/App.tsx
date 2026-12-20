import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DockviewReact,
  themeLight,
  themeVisualStudio,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewHeaderActionsProps,
  type IDockviewPanelProps,
} from 'dockview-react';
import { Toaster } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AboutDialog } from '@/components/ide/AboutDialog';
import {
  AutoHideEdgeRail,
  AutoHidePeekDrawer,
  type HiddenEdgePanel,
} from '@/components/ide/AutoHideEdgeRail';
import { createDockHeaderActions, type DockSide } from '@/components/ide/DockHeaderActions';
import { DropOverlay } from '@/components/ide/DropOverlay';
import { NewWorkspaceDialog } from '@/components/ide/NewWorkspaceDialog';
import { IdeTitleBar, type IdeLayoutPreset, type PanelMenuSpec } from '@/components/ide/TitleBar';
import { StatusBar } from '@/components/ide/StatusBar';
import { ToolStrip } from '@/components/ide/ToolStrip';
import { WelcomeView } from '@/components/ide/WelcomeView';
import { WindowResizeHandles } from '@/components/ide/WindowResizeHandles';
import { bridge } from '@/lib/bridge';
import { AssetViewportPanel } from '@/panels/AssetViewportPanel';
import { BundleExplorerPanel } from '@/panels/BundleExplorerPanel';
import { BundleGridPanel } from '@/panels/BundleGridPanel';
import { ConsolePanel } from '@/panels/ConsolePanel';
import { InspectorPanel } from '@/panels/InspectorPanel';
import { OutputFilesPanel } from '@/panels/OutputFilesPanel';
import { ProblemsPanel } from '@/panels/ProblemsPanel';
import { ProgressPanel } from '@/panels/ProgressPanel';
import { RuntimeEnvPanel } from '@/panels/RuntimeEnvPanel';
import { UnpackConfigPanel } from '@/panels/UnpackConfigPanel';
import { useUnpackerStore } from '@/store/useUnpackerStore';

const LAYOUT_STORAGE_KEY = 'ubu_dockview_layout_v4';
const AUTOHIDE_STORAGE_KEY = 'ubu_autohide_panels_v1';

interface FullPanelSpec extends PanelMenuSpec {
  shortTitle: string;
  side: DockSide;
  siblings: string[];
}

const FULL_PANEL_SPECS: FullPanelSpec[] = [
  { id: 'explorer', title: '资源树 (Bundles)', shortTitle: '资源树', side: 'left', siblings: ['explorer', 'outputs'] },
  { id: 'outputs', title: '输出树 (Outputs)', shortTitle: '输出树', side: 'left', siblings: ['explorer', 'outputs'] },
  { id: 'grid', title: '数据列表 (Bundles)', shortTitle: '数据列表', side: 'center', siblings: ['grid', 'viewport'] },
  { id: 'viewport', title: '画布渲染 (Viewport)', shortTitle: '画布渲染', side: 'center', siblings: ['grid', 'viewport'] },
  { id: 'inspector', title: '属性与预览 (Inspector)', shortTitle: '属性预览', side: 'right', siblings: ['inspector', 'config', 'runtime'] },
  { id: 'config', title: '解包配置 (Config)', shortTitle: '配置', side: 'right', siblings: ['inspector', 'config', 'runtime'] },
  { id: 'runtime', title: '运行环境 (Runtime)', shortTitle: '环境', side: 'right', siblings: ['inspector', 'config', 'runtime'] },
  { id: 'progress', title: '任务进度 (Progress)', shortTitle: '任务进度', side: 'bottom', siblings: ['progress', 'console', 'problems'] },
  { id: 'console', title: '输出日志 (Output)', shortTitle: '输出日志', side: 'bottom', siblings: ['progress', 'console', 'problems'] },
  { id: 'problems', title: '问题诊断 (Problems)', shortTitle: '问题诊断', side: 'bottom', siblings: ['progress', 'console', 'problems'] },
];

const PANEL_SPECS: PanelMenuSpec[] = FULL_PANEL_SPECS.map(({ id, title }) => ({ id, title }));

const PANEL_COMPONENTS: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  explorer: BundleExplorerPanel,
  outputs: OutputFilesPanel,
  grid: BundleGridPanel,
  viewport: AssetViewportPanel,
  config: UnpackConfigPanel,
  inspector: InspectorPanel,
  runtime: RuntimeEnvPanel,
  progress: ProgressPanel,
  console: ConsolePanel,
  problems: ProblemsPanel,
};

function getPanelSpec(id: string): FullPanelSpec | undefined {
  return FULL_PANEL_SPECS.find((s) => s.id === id);
}

function getDefaultSide(panelId: string): DockSide {
  return getPanelSpec(panelId)?.side ?? 'center';
}

function findGridAnchorPanel(api: DockviewApi, excludeGroupId?: string) {
  for (const preferred of ['grid', 'viewport']) {
    const p = api.getPanel(preferred);
    if (p && p.group.api.location.type === 'grid' && p.group.id !== excludeGroupId) {
      return p;
    }
  }
  return api.panels.find((p) => p.group.api.location.type === 'grid' && p.group.id !== excludeGroupId);
}

function addPanelAtDefaultPosition(api: DockviewApi, panelId: string) {
  const spec = getPanelSpec(panelId);
  if (!spec) return;

  // Prefer docking inside an existing sibling group that is currently in the main grid
  for (const sibId of spec.siblings) {
    if (sibId === panelId) continue;
    const sib = api.getPanel(sibId);
    if (sib && sib.group.api.location.type === 'grid') {
      api.addPanel({
        id: spec.id,
        component: spec.id,
        title: spec.shortTitle,
        position: { referencePanel: sib, direction: 'within' },
      });
      return;
    }
  }

  const anchor = findGridAnchorPanel(api);
  if (!anchor) {
    api.addPanel({ id: spec.id, component: spec.id, title: spec.shortTitle });
    return;
  }

  const direction =
    spec.side === 'left'
      ? 'left'
      : spec.side === 'right'
        ? 'right'
        : spec.side === 'bottom'
          ? 'below'
          : 'within';

  api.addPanel({
    id: spec.id,
    component: spec.id,
    title: spec.shortTitle,
    position: { referencePanel: anchor, direction },
    ...(spec.side === 'left' ? { initialWidth: 265 } : {}),
    ...(spec.side === 'right' ? { initialWidth: 330 } : {}),
    ...(spec.side === 'bottom' ? { initialHeight: 175 } : {}),
  });
}

function dockFloatingGroupBack(api: DockviewApi, group: IDockviewHeaderActionsProps['group']) {
  const firstId = group.activePanel?.id ?? group.panels[0]?.id;
  const spec = firstId ? getPanelSpec(firstId) : undefined;

  if (spec) {
    for (const sibId of spec.siblings) {
      const sib = api.getPanel(sibId);
      if (sib && sib.group.id !== group.id && sib.group.api.location.type === 'grid') {
        group.api.moveTo({ group: sib.group, position: 'center' });
        return;
      }
    }
  }

  const anchor = findGridAnchorPanel(api, group.id);
  if (!anchor) return;
  const pos =
    spec?.side === 'left'
      ? 'left'
      : spec?.side === 'right'
        ? 'right'
        : spec?.side === 'bottom'
          ? 'bottom'
          : 'center';
  group.api.moveTo({ group: anchor.group, position: pos });
}

function applyIdeLayoutPreset(api: DockviewApi, preset: IdeLayoutPreset = 'standard') {
  api.clear();

  // Adapt initial side/bottom panel sizes to current logical viewport (smooth at 100%, 150%, 200% DPI)
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1360;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 860;
  const leftWidth = Math.round(Math.min(265, Math.max(195, vw * 0.21)));
  const rightWidth = Math.round(Math.min(330, Math.max(245, vw * 0.26)));
  const bottomHeight = Math.round(Math.min(175, Math.max(125, vh * 0.22)));

  const gridPanel = api.addPanel({
    id: 'grid',
    component: 'grid',
    title: '数据列表',
  });
  const viewportPanel = api.addPanel({
    id: 'viewport',
    component: 'viewport',
    title: '画布渲染',
    position:
      preset === 'split-preview'
        ? { referencePanel: gridPanel, direction: 'right' }
        : { referencePanel: gridPanel, direction: 'within' },
  });

  const explorerPanel = api.addPanel({
    id: 'explorer',
    component: 'explorer',
    title: '资源树',
    position: { referencePanel: gridPanel, direction: 'left' },
    initialWidth: leftWidth,
  });
  api.addPanel({
    id: 'outputs',
    component: 'outputs',
    title: '输出树',
    position: { referencePanel: explorerPanel, direction: 'within' },
  });

  const rightAnchor = preset === 'split-preview' ? viewportPanel : gridPanel;
  const inspectorPanel = api.addPanel({
    id: 'inspector',
    component: 'inspector',
    title: '属性预览',
    position: { referencePanel: rightAnchor, direction: 'right' },
    initialWidth: rightWidth,
  });
  api.addPanel({
    id: 'config',
    component: 'config',
    title: '配置',
    position: { referencePanel: inspectorPanel, direction: 'within' },
  });
  api.addPanel({
    id: 'runtime',
    component: 'runtime',
    title: '环境',
    position: { referencePanel: inspectorPanel, direction: 'within' },
  });

  const progressPanel = api.addPanel({
    id: 'progress',
    component: 'progress',
    title: '任务进度',
    position: { referencePanel: gridPanel, direction: 'below' },
    initialHeight: bottomHeight,
  });
  const consolePanel = api.addPanel({
    id: 'console',
    component: 'console',
    title: '输出日志',
    position: { referencePanel: progressPanel, direction: 'within' },
  });
  api.addPanel({
    id: 'problems',
    component: 'problems',
    title: '问题诊断',
    position: { referencePanel: progressPanel, direction: 'within' },
  });

  explorerPanel.api.setActive();
  gridPanel.api.setActive();
  if (preset === 'split-preview') viewportPanel.api.setActive();
  inspectorPanel.api.setActive();
  consolePanel.api.setActive();
}

export function App() {
  const {
    viewMode,
    workspace,
    newWorkspaceDialogOpen,
    aboutDialogOpen,
    setNewWorkspaceDialogOpen,
    openWorkspaceDialog,
    closeWorkspaceDialog,
    saveActiveWorkspaceNow,
    setAboutDialogOpen,
    pendingFocusPanels,
    clearPendingFocusPanels,
    enterWorkbench,
    settings,
    bootstrap,
    inputPath,
    outputDir,
    scanning,
    unpacking,
    decodingAudio,
    decodingVideo,
    env,
    autoScanOnSelect,
    pickFolderAndOpen,
    pickSingleFileAndOpen,
    runScan,
    runUnpack,
  } = useUnpackerStore();

  const dockApiRef = useRef<DockviewApi | null>(null);
  const dragDepthRef = useRef(0);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [prefersDark, setPrefersDark] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : true
  );

  // Auto-hidden tool panels docked to Left / Right / Bottom edge strips
  const [autoHiddenPanels, setAutoHiddenPanels] = useState<HiddenEdgePanel[]>(() => {
    try {
      const raw = localStorage.getItem(AUTOHIDE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore
    }
    return [];
  });
  const [peekingPanelId, setPeekingPanelId] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(AUTOHIDE_STORAGE_KEY, JSON.stringify(autoHiddenPanels));
    } catch {
      // ignore
    }
  }, [autoHiddenPanels]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    let title = 'Unity Bundle Unpacker';
    if (viewMode === 'welcome') {
      title = '欢迎 | Unity Bundle Unpacker';
    } else if (inputPath.trim()) {
      const leaf = inputPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? inputPath;
      title = workspace
        ? `[${workspace.manifest.name}] ${leaf} | Unity Bundle Unpacker`
        : `${leaf} | Unity Bundle Unpacker`;
    } else if (workspace) {
      title = `[${workspace.manifest.name}] 工作台 | Unity Bundle Unpacker`;
    } else {
      title = '工作台 | Unity Bundle Unpacker';
    }
    document.title = title;
    if (bridge.isHosted) {
      bridge.call('window.setTitle', { title }).catch(() => {});
    }
  }, [viewMode, inputPath, workspace]);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const effectiveDark = settings.theme === 'dark' || (settings.theme === 'auto' && prefersDark);

  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', settings.theme);

    if (bridge.isHosted) {
      bridge.call('window.setTheme', { isDark: effectiveDark }).catch(() => {});
    }
  }, [settings.theme, effectiveDark]);

  // Global WebView2 HTML5 file/folder drag-and-drop bridge
  useEffect(() => {
    function hasFiles(e: DragEvent): boolean {
      const types = e.dataTransfer?.types;
      return Boolean(types && Array.from(types).includes('Files'));
    }

    function onDragEnter(e: DragEvent) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsDraggingFiles(true);
    }

    function onDragOver(e: DragEvent) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    }

    function onDragLeave(e: DragEvent) {
      if (!hasFiles(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setIsDraggingFiles(false);
    }

    function onDrop(e: DragEvent) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) {
        bridge.postFileDrop(files);
      }
    }

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  // IDE keyboard shortcuts
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && peekingPanelId) {
        setPeekingPanelId(null);
        return;
      }
      const busy = scanning || unpacking || decodingAudio || decodingVideo;
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (viewMode === 'workbench') {
          if (workspace) void saveActiveWorkspaceNow();
          else openWorkspaceDialog('save-session');
        }
        return;
      }
      if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        if (!busy) setNewWorkspaceDialogOpen(true);
        return;
      }
      if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        if (busy) return;
        if (e.shiftKey) {
          pickSingleFileAndOpen({ autoScan: autoScanOnSelect, enterWorkbench: true });
        } else {
          pickFolderAndOpen({ autoScan: autoScanOnSelect, enterWorkbench: true });
        }
        return;
      }
      if (e.key === 'F5') {
        e.preventDefault();
        if (!busy && inputPath.trim()) {
          if (viewMode === 'welcome') enterWorkbench('grid');
          runScan();
        }
        return;
      }
      if (e.key === 'F6') {
        e.preventDefault();
        if (!busy && inputPath.trim() && outputDir.trim() && env?.readyToUnpack) {
          if (viewMode === 'welcome') enterWorkbench('grid');
          runUnpack(null);
        }
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    peekingPanelId,
    scanning,
    unpacking,
    decodingAudio,
    decodingVideo,
    setNewWorkspaceDialogOpen,
    openWorkspaceDialog,
    saveActiveWorkspaceNow,
    workspace,
    inputPath,
    outputDir,
    env?.readyToUnpack,
    autoScanOnSelect,
    viewMode,
    pickFolderAndOpen,
    pickSingleFileAndOpen,
    enterWorkbench,
    runScan,
    runUnpack,
  ]);

  const autoHidePanel = useCallback((panelId: string, side: Exclude<DockSide, 'center'>) => {
    const api = dockApiRef.current;
    if (!api) return;
    const panel = api.getPanel(panelId);
    const spec = getPanelSpec(panelId);
    if (!panel || !spec) return;

    api.removePanel(panel);
    setAutoHiddenPanels((prev) => {
      if (prev.some((x) => x.id === panelId)) return prev;
      return [...prev, { id: panelId, title: spec.shortTitle, side }];
    });
    setPeekingPanelId(null);
  }, []);

  const pinPanelBack = useCallback((panelId: string) => {
    const api = dockApiRef.current;
    setAutoHiddenPanels((prev) => prev.filter((x) => x.id !== panelId));
    setPeekingPanelId((cur) => (cur === panelId ? null : cur));
    if (!api) return;
    const existing = api.getPanel(panelId);
    if (existing) {
      existing.api.setActive();
      return;
    }
    addPanelAtDefaultPosition(api, panelId);
    api.getPanel(panelId)?.api.setActive();
  }, []);

  const focusOrOpenPanel = useCallback(
    (panelId: string) => {
      const api = dockApiRef.current;
      if (!api) return;

      // If panel is currently auto-hidden on an edge rail, pin it back and activate it
      if (autoHiddenPanels.some((x) => x.id === panelId)) {
        pinPanelBack(panelId);
        return;
      }

      const existing = api.getPanel(panelId);
      if (existing) {
        existing.api.setActive();
        return;
      }
      addPanelAtDefaultPosition(api, panelId);
      api.getPanel(panelId)?.api.setActive();
    },
    [autoHiddenPanels, pinPanelBack]
  );

  useEffect(() => {
    if (viewMode === 'workbench' && pendingFocusPanels.length > 0 && dockApiRef.current) {
      for (const id of pendingFocusPanels) {
        focusOrOpenPanel(id);
      }
      clearPendingFocusPanels();
    }
  }, [viewMode, pendingFocusPanels, focusOrOpenPanel, clearPendingFocusPanels]);

  const rightHeaderActions = useMemo(
    () =>
      createDockHeaderActions({
        getDefaultSide,
        autoHidePanel,
        dockFloatingGroupBack,
      }),
    [autoHidePanel]
  );

  const getTabContextMenuItems = useCallback(
    ({ panel, group, api }: { panel: { id: string }; group: IDockviewHeaderActionsProps['group']; api: DockviewApi }) => {
      const side = getDefaultSide(panel.id);
      const isFloating = group.api.location.type === 'floating';
      const items: Array<
        | 'close'
        | 'closeOthers'
        | 'maximize'
        | 'separator'
        | { label: string; action: () => void }
      > = [];

      if (isFloating) {
        items.push({
          label: '停靠回主布局 (Dock)',
          action: () => dockFloatingGroupBack(api, group),
        });
      } else {
        items.push({
          label: '浮动窗口 (Float)',
          action: () => {
            const p = api.getPanel(panel.id);
            if (!p) return;
            const width = side === 'center' ? 760 : side === 'bottom' ? 680 : 380;
            const height = side === 'bottom' ? 280 : 500;
            api.addFloatingGroup(p, {
              x: Math.max(40, Math.round((api.width - width) / 2)),
              y: Math.max(32, Math.round((api.height - height) / 2)),
              width,
              height,
            });
          },
        });
      }

      if (!isFloating && side !== 'center') {
        items.push({
          label: '取消固定 / 收起到边缘 (Auto-Hide)',
          action: () => autoHidePanel(panel.id, side),
        });
      }

      items.push('maximize', 'separator', 'close', 'closeOthers');
      return items;
    },
    [autoHidePanel]
  );

  const dockTheme = useMemo(() => (effectiveDark ? themeVisualStudio : themeLight), [effectiveDark]);

  const handleReady = useCallback((event: DockviewReadyEvent) => {
    const api = event.api;
    dockApiRef.current = api;

    let restored = false;
    try {
      const saved = localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (saved) {
        api.fromJSON(JSON.parse(saved));
        restored = api.panels.length > 0;
      }
    } catch {
      restored = false;
    }

    if (!restored) {
      setAutoHiddenPanels([]);
      setPeekingPanelId(null);
      applyIdeLayoutPreset(api, 'standard');
    }

    const pending = useUnpackerStore.getState().pendingFocusPanels;
    if (pending.length > 0) {
      for (const id of pending) {
        const target = api.getPanel(id);
        if (target) target.api.setActive();
      }
      useUnpackerStore.getState().clearPendingFocusPanels();
    }

    api.onDidLayoutChange(() => {
      try {
        localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(api.toJSON()));
      } catch {
        // ignore quota errors
      }
    });
  }, []);

  const applyPreset = useCallback((preset: IdeLayoutPreset) => {
    const api = dockApiRef.current;
    if (!api) return;
    localStorage.removeItem(LAYOUT_STORAGE_KEY);
    localStorage.removeItem(AUTOHIDE_STORAGE_KEY);
    setAutoHiddenPanels([]);
    setPeekingPanelId(null);
    applyIdeLayoutPreset(api, preset);
  }, []);

  const openPanelFromStatusBar = useCallback(
    (panelId: string) => {
      if (viewMode === 'welcome') enterWorkbench(panelId);
      else focusOrOpenPanel(panelId);
    },
    [viewMode, enterWorkbench, focusOrOpenPanel]
  );

  const leftHidden = useMemo(() => autoHiddenPanels.filter((p) => p.side === 'left'), [autoHiddenPanels]);
  const rightHidden = useMemo(() => autoHiddenPanels.filter((p) => p.side === 'right'), [autoHiddenPanels]);
  const bottomHidden = useMemo(() => autoHiddenPanels.filter((p) => p.side === 'bottom'), [autoHiddenPanels]);
  const peekingPanel = useMemo(
    () => autoHiddenPanels.find((p) => p.id === peekingPanelId) ?? null,
    [autoHiddenPanels, peekingPanelId]
  );

  const renderPeekContent = useCallback((panelId: string) => {
    const Comp = PANEL_COMPONENTS[panelId];
    if (!Comp) return null;
    return <Comp {...({} as IDockviewPanelProps)} />;
  }, []);

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
        <IdeTitleBar
          panels={PANEL_SPECS}
          onFocusOrOpenPanel={focusOrOpenPanel}
          onApplyLayoutPreset={applyPreset}
        />

        {viewMode === 'welcome' ? (
          <WelcomeView isDraggingOver={isDraggingFiles} />
        ) : (
          <>
            <ToolStrip onResetLayout={() => applyPreset('standard')} />

            {/* Dockview Workbench framed by Auto-Hide Edge Rails */}
            <div className="flex flex-1 min-h-0 overflow-hidden">
              <AutoHideEdgeRail
                side="left"
                items={leftHidden}
                peekingId={peekingPanelId}
                onTogglePeek={(id) => setPeekingPanelId((cur) => (cur === id ? null : id))}
                onPinBack={pinPanelBack}
              />

              <div className="flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden">
                <div className="flex-1 min-h-0 relative" onMouseDown={() => peekingPanelId && setPeekingPanelId(null)}>
                  <DockviewReact
                    theme={dockTheme}
                    components={PANEL_COMPONENTS}
                    rightHeaderActionsComponent={rightHeaderActions}
                    getTabContextMenuItems={getTabContextMenuItems}
                    floatingGroupBounds="boundedWithinViewport"
                    floatingGroupDragHandle="titlebar"
                    onReady={handleReady}
                  />
                  <div onMouseDown={(e) => e.stopPropagation()}>
                    <AutoHidePeekDrawer
                      panel={peekingPanel}
                      renderContent={renderPeekContent}
                      onPinBack={pinPanelBack}
                      onClosePeek={() => setPeekingPanelId(null)}
                    />
                  </div>
                </div>

                <AutoHideEdgeRail
                  side="bottom"
                  items={bottomHidden}
                  peekingId={peekingPanelId}
                  onTogglePeek={(id) => setPeekingPanelId((cur) => (cur === id ? null : id))}
                  onPinBack={pinPanelBack}
                />
              </div>

              <AutoHideEdgeRail
                side="right"
                items={rightHidden}
                peekingId={peekingPanelId}
                onTogglePeek={(id) => setPeekingPanelId((cur) => (cur === id ? null : id))}
                onPinBack={pinPanelBack}
              />
            </div>
          </>
        )}

        <StatusBar
          onOpenProgressPanel={() => openPanelFromStatusBar('progress')}
          onOpenRuntimePanel={() => openPanelFromStatusBar('runtime')}
          onOpenProblemsPanel={() => openPanelFromStatusBar('problems')}
        />
      </div>

      <WindowResizeHandles />
      <DropOverlay visible={isDraggingFiles && viewMode === 'workbench'} />
      <NewWorkspaceDialog open={newWorkspaceDialogOpen} onClose={closeWorkspaceDialog} />
      <AboutDialog open={aboutDialogOpen} onClose={() => setAboutDialogOpen(false)} />

      <Toaster richColors position="bottom-right" theme={effectiveDark ? 'dark' : 'light'} />
    </TooltipProvider>
  );
}
