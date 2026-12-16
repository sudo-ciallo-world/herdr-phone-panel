// Covers retention/filters/races with fixture agents; desktop ordering is checked
// separately by card-drag-live.mjs against the real Herdr service.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const fixture = await startTestPanel({ label: 'direct-drag', pollMs: 400 });
const s = structuredClone(fixture.mock.snapshot);
s.tabs = [];
s.panes = [];
s.agents = [];
for (const [n, harness, title, status] of [
  [1, 'codex', 'TEST - phone interaction', 'working'],
  [2, null, 'TEST - hidden terminal', 'unknown'],
  [3, 'maki', '━━━━ 保留分隔 ━━━━', 'idle'],
  [4, 'omp', 'TEST - model menu', 'idle'],
  [5, 'codex', 'TEST - queued follow-up', 'done'],
  [6, 'codex', 'TEST - other workspace', 'idle'],
]) {
  const workspace_id = n === 6 ? 'w2' : 'w1';
  const pane = { pane_id: `${workspace_id}:p${n}`, tab_id: `${workspace_id}:t${n}`, workspace_id,
    terminal_id: `test_drag_${n}`, agent: harness, agent_status: status,
    terminal_title: title, terminal_title_stripped: title, revision: 1,
    ...(harness === 'maki' ? { display_agent: '━━━━ 保留分隔 ━━━━',
      tokens: { sidebar_separator: 'workspace-retention' } } : {}) };
  s.tabs.push({ tab_id: pane.tab_id, workspace_id, number: n, label: String(n), pane_count: 1 });
  s.panes.push(pane);
  if (harness) s.agents.push({ ...pane });
}
fixture.mock.setSnapshot(s);
await fixture.panel.watcher.refresh({ force: true });
let browser;
let evaluate;
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie);
  const { page } = browser;
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  evaluate = async expression => {
    const r = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 10000, label, 80);
  const touch = (type, x, y) => page.send('Input.dispatchTouchEvent', {
    type, touchPoints: ['touchEnd', 'touchCancel'].includes(type) ? [] : [{ x, y, id: 1 }],
  });
  const rect = id => evaluate(`(() => {
    const r=document.querySelector('#cards [data-pane="${id}"]').getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  const shot = async name => {
    const r = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`probe/evidence/${name}.png`, Buffer.from(r.data, 'base64'));
  };
  const actual = () => fixture.mock.snapshot.tabs.filter(tab => tab.workspace_id === 'w1').map(tab => tab.tab_id);
  const ui = () => evaluate(`[...document.querySelectorAll('#cards > .card')].map(n=>n.dataset.tab)`);
  const writes = () => fixture.mock.callsTo('tab.move').length;
  const drag = async (source, target, during) => {
    const a = await rect(source), b = await rect(target);
    await touch('touchStart', a.x, a.y); await sleep(480);
    await wait(`!!document.querySelector('.drag-chosen')`, 'chosen');
    if (during) await during();
    for (let n = 1; n <= 12; n++) {
      await touch('touchMove', a.x + (b.x - a.x) * n / 12, a.y + (b.y - a.y + 12) * n / 12);
      await sleep(45);
    }
    await shot('card-drag-retention-held');
    await touch('touchEnd');
    await wait(`!document.getElementById('cards').classList.contains('order-dragging') &&
      !document.getElementById('cards').classList.contains('order-saving')`, 'saved');
    await sleep(180);
  };
  await wait(`document.querySelectorAll('#cards > .card').length===5`, 'fixture cards');
  if (!process.argv.includes('--retention-only')) {
  await evaluate(`document.querySelector('[data-pane="w2:p6"]').scrollIntoView({block:'nearest'});
    window.__pressedCard=document.querySelector('[data-pane="w2:p6"]')`);
  const single = await rect('w2:p6');
  await touch('touchStart', single.x, single.y);
  await fixture.panel.watcher.refresh({ force: true });
  await sleep(40);
  assert.equal(await evaluate('window.__pressedCard.isConnected'), true, 'refresh cannot replace a single-tab card during a tap');
  await touch('touchEnd');
  await wait(`!document.getElementById('pane-view').hidden && document.getElementById('pane-sub').textContent.includes('w2:p6')`, 'single-tab touch survives refresh');
  await evaluate(`document.getElementById('back').click()`);
  await sleep(100);
  await evaluate(`document.getElementById('cards').scrollTop=0`);
  console.log('PASS single-tab card tap survives an in-flight list refresh');
  }
  assert.equal(await evaluate(`document.querySelector('.card.separator').dataset.tab`), 'w1:t3');
  const original = actual();
  await drag('w1:p1', 'w1:p4');
  assert.ok(actual().indexOf('w1:t1') > actual().indexOf('w1:t3'), 'cross retention separator');
  assert.equal(actual().indexOf('w1:t2'), 0, 'hidden shell is retained, not lost or submitted as a visible-only inventory');
  assert.equal(writes(), 1);
  await shot('card-drag-retention-saved');
  console.log('PASS actual touch crosses disabled retention separator; hidden shell included; save confirmed');

  let before = writes();
  await drag('w1:p4', 'w1:p5');
  assert.equal(writes(), before, 'same-section running cards cannot reorder');
  assert.match(await evaluate(`document.getElementById('card-order-message').textContent`), /运行区自动排序/);
  await drag('w1:p1', 'w1:p3');
  assert.ok(actual().indexOf('w1:t1') < actual().indexOf('w1:t3'), 'crosses upward as well');
  console.log('PASS running section rejects reorder, both retention crossings remain available');
  if (!process.argv.includes('--retention-only')) {
  // The later cases intentionally exercise unrestricted ordering on a workspace
  // without an automatic retention boundary.
  for (const pane of [...fixture.mock.snapshot.panes, ...fixture.mock.snapshot.agents]) {
    if (pane.pane_id === 'w1:p3') delete pane.tokens;
  }
  await fixture.panel.watcher.refresh({ force: true });
  before = writes();
  const a = await rect('w1:p4');
  await touch('touchStart', a.x, a.y); await sleep(500);
  await touch('touchMove', a.x + 5, a.y); await sleep(150);
  await touch('touchEnd'); await sleep(250);
  assert.equal(writes(), before, 'no changed insertion gap means no write, even with hidden preceding tabs');

  const prior = actual();
  await drag('w1:p4', 'w2:p6');
  assert.deepEqual(actual(), prior, 'cannot cross workspace boundary');
  assert.equal(writes(), before);
  console.log('PASS tiny drag is a no-op; other workspace is not an accidental drop target');

  await drag('w1:p4', 'w1:p5', async () => {
    const next = structuredClone(fixture.mock.snapshot);
    next.tabs.push({ tab_id: 'w1:t7', workspace_id: 'w1', number: 7, label: 'race', pane_count: 0 });
    fixture.mock.setSnapshot(next);
    await fixture.panel.watcher.refresh({ force: true });
    await sleep(100);
  });
  assert.equal(writes(), before, 'stale order is rejected before the desktop move');
  assert.equal(await evaluate(`window.__writes.at(-1).status`), 409);
  assert.match(await evaluate(`document.getElementById('card-order-message').textContent`), /电脑顺序已变化/);
  assert.ok(actual().includes('w1:t7'));
  console.log('PASS concurrent desktop order changes return 409; no move or automatic retry');

  const split = { ...fixture.mock.snapshot.panes.find(p => p.pane_id === 'w1:p4'),
    pane_id: 'w1:p8', terminal_id: 'test_split', terminal_title_stripped: 'TEST - same tab split' };
  fixture.mock.snapshot.panes.push(split); fixture.mock.snapshot.agents.push({ ...split });
  await fixture.panel.watcher.refresh({ force: true });
  await wait(`!!document.querySelector('[data-pane="w1:p8"]')`, 'split card');
  await drag('w1:p4', 'w1:p5');
  assert.equal(writes(), before + 1);
  const displayed = await evaluate(`[...document.querySelectorAll('#cards > .card')].map(n=>n.dataset.pane)`);
  assert.equal(displayed.indexOf('w1:p8'), displayed.indexOf('w1:p4') + 1);
  console.log('PASS same-tab split panes move together and remain contiguous after confirmation');

  // Simulate loss of the order response without retrying a possibly applied move.
  await evaluate(`window.__dragFetch=window.fetch; window.fetch=(url,options)=>{
    if(url==='/api/order') return Promise.reject(new TypeError('TEST connection lost'));
    return window.__dragFetch(url,options);
  }`);
  before = writes();
  await drag('w1:p5', 'w1:p4');
  assert.equal(writes(), before);
  assert.equal(await evaluate(`document.getElementById('card-order-refresh').hidden`), false);
  const blockedOrder = await ui();
  const b = await rect('w1:p5');
  await touch('touchStart', b.x, b.y); await sleep(500); await touch('touchEnd'); await sleep(150);
  assert.deepEqual(await ui(), blockedOrder, 'uncertain result blocks a second move');
  assert.equal(await evaluate(`document.getElementById('pane-view').hidden`), true, 'blocked hold does not open agent');
  await evaluate(`window.fetch=window.__dragFetch;document.getElementById('card-order-refresh').click()`);
  await wait(`document.getElementById('card-order-message').textContent==='已读取电脑顺序'`, 'explicit recovery');
  console.log('PASS network uncertainty stops further moves until explicit successful refresh');

  for (const [width, height] of [[320, 568], [393, 852], [1280, 900]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 720 });
    await evaluate(`document.getElementById('cards').scrollTop=0`);
    await sleep(200);
    assert.equal(await evaluate(`document.documentElement.scrollWidth>innerWidth`), false);
    assert.ok(await evaluate(`document.getElementById('cards').clientHeight`) > 100);
    await shot(`card-drag-layout-${width}`);
  }
  assert.deepEqual(await evaluate(`window.__errors`), []);
  console.log('PASS 320/393 mobile and 1280 desktop layout; no page overflow or script errors');

  const start = await rect('w1:p5'), end = await rect('w1:p1');
  before = writes();
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', clickCount: 1 });
  await sleep(500);
  await wait(`!!document.querySelector('.drag-chosen')`, 'desktop chosen');
  for (let n = 1; n <= 12; n++) {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x + (end.x - start.x) * n / 12,
      y: start.y + (end.y - start.y) * n / 12, button: 'left', buttons: 1 });
    await sleep(45);
  }
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: end.x, y: end.y, button: 'left', clickCount: 1 });
  await wait(`!document.getElementById('cards').classList.contains('order-saving') &&
    !document.getElementById('cards').classList.contains('order-dragging')`, 'desktop save');
  assert.equal(writes(), before + 1);
  assert.ok(actual().indexOf('w1:t5') < actual().indexOf('w1:t1'));
  assert.equal(await evaluate(`document.getElementById('pane-view').hidden`), true);
  await shot('card-drag-desktop-saved');
  console.log('PASS actual mouse long-press in desktop grid saves order without opening agent');
  }
} catch (error) {
  console.error('FIXTURE DRAG', await evaluate?.(`({errors:window.__errors,writes:window.__writes,
    status:document.getElementById('card-order-message').textContent,
    cards:[...document.querySelectorAll('#cards > .card')].map(n=>({tab:n.dataset.tab,cls:n.className}))})`).catch(() => null));
  throw error;
} finally {
  if (browser) await browser.close();
  await fixture.stop();
}
