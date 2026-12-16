// Slash-command palette data: normalization, harness merging, and tolerance for
// a hand-edited file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { commandsForHarness, loadSlashCommands } from '../src/slash-commands.mjs';

function withTempFile(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hpp-slash-'));
  const file = path.join(dir, 'slash-commands.json');
  fs.writeFileSync(file, content);
  return { file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('ships defaults for the installed harnesses', () => {
  const loaded = loadSlashCommands();
  assert.ok(loaded.default.length >= 5);
  for (const harness of ['codex', 'claude', 'pi', 'omp']) {
    const list = commandsForHarness(loaded, harness);
    assert.ok(list.length >= loaded.default.length, `${harness} has its own commands`);
    assert.ok(list.some((entry) => entry.cmd === '/resume'), `${harness} lists /resume`);
  }
  const pi = commandsForHarness(loadSlashCommands(), 'pi').map((entry) => entry.cmd);
  assert.ok(pi.includes('/session') && pi.includes('/tree'), 'pi-specific commands are present');
});

test('unknown harnesses fall back to the shared defaults', () => {
  const loaded = loadSlashCommands();
  assert.deepEqual(
    commandsForHarness(loaded, 'mystery-agent').map((entry) => entry.cmd),
    loaded.default.map((entry) => entry.cmd),
  );
  assert.deepEqual(
    commandsForHarness(loaded, null).map((entry) => entry.cmd),
    loaded.default.map((entry) => entry.cmd),
  );
});

test('hand-edited files are normalized and deduplicated', () => {
  const { file, cleanup } = withTempFile(
    JSON.stringify({
      default: ['/resume', 'new', { cmd: 'status', desc: '状态' }, '/resume', 'not a command', '/Bad Case'],
      harnesses: { PI: ['/session', '/resume'], empty: [] },
    }),
  );
  try {
    const loaded = loadSlashCommands({ file, force: true });
    assert.deepEqual(
      loaded.default.map((entry) => entry.cmd),
      ['/resume', '/new', '/status'],
    );
    assert.equal(loaded.default[2].desc, '状态');
    assert.deepEqual(loaded.harnesses.pi.map((entry) => entry.cmd), ['/session', '/resume']);
    assert.equal(loaded.harnesses.empty, undefined, 'empty lists are dropped');
    assert.deepEqual(
      commandsForHarness(loaded, 'pi').map((entry) => entry.cmd),
      ['/session', '/resume', '/new', '/status'],
      'harness commands come first, defaults fill the rest',
    );
  } finally {
    cleanup();
  }
});

test('a broken or missing file still yields a usable palette', () => {
  const { file, cleanup } = withTempFile('this is not json');
  try {
    const loaded = loadSlashCommands({ file, force: true });
    assert.ok(loaded.default.some((entry) => entry.cmd === '/resume'));
  } finally {
    cleanup();
  }
  const missing = loadSlashCommands({ file: path.join(os.tmpdir(), 'hpp-nope.json'), force: true });
  assert.ok(missing.default.length > 0);
});
