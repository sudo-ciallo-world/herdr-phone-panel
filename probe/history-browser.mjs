import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const fixture = await startTestPanel({ label: 'history-browser' });
const pane = fixture.mock.snapshot.panes.find(p => p.pane_id === 'w1:p2');
pane.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 9950, viewport_rows: 50 };
const rows = Array.from({ length: 10000 }, (_, n) => `TEST record ${String(n + 1).padStart(5, '0')} - mobile history`);
const shortRows = Array.from({ length: 350 }, (_, n) => `SHORT record ${n + 1}`);
fixture.mock.snapshot.panes.find(p => p.pane_id === 'w1:p3').scroll = {
  offset_from_bottom: 0, max_offset_from_bottom: 300, viewport_rows: 50,
};
fixture.mock.setPaneText(params => {
  const content = params.pane_id === 'w1:p3' ? shortRows : rows;
  return params.source === 'all' ? content.join('\n') : content.slice(-(params.source === 'visible' ? 50 : params.lines)).join('\n');
});
let browser;
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie);
  const { page } = browser;
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 12000, label, 60);
  const stats = () => evaluate(`(() => {
    const w=document.getElementById('term-wrap');
    return {top:w.scrollTop,height:w.scrollHeight,view:w.clientHeight,
      text:document.getElementById('term').textContent,pages:document.querySelectorAll('.history-page').length,
      busy:document.getElementById('more-lines').textContent==='正在加载…'};
  })()`);
  await wait(`document.querySelector('[data-pane="w1:p2"]')`, 'Claude card');
  await evaluate(`document.querySelector('[data-pane="w1:p2"]').click()`);
  await wait(`document.getElementById('term').textContent.includes('record 10000')`, 'visible current frame');
  await evaluate(`document.getElementById('input').value='TEST retained mobile draft';document.getElementById('input').dispatchEvent(new Event('input'));
    document.getElementById('output-mode').click();`);
  await wait(`document.querySelector('.history-page') && !document.getElementById('more-lines').disabled`, 'first bounded history page');
  let first = await stats();
  assert.ok(first.text.split('\n').length <= 201);
  const anchors = [];
  for (let n = 0; n < 14; n++) {
    const before = await evaluate(`(() => {
      const w=document.getElementById('term-wrap');w.scrollTop=120;
      const p=document.querySelector('.history-page'); return {cursor:p.dataset.historyCursor,top:p.getBoundingClientRect().top};
    })()`);
    // Scroll events, including momentum scrolling, must load without a toolbar tap.
    await evaluate(`document.getElementById('term-wrap').dispatchEvent(new Event('scroll'))`);
    await wait(`document.querySelector('.history-page').dataset.historyCursor!==${JSON.stringify(before.cursor)}
      && document.getElementById('more-lines').textContent!=='正在加载…'`, `upward autoload ${n}`);
    const after = await evaluate(`(() => {
      const p=[...document.querySelectorAll('.history-page')].find(p=>p.dataset.historyCursor===${JSON.stringify(before.cursor)});
      return {top:p?.getBoundingClientRect().top, pages:document.querySelectorAll('.history-page').length};
    })()`);
    assert.ok(Math.abs(after.top - before.top) < 2, `reading anchor shifted: ${JSON.stringify({before,after})}`);
    assert.ok(after.pages <= 6);
    anchors.push(Math.abs(after.top - before.top));
    if (n > 2) await sleep(470);
  }
  const deep = await stats();
  assert.ok(!deep.text.includes('record 10000'));
  assert.ok(Number(/TEST record (\d+)/.exec(deep.text)[1]) < 8000, 'loaded well beyond the old 1000-line cap');
  assert.ok(deep.text.split('\n').length <= 1207, 'rendered history remains windowed');
  fs.mkdirSync('probe/evidence', { recursive: true });
  const historyShot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync('probe/evidence/history-deep-393x852.png', Buffer.from(historyShot.data, 'base64'));
  const deepFirst = /TEST record (\d+)/.exec(deep.text)[1];
  await evaluate(`(() => { const w=document.getElementById('term-wrap');w.scrollTop=w.scrollHeight; })()`);
  await wait(`!document.getElementById('term').textContent.startsWith('TEST record ${deepFirst}')
    && document.getElementById('more-lines').textContent!=='正在加载…'`, 'downward reload of discarded newer page');

  // Selection and horizontal gestures retain native semantics.
  await sleep(470);
  const count = fixture.mock.callsTo('pane.selection.read').length;
  await evaluate(`(() => {
    const w=document.getElementById('term-wrap'),range=document.createRange();w.scrollTop=0;
    range.selectNodeContents(document.getElementById('term'));window.getSelection().removeAllRanges();window.getSelection().addRange(range);
    w.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,cancelable:true,bubbles:true}));
  })()`);
  await sleep(500);
  assert.equal(fixture.mock.callsTo('pane.selection.read').length, count, 'copy selection must not load or send input');
  await evaluate(`window.getSelection().removeAllRanges();document.getElementById('term-wrap').dispatchEvent(
    new WheelEvent('wheel',{deltaX:100,deltaY:-20,cancelable:true,bubbles:true}));`);
  await sleep(500);
  assert.equal(fixture.mock.callsTo('pane.selection.read').length, count);

  // Touch at the top loads one page and preserves the composer.
  const cursor = await evaluate(`document.querySelector('.history-page').dataset.historyCursor`);
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const rect = await evaluate(`(() => {const r=document.getElementById('term-wrap').getBoundingClientRect();return {x:r.x+60,y:r.y+30};})()`);
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rect.x, y: rect.y }] });
  await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: rect.x, y: rect.y + 90 }] });
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(`document.querySelector('.history-page').dataset.historyCursor!==${JSON.stringify(cursor)}`, 'touch pull loads older records');
  assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST retained mobile draft');
  assert.equal(fixture.mock.callsTo('pane.send_keys').length + fixture.mock.callsTo('pane.send_text').length
    + fixture.mock.callsTo('pane.send_input').length + fixture.mock.callsTo('pane.scroll').length, 0);
  await evaluate(`document.getElementById('terminal-latest').click()`);
  await wait(`document.getElementById('term').textContent.includes('record 10000') && !document.querySelector('.history-page')`, 'return to native live viewport');
  assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST retained mobile draft');

  // An old history response must not overwrite another Agent after switching.
  await evaluate(`document.getElementById('output-mode').click()`);
  await wait(`document.querySelector('.history-page') && !document.getElementById('more-lines').disabled`, 'history before switch race');
  await evaluate(`(() => {
    const original=window.fetch.bind(window);let delay=true;
    window.fetch=async(...args)=>{
      const result=await original(...args);
      if(delay&&String(args[0]).includes('history=1')){
        delay=false;window.__delayedHistory=true;
        await new Promise(resolve=>{window.__releaseHistory=resolve});
      }
      return result;
    };
    document.getElementById('more-lines').click();
  })()`);
  await wait(`window.__delayedHistory`, 'old history response held');
  await evaluate(`document.getElementById('back').click();document.querySelector('[data-pane="w1:p3"]').click()`);
  await wait(`document.getElementById('term').textContent.includes('SHORT record 350')`, 'new Agent current viewport');
  await evaluate(`window.__releaseHistory()`);
  await sleep(200);
  assert.equal(await evaluate(`document.getElementById('term').textContent.includes('TEST record')`), false);
  assert.equal(await evaluate(`document.getElementById('input').value`), '');

  // Stop at the real beginning, not at a configurable line ceiling.
  await evaluate(`document.getElementById('output-mode').click()`);
  await wait(`document.querySelector('.history-page') && !document.getElementById('more-lines').disabled`, 'short history first page');
  for (let n = 0; n < 2; n++) {
    const previous = await evaluate(`document.querySelector('.history-page').dataset.historyCursor`);
    await evaluate(`document.getElementById('term-wrap').scrollTop=0;document.getElementById('more-lines').click()`);
    await wait(`document.querySelector('.history-page').dataset.historyCursor!==${JSON.stringify(previous)}`, 'short history next page');
  }
  await wait(`document.getElementById('more-lines').disabled && document.getElementById('more-lines').textContent==='已到记录开头'`, 'actual beginning displayed');
  const atBeginning = fixture.mock.callsTo('pane.selection.read').length;
  await evaluate(`document.getElementById('term-wrap').scrollTop=0;document.getElementById('term-wrap').dispatchEvent(
    new WheelEvent('wheel',{deltaY:-120,cancelable:true,bubbles:true}));`);
  await sleep(600);
  assert.equal(fixture.mock.callsTo('pane.selection.read').length, atBeginning, 'no repeated requests after actual beginning');
  await evaluate(`document.getElementById('terminal-latest').click()`);
  await wait(`document.getElementById('term').textContent.includes('SHORT record 350') && !document.querySelector('.history-page')`, 'short session current viewport');

  const screenshots = [];
  for (const [width, height] of [[393, 852], [320, 568], [390, 420], [1280, 800]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await sleep(80);
    const layout = await evaluate(`(() => {
      const area=document.getElementById('term-wrap').getBoundingClientRect(), composer=document.getElementById('composer').getBoundingClientRect();
      return {width:innerWidth,doc:document.documentElement.scrollWidth,height:area.height,noOverlap:area.bottom<=composer.top};
    })()`);
    assert.ok(layout.doc <= layout.width && layout.height > 60 && layout.noOverlap, JSON.stringify(layout));
    const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const name = `probe/evidence/history-${width}x${height}.png`;
    fs.mkdirSync('probe/evidence', { recursive: true });
    fs.writeFileSync(name, Buffer.from(shot.data, 'base64'));
    screenshots.push(name);
  }
  assert.deepEqual(await evaluate('window.__errors'), []);
  const evidence = { pass: true, autoPages: 14, crossed1000: true, maxRenderedPages: 6, stableAnchors: anchors,
    downwardReload: true, realCDPTouch: true, selectionPreserved: true, draftPreserved: true,
    noTerminalInputOrScrollWrites: true, staleResponseDiscarded: true, actualBeginningStopsReads: true,
    draftIsolation: true, screenshots };
  fs.writeFileSync('probe/evidence/history-browser.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  await browser?.close();
  await fixture.stop();
}
