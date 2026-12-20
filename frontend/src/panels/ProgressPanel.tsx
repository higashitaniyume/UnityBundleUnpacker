import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  ExternalLink,
  HardDrive,
  Loader2,
  PauseCircle,
  Square,
  Timer,
} from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { formatBytes } from '@/lib/utils';
import { useUnpackerStore } from '@/store/useUnpackerStore';

const UNPACK_STEPS = [
  { key: 'stage', label: '准备 / 暂存' },
  { key: 'discover', label: '扫描文件' },
  { key: 'index', label: '依赖索引' },
  { key: 'unpack', label: '资源解包' },
  { key: 'audio', label: 'Wwise 解码' },
  { key: 'video', label: 'USM 转码' },
] as const;

const SCAN_STEPS = [
  { key: 'discover', label: '扫描目录与文件头' },
  { key: 'index', label: '构建 CAB 依赖图' },
] as const;

const AUDIO_STEPS = [{ key: 'audio', label: '解析 BNK / vgmstream 解码 WAV' }] as const;
const VIDEO_STEPS = [{ key: 'video', label: '解复用 CRID / FFmpeg 转码 MP4 & WebM' }] as const;

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getPhaseLabel(phase: string): string {
  switch (phase) {
    case 'stage':
      return '本地暂存';
    case 'discover':
      return '扫描发现';
    case 'index':
      return '依赖索引';
    case 'unpack':
      return '批量解包';
    case 'audio':
      return 'Wwise 解码';
    case 'video':
      return 'USM 转码';
    case 'cancelled':
      return '正在停止';
    case 'done':
      return '即将完成';
    default:
      return phase || '处理中';
  }
}

export function ProgressPanel() {
  const {
    scanning,
    unpacking,
    decodingAudio,
    decodingVideo,
    progress,
    summary,
    cancelUnpack,
  } = useUnpackerStore();

  const isBusy = scanning || unpacking || decodingAudio || decodingVideo;

  if (!isBusy) {
    if (!summary) {
      return (
        <div className="flex h-full items-center justify-center bg-card px-4 text-[12px] text-muted-foreground select-none">
          当前没有正在执行的任务。扫描目录、批量解包或一键转码 Wwise 音频时，此处会实时显示阶段进度、吞吐速率与各并发工作线程正在处理的文件。
        </div>
      );
    }

    const exportedTotal = Object.values(summary.exportedCounts ?? {}).reduce((a, b) => a + b, 0);
    const exportedEntries = Object.entries(summary.exportedCounts ?? {});

    return (
      <div className="flex h-full flex-col bg-card text-foreground scroller-y p-3 gap-2.5 text-[11.5px]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
          <div className="flex items-center gap-2">
            {summary.cancelled ? (
              <PauseCircle className="h-4 w-4 text-amber-400 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
            )}
            <span className="font-semibold text-foreground">
              {summary.cancelled ? '上次任务已中途停止' : '上次解包任务已完成'}
            </span>
            <span className="ide-mono text-muted-foreground">
              耗时 {summary.elapsedSeconds.toFixed(2)}s · Bundle {summary.bundlesProcessed}/{summary.bundlesTotal} · 链式 {summary.chainedBundlesResolved} · 导出 {exportedTotal.toLocaleString()} 文件
              {summary.audioTracksDecoded > 0 ? ` · Wwise WAV ${summary.audioTracksDecoded}` : ''}
              {(summary.videosDecoded ?? 0) > 0 ? ` · USM 视频 ${summary.videosDecoded}` : ''}
              {summary.errorCount > 0 ? ` · 错误 ${summary.errorCount}` : ''}
            </span>
          </div>
          {summary.outputDir && (
            <button
              type="button"
              onClick={() => bridge.call('shell.openPath', { path: summary.outputDir })}
              className="inline-flex h-6 items-center gap-1 rounded-xs border border-border bg-secondary px-2 text-[11px] hover:bg-accent cursor-pointer shrink-0"
            >
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
              <span>打开输出目录</span>
            </button>
          )}
        </div>

        {exportedEntries.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {exportedEntries.map(([k, v]) => (
              <span
                key={k}
                className="inline-flex items-center gap-1.5 rounded-xs border border-border bg-secondary/60 px-2 py-0.5 ide-mono text-[11px]"
              >
                <span className="text-muted-foreground">{k}</span>
                <span className="font-semibold text-foreground tabular-nums">{v.toLocaleString()}</span>
              </span>
            ))}
          </div>
        ) : (
          <div className="text-muted-foreground text-[11.5px]">未导出任何匹配类型的资产文件。</div>
        )}
      </div>
    );
  }

  const phase = progress?.phase ?? (scanning ? 'discover' : decodingAudio ? 'audio' : decodingVideo ? 'video' : 'unpack');
  const completed = progress?.completed ?? 0;
  const total = progress?.total ?? 0;
  const processedBytes = progress?.processedBytes ?? 0;
  const totalBytes = progress?.totalBytes ?? 0;
  const elapsed = progress?.elapsedSeconds ?? 0;
  const exportedFiles = progress?.exportedFiles ?? 0;
  const errorCount = progress?.errorCount ?? 0;
  const activeWorkers = progress?.activeWorkers ?? 0;
  const activeItems = (progress?.activeItems ?? []).filter(Boolean);
  const currentItem = progress?.currentItem ?? null;
  const message =
    progress?.message ??
    (scanning
      ? '正在扫描输入路径...'
      : decodingAudio
        ? '正在解码 Wwise 音频...'
        : decodingVideo
          ? '正在转码 CRI USM 视频...'
          : '正在解包资源...');
  const detail = progress?.detail ?? null;

  const hasBytesRatio = totalBytes > 0 && processedBytes > 0;
  const hasCountRatio = total > 0;
  const ratio = hasBytesRatio
    ? Math.min(1, processedBytes / totalBytes)
    : hasCountRatio
      ? Math.min(1, completed / total)
      : null;

  const percentText = ratio !== null ? `${(ratio * 100).toFixed(1)}%` : null;
  const bytesPerSec = elapsed >= 0.8 && processedBytes > 0 ? processedBytes / elapsed : null;

  let etaSeconds: number | null = null;
  if (elapsed >= 1.5 && ratio !== null && ratio > 0.01 && ratio < 1) {
    if (bytesPerSec && totalBytes > processedBytes) {
      etaSeconds = (totalBytes - processedBytes) / bytesPerSec;
    } else if (completed > 0 && total > completed) {
      etaSeconds = (elapsed / completed) * (total - completed);
    }
  }

  const steps = decodingAudio ? AUDIO_STEPS : decodingVideo ? VIDEO_STEPS : scanning ? SCAN_STEPS : UNPACK_STEPS;
  const activeStepIdx = Math.max(
    0,
    steps.findIndex((s) => s.key === phase)
  );
  const displayActiveList = activeItems.length > 0 ? activeItems : currentItem ? [currentItem] : [];

  return (
    <div className="flex h-full flex-col bg-card text-foreground text-[11.5px] select-none">
      {/* Header Strip: Phase Stepper + Key Telemetry + Stop */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border bg-secondary px-2.5 py-1.5 shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--ide-focus)]" aria-hidden="true" />
          <span className="inline-flex items-center rounded-xs bg-primary/18 px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--ide-focus)] shrink-0">
            {getPhaseLabel(phase)}
          </span>
          <span role="status" aria-live="polite" className="font-medium text-foreground truncate">
            {message}
          </span>
          {steps.length > 1 && (
            <div className="hidden xl:flex items-center gap-1 ml-1 text-[10.5px] text-muted-foreground shrink-0">
              {steps.map((step, idx) => {
                const isDone = idx < activeStepIdx;
                const isCurrent = idx === activeStepIdx;
                return (
                  <span key={step.key} className="inline-flex items-center gap-1">
                    {idx > 0 && <span className="opacity-40">›</span>}
                    <span className={isCurrent ? 'text-foreground font-medium' : isDone ? 'text-emerald-400' : 'opacity-55'}>
                      {isDone && <CheckCircle2 className="inline h-2.5 w-2.5 mr-0.5 -mt-0.5" />}
                      {step.label}
                    </span>
                  </span>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2.5 ide-mono text-[11px] shrink-0">
          {percentText && <span className="font-semibold text-[var(--ide-focus)] tabular-nums">{percentText}</span>}

          {hasCountRatio ? (
            <span className="text-foreground tabular-nums">
              {completed.toLocaleString()} / {total.toLocaleString()}
            </span>
          ) : completed > 0 ? (
            <span className="text-foreground tabular-nums">已检查 {completed.toLocaleString()}</span>
          ) : null}

          {totalBytes > 0 && (
            <span className="hidden sm:inline-flex items-center gap-1 text-muted-foreground tabular-nums">
              <HardDrive className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>
                {formatBytes(processedBytes)} / {formatBytes(totalBytes)}
                {bytesPerSec ? ` · ${formatBytes(bytesPerSec)}/s` : ''}
              </span>
            </span>
          )}

          {exportedFiles > 0 && (
            <span className="text-emerald-400 tabular-nums">
              {phase === 'discover' ? `识别 ${exportedFiles.toLocaleString()} 包` : `导出 ${exportedFiles.toLocaleString()}`}
            </span>
          )}

          <span className="inline-flex items-center gap-1 text-muted-foreground tabular-nums">
            <Timer className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{formatDuration(elapsed)}</span>
            {etaSeconds !== null && <span className="text-foreground/85">· 剩约 {formatDuration(etaSeconds)}</span>}
          </span>

          {errorCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-xs bg-red-600/20 px-1.5 py-0.5 text-red-400">
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              <span>{errorCount}</span>
            </span>
          )}

          {(unpacking || decodingAudio || decodingVideo) && (
            <button
              type="button"
              onClick={cancelUnpack}
              className="inline-flex h-5 items-center gap-1 rounded-xs bg-destructive px-2 text-[11px] font-sans font-medium text-destructive-foreground hover:opacity-90 cursor-pointer"
            >
              <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
              <span>停止</span>
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar + Active Workers Area */}
      <div className="flex-1 min-h-0 scroller-y px-2.5 py-2 space-y-2">
        <progress
          className="ide-progress ide-progress-banner block"
          aria-label="当前任务进度"
          max={ratio !== null ? 1000 : undefined}
          value={ratio !== null ? Math.round(ratio * 1000) : undefined}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <Activity className="h-3.5 w-3.5 shrink-0 text-[var(--ide-focus)]" aria-hidden="true" />
            <span className="text-muted-foreground shrink-0">最新动态:</span>
            <span className="ide-mono text-foreground truncate select-text" title={detail ?? currentItem ?? message}>
              {detail || currentItem || message}
            </span>
          </div>
          {activeWorkers > 0 && (
            <span className="inline-flex items-center gap-1 ide-mono text-[10.5px] text-muted-foreground shrink-0">
              <Cpu className="h-3 w-3 text-amber-400" aria-hidden="true" />
              <span>活跃线程: {activeWorkers}</span>
            </span>
          )}
        </div>

        {displayActiveList.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-1">
            {displayActiveList.map((item, idx) => (
              <div
                key={`${idx}-${item}`}
                title={item}
                className="flex items-center gap-1.5 rounded-xs border border-border/60 bg-secondary/50 px-2 py-0.5 ide-mono text-[10.5px] text-foreground/90 min-w-0"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0 animate-pulse" aria-hidden="true" />
                <span className="truncate">{item}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
