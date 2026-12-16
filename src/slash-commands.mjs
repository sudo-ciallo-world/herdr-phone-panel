// Slash-command palette data. Read from slash-commands.json (editable, re-read
// when the file changes) with a built-in fallback so the palette always works.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.mjs';

const FILE = path.join(ROOT, 'slash-commands.json');

const FALLBACK = {
  default: [
    { cmd: '/resume', desc: '恢复 / 切换历史会话' },
    { cmd: '/new', desc: '开新会话（清空上下文）' },
    { cmd: '/clear', desc: '清空上下文 / 清屏' },
    { cmd: '/compact', desc: '压缩上下文' },
    { cmd: '/model', desc: '切换模型' },
    { cmd: '/help', desc: '帮助' },
  ],
  harnesses: {},
};

const COMMAND = /^\/[a-z][a-z0-9-]{0,22}$/;

function normalizeEntry(entry) {
  const cmd = typeof entry === 'string' ? entry : entry?.cmd;
  if (typeof cmd !== 'string') return null;
  const value = cmd.startsWith('/') ? cmd : `/${cmd}`;
  if (!COMMAND.test(value)) return null;
  const desc = typeof entry === 'object' && typeof entry.desc === 'string' ? entry.desc.slice(0, 60) : '';
  return { cmd: value, desc };
}

function normalizeList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const normalized = normalizeEntry(entry);
    if (!normalized || seen.has(normalized.cmd)) continue;
    seen.add(normalized.cmd);
    out.push(normalized);
  }
  return out;
}

let cache = { mtimeMs: 0, value: FALLBACK };

export function loadSlashCommands({ file = FILE, force = false } = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    cache = { mtimeMs: 0, value: FALLBACK };
    return cache.value;
  }
  if (!force && cache.mtimeMs === stat.mtimeMs && cache.value !== FALLBACK) return cache.value;

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const value = {
      default: normalizeList(parsed.default).length ? normalizeList(parsed.default) : FALLBACK.default,
      harnesses: Object.fromEntries(
        Object.entries(parsed.harnesses ?? {})
          .map(([harness, list]) => [String(harness).toLowerCase(), normalizeList(list)])
          .filter(([, list]) => list.length),
      ),
    };
    cache = { mtimeMs: stat.mtimeMs, value };
    return value;
  } catch {
    cache = { mtimeMs: stat.mtimeMs, value: FALLBACK };
    return cache.value;
  }
}

/// Harness commands first, then the shared defaults (deduplicated).
export function commandsForHarness(slashCommands, harness) {
  const specific = slashCommands.harnesses[String(harness ?? '').toLowerCase()] ?? [];
  const seen = new Set(specific.map((entry) => entry.cmd));
  return [...specific, ...slashCommands.default.filter((entry) => !seen.has(entry.cmd))];
}
