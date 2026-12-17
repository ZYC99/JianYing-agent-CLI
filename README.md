<p align="center">
  <img src="./assets/hero-banner.jpg" width="100%" alt="JianYing Agent CLI">
</p>

<h1 align="center">JianYing Agent CLI</h1>

<p align="center">面向 AI Agent 的剪映专业版自动化工具包：自然语言建草稿、真实落盘编辑、一键导出 MP4。</p>

<p align="center"><a href="README_EN.md">English</a></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green.svg?style=flat-square" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18.17-339933.svg?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 18.17">
  <img src="https://img.shields.io/badge/platform-macOS-lightgrey.svg?style=flat-square&logo=apple&logoColor=white" alt="Platform: macOS">
  <img src="https://img.shields.io/badge/JianYing%20Pro-12.0.0%20tested-blue.svg?style=flat-square" alt="JianYing Pro 12.0.0 tested">
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen.svg?style=flat-square" alt="Zero dependencies">
  <img src="https://img.shields.io/badge/tests-43%20passing-success.svg?style=flat-square" alt="43 tests passing">
  <img src="https://img.shields.io/badge/MCP-stdio%20server-purple.svg?style=flat-square" alt="MCP stdio server">
</p>

<p align="center">
  <a href="#架构设计">架构</a> ·
  <a href="#核心特性">特性</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#cli-速查">CLI</a> ·
  <a href="#库-api">API</a> ·
  <a href="#作为-mcp-server-接入-cursor--claude-desktop">MCP</a> ·
  <a href="#已知限制与实测边界">限制</a>
</p>

---

> npm 包名与 CLI 命令均为 `jianying-blueprint-kit`。目前尚未发布至 npm，请从本仓库安装使用。

## 简介

**JianYing Agent CLI**（`jianying-blueprint-kit`）是一套为 Codex、Claude Code 等 AI Agent 打造的 **零依赖内核库 + 薄 CLI**，用于自动化驱动 macOS 上的剪映专业版（实测版本：12.0.0 build 13700）。

项目将自动化剪辑拆解为两个职责清晰的层面：

- **真实落盘与导出（`NativeBridgeClient`）**：直连本机原生桥（loopback HTTP），完成建草稿、打开草稿、提交 **Studio 编辑 Agent** 任务、轮询进度与导出可播放 MP4。
- **蓝图校验与模板护栏（`BlueprintKit`）**：在已授权 `lyra-cli` 的宿主 shell 内提供协议校验、零轨道主轨 seed、绝对布局文字与透明 PNG 贴图模板，并统一按 `err_code` + 回读断言。

所有命令统一输出 JSON；所有异常统一为带 `code` 的 `BlueprintKitError`，方便 Agent 稳定判断状态，告别脆弱的退出码或日志解析。

此外提供零依赖的标准 **MCP stdio Server**（`jianying-mcp`，`src/mcp.mjs`），可直接接入 Cursor、Claude Desktop 等支持 Model Context Protocol 的客户端；它只暴露面向真实草稿的 `NativeBridgeClient` 工具。

## 架构设计

```mermaid
flowchart TB
    A["AI Agent<br/>Prompt · CLI · Node API"]

    subgraph NB["NativeBridgeClient · 真实落盘与导出（本机任意 shell）"]
        direction LR
        B1["createDraft"] --> B2["openDraft"] --> B3["submitEditTask<br/>channel: studio"] --> B4["waitForEditTask"] --> B5{"preview.durationUs > 0 ?"}
        B5 -- 是 --> B6["startExport<br/>轮询 export_status"] --> MP4["MP4 成片"]
        B5 -- 否 --> B7["抛 EMPTY_TIMELINE"]
    end

    subgraph BK["BlueprintKit · 蓝图护栏与模板（需已授权 lyra-cli 宿主 shell）"]
        direction LR
        C1["sync --include-tracks"] --> C2["零轨道自动 seed 主轨"] --> C3["selection → plan → apply --sync"] --> C4["只读回读验证"]
    end

    A ==> NB
    A -.-> BK
    B3 --> APP["剪映 App 草稿目录<br/>编辑器 UI 可见可导出"]
    BK --> SHADOW["lyra shadow 存储 .agent/w/&lt;ref&gt;<br/>编辑器 UI 不可见"]
```

| 模块 | 核心职责 | 明确不做的事 |
|---|---|---|
| `NativeBridgeClient`<br>`src/native-bridge.mjs` | 真实建草稿、打开草稿、Studio 编辑任务提交与轮询、预览时长校验、导出 MP4 | 不调用 `lyra-cli`，不做蓝图 XML / 模板校验 |
| `BlueprintKit` + `LocalLyraExecutor`<br>`src/blueprint-kit.mjs` | 蓝图校验、零轨道 seed 主轨、`err_code` + 回读断言、`-100707` 降级兜底、绝对布局文字模板、透明 PNG 贴图、按 `--ref` 隔离 workspace | **不写入**剪映 App 草稿目录（仅落 `.agent/w/<ref>` shadow 存储），不能单独用于导出前的最终落盘 |
| `src/cli.mjs` | 薄外皮：解析 `--key value` 参数、调用内核方法、输出 JSON（失败返回 `{ok:false, code, message}` 并以非 0 退出） | 不含业务逻辑、重试或状态机 |
| `src/mcp.mjs`<br>`jianying-mcp` | 薄 MCP 外皮（stdio JSON-RPC 2.0）：仅暴露 5 个面向真实草稿的 `NativeBridgeClient` 工具，stdout 只输出合法 JSON-RPC，参数/执行失败返回 `isError: true` | 不新增业务逻辑、不改动 `NativeBridgeClient` 核心；**不暴露**仅写 shadow 存储的 BlueprintKit / `lyra-cli` 工具 |

> **关键发现**：在 Hub 授权 shell 中通过 `lyra-cli` 写入的内容仅停留在 shadow 存储，剪映 UI 无法读取，直接导出会报错 `409 window_not_ready` 或「时间线为空」。真正可导出的编辑落盘必须经由 **Studio 编辑 Agent**（`NativeBridgeClient.submitEditTask`，`channel: "studio"`）。

## 核心特性

- **一步出片**：`run-create-export` 一条命令串联「新建草稿 → 打开 → Studio 编辑 → 轮询 → 预览校验 → 导出 MP4」。
- **双层解耦**：真实落盘走原生桥，协议校验与模板准备走蓝图库，杜绝 shadow 状态误导。
- **空时间线预检**：导出前自动校验 `preview.durationUs > 0`，为空立即抛 `EMPTY_TIMELINE`，避免无效调用 `start_export`。
- **可组合 API**：既提供 `createDraft` / `openDraft` / `submitEditTask` / `waitForEditTask` / `getPreviewState` / `startExport` 原子方法，也封装了 `runEditAndExport` / `runCreateEditAndExport` 高层流水线。
- **严格护栏**：操作前强制 `sync --include-tracks`，零轨道自动 seed 主轨，按 `--ref` 隔离 workspace，成功只认 `err_code === 0` + 实际回读。
- **稳妥的文字与花字方案**：默认 `addText` 采用绝对布局模板（`layout="absolute" x=0 y=0.32 …`）避开 `-100707`；复杂花字与标题推荐使用实测最稳的**透明 PNG 贴图叠加**（附 `examples/make_title_overlay.py`）。
- **Agent 原生体验**：全 JSON 输入输出、结构化错误码，随仓附带 [`SKILL.md`](SKILL.md) 与 [`AGENTS.md`](AGENTS.md)，开箱即接入其他 AI 工作流。
- **零第三方依赖**：仅使用 Node.js 内置模块（≥ 18.17）。
- **标准 MCP Server**：`jianying-mcp`（stdio JSON-RPC 2.0，零依赖）提供 `jianying_create_draft`、`jianying_get_preview_state`、`jianying_edit_task`、`jianying_export`、`jianying_run_create_edit_and_export` 五个工具，可直接接入 Cursor / Claude Desktop。

## 环境要求

- **系统与客户端**：macOS，剪映专业版运行中（原生桥命令必需）。
- **运行时**：Node.js ≥ 18.17（ESM）。
- **原生桥发现文件**：默认读取 `$TMPDIR/infinite-canvas-native-bridge.json`；支持通过 `--discovery <path>`、构造参数 `{ discoveryPath }` 或环境变量 `JIANYING_NATIVE_BRIDGE_DISCOVERY` 覆盖。
- **编辑通道**：`GET /editor/state` 的 `editorAgentSupport.channel` 需为 `"studio"`。
- **蓝图命令**：需在**已授权 `lyra-cli` 的宿主 shell** 中运行（如 Hub / Studio Agent 的 `exec_command`）。
- **可选依赖**：`ffmpeg` / `ffprobe`（用于零轨道自动 seed 占位视频及成片检验）。

## 快速开始

### 1. 安装

```bash
git clone https://github.com/bear-0329/JianYing-agent-CLI.git
cd JianYing-agent-CLI

# 直接运行
node src/cli.mjs --help

# 或本地打包并全局安装（dist/ 不随仓库提交）
npm pack --pack-destination dist
npm install -g ./dist/jianying-blueprint-kit-0.3.0.tgz
jianying-blueprint-kit --help
```

作为库引入：

```js
import { NativeBridgeClient, BlueprintKit, LocalLyraExecutor, BlueprintKitError } from 'jianying-blueprint-kit';
// 支持子路径导入：'jianying-blueprint-kit/native-bridge'、'jianying-blueprint-kit/blueprint-kit'、'jianying-blueprint-kit/mcp'
```

### 2. 一键建草稿、编辑并导出 MP4

确保剪映运行中，在普通终端执行：

```bash
node src/cli.mjs run-create-export \
  --name "我的AI成片" \
  --prompt "把 /abs/main.mp4 加到主轨，把 /abs/title.png 叠加到副轨 0-3000ms" \
  --directory /abs/out \
  --title demo \
  --resolution 480P --format MP4 --frame-rate 30 --outputs video
```

Node 调用等价写法：

```js
import { NativeBridgeClient } from './src/native-bridge.mjs';

const bridge = new NativeBridgeClient();
const run = await bridge.runCreateEditAndExport({
  name: '我的AI成片',
  prompt: '把 /abs/main.mp4 加到主轨，把 /abs/title.png 叠加到副轨 0-3000ms。',
  exportOptions: {
    directory: '/abs/out',
    title: 'demo',
    resolution: '480P',
    format: 'MP4',
    frameRate: 30,
    outputs: ['video'],
  },
});

console.log(run.created.projectId, run.export.result.videoPath, run.elapsedMs);
```

若已有目标草稿，改用 `run-export --project-id <id> …` 或 `bridge.runEditAndExport({ projectId, prompt, exportOptions })`。

## CLI 速查

用法：`jianying-blueprint-kit <command> [options]`（全部输出 JSON）。

### 原生桥命令（普通终端可用，需剪映运行中）

| 命令 | 说明 | 关键参数 |
|---|---|---|
| `create-draft` | 新建草稿（不切换当前 UI） | `--name <name> [--draft-id <id>]` |
| `edit-task` | 打开草稿、提交 Studio 编辑任务并轮询终态 | `--project-id <id> --prompt <text> [--channel studio] [--confirm-switch] [--attachments a,b] [--poll-ms 3000] [--timeout-ms 1800000]` |
| `export` | 导出当前草稿 | `--project-id <id> --directory <abs dir> [--title t] [--resolution 1080P] [--format MP4] [--frame-rate 30] [--outputs video] [--request-id id] [--no-wait] [--allow-empty-timeline]` |
| `run-export` | 打开 → Studio 编辑 → 轮询 → 预览校验 → 导出 | `--project-id <id> --prompt <text> --directory <abs dir> [导出参数] [--channel studio] [--confirm-switch] [--edit-timeout-ms 1800000] [--export-timeout-ms 600000] [--poll-ms 2000] [--discovery <path>]` |
| `run-create-export` | 新建草稿并执行完整 `run-export` 流程 | `--name <name> --prompt <text> --directory <abs dir> [同上可选参数]` |

### 蓝图命令（需已授权 `lyra-cli` 的宿主 shell）

| 命令 | 说明 | 关键参数 |
|---|---|---|
| `prepare` | 初始化 workspace、sync、零轨道自动 seed 主轨 | `--ref <local://...> [--workspaces <dir>] [--seed-video <mp4>]` |
| `add-text` | 添加文字（默认绝对布局模板）并回读验证 | `--ref <local://...> --text <text> [--start-ms 0] [--duration-ms 3000] [--size 12] [--color #FFFFFF] [--bold true] [--x 0] [--y 0.32] [--scale 1] [--rotation 0] [--seed-video <mp4>]` |
| `import-asset` | 导入本地素材并返回 `assetId` | `--ref <local://...> --path <file>` |
| `add-image` | 叠加已导入素材至时间线并回读验证 | `--ref <local://...> --asset-ref <image1> [--start-ms 0] [--duration-ms 3000] [--x 0] [--y 0] [--scale 1]` |
| `status` | 只读回读草稿状态 | `--ref <local://...>` |

**通用可选项**：`--workspaces <dir>`（默认 `$BLUEPRINT_KIT_WORKSPACES` 或 `<cwd>/.blueprint-workspaces`）、`--cwd`、`--ffmpeg`、`--discovery <path>`、`--confirm-switch`（切换已打开的其它草稿时必需）。

**返回与错误约定**：
- `add-text` / `add-image`：`ok: true` 代表回读确认了文案或资源 ref；`status: "text_layout_partial"` 且 `layoutDegraded: true` 代表触发 `-100707` 降级兜底（内容已落盘，坐标未生效）。
- `create-draft` → `{projectId, name, status, draftId, response}`；`edit-task` → `{opened, submitted, task}`；`run-export` → `{projectId, opened, submitted, task, preview, export:{started, result}, elapsedMs}`；`run-create-export` → `{created, …run-export 结果}`。
- 失败时向 stderr 输出 `{ok:false, code, message, errCode?, errMsg?}` 并以非 0 退出码结束。

## 库 API

### NativeBridgeClient

| 方法 | 说明 |
|---|---|
| `createDraft({name, draftId?})` | 新建草稿，返回 `projectId` |
| `openDraft({projectId, confirmSwitch?})` | 打开草稿并等待就绪；编辑器已打开其它草稿时需传 `confirmSwitch: true` |
| `getEditorState()` / `getPreviewState({projectId?})` | 读取编辑器状态与预览信息；`durationUs <= 0` 视为空时间线 |
| `submitEditTask({projectId, prompt, channel: 'studio', attachmentPaths?})` | 提交 Studio 编辑任务；省略会话参数时自动查询 `/editor/agent/sessions` |
| `waitForEditTask({taskId, timeoutMs, pollMs})` | 轮询任务至终态；失败 / 取消 / 超时均抛对应错误码 |
| `startExport({projectId, directory, title?, resolution?, format?, frameRate?, outputs?})` | 触发 `start_export`、轮询 `export_status` 并校验输出文件 |
| `runEditAndExport({projectId, prompt, exportOptions})` | 串联：打开 → 编辑 → 轮询 → 预览校验 → 导出 |
| `runCreateEditAndExport({name, prompt, exportOptions})` | 串联：新建草稿 → 上述全流程 |

导出参数：`resolution` ∈ `original | 480P | 720P | 1080P | 2K | 4K | 8K`；`format` ∈ `MP4 | MOV`；`frameRate` ∈ `23.976 | 23.98 | 24 | 25 | 29.97 | 30 | 50 | 59.94 | 60 | 120`；`outputs` 为 `video | audio | gif | subtitle` 的非空子集；`directory` 须为绝对路径。

<details>
<summary><strong>分步调用示例</strong></summary>

```js
import { NativeBridgeClient } from './src/native-bridge.mjs';

const bridge = new NativeBridgeClient({ pollMs: 2000, timeoutMs: 600000 });

const created = await bridge.createDraft({ name: '我的AI成片' });
await bridge.openDraft({ projectId: created.projectId, confirmSwitch: false });

const submitted = await bridge.submitEditTask({
  projectId: created.projectId,
  prompt: '把 /abs/main.mp4 加到主轨，把 /abs/title.png 叠加到副轨 0-3000ms。',
});
await bridge.waitForEditTask({ taskId: submitted.taskId, timeoutMs: 30 * 60 * 1000, pollMs: 3000 });

const preview = await bridge.getPreviewState({ projectId: created.projectId });
const exported = await bridge.startExport({
  projectId: created.projectId,
  directory: '/abs/out',
  title: 'demo',
  resolution: '480P',
  format: 'MP4',
  frameRate: 30,
  outputs: ['video'],
});
```

</details>

### BlueprintKit

```js
import { BlueprintKit, LocalLyraExecutor } from './src/blueprint-kit.mjs';

// 仅在已授权 lyra-cli 的宿主 shell 中运行
const kit = new BlueprintKit({
  ref: 'local://my-draft',
  workspacesRoot: './.blueprint-workspaces',
  executor: new LocalLyraExecutor({ cwd: process.cwd() }),
  seedVideoPath: './assets/seed.mp4', // 可选；省略则由 ffmpeg 生成 3s 1080×1920 占位主轨
});

const text = await kit.addText({ text: '标题文案', startMs: 0, durationMs: 3000, size: 12, color: '#FFFFFF' });
const imported = await kit.importAsset('./title-overlay.png');
const image = await kit.addImage({ assetRef: imported.assetId, startMs: 0, durationMs: 3000 });
const readback = await kit.readNative('local://my-draft');
```

### 常见错误码

- **建草稿 / 打开**：`INVALID_DRAFT_NAME`、`INVALID_DRAFT_ID`、`DRAFT_CREATE_FAILED`、`INVALID_PROJECT_ID`、`PROJECT_SWITCH_REQUIRED`、`DRAFT_OPEN_FAILED`、`DRAFT_OPEN_TIMEOUT`
- **编辑任务**：`INVALID_PROMPT`、`EDIT_AGENT_UNAVAILABLE`、`EDIT_AGENT_CHANNEL_MISMATCH`、`EDIT_SESSION_UNAVAILABLE`、`EDIT_TASK_SUBMIT_INVALID`、`EDIT_TASK_FAILED`、`EDIT_TASK_CANCELLED`、`EDIT_TASK_TIMEOUT`
- **预览 / 导出**：`PROJECT_NOT_OPEN`、`EMPTY_TIMELINE`、`INVALID_EXPORT_OPTIONS`、`EXPORT_DIRECTORY_UNAVAILABLE`、`EXPORT_START_INVALID`、`EXPORT_JOB_MISMATCH`、`EXPORT_TIMEOUT`、`EXPORT_FILE_INVALID`
- **蓝图层**：`MAIN_TRACK_MISSING_UNRECOVERABLE`（已有轨道但缺少主轨，不自动修复）

## 已知限制与实测边界

- **shadow 存储限制**：`BlueprintKit` 通过 `lyra-cli` 写入的内容仅落入 `<hub草稿>/.agent/w/<ref>/draft_info.json`，剪映 UI 看不到，无法直接用于导出；真实落盘必须走原生桥的 Studio 编辑通道。
- **`lyra-cli` 授权校验**：普通终端裸跑 `lyra-cli` 会返回 `-100015 unauthorized host process`；原生桥命令不受此限制。
- **空时间线拦截**：时间线为空时原生导出会报 `409 window_not_ready`；内核默认在 `preview.durationUs <= 0` 时提前拦截为 `EMPTY_TIMELINE`。
- **零轨道草稿**：蓝图 v2 无法直接操作空 `<tracks>`，`ensureReady()` 会自动 seed 占位主轨。
- **文字布局退化**：语义布局在 headless 下会触发 `-100707 static-layout`；默认绝对布局模板可绕开该报错，但原生回读会将坐标归一化为居中锚点 + 百分比偏移（如 `y=0.32` → `offset_y="16%"`），请勿按像素坐标做硬断言。
- **推荐排版方式**：标题与花字优先使用透明 PNG 贴图叠加（参见 `examples/make_title_overlay.py`，依赖 Pillow）。
- **平台范围**：目前仅在 macOS + 剪映专业版 12.0.0（build 13700）完成实测。

<details>
<summary><strong>实测导出验证记录</strong></summary>

- 通过原生 `/editor/task`（`channel: "studio"`）在已打开草稿中加入真实 MP4 主轨与 0–3000ms 透明 PNG 副轨，`preview.durationUs` 由 `0` 更新至 `4200000`。
- 执行 `node src/cli.mjs export --resolution 480P --format MP4 --frame-rate 30`，`exit 0`，耗时 **6.72s**。
- 输出成片：`854×480` H.264 + AAC，30fps，时长 `4.2s`，大小 `1,761,666 B`。验收留档不随仓库分发。

</details>

## 作为 MCP Server 接入 Cursor / Claude Desktop

`jianying-mcp` 是基于 Node.js 内置模块实现的标准 **MCP stdio Server**（JSON-RPC 2.0，换行分隔消息），不依赖任何第三方包，也不改动 `NativeBridgeClient` 核心逻辑。它只暴露 5 个操作真实草稿的稳定工具，**不暴露**只写 lyra shadow 存储的蓝图工具（`prepare` / `add-text` / `add-image` 等仍通过 CLI 或 Node API 在已授权 shell 中使用）。

- 支持方法：`initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`
- 传输约定：`stdin` 读取 JSON-RPC 2.0 请求（一行一条），`stdout` **只输出合法 JSON-RPC 消息**；调试日志仅在 `JIANYING_MCP_DEBUG=1` 时写入 `stderr`
- 错误约定：参数校验失败或 `BlueprintKitError` 均作为工具结果返回：
  `{ "isError": true, "content": [{ "type": "text", "text": "{\"ok\":false,\"code\":\"…\",\"message\":\"…\"}" }] }`
  进程不会崩溃；正常成功返回 `content[0].text` 为 `{"ok":true,...}` 的 JSON 字符串
- 运行前提：macOS + 剪映专业版运行中（`GET /editor/state` ready 且 `editorAgentSupport.channel === "studio"`）；MCP 客户端启动时不需要剪映已打开草稿，工具调用时才会访问原生桥

### 1. 先安装 `jianying-mcp` 命令

```bash
cd /absolute/path/to/JianYing-agent-CLI

# 方式 A：从仓库全局安装（推荐；会同时安装 jianying-blueprint-kit 与 jianying-mcp）
npm install -g .
which jianying-mcp          # 记下输出结果（绝对路径），下面是 command

# 方式 B：不全局安装，直接用 node 执行仓库里的 src/mcp.mjs（见下方 args 写法）
```

> **路径必须写绝对路径**：Cursor / Claude Desktop 这类 GUI 客户端不一定会继承终端里的 `PATH` 与 `$TMPDIR`，建议把 `which jianying-mcp` 的完整路径填到 `command`，并用环境变量 `JIANYING_NATIVE_BRIDGE_DISCOVERY` 显式指定剪映的原生桥 discovery 文件（默认是 `$TMPDIR/infinite-canvas-native-bridge.json`，剪映运行时生成）。

### 2. mcpServers JSON 配置（可直接复制）

全局安装 `jianying-mcp` 后，在客户端配置里加入（把 `command` 换成 `which jianying-mcp` 的绝对路径）：

```json
{
  "mcpServers": {
    "jianying": {
      "command": "/absolute/path/to/jianying-mcp",
      "args": [],
      "env": {
        "JIANYING_NATIVE_BRIDGE_DISCOVERY": "/absolute/path/to/infinite-canvas-native-bridge.json"
      }
    }
  }
}
```

如果不想全局安装，用 Node 直接启动（`/absolute/path/to/node` 可用 `which node` 查询）：

```json
{
  "mcpServers": {
    "jianying": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/JianYing-agent-CLI/src/mcp.mjs"],
      "env": {
        "JIANYING_NATIVE_BRIDGE_DISCOVERY": "/absolute/path/to/infinite-canvas-native-bridge.json"
      }
    }
  }
}
```

- **`JIANYING_NATIVE_BRIDGE_DISCOVERY` 可省略**：省略时使用默认 `$TMPDIR/infinite-canvas-native-bridge.json`。若你的 MCP 客户端由 GUI 启动导致找不到 discovery 文件（`NATIVE_BRIDGE_UNAVAILABLE`），在终端里确认剪映生成的路径并把它填为绝对路径即可（文件内容含本机回环端口与 token，请勿外传或提交到仓库）。
- **Cursor**：`~/.cursor/mcp.json`（全局）或项目内 `.cursor/mcp.json`；也可以在 Settings → MCP → Add new MCP server 选择 stdio 并填入同样的 command / args / env。
- **Claude Desktop（macOS）**：编辑 `~/Library/Application Support/Claude/claude_desktop_config.json`，合并上面的 `mcpServers` 字段后完全退出并重启 Claude Desktop。
- 修改配置后重启/重载 MCP 客户端；在工具列表中应能看到下面 5 个 `jianying_*` 工具。

### 3. 暴露的工具（5 个）

| 工具名 | 作用 | 必填参数 | 可选参数（均为对象字段） |
|---|---|---|---|
| `jianying_create_draft` | 新建空草稿（不开编辑器），返回 `projectId` | `name` | `draftId`、`timeoutMs` |
| `jianying_get_preview_state` | 读取当前编辑器状态与 `preview.durationUs`（0 = 时间线为空） | — | `projectId` |
| `jianying_edit_task` | 打开草稿 → 提交原生 Studio 编辑任务 → 轮询至完成/失败，返回 `{opened, submitted, task}` | `projectId`、`prompt` | `channel`（枚举仅 `"studio"`，默认 studio）、`confirmSwitch`、`attachmentPaths`、`timeoutMs`（默认 30 分钟）、`pollMs` |
| `jianying_export` | 校验 `preview.durationUs > 0` 后调用原生 `start_export` 导出并轮询 `export_status`，返回 `{started, result}` | `projectId`、`directory`（**必须 `/` 开头的绝对路径**） | `title`、`resolution`（`original`/`480P`/`720P`/`1080P`/`2K`/`4K`/`8K`）、`format`（`MP4`/`MOV`，默认 `MP4`）、`frameRate`（`23.976`/`23.98`/`24`/`25`/`29.97`/`30`/`50`/`59.94`/`60`/`120`）、`outputs`（`video`/`audio`/`gif`/`subtitle` 的非空唯一子集，默认 `["video"]`）、`timeoutMs`、`pollMs` |
| `jianying_run_create_edit_and_export` | 一站式：新建草稿 → 打开 → Studio 编辑 → 轮询 → `preview.durationUs > 0` 校验 → 导出 MP4 并轮询完成，返回 `{created, projectId, opened, submitted, task, preview, export, elapsedMs}` | `name`、`prompt`、`directory`（绝对路径） | `draftId`、`channel`（仅 `studio`）、`confirmSwitch`、`attachmentPaths`、`title`、`resolution`、`format`、`frameRate`、`outputs`、`editTimeoutMs`、`exportTimeoutMs`、`pollMs` |

每个工具的 `inputSchema` 都包含完整的中英文 `description`、`required`、枚举值、绝对路径 `pattern: "^/"` 与 `additionalProperties: false`；服务端仍会独立校验参数（不依赖客户端先做 schema 校验），校验失败返回 `code: "INVALID_ARGUMENTS"`。常见业务错误码：`EMPTY_TIMELINE`、`PROJECT_NOT_OPEN`、`EDIT_TASK_FAILED`、`EDIT_TASK_TIMEOUT`、`DRAFT_CREATE_FAILED`、`DRAFT_OPEN_TIMEOUT`、`EXPORT_TIMEOUT`、`EXPORT_FILE_INVALID` 等（完整列表见「常见错误码」）。

示例提示词（对 MCP 客户端说）：

> 用 `jianying_run_create_edit_and_export` 新建草稿「AI成片-01」，主轨加入 `/abs/main.mp4`，副轨 0–3000ms 叠加 `/abs/title.png`（透明 PNG 标题），导出到 `/abs/out`，480P、MP4、30fps。

### 4. 自检（无需客户端）

```bash
# 启动 Server，发送 initialize + initialized 通知 + tools/list，确认 stdout 每行都是合法 JSON-RPC
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"cli-check","version":"1.0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | jianying-mcp
```

> 说明：本 MCP Server 仅暴露 `NativeBridgeClient` 的真实草稿/导出能力；蓝图护栏工具（`BlueprintKit`）只写 shadow 存储，若需要通过 MCP 之外的入口使用，请参考下方「蓝图命令」章节。

## 接入其他 AI Agent

- **支持 MCP 的客户端（Cursor / Claude Desktop 等）**：直接按上方「作为 MCP Server 接入 Cursor / Claude Desktop」配置 `jianying-mcp`，即可在对话中调用 5 个原生草稿工具。
- **CLI / 代码 Agent**：阅读 [`SKILL.md`](SKILL.md)（完整操作手册、错误码与实测避坑）与 [`AGENTS.md`](AGENTS.md)（入口指令）。
- 可通过 `npm pack --pack-destination dist` 生成 `.tgz` 包供其他 AI 环境快速安装（当前版本 `0.3.0`）。

## 测试

```bash
npm test   # node --test test/blueprint-kit.test.mjs test/mcp.test.mjs（43 项全部通过）
```

- `test/blueprint-kit.test.mjs`（26 项）：`FakeExecutor` 模拟 `lyra-cli` 返回信封（覆盖退出码与 `err_code` 不一致、`actual_state_persisted` 不可信等边界）；fake fetch 模拟原生桥 HTTP，覆盖 `createDraft`、`openDraft`、`submitEditTask`、`waitForEditTask`、`getPreviewState`、`startExport`、`runEditAndExport`、`runCreateEditAndExport` 与空时间线拦截。
- `test/mcp.test.mjs`（17 项）：MCP handler 协议测试（`initialize` / `notifications/initialized` / `ping` / `tools/list` / `tools/call`、参数校验失败、`BlueprintKitError` 返回 `isError: true`、JSON-RPC 错误与 batch）＋ `runStdioServer` 内存流与真实子进程 stdio 往返测试（断言 stdout 每一行都是合法 JSON-RPC 2.0 消息、EOF 正常退出、进程不崩溃）。全部测试无需启动剪映。

## 项目结构

```text
assets/hero-banner.jpg         仓库顶部视觉横幅
src/native-bridge.mjs          原生桥内核：建草稿、Studio 编辑任务、预览校验、导出
src/blueprint-kit.mjs          蓝图状态机、XML / Selection 片段构造与护栏
src/index.mjs                  包统一导出入口
src/cli.mjs                    命令行薄外皮（jianying-blueprint-kit）
src/mcp.mjs                    标准 MCP stdio Server（jianying-mcp，零依赖 JSON-RPC 2.0，5 个 NativeBridgeClient 工具）
src/errors.mjs                 BlueprintKitError 错误定义
test/blueprint-kit.test.mjs    26 项内核单元测试（NativeBridgeClient / BlueprintKit）
test/mcp.test.mjs              17 项 MCP 协议、工具、参数校验与 stdio 往返测试
examples/                      透明 PNG 标题贴图生成器与示例
SKILL.md / AGENTS.md           给 AI Agent 的操作手册与入口指令
```

## 许可证

[MIT](LICENSE) © 2026 bear-0329
