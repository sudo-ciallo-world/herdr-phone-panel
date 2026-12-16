// A delayed pre-write read must not swallow the post-write refresh.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startControlsFixture } from './phone-controls-fixture.mjs';
import { mobilePage } from './cdp-client.mjs';
import { waitForAsync } from '../test/live-helpers.mjs';

const fixture = await startControlsFixture();
let browser;
const evidence = {};
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie, { timeoutMs: 30000 });
  const { page } = browser;
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = expression => waitForAsync(() => evaluate(expression), 10000, expression, 50);
  await wait(`!!document.querySelector('[data-pane="w1:p1"]')`);
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await wait(`!document.getElementById('open-model').disabled`);
  await evaluate(`document.getElementById('open-model').click()`);
  await wait(`document.getElementById('term').textContent.includes('Select Model and Effort') && !document.getElementById('menu-select').disabled`);
  await evaluate(`window.__freshReads=[];const oldFetch=fetch.bind(window);window.fetch=async(...args)=>{
    const response=await oldFetch(...args);
    if(String(args[0]).includes('/read?')){
      if(!window.__heldOnce){window.__heldOnce=true;await new Promise(resolve=>window.__releaseRead=resolve);}
      else window.__freshReads.push(performance.now());
    }
    return response;
  };`);
  await wait(`typeof window.__releaseRead==='function'`);
  const before = await evaluate('window.__writes.length');
  await evaluate(`document.getElementById('menu-select').click()`);
  await wait(`window.__writes.length>${before}`);
  await waitForAsync(() => fixture.mock.requests.some(row => row.method === 'pane.send_keys' && row.params.keys.includes('enter')), 2000, 'Enter accepted');
  if (!process.argv.includes('--baseline')) {
    assert.equal(await evaluate(`document.getElementById('menu-select').disabled`), true,
      'old menu controls stay disabled until the post-write viewport arrives');
    evidence.controlsWaitForFrame = true;
  }
  const releasedAt = await evaluate(`window.__releasedAt=performance.now();window.__releaseRead();window.__releasedAt`);
  await wait(`window.__freshReads.length>0 && document.getElementById('term').textContent.includes('Select Effort')`);
  evidence.refreshMs = await evaluate(`window.__freshReads[0]-${releasedAt}`);
  evidence.pass = evidence.refreshMs < 500;
  assert.ok(evidence.pass, `post-write refresh was delayed ${Math.round(evidence.refreshMs)}ms`);
  if (!process.argv.includes('--baseline')) {
    await evaluate(`window.__actionFailure='navigation';const actionFetch=fetch.bind(window);window.fetch=async(...args)=>{
      if(String(args[0]).endsWith('/action') && window.__actionFailure){
        const mode=window.__actionFailure;window.__actionFailure=null;
        if(mode==='navigation') return Response.json({error:'terminal_navigation_unconfirmed'},{status:409});
        await actionFetch(...args);
        return Response.json({error:'terminal_action_unconfirmed'},{status:502});
      }
      return actionFetch(...args);
    };document.getElementById('menu-select').click();`);
    await wait(`document.getElementById('term-note').textContent.includes('没有按确定') && !document.getElementById('menu-select').disabled`);
    assert.equal(await evaluate(`document.getElementById('resolve-unknown').hidden`), true);
    evidence.navigationRemainsInteractive = true;
    const beforeCommit = fixture.mock.callsTo('pane.send_keys').length;
    await evaluate(`window.__actionFailure='commit';document.getElementById('menu-select').click();`);
    await wait(`!document.getElementById('resolve-unknown').hidden && !document.getElementById('resolve-unknown').disabled`);
    assert.equal(await evaluate(`document.getElementById('terminal-settings').contains(document.getElementById('resolve-unknown'))`), false);
    assert.equal(fixture.mock.callsTo('pane.send_keys').length, beforeCommit + 1);
    await evaluate(`document.getElementById('resolve-unknown').click()`);
    await wait(`document.getElementById('resolve-unknown').hidden && !document.getElementById('send').disabled`);
    assert.equal(fixture.mock.callsTo('pane.send_keys').length, beforeCommit + 1, 'recovery cannot replay Enter');
    evidence.uncertainCommitRecovery = true;
  }
  assert.deepEqual(await evaluate('window.__errors'), []);
} catch (error) {
  evidence.pass = false; evidence.error = error.message; process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await fixture.stop();
  fs.writeFileSync(`probe/evidence/menu-refresh-${process.argv.includes('--baseline') ? 'baseline' : 'ui'}.json`, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
}
