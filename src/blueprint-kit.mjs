// jianying-blueprint-kit — guard-railed state machine for `lyra-cli draft blueprint`.
// Requires a host-authorized environment where `lyra-cli` runs through the
// product-agent-host lyra proxy (raw `lyra-cli` outside the host returns
// -100015 unauthorized host process).

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { BlueprintKitError } from './errors.mjs';

export const TEXT_LAYOUT_ERR_CODE = -100707;
export const MISSING_MAIN_TRACK_ERR_CODE = -100717;

export class LocalLyraExecutor {
  constructor({ command = 'lyra-cli', cwd = process.cwd(), env = process.env, timeoutMs = 240000 } = {}) {
    this.command = command;
    this.cwd = cwd;
    this.env = env;
    this.timeoutMs = timeoutMs;
  }

  run(args, { timeoutMs = this.timeoutMs } = {}) {
    return new Promise((resolvePromise) => {
      const child = spawn(this.command, args, { cwd: this.cwd, env: this.env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeoutMs);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (c) => { stdout += c; });
      child.stderr.on('data', (c) => { stderr += c; });
      child.on('error', (error) => {
        clearTimeout(timer);
        resolvePromise({ stdout, stderr: `${stderr}${error.message}`, exitCode: -1, timedOut });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolvePromise({ stdout, stderr, exitCode: typeof code === 'number' ? code : -1, timedOut });
      });
    });
  }
}

export function extractJsonObject(text) {
  if (typeof text !== 'string') return undefined;
  const whole = text.trim();
  if (!whole) return undefined;
  try {
    const v = JSON.parse(whole);
    return v && typeof v === 'object' ? v : undefined;
  } catch { /* fall through to brace scan */ }
  const start = whole.indexOf('{');
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < whole.length; i++) {
    const ch = whole[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(whole.slice(start, i + 1)); } catch { return undefined; }
      }
    }
  }
  return undefined;
}

export function parseAttrs(text) {
  const attrs = {};
  const re = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) attrs[m[1]] = m[2];
  return attrs;
}

export function decodeXmlEntities(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** Structural summary of canonical draft XML. Never used to assert volatile ids. */
export function summarizeXml(xml) {
  if (typeof xml !== 'string' || !xml.trim()) {
    return { trackCount: 0, mainTrackCount: 0, tracks: [], hasTracksElement: false, textCount: 0, imageCount: 0, videoCount: 0 };
  }
  const tracks = [];
  const re = /<track\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(xml))) {
    const a = parseAttrs(m[1]);
    tracks.push({ id: a.id, type: a.type, role: a.role ?? null });
  }
  return {
    trackCount: tracks.length,
    mainTrackCount: tracks.filter((t) => t.role === 'main').length,
    tracks,
    hasTracksElement: /<tracks\b/.test(xml),
    textCount: (xml.match(/<text\b/g) || []).length,
    imageCount: (xml.match(/<image\b/g) || []).length,
    videoCount: (xml.match(/<video\b/g) || []).length,
  };
}

export function xmlContainsText(xml, text) {
  if (typeof xml !== 'string' || typeof text !== 'string') return false;
  return decodeXmlEntities(xml).includes(text);
}

export function xmlHasRef(xml, ref) {
  if (typeof xml !== 'string' || typeof ref !== 'string') return false;
  const re = /\bref\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(xml))) if (decodeXmlEntities(m[1]) === ref) return true;
  return false;
}

function escapeXmlAttr(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeXmlText(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeTemplateLiteral(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/`/g, '\\`');
}

export function workspaceDirForRef(workspacesRoot, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('local://') || ref.length <= 'local://'.length) {
    throw new BlueprintKitError('INVALID_REF', `ref must look like local://<draft name>, got: ${String(ref)}`);
  }
  const hash = createHash('sha256').update(ref, 'utf8').digest('hex').slice(0, 16);
  const slug = ref.slice('local://'.length).replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 40) || 'draft';
  return resolve(workspacesRoot, `${slug}-${hash}`);
}

export class BlueprintKit {
  constructor({
    ref,
    workspacesRoot,
    executor,
    timeoutMs = 240000,
    seedVideoPath,
    generateSeedVideo,
    ffmpegPath = 'ffmpeg',
  } = {}) {
    if (typeof ref !== 'string' || !ref.startsWith('local://') || ref.length <= 'local://'.length) {
      throw new BlueprintKitError('INVALID_REF', `ref must look like local://<draft name>, got: ${String(ref)}`);
    }
    this.ref = ref;
    this.workspacesRoot = resolve(workspacesRoot ?? process.env.BLUEPRINT_KIT_WORKSPACES ?? join(process.cwd(), '.blueprint-workspaces'));
    this.workspaceDir = workspaceDirForRef(this.workspacesRoot, ref);
    this.executor = executor ?? new LocalLyraExecutor({ timeoutMs });
    this.timeoutMs = timeoutMs;
    this.seedVideoPath = seedVideoPath;
    this.generateSeedVideo = generateSeedVideo;
    this.ffmpegPath = ffmpegPath;
  }

  async _exec(args) {
    const raw = await this.executor.run(args, { timeoutMs: this.timeoutMs });
    const envelope = extractJsonObject(raw.stdout);
    return { raw, envelope };
  }

  _hostFailure(operation, res) {
    const hostError = res.envelope && res.envelope.error && typeof res.envelope.error === 'object' ? res.envelope.error : undefined;
    const message = hostError
      ? `${hostError.code ?? 'host_error'}: ${hostError.message ?? ''}`
      : (res.raw.stderr.trim() || res.raw.stdout.trim() || `exit ${res.raw.exitCode}`);
    return new BlueprintKitError('LYRA_HOST_FAILED', `${operation} failed: ${message}`, { raw: res.raw, envelope: res.envelope });
  }

  _requireOk(res, operation) {
    const env = res.envelope;
    if (!env || typeof env.err_code !== 'number') throw this._hostFailure(operation, res);
    if (env.err_code !== 0) {
      throw new BlueprintKitError('LYRA_ERR_CODE', `${operation} returned err_code ${env.err_code}: ${env.err_msg ?? ''}`, {
        errCode: env.err_code, errMsg: env.err_msg, envelope: env, raw: res.raw,
      });
    }
    return env;
  }

  ensureWorkspace() {
    mkdirSync(this.workspaceDir, { recursive: true });
    if (existsSync(join(this.workspaceDir, 'blueprint.json'))) return Promise.resolve({ created: false, workspaceDir: this.workspaceDir });
    return this._exec(['draft', 'blueprint', 'init', '--workspace', this.workspaceDir]).then((res) => {
      const env = this._requireOk(res, 'draft blueprint init');
      return { created: true, workspaceDir: this.workspaceDir, result: env.result };
    });
  }

  /** Read-only sync of the real draft (no --workspace → written:false, XML in stdout envelope). */
  async readNative(ref = this.ref) {
    const res = await this._exec(['draft', 'blueprint', 'sync', '--ref', ref, '--include-tracks']);
    const hostError = res.envelope && res.envelope.error && typeof res.envelope.error === 'object' ? res.envelope.error : undefined;
    if (hostError) {
      return { ok: false, errCode: hostError.code ?? 'host_error', errMsg: hostError.message ?? '', raw: res.raw };
    }
    const env = res.envelope;
    if (!env || typeof env.err_code !== 'number' || env.err_code !== 0) {
      return { ok: false, errCode: env?.err_code, errMsg: env?.err_msg ?? res.raw.stderr.trim(), envelope: env, raw: res.raw };
    }
    const xml = typeof env.result?.xml === 'string' ? env.result.xml : '';
    return { ok: true, xml, summary: summarizeXml(xml), result: env.result, envelope: env };
  }

  /** sync --workspace --ref --include-tracks (writes workspace files only; never modifies the draft). */
  async syncWorkspace() {
    await this.ensureWorkspace();
    const res = await this._exec(['draft', 'blueprint', 'sync', '--workspace', this.workspaceDir, '--ref', this.ref, '--include-tracks']);
    try {
      const env = this._requireOk(res, 'draft blueprint sync');
      let xml = typeof env.result?.xml === 'string' ? env.result.xml : '';
      if (!xml) {
        const cur = join(this.workspaceDir, 'current_draft.xml');
        if (existsSync(cur)) xml = readFileSync(cur, 'utf8');
      }
      return { result: env.result, xml, summary: summarizeXml(xml), envelope: env };
    } catch (error) {
      if (error instanceof BlueprintKitError && error.errCode === MISSING_MAIN_TRACK_ERR_CODE) {
        throw new BlueprintKitError('MAIN_TRACK_MISSING_UNRECOVERABLE',
          `Draft ${this.ref} exists but has no native main video track (err_code ${MISSING_MAIN_TRACK_ERR_CODE}). ` +
          'Blueprint v2 cannot read or precisely edit it. This is the half-broken state seen after writing text to a zero-track draft; it is not auto-repaired.',
          { errCode: error.errCode, errMsg: error.errMsg, envelope: error.envelope });
      }
      throw error;
    }
  }

  _ensureSeedVideo() {
    if (this.seedVideoPath) {
      const p = resolve(this.seedVideoPath);
      if (!existsSync(p)) throw new BlueprintKitError('SEED_VIDEO_MISSING', `seedVideoPath does not exist: ${p}`);
      return p;
    }
    const target = join(this.workspaceDir, 'seed-placeholder.mp4');
    if (existsSync(target) && statSync(target).size > 0) return target;
    if (typeof this.generateSeedVideo === 'function') {
      this.generateSeedVideo(target);
      return target;
    }
    mkdirSync(this.workspaceDir, { recursive: true });
    const attempts = [
      ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=1080x1920:d=3:r=30', '-c:v', 'h264_videotoolbox', '-pix_fmt', 'yuv420p', '-b:v', '800k', target],
      ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=1080x1920:d=3:r=30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', target],
    ];
    let lastErr = '';
    for (const args of attempts) {
      const r = spawnSync(this.ffmpegPath, args, { encoding: 'utf8' });
      if (r.status === 0 && existsSync(target) && statSync(target).size > 0) return target;
      lastErr = `${r.stderr || r.error?.message || ''}`.slice(-400);
    }
    throw new BlueprintKitError('SEED_VIDEO_GENERATION_FAILED',
      'Zero-track draft needs a seed video; ffmpeg failed. Pass seedVideoPath or generateSeedVideo().', { detail: lastErr });
  }

  async seedMainTrack() {
    const seed = this._ensureSeedVideo();
    const addArg = `type=video;resource=local://${seed}`;
    const res = await this._exec(['draft', 'edit', '--ref', this.ref, '--add', addArg]);
    const env = this._requireOk(res, 'draft edit --add (seed main track)');
    const check = await this.readNative();
    if (!check.ok || check.summary.mainTrackCount < 1) {
      throw new BlueprintKitError('MAIN_TRACK_SEED_FAILED',
        `Seed command ran but readback shows no native main track: ${check.errMsg ?? JSON.stringify(check.summary)}`,
        { result: env.result, readback: check });
    }
    return { seeded: true, seedVideo: seed, addResult: env.result, readback: check };
  }

  /**
   * Guard #1: always sync --include-tracks before acting; a zero-track draft is
   * seeded with a main video via legacy `draft edit --add`; a draft with tracks
   * but no main track is rejected as unrecoverable.
   */
  async ensureReady() {
    let synced;
    let syncError;
    try {
      synced = await this.syncWorkspace();
    } catch (error) {
      syncError = error;
    }
    if (syncError) {
      // Zero-track draft with empty <tracks> doesn't error; a no-main-track draft can error with -100717.
      if (syncError instanceof BlueprintKitError && syncError.code === 'MAIN_TRACK_MISSING_UNRECOVERABLE') throw syncError;
      throw syncError;
    }
    if (synced.summary.mainTrackCount >= 1) {
      return { seeded: false, xml: synced.xml, summary: synced.summary, result: synced.result };
    }
    if (synced.summary.trackCount === 0) {
      const seed = await this.seedMainTrack();
      const resynced = await this.syncWorkspace();
      if (resynced.summary.mainTrackCount < 1) {
        throw new BlueprintKitError('MAIN_TRACK_SEED_FAILED', 'After seeding, workspace sync still has no main track.', { readback: seed.readback });
      }
      return { seeded: true, xml: resynced.xml, summary: resynced.summary, result: resynced.result, seed };
    }
    throw new BlueprintKitError('MAIN_TRACK_MISSING_UNRECOVERABLE',
      `Draft ${this.ref} has ${synced.summary.trackCount} track(s) but no main track; refusing to write. ` + JSON.stringify(synced.summary.tracks),
      { summary: synced.summary });
  }

  async stageSelection(expression) {
    if (typeof expression !== 'string' || !expression.trim()) throw new BlueprintKitError('INVALID_SELECTION', 'selection expression is empty');
    const res = await this._exec(['draft', 'blueprint', 'selection', '--workspace', this.workspaceDir, '--ref', this.ref, '--selection', expression]);
    const env = this._requireOk(res, 'draft blueprint selection');
    return env.result;
  }

  async plan() {
    const planPath = join(this.workspaceDir, 'plan.json');
    try { rmSync(planPath, { force: true }); } catch { /* ignore */ }
    const res = await this._exec(['draft', 'blueprint', 'plan', '--workspace', this.workspaceDir, '--output', planPath]);
    const env = this._requireOk(res, 'draft blueprint plan');
    let full = env;
    if (existsSync(planPath)) {
      try { full = JSON.parse(readFileSync(planPath, 'utf8')); } catch { full = env; }
    }
    if (typeof full?.err_code !== 'number') throw new BlueprintKitError('PLAN_ENVELOPE_INVALID', 'plan.json has no numeric err_code', { envelope: full });
    if (full.err_code !== 0) {
      throw new BlueprintKitError('PLAN_FAILED', `draft blueprint plan returned err_code ${full.err_code}: ${full.err_msg ?? ''}`,
        { errCode: full.err_code, errMsg: full.err_msg, envelope: full });
    }
    return { envelope: full, result: full.result, plannedCount: full.result?.planned_count, warnings: full.result?.warnings };
  }

  /**
   * Guard #3: success is decided by err_code + canonical readback, never by exit code
   * or actual_state_persisted. Guard #4: -100707 (text static-layout, no live canvas)
   * triggers an immediate read-only sync --include-tracks and is returned as a
   * structured partial result instead of being treated as total failure.
   */
  async applySync() {
    const applyPath = join(this.workspaceDir, 'apply.json');
    try { rmSync(applyPath, { force: true }); } catch { /* ignore */ }
    const res = await this._exec(['draft', 'blueprint', 'apply', '--workspace', this.workspaceDir, '--ref', this.ref, '--sync', '--output', applyPath]);
    let env = res.envelope && typeof res.envelope.err_code === 'number' ? res.envelope : undefined;
    if (!env && existsSync(applyPath)) {
      try {
        const fileEnv = JSON.parse(readFileSync(applyPath, 'utf8'));
        if (typeof fileEnv?.err_code === 'number') env = fileEnv;
      } catch { /* ignore */ }
    }
    if (!env) throw this._hostFailure('draft blueprint apply', res);
    if (env.err_code === 0) {
      const readback = await this.readNative();
      if (!readback.ok) {
        throw new BlueprintKitError('READBACK_FAILED', `apply returned err_code 0 but readback failed: ${readback.errMsg ?? ''}`, { envelope: env, readback });
      }
      return { status: 'ok', errCode: 0, errMsg: env.err_msg, envelope: env, readback };
    }
    const msg = String(env.err_msg ?? '');
    if (env.err_code === TEXT_LAYOUT_ERR_CODE || /static layout batch failed|live text editor bounds require a valid working canvas/i.test(msg)) {
      const readback = await this.readNative();
      return { status: 'text_layout_partial', errCode: env.err_code, errMsg: msg, envelope: env, readback };
    }
    const readback = await this.readNative();
    throw new BlueprintKitError('APPLY_FAILED', `draft blueprint apply returned err_code ${env.err_code}: ${msg}`,
      { errCode: env.err_code, errMsg: msg, envelope: env, readback });
  }

  /** Import a local media file into the workspace resource_map and return its bound asset_id/ref. */
  async importAsset(assetPath) {
    await this.ensureWorkspace();
    const out = join(this.workspaceDir, 'import.json');
    try { rmSync(out, { force: true }); } catch { /* ignore */ }
    const res = await this._exec(['draft', 'blueprint', 'resource', '--workspace', this.workspaceDir, '--import', JSON.stringify([{ path: assetPath }]), '--output', out]);
    const env = this._requireOk(res, 'draft blueprint resource --import');
    let full = env;
    if (existsSync(out)) {
      try { const fileEnv = JSON.parse(readFileSync(out, 'utf8')); if (typeof fileEnv?.err_code === 'number') full = fileEnv; } catch { /* ignore */ }
    }
    if (full.err_code !== 0) throw new BlueprintKitError('RESOURCE_IMPORT_FAILED', `resource --import returned err_code ${full.err_code}: ${full.err_msg ?? ''}`, { envelope: full });
    const result = full.result ?? {};
    const item = Array.isArray(result.items) ? result.items[0] : Array.isArray(result.assets) ? result.assets[0] : result;
    const assetId = item?.asset_id ?? item?.blueprint_ref ?? result.asset_id ?? result.blueprint_ref;
    if (typeof assetId !== 'string' || !assetId) {
      throw new BlueprintKitError('RESOURCE_IMPORT_UNPARSED', `resource --import succeeded but asset_id was not found in envelope: ${JSON.stringify(result).slice(0, 400)}`, { envelope: full });
    }
    return { assetId, result, envelope: full };
  }

  /**
   * Overlay a bound image resource (e.g. a transparent title/花字 PNG) on the multi track.
   * Image overlays do not trigger the text `static-layout` (-100707) step and were
   * verified to apply with err_code 0. Verification checks the resource ref, not ids.
   */
  async addImage({ assetRef, startMs = 0, durationMs = 3000, x = 0, y = 0, scale = 1 } = {}) {
    if (typeof assetRef !== 'string' || !assetRef) throw new BlueprintKitError('INVALID_ASSET_REF', 'assetRef is required');
    const ready = await this.ensureReady();
    const id = `auto-image-${randomUUID().slice(0, 8)}`;
    const fragment = `<image id="${id}" ref="${escapeXmlAttr(assetRef)}"><time start="${escapeXmlAttr(startMs)}" duration="${escapeXmlAttr(durationMs)}" material_start="0"/><transform layout="absolute" x="${escapeXmlAttr(x)}" y="${escapeXmlAttr(y)}" scale="${escapeXmlAttr(scale)}" rotation="0"/></image>`;
    const expression = `draft.select("multi").appendXml(\`${fragment}\`);`;
    await this.stageSelection(expression);
    const plan = await this.plan();
    const applied = await this.applySync();
    const readback = applied.readback;
    const refVerified = Boolean(readback?.ok) && xmlHasRef(readback.xml, assetRef);
    if (applied.status === 'ok') {
      if (!refVerified) throw new BlueprintKitError('READBACK_REF_MISMATCH', 'apply returned err_code 0 but the expected image ref is missing from canonical readback', { readback, plan });
      return { ok: true, status: 'ok', refVerified, readback, plan, seeded: ready.seeded };
    }
    return {
      ok: refVerified, status: applied.status, refVerified, layoutDegraded: true,
      errCode: applied.errCode, errMsg: applied.errMsg, readback, plan, seeded: ready.seeded,
    };
  }

  /**
   * Add a text segment through the guarded pipeline:
   * ensureReady (sync, auto-seed main track) → selection (stage only) → plan → apply --sync → readback verify.
   * Default template uses `layout="absolute" x="0" y="0.32" scale="1" rotation="0" max_width="-1" max_height="-1"`,
   * verified to avoid the `blueprint static-layout` step and therefore -100707. The -100707
   * readback fallback remains for any layout path that still triggers it.
   * Verification uses decoded text content only — never volatile native ids or pixel coordinates.
   */
  async addText({ text, startMs = 0, durationMs = 3000, size = 12, color = '#FFFFFF', bold = true, x = 0, y = 0.32, scale = 1, rotation = 0 } = {}) {
    if (typeof text !== 'string' || !text.length) throw new BlueprintKitError('INVALID_TEXT', 'text must be a non-empty string');
    const ready = await this.ensureReady();
    const id = `auto-text-${randomUUID().slice(0, 8)}`;
    // Verified 2026-12-17: explicit absolute layout avoids the `blueprint static-layout` step
    // and therefore avoids -100707. Native readback normalizes y=0.32 -> offset_y=16%
    // (center anchor + percentage offset); x/y are intentionally not asserted as pixels.
    const fragment = `<text id="${id}" text_alignment="center"><content><sub text="${escapeTemplateLiteral(escapeXmlAttr(text))}" color="${escapeXmlAttr(color)}" text_alpha="1" size="${escapeXmlAttr(size)}" text_bold="${bold ? 'true' : 'false'}"/></content><time start="${escapeXmlAttr(startMs)}" duration="${escapeXmlAttr(durationMs)}"/><transform layout="absolute" x="${escapeXmlAttr(x)}" y="${escapeXmlAttr(y)}" scale="${escapeXmlAttr(scale)}" rotation="${escapeXmlAttr(rotation)}" max_width="-1" max_height="-1"/></text>`;
    const expression = `draft.select("multi").appendXml(\`${fragment}\`);`;
    await this.stageSelection(expression);
    const plan = await this.plan();
    const applied = await this.applySync();
    const readback = applied.readback;
    const contentVerified = Boolean(readback?.ok) && xmlContainsText(readback.xml, text);
    if (applied.status === 'ok') {
      if (!contentVerified) {
        throw new BlueprintKitError('READBACK_CONTENT_MISMATCH', 'apply returned err_code 0 but the expected text is missing from canonical readback',
          { readback, plan });
      }
      return { ok: true, status: 'ok', contentVerified, layoutDegraded: false, readback, plan, seeded: ready.seeded };
    }
    // text_layout_partial (-100707)
    return {
      ok: contentVerified,
      status: 'text_layout_partial',
      contentVerified,
      layoutDegraded: true,
      errCode: applied.errCode,
      errMsg: applied.errMsg,
      readback,
      plan,
      seeded: ready.seeded,
      note: contentVerified
        ? 'Text content persisted, but static-layout failed (-100707). Position falls back to native default center; do not assert authored alignment/pixel coordinates.'
        : 'Text content could not be confirmed in readback.',
    };
  }

  /** Convenience structural verification for an image overlay staged by raw selection. */
  verifyReadback(readback, { text, refName } = {}) {
    if (!readback?.ok) return { ok: false, reason: readback?.errMsg ?? 'readback unavailable' };
    const checks = { text: text === undefined ? undefined : xmlContainsText(readback.xml, text), ref: refName === undefined ? undefined : xmlHasRef(readback.xml, refName) };
    const ok = Object.values(checks).every((v) => v === undefined || v === true);
    return { ok, checks, summary: readback.summary };
  }
}
