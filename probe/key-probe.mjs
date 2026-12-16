// Verify which key names Herdr accepts, using a throwaway workspace and the
// panel HTTP API (never a real agent pane). Closes the workspace afterwards.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { HerdrPipe } from '../src/herdr-pipe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const token = fs.readFileSync(path.join(ROOT, 'runtime', 'token.txt'), 'utf8').trim();
const base = 'http://127.0.0.1:8787';
const pipe = new HerdrPipe({
  pipePath: loadConfig().herdrPipe,
  timeoutMs: 8000,
  extraMethods: ['workspace.create', 'workspace.close'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEYS = [
  'enter',
  'esc',
  'ctrl+c',
  'backspace',
  'tab',
  'shift+tab',
  'up',
  'down',
  'left',
  'right',
  'ctrl+enter',
  'shift+enter',
  'ctrl+shift+enter',
  'ctrl+j',
  'ctrl+o',
  'ctrl+t',
  'ctrl+l',
  'ctrl+p',
  'ctrl+x',
  'ctrl+d',
  'ctrl+u',
  'alt+enter',
  'delete',
  'home',
  'end',
  'pageup',
  'pagedown',
  'f1',
];

const login = await fetch(`${base}/api/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token }),
});
const cookie = (login.headers.getSetCookie?.() ?? []).join('; ').split(';')[0];
const api = (route, options = {}) =>
  fetch(`${base}${route}`, { ...options, headers: { ...(options.headers ?? {}), cookie } });

let workspaceId = null;
try {
  const created = await pipe.call('workspace.create', { label: 'phone-panel-key-probe', cwd: ROOT, focus: false });
  workspaceId = created.workspace?.workspace_id ?? created.workspace_id;
  await sleep(2500);

  let card = null;
  for (let i = 0; i < 20 && !card; i += 1) {
    const session = await (await api('/api/session')).json();
    card = session.view.agents.find((entry) => entry.workspaceId === workspaceId) ?? null;
    if (!card) await sleep(500);
  }
  if (!card) throw new Error('throwaway pane never appeared');
  console.log(`probe pane ${card.paneId} (${workspaceId})`);

  const results = [];
  for (const key of KEYS) {
    const res = await api(`/api/panes/${encodeURIComponent(card.paneId)}/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: [key], terminalId: card.terminalId }),
    });
    const body = await res.json().catch(() => ({}));
    results.push(`${key}=${res.status}${res.ok ? '' : `(${body.error})`}`);
    await sleep(60);
  }
  console.log('panel whitelist: ', results.join(' '));

  // Now ask Herdr itself which key names it accepts (raw pipe, same pane).
  const herdr = [];
  for (const key of [...KEYS, 'f12', 'ctrl+shift+tab', 'ctrl+alt+a', 'space']) {
    try {
      await pipe.call('pane.send_keys', { pane_id: card.paneId, keys: [key] });
      herdr.push(key);
    } catch (err) {
      herdr.push(`${key}!${err.code === 'invalid_key' ? 'invalid' : err.code}`);
    }
    await sleep(40);
  }
  const accepted = herdr.filter((entry) => !entry.includes('!'));
  const rejected = herdr.filter((entry) => entry.includes('!'));
  console.log('herdr accepts:', accepted.join(' '));
  console.log('herdr rejects: ', rejected.join(' '));
} finally {
  if (workspaceId) {
    try {
      await pipe.call('workspace.close', { workspace_id: workspaceId });
      console.log('closed', workspaceId);
    } catch (err) {
      console.log('close failed:', err.message);
    }
  }
}
