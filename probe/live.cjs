// Shared read-only Herdr pipe helper for probes/tests.
const net = require('net');
const PIPE = process.env.HERDR_PIPE
  || '\\\\.\\pipe\\C:\\Users\\user\\AppData\\Roaming\\herdr\\herdr.sock';
let seq = 0;

function call(method, params, { timeout = 10000, pipe = PIPE } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(pipe);
    const myId = 'probe-' + (++seq);
    let buf = '';
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('timeout ' + method)); }, timeout);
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
        if (msg.id === myId) {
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

module.exports = { call, PIPE };
