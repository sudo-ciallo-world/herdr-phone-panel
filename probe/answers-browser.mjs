import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { answerFixture } from '../test/answer-fixture.mjs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const history = await answerFixture();
const savedEnv = { CODEX_HOME: process.env.CODEX_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
process.env.CODEX_HOME = path.join(history.home, '.codex');
process.env.CLAUDE_CONFIG_DIR = path.join(history.home, '.claude');
const fixture = await startTestPanel({ label: 'answer-browser' });
for (const [agent, id] of [['codex', 'w1:p1'], ['claude', 'w1:p2']]) {
  const pane = fixture.mock.snapshot.panes.find(p => p.pane_id === id);
  pane.agent_session = history.panes[agent].agent_session;
  pane.cwd = history.panes[agent].cwd;
}
fixture.mock.setPaneText(() => 'TEST current native viewport\n');
let browser;
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie);
  const { page } = browser;
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 12000, label, 70);
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const tap = async id => {
    await wait(`!document.getElementById(${JSON.stringify(id)}).disabled`, `${id} available`);
    const point = await evaluate(`(() => { const r=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const answerStart = text => `document.querySelector('.history-record')?.textContent.startsWith(${JSON.stringify(text)})
    && document.getElementById('previous-answer').getAttribute('aria-busy')==='false'`;
  const results = {};
  for (const [agent, pane] of [['codex', 'w1:p1'], ['claude', 'w1:p2']]) {
    await wait(`document.querySelector('[data-pane="${pane}"]')`, `${agent} card`);
    await evaluate(`document.querySelector('[data-pane="${pane}"]').click()`);
    await wait(`document.getElementById('term').textContent.includes('TEST current native viewport')`, `${agent} live frame`);
    await evaluate(`document.getElementById('input').value='TEST ${agent} draft - never sent';
      document.getElementById('input').dispatchEvent(new Event('input'))`);
    await tap('previous-answer');
    await wait(answerStart('ASSISTANT\nTEST ANSWER TWO line 0'), `${agent} long answer beginning`);
    assert.ok(await evaluate(`document.getElementById('term-wrap').scrollTop<4`));
    const cursor = await evaluate(`document.querySelector('.history-page').dataset.historyCursor`);
    await tap('previous-answer');
    await wait(answerStart('ASSISTANT\nTEST ANSWER ONE'), `${agent} repeat to earlier answer`);
    await tap('previous-answer');
    await wait(`document.getElementById('term-note').textContent.includes('没有更早')`, `${agent} true beginning`);
    await tap('terminal-latest');
    await wait(`!document.querySelector('.history-page')`, `${agent} native viewport return`);
    await tap('previous-answer');
    await wait(answerStart('ASSISTANT\nTEST ANSWER TWO line 0'), `${agent} long answer again`);
    for (let n = 0; n < 7; n++) {
      const tail = await evaluate(`document.querySelector('.history-page:last-child').dataset.historyCursor`);
      await evaluate(`(() => {const w=document.getElementById('term-wrap');w.scrollTop=w.scrollHeight;w.dispatchEvent(new Event('scroll'));})()`);
      await wait(`document.querySelector('.history-page:last-child').dataset.historyCursor!==${JSON.stringify(tail)}
        && document.getElementById('more-lines').textContent!=='正在加载…'`, `${agent} forward continuation ${n}`);
      await sleep(100);
    }
    assert.ok(await evaluate(`document.querySelectorAll('.history-page').length<=6`));
    assert.ok(!(await evaluate(`document.getElementById('term').textContent.includes('TEST ANSWER TWO line 0')`)));
    await tap('previous-answer');
    await wait(answerStart('ASSISTANT\nTEST ANSWER TWO line 0'), `${agent} reading position returns to same answer start`);
    assert.equal(await evaluate(`document.querySelector('.history-page').dataset.historyCursor`), cursor);
    assert.equal(await evaluate(`document.getElementById('input').value`), `TEST ${agent} draft - never sent`);
    results[agent] = { touch: true, answerBeginning: true, repeatedPrevious: true, earliest: true,
      longAnswerForward: true, readingPosition: true, draftPreserved: true };
    await tap('terminal-latest');
    await wait(`!document.querySelector('.history-page')`, 'live viewport');
    await evaluate(`document.getElementById('back').click()`);
  }
  // A late answer search must not replace the Agent opened after it.
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await wait(`document.getElementById('term').textContent.includes('TEST current native viewport')`, 'race live viewport');
  await evaluate(`(() => {const original=window.fetch.bind(window);let delay=true;window.fetch=async(...args)=>{
    const response=await original(...args);if(delay&&String(args[0]).includes('answer=previous')){
      delay=false;window.__held=true;await new Promise(resolve=>window.__release=resolve);}return response;};
    document.getElementById('previous-answer').click();})()`);
  await wait(`window.__held`, 'held answer request');
  await evaluate(`document.getElementById('back').click();document.querySelector('[data-pane="w1:p2"]').click()`);
  await wait(`document.getElementById('term').textContent.includes('TEST current native viewport')`, 'other Agent live frame');
  await evaluate(`window.__release()`);
  await sleep(200);
  assert.ok(!(await evaluate(`document.querySelector('.history-page')!==null`)));
  assert.equal(await evaluate(`document.getElementById('previous-answer').disabled`), false);
  const screenshots = [];
  for (const [width, height] of [[393, 852], [320, 568], [390, 420], [1280, 800]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await sleep(100);
    const layout = await evaluate(`(() => {
      document.getElementById('question-shortcut').hidden=false;
      const w=document.getElementById('term-wrap').getBoundingClientRect(),c=document.getElementById('composer').getBoundingClientRect(),
        buttons=[...document.querySelectorAll('.terminal-toolbar button')].filter(b=>!b.hidden).map(b=>b.getBoundingClientRect());
      return {doc:document.documentElement.scrollWidth,width:innerWidth,height:w.height,
        noOverlap:w.bottom<=c.top,touchSize:buttons.every(b=>b.height>=44),
        fit:buttons.every((b,i)=>b.left>=0&&b.right<=innerWidth&&(!i||b.left>=buttons[i-1].right))};
    })()`);
    assert.ok(layout.doc <= layout.width && layout.height > 60 && layout.noOverlap && layout.touchSize && layout.fit, JSON.stringify(layout));
    const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = `probe/evidence/answers-${width}x${height}.png`;
    await fs.mkdir('probe/evidence', { recursive: true });
    await fs.writeFile(file, Buffer.from(shot.data, 'base64'));
    screenshots.push(file);
  }
  for (const method of ['pane.send_keys', 'pane.send_text', 'pane.send_input', 'pane.scroll']) assert.equal(fixture.mock.callsTo(method).length, 0);
  assert.deepEqual(await evaluate(`window.__errors`), []);
  const evidence = { pass: true, ...results, staleSearchDiscarded: true, noTerminalWrites: true, screenshots };
  await fs.writeFile('probe/evidence/answers-browser.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} catch (error) {
  if (browser) {
    const state = await browser.page.send('Runtime.evaluate', { expression: `JSON.stringify({
      text:document.getElementById('term').textContent.slice(0,500), note:document.getElementById('term-note').textContent,
      top:document.getElementById('term-wrap').scrollTop, busy:document.getElementById('previous-answer').outerHTML,
      records:[...document.querySelectorAll('[data-history-position]')].slice(0,3).map(r=>({
        text:r.textContent.slice(0,80),top:r.getBoundingClientRect().top,bottom:r.getBoundingClientRect().bottom,
        answer:r.dataset.answerStart,cursor:r.dataset.historyPosition})),errors:window.__errors})`, returnByValue: true });
    console.error(state.result.value);
  }
  throw error;
} finally {
  await browser?.close();
  await fixture.stop();
  await history.close();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
