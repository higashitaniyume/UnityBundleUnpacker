# Changelog

## v1.1.0 (2026-12-20)

### Workspaces & Session Persistence
- Added self-contained Project Workspaces (`ubu.json`, also recognizing `udu.json` and `workspace.ubu.json`) with isolated `output/`, `logs/`, and `cache/` subdirectories, empty-directory initialization guard (or clean subfolder creation), recent workspace history, and cache cleanup.
- Added workspace prompt on opening or dropping a source without an active workspace (create new workspace, open existing workspace, or continue as a temporary session), plus live **Save to Workspace** (`Ctrl+S`) supporting both immediate migration and deferred atomic migration upon completion of an active unpack/decode job.
- Added automatic task log archiving into workspace `logs/` and clean Output Tree reset when switching sources or workspaces.

### Bundle Provenance, Filtering & Real-Time Progress
- Added incremental bundle-to-output provenance tracking (`bundle_outputs.json`, synchronized across partial/batch unpacks, Wwise WAV decoding, and inline file renames) with clickable **已解包** status badges in the Data Grid, Source Tree, and Inspector that jump straight to the exported files in the Output Tree (auto-expanding folders, scrolling into view, highlighting matches, and offering a per-bundle output filter) and Asset Viewport.
- Added streaming intra-bundle progress frames over NDJSON from the Python `UnityPy` worker (`load`, `deps`, `scan`, and per-asset `export` progress), driving smooth real-time progress bars, throughput, ETA, active worker items, and console heartbeats for both single-bundle and batch runs.
- Updated right-click single-bundle, folder, and Inspector unpack actions to export all asset types by default (with an explicit secondary filtered-unpack option when a subset filter is active), added a visible export-type filter pill with quick presets in the toolbar and Config panel, and added actionable zero-export filter diagnostics.
- Added automatic sibling/Addressables chained CAB dependency resolution when unpacking a standalone single bundle file, and isolated targeted single/selected-bundle runs from decoding unrelated loose audio files in the directory.

### Desktop Application, CLI & Hardening
- Renamed the CLI executable to `ubuc.exe` for concise terminal usage (`ubuc env`, `ubuc scan`, `ubuc unpack`) and switched build/packaging scripts to Git-tag-driven versioning.
- Added an **About** dialog under `工具 (Tools)` displaying version, edition, runtime diagnostics, third-party notices, and one-click diagnostic copy.
- Hardened modal dialogs and workbench panels against horizontal overflow on long file paths, strengthened virtual-host preview Range header validation with `Cache-Control: no-store`, and validated workspace migration target paths prior to directory creation.

## v1.0.0 (2026-12-20)

### Core Engine & CLI
- Multi-input discovery supporting recursive folders, single Unity AssetBundle files (`.bundle`, `.ab`, `.unity3d`, extensionless `__data`, or custom extensions), `.zip` archives, and standalone Wwise audio files (`.bnk` / `.pck` / `.wem`).
- Automatic obfuscated bundle header stripping (4 KB magic scan for `UnityFS` / `UnityWeb` / `UnityRaw`) and hot-pluggable Python decryption plugins (`transform_bundle`).
- Parallel C# CAB dependency indexer (`AssetsTools.NET`) with Addressables `catalog*.json` parsing and BFS transitive closure resolution, paired with a persistent Python `UnityPy` worker pool with LRU dependency caching and crash isolation.
- SpriteDicing local-bounds affine rasterization acceleration.
- Wwise SoundBank (`.bnk`), File Package (`.pck`), and `.wem` parser (`BKHD` / `DIDX` / `DATA` / `HIRC` + FNV-1 event name resolution via `.events.json`) with parallel `vgmstream-cli` WAV transcoding and Unity `AudioClip` export.
- Network/UNC drive detection with automatic local staging, graceful mid-run cancellation retaining already-exported assets, and full CLI (`UnityBundleUnpacker.Cli`) covering `env`, `setup-venv`, `scan`, and `unpack`.

### Desktop Application
- Borderless WPF + WebView2 desktop host with PerMonitorV2 High-DPI support, DPI-aware monitor fitting, custom caption bar and menubar, and 8-direction native window resizing.
- Welcome view supporting drag-and-drop, folder/single-file/ZIP selection, direct path entry, recent input history, and command-line launch arguments.
- Dockable multi-panel workbench (`dockview-react`) with pin/auto-hide edge rails, floating panels, collapsible virtualized source/output trees, sortable bundle data grid, single-asset preview canvas (image zoom/checkerboard/dimensions, audio/video HTTP 206 Range playback, text viewer) and folder thumbnail gallery, live inspector with inline disk rename, and bottom `任务进度` / `输出日志` / `问题诊断` panels.
- Real-time batch progress tracking (phase stepper, throughput MB/s, ETA, active worker items) and streaming structured logs.
- One-click Wwise `.bnk` / `.pck` / `.wem` → `.wav` transcoding from the Inspector, Viewport, and global right-click context menus across trees, tables, and thumbnail galleries.

### Distribution
- Windows x64 Full Self-Contained (`.zip` & Inno Setup `.exe` with embedded .NET 10, embedded Python 3.12 + `UnityPy`/`Pillow`, `vgmstream`, and CLI).
- Windows x64 Framework-Dependent (`.zip` & Inno Setup `.exe` with Desktop App, CLI, and `vgmstream`).
- Optional Inno Setup integration for desktop shortcut, Windows Explorer folder/file context menu, and `PATH` registration.
