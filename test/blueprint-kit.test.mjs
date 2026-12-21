import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BlueprintKit, summarizeXml, xmlContainsText, extractJsonObject } from '../src/blueprint-kit.mjs';
import { NativeBridgeClient } from '../src/native-bridge.mjs';

const EMPTY_XML = '<draft version="2" width="1080" height="1920">\n  <tracks>\n  </tracks>\n  <main>\n  </main>\n  <multi>\n  </multi>\n</draft>\n';
const MAIN_XML = '<draft version="2" width="1080" height="1920">\n  <tracks>\n    <track id="track1" type="video" role="main" />\n  </tracks>\n  <main>\n    <video id="v1" track="track1" ref="video1"><time material_start="0" duration="3000" speed="1" /></video>\n  </main>\n  <multi>\n  </multi>\n</draft>\n';

const ok = (result, extra = {}) => ({ stdout: JSON.stringify({ err_code: 0, err_msg: 'success', result }), stderr: '', exitCode: 0, ...extra });
const err = (code, msg, extra = {}) => ({ stdout: JSON.stringify({ err_code: code, err_msg: msg, result: null }), stderr: '', exitCode: 0, ...extra });
const flag = (args, name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

class FakeExecutor {
  constructor({ hasMain = false, brokenSync = false, applyMode = 'ok' } = {}) {
    this.calls = [];
    this.hasMain = hasMain;
    this.brokenSync = brokenSync;
    this.applyMode = applyMode;
    this.pending = '';
    this.xml = hasMain ? MAIN_XML : EMPTY_XML;
  }
  async run(args) {
    this.calls.push(args);
    const [a, b, c] = args;
    if (a === 'draft' && b === 'blueprint' && c === 'init') {
      const ws = flag(args, '--workspace');
      mkdirSync(ws, { recursive: true });
      writeFileSync(join(ws, 'blueprint.json'), '{"format":"xml","version":1}');
      return ok({ files: ['blueprint.json'], workspace: ws });
    }
    if (a === 'draft' && b === 'blueprint' && c === 'sync') {
      if (this.brokenSync) return err(-100717, 'draft blueprint sync: failed to build target XML from draft snapshot: complete track readback requires exactly one native main track');
      const ws = flag(args, '--workspace');
      if (ws) {
        mkdirSync(ws, { recursive: true });
        writeFileSync(join(ws, 'current_draft.xml'), this.xml);
        writeFileSync(join(ws, 'target_draft.xml'), this.xml);
        return ok({ written: true, segment_count: this.hasMain ? 1 : 0, workspace_state: { target_revision: 1 } });
      }
      return ok({ written: false, ref: flag(args, '--ref'), xml: this.xml, tag_counts: { draft: 1 } });
    }
    if (a === 'draft' && b === 'edit') {
      const add = flag(args, '--add') || '';
      if (add.includes('type=video') && !this.hasMain) {
        this.hasMain = true;
        this.xml = MAIN_XML;
        return ok({ segment_ids: ['seed-uuid'] });
      }
      return err(-100010, 'unexpected draft edit in test');
    }
    if (a === 'draft' && b === 'blueprint' && c === 'selection') {
      this.pending = flag(args, '--selection') || '';
      return ok({ apply_requested: false });
    }
    if (a === 'draft' && b === 'blueprint' && c === 'plan') {
      const out = flag(args, '--output');
      if (out) {
        mkdirSync(flag(args, '--workspace'), { recursive: true });
        writeFileSync(out, JSON.stringify({ err_code: 0, err_msg: 'success', result: { planned_count: 2, warning_count: 0, cmd_list: ['', 'draft edit --add ...'] } }));
      }
      return ok({ output_path: out, planned_count: 2, warning_count: 0 });
    }
    if (a === 'draft' && b === 'blueprint' && c === 'apply') {
      const out = flag(args, '--output');
      const persistText = () => {
        if (this.pending.includes('<text') && !this.xml.includes('<text')) {
          const m = /<sub text="([^"]*)"/.exec(this.pending);
          const text = m ? m[1] : '';
          this.xml = this.xml.replace('  <multi>\n  </multi>', `  <multi>\n    <text id="t1"><content><sub text="${text}" /></content><transform align-self="center" justify-self="center" /></text>\n  </multi>`);
        }
      };
      if (this.applyMode === 'ok') {
        persistText();
        const env = { err_code: 0, err_msg: 'success', result: { synced: true } };
        if (out) writeFileSync(out, JSON.stringify(env));
        return { stdout: JSON.stringify(env), stderr: '', exitCode: 1 }; // exit code deliberately non-zero: err_code must win
      }
      if (this.applyMode === 'text707') {
        persistText();
        const env = { err_code: -100707, err_msg: 'blueprint: sub-command execution failed: static layout batch failed for plan t: live text editor bounds require a valid working canvas', result: { actual_state_persisted: false } };
        if (out) writeFileSync(out, JSON.stringify(env));
        return { stdout: JSON.stringify(env), stderr: '', exitCode: 0 }; // exit code deliberately 0 + lying persisted flag
      }
      if (this.applyMode === 'text707_not_persisted') {
        const env = { err_code: -100707, err_msg: 'live text editor bounds require a valid working canvas', result: { actual_state_persisted: true } };
        if (out) writeFileSync(out, JSON.stringify(env));
        return { stdout: JSON.stringify(env), stderr: '', exitCode: 0 };
      }
      return err(-12345, 'unexpected apply failure');
    }
    throw new Error('unhandled fake command: ' + JSON.stringify(args));
  }
}

function tempRoot() { return mkdtempSync(join(tmpdir(), 'bpkit-test-')); }

test('extractJsonObject and xml helpers', () => {
  assert.deepEqual(extractJsonObject('noise {"err_code":0,"result":{"x":1}} tail'), { err_code: 0, result: { x: 1 } });
  assert.equal(summarizeXml(EMPTY_XML).trackCount, 0);
  assert.equal(summarizeXml(MAIN_XML).mainTrackCount, 1);
  assert.equal(xmlContainsText('<sub text="A &amp; B" />', 'A & B'), true);
});

test('workspace is isolated per --ref', async () => {
  const root = tempRoot();
  const a = new BlueprintKit({ ref: 'local://draft-a', workspacesRoot: root, executor: new FakeExecutor({ hasMain: true }), seedVideoPath: '/tmp/seed.mp4' });
  const b = new BlueprintKit({ ref: 'local://draft-b', workspacesRoot: root, executor: new FakeExecutor({ hasMain: true }), seedVideoPath: '/tmp/seed.mp4' });
  assert.notEqual(a.workspaceDir, b.workspaceDir);
  await a.ensureReady();
  await b.ensureReady();
  const initA = a.executor.calls.find((c) => c[2] === 'init');
  const initB = b.executor.calls.find((c) => c[2] === 'init');
  assert.equal(flag(initA, '--workspace'), a.workspaceDir);
  assert.equal(flag(initB, '--workspace'), b.workspaceDir);
  const wsCallA = a.executor.calls.find((c) => c[2] === 'sync' && c.includes('--workspace'));
  assert.equal(flag(wsCallA, '--workspace'), a.workspaceDir);
  assert.ok(a.workspaceDir.includes('draft-a'));
  assert.ok(!b.workspaceDir.includes('draft-a'));
});

test('guard #1: zero-track draft is automatically seeded with a main video track', async () => {
  const root = tempRoot();
  const fake = new FakeExecutor({ hasMain: false });
  const seed = join(root, 'seed.mp4'); writeFileSync(seed, 'fake');
  const kit = new BlueprintKit({ ref: 'local://zero', workspacesRoot: root, executor: fake, seedVideoPath: seed });
  const ready = await kit.ensureReady();
  assert.equal(ready.seeded, true);
  assert.equal(ready.summary.mainTrackCount, 1);
  const seedCall = fake.calls.find((c) => c[0] === 'draft' && c[1] === 'edit');
  assert.ok(seedCall, 'must call draft edit --add for seeding');
  assert.match(flag(seedCall, '--add'), /^type=video;resource=local:\/\//);
  assert.equal(flag(seedCall, '--ref'), 'local://zero');
  const syncCalls = fake.calls.filter((c) => c[0] === 'draft' && c[1] === 'blueprint' && c[2] === 'sync' && c.includes('--workspace'));
  assert.ok(syncCalls.length >= 2, 'sync --include-tracks before and after seeding');
  assert.ok(syncCalls.every((c) => c.includes('--include-tracks')));
});

test('guard #1: draft with tracks but no main track is unrecoverable and not written', async () => {
  const root = tempRoot();
  const fake = new FakeExecutor({ hasMain: false, brokenSync: true });
  const kit = new BlueprintKit({ ref: 'local://broken', workspacesRoot: root, executor: fake, seedVideoPath: '/tmp/x.mp4' });
  await assert.rejects(() => kit.ensureReady(), (e) => e.code === 'MAIN_TRACK_MISSING_UNRECOVERABLE');
  assert.equal(fake.calls.some((c) => c[1] === 'edit' || c[2] === 'selection' || c[2] === 'apply'), false);
});

test('guard #2: workspaces stay isolated when two drafts are driven concurrently', async () => {
  const root = tempRoot();
  const f1 = new FakeExecutor({ hasMain: true });
  const f2 = new FakeExecutor({ hasMain: true });
  const k1 = new BlueprintKit({ ref: 'local://one', workspacesRoot: root, executor: f1 });
  const k2 = new BlueprintKit({ ref: 'local://two', workspacesRoot: root, executor: f2 });
  await Promise.all([k1.addText({ text: 'Alpha' }), k2.addText({ text: 'Beta' })]);
  for (const [kit, fake, ownRef] of [[k1, f1, 'local://one'], [k2, f2, 'local://two']]) {
    const wsCalls = fake.calls.filter((c) => c.includes('--workspace'));
    assert.ok(wsCalls.length > 0);
    for (const c of wsCalls) assert.equal(flag(c, '--workspace'), kit.workspaceDir);
    for (const c of fake.calls.filter((c) => c.includes('--ref'))) assert.equal(flag(c, '--ref'), ownRef);
  }
  assert.notEqual(k1.workspaceDir, k2.workspaceDir);
});

test('guard #3/#4: -100707 is handled as partial text success via immediate readback, ignoring exit 0 and actual_state_persisted:false', async () => {
  const root = tempRoot();
  const fake = new FakeExecutor({ hasMain: true, applyMode: 'text707' });
  const kit = new BlueprintKit({ ref: 'local://text-partial', workspacesRoot: root, executor: fake });
  const res = await kit.addText({ text: 'Lyra probe' });
  assert.equal(res.status, 'text_layout_partial');
  assert.equal(res.ok, true);
  assert.equal(res.contentVerified, true);
  assert.equal(res.layoutDegraded, true);
  assert.equal(res.errCode, -100707);
  const applyIdx = fake.calls.findIndex((c) => c[2] === 'apply');
  const readbackIdx = fake.calls.findIndex((c, i) => i > applyIdx && c[2] === 'sync' && !c.includes('--workspace') && c.includes('--include-tracks'));
  assert.ok(readbackIdx > applyIdx, 'must immediately readback with sync --include-tracks (no --workspace)');
});

test('guard #4: -100707 with content not persisted returns ok=false', async () => {
  const root = tempRoot();
  const fake = new FakeExecutor({ hasMain: true, applyMode: 'text707_not_persisted' });
  const kit = new BlueprintKit({ ref: 'local://text-missing', workspacesRoot: root, executor: fake });
  const res = await kit.addText({ text: 'Should Not Exist' });
  assert.equal(res.status, 'text_layout_partial');
  assert.equal(res.ok, false);
  assert.equal(res.contentVerified, false);
});

test('guard #3: err_code 0 wins over non-zero exit code and readback must verify content', async () => {
  const root = tempRoot();
  const fake = new FakeExecutor({ hasMain: true, applyMode: 'ok' });
  const kit = new BlueprintKit({ ref: 'local://text-ok', workspacesRoot: root, executor: fake });
  const res = await kit.addText({ text: 'Hello' });
  assert.equal(res.status, 'ok');
  assert.equal(res.ok, true);
  assert.equal(res.layoutDegraded, false);
  assert.equal(res.contentVerified, true);
  assert.ok(fake.calls.some((c) => c[2] === 'apply'));
  const selCall = fake.calls.find((c) => c[2] === 'selection');
  const expr = flag(selCall, '--selection');
  assert.ok(expr.includes('layout=\"absolute\"'), 'default add-text must use absolute layout');
  assert.ok(expr.includes('x=\"0\" y=\"0.32\"'), 'default absolute coordinates x=0 y=0.32');
  assert.ok(expr.includes('max_width=\"-1\" max_height=\"-1\"'), 'absolute layout max bounds');
  assert.ok(!expr.includes('justify-self') && !expr.includes('padding-bottom'), 'must not use semantic layout that triggers static-layout');
});

test('guard #3: unknown apply err_code throws with readback attached even if exit code is 0', async () => {
  const root = tempRoot();
  const fake = new FakeExecutor({ hasMain: true, applyMode: 'fail' });
  const kit = new BlueprintKit({ ref: 'local://apply-fail', workspacesRoot: root, executor: fake });
  await assert.rejects(() => kit.applySync(), (e) => e.code === 'APPLY_FAILED' && e.errCode === -12345 && Boolean(e.readback));
});

test('export options validation and start_export payload/polling', async () => {
  assert.throws(() => NativeBridgeClient.normalizeExportOptions({ resolution: '999P' }), (e) => e.code === 'INVALID_EXPORT_OPTIONS');
  assert.throws(() => NativeBridgeClient.normalizeExportOptions({ outputs: [] }), (e) => e.code === 'INVALID_EXPORT_OPTIONS');
  const root = tempRoot();
  const discovery = join(root, 'bridge.json');
  writeFileSync(discovery, JSON.stringify({ port: 12345, token: 'tok', pid: 1, version: 1 }));
  const video = join(root, 'out.mp4'); writeFileSync(video, 'fake-mp4');
  const calls = [];
  const replies = [
    { ready: true, projectId: 'proj-1', preview: { durationUs: 4200000 } }, // getEditorState
    { jobId: 'job-1', projectId: 'proj-1' }, // start_export
    { jobId: 'job-1', projectId: 'proj-1', status: 'completed', terminal: true, videoPath: video }, // export_status
  ];
  const fakeFetch = async (url, opt) => {
    calls.push({ url, body: opt.body ? JSON.parse(opt.body) : undefined, headers: opt.headers });
    const payload = replies.shift();
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
  };
  const client = new NativeBridgeClient({ discoveryPath: discovery, fetchImpl: fakeFetch, pollMs: 1 });
  const dir = join(root, 'exports'); mkdirSync(dir, { recursive: true });
  const res = await client.startExport({ projectId: 'proj-1', requestId: 'req-1', directory: dir, resolution: '1080P', format: 'MP4', frameRate: 30, outputs: ['video'] });
  assert.equal(res.result.status, 'completed');
  const start = calls[1];
  assert.match(start.url, /\/editor\/control$/);
  assert.equal(start.body.operation, 'start_export');
  assert.equal(start.body.confirmed, true);
  assert.equal(start.body.projectId, 'proj-1');
  assert.equal(start.body.requestId, 'req-1');
  assert.equal(start.body.exportOptions.resolution, '1080P');
  assert.equal(start.body.exportOptions.directory, realpathSync(dir));
  assert.equal(calls[2].body.operation, 'export_status');
  assert.equal(calls[2].body.jobId, 'job-1');
  assert.equal(start.headers['x-infinite-canvas-native-token'], 'tok');
});


function makeBridgeMock({ stateSeq, sessionReply, submitReply, taskReplies, exportReplies } = {}) {
  const calls = [];
  let stateIdx = 0;
  let taskIdx = 0;
  let exportIdx = 0;
  const stateQueue = Array.isArray(stateSeq) ? stateSeq : [stateSeq];
  const fetchImpl = async (url, opt = {}) => {
    const u = new URL(url);
    const method = (opt.method || 'GET').toUpperCase();
    const body = opt.body ? JSON.parse(opt.body) : undefined;
    calls.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams.entries()), body, headers: opt.headers });
    let payload;
    let status = 200;
    if (u.pathname === '/editor/state' && method === 'GET') {
      payload = stateQueue[Math.min(stateIdx, stateQueue.length - 1)];
      stateIdx++;
    } else if (u.pathname === '/editor/project/create' && method === 'POST') {
      payload = { projectId: 'new-project-id', name: body.name, status: 'created' };
    } else if (u.pathname === '/editor/project/open' && method === 'POST') {
      payload = { accepted: true, projectId: body.projectId };
    } else if (u.pathname === '/editor/project/switch' && method === 'POST') {
      payload = { accepted: true, projectId: body.projectId, requestId: body.requestId };
    } else if (u.pathname === '/editor/agent/sessions' && method === 'POST') {
      payload = sessionReply ?? { agentSessionId: 'as-1', context: { contextVersion: 'ctx-1', ready: true } };
    } else if (u.pathname === '/editor/task' && method === 'POST') {
      payload = submitReply ?? { taskId: 'task-1', projectId: body.projectId, status: 'running', terminal: false, cursor: 1, events: [] };
    } else if (u.pathname === '/editor/task' && method === 'GET') {
      const arr = taskReplies ?? [{ status: 'completed', terminal: true, lastMessage: 'done' }];
      payload = { taskId: u.searchParams.get('taskId'), ...arr[Math.min(taskIdx, arr.length - 1)] };
      taskIdx++;
    } else if (u.pathname === '/editor/control' && method === 'POST') {
      if (body.operation === 'start_export') payload = { jobId: 'job-1', projectId: body.projectId, status: 'running', terminal: false };
      else if (body.operation === 'export_status') {
        const arr = exportReplies ?? [{ jobId: 'job-1', status: 'completed', terminal: true }];
        payload = { jobId: 'job-1', projectId: body.projectId, ...arr[Math.min(exportIdx, arr.length - 1)] };
        exportIdx++;
      } else { status = 400; payload = { error: 'unexpected_control_operation' }; }
    } else {
      status = 404; payload = { error: 'not_found', path: u.pathname };
    }
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(payload) };
  };
  return { fetchImpl, calls };
}

function bridgeFor(mock, opts = {}) {
  const root = tempRoot();
  const discovery = join(root, 'bridge.json');
  writeFileSync(discovery, JSON.stringify({ port: 12345, token: 'tok', pid: 1, version: 1 }));
  return new NativeBridgeClient({ discoveryPath: discovery, fetchImpl: mock.fetchImpl, pollMs: 1, timeoutMs: 1000, ...opts });
}

const STUDIO_STATE = { ready: true, projectId: 'p1', editorAgentSupport: { channel: 'studio', supported: true }, preview: { durationUs: 0 } };
const FILLED_STATE = { ready: true, projectId: 'p1', editorAgentSupport: { channel: 'studio', supported: true }, preview: { durationUs: 4200000, timelineId: 'tl-1', width: 1920, height: 1080, title: 'demo' } };

test('openDraft opens project and waits until ready', async () => {
  const mock = makeBridgeMock({ stateSeq: [{ ready: false, projectId: '', error: '' }, { ready: false, projectId: '', error: '' }, { ready: true, projectId: 'p1', preview: { durationUs: 4200000 } }] });
  const client = bridgeFor(mock, { pollMs: 1 });
  const res = await client.openDraft({ projectId: 'p1', timeoutMs: 500 });
  assert.equal(res.status, 'opened');
  assert.equal(res.switched, false);
  assert.equal(res.state.projectId, 'p1');
  const openCall = mock.calls.find((c) => c.path === '/editor/project/open');
  assert.deepEqual(openCall.body, { projectId: 'p1' });
  assert.equal(mock.calls.filter((c) => c.path === '/editor/state').length, 3);
});

test('openDraft returns already_open without POST when target is ready', async () => {
  const mock = makeBridgeMock({ stateSeq: [FILLED_STATE] });
  const client = bridgeFor(mock);
  const res = await client.openDraft({ projectId: 'p1' });
  assert.equal(res.status, 'already_open');
  assert.equal(res.switched, false);
  assert.equal(mock.calls.some((c) => c.path.startsWith('/editor/project/')), false);
});

test('openDraft requires confirmSwitch then posts /editor/project/switch', async () => {
  const other = { ready: true, projectId: 'p0', error: '' };
  const mock = makeBridgeMock({ stateSeq: [other, other, { ready: true, projectId: 'p1', error: '' }] });
  const client = bridgeFor(mock, { pollMs: 1 });
  await assert.rejects(() => client.openDraft({ projectId: 'p1' }), (e) => e.code === 'PROJECT_SWITCH_REQUIRED' && e.currentProjectId === 'p0');
  assert.equal(mock.calls.some((c) => c.path === '/editor/project/switch'), false);
  const res = await client.openDraft({ projectId: 'p1', confirmSwitch: true, timeoutMs: 500 });
  assert.equal(res.status, 'switched');
  assert.equal(res.switched, true);
  const sw = mock.calls.find((c) => c.path === '/editor/project/switch');
  assert.equal(sw.body.projectId, 'p1');
  assert.equal(sw.body.fromProjectId, 'p0');
  assert.equal(sw.body.confirmed, true);
});

test('openDraft throws DRAFT_OPEN_FAILED on editor error and DRAFT_OPEN_TIMEOUT on deadline', async () => {
  const errMock = makeBridgeMock({ stateSeq: [{ ready: false, projectId: '' }, { ready: false, projectId: '', error: 'project_open_failed' }] });
  await assert.rejects(() => bridgeFor(errMock, { pollMs: 1 }).openDraft({ projectId: 'p1', timeoutMs: 200 }), (e) => e.code === 'DRAFT_OPEN_FAILED' && e.editorError === 'project_open_failed');
  const timeoutMock = makeBridgeMock({ stateSeq: [{ ready: false, projectId: '' }] });
  await assert.rejects(() => bridgeFor(timeoutMock, { pollMs: 2 }).openDraft({ projectId: 'p1', timeoutMs: 25 }), (e) => e.code === 'DRAFT_OPEN_TIMEOUT');
});

test('submitEditTask posts /editor/task with default channel=studio and queried session', async () => {
  const mock = makeBridgeMock({ stateSeq: [STUDIO_STATE] });
  const client = bridgeFor(mock);
  const res = await client.submitEditTask({ projectId: 'p1', prompt: '把视频加到主轨' });
  assert.equal(res.taskId, 'task-1');
  assert.equal(res.channel, 'studio');
  assert.equal(res.agentSessionId, 'as-1');
  assert.equal(res.contextVersion, 'ctx-1');
  const sessCall = mock.calls.find((c) => c.path === '/editor/agent/sessions');
  assert.deepEqual(sessCall.body, { projectId: 'p1', operation: 'query' });
  const taskCall = mock.calls.find((c) => c.method === 'POST' && c.path === '/editor/task');
  assert.equal(taskCall.body.projectId, 'p1');
  assert.equal(taskCall.body.prompt, '把视频加到主轨');
  assert.equal(taskCall.body.channel, undefined);
  assert.equal(taskCall.body.agentSessionId, 'as-1');
  assert.equal(taskCall.body.contextVersion, 'ctx-1');
  assert.match(taskCall.body.requestId, /^[A-Za-z0-9_-]+$/);
});

test('submitEditTask rejects non-studio channel and unready session', async () => {
  const legacy = makeBridgeMock({ stateSeq: [{ ready: true, projectId: 'p1', editorAgentSupport: { channel: 'legacy', supported: true } }] });
  await assert.rejects(() => bridgeFor(legacy).submitEditTask({ projectId: 'p1', prompt: 'x' }), (e) => e.code === 'EDIT_AGENT_CHANNEL_MISMATCH' && e.actual === 'legacy');
  assert.equal(legacy.calls.some((c) => c.method === 'POST' && c.path === '/editor/task'), false);
  const badSess = makeBridgeMock({ stateSeq: [STUDIO_STATE], sessionReply: { agentSessionId: 'as-1', context: { ready: false } } });
  await assert.rejects(() => bridgeFor(badSess).submitEditTask({ projectId: 'p1', prompt: 'x' }), (e) => e.code === 'EDIT_SESSION_UNAVAILABLE');
});

test('waitForEditTask resolves on completed and throws on failed/cancelled', async () => {
  const okMock = makeBridgeMock({ taskReplies: [{ status: 'running', terminal: false, cursor: 1 }, { status: 'completed', terminal: true, cursor: 2, lastMessage: 'done' }] });
  const client = bridgeFor(okMock, { pollMs: 1 });
  const task = await client.waitForEditTask({ taskId: 'task-1', timeoutMs: 500 });
  assert.equal(task.status, 'completed');
  assert.equal(task.terminal, true);
  assert.equal(okMock.calls.filter((c) => c.method === 'GET' && c.path === '/editor/task').length, 2);
  assert.equal(okMock.calls[0].query.taskId, 'task-1');

  const failMock = makeBridgeMock({ taskReplies: [{ status: 'failed', terminal: true, error: { code: 'edit_failed', message: 'boom' } }] });
  await assert.rejects(() => bridgeFor(failMock).waitForEditTask({ taskId: 'task-2', timeoutMs: 500 }), (e) => e.code === 'EDIT_TASK_FAILED' && e.task.status === 'failed');

  const cancelMock = makeBridgeMock({ taskReplies: [{ status: 'cancelled', terminal: true }] });
  await assert.rejects(() => bridgeFor(cancelMock).waitForEditTask({ taskId: 'task-3', timeoutMs: 500 }), (e) => e.code === 'EDIT_TASK_CANCELLED');
});

test('waitForEditTask throws EDIT_TASK_TIMEOUT while task stays running', async () => {
  const mock = makeBridgeMock({ taskReplies: [{ status: 'running', terminal: false, cursor: 5, lastMessage: '处理中' }] });
  const client = bridgeFor(mock, { pollMs: 4 });
  await assert.rejects(() => client.waitForEditTask({ taskId: 'task-slow', timeoutMs: 25 }), (e) => e.code === 'EDIT_TASK_TIMEOUT' && e.task.status === 'running');
  assert.ok(mock.calls.length >= 2);
});

test('getPreviewState returns preview.durationUs and enforces project readiness', async () => {
  const mock = makeBridgeMock({ stateSeq: [FILLED_STATE] });
  const res = await bridgeFor(mock).getPreviewState({ projectId: 'p1' });
  assert.equal(res.durationUs, 4200000);
  assert.equal(res.timelineId, 'tl-1');
  assert.equal(res.width, 1920);
  assert.equal(res.ready, true);
  const bad = makeBridgeMock({ stateSeq: [{ ready: false, projectId: 'p1' }] });
  await assert.rejects(() => bridgeFor(bad).getPreviewState({ projectId: 'p1' }), (e) => e.code === 'PROJECT_NOT_OPEN');
});

test('startExport intercepts empty timeline before start_export', async () => {
  const root = tempRoot();
  const mock = makeBridgeMock({ stateSeq: [{ ready: true, projectId: 'p1', preview: { durationUs: 0 } }] });
  await assert.rejects(() => bridgeFor(mock).startExport({ projectId: 'p1', directory: root, title: 'empty', resolution: '480P', format: 'MP4', frameRate: 30, outputs: ['video'] }), (e) => e.code === 'EMPTY_TIMELINE');
  assert.equal(mock.calls.some((c) => c.path === '/editor/control'), false);
});

test('runEditAndExport chains open → submit → poll → preview check → export', async () => {
  const root = tempRoot();
  const video = join(root, 'out.mp4'); writeFileSync(video, 'fake-mp4');
  const mock = makeBridgeMock({
    stateSeq: [STUDIO_STATE, STUDIO_STATE, FILLED_STATE, FILLED_STATE],
    taskReplies: [{ status: 'running', terminal: false, cursor: 1 }, { status: 'completed', terminal: true, cursor: 2, lastMessage: 'done' }],
    exportReplies: [{ status: 'completed', terminal: true, videoPath: video }],
  });
  const client = bridgeFor(mock, { pollMs: 1 });
  const res = await client.runEditAndExport({
    projectId: 'p1', prompt: '编辑任务',
    exportOptions: { directory: root, title: 'demo', resolution: '480P', format: 'MP4', frameRate: 30, outputs: ['video'] },
  });
  assert.equal(res.opened.status, 'already_open');
  assert.equal(res.submitted.taskId, 'task-1');
  assert.equal(res.task.status, 'completed');
  assert.equal(res.preview.durationUs, 4200000);
  assert.equal(res.export.result.status, 'completed');
  assert.equal(typeof res.elapsedMs, 'number');
  const ops = mock.calls.filter((c) => c.path === '/editor/control').map((c) => c.body.operation);
  assert.deepEqual(ops, ['start_export', 'export_status']);
});

test('runEditAndExport throws EMPTY_TIMELINE after edit when preview still has no duration', async () => {
  const root = tempRoot();
  const mock = makeBridgeMock({
    stateSeq: [STUDIO_STATE, STUDIO_STATE, STUDIO_STATE],
    taskReplies: [{ status: 'completed', terminal: true }],
  });
  const client = bridgeFor(mock, { pollMs: 1 });
  await assert.rejects(() => client.runEditAndExport({
    projectId: 'p1', prompt: '编辑任务',
    exportOptions: { directory: root, title: 'demo', resolution: '480P', format: 'MP4', frameRate: 30, outputs: ['video'] },
  }), (e) => e.code === 'EMPTY_TIMELINE');
  assert.equal(mock.calls.some((c) => c.path === '/editor/control'), false);
});

test('runEditAndExport propagates edit task failure without starting export', async () => {
  const root = tempRoot();
  const mock = makeBridgeMock({
    stateSeq: [STUDIO_STATE, STUDIO_STATE],
    taskReplies: [{ status: 'failed', terminal: true, error: 'model_error' }],
  });
  const client = bridgeFor(mock, { pollMs: 1 });
  await assert.rejects(() => client.runEditAndExport({
    projectId: 'p1', prompt: '编辑任务',
    exportOptions: { directory: root, title: 'demo', resolution: '480P', format: 'MP4', frameRate: 30, outputs: ['video'] },
  }), (e) => e.code === 'EDIT_TASK_FAILED');
  assert.equal(mock.calls.some((c) => c.path === '/editor/control'), false);
});


test('createDraft posts /editor/project/create and returns structured draft', async () => {
  const mock = makeBridgeMock({ stateSeq: [{ ready: false, projectId: '' }] });
  const client = bridgeFor(mock);
  const res = await client.createDraft({ name: '新建草稿A', draftId: 'DRAFT-ID-1' });
  assert.equal(res.projectId, 'new-project-id');
  assert.equal(res.name, '新建草稿A');
  assert.equal(res.status, 'created');
  assert.equal(res.draftId, 'DRAFT-ID-1');
  const call = mock.calls.find((c) => c.path === '/editor/project/create');
  assert.equal(call.method, 'POST');
  assert.deepEqual(call.body, { name: '新建草稿A', draftId: 'DRAFT-ID-1' });
  await assert.rejects(() => client.createDraft({ name: '' }), (e) => e.code === 'INVALID_DRAFT_NAME');
});

test('createDraft wraps native errors as DRAFT_CREATE_FAILED', async () => {
  const root = tempRoot();
  const discovery = join(root, 'bridge.json');
  writeFileSync(discovery, JSON.stringify({ port: 12345, token: 'tok', pid: 1, version: 1 }));
  const fetchImpl = async () => ({ ok: false, status: 500, text: async () => JSON.stringify({ error: 'disk_full' }) });
  const client = new NativeBridgeClient({ discoveryPath: discovery, fetchImpl });
  await assert.rejects(() => client.createDraft({ name: 'x' }), (e) => e.code === 'DRAFT_CREATE_FAILED' && e.nativeError === 'disk_full');
});

test('runCreateEditAndExport creates, opens, edits, verifies preview and exports', async () => {
  const root = tempRoot();
  const video = join(root, 'final.mp4'); writeFileSync(video, 'fake-mp4');
  const notReady = { ready: false, projectId: '', error: '' };
  const newStudio = { ready: true, projectId: 'new-project-id', editorAgentSupport: { channel: 'studio', supported: true }, preview: { durationUs: 0 } };
  const newFilled = { ready: true, projectId: 'new-project-id', editorAgentSupport: { channel: 'studio', supported: true }, preview: { durationUs: 4200000 } };
  const mock = makeBridgeMock({
    stateSeq: [notReady, newStudio, newStudio, newFilled],
    taskReplies: [{ status: 'completed', terminal: true, lastMessage: 'done' }],
    exportReplies: [{ status: 'completed', terminal: true, videoPath: video }],
  });
  const client = bridgeFor(mock, { pollMs: 1 });
  const res = await client.runCreateEditAndExport({
    name: '一键成片测试',
    prompt: '编辑当前草稿',
    exportOptions: { directory: root, title: 'final', resolution: '480P', format: 'MP4', frameRate: 30, outputs: ['video'] },
  });
  assert.equal(res.created.projectId, 'new-project-id');
  assert.equal(res.projectId, 'new-project-id');
  assert.equal(res.opened.status, 'opened');
  assert.equal(res.task.status, 'completed');
  assert.equal(res.preview.durationUs, 4200000);
  assert.equal(res.export.result.status, 'completed');
  assert.deepEqual(mock.calls.filter((c) => c.path === '/editor/control').map((c) => c.body.operation), ['start_export', 'export_status']);
  const paths = mock.calls.map((c) => c.path);
  const idxCreate = paths.indexOf('/editor/project/create');
  const idxOpen = paths.indexOf('/editor/project/open');
  const idxTask = paths.indexOf('/editor/task');
  assert.ok(idxCreate >= 0 && idxOpen > idxCreate && idxTask > idxOpen);
});
