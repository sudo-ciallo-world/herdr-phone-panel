// Reload only the existing phone service, retaining its signed login session.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig, ROOT } from '../src/config.mjs';
import { focusState, waitForAsync } from '../test/live-helpers.mjs';

const verifyOnly = process.argv.includes('--verify-only');
assert.ok(verifyOnly || process.argv.includes('--reload'), 'explicit --reload or --verify-only is required');
const config = loadConfig(), exec = promisify(execFile);
const command = (exe, args, timeout = 30000) =>
  exec(exe, args, { windowsHide: true, encoding: 'utf8', timeout, cwd: ROOT });
const base = `http://127.0.0.1:${config.port}`;
const owner = async () => {
  const { stdout } = await command('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$ids = @(Get-NetTCPConnection -State Listen -LocalPort ${config.port} | Select-Object -ExpandProperty OwningProcess -Unique); ` +
    'if ($ids.Count -ne 1) { throw "ambiguous phone service owner" }; ' +
    'Get-CimInstance Win32_Process -Filter "ProcessId=$($ids[0])" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress']);
  const value = JSON.parse(stdout);
  assert.equal(path.resolve(value.ExecutablePath).toLowerCase(), process.execPath.toLowerCase());
  assert.ok(value.CommandLine.toLowerCase().includes(path.join(ROOT, 'src', 'server.mjs').toLowerCase()),
    'listener must be this project server');
  return value.ProcessId;
};
const beforePid = await owner(), beforeFocus = await focusState();
const login = await fetch(`${base}/api/login`, { method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie()[0].split(';')[0];
const retentionDays = (await login.json()).expiresInMs / 86400000;
if (!verifyOnly) {
  await command(process.execPath, ['scripts/panel-service.mjs', 'stop']);
  await command('schtasks.exe', ['/Run', '/TN', 'HerdrPhonePanel']);
}
const health = await waitForAsync(async () => {
  try {
    const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) });
    const value = await response.json();
    return value.herdr?.ping ? value : null;
  } catch { return null; }
}, 25000, 'existing scheduled phone service healthy', 500);
const afterPid = await owner();
if (!verifyOnly) assert.notEqual(afterPid, beforePid);
const session = await fetch(`${base}/api/session`, { headers: { cookie } });
assert.equal(session.status, 200, 'pre-reload signed login remains valid');
let view = (await session.json()).view;
if (config.remoteMachineIds.length) {
  view = await waitForAsync(async () => {
    const response = await fetch(`${base}/api/session`, { headers: { cookie } });
    const current = (await response.json()).view;
    return config.remoteMachineIds.every(id => current.sources?.some(source => source.id === id && source.connected))
      ? current : null;
  }, 30000, 'saved cloud connections recovered', 1500);
}
assert.deepEqual(await focusState(), beforeFocus, 'local Herdr focus, panes and layout remain unchanged');
if (config.publicUrl) {
  const response = await fetch(new URL('/api/health', config.publicUrl), { signal: AbortSignal.timeout(10000) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).herdr.ping, true);
}
for (const asset of ['/app.js', '/terminal-context.js', '/phone-ui.css']) {
  const response = await fetch(`${base}${asset}`, { headers: { cookie } });
  assert.equal(response.status, 200, asset);
  assert.match(response.headers.get('cache-control'), /no-store|no-cache/);
}
const evidence = { pass: true, reloaded: !verifyOnly, beforePid, afterPid, herdrPing: health.herdr.ping,
  pipeErrors: health.pipe.errors, previousCookieAccepted: verifyOnly ? null : true, retentionDays,
  localFocusAndLayoutPreserved: true, httpsHealthy: Boolean(config.publicUrl),
  remoteSources: view.sources.map(source => ({ connected: source.connected, error: source.error ?? null })) };
fs.mkdirSync('probe/evidence', { recursive: true });
fs.writeFileSync('probe/evidence/mobile-parity-reload.json', JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence));
