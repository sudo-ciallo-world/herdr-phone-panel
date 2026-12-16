import assert from 'node:assert/strict';
import test from 'node:test';
import { codexContext, terminalMenu, ompModelMenu, codexQuestionMenu, ompContext } from '../public/terminal-context.js';
import { customViewport } from './fixtures/custom-codex-viewport.mjs';

const view = body => `Old transcript\n› old message\n\n${body}\n\n  probe · Context 100% left · 0.160.0 · test-session`;
test('async questions distinguish choices, freeform submit keys and existing answer drafts', () => {
  const options = 'Working\n\n  1 of 2\n  Which route?\n\n  › 1. Alpha\n    2. Beta\n    3. Other\n\n  enter submit   ctrl+] skip   shift+→ main prompt   shift+← next question\n';
  assert.equal(terminalMenu(options), true);
  assert.equal(codexQuestionMenu(options).identity, '1 of 2\nWhich route?');
  assert.equal(codexQuestionMenu(options).hasDraft, false);
  const freeform = 'Working\n\n  Any details?\n\n  \x1b[2mType your answer\x1b[0m\n\n  ctrl+shift+enter submit   ctrl+] skip   shift+→ main prompt\n';
  assert.equal(codexQuestionMenu(freeform).submitKey, 'ctrl+shift+enter');
  assert.equal(codexQuestionMenu(freeform).identity, 'Any details?');
  assert.equal(codexQuestionMenu(freeform).hasDraft, false);
  assert.equal(codexQuestionMenu(freeform.replace('\x1b[2mType your answer\x1b[0m', 'kept desktop answer')).hasDraft, true);
  assert.equal(codexQuestionMenu(`${freeform}\n› regular composer\nContext 100% left`), null);
  assert.equal(codexQuestionMenu('  ? 2 questions\n shift+← to answer\n› Ask Codex to do anything'), null);
});
test('composer distinguishes actual text, multiline pollution, and ANSI placeholder', () => {
  assert.equal(codexContext(view('› ')).state, 'empty');
  assert.equal(codexContext(view('› \x1b[2mAsk Codex to do anything\x1b[0m')).state, 'empty');
  assert.equal(codexContext(view('› Ask Codex to do anything')).state, 'dirty', 'same typed text is not placeholder');
  const polluted = codexContext(view('› model\n  /mode\n  /mode\n  /model\n  /model'));
  assert.equal(polluted.state, 'dirty');
  assert.equal(polluted.draft, 'model\n  /mode\n  /mode\n  /model\n  /model');
  assert.equal(codexContext(view('› [Image #1]')).state, 'dirty');
  assert.equal(codexContext(view('› \x1b[38;2;116;199;236mcolored draft\x1b[0m')).state, 'dirty',
    'the RGB mode parameter 2 is not the dim-intensity attribute');
});
test('unknown or truncated view is never assumed to be empty', () => {
  assert.equal(codexContext('› \n').state, 'unknown');
  assert.equal(codexContext(view('› '), { truncated: true }).state, 'unknown');
});
test('alternate composer chevron remains usable after Ultra or session-only changes', () => {
  const alternate = text => customViewport(text).replace('GPT-6-Astra high', 'GPT-6-Astra ultra').replace('›', '»');
  assert.equal(codexContext(alternate(null)).state, 'empty');
  for (const text of ['/model', '/plan', 'TEST draft']) {
    assert.equal(codexContext(alternate(text)).state, 'dirty');
    assert.equal(codexContext(alternate(text)).draft, text);
  }
  assert.equal(codexContext(view('» \x1b[2mAsk Codex to do anything\x1b[0m')).state, 'empty');
});
test('desktop custom footer without Context still anchors empty and dirty input', () => {
  assert.equal(codexContext(customViewport()).state, 'empty');
  assert.equal(codexContext(customViewport()).draft, '');
  for (const text of ['/model', 'Ask Codex to do anything', 'TEST real draft\n  second line']) {
    const context = codexContext(customViewport(text));
    assert.equal(context.state, 'dirty');
    assert.equal(context.draft, text);
  }
  assert.equal(codexContext(customViewport(), { truncated: true }).state, 'unknown');
  assert.equal(codexContext(customViewport().replace('GPT-6-Astra high', 'GPT-6-Astra ultra')).state, 'empty');
});
test('a native model label containing Fast still anchors the composer without Context', () => {
  for (const suffix of ['Fast', 'Fast on', 'Fast off']) {
    const viewport = text => customViewport(text).replace('GPT-6-Astra high', `GPT-6.1-Sol max ${suffix}`);
    assert.equal(codexContext(viewport()).state, 'empty');
    assert.equal(codexContext(viewport('/model')).draft, '/model');
    assert.equal(codexContext(`${viewport()}\nTEST ordinary transcript`).state, 'unknown');
  }
});
test('slash completion is dirty, not an actual model selector', () => {
  const raw = '› /model  choose what model and reasoning effort to use\n\n› /model\n\n tab to queue message 100% context left';
  assert.equal(codexContext(raw).state, 'dirty');
  assert.equal(codexContext(raw).draft, '/model');
  assert.equal(terminalMenu(raw), false);
  assert.equal(codexContext('Select Model and Effort\n› 1. Model A\n  2. Model B\nenter select · esc back').state, 'menu');
});
test('plan is a footer mode, not a compulsory popup', () => {
  const context = codexContext(`${view('› ')} · Plan mode`);
  assert.equal(context.state, 'empty');
  assert.equal(context.planActive, true);
  assert.equal(codexContext(`${view('› ')}\nWorking (1s • esc to interrupt)`).state, 'busy');
});
test('plan completion and draft text cannot claim an active Plan mode', () => {
  for (const body of [
    '› /plan  switch to Plan mode\n\n› /plan',
    '› Explain Plan mode',
    '› Plan mode',
    'Plan mode\n\n› /plan',
  ]) assert.equal(codexContext(view(body)).planActive, false, body);
  assert.equal(codexContext(`${view('› ')}\n  Plan mode (shift+tab to cycle)`).planActive, true);
  const alignedFooter = '› \x1b[2mAsk Codex to do anything\x1b[0m\n\n' +
    'phone-alpha medium · Context 100% left                    Plan mode (shift+tab to cycle)    ⚠ 2 warnings · f2 to view';
  assert.equal(codexContext(alignedFooter).planActive, true);
  assert.equal(codexContext(alignedFooter).state, 'empty');
});

test('OMP recognizes full-width session picker and hub, including role subdialog', () => {
  const picker = 'old transcript\n╭─ Switch Model ─────────────╮\n│ 🔍 > test │\n│ ❯ test/model │\n│ ↑/↓ models · ⏎ use for this session · type to search · ⎋ close │\n╰───────────────────────────╯';
  assert.equal(terminalMenu(picker), true);
  assert.deepEqual(ompModelMenu(picker), { kind: 'picker', footer: '↑/↓ models · ⏎ use for this session · type to search · ⎋ close',
    selection: '❯ test/model', subdialog: false, scope: false, search: true });
  const hub = `╭─ Models ─────┬──────╮\n│ ❯ All models │ 🔍 > │\n${'│ provider │ model │\n'.repeat(200)}│ ⏎/→ models · ↑/↓ providers · type to search · ⎋ close │\n╰────────────────────╯`;
  assert.equal(terminalMenu(hub), true, 'not limited to last 9000 characters');
  assert.equal(ompModelMenu(hub).scope, true);
  const roles = hub.replace('⏎/→ models · ↑/↓ providers · type to search · ⎋ close', 'test/model → [ default ] smol slow');
  assert.equal(ompModelMenu(roles).subdialog, true);
  assert.equal(ompModelMenu(roles).search, false);
  assert.equal(ompModelMenu(`${picker}\nregular prompt`), null, 'old transcript cannot lock the composer');
  assert.equal(ompModelMenu('Discuss Models and All available models'), null);
});

test('OMP Plan state follows its native footer badge, not transcript or slash completion', () => {
  const footer = ' π > ⬢ phone-beta > 🗺 Plan > TEST ▶────────╎22%────┃───32K─\n╰─    ⇧⇥ to change thinking effort';
  assert.equal(ompContext(`Plan mode enabled\n${footer}`).planActive, true);
  assert.equal(ompContext(footer.replace('🗺 Plan > ', '')).planActive, false);
  assert.equal(ompContext(`${footer}\n╰─ /plan\nPlan: off`).planActive, false);
  assert.equal(ompContext('Plan mode enabled').planActive, false);
  assert.equal(ompContext(footer, { truncated: true }).planActive, false);
});

test('running activity is separate from a usable empty or dirty composer', () => {
  const active = 'TEST transcript\nWorking (48s • esc to interrupt)\nTip: Press ctrl+r to search\n\n';
  const empty = codexContext(`${active}› \x1b[2mAsk Codex to do anything\x1b[0m`);
  assert.equal(empty.state, 'empty');
  assert.equal(empty.running, true);
  assert.equal(empty.draft, '');
  const draft = codexContext(`${active}› /model\n\n tab to queue message 100% context left`);
  assert.equal(draft.state, 'dirty');
  assert.equal(draft.running, true);
  assert.equal(draft.draft, '/model');
  assert.equal(codexContext(`${active}› TEST original draft`).draft, 'TEST original draft');
  assert.equal(codexContext(`${active}unrecognized prompt`).state, 'busy');
  assert.equal(codexContext(`${active}› `, { truncated: true }).state, 'unknown');
});
