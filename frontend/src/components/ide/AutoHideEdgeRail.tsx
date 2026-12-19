import type React from 'react';
import { Pin, X } from 'lucide-react';
import type { DockSide } from './DockHeaderActions';

export interface HiddenEdgePanel {
  id: string;
  title: string;
  side: Exclude<DockSide, 'center'>;
}

interface AutoHideRailProps {
  side: Exclude<DockSide, 'center'>;
  items: HiddenEdgePanel[];
  peekingId: string | null;
  onTogglePeek: (panelId: string) => void;
  onPinBack: (panelId: string) => void;
}

export function AutoHideEdgeRail({
  side,
  items,
  peekingId,
  onTogglePeek,
  onPinBack,
}: AutoHideRailProps) {
  if (items.length === 0) return null;

  const isVertical = side === 'left' || side === 'right';
  const borderCls =
    side === 'left'
      ? 'border-r border-border'
      : side === 'right'
        ? 'border-l border-border'
        : 'border-t border-border';

  return (
    <div
      role="toolbar"
      aria-label={`${side} 自动隐藏停靠栏`}
      className={`flex shrink-0 bg-secondary select-none ${borderCls} ${
        isVertical ? 'w-7 flex-col items-center py-1 gap-1' : 'h-7 flex-row items-center px-1.5 gap-1'
      }`}
    >
      {items.map((item) => {
        const active = peekingId === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onTogglePeek(item.id)}
            onDoubleClick={() => onPinBack(item.id)}
            title={`${item.title}（单击滑出预览，双击固定回布局）`}
            className={`flex items-center justify-center rounded-xs text-[11.5px] cursor-pointer transition-colors ${
              isVertical ? 'ide-rail-vertical w-5.5 py-2.5 px-0.5' : 'h-5.5 px-2.5'
            } ${
              active
                ? 'bg-primary text-primary-foreground font-medium'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            <span>{item.title}</span>
          </button>
        );
      })}
    </div>
  );
}

interface AutoHidePeekDrawerProps {
  panel: HiddenEdgePanel | null;
  renderContent: (panelId: string) => React.ReactNode;
  onPinBack: (panelId: string) => void;
  onClosePeek: () => void;
}

export function AutoHidePeekDrawer({
  panel,
  renderContent,
  onPinBack,
  onClosePeek,
}: AutoHidePeekDrawerProps) {
  if (!panel) return null;

  const posCls =
    panel.side === 'left'
      ? 'top-0 bottom-0 left-0 w-[300px] border-r'
      : panel.side === 'right'
        ? 'top-0 bottom-0 right-0 w-[340px] border-l'
        : 'left-0 right-0 bottom-0 h-[220px] border-t';

  return (
    <div
      role="region"
      aria-label={`${panel.title} 临时展开面板`}
      className={`absolute z-30 flex flex-col bg-card border-border shadow-2xl ${posCls}`}
    >
      <div className="flex h-7 items-center justify-between border-b border-border bg-secondary px-2 shrink-0 select-none">
        <span className="text-[11.5px] font-semibold text-foreground">{panel.title}</span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            className="dv-ide-action-btn is-active"
            onClick={() => onPinBack(panel.id)}
            title="固定回主布局 (Pin)"
            aria-label="固定回主布局"
          >
            <Pin className="h-3.5 w-3.5 rotate-45" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="dv-ide-action-btn"
            onClick={onClosePeek}
            title="收起到停靠栏"
            aria-label="收起到停靠栏"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-hidden">
        {renderContent(panel.id)}
      </div>
    </div>
  );
}
