import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readSessionHistory, isAnswerRecord, historyRecordText } from '../src/history-reader.mjs';
import { createHistoryWindow, addHistoryPage } from '../public/history-window.js';
import { answerFixture } from './answer-fixture.mjs';
import { startTestPanel } from './helpers.mjs';

const strip = text => text.replace(/\x1b\[[0-9;]*m/g, '');
async function previous(pane, options) {
  let page, cursor = options.cursor;
  do {
    page = await readSessionHistory(pane, { ...options, cursor, answer: 'previous' });
    cursor = page.answer.nextCursor;
  } while (!page.answer.found && cursor);
  return page;
}

for (const agent of ['codex', 'claude']) {
  test(`${agent}: jump to complete answer start, page forward without gaps, repeat to earlier answer`, async t => {
    const fixture = await answerFixture();
    t.after(() => fixture.close());
    const options = { home: fixture.home, env: {}, lines: 40 }, pane = fixture.panes[agent];
    const page = await previous(pane, options);
    assert.equal(page.answer.found, true);
    assert.match(strip(page.text), /^ASSISTANT\nTEST ANSWER TWO line 0/);
    assert.ok(!page.text.includes('line 2399'));
    assert.ok(page.history.newerCursor);
    assert.equal(page.history.records[0].answerStart, true);
    const pieces = [page.text], window = createHistoryWindow();
    addHistoryPage(window, page);
    let cursor = page.history.newerCursor;
    while (cursor) {
      const next = await readSessionHistory(pane, { ...options, cursor });
      pieces.push(next.text);
      addHistoryPage(window, next, 'down');
      cursor = next.history.newerCursor;
      assert.equal(window.forwardCursor, cursor);
      assert.ok(window.pages.length <= 6);
    }
    const source = fixture.records[agent], index = source.findIndex(r => historyRecordText(r).includes('TEST ANSWER TWO line 0'));
    assert.equal(pieces.join(''), source.slice(index).map(historyRecordText).join(''));
    const old = await previous(pane, { ...options, cursor: page.history.records[0].previousCursor });
    assert.match(strip(old.text), /^ASSISTANT\nTEST ANSWER ONE/);
    assert.equal((await previous(pane, { ...options, cursor: old.history.records[0].previousCursor })).answer.found, false);
    const same = await previous(pane, { ...options, cursor: page.history.records[0].cursor });
    assert.equal(same.history.cursor, page.history.cursor, 'reading inside an answer returns to its beginning');
    await assert.rejects(readSessionHistory({ ...pane, terminal_id: 'replacement' },
      { ...options, cursor: page.history.cursor }), { code: 'history_changed' });
    await fs.appendFile(fixture.files[agent], JSON.stringify(agent === 'codex'
      ? { type: 'response_item', payload: { type: 'message', role: 'assistant', channel: 'final', content: 'TEST later append' } }
      : { type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: 'TEST later append' } }) + '\n');
    assert.deepEqual(await readSessionHistory(pane, { ...options, cursor: page.history.cursor }),
      { text: page.text, ansi: page.ansi, history: page.history }, 'forward cursor is frozen against later appends');
  });
}

test('answer detection skips commentary, hidden reasoning, tool blocks, sidechains and API errors', () => {
  const claude = { type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'TEST answer' }] } };
  assert.equal(isAnswerRecord(claude), true);
  for (const changed of [{ isSidechain: true }, { isMeta: true }, { isApiErrorMessage: true },
    { message: { ...claude.message, stop_reason: 'tool_use' } },
    { message: { ...claude.message, stop_reason: null } },
    { message: { ...claude.message, content: [{ type: 'tool_use', name: 'TEST' }] } },
    { message: { ...claude.message, content: [{ type: 'thinking', thinking: 'PRIVATE' }] } }]) {
    assert.equal(isAnswerRecord({ ...claude, ...changed }), false);
  }
  assert.equal(isAnswerRecord({ type: 'response_item', payload: { type: 'message', role: 'assistant', channel: 'commentary', content: 'TEST' } }), false);
  assert.equal(isAnswerRecord({ type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'commentary', content: 'TEST' } }), false);
  assert.equal(isAnswerRecord({ type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'final_answer', content: 'TEST' } }), true);
});

test('long searches are continued in bounded read-only batches instead of returning a false beginning', async t => {
  const fixture = await answerFixture();
  t.after(() => fixture.close());
  const metadata = Array.from({ length: 900 }, () => JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'not an answer' } })).join('\n');
  await fs.appendFile(fixture.files.codex, metadata + '\n');
  const options = { home: fixture.home, env: {}, answer: 'previous' };
  const first = await readSessionHistory(fixture.panes.codex, options);
  assert.equal(first.answer.found, false);
  assert.ok(first.answer.nextCursor);
  assert.match(strip((await previous(fixture.panes.codex, options)).text), /^ASSISTANT\nTEST ANSWER TWO line 0/);
});

test('authenticated answer endpoint checks identity and preserves local input and scroll', async t => {
  const fixture = await answerFixture(), panel = await startTestPanel({ label: 'answer-http' });
  t.after(async () => { await panel.stop(); await fixture.close(); });
  const previousHome = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(fixture.home, '.claude');
  t.after(() => { if (previousHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previousHome; });
  Object.assign(panel.mock.snapshot.panes.find(p => p.pane_id === 'w1:p2'), fixture.panes.claude);
  const url = `${panel.base}/api/panes/w1:p2/read?history=1&answer=previous&source=recent&terminalId=TEST-claude`;
  assert.equal((await fetch(url)).status, 401);
  const { cookie } = await panel.login();
  const response = await fetch(url, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).answer.found, true);
  assert.equal((await fetch(url.replace('TEST-claude', 'replacement'), { headers: { cookie } })).status, 409);
  assert.equal((await fetch(url.replace('answer=previous', 'answer=forged'), { headers: { cookie } })).status, 400);
  assert.equal((await fetch(url.replace('w1:p2', 'w1:p1').replace('TEST-claude', 'term_a'), { headers: { cookie } })).status, 409);
  for (const method of ['pane.send_keys', 'pane.send_text', 'pane.send_input', 'pane.scroll']) assert.equal(panel.mock.callsTo(method).length, 0);
});
