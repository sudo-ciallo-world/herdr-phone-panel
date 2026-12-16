// Read-only probe of the live Herdr named-pipe API.
// Usage: node probe/probe.cjs [paneId]
const net = require('net');
const PIPE = '\\\\.\\pipe\\C:\\Users\\user\\AppData\\Roaming\\herdr\\herdr.sock';
let seq = 0;

function call(method, params, opts = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(PIPE);
    const myId = 'probe-' + (++seq);
    let buf = '';
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('timeout ' + method)); }, 10000);
    sock.on('connect', () => sock.write(JSON.stringify({ id: myId, method, params }) + '\n'));
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === myId || (msg.error && !msg.id)) {
          clearTimeout(timer);
          sock.end();
          resolve(msg);
          return;
        }
      }
    });
    sock.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

(async () => {
  const ws = await call('workspace.list', {});
  const tabs = await call('tab.list', {});
  const panes = await call('pane.list', {});
  const ag = await call('agent.list', {});
  if (ws.error || tabs.error || panes.error || ag.error) {
    console.log('ERROR', JSON.stringify({ ws: ws.error, tabs: tabs.error, panes: panes.error, ag: ag.error }));
    return;
  }
  const wsList = ws.result.workspaces;
  console.log('workspaces:', wsList.length, wsList.map(w => `${w.number}:${w.label}`).join(' | '));
  console.log('tabs:', tabs.result.tabs.length);
  console.log('panes:', panes.result.panes.length);
  console.log('agents:', ag.result.agents.length);
  console.log('--- agent fields sample ---');
  console.log(JSON.stringify(ag.result.agents[0], null, 1));
  console.log('--- tab sample ---');
  console.log(JSON.stringify(tabs.result.tabs[0], null, 1));
  console.log('--- pane sample ---');
  const p = panes.result.panes[0];
  console.log(JSON.stringify({ ...p, tokens: p.tokens }, null, 1).slice(0, 1200));
  console.log('--- agent table ---');
  for (const a of ag.result.agents) {
    console.log([a.pane_id, a.workspace_id, a.tab_id, a.agent, a.display_agent, a.agent_status,
      JSON.stringify(a.terminal_title_stripped), JSON.stringify(a.tokens || {})].join(' | '));
  }
  const target = process.argv[2] || ag.result.agents[0].pane_id;
  console.log('--- agent.get', target, '---');
  console.log(JSON.stringify((await call('agent.get', { target })).result, null, 1).slice(0, 1500));
  console.log('--- pane.get', target, '---');
  console.log(JSON.stringify((await call('pane.get', { pane_id: target })).result, null, 1).slice(0, 1500));
  const rd = await call('pane.read', { pane_id: target, source: 'recent', lines: 40, strip_ansi: true });
  console.log('--- pane.read recent ---');
  console.log(JSON.stringify({ ...rd.result, text: undefined }));
  console.log(String(rd.result.text).slice(-800));
})().catch(e => console.error('ERR', e.message));
