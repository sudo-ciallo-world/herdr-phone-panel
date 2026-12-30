import assert from 'node:assert/strict';
import test from 'node:test';
import { terminalStatusline } from '../public/terminal-statusline.js';
import { customFooter, customViewport } from './fixtures/custom-codex-viewport.mjs';

const footer = '  \x1b[38;2;246;226;183mGPT-6-Sol high\x1b[0m · \x1b[38;2;200;169;238mFast on\x1b[0m · \x1b[38;2;171;223;167mX:\\projects\\test\x1b[0m · \x1b[38;2;242;181;144mContext 67% left\x1b[0m · 0.160.0';
test('extracts genuine bottom statusline without losing any ANSI segment', () => {
  const raw = `old transcript\n› \x1b[2mAsk Codex\x1b[0m\n\n${footer}\n⚠ 7 warnings · f2 to view`;
  const result = terminalStatusline(raw, 'codex');
  assert.equal(result.text, footer.trim());
  assert.match(result.body, /Ask Codex/);
  assert.doesNotMatch(result.body, /Context 67%/);
  assert.match(result.body, /7 warnings/);
});
test('menus, transient edit footers, distant transcript and unsupported harnesses never masquerade as fresh status', () => {
  for (const raw of ['Select Model\n› 1. TEST\nenter select · esc back',
    '› draft\n tab to queue message 100% context left', `${footer}\n${'transcript\n'.repeat(20)}`]) {
    assert.equal(terminalStatusline(raw, 'codex').text, null);
  }
  assert.equal(terminalStatusline(footer, 'shell').text, null);
});

test('OMP footer and adjacent plan metadata retain ANSI and stay separate from transcript', () => {
  const omp = '\x1b[35m π ▶ DeepSeek V4.1 Flash · high ▶ TEST workspace ▶─41%────1M─◀ 生成TPS -- ◀ ⤵ 3.4M\x1b[0m';
  const plan = 'Plan: TEST\n执行 [推理: high] 当前 | TEST model\n下次 Plan [推理: medium] | TEST model';
  const raw = `TEST transcript\n${plan}\n${omp}\n╰─   \n`;
  const result = terminalStatusline(raw, 'omp');
  assert.equal(result.text, `${plan}\n${omp}`);
  assert.equal(result.body, 'TEST transcript\n');
  assert.equal(terminalStatusline(`TEST quoted footer\n${omp}`, 'omp').text, null);
  assert.equal(terminalStatusline(`Select Model\n› 1. TEST\nenter select · esc back\n${omp}\n╰─`, 'omp').text, null);
});

test('Azure Codex model/workspace footer does not require optional context fields', () => {
  const cloud = '\x1b[33m  GPT-6.1-Sol high\x1b[0m · /srv/TEST/workspace · TEST session';
  const raw = `TEST output\n\n› \x1b[2mAsk Codex\x1b[0m\n\n${cloud}`;
  assert.equal(terminalStatusline(raw, 'codex').text, cloud.trim());
  assert.equal(terminalStatusline(`TEST transcript\n${cloud}`, 'codex').text, null, 'needs a nearby composer');
  assert.equal(terminalStatusline(`Select Model\n› 1. TEST\nenter select · esc back\n${cloud}`, 'codex').text, null);
});
test('local custom model/Fast/path footer without Context retains exact colors', () => {
  const result = terminalStatusline(customViewport(), 'codex');
  assert.equal(result.text, customFooter.trim());
  assert.doesNotMatch(result.body, /Fast off/);
  assert.match(result.body, /Ask Codex|for shortcuts/);
  assert.equal(terminalStatusline(`TEST transcript\n${customFooter}`, 'codex').text, null);
  assert.equal(terminalStatusline(`${customViewport()}\nTEST ordinary output after footer`, 'codex').text, null);
});

test('narrow OMP footer remains recognizable when the terminal clips right-hand metrics', () => {
  const narrow = '\x1b[35m π ▶ TEST model · high ▶ TEST workspace ▶────────41%────┃───1M─\x1b[0m';
  const raw = `TEST transcript\nPlan: TEST\n${narrow}\n╰─     `;
  assert.equal(terminalStatusline(raw, 'omp').text, `Plan: TEST\n${narrow}`);
  assert.equal(terminalStatusline(`TEST transcript\nπ ▶ TEST quoted text 41%\n╰─`, 'omp').text, null);
});

test('installed OMP default footer uses angle separators, a context marker and an effort hint', () => {
  const native = '\x1b[36m π > ⬢ phone-beta > TEST ▶────╎────33%────┃────32K─\x1b[0m';
  const result = terminalStatusline(`TEST output\n${native}\n╰─       ⇧⇥ to change thinking effort`, 'omp');
  assert.equal(result.text, native.trim());
  assert.equal(result.body, 'TEST output');
  assert.equal(terminalStatusline(`quoted\n${native}\n╰─ arbitrary output`, 'omp').text, null);
});
