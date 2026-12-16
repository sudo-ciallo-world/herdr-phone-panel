import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { claudeMenu, terminalMenu } from '../public/terminal-context.js';
import { keyboardRows, createStickyKeys, createKeyQueue, KEY_QUEUE_LIMIT, claudeModelDigit } from '../public/virtual-keyboard.js';
import { keyboardEscape, normalizeKey } from '../src/routes.mjs';
import { startTestPanel } from './helpers.mjs';

const capture = JSON.parse(fs.readFileSync(new URL('../probe/evidence/claude-keyboard-capture.json', import.meta.url)));

test('only a live Claude selector at the viewport tail locks the composer', () => {
  assert.equal(claudeMenu(capture.model)?.kind, 'model');
  assert.equal(claudeMenu(capture.startup)?.kind, 'confirm');
  assert.equal(claudeMenu(capture.config)?.kind, 'config');
  assert.equal(terminalMenu(`earlier transcript\n${capture.model}\n\n   `), true);
  for (const sample of [capture.model, capture.startup, capture.config]) {
    assert.equal(terminalMenu(`${sample}\n\n─────────────────────────────\n❯ My next prompt\n─────────────────────────────\n  ? for shortcuts`), false);
  }
});

test('Claude model digits move the highlight without confirmation; other screens keep raw digits', () => {
  const menu = claudeMenu(capture.model);
  assert.deepEqual(claudeModelDigit(menu, '1'), ['up']);
  assert.deepEqual(claudeModelDigit(menu, '5'), ['down', 'down', 'down']);
  assert.deepEqual(claudeModelDigit(menu, '2'), []);
  assert.equal(claudeModelDigit(menu, 'ctrl+2'), null);
  assert.equal(claudeModelDigit(claudeMenu(capture.config), '2'), null);
});

test('keyboard names resolve to the existing Herdr keys or fixed xterm sequences', async t => {
  const f = await startTestPanel({ label: 'keyboard' });
  t.after(() => f.stop());
  const { cookie } = await f.login();
  const post = keys => f.get('/api/panes/w1:p2/keys', {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ terminalId: 'term_b', keys }),
  });
  const names = keyboardRows.flat().filter(key => !key.startsWith(':') && key !== 'submit');
  const sequences = { home: '\x1b[H', end: '\x1b[F', pageup: '\x1b[5~', pagedown: '\x1b[6~',
    'ctrl+end': '\x1b[1;5F', 'alt+shift+pagedown': '\x1b[6;4~' };
  for (const name of [...new Set([...names, ...Object.keys(sequences)])]) {
    assert.equal(normalizeKey(name), name);
    const response = await post([name]);
    assert.equal(response.status, 200, name);
    if (sequences[name]) {
      assert.deepEqual(f.mock.callsTo('pane.send_text').at(-1)?.params, { pane_id: 'w1:p2', text: sequences[name] });
    } else assert.deepEqual(f.mock.callsTo('pane.send_keys').at(-1)?.params, { pane_id: 'w1:p2', keys: [name] });
  }
  assert.equal(keyboardEscape('ctrl+shift+enter'), null);
  const before = f.mock.requests.length;
  assert.equal((await post(['left', 'ctrl+end', 'right'])).status, 200);
  assert.deepEqual(f.mock.requests.slice(before).filter(r => r.method.startsWith('pane.send_')).map(r => r.params.keys ?? r.params.text),
    [['left'], '\x1b[1;5F', ['right']]);
  assert.equal((await post(Array(9).fill('down'))).status, 400);
});

test('sticky modifiers merge once, use canonical order and can be cancelled', () => {
  const keys = createStickyKeys();
  keys.toggle('shift'); keys.toggle('ctrl'); keys.toggle('alt'); keys.toggle('alt');
  assert.equal(keys.take('shift+tab'), 'ctrl+shift+tab');
  assert.equal(keys.has('shift'), false);
  assert.equal(keys.take('down'), 'down');
  keys.toggle('alt'); keys.clear();
  assert.equal(keys.take('1'), '1');
});

test('50 taps are bounded, kept in order, and wake/submit stay in a single-key request', () => {
  const queue = createKeyQueue(), expected = [];
  for (let i = 0; i < 50; i++) {
    const key = ['down', 'down', 'up', 'left', 'right'][i % 5];
    if (queue.add(key)) expected.push(key);
  }
  assert.equal(expected.length, KEY_QUEUE_LIMIT);
  const batches = [];
  for (let keys; (keys = queue.next());) batches.push(keys);
  assert.ok(batches.every(keys => keys.length <= 8));
  assert.deepEqual(batches.flat(), expected);
  queue.add('down'); queue.add('enter', true); queue.add('up');
  assert.deepEqual([queue.next(), queue.next(), queue.next()], [['down'], ['enter'], ['up']]);
  queue.add('down'); queue.add('right');
  assert.equal(queue.clear(), 2);
  assert.equal(queue.next(), null);
});
