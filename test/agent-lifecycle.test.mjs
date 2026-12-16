import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentLifecycle } from '../src/agent-lifecycle.mjs';
import { AgentOrder } from '../src/reorder.mjs';
import { RemoteMachines } from '../src/remote-machines.mjs';
import { startTestPanel } from './helpers.mjs';
import { fixtureSnapshot } from './mock-herdr.mjs';
import { sleepSection } from '../public/card-swipe.js';
import { HerdrPipe } from '../src/herdr-pipe.mjs';
import { closeRemotePane } from '../src/remote-close.mjs';

function fixture() {
  const snapshot = fixtureSnapshot();
  snapshot.tabs.splice(0, 0, { tab_id: 'w1:t0', workspace_id: 'w1', label: 'retention' });
  snapshot.panes.push({ pane_id: 'w1:p0', terminal_id: 'term_sep', workspace_id: 'w1',
    tab_id: 'w1:t0', agent: 'maki', tokens: { sidebar_separator: 'workspace-retention' } });
  const writes = [];
  const body = { terminalId: 'term_a', workspaceId: 'w1', tabId: 'w1:t1',
    confirmed: true, confirmTab: true, expectedOrder: ['w1:t0', 'w1:t1', 'w1:t2'] };
  const ordering = { async move(request) {
    assert.deepEqual(request.expectedOrder, snapshot.tabs.filter(tab => tab.workspace_id === 'w1').map(tab => tab.tab_id));
    writes.push({ action: 'move', request });
    const index = snapshot.tabs.findIndex(tab => tab.tab_id === request.id);
    const [tab] = snapshot.tabs.splice(index, 1);
    snapshot.tabs.splice(snapshot.tabs.findIndex(row => row.tab_id === request.beforeId), 0, tab);
  } };
  const close = async (id, terminal) => {
    writes.push({ action: 'close', id, terminal });
    snapshot.panes = snapshot.panes.filter(pane => pane.pane_id !== id);
  };
  const manager = new AgentLifecycle({ read: async () => structuredClone(snapshot), ordering, close });
  return { manager, snapshot, body, writes };
}

test('close targets a single pane, not its split companion or tab', async () => {
  const f = fixture();
  assert.equal((await f.manager.run('w1:p1', 'close', f.body)).phase, 'closed');
  assert.ok(f.snapshot.panes.some(pane => pane.pane_id === 'w1:p2'));
  assert.deepEqual(f.writes, [{ action: 'close', id: 'w1:p1', terminal: 'term_a' }]);
});

test('sleep uses the complete workspace order and moves the tab before its own retention marker', async () => {
  const f = fixture();
  const result = await f.manager.run('w1:p1', 'park', f.body);
  assert.equal(result.phase, 'moved-to-sleep-section');
  assert.equal(result.paneCount, 2);
  assert.equal(f.writes[0].request.beforeId, 'w1:t0');
  assert.equal(f.writes[0].request.scope, 'tabs');
  assert.ok(f.snapshot.panes.some(pane => pane.pane_id === 'w1:p2'));
  assert.equal((await f.manager.run('w1:p1', 'park', { ...f.body,
    expectedOrder: ['w1:t1', 'w1:t0', 'w1:t2'] })).phase, 'already-in-sleep-section');
  assert.equal(f.writes.length, 1, 'no fake re-parking or repeated move for a tab already above the line');
});

test('stale identity, order, missing marker and unconfirmed split never mutate', async () => {
  for (const [action, patch, code] of [
    ['close', { terminalId: 'different' }, 'pane_replaced'],
    ['close', { confirmed: false }, 'close_confirmation_required'],
    ['park', { workspaceId: 'w2' }, 'pane_replaced'],
    ['park', { tabId: 'w1:t2' }, 'pane_replaced'],
    ['park', { expectedOrder: ['w1:t1', 'w1:t0', 'w1:t2'] }, 'order_changed'],
    ['park', { confirmTab: false }, 'shared_tab_confirmation_required'],
    ['park', { workspaceId: undefined }, 'invalid_agent_action'],
  ]) {
    const f = fixture();
    await assert.rejects(f.manager.run('w1:p1', action, { ...f.body, ...patch }), { code });
    assert.deepEqual(f.writes, []);
  }
  const f = fixture();
  f.snapshot.panes.find(p => p.pane_id === 'w1:p0').tokens = {};
  await assert.rejects(f.manager.run('w1:p1', 'park', f.body), { code: 'sleep_section_unavailable' });
  assert.deepEqual(f.writes, []);
});

test('retention panes are protected and other-workspace markers cannot receive the tab', async () => {
  const f = fixture();
  await assert.rejects(f.manager.run('w1:p0', 'close', { ...f.body, terminalId: 'term_sep', tabId: 'w1:t0' }),
    { code: 'protected_separator' });
  f.snapshot.panes.find(p => p.pane_id === 'w1:p0').workspace_id = 'w2';
  await assert.rejects(f.manager.run('w1:p1', 'park', f.body), { code: 'sleep_section_unavailable' });
  assert.deepEqual(f.writes, []);
});

test('close outcomes are verified, never retried; duplicate in-flight actions are rejected', async () => {
  const f = fixture();
  let writes = 0, release;
  f.manager.close = async () => { writes++; await new Promise(resolve => { release = resolve; }); };
  const running = f.manager.run('w1:p1', 'close', f.body);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(f.manager.run('w1:p1', 'close', f.body), { code: 'agent_action_busy' });
  release();
  await assert.rejects(running, { code: 'close_unconfirmed' });
  assert.equal(writes, 1);
});

test('authenticated lifecycle endpoint enforces JSON, identity, method and narrow close capability', async t => {
  const panel = await startTestPanel({ label: 'lifecycle' });
  t.after(() => panel.stop());
  const route = '/api/panes/w1%3Ap1/close';
  assert.equal((await panel.get(route, { method: 'POST' })).status, 401);
  const { cookie } = await panel.login();
  assert.equal((await panel.get(route, { method: 'GET', headers: { cookie } })).status, 405);
  assert.equal((await panel.get(route, { method: 'POST', headers: { cookie } })).status, 415);
  const body = fixture().body;
  const send = payload => panel.get(route, { method: 'POST',
    headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  assert.equal((await send({ ...body, terminalId: 'stale' })).status, 409);
  const response = await send(body);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).phase, 'closed');
  assert.equal(panel.mock.callsTo('pane.close').length, 1);
  assert.ok(panel.mock.snapshot.panes.some(pane => pane.pane_id === 'w1:p2'));
  const generic = new HerdrPipe({ pipePath: panel.mock.pipePath });
  await assert.rejects(generic.call('pane.close', { pane_id: 'w1:p2' }), /not allowed/i);
});

test('local close rechecks live pane.get identity immediately before the mutation', async t => {
  const panel = await startTestPanel({ label: 'identity-close' });
  t.after(() => panel.stop());
  const manager = new AgentLifecycle({ config: panel.config, ordering: new AgentOrder(panel.config),
    read: async () => fixtureSnapshot() });
  panel.mock.snapshot.panes[0].terminal_id = 'replacement';
  await assert.rejects(manager.run('w1:p1', 'close', fixture().body), { code: 'pane_replaced' });
  assert.equal(panel.mock.callsTo('pane.close').length, 0);
});

test('remote lifecycle preserves machine identity, refreshes the remote and never falls back to local', async () => {
  const machine = 'a'.repeat(32), prefix = `r:${machine}:`, f = fixture();
  const mutations = [];
  const remotes = new RemoteMachines({ ids: [machine], colorMap: { colors: {}, defaultColor: '#fff' },
    runner: async args => args[0] === 'machine'
      ? JSON.stringify([{ id: machine, target: 'TEST-remote', session: 'phone-test', enabled: true }])
      : JSON.stringify({ snapshot: f.snapshot }),
    closeRunner: async (target, paneId, terminalId) => {
      mutations.push({ target, paneId, terminalId });
      f.snapshot.panes = f.snapshot.panes.filter(pane => pane.pane_id !== paneId);
    },
    orderRunner: async (target, body, options) => {
      assert.equal(options.session, 'phone-test');
      mutations.push({ target, body });
      return { ok: true, order: body.expectedOrder };
    },
  });
  try {
    const body = { ...f.body, workspaceId: `${prefix}w1`, tabId: `${prefix}w1:t1`,
      terminalId: `${prefix}term_a`, expectedOrder: f.body.expectedOrder.map(id => prefix + id) };
    await assert.rejects(remotes.agentLifecycle(`${prefix}w1:p1`, 'close',
      { ...body, terminalId: `r:${'b'.repeat(32)}:term_a` }), { code: 'invalid_agent_action' });
    await remotes.agentLifecycle(`${prefix}w1:p1`, 'park', body);
    assert.equal(mutations[0].body.beforeId, 'w1:t0');
    const result = await remotes.agentLifecycle(`${prefix}w1:p1`, 'close', body);
    assert.equal(result.phase, 'closed');
    assert.deepEqual(mutations[1], { target: 'TEST-remote', paneId: 'w1:p1', terminalId: 'term_a' });
  } finally { remotes.close(); }
});

test('phone sleep action discovers only the matching workspace retention marker', () => {
  const marker = { workspaceId: 'w1', retentionSeparator: true };
  assert.equal(sleepSection({ agents: [{ workspaceId: 'w2', retentionSeparator: true }, marker] },
    { workspaceId: 'w1' }), marker);
  assert.equal(sleepSection({ agents: [marker] }, { workspaceId: 'w3' }), undefined);
});

test('remote close uses the same saved machine for both identity check and close', async () => {
  const calls = [], invoke = async args => {
    calls.push(args);
    return JSON.stringify({ result: { pane: { terminal_id: 'actual' } } });
  };
  await assert.rejects(closeRemotePane(invoke, 'saved-profile', 'w1:p1', 'stale'), { code: 'pane_replaced' });
  assert.equal(calls.length, 1);
  calls.length = 0;
  await closeRemotePane(invoke, 'saved-profile', 'w1:p1', 'actual');
  assert.deepEqual(calls, [
    ['--machine', 'saved-profile', 'pane', 'get', 'w1:p1'],
    ['--machine', 'saved-profile', 'pane', 'close', 'w1:p1'],
  ]);
});
