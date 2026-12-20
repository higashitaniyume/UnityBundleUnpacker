import { Cpu, ExternalLink, FolderOpen, RefreshCw } from 'lucide-react';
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
          <div className="text-muted-foreground">Worker Entry</div>
          <div className="break-all">{env?.workerScriptPath ?? 'Missing'}</div>
        </div>
      </div>
    </div>
  );
}
