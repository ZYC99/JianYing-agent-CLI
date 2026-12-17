# jianying-blueprint-kit

剪映（JianYing Pro 12.0.0 实测）自动化封装的**内核库 + 薄 CLI**。两条能力线、两套模块，职责边界如下：

```
BlueprintKit（蓝图协议验证 + 模板护栏，需在已授权 lyra-cli 的宿主 shell 内运行）
  sync --include-tracks →（零轨道自动 seed 主轨）→ selection 暂存 → plan → apply --sync → 只读回读验证
  ⚠ 只写 lyra 侧 shadow/workspace，不会让剪映编辑器 UI 的时间线出现内容，不能单独作为导出前的最终落盘

NativeBridgeClient（真实草稿编辑落盘 + 导出，本机任意 Node 进程可用）
  createDraft → openDraft → submitEditTask(/editor/task, channel:"studio") → waitForEditTask → getPreviewState(preview.durationUs)
  → startExport(/editor/control start_export) → 轮询 export_status → 校验输出文件
  runEditAndExport(...) / runCreateEditAndExport(...) 把以上串成一次调用
```

## 模块职责边界（先读这一节）

| 模块 | 职责 | 不负责 |
|---|---|---|
| `BlueprintKit` + `LocalLyraExecutor`（`src/blueprint-kit.mjs`） | 蓝图协议校验：`sync --include-tracks`、零轨道自动 seed 主轨、`selection`/`plan`/`apply --sync`、`err_code` + 回读断言、`-100707` 降级回读；默认 `addText` 使用已验证不触发 `-100707` 的绝对布局模板；`importAsset`/`addImage` 透明贴图叠加；按 `--ref` 隔离 workspace | **不负责**把内容写进剪映 App 草稿目录（实测只落在 `.agent/w/<ref>` shadow 存储，编辑器 UI 看不到，导出会报空时间线/`window_not_ready`）；不依赖编辑器窗口状态 |
| `NativeBridgeClient`（`src/native-bridge.mjs`） | 真实草稿创建、编辑落盘与导出：`createDraft`（`POST /editor/project/create`）、`openDraft`（`/editor/project/open` 或 `confirmSwitch` 时 `/editor/project/switch` 并等待 ready）、`submitEditTask`（`POST /editor/task`，默认 `channel:"studio"` 且校验 `editorAgentSupport.channel`）、`waitForEditTask`（轮询 `GET /editor/task?taskId=`）、`getPreviewState`（`preview.durationUs`/就绪状态）、`startExport`（`start_export` → `export_status`，空时间线 `preview.durationUs<=0` 抛 `EMPTY_TIMELINE` 拦截）、`runEditAndExport`（打开→Studio 编辑→轮询→预览校验→导出→轮询完成）、`runCreateEditAndExport`（建草稿→上述全流程） | 不调用 `lyra-cli`；不做蓝图 XML/模板校验；不依赖终端打印或全局状态（全部对象入参、结构化返回、错误带 `code`） |
| `src/cli.mjs` | 薄外皮：解析 `--key value` 参数、实例化对应内核类、调用一个方法、`JSON.stringify` 输出；错误打印 `{ok:false, code, message}` 并以非 0 退出 | 不含业务逻辑/重试/状态机 |

> **为什么必须分两层**：Hub/Studio 授权 shell 里的 `lyra-cli` 在无编辑器绑定（director agent shell）时写的是 shadow 存储；要让剪映编辑器真正加载并导出，最终编辑必须通过绑定编辑器上下文的 **Studio 编辑 Agent**（`NativeBridgeClient.submitEditTask`，`channel="studio"`）或等效原生编辑器操作。`BlueprintKit` 适合做蓝图层面的准备/校验/贴图与文本模板护栏；`NativeBridgeClient` 负责最后真正落盘与导出。实测成功链路见文末第三轮记录。

## 安装与分发（给其他 AI）

本地构建产物在 `dist/`（已被 `.gitignore` 排除，不随仓库上传）：

- `dist/jianying-blueprint-kit-0.2.0.tgz` — npm 可安装包（无第三方依赖，Node ≥18.17）
- `dist/jianying-blueprint-kit-0.2.0.zip` — 完整可读副本（含 `SKILL.md`、`AGENTS.md`、README、src、test、examples），适合直接丢给另一个 AI 解压阅读

```bash
# 1) 全局安装 CLI（会提供 `jianying-blueprint-kit` 命令）
npm install -g ./dist/jianying-blueprint-kit-0.2.0.tgz
jianying-blueprint-kit --help

# 2) 或作为某个 AI 项目的依赖
npm install ./dist/jianying-blueprint-kit-0.2.0.tgz
node --input-type=module -e "import { NativeBridgeClient, BlueprintKit } from 'jianying-blueprint-kit'; console.log(typeof NativeBridgeClient, typeof BlueprintKit)"
```

- 给其他 AI：让它读包内 `SKILL.md`（完整操作手册 + 错误码 + 实测坑）与 `AGENTS.md`（入口指令）。`package.json` 的 `exports` 暴露 `jianying-blueprint-kit`、`jianying-blueprint-kit/blueprint-kit`、`jianying-blueprint-kit/native-bridge`。
- 重新打包：`npm pack --pack-destination dist`（清单由 `package.json` 的 `files` 限定；`artifacts/` 验收留档不打进 npm 包）。
- 运行时前提：macOS + 剪映专业版运行中（原生桥命令）；蓝图命令另需已授权 `lyra-cli` 的宿主 shell。

## 硬护栏（与实测结论一一对应）

| # | 护栏 | 代码位置 | 实测依据 |
|---|---|---|---|
| 1 | **自动主轨前置检查**：每次动作前先 `sync --workspace <ws> --ref <ref> --include-tracks`；`trackCount===0` 自动用 legacy `draft edit --add "type=video;resource=local://<seed>"` 种子主轨并重新 sync；`trackCount>0` 但没有 main 轨则抛 `MAIN_TRACK_MISSING_UNRECOVERABLE`，绝不自动修 | `ensureReady()`, `seedMainTrack()` | 零轨道草稿直接 `selection` 报 `-100731`、直接写 target `plan` 报 `-100702`、`apply` 在无主轨时留下不可读半成品（`-100717`） |
| 2 | **按 `--ref` 隔离 `--workspace`**：`workspaceDirForRef()` = `sha256(ref)[:16]` + ref 的 slug；所有 `--workspace` 参数强制使用该目录 | `workspaceDirForRef()`, 构造函数 | 同一 workspace 的 `current_draft.xml`/`target_draft.xml` 文件名固定，换 ref sync 会覆盖基线 |
| 3 | **以 `err_code` + 回读为准**：成功判定只看信封 `err_code===0`，随后必须 `sync --ref <ref> --include-tracks`（不带 `--workspace`）回读；不信任退出码（可能 0/1 反转），不信任 `actual_state_persisted`（实测出现过 `false` 但已落盘、也出现过 `true` 部分落盘）；断言只用内容文本/资源 `ref`/结构计数，不断言自定义节点 `id` 或绝对像素坐标 | `_requireOk()`, `applySync()`, `addText()`, `verifyReadback()` | 退出码为 0 时可能是 `host_capability_internal_error`；原生会重编 id（`probe-t1`→`t1`、`probe-img1`→`v2`）；语义定位被归一化 |
| 4 | **文字 `-100707` 单独容错 + 默认绝对布局**：默认 `addText` 模板用 `layout="absolute" x=0 y=0.32 scale=1 rotation=0 max_width=-1 max_height=-1`（实测不再触发 `static-layout`，回读归一化为居中+`offset_y=16%`）；若仍返回 `-100707`（`static layout batch failed … live text editor bounds require a valid working canvas`），立即只读回读，返回 `{status:'text_layout_partial', contentVerified, layoutDegraded:true}`；内容存在则 `ok:true` 但明确标注定位降级，不重试、不重复叠加 | `applySync()`, `addText()` | 语义布局（justify/align/padding）在 headless 下必然 `-100707`（UI 打开也不例外）；绝对布局写法实测绕开该步、apply `err_code:0`；旧降级回读护栏保留兜底 |
| 5 | **最终编辑与导出都走原生桥**：真实落盘走 `openDraft → submitEditTask(channel:"studio") → waitForEditTask → getPreviewState`；`startExport()` 先校验 `ready && projectId` 且 `preview.durationUs > 0`（否则抛 `EMPTY_TIMELINE`，不调用 `start_export`），再 POST `start_export {confirmed:true, suppress_inactive_activation:true, unique_output:true}`，按 `jobId` 轮询 `export_status` 并校验输出文件；`runEditAndExport()` 串联全流程 | `src/native-bridge.mjs` | `lyra-cli draft export` 当前客户端不支持；空时间线时原生报 `409 window_not_ready` / 编辑器弹「无法导出，时间线为空」；Studio 编辑任务真正写入后 `preview.durationUs` 由 0 → 4200000 并成功导出 |

## 实测边界（务必先读）

- **零轨道（真空）草稿**：`sync --include-tracks` 只会得到空 `<tracks></tracks>`，蓝图 v2 无法直接 plan/selection；必须先 seed 一条原生主轨。`ensureReady()` 会自动这样做（默认 `ffmpeg` 生成 3s 1080×1920 纯色占位视频，或传 `seedVideoPath`）。
- **headless 下语义布局文字（justify-self/align-self/padding）会触发 `-100707`**：`static-layout` 需要真实文字编辑器 bounds；在 Hub Agent 的 `exec_command` 中恒失败，且已实测“在剪映 UI 中打开草稿”后重试仍失败（宿主需要重新打开 Canvas Draft 会话才恢复访问，但 `-100707` 依旧）。**已升级默认 `add-text` 模板为 `layout="absolute" x="0" y="0.32" scale="1" rotation="0" max_width="-1" max_height="-1"`**：实测 plan 不再生成 `blueprint static-layout`，`apply --sync` 返回 `err_code:0`，回读把位置归一化为 `align-self="center" justify-self="center" offset_y="16%"`（`y=0.32`→offset_y 16%，仍是居中锚点+百分比偏移而非像素绝对坐标）。`-100707` 回读降级护栏仍保留作为兜底。
- **图片/视频叠加**：不触发 `static-layout`，`apply --sync` 可返回 `err_code:0`（已实测一次完整 exit 0 闭环）。
- **`lyra-cli` 授权边界**：裸终端运行 `lyra-cli` 会被真实二进制的 host 进程校验拒绝（`-100015 unauthorized host process`）。`BlueprintKit` 的 `executor` 必须在**已授权的宿主环境**里执行（如 Hub/Studio Agent 的 `exec_command`，或你把 `executor` 换成宿主转发器）。本库的 `LocalLyraExecutor` 直接 `spawn('lyra-cli')`，适用于你在授权 shell 里运行本 CLI/库的场景。原生桥导出不依赖此授权，本机普通进程即可。
- **导出接口的 live 状态（已验证成功）**：第三轮实测 `node src/cli.mjs export --resolution 480P --format MP4 --frame-rate 30` 成功导出真实 mp4（exit 0、耗时 6.72s；854×480 h264 + aac、30fps、4.2s、1,761,666 B），抽帧可见真实视频画面 + 透明 PNG 标题。关键前提：**编辑器 UI 的时间线必须真正有内容**——只通过 hub 授权 shell 里的 `lyra-cli` 写草稿不会进入 App 草稿目录（它落在 `.agent/w/<ref>` shadow 存储），此时 `start_export` 会报 `409 window_not_ready` / 编辑器弹「无法导出，时间线为空」。需使用接入了编辑器上下文的 **Studio 编辑 Agent（`/editor/task`，channel=studio）** 编辑打开的草稿（实测其使用 DraftEditing 工具把真实 mp4 与 PNG 写入草稿，preview duration 变为 4.2s），之后 `start_export` 正常。
- **`resource --import`**：在同一 hub shell 的既有代理环境里实测成功导入本地 mp4 / png（返回 `video1` / `image1`，`persisted:true`），无额外隐式 env 依赖；路径相对 `exec_command` 的 cwd。
- **后台 shell**：非阻塞 `exec_command` 启动（`yield_time_ms`）→ 立即返回 `command_id` → 之后 `read_command_output` 轮询；实测 `sleep 15` 后在后台会话中调用 `lyra-cli sync` 仍 `err_code:0`（host 在 `background_status==="running"` 期间保留代理）。该运行时不允许 `nohup`/`&` 脱离会话，命令随会话终止而结束。

## 用法

### 库 API（在已授权 lyra-cli 的 shell 环境中运行）

```js
import { BlueprintKit, LocalLyraExecutor } from './src/blueprint-kit.mjs';

const kit = new BlueprintKit({
  ref: 'local://my-draft',
  workspacesRoot: './.blueprint-workspaces', // 每个 ref 独立子目录
  executor: new LocalLyraExecutor({ cwd: process.cwd() }),
  seedVideoPath: './assets/seed.mp4',        // 可选：零轨道草稿的种子视频；省略则 ffmpeg 生成占位
});

// 一次完整流程：sync --include-tracks（零轨道自动 seed）→ selection 暂存 → plan → apply --sync → 回读
const result = await kit.addText({ text: '标题文案', startMs: 0, durationMs: 3000, size: 12, color: '#FFFFFF' });
// result.status: 'ok' | 'text_layout_partial'
// result.contentVerified: 回读 XML 是否包含该文案（按解码后文本，不按 id）
// result.layoutDegraded: true 表示 -100707 降级（内容已落盘，定位默认居中）

const status = await kit.readNative('local://another-draft'); // 只读回读另一个 ref
```

### NativeBridgeClient：真实草稿编辑落盘 + 导出（Node import，任意本机进程）

```js
import { NativeBridgeClient } from './src/native-bridge.mjs';

// 默认读 $TMPDIR/infinite-canvas-native-bridge.json；也可传 discoveryPath 或设 JIANYING_NATIVE_BRIDGE_DISCOVERY
const bridge = new NativeBridgeClient({ pollMs: 2000, timeoutMs: 600000 });

// 0) 只读状态 / preview：durationUs 为 0 表示编辑器时间线为空
const preview = await bridge.getPreviewState({ projectId: 'YOUR-PROJECT-ID' }).catch(() => null);
// { ready, projectId, projectName, timelineId, timelineName, durationUs, width, height, title, preview, state }

// 1) 打开草稿（等 ready；若已打开别的草稿，需 confirmSwitch:true 才会调 /editor/project/switch）
const opened = await bridge.openDraft({ projectId: 'YOUR-PROJECT-ID', confirmSwitch: false, timeoutMs: 60000 });
// -> { status: 'already_open' | 'opened' | 'switched', projectId, switched, state }

// 2) 分步调用：提交 Studio 编辑任务（默认 channel:"studio"）并轮询到终态
const submitted = await bridge.submitEditTask({
  projectId: 'YOUR-PROJECT-ID',
  prompt: '把 /abs/main.mp4 加到主轨，把 /abs/title.png 叠加到副轨 0-3000ms。',
  // channel: 'studio'  // 默认，会校验 editorAgentSupport.channel === 'studio'
  // attachmentPaths: ['/abs/ref.png'], agentSessionId, contextVersion 可省略（自动查询 /editor/agent/sessions）
});
// -> { taskId, projectId, requestId, channel, agentSessionId, contextVersion, status, terminal, cursor, events, ... }
const task = await bridge.waitForEditTask({ taskId: submitted.taskId, timeoutMs: 30 * 60 * 1000, pollMs: 3000 });
// -> 最终任务对象；completed 返回；failed/cancelled 抛错；超时抛 EDIT_TASK_TIMEOUT

// 3) 真实导出（480P/MP4/30fps），内部 start_export → 轮询 export_status
const exported = await bridge.startExport({
  projectId: 'YOUR-PROJECT-ID',
  directory: '/abs/output/dir', title: 'my-export',
  resolution: '480P', format: 'MP4', frameRate: 30, outputs: ['video'],
});
// -> { started: { jobId, ... }, result: { status:'completed', terminal:true, artifacts:[...], videoPath, ... } }

// 4) 新建草稿（POST /editor/project/create；返回 projectId，不开草稿、不改 UI）
const created = await bridge.createDraft({ name: '我的AI成片', /* draftId: 可选 UUID */ });
// -> { projectId, name, status:'created', draftId, response }

// 5) 或一步到位：openDraft → submitEditTask → waitForEditTask → preview.durationUs>0 校验 → startExport 轮询
const run = await bridge.runEditAndExport({
  projectId: 'YOUR-PROJECT-ID',
  prompt: '把 /abs/main.mp4 加到主轨，把 /abs/title.png 叠加到副轨 0-3000ms。',
  channel: 'studio',
  exportOptions: { directory: '/abs/output/dir', title: 'my-export', resolution: '480P', format: 'MP4', frameRate: 30, outputs: ['video'] },
});
// -> { projectId, opened, submitted, task, preview:{durationUs,...}, export:{started,result}, elapsedMs }

// 6) 最省事：新建草稿 → 打开 → Studio 编辑 → 轮询 → 预览校验 → 导出 MP4
const full = await bridge.runCreateEditAndExport({
  name: '我的AI成片',
  prompt: '把 /abs/main.mp4 加到主轨，把 /abs/title.png 叠加到副轨 0-3000ms。',
  exportOptions: { directory: '/abs/output/dir', title: 'my-export', resolution: '480P', format: 'MP4', frameRate: 30, outputs: ['video'] },
});
// -> { created:{projectId,...}, projectId, opened, submitted, task, preview, export:{started,result}, elapsedMs }
```

错误全部为 `BlueprintKitError`（带 `.code` 与结构化附加字段），常见 `code`：

- 建草稿/打开：`INVALID_DRAFT_NAME`, `INVALID_DRAFT_ID`, `DRAFT_CREATE_FAILED`, `INVALID_PROJECT_ID`, `PROJECT_SWITCH_REQUIRED`, `DRAFT_OPEN_FAILED`, `DRAFT_OPEN_TIMEOUT`
- 编辑任务：`INVALID_PROMPT`, `EDIT_AGENT_UNAVAILABLE`, `EDIT_AGENT_CHANNEL_MISMATCH`, `EDIT_SESSION_UNAVAILABLE`, `EDIT_TASK_SUBMIT_INVALID`, `EDIT_TASK_FAILED`, `EDIT_TASK_CANCELLED`, `EDIT_TASK_TIMEOUT`
- 预览/导出：`PROJECT_NOT_OPEN`（`getPreviewState` 未 ready 或 projectId 不匹配时抛出）, `EMPTY_TIMELINE`, `INVALID_EXPORT_OPTIONS`, `EXPORT_DIRECTORY_UNAVAILABLE`, `EXPORT_START_INVALID`, `EXPORT_JOB_MISMATCH`, `EXPORT_TIMEOUT`, `EXPORT_FILE_INVALID`

> 兼容说明：`startExport({ allowEmptyTimeline: true })` 可显式跳过空时间线预检（默认 `false`，空时间线直接抛 `EMPTY_TIMELINE` 而不发 `start_export`）。`runEditAndExport` 在任务完成后始终要求 `preview.durationUs > 0`。

### BlueprintKit：蓝图协议验证与模板护栏（需 lyra-cli 授权 shell）

```js
import { BlueprintKit, LocalLyraExecutor } from './src/blueprint-kit.mjs';

const kit = new BlueprintKit({
  ref: 'local://my-draft',
  workspacesRoot: './.blueprint-workspaces',
  executor: new LocalLyraExecutor({ cwd: process.cwd() }),
  seedVideoPath: './assets/seed.mp4', // 可选；省略则由 ffmpeg 生成 3s 占位主轨
});
const result = await kit.addText({ text: '标题文案', startMs: 0, durationMs: 3000, size: 12, color: '#FFFFFF' });
// 默认 transform: layout="absolute" x=0 y=0.32 scale=1 rotation=0 max_width=-1 max_height=-1（可传 x/y/scale/rotation 覆盖）
// result.status: 'ok' | 'text_layout_partial'；contentVerified 按解码文本断言；layoutDegraded 表示兜底降级已发生
const status = await kit.readNative('local://another-draft'); // 只读回读
```

### CLI（薄外皮：解析参数 → 调内核 → 输出 JSON）

```bash
# 蓝图护栏命令：需在已授权 lyra-cli 的宿主 shell 中执行
node src/cli.mjs prepare  --ref local://my-draft --workspaces ./.blueprint-workspaces
node src/cli.mjs add-text --ref local://my-draft --text "标题文案" --duration-ms 3000 --size 12 [--x 0 --y 0.32 --scale 1 --rotation 0] --workspaces ./.blueprint-workspaces
node src/cli.mjs import-asset --ref local://my-draft --path ./title-overlay.png --workspaces ./.blueprint-workspaces
node src/cli.mjs add-image    --ref local://my-draft --asset-ref image1 --duration-ms 3000 --workspaces ./.blueprint-workspaces
node src/cli.mjs status   --ref local://my-draft

# 原生桥命令：普通本机 shell 可直接执行（剪映运行中且目标草稿可打开）
node src/cli.mjs create-draft --name "我的AI成片" [--draft-id <UUID>]

node src/cli.mjs export --project-id <id> --directory /abs/out --title demo --resolution 480P --format MP4 --frame-rate 30 --outputs video

# 一步到位：新建草稿 → 打开 → Studio 编辑 → 轮询 → 预览校验 → 导出 MP4
node src/cli.mjs run-create-export --name "我的AI成片" \
  --prompt "把 /abs/main.mp4 加到主轨，把 /abs/title.png 叠加到副轨 0-3000ms" \
  --directory /abs/out --title demo --resolution 480P --format MP4 --frame-rate 30 --outputs video \
  --channel studio --edit-timeout-ms 1800000 --export-timeout-ms 600000 --poll-ms 2000

# 提交并轮询 Studio 编辑任务（先 openDraft；默认 channel=studio）
node src/cli.mjs edit-task --project-id <id> \
  --prompt "把 /abs/main.mp4 加到主轨，把 /abs/title.png 叠加到副轨 0-3000ms" \
  --channel studio --poll-ms 3000 --timeout-ms 1800000

# 串联：打开草稿 → Studio 编辑任务 → 轮询 → 预览校验 → 导出 MP4 并轮询完成
node src/cli.mjs run-export --project-id <id> \
  --prompt "把 /abs/main.mp4 加到主轨，把 /abs/title.png 叠加到副轨 0-3000ms" \
  --directory /abs/out --title demo --resolution 480P --format MP4 --frame-rate 30 --outputs video \
  --channel studio --edit-timeout-ms 1800000 --export-timeout-ms 600000 --poll-ms 2000
```

- `add-text` / `add-image` 打印 JSON；`ok:true` 表示回读已验证到文案内容/资源 ref；`status:'text_layout_partial'` 时 `layoutDegraded:true`（`-100707` 兜底触发，内容已落盘、定位未生效）。
- `create-draft` 输出 `{projectId, name, status, draftId, response}`；`edit-task` 输出 `{opened, submitted, task}`；`run-export` 输出 `{projectId, opened, submitted, task, preview, export:{started,result}, elapsedMs}`；`run-create-export` 输出 `{created, ...上述 run-export 结果}`。
- 默认 `workspacesRoot` 为 `process.env.BLUEPRINT_KIT_WORKSPACES || <cwd>/.blueprint-workspaces`。
- `edit-task` / `run-export` 常用可选参数：`--confirm-switch`（编辑器已打开其它草稿时才需要）、`--attachments a,b`、`--discovery <path>`、`--request-id` / `--export-request-id`、`--poll-ms`、`--edit-timeout-ms`、`--export-timeout-ms`、`--edit-request-id`、`--agent-session-id`、`--context-version`。

## 测试

```bash
npm test   # node --test test/blueprint-kit.test.mjs（26 项）
```

测试用 `FakeExecutor` 模拟 `lyra-cli` 的信封行为（包括“exit code 非 0 但 err_code 0”“exit code 0 但 err_code -100707”“actual_state_persisted 撒谎”），并用 fake fetch mock HTTP 校验：`start_export → export_status` 请求体与文件校验；`openDraft` 成功/已打开/需 confirmSwitch/失败/超时；`submitEditTask` 默认 `channel:"studio"`、会话查询、channel 不匹配与未就绪会话拒绝；`waitForEditTask` completed / failed / cancelled / 超时；`getPreviewState`；空时间线拦截（`startExport` 与 `runEditAndExport`）；`runEditAndExport` 完整串联与编辑失败不触达导出；`createDraft` 成功/参数校验/原生错误包装；`runCreateEditAndExport` 建→开→编→导出完整串联。

## 文件

- `src/blueprint-kit.mjs` — 状态机核心、XML/Selection 片段构造、护栏
- `src/native-bridge.mjs` — 原生桥内核：发现/健康/状态/preview、`createDraft`、`openDraft`、`submitEditTask`、`getEditTask`/`waitForEditTask`、`startExport`、`runEditAndExport`、`runCreateEditAndExport`
- `src/index.mjs` — 包入口（导出 `BlueprintKit`、`LocalLyraExecutor`、`NativeBridgeClient`、`BlueprintKitError` 等）
- `src/cli.mjs` — 命令行入口
- `src/errors.mjs` — `BlueprintKitError`
- `test/blueprint-kit.test.mjs` — 26 项单元测试
- `SKILL.md`、`AGENTS.md` — 给其他 AI 的完整操作手册/入口指令
- `dist/` — 本地打包产物（tgz / zip + SHA256SUMS；已被 `.gitignore` 排除，可随时用 `npm pack --pack-destination dist` 重新生成）
- `artifacts/` — 本地验收留档目录（已在 `.gitignore` 中排除；个人视频成片不入库、不分发）
- `examples/make_title_overlay.py`、`examples/title-overlay.png` — 透明 PNG 标题/花字贴图生成器与示例

---

## 第二轮集成实测（在 Hub 授权 shell 内运行 BlueprintKit）

把整个 kit 目录复制进 Hub 会话的 workspace（`.blueprint-kit/`），由 `v2-director-agent` 的 `exec_command` 直接运行 `node ./.blueprint-kit/src/cli.mjs …`（hub shell 内 node `v22.23.5`）。实测结果：

| 步骤 | 结果 |
|---|---|
| `add-text --ref local://demo-draft-… --text "BlueprintKit Guard"` | kit **自动初始化 workspace、sync、发现零轨道、自动 seed 主轨（ffmpeg 占位视频）、selection → plan → apply → 回读** 全部跑通；返回 `ok:true, status:"text_layout_partial", contentVerified:true, layoutDegraded:true`（`-100707` 降级护栏按设计生效，文案已落盘） |
| `import-asset --path ./title-overlay.png` | 成功，返回 `assetId:"image1"`，`persisted:true` |
| `add-image --asset-ref image1`（1080×1920 透明 PNG 标题/花字贴图） | **`ok:true, status:"ok", refVerified:true`，exit 0**，回读 `schema_errors=[] / tree_errors=[] / target_schema_compatible=true` |
| 绝对布局文字写法（独立工作区，raw `lyra-cli`）：`<transform layout="absolute" x="0" y="0.32" scale="1" rotation="0" max_width="-1" max_height="-1"/>` | **plan 中不再出现 `blueprint static-layout`**（cmd_list 只有一条 `draft edit --add type=text … --update "transform=1;x=0;y=0.32;scale=1;rotation=0"`）；`apply --sync` 返回 `err_code:0`、exit 0、回读通过。注意：原生回读归一化为 `align-self="center" justify-self="center" offset_y="16%"`（`y=0.32` → offset_y 16%），即语义仍是“居中锚点 + 百分比偏移”，不是像素绝对坐标；其他 x/y 取值映射需另测。 |

结论：
- **透明 PNG 贴图叠加**是当前最稳的标题/花字方案：`examples/make_title_overlay.py` 可生成 1080×1920 透明标题 PNG（示例 `examples/title-overlay.png`），用 kit 的 `import-asset` + `add-image` 两步即可 exit 0 落盘。
- 文字如需绕开 `-100707`，可显式使用 `layout="absolute"` + `x/y`（不写 `justify-self/align-self/padding`）；代价是定位被归一化（`y=0.32` → 回读 `offset_y=16%`）。**kit 默认 `add-text` 现已切换为该绝对布局模板**（本 README 顶部与用法已更新），`-100707` 回读降级护栏保留兜底。

## 导出 start_export 的 live 验证状态（第二轮未完成 → 第三轮已成功）

在正常重启剪映（`ready=true`、`fullscreenReady=true`、有 `editorWindowId`、编辑器打开测试草稿）、调用 `show_window`、调用原生 `/application/activate`（返回 accepted）后，`POST /editor/control start_export` 仍返回 **409 `window_not_ready`**（多次）。当时宿主机前台停留在用户正在使用的 Google Chrome，`frontmost` 始终为 Chrome，剪映窗口未能真正处于前台可交互状态；`export_dialog` 也返回 409 `editor_control_not_applied`。因此**未完成一次真实导出**，`NativeBridgeClient.startExport()` 的请求体/轮询逻辑已按 MCP 连接器 `EditorExportService` 实现并有单元测试（fake fetch 验证 `start_export → export_status` 载荷与文件校验）；待剪映窗口真正前台可交互（不被占用/遮挡）时再跑一次 CLI `export` 即可验证。

### 第三轮补充：window_not_ready 的真实根因与成功导出

- **根因不是单纯前台/焦点**：`window_not_ready` 实际发生在编辑器窗口的时间线为空时——编辑器弹出「无法导出，时间线为空」。
- **为什么为空**：通过 Hub（`v2-director-agent`）授权 shell 运行的 `lyra-cli draft edit` / `draft blueprint` 写入的是 lyra 侧 shadow 存储（`<hub草稿>/.agent/w/<ref>/draft_info.json`，约 21–36KB），不会回写 App 草稿目录 `~/Movies/JianyingPro/User Data/Projects/com.lveditor.draft/<name>/draft_info.json`（编辑器打开时生成的空模板约 292–3.6KB）。设置 `LYRA_CLI_ROOT_WORKSPACE` 或使用绝对路径 ref 都未改变落盘位置（实测 App 文件 mtime/大小不变）。
- **成功路径**：打开草稿后使用原生 `/editor/task`（`editorAgentSupport.channel="studio"`）让内置 **Studio 编辑 Agent** 编辑当前草稿（自然语言描述：把真实 mp4 加主轨、把透明 PNG 叠到副轨 0–3000ms）。其通过 DraftEditing 工具真正写入了 App 草稿（`draft_info.json` 长大到 5.8KB、`preview.durationUs` 从 0 变 3000000→4200000）；随后 `start_export` **exit 0、6.72s 完成**。
- **产物**（验收留档已移至仓库外私有目录，不随仓库/npm 包分发；本地 `artifacts/` 已清理）
  - 容器 `mov,mp4,m4a,3gp,3g2,mj2`；时长 `4.200000 s`；大小 `1,761,666 B`；总码率 `3,355,554 bps`
  - 视频 `h264` `854×480` `yuv420p` `30/1 fps` `3,173,127 bps`；音频 `aac` `171,143 bps`
  - 1.0s 抽帧显示真实 VLOG 画面 + 透明 PNG 标题「城市漫游 / TRAVEL NOTES · 2026」居中叠加；studio agent 报告标题在 0–3000ms 出现、3200ms 后消失、主视频 0–4200ms（30fps 帧对齐）。
- **结论**：BlueprintKit 的「导入/叠加/回读/护栏」适合在授权 shell 中做确定性准备；但要让剪映编辑器/导出看到内容，最终写入必须走绑定编辑器上下文的 Studio 编辑通道（或原生编辑器操作）。这条限制写入 README，后续集成需按此分层。

