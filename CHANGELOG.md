# Changelog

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
