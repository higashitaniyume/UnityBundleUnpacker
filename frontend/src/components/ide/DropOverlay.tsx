import { FileArchive, FileBox, FolderInput } from 'lucide-react';

interface DropOverlayProps {
  visible: boolean;
}

export function DropOverlay({ visible }: DropOverlayProps) {
  if (!visible) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-[1px] p-6"
    >
      <div className="relative flex w-full max-w-[540px] flex-col items-center gap-3 rounded-xs border-2 border-dashed border-primary bg-card/95 px-8 py-9 text-center shadow-2xl">
        {/* Corner brackets */}
        <span aria-hidden="true" className="absolute -top-0.5 -left-0.5 h-3 w-3 border-t-2 border-l-2 border-primary" />
        <span aria-hidden="true" className="absolute -top-0.5 -right-0.5 h-3 w-3 border-t-2 border-r-2 border-primary" />
        <span aria-hidden="true" className="absolute -bottom-0.5 -left-0.5 h-3 w-3 border-b-2 border-l-2 border-primary" />
        <span aria-hidden="true" className="absolute -bottom-0.5 -right-0.5 h-3 w-3 border-b-2 border-r-2 border-primary" />

        <div className="flex items-center gap-2.5 text-primary">
          <FolderInput className="h-6 w-6" aria-hidden="true" />
          <FileBox className="h-5 w-5 opacity-85" aria-hidden="true" />
          <FileArchive className="h-5 w-5 opacity-85" aria-hidden="true" />
        </div>

        <div className="space-y-1">
          <p className="text-[14px] font-semibold text-foreground">
            松开鼠标以载入并分析目标资源
          </p>
          <p className="ide-mono text-[11px] text-muted-foreground">
            支持文件夹递归扫描 · 单个 Unity Bundle (__data / .bundle / .ab / .unity3d) · .zip · Wwise .bnk / .pck / .wem
          </p>
        </div>
      </div>
    </div>
  );
}
