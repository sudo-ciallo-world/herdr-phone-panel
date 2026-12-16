import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mobilePage } from './cdp-client.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
import { startTestPanel } from '../test/helpers.mjs';

const fixture = await startTestPanel({ label: 'terminal-touch', pollMs: 400 });
const paused = 'TEST transcript\n\nEarlier output\n\n  \x1b[94mNew activity · ↓ Back to bottom · esc\x1b[0m\n\n› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  probe · Context 80% left';
fixture.mock.setPaneText(paused);
const latest = 'TEST latest output\n\n› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  probe · Context 80% left';
let screen = 'paused';
let index = 0;
let seen = 0;
let model = '';
let effort = '';
const paint = () => {
  if (screen === 'paused') return fixture.mock.setPaneText(paused);
  if (screen === 'latest') return fixture.mock.setPaneText(latest);
  const title = screen === 'model' ? 'Select Model and Effort' : screen === 'effort' ? 'Select Reasoning Level for Gamma' : '1 of 2\nWhich route?';
  const options = screen === 'model' ? ['Alpha', 'Beta', 'Gamma'] : screen === 'effort' ? ['Low', 'Medium', 'High'] : ['Route Alpha', 'Route Beta', 'Other'];
  const footer = screen === 'question' ? 'enter submit ctrl+] skip shift+→ main prompt' : 'enter select · esc back';
  fixture.mock.setPaneText(`${title}\n\n${options.map((label, n) => `${n === index ? '›' : ' '} ${n + 1}. ${label}`).join('\n')}\n\n${footer}`);
};
const watcher = setInterval(() => {
  for (const call of fixture.mock.requests.slice(seen)) {
    if (call.method !== 'pane.send_keys') continue;
    for (const key of call.params.keys) {
      if (key === 'esc' && screen === 'paused') screen = 'latest';
      if (key === 'down') index++;
      if (key === 'up') index--;
      if (key === 'enter' && screen === 'model') { model = ['Alpha', 'Beta', 'Gamma'][index]; screen = 'effort'; index = 0; }
      else if (key === 'enter' && screen === 'effort') { effort = ['low', 'medium', 'high'][index]; screen = 'latest'; }
    }
    paint();
  }
  seen = fixture.mock.requests.length;
}, 10);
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
  await wait(`document.querySelector('[data-pane="w1:p1"]')`, 'Agent list');
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await wait(`!document.getElementById('stage').disabled`, 'paused transcript');
  if (process.argv.includes('--baseline')) {
    assert.equal(await evaluate(`document.querySelectorAll('#term [data-terminal-action]').length`), 0);
    await evaluate(`document.getElementById('term').click()`);
    await sleep(200);
    assert.equal(fixture.mock.callsTo('pane.send_keys').length, 0);
    const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.mkdirSync('probe/evidence', { recursive: true });
    fs.writeFileSync('probe/evidence/terminal-touch-before.png', Buffer.from(shot.data, 'base64'));
    console.log('BASELINE reproduced: follow control is text; tapping it sends no action');
  } else {
    const tap = async selector => {
      const rect = await evaluate(`(() => {
        const node=document.querySelector(${JSON.stringify(selector)});
        if(!node || node.hidden || node.disabled) throw new Error('not tappable: '+${JSON.stringify(selector)});
        node.scrollIntoView({block:'nearest',inline:'nearest'});
        const r=node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height};
      })()`);
      assert.ok(rect.width >= 44 && rect.height >= 44, JSON.stringify(rect));
      if (process.argv.includes('--dom-clicks')) {
        await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
        return;
      }
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rect.x, y: rect.y }] });
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const shot = async name => {
      const picture = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.mkdirSync('probe/evidence', { recursive: true });
      fs.writeFileSync(`probe/evidence/terminal-touch-${name}.png`, Buffer.from(picture.data, 'base64'));
    };
    await wait(`!document.getElementById('terminal-latest').hidden`, 'touch follow control');
    await evaluate(`document.getElementById('input').value='TEST kept phone draft';
      document.getElementById('follow-output').checked=false; document.getElementById('follow-output').dispatchEvent(new Event('change'));
      document.getElementById('term-wrap').scrollLeft=100`);
    await shot('latest');
    await tap('#terminal-latest');
    await wait(`document.getElementById('terminal-latest').hidden`, 'returned to latest');
    assert.deepEqual(fixture.mock.callsTo('pane.send_keys').map(call => call.params.keys), [['esc']]);
    assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST kept phone draft');
    assert.equal(await evaluate(`document.getElementById('follow-output').checked`), true);
    assert.equal(await evaluate(`document.getElementById('term-wrap').scrollLeft`), 0);

    screen = 'model'; index = 0; paint();
    await wait(`document.querySelectorAll('#term .terminal-hit').length===3`, 'touch model options');
    await shot('models');
    await tap('#term .terminal-hit:nth-of-type(3)');
    await wait(`document.getElementById('term').textContent.includes('Select Reasoning Level') && !document.querySelector('#term .terminal-hit').disabled`, 'touch effort menu');
    await tap('#term .terminal-hit:nth-of-type(2)');
    await wait(`!document.getElementById('composer').hidden && !document.getElementById('input').disabled`, 'model switch completed');
    assert.equal(model, 'Gamma');
    assert.equal(effort, 'medium');
    assert.deepEqual(fixture.mock.callsTo('pane.send_keys').map(call => call.params.keys),
      [['esc'], ['down'], ['down'], ['enter'], ['down'], ['enter']]);

    screen = 'question'; index = 0; paint();
    await wait(`!document.getElementById('question-composer').hidden && document.querySelectorAll('#term .terminal-hit').length===3`, 'touch question options');
    await tap('#term .terminal-hit:nth-of-type(2)');
    await wait(`document.querySelector('#term .terminal-hit:nth-of-type(2)')?.getAttribute('aria-pressed')==='true'`, 'question choice focused');
    assert.equal(fixture.mock.callsTo('pane.send_keys').at(-1).params.keys[0], 'down');
    assert.equal(fixture.mock.callsTo('pane.send_keys').length, 7, 'question tap never submits automatically');
    await shot('question');
    await evaluate(`window.__oldTouchOption=document.querySelector('#term .terminal-hit:nth-of-type(2)');
      document.getElementById('back').click()`);
    await evaluate(`document.querySelector('[data-pane="w1:p2"]').click()`);
    await wait(`document.getElementById('pane-sub').textContent.includes('w1:p2')
      && !document.getElementById('menu-up').disabled`, 'different Agent ready');
    await evaluate(`window.__oldTouchOption.click()`);
    assert.equal(fixture.mock.callsTo('pane.send_keys').length, 7, 'a detached old option cannot write into the new Agent');
    await evaluate(`document.getElementById('back').click()`);
    await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
    await wait(`!document.getElementById('question-composer').hidden`, 'original Agent restored');

    screen = 'paused'; paint();
    await wait(`!document.getElementById('terminal-latest').hidden`, 'return to paused fixture');
    for (const [width, height] of [[320, 568], [393, 852], [390, 420], [1280, 800]]) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      try {
        await wait(`Math.abs(document.body.getBoundingClientRect().height-visualViewport.height)<2`, 'viewport resize settled');
      } catch (error) {
        console.error('VIEWPORT STATE', await evaluate(`({
          width:innerWidth,height:innerHeight,bodyHeight:document.body.getBoundingClientRect().height,
          viewportHeight:visualViewport.height,scale:visualViewport.scale,visibility:document.visibilityState,
          pinnedHeight:document.documentElement.style.getPropertyValue('--viewport-height')
        })`));
        await shot('resize-failed');
        throw error;
      }
      const layout = await evaluate(`(() => {
        const target=document.getElementById('terminal-latest').getBoundingClientRect();
        const surface=document.querySelector('.terminal-surface').getBoundingClientRect();
        const footer=document.getElementById('desktop-status').getBoundingClientRect();
        return {width:innerWidth,height:innerHeight,bodyHeight:document.body.getBoundingClientRect().height,
          viewportHeight:visualViewport.height,viewportScale:visualViewport.scale,footerBottom:footer.bottom,
          overflow:document.documentElement.scrollWidth>innerWidth, termHeight:surface.height,
          targetInside:target.left>=surface.left && target.right<=surface.right && target.top>=surface.top && target.bottom<=surface.bottom,
          footerInside:footer.bottom<=innerHeight+1};
      })()`);
      await shot(`${width}x${height}`);
      assert.equal(layout.overflow, false, JSON.stringify(layout));
      assert.ok(layout.termHeight >= 60, JSON.stringify(layout));
      assert.equal(layout.targetInside, true, JSON.stringify(layout));
      assert.equal(layout.footerInside, true, JSON.stringify(layout));
    }
    // Server sees the control disappear before the browser polls. Do not send Esc.
    fixture.mock.setPaneText(latest);
    await tap('#terminal-latest');
    await wait(`window.__writes.some(write=>write.status===409)`, 'stale touch safely rejected');
    assert.equal(fixture.mock.callsTo('pane.send_keys').length, 7);
    assert.equal(fixture.mock.callsTo('pane.send_text').length, 0);
    assert.deepEqual(await evaluate('window.__errors'), []);
    console.log(`PASS mobile latest/model/effort/question, draft retention, stale-action rejection and 4 viewport layouts (${process.argv.includes('--dom-clicks') ? 'DOM clicks' : 'touch events'})`);
  }
} finally {
  clearInterval(watcher);
  if (browser) await browser.close();
  await fixture.stop();
}
