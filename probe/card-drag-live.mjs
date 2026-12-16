// Real touch input in a background 9222 tab; only owned throwaway Herdr tabs move.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mobilePage } from './cdp-client.mjs';
import { RAW_PIPE, focusState, waitForAsync, sleep } from '../test/live-helpers.mjs';
import { HerdrPipe } from '../src/herdr-pipe.mjs';
import { loadConfig } from '../src/config.mjs';

const config = loadConfig();
const raw = RAW_PIPE();
const pipe = new HerdrPipe({ pipePath: config.herdrPipe, extraMethods: ['workspace.create', 'workspace.close', 'tab.create'] });
const base = `http://localhost:${config.port}`;
const initial = await focusState(raw);
const owned = [];
const snapshot = async () => { const r = await raw.call('session.snapshot', {}); return r.snapshot ?? r; };
let browser;
let evaluate;
try {
  const made = await pipe.call('workspace.create', { label: 'TEST-phone-direct-drag', focus: false });
  const workspace = (made.workspace ?? made).workspace_id;
  owned.push(workspace);
  for (let n = 2; n <= 14; n++) {
    await pipe.call('tab.create', { workspace_id: workspace, label: `TEST-drag-${n}`, focus: false });
  }
  const ids = (await snapshot()).tabs.filter(t => t.workspace_id === workspace).map(t => t.tab_id);
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
  assert.equal(login.status, 200);
  browser = await mobilePage(base, login.headers.get('set-cookie').split(';')[0]);
  const { page } = browser;
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  evaluate = async expression => {
    const r = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 12000, label, 100);
  const shot = async name => {
    const r = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`probe/evidence/${name}.png`, Buffer.from(r.data, 'base64'));
  };
  const refresh = async () => {
    await evaluate(`document.getElementById('refresh').click()`);
    await sleep(450);
  };
  const selector = id => `.card[data-tab="${id}"]`;
  const rect = id => evaluate(`(() => {
    const r=document.querySelector('${selector(id)}').getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2,top:r.top,bottom:r.bottom};
  })()`);
  const touch = (type, x, y) => page.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y, id: 1 }],
  });
  const order = () => evaluate(`[...document.querySelectorAll('#cards > .card')].map(n=>n.dataset.tab)`);
  const actual = async () => (await snapshot()).tabs.filter(t => t.workspace_id === workspace).map(t => t.tab_id);
  const settle = () => wait(`!document.getElementById('cards').classList.contains('order-dragging') &&
    !document.getElementById('cards').classList.contains('order-saving')`, 'drag settled');
  const gesture = async (source, target, { cancel = false, snapshotDuring = false } = {}) => {
    const a = await rect(source), b = await rect(target);
    await touch('touchStart', a.x, a.y);
    await sleep(520);
    await wait(`!!document.querySelector('.drag-chosen')`, 'long-press chosen');
    if (snapshotDuring) {
      await evaluate(`window.__heldCard=document.querySelector('${selector(source)}')`);
      const extra = await pipe.call('workspace.create', { label: 'TEST-drag-live-update', focus: false });
      const id = (extra.workspace ?? extra).workspace_id;
      owned.push(id);
      await wait(`document.getElementById('chips').textContent.includes('TEST-drag-live-update')`, 'real SSE during hold');
      assert.equal(await evaluate(`window.__heldCard===document.querySelector('${selector(source)}')`), true);
    }
    for (let n = 1; n <= 12; n++) {
      await touch('touchMove', a.x, a.y + (b.y - a.y) * n / 12);
      await sleep(45);
    }
    await wait(`!!document.querySelector('.drag-slot')`, 'visible insertion slot');
    await shot(cancel ? 'card-drag-cancel' : 'card-drag-held');
    await touch(cancel ? 'touchCancel' : 'touchEnd');
    await settle();
    await sleep(350);
  };

  await wait(`document.querySelectorAll('#cards .card').length>0`, 'production list');
  await evaluate(`document.getElementById('show-shells').click();
    [...document.querySelectorAll('#chips .chip')].find(n=>n.textContent.includes('TEST-phone-direct-drag')).click()`);
  await wait(`document.querySelectorAll('#cards > .card').length===14`, 'owned full list');
  assert.deepEqual(await order(), ids);
  await shot('card-drag-list');

  await gesture(ids[0], ids[3], { snapshotDuring: true });
  const moved = await actual();
  assert.notDeepEqual(moved, ids);
  assert.deepEqual(await order(), moved);
  assert.equal(await evaluate(`document.getElementById('pane-view').hidden`), true, 'drag does not open agent');
  await refresh();
  assert.deepEqual(await order(), moved, 'refresh retains actual desktop order');
  console.log('PASS real touch long-press drag saves desktop order; actual SSE preserves held node; refresh persists; no accidental open');

  await gesture(moved[0], moved[2], { cancel: true });
  assert.deepEqual(await actual(), moved, 'cancel must not save');
  assert.deepEqual(await order(), moved, 'cancel restores the list');

  const beforeWrites = await evaluate(`window.__writes.filter(w=>w.url==='/api/order').length`);
  let a = await rect(moved[0]);
  await touch('touchStart', a.x, a.y);
  for (let n = 1; n <= 8; n++) {
    await touch('touchMove', a.x, a.y - n * 20); await sleep(25);
  }
  await touch('touchEnd');
  await sleep(450);
  assert.ok(await evaluate(`document.getElementById('cards').scrollTop`) > 0, 'short swipe scrolls');
  assert.equal(await evaluate(`window.__writes.filter(w=>w.url==='/api/order').length`), beforeWrites);
  assert.equal(await evaluate(`document.getElementById('pane-view').hidden`), true);
  console.log('PASS touch cancellation restores order; ordinary short swipe scrolls and never writes or opens');

  // Stop the preceding synthetic swipe's momentum before a new gesture.
  await evaluate(`document.getElementById('cards').style.overflowY='hidden'`);
  await sleep(80);
  await evaluate(`document.getElementById('cards').scrollTop=0;
    document.getElementById('cards').style.overflowY=''`);
  await sleep(180);
  a = await rect(moved[0]);
  await touch('touchStart', a.x, a.y); await sleep(520);
  await wait(`!!document.querySelector('.drag-chosen')`, 'autoscroll long-press chosen');
  const edge = await evaluate(`document.getElementById('cards').getBoundingClientRect().bottom-8`);
  for (let n = 1; n <= 12; n++) {
    await touch('touchMove', a.x, a.y + (edge - a.y) * n / 12); await sleep(40);
  }
  await sleep(750);
  await shot('card-drag-autoscroll');
  assert.ok(await evaluate(`document.getElementById('cards').scrollTop`) > 80, 'edge autoscroll');
  await touch('touchCancel');
  await settle();
  assert.deepEqual(await actual(), moved);
  console.log('PASS held-card edge autoscroll; cancellation stops scroll and leaves desktop unchanged');

  await evaluate(`document.getElementById('cards').scrollTop=0`);
  await sleep(800);
  a = await rect(moved[0]);
  await touch('touchStart', a.x, a.y); await sleep(40); await touch('touchEnd');
  await wait(`!document.getElementById('pane-view').hidden`, 'normal tap opens');
  await evaluate(`document.getElementById('back').click()`);
  assert.deepEqual(await evaluate('window.__errors'), []);
  assert.ok((await evaluate('window.__writes')).every(write => write.status === 200));
  assert.equal((await focusState(raw)).pane, initial.pane, 'desktop focus preserved');
  console.log('PASS ordinary touch tap still opens; desktop focused pane unchanged; no JS or request errors');
} catch (error) {
  console.error('DIRECT DRAG DIAGNOSTIC', await evaluate?.(`({
    errors:window.__errors,writes:window.__writes,feedback:document.getElementById('card-order-message')?.textContent,
    cards:[...document.querySelectorAll('#cards > .card')].map(n=>({tab:n.dataset.tab,cls:n.className})),
    paneHidden:document.getElementById('pane-view').hidden
  })`).catch(() => null));
  throw error;
} finally {
  if (browser) await browser.close();
  for (const id of owned) await pipe.call('workspace.close', { workspace_id: id });
}
