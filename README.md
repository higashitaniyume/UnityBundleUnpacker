# UnityBundleUnpacker

通用 Unity AssetBundle、Wwise 音频与 CRIWARE USM 视频解包桌面应用及命令行工具，采用 **.NET 10 + WPF + WebView2 + React + 系统 Python (`UnityPy`) + `vgmstream` + `FFmpeg`** 混合架构。

## 核心功能

- **项目工作区与临时会话升级**：支持在空目录（或自动新建干净子目录）初始化独立项目工作区（`ubu.json`，同时兼容 `udu.json`），集中管理 `output/`、`logs/` 与 `cache/`，不污染游戏源目录；支持通过文件夹、清单文件或拖拽直接打开已有工作区；在无工作区时拖入资源可选择新建/复用工作区或以临时会话进入，并支持在解包前、解包中（任务结束后自动迁移）或解包后随时一键「保存到工作区」（`Ctrl+S`）。
- **多形态输入与拖拽支持**：支持递归扫描文件夹、直接打开单个 Bundle 文件（含 `.bundle`、`.ab`、`.unity3d`、无后缀 `__data` 或自定义后缀）、`.zip` 归档、独立 Wwise 音频文件（`.bnk` / `.pck` / `.wem`）及独立 CRI USM 视频文件（`.usm`）；支持窗口内拖拽与直接拖放至程序图标启动。
- **混淆文件头剥离与解密插件**：自动扫描前 4 KB 定位并剥离 `UnityFS` / `UnityWeb` / `UnityRaw` 前置偏移字节；支持将自定义 Python 脚本放入 `python/plugins/` 或 `%LOCALAPPDATA%\UnityBundleUnpacker\plugins/`（实现 `transform_bundle(data: bytes, path: str) -> bytes`）实现热插拔解密。
- **跨包链式 CAB 依赖解析**：C# 核心引擎基于 `AssetsTools.NET` 并行读取包内 CAB 列表、`m_Externals` 与 Addressables `catalog*.json`，通过 BFS 传递闭包构建完整依赖图，并在单遍解包中将所需依赖包传递给常驻 Python `UnityPy` Worker 池（内置 LRU 缓存，不盲扫磁盘）。单独解包缺失外部 CAB 的单包时自动扫描同级或 Addressables 目录补全依赖，也可在界面一键扩展扫描所在目录。
- **Bundle 溯源标记与实时包内进度**：增量记录每个 Bundle 实际导出的产物路径，在数据列表、资源树与属性检查器展示「已解包」状态与导出数量徽标，点击即可自动切换到输出树、展开目录、滚动高亮对应文件并在画布渲染中打开预览；Python Worker 通过 NDJSON 实时流式上报 `load` / `deps` / `scan` / 逐资产 `export` 进度，单大包与多包并行解包均支持实时进度、吞吐速率、ETA 与活跃线程明细。
- **SpriteDicing 网格加速光栅化**：内置局部包围盒闭式仿射光栅化补丁，大幅提升大规模紧致图集精灵的还原速度。
- **Wwise 与 Unity 原生音频解码**：
  - 自动提取 Bundle 内嵌 `WwiseSoundBankAsset` 及目录内散装 `.bnk` / `.pck`（AKPK）/ `.wem`；
  - 纯 C# 解析 `BKHD` / `DIDX` / `DATA` / `HIRC` 区块，结合 FNV-1 32 位哈希与 `.events.json` 还原音轨事件名；
  - 通过 `vgmstream-cli` 批量转码 Wwise 编码（含 `0x8311` Platinum ADPCM、`0xFFFF` Wwise Vorbis、IMA、Opus、PCM 等）为标准 `.wav`，支持在输出树、缩略图网格与属性预览面板中一键就地转码；
  - 同步导出 Unity 原生 `AudioClip`（FSB5）。
- **CRIWARE USM 视频提取与 FFmpeg 转码**：
  - 自动从 Bundle 中的 `CriWare.Assets.CriManaUsmAsset`、`MonoBehaviour` 序列化字节、`TextAsset` 或 `VideoClip` 提取原始 `CRID` 视频至 `VideoClip/CRI_USM/`，同时支持直接扫描与转码独立 `.usm` 文件；
  - 纯 C# 解析 `CRID` / `@UTF` / `@SFV` / `@ALP` / `@SFA` 容器，支持 MPEG-1、H.264、VP9、双流透明通道（`@SFV + @ALP`）、内嵌音轨（`@SFA` 经 `vgmstream-cli` 混流）与可选 64 位 CRI 解密密钥；
  - 运行环境面板与 `ubuc env` 自动检测本机 `ffmpeg` / `ffprobe` 及 `libx264` / `libvpx-vp9` 编码器（支持手动指定 `ffmpeg.exe`）；通过 FFmpeg 批量或右键一键转码导出 `.mp4`（H.264 `yuv420p`）与透明 `.webm`（VP9 `yuva420p`）至 `VideoClip/Decoded/`，并自动关联至 Bundle 溯源记录；画布预览支持透明棋盘格切换。
- **网络盘本地暂存**：自动检测 UNC 路径与网络映射盘，先顺序缓存至本地临时目录再并行解包。
- **灵活的 Python 运行环境管理**：全自包含版内置官方嵌入式 Python 3.12 与 `UnityPy`/`Pillow` 开箱即用；依赖框架版自动探测本机 64 位 Python 3.10+，支持在 `%LOCALAPPDATA%\UnityBundleUnpacker\venv` 一键创建隔离虚拟环境（支持镜像与离线 wheel 目录）或直接复用系统 Python。
- **可停靠多面板工作台与内置预览**：
  - 支持 PerMonitorV2 高 DPI（125% / 150% / 200%）自适应与无边框八方向窗口缩放；
  - 欢迎引导页支持拖放、目录/单包/ZIP 选择、路径直输与最近打开记录；
  - 四区可拖拽/浮动/自动隐藏停靠工作台：左侧可折叠目录树（源资源树与输出文件树）、中区数据列表与资产画布（单文件缩放/棋盘格/像素尺寸/音视频/文本预览及目录缩略图网格）、右侧实时预览与文件重命名/参数配置面板、底部实时任务进度（阶段条、吞吐速率、ETA 与并行线程文件明细）/结构化输出日志/问题诊断面板；
  - 顶部工具栏提供可见的导出类型筛选与一键预设弹层；源树、输出树、数据列表与缩略图网格均提供上下文右键菜单，右键单包/目录解包默认导出全部类型资产（存在局部筛选时同步提供「仅按当前筛选解包」选项），支持一键转码 WAV、输出定位、资源管理器定位与路径复制；
  - 菜单栏「工具 → 关于」提供版本信息、运行环境诊断信息一键复制与第三方许可声明；
  - 内置 WebView2 虚拟主机支持 HTTP `206 Partial Content` Range 流式读取。

## 项目结构

| 目录 | 说明 |
|---|---|
| `src/Unpacker.Core/` | .NET 10 核心引擎（DI 服务抽象、扫描与去头、CAB 链式依赖索引、Addressables Catalog 解析、NDJSON Worker 池监管、Wwise 解析与解码、Python 环境引导、输出浏览与重命名、原子配置存储） |
| `src/Unpacker.Cli/` | 命令行工具（`System.CommandLine` + `Spectre.Console`，提供 `env`、`setup-venv`、`scan`、`unpack` 命令） |
| `src/Unpacker.App/` | WPF + WebView2 桌面宿主（无边框自定义标题栏、虚拟主机 Range 流、WebView2 文件拖拽桥接、JSON-RPC 分发） |
| `frontend/` | React 19 + TypeScript + Vite 前端工作台（`dockview-react` + Tailwind CSS v4 + Radix UI + TanStack Table / Virtual + Zustand） |
| `python/` | 常驻 `UnityPy` Worker 包（`unpacker_worker/`）、解密插件目录（`plugins/`）与单元测试（`tests/`） |
| `tests/Unpacker.Core.Tests/` | .NET 核心引擎单元测试 |
| `scripts/package-release.ps1` | 发布打包脚本（支持自动拉取 `vgmstream` 与生成离线 Python wheel 包） |

## 运行要求

- Windows 10 / 11（64 位），系统自带 Microsoft Edge WebView2 Runtime
- Python 3.10+（64 位，用于 `UnityPy` 与 `Pillow`）
- 可选：`FFmpeg` / `FFprobe`（用于将 CRIWARE `.usm` 转码为 `.mp4` / 透明 `.webm`，可通过 `winget install Gyan.FFmpeg` 安装或在运行环境面板指定自定义 `ffmpeg.exe`）
- 开发构建需 .NET 10 SDK、Node.js 与 `pnpm`

## 快速开始

根目录提供兼容 **PowerShell 7** 与 **Windows PowerShell 5.1** 的构建与运行脚本：

```powershell
# 构建全部（前端 + .NET 解决方案，可选 -Configuration Debug、-SkipFrontend、-Clean、-Test）
.\build.ps1
.\build.ps1 -Test

# 运行桌面端（未构建时自动调用 build.ps1；加 -Build 强制重编；加 -DevFrontend 启用前端热重载）
.\run.ps1
.\run.ps1 -Build
.\run.ps1 -InputPath "D:\path\to\bundles_or_file"
.\run.ps1 -DevFrontend

# 运行命令行工具（所有后续参数自动透传给 CLI）
.\run.ps1 -Mode Cli env
.\run.ps1 -Mode Cli setup-venv --mirror tsinghua
.\run.ps1 -Mode Cli scan "D:\path\to\bundles_or_file"
.\run.ps1 -Mode Cli unpack "D:\path\to\bundles_or_file" -o "D:\out" --workers 8
```

如需手动分步执行：

```powershell
# 构建前端（产物输出至 src/Unpacker.App/WebUI）
pnpm --dir frontend install
pnpm --dir frontend build

# 启动桌面端或命令行
dotnet run --project src/Unpacker.App/Unpacker.App.csproj
dotnet run --project src/Unpacker.Cli -- --help
```

## 自定义解密插件

在 `python/plugins/` 或 `%LOCALAPPDATA%\UnityBundleUnpacker\plugins/` 下新建 `.py` 脚本并实现以下入口函数即可在界面「配置」面板中选用（详见 `python/plugins/README.md`）：

```python
PLUGIN_NAME = "My Custom Decryptor"
PLUGIN_DESC = "XOR / custom header decryptor"

def transform_bundle(data: bytes, path: str) -> bytes:
    # 返回标准 UnityFS / UnityWeb / UnityRaw 字节流
    return data
```

## 打包分发

```powershell
# 默认自动读取当前最新 Git 标签作为版本号，也可通过 -Version 手动覆盖
.\scripts\package-release.ps1
```

脚本会在 `dist/` 目录产出四份标准发布包（均同时包含桌面端 `UnityBundleUnpacker.exe` 与命令行 `ubuc.exe`）及校验清单：

- `UnityBundleUnpacker-v<ver>-win-x64-full.zip` — 全自包含便携版（内置 .NET 10 + 官方嵌入式 Python 3.12 + 预装 `UnityPy`/`Pillow` + `vgmstream`，开箱即用）
- `UnityBundleUnpacker-v<ver>-win-x64-full-setup.exe` — 全自包含 Inno Setup 安装包（可选创建桌面快捷方式、添加文件夹/文件右键菜单、加入 `PATH`）
- `UnityBundleUnpacker-v<ver>-win-x64-framework.zip` — 依赖框架便携版（需本机安装 .NET 10 Desktop Runtime 与 Python 3.10+）
- `UnityBundleUnpacker-v<ver>-win-x64-framework-setup.exe` — 依赖框架 Inno Setup 安装包（同样支持可选桌面快捷方式、右键菜单与加入 `PATH`）
- `SHA256SUMS.txt` — 全部产物的 SHA-256 校验值

> 本地编译 `*-setup.exe` 需安装 Inno Setup 6（`ISCC.exe`）；推送 `v*` 标签至 GitHub 时，`.github/workflows/release.yml` 会自动安装 Inno Setup 并构建、校验、发布上述全部四份产物。

## 许可证

本项目基于 [MIT License](LICENSE) 开源；所用第三方开源组件许可声明见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。
