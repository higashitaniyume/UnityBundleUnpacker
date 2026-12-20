import { Cpu, Monitor, Moon, Music, Sun } from 'lucide-react';
import { useUnpackerStore } from '@/store/useUnpackerStore';

interface StatusBarProps {
  onOpenRuntimePanel: () => void;
  onOpenProblemsPanel: () => void;
}

export function StatusBar({ onOpenRuntimePanel, onOpenProblemsPanel }: StatusBarProps) {
  const { env, scanResult, progress, summary, scanning, unpacking, settings, patchSettings } = useUnpackerStore();
  const isBusy = scanning || unpacking;
  const isDeterminate = progress !== null && progress.total > 0;

  const exportedTotal = summary
    ? Object.values(summary.exportedCounts ?? {}).reduce((a, b) => a + b, 0)
    : 0;

  const statusText = scanning
    ? (progress?.message ?? 'Scanning...')
    : unpacking
      ? `${progress?.phase ?? 'unpack'}: ${progress?.completed ?? 0}/${progress?.total ?? 0} (${progress?.exportedFiles ?? 0} files)`
      : summary
        ? summary.cancelled
          ? `Stopped (${summary.elapsedSeconds ?? 0}s · ${exportedTotal} exported)`
          : `Done in ${summary.elapsedSeconds ?? 0}s · ${exportedTotal} exported`
        : 'Ready';

  function cycleTheme() {
    const next = settings.theme === 'auto' ? 'dark' : settings.theme === 'dark' ? 'light' : 'auto';
    patchSettings({ theme: next });
  }

  return (
    <footer
      className="flex h-6 items-center justify-between px-2.5 text-[11px] shrink-0 select-none"
      style={{
        backgroundColor: isBusy ? '#b45309' : 'var(--ide-status-bg)',
        color: 'var(--ide-status-fg)',
      }}
    >
      <div className="flex items-center gap-3 min-w-0">
        <span role="status" aria-live="polite" className="truncate font-medium">
          {statusText}
        </span>
        {isBusy && (
          <progress
            className="ide-progress"
            aria-label="后台任务进度"
            max={isDeterminate ? progress.total : undefined}
            value={isDeterminate ? progress.completed : undefined}
          />
        )}
        {summary && summary.errorCount > 0 && (
          <button
            type="button"
            onClick={onOpenProblemsPanel}
            className="px-1.5 py-0.5 rounded-xs bg-red-700/80 hover:bg-red-700 text-white cursor-pointer"
          >
            ⊗ {summary.errorCount} Errors
          </button>
        )}
      </div>

      <div className="flex items-center gap-3 shrink-0 ide-mono text-[11px]">
        <span>Bundles: {scanResult?.totalBundles ?? 0}</span>
        <span>Chained: {scanResult?.chainedBundleCount ?? 0}</span>
        <span>Workers: {settings.maxWorkers}</span>

        <button
          type="button"
          onClick={onOpenRuntimePanel}
          className="inline-flex items-center gap-1 px-1.5 h-5 hover:bg-white/15 rounded-xs cursor-pointer"
          title={env?.statusMessage ?? ''}
        >
          <Cpu className="h-3 w-3" />
          <span>
            {env === null
              ? 'Python: probing...'
              : env.readyToUnpack
                ? `UnityPy ${env.unityPyVersion}`
                : 'Python: setup required'}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenRuntimePanel}
          className="inline-flex items-center gap-1 px-1.5 h-5 hover:bg-white/15 rounded-xs cursor-pointer"
        >
          <Music className="h-3 w-3" />
          <span>vgmstream: {env?.vgmstreamReady ? 'OK' : 'N/A'}</span>
        </button>

        <button
          type="button"
          onClick={cycleTheme}
          className="inline-flex items-center gap-1 px-1.5 h-5 hover:bg-white/15 rounded-xs cursor-pointer"
          title="切换主题 (自动 / 深色 / 浅色)"
        >
          {settings.theme === 'auto' ? <Monitor className="h-3 w-3" /> : settings.theme === 'dark' ? <Moon className="h-3 w-3" /> : <Sun className="h-3 w-3" />}
          <span>{settings.theme === 'auto' ? 'Auto' : settings.theme === 'dark' ? 'Dark' : 'Light'}</span>
        </button>
      </div>
    </footer>
  );
}
