// Read-only acceptance against the deployed panel and existing dedicated CDP 9222.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.mjs';
import { mobilePage } from './cdp-client.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
const c = loadConfig(), base = `http://localhost:${c.port}`;
const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: c.token || fs.readFileSync(c.tokenFile, 'utf8').trim() }) });
assert.equal(login.status, 200);
const cookie = login.headers.get('set-cookie').split(';')[0];
const get = async route => {
  const response = await fetch(`${base}${route}`, { headers: { cookie } });
  assert.equal(response.status, 200); return response.json();
};
const config = await get('/api/config');
assert.equal(config.keyLegends.harnesses.codex.questionKey, 'alt+up');
const session = await waitForAsync(async () => {
  const r = await get('/api/session');
  return r.view.sources?.every(source => source.connected) ? r : null;
}, 20000, 'production sources connected', 1000);
assert.ok(session.view.herdr.connected);
const privateHealth = await fetch(new URL('api/health', c.publicUrl), { signal: AbortSignal.timeout(10000) });
assert.equal(privateHealth.status, 200);
assert.equal((await privateHealth.json()).herdr.ping, true);
const subscriptions = JSON.parse(fs.readFileSync(`${c.stateDir}/push-subscriptions.json`, 'utf8')).subscriptions;
assert.equal(subscriptions.length, 1);
const push = await get(`/api/push/status?id=${subscriptions[0].id}`);
assert.ok(push.device.receivedAt, 'existing phone receipt survives restart');
assert.ok(push.device.recentDeliveries.some(d => d.deliveryId === push.device.lastSent.deliveryId));
const browser = await mobilePage(base, cookie), { page } = browser;
const evaluate = async expression => {
  const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
};
try {
  await waitForAsync(() => evaluate(`document.querySelectorAll('.card').length>0`), 10000, 'production cards');
  await evaluate(`document.getElementById('order-open').click()`);
  await waitForAsync(() => evaluate(`document.querySelectorAll('[data-order-tab]').length>0`), 10000, 'production order sheet');
  assert.equal(await evaluate(`document.documentElement.scrollWidth>innerWidth`), false);
  await evaluate(`document.getElementById('order-close').click()`);
  await waitForAsync(() => evaluate(`navigator.serviceWorker.getRegistration().then(r=>r?.active?.state==='activated')`),
    10000, 'updated service worker active');
  await sleep(300);
  assert.deepEqual(await evaluate('window.__errors'), []);
  const picture = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync('probe/evidence/controls-production.png', Buffer.from(picture.data, 'base64'));
  console.log(JSON.stringify({ pass: true, production: true, privateHTTPS: true,
    sources: session.view.sources.map(s => ({ label: s.label, connected: s.connected })),
    orderSheet: true, worker: 'activated', retainedPhoneReceipt: true, notificationSent: false }));
} finally { await browser.close(); }
