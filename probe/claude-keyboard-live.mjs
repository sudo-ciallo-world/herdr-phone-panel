// All terminal writes are confined to a fresh, unfocused workspace and its
// exact terminal identity. Only sanitized selector rows are saved.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { createPanelServer } from '../src/server.mjs';
import { HerdrPipe } from '../src/herdr-pipe.mjs';
import { claudeMenu, plainTerminal } from '../public/terminal-context.js';
import { claudeModelDigit } from '../public/virtual-keyboard.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const settings = path.join(os.homedir(), '.claude/settings.json');
const backupDir = path.join(root, 'runtime/backup-virtual-keyboard-20261118');
const before = await fs.readFile(settings);
const backup = path.join(backupDir, 'claude-settings-current');
await fs.writeFile(backup, before);
const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'phone-panel-keyboard-'));
const pipe = new HerdrPipe({ pipePath: loadConfig().herdrPipe, timeoutMs: 8000,
  extraMethods: ['workspace.create', 'workspace.close'] });
const candidate = process.argv.includes('--candidate');
const testConfig = candidate ? loadConfig({ PANEL_HOSTS: '127.0.0.1', PANEL_PORT: '0',
  PANEL_STATE_DIR: path.join(cwd, 'panel-state'), PANEL_TOKEN: 'local-throwaway-keyboard-test',
  HERDR_PIPE: loadConfig().herdrPipe }) : null;
if (testConfig) testConfig.remoteMachineIds = [];
const panel = testConfig ? createPanelServer(testConfig) : null;
const base = panel ? `http://127.0.0.1:${(await panel.start())[0].port}` : 'http://127.0.0.1:8787';
const composer = f => /^\s*❯(?: {2,}|$)/m.test(f) && !/Enter to confirm|Enter to save/.test(f);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const wait = async (check, label) => {
  for (let n = 0; n < 55; n++) {
    const result = await check();
    if (result) return result;
    await sleep(220);
  }
  throw new Error(`timeout: ${label}`);
};
const snapshot = async () => {
  const result = await pipe.call('session.snapshot', {});
  return result.snapshot ?? result;
};
const token = testConfig?.token ?? (await fs.readFile(path.join(root, 'runtime/token.txt'), 'utf8')).trim();
const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie()[0].split(';')[0];
const api = (route, payload) => fetch(`${base}${route}`, payload ? {
  method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
} : { headers: { cookie } });
const label = `phone-panel-keyboard-${Date.now()}`;
let workspaceId, pane, last = '';
const owned = async () => {
  assert.ok(pane && workspaceId);
  const s = await snapshot();
  assert.ok(s.workspaces.some(w => w.workspace_id === workspaceId && w.label === label && !w.focused));
  assert.ok(s.panes.some(p => p.workspace_id === workspaceId && p.pane_id === pane.pane_id && p.terminal_id === pane.terminal_id));
};
const read = async () => {
  const r = await pipe.call('pane.read', { pane_id: pane.pane_id, source: 'visible', lines: 1000, format: 'text' });
  return (last = plainTerminal((r.read ?? r).text).split('\n').map(s => s.trimEnd()).join('\n').trimEnd());
};
const keys = async (...keys) => {
  await owned();
  const r = await api(`/api/panes/${encodeURIComponent(pane.pane_id)}/keys`, { terminalId: pane.terminal_id, keys });
  const body = await r.json();
  assert.ok(r.ok && body.ok !== false, `${keys.join(' ')}: ${r.status} ${body.error ?? ''}`);
};
const panelText = async text => {
  await owned();
  const response = await api(`/api/panes/${encodeURIComponent(pane.pane_id)}/text`, { terminalId: pane.terminal_id, text });
  assert.equal(response.status, 200);
};
const type = async text => {
  await owned();
  await pipe.call('pane.send_text', { pane_id: pane.pane_id, text });
};
const cursor = frame => frame.split('\n').find(line => /^\s*❯\s+\d+\./.test(line))?.trim();
const frameWith = (match, label) => wait(async () => {
  const frame = await read();
  return match(frame) ? frame : null;
}, label);
const evidence = {};
try {
  const result = await pipe.call('workspace.create', { label, cwd, focus: false });
  workspaceId = (result.workspace ?? result).workspace_id;
  assert.ok(workspaceId);
  pane = await wait(async () => (await snapshot()).panes.find(p => p.workspace_id === workspaceId), 'fresh probe pane');
  await wait(async () => (await (await api('/api/session')).json()).view?.agents.some(c =>
    c.workspaceId === workspaceId && c.terminalId === pane.terminal_id), 'panel identity');
  await frameWith(f => /[>❯]\s*$/.test(f), 'shell prompt');
  const launcher = fileURLToPath(new URL('./isolated-claude-keyboard.mjs', import.meta.url));
  await type(`& '${process.execPath}' '${launcher}'`);
  await keys('enter');
  await frameWith(f => /trust this folder|bypass permissions/i.test(f) || composer(f), 'Claude prompt');
  if (/trust this folder|bypass permissions/i.test(last) && !composer(last)) {
    await frameWith(f => /Enter to confirm/i.test(f), 'startup selector settled');
    evidence.startup = last.split('\n').filter(l => /No, exit|Yes, I trust this folder|Enter to confirm/.test(l)).join('\n');
    assert.match(last, /❯ No, exit\s*\n\s+Yes, I trust this folder/);
    await sleep(700);
    assert.match(await read(), /❯ No, exit\s*\n\s+Yes, I trust this folder/);
    await keys('down');
    await frameWith(f => /❯ Yes, I trust this folder/.test(f), 'trust selection in empty probe folder');
    await sleep(220);
    assert.match(await read(), /❯ Yes, I trust this folder/);
    await keys('enter');
    await frameWith(composer, 'Claude composer');
  }
  await panelText('/model');
  await frameWith(f => f.split('\n').slice(-12).some(l => /^\s*❯\s*\/model(?:\s|$)/.test(l)), 'panel text is visible before submit');
  evidence.panelText = true;
  await keys('enter');
  const model = await frameWith(f => /Select model/i.test(f) && cursor(f), '/model');
  const trimmed = frame => frame.split('\n').slice(frame.split('\n').findLastIndex(line => /Select model/i.test(line))).join('\n')
    .split('\n').filter(line => !/github\.com|https?:|[A-Z]:\\|@[a-z]|^\s*❯\s*\/model/i.test(line)).join('\n').trimEnd();
  evidence.model = trimmed(model);
  console.log(evidence.model);
  const baseCursor = cursor(model);
  await keys('down');
  const down = await frameWith(f => cursor(f) && cursor(f) !== baseCursor, '↓ selection movement');
  await keys('up');
  await frameWith(f => cursor(f) === baseCursor, '↑ restores selection');
  evidence.arrows = [baseCursor, cursor(down), baseCursor];
  const effort = f => f.split('\n').findLast(row => /^\s*[◐●◑○◉]?\s*(?:Low|Medium|High|Extra High|Max|XHigh)\s+effort\b/i.test(row))?.trim();
  const level = f => effort(f)?.replace(/ \(default\)$/, '');
  const effortBefore = effort(model);
  assert.ok(effortBefore && /←\/→ to adjust/.test(model), 'visible effort control');
  // Initial selection can be at either bound.
  const first = /max|xhigh/i.test(effortBefore) ? 'left' : 'right';
  const reverse = first === 'left' ? 'right' : 'left';
  await keys(first);
  const moved = await frameWith(f => cursor(f) === baseCursor && level(f) && level(f) !== level(model), `${first} effort movement`);
  await keys(reverse);
  const restored = await frameWith(f => cursor(f) === baseCursor && level(f) === level(model), `${reverse} restores effort`);
  evidence.effort = [effortBefore, effort(moved), effort(restored)];
  if (process.argv.includes('--extended')) {
    await keys(baseCursor.match(/\d+/)[0]);
    await sleep(1400);
    const digits = await read();
    evidence.digit = { before: baseCursor, after: cursor(digits) ?? null, menuStillVisible: /Select model/i.test(digits) };
    if (!evidence.digit.menuStillVisible) {
      await type('/model');
      await keys('enter');
      await frameWith(f => cursor(f) === baseCursor && /Enter to save/.test(f), 'reopen original model');
    }
    const pick = cursor(down).match(/\d+/)[0];
    const navigation = claudeModelDigit(claudeMenu(await read()), pick);
    assert.ok(navigation?.length, 'number is mapped only in the current model picker');
    await keys(...navigation);
    const viaPanel = await frameWith(f => cursor(f) === cursor(down), 'mapped digit moves model highlight');
    evidence.digit.mappedAlternate = cursor(viaPanel);
  }
  await keys('esc');
  await frameWith(f => !claudeMenu(f) && !/Enter to save/.test(f.split('\n').at(-1))
    && f.split('\n').slice(-8).some(l => /^\s*❯(?:\s|$)/.test(l)), 'Esc returns to composer');
  evidence.escape = true;
  if (process.argv.includes('--extended')) {
    await panelText('/model');
    await frameWith(f => f.split('\n').slice(-12).some(l => /^\s*❯\s*\/model(?:\s|$)/.test(l)), 'model command visible before Enter');
    await keys('enter');
    const confirmation = await frameWith(f => claudeMenu(f)?.kind === 'model', 'reopen model for safe confirmation');
    assert.equal(cursor(confirmation), baseCursor);
    assert.match(cursor(confirmation), /✔/);
    assert.equal(level(confirmation), level(model));
    await keys('enter');
    await frameWith(f => !claudeMenu(f) && !/Enter to save/.test(f.split('\n').at(-1)), 'Enter confirms original model and effort');
    evidence.enterWithUnchangedSelection = true;
  }
  await panelText('/config');
  await frameWith(f => f.split('\n').slice(-12).some(l => /^\s*❯\s*\/config(?:\s|$)/.test(l)), 'config command visible before Enter');
  await keys('enter');
  const config = await frameWith(f => claudeMenu(f)?.kind === 'config', 'config visible');
  evidence.config = config.split('\n').filter(l =>
    /\b(?:Settings|Config|Status|Usage|Resume)\b|esc|tab|↑|↓|❯|─{3}/i.test(l)
    && !/https?:|[A-Z]:\\|@|account|organization|session id|email|key|token/i.test(l)).slice(-16).join('\n').trimEnd();
  console.log(evidence.config);
  await keys('esc');
} catch (error) {
  console.error('Last visible row kinds:', last.split('\n').slice(-12).map(l =>
    l.trim().match(/select model|esc to exit|enter to confirm|required|trust this folder|settings|bypass permissions|effort|login|sign in|cannot|error|session|❯/i)?.[0] ?? '-').join(','));
  throw error;
} finally {
  try {
    if (workspaceId) {
      await pipe.call('workspace.close', { workspace_id: workspaceId });
      await wait(async () => !(await snapshot()).workspaces.some(w => w.workspace_id === workspaceId), 'probe workspace cleanup');
      evidence.workspaceClosed = true;
    }
  } finally {
    await panel?.stop();
    const after = await fs.readFile(settings).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
    evidence.settingsChanged = !after?.equals(before);
    if (evidence.settingsChanged) await fs.copyFile(backup, settings);
    assert.ok((await fs.readFile(settings)).equals(before), 'settings restored byte-for-byte');
    if (evidence.model) await fs.writeFile(path.join(root, 'probe/evidence',
      `claude-keyboard-${process.argv.includes('--extended') ? 'live' : 'capture'}.json`), JSON.stringify(evidence, null, 2) + '\n');
    console.log(JSON.stringify({ workspaceClosed: evidence.workspaceClosed, settingsChanged: evidence.settingsChanged }));
  }
}
