import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestPanel, waitFor } from './helpers.mjs';

for (const agent of ['codex', 'claude', 'omp']) {
test(`${agent} wake API and legacy Enter share one identity-checked native plain Enter`, async t => {
  const f = await startTestPanel({ label: 'wake-api' }); t.after(() => f.stop());
  f.mock.snapshot.panes[0].agent = `parked-${agent}`;
  f.mock.snapshot.agents[0].agent = `parked-${agent}`;
  const { cookie } = await f.login();
  const send = (route, body) => f.get(route, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await send('/api/panes/w1:p1/wake', { terminalId: 'replaced' })).status, 409);
  assert.equal(f.nativeSubmissions.length, 0);
  const replies = await Promise.all([
    send('/api/panes/w1:p1/wake', { terminalId: 'term_a' }),
    send('/api/panes/w1:p1/keys', { terminalId: 'term_a', keys: ['enter'] }),
  ]);
  assert.ok(replies.every(r => r.status === 202));
  assert.deepEqual(f.nativeSubmissions, [{ paneId: 'w1:p1', terminalId: 'term_a', key: 'enter' }]);
  assert.equal(f.mock.requests.filter(r => r.method === 'pane.send_keys').length, 0);
  f.mock.snapshot.panes[0].agent = agent; f.mock.snapshot.agents[0].agent = agent;
  const result = await (await f.get('/api/panes/w1:p1/wake?terminalId=term_a', { headers: { cookie } })).json();
  assert.equal(result.phase, 'ready');
  assert.equal((await f.get('/api/panes/w1:p1/wake', { headers: { cookie } })).status, 400);
});
}
test('healthz is a health alias and an explicitly stopped watcher is not subscribed', async t => {
  const f = await startTestPanel({ label: 'health-watcher' }); t.after(() => f.stop());
  f.panel.watcher.start();
  await waitFor(() => f.panel.watcher.status.subscribed, 2000, 'mock subscription');
  f.panel.watcher.stop();
  const health = await (await f.get('/healthz')).json();
  assert.equal(health.herdr.ping, true);
  assert.equal(health.herdr.subscribed, false);
});

test('creation HTTP returns before startup; progress/list routes require login', async t => {
  let finish;
  const calls = [];
  const f = await startTestPanel({ label: 'create-api', sessionRunner: async args => {
    calls.push(args);
    if (args[0] === 'agent' && args[1] === 'start') return new Promise(resolve => { finish = () => resolve('{}'); });
    if (args[0] === 'agent') return '{}';
    if (args[0] === 'pane') return args[1] === 'get'
      ? '{"pane":{"terminal_id":"test-created"}}' : '{"process_info":{"shell_pid":123}}';
    return '{"root_pane":{"pane_id":"w3:p1","terminal_id":"test-created"}}';
  } });
  t.after(async () => { finish?.(); await f.stop(); });
  const { cookie } = await f.login(), headers = { cookie, 'Content-Type': 'application/json' };
  const created = await f.get('/api/sessions', { method: 'POST', headers,
    body: JSON.stringify({ operationId: 'http-create-test', cwd: f.stateDir }) });
  assert.equal(created.status, 202);
  const result = await created.json();
  assert.equal(result.paneId, 'w3:p1');
  assert.equal((await f.get('/api/sessions/http-create-test')).status, 401);
  const pending = await (await f.get('/api/sessions/http-create-test', { headers })).json();
  assert.equal(pending.phase, 'starting-agent');
  assert.equal((await (await f.get('/api/sessions', { headers })).json()).active.length, 1);
  finish();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await (await f.get('/api/sessions/http-create-test', { headers })).json()).phase, 'ready');
  assert.equal(calls.filter(c => c[0] === 'agent' && c[1] === 'start').length, 1);
  assert.deepEqual(calls.filter(c => c[1] === 'rename'), [['agent', 'rename', 'w3:p1', '--clear']]);
});
