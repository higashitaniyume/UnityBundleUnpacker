import type { MouseEvent } from 'react';
import { bridge } from '@/lib/bridge';
import { useUnpackerStore } from '@/store/useUnpackerStore';

type ResizeEdge =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'topLeft'
  | 'topRight'
  | 'bottomLeft'
  | 'bottomRight';

interface HandleSpec {
  edge: ResizeEdge;
  className: string;
  cursor: string;
}

const HANDLES: HandleSpec[] = [
  // 4 edges (inset corners by 8px so corner handles win cleanly)
  { edge: 'top', className: 'top-0 left-[8px] right-[8px] h-[4px]', cursor: 'ns-resize' },
  { edge: 'bottom', className: 'bottom-0 left-[8px] right-[8px] h-[5px]', cursor: 'ns-resize' },
  { edge: 'left', className: 'left-0 top-[8px] bottom-[8px] w-[5px]', cursor: 'ew-resize' },
  { edge: 'right', className: 'right-0 top-[8px] bottom-[8px] w-[5px]', cursor: 'ew-resize' },
  // 4 corners
  { edge: 'topLeft', className: 'top-0 left-0 w-[9px] h-[9px]', cursor: 'nwse-resize' },
  { edge: 'topRight', className: 'top-0 right-0 w-[9px] h-[9px]', cursor: 'nesw-resize' },
  { edge: 'bottomLeft', className: 'bottom-0 left-0 w-[9px] h-[9px]', cursor: 'nesw-resize' },
  { edge: 'bottomRight', className: 'bottom-0 right-0 w-[9px] h-[9px]', cursor: 'nwse-resize' },
];

/**
 * Transparent outer edge & corner strips that delegate pointer drags to Win32
 * WM_NCLBUTTONDOWN (HTLEFT..HTBOTTOMRIGHT) so a full-bleed WebView2 window with
 * WPF WindowChrome remains smoothly resizable from all 8 directions at any DPI.
 */
export function WindowResizeHandles() {
  const windowMaximized = useUnpackerStore((s) => s.windowMaximized);

  if (windowMaximized || !bridge.isHosted) return null;

  function startResize(edge: ResizeEdge, e: MouseEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    bridge.call('window.resize', { edge }).catch(() => {});
  }

  return (
    <>
      {HANDLES.map((h) => (
        <div
          key={h.edge}
          aria-hidden="true"
          className={`window-resize-handle ${h.className}`}
          style={{ cursor: h.cursor }}
          onMouseDown={(e) => startResize(h.edge, e)}
        />
      ))}
    </>
  );
}
