// Run via native Windows exec, never a detached FastCtx child when --restart is used.
// Credentials remain in process memory; output contains only verification flags.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../src/config.mjs';

const config = loadConfig();
const base = `http://127.0.0.1:${config.port}`;
const token = config.token || fs.readFileSync(config.tokenFile, 'utf8').trim();
const keyBefore = fs.readFileSync(config.sessionKeyFile);
const response = await fetch(`${base}/api/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
});
assert.equal(response.status, 200);
const setCookie = response.headers.get('set-cookie');
assert.ok(setCookie?.includes('Max-Age=15811200'), 'server issues a 183-day cookie');
const cookie = setCookie.split(';')[0];
if (process.argv.includes('--restart')) {
  execFileSync(process.execPath, ['scripts/panel-service.mjs', 'restart'], {
    cwd: config.root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000,
  });
}
assert.ok(keyBefore.equals(fs.readFileSync(config.sessionKeyFile)), 'signing key is unchanged');
for (const route of ['/', '/index.html', '/login.html', '/api/config', '/api/session']) {
  const res = await fetch(`${base}${route}`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(res.status, 200, route);
  assert.ok(res.headers.get('cache-control')?.includes('no-store'), route);
}
const unauth = await fetch(base, { redirect: 'manual' });
assert.equal(unauth.status, 302);
assert.ok(unauth.headers.get('cache-control')?.includes('no-store'));
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
for (const file of ['login.js', 'login.html', 'phone-ui.css', 'app.js', 'index.html']) {
  const served = await (await fetch(`${base}/${file}`)).arrayBuffer();
  assert.ok(digest(Buffer.from(served)) === digest(fs.readFileSync(`${config.publicDir}/${file}`)), `${file} is deployed`);
}
const health = await (await fetch(`${base}/api/health`)).json();
assert.equal(health.herdr.ping, true);
console.log(JSON.stringify({ pass: true, restarted: process.argv.includes('--restart'),
  existingCookieAccepted: true, signingKeyUnchanged: true, ttlDays: 183,
  deployedAssetsMatch: true, herdrPing: health.herdr.ping, pipeErrors: health.pipe.errors }));
