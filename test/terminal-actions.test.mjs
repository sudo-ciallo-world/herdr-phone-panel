import assert from 'node:assert/strict';
import test from 'node:test';
import { terminalActions } from '../public/terminal-actions.js';
import { performTerminalAction, validTerminalAction } from '../src/terminal-actions.mjs';
import { startTestPanel } from './helpers.mjs';
import { fixtureSnapshot } from './mock-herdr.mjs';

const paused = 'Earlier output\n\n  New activity · ↓ Back to bottom · esc\n\n› kept desktop draft\n\n  probe · Context 70% left';
const model = (selected = 0, title = 'Select Model and Effort') =>
  `${title}\n\n${['Alpha', 'Beta', 'Gamma'].map((label, n) => `${n === selected ? '›' : ' '} ${n + 1}. ${label}`).join('\n')}\n\nenter select · esc back\n`;
const question = selected => `Working\n\n1 of 2\nWhich route?\n\n${['Alpha', 'Beta', 'Other'].map(
  (label, n) => `${n === selected ? '›' : ' '} ${n + 1}. ${label}`).join('\n')}\n\nenter submit ctrl+] skip shift+→ main prompt`;
const action = raw => ({ kind: 'select', menu: terminalActions(raw, 'codex').menu.identity, option: '3' });
const composer = 'Model changed\n\n› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  probe high · Context 100% left';
const advanced = selected => `Advanced Reasoning\n  ⚠ Consumes usage limits faster\n\n${['Max', 'Ultra'].map(
  (label, n) => `${n === selected ? '›' : ' '} ${n + 1}. ${label}`).join('\n')}\n\nenter default · s session · esc back`;

test('follow action accepts real label variants, ANSI and retained desktop drafts', () => {
  for (const label of ['New activity · ↓ Back to bottom · esc', '↓ Back to bottom', 'New · ↓ Bottom', '↓ Bottom · esc']) {
    assert.ok(terminalActions(paused.replace('New activity · ↓ Back to bottom · esc', `\x1b[94m${label}\x1b[0m`), 'codex').latest);
  }
  assert.equal(terminalActions(paused, 'codex').latest.label, '有新动态 · 回到最新');
});

test('history examples, stale controls, unknown harness and truncated views stay noninteractive', () => {
  for (const raw of ['Discuss Back to bottom here', `New activity · ↓ Back to bottom · esc\nnewer output\n› draft`,
    `${paused}\n${model()}`]) {
    assert.equal(terminalActions(raw, 'codex').latest, null);
  }
  assert.equal(terminalActions(paused, 'omp').latest, null);
  assert.deepEqual(terminalActions(paused, 'codex', { truncated: true }), { latest: null, menu: null });
  assert.equal(terminalActions(`${model()}\n› draft\nContext 80% left`, 'codex').menu, null);
});

test('model, effort and mode menus use stable identities and exact row locations', () => {
  for (const title of ['Select Model', 'Select Model and Effort', 'Select Reasoning Level for GPT-6.1-Sol', 'Select Effort', 'Select Mode']) {
    const first = terminalActions(model(0, title), 'codex').menu;
    const second = terminalActions(model(1, title), 'codex').menu;
    assert.equal(first.identity, second.identity);
    assert.equal(first.confirm, true);
    assert.equal(first.options[2].line, 4);
    assert.equal(second.selected, 1);
  }
  assert.ok(terminalActions(model().replace('enter select', 'enter default · s session'), 'codex').menu);
  assert.equal(terminalActions(model().replace('›', ' '), 'codex').menu, null);
});

test('question choices can be focused without automatically submitting or skipping', () => {
  const menu = terminalActions(question(0), 'codex').menu;
  assert.equal(menu.kind, 'question');
  assert.equal(menu.confirm, false);
  assert.equal(menu.identity, terminalActions(question(2), 'codex').menu.identity);
});

test('Advanced Reasoning and session confirmation are anchored to the live footer', () => {
  const menu = terminalActions(advanced(1), 'codex').menu;
  assert.deepEqual(menu.options.map(row => row.label), ['Max', 'Ultra']);
  assert.equal(menu.selected, 1);
  assert.equal(menu.sessionConfirm, true);
  assert.equal(menu.identity, terminalActions(advanced(0), 'codex').menu.identity);
  assert.equal(terminalActions(`${advanced(0)}\n${composer}`, 'codex').menu, null);
  assert.equal(validTerminalAction({ ...action(model()), confirmKey: 'ctrl+c' }), false);
});

test('OMP session picker rows are touchable; provider/role hub stays directional', () => {
  const picker = '╭─ Switch Model ─────────────╮\n│ 🔍 > test │\n│ ❯ test/alpha │\n│ test/beta │\n│ ↑/↓ models · ⏎ use for this session · type to search · ⎋ close │\n╰───────────────────────────╯';
  const menu = terminalActions(picker, 'omp').menu;
  assert.equal(menu.kind, 'omp-picker');
  assert.equal(menu.options.length, 2);
  assert.equal(menu.options[1].label, 'test/beta');
  assert.equal(terminalActions(picker.replace('Switch Model', 'Models'), 'omp').menu, null);
});

test('semantic latest sends one Esc only when the fresh control still exists', async () => {
  const writes = [];
  const common = { harness: 'codex', verify: async () => {}, send: async keys => writes.push(keys) };
  await performTerminalAction({ ...common, action: { kind: 'latest' }, read: async () => ({ text: paused }) });
  assert.deepEqual(writes, [['esc']]);
  await assert.rejects(performTerminalAction({ ...common, action: { kind: 'latest' },
    read: async () => ({ text: 'Working (10s • esc to interrupt)\n› prompt' }) }), { code: 'terminal_action_changed' });
  assert.equal(writes.length, 1, 'a disappeared control must not interrupt the turn');
});

test('editing actions generate only fixed Home, End and Delete sequences after identity checks', async t => {
  const fixture = await startTestPanel({ label: 'fixed-edit-keys' });
  t.after(() => fixture.stop());
  const { cookie } = await fixture.login();
  const post = action => fetch(`${fixture.base}/api/panes/w1:p1/action`, {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ terminalId: 'term_a', action }),
  });
  for (const key of ['home', 'end', 'delete']) {
    assert.equal((await post({ kind: 'edit', key })).status, 200);
  }
  assert.deepEqual(fixture.mock.callsTo('pane.send_text').map(call => call.params),
    ['\x1b[H', '\x1b[F', '\x1b[3~'].map(text => ({ pane_id: 'w1:p1', text })));
  assert.equal(validTerminalAction({ kind: 'edit', key: 'ctrl+c' }), false);
  assert.equal((await post({ kind: 'edit', key: '\x03' })).status, 400);
  assert.equal(fixture.mock.callsTo('pane.send_text').length, 3);
});

test('touch selection settles each direction before Enter; questions never auto-submit', async () => {
  for (const make of [model, question]) {
    let selected = 0;
    let submitted = false;
    const writes = [];
    await performTerminalAction({ action: action(make(0)), harness: 'codex', verify: async () => {},
      read: async () => ({ text: submitted ? composer : make(selected) }), wait: async () => {},
      send: async keys => { writes.push(keys); if (keys[0] === 'down') selected++; if (keys[0] === 'enter') submitted = true; } });
    assert.deepEqual(writes, make === model ? [['down'], ['down'], ['enter']] : [['down'], ['down']]);
  }
});

test('menu changes, identity replacement and lost direction feedback never send Enter', async () => {
  for (const mode of ['changed', 'lost-feedback', 'replaced']) {
    const writes = [];
    let reads = 0;
    await assert.rejects(performTerminalAction({ action: action(model()), harness: 'codex', wait: async () => {},
      verify: async () => {
        if (mode === 'replaced' && writes.length) throw Object.assign(new Error('pane_replaced'), { code: 'pane_replaced', status: 409 });
      },
      read: async () => ({ text: reads++ >= 2 && mode === 'changed' ? model(0, 'Select Effort')
        : model(mode === 'replaced' && writes.length ? 1 : 0) }),
      send: async keys => writes.push(keys) }));
    assert.deepEqual(writes, [['down']], mode);
  }
});

test('navigation delay or lost arrow transport is not treated as an uncertain submission', async () => {
  for (const transportFailure of [false, true]) {
    const writes = [];
    await assert.rejects(performTerminalAction({
      action: action(model()), harness: 'codex', verify: async () => {}, wait: async () => {},
      read: async () => ({ text: model() }),
      send: async keys => { writes.push(keys); if (transportFailure) throw new Error('pipe timeout'); },
    }), { code: 'terminal_navigation_unconfirmed', status: 409 });
    assert.deepEqual(writes, [['down']]);
  }
});

test('partial redraws settle without repeated keys and polling does not repeatedly verify identity', async () => {
  const writes = [];
  let selected = 0, blanks = 0, submitted = false, verifies = 0;
  const result = await performTerminalAction({
    action: action(model()), harness: 'codex', verify: async () => { verifies++; }, wait: async () => {},
    read: async () => ({ text: blanks-- > 0 ? 'Select' : submitted ? composer : model(selected) }),
    send: async keys => {
      writes.push(keys); blanks = 3;
      if (keys[0] === 'down') selected++; else submitted = true;
    },
  });
  assert.equal(result.confirmed, true);
  assert.deepEqual(writes, [['down'], ['down'], ['enter']]);
  assert.equal(verifies, 4, 'one identity check per write plus final confirmation');
});

test('Enter reports success only after a recognized transition and is never retried', async () => {
  for (const after of [model(2), model(2).replace('Gamma', 'Gamma (current)'), '', 'partial redraw']) {
    const writes = [];
    await assert.rejects(performTerminalAction({
      action: action(model(2)), harness: 'codex', verify: async () => {}, wait: async () => {},
      read: async () => ({ text: writes.length ? after : model(2) }),
      send: async keys => writes.push(keys),
    }), { code: 'terminal_action_unconfirmed', status: 502 });
    assert.deepEqual(writes, [['enter']]);
  }
  const writes = [];
  const result = await performTerminalAction({
    action: action(model(2)), harness: 'codex', verify: async () => {}, wait: async () => {},
    read: async () => ({ text: writes.length ? advanced(0) : model(2) }),
    send: async keys => writes.push(keys),
  });
  assert.equal(result.confirmed, true);
});

test('session-only selection uses s only when the fresh menu explicitly supports it', async () => {
  const writes = [];
  const raw = advanced(0);
  const selection = { kind: 'select', menu: terminalActions(raw, 'codex').menu.identity, option: '1', confirmKey: 's' };
  await performTerminalAction({ action: selection, harness: 'codex', verify: async () => {}, wait: async () => {},
    read: async () => ({ text: writes.length ? composer : raw }), send: async keys => writes.push(keys) });
  assert.deepEqual(writes, [['s']]);
  await assert.rejects(performTerminalAction({
    action: { ...action(model()), confirmKey: 's' }, harness: 'codex', verify: async () => {},
    read: async () => ({ text: model() }), send: async keys => writes.push(keys),
  }), { code: 'terminal_action_changed' });
  assert.equal(writes.length, 1);
});

test('touch endpoint checks pane identity, serializes writes and does not trust client keys', async t => {
  const fixture = await startTestPanel({ label: 'touch-api' });
  t.after(() => fixture.stop());
  fixture.mock.setPaneText(paused);
  const { cookie } = await fixture.login();
  const post = body => fetch(`${fixture.base}/api/panes/w1:p1/action`, {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await post({ terminalId: 'replacement', action: { kind: 'latest' } })).status, 409);
  assert.equal((await post({ terminalId: 'term_a', action: { kind: 'keys', keys: ['ctrl+c'] } })).status, 400);
  const responses = await Promise.all([1, 2].map(() => post({ terminalId: 'term_a', action: { kind: 'latest' } })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 423]);
  assert.deepEqual(fixture.mock.callsTo('pane.send_keys').map(c => c.params.keys), [['esc']]);
  fixture.mock.setPaneText('Working (10s • esc to interrupt)\n› prompt');
  assert.equal((await post({ terminalId: 'term_a', action: { kind: 'latest' } })).status, 409);
  assert.equal(fixture.mock.callsTo('pane.send_keys').length, 1);
});

test('remote touch action bypasses read cache and never reaches local panes', async t => {
  const machine = '16427ed4b26de74dae5b14e86691dd42';
  const pane = `r:${machine}:w1:p1`;
  let raw = paused;
  const calls = [];
  const fixture = await startTestPanel({ label: 'touch-remote', remoteMachineIds: [machine], remoteRunner: async args => {
    calls.push(args);
    if (args[0] === 'machine') return JSON.stringify([{ id: machine, enabled: true }]);
    if (args[2] === 'api') return JSON.stringify({ result: fixtureSnapshot() });
    if (args[3] === 'read') return raw;
    if (args[3] === 'send-keys') { raw = 'Latest output\n› prompt'; return ''; }
    throw new Error('unexpected remote call');
  } });
  t.after(() => fixture.stop());
  const { cookie } = await fixture.login();
  const post = () => fetch(`${fixture.base}/api/panes/${encodeURIComponent(pane)}/action`, {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ terminalId: `r:${machine}:term_a`, action: { kind: 'latest' } }),
  });
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 409);
  assert.equal(calls.filter(c => c[3] === 'send-keys').length, 1);
  assert.deepEqual(calls.find(c => c[3] === 'send-keys').slice(-2), ['w1:p1', 'esc']);
  assert.equal(fixture.mock.callsTo('pane.send_keys').length, 0);
  assert.equal(fixture.nativeSubmissions.length, 0);
});
