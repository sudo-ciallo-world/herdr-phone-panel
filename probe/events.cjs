// Long-lived events.subscribe probe: print raw protocol lines.
const net = require('net');
const PIPE = process.env.HERDR_PIPE
  || '\\\\.\\pipe\\C:\\Users\\user\\AppData\\Roaming\\herdr\\herdr.sock';

const sock = net.connect(PIPE);
let buf = '';
const subs = [
  { type: 'pane.created' }, { type: 'pane.closed' }, { type: 'pane.updated' },
  { type: 'pane.exited' }, { type: 'pane.agent_detected' },
  { type: 'tab.created' }, { type: 'tab.closed' }, { type: 'tab.renamed' },
  { type: 'workspace.created' }, { type: 'workspace.closed' }, { type: 'workspace.renamed' },
  { type: 'layout.updated' },
];
sock.on('connect', () => {
  sock.write(JSON.stringify({ id: 'sub-1', method: 'events.subscribe', params: { subscriptions: subs } }) + '\n');
});
sock.on('data', (d) => {
  buf += d.toString('utf8');
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    console.log(Date.now(), line.slice(0, 400));
  }
});
sock.on('error', (e) => console.error('ERR', e.message));
setTimeout(() => { sock.end(); console.log('done'); }, Number(process.argv[2] || 15000));
