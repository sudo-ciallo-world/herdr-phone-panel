// Per-harness meaning of the keys the phone can send.
//
// Base legends live in key-legends.json (editable, re-read on change). On top of
// that we read the CLIs' own keybinding configs, so a rebind on this machine
// shows up on the phone without editing anything:
//   - codex:  ~/.codex/config.toml  [tui.keymap.editor].insert_newline / [tui.keymap.composer].submit
//   - pi/omp: <home>/.pi/agent/keybindings.json, <home>/.omp/agent/keybindings.json
//             (only the actions we display: submit / interrupt / clear / thinking cycle)
//   - claude: <home>/.claude/keybindings.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './config.mjs';
import { parseToml } from './toml.mjs';

const FILE = path.join(ROOT, 'key-legends.json');

const FALLBACK = {
  submitKey: 'enter',
  keys: [
    { key: 'enter', label: 'Enter', desc: '提交', row: true },
    { key: 'esc', label: 'Esc', desc: '中断当前动作', row: true },
    { key: 'ctrl+c', label: 'Ctrl-C', desc: '清空输入 / 退出', row: true },
    { key: 'backspace', label: '⌫', desc: '退格', row: true },
    { key: 'tab', label: 'Tab', desc: '补全', row: true },
    { key: 'shift+tab', label: '⇧Tab', desc: '切换模式 / 档位', row: true },
    { key: 'up', label: '↑菜单', desc: '上移选择', row: true },
    { key: 'down', label: '↓菜单', desc: '下移选择', row: true },
  ],
};

/// codex writes bindings as "ctrl-shift-enter"; Herdr expects "ctrl+shift+enter".
export function codexKeyToPanelKey(binding) {
  if (typeof binding !== 'string') return null;
  const parts = binding.trim().toLowerCase().split('-').filter(Boolean);
  if (!parts.length) return null;
  const key = parts.pop();
  const mods = [...new Set(parts.filter((mod) => ['ctrl', 'alt', 'shift', 'super', 'cmd'].includes(mod)))];
  const order = ['ctrl', 'alt', 'shift'];
  const ordered = order.filter((mod) => mods.includes(mod));
  return [...ordered, key].join('+');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function firstKeyFor(bindings, action) {
  const value = bindings?.[action];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((entry) => typeof entry === 'string');
  return [];
}

/// Overrides gathered from the harnesses' own config files.
export function liveOverrides({ home = os.homedir() } = {}) {
  const overrides = {};

  // ---- codex: config.toml keymap -----------------------------------------
  try {
    const file = path.join(home, '.codex', 'config.toml');
    const config = parseToml(fs.readFileSync(file, 'utf8'));
    const submit = codexKeyToPanelKey(config?.tui?.keymap?.composer?.submit);
    const queueBinding = config?.tui?.keymap?.composer?.queue;
    const queue = codexKeyToPanelKey(Array.isArray(queueBinding) ? queueBinding[0] : queueBinding);
    const questionBinding = config?.tui?.keymap?.chat?.edit_queued_message;
    const questionBackBinding = config?.tui?.keymap?.chat?.prompt_stack_back;
    const first = value => codexKeyToPanelKey(Array.isArray(value) ? value[0] : value);
    const newlines = (config?.tui?.keymap?.editor?.insert_newline ?? []).map(codexKeyToPanelKey);
    if (submit || newlines.length || queueBinding !== undefined || questionBinding !== undefined || questionBackBinding !== undefined) {
      overrides.codex = {
        ...(submit ? { submitKey: submit } : {}),
        ...(queueBinding !== undefined ? { queueKey: queue } : {}),
        ...(questionBinding !== undefined ? { questionKey: first(questionBinding) } : {}),
        ...(questionBackBinding !== undefined ? { questionBackKey: first(questionBackBinding) } : {}),
        enterInsertsNewline: newlines.includes('enter'),
        source: '~/.codex/config.toml',
      };
    }
  } catch {
    /* no codex config on this machine */
  }

  // ---- pi / omp keybindings.json -----------------------------------------
  for (const [harness, file] of [
    ['pi', path.join(home, '.pi', 'agent', 'keybindings.json')],
    ['omp', path.join(home, '.omp', 'agent', 'keybindings.json')],
  ]) {
    const bindings = readJson(file);
    if (!bindings) continue;
    const submit = firstKeyFor(bindings, 'tui.input.submit')[0];
    const thinking = firstKeyFor(bindings, 'app.thinking.cycle')[0];
    const followUp = firstKeyFor(bindings, 'app.message.followUp')[0];
    overrides[harness] = {
      ...(submit ? { submitKey: normalizeBinding(submit) } : {}),
      ...(thinking ? { thinkingKey: normalizeBinding(thinking) } : {}),
      ...(bindings['app.message.followUp'] !== undefined ? { queueKey: followUp ? normalizeBinding(followUp) : null } : {}),
      source: file.replace(home, '~'),
    };
  }

  // ---- claude keybindings.json -------------------------------------------
  const claudeBindings = readJson(path.join(home, '.claude', 'keybindings.json'));
  if (claudeBindings) {
    const submit = firstKeyFor(claudeBindings, 'input.submit')[0];
    overrides.claude = {
      ...(submit ? { submitKey: normalizeBinding(submit) } : {}),
      source: '~/.claude/keybindings.json',
    };
  }

  return overrides;
}

function normalizeBinding(value) {
  const trimmed = String(value).trim().toLowerCase();
  if (trimmed.includes('-')) return codexKeyToPanelKey(trimmed);
  return trimmed;
}

function normalizeLegend(entry) {
  const key = normalizeBinding(entry?.key ?? '');
  if (!/^[a-z0-9+]+$/.test(key)) return null;
  const normalized = {
    key,
    label: typeof entry.label === 'string' && entry.label ? entry.label.slice(0, 12) : key,
    desc: typeof entry.desc === 'string' ? entry.desc.slice(0, 120) : '',
  };
  // Only carry flags the file actually states, so a harness entry that merely
  // rewrites a description keeps the default row/accent behaviour.
  if (typeof entry.row === 'boolean') normalized.row = entry.row;
  if (entry.accent === true) normalized.accent = true;
  if (entry.submit === true) normalized.submit = true;
  return normalized;
}

function normalizeLegendList(list, fallback) {
  if (!Array.isArray(list)) return fallback;
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const normalized = normalizeLegend(entry);
    if (!normalized || seen.has(normalized.key)) continue;
    seen.add(normalized.key);
    out.push(normalized);
  }
  return out.length ? out : fallback;
}

let cache = { mtimeMs: 0, value: null };

export function loadKeyLegends({ file = FILE, home = os.homedir(), force = false } = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    stat = { mtimeMs: 0 };
  }
  const unchanged = cache.value && cache.mtimeMs === stat.mtimeMs;
  if (unchanged && !force) return cache.value;

  let parsed = {};
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    parsed = {};
  }

  const base = {
    submitKey: typeof parsed.default?.submitKey === 'string' ? parsed.default.submitKey : 'enter',
    keys: normalizeLegendList(parsed.default?.keys, FALLBACK.keys),
  };
  const harnesses = {};
  for (const [harness, entry] of Object.entries(parsed.harnesses ?? {})) {
    harnesses[String(harness).toLowerCase()] = {
      submitKey: typeof entry?.submitKey === 'string' ? entry.submitKey : base.submitKey,
      keys: normalizeLegendList(entry?.keys, base.keys),
    };
  }

  const value = { sources: parsed.sources ?? {}, default: base, harnesses };
  cache = { mtimeMs: stat.mtimeMs, value };
  return value;
}

/// Legend for one harness: the generic row (Enter/Esc/⌫/Tab/…) plus whatever the
/// harness does differently, with this machine's live keybindings applied.
export function legendForHarness(legends, harness, overrides = liveOverrides()) {
  const name = String(harness ?? '').toLowerCase();
  const specific = legends.harnesses[name];

  // Default entries first, then harness overrides/extras in file order.
  const merged = new Map();
  for (const entry of legends.default.keys) merged.set(entry.key, { ...entry });
  for (const entry of specific?.keys ?? []) {
    merged.set(entry.key, { ...(merged.get(entry.key) ?? {}), ...entry });
  }

  const legend = {
    submitKey: specific?.submitKey ?? legends.default.submitKey,
    queueKey: name === 'codex' ? 'tab' : ['omp', 'pi'].includes(name) ? 'ctrl+q' : null,
    questionKey: name === 'codex' ? 'alt+up' : null,
    questionBackKey: name === 'codex' ? 'alt+down' : null,
    keys: [...merged.values()],
  };
  const override = overrides[name];
  if (!override) return legend;

  legend.submitKey = override.submitKey ?? legend.submitKey;
  if ('queueKey' in override) legend.queueKey = override.queueKey;
  if ('questionKey' in override) legend.questionKey = override.questionKey;
  if ('questionBackKey' in override) legend.questionBackKey = override.questionBackKey;
  legend.liveSource = override.source ?? null;

  // Make sure the submit key is present and flagged, even if the config changed it.
  const submit = legend.submitKey;
  if (submit && submit !== 'enter') {
    const existing = legend.keys.find((entry) => entry.key === submit);
    if (existing) {
      existing.submit = true;
      existing.row = true;
      existing.label = '提交';
    } else {
      legend.keys.splice(1, 0, { key: submit, label: '提交', desc: '提交这条输入', row: true, submit: true });
    }
    const enter = legend.keys.find((entry) => entry.key === 'enter');
    if (enter && override.enterInsertsNewline) {
      enter.desc = `换行（提交是 ${submit}）`;
    }
  }
  if (override.thinkingKey) {
    const thinking = legend.keys.find((entry) => entry.key === override.thinkingKey);
    if (thinking && /思考|推理|模式/.test(thinking.desc)) thinking.accent = true;
  }
  return legend;
}
