import { AlertTriangle, CheckCircle2, Cpu, ExternalLink, Film, FolderOpen, RefreshCw, X } from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { useUnpackerStore } from '@/store/useUnpackerStore';

export function RuntimeEnvPanel() {
  const {
    env,
    envLoading,
    settings,
    selectedSystemPy,
    offlineWheelDir,
    venvInstalling,
    patchSettings,
    setSelectedSystemPy,
    setOfflineWheelDir,
    refreshEnv,
    setupVenv,
  } = useUnpackerStore();

  return (
    <div className="h-full scroller-y bg-card text-foreground text-[12px]">
      <div className="flex items-center justify-between border-b border-border bg-secondary px-2.5 py-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Runtime Status</span>
        <button
          type="button"
          onClick={() => refreshEnv()}
          disabled={envLoading}
          className="inline-flex h-5.5 items-center gap-1 rounded-xs border border-border bg-card px-2 text-[11px] hover:bg-accent cursor-pointer"
        >
          <RefreshCw className={`h-3 w-3 ${envLoading ? 'animate-spin' : ''}`} />
          Probe
        </button>
      </div>

      <div className="px-2.5 py-2 border-b border-border flex items-center gap-2">
        <span
          className={`h-2 w-2 rounded-full shrink-0 ${
            env === null ? 'bg-sky-400 animate-pulse' : env.readyToUnpack ? 'bg-emerald-400' : 'bg-amber-400'
          }`}
        />
        <span className="min-w-0 flex-1 text-[11.5px] leading-snug break-words [overflow-wrap:anywhere]">
          {env === null ? 'Probing system Python and bundled tools...' : env.statusMessage}
        </span>
      </div>

      {env && !env.systemPythonFound && (
        <div className="p-2.5 border-b border-border">
          <button
            type="button"
            onClick={() => bridge.call('shell.openUrl', { url: 'https://www.python.org/downloads/windows/' })}
            className="inline-flex h-6.5 w-full items-center justify-center gap-1.5 rounded-xs bg-primary text-primary-foreground text-[11.5px] cursor-pointer"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Download Python 3.12 (x64)
          </button>
        </div>
      )}

      <div className="space-y-2.5 p-2.5 border-b border-border">
        <div>
          <label htmlFor="rt-sys-py" className="block text-[11px] text-muted-foreground mb-1">System Python</label>
          <select
            id="rt-sys-py"
            className="h-6.5 w-full rounded-xs border border-border bg-muted px-1.5 ide-mono text-[11px] text-foreground"
            value={selectedSystemPy}
            onChange={(e) => setSelectedSystemPy(e.target.value)}
          >
            {(env?.detectedPythons ?? []).map((p) => (
              <option key={p.executablePath} value={p.executablePath}>
                {p.version} ({p.is64Bit ? 'x64' : 'x86'}){p.hasUnityPy ? ` [UnityPy ${p.unityPyVersion}]` : ''}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="rt-custom-py" className="block text-[11px] text-muted-foreground mb-1">Custom python.exe (optional)</label>
          <div className="flex gap-1">
            <input
              id="rt-custom-py"
              className="h-6.5 flex-1 min-w-0 rounded-xs border border-border bg-muted px-1.5 ide-mono text-[11px]"
              value={settings.customPythonPath ?? ''}
              onChange={(e) => patchSettings({ customPythonPath: e.target.value || null })}
              placeholder="C:\Python312\python.exe"
            />
            <button
              type="button"
              onClick={async () => {
                const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFile', {
                  title: '选择 python.exe',
                  filter: 'Python (python.exe)|python.exe|All (*.*)|*.*',
                });
                if (r.selected && r.path) {
                  patchSettings({ customPythonPath: r.path });
                  setSelectedSystemPy(r.path);
                  refreshEnv(r.path, settings.useSystemPythonDirectly);
                }
              }}
              className="h-6.5 w-6.5 grid place-items-center rounded-xs border border-border bg-secondary hover:bg-accent cursor-pointer"
              title="选择 python.exe"
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div>
          <label htmlFor="rt-mirror" className="block text-[11px] text-muted-foreground mb-1">PyPI Mirror</label>
          <select
            id="rt-mirror"
            className="h-6.5 w-full rounded-xs border border-border bg-muted px-1.5 text-[11.5px] text-foreground"
            value={settings.pipMirror}
            onChange={(e) => patchSettings({ pipMirror: e.target.value })}
          >
            <option value="tsinghua">Tsinghua (tuna.tsinghua.edu.cn)</option>
            <option value="aliyun">Aliyun (mirrors.aliyun.com)</option>
            <option value="tencent">Tencent (mirrors.cloud.tencent.com)</option>
            <option value="pypi">Official PyPI (pypi.org)</option>
          </select>
        </div>

        <div>
          <label htmlFor="rt-wheels" className="block text-[11px] text-muted-foreground mb-1">Offline Wheelhouse Dir (optional)</label>
          <div className="flex gap-1">
            <input
              id="rt-wheels"
              className="h-6.5 flex-1 min-w-0 rounded-xs border border-border bg-muted px-1.5 ide-mono text-[11px]"
              value={offlineWheelDir}
              onChange={(e) => setOfflineWheelDir(e.target.value)}
              placeholder="Leave empty for online pip"
            />
            <button
              type="button"
              onClick={async () => {
                const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFolder', { title: '选择离线 wheel 目录' });
                if (r.selected && r.path) setOfflineWheelDir(r.path);
              }}
              className="h-6.5 w-6.5 grid place-items-center rounded-xs border border-border bg-secondary hover:bg-accent cursor-pointer"
              title="选择离线目录"
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <label className="flex items-center justify-between gap-2 cursor-pointer text-[11.5px]">
          <span className="min-w-0 flex-1">Use system Python directly (skip venv)</span>
          <input
            type="checkbox"
            checked={settings.useSystemPythonDirectly}
            onChange={(e) => {
              patchSettings({ useSystemPythonDirectly: e.target.checked });
              refreshEnv(settings.customPythonPath, e.target.checked);
            }}
          />
        </label>

        <button
          type="button"
          onClick={setupVenv}
          disabled={venvInstalling || !selectedSystemPy}
          className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-xs bg-primary text-primary-foreground text-[11.5px] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer"
        >
          <Cpu className="h-3.5 w-3.5" />
          {venvInstalling ? 'Installing UnityPy + Pillow...' : env?.appVenvReady ? 'Update / Repair App Venv' : 'Initialize Private App Venv'}
        </button>
      </div>

      <div className="border-b border-border bg-secondary px-2.5 py-1.5 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <Film className="h-3.5 w-3.5 text-violet-400" aria-hidden="true" />
          <span>视频转码套件 (FFmpeg / FFprobe)</span>
        </span>
        <span
          className={`inline-flex items-center gap-1 rounded-xs border px-1.5 py-0.5 ide-mono text-[10px] font-medium shrink-0 ${
            env?.ffmpegReady
              ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-400'
              : 'border-amber-500/40 bg-amber-500/12 text-amber-400'
          }`}
        >
          {env?.ffmpegReady ? (
            <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
          ) : (
            <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
          )}
          <span>{env === null ? '检测中' : env.ffmpegReady ? '已就绪' : '未检测到'}</span>
        </span>
      </div>

      <div className="space-y-2.5 p-2.5 border-b border-border">
        <div className="text-[11px] leading-snug text-muted-foreground break-words [overflow-wrap:anywhere]">
          {env === null
            ? '正在检测系统 FFmpeg / FFprobe 及编码器能力...'
            : env.ffmpegReady
              ? `已检测到 FFmpeg ${env.ffmpegVersion ?? ''}，支持将 CRIWARE .usm 转码为 MP4 / 透明 WebM 至 VideoClip/Decoded。`
              : '未在 PATH 或程序目录中检测到 ffmpeg.exe。仅影响 CRI USM 转码，不影响原始 .usm 提取。'}
        </div>

        {env && (
          <div className="flex flex-wrap gap-1 ide-mono text-[10px]">
            <span
              className={`rounded-xs border px-1.5 py-0.5 ${
                env.ffmpegReady
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400'
                  : 'border-border bg-secondary text-muted-foreground'
              }`}
            >
              ffmpeg: {env.ffmpegReady ? (env.ffmpegVersion ?? 'OK') : '缺失'}
            </span>
            <span
              className={`rounded-xs border px-1.5 py-0.5 ${
                env.ffprobeReady
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400'
                  : 'border-border bg-secondary text-muted-foreground'
              }`}
            >
              ffprobe: {env.ffprobeReady ? 'OK' : '缺失'}
            </span>
            <span
              className={`rounded-xs border px-1.5 py-0.5 ${
                env.ffmpegHasLibx264
                  ? 'border-sky-500/35 bg-sky-500/10 text-sky-400'
                  : 'border-border bg-secondary text-muted-foreground'
              }`}
            >
              H.264 (libx264): {env.ffmpegHasLibx264 ? '支持' : '未启用'}
            </span>
            <span
              className={`rounded-xs border px-1.5 py-0.5 ${
                env.ffmpegHasLibvpxVp9
                  ? 'border-violet-500/35 bg-violet-500/10 text-violet-400'
                  : 'border-border bg-secondary text-muted-foreground'
              }`}
            >
              VP9 Alpha (libvpx): {env.ffmpegHasLibvpxVp9 ? '支持' : '未启用'}
            </span>
          </div>
        )}

        <div>
          <label htmlFor="rt-custom-ffmpeg" className="block text-[11px] text-muted-foreground mb-1">
            Custom ffmpeg.exe (optional)
          </label>
          <div className="flex gap-1">
            <input
              id="rt-custom-ffmpeg"
              type="text"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby="rt-custom-ffmpeg-hint"
              className="h-6.5 flex-1 min-w-0 rounded-xs border border-border bg-muted px-1.5 ide-mono text-[11px]"
              value={settings.customFfmpegPath ?? ''}
              onChange={(e) => patchSettings({ customFfmpegPath: e.target.value.trim() || null })}
              onBlur={() => refreshEnv(undefined, undefined, settings.customFfmpegPath)}
              placeholder="留空自动搜索 PATH / tools/ffmpeg"
            />
            {settings.customFfmpegPath && (
              <button
                type="button"
                onClick={() => {
                  patchSettings({ customFfmpegPath: null });
                  refreshEnv(undefined, undefined, null);
                }}
                className="h-6.5 w-6.5 grid place-items-center rounded-xs border border-border bg-secondary hover:bg-accent cursor-pointer shrink-0"
                title="清除自定义路径并自动检测"
                aria-label="清除自定义 ffmpeg 路径"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFile', {
                  title: '选择 ffmpeg.exe',
                  filter: 'FFmpeg (ffmpeg.exe)|ffmpeg.exe|All (*.*)|*.*',
                });
                if (r.selected && r.path) {
                  patchSettings({ customFfmpegPath: r.path });
                  refreshEnv(undefined, undefined, r.path);
                }
              }}
              className="h-6.5 w-6.5 grid place-items-center rounded-xs border border-border bg-secondary hover:bg-accent cursor-pointer shrink-0"
              title="选择 ffmpeg.exe"
              aria-label="浏览 ffmpeg.exe"
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </button>
          </div>
          <p id="rt-custom-ffmpeg-hint" className="mt-1 text-[10.5px] text-muted-foreground leading-snug">
            支持自动发现系统 PATH、Chocolatey、Winget、Scoop 及程序目录 tools/ffmpeg。
          </p>
        </div>

        {env && !env.ffmpegReady && (
          <div className="space-y-1.5">
            <div className="rounded-xs border border-border bg-secondary/40 px-2 py-1 ide-mono text-[10.5px] text-muted-foreground select-text break-all">
              winget install Gyan.FFmpeg
            </div>
            <button
              type="button"
              onClick={() => bridge.call('shell.openUrl', { url: 'https://www.gyan.dev/ffmpeg/builds/' })}
              className="inline-flex h-6.5 w-full items-center justify-center gap-1.5 rounded-xs border border-border bg-secondary text-foreground text-[11.5px] hover:bg-accent cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              <span>下载 Windows FFmpeg 构建包</span>
            </button>
          </div>
        )}
      </div>

      <div className="border-b border-border bg-secondary px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        Resolved Paths
      </div>
      <div className="divide-y divide-border/40 text-[11px] ide-mono select-text">
        {env?.bundledPythonPath && (
          <div className="px-2.5 py-1.5">
            <div className="text-muted-foreground">Bundled Python ({env.bundledPythonReady ? 'Ready' : 'Incomplete'})</div>
            <div className="break-all text-emerald-400">{env.bundledPythonPath}</div>
          </div>
        )}
        <div className="px-2.5 py-1.5">
          <div className="text-muted-foreground">Active Python</div>
          <div className="break-all">{env?.activePythonPath ?? '-'}</div>
        </div>
        <div className="px-2.5 py-1.5">
          <div className="text-muted-foreground">App Venv</div>
          <div className="break-all">{env?.appVenvPath ?? '-'}</div>
        </div>
        <div className="px-2.5 py-1.5">
          <div className="text-muted-foreground">vgmstream-cli</div>
          <div className="break-all">{env?.vgmstreamPath ?? 'Missing'}</div>
        </div>
        <div className="px-2.5 py-1.5">
          <div className="text-muted-foreground">FFmpeg {env?.ffmpegVersion ? `(${env.ffmpegVersion})` : ''}</div>
          <div className={`break-all ${env?.ffmpegReady ? 'text-emerald-400' : 'text-muted-foreground'}`}>
            {env?.ffmpegPath ?? 'Not detected'}
          </div>
        </div>
        <div className="px-2.5 py-1.5">
          <div className="text-muted-foreground">FFprobe</div>
          <div className="break-all">{env?.ffprobePath ?? 'Not detected'}</div>
        </div>
        <div className="px-2.5 py-1.5">
          <div className="text-muted-foreground">Worker Entry</div>
          <div className="break-all">{env?.workerScriptPath ?? 'Missing'}</div>
        </div>
      </div>
    </div>
  );
}
