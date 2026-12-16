import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SessionCreator } from '../src/session-create.mjs';
import { loadConfig, ROOT } from '../src/config.mjs';
import { RAW_PIPE, sleep, waitForAsync } from '../test/live-helpers.mjs';
const config = loadConfig(), pipe = RAW_PIPE(), exec = promisify(execFile);
const timings = [], started = Date.now();
let owned;
const runner = async args => {
  const start = Date.now(), stage = args.includes('create') ? 'terminal-create' : args.includes('start') ? 'agent-start' : 'inspect';
  try {
    const result = await exec(config.herdrExecutable, args, { windowsHide: true, timeout: 150000, maxBuffer: 4 * 1024 * 1024 });
    if (stage === 'terminal-create') {
      const value = JSON.parse(result.stdout), made = value.result ?? value, pane = made.root_pane ?? made.pane;
      owned = { pane: pane.pane_id, terminal: pane.terminal_id, workspace: pane.pane_id.split(':')[0] };
    }
    timings.push({ stage, ms: Date.now() - start, ok: true });
    return result.stdout;
  } catch (err) {
    timings.push({ stage, ms: Date.now() - start, ok: false });
    throw Object.assign(new Error('session_operation_unconfirmed'), { code: 'session_operation_unconfirmed' });
  }
};
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-timing-'));
try {
  const creator = new SessionCreator({ ...config, stateDir }, runner);
  let result = await creator.create({ operationId: `timing-${Date.now()}`, cwd: ROOT, harness: 'codex', label: 'PHONE-WORKFLOW-TEST' });
  const responseMs = Date.now() - started;
  if (creator.get) {
    while (['creating', 'terminal-created', 'starting-agent'].includes(result.phase)) {
      await sleep(500); result = await creator.get(result.operationId);
    }
  }
  const raw = await pipe.call('session.snapshot', {}), snapshot = raw.snapshot ?? raw;
  const pane = snapshot.panes.find(p => p.pane_id === owned?.pane);
  const evidence = { timings, responseMs, totalMs: Date.now() - started, phase: result.phase, agent: pane?.agent,
    stageMs: result.timings };
  fs.writeFileSync(`runtime/TEST-create-${process.argv.includes('--after') ? 'after' : 'before'}.json`, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
  if (process.argv.includes('--exit-probe')) {
    const read = async () => {
      const value = await pipe.call('pane.read', { pane_id: owned.pane, source: 'visible', lines: 100, format: 'text' });
      return (value.read ?? value).text;
    };
    await waitForAsync(async () => /Ask Codex|context left|Context.*left/i.test(await read()), 45000, 'owned Codex prompt');
    await pipe.call('pane.send_text', { pane_id: owned.pane, text: '/quit' });
    await sleep(700);
    await pipe.call('pane.send_keys', { pane_id: owned.pane, keys: ['enter'] });
    await waitForAsync(async () => /PS [^\n]*>\s*$/.test(await read()), 20000, 'owned Codex exit');
    const output = path.join(ROOT, 'runtime', `TEST-after-codex-${Date.now()}.json`);
    await pipe.call('pane.send_text', { pane_id: owned.pane,
      text: `python "${path.join(ROOT, 'probe/wake-input-fixture.py')}" clean "${output}"` });
    await pipe.call('pane.send_keys', { pane_id: owned.pane, keys: ['enter'] });
    await waitForAsync(() => fs.existsSync(`${output}.ready`), 15000, 'input after Codex');
    await pipe.call('pane.send_keys', { pane_id: owned.pane, keys: ['enter'] });
    await sleep(1500);
    const exitProbe = { ended: fs.existsSync(output),
      result: fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : null };
    fs.writeFileSync('runtime/TEST-after-codex.json', JSON.stringify(exitProbe, null, 2));
    console.log('AFTER CODEX', JSON.stringify(exitProbe));
  }
} finally {
  if (owned) {
    const raw = await pipe.call('session.snapshot', {}), snapshot = raw.snapshot ?? raw;
    assert.equal(snapshot.workspaces.find(w => w.workspace_id === owned.workspace)?.label, 'PHONE-WORKFLOW-TEST');
    assert.equal(snapshot.panes.find(p => p.pane_id === owned.pane)?.terminal_id, owned.terminal);
    await pipe.call('workspace.close', { workspace_id: owned.workspace });
  }
}
