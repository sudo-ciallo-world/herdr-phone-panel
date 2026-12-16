// Real affected pane, model menu only: no prompt, model selection or global input.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from '../src/config.mjs';
import { RAW_PIPE } from '../test/live-helpers.mjs';
import { codexContext, terminalMenu } from '../public/terminal-context.js';
import { terminalStatusline } from '../public/terminal-statusline.js';

const paneId = process.argv[2];
assert.ok(paneId, 'pass the explicitly targeted pane ID');
const config = loadConfig(), pipe = RAW_PIPE(), base = `http://localhost:${config.port}`;
const login = await fetch(`${base}/api/login`, { method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: config.token ?? fs.readFileSync(config.tokenFile, 'utf8').trim() }),
  signal: AbortSignal.timeout(10000) });
assert.equal(login.status, 200);
const cookie = login.headers.get('set-cookie').split(';')[0], split = cookie.indexOf('=');
const api = (route, options = {}) => fetch(`${base}${route}`, {
  ...options, headers: { cookie, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000),
});
const session = await (await api('/api/session')).json();
const card = session.view.agents.find(value => value.paneId === paneId);
assert.equal(card?.harness, 'codex');
const read = async () => {
  const result = await pipe.call('pane.read', { pane_id: paneId,
    source: 'visible', lines: 1000, format: 'ansi', strip_ansi: false });
  return result.read ?? result;
};
const before = await read();
assert.equal(codexContext(before.text, before).state, 'empty', 'never operate on a real draft or unknown viewport');
const beforeFooter = terminalStatusline(before.text, 'codex').text;
assert.ok(beforeFooter);
let browser, page, targetId, priorCookie, cookieInstalled = false, openedByProbe = false;
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data), task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id); clearTimeout(task.timer);
    message.error ? task.reject(new Error(`${task.method}: ${message.error.message}`)) : task.resolve(message.result);
  });
  return {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout ${method}`)); }, 20000);
        pending.set(id, { resolve, reject, timer, method });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close() { for (const task of pending.values()) clearTimeout(task.timer); socket.close(); },
  };
}
async function evaluate(expression) {
  const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function wait(check, label) {
  const until = Date.now() + 15000;
  do { if (await check()) return; await sleep(200); } while (Date.now() < until);
  throw new Error(`Timeout ${label}`);
}
const click = id => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
const selected = raw => raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').match(/›\s*(\d+)[.)]/)?.[1];
try {
  const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
  browser = await connect(version.webSocketDebuggerUrl);
  ({ targetId } = await browser.send('Target.createTarget', { url: 'about:blank', background: true }));
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  page = await connect(targets.find(value => value.id === targetId).webSocketDebuggerUrl);
  await page.send('Page.enable');
  priorCookie = (await page.send('Network.getCookies', { urls: [base] })).cookies.find(c => c.name === cookie.slice(0, split));
  await page.send('Network.setCookie', { url: base, name: cookie.slice(0, split),
    value: cookie.slice(split + 1), httpOnly: true, sameSite: 'Strict', path: '/' });
  cookieInstalled = true;
  await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 1, mobile: true });
  await page.send('Page.navigate', { url: `${base}/` });
  await sleep(1000);
  await wait(() => evaluate(`!!document.querySelector('.card[data-pane="${paneId}"]')`), 'target card');
  await evaluate(`document.querySelector('.card[data-pane="${paneId}"]').click()`);
  await wait(() => evaluate(`document.getElementById('desktop-status').dataset.stale==='false' &&
    document.getElementById('terminal-context').textContent.includes('输入区就绪')`), 'real footer and composer');
  await click('open-model');
  await wait(async () => terminalMenu((await read()).text), 'real native model menu');
  openedByProbe = true;
  const originalSelection = selected((await read()).text);
  assert.ok(originalSelection);
  await wait(() => evaluate(`document.getElementById('term').textContent.includes('Select Model')`), 'phone menu');
  await click('menu-down');
  await wait(async () => selected((await read()).text) !== originalSelection, 'real down selection');
  await click('menu-up');
  await wait(async () => selected((await read()).text) === originalSelection, 'real up selection');
  fs.mkdirSync('probe/evidence', { recursive: true });
  const screenshot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync('probe/evidence/model-custom-footer-live.png', Buffer.from(screenshot.data, 'base64'));
  await click('menu-cancel');
  await wait(async () => codexContext((await read()).text).state === 'empty', 'menu cancelled');
  openedByProbe = false;
  assert.equal(terminalStatusline((await read()).text, 'codex').text, beforeFooter, 'original model and footer unchanged');
  await wait(() => evaluate(`document.getElementById('desktop-status').dataset.stale==='false'`), 'footer restored');
  console.log(JSON.stringify({ pass: true, paneId, realModelMenu: true, realUpDown: true,
    modelUnchanged: true, customFooterRendered: true, promptsSent: 0, focusApisUsed: false }));
} finally {
  if (openedByProbe && terminalMenu((await read()).text)) {
    const result = await api(`/api/panes/${encodeURIComponent(paneId)}/keys`, {
      method: 'POST', body: JSON.stringify({ terminalId: card.terminalId, keys: ['esc'] }),
    });
    assert.equal(result.status, 200);
  }
  if (page && cookieInstalled) {
    await page.send('Network.deleteCookies', { name: cookie.slice(0, split), url: base });
    if (priorCookie) {
      const { name, value, domain, path, secure, httpOnly, sameSite, expires } = priorCookie;
      await page.send('Network.setCookie', { name, value, domain, path, secure, httpOnly, sameSite,
        ...(expires > 0 ? { expires } : {}) });
    }
  }
  page?.close();
  if (targetId) await browser.send('Target.closeTarget', { targetId });
  browser?.close();
}
