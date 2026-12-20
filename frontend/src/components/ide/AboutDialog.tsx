import { useEffect, useState } from 'react';
import { Boxes, Copy, ExternalLink, FileText, FolderOpen, Scale } from 'lucide-react';
import { toast } from 'sonner';
import { ModalDialog } from '@/components/ui/modal-dialog';
import { bridge, type AboutInfo } from '@/lib/bridge';
import { useUnpackerStore } from '@/store/useUnpackerStore';

interface AboutDialogProps {
  open: boolean;
  onClose: () => void;
}

export function AboutDialog({ open, onClose }: AboutDialogProps) {
  const { env, workspace } = useUnpackerStore();
  const [info, setInfo] = useState<AboutInfo | null>(null);
  const [showNotices, setShowNotices] = useState(false);

  useEffect(() => {
    if (!open) {
      setShowNotices(false);
      return;
    }
    if (!bridge.isHosted) return;
    bridge
      .call<AboutInfo>('app.getAboutInfo')
      .then(setInfo)
      .catch(() => setInfo(null));
  }, [open]);

  const dpiPercent = typeof window !== 'undefined' ? Math.round((window.devicePixelRatio || 1) * 100) : 100;

  function copyDiagnostics() {
    const lines = [
      `App: ${info?.appName ?? 'UnityBundleUnpacker'} v${info?.version ?? '-'}`,
      `Edition: ${info?.edition ?? '-'}`,
      `OS: ${info?.osVersion ?? navigator.userAgent} (${info?.architecture ?? 'x64'})`,
      `Display DPI: ${dpiPercent}%`,
      `.NET Runtime: ${info?.dotnetVersion ?? '-'}`,
      `WebView2: ${info?.webView2Version ?? '-'}`,
      `Python: ${env?.activePythonPath ?? 'N/A'} (UnityPy ${env?.unityPyVersion ?? 'N/A'})`,
      `vgmstream: ${env?.vgmstreamReady ? env.vgmstreamPath : 'Not Ready'}`,
      `FFmpeg: ${env?.ffmpegReady ? `${env.ffmpegVersion ?? 'OK'} (${env.ffmpegPath ?? ''})` : 'Not Ready'}${env?.ffprobeReady ? ' + FFprobe' : ''}`,
      `Workspace: ${workspace?.rootDir ?? '(None)'}`,
    ];
    navigator.clipboard?.writeText(lines.join('\n')).then(() => toast.success('已复制运行环境诊断信息'));
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="关于 UnityBundleUnpacker"
      subtitle="通用 Unity AssetBundle 与 Wwise 音频解包工具"
      widthClass="w-[560px]"
    >
      <div className="space-y-4 text-[12px]">
        {/* Header Identity */}
        <div className="flex items-start gap-3 rounded-xs border border-border bg-secondary/45 p-3">
          <div className="grid h-11 w-11 shrink-0 place-items-center rounded-sm border border-primary/40 bg-primary/15 text-[var(--ide-focus)]">
            <Boxes className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-semibold text-foreground">
                {info?.appName ?? 'UnityBundleUnpacker'}
              </span>
              <span className="rounded-xs border border-primary/40 bg-primary/15 px-1.5 py-0.5 ide-mono text-[10.5px] font-medium text-[var(--ide-focus)]">
                v{info?.version ?? '-'}
              </span>
              {info?.edition && (
                <span className="rounded-xs border border-border bg-card px-1.5 py-0.5 text-[10.5px] text-muted-foreground">
                  {info.edition}
                </span>
              )}
            </div>
            <p className="m-0 text-[11.5px] text-muted-foreground leading-relaxed">
              支持递归目录、单包、ZIP、Wwise 音频（.bnk / .pck / .wem）与 CRIWARE USM 视频（.usm）解包，具备混淆头剥离、跨包 CAB 链式依赖还原、SpriteDicing 加速与 WAV / MP4 / 透明 WebM 批量转码。
            </p>
          </div>
        </div>

        {/* Runtime Info Table */}
        <div className="rounded-xs border border-border overflow-hidden">
          <div className="border-b border-border bg-secondary px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">
            运行环境与版本信息
          </div>
          <div className="divide-y divide-border/60">
            <InfoRow label="操作系统" value={`${info?.osVersion ?? 'Windows'} (${info?.architecture ?? 'X64'})`} />
            <InfoRow label="显示缩放 (DPI)" value={`${dpiPercent}% (PerMonitorV2)`} />
            <InfoRow label=".NET 运行时" value={info?.dotnetVersion ?? '.NET 10'} />
            <InfoRow label="WebView2 运行时" value={info?.webView2Version ?? '-'} />
            <InfoRow
              label="Python / UnityPy"
              value={
                env?.readyToUnpack
                  ? `UnityPy ${env.unityPyVersion ?? '-'} (${env.bundledPythonReady ? '内置嵌入式 Python' : env.activePythonPath ?? ''})`
                  : '未就绪'
              }
            />
            <InfoRow
              label="Wwise 解码引擎"
              value={env?.vgmstreamReady ? `vgmstream-cli (${env.vgmstreamPath ?? 'OK'})` : '未检测到'}
            />
            <InfoRow
              label="FFmpeg / FFprobe"
              value={
                env?.ffmpegReady
                  ? `FFmpeg ${env.ffmpegVersion ?? 'OK'}${env.ffprobeReady ? ' + FFprobe' : ''} (${env.ffmpegPath ?? ''})`
                  : info?.ffmpegReady
                    ? `FFmpeg ${info.ffmpegVersion ?? 'OK'}${info.ffprobeReady ? ' + FFprobe' : ''}`
                    : '未检测到（可选，用于 CRI USM 转码）'
              }
            />
            <InfoRow label="开源许可证" value={`${info?.license ?? 'MIT'} License`} />
          </div>
        </div>

        {/* Third-party notices toggle */}
        {info?.thirdPartyNotices && (
          <div className="rounded-xs border border-border overflow-hidden">
            <button
              type="button"
              onClick={() => setShowNotices((v) => !v)}
              className="flex w-full items-center justify-between bg-secondary px-2.5 py-1.5 text-[11.5px] font-medium text-foreground hover:bg-accent cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Scale className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <span>第三方开源组件许可声明 (THIRD_PARTY_NOTICES)</span>
              </span>
              <span className="text-[11px] text-muted-foreground">{showNotices ? '收起' : '展开'}</span>
            </button>
            {showNotices && (
              <pre
                className="m-0 max-h-44 scroller-y p-2.5 ide-mono text-[10.5px] leading-snug text-foreground/85 whitespace-pre-wrap break-words select-text border-t border-border"
                style={{ backgroundColor: 'var(--ide-bg)' }}
              >
                {info.thirdPartyNotices}
              </pre>
            )}
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={copyDiagnostics}
              className="inline-flex h-7 items-center gap-1.5 rounded-xs border border-border bg-secondary px-2.5 text-[11.5px] text-foreground hover:bg-accent cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>复制诊断信息</span>
            </button>
            {info?.baseDirectory && (
              <button
                type="button"
                onClick={() => bridge.call('shell.openPath', { path: info.baseDirectory })}
                className="inline-flex h-7 items-center gap-1.5 rounded-xs border border-border bg-secondary px-2.5 text-[11.5px] text-foreground hover:bg-accent cursor-pointer"
              >
                <FolderOpen className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                <span>程序目录</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                bridge.call('shell.openUrl', {
                  url: info?.repositoryUrl ?? 'https://github.com/higashitaniyume/UnityBundleUnpacker',
                })
              }
              className="inline-flex h-7 items-center gap-1.5 rounded-xs border border-border bg-secondary px-2.5 text-[11.5px] text-foreground hover:bg-accent cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
              <span>GitHub</span>
            </button>
            <button
              type="button"
              onClick={() =>
                bridge.call('shell.openUrl', {
                  url: info?.releasesUrl ?? 'https://github.com/higashitaniyume/UnityBundleUnpacker/releases',
                })
              }
              className="inline-flex h-7 items-center gap-1.5 rounded-xs border border-border bg-secondary px-2.5 text-[11.5px] text-foreground hover:bg-accent cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span>检查新版本</span>
            </button>
          </div>

          <button
            type="button"
            autoFocus
            onClick={onClose}
            className="inline-flex h-7 items-center rounded-xs bg-primary px-3.5 text-[11.5px] font-medium text-primary-foreground hover:opacity-90 cursor-pointer"
          >
            确定
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 px-2.5 py-1.5 text-[11.5px]">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="min-w-0 flex-1 ide-mono text-right text-foreground break-all select-text">{value}</span>
    </div>
  );
}
