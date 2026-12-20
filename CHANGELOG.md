# 更新日志

## v1.2.0 (2026-12-20)

### FFmpeg 运行环境检测
- 在「运行环境」面板、底部状态栏、「关于」弹窗及命令行 `ubuc env` 中新增 `ffmpeg` 与 `ffprobe` 自动探测（支持系统 `PATH`、Chocolatey、Winget、Scoop 及程序目录 `tools/ffmpeg`），并展示版本与编码器支持状态（`libx264`、`libvpx-vp9`）。
- 支持在「运行环境」面板手动指定或清除自定义 `ffmpeg.exe` 路径，命令行 `ubuc env` 与 `ubuc unpack` 新增 `--ffmpeg` 参数。

### CRIWARE USM 视频提取与转码
- Python Worker 支持从 Bundle 内的 `CriWare.Assets.CriManaUsmAsset`、`MonoBehaviour` 序列化字节、`TextAsset` 及 `VideoClip` 自动提取 `CRID` 视频至 `VideoClip/CRI_USM/`；同时支持直接扫描、拖拽或打开独立 `.usm` 文件。
- 新增纯 C# `CRID` / `@UTF` / `@SFV` / `@ALP` / `@SFA` 容器解析与解复用引擎，支持 MPEG-1、H.264、VP9、双流透明通道（`@SFV + @ALP`）、内嵌音轨（`@SFA` 经 `vgmstream-cli` 混流）及可选 64 位 CRI 解密密钥。
- 支持通过 FFmpeg 批量或单文件转码导出至 `VideoClip/Decoded/`，提供三种导出模式：`自动`（含透明通道输出 VP9 `yuva420p` 透明 `.webm`，普通视频输出 H.264 `yuv420p` `.mp4`）、`统一导出 MP4` 与 `强制透明 WebM`，并自动将转码产物关联至 `bundle_outputs.json` 溯源索引。
- 在输出树、源资源树、缩略图网格、画布渲染与属性检查器中新增 `.usm` 流元数据查看、右键一键转码菜单及视频预览透明棋盘格背景切换；命令行 `ubuc unpack` 新增 `--no-usm-decode`、`--usm-format (auto|mp4|webm)` 与 `--usm-key`。

## v1.1.0 (2026-12-20)

### 项目工作区与临时会话保存
- 新增独立项目工作区（`ubu.json`，同时兼容 `udu.json` 与 `workspace.ubu.json`），集中管理 `output/`、`logs/` 与 `cache/` 子目录，支持空目录校验（非空目录自动创建独立干净子目录）、最近工作区记录与缓存一键清理。
- 未打开工作区时载入或拖入源资源会提示选择新建工作区、复用已有工作区或以临时会话进入；临时会话下支持随时一键「保存到工作区」（`Ctrl+S`），任务运行中可预约保存并在任务结束后自动迁入全部输出与实时日志。
- 自动将扫描、解包与转码任务日志归档至工作区 `logs/`，切换源目录或工作区时自动重置输出树与预览状态。

### Bundle 溯源标记、导出筛选与实时进度
- 新增增量式 Bundle 到输出文件溯源索引（`bundle_outputs.json`，同步涵盖单包/批量解包、Wwise WAV 解码与文件重命名），在数据列表、源资源树与属性检查器展示可点击的「已解包」数量徽标，点击即可跳转到输出树对应目录/文件并自动展开、滚动高亮与画布预览。
- Python `UnityPy` Worker 通过 NDJSON 流式上报包内 `load`、`deps`、`scan` 与逐资产 `export` 进度，单大包与多包并行解包均可实时刷新进度条、吞吐速率、预计剩余时间与活跃线程明细。
- 右键单个 Bundle、目录及检查器中的解包操作默认导出全部资产类型（若存在局部类型筛选则额外提供「仅按当前筛选解包」）；顶部工具栏新增可见的导出类型筛选按钮与一键预设弹层，零导出时给出具体筛选提示。
- 单独解包缺失外部 CAB 依赖的单个 Bundle 时自动扫描所在目录或 Addressables 目录补全链式依赖；定向单包或勾选包解包不再顺带解码源目录中无关的独立音频文件。

### 桌面端、命令行与稳定性增强
- 命令行工具重命名为 `ubuc.exe`（支持 `ubuc env`、`ubuc scan`、`ubuc unpack`），构建与打包流程统一由 Git 标签驱动版本号。
- 菜单栏「工具」下新增「关于」弹窗，展示版本、发行形态、运行环境信息、一键复制诊断信息与第三方开源组件许可声明。
- 优化弹窗与面板在长路径下的滚动条表现，增强虚拟主机预览的 HTTP `Range` 校验与 `Cache-Control: no-store` 策略，并在创建目标工作区目录前校验路径包含关系。

## v1.0.0 (2026-12-20)

### 核心引擎与命令行
- 支持递归文件夹、单个 Unity AssetBundle（`.bundle`、`.ab`、`.unity3d`、无后缀 `__data` 或自定义后缀）、`.zip` 压缩包及独立 Wwise 音频文件（`.bnk` / `.pck` / `.wem`）多形态输入。
- 自动扫描前 4 KB 剥离 `UnityFS` / `UnityWeb` / `UnityRaw` 前置混淆文件头，支持热插拔自定义 Python 解密插件（`transform_bundle`）。
- 基于 `AssetsTools.NET` 并行构建 CAB 内部清单、`m_Externals` 与 Addressables `catalog*.json` 跨包链式依赖图（BFS 传递闭包），由常驻 Python `UnityPy` Worker 池配合 LRU 依赖缓存与崩溃隔离执行解包。
- 内置 SpriteDicing 局部包围盒闭式仿射光栅化加速。
- 纯 C# 解析 Wwise `.bnk` / `.pck` / `.wem`（`BKHD` / `DIDX` / `DATA` / `HIRC` 与 FNV-1 事件名映射）并通过 `vgmstream-cli` 并行转码为标准 `.wav`，同步支持 Unity 原生 `AudioClip` 导出。
- 自动识别网络映射盘与 UNC 路径并本地暂存，支持中途停止并保留已导出资产；提供 `env`、`setup-venv`、`scan`、`unpack` 命令行子命令。

### 桌面端工作台
- 无边框 WPF + WebView2 桌面宿主，支持 PerMonitorV2 高 DPI 自适应、自定义标题栏与菜单栏及八方向原生窗口缩放。
- 欢迎页支持拖放、文件夹/单文件/ZIP 选择、路径直输、最近打开记录与命令行启动参数。
- 基于 `dockview-react` 的多面板可停靠工作台，支持边缘自动隐藏、浮动窗口、虚拟化目录树与可排序数据列表、单文件画布预览（缩放、透明棋盘格、HTTP 206 Range 音视频播放、文本查看）与目录缩略图网格、实时文件重命名及底部任务进度/输出日志/问题诊断面板。
- 输出树、缩略图网格与属性检查器均支持右键一键将 `.bnk` / `.pck` / `.wem` 转码为 `.wav`。

### 发行版本
- Windows x64 全自包含版（`.zip` 便携包与 Inno Setup 安装包，内置 .NET 10、嵌入式 Python 3.12 + `UnityPy`/`Pillow`、`vgmstream` 与命令行工具）。
- Windows x64 依赖框架版（`.zip` 便携包与 Inno Setup 安装包，包含桌面端、命令行工具与 `vgmstream`）。
- Inno Setup 安装包支持可选创建桌面快捷方式、添加资源管理器右键菜单与加入系统 `PATH`。
