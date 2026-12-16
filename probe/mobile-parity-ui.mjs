import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const fixture = await startTestPanel({ label: 'parity-ui', pollMs: 400 });
fixture.mock.setPaneText('TEST COPY OUTPUT\n\n› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  phone-probe high · Context 100% left');
let browser;
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie);
  const { page } = browser;
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 10000, label, 100);
  const click = async id => {
    await wait(`!document.getElementById('${id}').disabled`, id);
    await evaluate(`document.getElementById('${id}').click()`);
  };
  const fill = text => evaluate(`document.getElementById('input').value=${JSON.stringify(text)};
    document.getElementById('input').dispatchEvent(new Event('input',{bubbles:true}))`);
  const shot = async name => {
    const image = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`probe/evidence/${name}.png`, Buffer.from(image.data, 'base64'));
  };
  fs.mkdirSync('probe/evidence', { recursive: true });
  await wait(`document.querySelectorAll('#cards>.card').length>0`, 'list loaded');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, mobile: true, deviceScaleFactor: 1 });
  assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'), false);
  assert.ok(await evaluate(`document.querySelector('.topbar-row').getBoundingClientRect().height`) < 110);
  await shot('mobile-parity-list-320');
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await wait(`!document.getElementById('stage').disabled`, 'pane ready');
  await click('menu-done'); await click('keys-help');
  await wait(`!document.getElementById('slash-palette').hidden`, 'key palette');
  assert.ok(await evaluate(`!!document.querySelector('#slash-list button[data-key="shift+tab"]')`));
  await evaluate(`document.querySelector('#slash-list button[data-key="shift+tab"]').click()`);
  await waitForAsync(() => fixture.mock.callsTo('pane.send_keys').some(c => c.params.keys[0] === 'shift+tab'), 5000, 'hidden-row key sent');
  await click('menu-done'); await click('keys-help'); await click('palette-close');
  assert.equal(await evaluate(`document.getElementById('slash-palette').hidden`), true);
  await click('menu-done'); await click('copy-output'); await click('copy-select');
  assert.equal(await evaluate(`document.getElementById('copy-text').value.slice(
    document.getElementById('copy-text').selectionStart,document.getElementById('copy-text').selectionEnd).includes('TEST COPY OUTPUT')`), true);
  await click('copy-close');
  await fill('TEST QUEUE FROM MOBILE');
  await click('menu-done');
  assert.equal(await evaluate(`document.getElementById('queue-more').disabled`), false);
  await click('queue-more');
  await waitForAsync(() => fixture.mock.callsTo('pane.send_keys').some(c => c.params.keys[0] === 'tab'), 6000, 'Queue key sent');
  await wait(`document.getElementById('input').value==='' && !document.getElementById('input').disabled`, 'queue completed');
  assert.equal(fixture.mock.callsTo('pane.send_text').at(-1).params.text, 'TEST QUEUE FROM MOBILE');
  assert.equal(fixture.nativeSubmissions.length, 0, 'Queue does not use ordinary submit/steer');
  fixture.mock.setPaneText('› TEST ALREADY SUBMITTED\n\n  phone-probe high · Context 100% left');
  await wait(`document.getElementById('terminal-context').textContent.includes('终端已有草稿')`, 'stale phone composer frame');
  fixture.mock.setPaneText('Working (5s • esc to interrupt)\n\n› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  phone-probe high · Context 100% left');
  await fill('TEST QUEUE WITH STALE PHONE VIEW');
  await click('queue-send');
  await waitForAsync(() => fixture.mock.callsTo('pane.send_text').some(c =>
    c.params.text === 'TEST QUEUE WITH STALE PHONE VIEW'), 6000, 'Queue uses fresh server composer');
  await wait(`document.getElementById('input').value==='' && !document.getElementById('input').disabled`, 'stale-frame Queue completed');
  for (const [width, height] of [[320, 568], [393, 852], [390, 420], [1280, 800]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, mobile: width < 720, deviceScaleFactor: 1 });
    await sleep(100);
    const layout = await evaluate(`(() => {
      const term=document.getElementById('term-wrap').getBoundingClientRect();
      const controls=document.getElementById('menu-controls').getBoundingClientRect();
      const footer=document.getElementById('desktop-status').getBoundingClientRect();
      return {overflow:document.documentElement.scrollWidth>innerWidth,termHeight:term.height,
        overlap:term.bottom>controls.top+1,footerBottom:footer.bottom,height:innerHeight};
    })()`);
    assert.equal(layout.overflow, false, JSON.stringify(layout));
    assert.equal(layout.overlap, false, JSON.stringify(layout));
    assert.ok(layout.termHeight > 50 && layout.footerBottom <= layout.height + 1, JSON.stringify(layout));
    await shot(`mobile-parity-pane-${width}x${height}`);
  }
  await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, mobile: true, deviceScaleFactor: 1 });
  await click('menu-done'); await shot('mobile-parity-more');
  await click('keys-help'); await shot('mobile-parity-all-keys');
  assert.deepEqual(await evaluate('window.__errors'), []);
  const evidence = { pass: true, touchableHiddenKeys: true, paletteClose: true, copySelection: true, queue: true,
    stalePhoneFrameDoesNotBlockQueue: true,
    viewports: ['320x568', '393x852', '390x420', '1280x800'], terminalAndFooterVisible: true, consoleErrors: 0 };
  fs.writeFileSync('probe/evidence/mobile-parity-ui.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  if (browser) await browser.close();
  await fixture.stop();
}
