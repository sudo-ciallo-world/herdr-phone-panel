import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readSessionHistory, historyRecordText } from '../src/history-reader.mjs';
import { createHistoryWindow, addHistoryPage, HISTORY_WINDOW_PAGES } from '../public/history-window.js';
import { startTestPanel } from './helpers.mjs';
import { RemoteMachines } from '../src/remote-machines.mjs';
import { fixtureSnapshot } from './mock-herdr.mjs';

const strip = text => text.replace(/\x1b\[[0-9;]*m/g, '');

async function sessionFixture(t, records) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'phone-history-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const directory = path.join(home, '.omp', 'agent', 'sessions', 'test');
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, 'owned.jsonl');
  await fs.writeFile(file, records.map(record => JSON.stringify(record)).join('\n') + '\n');
  const pane = { terminal_id: 'TEST-history', agent: 'omp',
    agent_session: { agent: 'omp', kind: 'path', value: file } };
  return { home, file, pane };
}

test('session history pages beyond 1000 lines without losing, duplicating or reordering text', async t => {
  const records = Array.from({ length: 430 }, (_, i) => ({ type: 'message',
    message: { role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `TEST ${i} 中文\nline ${i}` }] } }));
  const { home, pane, file } = await sessionFixture(t, records);
  const pages = [];
  let cursor, first, visited = new Set();
  do {
    const page = await readSessionHistory(pane, { home, env: {}, cursor, lines: 37 });
    assert.ok(page.text.split('\n').length <= 38);
    assert.ok(!visited.has(page.history.cursor), 'cursor must make progress');
    visited.add(page.history.cursor);
    pages.unshift(page.text);
    first ??= page;
    cursor = page.history.nextCursor;
  } while (cursor);
  assert.equal(pages.join(''), records.map(historyRecordText).join(''));
  assert.ok(pages.join('').split('\n').length > 1000);
  await fs.appendFile(file, JSON.stringify({ type: 'message', message: { role: 'user', content: 'NEW AFTER SNAPSHOT' } }) + '\n');
  assert.deepEqual(await readSessionHistory(pane, { home, env: {}, cursor: first.history.cursor, lines: 37 }), first);
  await assert.rejects(readSessionHistory({ ...pane, terminal_id: 'replacement' },
    { home, env: {}, cursor: first.history.cursor }), { code: 'history_changed' });
});

test('large individual messages continue across pages including UTF-8 and surrogate pairs', async t => {
  const text = Array.from({ length: 1200 }, (_, i) => `${i} 中文 😀 ${'text '.repeat(60)}`).join('\n');
  const record = { type: 'message', message: { role: 'assistant', content: text } };
  const { home, pane } = await sessionFixture(t, [record]);
  const chunks = [];
  let cursor;
  do {
    const page = await readSessionHistory(pane, { home, env: {}, cursor, lines: 200 });
    chunks.unshift(page.text);
    cursor = page.history.nextCursor;
  } while (cursor);
  assert.equal(chunks.join(''), historyRecordText(record));
  assert.ok(chunks.length > 6);
});

test('long unbroken messages are paged without a total character cap or broken UTF-16', async t => {
  const record = { type: 'message', message: { role: 'user', content: '中文😀'.repeat(80000) } };
  const { home, pane } = await sessionFixture(t, [record]);
  const chunks = [];
  let cursor;
  do {
    const page = await readSessionHistory(pane, { home, env: {}, cursor });
    assert.ok(page.text.length <= 96000);
    assert.ok(!/^[\uDC00-\uDFFF]/.test(page.text));
    chunks.unshift(page.text);
    cursor = page.history.nextCursor;
  } while (cursor);
  assert.equal(chunks.join(''), historyRecordText(record));
});

test('formatters read public Claude, Codex and OMP messages, not hidden reasoning or duplicate events', () => {
  assert.match(strip(historyRecordText({ type: 'assistant', message: { role: 'assistant',
    content: [{ type: 'thinking', thinking: 'PRIVATE' }, { type: 'text', text: 'Claude answer' }] } })), /ASSISTANT\nClaude answer/);
  assert.match(strip(historyRecordText({ type: 'response_item', payload: { type: 'message',
    role: 'assistant', channel: 'final', content: [{ type: 'output_text', text: 'Codex answer' }] } })), /Codex answer/);
  assert.equal(historyRecordText({ type: 'response_item', payload: { type: 'message',
    role: 'assistant', channel: 'analysis', content: [{ type: 'output_text', text: 'PRIVATE' }] } }), '');
  assert.equal(historyRecordText({ type: 'event_msg', payload: { type: 'agent_message', message: 'duplicate' } }), '');
  assert.equal(historyRecordText({ type: 'message', message: { role: 'system', content: 'PRIVATE' } }), '');
});

test('session paths outside the owning agent history root cannot be read', async t => {
  const { home, pane, file } = await sessionFixture(t, []);
  const outside = path.join(home, 'outside.jsonl');
  await fs.copyFile(file, outside);
  assert.equal(await readSessionHistory({ ...pane, agent_session: { ...pane.agent_session, value: outside } },
    { home, env: {} }), null);
});

test('mobile history retains only a nearby window and can reload discarded pages in both directions', () => {
  const window = createHistoryWindow();
  const page = n => ({ text: `TEST ${n}`, history: { cursor: `self-${n}`, nextCursor: `self-${n + 1}`, hasMore: true } });
  for (let n = 0; n < 80; n++) addHistoryPage(window, page(n));
  assert.equal(window.pages.length, HISTORY_WINDOW_PAGES);
  assert.equal(window.newer.at(-1), 'self-73');
  addHistoryPage(window, page(73), 'down');
  assert.deepEqual(window.pages.map(p => p.text), [78, 77, 76, 75, 74, 73].map(n => `TEST ${n}`));
  assert.equal(window.nextCursor, 'self-79');
  addHistoryPage(window, page(79));
  assert.deepEqual(window.pages.map(p => p.text), [79, 78, 77, 76, 75, 74].map(n => `TEST ${n}`));
  assert.equal(window.newer.at(-1), 'self-73');
});

test('HTTP history pages traverse full retained terminal rows and reject stale identities', async t => {
  const fixture = await startTestPanel({ label: 'history-pages' });
  t.after(() => fixture.stop());
  const pane = fixture.mock.snapshot.panes.find(p => p.pane_id === 'w1:p2');
  pane.scroll = { offset_from_bottom: 0, max_offset_from_bottom: 1550, viewport_rows: 50 };
  const rows = Array.from({ length: 1600 }, (_, n) => `TEST native row ${n + 1}`);
  fixture.mock.setPaneText(params => params.source === 'visible' ? rows.slice(-50).join('\n')
    : params.source === 'all' ? rows.join('\n') : rows.slice(-params.lines).join('\n'));
  const { cookie } = await fixture.login();
  const read = (cursor, terminalId = pane.terminal_id) => fetch(`${fixture.base}/api/panes/w1:p2/read?history=1&source=recent&lines=160&terminalId=${
    terminalId}${cursor ? `&cursor=${cursor}` : ''}`, { headers: { cookie } });
  assert.equal((await read(null, 'replacement')).status, 409);
  assert.equal((await read('not-json')).status, 409);
  const chunks = [];
  let cursor;
  do {
    const response = await read(cursor);
    assert.equal(response.status, 200);
    const page = await response.json();
    assert.ok(page.text.split('\n').length <= 161);
    chunks.unshift(page.text);
    cursor = page.history.nextCursor;
  } while (cursor);
  assert.equal(chunks.join(''), rows.join('\n') + '\n');
  assert.equal(fixture.mock.callsTo('pane.scroll').length, 0, 'reading history must not move desktop scroll position');
  assert.equal(fixture.mock.callsTo('pane.send_input').length, 0);
  assert.equal(fixture.mock.callsTo('pane.send_keys').length, 0);
});

test('remote history stays scoped to the saved machine and exact terminal with bounded SSH slots', async () => {
  const machine = '16427ed4b26de74dae5b14e86691dd42', calls = [], snapshot = fixtureSnapshot();
  const remote = new RemoteMachines({ ids: [machine], colorMap: { colors: new Map() },
    runner: async args => args[0] === 'machine' ? JSON.stringify([{ id: machine, enabled: true, target: 'TEST-host' }])
      : JSON.stringify({ result: snapshot }),
    historyRunner: async (...args) => { calls.push(args); return { text: 'TEST history', history: { hasMore: false } }; } });
  try {
    const id = `r:${machine}:w1:p1`, terminalId = `r:${machine}:term_a`;
    assert.equal((await remote.history(id, { terminalId, lines: 160 })).text, 'TEST history');
    assert.deepEqual(calls[0].slice(0, 4), ['TEST-host', 'w1:p1', 'term_a', { cursor: undefined, lines: 160 }]);
    await assert.rejects(remote.history(id, { terminalId: 'replacement', lines: 160 }), { code: 'pane_replaced' });
    remote.active = 2;
    await assert.rejects(remote.history(id, { terminalId, lines: 160 }), { code: 'remote_busy' });
    assert.equal(calls.length, 1);
  } finally { remote.close(); }
});
