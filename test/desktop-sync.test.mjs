import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as styles from '../src/harness-colors.mjs';
import { buildView, viewSignature, SessionWatcher } from '../src/snapshot.mjs';
import { RemoteMachines } from '../src/remote-machines.mjs';
import { fixtureSnapshot } from './mock-herdr.mjs';

const config = `
[ui]
agent_panel_sort = "spaces"
[ui.sidebar.agents]
rows = [["state_icon", {token="agent",fg="#89b4fa"}, "workspace", "tab"], ["pane"]]
[ui.sidebar.agents.rows_by_agent]
codex = [["state_icon", {token="agent",fg="#89b4fa",bold=true,rules=[{starts_with="vhr-",hide=true},{equals="Codex",fg="#74c7ec"}]}, "$harness_vhr_codex", "workspace", {token="tab",rules=[{starts_with="vhr-",hide=true}]}, "$vhr_task"], [{token="pane",fg="#f9e2af",dim=false}]]
omp = [[{token="$harness_omp",fg="#b4a0e5",rules=[{equals="OMP",fg="#c4aff5"}]}, "$harness_ompplan"], [{token="$short_model",fg="#f9e2af",bold=true,dim=false},"pane"]]
maki = [[{token="agent",fg="#FF2D95",bold=true}], [{token="pane",fg="#FF2D95"}]]
`;

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-desktop-sync-'));
  const file = path.join(dir, 'config.toml');
  fs.writeFileSync(file, config);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { file, colorMap: styles.loadHarnessColors(file) };
}

test('desktop title, custom identity, short model and task tokens survive with their row styles', t => {
  const { colorMap } = setup(t);
  const snapshot = fixtureSnapshot();
  Object.assign(snapshot.agents[0], {
    title: 'TEST renamed task', display_agent: 'vhr-123',
    tokens: { harness_vhr_codex: 'VHR', vhr_task: 'TEST task', private_key: 'PRIVATE' },
  });
  snapshot.tabs[0].label = 'vhr-123';
  Object.assign(snapshot.agents[3], {
    title: 'TEST OMP title', tokens: { model: 'provider/model high', harness_omp: 'OMP', short_model: 'deepseek' },
  });
  const view = buildView(snapshot, { colorMap });
  const card = view.agents[0], omp = view.agents[3];
  assert.equal(card.title, 'TEST renamed task');
  assert.equal(card.displayAgent, 'vhr-123');
  assert.equal(card.tokens.vhr_task, 'TEST task');
  assert.equal(card.tokens.private_key, undefined);
  assert.equal(card.sidebarRows.flat().some(s => s.text.includes('vhr-123')), false);
  assert.ok(card.sidebarRows.flat().some(s => s.text === 'TEST task'));
  assert.equal(omp.title, 'TEST OMP title');
  assert.equal(omp.sidebarRows[0][0].fg, '#c4aff5');
  assert.deepEqual(omp.sidebarRows[1][0], { token: '$short_model', text: 'deepseek', fg: '#f9e2af', bold: true, dim: false });
  assert.equal(omp.color, '#c4aff5');
});

test('divider retains its custom name and exact row layout, ordinary maki stays interactive', t => {
  const { colorMap } = setup(t);
  const snapshot = fixtureSnapshot();
  Object.assign(snapshot.agents[0], { agent: 'maki', display_agent: '━━ TEST DIVIDER ━━', title: '━━━━━━━━' });
  Object.assign(snapshot.agents[1], { agent: 'maki', title: 'TEST ordinary agent' });
  const view = buildView(snapshot, { colorMap });
  assert.equal(view.agents[0].separator, true);
  assert.equal(view.agents[0].sidebarRows[0][0].text, '━━ TEST DIVIDER ━━');
  assert.equal(view.agents[0].sidebarRows.flat().some(s => ['workspace', 'state_icon'].includes(s.token)), false);
  assert.equal(view.agents[1].separator, false);
});

test('view change signature includes row values, source style and sort changes', t => {
  const { colorMap } = setup(t);
  const snapshot = fixtureSnapshot();
  const before = buildView(snapshot, { colorMap });
  snapshot.agents[3].tokens.short_model = 'changed';
  const after = buildView(snapshot, { colorMap });
  assert.notEqual(viewSignature(before), viewSignature(after));
  colorMap.agentPanelSort = 'priority';
  assert.notEqual(viewSignature(after), viewSignature(buildView(snapshot, { colorMap })));
});

test('desktop style cache reloads on demand, retains last good config during invalid saves', t => {
  const { file } = setup(t);
  let now = 0;
  const cache = styles.createDesktopStyleCache(file, { now: () => now, checkMs: 100 });
  const reference = cache.colorMap;
  const revision = reference.revision;
  fs.writeFileSync(file, config.replace('#74c7ec', '#123456').replace('"spaces"', '"priority"'));
  cache.refresh();
  assert.equal(reference.revision, revision, 'no disk recheck inside cooldown');
  now += 101;
  cache.refresh();
  assert.equal(cache.colorMap, reference, 'all consumers share the refreshed map');
  assert.equal(reference.agentPanelSort, 'priority');
  assert.equal(buildView(fixtureSnapshot(), { colorMap: reference }).agents[0].color, '#123456');
  fs.writeFileSync(file, '[invalid');
  now += 101;
  cache.refresh();
  assert.equal(reference.agentPanelSort, 'priority');
  assert.equal(reference.configStale, true);
  fs.writeFileSync(file, config);
  now += 101;
  cache.refresh();
  assert.equal(reference.configStale, false);
  assert.equal(reference.agentPanelSort, 'spaces');
});

test('local watcher and cached remote rows refresh styles without more SSH calls', async t => {
  const { file } = setup(t);
  let now = 0, calls = 0;
  const cache = styles.createDesktopStyleCache(file, { now: () => now, checkMs: 100 });
  const machine = '16427ed4b26de74dae5b14e86691dd42';
  const snapshot = fixtureSnapshot();
  const remotes = new RemoteMachines({ ids: [machine], colorMap: cache.colorMap, runner: async args => {
    calls++;
    return JSON.stringify(args[0] === 'machine' ? [{ id: machine, label: 'TEST cloud', enabled: true }] : { result: snapshot });
  } });
  t.after(() => remotes.close());
  const watcher = new SessionWatcher({ pipe: { call: async () => ({ snapshot }) }, logger: { warn() {} },
    colorMap: cache.colorMap, refreshStyles: cache.refresh, remotes });
  t.after(() => watcher.stop());
  await watcher.refresh();
  await remotes.refresh();
  const baseline = calls;
  fs.writeFileSync(file, config.replace('#74c7ec', '#123456'));
  now += 101;
  await watcher.refresh();
  assert.equal(watcher.view.agents[0].color, '#123456');
  const remote = watcher.view.agents.find(c => c.remote && c.harness === 'codex');
  assert.equal(remote.color, '#123456');
  assert.equal(remote.readOnly, false);
  assert.equal(calls, baseline, 'style changes reuse last remote snapshot');
});

test('a parent with a working spawned child reads as working; blocked keeps its state', t => {
  const { colorMap } = setup(t);
  const snapshot = fixtureSnapshot();
  const [first, second] = snapshot.agents;
  Object.assign(first, { agent_status: 'done', tokens: { child_running: '运行中' } });
  Object.assign(second, { agent_status: 'blocked', tokens: { child_running: '运行中' } });
  const cards = buildView(snapshot, { colorMap }).workspaces.flatMap(ws => ws.agents);
  assert.equal(cards.find(card => card.paneId === first.pane_id).status, 'working');
  assert.equal(cards.find(card => card.paneId === second.pane_id).status, 'blocked');
  first.tokens = {};
  const after = buildView(snapshot, { colorMap }).workspaces.flatMap(ws => ws.agents);
  assert.equal(after.find(card => card.paneId === first.pane_id).status, 'done');
});
