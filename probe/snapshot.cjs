const { call } = require('./live.cjs');

(async () => {
  const snap = await call('session.snapshot', {});
  if (snap.error) { console.log('ERROR', JSON.stringify(snap.error)); return; }
  const s = snap.result.snapshot || snap.result;
  console.log('version', s.version, 'protocol', s.protocol);
  console.log('workspaces', s.workspaces.length, 'tabs', s.tabs.length, 'panes', s.panes.length, 'agents', s.agents.length);
  console.log('focused ws/tab/pane:', s.focused_workspace_id, s.focused_tab_id, s.focused_pane_id);
  const wsLabel = Object.fromEntries(s.workspaces.map(w => [w.workspace_id, `${w.number}:${w.label}`]));
  console.log('\nper workspace: tabs / panes / agents');
  for (const w of s.workspaces) {
    const t = s.tabs.filter(x => x.workspace_id === w.workspace_id);
    const p = s.panes.filter(x => x.workspace_id === w.workspace_id);
    const a = s.agents.filter(x => x.workspace_id === w.workspace_id);
    console.log(`  ${w.workspace_id} ${wsLabel[w.workspace_id]}  tabs=${t.length} panes=${p.length} agents=${a.length}`);
  }
  console.log('\nagents:');
  for (const a of s.agents) {
    console.log(`  ${a.pane_id} ${wsLabel[a.workspace_id] || a.workspace_id} ${a.tab_id} agent=${a.agent} status=${a.agent_status} title=${JSON.stringify(a.terminal_title_stripped)} tokens=${JSON.stringify(a.tokens || {})}`);
  }
  const noAgent = s.panes.filter(p => !s.agents.some(a => a.pane_id === p.pane_id));
  console.log('\npanes without an agent entry:', noAgent.length);
  for (const p of noAgent) console.log(`  ${p.pane_id} ${wsLabel[p.workspace_id]} agent=${p.agent} status=${p.agent_status}`);
  console.log('\nharness counts:', JSON.stringify(s.agents.reduce((m, a) => (m[a.agent] = (m[a.agent] || 0) + 1, m), {})));
  console.log('status counts:', JSON.stringify(s.agents.reduce((m, a) => (m[a.agent_status] = (m[a.agent_status] || 0) + 1, m), {})));
})().catch(e => console.error('ERR', e.message));
