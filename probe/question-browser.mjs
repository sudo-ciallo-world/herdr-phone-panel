import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mobilePage } from './cdp-client.mjs';
import { RAW_PIPE, waitForAsync, sleep } from '../test/live-helpers.mjs';
import { HerdrPipe } from '../src/herdr-pipe.mjs';
import { loadConfig } from '../src/config.mjs';
import { codexContext, plainTerminal } from '../public/terminal-context.js';

export async function questionBrowser({ base, cookie, pane, read, requests }) {
  const browser = await mobilePage(base, cookie), { page } = browser;
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 15000, label);
  const click = async id => {
    await wait(`!document.getElementById(${JSON.stringify(id)}).disabled`, id);
    await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`); await sleep(300);
  };
  const shot = async name => {
    const result = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`probe/evidence/${name}.png`, Buffer.from(result.data, 'base64'));
  };
  try {
    await wait(`!!document.querySelector('[data-pane="${pane.pane_id}"]')`, 'owned card');
    await evaluate(`document.querySelector('[data-pane="${pane.pane_id}"]').click()`);
    await wait(`!document.getElementById('question-composer').hidden`, 'question controls');
    await shot('question-mobile-options');
    await click('menu-down');
    await wait(`document.getElementById('term').textContent.includes('› 2. Route Beta')`, 'select option Beta');
    await click('menu-select');
    await wait(`!document.getElementById('question-composer').hidden &&
      document.getElementById('term').textContent.includes('Type your answer')`, 'freeform question');
    await shot('question-mobile-freeform');
    const activeBeforeBack = requests.at(-1);
    await click('menu-cancel');
    await wait(`document.getElementById('composer').hidden===false`, 'return to main composer');
    assert.equal(activeBeforeBack.closed, false, 'question Back must not send a turn-interrupting Esc');
    await evaluate(`document.getElementById('input').value='TEST-PRESERVED-PHONE-DRAFT';
      document.getElementById('input').dispatchEvent(new Event('input',{bubbles:true}))`);
    await click('menu-done'); await click('open-question');
    await wait(`!document.getElementById('question-composer').hidden`, 'reopen question from More');
    await evaluate(`document.getElementById('question-input').value='TEST-MOBILE-FREEFORM-ANSWER'`);
    await click('question-send');
    await waitForAsync(() => requests.some(r => JSON.stringify(r.payload.input).includes('TEST-MOBILE-FREEFORM-ANSWER')),
      15000, 'actual delivered typed answer');
    assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST-PRESERVED-PHONE-DRAFT');
    assert.ok(requests.some(r => JSON.stringify(r.payload.input).includes('Route Beta')));
    console.log('PASS actual phone question open, Up/Down, Enter choice, main-prompt return, reopen, three-key freeform answer, draft preservation');
    await wait(`!document.getElementById('composer').hidden`, 'main composer after answers');
    await evaluate(`document.getElementById('input').value='TEST-MOBILE-QUEUED';
      document.getElementById('input').dispatchEvent(new Event('input',{bubbles:true}))`);
    const count = requests.length, active = requests.at(-1);
    await click('queue-send');
    await wait(`document.getElementById('input').value===''`, 'queue accepted');
    await sleep(1100);
    assert.equal(requests.length, count, 'queue must not steer the active response');
    assert.equal(active.closed, false, 'queue must not cancel the active response');
    await shot('queue-mobile-running');
    const finish = r => r.res.end(`event: response.completed\ndata: ${JSON.stringify({
      type: 'response.completed', response: { id: 'resp_finished', status: 'completed', model: r.payload.model,
        output: [], usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 } } })}\n\n`);
    requests.filter(r => !r.closed).forEach(finish);
    await waitForAsync(() => requests.length > count, 15000, 'queued follow-up runs');
    assert.ok(JSON.stringify(requests.at(-1).payload.input).includes('TEST-MOBILE-QUEUED'));
    requests.filter(r => !r.closed).forEach(finish);
    await waitForAsync(async () => !codexContext(await read()).running, 10000, 'idle');
    await wait(`!document.getElementById('queue-send').hidden && !document.getElementById('send').hidden`, 'idle queue still accessible');
    for (const [width, height] of [[320, 568], [393, 852]]) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
      await sleep(250);
      const layout = await evaluate(`(() => {
        const area=document.getElementById('term-wrap').getBoundingClientRect();
        const controls=document.getElementById('menu-controls').getBoundingClientRect();
        return {overflow:document.documentElement.scrollWidth>innerWidth,termHeight:area.height,
          overlap:area.bottom>controls.top+1,composerWidth:document.getElementById('input').clientWidth};
      })()`);
      assert.equal(layout.overflow, false, JSON.stringify(layout));
      assert.ok(layout.termHeight > 60 && layout.composerWidth > 90, JSON.stringify(layout));
      assert.equal(layout.overlap, false);
      await shot(`queue-idle-${width}x${height}`);
    }
    console.log('PASS real Queue leaves current request running; starts only after completion; idle button remains visible');
    const cfg = loadConfig(), pipe = new HerdrPipe({ pipePath: cfg.herdrPipe, extraMethods: ['tab.create'] });
    await pipe.call('tab.create', { workspace_id: pane.workspace_id, label: 'TEST-order-extra', focus: false });
    await click('back'); await click('refresh'); await click('order-open');
    const row = `[data-order-tab="${pane.tab_id}"]`;
    await wait(`!!document.querySelector('${row}')`, 'owned reorder row');
    await evaluate(`document.querySelector('${row} .order-controls button:nth-child(2)').click()`);
    await wait(`document.getElementById('order-status').textContent==='已同步桌面顺序'`, 'order applied');
    const snapshot = await RAW_PIPE().call('session.snapshot', {});
    assert.equal((snapshot.snapshot ?? snapshot).tabs.filter(t => t.workspace_id === pane.workspace_id).at(-1).tab_id, pane.tab_id);
    await shot('order-mobile');
    await evaluate(`document.querySelector('${row} .order-controls button:first-child').click()`);
    await wait(`!document.querySelector('${row} .order-controls button:nth-child(2)').disabled`, 'restored order');
    assert.deepEqual(await evaluate('window.__errors'), []);
    assert.ok((await evaluate('window.__writes')).every(w => w.status === 200));
    console.log('PASS browser ordering changes desktop snapshot; restored test-tab order; no JS errors');
  } catch (error) {
    console.error('BROWSER DIAGNOSTIC', await evaluate(`({note:document.getElementById('term-note')?.textContent,
      errors:window.__errors,writes:window.__writes,term:document.getElementById('term')?.textContent})`).catch(() => null));
    await shot('question-failed').catch(() => {});
    console.error('ACTUAL OWNED VIEW', plainTerminal(await read()));
    throw error;
  } finally { await browser.close(); }
}
