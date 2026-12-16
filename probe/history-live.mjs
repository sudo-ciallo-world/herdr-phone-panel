import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadConfig } from '../src/config.mjs';
import { RAW_PIPE, focusState, sleep, waitForAsync } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const config = loadConfig(), pipe = RAW_PIPE(), before = await focusState(pipe);
const base = `http://127.0.0.1:${config.port}`;
const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie()[0].split(';')[0];
const read = async (pane, cursor, lines = 160) => {
  const response = await fetch(`${base}/api/panes/${encodeURIComponent(pane.pane_id)}/read?source=recent&history=1&lines=${
    lines}&terminalId=${encodeURIComponent(pane.terminal_id)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
  { headers: { cookie }, signal: AbortSignal.timeout(20000) });
  const result = await response.json();
  assert.equal(response.status, 200, result.error);
  assert.ok(result.history, 'running service must provide actual history pagination');
  return result;
};
const evidence = {};
let workspace, browser;
try {
  const made = await pipe.call('workspace.create', { label: 'TEST-phone-history-pagination', focus: false });
  workspace = (made.workspace ?? made).workspace_id;
  const pane = await waitForAsync(async () => {
    const result = await pipe.call('session.snapshot');
    return (result.snapshot ?? result).panes.find(p => p.workspace_id === workspace);
  }, 10000, 'owned test terminal');
  await sleep(800);
  await pipe.call('pane.send_text', { pane_id: pane.pane_id,
    text: '1..1800 | ForEach-Object { Write-Output ("TEST PAGE " + $_) }' });
  await pipe.call('pane.send_keys', { pane_id: pane.pane_id, keys: ['enter'] });
  await waitForAsync(async () => {
    const result = await pipe.call('pane.read', { pane_id: pane.pane_id, source: 'visible', lines: 1000 });
    return (result.read ?? result).text.includes('TEST PAGE 1800');
  }, 15000, 'owned numbered terminal output');
  await sleep(200);
  const chunks = [], positions = [];
  let cursor;
  do {
    const page = await read(pane, cursor);
    assert.equal(page.history.kind, 'terminal');
    chunks.unshift(page.text);
    cursor = page.history.nextCursor;
    positions.push(page.text.length);
    assert.ok(positions.length < 40, 'native pagination must make progress');
  } while (cursor);
  const numbers = [...chunks.join('').matchAll(/^TEST PAGE (\d+)\s*$/gm)].map(match => Number(match[1]));
  assert.deepEqual(numbers, Array.from({ length: 1800 }, (_, n) => n + 1));
  const got = await pipe.call('pane.get', { pane_id: pane.pane_id });
  assert.equal((got.pane ?? got).scroll.offset_from_bottom, 0);
  evidence.native = { pass: true, actualHerdrRows: numbers.length, pages: positions.length,
    noGapsOrDuplicates: true, desktopScrollUnchanged: true, beginningReached: true };

  const raw = await pipe.call('session.snapshot'), snapshot = raw.snapshot ?? raw;
  const claude = snapshot.panes.find(p => p.pane_id === 'w8:pKF' && p.agent_session)
    ?? snapshot.panes.find(p => p.agent === 'claude' && p.agent_session);
  assert.ok(claude, 'live Claude history required');
  cursor = null;
  let lines = 0, pages = 0;
  const durations = [];
  do {
    const start = performance.now(), page = await read(claude, cursor);
    assert.equal(page.history.kind, 'session');
    durations.push(Math.round(performance.now() - start));
    lines += page.text.split('\n').length - 1;
    cursor = page.history.nextCursor;
    pages++;
  } while (cursor && lines <= 1500 && pages < 40);
  assert.ok(lines > 1000, 'real Claude history must cross the old limit');
  evidence.claude = { pass: true, paneId: claude.pane_id, loadedLines: lines, pages, durationsMs: durations };

  const session = await (await fetch(`${base}/api/session`, { headers: { cookie } })).json();
  const remote = session.view.agents.find(card => card.remote && card.sourceConnected && card.harness === 'omp');
  if (remote) {
    const start = performance.now();
    const first = await read({ pane_id: remote.paneId, terminal_id: remote.terminalId });
    const second = first.history.nextCursor
      ? await read({ pane_id: remote.paneId, terminal_id: remote.terminalId }, first.history.nextCursor) : null;
    evidence.remote = { pass: true, actualSavedSSH: true, pages: second ? 2 : 1,
      kind: first.history.kind, durationMs: Math.round(performance.now() - start) };
  }

  const browserBase = config.publicUrl || base;
  browser = await mobilePage(browserBase, cookie, { timeoutMs: 20000 });
  const { page } = browser;
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 15000, label, 80);
  await wait(`document.querySelector('[data-pane="${claude.pane_id}"]')`, 'deployed Claude card over HTTPS');
  await evaluate(`document.querySelector('[data-pane="${claude.pane_id}"]').click()`);
  await wait(`document.getElementById('stage') && !document.getElementById('stage').disabled`, 'deployed native viewport');
  await evaluate(`document.getElementById('input').value='TEST history validation - not sent';
    document.getElementById('input').dispatchEvent(new Event('input'));document.getElementById('output-mode').click()`);
  await wait(`document.querySelector('.history-page') && !document.getElementById('more-lines').disabled`, 'deployed first history page');
  for (let n = 0; n < 8; n++) {
    await sleep(470);
    const prior = await evaluate(`document.querySelector('.history-page').dataset.historyCursor`);
    await evaluate(`document.getElementById('term-wrap').scrollTop=0;
      document.getElementById('term-wrap').dispatchEvent(new WheelEvent('wheel',{deltaY:-120,cancelable:true,bubbles:true}));`);
    await wait(`document.querySelector('.history-page').dataset.historyCursor!==${JSON.stringify(prior)}
      && document.getElementById('more-lines').textContent!=='正在加载…'`, 'deployed continuous older history');
  }
  const state = await evaluate(`({
    pages:document.querySelectorAll('.history-page').length,
    draft:document.getElementById('input').value,
    limitWarning:/1000.*上限/.test(document.body.textContent),
    writes:window.__writes,
    errors:window.__errors
  })`);
  assert.ok(state.pages <= 6 && state.pages > 1);
  assert.equal(state.draft, 'TEST history validation - not sent');
  assert.equal(state.limitWarning, false);
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.errors, []);
  fs.mkdirSync('probe/evidence', { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync('probe/evidence/history-deployed-https.png', Buffer.from(shot.data, 'base64'));
  evidence.browser = { pass: true, https: Boolean(config.publicUrl), loadedAdditionalPages: 8,
    maxRenderedPages: 6, noExternalWrites: true, draftPreserved: true, no1000LimitWarning: true };
} finally {
  await browser?.close();
  if (workspace) await pipe.call('workspace.close', { workspace_id: workspace });
}
const after = await focusState(pipe);
for (const key of ['workspace', 'tab', 'pane']) assert.equal(after[key], before[key]);
assert.deepEqual(JSON.parse(after.layout).find(tab => tab.tab_id === before.tab),
  JSON.parse(before.layout).find(tab => tab.tab_id === before.tab));
evidence.focusAndActiveLayoutPreserved = true;
fs.mkdirSync('probe/evidence', { recursive: true });
fs.writeFileSync('probe/evidence/history-deployed-live.json', JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence));
