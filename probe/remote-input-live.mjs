// Only sends a fixed printf command to an explicitly named disposable workspace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from '../src/config.mjs';

const paneId = process.argv[2];
assert.match(paneId ?? '', /^r:[a-f0-9]{32}:w\d+:p\d+$/);
const config = loadConfig(), base = `http://localhost:${config.port}`;
const login = await fetch(`${base}/api/login`, { method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
assert.equal(login.status, 200);
const cookie = login.headers.get('set-cookie').split(';')[0];
const session = await (await fetch(`${base}/api/session`, { headers: { cookie } })).json();
const card = session.view.agents.find(card => card.paneId === paneId);
assert.ok(card?.workspaceLabel.endsWith('PHONE-INPUT-TEST'));
assert.equal(card.kind, 'terminal');
assert.equal(card.readOnly, false);
async function connect(url) {
  const socket = new WebSocket(url), pending = new Map();
  let seq = 0;
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', ({ data }) => {
    const value = JSON.parse(data), task = pending.get(value.id);
    if (!task) return;
    pending.delete(value.id); clearTimeout(task.timer);
    value.error ? task.reject(new Error(value.error.message)) : task.resolve(value.result);
  });
  return { close: () => socket.close(), send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++seq, timer = setTimeout(() => { pending.delete(id); reject(new Error(method)); }, 20000);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  } };
}
const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
const browser = await connect(version.webSocketDebuggerUrl);
let context, page;
try {
  context = (await browser.send('Target.createBrowserContext')).browserContextId;
  const { targetId } = await browser.send('Target.createTarget', {
    url: 'about:blank', browserContextId: context, background: true });
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  page = await connect(targets.find(t => t.id === targetId).webSocketDebuggerUrl);
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = async expression => {
    const deadline = Date.now() + 25000;
    do { if (await evaluate(expression)) return; await sleep(250); } while (Date.now() < deadline);
    throw new Error(`Timeout: ${expression}`);
  };
  const split = cookie.indexOf('=');
  await page.send('Network.setCookie', { url: base, name: cookie.slice(0, split), value: cookie.slice(split + 1),
    httpOnly: true, sameSite: 'Strict', path: '/' });
  await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 1, mobile: true });
  await page.send('Page.navigate', { url: base });
  await wait(`!!document.getElementById('show-shells') && document.querySelectorAll('.card').length>0`);
  await evaluate(`document.getElementById('show-shells').click()`);
  const selector = JSON.stringify(`.card[data-pane="${paneId}"]`);
  await wait(`!!document.querySelector(${selector})`);
  await evaluate(`document.querySelector(${selector}).click()`);
  await wait(`!document.getElementById('composer').hidden && !document.getElementById('send').disabled`);
  const command = `printf '\\n%s\\n' 'PHONE_REMOTE_INPUT_'\"OK\"`;
  await evaluate(`document.getElementById('input').value=${JSON.stringify(command)};
    document.getElementById('input').dispatchEvent(new Event('input',{bubbles:true}));
    document.getElementById('send').click()`);
  await wait(`document.getElementById('term').textContent.includes('PHONE_REMOTE_INPUT_OK')`);
  assert.equal(await evaluate(`document.getElementById('input').value`), '');
  assert.equal(await evaluate(`document.documentElement.scrollWidth>innerWidth`), false);
  fs.mkdirSync('probe/evidence', { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync('probe/evidence/remote-input-live.png', Buffer.from(shot.data, 'base64'));
  console.log(JSON.stringify({ pass: true, remoteInputExecuted: true, mobileComposer: true, paneId }));
} finally {
  page?.close();
  if (context) await browser.send('Target.disposeBrowserContext', { browserContextId: context });
  browser.close();
}
