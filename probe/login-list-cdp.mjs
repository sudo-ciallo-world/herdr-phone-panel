// Regression on an existing task-owned background tab in the dedicated CDP browser.
// Mock panel only; never reads production credentials or writes to real agents.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { TEST_TOKEN } from '../test/helpers.mjs';

const base = new URL(process.argv[2]).origin;
const fixture = new URL(base);
assert.equal(fixture.hostname, '127.0.0.1');
assert.notEqual(fixture.port, '8787');
const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const target = targets.find(t => t.type === 'page' && t.url.startsWith(`${base}/`));
assert.ok(target, 'create a dedicated background fixture tab first');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
let sequence = 0;
const waiting = new Map();
ws.addEventListener('message', event => {
  const message = JSON.parse(event.data);
  const entry = waiting.get(message.id);
  if (!entry) return;
  waiting.delete(message.id);
  clearTimeout(entry.timer);
  message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result);
});
function send(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 10000);
    waiting.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function wait(expression) {
  const until = Date.now() + 5000;
  do {
    try { if (await evaluate(expression)) return true; } catch { /* navigating */ }
    await sleep(100);
  } while (Date.now() < until);
  return false;
}
const results = [];
function check(name, pass, detail = {}) {
  results.push({ name, pass: Boolean(pass), ...detail });
  console.log(JSON.stringify(results.at(-1)));
}
try {
  await send('Page.enable');
  await send('Network.enable');
  // Only this isolated mock panel cookie; never clears the browser's cookie jar.
  await send('Network.deleteCookies', { name: 'herdr_panel', url: base });
  await send('Page.navigate', { url: `${base}/` });
  assert.ok(await wait(`document.readyState === 'complete' && location.pathname === '/login.html' && document.getElementById('submit') && !document.getElementById('submit').disabled`));
  await evaluate(`document.getElementById('token').value=${JSON.stringify(TEST_TOKEN)}; document.getElementById('form').requestSubmit()`);
  assert.ok(await wait(`location.pathname === '/' && document.querySelectorAll('.card').length===25`));
  // Return only flags and expiry, never cookie values.
  const cookies = (await send('Network.getCookies', { urls: [base] })).cookies;
  const session = cookies.find(c => c.name === 'herdr_panel');
  check('persistent signed HttpOnly Strict cookie', session?.httpOnly && session.sameSite === 'Strict' &&
    !session.session && session.expires > Date.now() / 1000 + 179 * 86400,
    { httpOnly: session?.httpOnly, sameSite: session?.sameSite, sessionOnly: session?.session,
      daysRemaining: session ? Math.round((session.expires - Date.now() / 1000) / 86400) : null });
  for (const [width, height] of [[393, 680], [320, 568], [390, 844], [1280, 800]]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 720 });
    await sleep(200);
    const layout = await evaluate(`(() => {
      const list=document.querySelector('.cards'); list.scrollTop=0;
      const cards=[...document.querySelectorAll('.card')];
      const overflow=cards.filter(c=>c.querySelector('.card-title').getBoundingClientRect().bottom>c.getBoundingClientRect().bottom-8).length;
      const first=cards[0].getBoundingClientRect(), header=document.querySelector('.topbar').getBoundingClientRect();
      list.scrollTop=list.scrollHeight;
      const last=cards.at(-1).getBoundingClientRect(), bounds=list.getBoundingClientRect();
      return {count:cards.length,overflow,firstHeight:first.height,headerOverlap:first.top<header.bottom-1,
        scrollable:list.scrollHeight>list.clientHeight,lastReachable:last.bottom<=bounds.bottom+1,
        horizontalOverflow:document.documentElement.scrollWidth>innerWidth};
    })()`);
    check(`25-card layout ${width}x${height}`, layout.overflow === 0 && !layout.headerOverlap &&
      layout.scrollable && layout.lastReachable && !layout.horizontalOverflow, layout);
    await evaluate(`document.querySelector('.cards').scrollTop=0`);
    if (width === 393) {
      const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.mkdirSync('probe/evidence', { recursive: true });
      fs.writeFileSync(`probe/evidence/list-${process.argv.includes('--baseline') ? 'before' : 'after'}.png`, Buffer.from(image.data, 'base64'));
    }
  }
  for (let n = 1; n <= 3; n++) {
    await send('Page.reload');
    await sleep(150);
    check(`authenticated reload ${n}`, await wait(`location.pathname==='/' && document.querySelectorAll('.card').length===25`));
  }
  await send('Page.navigate', { url: `${base}/login.html` });
  await sleep(200);
  check('saved login URL resumes valid session', await wait(`location.pathname==='/' && document.querySelectorAll('.card').length===25`));
  // Cross-site navigation genuinely originates in a different site's document.
  await send('Page.navigate', { url: `${base.replace('127.0.0.1', 'localhost')}/login.html` });
  assert.ok(await wait(`location.hostname==='localhost' && document.getElementById('form')`));
  await evaluate(`location.href=${JSON.stringify(`${base}/`)}`);
  await sleep(200);
  check('cross-site entry resumes Strict cookie without token', await wait(`location.hostname==='127.0.0.1' && location.pathname==='/' && document.querySelectorAll('.card').length===25`));
  await send('Page.navigate', { url: `${base}/` });
  assert.ok(await wait(`location.pathname==='/' && document.querySelectorAll('.card').length===25`));
  await evaluate(`document.getElementById('logout').click()`);
  check('explicit logout still requires token', await wait(`location.pathname==='/login.html' && !document.getElementById('form').hidden && !document.getElementById('submit').disabled`));
  check('logged-out API remains protected', await evaluate(`fetch('/api/config').then(r=>r.status===401)`));
} finally {
  for (const entry of waiting.values()) clearTimeout(entry.timer);
  ws.close();
}
if (results.some(r => !r.pass)) process.exitCode = 1;
