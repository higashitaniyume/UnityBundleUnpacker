import { create } from 'zustand';
import { toast } from 'sonner';
import {
  bridge,
  type AppSettings,
  type AudioDecodeResult,
  type BundleFileEntry,
  type BundleOutputIndex,
  type BundleOutputRecord,
  type DecryptPluginInfo,
  type EnvStatus,
  type LaunchContext,
  type OutputFileItem,
  type PathInspectResult,
  type RecentInputEntry,
  type RecentWorkspaceEntry,
  type ScanResult,
  type UnpackProgressEvent,
  type UnpackSummary,
  type VideoDecodeResult,
  type WindowStatePayload,
  type WorkspaceInfo,
  type WorkspacePromotedEvent,
  type WorkspacePromoteResult,
  type WorkspaceUnpackConfig,
} from '@/lib/bridge';
import {
  ALL_EXPORT_TYPE_KEYS,
  buildBundleOutputLookup,
  findBundleOutputRecord,
  findCommonParentFolder,
  findExcludedObjectTypes,
  matchBundleOutputFiles,
} from '@/lib/bundleOutputs';
import { suggestOutputDir } from '@/lib/utils';

export interface ConsoleLogEntry {
  id: number;
  time: string;
  level: 'info' | 'ok' | 'warn' | 'err';
  source: string;
  message: string;
}

export const ALL_EXPORT_TYPES = [
  { key: 'Texture2D', label: 'Texture2D', ext: '.png' },
  { key: 'Sprite', label: 'Sprite / Diced', ext: '.png' },
  { key: 'Audio', label: 'Audio (Wwise / FSB5)', ext: '.wav' },
  { key: 'VideoClip', label: 'VideoClip / CRI USM', ext: '.mp4/.webm/.usm' },
  { key: 'TextAsset', label: 'TextAsset', ext: '.bytes/.txt' },
  { key: 'Font', label: 'Font', ext: '.ttf/.otf' },
  { key: 'Mesh', label: 'Mesh', ext: '.obj' },
  { key: 'Cubemap', label: 'Cubemap', ext: '.png' },
  { key: 'Shader', label: 'Shader', ext: '.shader' },
  { key: 'AnimationClip', label: 'AnimationClip', ext: '.json' },
  { key: 'Material', label: 'Material', ext: '.json' },
] as const;

export const SINGLE_FILE_FILTER =
  'Unity Bundle / 音频 / CRI USM / 压缩包 (*.bundle;*.ab;*.unity3d;*.assets;*.zip;*.bnk;*.pck;*.wem;*.usm)|*.bundle;*.ab;*.unity3d;*.assets;*.zip;*.bnk;*.pck;*.wem;*.usm|所有文件（含无后缀 __data）(*.*)|*.*';

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'auto',
  customPythonPath: null,
  useSystemPythonDirectly: false,
  customFfmpegPath: null,
  pipMirror: 'tsinghua',
  maxWorkers: 8,
  pngCompressionLevel: 3,
  keepStrippedBundles: false,
  decodeWwiseAudio: true,
  ignoreAudioLoops: true,
  stageLocallyIfNetworkDrive: true,
  includeLooseAudio: true,
  decodeUsmVideo: true,
  usmOutputFormat: 'auto',
  includeLooseVideo: true,
  usmDecryptKey: null,
  autoResolveSingleBundleDeps: true,
  lastWorkspaceDir: null,
  lastInputPath: null,
  lastOutputDir: null,
  recentWorkspaces: [],
  recentInputs: [],
  exportTypes: ALL_EXPORT_TYPES.map((t) => t.key),
};

let logSeq = 1;
let jumpSeq = 1;
function nowTime(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

let saveTimer: number | null = null;
function schedulePersist(settings: AppSettings) {
  if (!bridge.isHosted) return;
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    bridge.call('settings.save', settings as unknown as Record<string, unknown>).catch(() => {});
  }, 300);
}

let wsSaveTimer: number | null = null;
function scheduleWorkspacePersist(payload: { inputPath?: string | null; config?: WorkspaceUnpackConfig }) {
  if (!bridge.isHosted) return;
  if (wsSaveTimer !== null) window.clearTimeout(wsSaveTimer);
  wsSaveTimer = window.setTimeout(() => {
    bridge.call('workspace.save', payload as Record<string, unknown>).catch(() => {});
  }, 350);
}

function buildWorkspaceConfig(settings: AppSettings, decryptPluginPath: string): WorkspaceUnpackConfig {
  return {
    exportTypes: settings.exportTypes,
    maxWorkers: settings.maxWorkers,
    pngCompressionLevel: settings.pngCompressionLevel,
    keepStrippedBundles: settings.keepStrippedBundles,
    decodeWwiseAudio: settings.decodeWwiseAudio,
    ignoreAudioLoops: settings.ignoreAudioLoops,
    stageLocallyIfNetworkDrive: settings.stageLocallyIfNetworkDrive,
    includeLooseAudio: settings.includeLooseAudio,
    decodeUsmVideo: settings.decodeUsmVideo,
    usmOutputFormat: settings.usmOutputFormat,
    includeLooseVideo: settings.includeLooseVideo,
    usmDecryptKey: settings.usmDecryptKey || null,
    autoResolveSingleBundleDeps: settings.autoResolveSingleBundleDeps,
    decryptPluginPath: decryptPluginPath || null,
  };
}

function upsertRecentWorkspace(
  existing: RecentWorkspaceEntry[],
  entry: RecentWorkspaceEntry
): RecentWorkspaceEntry[] {
  const key = entry.rootDir.trim().toLowerCase();
  const filtered = existing.filter((x) => x.rootDir.trim().toLowerCase() !== key);
  return [entry, ...filtered].slice(0, 10);
}

function inferKindFromPath(path: string): RecentInputEntry['kind'] {
  const lower = path.trim().toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.bnk') || lower.endsWith('.pck') || lower.endsWith('.wem')) return 'audio';
  if (lower.endsWith('.usm')) return 'video';
  return 'folder';
}

function upsertRecent(
  existing: RecentInputEntry[],
  entry: RecentInputEntry
): RecentInputEntry[] {
  const key = entry.path.trim().toLowerCase();
  const filtered = existing.filter((x) => x.path.trim().toLowerCase() !== key);
  return [entry, ...filtered].slice(0, 10);
}

interface OpenInputOptions {
  autoScan?: boolean;
  enterWorkbench?: boolean;
  outputDirOverride?: string | null;
  allowTemporary?: boolean;
}

export type WorkspaceDialogMode = 'create' | 'open-source' | 'save-session' | null;

export interface PendingOpenSource {
  path: string;
  meta: PathInspectResult | null;
  opts: OpenInputOptions;
}

export interface OutputJumpTarget {
  nonce: number;
  bundleId: string;
  bundleName: string;
  highlightPaths: string[];
  targetFolder: string | null;
  targetFilePath: string | null;
  exportedCount: number;
}

export interface OutputBundleScope {
  bundleId: string;
  bundleName: string;
  record: BundleOutputRecord;
  filterOutputTree: boolean;
}

export interface RunUnpackOptions {
  exportTypesOverride?: string[] | null;
}

interface UnpackerState {
  viewMode: 'welcome' | 'workbench';
  pendingFocusPanels: string[];
  autoScanOnSelect: boolean;
  windowMaximized: boolean;
  windowActive: boolean;

  // Modals & Active Workspace
  newWorkspaceDialogOpen: boolean;
  workspaceDialogMode: WorkspaceDialogMode;
  pendingOpenSource: PendingOpenSource | null;
  pendingWorkspaceSave: WorkspaceInfo | null;
  aboutDialogOpen: boolean;
  workspace: WorkspaceInfo | null;

  settings: AppSettings;
  inputPath: string;
  inputMeta: PathInspectResult | null;
  outputDir: string;
  decryptPluginPath: string;
  browserDir: string;

  // Navigation & selection synced across Left Trees, Center Canvas, and Right Inspector
  selectedBundleFolder: string | null;
  selectedBundleId: string | null;
  checkedBundleIds: string[];
  selectedOutputFolder: string | null;
  selectedFile: OutputFileItem | null;
  viewportMode: 'single' | 'gallery';
  inspectorTarget: 'bundle' | 'file';

  // Output browser cache & bundle provenance
  browserCategories: Record<string, number>;
  browserCategory: string;
  browserQuery: string;
  browserFiles: OutputFileItem[];
  bundleOutputs: BundleOutputRecord[];
  outputJumpTarget: OutputJumpTarget | null;
  outputBundleScope: OutputBundleScope | null;

  // Runtime environment
  env: EnvStatus | null;
  envLoading: boolean;
  plugins: DecryptPluginInfo[];
  selectedSystemPy: string;
  offlineWheelDir: string;
  venvInstalling: boolean;

  // Scan / Unpack job state
  scanning: boolean;
  scanResult: ScanResult | null;
  unpacking: boolean;
  decodingAudio: boolean;
  decodingVideo: boolean;
  progress: UnpackProgressEvent | null;
  summary: UnpackSummary | null;

  // Console logs
  consoleLogs: ConsoleLogEntry[];

  appendLog: (level: ConsoleLogEntry['level'], source: string, message: string) => void;
  clearLogs: () => void;
  setAutoScanOnSelect: (enabled: boolean) => void;
  setNewWorkspaceDialogOpen: (open: boolean) => void;
  openWorkspaceDialog: (mode: Exclude<WorkspaceDialogMode, null>) => void;
  closeWorkspaceDialog: () => void;
  continuePendingSourceAsTemporary: () => Promise<boolean>;
  setAboutDialogOpen: (open: boolean) => void;
  enterWorkbench: (focusPanel?: string) => void;
  focusPanels: (panelIds: string[]) => void;
  clearPendingFocusPanels: () => void;
  showWelcome: () => void;

  createWorkspace: (params: { targetDir: string; name?: string; subfolderName?: string }) => Promise<boolean>;
  openWorkspace: (pathOrManifestFile: string, options?: { skipAutoScan?: boolean }) => Promise<boolean>;
  promoteSessionToWorkspace: (params: {
    targetDir: string;
    name?: string;
    subfolderName?: string;
    copyExistingOutputs: boolean;
    deleteSourceAfterCopy: boolean;
  }) => Promise<boolean>;
  cancelPendingWorkspaceSave: () => Promise<void>;
  saveActiveWorkspaceNow: () => Promise<void>;
  pickWorkspaceFolderAndOpen: () => Promise<void>;
  pickWorkspaceManifestAndOpen: () => Promise<void>;
  closeWorkspace: () => Promise<void>;
  clearWorkspaceCache: () => Promise<void>;
  removeRecentWorkspace: (rootDir: string) => void;

  patchSettings: (partial: Partial<AppSettings>) => void;
  setInputPath: (path: string, autoSuggestOutput?: boolean) => void;
  setOutputDir: (dir: string) => void;
  setDecryptPluginPath: (path: string) => void;
  setBrowserDir: (dir: string) => void;
  setBrowserCategory: (cat: string) => void;
  setBrowserQuery: (q: string) => void;

  selectBundleFolder: (folder: string | null) => void;
  selectBundle: (id: string | null) => void;
  toggleCheckedBundle: (id: string) => void;
  setCheckedBundles: (ids: string[]) => void;

  selectOutputFolder: (folder: string | null) => void;
  selectFile: (file: OutputFileItem | null, openInSingleViewport?: boolean) => void;
  setViewportMode: (mode: 'single' | 'gallery') => void;
  renameSelectedFile: (newFileName: string) => Promise<boolean>;
  jumpToBundleOutputs: (bundle: BundleFileEntry, opts?: { scopeTreeOnly?: boolean }) => Promise<void>;
  setOutputBundleTreeFilter: (onlyBundle: boolean) => void;
  clearOutputBundleScope: () => void;

  setSelectedSystemPy: (path: string) => void;
  setOfflineWheelDir: (dir: string) => void;
  toggleExportType: (key: string) => void;
  setExportTypes: (keys: string[]) => void;

  openInputSource: (rawPath: string, opts?: OpenInputOptions) => Promise<boolean>;
  handleDroppedPaths: (paths: string[]) => Promise<void>;
  pickFolderAndOpen: (opts?: OpenInputOptions) => Promise<void>;
  pickSingleFileAndOpen: (opts?: OpenInputOptions) => Promise<void>;
  pickZipAndOpen: (opts?: OpenInputOptions) => Promise<void>;
  removeRecentInput: (path: string) => void;
  clearRecentInputs: () => void;

  bootstrap: () => Promise<void>;
  refreshEnv: (overridePy?: string | null, overrideUseSys?: boolean, overrideFfmpeg?: string | null) => Promise<void>;
  refreshBrowser: () => Promise<void>;
  setupVenv: () => Promise<void>;
  runScan: () => Promise<void>;
  runUnpack: (onlyBundleIds?: string[] | null, opts?: RunUnpackOptions) => Promise<void>;
  decodeAudioFiles: (
    relativePaths: string[],
    opts?: { sourceDir?: string; outputDir?: string; label?: string }
  ) => Promise<void>;
  decodeUsmFiles: (
    relativePaths: string[],
    opts?: { sourceDir?: string; outputDir?: string; format?: 'auto' | 'mp4' | 'webm'; label?: string }
  ) => Promise<void>;
  cancelUnpack: () => Promise<void>;
}

let eventsBound = false;
let pendingLogBatch: ConsoleLogEntry[] = [];
let logFlushTimer: number | null = null;

function enqueueBatchedLog(
  entry: Omit<ConsoleLogEntry, 'id'>,
  flush: (entries: ConsoleLogEntry[]) => void
) {
  pendingLogBatch.push({ ...entry, id: logSeq++ });
  if (logFlushTimer === null) {
    logFlushTimer = window.setTimeout(() => {
      logFlushTimer = null;
      if (pendingLogBatch.length === 0) return;
      const batch = pendingLogBatch;
      pendingLogBatch = [];
      flush(batch);
    }, 100);
  }
}

export const useUnpackerStore = create<UnpackerState>((set, get) => ({
  viewMode: 'welcome',
  pendingFocusPanels: [],
  autoScanOnSelect: true,
  windowMaximized: false,
  windowActive: true,

  newWorkspaceDialogOpen: false,
  workspaceDialogMode: null,
  pendingOpenSource: null,
  pendingWorkspaceSave: null,
  aboutDialogOpen: false,
  workspace: null,

  settings: DEFAULT_SETTINGS,
  inputPath: '',
  inputMeta: null,
  outputDir: '',
  decryptPluginPath: '',
  browserDir: '',

  selectedBundleFolder: null,
  selectedBundleId: null,
  checkedBundleIds: [],
  selectedOutputFolder: null,
  selectedFile: null,
  viewportMode: 'single',
  inspectorTarget: 'bundle',

  browserCategories: {},
  browserCategory: 'All',
  browserQuery: '',
  browserFiles: [],
  bundleOutputs: [],
  outputJumpTarget: null,
  outputBundleScope: null,

  env: null,
  envLoading: false,
  plugins: [],
  selectedSystemPy: '',
  offlineWheelDir: '',
  venvInstalling: false,

  scanning: false,
  scanResult: null,
  unpacking: false,
  decodingAudio: false,
  decodingVideo: false,
  progress: null,
  summary: null,

  consoleLogs: [
    { id: logSeq++, time: nowTime(), level: 'info', source: 'Workbench', message: 'UnityBundleUnpacker initialized (.NET 10 + WPF WebView2 + Dockview).' },
  ],

  appendLog: (level, source, message) => {
    set((s) => ({
      consoleLogs: [...s.consoleLogs.slice(-1999), { id: logSeq++, time: nowTime(), level, source, message }],
    }));
  },

  clearLogs: () => set({ consoleLogs: [] }),

  setAutoScanOnSelect: (enabled) => set({ autoScanOnSelect: enabled }),

  setNewWorkspaceDialogOpen: (open) =>
    set({
      newWorkspaceDialogOpen: open,
      workspaceDialogMode: open ? 'create' : null,
      ...(open ? {} : { pendingOpenSource: null }),
    }),

  openWorkspaceDialog: (mode) =>
    set({
      newWorkspaceDialogOpen: true,
      workspaceDialogMode: mode,
    }),

  closeWorkspaceDialog: () =>
    set({
      newWorkspaceDialogOpen: false,
      workspaceDialogMode: null,
      pendingOpenSource: null,
    }),

  continuePendingSourceAsTemporary: async () => {
    const pending = get().pendingOpenSource;
    set({ newWorkspaceDialogOpen: false, workspaceDialogMode: null, pendingOpenSource: null });
    if (!pending) return false;
    return await get().openInputSource(pending.path, { ...pending.opts, allowTemporary: true });
  },

  setAboutDialogOpen: (open) => set({ aboutDialogOpen: open }),

  enterWorkbench: (focusPanel) =>
    set({
      viewMode: 'workbench',
      pendingFocusPanels: focusPanel ? [focusPanel] : [],
    }),

  focusPanels: (panelIds) =>
    set({
      pendingFocusPanels: panelIds,
    }),

  clearPendingFocusPanels: () => set({ pendingFocusPanels: [] }),

  showWelcome: () => set({ viewMode: 'welcome' }),

  createWorkspace: async ({ targetDir, name, subfolderName }) => {
    if (!bridge.isHosted) return false;
    try {
      const pending = get().pendingOpenSource;
      const cfg = buildWorkspaceConfig(get().settings, get().decryptPluginPath);
      const ws = await bridge.call<WorkspaceInfo>('workspace.create', {
        targetDir,
        name: name || null,
        subfolderName: subfolderName || null,
        config: cfg,
      });
      const nextRecentWs = upsertRecentWorkspace(get().settings.recentWorkspaces ?? [], {
        rootDir: ws.rootDir,
        name: ws.manifest.name,
        lastOpenedUtc: new Date().toISOString(),
        lastInputPath: pending?.path ?? ws.manifest.inputPath,
      });
      set({
        workspace: ws,
        pendingWorkspaceSave: null,
        newWorkspaceDialogOpen: false,
        workspaceDialogMode: null,
        pendingOpenSource: null,
        inputPath: '',
        inputMeta: null,
        outputDir: ws.outputDir,
        browserDir: ws.outputDir,
        browserFiles: [],
        browserCategories: {},
        bundleOutputs: [],
        outputJumpTarget: null,
        outputBundleScope: null,
        selectedOutputFolder: null,
        selectedFile: null,
        scanResult: null,
        selectedBundleFolder: null,
        selectedBundleId: null,
        checkedBundleIds: [],
        summary: null,
        consoleLogs: [
          {
            id: logSeq++,
            time: nowTime(),
            level: 'ok',
            source: 'Workspace',
            message: `已创建并进入工作区 "${ws.manifest.name}" (${ws.rootDir})`,
          },
        ],
        viewMode: 'workbench',
        pendingFocusPanels: ['grid'],
      });
      get().patchSettings({
        lastWorkspaceDir: ws.rootDir,
        lastOutputDir: ws.outputDir,
        recentWorkspaces: nextRecentWs,
      });
      toast.success(`工作区「${ws.manifest.name}」已创建`);
      await get().refreshBrowser();

      if (pending) {
        await get().openInputSource(pending.path, { ...pending.opts, allowTemporary: true });
      }
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      get().appendLog('err', 'Workspace', msg);
      toast.error(msg);
      return false;
    }
  },

  openWorkspace: async (pathOrManifestFile, options = {}) => {
    if (!bridge.isHosted) return false;
    const cleaned = pathOrManifestFile.trim().replace(/^"+|"+$/g, '');
    if (!cleaned) return false;
    try {
      const pending = get().pendingOpenSource;
      const ws = await bridge.call<WorkspaceInfo>('workspace.open', { path: cleaned });
      const curSettings = get().settings;
      const wsCfg = ws.manifest.config;
      const mergedSettings: AppSettings = {
        ...curSettings,
        exportTypes: Array.isArray(wsCfg?.exportTypes) && wsCfg.exportTypes.length > 0 ? wsCfg.exportTypes : curSettings.exportTypes,
        maxWorkers: wsCfg?.maxWorkers ?? curSettings.maxWorkers,
        pngCompressionLevel: wsCfg?.pngCompressionLevel ?? curSettings.pngCompressionLevel,
        keepStrippedBundles: wsCfg?.keepStrippedBundles ?? curSettings.keepStrippedBundles,
        decodeWwiseAudio: wsCfg?.decodeWwiseAudio ?? curSettings.decodeWwiseAudio,
        ignoreAudioLoops: wsCfg?.ignoreAudioLoops ?? curSettings.ignoreAudioLoops,
        stageLocallyIfNetworkDrive: wsCfg?.stageLocallyIfNetworkDrive ?? curSettings.stageLocallyIfNetworkDrive,
        includeLooseAudio: wsCfg?.includeLooseAudio ?? curSettings.includeLooseAudio,
        decodeUsmVideo: wsCfg?.decodeUsmVideo ?? curSettings.decodeUsmVideo,
        usmOutputFormat:
          wsCfg?.usmOutputFormat === 'mp4' || wsCfg?.usmOutputFormat === 'webm' || wsCfg?.usmOutputFormat === 'auto'
            ? wsCfg.usmOutputFormat
            : curSettings.usmOutputFormat,
        includeLooseVideo: wsCfg?.includeLooseVideo ?? curSettings.includeLooseVideo,
        usmDecryptKey: wsCfg?.usmDecryptKey !== undefined ? wsCfg.usmDecryptKey : curSettings.usmDecryptKey,
        autoResolveSingleBundleDeps: wsCfg?.autoResolveSingleBundleDeps ?? curSettings.autoResolveSingleBundleDeps,
        lastWorkspaceDir: ws.rootDir,
        lastOutputDir: ws.outputDir,
        lastInputPath: pending?.path ?? ws.manifest.inputPath ?? curSettings.lastInputPath,
        recentWorkspaces: upsertRecentWorkspace(curSettings.recentWorkspaces ?? [], {
          rootDir: ws.rootDir,
          name: ws.manifest.name,
          lastOpenedUtc: new Date().toISOString(),
          lastInputPath: pending?.path ?? ws.manifest.inputPath,
        }),
      };

      const savedInput = pending ? '' : (ws.manifest.inputPath?.trim() ?? '');
      set({
        workspace: ws,
        pendingWorkspaceSave: null,
        newWorkspaceDialogOpen: false,
        workspaceDialogMode: null,
        pendingOpenSource: null,
        settings: mergedSettings,
        decryptPluginPath: wsCfg?.decryptPluginPath ?? '',
        inputPath: savedInput,
        inputMeta: null,
        outputDir: ws.outputDir,
        browserDir: ws.outputDir,
        browserFiles: [],
        browserCategories: {},
        bundleOutputs: [],
        outputJumpTarget: null,
        outputBundleScope: null,
        selectedOutputFolder: null,
        selectedFile: null,
        scanResult: null,
        selectedBundleFolder: null,
        selectedBundleId: null,
        checkedBundleIds: [],
        summary: null,
        consoleLogs: [
          {
            id: logSeq++,
            time: nowTime(),
            level: 'ok',
            source: 'Workspace',
            message: `已打开工作区 "${ws.manifest.name}" (${ws.manifestPath})`,
          },
        ],
        viewMode: 'workbench',
        pendingFocusPanels: [pending || savedInput ? 'grid' : 'outputs'],
      });
      schedulePersist(mergedSettings);
      toast.success(`已打开工作区「${ws.manifest.name}」`);
      await get().refreshBrowser();

      if (pending) {
        await get().openInputSource(pending.path, { ...pending.opts, allowTemporary: true });
      } else if (!options.skipAutoScan && savedInput && get().autoScanOnSelect) {
        try {
          const meta = await bridge.call<PathInspectResult>('shell.inspectPath', { path: savedInput });
          if (meta.exists) {
            set({ inputMeta: meta });
            await get().runScan();
          } else {
            get().appendLog('warn', 'Workspace', `工作区记录的源路径已不存在: ${savedInput}`);
          }
        } catch {
          // ignore
        }
      }
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      get().appendLog('err', 'Workspace', msg);
      toast.error(msg);
      return false;
    }
  },

  promoteSessionToWorkspace: async ({ targetDir, name, subfolderName, copyExistingOutputs, deleteSourceAfterCopy }) => {
    if (!bridge.isHosted) return false;
    try {
      const { inputPath, outputDir, settings, decryptPluginPath, consoleLogs } = get();
      const cfg = buildWorkspaceConfig(settings, decryptPluginPath);
      const formattedLogs = consoleLogs.map((l) => `[${l.time}] [${l.level.toUpperCase()}] [${l.source}] ${l.message}`);

      const res = await bridge.call<WorkspacePromoteResult>('workspace.promoteSession', {
        targetDir,
        name: name || null,
        subfolderName: subfolderName || null,
        inputPath: inputPath.trim() || null,
        sourceOutputDir: outputDir.trim() || null,
        config: cfg,
        copyExistingOutputs,
        deleteSourceAfterCopy,
        sessionLogs: formattedLogs,
      });

      const nextRecentWs = upsertRecentWorkspace(get().settings.recentWorkspaces ?? [], {
        rootDir: res.workspace.rootDir,
        name: res.workspace.manifest.name,
        lastOpenedUtc: new Date().toISOString(),
        lastInputPath: inputPath.trim() || null,
      });

      if (res.deferred) {
        set({
          pendingWorkspaceSave: res.workspace,
          newWorkspaceDialogOpen: false,
          workspaceDialogMode: null,
        });
        get().patchSettings({
          lastWorkspaceDir: res.workspace.rootDir,
          recentWorkspaces: nextRecentWs,
        });
        toast.info(`已预约保存到工作区「${res.workspace.manifest.name}」，当前任务结束后将自动迁入全部输出`);
        return true;
      }

      set({
        workspace: res.workspace,
        pendingWorkspaceSave: null,
        newWorkspaceDialogOpen: false,
        workspaceDialogMode: null,
        outputDir: res.workspace.outputDir,
        browserDir: res.workspace.outputDir,
        selectedFile: null,
        selectedOutputFolder: null,
      });
      get().patchSettings({
        lastWorkspaceDir: res.workspace.rootDir,
        lastOutputDir: res.workspace.outputDir,
        recentWorkspaces: nextRecentWs,
      });
      get().appendLog(
        'ok',
        'Workspace',
        `临时会话已保存到工作区 "${res.workspace.manifest.name}" (${res.workspace.rootDir}，迁入 ${res.migratedFiles} 个文件)`
      );
      toast.success(
        res.migratedFiles > 0
          ? `已保存到工作区「${res.workspace.manifest.name}」（已迁入 ${res.migratedFiles} 个文件）`
          : `已保存到工作区「${res.workspace.manifest.name}」`
      );
      await get().refreshBrowser();
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      get().appendLog('err', 'Workspace', msg);
      toast.error(msg);
      return false;
    }
  },

  cancelPendingWorkspaceSave: async () => {
    if (bridge.isHosted) {
      await bridge.call('workspace.cancelPendingPromotion').catch(() => {});
    }
    set({ pendingWorkspaceSave: null });
    toast.info('已取消预约保存到工作区');
  },

  saveActiveWorkspaceNow: async () => {
    const ws = get().workspace;
    if (!ws || !bridge.isHosted) return;
    try {
      await bridge.call('workspace.save', {
        inputPath: get().inputPath.trim() || null,
        config: buildWorkspaceConfig(get().settings, get().decryptPluginPath),
      });
      toast.success(`工作区「${ws.manifest.name}」状态已保存到 ubu.json`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast.error(msg);
    }
  },

  pickWorkspaceFolderAndOpen: async () => {
    if (!bridge.isHosted) return;
    const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFolder', {
      title: '选择包含 ubu.json / udu.json 的工作区文件夹',
    });
    if (r.selected && r.path) {
      await get().openWorkspace(r.path);
    }
  },

  pickWorkspaceManifestAndOpen: async () => {
    if (!bridge.isHosted) return;
    const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFile', {
      title: '选择工作区清单文件 (ubu.json / udu.json)',
      filter: '工作区清单 (ubu.json;udu.json;workspace.ubu.json)|ubu.json;udu.json;workspace.ubu.json|JSON 文件 (*.json)|*.json|所有文件 (*.*)|*.*',
    });
    if (r.selected && r.path) {
      await get().openWorkspace(r.path);
    }
  },

  closeWorkspace: async () => {
    if (bridge.isHosted) {
      await bridge.call('workspace.close').catch(() => {});
    }
    set({
      workspace: null,
      pendingWorkspaceSave: null,
      inputPath: '',
      inputMeta: null,
      outputDir: '',
      browserDir: '',
      browserFiles: [],
      browserCategories: {},
      bundleOutputs: [],
      outputJumpTarget: null,
      outputBundleScope: null,
      selectedOutputFolder: null,
      selectedFile: null,
      scanResult: null,
      selectedBundleFolder: null,
      selectedBundleId: null,
      checkedBundleIds: [],
      summary: null,
      viewMode: 'welcome',
    });
    toast.info('已关闭当前工作区');
  },

  clearWorkspaceCache: async () => {
    const ws = get().workspace;
    if (!ws || !bridge.isHosted) return;
    try {
      const r = await bridge.call<{ freedBytes: number }>('workspace.clearCache', { cacheDir: ws.cacheDir });
      const mb = (r.freedBytes / (1024 * 1024)).toFixed(2);
      get().appendLog('ok', 'Workspace', `已清理工作区缓存 (${mb} MB)`);
      toast.success(`已清理工作区缓存（释放 ${mb} MB）`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast.error(msg);
    }
  },

  removeRecentWorkspace: (rootDir) => {
    const key = rootDir.trim().toLowerCase();
    const next = (get().settings.recentWorkspaces ?? []).filter((x) => x.rootDir.trim().toLowerCase() !== key);
    get().patchSettings({ recentWorkspaces: next });
  },

  patchSettings: (partial) => {
    const next = { ...get().settings, ...partial };
    set({ settings: next });
    schedulePersist(next);
    if (get().workspace) {
      scheduleWorkspacePersist({
        inputPath: get().inputPath || null,
        config: buildWorkspaceConfig(next, get().decryptPluginPath),
      });
    }
  },

  setInputPath: (path, autoSuggestOutput = false) => {
    const ws = get().workspace;
    const nextOut = ws ? ws.outputDir : autoSuggestOutput && path ? suggestOutputDir(path) : get().outputDir;
    set({ inputPath: path, outputDir: nextOut });
    get().patchSettings({ lastInputPath: path || null, lastOutputDir: nextOut || null });
    if (ws) {
      scheduleWorkspacePersist({
        inputPath: path || null,
        config: buildWorkspaceConfig(get().settings, get().decryptPluginPath),
      });
    }
  },

  setOutputDir: (dir) => {
    set({ outputDir: dir });
    get().patchSettings({ lastOutputDir: dir || null });
  },

  setDecryptPluginPath: (path) => {
    set({ decryptPluginPath: path });
    if (get().workspace) {
      scheduleWorkspacePersist({
        inputPath: get().inputPath || null,
        config: buildWorkspaceConfig(get().settings, path),
      });
    }
  },

  setBrowserDir: (dir) => {
    set({
      browserDir: dir,
      selectedFile: null,
      selectedOutputFolder: null,
      bundleOutputs: [],
      outputJumpTarget: null,
      outputBundleScope: null,
    });
    if (dir.trim()) get().refreshBrowser();
  },

  setBrowserCategory: (cat) => {
    set({ browserCategory: cat });
    get().refreshBrowser();
  },

  setBrowserQuery: (q) => {
    set({ browserQuery: q });
    get().refreshBrowser();
  },

  selectBundleFolder: (folder) => set({ selectedBundleFolder: folder, pendingFocusPanels: ['grid'] }),

  selectBundle: (id) => set({ selectedBundleId: id, inspectorTarget: 'bundle' }),

  toggleCheckedBundle: (id) =>
    set((s) => ({
      checkedBundleIds: s.checkedBundleIds.includes(id)
        ? s.checkedBundleIds.filter((x) => x !== id)
        : [...s.checkedBundleIds, id],
    })),

  setCheckedBundles: (ids) => set({ checkedBundleIds: ids }),

  selectOutputFolder: (folder) =>
    set({
      selectedOutputFolder: folder,
      outputBundleScope: null,
      viewportMode: 'gallery',
      pendingFocusPanels: ['viewport'],
    }),

  selectFile: (file, openInSingleViewport = true) =>
    set((s) => ({
      selectedFile: file,
      inspectorTarget: 'file',
      viewportMode: openInSingleViewport ? 'single' : s.viewportMode,
      ...(file && openInSingleViewport ? { pendingFocusPanels: ['viewport'] } : {}),
    })),

  setViewportMode: (mode) => set({ viewportMode: mode }),

  jumpToBundleOutputs: async (bundle, opts = {}) => {
    const state = get();
    const targetOut = (state.outputDir || state.browserDir).trim();
    if (targetOut && targetOut.toLowerCase() !== state.browserDir.trim().toLowerCase()) {
      set({ browserDir: targetOut });
      await get().refreshBrowser();
    } else if (state.bundleOutputs.length === 0 && state.browserDir.trim()) {
      await get().refreshBrowser();
    }

    const lookup = buildBundleOutputLookup(get().bundleOutputs);
    const record = findBundleOutputRecord(bundle, lookup);
    if (!record || record.exportedCount <= 0) {
      toast.info(`「${bundle.fileName}」尚未在当前输出目录中导出文件`);
      return;
    }

    // Clear active Output Tree filters so the jumped asset is guaranteed visible
    if (get().browserCategory !== 'All' || get().browserQuery.trim() !== '') {
      set({ browserCategory: 'All', browserQuery: '' });
      await get().refreshBrowser();
    }

    const matched = matchBundleOutputFiles(record, get().browserFiles);
    const primaryFile =
      matched.find((f) => !f.name.toLowerCase().endsWith('.events.json')) ??
      matched[0] ??
      null;

    let targetFolder: string | null = null;
    if (matched.length === 1 && primaryFile) {
      const idx = primaryFile.relativePath.lastIndexOf('/');
      targetFolder = idx > 0 ? primaryFile.relativePath.slice(0, idx) : null;
    } else {
      targetFolder =
        findCommonParentFolder(record.outputFiles) ??
        record.outputDirs[0] ??
        (primaryFile && primaryFile.relativePath.includes('/')
          ? primaryFile.relativePath.slice(0, primaryFile.relativePath.lastIndexOf('/'))
          : null);
    }

    const isSingleAsset = matched.length === 1 && primaryFile !== null;
    set({
      selectedBundleId: bundle.id,
      outputJumpTarget: {
        nonce: ++jumpSeq,
        bundleId: bundle.id,
        bundleName: bundle.fileName,
        highlightPaths: record.outputFiles,
        targetFolder,
        targetFilePath: primaryFile?.relativePath ?? null,
        exportedCount: record.exportedCount,
      },
      outputBundleScope: {
        bundleId: bundle.id,
        bundleName: bundle.fileName,
        record,
        filterOutputTree: Boolean(opts.scopeTreeOnly),
      },
      selectedOutputFolder: isSingleAsset ? null : targetFolder,
      selectedFile: primaryFile,
      inspectorTarget: primaryFile ? 'file' : 'bundle',
      viewportMode: isSingleAsset ? 'single' : 'gallery',
      pendingFocusPanels: ['outputs', 'viewport'],
    });
  },

  setOutputBundleTreeFilter: (onlyBundle) =>
    set((s) => ({
      outputBundleScope: s.outputBundleScope ? { ...s.outputBundleScope, filterOutputTree: onlyBundle } : null,
    })),

  clearOutputBundleScope: () =>
    set({
      outputBundleScope: null,
      outputJumpTarget: null,
    }),

  renameSelectedFile: async (newFileName) => {
    const { browserDir, selectedFile } = get();
    if (!browserDir || !selectedFile || !bridge.isHosted) return false;
    try {
      const updated = await bridge.call<OutputFileItem>('browser.renameFile', {
        outputDir: browserDir,
        relativePath: selectedFile.relativePath,
        newFileName: newFileName.trim(),
      });
      set({ selectedFile: updated });
      get().appendLog('ok', 'Inspector', `Renamed ${selectedFile.relativePath} -> ${updated.relativePath}`);
      toast.success(`已重命名为 ${updated.name}`);
      await get().refreshBrowser();
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      get().appendLog('err', 'Inspector', msg);
      toast.error(msg);
      return false;
    }
  },

  setSelectedSystemPy: (path) => set({ selectedSystemPy: path }),
  setOfflineWheelDir: (dir) => set({ offlineWheelDir: dir }),

  toggleExportType: (key) => {
    const cur = get().settings.exportTypes;
    const next = cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key];
    get().patchSettings({ exportTypes: next });
  },

  setExportTypes: (keys) => {
    get().patchSettings({ exportTypes: [...keys] });
  },

  openInputSource: async (rawPath, opts = {}) => {
    const cleaned = rawPath.trim().replace(/^"+|"+$/g, '');
    if (!cleaned) {
      toast.error('请输入有效的文件夹、Bundle 或 ZIP 路径');
      return false;
    }

    let resolvedPath = cleaned;
    let meta: PathInspectResult | null = null;

    if (bridge.isHosted) {
      try {
        meta = await bridge.call<PathInspectResult>('shell.inspectPath', { path: cleaned });
        if (!meta.exists) {
          toast.error(`路径不存在：${cleaned}`);
          get().appendLog('err', 'Input', `Path does not exist: ${cleaned}`);
          return false;
        }
        resolvedPath = meta.fullPath || cleaned;
        if (meta.kind === 'workspace') {
          return await get().openWorkspace(resolvedPath);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        toast.error(msg);
        return false;
      }
    }

    const activeWs = get().workspace;
    // Option B: When no workspace is open and caller did not explicitly choose Temporary Session,
    // prompt user to create/select a clean workspace (with one-click Temporary Session fallback).
    if (!activeWs && !opts.allowTemporary && bridge.isHosted) {
      set({
        pendingOpenSource: { path: resolvedPath, meta, opts },
        newWorkspaceDialogOpen: true,
        workspaceDialogMode: 'open-source',
      });
      return true;
    }
    const nextOut = activeWs
      ? activeWs.outputDir
      : opts.outputDirOverride?.trim() || suggestOutputDir(resolvedPath);
    const kind: RecentInputEntry['kind'] =
      meta?.kind && meta.kind !== 'unknown' ? meta.kind : inferKindFromPath(resolvedPath);

    const existingRecent = get().settings.recentInputs.find(
      (r) => r.path.trim().toLowerCase() === resolvedPath.toLowerCase()
    );
    const nextRecents = upsertRecent(get().settings.recentInputs, {
      path: resolvedPath,
      kind,
      lastOpenedUtc: new Date().toISOString(),
      bundleCount: existingRecent?.bundleCount ?? null,
      outputDir: nextOut,
    });

    const switchingOutputDir =
      nextOut.trim().toLowerCase() !== get().browserDir.trim().toLowerCase();

    set({
      inputPath: resolvedPath,
      inputMeta: meta,
      outputDir: nextOut,
      browserDir: nextOut,
      ...(switchingOutputDir
        ? {
            browserFiles: [],
            browserCategories: {},
            bundleOutputs: [],
            outputJumpTarget: null,
            outputBundleScope: null,
            selectedOutputFolder: null,
            selectedFile: null,
          }
        : {}),
      scanResult: null,
      selectedBundleFolder: null,
      selectedBundleId: null,
      checkedBundleIds: [],
      summary: null,
      ...(opts.enterWorkbench !== false ? { viewMode: 'workbench' as const, pendingFocusPanels: ['grid'] } : {}),
    });

    const nextRecentWorkspaces = activeWs
      ? upsertRecentWorkspace(get().settings.recentWorkspaces ?? [], {
          rootDir: activeWs.rootDir,
          name: activeWs.manifest.name,
          lastOpenedUtc: new Date().toISOString(),
          lastInputPath: resolvedPath,
        })
      : get().settings.recentWorkspaces;

    get().patchSettings({
      lastInputPath: resolvedPath,
      lastOutputDir: nextOut,
      recentInputs: nextRecents,
      recentWorkspaces: nextRecentWorkspaces,
    });

    if (activeWs) {
      scheduleWorkspacePersist({
        inputPath: resolvedPath,
        config: buildWorkspaceConfig(get().settings, get().decryptPluginPath),
      });
    }

    if (switchingOutputDir && bridge.isHosted) {
      void get().refreshBrowser();
    }

    const kindLabel =
      kind === 'folder'
        ? '文件夹'
        : kind === 'zip'
          ? 'ZIP 压缩包'
          : kind === 'audio'
            ? 'Wwise 音频文件'
            : kind === 'video'
              ? 'CRI USM 视频文件'
              : '单个 Bundle 文件';
    get().appendLog('info', 'Input', `Opened ${kindLabel}: ${resolvedPath}`);

    const shouldScan = opts.autoScan ?? get().autoScanOnSelect;
    if (shouldScan && bridge.isHosted) {
      await get().runScan();
    }
    return true;
  },

  handleDroppedPaths: async (paths) => {
    const valid = paths.map((p) => p.trim()).filter(Boolean);
    if (valid.length === 0) return;

    if (valid.length === 1) {
      await get().openInputSource(valid[0], { autoScan: get().autoScanOnSelect, enterWorkbench: true });
      return;
    }

    let chosen = valid[0];
    if (bridge.isHosted) {
      for (const p of valid) {
        try {
          const info = await bridge.call<PathInspectResult>('shell.inspectPath', { path: p });
          if (info.exists && info.isDirectory) {
            chosen = info.fullPath;
            break;
          }
        } catch {
          // ignore
        }
      }
    }
    toast.info(`拖入了 ${valid.length} 个项目，已优先载入：${chosen}（如需批量解包同目录多包，可直接拖入整个文件夹）`);
    await get().openInputSource(chosen, { autoScan: get().autoScanOnSelect, enterWorkbench: true });
  },

  pickFolderAndOpen: async (opts = {}) => {
    if (!bridge.isHosted) {
      toast.error('请在桌面客户端中选择本地文件夹');
      return;
    }
    const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFolder', {
      title: '选择包含 Unity Bundle 的文件夹',
      initialDir: get().inputMeta?.isDirectory ? get().inputPath : get().inputMeta?.parentDir ?? undefined,
    });
    if (r.selected && r.path) {
      await get().openInputSource(r.path, opts);
    }
  },

  pickSingleFileAndOpen: async (opts = {}) => {
    if (!bridge.isHosted) {
      toast.error('请在桌面客户端中选择本地文件');
      return;
    }
    const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFile', {
      title: '选择单个 Unity Bundle、Wwise 音频或 ZIP 文件',
      filter: SINGLE_FILE_FILTER,
    });
    if (r.selected && r.path) {
      await get().openInputSource(r.path, opts);
    }
  },

  pickZipAndOpen: async (opts = {}) => {
    if (!bridge.isHosted) {
      toast.error('请在桌面客户端中选择本地压缩包');
      return;
    }
    const r = await bridge.call<{ selected: boolean; path?: string }>('dialog.pickFile', {
      title: '选择包含 Unity Bundle 的 ZIP 压缩包',
      filter: 'ZIP Archive (*.zip)|*.zip|All Files (*.*)|*.*',
    });
    if (r.selected && r.path) {
      await get().openInputSource(r.path, opts);
    }
  },

  removeRecentInput: (path) => {
    const key = path.trim().toLowerCase();
    const next = get().settings.recentInputs.filter((x) => x.path.trim().toLowerCase() !== key);
    get().patchSettings({ recentInputs: next });
  },

  clearRecentInputs: () => {
    get().patchSettings({ recentInputs: [] });
  },

  bootstrap: async () => {
    if (!bridge.isHosted) return;
    if (!eventsBound) {
      eventsBound = true;
      bridge.on('progress', (d) => {
        const ev = d as UnpackProgressEvent;
        if (get().unpacking || get().scanning || get().decodingAudio || get().decodingVideo) {
          set({ progress: ev });
        }
      });
      bridge.on('log', (d) => {
        const entry = d as { level?: string; source?: string; message?: string };
        if (!entry?.message) return;
        const lv: ConsoleLogEntry['level'] =
          entry.level === 'ok' || entry.level === 'warn' || entry.level === 'err' ? entry.level : 'info';
        enqueueBatchedLog(
          { time: nowTime(), level: lv, source: entry.source || 'Core', message: entry.message },
          (batch) => {
            set((s) => ({
              consoleLogs: [...s.consoleLogs, ...batch].slice(-2000),
            }));
          }
        );
      });
      bridge.on('envLog', (d) => {
        const line = (d as { line?: string })?.line;
        if (line) get().appendLog('info', 'pip', line);
      });
      bridge.on('windowState', (d) => {
        const st = d as WindowStatePayload;
        set({ windowMaximized: Boolean(st?.isMaximized) });
      });
      bridge.on('windowActive', (d) => {
        const active = (d as { active?: boolean })?.active;
        if (typeof active === 'boolean') set({ windowActive: active });
      });
      bridge.on('droppedPaths', (d) => {
        const paths = (d as { paths?: string[] })?.paths;
        if (paths && paths.length > 0) {
          get().handleDroppedPaths(paths);
        }
      });
      bridge.on('droppedPath', (d) => {
        const p = (d as { path?: string })?.path;
        if (p) {
          get().handleDroppedPaths([p]);
        }
      });
      bridge.on('workspacePromoted', (d) => {
        const ev = d as WorkspacePromotedEvent;
        if (!ev?.workspace) return;
        const nextRecentWs = upsertRecentWorkspace(get().settings.recentWorkspaces ?? [], {
          rootDir: ev.workspace.rootDir,
          name: ev.workspace.manifest.name,
          lastOpenedUtc: new Date().toISOString(),
          lastInputPath: get().inputPath.trim() || null,
        });
        set({
          workspace: ev.workspace,
          pendingWorkspaceSave: null,
          outputDir: ev.workspace.outputDir,
          browserDir: ev.workspace.outputDir,
          selectedFile: null,
          selectedOutputFolder: null,
        });
        get().patchSettings({
          lastWorkspaceDir: ev.workspace.rootDir,
          lastOutputDir: ev.workspace.outputDir,
          recentWorkspaces: nextRecentWs,
        });
        toast.success(`任务完成并已自动保存到工作区「${ev.workspace.manifest.name}」（迁入 ${ev.migratedFiles} 个文件）`);
        void get().refreshBrowser();
      });
    }

    try {
      const [loaded, launch, winState] = await Promise.all([
        bridge.call<AppSettings>('settings.get'),
        bridge
          .call<LaunchContext>('app.getLaunchContext')
          .catch((): LaunchContext => ({ initialInputPath: null, initialWorkspacePath: null, initialView: null })),
        bridge.call<WindowStatePayload>('window.getState').catch(() => ({ state: 'normal' as const, isMaximized: false, active: true })),
      ]);
      const merged: AppSettings = {
        ...DEFAULT_SETTINGS,
        ...loaded,
        recentInputs: Array.isArray(loaded?.recentInputs) ? loaded.recentInputs : [],
        recentWorkspaces: Array.isArray(loaded?.recentWorkspaces) ? loaded.recentWorkspaces : [],
      };
      set({
        settings: merged,
        inputPath: merged.lastInputPath ?? '',
        outputDir: merged.lastOutputDir ?? '',
        browserDir: merged.lastOutputDir ?? '',
        windowMaximized: Boolean(winState?.isMaximized),
        windowActive: winState?.active ?? true,
        ...(launch.initialView === 'workbench' ? { viewMode: 'workbench' as const } : {}),
      });
      if (merged.lastOutputDir) get().refreshBrowser();

      await get().refreshEnv();

      if (launch.initialWorkspacePath) {
        await get().openWorkspace(launch.initialWorkspacePath);
      } else if (launch.initialInputPath) {
        await get().openInputSource(launch.initialInputPath, { autoScan: true, enterWorkbench: true });
      }
    } catch {
      await get().refreshEnv();
    }
  },

  refreshEnv: async (overridePy, overrideUseSys, overrideFfmpeg) => {
    if (!bridge.isHosted) return;
    set({ envLoading: true });
    try {
      const st = get().settings;
      const [env, plugins] = await Promise.all([
        bridge.call<EnvStatus>('env.inspect', {
          customPythonPath: overridePy !== undefined ? overridePy : st.customPythonPath,
          useSystemDirectly: overrideUseSys !== undefined ? overrideUseSys : st.useSystemPythonDirectly,
          customFfmpegPath: overrideFfmpeg !== undefined ? overrideFfmpeg : st.customFfmpegPath,
        }),
        bridge.call<DecryptPluginInfo[]>('plugins.list'),
      ]);
      set((cur) => ({
        env,
        plugins,
        selectedSystemPy: cur.selectedSystemPy || env.selectedSystemPython?.executablePath || '',
      }));
      const ffHint = env.ffmpegReady
        ? ` | FFmpeg ${env.ffmpegVersion ?? 'OK'}${env.ffprobeReady ? ' + FFprobe' : ''}`
        : ' | FFmpeg 未检测到';
      get().appendLog(env.readyToUnpack ? 'ok' : 'warn', 'Runtime', `${env.statusMessage}${ffHint}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      get().appendLog('err', 'Runtime', msg);
      toast.error(msg);
    } finally {
      set({ envLoading: false });
    }
  },

  refreshBrowser: async () => {
    const { browserDir, browserCategory, browserQuery } = get();
    if (!browserDir?.trim() || !bridge.isHosted) return;
    try {
      const [cats, list, bundleIdx] = await Promise.all([
        bridge.call<Record<string, number>>('browser.categories', { outputDir: browserDir }),
        bridge.call<OutputFileItem[]>('browser.list', {
          outputDir: browserDir,
          category: browserCategory,
          query: browserQuery,
          limit: 20000,
        }),
        bridge
          .call<BundleOutputIndex>('browser.bundleOutputs', { outputDir: browserDir })
          .catch((): BundleOutputIndex => ({ schemaVersion: 1, updatedUtc: '', bundles: [] })),
      ]);
      set({
        browserCategories: cats,
        browserFiles: list,
        bundleOutputs: Array.isArray(bundleIdx?.bundles) ? bundleIdx.bundles : [],
      });
    } catch {
      // ignore when directory doesn't exist yet
    }
  },

  setupVenv: async () => {
    const py = get().selectedSystemPy;
    if (!py) return;
    set({ venvInstalling: true });
    get().appendLog('info', 'Runtime', `Setting up isolated venv via ${py}...`);
    try {
      const res = await bridge.call<{ success: boolean; env: EnvStatus }>('env.setupVenv', {
        systemPythonPath: py,
        mirror: get().settings.pipMirror,
        offlineWheelDir: get().offlineWheelDir || null,
      });
      set({ env: res.env });
      if (res.success) {
        get().appendLog('ok', 'Runtime', 'Isolated Python venv ready.');
        toast.success('私有 Python 环境初始化完成');
      } else {
        get().appendLog('err', 'Runtime', 'Failed to initialize Python venv.');
        toast.error('环境初始化失败，请检查 Output Console');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      get().appendLog('err', 'Runtime', msg);
      toast.error(msg);
    } finally {
      set({ venvInstalling: false });
    }
  },

  runScan: async () => {
    const input = get().inputPath.trim();
    if (!input) return;
    set({
      scanning: true,
      pendingFocusPanels: ['progress'],
      progress: {
        phase: 'discover',
        completed: 0,
        total: 0,
        exportedFiles: 0,
        errorCount: 0,
        elapsedSeconds: 0,
        currentItem: input,
        message: 'Scanning input & indexing CAB dependency graph...',
      },
    });
    get().appendLog('info', 'Scanner', `Scanning ${input}`);
    try {
      const [scan, meta] = await Promise.all([
        bridge.call<ScanResult>('scan.run', { inputPath: input }),
        bridge.call<PathInspectResult>('shell.inspectPath', { path: input }).catch(() => get().inputMeta),
      ]);
      const nextOut = get().outputDir.trim() || suggestOutputDir(scan.inputPath);
      set({
        scanResult: scan,
        inputMeta: meta,
        outputDir: nextOut,
        selectedBundleFolder: null,
        selectedBundleId: scan.bundles[0]?.id ?? null,
        checkedBundleIds: [],
        inspectorTarget: 'bundle',
      });

      const looseVideoCount = scan.looseVideoCount ?? 0;
      const kind: RecentInputEntry['kind'] =
        meta?.kind && meta.kind !== 'unknown'
          ? meta.kind
          : scan.isZipInput
            ? 'zip'
            : scan.looseAudioCount > 0 && scan.totalBundles === 0
              ? 'audio'
              : looseVideoCount > 0 && scan.totalBundles === 0
                ? 'video'
                : 'folder';
      const nextRecents = upsertRecent(get().settings.recentInputs, {
        path: scan.inputPath,
        kind,
        lastOpenedUtc: new Date().toISOString(),
        bundleCount: scan.totalBundles,
        outputDir: nextOut,
      });
      get().patchSettings({ lastInputPath: scan.inputPath, lastOutputDir: nextOut, recentInputs: nextRecents });

      get().appendLog(
        scan.totalBundles > 0 || scan.looseAudioCount > 0 || looseVideoCount > 0 ? 'ok' : 'warn',
        'Scanner',
        `Indexed ${scan.totalBundles} bundles (${(scan.totalBundleBytes / 1048576).toFixed(1)} MB), obfuscated=${scan.obfuscatedBundleCount}, chained=${scan.chainedBundleCount}, looseAudio=${scan.looseAudioCount}, looseVideo=${looseVideoCount} in ${scan.scanElapsedSeconds}s.`
      );
      if (scan.driveWarning) get().appendLog('warn', 'Scanner', scan.driveWarning);
      for (const w of scan.warnings.slice(0, 5)) {
        get().appendLog('warn', 'Scanner', w);
      }

      if (scan.totalBundles === 0 && scan.looseAudioCount === 0 && looseVideoCount === 0) {
        toast.warning(scan.warnings[0] ?? '未在所选路径中发现 Unity AssetBundle、Wwise 音频或 CRI USM 视频文件');
      } else if (scan.totalBundles === 0 && looseVideoCount > 0 && scan.looseAudioCount === 0) {
        toast.success(`扫描完成：发现 ${looseVideoCount} 个 CRI USM 视频文件`);
      } else if (scan.totalBundles === 0 && scan.looseAudioCount > 0) {
        toast.success(`扫描完成：发现 ${scan.looseAudioCount} 个 Wwise 音频文件`);
      } else {
        toast.success(`扫描完成：${scan.totalBundles} 个包，${scan.chainedBundleCount} 个链式依赖`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      get().appendLog('err', 'Scanner', msg);
      toast.error(msg);
    } finally {
      set({ scanning: false, progress: null });
    }
  },

  runUnpack: async (onlyBundleIds = null, opts = {}) => {
    const { inputPath, outputDir, settings, decryptPluginPath } = get();
    if (!inputPath.trim() || !outputDir.trim()) return;
    const effectiveExportTypes =
      opts.exportTypesOverride && opts.exportTypesOverride.length > 0
        ? [...opts.exportTypesOverride]
        : [...settings.exportTypes];
    if (effectiveExportTypes.length === 0) {
      toast.warning('请至少勾选一种导出资产类型（可在顶部工具栏「筛选」或右侧「配置」勾选）');
      return;
    }
    set({ unpacking: true, summary: null, pendingFocusPanels: ['progress'] });
    get().appendLog(
      'info',
      'Unpack',
      `Starting unpack: ${inputPath} -> ${outputDir} (workers=${settings.maxWorkers}, types=[${effectiveExportTypes.join(', ')}])`
    );
    try {
      const { workspace } = get();
      const rawSummary = await bridge.call<Partial<UnpackSummary>>('unpack.start', {
        inputPath: inputPath.trim(),
        outputDir: outputDir.trim(),
        exportTypes: effectiveExportTypes,
        maxWorkers: settings.maxWorkers,
        pngCompressionLevel: settings.pngCompressionLevel,
        keepStrippedBundles: settings.keepStrippedBundles,
        decodeWwiseAudio: settings.decodeWwiseAudio,
        ignoreAudioLoops: settings.ignoreAudioLoops,
        stageLocallyIfNetworkDrive: settings.stageLocallyIfNetworkDrive,
        includeLooseAudio: settings.includeLooseAudio,
        decodeUsmVideo: settings.decodeUsmVideo,
        usmOutputFormat: settings.usmOutputFormat,
        includeLooseVideo: settings.includeLooseVideo,
        usmDecryptKey: settings.usmDecryptKey || null,
        customFfmpegPath: settings.customFfmpegPath || null,
        autoResolveSingleBundleDeps: settings.autoResolveSingleBundleDeps,
        cacheDir: workspace?.cacheDir ?? null,
        decryptPluginPath: decryptPluginPath || null,
        customPythonPath: settings.customPythonPath,
        useSystemPythonDirectly: settings.useSystemPythonDirectly,
        onlyBundleIds,
      });

      const summary: UnpackSummary = {
        inputPath: rawSummary?.inputPath ?? inputPath.trim(),
        outputDir: rawSummary?.outputDir ?? outputDir.trim(),
        cancelled: Boolean(rawSummary?.cancelled),
        elapsedSeconds: rawSummary?.elapsedSeconds ?? 0,
        bundlesTotal: rawSummary?.bundlesTotal ?? 0,
        bundlesProcessed: rawSummary?.bundlesProcessed ?? 0,
        bundlesFailed: rawSummary?.bundlesFailed ?? 0,
        chainedBundlesResolved: rawSummary?.chainedBundlesResolved ?? 0,
        audioTracksDecoded: rawSummary?.audioTracksDecoded ?? 0,
        audioTracksFailed: rawSummary?.audioTracksFailed ?? 0,
        exportedCounts: rawSummary?.exportedCounts ?? {},
        skippedCounts: rawSummary?.skippedCounts ?? {},
        allUnityObjectTypes: rawSummary?.allUnityObjectTypes ?? {},
        errorCount: rawSummary?.errorCount ?? 0,
        errors: rawSummary?.errors ?? [],
        audioTracks: rawSummary?.audioTracks ?? [],
        missingExternalCabCount: rawSummary?.missingExternalCabCount ?? 0,
        missingCabSummary: rawSummary?.missingCabSummary ?? [],
        exportTypesUsed: rawSummary?.exportTypesUsed ?? effectiveExportTypes,
        videosDecoded: rawSummary?.videosDecoded ?? 0,
        videosFailed: rawSummary?.videosFailed ?? 0,
        videoTracks: rawSummary?.videoTracks ?? [],
      };

      set({ summary, browserDir: summary.outputDir, progress: null });
      if (summary.outputDir) await get().refreshBrowser();

      const totalExported = Object.values(summary.exportedCounts).reduce((a, b) => a + b, 0);
      if (summary.cancelled) {
        get().appendLog(
          'warn',
          'Unpack',
          `Cancelled after ${summary.elapsedSeconds}s | bundles=${summary.bundlesProcessed}/${summary.bundlesTotal} | exported=${totalExported} | errors=${summary.errorCount}`
        );
        toast.info(
          totalExported > 0
            ? `已停止解包（已导出的 ${totalExported} 个文件已保留在输出目录）`
            : '已停止解包任务'
        );
      } else {
        get().appendLog(
          summary.errorCount === 0 && totalExported > 0 ? 'ok' : 'warn',
          'Unpack',
          `Completed in ${summary.elapsedSeconds}s | bundles=${summary.bundlesProcessed}/${summary.bundlesTotal} | chained=${summary.chainedBundlesResolved} | missingCabs=${summary.missingExternalCabCount ?? 0} | exported=${totalExported} | audio=${summary.audioTracksDecoded} | video=${summary.videosDecoded ?? 0} | errors=${summary.errorCount}`
        );
        if (summary.errorCount > 0) {
          toast.warning(`解包完成，存在 ${summary.errorCount} 条错误（见问题诊断面板）`);
        } else if (totalExported === 0) {
          const excluded = findExcludedObjectTypes(summary.allUnityObjectTypes, effectiveExportTypes);
          if (excluded.length > 0) {
            toast.warning(
              `未导出任何文件：当前仅筛选 [${effectiveExportTypes.join(', ')}]，但包内包含 ${excluded.slice(0, 3).join('、')}`,
              {
                duration: 9000,
                action: {
                  label: '用全部类型重解',
                  onClick: () => {
                    void get().runUnpack(onlyBundleIds, { exportTypesOverride: [...ALL_EXPORT_TYPE_KEYS] });
                  },
                },
              }
            );
          } else if ((summary.missingExternalCabCount ?? 0) > 0) {
            toast.warning('未导出任何文件：该包存在缺失的外部 CAB 链式依赖，请确认依赖包完整或查看输出日志');
          } else {
            toast.info('解包完成，未匹配到可导出资产（请查看输出日志中的包内对象明细）');
          }
        } else {
          toast.success(`解包完成：导出 ${totalExported} 个文件，0 错误`);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      get().appendLog('err', 'Unpack', msg);
      toast.error(msg);
    } finally {
      set({ unpacking: false, progress: null });
    }
  },

  decodeAudioFiles: async (relativePaths, opts = {}) => {
    const valid = relativePaths.map((p) => p.trim()).filter(Boolean);
    if (valid.length === 0 || !bridge.isHosted) return;
    const { browserDir, outputDir, settings, scanning, unpacking, decodingAudio, decodingVideo } = get();
    if (scanning || unpacking || decodingAudio || decodingVideo) {
      toast.warning('当前已有任务正在执行，请等待完成或先停止。');
      return;
    }

    const targetOut = (opts.outputDir ?? browserDir ?? outputDir).trim();
    const targetSource = (opts.sourceDir ?? targetOut).trim();
    if (!targetOut || !targetSource) {
      toast.error('请先指定有效的输出目录');
      return;
    }

    set({
      decodingAudio: true,
      pendingFocusPanels: ['progress'],
      progress: {
        phase: 'audio',
        completed: 0,
        total: valid.length,
        exportedFiles: 0,
        errorCount: 0,
        elapsedSeconds: 0,
        currentItem: valid[0],
        message: `正在准备解码 ${opts.label ?? `${valid.length} 个 Wwise 音频文件`}...`,
        activeWorkers: 1,
        activeItems: valid.slice(0, 6),
      },
    });
    get().appendLog('info', 'Audio', `Decoding ${valid.length} Wwise file(s) -> ${targetOut}\\Audio\\Decoded`);

    try {
      const res = await bridge.call<AudioDecodeResult>('audio.decode', {
        outputDir: targetOut,
        sourceDir: targetSource,
        relativePaths: valid,
        ignoreLoops: settings.ignoreAudioLoops,
      });

      set({ browserDir: targetOut });
      await get().refreshBrowser();

      if (res.cancelled) {
        get().appendLog('warn', 'Audio', `Audio decode cancelled after ${res.elapsedSeconds}s.`);
        toast.info('已停止音频解码');
        return;
      }

      if (res.decodedOk === 0 && res.failed === 0) {
        get().appendLog('warn', 'Audio', 'No embedded WEM streams found in selected SoundBank(s).');
        toast.warning('所选 BNK 中未检测到内嵌 WEM 音频流（可能是纯事件/Init 索引库）');
        return;
      }

      get().appendLog(
        res.failed === 0 ? 'ok' : 'warn',
        'Audio',
        `Decoded ${res.decodedOk} WAV track(s) (failed=${res.failed}) in ${res.elapsedSeconds}s -> ${res.outputFolder}`
      );

      if (res.failed === 0) {
        toast.success(`音频转码完成：成功导出 ${res.decodedOk} 个 WAV（${res.elapsedSeconds}s）`);
      } else {
        toast.warning(`音频转码完成：成功 ${res.decodedOk} 个，失败 ${res.failed} 个`);
      }

      const firstOk = res.tracks.find((t) => t.success);
      if (firstOk) {
        const refreshed = get().browserFiles;
        const matched = refreshed.find(
          (f) => f.relativePath.toLowerCase() === firstOk.outputRelativePath.toLowerCase()
        );
        if (res.decodedOk === 1 && matched) {
          get().selectFile(matched, true);
        } else {
          const idx = firstOk.outputRelativePath.lastIndexOf('/');
          const decodedFolder = idx > 0 ? firstOk.outputRelativePath.slice(0, idx) : 'Audio/Decoded';
          get().selectOutputFolder(decodedFolder);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      get().appendLog('err', 'Audio', msg);
      toast.error(msg);
    } finally {
      set({ decodingAudio: false, progress: null });
    }
  },

  decodeUsmFiles: async (relativePaths, opts = {}) => {
    const valid = relativePaths.map((p) => p.trim()).filter(Boolean);
    if (valid.length === 0 || !bridge.isHosted) return;
    const { browserDir, outputDir, settings, scanning, unpacking, decodingAudio, decodingVideo } = get();
    if (scanning || unpacking || decodingAudio || decodingVideo) {
      toast.warning('当前已有任务正在执行，请等待完成或先停止。');
      return;
    }

    const targetOut = (opts.outputDir ?? browserDir ?? outputDir).trim();
    const targetSource = (opts.sourceDir ?? targetOut).trim();
    if (!targetOut || !targetSource) {
      toast.error('请先指定有效的输出目录');
      return;
    }

    const fmt = opts.format ?? settings.usmOutputFormat ?? 'auto';

    set({
      decodingVideo: true,
      pendingFocusPanels: ['progress'],
      progress: {
        phase: 'video',
        completed: 0,
        total: valid.length,
        exportedFiles: 0,
        errorCount: 0,
        elapsedSeconds: 0,
        currentItem: valid[0],
        message: `正在准备转码 ${opts.label ?? `${valid.length} 个 CRI USM 视频`} (${fmt.toUpperCase()})...`,
        activeWorkers: 1,
        activeItems: valid.slice(0, 4),
      },
    });
    get().appendLog('info', 'Video', `Transcoding ${valid.length} CRI USM file(s) (${fmt}) -> ${targetOut}\\VideoClip\\Decoded`);

    try {
      const res = await bridge.call<VideoDecodeResult>('video.decode', {
        outputDir: targetOut,
        sourceDir: targetSource,
        relativePaths: valid,
        outputFormat: fmt,
        decryptKey: settings.usmDecryptKey || null,
        customFfmpegPath: settings.customFfmpegPath || null,
      });

      set({ browserDir: targetOut });
      await get().refreshBrowser();

      if (res.cancelled) {
        get().appendLog('warn', 'Video', `USM transcode cancelled after ${res.elapsedSeconds}s.`);
        toast.info('已停止 CRI USM 转码');
        return;
      }

      get().appendLog(
        res.failed === 0 ? 'ok' : 'warn',
        'Video',
        `Transcoded ${res.decodedOk} video(s) (failed=${res.failed}) in ${res.elapsedSeconds}s -> ${res.outputFolder}`
      );

      if (res.failed === 0 && res.decodedOk > 0) {
        toast.success(`USM 视频转码完成：成功导出 ${res.decodedOk} 个视频到 VideoClip/Decoded（${res.elapsedSeconds}s）`);
      } else if (res.decodedOk > 0) {
        toast.warning(`USM 视频转码完成：成功 ${res.decodedOk} 个，失败 ${res.failed} 个`);
      } else {
        const firstErr = res.tracks.find((t) => !t.success)?.error;
        toast.error(firstErr ? `USM 转码失败：${firstErr}` : 'USM 视频转码失败，请查看输出日志');
      }

      const firstOk = res.tracks.find((t) => t.success);
      if (firstOk) {
        const refreshed = get().browserFiles;
        const matched = refreshed.find(
          (f) => f.relativePath.toLowerCase() === firstOk.outputRelativePath.toLowerCase()
        );
        if (res.decodedOk === 1 && matched) {
          get().selectFile(matched, true);
        } else {
          const idx = firstOk.outputRelativePath.lastIndexOf('/');
          const decodedFolder = idx > 0 ? firstOk.outputRelativePath.slice(0, idx) : 'VideoClip/Decoded';
          get().selectOutputFolder(decodedFolder);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      get().appendLog('err', 'Video', msg);
      toast.error(msg);
    } finally {
      set({ decodingVideo: false, progress: null });
    }
  },

  cancelUnpack: async () => {
    try {
      await bridge.call('unpack.cancel');
      get().appendLog('warn', 'Unpack', 'Cancellation requested by user.');
    } catch {
      // ignore if job already finished
    }
  },
}));
