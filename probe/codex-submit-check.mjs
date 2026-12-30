// Exercise only /model in a throwaway Codex TUI; never send a model prompt.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { RAW_PIPE, focusState, sleep, waitForAsync } from '../test/live-helpers.mjs';

const pipe = RAW_PIPE();
const before = await focusState(pipe);
const base = 'http://127.0.0.1:8787';
const token = fs.readFileSync('runtime/token.txt', 'utf8').trim();
const login = await fetch(`${base}/api/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token }),
});
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie()[0].split(';')[0];
const api = (route, options = {}) => fetch(`${base}${route}`, {
  ...options, headers: { cookie, 'Content-Type': 'application/json', ...options.headers },
});
let workspaceId;
try {
  const created = await pipe.call('workspace.create', {
    label: 'phone-codex-submit-check', cwd: 'X:\\projects\\debug+dev', focus: false,
  });
  workspaceId = (created.workspace ?? created).workspace_id;
  const pane = await waitForAsync(async () => {
    const result = await pipe.call('session.snapshot', {});
    return (result.snapshot ?? result).panes.find(p => p.workspace_id === workspaceId);
  }, 15000, 'test pane');
  const paneId = pane.pane_id;
  const read = async () => {
    const result = await pipe.call('pane.read', { pane_id: paneId, source: 'visible', lines: 100 });
    return result.read?.text ?? result.text ?? '';
  };
  await sleep(2500);
  const executable = 'C:\\Users\\user\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe';
  await pipe.call('pane.send_text', {
    pane_id: paneId,
    text: `& '${executable}' --no-alt-screen -c check_for_update=false -c history.persistence=none`,
  });
  await pipe.call('pane.send_keys', { pane_id: paneId, keys: ['enter'] });
  const startup = await waitForAsync(async () => {
    const text = await read();
    return text.includes('Hooks need review') || /Ask Codex to do anything[\s\S]*Context/.test(text) ? text : null;
  }, 20000, 'Codex startup complete or hook-review prompt');
  console.log('startup screen', startup.slice(-2000));
  if (startup.includes('Hooks need review') && startup.includes('esc skip')) {
    await pipe.call('pane.send_keys', { pane_id: paneId, keys: ['down', 'down', 'enter'] });
    console.log('skipped test-session hooks without granting trust');
  }
  await waitForAsync(async () => /Context.*0\.\d+\.\d+.*[0-9a-f]{8}-/.test(await read()),
    15000, 'Codex composer after skipping test hooks');
  const card = await waitForAsync(async () => {
    const session = await (await api('/api/session')).json();
    return session.view.agents.find(c => c.paneId === paneId);
  }, 10000, 'test pane identity');
  await sleep(2000);
  const initial = await read();
  console.log('test pane', paneId, 'initial screen', initial.slice(-2000));
  if (/trust.*(folder|directory)|Do you trust/i.test(initial)) {
    throw new Error('test TUI stopped at trust prompt; no acceptance claimed');
  }
  const post = async (suffix, body) => {
    const response = await api(`/api/panes/${encodeURIComponent(paneId)}/${suffix}`, {
      method: 'POST', body: JSON.stringify({ ...body, terminalId: card.terminalId }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  await post('text', { text: '/model' });
  await sleep(800);
  await post('keys', { keys: ['enter'] });
  await sleep(1000);
  console.log('after submit screen', (await read()).slice(-2500));
  const menu = await waitForAsync(async () => {
    const text = await read();
    return /Select (a )?model|Choose (a )?model|选择模型|Select Model/i.test(text) ? text : null;
  }, 10000, 'actual Codex model menu opened by phone submit');
  console.log('PASS actual Codex /model menu opened via phone submit', menu.slice(-2000));
  await post('keys', { keys: ['esc'] });
} finally {
  if (workspaceId) await pipe.call('workspace.close', { workspace_id: workspaceId });
  const after = await focusState(pipe);
  // Other user tasks can legitimately open tabs or change focus during a probe.
  const beforeLayouts = JSON.parse(before.layout);
  const afterLayouts = JSON.parse(after.layout);
  for (const layout of beforeLayouts) {
    const current = afterLayouts.find(entry => entry.tab_id === layout.tab_id);
    assert.ok(current, `existing tab ${layout.tab_id} retained`);
  }
  const snapshot = await pipe.call('session.snapshot', {});
  assert.ok(!(snapshot.snapshot ?? snapshot).workspaces.some(w => w.workspace_id === workspaceId),
    'only the throwaway test workspace was closed');
  console.log('focus before/after', before.pane, after.pane, '(no focus API used)');
}
