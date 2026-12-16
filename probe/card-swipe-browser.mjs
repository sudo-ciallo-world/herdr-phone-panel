// Real touch events in the dedicated background CDP browser, with disposable fixtures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const fixture = await startTestPanel({ label: 'swipe', pollMs: 400 });
const s = structuredClone(fixture.mock.snapshot);
const marker = { pane_id: 'w1:p0', terminal_id: 'sep', workspace_id: 'w1', tab_id: 'w1:t0',
  agent: 'maki', agent_status: 'idle', terminal_title_stripped: '━━━━ 保留分隔 ━━━━',
  display_agent: '━━━━ 保留分隔 ━━━━', tokens: { sidebar_separator: 'workspace-retention' } };
s.tabs.unshift({ tab_id: 'w1:t0', workspace_id: 'w1', number: 0, label: 'retention', pane_count: 1 });
s.panes.push(marker); s.agents.push({ ...marker });
// Enough rows to prove ordinary vertical swipes still scroll.
for (let n = 10; n < 25; n++) {
  const pane = { ...s.panes[0], pane_id: `w1:p${n}`, tab_id: `w1:t${n}`, terminal_id: `swipe_${n}`,
    terminal_title_stripped: `TEST swipe ${n}`, focused: false };
  s.panes.push(pane); s.agents.push({ ...pane });
  s.tabs.push({ tab_id: pane.tab_id, workspace_id: 'w1', number: n, label: String(n), pane_count: 1 });
}
fixture.mock.setSnapshot(s);
await fixture.panel.watcher.refresh({ force: true });
let browser, evaluate;
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie);
  const { page } = browser;
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  evaluate = async expression => {
    const response = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 10000, label, 80);
  const touch = (type, x, y) => page.send('Input.dispatchTouchEvent', {
    type, touchPoints: ['touchEnd', 'touchCancel'].includes(type) ? [] : [{ x, y, id: 1 }],
  });
  const selector = id => `.card[data-pane="${id}"]`;
  const point = selector => evaluate(`(() => {
    const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  const tap = async selector => {
    const p = await point(selector);
    await touch('touchStart', p.x, p.y); await sleep(40); await touch('touchEnd'); await sleep(180);
  };
  const shot = async name => {
    const image = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`probe/evidence/${name}.png`, Buffer.from(image.data, 'base64'));
  };
  const swipe = async (id, dx, { cancel = false, during } = {}) => {
    await evaluate(`document.querySelector('${selector(id)}').scrollIntoView({block:'nearest'})`);
    const p = await point(selector(id));
    await touch('touchStart', p.x, p.y);
    for (let n = 1; n <= 8; n++) {
      await touch('touchMove', p.x + dx * n / 8, p.y); await sleep(18);
      if (n === 4 && during) await during();
    }
    await touch(cancel ? 'touchCancel' : 'touchEnd');
    await sleep(450);
  };
  await wait(`document.querySelectorAll('#cards > .card').length===20`, 'fixture list');
  assert.equal(await evaluate(`document.querySelectorAll('.card button button').length`), 0, 'no nested buttons');
  await swipe('w1:p1', -120, { during: async () => {
    await evaluate(`window.__held=document.querySelector('${selector('w1:p1')}')`);
    await fixture.panel.watcher.refresh({ force: true });
    await sleep(100);
    assert.equal(await evaluate(`window.__held===document.querySelector('${selector('w1:p1')}')`), true);
  } });
  assert.equal(await evaluate(`document.querySelector('${selector('w1:p1')}').classList.contains('swipe-left')`), true);
  assert.equal(fixture.mock.callsTo('pane.close').length, 0);
  assert.equal(fixture.mock.callsTo('tab.move').length, 0);
  assert.equal(await evaluate(`document.getElementById('pane-view').hidden`), true);
  await fixture.panel.watcher.refresh({ force: true }); await sleep(150);
  assert.equal(await evaluate(`document.querySelector('${selector('w1:p1')}').classList.contains('swipe-left')`), true);
  await shot('card-swipe-close');
  await tap(`${selector('w1:p1')} .card-swipe-close`);
  await wait(`document.getElementById('agent-action-dialog').open`, 'close confirmation');
  await tap('#agent-action-cancel');
  assert.equal(fixture.mock.callsTo('pane.close').length, 0);
  console.log('PASS left swipe only reveals Close; refresh preserves gesture and open action; cancel never writes');

  await swipe('w1:p1', 160);
  await tap(`${selector('w1:p1')} .card-swipe-park`);
  await wait(`document.getElementById('agent-action-dialog').open`, 'split confirmation');
  assert.match(await evaluate(`document.getElementById('agent-action-description').textContent`), /2 个分屏/);
  await tap('#agent-action-cancel');
  assert.equal(fixture.mock.callsTo('tab.move').length, 0);
  // Close the reveal, then reveal the other direction from the neutral position.
  await tap(`${selector('w1:p1')} .card-open`);
  await swipe('w1:p2', -120);
  await tap(`${selector('w1:p2')} .card-swipe-close`);
  await wait(`document.getElementById('agent-action-dialog').open`, 'target confirmation');
  await tap('#agent-action-confirm');
  await wait(`!document.querySelector('${selector('w1:p2')}')`, 'single pane closed');
  assert.equal(fixture.mock.callsTo('pane.close').length, 1);
  assert.ok(fixture.mock.snapshot.panes.some(pane => pane.pane_id === 'w1:p1'));
  console.log('PASS shared-tab sleep asks first; confirmed close removes only selected split pane');

  await swipe('w1:p3', 120);
  await shot('card-swipe-park');
  await tap(`${selector('w1:p3')} .card-swipe-park`);
  await wait(`document.getElementById('card-action-message').textContent.includes('已移入休眠栏')`, 'park saved');
  let order = fixture.mock.snapshot.tabs.filter(tab => tab.workspace_id === 'w1').map(tab => tab.tab_id);
  assert.ok(order.indexOf('w1:t2') < order.indexOf('w1:t0'));
  assert.equal(fixture.mock.callsTo('tab.move').length, 1);
  assert.equal(await evaluate(`document.getElementById('sort-toggle').textContent`), '顺序：Herdr');
  console.log('PASS right swipe moves actual desktop tab above the workspace retention marker');

  await swipe('w1:p1', -18);
  assert.equal(await evaluate(`document.querySelector('${selector('w1:p1')}').classList.contains('swipe-left')`), false);
  await swipe('w1:p1', -120, { cancel: true });
  assert.equal(await evaluate(`document.querySelector('${selector('w1:p1')}').classList.contains('swipe-left')`), false);
  await evaluate(`document.getElementById('cards').scrollTop=0`);
  let p = await point(selector('w1:p1'));
  const before = fixture.mock.callsTo('tab.move').length;
  await touch('touchStart', p.x, p.y);
  for (let n = 1; n <= 8; n++) { await touch('touchMove', p.x, p.y - n * 16); await sleep(25); }
  await touch('touchEnd'); await sleep(450);
  assert.ok(await evaluate(`document.getElementById('cards').scrollTop`) > 0);
  assert.equal(fixture.mock.callsTo('tab.move').length, before);
  assert.equal(await evaluate(`document.getElementById('pane-view').hidden`), true);
  console.log('PASS short/cancelled swipes never execute; vertical swipe scrolls without reordering or opening');

  for (const width of [320, 393, 1280]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: 852, deviceScaleFactor: 1, mobile: true });
    await evaluate(`document.getElementById('cards').scrollTop=0`);
    await swipe('w1:p1', -120);
    assert.equal(await evaluate(`document.documentElement.scrollWidth>innerWidth`), false, `no overflow ${width}`);
    const sizes = await evaluate(`(() => {
      const n=document.querySelector('${selector('w1:p1')} .card-swipe-close'),r=n.getBoundingClientRect();
      return {w:r.width,h:r.height};
    })()`);
    assert.ok(sizes.w >= 44 && sizes.h >= 44);
    await shot(`card-swipe-${width}`);
    await tap(`${selector('w1:p1')} .card-open`);
  }
  await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 1, mobile: true });
  await swipe('w1:p10', -120);
  await tap(`${selector('w1:p10')} .card-swipe-close`);
  await wait(`document.getElementById('agent-action-dialog').open`, 'identity test confirmation');
  for (const pane of [...fixture.mock.snapshot.panes, ...fixture.mock.snapshot.agents]) {
    if (pane.pane_id === 'w1:p10') pane.terminal_id = 'replacement_terminal';
  }
  await fixture.panel.watcher.refresh({ force: true }); await sleep(160);
  await tap('#agent-action-confirm');
  await wait(`!document.getElementById('agent-action-dialog').open`, 'stale dialog released');
  assert.equal(fixture.mock.callsTo('pane.close').length, 1, 'stale confirmation cannot close replacement');
  assert.match(await evaluate(`document.getElementById('card-action-message').textContent`), /会话已变化/);
  console.log('PASS a replaced Agent during confirmation is not closed; dialog releases normally');

  await swipe('w1:p11', 120);
  const priorMoves = fixture.mock.callsTo('tab.move').length;
  await evaluate(`window.__realFetch=window.fetch;window.fetch=async(...args)=>{
    const r=await window.__realFetch(...args);
    if(String(args[0]).endsWith('/park'))throw new Error('TEST lost response');
    return r;
  }`);
  await tap(`${selector('w1:p11')} .card-swipe-park`);
  await wait(`document.getElementById('card-action-message').textContent.includes('结果未确认')`, 'uncertain feedback');
  assert.equal(fixture.mock.callsTo('tab.move').length, priorMoves + 1, 'exactly one applied move');
  assert.equal(await evaluate(`document.querySelector('${selector('w1:p11')} .card-swipe-close').disabled`), true);
  await sleep(450);
  assert.equal(fixture.mock.callsTo('tab.move').length, priorMoves + 1, 'no retry after lost response');
  await evaluate(`window.fetch=window.__realFetch`);
  await tap('#card-action-refresh');
  await wait(`!document.querySelector('${selector('w1:p11')} .card-swipe-close').disabled`, 'explicit refresh unlock');
  console.log('PASS a lost response blocks repeat actions until explicit refresh; no automatic duplicate write');
  assert.deepEqual(await evaluate('window.__errors'), []);
  assert.ok((await evaluate('window.__writes')).every(request => request.status === 200));
  console.log('PASS 320/393/1280 layouts, 44px touch targets, no nested buttons or browser errors');
} catch (error) {
  console.error('SWIPE DIAGNOSTIC', await evaluate?.(`({
    errors:window.__errors,writes:window.__writes,
    dialog:document.getElementById('agent-action-dialog')?.open,
    feedback:document.getElementById('card-action-message')?.textContent,
    cards:[...document.querySelectorAll('#cards>.card')].slice(0,8).map(n=>({pane:n.dataset.pane,cls:n.className}))
  })`).catch(() => null));
  throw error;
} finally {
  await browser?.close();
  await fixture.stop();
}
