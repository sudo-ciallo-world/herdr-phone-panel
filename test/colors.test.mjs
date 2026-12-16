import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { FALLBACK_DEFAULT_COLOR, loadHarnessColors, harnessColor, harnessLabel, desktopRows } from '../src/harness-colors.mjs';
import { FIXTURES } from './helpers.mjs';

test('reads harness colours from the Herdr config', () => {
  const colors = loadHarnessColors(path.join(FIXTURES, 'config.toml'));
  assert.equal(colors.source, 'config');
  assert.equal(colors.colors.pi, '#a6e3a1');
  assert.equal(colors.colors.omp, '#b4a0e5');
  assert.equal(colors.colors.claude, '#D97757');
  assert.equal(colors.colors.codex, '#10A37F');
  assert.equal(colors.defaultColor, '#89b4fa');
});

test('multi-line arrays are parsed and every harness token keeps its colour', () => {
  const colors = loadHarnessColors(path.join(FIXTURES, 'config.toml'));
  assert.equal(colors.tokenColors.harness_omp, '#b4a0e5');
  assert.equal(colors.tokenColors.harness_ompplan, '#f0a6d8');
  // The pane's own harness token wins, so OMP plan mode is pink like on the desktop.
  assert.equal(harnessColor(colors, 'omp', { harness_ompplan: 'ompplan' }), '#f0a6d8');
  assert.equal(harnessColor(colors, 'omp', { harness_omp: 'omp' }), '#b4a0e5');
  assert.equal(harnessColor(colors, 'omp', {}), '#b4a0e5');
  assert.equal(harnessColor(colors, 'claude', {}), '#D97757');
});

test('rejects invalid colour values', () => {
  const colors = loadHarnessColors(path.join(FIXTURES, 'config.toml'));
  assert.equal(colors.colors.broken, undefined);
});

test('field order and brackets inside strings do not break parsing', () => {
  const colors = loadHarnessColors(path.join(FIXTURES, 'config.toml'));
  assert.equal(colors.colors.tricky, '#123456'); // fg listed before token
  assert.equal(colors.colors.bracket, '#654321'); // "] and {" inside a string
});

test('falls back when the config is missing', () => {
  const colors = loadHarnessColors(path.join(FIXTURES, 'does-not-exist.toml'));
  assert.equal(colors.source, 'fallback');
  assert.equal(colors.colors.codex, '#10A37F');
  assert.equal(harnessColor(colors, 'unknown-harness'), FALLBACK_DEFAULT_COLOR);
  assert.equal(harnessColor(colors, null), FALLBACK_DEFAULT_COLOR);
});

test('labels are stable', () => {
  assert.equal(harnessLabel('omp'), 'OMP');
  assert.equal(harnessLabel('pi'), 'Pi');
  assert.equal(harnessLabel(null), 'Terminal');
});

test('parked agents keep their identity, muted colour and second-row title', () => {
  const colors = {
    colors: { claude: '#D97757', omp: '#b4a0e5' },
    rows: [[{ token: 'agent', rules: [{ equals: 'claude (休眠)', fg: '#b3887b' },
      { equals: 'omp (休眠)', fg: '#978aaf' }] }], [{ token: 'pane', fg: '#f9e2af' }]],
  };
  for (const [agent, color] of [['claude', '#b3887b'], ['omp', '#978aaf']]) {
    const rows = desktopRows({ harness: `parked-${agent}`, displayAgent: `${agent} (休眠)`,
      title: 'TEST title', tokens: {}, status: 'idle' }, colors);
    assert.equal(rows[0][0].text, `${agent} (休眠)`);
    assert.equal(rows[0][0].fg, color);
    assert.equal(rows[1][0].text, 'TEST title');
    assert.equal(harnessLabel(`parked-${agent}`), agent === 'omp' ? 'OMP' : 'Claude');
    assert.equal(harnessColor(colors, `parked-${agent}`), colors.colors[agent]);
  }
});
