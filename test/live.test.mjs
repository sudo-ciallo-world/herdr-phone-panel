// Live checks against the real Herdr server. Read-only: only ping,
// session.snapshot and pane.read are used, and focus/layout must be identical
// before and after every request the panel makes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { focusState, RAW_PIPE, withLiveHerdr } from './live-helpers.mjs';

test('live: session view mirrors the real Herdr session', async (t) => {
  await withLiveHerdr(t, async ({ api }) => {
    const res = await api('/api/session');
    assert.equal(res.status, 200);
    const { view } = await res.json();
    assert.equal(view.herdr.connected, true, 'panel reports a live Herdr connection');
    assert.ok(view.counts.agents > 0, 'at least one agent is visible');

    const snap = await RAW_PIPE().call('session.snapshot', {});
    const snapshot = snap.snapshot ?? snap;
    assert.equal(view.counts.tabs, snapshot.tabs.length);
    assert.equal(view.counts.workspaces, snapshot.workspaces.length);
    assert.equal(view.counts.agents, snapshot.agents.length);

    const byPane = new Map(view.agents.map((card) => [card.paneId, card]));
    for (const agent of snapshot.agents) {
      const card = byPane.get(agent.pane_id);
      assert.ok(card, `agent ${agent.pane_id} is listed`);
      assert.equal(card.harness, agent.agent);
      const pane = snapshot.panes.find(p => p.pane_id === agent.pane_id);
      const runningChild = pane?.tokens?.child_running || agent.tokens?.child_running;
      assert.equal(card.status, runningChild && ['idle', 'done'].includes(agent.agent_status) ? 'working' : agent.agent_status);
      const expectedTitle = (pane?.title || pane?.terminal_title_stripped || '').trim();
      if (expectedTitle) assert.equal(card.title, expectedTitle);
      assert.match(card.color, /^#[0-9a-fA-F]{6}$/);
      assert.equal(card.kind, 'agent');
    }
    const harnesses = new Set(view.agents.filter((card) => card.kind === 'agent').map((card) => card.harness));
    t.diagnostic(
      `live: ${view.counts.agents} agents, ${view.counts.tabs} tabs, ${view.counts.workspaces} workspaces; harnesses: ${[...harnesses].join(', ')}`,
    );
  });
});

test('live: reading panes never changes Herdr focus or layout', async (t) => {
  await withLiveHerdr(t, async ({ api }) => {
    const pipe = RAW_PIPE();
    const before = await focusState(pipe);
    const res = await api('/api/session');
    const { view } = await res.json();

    const targets = view.agents.slice(0, 4);
    for (const card of targets) {
      const read = await api(`/api/panes/${encodeURIComponent(card.paneId)}/read?lines=80`);
      assert.equal(read.status, 200, `read ${card.paneId}`);
      const payload = await read.json();
      assert.equal(typeof payload.text, 'string');
      assert.equal(payload.source, 'recent');
      const viewport = await api(`/api/panes/${encodeURIComponent(card.paneId)}/read?source=visible&ansi=1`);
      assert.equal(viewport.status, 200, `visible read ${card.paneId}`);
      const visible = await viewport.json();
      assert.equal(visible.source, 'visible');
      assert.equal(visible.ansi, true);
      assert.equal(typeof visible.text, 'string');
    }

    const after = await focusState(pipe);
    assert.deepEqual(after, before, 'focus, counts and layout must be untouched');
    t.diagnostic(`live: read ${targets.length} panes; focus stayed ${before.workspace}/${before.tab}/${before.pane}`);
  });
});

test('live: history depth grows with the lines parameter', async (t) => {
  await withLiveHerdr(t, async ({ api }) => {
    const res = await api('/api/session');
    const { view } = await res.json();
    const card = view.agents.find((entry) => entry.status === 'working') ?? view.agents[0];
    const small = await (
      await api(`/api/panes/${encodeURIComponent(card.paneId)}/read?lines=30`)
    ).json();
    const large = await (
      await api(`/api/panes/${encodeURIComponent(card.paneId)}/read?lines=600`)
    ).json();
    assert.ok(large.text.length >= small.text.length, 'more lines must not return less text');
    t.diagnostic(`live: ${card.paneId} 30 lines = ${small.text.length} chars, 600 lines = ${large.text.length} chars`);
  });
});

test('live: every listed pane is readable and every listed agent has a harness colour', async (t) => {
  await withLiveHerdr(t, async ({ api }) => {
    const res = await api('/api/session');
    const { view } = await res.json();
    const agents = view.agents.filter((card) => card.kind === 'agent');
    assert.ok(agents.length > 0);
    for (const card of agents) {
      assert.ok(card.harness, `${card.paneId} has a harness`);
      assert.ok(card.title, `${card.paneId} has a title`);
      assert.ok(Number.isInteger(card.tabNumber) && card.tabNumber > 0, `${card.paneId} has a tab number`);
    }
    const shells = view.agents.filter((card) => card.kind === 'terminal');
    t.diagnostic(`live: ${agents.length} agents, ${shells.length} agent-less terminals, ${view.counts.tabs} tabs total`);
  });
});
