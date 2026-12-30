// View-model ordering: the phone list must follow the same order as the Herdr
// desktop sidebar (workspaces → tabs → panes) and offer Herdr's priority order.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadHarnessColors } from '../src/harness-colors.mjs';
import { buildView, sortAgentsByPriority, viewSignature } from '../src/snapshot.mjs';
import { fixtureSnapshot } from './mock-herdr.mjs';
import { FIXTURES } from './helpers.mjs';

const colorMap = loadHarnessColors(path.join(FIXTURES, 'config.toml'));

function viewWith(overrides) {
  const snapshot = { ...fixtureSnapshot(), ...overrides };
  return buildView(snapshot, { colorMap });
}

test('agents follow the desktop order: workspace → tab → pane', () => {
  const view = viewWith({});
  // w1 has two tabs (t1 holds p1+p2, t2 holds p3), w2 has one tab holding p1.
  assert.deepEqual(
    view.agents.map((card) => card.paneId),
    ['w1:p1', 'w1:p2', 'w1:p3', 'w2:p1'],
  );
  assert.deepEqual(
    view.agents.map((card) => card.status),
    ['working', 'idle', 'blocked', 'idle'],
    'no status-based reordering in the default order',
  );
});

test('the tab label is only exposed when the workspace has several tabs', () => {
  const view = viewWith({});
  const byPane = Object.fromEntries(view.agents.map((card) => [card.paneId, card]));
  assert.equal(byPane['w2:p1'].showTabLabel, false, 'single-tab workspace hides the tab token');
  assert.equal(byPane['w1:p1'].showTabLabel, true, 'multi-tab workspace shows it');
  assert.equal(byPane['w1:p1'].tabLabel, '1');
  assert.equal(byPane['w1:p3'].tabLabel, '2');
  assert.equal(byPane['w1:p3'].tabIndex, 1);
});

test('workspace tabs keep their natural order', () => {
  const view = viewWith({});
  const workspace = view.workspaces.find((entry) => entry.id === 'w1');
  assert.deepEqual(workspace.tabs.map((tab) => tab.label), ['1', '2']);
});

test('workspace creation directory follows its active tab and cwd changes update the session', () => {
  const snapshot = fixtureSnapshot();
  snapshot.workspaces[0].active_tab_id = 'w1:t2';
  snapshot.panes.find(p => p.tab_id === 'w1:t2').cwd = 'X:\\projects\\research-build';
  const before = buildView(snapshot, { colorMap });
  assert.equal(before.workspaces[0].cwd, 'X:\\projects\\research-build');
  snapshot.panes.find(p => p.tab_id === 'w1:t2').cwd = 'X:\\projects\\research-build\\herdr-phone-panel';
  const after = buildView(snapshot, { colorMap });
  assert.equal(after.workspaces[0].cwd, 'X:\\projects\\research-build\\herdr-phone-panel');
  assert.notEqual(viewSignature(before), viewSignature(after));
});

test('priority order mirrors Herdr agent_panel_sort = priority', () => {
  const view = viewWith({});
  const sorted = sortAgentsByPriority(view.agents).map((card) => card.status);
  // blocked(4) > done(3, i.e. idle-not-seen) > working(2) > idle(1) > unknown(0)
  assert.deepEqual(sorted, ['blocked', 'working', 'idle', 'idle']);
});

test('priority order falls back to the most recent state change', () => {
  const snapshot = fixtureSnapshot();
  snapshot.agents = snapshot.agents.map((agent) =>
    agent.agent_status === 'idle' ? { ...agent, state_change_seq: agent.pane_id === 'w2:p1' ? 900 : 100 } : agent,
  );
  const view = buildView(snapshot, { colorMap });
  const idleOrder = sortAgentsByPriority(view.agents)
    .filter((card) => card.status === 'idle')
    .map((card) => card.paneId);
  assert.deepEqual(idleOrder, ['w2:p1', 'w1:p2'], 'higher state_change_seq first');
});

test('state change sequence is carried for priority sorting', () => {
  const snapshot = fixtureSnapshot();
  snapshot.agents = snapshot.agents.map((agent) => ({ ...agent, state_change_seq: 42 }));
  const view = buildView(snapshot, { colorMap });
  assert.deepEqual([...new Set(view.agents.map((card) => card.stateChangeSeq))], [42]);
});

test('panes without an agent are still listed in desktop order', () => {
  const snapshot = fixtureSnapshot();
  snapshot.panes = [
    ...snapshot.panes,
    { pane_id: 'w1:p9', terminal_id: 'term_shell', workspace_id: 'w1', tab_id: 'w1:t1', focused: false, agent_status: 'unknown', revision: 1 },
  ];
  const view = buildView(snapshot, { colorMap });
  const shells = view.agents.filter((card) => card.kind === 'terminal');
  assert.equal(shells.length, 1);
  assert.equal(shells[0].paneId, 'w1:p9');
  assert.equal(shells[0].harnessLabel, 'Terminal');
  assert.equal(shells[0].showTabLabel, true);
});
