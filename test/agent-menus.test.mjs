import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { terminalMenu, agyMenu, claudeMenu, claudeEffort, agyComposerEmpty, codexContext } from '../public/terminal-context.js';

// Screens captured from a separate Herdr server (Alt+P, →, ↓, Esc); see menu fixtures.
const screen = name => readFileSync(new URL(`./fixtures/menus/${name}.txt`, import.meta.url), 'utf8');

test('agy model picker is a menu even with its statusline below the footer', () => {
  const menu = agyMenu(screen('agy-2-altp'));
  assert.equal(terminalMenu(screen('agy-2-altp')), true);
  assert.equal(menu.kind, 'model');
  assert.match(menu.selection, /^> Gemini 4 Carbon\s+\(current\)$/);
  assert.equal(menu.effort, 'medium');
  assert.equal(agyMenu(screen('agy-3-right')).effort, 'high');
  assert.match(agyMenu(screen('agy-4-down')).selection, /^> Gemini 4 Argon$/);
});

test('agy slash completion and closed picker are not menus', () => {
  for (const name of ['agy-5-esc', 'agy-6-slashmodel-typed']) {
    assert.equal(agyMenu(screen(name)), null, name);
    assert.equal(terminalMenu(screen(name)), false, name);
  }
});

test('Claude model picker exposes its effort level', () => {
  assert.equal(claudeMenu(screen('claude-2-altp')).kind, 'model');
  assert.equal(claudeEffort(screen('claude-2-altp')), 'High');
  assert.equal(claudeEffort(screen('claude-3-right')), 'xHigh');
  assert.equal(claudeEffort(screen('claude-5-esc')), null);
  assert.equal(terminalMenu(screen('claude-5-esc')), false);
});

test('agy input box: empty, typed, or hidden behind a menu', () => {
  assert.equal(agyComposerEmpty(screen('agy-5-esc')), true);
  assert.equal(agyComposerEmpty(screen('agy-6-slashmodel-typed')), false);
  assert.equal(agyComposerEmpty(screen('agy-2-altp')), null);
});

// Codex 0.172 wraps its statusline over several rows; the first row must not
// be mistaken for a draft (isolated Herdr captures).
test('codex 0.172 wrapped statusline is not a draft', () => {
  const ansi = name => readFileSync(new URL(`./fixtures/menus/${name}.ansi`, import.meta.url), 'utf8');
  assert.equal(codexContext(ansi('codex172-wrapped-empty'), {}).state, 'empty');
  const typed = codexContext(ansi('codex172-wrapped-slash'), {});
  assert.equal(typed.state, 'dirty');
  assert.equal(typed.draft, '/model');
});
