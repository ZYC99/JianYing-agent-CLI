---
name: jianying-blueprint-kit
description: 驱动 macOS 剪映专业版（JianYing Pro 12，实测构建 13700）自动化建草稿、真实落盘编辑与导出 MP4。使用蓝图层操作时用 BlueprintKit（护栏、模板、透明 PNG 贴图），使用原生桥 Studio 编辑任务与导出时用 NativeBridgeClient；两者职责严格分层。另提供零依赖标准 MCP stdio Server（jianying-mcp）供 Cursor / Claude Desktop 调用。需要 Node ≥18.17、剪映已启动且本机 discovery 文件存在。
---

# jianying-blueprint-kit — 给 AI 执行者的操作手册

## 何时使用哪个模块

| 目标 | 用哪个 | 说明 |
|---|---|---|
| 真建草稿、让剪映编辑器出现内容、真实导出 MP4 | `NativeBridgeClient`（`src/native-bridge.mjs` 或包入口） | 通过本机原生桥 loopback HTTP + discovery token 操作真实剪映 App；`createDraft` → `openDraft` → `submitEditTask`（Studio 编辑 Agent）→ `waitForEditTask` → `getPreviewState`（`preview.durationUs>0`）→ `startExport`。一步到位用 `runCreateEditAndExport` / `runEditAndExport` |
| 蓝图层协议校验、主轨 seed、选段/计划/应用、`err_code`+回读断言、绝对布局文字模板、透明 PNG 贴图叠加 | `BlueprintKit`（`src/blueprint-kit.mjs`） | 需要 `lyra-cli` 在**已授权宿主 shell**（如 Studio/Hub 编辑 Agent 的 `exec_command`）中运行；裸终端返回 `-100015 unauthorized host process`。仅写入 lyra shadow/workspace，**不会**让剪映编辑器 UI 的时间线出现内容，不能单独作为导出前最终落盘 |

**硬规则**：要真实导出，最终落盘必须通过 `NativeBridgeClient` 的 Studio 编辑任务（`channel:"studio"`）或等价原生编辑器操作；不要用 BlueprintKit 的 shadow 结果直接断言可导出。

## 环境要求

- macOS，剪映专业版运行中（`/Applications/VideoFusion-macOS.app`，bundle `com.lemon.lvpro`，实测 12.0.0 build 13700）。
- Node.js ≥ 18.17（ESM；实测 node v22/v25）。
- 原生桥 discovery 文件：默认 `$TMPDIR/infinite-canvas-native-bridge.json`（字段 `app,pid,port,token,version`）；可用 `new NativeBridgeClient({ discoveryPath })` 或环境变量 `JIANYING_NATIVE_BRIDGE_DISCOVERY` 覆盖。
- 编辑器 agent 通道：`GET /editor/state` 的 `editorAgentSupport.channel` 须为 `"studio"`（正常启动剪映后为 studio）。
- 可选：`ffmpeg`/`ffprobe` 在 PATH（BlueprintKit 零轨道 seed 占位视频、成片校验）。

## 安装

```bash
# 从分发包全局安装 CLI 与 MCP Server（提供 jianying-blueprint-kit 与 jianying-mcp 命令）
npm install -g ./jianying-blueprint-kit-0.3.0.tgz
jianying-blueprint-kit --help
which jianying-mcp

# 或在 AI 的项目里作为依赖
npm install ./jianying-blueprint-kit-0.3.0.tgz
```

代码内导入：

```js
import { BlueprintKit, LocalLyraExecutor, NativeBridgeClient, BlueprintKitError } from 'jianying-blueprint-kit';
```

## NativeBridgeClient（真实编辑 + 导出）

### 方法

| 方法 | 入参（对象） | 返回 / 错误 |
|---|---|---|
| `createDraft` | `{name, draftId?, timeoutMs?}` | `{projectId, name, status, draftId, response}`；`INVALID_DRAFT_NAME` / `INVALID_DRAFT_ID` / `DRAFT_CREATE_FAILED` |
| `openDraft` | `{projectId, confirmSwitch?, timeoutMs?, pollMs?}` | `{status:'already_open'|'opened'|'switched', projectId, switched, state}`；`PROJECT_SWITCH_REQUIRED`（已开其它草稿且未 confirmSwitch）/`DRAFT_OPEN_FAILED`/`DRAFT_OPEN_TIMEOUT` |
| `getEditorState` | 无 | 原生 `/editor/state` 原始对象 |
| `getPreviewState` | `{projectId?}` | `{ready, projectId, projectName, timelineId, timelineName, durationUs, width, height, title, preview, state}`；未就绪或不匹配抛 `PROJECT_NOT_OPEN` |
| `submitEditTask` | `{projectId, prompt, channel='studio', requestId?, agentSessionId?, contextVersion?, attachmentPaths?, timeoutMs?}` | `{taskId, projectId, requestId, channel, agentSessionId, contextVersion, status, terminal, cursor, events, lastMessage, sectionId, response}`；`EDIT_AGENT_UNAVAILABLE`/`EDIT_AGENT_CHANNEL_MISMATCH`/`EDIT_SESSION_UNAVAILABLE`/`EDIT_TASK_SUBMIT_INVALID`/`PROJECT_NOT_OPEN` |
| `getEditTask` | `{taskId, timeoutMs?}` | 原生 `GET /editor/task?taskId=...` 对象 |
| `waitForEditTask` | `{taskId, timeoutMs=30min, pollMs?, onUpdate?}` | 终态任务；`EDIT_TASK_FAILED`/`EDIT_TASK_CANCELLED`/`EDIT_TASK_TIMEOUT` |
| `startExport` | `{projectId, directory, title?, resolution?, format?, frameRate?, outputs?, requestId?, wait?, pollMs?, timeoutMs?, allowEmptyTimeline?}` | `{started:{jobId,draftId,exportOptions,...}, result:{status,terminal,videoPath,artifacts,...}}`；`EMPTY_TIMELINE`（`preview.durationUs<=0` 默认拦截，不发送 `start_export`）/`INVALID_EXPORT_OPTIONS`/`EXPORT_DIRECTORY_UNAVAILABLE`/`EXPORT_START_INVALID`/`EXPORT_TIMEOUT`/`EXPORT_FILE_INVALID` |
| `runEditAndExport` | `{projectId, prompt, channel?, confirmSwitch?, attachmentPaths?, editRequestId?, editTimeoutMs?, editPollMs?, onEditUpdate?, openTimeoutMs?, exportOptions:{directory,title?,resolution?,format?,frameRate?,outputs?,wait?}, exportRequestId?, exportTimeoutMs?, exportPollMs?}` | `{projectId, opened, submitted, task, preview, export:{started,result}, elapsedMs}` |
| `runCreateEditAndExport` | 同 `runEditAndExport`，但用 `name`/`draftId?` 代替 `projectId`，先 `createDraft` | `{created, ...runEditAndExport结果}` |

- 所有方法对象入参、结构化返回；错误统一抛 `BlueprintKitError`（带 `.code` 与附加字段）；库本身不打印日志、不依赖全局状态。
- `submitEditTask` 默认 `channel:"studio"`：会校验 `editorAgentSupport.channel` 匹配；发送 `POST /editor/task`（body: `projectId, requestId, agentSessionId, contextVersion, prompt, channel, attachmentPaths?`）；省略 session 时自动 `POST /editor/agent/sessions {projectId, operation:"query"}` 获取 `agentSessionId` / `context.contextVersion`。
- `startExport` 合法导出选项：`resolution`: `original|480P|720P|1080P|2K|4K|8K`；`format`: `MP4|MOV`；`frameRate`: `23.976|23.98|24|25|29.97|30|50|59.94|60|120`；`outputs`: `video|audio|gif|subtitle` 的非空唯一子集；`directory` 必须绝对路径；`title` ≤180 字符且不含 `<>:"/\|?*` 控制字符/结尾点或空格。
- `startExport` 轮询 `export_status`（按 `jobId`），`status:"completed", terminal:true` 时校验 `videoPath` 存在且非空后返回；`partial/failed` 由调用方看 `result.status`。

### Node 用法（一步建草稿→编辑→导出）

```js
import { NativeBridgeClient } from 'jianying-blueprint-kit';

const bridge = new NativeBridgeClient(); // 默认读 $TMPDIR/infinite-canvas-native-bridge.json
const run = await bridge.runCreateEditAndExport({
  name: '我的AI成片',
  prompt: [
    '把 /abs/main.mp4 添加到当前草稿主轨（完整时长，0 开始）；',
    '把 /abs/title.png（透明 PNG 标题）叠加到副轨 0–3000ms，等比铺满宽度并居中。',
    '不要添加其他素材/文字/音乐。',
  ].join('\n'),
  confirmSwitch: false,
  exportOptions: {
    directory: '/abs/output',
    title: 'my-export',
    resolution: '480P',
    format: 'MP4',
    frameRate: 30,
    outputs: ['video'],
  },
});
console.log(run.created.projectId, run.export.result.videoPath, run.elapsedMs);
```

已有草稿则用 `runEditAndExport({ projectId, prompt, exportOptions })`；分开调用用 `openDraft` / `submitEditTask` / `waitForEditTask` / `getPreviewState` / `startExport`。

### 原生桥 HTTP 契约（排查用）

- Discovery：`$TMPDIR/infinite-canvas-native-bridge.json`，`{port, token}`；请求头 `x-infinite-canvas-native-token: <token>` + `x-jianying-mcp-protocol: 1`，JSON body。
- `GET /editor/state` → `{ready, projectId, projectName, preview:{durationUs,timelineId,width,height,title,...}, editorAgentSupport:{channel,supported}, error, ...}`
- `POST /editor/project/create {name, draftId}` → `{projectId, name, status}`
- `POST /editor/project/open {projectId}`；已打开其它草稿时用 `POST /editor/project/switch {projectId, fromProjectId, requestId, confirmed:true}`
- `POST /editor/agent/sessions {projectId, operation:"query"}` → `{agentSessionId, context:{contextVersion, ready}}`
- `POST /editor/task {projectId, requestId, agentSessionId, contextVersion, prompt, channel:"studio", attachmentPaths?}` → `{taskId, status:'running', terminal:false, ...}`
- `GET /editor/task?taskId=...` → `{taskId, status, terminal, cursor, events, lastMessage, ...}`；`terminal:true && status:"completed"` 即完成；`failed/cancelled` 失败
- `POST /editor/control {projectId, operation:"start_export", requestId, confirmed:true, suppress_inactive_activation:true, unique_output:true, exportOptions}` → `{jobId, draftId, status:'running', ...}`
- `POST /editor/control {projectId, jobId, operation:"export_status"}` → `{jobId, status:'completed'|'partial'|'failed', terminal, videoPath, artifacts:[{kind:'video',path,status:'ready'}]}`

## BlueprintKit（协议护栏 + 模板）

```js
import { BlueprintKit, LocalLyraExecutor } from 'jianying-blueprint-kit';

const kit = new BlueprintKit({
  ref: 'local://my-draft',
  workspacesRoot: './.blueprint-workspaces',
  executor: new LocalLyraExecutor({ cwd: process.cwd() }),
  seedVideoPath: './assets/seed.mp4', // 可选；零轨道草稿省略则 ffmpeg 生成 3s 占位
});
// 始终在已授权 lyra-cli 的宿主 shell 中运行本段（如 Studio/Hub 编辑 Agent 的 exec_command）
const text = await kit.addText({ text: '标题文案', startMs: 0, durationMs: 3000, size: 12, color: '#FFFFFF' });
// 默认 transform: layout="absolute" x=0 y=0.32 scale=1 rotation=0 max_width=-1 max_height=-1（不触发 static-layout / -100707）
// 返回: {ok, status:'ok'|'text_layout_partial', contentVerified, layoutDegraded, readback, plan, seeded}
const imported = await kit.importAsset('./title-overlay.png'); // {assetId, result, envelope}
const image = await kit.addImage({ assetRef: imported.assetId, startMs: 0, durationMs: 3000 }); // {ok, status:'ok', refVerified,...}
const readback = await kit.readNative('local://my-draft'); // 只读回读 {ok, xml, summary, result}
```

硬护栏（细节见 README）：动作前先 `sync --include-tracks`；零轨道自动 seed 主轨（`draft edit --add "type=video;resource=local://<abs>"`）；`trackCount>0` 但无 main 轨抛 `MAIN_TRACK_MISSING_UNRECOVERABLE`；按 `--ref` 隔离 workspace（`sha256(ref)[:16]`）；成功只信 `err_code===0` + 紧随只读回读，不信退出码/`actual_state_persisted`；只按解码文本/`ref`/结构计数断言，不断言自定义 id 或像素坐标；`-100707` 触发立即回读，返回 `text_layout_partial` + `layoutDegraded:true`。

**已知实测坑**：
1. Hub director 授权 shell 的 `lyra-cli` 默认写 lyra shadow 存储（`.agent/w/<ref>/draft_info.json`），不写 App 草稿目录；设置 `LYRA_CLI_ROOT_WORKSPACE` 或绝对 ref 也无效。编辑器 UI 看不到 shadow 内容，`start_export` 会返回 409 `window_not_ready` / 弹「无法导出，时间线为空」。真实落盘必须走 `NativeBridgeClient.submitEditTask`（Studio 编辑 Agent）。
2. 语义布局文字（`justify-self/align-self/padding-bottom`）在 headless 必触发 `-100707 static-layout`；默认绝对布局写法已实测绕过，但原生回读会归一化为 `center + offset_y=16%`（`y=0.32` → 16%），不要按像素断言。
3. 透明 PNG 标题/花字贴图是最稳的排版路线（`import-asset` + `add-image`，实测 `exit 0`、`refVerified:true`）；PNG 用 Pillow 生成（`examples/make_title_overlay.py`，系统字体 `Hiragino Sans GB.ttc`）。
4. `start_export` 在空时间线时原生会返回 409 `window_not_ready`；内核已在调用前用 `preview.durationUs<=0` 拦截为 `EMPTY_TIMELINE`。
5. 实测成功导出：480P/MP4/30fps、4.2s、854×480 H.264+AAC、1,761,666 B、6.72s；验收留档保存在仓库外私有目录（不随仓库/npm 包分发）。

## CLI 速查（`jianying-blueprint-kit <command> [options]`，所有命令输出 JSON）

```bash
# 真实草稿 + 编辑 + 导出（本机任意 shell，剪映运行中）
jianying-blueprint-kit create-draft --name "AI成片-01"
jianying-blueprint-kit edit-task --project-id <id> --prompt "把 /abs/main.mp4 加到主轨，把 /abs/title.png 叠加到副轨 0-3000ms" --channel studio
jianying-blueprint-kit export --project-id <id> --directory /abs/out --title demo --resolution 480P --format MP4 --frame-rate 30 --outputs video
jianying-blueprint-kit run-export --project-id <id> --prompt "<编辑指令>" --directory /abs/out --title demo --resolution 480P --format MP4 --frame-rate 30 --outputs video
jianying-blueprint-kit run-create-export --name "AI成片-01" --prompt "<编辑指令>" --directory /abs/out --title demo --resolution 480P --format MP4 --frame-rate 30 --outputs video

# 蓝图层（需 lyra-cli 授权宿主 shell）
jianying-blueprint-kit prepare --ref local://my-draft --workspaces ./.blueprint-workspaces
jianying-blueprint-kit add-text --ref local://my-draft --text "标题文案" --duration-ms 3000 --size 12 [--x 0 --y 0.32 --scale 1 --rotation 0] --workspaces ./.blueprint-workspaces
jianying-blueprint-kit import-asset --ref local://my-draft --path ./title-overlay.png --workspaces ./.blueprint-workspaces
jianying-blueprint-kit add-image --ref local://my-draft --asset-ref image1 --duration-ms 3000 --workspaces ./.blueprint-workspaces
jianying-blueprint-kit status --ref local://my-draft
```

通用可选参数：`--discovery <path>`（原生桥 discovery 文件）、`--confirm-switch`（已打开其它草稿时切换）、`--outputs video`（或 `video,audio,gif,subtitle`）、`--attachments a,b`、`--poll-ms`、`--edit-timeout-ms`、`--export-timeout-ms`、`--edit-request-id`、`--export-request-id`、`--agent-session-id`、`--context-version`、`--request-id`、`--no-wait`、`--allow-empty-timeline`（仅 `export`，不推荐）。

错误输出：stderr 为 `{ok:false, code, message, errCode?, errMsg?}`，非 0 退出码；调用方按 `code` 处理，不要只看退出码/文本。

## MCP Server（`jianying-mcp`，stdio JSON-RPC 2.0）

- 入口：`src/mcp.mjs`（package `bin.jianying-mcp`、`exports["./mcp"]`），零第三方依赖；`stdin` 读取一行一条的 JSON-RPC 2.0，`stdout` 只输出合法 JSON-RPC 消息，调试日志仅在 `JIANYING_MCP_DEBUG=1` 时写 `stderr`。
- 支持 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`；只暴露 5 个稳定、面向真实草稿的 `NativeBridgeClient` 工具（**不暴露** BlueprintKit / `lyra-cli` shadow 工具）：
  1. `jianying_create_draft`（必填 `name`；可选 `draftId`、`timeoutMs`）
  2. `jianying_get_preview_state`（可选 `projectId`；返回 `preview.durationUs`）
  3. `jianying_edit_task`（必填 `projectId`、`prompt`；可选 `channel` 仅 `"studio"`、`confirmSwitch`、`attachmentPaths`、`timeoutMs`、`pollMs`）——打开草稿并提交/轮询 Studio 编辑任务
  4. `jianying_export`（必填 `projectId`、`directory` 绝对路径；可选 `title`、`resolution`、`format`、`frameRate`、`outputs`、`timeoutMs`、`pollMs`）——先校验非空时间线，再导出并轮询
  5. `jianying_run_create_edit_and_export`（必填 `name`、`prompt`、`directory`；可选 `draftId`、`channel`、`confirmSwitch`、`attachmentPaths`、`title`、`resolution`、`format`、`frameRate`、`outputs`、`editTimeoutMs`、`exportTimeoutMs`、`pollMs`）——建草稿→打开→编辑→校验→导出
- 成功返回 `content[0].text` 为 `{"ok":true,...}` JSON；参数校验失败或 `BlueprintKitError` 返回 `{"isError":true,"content":[{"type":"text","text":"{\"ok\":false,\"code\":\"...\",\"message\":\"...\"}"}]}`，MCP 进程不会崩溃；参数错误码为 `INVALID_ARGUMENTS`。
- 接入 Cursor / Claude Desktop：`npm install -g .` 后把 `which jianying-mcp` 的绝对路径填到客户端 `mcpServers.[name].command`，`args: []`；或用 `command: "/abs/path/to/node", args: ["/abs/path/to/repo/src/mcp.mjs"]`。建议显式设置 `env.JIANYING_NATIVE_BRIDGE_DISCOVERY` 为绝对路径（默认 `$TMPDIR/infinite-canvas-native-bridge.json`）。完整 JSON 示例与 Cursor/Claude Desktop 配置位置见 `README.md`「作为 MCP Server 接入 Cursor / Claude Desktop」。

## 验收与测试

```bash
npm test   # node --test test/blueprint-kit.test.mjs test/mcp.test.mjs → 43 项全通过
```

- 测试用 fake executor（模拟 lyra-cli 信封）与 fake fetch（mock 原生 HTTP 响应），无需剪映运行。
- 真实导出验收留档保存在仓库外私有目录（不随仓库/npm 包分发）；成功范例：项目画布 1920×1080、主轨真实 VLOG 4.2s + 透明 PNG 标题 0–3000ms，导出 480P MP4 用时 6.72s。
