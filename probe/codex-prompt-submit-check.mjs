// Local-only provider: proves actual prompt submission without model spending.
import http from 'node:http';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { RAW_PIPE, focusState, sleep, waitForAsync } from '../test/live-helpers.mjs';
import { codexContext } from '../public/terminal-context.js';

const requests = [];
const provider = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    if (req.method === 'POST' && req.url.endsWith('/responses')) requests.push(body);
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'PHONE-SUBMIT-TEST endpoint; intentionally no model execution', type: 'invalid_request_error' } }));
  });
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${provider.address().port}/v1`;
const pipe = RAW_PIPE();
const before = await focusState(pipe);
const base = 'http://127.0.0.1:8787';
const login = await fetch(`${base}/api/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: fs.readFileSync('runtime/token.txt', 'utf8').trim() }),
});
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie()[0].split(';')[0];
const api = (route, options = {}) => fetch(`${base}${route}`, {
  ...options, headers: { cookie, 'Content-Type': 'application/json' },
});
let workspaceId;
try {
  const created = await pipe.call('workspace.create', { label: 'phone-prompt-submit-test', cwd: 'X:\\projects\\debug+dev', focus: false });
  workspaceId = (created.workspace ?? created).workspace_id;
  const pane = await waitForAsync(async () => {
    const s = await pipe.call('session.snapshot', {});
    return (s.snapshot ?? s).panes.find(p => p.workspace_id === workspaceId);
  }, 15000, 'test pane');
  const paneId = pane.pane_id;
  const read = async () => {
    const r = await pipe.call('pane.read', { pane_id: paneId, source: 'visible', lines: 1000, format: 'ansi', strip_ansi: false });
    return r.read?.text ?? r.text ?? '';
  };
  await sleep(2000);
  const executable = process.env.PHONE_TEST_CODEX_EXE ?? 'C:\\Users\\user\\AppData\\Local\\CodexCLI\\versions\\0.160.0\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe';
  const localConfig = `-c model_providers.phone_probe.name=PhoneProbe -c model_providers.phone_probe.base_url=${endpoint} -c model_providers.phone_probe.wire_api=responses -c model_providers.phone_probe.request_max_retries=0 -c model_providers.phone_probe.requires_openai_auth=false`;
  await pipe.call('pane.send_text', { pane_id: paneId,
    text: `& '${executable}' --no-alt-screen --model phone-probe -c model_provider=phone_probe ${localConfig} -c history.persistence=none -c features.hooks=false -c features.memories=false`,
  });
  await pipe.call('pane.send_keys', { pane_id: paneId, keys: ['enter'] });
  await sleep(3000);
  const start = await waitForAsync(async () => {
    const text = await read();
    return text.includes('Hooks need review') || codexContext(text).state === 'empty' ? text : null;
  }, 20000, 'test Codex startup');
  if (start.includes('Hooks need review')) {
    await pipe.call('pane.send_keys', { pane_id: paneId, keys: ['down', 'down', 'enter'] });
  }
  await waitForAsync(async () => codexContext(await read()).state === 'empty', 15000, 'initialized test composer');
  console.log('local-only provider ready; prompt requests before submit', requests.length);
  assert.equal(requests.length, 0);
  await waitForAsync(async () => {
    const s = await (await api('/api/session')).json();
    return s.view.agents.find(c => c.paneId === paneId && c.harness === 'codex');
  }, 10000, 'production panel recognizes test Codex');
  const post = async (suffix, body) => {
    const r = await api(`/api/panes/${encodeURIComponent(paneId)}/${suffix}`, {
      method: 'POST', body: JSON.stringify({ ...body, terminalId: pane.terminal_id }),
    });
    assert.equal(r.status, 200);
    return r.json();
  };
  await post('text', { text: 'PHONE-SUBMIT-TEST-NONCE' });
  const submission = await post('keys', { keys: ['ctrl+shift+enter'] });
  assert.equal(submission.transport, 'windows-console');
  await sleep(1000);
  await waitForAsync(async () => requests.length > 0, 5000, 'prompt reached local test provider');
  assert.equal(requests.length, 1, 'one prompt request');
  assert.ok(requests[0].includes('PHONE-SUBMIT-TEST-NONCE'));
  console.log('PASS actual Codex prompt reached local-only provider exactly once');
} finally {
  if (workspaceId) await pipe.call('workspace.close', { workspace_id: workspaceId });
  await new Promise(resolve => provider.close(resolve));
  const after = await focusState(pipe);
  console.log('focus before/after', before.pane, after.pane, '(no focus API used)');
}
