import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentOrder } from '../src/reorder.mjs';
import { startTestPanel } from './helpers.mjs';

function fixture() {
  const snapshot = { workspaces: ['w1', 'w2', 'w3'].map(workspace_id => ({ workspace_id })),
    tabs: ['t1', 't2', 't3'].map(tab_id => ({ tab_id, workspace_id: 'w1' })) };
  const calls = [];
  const pipe = { async call(method, params) {
    calls.push({ method, params });
    if (method === 'session.snapshot') return structuredClone(snapshot);
    const [rows, key] = method === 'tab.move' ? [snapshot.tabs, 'tab_id'] : [snapshot.workspaces, 'workspace_id'];
    const index = rows.findIndex(row => row[key] === params[key]);
    const [row] = rows.splice(index, 1);
    rows.splice(params.insert_index - (params.insert_index > index ? 1 : 0), 0, row);
    return {};
  } };
  return { snapshot, calls, manager: new AgentOrder({}, pipe) };
}

test('desktop ordering uses original-list insertion gaps in both directions', async () => {
  const f = fixture(), move = (id, beforeId, expectedOrder) =>
    f.manager.move({ scope: 'tabs', workspaceId: 'w1', id, beforeId, expectedOrder });
  await move('t1', null, ['t1', 't2', 't3']);
  assert.deepEqual(f.snapshot.tabs.map(t => t.tab_id), ['t2', 't3', 't1']);
  await move('t1', 't2', ['t2', 't3', 't1']);
  assert.deepEqual(f.snapshot.tabs.map(t => t.tab_id), ['t1', 't2', 't3']);
  await f.manager.move({ scope: 'workspaces', id: 'w3', beforeId: 'w1', expectedOrder: ['w1', 'w2', 'w3'] });
  assert.deepEqual(f.snapshot.workspaces.map(w => w.workspace_id), ['w3', 'w1', 'w2']);
  assert.ok(f.calls.every(c => ['session.snapshot', 'tab.move', 'workspace.move'].includes(c.method)));
});

test('stale, cross-workspace, remote and arbitrary-method order requests never mutate', async () => {
  const f = fixture(), body = { scope: 'tabs', workspaceId: 'w1', id: 't1', beforeId: null, expectedOrder: ['t1', 't2', 't3'] };
  for (const extra of [
    { expectedOrder: ['t3', 't2', 't1'] }, { id: 'r:remote:t1' }, { beforeId: 'other-tab' },
    { workspaceId: 'w2' }, { scope: 'pane.focus' },
  ]) await assert.rejects(f.manager.move({ ...body, ...extra }));
  assert.ok(f.calls.every(c => c.method === 'session.snapshot'));
});

test('an unconfirmed move is not retried or reported as success', async () => {
  let writes = 0;
  const manager = new AgentOrder({}, { async call(method) {
    if (method !== 'session.snapshot') writes++;
    return { workspaces: [{ workspace_id: 'w1' }, { workspace_id: 'w2' }] };
  } });
  await assert.rejects(manager.move({ scope: 'workspaces', id: 'w1', beforeId: null,
    expectedOrder: ['w1', 'w2'] }), { code: 'order_unconfirmed' });
  assert.equal(writes, 1);
});

test('order endpoint requires login and JSON and rejects stale inventory', async t => {
  const panel = await startTestPanel({ label: 'order' }); t.after(() => panel.stop());
  assert.equal((await panel.get('/api/order', { method: 'POST' })).status, 401);
  const { cookie } = await panel.login();
  assert.equal((await panel.get('/api/order', { method: 'POST', headers: { cookie } })).status, 415);
  const res = await panel.get('/api/order', { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: 'workspaces', id: 'w1', beforeId: null, expectedOrder: ['w2', 'w1'] }) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, 'order_changed');
});
