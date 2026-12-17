# jianying-blueprint-kit — agent instructions

本包用于自动化 macOS 剪映专业版（JianYing Pro 12）的建草稿、真实落盘编辑与 MP4 导出。

**先读 `SKILL.md`（完整操作手册）与 `README.md`（API/CLI 参考与实测边界）。**

核心分层（务必遵守）：

- `NativeBridgeClient`（`src/native-bridge.mjs` / 包入口）：真实草稿创建、打开、Studio 编辑任务提交与轮询、preview 读取、导出。导出前必须让编辑器时间线有内容（`preview.durationUs > 0`）。
- `BlueprintKit`（`src/blueprint-kit.mjs`）：蓝图层护栏与模板（`err_code` + 回读、主轨 seed、默认绝对布局文字、透明 PNG 贴图导入/叠加）。它只写 lyra shadow/workspace，**不能**让剪映编辑器 UI 看到内容，不能单独作为导出前最终落盘；且需在已授权 `lyra-cli` 的宿主 shell 中运行（裸终端 `-100015`）。
- `src/cli.mjs` 只是薄 CLI 外皮：`jianying-blueprint-kit <command>` 输出 JSON；成功/失败以返回码与错误 `code` 为准。
- `src/mcp.mjs`（`jianying-mcp`）是薄 MCP stdio 外皮（零依赖 JSON-RPC 2.0）：只暴露 5 个真实草稿工具 `jianying_create_draft`、`jianying_get_preview_state`、`jianying_edit_task`、`jianying_export`、`jianying_run_create_edit_and_export`，不暴露 BlueprintKit 工具；工具失败返回 `{isError:true, content:[{type:"text", text:"{\"ok\":false,\"code\":...,\"message\":...}"}]}`，进程不崩溃。

快速入口：

```js
import { NativeBridgeClient } from 'jianying-blueprint-kit';
const bridge = new NativeBridgeClient(); // 剪映运行中；读 $TMPDIR/infinite-canvas-native-bridge.json
const run = await bridge.runCreateEditAndExport({ name: 'AI成片', prompt: '编辑指令…', exportOptions: { directory: '/abs/out', title: 'demo', resolution: '480P', format: 'MP4', frameRate: 30, outputs: ['video'] } });
```

或 CLI：`jianying-blueprint-kit run-create-export --name "AI成片" --prompt "<编辑指令>" --directory /abs/out --title demo --resolution 480P --format MP4 --frame-rate 30 --outputs video`。

所有方法对象入参、结构化返回、错误抛带 `code` 的 `BlueprintKitError`，不依赖终端打印或全局状态。详细方法表、错误码与实测坑见 `SKILL.md`。
