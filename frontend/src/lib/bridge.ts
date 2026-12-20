export interface RecentInputEntry {
  path: string;
  kind: 'folder' | 'bundle' | 'zip' | 'audio' | 'video' | 'workspace' | string;
  lastOpenedUtc: string;
  bundleCount?: number | null;
  outputDir?: string | null;
}

export interface RecentWorkspaceEntry {
  rootDir: string;
  name: string;
  lastOpenedUtc: string;
  lastInputPath?: string | null;
}

export interface WorkspaceUnpackConfig {
  exportTypes: string[];
  maxWorkers: number;
  pngCompressionLevel: number;
  keepStrippedBundles: boolean;
  decodeWwiseAudio: boolean;
  ignoreAudioLoops: boolean;
  stageLocallyIfNetworkDrive: boolean;
  includeLooseAudio: boolean;
  decodeUsmVideo: boolean;
  usmOutputFormat: 'auto' | 'mp4' | 'webm' | string;
  includeLooseVideo: boolean;
  usmDecryptKey: string | null;
  autoResolveSingleBundleDeps: boolean;
  decryptPluginPath: string | null;
}

export interface WorkspaceLastRunSnapshot {
  completedUtc: string;
  taskKind: string;
  cancelled: boolean;
  elapsedSeconds: number;
  bundlesProcessed: number;
  bundlesTotal: number;
  exportedTotal: number;
  audioDecoded: number;
  errorCount: number;
  logFileName: string | null;
}

export interface WorkspaceManifest {
  schemaVersion: number;
  name: string;
  createdUtc: string;
  updatedUtc: string;
  inputPath: string | null;
  outputSubdir: string;
  logsSubdir: string;
  cacheSubdir: string;
  config: WorkspaceUnpackConfig;
  lastRun: WorkspaceLastRunSnapshot | null;
}

export interface WorkspaceInfo {
  rootDir: string;
  manifestPath: string;
  outputDir: string;
  logsDir: string;
  cacheDir: string;
  manifest: WorkspaceManifest;
}

export interface WorkspaceDirectoryCheck {
  path: string;
  exists: boolean;
  isEmpty: boolean;
  isExistingWorkspace: boolean;
  existingManifestPath: string | null;
  entryCount: number;
  suggestedSubfolderName: string;
}

export interface WorkspacePromoteResult {
  workspace: WorkspaceInfo;
  deferred: boolean;
  migratedFiles: number;
  migratedBytes: number;
  sourceDeleted: boolean;
}

export interface WorkspacePromotedEvent {
  workspace: WorkspaceInfo;
  migratedFiles: number;
  migratedBytes: number;
  sourceDeleted: boolean;
}

export interface AboutInfo {
  appName: string;
  version: string;
  edition: string;
  dotnetVersion: string;
  osVersion: string;
  architecture: string;
  webView2Version: string;
  baseDirectory: string;
  appDataRoot: string;
  repositoryUrl: string;
  releasesUrl: string;
  license: string;
  thirdPartyNotices: string;
  ffmpegReady?: boolean;
  ffmpegVersion?: string | null;
  ffmpegPath?: string | null;
  ffprobeReady?: boolean;
}

export interface PathInspectResult {
  exists: boolean;
  isDirectory: boolean;
  isFile: boolean;
  kind: 'folder' | 'bundle' | 'zip' | 'audio' | 'video' | 'workspace' | 'unknown';
  name: string;
  parentDir: string | null;
  sizeBytes: number;
  fullPath: string;
}

export interface LaunchContext {
  initialInputPath: string | null;
  initialWorkspacePath?: string | null;
  initialView?: string | null;
}

export interface WindowStatePayload {
  state: 'normal' | 'maximized' | 'minimized';
  isMaximized: boolean;
  active?: boolean;
}

export interface AppSettings {
  theme: 'auto' | 'dark' | 'light';
  customPythonPath: string | null;
  useSystemPythonDirectly: boolean;
  customFfmpegPath: string | null;
  pipMirror: string;
  maxWorkers: number;
  pngCompressionLevel: number;
  keepStrippedBundles: boolean;
  decodeWwiseAudio: boolean;
  ignoreAudioLoops: boolean;
  stageLocallyIfNetworkDrive: boolean;
  includeLooseAudio: boolean;
  decodeUsmVideo: boolean;
  usmOutputFormat: 'auto' | 'mp4' | 'webm';
  includeLooseVideo: boolean;
  usmDecryptKey: string | null;
  autoResolveSingleBundleDeps: boolean;
  lastWorkspaceDir: string | null;
  lastInputPath: string | null;
  lastOutputDir: string | null;
  recentWorkspaces: RecentWorkspaceEntry[];
  recentInputs: RecentInputEntry[];
  exportTypes: string[];
}

export interface CatalogAssetEntry {
  primaryKey: string;
  resourceType: string;
  internalId: string;
}

export interface BundleFileEntry {
  id: string;
  sourcePath: string;
  relativePath: string;
  fileName: string;
  fileSize: number;
  headerOffset: number;
  strippedPrefixHex: string | null;
  strippedPrefixAscii: string | null;
  magic: string;
  unityVersion: string | null;
  fromZip: boolean;
  zipEntryPath: string | null;
  cabNames: string[];
  externalCabRefs: string[];
  directDependencyIds: string[];
  transitiveDependencyIds: string[];
  missingCabRefs: string[];
  catalogEntries: CatalogAssetEntry[];
}

export interface LooseAudioEntry {
  sourcePath: string;
  relativePath: string;
  fileName: string;
  extension: string;
  fileSize: number;
}

export interface LooseVideoEntry {
  sourcePath: string;
  relativePath: string;
  fileName: string;
  extension: string;
  fileSize: number;
}

export interface ScanResult {
  inputPath: string;
  isZipInput: boolean;
  isSlowOrNetworkDrive: boolean;
  driveWarning: string;
  totalBundles: number;
  totalBundleBytes: number;
  obfuscatedBundleCount: number;
  detectedPrefixes: Record<string, number>;
  unityVersions: Record<string, number>;
  catalogCount: number;
  chainedBundleCount: number;
  missingExternalCabCount: number;
  looseAudioCount: number;
  looseVideoCount?: number;
  scanElapsedSeconds: number;
  bundles: BundleFileEntry[];
  looseAudioFiles: LooseAudioEntry[];
  looseVideoFiles?: LooseVideoEntry[];
  catalogPaths: string[];
  warnings: string[];
}

export interface UnpackProgressEvent {
  phase: string;
  completed: number;
  total: number;
  exportedFiles: number;
  errorCount: number;
  elapsedSeconds: number;
  currentItem: string | null;
  message: string | null;
  processedBytes?: number;
  totalBytes?: number;
  activeWorkers?: number;
  activeItems?: string[] | null;
  detail?: string | null;
}

export interface AudioDecodeResult {
  cancelled: boolean;
  elapsedSeconds: number;
  decodedOk: number;
  failed: number;
  outputFolder: string;
  tracks: AudioTrackManifestEntry[];
}

export interface UsmProbeInfo {
  valid: boolean;
  error: string | null;
  codedWidth: number;
  codedHeight: number;
  displayWidth: number;
  displayHeight: number;
  frameRate: number;
  totalFrames: number;
  durationSeconds: number;
  videoCodec: string;
  hasAlpha: boolean;
  audioStreamCount: number;
  audioCodec: string | null;
  isEncrypted: boolean;
  fileSize: number;
}

export interface VideoTranscodeManifestEntry {
  sourceUsmFile: string;
  outputRelativePath: string;
  format: string;
  outputBytes: number;
  success: boolean;
  width: number;
  height: number;
  frameRate: number;
  hasAlpha: boolean;
  hasAudio: boolean;
  error: string | null;
}

export interface VideoDecodeResult {
  cancelled: boolean;
  elapsedSeconds: number;
  decodedOk: number;
  failed: number;
  outputFolder: string;
  tracks: VideoTranscodeManifestEntry[];
}

export interface UnpackError {
  stage: string;
  bundle: string;
  assetType: string | null;
  pathId: string | null;
  message: string;
}

export interface AudioTrackManifestEntry {
  sourceBankOrFile: string;
  wemId: number | null;
  eventNames: string[];
  outputRelativePath: string;
  outputBytes: number;
  success: boolean;
  sampleRate: string | null;
  channels: string | null;
  encoding: string | null;
  duration: string | null;
  error: string | null;
}

export interface UnpackSummary {
  inputPath: string;
  outputDir: string;
  cancelled: boolean;
  elapsedSeconds: number;
  bundlesTotal: number;
  bundlesProcessed: number;
  bundlesFailed: number;
  chainedBundlesResolved: number;
  audioTracksDecoded: number;
  audioTracksFailed: number;
  exportedCounts: Record<string, number>;
  skippedCounts: Record<string, number>;
  allUnityObjectTypes: Record<string, number>;
  errorCount: number;
  errors: UnpackError[];
  audioTracks: AudioTrackManifestEntry[];
  missingExternalCabCount?: number;
  missingCabSummary?: string[] | null;
  exportTypesUsed?: string[] | null;
  videosDecoded?: number;
  videosFailed?: number;
  videoTracks?: VideoTranscodeManifestEntry[] | null;
}

export interface PythonCandidate {
  executablePath: string;
  version: string;
  is64Bit: boolean;
  hasUnityPy: boolean;
  unityPyVersion: string | null;
  hasPillow: boolean;
  source: string;
}

export interface EnvStatus {
  systemPythonFound: boolean;
  selectedSystemPython: PythonCandidate | null;
  detectedPythons: PythonCandidate[];
  appVenvPath: string;
  appVenvPythonPath: string;
  appVenvReady: boolean;
  activePythonPath: string | null;
  unityPyVersion: string | null;
  pillowReady: boolean;
  vgmstreamReady: boolean;
  vgmstreamPath: string | null;
  workerScriptPath: string | null;
  readyToUnpack: boolean;
  statusMessage: string;
  bundledPythonReady?: boolean;
  bundledPythonPath?: string | null;
  ffmpegReady?: boolean;
  ffmpegPath?: string | null;
  ffmpegVersion?: string | null;
  ffprobeReady?: boolean;
  ffprobePath?: string | null;
  ffmpegHasLibx264?: boolean;
  ffmpegHasLibvpxVp9?: boolean;
}

export interface DecryptPluginInfo {
  fileName: string;
  fullPath: string;
  displayName: string;
  description: string;
}

export interface OutputFileItem {
  relativePath: string;
  name: string;
  category: string;
  extension: string;
  sizeBytes: number;
  previewKind: 'image' | 'audio' | 'video' | 'text' | 'binary';
}

export interface BundleOutputRecord {
  bundleId: string;
  sourcePath: string;
  relativePath: string;
  bundleName: string;
  lastUnpackedUtc: string;
  exportTypesUsed: string[];
  exportedCount: number;
  exportedCounts: Record<string, number>;
  objectTypes: Record<string, number>;
  outputDirs: string[];
  outputFiles: string[];
  outputFilesTruncated: boolean;
}

export interface BundleOutputIndex {
  schemaVersion: number;
  updatedUtc: string;
  bundles: BundleOutputRecord[];
}

declare global {
  interface Window {
    chrome?: {
      webview?: {
        postMessage(msg: unknown): void;
        postMessageWithAdditionalObjects?: (msg: unknown, additionalObjects: unknown[]) => void;
        addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
      };
    };
  }
}

type Pending = { resolve: (value: unknown) => void; reject: (err: Error) => void };
type EventHandler = (data: unknown) => void;

class HostBridge {
  private seq = 1;
  private pending = new Map<string, Pending>();
  private listeners = new Map<string, Set<EventHandler>>();
  private initialized = false;

  private ensureInit() {
    if (this.initialized) return;
    this.initialized = true;
    const wv = window.chrome?.webview;
    if (!wv) return;
    wv.addEventListener('message', (ev) => {
      const msg = (typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data) as Record<string, unknown>;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'response' && typeof msg.id === 'string') {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(String(msg.error)));
        else p.resolve(msg.result);
      } else if (msg.type === 'event' && typeof msg.event === 'string') {
        const set = this.listeners.get(msg.event);
        if (set) {
          for (const fn of set) fn(msg.data);
        }
      }
    });
  }

  get isHosted(): boolean {
    return Boolean(window.chrome?.webview);
  }

  call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.ensureInit();
    const wv = window.chrome?.webview;
    if (!wv) {
      return Promise.reject(new Error('请在 WPF WebView2 桌面端内运行此界面。'));
    }
    const id = `req_${this.seq++}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      wv.postMessage({ id, method, params });
    });
  }

  postFileDrop(files: File[]): boolean {
    const wv = window.chrome?.webview;
    if (!wv?.postMessageWithAdditionalObjects || files.length === 0) return false;
    wv.postMessageWithAdditionalObjects({ type: 'fileDrop' }, files);
    return true;
  }

  on(event: string, handler: EventHandler): () => void {
    this.ensureInit();
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }
}

export const bridge = new HostBridge();

export function previewUrl(relativePath: string): string {
  const encoded = relativePath.split('/').map((s) => encodeURIComponent(s)).join('/');
  return `https://preview.unpacker.localhost/${encoded}`;
}
