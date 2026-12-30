// Diagnostic only. Owned, unfocused workspace; all model traffic goes to localhost.
import fs from 'node:fs';
import http from 'node:http';
import assert from 'node:assert/strict';
import { RAW_PIPE, sleep, waitForAsync } from '../test/live-helpers.mjs';
import { codexContext } from '../public/terminal-context.js';

const requests = [];
const provider = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    if (req.url.endsWith('/responses')) requests.push(body);
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'LOCAL PHONE COMMAND TEST ONLY', type: 'invalid_request_error' } }));
  });
});
await new Promise(r => provider.listen(0, '127.0.0.1', r));
const endpoint = `http://127.0.0.1:${provider.address().port}/v1`;
const pipe = RAW_PIPE();
const base = 'http://127.0.0.1:8787';
const login = await fetch(`${base}/api/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: fs.readFileSync('runtime/token.txt', 'utf8').trim() }),
});
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie()[0].split(';')[0];
let workspaceId;
try {
  const created = await pipe.call('workspace.create', {
    label: 'phone-command-observe', cwd: 'X:\\projects\\debug+dev', focus: false,
  });
  workspaceId = (created.workspace ?? created).workspace_id;
  const pane = await waitForAsync(async () => {
    const s = await pipe.call('session.snapshot', {});
    return (s.snapshot ?? s).panes.find(p => p.workspace_id === workspaceId);
  }, 15000, 'owned probe pane');
  const paneId = pane.pane_id;
  const read = async (ansi = false) => {
    const r = await pipe.call('pane.read', {
      pane_id: paneId, source: 'visible', lines: 100, format: ansi ? 'ansi' : 'text', strip_ansi: !ansi,
    });
    return (r.read ?? r).text;
  };
  const post = async (suffix, body) => {
    const r = await fetch(`${base}/api/panes/${encodeURIComponent(paneId)}/${suffix}`, {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, terminalId: pane.terminal_id }),
    });
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  const command = async (value, operationId, options = {}) => {
    const r = await fetch(`${base}/api/panes/${encodeURIComponent(paneId)}/commands`, {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ terminalId: pane.terminal_id, operationId, command: value, ...options }),
    });
    return { status: r.status, body: await r.json() };
  };
  await sleep(2000);
  const exe = process.env.PHONE_TEST_CODEX_EXE ?? 'C:\\Users\\user\\AppData\\Local\\CodexCLI\\versions\\0.160.0\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe';
  const args = `--no-alt-screen --model phone-probe -c model_provider=phone_probe -c model_providers.phone_probe.name=PhoneProbe -c model_providers.phone_probe.base_url=${endpoint} -c model_providers.phone_probe.wire_api=responses -c model_providers.phone_probe.request_max_retries=0 -c model_providers.phone_probe.requires_openai_auth=false -c history.persistence=none -c features.hooks=false -c features.memories=false`;
  await pipe.call('pane.send_text', { pane_id: paneId, text: `& '${exe}' ${args}` });
  await pipe.call('pane.send_keys', { pane_id: paneId, keys: ['enter'] });
  let start;
  try {
    start = await waitForAsync(async () => {
      const t = await read();
      return t.includes('Hooks need review') || codexContext(await read(true)).state === 'empty' ? t : null;
    }, 25000, 'startup');
  } catch (err) {
    console.error('OWNED PROBE startup viewport:', (await read()).slice(-2500));
    throw err;
  }
  if (start.includes('Hooks need review')) {
    await pipe.call('pane.send_keys', { pane_id: paneId, keys: ['down', 'down', 'enter'] });
  }
  await waitForAsync(async () => codexContext(await read(true)).state === 'empty', 20000, 'initialized');
  await waitForAsync(async () => {
    const s = await (await fetch(`${base}/api/session`, { headers: { cookie } })).json();
    return s.view.agents.find(c => c.paneId === paneId && c.harness === 'codex');
  }, 10000, 'recognized Codex');
  await sleep(1000);
  console.log('OWNED PROBE initialized', codexContext(await read(true)).state);
  const key = process.argv[2] ?? 'server';
  if (key === 'server-draft') {
    await post('text', { text: 'TEST ORIGINAL multiline draft\nsecond line' });
    await sleep(900);
    const original = codexContext(await read(true));
    assert.equal(original.state, 'dirty');
    const preview = await post('commands/draft', {});
    assert.equal(preview.text, original.draft);
    assert.equal(codexContext(await read(true)).draft, original.draft, 'preview cannot modify draft');
    const stale = await command('/plan', `probe_stale_${Date.now()}`, { replaceDraftHash: 'f'.repeat(64) });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.reason, 'draft_changed');
    assert.equal(codexContext(await read(true)).draft, original.draft, 'stale confirmation cannot erase newer input');
    const operationId = `probe_preserved_${Date.now()}`;
    const plan = await command('/plan', operationId, { replaceDraftHash: preview.hash });
    assert.equal(plan.status, 200);
    assert.equal(plan.body.outcome, 'plan-active');
    assert.equal(plan.body.draftClearAttempted, true);
    assert.equal(codexContext(await read(true)).planActive, true);
    const duplicate = await command('/plan', operationId, { replaceDraftHash: preview.hash });
    assert.equal(duplicate.body.operationId, operationId);
    assert.equal(codexContext(await read(true)).state, 'empty');
    console.log('PASS production preview + stale guard + explicitly confirmed draft clear + actual /plan + idempotency');
  } else if (key === 'draft-clear') {
    await post('text', { text: 'TEST DRAFT preserved\nsecond line /model' });
    await sleep(900);
    const before = codexContext(await read(true));
    assert.equal(before.state, 'dirty');
    await post('keys', { keys: ['ctrl+c'] });
    await waitForAsync(async () => codexContext(await read(true)).state === 'empty', 5000, 'draft cleared without submission');
    assert.equal(requests.length, 0);
    const plan = await command('/plan', `probe_plan_${Date.now()}`);
    assert.equal(plan.status, 200);
    assert.equal(plan.body.outcome, 'plan-active');
    console.log('PASS Ctrl+C clears multiline composer without exiting or model requests; /plan enters actual Plan mode');
  } else if (key === 'server') {
    const model = await command('/model', `probe_model_${Date.now()}`);
    console.log('SERVER /model', model);
    assert.equal(model.status, 200);
    assert.equal(model.body.outcome, 'model-menu');
    assert.match(await read(), /Select Model and Effort/);
    await post('keys', { keys: ['down'] });
    await sleep(400);
    assert.match(await read(), /›\s*2\./, 'actual down highlights second model');
    await post('keys', { keys: ['up'] });
    await sleep(400);
    assert.match(await read(), /›\s*1\./, 'actual up returns to first model');
    await post('keys', { keys: ['esc'] });
    await sleep(500);
    const plan = await command('/plan', `probe_plan_${Date.now()}`);
    console.log('SERVER /plan', plan);
    assert.equal(plan.status, 200);
    assert.equal(plan.body.outcome, 'plan-active');
    assert.match(await read(), /Plan mode/);
    await post('text', { text: 'model\n /mode\n /mode\n /model\n /model' });
    await sleep(700);
    const polluted = await read();
    const rejected = await command('/model', `probe_dirty_${Date.now()}`);
    console.log('SERVER dirty guard', rejected);
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.reason, 'terminal_draft');
    assert.equal(await read(), polluted, 'dirty composer unchanged; no append or clear');
    assert.equal(requests.length, 0);
    console.log('PASS current Codex production command endpoint /model, up/down, /plan and dirty guard');
  } else for (const value of ['/model', '/plan']) {
    await post('text', { text: value });
    console.log('AFTER PASTE immediate', (await read()).slice(-1700));
    await sleep(500);
    console.log('AFTER PASTE settled', (await read()).slice(-1700));
    await post('keys', { keys: [key] });
    await sleep(1200);
    console.log(`AFTER ${value} ${key}`, (await read()).slice(-2300));
    if (value === '/model') {
      await post('keys', { keys: ['esc'] });
      await sleep(500);
    }
  }
  console.log('LOCAL MODEL REQUESTS', requests.length);
  assert.equal(requests.length, 0, 'commands must not submit a model prompt');
} finally {
  if (workspaceId) await pipe.call('workspace.close', { workspace_id: workspaceId });
  await new Promise(r => provider.close(r));
}
