// Production HTTP -> real Herdr -> a throwaway byte observer, never a user Agent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { RAW_PIPE, focusState, waitForAsync } from '../test/live-helpers.mjs';

const config = loadConfig();
const base = `http://localhost:${config.port}`;
const pipe = RAW_PIPE();
const before = await focusState(pipe);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-long-text-'));
const expectedFile = path.join(temp, 'expected.txt');
const resultFile = path.join(temp, 'result.json');
const observerFile = path.join(temp, 'observer.mjs');
const marker = `TEST-PHONE-LONG-END-${process.pid}`;
const repeats = Number(process.argv[2] ?? 100000);
assert.ok(Number.isInteger(repeats) && repeats >= 1 && repeats <= 100000);
const text = `${'TEST 中文🙂 "quoted" \\\n'.repeat(repeats)}${marker}`;
fs.writeFileSync(expectedFile, text);
fs.writeFileSync(observerFile, `
import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
const expected = fs.readFileSync(${JSON.stringify(expectedFile)}, 'utf8');
const decoder = new StringDecoder('utf8');
const parts = [];
const startedAt = Date.now();
let tail = '';
let bytes = 0;
let chunks = 0;
let lastProgress = 0;
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdout.write('\\x1b[?2004hOBSERVER-READY\\n');
process.stdin.on('data', chunk => {
  const part = decoder.write(chunk);
  parts.push(part);
  tail = (tail + part).slice(-200);
  bytes += chunk.length;
  chunks++;
  if (Date.now() - lastProgress > 200) {
    lastProgress = Date.now();
    fs.writeFileSync(${JSON.stringify(`${resultFile}.progress`)}, JSON.stringify({
      chunks, bytes, elapsedMs: Date.now() - startedAt, tail
    }));
  }
  if (!tail.includes(${JSON.stringify(marker)})) return;
  const actual = parts.join('').replace(/\\x1b\\[20[01]~/g, '');
  fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({
    ok: actual === expected, expectedBytes: Buffer.byteLength(expected), receivedBytes: Buffer.byteLength(actual)
  }));
  process.stdout.write('\\x1b[?2004lOBSERVER-DONE\\n');
  process.stdin.setRawMode(false);
  process.exit(actual === expected ? 0 : 1);
});
`);
let workspaceId;
try {
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const api = async (route, body) => {
    const response = await fetch(`${base}${route}`, { headers: { cookie,
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    assert.equal(response.status, 200, route);
    return response.json();
  };
  const made = await pipe.call('workspace.create', {
    label: 'TEST-phone-long-text', cwd: process.cwd(), focus: false,
  });
  workspaceId = (made.workspace ?? made).workspace_id;
  assert.ok(workspaceId);
  const createdFocus = await focusState(pipe);
  assert.notEqual(createdFocus.workspace, workspaceId, 'test workspace must not take desktop focus');
  const pane = await waitForAsync(async () => {
    const { view } = await api('/api/session');
    return view.agents.find(card => card.workspaceId === workspaceId);
  }, 20000, 'throwaway terminal');
  const route = `/api/panes/${encodeURIComponent(pane.paneId)}`;
  const read = () => api(`${route}/read?lines=100&source=visible`);
  await waitForAsync(async () => (await read()).text.trim(), 20000, 'test shell ready');
  await api(`${route}/text`, { terminalId: pane.terminalId, text: `node "${observerFile}"` });
  await api(`${route}/keys`, { terminalId: pane.terminalId, keys: ['enter'] });
  await waitForAsync(async () => (await read()).text.includes('OBSERVER-READY'), 20000, 'byte observer ready');
  await api(`${route}/text`, { terminalId: pane.terminalId, text });
  let result;
  try {
    result = await waitForAsync(() => fs.existsSync(resultFile)
      ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : null, 60000, 'complete long text received', 200);
  } catch (error) {
    const diagnostics = { expectedBytes: Buffer.byteLength(text), terminal: (await read()).text,
      progress: fs.existsSync(`${resultFile}.progress`)
        ? JSON.parse(fs.readFileSync(`${resultFile}.progress`, 'utf8')) : null };
    fs.mkdirSync('probe/evidence', { recursive: true });
    fs.writeFileSync('probe/evidence/long-text-failure.json', JSON.stringify(diagnostics, null, 2));
    throw error;
  }
  assert.equal(result.ok, true, JSON.stringify(result));
  const current = await focusState(pipe);
  // The user can change tabs during a long transfer; never restore an old focus.
  const focusChangedDuringTest = current.workspace !== before.workspace || current.tab !== before.tab || current.pane !== before.pane;
  const privateHealth = await fetch(new URL('api/health', config.publicUrl));
  assert.equal(privateHealth.status, 200);
  assert.equal((await privateHealth.json()).herdr.ping, true);
  const evidence = { pass: true, production: true, actualHerdrInput: result,
    privateHTTPS: true, focusChangedDuringTest, notificationSent: false, userAgentInput: false };
  fs.mkdirSync('probe/evidence', { recursive: true });
  fs.writeFileSync('probe/evidence/long-text-live.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  if (workspaceId) await pipe.call('workspace.close', { workspace_id: workspaceId });
  fs.rmSync(temp, { recursive: true, force: true });
}
