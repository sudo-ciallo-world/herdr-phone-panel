// Keyboard events stay inside an owned background CDP context and mock terminal.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const fixture = await startTestPanel({ label: 'composer-keyboard', pollMs: 400 });
fixture.mock.setPaneText('› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  phone-probe high · Context 100% left');
let browser;
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie);
  const { page } = browser;
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = expression => waitForAsync(() => evaluate(expression), 12000, expression, 100);
  const fill = value => evaluate(`(() => {
    const input=document.getElementById('input'); input.value=${JSON.stringify(value)};
    input.dispatchEvent(new Event('input',{bubbles:true})); input.focus();
  })()`);
  const enter = async modifiers => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter',
      windowsVirtualKeyCode: 13, modifiers });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter',
      windowsVirtualKeyCode: 13, modifiers });
  };
  await wait(`!!document.querySelector('[data-pane="w1:p1"]')`);
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await wait(`!document.getElementById('queue-send').disabled && document.getElementById('send').hidden`);
  for (const [modifiers, label] of [[2, 'CTRL'], [4, 'META']]) {
    const before = await evaluate('window.__writes.length');
    await fill(`TEST ${label} QUEUE`);
    await enter(modifiers);
    await wait(`document.getElementById('input').value==='' && !document.getElementById('queue-send').disabled`);
    assert.deepEqual(await evaluate(`window.__writes.slice(${before}).map(w=>({path:w.url.split('/').at(-1),status:w.status}))`),
      [{ path: 'queue', status: 200 }]);
  }
  fixture.mock.snapshot.agents.forEach(agent => { agent.agent_status = 'idle'; });
  fixture.mock.snapshot.panes.forEach(pane => { pane.agent_status = 'idle'; });
  await wait(`!document.getElementById('send').hidden && !document.getElementById('send').disabled`);
  const beforeIdle = await evaluate('window.__writes.length');
  await fill('TEST IDLE SUBMIT');
  await enter(2);
  await wait(`document.getElementById('input').value==='' && !document.getElementById('send').disabled`);
  assert.deepEqual(await evaluate(`window.__writes.slice(${beforeIdle}).map(w=>({path:w.url.split('/').at(-1),status:w.status}))`),
    [{ path: 'text', status: 200 }, { path: 'keys', status: 200 }]);
  await fill('TEST IME DRAFT');
  const beforeIME = await evaluate('window.__writes.length');
  await evaluate(`document.getElementById('input').dispatchEvent(new KeyboardEvent('keydown',{
    key:'Enter',ctrlKey:true,isComposing:true,bubbles:true,cancelable:true}));`);
  await sleep(200);
  assert.equal(await evaluate('window.__writes.length'), beforeIME);
  assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST IME DRAFT');
  assert.deepEqual(await evaluate('window.__errors'), []);
  const evidence = { pass: true, ctrlEnterQueuesWhileRunning: true, metaEnterQueuesWhileRunning: true,
    idleEnterUsesNormalSubmit: true, imeEnterKeepsDraft: true };
  fs.writeFileSync('probe/evidence/mobile-composer-keyboard-ui.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  if (browser) await browser.close();
  await fixture.stop();
}
