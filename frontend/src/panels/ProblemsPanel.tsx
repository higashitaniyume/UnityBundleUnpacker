import { RotateCcw } from 'lucide-react';
import { useUnpackerStore } from '@/store/useUnpackerStore';

export function ProblemsPanel() {
  const { summary, scanResult, unpacking, runUnpack } = useUnpackerStore();
  const errors = summary?.errors ?? [];

  function retryFailed() {
    if (!summary || !scanResult) return;
    const failedRel = new Set(summary.errors.filter((e) => e.stage === 'unpack').map((e) => e.bundle));
    const ids = scanResult.bundles.filter((b) => failedRel.has(b.relativePath)).map((b) => b.id);
    if (ids.length > 0) runUnpack(ids);
  }

  return (
    <div className="flex h-full flex-col bg-card text-foreground">
      <div className="flex h-6 items-center justify-between border-b border-border bg-secondary px-2 text-[11px] text-muted-foreground shrink-0">
        <span className="ide-mono">Problems ({errors.length})</span>
        {errors.some((e) => e.stage === 'unpack') && scanResult && (
          <button
            type="button"
            onClick={retryFailed}
            disabled={unpacking}
            className="inline-flex h-5 items-center gap-1 rounded-xs px-1.5 text-foreground hover:bg-accent cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
            Retry Failed Bundles
          </button>
        )}
      </div>
      <div className="flex-1 scroller-y">
        {errors.length === 0 ? (
          <div className="p-4 text-[11.5px] text-muted-foreground">No problems detected in workspace.</div>
        ) : (
          <table className="w-full table-fixed border-collapse text-[11.5px]">
            <thead>
              <tr className="sticky top-0 bg-secondary border-b border-border text-left text-[11px] text-muted-foreground">
                <th className="w-[10%] px-2 py-1">Stage</th>
                <th className="w-[26%] px-2 py-1">Bundle / Source</th>
                <th className="w-[14%] px-2 py-1">Type</th>
                <th className="px-2 py-1">Message</th>
              </tr>
            </thead>
            <tbody>
              {errors.map((err, i) => (
                <tr key={i} className="border-b border-border/40 hover:bg-accent/50">
                  <td className="px-2 py-1 ide-mono text-red-400">{err.stage}</td>
                  <td className="px-2 py-1 ide-mono truncate" title={err.bundle}>{err.bundle}</td>
                  <td className="px-2 py-1 ide-mono truncate">{err.assetType ?? '-'}</td>
                  <td className="px-2 py-1 truncate select-text" title={err.message}>{err.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
