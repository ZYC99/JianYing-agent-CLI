import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlueprintKitError } from '../src/errors.mjs';
import {
  createMcpHandler,
  runStdioServer,
  MCP_TOOLS,
  SERVER_NAME,
  SERVER_VERSION,
  EXPORT_RESOLUTIONS,
  EXPORT_FORMATS,
  EXPORT_FRAME_RATES,
  EXPORT_OUTPUTS,
} from '../src/mcp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

class FakeClient {
  constructor(overrides = {}) {
    this.calls = [];
    this.overrides = overrides;
  }
  async _call(method, args) {
    this.calls.push({ method, args });
    const override = this.overrides[method];
    if (override instanceof Error) throw override;
    if (typeof override === 'function') return override(args);
    if (override !== undefined) return override;
    switch (method) {
      case 'createDraft': return { projectId: 'proj-new', name: args.name, status: 'created', draftId: args.draftId ?? 'AUTO-ID', response: { accepted: true } };
      case 'getPreviewState': return { ready: true, projectId: args?.projectId ?? 'proj-1', projectName: 'Demo', timelineId: 'tl-1', timelineName: '时间线01', durationUs: 4200000, width: 1920, height: 1080, title: 'Demo', preview: { durationUs: 4200000 }, state: { ready: true } };
      case 'openDraft': return { status: 'opened', projectId: args.projectId, switched: false, state: {} };
      case 'submitEditTask': return { taskId: 'task-1', projectId: args.projectId, channel: args.channel, status: 'running', terminal: false };
      case 'waitForEditTask': return { taskId: args.taskId, status: 'completed', terminal: true, lastMessage: 'done' };
      case 'startExport': return { started: { jobId: 'job-1', projectId: args.projectId }, result: { status: 'completed', terminal: true, videoPath: '/abs/out/demo.mp4' } };
      case 'runCreateEditAndExport': return { created: { projectId: 'proj-new', name: args.name }, projectId: 'proj-new', opened: { status: 'opened' }, submitted: { taskId: 'task-1' }, task: { status: 'completed', terminal: true }, preview: { durationUs: 4200000 }, export: { result: { status: 'completed', videoPath: '/abs/out/demo.mp4' } }, elapsedMs: 1234 };
      default: throw new Error(`unexpected method ${method}`);
    }
  }
  createDraft(args) { return this._call('createDraft', args); }
  getPreviewState(args) { return this._call('getPreviewState', args); }
  openDraft(args) { return this._call('openDraft', args); }
  submitEditTask(args) { return this._call('submitEditTask', args); }
  waitForEditTask(args) { return this._call('waitForEditTask', args); }
  startExport(args) { return this._call('startExport', args); }
  runCreateEditAndExport(args) { return this._call('runCreateEditAndExport', args); }
}

function parseText(result) {
  assert.equal(result.content[0].type, 'text');
  return JSON.parse(result.content[0].text);
}

test('mcp server version matches package.json 0.3.0', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.3.0');
  assert.equal(SERVER_VERSION, '0.3.0');
  assert.equal(SERVER_NAME, 'jianying-mcp');
  assert.equal(pkg.bin['jianying-mcp'], 'src/mcp.mjs');
  assert.equal(pkg.exports['./mcp'], './src/mcp.mjs');
});

test('initialize negotiates protocol version and advertises tools capability', async () => {
  const handle = createMcpHandler({ client: new FakeClient() });
  const res = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } });
  assert.equal(res.jsonrpc, '2.0');
  assert.equal(res.id, 1);
  assert.equal(res.result.protocolVersion, '2024-11-05');
  assert.deepEqual(res.result.capabilities, { tools: { listChanged: false } });
  assert.deepEqual(res.result.serverInfo, { name: 'jianying-mcp', version: '0.3.0' });
  assert.equal(typeof res.result.instructions, 'string');
  assert.match(res.result.instructions, /NativeBridgeClient/);
  const fallback = await handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  assert.equal(fallback.result.protocolVersion, '2025-06-18');
});

test('notifications/initialized and other notifications produce no response', async () => {
  const handle = createMcpHandler({ client: new FakeClient() });
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }), null);
  assert.equal(await handle({ jsonrpc: '2.0', method: 'unknown/notification' }), null);
});

test('ping returns an empty result', async () => {
  const handle = createMcpHandler({ client: new FakeClient() });
  const res = await handle({ jsonrpc: '2.0', id: 'p-1', method: 'ping' });
  assert.deepEqual(res, { jsonrpc: '2.0', id: 'p-1', result: {} });
});

test('tools/list exposes exactly the five stable real-draft NativeBridge tools with complete schemas', async () => {
  const handle = createMcpHandler({ client: new FakeClient() });
  const res = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = res.result.tools.map((t) => t.name);
  assert.deepEqual(names, [
    'jianying_create_draft',
    'jianying_get_preview_state',
    'jianying_edit_task',
    'jianying_export',
    'jianying_run_create_edit_and_export',
  ]);
  assert.equal(MCP_TOOLS.length, 5);
  assert.equal(names.some((n) => /blueprint|add_text|lyra/i.test(n)), false, 'shadow-only blueprint tools must not be exposed');
  const byName = Object.fromEntries(res.result.tools.map((t) => [t.name, t]));
  for (const tool of res.result.tools) {
    assert.ok(tool.description.length > 30, `${tool.name} has a bilingual description`);
    assert.match(tool.description, /[\u4e00-\u9fff]/, 'description contains Chinese');
    assert.match(tool.description, /[A-Za-z]{4,}/, 'description contains English');
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(typeof tool.inputSchema.properties, 'object');
  }
  assert.deepEqual(byName.jianying_create_draft.inputSchema.required, ['name']);
  assert.equal(byName.jianying_get_preview_state.inputSchema.required, undefined);
  assert.deepEqual(byName.jianying_edit_task.inputSchema.required, ['projectId', 'prompt']);
  assert.deepEqual(byName.jianying_edit_task.inputSchema.properties.channel.enum, ['studio']);
  assert.deepEqual(byName.jianying_export.inputSchema.required, ['projectId', 'directory']);
  assert.deepEqual(byName.jianying_export.inputSchema.properties.resolution.enum, EXPORT_RESOLUTIONS);
  assert.deepEqual(byName.jianying_export.inputSchema.properties.format.enum, EXPORT_FORMATS);
  assert.deepEqual(byName.jianying_export.inputSchema.properties.frameRate.enum, EXPORT_FRAME_RATES);
  assert.deepEqual(byName.jianying_export.inputSchema.properties.outputs.items.enum, EXPORT_OUTPUTS);
  assert.equal(byName.jianying_export.inputSchema.properties.directory.pattern, '^/');
  assert.match(byName.jianying_export.inputSchema.properties.directory.description, /Absolute|绝对路径/);
  assert.deepEqual(byName.jianying_run_create_edit_and_export.inputSchema.required, ['name', 'prompt', 'directory']);
  assert.equal(byName.jianying_run_create_edit_and_export.inputSchema.properties.directory.pattern, '^/');
  assert.deepEqual(byName.jianying_run_create_edit_and_export.inputSchema.properties.format.enum, EXPORT_FORMATS);
});

test('tools/call jianying_create_draft forwards args and returns JSON text content', async () => {
  const client = new FakeClient();
  const handle = createMcpHandler({ client });
  const res = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'jianying_create_draft', arguments: { name: 'My Draft', draftId: 'D-1', timeoutMs: 30000 } } });
  assert.equal(res.id, 3);
  assert.equal(res.result.isError, undefined);
  const payload = parseText(res.result);
  assert.equal(payload.ok, true);
  assert.equal(payload.projectId, 'proj-new');
  assert.equal(payload.name, 'My Draft');
  assert.deepEqual(client.calls, [{ method: 'createDraft', args: { name: 'My Draft', draftId: 'D-1', timeoutMs: 30000 } }]);
});

test('tools/call jianying_get_preview_state returns preview.durationUs with or without projectId', async () => {
  const client = new FakeClient();
  const handle = createMcpHandler({ client });
  const withProject = await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'jianying_get_preview_state', arguments: { projectId: 'proj-1' } } });
  const payload = parseText(withProject.result);
  assert.equal(payload.ok, true);
  assert.equal(payload.durationUs, 4200000);
  assert.deepEqual(client.calls[0], { method: 'getPreviewState', args: { projectId: 'proj-1' } });
  const without = await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'jianying_get_preview_state' } });
  assert.equal(parseText(without.result).ok, true);
  assert.equal(client.calls[1].method, 'getPreviewState');
  assert.equal(client.calls[1].args, undefined);
});

test('tools/call jianying_edit_task opens, submits with studio default and polls the task', async () => {
  const client = new FakeClient();
  const handle = createMcpHandler({ client });
  const res = await handle({
    jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: { name: 'jianying_edit_task', arguments: { projectId: 'proj-1', prompt: '加主轨视频和标题图', confirmSwitch: true, attachmentPaths: ['/abs/ref.png'], timeoutMs: 5000, pollMs: 100 } },
  });
  const payload = parseText(res.result);
  assert.equal(payload.ok, true);
  assert.equal(payload.opened.status, 'opened');
  assert.equal(payload.submitted.taskId, 'task-1');
  assert.equal(payload.task.status, 'completed');
  assert.deepEqual(client.calls.map((c) => c.method), ['openDraft', 'submitEditTask', 'waitForEditTask']);
  assert.deepEqual(client.calls[0].args, { projectId: 'proj-1', confirmSwitch: true });
  assert.deepEqual(client.calls[1].args, { projectId: 'proj-1', prompt: '加主轨视频和标题图', channel: 'studio', attachmentPaths: ['/abs/ref.png'] });
  assert.deepEqual(client.calls[2].args, { taskId: 'task-1', timeoutMs: 5000, pollMs: 100 });
});

test('tools/call jianying_export applies MP4/video defaults and forwards export options', async () => {
  const client = new FakeClient();
  const handle = createMcpHandler({ client });
  const res = await handle({
    jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: { name: 'jianying_export', arguments: { projectId: 'proj-1', directory: '/abs/out', title: 'demo', resolution: '480P', frameRate: 30, timeoutMs: 60000, pollMs: 250 } },
  });
  const payload = parseText(res.result);
  assert.equal(payload.ok, true);
  assert.equal(payload.result.status, 'completed');
  assert.deepEqual(client.calls[0], {
    method: 'startExport',
    args: { projectId: 'proj-1', directory: '/abs/out', title: 'demo', resolution: '480P', format: 'MP4', frameRate: 30, outputs: ['video'], timeoutMs: 60000, pollMs: 250 },
  });
});

test('tools/call jianying_run_create_edit_and_export forwards full pipeline args and exportOptions', async () => {
  const client = new FakeClient();
  const handle = createMcpHandler({ client });
  const res = await handle({
    jsonrpc: '2.0', id: 8, method: 'tools/call',
    params: { name: 'jianying_run_create_edit_and_export', arguments: { name: 'AI成片', prompt: '编辑当前草稿', directory: '/abs/out', resolution: '1080P', frameRate: 30, editTimeoutMs: 60000, exportTimeoutMs: 120000, pollMs: 200 } },
  });
  const payload = parseText(res.result);
  assert.equal(payload.ok, true);
  assert.equal(payload.created.projectId, 'proj-new');
  assert.equal(client.calls[0].method, 'runCreateEditAndExport');
  assert.deepEqual(client.calls[0].args, {
    name: 'AI成片', draftId: undefined, prompt: '编辑当前草稿', channel: 'studio', confirmSwitch: false, attachmentPaths: undefined,
    exportOptions: { directory: '/abs/out', title: undefined, resolution: '1080P', format: 'MP4', frameRate: 30, outputs: ['video'] },
    editTimeoutMs: 60000, editPollMs: 200, exportTimeoutMs: 120000, exportPollMs: 200,
  });
});

test('argument validation failures return isError:true INVALID_ARGUMENTS without calling the client', async () => {
  const cases = [
    ['jianying_create_draft', {}, /name/],
    ['jianying_create_draft', { name: '' }, /name/],
    ['jianying_create_draft', { name: 'ok', extra: 1 }, /unknown argument/],
    ['jianying_get_preview_state', { unexpected: true }, /unknown argument/],
    ['jianying_edit_task', { projectId: 'p1' }, /prompt/],
    ['jianying_edit_task', { projectId: 'p1', prompt: 'x', channel: 'legacy' }, /channel/],
    ['jianying_export', { projectId: 'p1', directory: 'relative/out' }, /absolute path/],
    ['jianying_export', { projectId: 'p1', directory: '/abs/out', resolution: '999P' }, /resolution/],
    ['jianying_export', { projectId: 'p1', directory: '/abs/out', format: 'AVI' }, /format/],
    ['jianying_export', { projectId: 'p1', directory: '/abs/out', frameRate: 29 }, /frameRate/],
    ['jianying_export', { projectId: 'p1', directory: '/abs/out', outputs: [] }, /outputs/],
    ['jianying_export', { projectId: 'p1', directory: '/abs/out', outputs: ['video', 'video'] }, /outputs/],
    ['jianying_run_create_edit_and_export', { name: 'n', prompt: 'p' }, /directory/],
    ['jianying_run_create_edit_and_export', { name: 'n', prompt: 'p', directory: '/abs/out', channel: 'legacy' }, /channel/],
  ];
  for (const [tool, args, pattern] of cases) {
    const client = new FakeClient();
    const handle = createMcpHandler({ client });
    const res = await handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: tool, arguments: args } });
    assert.equal(res.result.isError, true, `${tool} should return isError`);
    const payload = parseText(res.result);
    assert.equal(payload.ok, false);
    assert.equal(payload.code, 'INVALID_ARGUMENTS');
    assert.match(payload.message, pattern);
    assert.equal(client.calls.length, 0, `${tool} should fail before calling client for ${JSON.stringify(args)}`);
  }
});

test('BlueprintKitError from client is returned as exact isError result and never crashes', async () => {
  const error = new BlueprintKitError('DRAFT_CREATE_FAILED', 'disk full');
  const client = new FakeClient({ createDraft: error });
  const handle = createMcpHandler({ client });
  const res = await handle({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'jianying_create_draft', arguments: { name: 'X' } } });
  assert.deepEqual(res.result, {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'DRAFT_CREATE_FAILED', message: 'disk full' }) }],
  });
  assert.equal(res.jsonrpc, '2.0');
  assert.equal(res.id, 10);
});

test('EMPTY_TIMELINE BlueprintKitError surfaces as isError:true with code', async () => {
  const client = new FakeClient({ startExport: new BlueprintKitError('EMPTY_TIMELINE', 'Editor preview reports an empty timeline (preview.durationUs=0)') });
  const handle = createMcpHandler({ client });
  const res = await handle({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'jianying_export', arguments: { projectId: 'p1', directory: '/abs/out' } } });
  assert.equal(res.result.isError, true);
  const payload = parseText(res.result);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'EMPTY_TIMELINE');
  assert.match(payload.message, /durationUs=0/);
});

test('generic errors are normalized to INTERNAL_ERROR tool result', async () => {
  const handle = createMcpHandler({ client: new FakeClient({ getPreviewState: new Error('socket closed') }) });
  const res = await handle({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'jianying_get_preview_state', arguments: {} } });
  assert.equal(res.result.isError, true);
  assert.deepEqual(parseText(res.result), { ok: false, code: 'INTERNAL_ERROR', message: 'socket closed' });
});

test('JSON-RPC protocol errors and batches follow JSON-RPC 2.0', async () => {
  const handle = createMcpHandler({ client: new FakeClient() });
  const unknownMethod = await handle({ jsonrpc: '2.0', id: 20, method: 'prompts/list' });
  assert.equal(unknownMethod.error.code, -32601);
  const invalid = await handle({ jsonrpc: '1.0', id: 21, method: 'ping' });
  assert.equal(invalid.error.code, -32600);
  const notObject = await handle('hello');
  assert.equal(notObject.error.code, -32600);
  const noName = await handle({ jsonrpc: '2.0', id: 22, method: 'tools/call', params: {} });
  assert.equal(noName.error.code, -32602);
  const badArgs = await handle({ jsonrpc: '2.0', id: 23, method: 'tools/call', params: { name: 'jianying_create_draft', arguments: [] } });
  assert.equal(badArgs.error.code, -32602);
  const unknownTool = await handle({ jsonrpc: '2.0', id: 24, method: 'tools/call', params: { name: 'jianying_blueprint_add_text', arguments: {} } });
  assert.equal(unknownTool.error.code, -32602);
  assert.match(unknownTool.error.message, /Unknown tool/);
  const batch = await handle([{ jsonrpc: '2.0', id: 25, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }]);
  assert.deepEqual(batch, [{ jsonrpc: '2.0', id: 25, result: {} }]);
  const emptyBatch = await handle([]);
  assert.equal(emptyBatch.error.code, -32600);
});

test('runStdioServer handles in-memory streams, parse errors and EOF ordering', async () => {
  const { PassThrough } = await import('node:stream');
  const input = new PassThrough();
  const output = new PassThrough();
  const outChunks = [];
  output.on('data', (c) => outChunks.push(c.toString()));
  const server = runStdioServer({ input, output, client: new FakeClient() });
  input.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}\n');
  input.write('not json\n');
  input.write('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"jianying_get_preview_state","arguments":{}}}\n');
  input.end();
  await server;
  const lines = outChunks.join('').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 3);
  assert.equal(lines.every((m) => m.jsonrpc === '2.0'), true);
  const byId = Object.fromEntries(lines.map((m) => [String(m.id), m]));
  assert.equal(byId['1'].result.protocolVersion, '2025-03-26');
  assert.equal(byId['null'].error.code, -32700);
  assert.equal(byId['null'].id, null);
  const payload = parseText(byId['2'].result);
  assert.equal(payload.ok, true);
  assert.equal(payload.durationUs, 4200000);
});

test('stdio child process: stdout contains only valid JSON-RPC 2.0 messages and server exits cleanly on EOF', async () => {
  const child = spawn(process.execPath, [join(ROOT, 'src/mcp.mjs')], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  const outChunks = [];
  const errChunks = [];
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (c) => outChunks.push(c));
  child.stderr.on('data', (c) => errChunks.push(c));
  const lines = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'node-test', version: '1.0' } } }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }),
    'this-is-not-json',
    JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'jianying_create_draft', arguments: {} } }),
    JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'jianying_unknown_tool', arguments: {} } }),
  ];
  const exitPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('mcp child process did not exit on stdin EOF')); }, 5000);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
  });
  for (const line of lines) child.stdin.write(`${line}\n`);
  child.stdin.end();
  const { code, signal } = await exitPromise;
  assert.equal(signal, null);
  assert.equal(code, 0);
  const rawOut = outChunks.join('');
  const outLines = rawOut.split('\n').filter((line) => line.length > 0);
  assert.equal(outLines.length, 6, 'one response per request (notifications and malformed JSON do not crash): ' + rawOut);
  const messages = outLines.map((line) => {
    let parsed;
    assert.doesNotThrow(() => { parsed = JSON.parse(line); }, 'every stdout line must be valid JSON');
    assert.equal(parsed.jsonrpc, '2.0');
    assert.equal(typeof parsed, 'object');
    assert.ok(Object.prototype.hasOwnProperty.call(parsed, 'id'));
    return parsed;
  });
  const byId = Object.fromEntries(messages.map((m) => [String(m.id), m]));
  assert.equal(byId['1'].result.protocolVersion, '2024-11-05');
  assert.equal(byId['1'].result.serverInfo.name, 'jianying-mcp');
  assert.equal(byId['1'].result.serverInfo.version, '0.3.0');
  assert.deepEqual(byId['2'].result.tools.map((t) => t.name), [
    'jianying_create_draft', 'jianying_get_preview_state', 'jianying_edit_task', 'jianying_export', 'jianying_run_create_edit_and_export',
  ]);
  assert.deepEqual(byId['3'].result, {});
  assert.equal(byId['null'].error.code, -32700);
  assert.equal(byId['4'].result.isError, true);
  assert.equal(parseText(byId['4'].result).code, 'INVALID_ARGUMENTS');
  assert.equal(byId['5'].error.code, -32602);
});
