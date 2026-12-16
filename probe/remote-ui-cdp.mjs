// Uses only an already-created, task-owned CDP 9222 tab. On production, this
// probe logs in and reads panes; it never invokes send/model/plan/upload controls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from '../src/config.mjs';
import { TEST_TOKEN } from '../test/helpers.mjs';

const url = new URL(process.argv[2]);
assert.equal(url.hostname, '127.0.0.1');
const live = url.port === '8787';
if (live) assert.ok(process.argv.includes('--live-read-only') && url.searchParams.has('probe'));
const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const target = targets.find(t => t.type === 'page' && (live ? t.url === url.href : t.url.startsWith(url.origin + '/')));
assert.ok(target, 'create a task-owned background tab first');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
let sequence = 0;
const pending = new Map(), exceptions = [];
ws.addEventListener('message', event => {
  const message = JSON.parse(event.data);
  if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.text);
  const item = pending.get(message.id);
  if (!item) return;
  pending.delete(message.id);
  clearTimeout(item.timer);
  message.error ? item.reject(new Error(message.error.message)) : item.resolve(message.result);
});
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 15000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('browser evaluation failed');
  return r.result.value;
}
async function wait(expression, label) {
  const deadline = Date.now() + 20000;
  do {
    try { if (await evaluate(expression)) return; } catch { /* navigating */ }
    await sleep(150);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}
try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__probeReads=[];
    const originalFetch=window.fetch.bind(window);
    window.fetch=async (...args)=>{
      const response=await originalFetch(...args);
      if(String(args[0]).includes('/read?') && response.ok) {
        const payload=await response.clone().json();
        window.__probeReads.push({paneId:payload.paneId,source:payload.source,chars:payload.text.length});
      }
      return response;
    };` });
  const config = live ? loadConfig() : null;
  const token = live ? config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() : TEST_TOKEN;
  const status = await evaluate(`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:${JSON.stringify(token)}})}).then(r=>r.status)`);
  assert.equal(status, 200);
  await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 760, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: `${url.origin}/` });
  await wait(`document.querySelectorAll('.card[data-pane^="r:"]').length>=2`, 'remote cards');
  const remoteCards = await evaluate(`Array.from(document.querySelectorAll('.card[data-pane^="r:"]'),e=>({id:e.dataset.pane,harness:e.dataset.harness}))`);
  for (const harness of ['Codex', 'OMP']) {
    const card = remoteCards.find(c => c.harness === harness.toLowerCase());
    assert.ok(card, `${harness} remote card`);
    await evaluate(`Array.from(document.querySelectorAll('.card')).find(e=>e.dataset.pane===${JSON.stringify(card.id)}).click()`);
    await wait(`window.__probeReads?.some(r=>r.paneId===${JSON.stringify(card.id)} && r.source==='visible' && r.chars>30) && document.getElementById('term').textContent.length>30`, `${harness} visible output`);
    const detail = await evaluate(`(() => {
      const e=document.getElementById('term'),r=document.getElementById('term-wrap').getBoundingClientRect();
      return {chars:e.textContent.length,ansiSpans:e.querySelectorAll('span').length,
        readOnly:document.getElementById('composer').hidden && document.getElementById('menu-controls').hidden,
        modelHidden:document.getElementById('open-model').hidden,planHidden:document.getElementById('open-plan').hidden,
        uploadDisabled:document.getElementById('attach-image').disabled,
        horizontalOverflow:document.documentElement.scrollWidth>innerWidth,termHeight:r.height};
    })()`);
    assert.ok(!detail.readOnly && !detail.modelHidden && !detail.planHidden);
    assert.ok(detail.ansiSpans > 0 && detail.termHeight > 100 && !detail.horizontalOverflow);
    console.log(JSON.stringify({ pass: true, live, harness, source: 'visible', ...detail }));
    if (!live) {
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.mkdirSync('probe/evidence', { recursive: true });
      fs.writeFileSync(`probe/evidence/remote-${harness.toLowerCase()}.png`, Buffer.from(shot.data, 'base64'));
    }
    await evaluate(`document.getElementById('output-mode').click()`);
    await wait(`window.__probeReads?.some(r=>r.paneId===${JSON.stringify(card.id)} && r.source==='recent' && r.chars>30) && document.getElementById('output-mode').textContent==='历史输出' && document.getElementById('term').textContent.length>30`, `${harness} history`);
    console.log(JSON.stringify({ pass: true, live, harness, source: 'recent' }));
    await evaluate(`document.getElementById('back').click()`);
  }
  // Going back to a local card must restore the original controls.
  const local = await evaluate(`Array.from(document.querySelectorAll('.card')).find(e=>!e.dataset.pane.startsWith('r:'))?.dataset.pane`);
  if (local) {
    await evaluate(`Array.from(document.querySelectorAll('.card')).find(e=>e.dataset.pane===${JSON.stringify(local)}).click()`);
    await wait(`!document.getElementById('open-model').hidden && !document.getElementById('menu-controls').hidden`, 'local controls restored');
    await evaluate(`document.getElementById('back').click()`);
  }
  assert.deepEqual(exceptions, []);
  console.log(JSON.stringify({ pass: true, localControlsRestored: true, remoteCardCount: remoteCards.length, browserExceptions: 0 }));
} finally {
  for (const item of pending.values()) clearTimeout(item.timer);
  ws.close();
}
