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
const fixture = await startTestPanel({ label: 'history-visibility-browser' });
const sources = {};
for (const [agent, id] of [['codex', 'w1:p1'], ['claude', 'w1:p2']]) {
  const pane = fixture.mock.snapshot.panes.find(p => p.pane_id === id);
  pane.agent_session = history.panes[agent].agent_session;
  pane.cwd = history.panes[agent].cwd;
  const record = (role, text, extra = {}) => agent === 'codex'
    ? { type: 'response_item', payload: { type: 'message', role, content: text, phase: role === 'assistant' ? 'final_answer' : undefined }, ...extra }
    : { type: role, message: { role, content: text, stop_reason: role === 'assistant' ? 'end_turn' : undefined }, ...extra };
  const hidden = agent === 'codex'
    ? { type: 'response_item', payload: { type: 'function_call_output', output: 'PRIVATE_TOOL_OUTPUT' } }
    : record('user', [{ type: 'tool_result', content: 'PRIVATE_TOOL_OUTPUT' }]);
  const many = Array.from({ length: 850 }, () => hidden);
  const context = record('user', '# AGENTS.md instructions for F:\\TEST\n\n<INSTRUCTIONS>\nPRIVATE_RULES\n</INSTRUCTIONS>');
  const second = record('user', '<environment_context>\nPRIVATE_ENV\n</environment_context>\nTEST visible question two');
  const final = record('assistant', 'TEST visible answer two\n<oai-mem-citation>\nPRIVATE_CITATION\n</oai-mem-citation>');
  sources[agent] = { hidden, records: [context, record('user', 'TEST visible question one'),
    record('assistant', 'TEST visible answer one'), ...many, record('user', 'PRIVATE_META', { isMeta: true }),
    second, final, record('assistant', 'PRIVATE_COMPACTION', { metadata: { compaction_output: true } }), ...many] };
  await fs.writeFile(history.files[agent], sources[agent].records.map(r => JSON.stringify(r)).join('\n') + '\n');
}
fixture.mock.setPaneText(() => 'TEST native viewport\n');
let browser;
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie);
  const { page } = browser;
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 15000, label, 70);
  await evaluate(`(() => {const original=window.fetch.bind(window);window.__historyPages=[];window.fetch=async(...args)=>{
    const response=await original(...args);if(String(args[0]).includes('history=1')){
      const data=await response.clone().json();window.__historyPages.push({text:data.text??'',next:Boolean(data.history?.newerCursor),
      older:Boolean(data.history?.hasMore),answer:!!data.answer});}return response;};})()`);
  const results = {};
  for (const [agent, paneId] of [['codex', 'w1:p1'], ['claude', 'w1:p2']]) {
    await wait(`document.querySelector('[data-pane="${paneId}"]')`, `${agent} card`);
    await evaluate(`document.querySelector('[data-pane="${paneId}"]').click()`);
    await wait(`document.getElementById('term').textContent.includes('TEST native viewport')`, 'native viewport');
    await evaluate(`document.getElementById('input').value='TEST draft kept';
      document.getElementById('input').dispatchEvent(new Event('input'));document.getElementById('output-mode').click()`);
    await wait(`document.getElementById('term').textContent.includes('TEST visible answer two')
      &&document.getElementById('more-lines').textContent!=='正在加载…'`, `${agent} hidden tail is skipped automatically`);
    assert.equal(await evaluate(`document.querySelectorAll('.history-page').length`), 1);
    assert.equal(await evaluate(`document.getElementById('term').textContent.includes('PRIVATE_')`), false);
    await evaluate(`document.getElementById('more-lines').click()`);
    await wait(`document.getElementById('term').textContent.includes('TEST visible answer one')
      &&document.getElementById('more-lines').textContent!=='正在加载…'`, `${agent} hidden middle is skipped automatically`);
    await evaluate(`document.getElementById('more-lines').click()`);
    await wait(`document.getElementById('more-lines').textContent==='已到记录开头'`, `${agent} hidden beginning`);
    assert.ok(await evaluate(`document.querySelectorAll('.history-page').length<=2`));
    assert.equal(await evaluate(`document.getElementById('term').textContent.includes('PRIVATE_')`), false);
    await evaluate(`document.getElementById('terminal-latest').click()`);
    await wait(`!document.querySelector('.history-page')`, 'return native');
    await evaluate(`document.getElementById('previous-answer').click()`);
    await wait(`document.querySelector('.history-record')?.textContent.startsWith('ASSISTANT\\nTEST visible answer two')
      &&document.getElementById('previous-answer').getAttribute('aria-busy')==='false'`, `${agent} latest clean answer`);
    await evaluate(`document.getElementById('previous-answer').click()`);
    await wait(`document.querySelector('.history-record')?.textContent.startsWith('ASSISTANT\\nTEST visible answer one')
      &&document.getElementById('previous-answer').getAttribute('aria-busy')==='false'`, `${agent} earlier clean answer`);
    await evaluate(`document.getElementById('term-wrap').dispatchEvent(new WheelEvent('wheel',{deltaY:120,cancelable:true,bubbles:true}))`);
    await wait(`document.getElementById('term').textContent.includes('TEST visible answer two')
      &&document.getElementById('more-lines').textContent!=='正在加载…'`, `${agent} forward hidden run skips automatically`);
    assert.ok(await evaluate(`document.querySelectorAll('.history-page').length<=2`));
    assert.equal(await evaluate(`document.getElementById('term').textContent.includes('PRIVATE_')`), false);
    assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST draft kept');
    const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fs.mkdir('probe/evidence', { recursive: true });
    const screenshot = `probe/evidence/history-visible-${agent}.png`;
    await fs.writeFile(screenshot, Buffer.from(shot.data, 'base64'));
    await evaluate(`document.getElementById('back').click()`);
    results[agent] = { hiddenTailSkipped: true, hiddenMiddleSkipped: true, hiddenBeginningSkipped: true,
      forwardSkipped: true, previousAnswerWorks: true, draftPreserved: true, screenshot };
  }
  // An entirely hidden log must finish, not spin or show its raw contents.
  await fs.writeFile(history.files.claude, Array.from({ length: 900 }, () => JSON.stringify(sources.claude.hidden)).join('\n') + '\n');
  await evaluate(`document.querySelector('[data-pane="w1:p2"]').click()`);
  await wait(`document.getElementById('term').textContent.includes('TEST native viewport')`, 'all hidden native');
  await evaluate(`document.getElementById('output-mode').click()`);
  await wait(`document.getElementById('term').textContent==='（暂无可显示的对话记录）'
    &&document.getElementById('more-lines').textContent==='已到记录开头'`, 'all hidden history finishes cleanly');
  await sleep(150);
  assert.equal(await evaluate(`window.__historyPages.some(p=>p.text.includes('PRIVATE_')||p.text.includes('TOOL'))`), false);
  assert.deepEqual(await evaluate(`window.__errors`), []);
  assert.deepEqual(await evaluate(`window.__writes`), []);
  for (const method of ['pane.send_keys', 'pane.send_text', 'pane.send_input', 'pane.scroll']) assert.equal(fixture.mock.callsTo(method).length, 0);
  const evidence = { pass: true, ...results, allHiddenFinishes: true, noHiddenContentInResponses: true, noTerminalWrites: true };
  await fs.writeFile('probe/evidence/history-visibility-browser.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  await browser?.close();
  await fixture.stop();
  await history.close();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
