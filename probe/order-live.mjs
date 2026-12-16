import assert from 'node:assert/strict';
import { HerdrPipe } from '../src/herdr-pipe.mjs';
import { AgentOrder } from '../src/reorder.mjs';
import { loadConfig } from '../src/config.mjs';
import { RAW_PIPE, focusState } from '../test/live-helpers.mjs';
const config = loadConfig(), raw = RAW_PIPE();
const pipe = new HerdrPipe({ pipePath: config.herdrPipe,
  extraMethods: ['workspace.create', 'workspace.close', 'tab.create', 'workspace.move', 'tab.move'] });
const order = new AgentOrder(config, pipe);
const snapshot = async () => { const r = await raw.call('session.snapshot', {}); return r.snapshot ?? r; };
const owned = [];
const initial = await focusState(raw);
try {
  for (let n = 1; n <= 2; n++) {
    const r = await pipe.call('workspace.create', { label: `TEST-phone-order-${n}`, focus: false });
    owned.push((r.workspace ?? r).workspace_id);
  }
  for (let n = 2; n <= 3; n++) await pipe.call('tab.create', {
    workspace_id: owned[0], label: `TEST-order-${n}`, focus: false,
  });
  let s = await snapshot(), ids = s.tabs.filter(t => t.workspace_id === owned[0]).map(t => t.tab_id);
  const originalTabs = [...ids];
  await order.move({ scope: 'tabs', workspaceId: owned[0], id: ids[0], beforeId: null, expectedOrder: ids });
  s = await snapshot(); ids = s.tabs.filter(t => t.workspace_id === owned[0]).map(t => t.tab_id);
  assert.deepEqual(ids, [originalTabs[1], originalTabs[2], originalTabs[0]]);
  await order.move({ scope: 'tabs', workspaceId: owned[0], id: ids[2], beforeId: ids[0], expectedOrder: ids });
  assert.deepEqual((await snapshot()).tabs.filter(t => t.workspace_id === owned[0]).map(t => t.tab_id), originalTabs);
  const spaces = (await snapshot()).workspaces.map(w => w.workspace_id);
  await order.move({ scope: 'workspaces', id: owned[1], beforeId: owned[0], expectedOrder: spaces });
  const actual = (await snapshot()).workspaces.map(w => w.workspace_id);
  assert.equal(actual.indexOf(owned[1]) + 1, actual.indexOf(owned[0]));
  assert.deepEqual(actual.filter(id => !owned.includes(id)), spaces.filter(id => !owned.includes(id)));
  assert.equal((await focusState(raw)).pane, initial.pane);
  console.log('PASS actual desktop tab order in both directions; workspace order; user order and focused pane preserved');
} catch (error) {
  console.error('ORDER EVIDENCE', error.cause ?? error);
  throw error;
} finally {
  for (const id of owned) await pipe.call('workspace.close', { workspace_id: id });
}
