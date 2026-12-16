import fs from 'node:fs';
import { execFile } from 'node:child_process';

const moduleSource = fs.readFileSync(new URL('./history-reader.mjs', import.meta.url), 'utf8');
const moduleUrl = `data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`;
const SCRIPT = `
import { execFileSync } from 'node:child_process';
import net from 'node:net';
try {
const { readSessionHistory, readNativeHistory } = await import(${JSON.stringify(moduleUrl)});
const [paneId, terminalId, options] = JSON.parse(Buffer.from(process.argv[2], 'base64').toString());
const raw = JSON.parse(execFileSync('herdr', ['api', 'snapshot'], { encoding: 'utf8', timeout: 6000, maxBuffer: 8388608 }));
const snapshot = raw.snapshot ?? raw.result?.snapshot ?? raw.result ?? raw;
const pane = snapshot.panes.find(p => p.pane_id === paneId && p.terminal_id === terminalId);
if (!pane) throw new Error('pane_replaced');
let result = await readSessionHistory(pane, options);
if (!result) {
  if (options.answer) throw new Error('answer_history_unavailable');
  const status = JSON.parse(execFileSync('herdr', ['status', 'server', '--json'], { encoding: 'utf8', timeout: 5000 }));
  const call = (method, params) => new Promise((resolve, reject) => {
    const socket = net.connect(status.socket);
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('history_timeout')); }, 5000);
    let buffer = '';
    const finish = (fn, value) => { clearTimeout(timer); socket.destroy(); fn(value); };
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(JSON.stringify({ id: 'phone-history', method, params }) + '\\n'));
    socket.on('error', error => finish(reject, error));
    socket.on('data', data => {
      buffer += data;
      if (buffer.length > 8388608) return finish(reject, new Error('history_frame_too_large'));
      if (!buffer.includes('\\n')) return;
      try {
        const value = JSON.parse(buffer.slice(0, buffer.indexOf('\\n')));
        if (value.error) finish(reject, Object.assign(new Error(value.error.code), { code: value.error.code }));
        else finish(resolve, value.result);
      } catch (error) { finish(reject, error); }
    });
  });
  result = await readNativeHistory(pane, { ...options,
    selection: params => call('pane.selection.read', params),
    lineEnd: params => call('pane.copy_motion', params),
    recent: async lines => { const value = await call('pane.read', { pane_id: paneId, source: 'recent', lines }); return value.read ?? value; },
  });
}
console.log(JSON.stringify(result));
} catch (error) { console.log(JSON.stringify({ error: error.code ?? error.message })); }
`;

export async function readRemoteHistory(target, paneId, terminalId, options, { signal } = {}) {
  if (typeof target !== 'string' || !target || target.startsWith('-') || /[\s\x00-\x1f]/.test(target)
      || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(paneId)
      || typeof terminalId !== 'string' || terminalId.length > 200) {
    throw Object.assign(new Error('bad_remote_history'), { code: 'bad_remote_history', status: 400 });
  }
  const payload = Buffer.from(JSON.stringify([paneId, terminalId, options])).toString('base64');
  const command = `node --input-type=module - ${payload}`;
  const stdout = await new Promise((resolve, reject) => {
    const child = execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', target, command],
      { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8', signal },
      (error, output, stderr) => error ? reject(Object.assign(new Error('remote_history_unavailable'),
        { code: 'remote_history_unavailable', status: 503, cause: { code: error.code, detail: stderr.slice(0, 500) } })) : resolve(output));
    child.stdin.on('error', () => {});
    child.stdin.end(SCRIPT);
  });
  const result = JSON.parse(stdout);
  if (result.error) {
    const code = ['history_changed', 'bad_history_cursor', 'pane_replaced', 'stale_content', 'answer_history_unavailable'].includes(result.error)
      ? result.error : 'remote_history_unavailable';
    throw Object.assign(new Error(code), { code, status: code === 'remote_history_unavailable' ? 503 : 409,
      cause: { code: result.error } });
  }
  return result;
}
