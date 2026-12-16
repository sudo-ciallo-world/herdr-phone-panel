// Real browser, isolated mock backend; no real agent input.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

let finishStart, createCount = 0;
const f = await startTestPanel({ label: 'create-wake-ui', sessionRunner: async args => {
  if (args[0] === 'api') return JSON.stringify(f.mock.snapshot);
  if (args[0] === 'pane') return args[1] === 'get'
    ? '{"pane":{"terminal_id":"TEST-created"}}' : '{"process_info":{"shell_pid":123}}';
  if (args[0] === 'agent') return new Promise(resolve => { finishStart = () => resolve('{}'); });
  createCount++;
  const pane = { ...f.mock.snapshot.panes[0], pane_id: 'w1:p4', terminal_id: 'TEST-created', agent: null,
    terminal_title_stripped: 'PHONE-WORKFLOW-TEST', focused: false };
  f.mock.snapshot.panes.push(pane);
  return JSON.stringify({ root_pane: pane });
} });
const parked = () => {
  f.mock.snapshot.panes[0].agent = 'parked-codex'; f.mock.snapshot.agents[0].agent = 'parked-codex';
  f.mock.snapshot.panes[0].agent_status = 'idle'; f.mock.snapshot.agents[0].agent_status = 'idle';
};
parked();
let browser;
try {
  console.log('UI fixture ready');
  browser = await mobilePage(f.base, (await f.login()).cookie);
  console.log('UI browser connected');
  const { page } = browser;
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  const evaluate = async expression => {
    const r = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const wait = expression => waitForAsync(() => evaluate(expression), 15000, expression, 100);
  const click = id => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
  const shot = async name => {
    const image = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.mkdirSync('probe/evidence', { recursive: true });
    fs.writeFileSync(`probe/evidence/create-wake-${name}.png`, Buffer.from(image.data, 'base64'));
  };
  await wait(`!!document.querySelector('[data-pane="w1:p1"] .card-wake')`);
  console.log('UI list ready');
  await shot('list');
  await evaluate(`document.querySelector('[data-pane="w1:p1"] .card-wake').click();
    document.querySelector('[data-pane="w1:p1"] .card-wake').click();`);
  await wait(`document.querySelector('[data-pane="w1:p1"] .card-wake').textContent==='正在唤醒…'`);
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await wait(`!document.getElementById('pane-wake').hidden`);
  await shot('waking');
  assert.equal(f.nativeSubmissions.length, 1);
  f.mock.snapshot.panes[0].agent = 'codex'; f.mock.snapshot.agents[0].agent = 'codex';
  await wait(`document.getElementById('pane-wake-status').textContent==='已唤醒'`);
  await click('back'); await click('new-session');
  await wait(`document.getElementById('new-session-dialog').open`);
  await evaluate(`document.getElementById('new-cwd').value=${JSON.stringify(f.stateDir)};
    document.getElementById('new-label').value='PHONE-WORKFLOW-TEST'`);
  await shot('form-390');
  const colors = await evaluate(`['new-cwd','new-label','new-harness'].map(id=>getComputedStyle(document.getElementById(id)).backgroundColor)`);
  assert.equal(new Set(colors).size, 1);
  await evaluate(`document.getElementById('new-cwd').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))`);
  assert.equal(await evaluate('document.activeElement.id'), 'new-label');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 460, deviceScaleFactor: 1, mobile: true });
  await sleep(250);
  await shot('keyboard-height');
  assert.equal(await evaluate(`(()=>{const r=document.getElementById('new-session-submit').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})()`), true);
  assert.equal(await evaluate(`(()=>{const r=document.getElementById('new-label').getBoundingClientRect();return r.top>=0&&r.bottom<=document.querySelector('.session-footer').getBoundingClientRect().top})()`), true);
  await shot('keyboard-height');
  await evaluate(`document.getElementById('new-label').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}))`);
  assert.equal(createCount, 0);
  await evaluate(`document.getElementById('new-label').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))`);
  await wait(`!document.getElementById('new-session-result').hidden`);
  await click('new-session-close'); await click('new-session');
  await wait(`document.getElementById('new-session-dialog').open`);
  assert.equal(createCount, 1);
  assert.equal(await evaluate(`document.getElementById('new-session-submit').disabled`), true);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await shot('progress');
  await page.send('Page.reload');
  await wait(`!!document.querySelector('[data-pane="w1:p1"]')`);
  await click('new-session');
  await wait(`!document.getElementById('new-session-result').hidden`);
  assert.equal(createCount, 1);
  await click('new-session-result');
  await wait(`!document.getElementById('pane-view').hidden`);
  finishStart();
  await sleep(1200);
  await click('back'); await click('new-session');
  await wait(`document.getElementById('new-session-status').textContent.includes('已就绪')`);
  await click('new-session-again');
  await wait(`!document.getElementById('new-session-submit').disabled`);
  assert.equal(await evaluate(`Array.from(document.getElementById('new-directories').options).some(o=>o.value===${JSON.stringify(f.stateDir)})`), true);
  await evaluate(`const originalFetch=window.fetch;window.fetch=(url,options)=>{
    if(url==='/api/sessions'&&options?.method==='POST')return Promise.resolve(new Response('{"error":"test_offline"}',{status:503,headers:{'Content-Type':'application/json'}}));
    return originalFetch(url,options);
  };document.getElementById('new-cwd').value=${JSON.stringify(f.stateDir)};`);
  await click('new-session-submit');
  await wait(`document.getElementById('new-session-status').textContent.includes('未找到创建记录')`);
  await shot('unknown');
  assert.equal(await evaluate(`document.documentElement.scrollWidth>innerWidth`), false);
  assert.deepEqual(await evaluate('window.__errors'), []);
  const evidence = { pass: true, width: 390, reducedHeight: 460, oneCreate: createCount === 1,
    oneWake: f.nativeSubmissions.length === 1, fieldColorsMatch: true, enterNextAndSubmit: true,
    closeAndReopenPending: true, reloadResumesProgress: true, recentDirectories: true,
    ambiguousFailureNotRetried: true, openTerminalDuringStartup: true, noPageOverflow: true };
  fs.writeFileSync('probe/evidence/create-wake-ui.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally { finishStart?.(); if (browser) await browser.close(); await f.stop(); }
