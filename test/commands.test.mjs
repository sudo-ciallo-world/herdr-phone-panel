import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestPanel } from './helpers.mjs';
import { createCodexCommands } from '../src/codex-command.mjs';
import { customViewport } from './fixtures/custom-codex-viewport.mjs';

const empty = '› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  probe · Context 100% left · 0.160.0 · test';
const draft = command => `› ${command}  completion hint\n\n› ${command}\n\n tab to queue message 100% context left`;
// Slash commands submit with Herdr Enter, or with the native console Enter on
// Windows (Codex 0.172 ignores Herdr Enter there). Count either transport.
const slashEnters = p => p.mock.callsTo('pane.send_keys').filter(r => r.params.keys.length === 1 && r.params.keys[0] === 'enter').length
  + p.nativeSubmissions.filter(n => n.key === 'enter').length;
const nonEnterKeys = p => p.mock.callsTo('pane.send_keys').map(r => r.params.keys).filter(k => !(k.length === 1 && k[0] === 'enter'));
const menu = 'Select Model and Effort\n› 1. TEST-A\n  2. TEST-B\nenter select · esc back';

async function fixture(t, screen = empty, { transition = true, working = false, rejectPlan = false, history = '', customComposer = false } = {}) {
  const p = await startTestPanel({ label: 'commands' });
  const s = structuredClone(p.mock.snapshot);
  s.panes[0].agent_status = working ? 'working' : 'idle';
  s.agents[0].agent_status = working ? 'working' : 'idle';
  p.mock.setSnapshot(s);
  const activity = working ? 'Working (48s • esc to interrupt)\n\n' : '';
  p.mock.setPaneText(history + activity + screen);
  t.after(() => p.stop());
  const { cookie } = await p.login();
  let seen = 0;
  let nativeSeen = 0;
  let command;
  const onEnter = () => p.mock.setPaneText(command === '/model' ? menu : rejectPlan
    ? `■ '/plan' is disabled while a task is in progress.\n\n${activity}${empty}`
    : `${activity}${empty} · Plan mode`);
  const timer = setInterval(() => {
    // Windows submits slash commands with the native console Enter.
    for (const n of p.nativeSubmissions.slice(nativeSeen)) if (transition && n.key === 'enter') onEnter();
    nativeSeen = p.nativeSubmissions.length;
    for (const r of p.mock.requests.slice(seen)) {
      if (r.method === 'pane.send_text') {
        command = r.params.text;
        p.mock.setPaneText(customComposer ? customViewport(command) : history + activity + draft(command));
      }
      if (transition && r.method === 'pane.send_keys' && r.params.keys.includes('enter')) onEnter();
      if (transition && r.method === 'pane.send_keys' && r.params.keys.includes('ctrl+c')) {
        p.mock.setPaneText(empty);
      }
    }
    seen = p.mock.requests.length;
  }, 20);
  t.after(() => clearInterval(timer));
  const post = (suffix, body) => fetch(`${p.base}/api/panes/w1:p1/${suffix}`, {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ terminalId: 'term_a', ...body }),
  });
  return { ...p, post, cookie };
}

test('command route refuses dirty/unknown input without a single write', async t => {
  const p = await fixture(t, '› model\n /mode\n /model\n\n Context 67% left');
  const r = await p.post('commands', { command: '/model', operationId: 'dirty-test' });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).reason, 'terminal_draft');
  assert.equal(p.mock.callsTo('pane.send_text').length, 0);
  assert.equal(p.mock.callsTo('pane.send_keys').length, 0);
});
test('queue waits for paste then sends only the native queue key during a turn', async t => {
  const p = await fixture(t, empty, { working: true, transition: false });
  const result = await p.post('queue', { text: 'NEXT TURN TEST' });
  assert.equal(result.status, 200);
  assert.deepEqual(p.mock.callsTo('pane.send_text').map(r => r.params.text), ['NEXT TURN TEST']);
  assert.deepEqual(p.mock.callsTo('pane.send_keys').map(r => r.params.keys), [['tab']]);
});
test('long queued text is split losslessly before one queue key', async t => {
  const p = await fixture(t, empty, { working: true, transition: false });
  const text = 'TEST 中文🙂\n'.repeat(60000);
  const result = await p.post('queue', { text });
  assert.equal(result.status, 200);
  const chunks = p.mock.callsTo('pane.send_text').map(r => r.params.text);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => Buffer.byteLength(chunk) <= 512 * 1024));
  assert.equal(chunks.map(chunk => Buffer.from(chunk).toString('utf8')).join(''), text);
  assert.deepEqual(p.mock.callsTo('pane.send_keys').map(r => r.params.keys), [['tab']]);
  const writes = p.mock.requests.filter(r => r.method === 'pane.send_text' || r.method === 'pane.send_keys');
  assert.equal(writes.at(-1).method, 'pane.send_keys');
});
test('queue rejects commands, dirty composers and stale identities without writing', async t => {
  const p = await fixture(t, draft('UNSENT DESKTOP TEXT'), { transition: false });
  assert.equal((await p.post('queue', { text: '/new' })).status, 400);
  assert.equal((await p.post('queue', { text: 'NEXT' })).status, 409);
  assert.equal((await p.post('queue', { text: 'NEXT', terminalId: 'replaced' })).status, 409);
  assert.equal(p.mock.callsTo('pane.send_text').length, 0);
  assert.equal(p.mock.callsTo('pane.send_keys').length, 0);
});
test('draft replacement needs explicit matching preview; saves no text in command journal', async t => {
  const p = await fixture(t, '› TEST ORIGINAL\n  second line\n\n Context 67% left');
  const preview = await (await p.post('commands/draft', {})).json();
  assert.match(preview.text, /TEST ORIGINAL/);
  assert.match(preview.hash, /^[a-f0-9]{64}$/);
  const stale = await p.post('commands', { command: '/plan', operationId: 'stale-draft', replaceDraftHash: 'f'.repeat(64) });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).reason, 'draft_changed');
  assert.equal(p.mock.callsTo('pane.send_keys').length, 0);
  const result = await (await p.post('commands', {
    command: '/plan', operationId: 'replace-plan', replaceDraftHash: preview.hash,
  })).json();
  assert.equal(result.outcome, 'plan-active');
  assert.deepEqual(nonEnterKeys(p), [['ctrl+c']]);
  assert.equal(slashEnters(p), 1);
  assert.equal(p.mock.callsTo('pane.send_text').length, 1);
  assert.equal(result.draftClearAttempted, true);
  const fs = await import('node:fs');
  assert.doesNotMatch(fs.readFileSync(`${p.config.stateDir}/command-operations.json`, 'utf8'), /TEST ORIGINAL|second line/);
});
test('draft clear not confirmed locks writes and never retries Ctrl+C or appends /plan', async t => {
  const p = await fixture(t, '› TEST STUCK\n\n Context 67% left', { transition: false });
  const preview = await (await p.post('commands/draft', {})).json();
  const body = { command: '/plan', operationId: 'stuck-draft', replaceDraftHash: preview.hash };
  const result = await (await p.post('commands', body)).json();
  assert.equal(result.phase, 'unknown');
  assert.equal(result.reason, 'draft_clear_not_confirmed');
  await p.post('commands', body);
  assert.equal(p.mock.callsTo('pane.send_text').length, 0);
  assert.equal(p.mock.callsTo('pane.send_keys').length, 1);
  assert.equal((await p.post('keys', { keys: ['ctrl+c'] })).status, 423);
});
test('command is settled and confirmed; duplicate operation never appends text again', async t => {
  const p = await fixture(t);
  const body = { command: '/model', operationId: 'model-test' };
  const [a, b] = await Promise.all([p.post('commands', body), p.post('commands', body)]);
  assert.equal(a.status, 200);
  assert.equal((await a.json()).outcome, 'model-menu');
  assert.equal((await b.json()).outcome, 'model-menu');
  assert.equal(p.mock.callsTo('pane.send_text').length, 1);
  assert.equal(slashEnters(p), 1);
  assert.equal(p.nativeSubmissions.filter(n => !n.key).length, 0, 'slash command does not use ordinary prompt submit');
});
test('/plan confirms actual plan footer, not a nonexistent popup', async t => {
  const p = await fixture(t);
  const r = await p.post('commands', { command: '/plan', operationId: 'plan-test' });
  assert.equal(r.status, 200);
  const result = await r.json();
  assert.equal(result.outcome, 'plan-active', JSON.stringify(result));
  assert.equal(p.mock.callsTo('pane.send_text')[0].params.text, '/plan');
});

for (const command of ['/new', '/resume', '/compact', '/status', '/help']) {
  test(`${command} uses Enter instead of Windows prompt submit`, async t => {
    const p = await fixture(t);
    assert.equal((await p.post('text', { text: command })).status, 200);
    assert.equal((await p.post('keys', { keys: ['ctrl+shift+enter'] })).status, 200);
    assert.equal(slashEnters(p), 1);
    assert.equal(p.nativeSubmissions.filter(n => !n.key).length, 0);
  });
}
test('already staged /new is submitted without appending a duplicate or clearing another draft', async t => {
  const p = await fixture(t, draft('/new'));
  assert.equal((await p.post('text', { text: '/new' })).status, 200);
  assert.equal(p.mock.callsTo('pane.send_text').length, 0);
  assert.equal((await p.post('text', { text: '/help' })).status, 409);
  assert.equal((await p.post('keys', { keys: ['enter'] })).status, 200);
  assert.equal(p.mock.callsTo('pane.send_text').length, 0);
});
test('/model settles with the real custom footer lacking a Context field', async t => {
  const p = await fixture(t, customViewport(), { customComposer: true });
  const response = await p.post('commands', { command: '/model', operationId: 'custom-footer-model' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).outcome, 'model-menu');
  assert.equal(p.mock.callsTo('pane.send_text').length, 1);
  assert.equal(slashEnters(p), 1);
  assert.equal(p.nativeSubmissions.filter(n => !n.key).length, 0);
});

for (const command of ['/model', '/plan']) test(`${command} is forwarded during an active turn when the CLI accepts it`, async t => {
  const p = await fixture(t, '› \x1b[2mAsk Codex to do anything\x1b[0m', { working: true });
  const r = await p.post('commands', { command, operationId: `running-${command.slice(1)}` });
  assert.equal(r.status, 200);
  const result = await r.json();
  assert.equal(result.outcome, command === '/model' ? 'model-menu' : 'plan-active', JSON.stringify(result));
  assert.equal(p.mock.callsTo('pane.send_text').length, 1);
  assert.equal(slashEnters(p), 1);
  assert.equal(p.nativeSubmissions.filter(n => !n.key).length, 0);
});

test('explicit CLI running rejection unlocks controls without retry or interrupt', async t => {
  const p = await fixture(t, empty, { working: true, rejectPlan: true });
  const body = { command: '/plan', operationId: 'cli-disabled-plan' };
  const response = await p.post('commands', body);
  assert.equal(response.status, 409);
  const result = await response.json();
  assert.equal(result.reason, 'cli_command_disabled_running');
  assert.equal(result.phase, 'rejected');
  assert.equal(result.submitAttempted, true);
  await p.post('commands', body);
  assert.equal(p.mock.callsTo('pane.send_text').length, 1);
  assert.equal(slashEnters(p), 1);
  assert.equal((await p.post('keys', { keys: ['down'] })).status, 200, 'controls are not locked');
});

test('an old CLI rejection does not settle or unlock a new ambiguous command', async t => {
  const p = await fixture(t, empty, { working: true, rejectPlan: true,
    history: "■ '/plan' is disabled while a task is in progress.\n\n" });
  const response = await p.post('commands', { command: '/plan', operationId: 'old-cli-rejection' });
  const result = await response.json();
  assert.equal(result.phase, 'unknown');
  assert.equal(result.reason, 'confirmation_timeout');
  assert.equal((await p.post('keys', { keys: ['down'] })).status, 423);
});

test('running draft cannot be cleared with Ctrl+C by the command path', async t => {
  const p = await fixture(t, '› TEST draft\n\nContext 80% left', { working: true });
  const r = await p.post('commands', { command: '/model', operationId: 'running-draft', replaceDraftHash: 'a'.repeat(64) });
  assert.equal(r.status, 409);
  assert.equal(p.mock.callsTo('pane.send_text').length, 0);
  assert.equal(p.mock.callsTo('pane.send_keys').length, 0);
});
test('legacy writes and second commands cannot interleave with command settlement', async t => {
  const p = await fixture(t);
  const pending = p.post('commands', { command: '/model', operationId: 'lock-test' });
  await new Promise(r => setTimeout(r, 150));
  assert.equal((await p.post('text', { text: 'interleaved' })).status, 423);
  assert.equal((await p.post('keys', { keys: ['enter'] })).status, 423);
  assert.equal((await p.post('commands', { command: '/plan', operationId: 'second-test' })).status, 423);
  assert.equal((await pending).status, 200);
});
test('no confirmation produces unknown, survives reload via read metadata, and never retries', async t => {
  const p = await fixture(t, empty, { transition: false });
  const body = { command: '/model', operationId: 'no-confirmation' };
  const r = await p.post('commands', body);
  const result = await r.json();
  assert.equal(result.phase, 'unknown');
  assert.equal(result.submitAttempted, true);
  assert.equal((await p.post('text', { text: '/model' })).status, 423);
  const read = await (await fetch(`${p.base}/api/panes/w1:p1/read?source=visible`, { headers: { cookie: p.cookie } })).json();
  assert.equal(read.commandState.operationId, body.operationId);
  assert.equal(read.commandState.phase, 'unknown');
  await p.post('commands', body);
  assert.equal(p.mock.callsTo('pane.send_text').length, 1);
  assert.equal(slashEnters(p), 1);
  const restarted = createCodexCommands({ pipe: p.panel.pipe, stateDir: p.config.stateDir,
    verifyIdentity: async () => ({ harness: 'codex', status: 'idle' }) });
  assert.equal(restarted.state('term_a').phase, 'unknown', 'unfinished operation survives service restart');
  assert.equal((await restarted.start({ paneId: 'w1:p1', terminalId: 'term_a', ...body })).phase, 'unknown');
  await assert.rejects(restarted.withWrite('term_a', () => {}), err => err.status === 423);
  assert.equal(slashEnters(p), 1, 'restart never replays a submission');
  const recovered = await p.post('commands/recover', { operationId: body.operationId });
  assert.equal((await recovered.json()).phase, 'acknowledged');
  assert.equal((await p.post('keys', { keys: ['backspace'] })).status, 200, 'only explicit recovery enables manual editing');
  assert.equal(p.mock.callsTo('pane.send_text').length, 1);
});
test('arbitrary commands, parameters, stale identity and unauthenticated requests are rejected', async t => {
  const p = await fixture(t);
  for (const command of ['/mode', '/model extra', '/plan\nanything', '/exit']) {
    assert.equal((await p.post('commands', { command, operationId: 'rejected-' + command.length })).status, 400);
  }
  assert.equal((await p.post('commands', { command: '/model', operationId: 'stale-test', terminalId: 'old' })).status, 409);
  assert.equal((await fetch(`${p.base}/api/panes/w1:p1/commands`, { method: 'POST' })).status, 401);
  assert.equal(p.mock.callsTo('pane.send_text').length, 0);
});

test('pane replacement during paste settlement never submits into the replacement', async t => {
  const p = await fixture(t);
  const task = p.post('commands', { command: '/model', operationId: 'replacement-test' });
  await new Promise(r => setTimeout(r, 200));
  const s = structuredClone(p.mock.snapshot);
  s.panes[0].terminal_id = 'new_terminal';
  s.agents[0].terminal_id = 'new_terminal';
  p.mock.setSnapshot(s);
  const result = await (await task).json();
  assert.equal(result.phase, 'unknown');
  assert.equal(result.reason, 'pane_replaced');
  assert.equal(p.mock.callsTo('pane.send_text').length, 1);
  assert.equal(p.mock.callsTo('pane.send_keys').length, 0);
});

test('ordinary Codex submit waits for recently pasted text while retaining native transport', {
  skip: process.platform !== 'win32',
}, async t => {
  const p = await fixture(t);
  assert.equal((await p.post('text', { text: 'TEST NORMAL PROMPT' })).status, 200);
  const submission = p.post('keys', { keys: ['ctrl+shift+enter'] });
  await new Promise(r => setTimeout(r, 150));
  assert.equal(p.nativeSubmissions.length, 0, 'paste is not assumed settled at pipe acknowledgement');
  const result = await (await submission).json();
  assert.equal(result.transport, 'windows-console');
  assert.equal(p.nativeSubmissions.length, 1);
  assert.equal(p.mock.callsTo('pane.send_text').length, 1);
  assert.equal(p.mock.callsTo('pane.send_keys').length, 0, 'never falls back to bare Enter');
});
