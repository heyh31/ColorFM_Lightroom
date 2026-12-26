# apps/desktop

简体中文 | [English](README.md)

macOS 桌面窗口（Tauri 2 + React 19 + Vite 7）负责托管引擎。
发布版用内置 Node 启动引擎，把端口和令牌交给前端，并管理引擎进程的生命周期。

这里不做任何图像运算——预览、渲染、缩略图全部来自引擎的 HTTP 接口。

## 目录

```
src/                      # 前端（React + TypeScript）
  App.tsx                 # 轮询会话、采纳/交还会话、设置上下文、⌘, 快捷键
  Workspace.tsx           # 原片、调色预览、参考图和历史记录
  PhotoControls.tsx       # 联动放大按钮、按住空格看原片、调色强度
  ZoomableImage.tsx       # 原片和预览联动缩放，参考图独立缩放
  lib/handoff.ts          # 生成 TIFF、通知插件导入、激活 Lightroom
  SettingsSheet.tsx       # 设置面板（语言 / 外观 / 输出位置 / 存储 / 关于）
  icons.tsx               # 内联 SVG 图标
  lib/engine.ts           # 引擎 HTTP 客户端、错误码翻译
  lib/i18n.ts             # 中/英词表（扁平 key + {占位符}），缺 key 会显示 key 本身
  lib/settings.ts         # 设置类型与读写（经 Rust 持久化）
  styles.css              # 全部样式（macOS 语义令牌，深色画布见 --canvas）

src-tauri/
  src/main.rs             # 窗口、原生菜单、引擎进程生命周期、系统命令
  src/settings.rs         # settings.json 的读写与默认值
  tauri.conf.json         # 窗口 1200×800（最小 900×620，可缩放）、模型资源
  capabilities/default.json
```

## 前端 ↔ 后端

前端只通过两种通道访问 Rust 侧：

1. **HTTP**（`lib/engine.ts`）——所有业务操作：会话、任务、历史、预览图。
2. **`invoke`**（Tauri 命令）——系统能力：

| 命令 | 用途 |
|---|---|
| `engine_info` / `start_engine` | 读/启动引擎（Node），返回端口与令牌 |
| `pick_reference` / `pick_folder` | 原生选图 / 选目录面板（参考图接受任何 `public.image`，不再限定格式） |
| `load_settings` / `save_settings` | `settings.json` 读写 |
| `data_dir` | 数据目录，用于「在 Finder 中显示」 |
| `cleanup_exports` | 按会话记录清理可删除的临时 TIFF，保留成片与未登记的文件 |
| `delete_exported_file` | 写回成功后删掉该会话的中间 TIFF |
| `reveal_in_finder` / `activate_lightroom` | Finder 定位、把 Lightroom 提到前台 |

## 设置

存 `~/Library/Application Support/ColorFM-LR/settings.json`，改动即时生效：

- `language`：`auto` / `zh-Hans` / `en`
- `appearance` 默认为 `auto`（跟随系统），也可设为 `light` 或 `dark`。
- `outputMode` + `outputFolder`：与原片同目录（默认）或指定文件夹
- `deleteExportAfterWriteBack`：默认 `true`，写回成功即删 16-bit 导出
- `window`：上次窗口尺寸，启动时恢复（全屏/最大化不记录）

入口是原生菜单 `ColorFM-LR > Settings…`（⌘,）和顶栏的滑块图标。

## 开发与构建

在仓库根目录：

```bash
npm install
npm run model:link       # models/colorfm_l.onnx → 权重文件（软链，不复制 118 MB）
npm run desktop:dev      # 先 tsc -b 建引擎，再起 Vite + 窗口（热更新）
npm run desktop:build    # 同上，产物是 .app
```

`beforeDevCommand` / `beforeBuildCommand` 已经包含 `npm --prefix ../.. run build`，
所以引擎永远是当前源码，不需要再手工同步。

`beforeDevCommand` 还会先跑 `scripts/check-port.mjs 1420`：Vite 的端口是固定 1420
（`strictPort`），上一次开发窗口被强杀时可能留下一个孤儿进程占着它，那时 `tauri dev`
只会打印 `Port 1420 is already in use` 而不说清是谁占的。这个前置检查会打出 PID 和
可直接粘贴的 `kill` 命令，然后退出。

窗口依次检查 `$COLORFM_ENGINE`（可执行文件）、`.app/Contents/MacOS/colorfm-engine`、
`$COLORFM_ENGINE_ENTRY` 和 `.app/Contents/Resources/engine/main.js`。开发版还会检查本仓库的
`packages/engine/dist/main.js`。窗口优先使用入口脚本同目录下的 Node，
找不到时再检查 `$COLORFM_NODE`、`PATH`、
`/opt/homebrew/bin`、`/usr/local/bin`、`/usr/bin`、`~/.volta/bin` 和 `~/.local/bin`。
从 Finder 启动的进程能通过 `PATH` 找到的目录很少。

构建和开发启动前会检查模型。若 `models/colorfm_l.onnx` 缺失或链接失效，设置
`COLORFM_MODEL` 指向可用的权重文件，或提供 `models/colorfm_l.onnx.src`。
已有的有效模型会保留。

打包时会将 Node、引擎、运行时依赖、模型和 Lightroom 插件一起放进应用。
发布前在仓库根目录运行 `nvm use`，或使用与 `.nvmrc` 一致的 Node 版本。
macOS 构建只保留与原生依赖匹配的 Node 架构。在 Apple Silicon 上用
`node -p process.arch` 确认输出为 `arm64`。

首次启动会安装缺失的插件。已有插件不会自动覆盖，升级时可在 Lightroom
增效工具管理器中重新加载更新后的 `colorfm.lrplugin`。

## 调色与导入

- 在 Lightroom Classic 中选中照片，通过「文件 → 增效工具额外信息 → ColorFM-LR → 处理当前照片…」启动。收到照片后可点击右栏或把参考图拖到窗口。
- 生成预览后可以切换「三图」或「双图对比」。原片与预览联动缩放和拖动，参考图独立操作。按住空格可在预览位置查看原片，松开恢复。
- 双击或点击「联动放大」查看预览图的 100% 像素比例，再次操作恢复适应窗口。如果小图已经按 100% 显示，则放大到 200%。双指或 ⌘ + 滚轮围绕指针缩放。换照片会复位。
- 强度可拖动或输入 0–200%，回车提交，Esc 放弃，双击数值恢复 100%。更新进度显示在预览标题栏。只有最新预览已加载时才能生成成片。
- 点击「生成并返回 Lightroom」会生成 TIFF、通知插件导入并激活 Lightroom。导入成功后不打开 Finder。需要时可手动定位结果文件。
- 渲染失败可直接重试。若已生成 TIFF 但通知失败，可以继续导入。若只有激活失败，「切回 Lightroom」可再次切换窗口，不会重复导入。恢复之前的已渲染会话时仍需手动确认导入。
- 有历史记录时，点工具栏的胶片图标可以展开或收起。窗口高度不超过 700 像素且有当前任务时，历史栏默认收起。

## 相关模块

- [`../../packages/engine`](../../packages/engine/README-zh.md)：被托管的 HTTP 服务。
- [`../../hosts/lightroom`](../../hosts/lightroom/README-zh.md)：会话的发起方。
- [`../../packages/engine/test/host-contract.test.ts`](../../packages/engine/test/host-contract.test.ts)：
  用插件自己的 JSON 扫描规则验证接口字段。
