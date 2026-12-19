import { useEffect, useState } from 'react';
import type { DockviewApi, IDockviewHeaderActionsProps } from 'dockview-react';
import {
  Maximize2,
  Minimize2,
  PanelBottomClose,
  PictureInPicture2,
  Pin,
  PinOff,
} from 'lucide-react';

export type DockSide = 'left' | 'right' | 'bottom' | 'center';

export interface DockControlCallbacks {
  getDefaultSide: (panelId: string) => DockSide;
  autoHidePanel: (panelId: string, side: Exclude<DockSide, 'center'>) => void;
  dockFloatingGroupBack: (api: DockviewApi, group: IDockviewHeaderActionsProps['group']) => void;
}

export function createDockHeaderActions(callbacks: DockControlCallbacks) {
  return function DockGroupHeaderActions(props: IDockviewHeaderActionsProps) {
    const { api, containerApi, group, activePanel } = props;
    const [isFloating, setIsFloating] = useState(api.location.type === 'floating');
    const [isMaximized, setIsMaximized] = useState(api.isMaximized());
    const [isLocked, setIsLocked] = useState(Boolean(api.locked));

    useEffect(() => {
      setIsFloating(api.location.type === 'floating');
      setIsMaximized(api.isMaximized());
      setIsLocked(Boolean(api.locked));

      const dLoc = api.onDidLocationChange((ev) => {
        setIsFloating(ev.location.type === 'floating');
      });
      const dMax = containerApi.onDidMaximizedGroupChange(() => {
        setIsMaximized(api.isMaximized());
      });
      return () => {
        dLoc.dispose();
        dMax.dispose();
      };
    }, [api, containerApi]);

    const activeId = activePanel?.id ?? group.panels[0]?.id ?? '';
    const defaultSide = activeId ? callbacks.getDefaultSide(activeId) : 'center';
    const isEdgeToolPanel = defaultSide === 'left' || defaultSide === 'right' || defaultSide === 'bottom';

    function handlePinClick() {
      if (!activePanel) return;

      // Floating group: pin means dock it right back into the main IDE grid
      if (isFloating) {
        callbacks.dockFloatingGroupBack(containerApi, group);
        return;
      }

      // Edge tool panels (Left/Right/Bottom): collapse into edge auto-hide rail
      if (isEdgeToolPanel) {
        callbacks.autoHidePanel(activePanel.id, defaultSide);
        return;
      }

      // Center document group: toggle dock lock (prevent accidental tab drops / keep pinned)
      const next = !isLocked;
      api.locked = next;
      setIsLocked(next);
    }

    function handleFloatToggle() {
      if (!activePanel) return;

      if (isFloating) {
        callbacks.dockFloatingGroupBack(containerApi, group);
        return;
      }

      // Detach active panel into a native draggable & resizable Dockview floating window
      const width = defaultSide === 'center' ? 760 : defaultSide === 'bottom' ? 680 : 380;
      const height = defaultSide === 'bottom' ? 280 : 500;
      const x = Math.max(40, Math.round((containerApi.width - width) / 2));
      const y = Math.max(32, Math.round((containerApi.height - height) / 2));
      containerApi.addFloatingGroup(activePanel, { x, y, width, height });
    }

    function handleMaximizeToggle() {
      if (isFloating) return;
      if (api.isMaximized()) api.exitMaximized();
      else api.maximize();
      setIsMaximized(api.isMaximized());
    }

    const pinTitle = isFloating
      ? '固定回主布局 (Dock & Pin)'
      : isEdgeToolPanel
        ? '取消固定 / 自动隐藏到边缘停靠栏 (Auto-Hide)'
        : isLocked
          ? '已锁定面板组（点击解锁）'
          : '固定 / 锁定面板组（防止误拖放）';

    return (
      <div className="flex h-full items-center gap-0.5 px-1.5 select-none">
        {/* Pin / Auto-Hide (大头针) */}
        <button
          type="button"
          className={`dv-ide-action-btn ${isLocked ? 'is-active' : ''}`}
          onClick={handlePinClick}
          title={pinTitle}
          aria-label={pinTitle}
        >
          {isLocked ? (
            <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Pin className={`h-3.5 w-3.5 ${isFloating ? 'rotate-45' : ''}`} aria-hidden="true" />
          )}
        </button>

        {/* Float / Dock Back (浮动 / 停靠归位) */}
        <button
          type="button"
          className={`dv-ide-action-btn ${isFloating ? 'is-active' : ''}`}
          onClick={handleFloatToggle}
          title={isFloating ? '停靠回主工作台 (Dock)' : '浮动独立窗口 (Float)'}
          aria-label={isFloating ? '停靠回主工作台' : '浮动独立窗口'}
        >
          {isFloating ? (
            <PanelBottomClose className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <PictureInPicture2 className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>

        {/* Maximize / Restore Group (最大化 / 还原) */}
        {!isFloating && (
          <button
            type="button"
            className={`dv-ide-action-btn ${isMaximized ? 'is-active' : ''}`}
            onClick={handleMaximizeToggle}
            title={isMaximized ? '还原面板尺寸 (Restore)' : '最大化此面板 (Maximize)'}
            aria-label={isMaximized ? '还原面板尺寸' : '最大化此面板'}
          >
            {isMaximized ? (
              <Minimize2 className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
            )}
          </button>
        )}
      </div>
    );
  };
}
