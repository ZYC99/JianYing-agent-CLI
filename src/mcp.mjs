#!/usr/bin/env node
// Thin, zero-dependency MCP (Model Context Protocol) stdio server exposing the
// stable NativeBridgeClient tools for real JianYing drafts and MP4 export.
// Transport: newline-delimited JSON-RPC 2.0 on stdin/stdout. stdout is reserved
// exclusively for JSON-RPC messages; diagnostics (if any) go to stderr.

import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlueprintKitError } from './errors.mjs';
import { NativeBridgeClient } from './native-bridge.mjs';

export const SERVER_NAME = 'jianying-mcp';
export const SERVER_VERSION = '0.3.0';
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

export const EXPORT_RESOLUTIONS = ['original', '480P', '720P', '1080P', '2K', '4K', '8K'];
export const EXPORT_FORMATS = ['MP4', 'MOV'];
export const EXPORT_FRAME_RATES = [23.976, 23.98, 24, 25, 29.97, 30, 50, 59.94, 60, 120];
export const EXPORT_OUTPUTS = ['video', 'audio', 'gif', 'subtitle'];

const SERVER_INSTRUCTIONS = [
  'JianYing Agent CLI native-bridge MCP server (macOS + JianYing Pro 12 running).',
  'Exposes only real-draft tools backed by NativeBridgeClient: jianying_create_draft,',
  'jianying_get_preview_state, jianying_edit_task, jianying_export, jianying_run_create_edit_and_export.',
  'All tool results are JSON text content: {ok:true,...} on success, or isError:true with {ok:false,code,message}.',
  'All file and output directory paths must be absolute. BlueprintKit/lyra-cli shadow tools are intentionally not exposed.',
].join(' ');

const TOOL_NAME_PREFIX = 'jianying_';
const CHANNELS = ['studio'];

function s(description, extra = {}) {
  return { description, ...extra };
}

const PROJECT_ID_SCHEMA = s('剪映草稿 projectId（由 jianying_create_draft 或编辑器列表返回的字符串）。 / JianYing draft projectId string returned by jianying_create_draft or the editor project list.', { type: 'string', minLength: 1 });
const DIRECTORY_SCHEMA = s('导出目录的绝对路径（必须 / 开头，自动创建）。 / Absolute output directory path (must start with "/"; created if missing).', { type: 'string', minLength: 1, pattern: '^/' });
const PROMPT_SCHEMA = s('给 Studio 编辑 Agent 的自然语言编辑指令，描述要添加/修改的素材、轨道、时长与位置。 / Natural-language editing instruction for the native Studio editing agent.', { type: 'string', minLength: 1 });
const CHANNEL_SCHEMA = s('原生编辑 Agent 通道。仅支持 studio（默认）。 / Native editing agent channel; only "studio" is supported (default).', { type: 'string', enum: CHANNELS, default: 'studio' });
const CONFIRM_SWITCH_SCHEMA = s('编辑器已打开其它草稿时，是否允许切换到目标草稿（/editor/project/switch confirmed:true）。 / Whether to switch away from another open project (default false).', { type: 'boolean', default: false });
const ATTACHMENT_PATHS_SCHEMA = s('可选：随任务附带的参考文件路径数组。 / Optional reference file paths to attach to the edit task.', { type: 'array', items: { type: 'string', minLength: 1 }, default: [] });
const EXPORT_COMMON_PROPERTIES = {
  title: s('导出文件名（不含扩展名，≤180 字符，不能含 <>:"/\\|?* 或首尾点/空格）。 / Export title without extension (<=180 chars; no <>:"/\\|?*).', { type: 'string', minLength: 1, maxLength: 180 }),
  resolution: s('导出分辨率。 / Export resolution.', { type: 'string', enum: EXPORT_RESOLUTIONS }),
  format: s('导出格式，默认 MP4。 / Export container format; defaults to MP4.', { type: 'string', enum: EXPORT_FORMATS, default: 'MP4' }),
  frameRate: s('导出帧率（可选，透传原生导出）。 / Export frame rate (optional; passed to native export).', { type: 'number', enum: EXPORT_FRAME_RATES }),
  outputs: s('输出产物类型，非空且不重复，默认 ["video"]。 / Non-empty unique output kinds; defaults to ["video"].', { type: 'array', items: { type: 'string', enum: EXPORT_OUTPUTS }, minItems: 1, maxItems: 4, uniqueItems: true, default: ['video'] }),
};
const POLL_MS_SCHEMA = s('轮询间隔毫秒（可选）。 / Polling interval in milliseconds (optional).', { type: 'integer', minimum: 1 });
const TIMEOUT_MS_SCHEMA = s('导出轮询超时毫秒（可选）。 / Export polling timeout in milliseconds (optional).', { type: 'integer', minimum: 1 });

// ---------------------------------------------------------------------------
// Argument validation (keeps tool failures structured even if a client skips
// inputSchema validation)
// ---------------------------------------------------------------------------

function invalidArguments(message) {
  return new BlueprintKitError('INVALID_ARGUMENTS', message);
}

function assertArgsObject(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalidArguments('arguments must be a JSON object');
}

function rejectUnknownArguments(args, allowed) {
  const unknown = Object.keys(args).filter((key) => !allowed.includes(key));
  if (unknown.length) throw invalidArguments(`unknown argument(s): ${unknown.join(', ')}`);
}

function requireString(args, key) {
  if (typeof args[key] !== 'string' || !args[key].trim()) throw invalidArguments(`"${key}" is required and must be a non-empty string`);
  return args[key];
}

function optionalString(args, key) {
  if (args[key] === undefined) return undefined;
  if (typeof args[key] !== 'string' || !args[key].trim()) throw invalidArguments(`"${key}" must be a non-empty string when provided`);
  return args[key];
}

function optionalBoolean(args, key) {
  if (args[key] === undefined) return undefined;
  if (typeof args[key] !== 'boolean') throw invalidArguments(`"${key}" must be a boolean`);
  return args[key];
}

function optionalInteger(args, key, { min = 1 } = {}) {
  if (args[key] === undefined) return undefined;
  if (!Number.isInteger(args[key]) || args[key] < min) throw invalidArguments(`"${key}" must be an integer >= ${min}`);
  return args[key];
}

function optionalEnum(args, key, allowed, { label = key } = {}) {
  if (args[key] === undefined) return undefined;
  if (!allowed.includes(args[key])) throw invalidArguments(`"${label}" must be one of: ${allowed.join(', ')}`);
  return args[key];
}

function optionalOutputs(args) {
  const value = args.outputs;
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > EXPORT_OUTPUTS.length || new Set(value).size !== value.length || value.some((v) => !EXPORT_OUTPUTS.includes(v))) {
    throw invalidArguments(`"outputs" must be a non-empty unique subset of: ${EXPORT_OUTPUTS.join(', ')}`);
  }
  return value;
}

function optionalStringArray(args, key) {
  const value = args[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !v.trim())) throw invalidArguments(`"${key}" must be an array of non-empty strings`);
  return value;
}

function requireAbsolutePath(args, key) {
  const value = requireString(args, key);
  if (!isAbsolute(value)) throw invalidArguments(`"${key}" must be an absolute path starting with "/"`);
  return value;
}

function readChannel(args) {
  return optionalEnum(args, 'channel', CHANNELS) ?? 'studio';
}

function readExportOptions(args) {
  return {
    directory: requireAbsolutePath(args, 'directory'),
    title: optionalString(args, 'title'),
    resolution: optionalEnum(args, 'resolution', EXPORT_RESOLUTIONS),
    format: optionalEnum(args, 'format', EXPORT_FORMATS) ?? 'MP4',
    frameRate: optionalEnum(args, 'frameRate', EXPORT_FRAME_RATES),
    outputs: optionalOutputs(args) ?? ['video'],
  };
}

// ---------------------------------------------------------------------------
// Tool definitions (only stable NativeBridgeClient operations on real drafts)
// ---------------------------------------------------------------------------

export const TOOL_DEFINITIONS = [
  {
    name: 'jianying_create_draft',
    description: '新建一个空的剪映草稿（不打开编辑器），返回 projectId。 / Create a new empty JianYing draft via the native bridge (POST /editor/project/create) without opening it; returns {projectId, name, status, draftId}. Use jianying_edit_task or jianying_run_create_edit_and_export next. Requires macOS and a running JianYing Pro app.',
    inputSchema: {
      type: 'object',
      properties: {
        name: s('新草稿名称（非空字符串）。 / Name of the new draft (non-empty string).', { type: 'string', minLength: 1 }),
        draftId: s('可选：调用方提供的草稿 ID（建议 UUID）；省略时自动生成。 / Optional caller-supplied draft ID (UUID recommended); generated when omitted.', { type: 'string', minLength: 1 }),
        timeoutMs: s('创建请求超时毫秒（可选，默认 30000）。 / Create request timeout in milliseconds (optional, default 30000).', { type: 'integer', minimum: 1 }),
      },
      required: ['name'],
      additionalProperties: false,
    },
    async handler(args, client) {
      assertArgsObject(args);
      rejectUnknownArguments(args, ['name', 'draftId', 'timeoutMs']);
      const name = requireString(args, 'name');
      const draftId = optionalString(args, 'draftId');
      const timeoutMs = optionalInteger(args, 'timeoutMs');
      return client.createDraft({ name, draftId, timeoutMs });
    },
  },
  {
    name: 'jianying_get_preview_state',
    description: '读取当前剪映编辑器状态与 preview.durationUs（0 表示时间线为空）。 / Read the current editor state and preview.durationUs via the native bridge. durationUs === 0 means the timeline is empty and export would be rejected. Optionally verify that a specific projectId is currently open.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: s('可选：要求当前编辑器已打开并 ready 的 projectId；不匹配或未就绪会返回 PROJECT_NOT_OPEN。 / Optional projectId that must be currently open and ready; otherwise PROJECT_NOT_OPEN is returned.', { type: 'string', minLength: 1 }),
      },
      additionalProperties: false,
    },
    async handler(args, client) {
      assertArgsObject(args);
      rejectUnknownArguments(args, ['projectId']);
      const projectId = optionalString(args, 'projectId');
      return projectId === undefined ? client.getPreviewState() : client.getPreviewState({ projectId });
    },
  },
  {
    name: 'jianying_edit_task',
    description: '打开草稿并通过原生 Studio 编辑 Agent 执行自然语言编辑任务，轮询任务直到完成或失败（落盘到剪映编辑器真实可见的草稿）。 / Open the draft, submit a native Studio edit task (POST /editor/task, channel=studio) and poll GET /editor/task until terminal. Writes to the real app draft visible to the editor and export. Returns {opened, submitted, task}.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: PROJECT_ID_SCHEMA,
        prompt: PROMPT_SCHEMA,
        channel: CHANNEL_SCHEMA,
        confirmSwitch: CONFIRM_SWITCH_SCHEMA,
        attachmentPaths: ATTACHMENT_PATHS_SCHEMA,
        timeoutMs: s('等待编辑任务完成的超时毫秒（可选，默认 1800000 = 30 分钟）。 / Edit task polling timeout in milliseconds (optional, default 1800000).', { type: 'integer', minimum: 1 }),
        pollMs: POLL_MS_SCHEMA,
      },
      required: ['projectId', 'prompt'],
      additionalProperties: false,
    },
    async handler(args, client) {
      assertArgsObject(args);
      rejectUnknownArguments(args, ['projectId', 'prompt', 'channel', 'confirmSwitch', 'attachmentPaths', 'timeoutMs', 'pollMs']);
      const projectId = requireString(args, 'projectId');
      const prompt = requireString(args, 'prompt');
      const channel = readChannel(args);
      const confirmSwitch = optionalBoolean(args, 'confirmSwitch') ?? false;
      const attachmentPaths = optionalStringArray(args, 'attachmentPaths');
      const timeoutMs = optionalInteger(args, 'timeoutMs');
      const pollMs = optionalInteger(args, 'pollMs');
      const opened = await client.openDraft({ projectId, confirmSwitch });
      const submitted = await client.submitEditTask({ projectId, prompt, channel, attachmentPaths });
      const task = await client.waitForEditTask({ taskId: submitted.taskId, timeoutMs, pollMs });
      return { opened, submitted, task };
    },
  },
  {
    name: 'jianying_export',
    description: '检查目标草稿的时间线非空（preview.durationUs > 0）后，通过原生桥 start_export 导出 MP4 并轮询 export_status 直到完成。草稿必须已在剪映编辑器中打开。 / Export the currently opened draft via the native bridge after verifying a non-empty timeline: POST /editor/control start_export then poll export_status until terminal. Returns {started, result}; empty timelines fail with EMPTY_TIMELINE instead of calling start_export.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: PROJECT_ID_SCHEMA,
        directory: DIRECTORY_SCHEMA,
        ...EXPORT_COMMON_PROPERTIES,
        timeoutMs: TIMEOUT_MS_SCHEMA,
        pollMs: POLL_MS_SCHEMA,
      },
      required: ['projectId', 'directory'],
      additionalProperties: false,
    },
    async handler(args, client) {
      assertArgsObject(args);
      rejectUnknownArguments(args, ['projectId', 'directory', 'title', 'resolution', 'format', 'frameRate', 'outputs', 'timeoutMs', 'pollMs']);
      const projectId = requireString(args, 'projectId');
      const exportOptions = readExportOptions(args);
      const timeoutMs = optionalInteger(args, 'timeoutMs');
      const pollMs = optionalInteger(args, 'pollMs');
      return client.startExport({
        projectId,
        directory: exportOptions.directory,
        title: exportOptions.title,
        resolution: exportOptions.resolution,
        format: exportOptions.format,
        frameRate: exportOptions.frameRate,
        outputs: exportOptions.outputs,
        timeoutMs,
        pollMs,
      });
    },
  },
  {
    name: 'jianying_run_create_edit_and_export',
    description: '一站式：新建草稿 → 打开草稿 → 提交并轮询 Studio 编辑任务 → 校验 preview.durationUs > 0 → 导出 MP4 并轮询完成。 / One-call pipeline: create a new draft, open it, run a native Studio edit task to completion, verify a non-empty timeline (preview.durationUs > 0), then export MP4 and poll export_status until completion. Returns {created, projectId, opened, submitted, task, preview, export:{started,result}, elapsedMs}. Requires macOS and a running JianYing Pro app.',
    inputSchema: {
      type: 'object',
      properties: {
        name: s('新草稿名称（非空字符串）。 / Name of the new draft (non-empty string).', { type: 'string', minLength: 1 }),
        draftId: s('可选：调用方提供的草稿 ID（建议 UUID）；省略时自动生成。 / Optional caller-supplied draft ID (UUID recommended); generated when omitted.', { type: 'string', minLength: 1 }),
        prompt: PROMPT_SCHEMA,
        channel: CHANNEL_SCHEMA,
        confirmSwitch: CONFIRM_SWITCH_SCHEMA,
        attachmentPaths: ATTACHMENT_PATHS_SCHEMA,
        directory: DIRECTORY_SCHEMA,
        ...EXPORT_COMMON_PROPERTIES,
        editTimeoutMs: s('等待编辑任务完成的超时毫秒（可选，默认 1800000）。 / Edit task polling timeout in milliseconds (optional, default 1800000).', { type: 'integer', minimum: 1 }),
        exportTimeoutMs: s('等待导出完成的超时毫秒（可选，默认 600000）。 / Export polling timeout in milliseconds (optional, default 600000).', { type: 'integer', minimum: 1 }),
        pollMs: POLL_MS_SCHEMA,
      },
      required: ['name', 'prompt', 'directory'],
      additionalProperties: false,
    },
    async handler(args, client) {
      assertArgsObject(args);
      rejectUnknownArguments(args, ['name', 'draftId', 'prompt', 'channel', 'confirmSwitch', 'attachmentPaths', 'directory', 'title', 'resolution', 'format', 'frameRate', 'outputs', 'editTimeoutMs', 'exportTimeoutMs', 'pollMs']);
      const name = requireString(args, 'name');
      const draftId = optionalString(args, 'draftId');
      const prompt = requireString(args, 'prompt');
      const channel = readChannel(args);
      const confirmSwitch = optionalBoolean(args, 'confirmSwitch') ?? false;
      const attachmentPaths = optionalStringArray(args, 'attachmentPaths');
      const exportOptions = readExportOptions(args);
      const editTimeoutMs = optionalInteger(args, 'editTimeoutMs');
      const exportTimeoutMs = optionalInteger(args, 'exportTimeoutMs');
      const pollMs = optionalInteger(args, 'pollMs');
      return client.runCreateEditAndExport({
        name,
        draftId,
        prompt,
        channel,
        confirmSwitch,
        attachmentPaths,
        exportOptions,
        editTimeoutMs,
        editPollMs: pollMs,
        exportTimeoutMs,
        exportPollMs: pollMs,
      });
    },
  },
];

const TOOLS_BY_NAME = new Map(TOOL_DEFINITIONS.map(({ name, description, inputSchema }) => [name, { name, description, inputSchema }]));
export const MCP_TOOLS = Object.freeze(TOOL_DEFINITIONS.map(({ name }) => TOOLS_BY_NAME.get(name)));

// ---------------------------------------------------------------------------
// MCP / JSON-RPC 2.0 handling
// ---------------------------------------------------------------------------

function toolSuccessResult(payload) {
  const body = payload && typeof payload === 'object' ? { ok: true, ...payload } : { ok: true, result: payload };
  return { content: [{ type: 'text', text: JSON.stringify(body) }] };
}

function toolErrorResult(error) {
  const code = error && typeof error.code === 'string' && error.code ? error.code : 'INTERNAL_ERROR';
  const message = error && typeof error.message === 'string' ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ ok: false, code, message }) }],
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Create a stateful MCP handler bound to a NativeBridgeClient instance.
 * Returns null for notifications (no response must be written).
 * `client` is injectable for tests; defaults to a real NativeBridgeClient.
 */
export function createMcpHandler({ client = new NativeBridgeClient(), version = SERVER_VERSION } = {}) {
  async function handleMessage(message) {
    if (Array.isArray(message)) {
      if (message.length === 0) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
      const responses = (await Promise.all(message.map((item) => handleMessage(item)))).filter((r) => r !== null && r !== undefined);
      return responses.length ? responses : null;
    }
    if (!isPlainObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      const hasId = isPlainObject(message) && Object.prototype.hasOwnProperty.call(message, 'id');
      return { jsonrpc: '2.0', id: hasId ? message.id ?? null : null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const isNotification = !Object.prototype.hasOwnProperty.call(message, 'id');
    const { id, method, params } = message;
    if (isNotification) {
      // notifications/initialized, notifications/cancelled, etc. never receive replies.
      return null;
    }
    try {
      if (method === 'initialize') {
        const requested = isPlainObject(params) ? params.protocolVersion : undefined;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: SERVER_NAME, version },
            instructions: SERVER_INSTRUCTIONS,
          },
        };
      }
      if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
      if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
      if (method === 'tools/call') {
        if (!isPlainObject(params) || typeof params.name !== 'string' || !params.name) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: tools/call requires a string "name"' } };
        }
        if (params.arguments !== undefined && !isPlainObject(params.arguments)) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: "arguments" must be an object' } };
        }
        const tool = TOOL_DEFINITIONS.find((entry) => entry.name === params.name);
        if (!tool) return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${params.name}` } };
        try {
          const output = await tool.handler(params.arguments ?? {}, client);
          return { jsonrpc: '2.0', id, result: toolSuccessResult(output) };
        } catch (error) {
          // Tool execution failures are MCP tool results, never process crashes.
          return { jsonrpc: '2.0', id, result: toolErrorResult(error) };
        }
      }
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (error) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: error && error.message ? error.message : 'Internal error' } };
    }
  }
  return handleMessage;
}

/**
 * Run the newline-delimited JSON-RPC 2.0 stdio transport.
 * Injected input/output streams make the transport testable without spawning.
 */
export function runStdioServer({ input = process.stdin, output = process.stdout, client, log } = {}) {
  const debug = typeof log === 'function' ? log : () => {};
  const handleMessage = createMcpHandler({ client });
  return new Promise((resolve) => {
    let buffer = '';
    let pending = 0;
    let ended = false;
    let resolved = false;
    const finishIfDone = () => {
      if (!resolved && ended && pending === 0) {
        resolved = true;
        resolve();
      }
    };
    const write = (obj) => {
      try {
        output.write(`${JSON.stringify(obj)}\n`);
      } catch (error) {
        debug(`[jianying-mcp] stdout write failed: ${error && error.message ? error.message : error}\n`);
      }
    };
    const processLine = (line) => {
      if (!line.trim()) return;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      pending++;
      let responded = false;
      Promise.resolve()
        .then(() => handleMessage(message))
        .then((response) => {
          if (response !== null && response !== undefined) {
            responded = true;
            write(response);
          }
        })
        .catch((error) => {
          debug(`[jianying-mcp] internal error: ${error && error.stack ? error.stack : error}\n`);
          if (!responded && isPlainObject(message) && Object.prototype.hasOwnProperty.call(message, 'id')) {
            write({ jsonrpc: '2.0', id: message.id ?? null, error: { code: -32603, message: 'Internal error' } });
          }
        })
        .finally(() => {
          pending--;
          finishIfDone();
        });
    };
    const flushCompleteLines = (final = false) => {
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, '');
        buffer = buffer.slice(newlineIndex + 1);
        processLine(line);
      }
      if (final && buffer.length) {
        processLine(buffer.replace(/\r$/, ''));
        buffer = '';
      }
    };
    if (input.setEncoding) input.setEncoding('utf8');
    input.on('data', (chunk) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      flushCompleteLines(false);
    });
    input.on('end', () => {
      flushCompleteLines(true);
      ended = true;
      finishIfDone();
    });
    input.on('error', (error) => {
      debug(`[jianying-mcp] stdin error: ${error && error.message ? error.message : error}\n`);
      ended = true;
      finishIfDone();
    });
    if (input.readableEnded) {
      ended = true;
      finishIfDone();
    }
  });
}

const isMainModule = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
})();

if (isMainModule) {
  const debugLog = process.env.JIANYING_MCP_DEBUG === '1' ? (line) => process.stderr.write(line) : undefined;
  runStdioServer({ log: debugLog }).catch((error) => {
    process.stderr.write(`[jianying-mcp] fatal: ${error && error.stack ? error.stack : error}\n`);
    process.exitCode = 1;
  });
}
