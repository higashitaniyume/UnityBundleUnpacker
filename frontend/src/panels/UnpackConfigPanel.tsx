import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { EXPORT_TYPE_PRESETS } from '@/lib/bundleOutputs';
import { ALL_EXPORT_TYPES, useUnpackerStore } from '@/store/useUnpackerStore';

export function UnpackConfigPanel() {
  const {
    settings,
    plugins,
    decryptPluginPath,
    scanning,
    unpacking,
    decodingAudio,
    decodingVideo,
    env,
    patchSettings,
    toggleExportType,
    setExportTypes,
    setDecryptPluginPath,
  } = useUnpackerStore();

  const disabled = scanning || unpacking || decodingAudio || decodingVideo;

  return (
    <div className="h-full scroller-y bg-card text-foreground divide-y divide-border text-[12px]">
      <PropSection title={`导出资产类型 (${settings.exportTypes.length}/${ALL_EXPORT_TYPES.length})`}>
        <div className="flex flex-wrap items-center gap-1 border-b border-border/50 px-2.5 py-1.5 bg-secondary/25">
          {EXPORT_TYPE_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={disabled}
              onClick={() => setExportTypes([...p.keys])}
              className="h-5 rounded-xs border border-border bg-card px-1.5 text-[10.5px] text-foreground hover:bg-accent disabled:opacity-40 cursor-pointer"
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            disabled={disabled}
            onClick={() => setExportTypes([])}
            className="h-5 rounded-xs border border-border bg-card px-1.5 text-[10.5px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40 cursor-pointer"
          >
            清空
          </button>
        </div>
        <div className="grid grid-cols-1 gap-y-1.5 px-2.5 py-2">
          {ALL_EXPORT_TYPES.map((t) => {
            const checked = settings.exportTypes.includes(t.key);
            return (
              <label key={t.key} className="flex items-center gap-2 cursor-pointer select-none min-w-0">
                <Checkbox checked={checked} onCheckedChange={() => toggleExportType(t.key)} disabled={disabled} />
                <span className="truncate">{t.label}</span>
                <span className="ml-auto ide-mono text-[10.5px] text-muted-foreground shrink-0">{t.ext}</span>
              </label>
            );
          })}
        </div>
      </PropSection>

      <PropSection title="Wwise 音频管线">
        <PropRow label="自动解码 Wwise (.bnk/.pck/.wem → .wav)">
          <input
            type="checkbox"
            checked={settings.decodeWwiseAudio}
            onChange={(e) => patchSettings({ decodeWwiseAudio: e.target.checked })}
            disabled={disabled}
          />
        </PropRow>
        <PropRow label="单遍输出不循环 (vgmstream -i)">
          <input
            type="checkbox"
            checked={settings.ignoreAudioLoops}
            onChange={(e) => patchSettings({ ignoreAudioLoops: e.target.checked })}
            disabled={disabled || !settings.decodeWwiseAudio}
          />
        </PropRow>
        <PropRow label="同时解码源目录中的独立音频文件">
          <input
            type="checkbox"
            checked={settings.includeLooseAudio}
            onChange={(e) => patchSettings({ includeLooseAudio: e.target.checked })}
            disabled={disabled}
          />
        </PropRow>
      </PropSection>

      <PropSection title="CRI USM 视频管线">
        <PropRow label="自动转码 USM → VideoClip/Decoded">
          <input
            type="checkbox"
            checked={settings.decodeUsmVideo}
            onChange={(e) => patchSettings({ decodeUsmVideo: e.target.checked })}
            disabled={disabled}
          />
        </PropRow>
        <div className="border-t border-border/50 px-2.5 py-2 space-y-2">
          <fieldset disabled={disabled || !settings.decodeUsmVideo} className="space-y-1.5 border-0 p-0 m-0 min-w-0">
            <legend className="text-[11px] text-muted-foreground mb-1">导出视频格式</legend>
            {(
              [
                { value: 'auto', label: '自动（透明双流→WebM / 普通→MP4）' },
                { value: 'mp4', label: '统一导出 MP4（H.264 通用播放）' },
                { value: 'webm', label: '强制透明 WebM（VP9 yuva420p）' },
              ] as const
            ).map((opt) => (
              <label key={opt.value} className="flex items-center gap-2 text-[11.5px] cursor-pointer select-none min-w-0">
                <input
                  type="radio"
                  name="cfg-usm-format"
                  value={opt.value}
                  checked={settings.usmOutputFormat === opt.value}
                  onChange={() => patchSettings({ usmOutputFormat: opt.value })}
                />
                <span className="min-w-0 flex-1 leading-snug">{opt.label}</span>
              </label>
            ))}
          </fieldset>
        </div>
        <PropRow label="同时转码源目录中的独立 .usm 文件">
          <input
            type="checkbox"
            checked={settings.includeLooseVideo}
            onChange={(e) => patchSettings({ includeLooseVideo: e.target.checked })}
            disabled={disabled}
          />
        </PropRow>
        <div className="border-t border-border/50 px-2.5 py-2 space-y-1">
          <label htmlFor="cfg-usm-key" className="block text-[11px] text-muted-foreground">
            64 位 CRI 解密密钥（未加密 USM 留空）
          </label>
          <input
            id="cfg-usm-key"
            type="text"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby="cfg-usm-key-hint"
            className="h-6.5 w-full rounded-xs border border-border bg-muted px-1.5 ide-mono text-[11px] text-foreground"
            value={settings.usmDecryptKey ?? ''}
            onChange={(e) => patchSettings({ usmDecryptKey: e.target.value.trim() || null })}
            placeholder="例如 0x0011223344556677"
            disabled={disabled || !settings.decodeUsmVideo}
          />
          <p id="cfg-usm-key-hint" className="text-[10.5px] text-muted-foreground leading-snug">
            {env?.ffmpegReady
              ? `FFmpeg 已就绪 (${env.ffmpegVersion ?? 'OK'})，支持自动检测 @SFV + @ALP 双流透明视频。`
              : '提示：尚未检测到 FFmpeg，解包仍会提取原始 .usm 至 VideoClip/CRI_USM/。'}
          </p>
        </div>
      </PropSection>

      <PropSection title="并发与输出策略">
        <PropRow label="Python 并发 Worker">
          <div className="flex items-center gap-1.5">
            <input
              type="range"
              min={1}
              max={16}
              value={settings.maxWorkers}
              onChange={(e) => patchSettings({ maxWorkers: Number(e.target.value) })}
              disabled={disabled}
              className="w-24"
            />
            <span className="ide-mono w-5 text-right">{settings.maxWorkers}</span>
          </div>
        </PropRow>
        <PropRow label="PNG 压缩等级 (1 快 · 6 小)">
          <div className="flex items-center gap-1.5">
            <input
              type="range"
              min={1}
              max={6}
              value={settings.pngCompressionLevel}
              onChange={(e) => patchSettings({ pngCompressionLevel: Number(e.target.value) })}
              disabled={disabled}
              className="w-24"
            />
            <span className="ide-mono w-5 text-right">{settings.pngCompressionLevel}</span>
          </div>
        </PropRow>
        <PropRow label="保留去头后的标准 Bundle">
          <input
            type="checkbox"
            checked={settings.keepStrippedBundles}
            onChange={(e) => patchSettings({ keepStrippedBundles: e.target.checked })}
            disabled={disabled}
          />
        </PropRow>
        <PropRow label="网络盘自动缓存到本地 SSD 再解包">
          <input
            type="checkbox"
            checked={settings.stageLocallyIfNetworkDrive}
            onChange={(e) => patchSettings({ stageLocallyIfNetworkDrive: e.target.checked })}
            disabled={disabled}
          />
        </PropRow>
        <PropRow label="单包解包自动补全同目录链式依赖">
          <input
            type="checkbox"
            checked={settings.autoResolveSingleBundleDeps}
            onChange={(e) => patchSettings({ autoResolveSingleBundleDeps: e.target.checked })}
            disabled={disabled}
          />
        </PropRow>
      </PropSection>

      <PropSection title="去混淆与自定义解密插件">
        <div className="space-y-1.5 px-2.5 py-2">
          <label htmlFor="cfg-decrypt-plugin" className="block text-[11px] text-muted-foreground">
            Python 解密插件 (python/plugins/*.py)
          </label>
          <select
            id="cfg-decrypt-plugin"
            className="h-6.5 w-full rounded-xs border border-border bg-muted px-1.5 text-[11.5px] text-foreground"
            value={decryptPluginPath}
            onChange={(e) => setDecryptPluginPath(e.target.value)}
            disabled={disabled}
          >
            <option value="">自动检测并剥离 UnityFS / UnityWeb 混淆头</option>
            {plugins.map((p) => (
              <option key={p.fullPath} value={p.fullPath}>
                {p.displayName} ({p.fileName})
              </option>
            ))}
          </select>
        </div>
      </PropSection>
    </div>
  );
}

function PropSection({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-1 bg-secondary px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground cursor-pointer"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
        <span>{title}</span>
      </button>
      {open && <div>{children}</div>}
    </div>
  );
}

function PropRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 border-t border-border/50 px-2.5 py-1.5 hover:bg-accent/50">
      <span className="text-[11.5px] text-foreground/90 leading-snug">{label}</span>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
