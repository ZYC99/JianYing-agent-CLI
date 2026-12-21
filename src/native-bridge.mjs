// Native bridge client: 剪映原生桥 (loopback HTTP, token from discovery file).
// Used for final export (`start_export` → `export_status`) — the only supported
// export path; `lyra-cli draft export` is not available in this client version.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { BlueprintKitError } from './errors.mjs';

const RESOLUTIONS = ['original', '480P', '720P', '1080P', '2K', '4K', '8K'];
const FORMATS = ['MP4', 'MOV'];
const OUTPUTS = ['video', 'audio', 'gif', 'subtitle'];
const FRAME_RATES = [23.976, 23.98, 24, 25, 29.97, 30, 50, 59.94, 60, 120];

export class NativeBridgeClient {
  constructor({ discoveryPath, fetchImpl = fetch, protocol = '1', pollMs = 2000, timeoutMs = 600000 } = {}) {
    this.discoveryPath = discoveryPath || process.env.JIANYING_NATIVE_BRIDGE_DISCOVERY || join(tmpdir(), 'infinite-canvas-native-bridge.json');
    this.fetchImpl = fetchImpl;
    this.protocol = protocol;
    this.pollMs = pollMs;
    this.timeoutMs = timeoutMs;
  }

  loadDiscovery() {
    if (!existsSync(this.discoveryPath)) {
      throw new BlueprintKitError('NATIVE_BRIDGE_UNAVAILABLE', `Native bridge discovery file not found: ${this.discoveryPath}`);
    }
    const d = JSON.parse(readFileSync(this.discoveryPath, 'utf8'));
    if (!Number.isInteger(d.port) || d.port < 1 || d.port > 65535 || typeof d.token !== 'string' || !d.token) {
      throw new BlueprintKitError('NATIVE_BRIDGE_DISCOVERY_INVALID', 'Discovery file must contain port and token');
    }
    return { ...d, origin: `http://127.0.0.1:${d.port}` };
  }

  async _request(path, { method = 'GET', body, timeoutMs = 20000 } = {}) {
    const d = this.loadDiscovery();
    const headers = { 'x-infinite-canvas-native-token': d.token, 'x-jianying-mcp-protocol': this.protocol };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await this.fetchImpl(`${d.origin}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new BlueprintKitError('NATIVE_BRIDGE_UNAVAILABLE', `Native bridge request failed: ${error.message}`, { path });
    }
    const text = await res.text();
    let payload;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
    if (!res.ok) {
      throw new BlueprintKitError('NATIVE_BRIDGE_ERROR',
        `Native bridge ${method} ${path} HTTP ${res.status}: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}`,
        { status: res.status, payload, path });
    }
    return payload;
  }

  async health() { return this._request('/.infinite-canvas-native-bridge/health', { timeoutMs: 3000 }); }

  async handshake(mcpVersion = '0.8.116') {
    return this._request('/.infinite-canvas-native-bridge/handshake', {
      method: 'POST',
      body: { handshakeVersion: 1, mcpVersion, bridgeProtocol: { min: 1, max: 1 } },
      timeoutMs: 3000,
    });
  }

  async getEditorState() { return this._request('/editor/state'); }

  /**
   * Create a new empty draft in the app via POST /editor/project/create.
   * Returns { projectId, name, status, draftId, response }. The draft is not
   * opened here; call openDraft() or runEditAndExport() next.
   */
  async createDraft({ name, draftId = randomUUID().toUpperCase(), timeoutMs = 30000 } = {}) {
    if (typeof name !== 'string' || !name.trim()) throw new BlueprintKitError('INVALID_DRAFT_NAME', 'name must be a non-empty string');
    if (typeof draftId !== 'string' || !draftId.trim()) throw new BlueprintKitError('INVALID_DRAFT_ID', 'draftId must be a non-empty string');
    let response;
    try {
      response = await this._request('/editor/project/create', { method: 'POST', body: { name, draftId }, timeoutMs });
    } catch (error) {
      if (error instanceof BlueprintKitError && error.code === 'NATIVE_BRIDGE_ERROR') {
        const nativeError = error.payload && typeof error.payload === 'object' ? error.payload.error : undefined;
        throw new BlueprintKitError('DRAFT_CREATE_FAILED', `project/create failed: ${nativeError ?? error.message}`, { nativeError, payload: error.payload });
      }
      throw error;
    }
    if (!response || typeof response.projectId !== 'string' || !response.projectId) {
      throw new BlueprintKitError('DRAFT_CREATE_FAILED', `project/create response missing projectId${response?.error ? `: ${response.error}` : ''}`, { response });
    }
    return { projectId: response.projectId, name: response.name ?? name, status: response.status ?? 'created', draftId, response };
  }

  async listProjects({ query, kind, pageSize = 20, cursor } = {}) {
    const body = { pageSize: Math.min(50, Math.max(1, pageSize)) };
    if (query !== undefined) body.query = String(query);
    if (kind !== undefined) body.kind = kind;
    if (cursor !== undefined) body.cursor = cursor;
    return this._request('/editor/projects/query', { method: 'POST', body });
  }

  static normalizeExportOptions({ title, directory, resolution, format, frameRate, outputs } = {}) {
    const opts = {};
    const invalid = (msg) => new BlueprintKitError('INVALID_EXPORT_OPTIONS', msg);
    if (title !== undefined) {
      if (typeof title !== 'string' || !title || [...title].length > 180 || /[<>:"/\\|?*\x00-\x1f]/.test(title) || /[.\s]$/.test(title) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(title)) throw invalid('title is invalid');
      opts.title = title;
    }
    if (directory !== undefined) {
      if (typeof directory !== 'string' || !directory || !isAbsolute(directory) || directory.includes('\0')) throw invalid('directory must be an absolute path');
      try { mkdirSync(directory, { recursive: true }); opts.directory = realpathSync(directory); }
      catch { throw new BlueprintKitError('EXPORT_DIRECTORY_UNAVAILABLE', `export directory is not writable: ${directory}`); }
    }
    if (resolution !== undefined) {
      if (!RESOLUTIONS.includes(resolution)) throw invalid(`resolution must be one of ${RESOLUTIONS.join(', ')}`);
      opts.resolution = resolution;
    }
    if (format !== undefined) {
      if (!FORMATS.includes(format)) throw invalid(`format must be one of ${FORMATS.join(', ')}`);
      opts.format = format;
    }
    if (frameRate !== undefined) {
      if (!FRAME_RATES.includes(frameRate)) throw invalid(`frameRate must be one of ${FRAME_RATES.join(', ')}`);
      opts.frameRate = frameRate;
    }
    if (outputs !== undefined) {
      if (!Array.isArray(outputs) || !outputs.length || outputs.length > 4 || new Set(outputs).size !== outputs.length || outputs.some((o) => !OUTPUTS.includes(o))) {
        throw invalid(`outputs must be a non-empty unique subset of ${OUTPUTS.join(', ')}`);
      }
      opts.outputs = OUTPUTS.filter((o) => outputs.includes(o));
    }
    return opts;
  }

  /** Read editor readiness and the preview metadata (notably preview.durationUs). */
  async getPreviewState({ projectId } = {}) {
    const state = await this.getEditorState();
    if (projectId) {
      if (!state?.ready || state.projectId !== projectId) {
        throw new BlueprintKitError('PROJECT_NOT_OPEN',
          `Project ${projectId} is not ready in the editor (current=${state?.projectId || 'none'}, ready=${state?.ready}).`,
          { state });
      }
    }
    const preview = state?.preview && typeof state.preview === 'object' ? state.preview : {};
    return {
      ready: Boolean(state?.ready),
      projectId: state?.projectId ?? '',
      projectName: state?.projectName ?? '',
      timelineId: preview.timelineId ?? state?.timelineId ?? '',
      timelineName: preview.timelineName ?? state?.timelineName ?? '',
      durationUs: typeof preview.durationUs === 'number' ? preview.durationUs : null,
      width: preview.width ?? null,
      height: preview.height ?? null,
      title: preview.title ?? state?.projectName ?? '',
      preview,
      state,
    };
  }

  /**
   * Open a draft in the editor UI and wait until /editor/state reports
   * ready && projectId === projectId. If another project is open, requires
   * confirmSwitch: true (uses /editor/project/switch with confirmed:true).
   */
  async openDraft({ projectId, confirmSwitch = false, timeoutMs = 60000, pollMs = this.pollMs } = {}) {
    if (typeof projectId !== 'string' || !projectId) throw new BlueprintKitError('INVALID_PROJECT_ID', 'projectId is required');
    let state = await this.getEditorState();
    if (state?.ready && state.projectId === projectId) {
      return { status: 'already_open', projectId, switched: false, state };
    }
    let switched = false;
    if (state?.ready && state.projectId && state.projectId !== projectId) {
      if (!confirmSwitch) {
        throw new BlueprintKitError('PROJECT_SWITCH_REQUIRED',
          `Another project is open (${state.projectId}); pass confirmSwitch:true to switch to ${projectId}.`,
          { currentProjectId: state.projectId, requestedProjectId: projectId });
      }
      const fromProjectId = state.projectId;
      try {
        const res = await this._request('/editor/project/switch', {
          method: 'POST',
          body: { projectId, fromProjectId, requestId: randomUUID(), confirmed: true },
          timeoutMs: 30000,
        });
        if (res?.error) throw new BlueprintKitError('DRAFT_OPEN_FAILED', `project/switch failed: ${res.error}`, { response: res });
      } catch (error) {
        if (error instanceof BlueprintKitError && error.code === 'DRAFT_OPEN_FAILED') throw error;
        if (error instanceof BlueprintKitError && error.code === 'NATIVE_BRIDGE_ERROR') {
          const nativeError = error.payload && typeof error.payload === 'object' ? error.payload.error : undefined;
          throw new BlueprintKitError('DRAFT_OPEN_FAILED', `project/switch failed: ${nativeError ?? error.message}`, { nativeError, payload: error.payload });
        }
        throw error;
      }
      switched = true;
    } else {
      try {
        const res = await this._request('/editor/project/open', { method: 'POST', body: { projectId }, timeoutMs: 30000 });
        if (res?.error) {
          const code = res.error === 'close_current_project_first' ? 'PROJECT_SWITCH_REQUIRED' : 'DRAFT_OPEN_FAILED';
          throw new BlueprintKitError(code, `project/open failed: ${res.error}`, { response: res });
        }
      } catch (error) {
        if (error instanceof BlueprintKitError && error.code === 'PROJECT_SWITCH_REQUIRED') throw error;
        if (error instanceof BlueprintKitError && error.code === 'NATIVE_BRIDGE_ERROR') {
          const nativeError = error.payload && typeof error.payload === 'object' ? error.payload.error : undefined;
          if (nativeError === 'close_current_project_first') {
            throw new BlueprintKitError('PROJECT_SWITCH_REQUIRED', 'Another project is open; pass confirmSwitch:true.', { payload: error.payload });
          }
          throw new BlueprintKitError('DRAFT_OPEN_FAILED', `project/open failed: ${nativeError ?? error.message}`, { nativeError, payload: error.payload });
        }
        if (error instanceof BlueprintKitError && error.code === 'DRAFT_OPEN_FAILED') throw error;
        throw error;
      }
    }
    const deadline = Date.now() + timeoutMs;
    let last = state;
    while (Date.now() < deadline) {
      last = await this.getEditorState();
      if (last?.ready && last.projectId === projectId) {
        return { status: switched ? 'switched' : 'opened', projectId, switched, state: last };
      }
      if (last?.error) {
        throw new BlueprintKitError('DRAFT_OPEN_FAILED', `Editor reported error while opening ${projectId}: ${last.error}`, { editorError: last.error, state: last });
      }
      await sleep(pollMs);
    }
    throw new BlueprintKitError('DRAFT_OPEN_TIMEOUT', `Draft ${projectId} did not become ready within ${timeoutMs}ms`, { lastState: last });
  }

  /**
   * Submit a Studio edit task (native POST /editor/task). `channel` defaults to
   * "studio" and is validated against /editor/state.editorAgentSupport.channel.
   * If agentSessionId/contextVersion are omitted they are queried from
   * POST /editor/agent/sessions {projectId, operation:"query"}.
   */
  async submitEditTask({ projectId, prompt, channel = 'studio', requestId = randomUUID(), agentSessionId, contextVersion, attachmentPaths, timeoutMs = 30000 } = {}) {
    if (typeof projectId !== 'string' || !projectId) throw new BlueprintKitError('INVALID_PROJECT_ID', 'projectId is required');
    if (typeof prompt !== 'string' || !prompt.trim()) throw new BlueprintKitError('INVALID_PROMPT', 'prompt must be a non-empty string');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) throw new BlueprintKitError('INVALID_REQUEST_ID', 'requestId must match /^[A-Za-z0-9_-]{1,128}$/');
    if (attachmentPaths !== undefined && (!Array.isArray(attachmentPaths) || attachmentPaths.some((p) => typeof p !== 'string'))) {
      throw new BlueprintKitError('INVALID_ATTACHMENTS', 'attachmentPaths must be an array of strings');
    }
    const state = await this.getEditorState();
    if (!state?.ready || state.projectId !== projectId) {
      throw new BlueprintKitError('PROJECT_NOT_OPEN', `Project ${projectId} is not ready in the editor (current=${state?.projectId || 'none'}). Open it before submitting an edit task.`, { state });
    }
    if (channel !== undefined && channel !== null) {
      const support = state.editorAgentSupport;
      if (support?.supported === false) throw new BlueprintKitError('EDIT_AGENT_UNAVAILABLE', 'Editor does not support the native editing agent.', { support });
      if (support?.channel && support.channel !== channel) {
        throw new BlueprintKitError('EDIT_AGENT_CHANNEL_MISMATCH', `Editor agent channel is "${support.channel}", expected "${channel}".`, { expected: channel, actual: support.channel, support });
      }
    }
    let asid = agentSessionId;
    let context = contextVersion;
    if (!asid || !context) {
      const sess = await this._request('/editor/agent/sessions', { method: 'POST', body: { projectId, operation: 'query' }, timeoutMs });
      if (!sess || !sess.agentSessionId || !sess.context || !sess.context.contextVersion || sess.context.ready === false) {
        throw new BlueprintKitError('EDIT_SESSION_UNAVAILABLE', 'Studio editor agent session is not ready.', { response: sess });
      }
      asid = asid || sess.agentSessionId;
      context = context || sess.context.contextVersion;
    }
    const body = { projectId, requestId, agentSessionId: asid, contextVersion: context, prompt };
    // Note: JianYing 12.0.0 POST /editor/task rejects an unknown `channel` field in the JSON body
    // with HTTP 400 `invalid_editor_task`; `channel` is validated against /editor/state above only.
    if (Array.isArray(attachmentPaths) && attachmentPaths.length) body.attachmentPaths = attachmentPaths;
    const response = await this._request('/editor/task', { method: 'POST', body, timeoutMs });
    if (!response || typeof response.taskId !== 'string' || !response.taskId) {
      throw new BlueprintKitError('EDIT_TASK_SUBMIT_INVALID', 'editor/task response missing taskId.', { response });
    }
    return {
      taskId: response.taskId,
      projectId: response.projectId ?? projectId,
      requestId,
      channel,
      agentSessionId: asid,
      contextVersion: context,
      status: response.status ?? 'running',
      terminal: response.terminal === true,
      cursor: response.cursor ?? null,
      events: Array.isArray(response.events) ? response.events : [],
      lastMessage: response.lastMessage ?? null,
      sectionId: response.sectionId ?? null,
      response,
    };
  }

  /** Read one Studio edit task snapshot (GET /editor/task?taskId=...). */
  async getEditTask({ taskId, timeoutMs = 20000 } = {}) {
    if (typeof taskId !== 'string' || !taskId) throw new BlueprintKitError('INVALID_TASK_ID', 'taskId is required');
    return this._request(`/editor/task?taskId=${encodeURIComponent(taskId)}`, { timeoutMs });
  }

  /**
   * Poll GET /editor/task?taskId=... until terminal. Resolves with the final task
   * on status "completed"; throws EDIT_TASK_FAILED / EDIT_TASK_CANCELLED on a
   * terminal non-success status and EDIT_TASK_TIMEOUT when the deadline passes.
   */
  async waitForEditTask({ taskId, timeoutMs = 30 * 60 * 1000, pollMs = this.pollMs, onUpdate } = {}) {
    if (typeof taskId !== 'string' || !taskId) throw new BlueprintKitError('INVALID_TASK_ID', 'taskId is required');
    const deadline = Date.now() + timeoutMs;
    let last;
    while (true) {
      last = await this.getEditTask({ taskId });
      if (typeof onUpdate === 'function') {
        try { onUpdate({ task: last }); } catch { /* observer errors must not break polling */ }
      }
      if (last?.terminal === true) {
        const status = String(last.status ?? '').toLowerCase();
        if (status === 'completed' || status === 'succeeded' || status === 'success') return last;
        if (status === 'cancelled' || status === 'canceled') {
          throw new BlueprintKitError('EDIT_TASK_CANCELLED', `Studio edit task ${taskId} was cancelled.`, { task: last });
        }
        throw new BlueprintKitError('EDIT_TASK_FAILED', `Studio edit task ${taskId} ended with status "${last.status}"${last.error ? `: ${typeof last.error === 'string' ? last.error : JSON.stringify(last.error)}` : ''}.`, { task: last });
      }
      if (Date.now() >= deadline) {
        throw new BlueprintKitError('EDIT_TASK_TIMEOUT', `Studio edit task ${taskId} did not finish within ${timeoutMs}ms.`, { task: last });
      }
      await sleep(pollMs);
    }
  }

  /**
   * Guard #5: final export always goes through native bridge `/editor/control`
   * operation `start_export` then polls `export_status`. The target project must
   * already be ready in the editor (state.ready && state.projectId === projectId).
   */
  async startExport({
    projectId,
    requestId = randomUUID(),
    title,
    directory,
    resolution,
    format,
    frameRate,
    outputs,
    wait = true,
    pollMs = this.pollMs,
    timeoutMs = this.timeoutMs,
    allowEmptyTimeline = false,
  } = {}) {
    if (typeof projectId !== 'string' || !projectId) throw new BlueprintKitError('INVALID_PROJECT_ID', 'projectId is required');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) throw new BlueprintKitError('INVALID_REQUEST_ID', 'requestId must match /^[A-Za-z0-9_-]{1,128}$/');
    const exportOptions = NativeBridgeClient.normalizeExportOptions({ title, directory, resolution, format, frameRate, outputs });

    const state = await this.getEditorState();
    if (!state.ready || state.projectId !== projectId) {
      throw new BlueprintKitError('PROJECT_NOT_OPEN',
        `Project ${projectId} is not ready in the editor (current=${state.projectId || 'none'}, ready=${state.ready}). Open it before exporting.`);
    }
    if (!allowEmptyTimeline && state.preview && typeof state.preview.durationUs === 'number' && state.preview.durationUs <= 0) {
      throw new BlueprintKitError('EMPTY_TIMELINE',
        `Editor preview reports an empty timeline (preview.durationUs=${state.preview.durationUs}); refusing to export.`,
        { state });
    }
    const started = await this._request('/editor/control', {
      method: 'POST',
      body: {
        projectId,
        requestId,
        operation: 'start_export',
        confirmed: true,
        suppress_inactive_activation: true,
        unique_output: true,
        ...(Object.keys(exportOptions).length ? { exportOptions } : {}),
      },
      timeoutMs: 30000,
    });
    if (!started?.jobId || started.projectId !== projectId) {
      throw new BlueprintKitError('EXPORT_START_INVALID', 'start_export response missing jobId/projectId', { started });
    }
    if (!wait) return { started, jobId: started.jobId };

    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
      last = await this._request('/editor/control', {
        method: 'POST',
        body: { projectId, jobId: started.jobId, operation: 'export_status' },
      });
      if (last.jobId && last.jobId !== started.jobId) throw new BlueprintKitError('EXPORT_JOB_MISMATCH', 'export_status returned a different jobId', { last });
      const finished = last.terminal === true && ['completed', 'partial', 'failed'].includes(last.status);
      if (finished || (last.status === 'completed' && last.videoPath)) {
        if (last.status === 'completed' && last.videoPath) {
          let ok = false;
          try { const st = statSync(last.videoPath); ok = st.isFile() && st.size > 0; } catch { /* not ready */ }
          if (!ok) throw new BlueprintKitError('EXPORT_FILE_INVALID', `Export reported completed but file is missing/empty: ${last.videoPath}`, { last });
        }
        return { started, result: last };
      }
      await sleep(pollMs);
    }
    throw new BlueprintKitError('EXPORT_TIMEOUT', `Export ${started.jobId} did not finish within ${timeoutMs}ms`, { started, last });
  }

  /**
   * High-level convenience pipeline:
   *   openDraft → submitEditTask(channel:"studio") → waitForEditTask
   *   → verify preview.durationUs > 0 → startExport (with export_status polling)
   * All steps are structured library calls; errors carry machine-readable codes.
   * `exportOptions` accepts { directory, title, resolution, format, frameRate, outputs, wait }.
   */
  async runEditAndExport({
    projectId,
    prompt,
    channel = 'studio',
    confirmSwitch = false,
    agentSessionId,
    contextVersion,
    attachmentPaths,
    editRequestId,
    editTimeoutMs = 30 * 60 * 1000,
    editPollMs = this.pollMs,
    onEditUpdate,
    openTimeoutMs = 60000,
    exportOptions = {},
    exportRequestId,
    exportTimeoutMs = this.timeoutMs,
    exportPollMs = this.pollMs,
  } = {}) {
    if (typeof projectId !== 'string' || !projectId) throw new BlueprintKitError('INVALID_PROJECT_ID', 'projectId is required');
    if (!exportOptions || typeof exportOptions !== 'object' || Array.isArray(exportOptions)) {
      throw new BlueprintKitError('INVALID_EXPORT_OPTIONS', 'exportOptions must be an object');
    }
    const startedAt = Date.now();
    const opened = await this.openDraft({ projectId, confirmSwitch, timeoutMs: openTimeoutMs });
    const submitted = await this.submitEditTask({
      projectId, prompt, channel, requestId: editRequestId, agentSessionId, contextVersion, attachmentPaths,
    });
    const task = await this.waitForEditTask({ taskId: submitted.taskId, timeoutMs: editTimeoutMs, pollMs: editPollMs, onUpdate: onEditUpdate });
    const preview = await this.getPreviewState({ projectId });
    if (preview.durationUs === null || preview.durationUs <= 0) {
      throw new BlueprintKitError('EMPTY_TIMELINE',
        `Studio edit task completed but preview.durationUs=${preview.durationUs}; refusing to export an empty timeline.`,
        { task, preview });
    }
    const exported = await this.startExport({
      ...exportOptions,
      projectId,
      requestId: exportRequestId,
      wait: exportOptions.wait !== false,
      pollMs: exportPollMs,
      timeoutMs: exportTimeoutMs,
    });
    return {
      projectId,
      opened,
      submitted,
      task,
      preview,
      export: exported,
      elapsedMs: Date.now() - startedAt,
    };
  }

  /**
   * Full one-call pipeline starting from draft creation:
   *   createDraft(name) → openDraft → submitEditTask(studio) → waitForEditTask
   *   → preview.durationUs > 0 check → startExport(poll export_status)
   * Returns { created, ...runEditAndExportResult }.
   */
  async runCreateEditAndExport({
    name,
    draftId,
    prompt,
    channel = 'studio',
    confirmSwitch = false,
    agentSessionId,
    contextVersion,
    attachmentPaths,
    editRequestId,
    editTimeoutMs,
    editPollMs,
    onEditUpdate,
    openTimeoutMs,
    exportOptions = {},
    exportRequestId,
    exportTimeoutMs,
    exportPollMs,
  } = {}) {
    const created = await this.createDraft({ name, draftId });
    const result = await this.runEditAndExport({
      projectId: created.projectId,
      prompt,
      channel,
      confirmSwitch,
      agentSessionId,
      contextVersion,
      attachmentPaths,
      editRequestId,
      ...(editTimeoutMs !== undefined ? { editTimeoutMs } : {}),
      ...(editPollMs !== undefined ? { editPollMs } : {}),
      ...(onEditUpdate !== undefined ? { onEditUpdate } : {}),
      ...(openTimeoutMs !== undefined ? { openTimeoutMs } : {}),
      exportOptions,
      ...(exportRequestId !== undefined ? { exportRequestId } : {}),
      ...(exportTimeoutMs !== undefined ? { exportTimeoutMs } : {}),
      ...(exportPollMs !== undefined ? { exportPollMs } : {}),
    });
    return { created, ...result };
  }
}
