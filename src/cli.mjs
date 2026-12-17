#!/usr/bin/env node
// CLI for jianying-blueprint-kit.
// NOTE: `prepare`/`add-text`/`status` invoke `lyra-cli`, which only works inside
// a host-authorized environment (the same shell environment where the local
// product-agent-host would launch the lyra proxy). `export` talks to the native
// bridge directly and works from any local shell.

import { resolve } from 'node:path';
import { BlueprintKit, LocalLyraExecutor } from './blueprint-kit.mjs';
import { NativeBridgeClient } from './native-bridge.mjs';

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (key.startsWith('no-')) { out[key.slice(3)] = false; continue; }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) { out[key] = true; }
      else { out[key] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

function makeKit(args) {
  const ref = args.ref;
  if (!ref) throw new Error('--ref is required (e.g. --ref local://my-draft)');
  return new BlueprintKit({
    ref,
    workspacesRoot: args.workspaces ? resolve(args.workspaces) : undefined,
    executor: new LocalLyraExecutor({ cwd: args.cwd ? resolve(args.cwd) : process.cwd() }),
    seedVideoPath: args['seed-video'],
    ffmpegPath: args.ffmpeg || 'ffmpeg',
  });
}


function makeBridge(args) {
  return new NativeBridgeClient({ discoveryPath: args.discovery });
}

function listArg(value) {
  if (value === undefined) return undefined;
  return String(value).split(',').map((s) => s.trim()).filter(Boolean);
}

function bridgeExportOptions(args) {
  return {
    title: args.title,
    directory: args.directory ? resolve(String(args.directory)) : undefined,
    resolution: args.resolution,
    format: args.format,
    frameRate: args['frame-rate'] !== undefined ? Number(args['frame-rate']) : undefined,
    outputs: listArg(args.outputs),
  };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    console.log([
      'Usage: jianying-blueprint-kit <command> [options]',
      '',
      'Commands:',
      '  prepare    --ref <local://...> [--workspaces <dir>] [--seed-video <mp4>]',
      '  add-text   --ref <local://...> --text <text> [--start-ms 0] [--duration-ms 3000] [--size 12] [--color #FFFFFF] [--bold true] [--x 0] [--y 0.32] [--scale 1] [--rotation 0] [--seed-video <mp4>]',
      '  import-asset --ref <local://...> --path <file accessible to the authorized shell>',
      '  add-image  --ref <local://...> --asset-ref <bound ref like image1> [--start-ms 0] [--duration-ms 3000] [--x 0] [--y 0] [--scale 1]',
      '  status     --ref <local://...>',
      '  export     --project-id <id> --directory <abs dir> [--title t] [--resolution 1080P] [--format MP4] [--frame-rate 30] [--outputs video] [--request-id id] [--no-wait]',
      '  edit-task  --project-id <id> --prompt <text> [--channel studio] [--confirm-switch] [--attachments a,b] [--poll-ms 3000] [--timeout-ms 1800000]',
      '  run-export --project-id <id> --prompt <text> --directory <abs dir> [--title t] [--resolution 1080P] [--format MP4] [--frame-rate 30] [--outputs video] [--channel studio] [--confirm-switch] [--edit-timeout-ms 1800000] [--export-timeout-ms 600000] [--poll-ms 2000] [--discovery <path>]',
      '  create-draft --name <name> [--draft-id <id>]',
      '  run-create-export --name <name> --prompt <text> --directory <abs dir> [--title t] [--resolution 1080P] [--format MP4] [--frame-rate 30] [--outputs video] [--channel studio] [--confirm-switch] [--edit-timeout-ms 1800000] [--export-timeout-ms 600000] [--poll-ms 2000] [--discovery <path>]',
      '',
      'All commands print JSON. prepare/add-text/import-asset/add-image/status require a lyra-cli-authorized shell; export/edit-task/run-export/create-draft/run-create-export use the native bridge.',
    ].join('\n'));
    return;
  }
  let out;
  if (command === 'prepare') {
    const kit = makeKit(args);
    const ready = await kit.ensureReady();
    out = { ok: true, ref: kit.ref, workspaceDir: kit.workspaceDir, seeded: ready.seeded, summary: ready.summary };
  } else if (command === 'add-text') {
    if (!args.text) throw new Error('--text is required');
    const kit = makeKit(args);
    const result = await kit.addText({
      text: String(args.text),
      startMs: args['start-ms'] !== undefined ? Number(args['start-ms']) : 0,
      durationMs: args['duration-ms'] !== undefined ? Number(args['duration-ms']) : 3000,
      size: args.size !== undefined ? Number(args.size) : 12,
      color: args.color || '#FFFFFF',
      bold: args.bold === undefined ? true : String(args.bold) !== 'false',
      x: args.x !== undefined ? Number(args.x) : 0,
      y: args.y !== undefined ? Number(args.y) : 0.32,
      scale: args.scale !== undefined ? Number(args.scale) : 1,
      rotation: args.rotation !== undefined ? Number(args.rotation) : 0,
    });
    out = { ref: kit.ref, workspaceDir: kit.workspaceDir, ...result, readbackXml: result.readback?.xml, readback: result.readback ? { ok: result.readback.ok, errCode: result.readback.errCode, errMsg: result.readback.errMsg } : undefined };
    console.log(JSON.stringify(out, null, 2));
    if (!result.ok) process.exitCode = 2;
    return;
  } else if (command === 'import-asset') {
    if (!args.path) throw new Error('--path is required');
    const kit = makeKit(args);
    const r = await kit.importAsset(String(args.path));
    out = { ref: kit.ref, workspaceDir: kit.workspaceDir, assetId: r.assetId, result: r.result };
  } else if (command === 'add-image') {
    if (!args['asset-ref']) throw new Error('--asset-ref is required');
    const kit = makeKit(args);
    const result = await kit.addImage({
      assetRef: String(args['asset-ref']),
      startMs: args['start-ms'] !== undefined ? Number(args['start-ms']) : 0,
      durationMs: args['duration-ms'] !== undefined ? Number(args['duration-ms']) : 3000,
      x: args.x !== undefined ? Number(args.x) : 0,
      y: args.y !== undefined ? Number(args.y) : 0,
      scale: args.scale !== undefined ? Number(args.scale) : 1,
    });
    out = { ref: kit.ref, workspaceDir: kit.workspaceDir, ...result, readbackXml: result.readback?.xml, readback: result.readback ? { ok: result.readback.ok, errCode: result.readback.errCode, errMsg: result.readback.errMsg } : undefined };
    console.log(JSON.stringify(out, null, 2));
    if (!result.ok) process.exitCode = 2;
    return;
  } else if (command === 'status') {
    const kit = makeKit(args);
    out = await kit.readNative();
    out.workspaceDir = kit.workspaceDir;
  } else if (command === 'export') {
    if (!args['project-id']) throw new Error('--project-id is required');
    if (!args.directory) throw new Error('--directory is required');
    const client = new NativeBridgeClient({ discoveryPath: args.discovery });
    const outputs = args.outputs ? String(args.outputs).split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    out = await client.startExport({
      projectId: String(args['project-id']),
      requestId: args['request-id'],
      title: args.title,
      directory: resolve(String(args.directory)),
      resolution: args.resolution,
      format: args.format,
      frameRate: args['frame-rate'] !== undefined ? Number(args['frame-rate']) : undefined,
      outputs,
      wait: args.wait !== false,
      allowEmptyTimeline: args['allow-empty-timeline'] === true,
    });
  } else if (command === 'edit-task') {
    if (!args['project-id']) throw new Error('--project-id is required');
    if (!args.prompt) throw new Error('--prompt is required');
    const client = makeBridge(args);
    const projectId = String(args['project-id']);
    const opened = await client.openDraft({ projectId, confirmSwitch: args['confirm-switch'] === true });
    const submitted = await client.submitEditTask({
      projectId,
      prompt: String(args.prompt),
      channel: args.channel !== undefined ? String(args.channel) : 'studio',
      requestId: args['request-id'],
      agentSessionId: args['agent-session-id'],
      contextVersion: args['context-version'],
      attachmentPaths: listArg(args.attachments),
      timeoutMs: args['submit-timeout-ms'] !== undefined ? Number(args['submit-timeout-ms']) : undefined,
    });
    const task = await client.waitForEditTask({
      taskId: submitted.taskId,
      timeoutMs: args['timeout-ms'] !== undefined ? Number(args['timeout-ms']) : undefined,
      pollMs: args['poll-ms'] !== undefined ? Number(args['poll-ms']) : undefined,
    });
    out = { opened, submitted, task };
  } else if (command === 'create-draft') {
    if (!args.name) throw new Error('--name is required');
    const client = makeBridge(args);
    out = await client.createDraft({ name: String(args.name), draftId: args['draft-id'] });
  } else if (command === 'run-create-export') {
    if (!args.name) throw new Error('--name is required');
    if (!args.prompt) throw new Error('--prompt is required');
    if (!args.directory) throw new Error('--directory is required');
    const client = makeBridge(args);
    out = await client.runCreateEditAndExport({
      name: String(args.name),
      draftId: args['draft-id'],
      prompt: String(args.prompt),
      channel: args.channel !== undefined ? String(args.channel) : 'studio',
      confirmSwitch: args['confirm-switch'] === true,
      attachmentPaths: listArg(args.attachments),
      editRequestId: args['edit-request-id'],
      editTimeoutMs: args['edit-timeout-ms'] !== undefined ? Number(args['edit-timeout-ms']) : undefined,
      editPollMs: args['poll-ms'] !== undefined ? Number(args['poll-ms']) : undefined,
      openTimeoutMs: args['open-timeout-ms'] !== undefined ? Number(args['open-timeout-ms']) : undefined,
      exportOptions: bridgeExportOptions(args),
      exportRequestId: args['export-request-id'],
      exportTimeoutMs: args['export-timeout-ms'] !== undefined ? Number(args['export-timeout-ms']) : undefined,
      exportPollMs: args['export-poll-ms'] !== undefined ? Number(args['export-poll-ms']) : args['poll-ms'] !== undefined ? Number(args['poll-ms']) : undefined,
    });
  } else if (command === 'run-export') {
    if (!args['project-id']) throw new Error('--project-id is required');
    if (!args.prompt) throw new Error('--prompt is required');
    if (!args.directory) throw new Error('--directory is required');
    const client = makeBridge(args);
    out = await client.runEditAndExport({
      projectId: String(args['project-id']),
      prompt: String(args.prompt),
      channel: args.channel !== undefined ? String(args.channel) : 'studio',
      confirmSwitch: args['confirm-switch'] === true,
      attachmentPaths: listArg(args.attachments),
      editRequestId: args['edit-request-id'],
      editTimeoutMs: args['edit-timeout-ms'] !== undefined ? Number(args['edit-timeout-ms']) : undefined,
      editPollMs: args['poll-ms'] !== undefined ? Number(args['poll-ms']) : undefined,
      openTimeoutMs: args['open-timeout-ms'] !== undefined ? Number(args['open-timeout-ms']) : undefined,
      exportOptions: bridgeExportOptions(args),
      exportRequestId: args['export-request-id'],
      exportTimeoutMs: args['export-timeout-ms'] !== undefined ? Number(args['export-timeout-ms']) : undefined,
      exportPollMs: args['export-poll-ms'] !== undefined ? Number(args['export-poll-ms']) : args['poll-ms'] !== undefined ? Number(args['poll-ms']) : undefined,
    });
  } else {
    throw new Error(`Unknown command: ${command}`);
  }
  console.log(JSON.stringify(out, null, 2));
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, code: error.code, message: error.message, errCode: error.errCode, errMsg: error.errMsg }, null, 2));
  process.exitCode = 1;
});
