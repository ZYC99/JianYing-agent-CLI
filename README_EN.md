<p align="center">
  <img src="./assets/hero-banner.jpg" width="100%" alt="JianYing Agent CLI">
</p>

<h1 align="center">JianYing Agent CLI</h1>

<p align="center">An automation toolkit for AI agents driving JianYing Pro: create drafts from natural language, write real edits, and export MP4 in one step.</p>

<p align="center"><a href="./README.md">中文</a></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green.svg?style=flat-square" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18.17-339933.svg?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 18.17">
  <img src="https://img.shields.io/badge/platform-macOS-lightgrey.svg?style=flat-square&logo=apple&logoColor=white" alt="Platform: macOS">
  <img src="https://img.shields.io/badge/JianYing%20Pro-12.0.0%20tested-blue.svg?style=flat-square" alt="JianYing Pro 12.0.0 tested">
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen.svg?style=flat-square" alt="Zero dependencies">
  <img src="https://img.shields.io/badge/tests-26%20passing-success.svg?style=flat-square" alt="26 tests passing">
</p>

<p align="center">
  <a href="#architecture">Architecture</a> ·
  <a href="#key-features">Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#cli-reference">CLI</a> ·
  <a href="#library-api">API</a> ·
  <a href="#known-limitations-and-verified-boundaries">Limitations</a>
</p>

---

> The npm package and the CLI command are both named `jianying-blueprint-kit`. It has not been published to npm yet, so please install it from this repository.

## Overview

**JianYing Agent CLI** (`jianying-blueprint-kit`) is a **zero-dependency kernel library + thin CLI** built for AI agents such as Codex and Claude Code, used to automate JianYing Pro on macOS (tested version: 12.0.0 build 13700).

The project splits automated editing into two clearly separated layers:

- **Real edits and export (`NativeBridgeClient`)**: connects directly to the local native bridge (loopback HTTP) to create drafts, open drafts, submit **Studio editing agent** tasks, poll progress, and export playable MP4 files.
- **Blueprint validation and template guardrails (`BlueprintKit`)**: inside a host shell authorized for `lyra-cli`, provides protocol validation, main-track seeding for drafts with no tracks, absolute-layout text and transparent PNG overlay templates, and consistently asserts results by `err_code` + readback.

Every command outputs JSON, and every error is a `BlueprintKitError` with a `code`, so agents can determine status reliably without relying on fragile exit codes or log parsing.

## Architecture

```mermaid
flowchart TB
    A["AI Agent<br/>Prompt · CLI · Node API"]

    subgraph NB["NativeBridgeClient · real edits and export (any local shell)"]
        direction LR
        B1["createDraft"] --> B2["openDraft"] --> B3["submitEditTask<br/>channel: studio"] --> B4["waitForEditTask"] --> B5{"preview.durationUs > 0 ?"}
        B5 -- yes --> B6["startExport<br/>poll export_status"] --> MP4["MP4 output"]
        B5 -- no --> B7["throw EMPTY_TIMELINE"]
    end

    subgraph BK["BlueprintKit · blueprint guardrails and templates (needs a lyra-cli-authorized host shell)"]
        direction LR
        C1["sync --include-tracks"] --> C2["auto-seed main track if no tracks"] --> C3["selection → plan → apply --sync"] --> C4["read-only readback check"]
    end

    A ==> NB
    A -.-> BK
    B3 --> APP["JianYing app draft directory<br/>visible and exportable in the editor UI"]
    BK --> SHADOW["lyra shadow storage .agent/w/&lt;ref&gt;<br/>not visible in the editor UI"]
```

| Module | Core responsibility | Explicitly out of scope |
|---|---|---|
| `NativeBridgeClient`<br>`src/native-bridge.mjs` | Real draft creation and opening, submitting and polling Studio edit tasks, preview duration checks, MP4 export | Does not call `lyra-cli`; no blueprint XML / template validation |
| `BlueprintKit` + `LocalLyraExecutor`<br>`src/blueprint-kit.mjs` | Blueprint validation, main-track seeding for drafts with no tracks, `err_code` + readback assertions, `-100707` fallback, absolute-layout text template, transparent PNG overlays, per-`--ref` workspace isolation | Does **not write** to the JianYing app draft directory (only lands in `.agent/w/<ref>` shadow storage) and cannot serve on its own as the final write before export |
| `src/cli.mjs` | Thin wrapper: parses `--key value` arguments, calls kernel methods, outputs JSON (on failure returns `{ok:false, code, message}` and exits non-zero) | No business logic, retries, or state machine |

> **Key finding**: content written through `lyra-cli` in a Hub-authorized shell stays only in shadow storage, which the JianYing UI cannot read; exporting directly fails with `409 window_not_ready` or "timeline is empty". Edits that can actually be exported must be written through the **Studio editing agent** (`NativeBridgeClient.submitEditTask`, `channel: "studio"`).

## Key Features

- **One-step video output**: a single `run-create-export` command chains "create draft → open → Studio edit → poll → preview check → export MP4".
- **Two decoupled layers**: real writes go through the native bridge, while protocol validation and template preparation go through the blueprint library, so shadow state is never mistaken for real edits.
- **Empty-timeline pre-check**: automatically verifies `preview.durationUs > 0` before exporting and throws `EMPTY_TIMELINE` immediately if the timeline is empty, avoiding a pointless `start_export` call.
- **Composable API**: provides the atomic methods `createDraft` / `openDraft` / `submitEditTask` / `waitForEditTask` / `getPreviewState` / `startExport`, as well as the high-level pipelines `runEditAndExport` / `runCreateEditAndExport`.
- **Strict guardrails**: forces `sync --include-tracks` before each operation, auto-seeds a main track when there are no tracks, isolates workspaces per `--ref`, and treats an operation as successful only with `err_code === 0` + an actual readback.
- **Reliable text and title styling**: the default `addText` uses an absolute-layout template (`layout="absolute" x=0 y=0.32 …`) to avoid `-100707`; for complex styled titles, **transparent PNG overlays** are recommended as the most reliable verified approach (see `examples/make_title_overlay.py`).
- **Agent-native experience**: JSON input and output throughout, structured error codes, and bundled [`SKILL.md`](SKILL.md) and [`AGENTS.md`](AGENTS.md) for plugging straight into other AI workflows.
- **Zero third-party dependencies**: uses only Node.js built-in modules (≥ 18.17).

## Requirements

- **System and app**: macOS with JianYing Pro running (required for native-bridge commands).
- **Runtime**: Node.js ≥ 18.17 (ESM).
- **Native-bridge discovery file**: reads `$TMPDIR/infinite-canvas-native-bridge.json` by default; can be overridden with `--discovery <path>`, the constructor option `{ discoveryPath }`, or the `JIANYING_NATIVE_BRIDGE_DISCOVERY` environment variable.
- **Editing channel**: `editorAgentSupport.channel` from `GET /editor/state` must be `"studio"`.
- **Blueprint commands**: must run in a **host shell authorized for `lyra-cli`** (such as a Hub / Studio agent's `exec_command`).
- **Optional dependencies**: `ffmpeg` / `ffprobe` (used to auto-seed a placeholder video for drafts with no tracks and to check exported videos).

## Quick Start

### 1. Installation

```bash
git clone https://github.com/bear-0329/JianYing-agent-CLI.git
cd JianYing-agent-CLI

# Run directly
node src/cli.mjs --help

# Or pack locally and install globally (dist/ is not committed to the repository)
npm pack --pack-destination dist
npm install -g ./dist/jianying-blueprint-kit-0.2.0.tgz
jianying-blueprint-kit --help
```

Importing it as a library:

```js
import { NativeBridgeClient, BlueprintKit, LocalLyraExecutor, BlueprintKitError } from 'jianying-blueprint-kit';
// Subpath imports are supported: 'jianying-blueprint-kit/native-bridge', 'jianying-blueprint-kit/blueprint-kit'
```

### 2. Create a draft, edit, and export an MP4 in one step

Make sure JianYing is running, then run this in a normal terminal:

```bash
node src/cli.mjs run-create-export \
  --name "我的AI成片" \
  --prompt "把 /abs/main.mp4 加到主轨，把 /abs/title.png 叠加到副轨 0-3000ms" \
  --directory /abs/out \
  --title demo \
  --resolution 480P --format MP4 --frame-rate 30 --outputs video
```

The equivalent Node call:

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

If the target draft already exists, use `run-export --project-id <id> …` or `bridge.runEditAndExport({ projectId, prompt, exportOptions })` instead.

## CLI Reference

Usage: `jianying-blueprint-kit <command> [options]` (all commands output JSON).

### Native-bridge commands (work in a normal terminal; JianYing must be running)

| Command | Description | Key options |
|---|---|---|
| `create-draft` | Create a draft (does not switch the current UI) | `--name <name> [--draft-id <id>]` |
| `edit-task` | Open a draft, submit a Studio edit task, and poll until it reaches a terminal state | `--project-id <id> --prompt <text> [--channel studio] [--confirm-switch] [--attachments a,b] [--poll-ms 3000] [--timeout-ms 1800000]` |
| `export` | Export the current draft | `--project-id <id> --directory <abs dir> [--title t] [--resolution 1080P] [--format MP4] [--frame-rate 30] [--outputs video] [--request-id id] [--no-wait] [--allow-empty-timeline]` |
| `run-export` | Open → Studio edit → poll → preview check → export | `--project-id <id> --prompt <text> --directory <abs dir> [export options] [--channel studio] [--confirm-switch] [--edit-timeout-ms 1800000] [--export-timeout-ms 600000] [--poll-ms 2000] [--discovery <path>]` |
| `run-create-export` | Create a draft and run the full `run-export` flow | `--name <name> --prompt <text> --directory <abs dir> [same optional flags as above]` |

### Blueprint commands (require a host shell authorized for `lyra-cli`)

| Command | Description | Key options |
|---|---|---|
| `prepare` | Initialize the workspace, sync, and auto-seed a main track if there are no tracks | `--ref <local://...> [--workspaces <dir>] [--seed-video <mp4>]` |
| `add-text` | Add text (absolute-layout template by default) and verify by readback | `--ref <local://...> --text <text> [--start-ms 0] [--duration-ms 3000] [--size 12] [--color #FFFFFF] [--bold true] [--x 0] [--y 0.32] [--scale 1] [--rotation 0] [--seed-video <mp4>]` |
| `import-asset` | Import a local asset and return its `assetId` | `--ref <local://...> --path <file>` |
| `add-image` | Overlay an imported asset on the timeline and verify by readback | `--ref <local://...> --asset-ref <image1> [--start-ms 0] [--duration-ms 3000] [--x 0] [--y 0] [--scale 1]` |
| `status` | Read-only readback of the draft state | `--ref <local://...>` |

**Common optional flags**: `--workspaces <dir>` (defaults to `$BLUEPRINT_KIT_WORKSPACES` or `<cwd>/.blueprint-workspaces`), `--cwd`, `--ffmpeg`, `--discovery <path>`, `--confirm-switch` (required to switch away from another draft that is already open).

**Return values and error conventions**:
- `add-text` / `add-image`: `ok: true` means the readback confirmed the text or asset ref; `status: "text_layout_partial"` with `layoutDegraded: true` means the `-100707` fallback was triggered (the content was written, but the position was not applied).
- `create-draft` → `{projectId, name, status, draftId, response}`; `edit-task` → `{opened, submitted, task}`; `run-export` → `{projectId, opened, submitted, task, preview, export:{started, result}, elapsedMs}`; `run-create-export` → `{created, …run-export result}`.
- On failure, `{ok:false, code, message, errCode?, errMsg?}` is printed to stderr and the process exits with a non-zero code.

## Library API

### NativeBridgeClient

| Method | Description |
|---|---|
| `createDraft({name, draftId?})` | Create a draft and return its `projectId` |
| `openDraft({projectId, confirmSwitch?})` | Open a draft and wait until it is ready; pass `confirmSwitch: true` if the editor already has another draft open |
| `getEditorState()` / `getPreviewState({projectId?})` | Read the editor state and preview information; `durationUs <= 0` is treated as an empty timeline |
| `submitEditTask({projectId, prompt, channel: 'studio', attachmentPaths?})` | Submit a Studio edit task; session parameters are queried automatically from `/editor/agent/sessions` when omitted |
| `waitForEditTask({taskId, timeoutMs, pollMs})` | Poll the task until it reaches a terminal state; failure / cancellation / timeout each throw their corresponding error code |
| `startExport({projectId, directory, title?, resolution?, format?, frameRate?, outputs?})` | Trigger `start_export`, poll `export_status`, and verify the output file |
| `runEditAndExport({projectId, prompt, exportOptions})` | Chain: open → edit → poll → preview check → export |
| `runCreateEditAndExport({name, prompt, exportOptions})` | Chain: create draft → the full flow above |

Export options: `resolution` ∈ `original | 480P | 720P | 1080P | 2K | 4K | 8K`; `format` ∈ `MP4 | MOV`; `frameRate` ∈ `23.976 | 23.98 | 24 | 25 | 29.97 | 30 | 50 | 59.94 | 60 | 120`; `outputs` is a non-empty subset of `video | audio | gif | subtitle`; `directory` must be an absolute path.

<details>
<summary><strong>Step-by-step example</strong></summary>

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

// Run only in a host shell authorized for lyra-cli
const kit = new BlueprintKit({
  ref: 'local://my-draft',
  workspacesRoot: './.blueprint-workspaces',
  executor: new LocalLyraExecutor({ cwd: process.cwd() }),
  seedVideoPath: './assets/seed.mp4', // optional; if omitted, ffmpeg generates a 3s 1080×1920 placeholder main track
});

const text = await kit.addText({ text: '标题文案', startMs: 0, durationMs: 3000, size: 12, color: '#FFFFFF' });
const imported = await kit.importAsset('./title-overlay.png');
const image = await kit.addImage({ assetRef: imported.assetId, startMs: 0, durationMs: 3000 });
const readback = await kit.readNative('local://my-draft');
```

### Common error codes

- **Draft creation / opening**: `INVALID_DRAFT_NAME`, `INVALID_DRAFT_ID`, `DRAFT_CREATE_FAILED`, `INVALID_PROJECT_ID`, `PROJECT_SWITCH_REQUIRED`, `DRAFT_OPEN_FAILED`, `DRAFT_OPEN_TIMEOUT`
- **Edit tasks**: `INVALID_PROMPT`, `EDIT_AGENT_UNAVAILABLE`, `EDIT_AGENT_CHANNEL_MISMATCH`, `EDIT_SESSION_UNAVAILABLE`, `EDIT_TASK_SUBMIT_INVALID`, `EDIT_TASK_FAILED`, `EDIT_TASK_CANCELLED`, `EDIT_TASK_TIMEOUT`
- **Preview / export**: `PROJECT_NOT_OPEN`, `EMPTY_TIMELINE`, `INVALID_EXPORT_OPTIONS`, `EXPORT_DIRECTORY_UNAVAILABLE`, `EXPORT_START_INVALID`, `EXPORT_JOB_MISMATCH`, `EXPORT_TIMEOUT`, `EXPORT_FILE_INVALID`
- **Blueprint layer**: `MAIN_TRACK_MISSING_UNRECOVERABLE` (tracks exist but the main track is missing; not repaired automatically)

## Known Limitations and Verified Boundaries

- **Shadow storage limitation**: content written by `BlueprintKit` through `lyra-cli` only lands in `<hub draft>/.agent/w/<ref>/draft_info.json`, which the JianYing UI cannot see and which cannot be used directly for export; real writes must go through the Studio editing channel of the native bridge.
- **`lyra-cli` authorization check**: running `lyra-cli` directly in a normal terminal returns `-100015 unauthorized host process`; native-bridge commands are not subject to this restriction.
- **Empty-timeline guard**: when the timeline is empty, native export fails with `409 window_not_ready`; by default the kernel intercepts this earlier as `EMPTY_TIMELINE` when `preview.durationUs <= 0`.
- **Drafts with no tracks**: blueprint v2 cannot operate directly on empty `<tracks>`; `ensureReady()` automatically seeds a placeholder main track.
- **Text layout degradation**: semantic layout triggers `-100707 static-layout` in headless mode; the default absolute-layout template avoids this error, but native readback normalizes the coordinates to a centered anchor + percentage offset (e.g. `y=0.32` → `offset_y="16%"`), so do not make hard assertions on pixel coordinates.
- **Recommended styling approach**: prefer transparent PNG overlays for titles and styled text (see `examples/make_title_overlay.py`, which requires Pillow).
- **Platform scope**: so far only tested on macOS + JianYing Pro 12.0.0 (build 13700).

<details>
<summary><strong>Verified export record</strong></summary>

- Through the native `/editor/task` (`channel: "studio"`), a real MP4 was added to the main track of an open draft and a transparent PNG was overlaid on a secondary track from 0 to 3000 ms; `preview.durationUs` changed from `0` to `4200000`.
- Running `node src/cli.mjs export --resolution 480P --format MP4 --frame-rate 30` finished with `exit 0` in **6.72s**.
- Output video: `854×480` H.264 + AAC, 30fps, duration `4.2s`, size `1,761,666 B`. Verification artifacts are not distributed with the repository.

</details>

## Integrating with Other AI Agents

- Read [`SKILL.md`](SKILL.md) (full operating manual, error codes, and verified pitfalls) and [`AGENTS.md`](AGENTS.md) (entry instructions).
- `npm pack --pack-destination dist` generates a `.tgz` package for quick installation in other AI environments.

## Tests

```bash
npm test   # node --test test/blueprint-kit.test.mjs (all 26 tests pass)
```

The tests use `FakeExecutor` to simulate `lyra-cli` response envelopes (covering cases such as exit codes disagreeing with `err_code` and unreliable `actual_state_persisted`) and a fake fetch to simulate native-bridge HTTP, so they run without launching JianYing.

## Project Structure

```text
assets/hero-banner.jpg         Banner image at the top of the repository
src/native-bridge.mjs          Native-bridge kernel: draft creation, Studio edit tasks, preview checks, export
src/blueprint-kit.mjs          Blueprint state machine, XML / Selection fragment construction, guardrails
src/index.mjs                  Unified package entry point
src/cli.mjs                    Thin CLI wrapper
src/errors.mjs                 BlueprintKitError definition
test/blueprint-kit.test.mjs    26 unit tests
examples/                      Transparent PNG title overlay generator and sample
SKILL.md / AGENTS.md           Operating manual and entry instructions for AI agents
```

## License

[MIT](LICENSE) © 2026 bear-0329
