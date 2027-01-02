import test from 'node:test';
import assert from 'node:assert/strict';
import { scrollDirection, setupTerminalScroll, isAnsiTableLine } from '../public/terminal-scroll.js';
import { performTerminalAction, validTerminalAction } from '../src/terminal-actions.mjs';
import { terminalActions, claudeAnswerStarts } from '../public/terminal-actions.js';
import { claudeComposer } from '../public/terminal-context.js';
import { startTestPanel } from './helpers.mjs';
import { RemoteMachines } from '../src/remote-machines.mjs';
import { fixtureSnapshot } from './mock-herdr.mjs';

const bottom = 'TEST latest\n› kept draft\n\n  probe · Context 80% left';
const paused = 'TEST earlier\n\n  ↓ Back to bottom · esc\n\n› kept draft\n\n  probe · Context 80% left';

test('scroll edges distinguish native movement, horizontal swipes and small noise', () => {
  const start = { top: 0, height: 300, total: 900 };
  assert.equal(scrollDirection({ ...start, dx: 0, dy: -60 }), 'up');
  assert.equal(scrollDirection({ ...start, dx: 80, dy: -40 }), null);
  assert.equal(scrollDirection({ ...start, dx: 0, dy: -5 }), null);
  assert.equal(scrollDirection({ ...start, top: 80, dx: 0, dy: -60 }), null);
  assert.equal(scrollDirection({ ...start, top: 600, dx: 0, dy: 60 }), 'down');
});

test('touch gestures retain their pane identity and never hijack long press or selection', t => {
  const listeners = new Map(), writes = [];
  let identity = 'a', selection = false;
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const element = { scrollTop: 0, clientHeight: 300, scrollHeight: 900,
    addEventListener: (name, handler) => listeners.set(name, handler) };
  setupTerminalScroll({ element, capture: () => identity, current: id => id === identity,
    enabled: () => true, selected: () => selection, navigate: (...args) => writes.push(args), changed: () => {} });
  const touch = y => ({ touches: [{ clientX: 10, clientY: y }], target: { closest: () => null } });
  listeners.get('touchstart')(touch(100));
  listeners.get('touchmove')({ ...touch(180), cancelable: true, preventDefault() {} });
  identity = 'b';
  listeners.get('touchend')();
  assert.deepEqual(writes, []);
  selection = false;
  listeners.get('touchstart')(touch(100));
  now += 500;
  listeners.get('touchmove')(touch(180));
  listeners.get('touchend')();
  assert.deepEqual(writes, [], 'stationary long press stays with native selection');
  selection = true;
  listeners.get('touchstart')(touch(100));
  listeners.get('touchmove')(touch(180));
  listeners.get('touchend')();
  assert.deepEqual(writes, []);
});

test('upward scroll near the edge prefetches history without hijacking selection or ordinary scrolling', t => {
  const listeners = new Map(), navigations = [];
  let selection = false, now = 1000;
  t.mock.method(Date, 'now', () => now);
  const element = { scrollTop: 400, clientHeight: 300, scrollHeight: 2000,
    addEventListener: (name, listener) => listeners.set(name, listener) };
  setupTerminalScroll({ element, capture: () => 'TEST-pane', current: () => true, enabled: () => true,
    selected: () => selection, navigate: direction => navigations.push(direction), changed: () => {},
    prefetch: direction => direction === 'up' });
  element.scrollTop = 200;
  listeners.get('scroll')();
  assert.deepEqual(navigations, []);
  element.scrollTop = 120;
  listeners.get('scroll')();
  assert.deepEqual(navigations, ['up']);
  now += 500;
  selection = true;
  element.scrollTop = 20;
  listeners.get('scroll')();
  assert.deepEqual(navigations, ['up']);
  selection = false;
  element.scrollTop = 1700;
  listeners.get('scroll')();
  assert.deepEqual(navigations, ['up']);
});

test('selection appearing during a touch cancels edge capture before moving a handle', () => {
  const listeners = new Map(), writes = [];
  let selection = false, intercepted = false;
  const element = { scrollTop: 0, clientHeight: 300, scrollHeight: 900,
    addEventListener: (name, handler) => listeners.set(name, handler) };
  setupTerminalScroll({ element, capture: () => 'TEST-pane', current: () => true,
    enabled: () => true, selected: () => selection, navigate: (...args) => writes.push(args), changed: () => {} });
  const touch = y => ({ touches: [{ clientX: 10, clientY: y }], target: { closest: () => null } });
  listeners.get('touchstart')(touch(100));
  selection = true;
  listeners.get('touchmove')({ ...touch(180), cancelable: true, preventDefault() { intercepted = true; } });
  selection = false;
  listeners.get('touchend')();
  assert.equal(intercepted, false);
  assert.deepEqual(writes, []);
});

test('remote scroll shares the existing two-connection limit and stops with the owner', async () => {
  let release;
  const remote = new RemoteMachines({ scrollRunner: () => new Promise(resolve => { release = resolve; }) });
  try {
    const card = { paneId: 'w1:p1', terminalId: 'term_a' };
    const pending = remote.invokeScroll({ target: 'TEST-host' }, card, 'page', 'up');
    assert.equal(remote.active, 1);
    remote.active = 2;
    await assert.rejects(remote.invokeScroll({ target: 'TEST-host' }, card, 'page', 'down'), { code: 'remote_busy' });
    remote.active = 1;
    release();
    await pending;
    assert.equal(remote.active, 0);
    remote.close();
    await assert.rejects(remote.invokeScroll({ target: 'TEST-host' }, card, 'page', 'up'), { code: 'remote_unavailable' });
  } finally { remote.close(); }
});

test('Codex pages use fixed PageUp/PageDown transport and preserve typed drafts', async () => {
  const writes = [];
  for (const direction of ['up', 'down']) {
    await performTerminalAction({ action: { kind: 'scroll', direction }, harness: 'codex',
      verify: async () => {}, read: async () => ({ text: bottom }),
      page: async value => writes.push(value), send: async () => assert.fail('not an ordinary key') });
  }
  assert.deepEqual(writes, ['up', 'down']);
  assert.equal(validTerminalAction({ kind: 'scroll', direction: 'left', text: '\x03' }), false);
  for (const text of ['unknown screen', 'Select Model\n› 1. test\nenter select · esc back']) {
    await assert.rejects(performTerminalAction({ action: { kind: 'scroll', direction: 'up' }, harness: 'codex',
      verify: async () => {}, read: async () => ({ text }), page: async () => assert.fail('unsafe page') }),
    { code: 'terminal_scroll_unavailable' });
  }
});

test('parked Codex retains its full-screen history navigation and latest control', async () => {
  assert.ok(terminalActions(paused, 'parked-codex').latest);
  const writes = [];
  await performTerminalAction({ action: { kind: 'scroll', direction: 'up' }, harness: 'parked-codex',
    verify: async () => {}, read: async () => ({ text: paused }), page: async direction => writes.push(direction) });
  assert.deepEqual(writes, ['up']);
});

test('native terminal history pages the full scrollback and latest does not send Esc', async () => {
  let offset = 50;
  const offsets = [];
  const common = { harness: 'omp', verify: async () => {}, read: async () => ({ text: 'TEST OMP output' }),
    position: async () => ({ offset_from_bottom: offset, max_offset_from_bottom: 12000, viewport_rows: 40 }),
    scroll: async value => { offset = value; offsets.push(value); }, send: async () => assert.fail('must not send keys') };
  for (const direction of ['up', 'down']) await performTerminalAction({ ...common, action: { kind: 'scroll', direction } });
  await performTerminalAction({ ...common, action: { kind: 'latest' } });
  assert.deepEqual(offsets, [89, 50, 0]);
});

test('scroll API checks identity, menus, request validation and its isolated raw capability', async t => {
  const fixture = await startTestPanel({ label: 'scroll-api' });
  t.after(() => fixture.stop());
  const { cookie } = await fixture.login();
  const post = body => fetch(`${fixture.base}/api/panes/w1:p1/action`, {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  fixture.mock.setPaneText(bottom);
  const body = { terminalId: 'term_a', action: { kind: 'scroll', direction: 'up' } };
  assert.equal((await post({ ...body, terminalId: 'replacement' })).status, 409);
  assert.equal((await post({ ...body, action: { kind: 'scroll', direction: 'sideways' } })).status, 400);
  assert.equal((await post(body)).status, 200);
  assert.deepEqual(fixture.mock.callsTo('pane.send_text').map(c => c.params.text), ['\x1b[5~']);
  fixture.mock.setPaneText('Select Model\n› 1. test\nenter select · esc back');
  assert.equal((await post(body)).status, 409);
  assert.equal(fixture.mock.callsTo('pane.send_text').length, 1);
  fixture.mock.snapshot.panes[0].scroll = { offset_from_bottom: 0, max_offset_from_bottom: 9000, viewport_rows: 30 };
  fixture.mock.setPaneText(bottom);
  assert.equal((await post(body)).status, 200);
  assert.equal(fixture.mock.callsTo('pane.scroll').at(-1).params.offset_from_bottom, 29);
  const frame = await (await fetch(`${fixture.base}/api/panes/w1:p1/read?source=visible`, { headers: { cookie } })).json();
  assert.equal(frame.scroll.offset_from_bottom, 29);
  assert.equal((await post({ terminalId: 'term_a', action: { kind: 'latest' } })).status, 200);
  assert.equal(fixture.mock.callsTo('pane.scroll').at(-1).params.offset_from_bottom, 0);
  assert.equal(fixture.mock.callsTo('pane.send_keys').length, 0);
});

test('remote scrolling uses the saved machine and exact terminal, never local input', async () => {
  const machine = '16427ed4b26de74dae5b14e86691dd42', writes = [];
  const snapshot = fixtureSnapshot();
  const remote = new RemoteMachines({ ids: [machine], colorMap: { colors: new Map() },
    runner: async args => args[0] === 'machine'
      ? JSON.stringify([{ id: machine, enabled: true, target: 'TEST-host' }])
      : args[2] === 'api' ? JSON.stringify({ result: snapshot }) : bottom,
    scrollRunner: async (...args) => writes.push(args.slice(0, 5)) });
  try {
    const id = `r:${machine}:w1:p1`, terminal = `r:${machine}:term_a`;
    await remote.write(id, terminal, 'action', { kind: 'scroll', direction: 'up' });
    assert.deepEqual(writes, [['TEST-host', 'w1:p1', 'term_a', 'page', 'up']]);
    snapshot.panes[0].scroll = { offset_from_bottom: 40, max_offset_from_bottom: 500, viewport_rows: 30 };
    await remote.write(id, terminal, 'action', { kind: 'latest' });
    assert.deepEqual(writes.at(-1), ['TEST-host', 'w1:p1', 'term_a', 'scroll', 0]);
    await assert.rejects(remote.write(id, 'replaced', 'action', { kind: 'scroll', direction: 'up' }), { code: 'pane_replaced' });
    assert.equal(writes.length, 2);
  } finally { remote.close(); }
});

test('full-screen Claude pages its own transcript and returns with Ctrl+End', async () => {
  const rule = '─'.repeat(60);
  const composer = `TEST answer\n${rule}\n❯ \n${rule}\n  status line`;
  const scrolled = `TEST older answer\n            Jump to bottom (ctrl+End) ↓\n${rule}\n❯ \n${rule}\n  status line`;
  const dialog = `TEST\n${rule}\n Do you want to proceed?\n❯ 1. Yes\n  2. No\n${rule}`;
  assert.equal(claudeComposer(composer), true);
  assert.equal(claudeComposer(dialog), false);
  assert.equal(terminalActions(composer, 'claude').latest, null);
  assert.equal(terminalActions(scrolled, 'claude').latest.label, '回到最新');
  const mixed = `TEST answer
  Ran 3 shell commands            1 new message (ctrl+End) ↓
${rule}
❯ 
${rule}
  status line`;
  assert.equal(terminalActions(mixed, 'claude').latest.label, '回到最新');
  assert.equal(terminalActions(mixed, 'claude').latest.line, null, 'the shared transcript row must stay visible');
  assert.equal(terminalActions(`TEST quoting (ctrl+End) ↓
${rule}
❯ 
${rule}`, 'claude').latest, null);
  const writes = [];
  const common = { harness: 'claude', verify: async () => {}, page: async value => writes.push(value),
    send: async () => assert.fail('Claude paging must not send ordinary keys') };
  await performTerminalAction({ ...common, action: { kind: 'scroll', direction: 'up' }, read: async () => ({ text: composer }) });
  await performTerminalAction({ ...common, action: { kind: 'latest' }, read: async () => ({ text: scrolled }) });
  assert.deepEqual(writes, ['up', 'bottom']);
  await assert.rejects(performTerminalAction({ ...common, action: { kind: 'scroll', direction: 'up' },
    read: async () => ({ text: dialog }) }), { code: 'terminal_scroll_unavailable' });
});

test('full-screen Claude answer starts: flush-left final text after the last ● block', () => {
  const rule = '─'.repeat(40);
  const frame = [
    '❯ pinned prompt',
    '  continuation of an older turn',
    '',
    '✻ Worked for 3m 2s · done 15:00',
    '',
    '❯ second question',
    '  wrapped prompt row',
    '',
    '● Checking the logs first.',
    '  wrapped note row',
    '',
    '● Bash(ls)',
    '  ⎿  file.txt',
    'Second answer starts here.',
    '  • indented bullet',
    'more answer',
    '',
    '✻ Cooked for 9s · done 15:10',
    '',
    '❯ third question',
    '',
    'Third answer, no tools.',
    '',
    '※ recap: away summary',
    rule, '❯ ', rule,
  ];
  const limit = frame.length - 3;
  assert.deepEqual(claudeAnswerStarts(frame, { limit, live: true }), [13, 21]);
  // Scrolled up: the end of the transcript is not in view, the idle turn is open.
  assert.deepEqual(claudeAnswerStarts(frame, { limit, live: false }), [13]);
  // A turn still running (spinner) has no final answer yet.
  const busy = [...frame.slice(0, 22), '✶ Sautéing… (12s · ↓ 1k tokens)', rule, '❯ ', rule];
  assert.deepEqual(claudeAnswerStarts(busy, { limit: busy.length - 3, live: true }), [13]);
  // A turn whose start is above the frame is unknown until paged further.
  assert.deepEqual(claudeAnswerStarts(['tail of an answer', '✻ Worked for 1s · done 1:00'], { live: false }), []);
});

test('smooth wheel scrolling calibrates ticks for agy, claude and codex and agy latest scrolls down without Esc', async () => {
  const rule = '─'.repeat(40);
  const agyLive = `TEST reply\n${rule}\n>\n${rule}\nX:\\projects\\debug+dev · Gemini Neon`;
  const agyScrolled = `TEST older reply\n       ↓ 15 lines\n${rule}\n>\n${rule}\nX:\\projects\\debug+dev · Gemini Neon`;
  assert.equal(terminalActions(agyLive, 'agy').latest, null);
  assert.deepEqual(terminalActions(agyScrolled, 'agy').latest, { line: null, label: '回到最新', lines: 15 });

  const calls = [];
  let agyReadCount = 0;
  const agyResult = await performTerminalAction({
    action: { kind: 'scroll', direction: 'up', lines: 12 }, harness: 'agy', wait: async () => {},
    verify: async () => {}, read: async () => ({ text: agyReadCount++ === 0 ? agyLive : agyScrolled }),
    wheel: async (dir, ticks) => calls.push(['agy', dir, ticks]),
    send: async () => assert.fail('must not send ordinary keys'),
  });
  assert.equal(agyResult.frame.text, agyScrolled);
  await performTerminalAction({
    action: { kind: 'scroll', direction: 'up', lines: 10 }, harness: 'claude', wait: async () => {},
    verify: async () => {}, read: async () => ({ text: `TEST\n${rule}\n❯ \n${rule}\n  status` }),
    wheel: async (dir, ticks) => calls.push(['claude', dir, ticks]),
    send: async () => assert.fail('must not send ordinary keys'),
  });
  await performTerminalAction({
    action: { kind: 'scroll', direction: 'down', lines: 6 }, harness: 'codex', wait: async () => {},
    verify: async () => {}, read: async () => ({ text: bottom }),
    wheel: async (dir, ticks) => calls.push(['codex', dir, ticks]),
    send: async () => assert.fail('must not send ordinary keys'),
  });
  assert.deepEqual(calls, [['agy', 'up', 4], ['claude', 'up', 5], ['codex', 'down', 6]]);

  // Continuous touchmove streaming emits lines live before touchend and stops iOS bounce.
  const listeners = new Map(), streamed = [];
  let prevented = 0;
  const element = { scrollTop: 0, clientHeight: 400, scrollHeight: 900,
    addEventListener: (name, handler) => listeners.set(name, handler) };
  setupTerminalScroll({ element, capture: () => 'p1', current: () => true, enabled: () => true,
    selected: () => false, navigate: () => assert.fail('stream mode handles touch'),
    stream: (lines, op) => streamed.push([lines, op]), changed: () => {} });
  const ev = (x, y) => ({ touches: [{ clientX: x, clientY: y }], target: { closest: () => null },
    cancelable: true, preventDefault() { prevented += 1; } });
  listeners.get('touchstart')(ev(50, 100));
  listeners.get('touchmove')(ev(50, 108)); // 8px -> immediately prevented, no rubber-band
  listeners.get('touchmove')(ev(50, 130)); // +22px -> total 30px -> emits >= 1 line live
  listeners.get('touchmove')(ev(50, 166)); // +36px -> emits 2 more lines live BEFORE touchend
  assert.ok(prevented >= 3, 'prevents iOS rubber-band from the first edge move');
  assert.ok(streamed.length >= 2, 'streams lines continuously during touchmove');
  assert.ok(streamed.every(([n, op]) => n > 0 && op === 'p1'));
  listeners.get('touchcancel')();

  let cleared = false;
  const latestCalls = [];
  await performTerminalAction({
    action: { kind: 'latest' }, harness: 'agy', verify: async () => {}, wait: async () => {},
    read: async () => ({ text: cleared ? agyLive : agyScrolled }),
    wheel: async (dir, ticks) => { latestCalls.push([dir, ticks]); cleared = true; },
    send: async () => assert.fail('agy latest must not send Esc'),
  });
  assert.deepEqual(latestCalls, [['down', 9]]);
});

test('ANSI table detector wraps box-drawing and pipe tables without matching composer rules or blockquotes', () => {
  assert.equal(isAnsiTableLine('┌───────┬───────┐'), true);
  assert.equal(isAnsiTableLine('│ Model │ Speed │'), true);
  assert.equal(isAnsiTableLine('├───────┼───────┤'), true);
  assert.equal(isAnsiTableLine('└───────┴───────┘'), true);
  assert.equal(isAnsiTableLine('| Col A | Col B |'), true);
  assert.equal(isAnsiTableLine('| ----- | ----- |'), true);
  assert.equal(isAnsiTableLine('─'.repeat(60)), false);
  assert.equal(isAnsiTableLine('  │ • ① 工具：Skill、MCP、命令'), false);
  assert.equal(isAnsiTableLine('Regular prose sentence.'), false);
});
