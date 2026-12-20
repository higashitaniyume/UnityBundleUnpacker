import { create } from 'zustand';
import { toast } from 'sonner';
import {
  bridge,
  type AppSettings,
  type AudioDecodeResult,
  type DecryptPluginInfo,
  type EnvStatus,
  type LaunchContext,
  type OutputFileItem,
  type PathInspectResult,
  type RecentInputEntry,
  type ScanResult,
  type UnpackProgressEvent,
  type UnpackSummary,
  type WindowStatePayload,
} from '@/lib/bridge';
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
  { key: 'VideoClip', label: 'VideoClip', ext: '.webm/.mp4' },
  { key: 'TextAsset', label: 'TextAsset', ext: '.bytes/.txt' },
  { key: 'Font', label: 'Font', ext: '.ttf/.otf' },
  { key: 'Mesh', label: 'Mesh', ext: '.obj' },
  { key: 'Cubemap', label: 'Cubemap', ext: '.png' },
  { key: 'Shader', label: 'Shader', ext: '.shader' },
  { key: 'AnimationClip', label: 'AnimationClip', ext: '.json' },
  { key: 'Material', label: 'Material', ext: '.json' },
] as const;

export const SINGLE_FILE_FILTER =
  'Unity Bundle / Wwise 音频 / 压缩包 (*.bundle;*.ab;*.unity3d;*.assets;*.zip;*.bnk;*.pck;*.wem)|*.bundle;*.ab;*.unity3d;*.assets;*.zip;*.bnk;*.pck;*.wem|所有文件（含无后缀 __data）(*.*)|*.*';

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'auto',
  customPythonPath: null,
  useSystemPythonDirectly: false,
  pipMirror: 'tsinghua',
  maxWorkers: 8,
  pngCompressionLevel: 3,
  keepStrippedBundles: false,
  decodeWwiseAudio: true,
  ignoreAudioLoops: true,
  stageLocallyIfNetworkDrive: true,
  includeLooseAudio: true,
  lastInputPath: null,
  lastOutputDir: null,
  recentInputs: [],
  exportTypes: ALL_EXPORT_TYPES.map((t) => t.key),
};

let logSeq = 1;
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

function inferKindFromPath(path: string): RecentInputEntry['kind'] {
  const lower = path.trim().toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.bnk') || lower.endsWith('.pck') || lower.endsWith('.wem')) return 'audio';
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
}

interface UnpackerState {
  viewMode: 'welcome' | 'workbench';
  pendingFocusPanel: string | null;
  autoScanOnSelect: boolean;
  windowMaximized: boolean;
  windowActive: boolean;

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

  // Output browser cache
  browserCategories: Record<string, number>;
  browserCategory: string;
  browserQuery: string;
  browserFiles: OutputFileItem[];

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
  progress: UnpackProgressEvent | null;
  summary: UnpackSummary | null;

  // Console logs
  consoleLogs: ConsoleLogEntry[];

  appendLog: (level: ConsoleLogEntry['level'], source: string, message: string) => void;
  clearLogs: () => void;
  setAutoScanOnSelect: (enabled: boolean) => void;
  enterWorkbench: (focusPanel?: string) => void;
  clearPendingFocusPanel: () => void;
  showWelcome: () => void;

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

  setSelectedSystemPy: (path: string) => void;
  setOfflineWheelDir: (dir: string) => void;
  toggleExportType: (key: string) => void;

  openInputSource: (rawPath: string, opts?: OpenInputOptions) => Promise<boolean>;
  handleDroppedPaths: (paths: string[]) => Promise<void>;
  pickFolderAndOpen: (opts?: OpenInputOptions) => Promise<void>;
  pickSingleFileAndOpen: (opts?: OpenInputOptions) => Promise<void>;
  pickZipAndOpen: (opts?: OpenInputOptions) => Promise<void>;
  removeRecentInput: (path: string) => void;
  clearRecentInputs: () => void;

  bootstrap: () => Promise<void>;
  refreshEnv: (overridePy?: string | null, overrideUseSys?: boolean) => Promise<void>;
  refreshBrowser: () => Promise<void>;
  setupVenv: () => Promise<void>;
  runScan: () => Promise<void>;
  runUnpack: (onlyBundleIds?: string[] | null) => Promise<void>;
  decodeAudioFiles: (
    relativePaths: string[],
    opts?: { sourceDir?: string; outputDir?: string; label?: string }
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
  pendingFocusPanel: null,
  autoScanOnSelect: true,
  windowMaximized: false,
  windowActive: true,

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

  enterWorkbench: (focusPanel) =>
    set({
      viewMode: 'workbench',
      pendingFocusPanel: focusPanel ?? null,
    }),

  clearPendingFocusPanel: () => set({ pendingFocusPanel: null }),

  showWelcome: () => set({ viewMode: 'welcome' }),

  patchSettings: (partial) => {
    const next = { ...get().settings, ...partial };
    set({ settings: next });
    schedulePersist(next);
  },

  setInputPath: (path, autoSuggestOutput = false) => {
    const nextOut = autoSuggestOutput && path ? suggestOutputDir(path) : get().outputDir;
    set({ inputPath: path, outputDir: nextOut });
    get().patchSettings({ lastInputPath: path || null, lastOutputDir: nextOut || null });
  },

  setOutputDir: (dir) => {
    set({ outputDir: dir });
    get().patchSettings({ lastOutputDir: dir || null });
  },

  setDecryptPluginPath: (path) => set({ decryptPluginPath: path }),

  setBrowserDir: (dir) => {
    set({ browserDir: dir, selectedFile: null, selectedOutputFolder: null });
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

  selectBundleFolder: (folder) => set({ selectedBundleFolder: folder, pendingFocusPanel: 'grid' }),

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
      viewportMode: 'gallery',
      pendingFocusPanel: 'viewport',
    }),

  selectFile: (file, openInSingleViewport = true) =>
    set((s) => ({
      selectedFile: file,
      inspectorTarget: 'file',
      viewportMode: openInSingleViewport ? 'single' : s.viewportMode,
      ...(file && openInSingleViewport ? { pendingFocusPanel: 'viewport' } : {}),
    })),

  setViewportMode: (mode) => set({ viewportMode: mode }),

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
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        toast.error(msg);
        return false;
      }
    }

    const nextOut = opts.outputDirOverride?.trim() || suggestOutputDir(resolvedPath);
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

    set({
      inputPath: resolvedPath,
      inputMeta: meta,
      outputDir: nextOut,
      scanResult: null,
      selectedBundleFolder: null,
      selectedBundleId: null,
      checkedBundleIds: [],
      summary: null,
      ...(opts.enterWorkbench !== false ? { viewMode: 'workbench' as const, pendingFocusPanel: 'grid' } : {}),
    });
    get().patchSettings({
      lastInputPath: resolvedPath,
      lastOutputDir: nextOut,
      recentInputs: nextRecents,
    });

    const kindLabel =
      kind === 'folder' ? '文件夹' : kind === 'zip' ? 'ZIP 压缩包' : kind === 'audio' ? 'Wwise 音频文件' : '单个 Bundle 文件';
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
        if (get().unpacking || get().scanning || get().decodingAudio) {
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
    }

    try {
      const [loaded, launch, winState] = await Promise.all([
        bridge.call<AppSettings>('settings.get'),
        bridge.call<LaunchContext>('app.getLaunchContext').catch(() => ({ initialInputPath: null, initialView: null })),
        bridge.call<WindowStatePayload>('window.getState').catch(() => ({ state: 'normal' as const, isMaximized: false, active: true })),
      ]);
      const merged: AppSettings = {
        ...DEFAULT_SETTINGS,
        ...loaded,
        recentInputs: Array.isArray(loaded?.recentInputs) ? loaded.recentInputs : [],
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

      if (launch.initialInputPath) {
        await get().openInputSource(launch.initialInputPath, { autoScan: true, enterWorkbench: true });
      }
    } catch {
      await get().refreshEnv();
    }
  },

  refreshEnv: async (overridePy, overrideUseSys) => {
    if (!bridge.isHosted) return;
    set({ envLoading: true });
    try {
      const st = get().settings;
      const [env, plugins] = await Promise.all([
        bridge.call<EnvStatus>('env.inspect', {
          customPythonPath: overridePy !== undefined ? overridePy : st.customPythonPath,
          useSystemDirectly: overrideUseSys !== undefined ? overrideUseSys : st.useSystemPythonDirectly,
        }),
        bridge.call<DecryptPluginInfo[]>('plugins.list'),
      ]);
      set((cur) => ({
        env,
        plugins,
        selectedSystemPy: cur.selectedSystemPy || env.selectedSystemPython?.executablePath || '',
      }));
      get().appendLog(env.readyToUnpack ? 'ok' : 'warn', 'Runtime', env.statusMessage);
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
      const [cats, list] = await Promise.all([
        bridge.call<Record<string, number>>('browser.categories', { outputDir: browserDir }),
        bridge.call<OutputFileItem[]>('browser.list', {
          outputDir: browserDir,
          category: browserCategory,
          query: browserQuery,
          limit: 20000,
        }),
      ]);
      set({ browserCategories: cats, browserFiles: list });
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
      pendingFocusPanel: 'progress',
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

      const kind: RecentInputEntry['kind'] =
        meta?.kind && meta.kind !== 'unknown'
          ? meta.kind
          : scan.isZipInput
            ? 'zip'
            : scan.looseAudioCount > 0 && scan.totalBundles === 0
              ? 'audio'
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
        scan.totalBundles > 0 || scan.looseAudioCount > 0 ? 'ok' : 'warn',
        'Scanner',
        `Indexed ${scan.totalBundles} bundles (${(scan.totalBundleBytes / 1048576).toFixed(1)} MB), obfuscated=${scan.obfuscatedBundleCount}, chained=${scan.chainedBundleCount}, looseAudio=${scan.looseAudioCount} in ${scan.scanElapsedSeconds}s.`
      );
      if (scan.driveWarning) get().appendLog('warn', 'Scanner', scan.driveWarning);
      for (const w of scan.warnings.slice(0, 5)) {
        get().appendLog('warn', 'Scanner', w);
      }

      if (scan.totalBundles === 0 && scan.looseAudioCount === 0) {
        toast.warning(scan.warnings[0] ?? '未在所选路径中发现 Unity AssetBundle 或 Wwise 音频文件');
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

  runUnpack: async (onlyBundleIds = null) => {
    const { inputPath, outputDir, settings, decryptPluginPath } = get();
    if (!inputPath.trim() || !outputDir.trim()) return;
    set({ unpacking: true, summary: null, pendingFocusPanel: 'progress' });
    get().appendLog('info', 'Unpack', `Starting unpack: ${inputPath} -> ${outputDir} (workers=${settings.maxWorkers})`);
    try {
      const rawSummary = await bridge.call<Partial<UnpackSummary>>('unpack.start', {
        inputPath: inputPath.trim(),
        outputDir: outputDir.trim(),
        exportTypes: settings.exportTypes,
        maxWorkers: settings.maxWorkers,
        pngCompressionLevel: settings.pngCompressionLevel,
        keepStrippedBundles: settings.keepStrippedBundles,
        decodeWwiseAudio: settings.decodeWwiseAudio,
        ignoreAudioLoops: settings.ignoreAudioLoops,
        stageLocallyIfNetworkDrive: settings.stageLocallyIfNetworkDrive,
        includeLooseAudio: settings.includeLooseAudio,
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
      };

      set({ summary, browserDir: summary.outputDir, progress: null });
      if (summary.outputDir) get().refreshBrowser();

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
          summary.errorCount === 0 ? 'ok' : 'warn',
          'Unpack',
          `Completed in ${summary.elapsedSeconds}s | bundles=${summary.bundlesProcessed}/${summary.bundlesTotal} | chained=${summary.chainedBundlesResolved} | exported=${totalExported} | audio=${summary.audioTracksDecoded} | errors=${summary.errorCount}`
        );
        if (summary.errorCount === 0) toast.success(`解包完成：导出 ${totalExported} 个文件，0 错误`);
        else toast.warning(`解包完成，存在 ${summary.errorCount} 条错误（见问题诊断面板）`);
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
    const { browserDir, outputDir, settings, scanning, unpacking, decodingAudio } = get();
    if (scanning || unpacking || decodingAudio) {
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
      pendingFocusPanel: 'progress',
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

  cancelUnpack: async () => {
    try {
      await bridge.call('unpack.cancel');
      get().appendLog('warn', 'Unpack', 'Cancellation requested by user.');
    } catch {
      // ignore if job already finished
    }
  },
}));
