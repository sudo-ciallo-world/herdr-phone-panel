// Per-harness key legends: what each key actually does, including keybindings
// read from the CLIs' own config files on this machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  codexKeyToPanelKey,
  legendForHarness,
  liveOverrides,
  loadKeyLegends,
} from '../src/key-legends.mjs';

const legends = () => loadKeyLegends({ force: true });

test('codex bindings are translated to the panel/Herdr key syntax', () => {
  assert.equal(codexKeyToPanelKey('ctrl-shift-enter'), 'ctrl+shift+enter');
  assert.equal(codexKeyToPanelKey('ctrl-j'), 'ctrl+j');
  assert.equal(codexKeyToPanelKey('enter'), 'enter');
  assert.equal(codexKeyToPanelKey('shift-ctrl-p'), 'ctrl+shift+p');
  assert.equal(codexKeyToPanelKey(null), null);
});

test('pi and omp say what Shift+Tab does', () => {
  for (const harness of ['pi', 'omp']) {
    const legend = legendForHarness(legends(), harness);
    const tab = legend.keys.find((entry) => entry.key === 'shift+tab');
    assert.ok(tab, `${harness} has a shift+tab entry`);
    assert.match(tab.desc, /思考|推理/);
    assert.equal(tab.accent, true, 'highlighted as the reasoning switch');
    assert.equal(legend.submitKey, 'enter');
  }
});

test('claude describes the permission-mode toggle', () => {
  const legend = legendForHarness(legends(), 'claude');
  const tab = legend.keys.find((entry) => entry.key === 'shift+tab');
  assert.match(tab.desc, /权限/);
  assert.equal(legend.submitKey, 'enter');
});

test('an unknown harness falls back to the generic legend', () => {
  const legend = legendForHarness(legends(), 'nobody');
  assert.equal(legend.submitKey, 'enter');
  assert.ok(legend.keys.some((entry) => entry.key === 'enter' && entry.row));
});

test('a rebinding on this machine changes the submit key on the phone', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hpp-home-'));
  try {
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.codex', 'config.toml'),
      [
        '[tui.keymap.editor]',
        'insert_newline = ["enter", "ctrl-j"]',
        '',
        '[tui.keymap.composer]',
        'submit = "ctrl-shift-enter"',
        'queue = "ctrl-q"',
        '[tui.keymap.chat]',
        'edit_queued_message = ["shift-q", "alt-up"]',
        'prompt_stack_back = "alt-down"',
        '',
      ].join('\n'),
    );
    const overrides = liveOverrides({ home });
    assert.equal(overrides.codex.submitKey, 'ctrl+shift+enter');
    assert.equal(overrides.codex.enterInsertsNewline, true);

    const legend = legendForHarness(legends(), 'codex', overrides);
    assert.equal(legend.submitKey, 'ctrl+shift+enter');
    assert.equal(legend.queueKey, 'ctrl+q');
    assert.equal(legend.questionKey, 'shift+q');
    assert.equal(legend.questionBackKey, 'alt+down');
    assert.equal(legend.liveSource, '~/.codex/config.toml');
    const submit = legend.keys.find((entry) => entry.submit);
    assert.equal(submit.key, 'ctrl+shift+enter');
    assert.equal(submit.row, true);
    const enter = legend.keys.find((entry) => entry.key === 'enter');
    assert.match(enter.desc, /换行/);
    assert.match(enter.desc, /ctrl\+shift\+enter/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a pi keybindings.json override is picked up too', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hpp-home-pi-'));
  try {
    fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.pi', 'agent', 'keybindings.json'),
      JSON.stringify({ 'app.thinking.cycle': 'ctrl+t', 'tui.input.submit': 'ctrl+enter' }),
    );
    const overrides = liveOverrides({ home });
    assert.equal(overrides.pi.submitKey, 'ctrl+enter');
    assert.equal(overrides.pi.thinkingKey, 'ctrl+t');
    const legend = legendForHarness(legends(), 'pi', overrides);
    assert.equal(legend.submitKey, 'ctrl+enter');
    assert.ok(legend.keys.some((entry) => entry.submit && entry.key === 'ctrl+enter'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a machine with no harness configs keeps the documented defaults', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hpp-home-empty-'));
  try {
    const overrides = liveOverrides({ home });
    assert.deepEqual(overrides, {});
    const legend = legendForHarness(legends(), 'codex', overrides);
    assert.equal(legend.submitKey, 'ctrl+shift+enter', 'key-legends.json default for codex');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('every legend key is a key the API can actually send', async () => {
  const { normalizeKey } = await import('../src/routes.mjs');
  const all = [legends().default, ...Object.values(legends().harnesses)];
  for (const legend of all) {
    for (const entry of legend.keys) {
      assert.ok(normalizeKey(entry.key), `${entry.key} must pass the key whitelist`);
    }
    assert.ok(normalizeKey(legend.submitKey), `${legend.submitKey} must pass the key whitelist`);
  }
});
