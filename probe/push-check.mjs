// Dedicated CDP 9222 only. No terminal writes or OS input injection.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(fs.readFileSync(path.join(root, 'panel.config.json'), 'utf8'));
const base = process.argv.includes('--https') ? config.publicUrl : 'http://127.0.0.1:8787/';
const artifacts = path.join(root, 'runtime', 'push-verification');
fs.mkdirSync(artifacts, { recursive: true });
const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const pending = new Map();
  let sequence = 0;
  const errors = [];
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      errors.push(`${message.params.entry.text} ${message.params.entry.url ?? ''}`.trim());
    }
    if (!message.id) return;
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    clearTimeout(item.timeout);
    if (message.error) item.reject(new Error(message.error.message));
    else item.resolve(message.result);
  });
  return {
    socket, errors,
    send(method, params = {}) {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 15000);
        pending.set(id, { resolve, reject, timeout });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

const browser = await connect(version.webSocketDebuggerUrl);
const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', background: true });
let page;
try {
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  page = await connect(targets.find(target => target.id === targetId).webSocketDebuggerUrl);
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await page.send('Log.enable');
  await page.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  // Use a static same-origin document so login auto-restore cannot navigate
  // away while the probe exchanges the token for a cookie.
  await page.send('Page.navigate', { url: new URL('/icon.svg', base).href });
  await new Promise(resolve => setTimeout(resolve, 700));

  if (process.argv.includes('--render-icons')) {
    const images = await evaluate(`(async () => {
      const image = new Image(); image.src = '/icon.svg'; await image.decode();
      return [192, 512].map(size => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
        canvas.getContext('2d').drawImage(image, 0, 0, size, size);
        return { size, data: canvas.toDataURL('image/png').split(',')[1] };
      });
    })()`);
    for (const image of images) fs.writeFileSync(path.join(root, 'public', `icon-${image.size}.png`), Buffer.from(image.data, 'base64'));
    console.log('Rendered existing Herdr SVG into 192/512 PNG icons.');
  }

  const token = fs.readFileSync(path.join(root, 'runtime', 'token.txt'), 'utf8').trim();
  const login = await evaluate(`(async () => {
    const response = await fetch('/api/login', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:${JSON.stringify(token)}})});
    return response.status;
  })()`);
  assert.equal(login, 200);
  page.errors.length = 0;
  await page.send('Page.navigate', { url: base });
  await new Promise(resolve => setTimeout(resolve, 1300));

  const measurements = [];
  for (const [width, height, mobile] of [[390, 844, true], [1280, 900, false]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await evaluate("document.getElementById('push-open').click()");
    await new Promise(resolve => setTimeout(resolve, 800));
    const measured = await evaluate(`(() => {
      const dialog = document.getElementById('push-settings');
      const rect = dialog.getBoundingClientRect();
      return {
        width: innerWidth, height: innerHeight, cards: document.querySelectorAll('.card').length,
        dialog: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
        status: document.getElementById('push-status').textContent,
        enabled: !document.getElementById('push-enabled').disabled,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    })()`);
    assert.ok(measured.cards > 0);
    assert.ok(measured.dialog.left >= 0 && measured.dialog.right <= measured.width);
    assert.ok(measured.dialog.top >= 0 && measured.dialog.bottom <= measured.height);
    assert.equal(measured.overflow, false);
    const screenshot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(artifacts, `notifications-${width}.png`), Buffer.from(screenshot.data, 'base64'));
    measurements.push(measured);
    await evaluate("document.getElementById('push-settings').close()");
  }
  const worker = await evaluate(`(async () => {
    const registration = await navigator.serviceWorker.ready;
    return { scope: registration.scope, active: registration.active?.state };
  })()`);
  assert.equal(worker.active, 'activated');
  const state = await evaluate("(async () => (await fetch('/api/push/status')).json())()");
  assert.equal(state.subscriptionCount, 0, 'verification must not subscribe this desktop');
  const health = await evaluate("(async () => (await fetch('/api/health')).json())()");
  assert.equal(health.herdr.ping, true);
  await page.send('Emulation.setUserAgentOverride', {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
  });
  await page.send('Page.reload', { ignoreCache: true });
  await new Promise(resolve => setTimeout(resolve, 800));
  await evaluate("document.getElementById('push-open').click()");
  const ios = await evaluate(`({
    status: document.getElementById('push-status').textContent,
    disabled: document.getElementById('push-enabled').disabled
  })`);
  assert.equal(ios.disabled, true);
  assert.match(ios.status, /主屏幕/);
  assert.equal(page.errors.length, 0, JSON.stringify(page.errors));
  const result = { checkedAt: new Date().toISOString(), base, measurements, worker, ios,
    subscriptionCount: state.subscriptionCount, herdrPing: health.herdr.ping, errors: page.errors };
  fs.writeFileSync(path.join(artifacts, 'browser.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  page?.socket.close();
  await browser.send('Target.closeTarget', { targetId });
  browser.socket.close();
}
