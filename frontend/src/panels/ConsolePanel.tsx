import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Copy, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useUnpackerStore, type ConsoleLogEntry } from '@/store/useUnpackerStore';

export function ConsolePanel() {
  const { consoleLogs, clearLogs } = useUnpackerStore();
  const [levelFilter, setLevelFilter] = useState<'all' | ConsoleLogEntry['level']>('all');
  const [query, setQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const bottomRef = useRef<HTMLDivElement>(null);

  const levelCounts = useMemo(() => {
    let ok = 0, warn = 0, err = 0;
    for (const l of consoleLogs) {
      if (l.level === 'ok') ok++;
      else if (l.level === 'warn') warn++;
      else if (l.level === 'err') err++;
    }
    return { ok, warn, err };
  }, [consoleLogs]);

  const filteredLogs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return consoleLogs.filter((log) => {
      if (levelFilter !== 'all' && log.level !== levelFilter) return false;
      if (q && !log.message.toLowerCase().includes(q) && !log.source.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [consoleLogs, levelFilter, query]);

  useEffect(() => {
    if (autoScroll) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [filteredLogs.length, autoScroll]);

  function copyLogs() {
    const text = filteredLogs.map((l) => `[${l.time}] [${l.source}] ${l.message}`).join('\n');
    navigator.clipboard?.writeText(text).then(() => toast.success(`已复制 ${filteredLogs.length} 行日志`));
  }

  return (
    <div className="flex h-full flex-col bg-card text-foreground">
      <div className="flex h-7 items-center justify-between gap-2 border-b border-border bg-secondary px-2 text-[11px] text-muted-foreground shrink-0">
        <div className="flex items-center gap-1">
          {(
            [
              { id: 'all', label: `全部 (${consoleLogs.length})` },
              { id: 'info', label: 'Info' },
              { id: 'ok', label: `OK (${levelCounts.ok})` },
              { id: 'warn', label: `Warn (${levelCounts.warn})` },
              { id: 'err', label: `Err (${levelCounts.err})` },
            ] as const
          ).map((lv) => (
            <button
              key={lv.id}
              type="button"
              onClick={() => setLevelFilter(lv.id)}
              className={`h-5 px-1.5 rounded-xs cursor-pointer ${
                levelFilter === lv.id ? 'bg-primary text-primary-foreground font-medium' : 'hover:bg-accent text-muted-foreground'
              }`}
            >
              {lv.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <input
            aria-label="搜索日志"
            className="h-5 w-44 rounded-xs border border-border bg-muted px-1.5 text-[11px] text-foreground"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="过滤日志..."
          />
          <button
            type="button"
            onClick={() => setAutoScroll((v) => !v)}
            className={`inline-flex h-5 items-center gap-1 rounded-xs px-1.5 cursor-pointer ${
              autoScroll ? 'bg-primary/20 text-[var(--ide-focus)]' : 'hover:bg-accent hover:text-foreground'
            }`}
            title={autoScroll ? '自动滚动已开启（点击暂停）' : '自动滚动已暂停（点击开启）'}
          >
            <ArrowDownToLine className="h-3 w-3" aria-hidden="true" />
            <span>跟随</span>
          </button>
          <button
            type="button"
            onClick={copyLogs}
            className="inline-flex h-5 items-center gap-1 rounded-xs px-1.5 hover:bg-accent hover:text-foreground cursor-pointer"
            title="复制当前日志"
          >
            <Copy className="h-3 w-3" aria-hidden="true" />
            <span>复制</span>
          </button>
          <button
            type="button"
            onClick={clearLogs}
            className="inline-flex h-5 items-center gap-1 rounded-xs px-1.5 hover:bg-accent hover:text-foreground cursor-pointer"
            title="清空输出日志"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            <span>清空</span>
          </button>
        </div>
      </div>

      <div className="flex-1 scroller-y px-2.5 py-1.5 ide-mono text-[11.5px] leading-relaxed select-text">
        {filteredLogs.length === 0 ? (
          <div className="text-muted-foreground opacity-75">暂无匹配的日志记录</div>
        ) : (
          filteredLogs.map((log) => (
            <div key={log.id} className="flex gap-2 min-w-0">
              <span className="text-muted-foreground shrink-0">[{log.time}]</span>
              <span className="text-sky-400 shrink-0">[{log.source}]</span>
              <span
                className={`min-w-0 flex-1 break-words [overflow-wrap:anywhere] ${
                  log.level === 'err'
                    ? 'text-red-400'
                    : log.level === 'warn'
                      ? 'text-amber-400'
                      : log.level === 'ok'
                        ? 'text-emerald-400'
                        : 'text-foreground/90'
                }`}
              >
                {log.message}
              </span>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
