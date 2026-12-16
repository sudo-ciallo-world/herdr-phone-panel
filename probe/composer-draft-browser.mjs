// Real mobile UI check: a failed/unfinished composer belongs to its terminal,
// so switching Agent cannot show the previous Agent's prompt.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mobilePage } from './cdp-client.mjs';
import { waitForAsync } from '../test/live-helpers.mjs';
import { startTestPanel } from '../test/helpers.mjs';

const fixture = await startTestPanel({ label: 'composer-drafts', pollMs: 400 });
fixture.mock.setPaneText('› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  probe · Context 100% left');
const longText = 'TEST-LONG 中文🙂\n'.repeat(180000);
let browser;
let evaluate;
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie, { timeoutMs: 60000 });
  const { page } = browser;
  evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 10000, label, 80);
  await wait(`document.querySelectorAll('#cards > .card').length>=2`, 'agent list');
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await wait(`!document.getElementById('pane-view').hidden`, 'first Agent');
  await wait(`!document.getElementById('stage').disabled`, 'first Agent ready');
  await evaluate(`window.__textMode='reject'; const originalFetch=window.fetch.bind(window);
    window.fetch=async(...args)=>{
      if(String(args[0]).endsWith('/text')){
        if(window.__textMode==='reject') return Response.json({error:'text_too_long'},{status:400});
        if(window.__textMode==='delay') await new Promise(resolve=>window.__releaseText=resolve);
      }
      return originalFetch(...args);
    };
    document.getElementById('input').value='TEST-LONG 中文🙂\\n'.repeat(180000);
    document.getElementById('input').dispatchEvent(new Event('input',{bubbles:true}))`);
  await wait(`!document.getElementById('stage').disabled`, 'fresh viewport after large textarea layout');
  await evaluate(`document.getElementById('stage').click()`);
  await wait(`document.getElementById('term-note').textContent.includes('text_too_long')`, 'failed send');
  assert.equal(fixture.mock.callsTo('pane.send_text').length, 0);
  assert.equal(await evaluate(`document.getElementById('input').value`), longText);
  await evaluate(`document.getElementById('back').click()`);
  await wait(`document.getElementById('list-view').hidden===false`, 'back to list');
  await evaluate(`document.querySelector('[data-pane="w1:p2"]').click()`);
  await wait(`!document.getElementById('pane-view').hidden`, 'second Agent');
  assert.equal(await evaluate(`document.getElementById('input').value`), '',
    'switching Agent never leaks the previous Agent composer');
  await evaluate(`document.getElementById('input').value='TEST-SECOND-AGENT-DRAFT';
    document.getElementById('input').dispatchEvent(new Event('input',{bubbles:true}))`);
  await evaluate(`document.getElementById('back').click()`);
  await wait(`!document.getElementById('list-view').hidden`, 'list after second Agent');
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await wait(`!document.getElementById('pane-view').hidden`, 'return first Agent');
  assert.equal(await evaluate(`document.getElementById('input').value`), longText,
    'the original Agent keeps its own unfinished prompt');
  await wait(`!document.getElementById('stage').disabled`, 'first Agent ready again');
  await evaluate(`window.__textMode='delay'; document.getElementById('stage').click()`);
  await wait(`typeof window.__releaseText==='function'`, 'delayed text request');
  await evaluate(`document.getElementById('back').click()`);
  await evaluate(`document.querySelector('[data-pane="w1:p2"]').click()`);
  await wait(`!document.getElementById('pane-view').hidden`, 'second Agent during send');
  assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST-SECOND-AGENT-DRAFT');
  await evaluate(`document.getElementById('back').click()`);
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await wait(`!document.getElementById('pane-view').hidden`, 'original Agent before send completes');
  assert.equal(await evaluate(`document.getElementById('input').value`), longText);
  await evaluate(`window.__releaseText()`);
  await wait(`!document.getElementById('input').disabled`, 'long send completed');
  assert.equal(await evaluate(`document.getElementById('input').value`), '',
    'returning to the original Agent during send still clears its successful draft');
  await evaluate(`document.getElementById('back').click()`);
  await evaluate(`document.querySelector('[data-pane="w1:p2"]').click()`);
  await wait(`!document.getElementById('pane-view').hidden`, 'second Agent after send');
  assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST-SECOND-AGENT-DRAFT',
    'a delayed send result never clears another Agent draft');
  const chunks = fixture.mock.callsTo('pane.send_text').map(call => call.params.text);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.map(chunk => Buffer.from(chunk).toString('utf8')).join(''), longText);
  assert.ok(fixture.mock.callsTo('pane.send_text').every(call => call.params.pane_id === 'w1:p1'));
  await evaluate(`document.getElementById('back').click()`);
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await wait(`!document.getElementById('pane-view').hidden`, 'return after successful send');
  assert.equal(await evaluate(`document.getElementById('input').value`), '',
    'a successful send clears its original draft even after switching Agent');
  assert.deepEqual(await evaluate('window.__errors'), []);
  fs.mkdirSync('probe/evidence', { recursive: true });
  const picture = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync('probe/evidence/composer-drafts.png', Buffer.from(picture.data, 'base64'));
  console.log('PASS long Unicode send, failed-send drafts, in-flight Agent switches and successful draft clearing');
} catch (error) {
  if (evaluate) console.error('DRAFT BROWSER STATE', await evaluate(`({
    note:document.getElementById('term-note')?.textContent,
    context:document.getElementById('terminal-context')?.textContent,
    disabled:document.getElementById('stage')?.disabled,
    writes:window.__writes, errors:window.__errors
  })`).catch(() => null));
  throw error;
} finally {
  if (browser) await browser.close();
  await fixture.stop();
}
