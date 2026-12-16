import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { RAW_PIPE, focusState, waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const config = loadConfig(), base = `http://127.0.0.1:${config.port}`, pipe = RAW_PIPE();
const before = await focusState(pipe);
const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: config.token || (await fs.readFile(config.tokenFile, 'utf8')).trim() }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie()[0].split(';')[0];
const session = await (await fetch(`${base}/api/session`, { headers: { cookie } })).json();
const evidence = { pass: false, https: Boolean(config.publicUrl), agents: [] };
let browser;
try {
  browser = await mobilePage(config.publicUrl || base, cookie, { timeoutMs: 20000 });
  const { page } = browser;
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 20000, label, 100);
  const verifyNativeRecord = async card => {
    const got = await pipe.call('pane.get', { pane_id: card.paneId }), pane = got.pane ?? got;
    const id = pane.agent_session.value;
    const directory = card.harness === 'claude'
      ? path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', pane.cwd.replace(/[^a-zA-Z0-9]/g, '-'))
      : path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions',
        ...new Date(Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16)).toISOString().slice(0, 10).split('-'));
    const filename = (await fs.readdir(directory)).find(name => name.endsWith(`${id}.jsonl`));
    assert.ok(filename, 'actual owning session file');
    const position = await evaluate(`(() => { const r=document.querySelector('.history-record');
      return {end:r.dataset.historyPosition,start:r.dataset.previousPosition};})()`);
    const decode = cursor => JSON.parse(Buffer.from(cursor, 'base64url').toString());
    const start = decode(position.start).before + 1, end = decode(position.end).before;
    const handle = await fs.open(path.join(directory, filename), 'r');
    try {
      const bytes = Buffer.alloc(end - start);
      await handle.read(bytes, 0, bytes.length, start);
      const record = JSON.parse(bytes.toString());
      assert.ok(!record.metadata?.compaction_output && !record.isCompactSummary && !record.isVisibleInTranscriptOnly,
        'answer is not a native-hidden compaction summary');
      const message = record.payload ?? record.message;
      assert.equal(message.role, 'assistant');
      if (card.harness === 'codex') {
        assert.ok(message.phase === 'final_answer' || message.channel === 'final', 'native Codex final tag, not just a matching UI label');
      } else assert.ok(['end_turn', 'max_tokens', 'stop_sequence'].includes(message.stop_reason), 'native Claude completed reply');
      return message.phase ?? message.channel ?? message.stop_reason;
    } finally { await handle.close(); }
  };
  const verifyCleanHistory = async () => {
    const result = await evaluate(`(() => {
      const text=document.getElementById('term').textContent;
      return {toolLabel:/^TOOL(?: |$)/m.test(text),
        context:/^# AGENTS\\.md instructions for |^<(?:environment_context|oai-mem-citation|system-reminder|local-command-caveat)>/m.test(text),
        records:document.querySelectorAll('.history-record').length};
    })()`);
    assert.equal(result.toolLabel, false, 'tool records are not expanded in the real mobile history');
    assert.equal(result.context, false, 'native-hidden context stays hidden in real mobile history');
    assert.ok(result.records > 0);
    return result.records;
  };
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const tap = async id => {
    const point = await evaluate(`(() => {const r=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  for (const harness of ['codex', 'claude']) {
    const candidates = session.view.agents.filter(card => !card.remote && card.harness === harness);
    candidates.sort((a, b) => Number(!['idle', 'done'].includes(a.status)) - Number(!['idle', 'done'].includes(b.status)));
    let chosen;
    for (const card of candidates.slice(0, 8)) {
      const selector = `[data-pane="${card.paneId}"]`;
      await wait(`document.querySelector(${JSON.stringify(selector)})`, `${harness} actual card`);
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
      await wait(`!document.getElementById('term').textContent.includes('正在加载输出')`, `${harness} current viewport`);
      await sleep(200);
      if (await evaluate(`!document.getElementById('previous-answer').hidden&&!document.getElementById('previous-answer').disabled`)) {
        chosen = card;
        break;
      }
      await evaluate(`document.getElementById('back').click()`);
    }
    assert.ok(chosen, `actual ${harness} session available without modifying a menu`);
    const draft = `TEST answer navigation ${harness} - not submitted`;
    await evaluate(`document.getElementById('input').value=${JSON.stringify(draft)};
      document.getElementById('input').dispatchEvent(new Event('input'))`);
    await tap('output-mode');
    await wait(`document.querySelector('.history-page')&&document.getElementById('more-lines').textContent!=='正在加载…'`, `${harness} clean recent history`);
    let visibleRecordsChecked = await verifyCleanHistory();
    if (await evaluate(`!document.getElementById('more-lines').disabled`)) {
      const old = await evaluate(`document.querySelector('.history-page').dataset.historyCursor`);
      await evaluate(`document.getElementById('more-lines').click()`);
      await wait(`document.querySelector('.history-page').dataset.historyCursor!==${JSON.stringify(old)}
        &&document.getElementById('more-lines').textContent!=='正在加载…'`, `${harness} clean older history`);
      visibleRecordsChecked += await verifyCleanHistory();
    }
    await tap('terminal-latest');
    await wait(`!document.querySelector('.history-page')`, `${harness} native viewport after history check`);
    const start = performance.now();
    await tap('previous-answer');
    await wait(`document.querySelector('.history-page')&&document.querySelector('[data-answer-start="true"]')
      &&document.getElementById('previous-answer').getAttribute('aria-busy')==='false'`, `${harness} actual answer beginning`);
    const first = await evaluate(`(() => {
      const r=document.querySelector('.history-record'),w=document.getElementById('term-wrap');
      return {cursor:document.querySelector('.history-page').dataset.historyCursor,answer:r.dataset.answerStart==='true',
        top:w.scrollTop,visible:r.getBoundingClientRect().top>=w.getBoundingClientRect().top-3,
        draft:document.getElementById('input').value,more:document.getElementById('more-lines').disabled};
    })()`);
    assert.equal(first.answer, true);
    assert.equal(first.visible, true);
    assert.ok(first.top < 4);
    assert.equal(first.draft, draft);
    const nativeFirstTag = await verifyNativeRecord(chosen);
    visibleRecordsChecked += await verifyCleanHistory();
    const durationMs = Math.round(performance.now() - start);
    await tap('previous-answer');
    await wait(`document.getElementById('previous-answer').getAttribute('aria-busy')==='false'
      &&(document.querySelector('.history-page').dataset.historyCursor!==${JSON.stringify(first.cursor)}
      ||document.getElementById('term-note').textContent.includes('没有更早'))`, `${harness} actual previous answer`);
    const nativePreviousTag = await verifyNativeRecord(chosen);
    visibleRecordsChecked += await verifyCleanHistory();
    await fs.mkdir('probe/evidence', { recursive: true });
    const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const screenshot = `probe/evidence/answers-deployed-${harness}.png`;
    await fs.writeFile(screenshot, Buffer.from(shot.data, 'base64'));
    evidence.agents.push({ harness, paneId: chosen.paneId, answerBeginning: true, repeatedPrevious: true, durationMs, nativeFirstTag, nativePreviousTag,
      draftPreserved: true, hiddenToolsAndContextAbsent: true, visibleRecordsChecked, screenshot });
    await tap('terminal-latest');
    await wait(`!document.querySelector('.history-page')`, `${harness} return to native viewport`);
    await evaluate(`document.getElementById('back').click()`);
  }
  assert.deepEqual(await evaluate(`window.__writes`), []);
  assert.deepEqual(await evaluate(`window.__errors`), []);
  const after = await focusState(pipe);
  if (after.layout !== before.layout) {
    const previous = new Map(JSON.parse(before.layout).map(layout => [layout.tab_id, layout]));
    const changed = JSON.parse(after.layout).filter(layout => JSON.stringify(previous.get(layout.tab_id)) !== JSON.stringify(layout));
    await fs.mkdir('probe/evidence', { recursive: true });
    const diagnostic = { before: { ...before, layout: undefined }, after: { ...after, layout: undefined },
      changes: changed.map(layout => ({ before: previous.get(layout.tab_id), after: layout })), browserWrites: await evaluate(`window.__writes`) };
    await fs.writeFile('probe/evidence/history-visibility-live-diagnostic.json', JSON.stringify(diagnostic, null, 2));
    console.error(JSON.stringify({ changedTabs: changed.map(layout => layout.tab_id) }));
  }
  assert.deepEqual(after, before, 'desktop focus, sessions and layout unchanged');
  const remote = session.view.agents.find(card => card.remote && card.sourceConnected && ['codex', 'claude', 'omp', 'pi'].includes(card.harness));
  if (remote) {
    let cursor;
    const pages = [];
    for (let index = 0; index < 4; index++) {
      const response = await fetch(`${base}/api/panes/${encodeURIComponent(remote.paneId)}/read?source=recent&history=1&lines=160&terminalId=${
        encodeURIComponent(remote.terminalId)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers: { cookie } });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assert.equal(payload.history.kind, 'session', 'cloud uses the same structured conversation filter');
      assert.ok(!/\x1b\[90mTOOL/.test(payload.text));
      pages.push({ chars: payload.text.length, records: payload.history.records.length });
      cursor = payload.history.nextCursor;
      if (!cursor || pages.some(page => page.chars > 0)) break;
    }
    evidence.remote = { pass: true, structuredHistory: true, noExpandedToolRecords: true, pages };
  }
  evidence.pass = true;
  evidence.noTerminalWrites = true;
  evidence.desktopPreserved = true;
  await fs.writeFile('probe/evidence/answers-deployed-live.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  await browser?.close();
}
