import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const fixture = await startTestPanel({ label: 'scroll-browser' });
for (const pane of fixture.mock.snapshot.panes) {
  pane.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 12000, viewport_rows: 56 };
}
fixture.mock.setPaneText((params, snapshot) => {
  const pane = snapshot.panes.find(p => p.pane_id === params.pane_id);
  const end = 12056 - pane.scroll.offset_from_bottom;
  return Array.from({ length: 56 }, (_, index) =>
    `\x1b[${index % 2 ? '32' : '94'}mTEST ${params.pane_id} history row ${end - 55 + index}\x1b[0m`).join('\n');
});
let browser;
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie, { timeoutMs: 20000 });
  const { page } = browser;
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 12000, label, 80);
  await wait(`document.querySelector('[data-pane="w2:p1"]')`, 'OMP card');
  await evaluate(`document.querySelector('[data-pane="w2:p1"]').click()`);
  await wait(`!document.getElementById('stage').disabled`, 'OMP viewport');
  await evaluate(`document.getElementById('input').value='TEST OMP phone draft';
    document.getElementById('input').dispatchEvent(new Event('input'));
    document.getElementById('term-wrap').scrollTop=0`);
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const rect = await evaluate(`(() => {const r=document.getElementById('term-wrap').getBoundingClientRect();return {x:r.x+90,y:r.y+40};})()`);
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rect.x, y: rect.y }] });
  await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: rect.x, y: rect.y + 70 }] });
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await waitForAsync(() => fixture.mock.callsTo('pane.scroll').length === 1, 12000, 'touch scroll reached actual API');
  await wait(`document.getElementById('term').textContent.includes('row 11946')`, 'earlier OMP records');
  assert.equal(fixture.mock.callsTo('pane.scroll')[0].params.offset_from_bottom, 55);
  assert.equal(fixture.mock.callsTo('pane.send_keys').length, 0);
  assert.equal(fixture.mock.callsTo('pane.send_text').length, 0);
  await wait(`!document.getElementById('terminal-latest').hidden && !document.getElementById('terminal-latest').disabled`, 'latest visible');
  await evaluate(`document.getElementById('terminal-latest').click()`);
  await waitForAsync(() => fixture.mock.callsTo('pane.scroll').at(-1)?.params.offset_from_bottom === 0, 12000, 'touch return to newest');
  await wait(`document.getElementById('term').textContent.includes('row 12056')`, 'latest records');
  assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST OMP phone draft');

  // Native selection and horizontal gestures must never become terminal input.
  await sleep(500);
  const count = fixture.mock.callsTo('pane.scroll').length;
  await evaluate(`document.getElementById('term-wrap').scrollTop=0;
    const range=document.createRange();range.selectNodeContents(document.getElementById('term'));
    window.getSelection().removeAllRanges();window.getSelection().addRange(range);
    document.getElementById('term-wrap').dispatchEvent(new WheelEvent('wheel',{deltaY:-100,cancelable:true,bubbles:true}));`);
  await sleep(100);
  assert.equal(fixture.mock.callsTo('pane.scroll').length, count);
  await evaluate(`window.getSelection().removeAllRanges();
    document.getElementById('term-wrap').dispatchEvent(new WheelEvent('wheel',{deltaX:100,deltaY:-20,cancelable:true,bubbles:true}));`);
  await sleep(100);
  assert.equal(fixture.mock.callsTo('pane.scroll').length, count);

  // Page controls work independently of swipe support, including >1000 rows.
  fixture.mock.snapshot.panes.find(p => p.pane_id === 'w2:p1').scroll.offset_from_bottom = 4000;
  await wait(`document.getElementById('term').textContent.includes('row 8056')`, 'deep retained history');
  await evaluate(`document.getElementById('term-wrap').scrollTop=0;document.getElementById('terminal-page-up').click()`);
  await waitForAsync(() => fixture.mock.callsTo('pane.scroll').at(-1)?.params.offset_from_bottom === 4055, 10000, 'deep history page');
  await wait(`document.getElementById('term').textContent.includes('row 8001')`, 'deep history rendered');
  for (const [width, height] of [[393, 852], [320, 568], [390, 420], [1280, 800]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await wait(`Math.abs(document.body.getBoundingClientRect().height-visualViewport.height)<2`, 'responsive viewport');
    const layout = await evaluate(`(() => {
      const area=document.getElementById('term-wrap').getBoundingClientRect();
      const composer=document.getElementById('composer').getBoundingClientRect();
      const latest=document.getElementById('terminal-latest').getBoundingClientRect();
      return {width:innerWidth,doc:document.documentElement.scrollWidth,area:area.height,
        noOverlap:area.bottom<=composer.top,
        latestInside:latest.left>=area.left && latest.right<=area.right && latest.bottom<=area.bottom};
    })()`);
    assert.ok(layout.area > 60 && layout.doc <= layout.width && layout.noOverlap && layout.latestInside, JSON.stringify(layout));
    const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.mkdirSync('probe/evidence', { recursive: true });
    fs.writeFileSync(`probe/evidence/terminal-scroll-${width}x${height}.png`, Buffer.from(shot.data, 'base64'));
  }
  assert.deepEqual(await evaluate('window.__errors'), []);
  const evidence = { pass: true, realCDPTouch: true, nativeHistoryAPI: true, deepHistoryOver1000: true,
    draftPreserved: true, copySelectionPreserved: true, horizontalScrollPreserved: true, responsiveScreens: 4 };
  fs.writeFileSync('probe/evidence/terminal-scroll-browser.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  if (browser) await browser.close();
  await fixture.stop();
}
