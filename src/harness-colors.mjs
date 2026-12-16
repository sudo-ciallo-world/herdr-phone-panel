// Harness colours come from the live Herdr config.toml so the phone panel
// matches the desktop sidebar. Parsed with the vendored smol-toml parser; only
// [ui.sidebar.agents*] token colours are read, and anything that is not a valid
// hex colour is ignored.
import fs from 'node:fs';
import { parseToml } from './toml.mjs';
import { baseAgent, isParkedAgent } from '../public/parked-agents.js';

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

// Brand colours from the current config.toml, used when the file cannot be read.
export const FALLBACK_DEFAULT_COLOR = '#89b4fa';
export const FALLBACK_HARNESS_COLORS = {
  pi: '#a6e3a1',
  omp: '#b4a0e5',
  ompplan: '#f0a6d8',
  agy: '#fab387',
  claude: '#D97757',
  codex: '#10A37F',
  gemini: '#4285F4',
  cursor: '#8B8B8B',
  devin: '#22D3EE',
  cline: '#2DD4BF',
  opencode: '#F5B301',
  copilot: '#8250DF',
  kimi: '#16A34A',
  kiro: '#FF9900',
  droid: '#00C853',
  amp: '#E5484D',
  grok: '#E6E6E6',
  hermes: '#FB7185',
  kilo: '#A3E635',
  qodercli: '#C026D3',
  qwen: '#615CED',
  maki: '#EC4899',
  muse: '#06B6D4',
};

export const HARNESS_LABELS = {
  pi: 'Pi',
  omp: 'OMP',
  agy: 'Antigravity',
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  cursor: 'Cursor',
  copilot: 'Copilot',
  opencode: 'OpenCode',
  other: 'Agent',
  terminal: 'Terminal',
};

/// Collect { token -> colour } for one harness row set, in appearance order.
function collectTokens(rows) {
  const ordered = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    for (const cell of Array.isArray(row) ? row : []) {
      if (!cell || typeof cell !== 'object') continue;
      const token = typeof cell.token === 'string' ? cell.token.trim() : '';
      const fg = typeof cell.fg === 'string' ? cell.fg.trim() : '';
      if (!token || !fg || !HEX.test(fg)) continue;
      ordered.push([token, fg]);
    }
  }
  return ordered;
}

export function loadHarnessColors(configPath, { strict = false } = {}) {
  let config;
  try {
    config = parseToml(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    if (strict) throw error;
    return fallbackColors();
  }

  const rowsByAgent = config?.ui?.sidebar?.agents?.rows_by_agent ?? {};
  const colors = {};
  const tokenMap = {};
  for (const [key, rows] of Object.entries(rowsByAgent)) {
    const harness = String(key).toLowerCase();
    for (const [token, color] of collectTokens(rows)) {
      if (token.startsWith('$harness')) {
        tokenMap[token.slice(1)] = color; // harness_omp / harness_ompplan
        if (!colors[harness]) colors[harness] = color;
      } else if (token === 'agent' && !colors[harness]) {
        colors[harness] = color;
      }
    }
  }

  const baseRow = collectTokens(config?.ui?.sidebar?.agents?.rows);
  const defaultColor = baseRow.find(([token]) => token === 'agent')?.[1] ?? baseRow[0]?.[1] ?? FALLBACK_DEFAULT_COLOR;

  const loaded = Object.keys(colors).length > 0;
  return {
    source: loaded ? 'config' : 'fallback',
    defaultColor,
    colors: loaded ? colors : { ...FALLBACK_HARNESS_COLORS },
    tokenColors: loaded ? tokenMap : {},
    rows: sanitizeRows(config?.ui?.sidebar?.agents?.rows),
    rowsByAgent: Object.fromEntries(Object.entries(rowsByAgent).map(([agent, rows]) => [agent.toLowerCase(), sanitizeRows(rows)])),
    agentPanelSort: config?.ui?.agent_panel_sort === 'priority' ? 'priority' : 'spaces',
  };
}

function fallbackColors() {
  return {
    source: 'fallback',
    defaultColor: FALLBACK_DEFAULT_COLOR,
    colors: { ...FALLBACK_HARNESS_COLORS },
    tokenColors: {},
    rows: [],
    rowsByAgent: {},
    agentPanelSort: 'spaces',
  };
}

export const ALLOWED_TOKEN_KEY = /^(model|short_model|vhr_task|harness_[A-Za-z0-9_-]{1,24})$/;
const BUILTIN_TOKENS = new Set(['agent', 'workspace', 'tab', 'pane', 'state_icon']);

function cellStyle(cell) {
  const style = {};
  if (typeof cell.fg === 'string' && HEX.test(cell.fg)) style.fg = cell.fg;
  for (const key of ['bold', 'dim', 'hide']) if (typeof cell[key] === 'boolean') style[key] = cell[key];
  return style;
}

function sanitizeRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, 8).filter(Array.isArray).map(row => row.slice(0, 24).flatMap(value => {
    const cell = typeof value === 'string' ? { token: value } : value;
    const token = cell?.token;
    if (typeof token !== 'string' || !(BUILTIN_TOKENS.has(token) || (token.startsWith('$') && ALLOWED_TOKEN_KEY.test(token.slice(1))))) return [];
    const rules = (Array.isArray(cell.rules) ? cell.rules : []).slice(0, 16).flatMap(rule => {
      if (!rule || typeof rule !== 'object') return [];
      const match = {};
      for (const key of ['equals', 'starts_with', 'ends_with', 'contains']) {
        if (typeof rule[key] === 'string') match[key] = rule[key].slice(0, 256);
      }
      return Object.keys(match).length ? [{ ...match, ...cellStyle(rule) }] : [];
    });
    return [{ token, ...cellStyle(cell), rules }];
  }));
}

// Only display tokens cross into the view; arbitrary pane metadata is not exposed.
export function desktopRows(card, colorMap) {
  const key = String(card.harness).toLowerCase();
  const configured = colorMap.rowsByAgent?.[key];
  const rows = configured?.length ? configured : colorMap.rows?.length ? colorMap.rows : [
    [{ token: 'state_icon' }, { token: 'agent', fg: card.color, bold: true }, { token: 'workspace' }, { token: 'tab' }],
    [{ token: 'pane' }],
  ];
  const values = { agent: card.displayAgent, workspace: card.workspaceLabel,
    tab: card.showTabLabel ? card.tabLabel : '', pane: card.title, state_icon: card.status };
  return rows.map(row => row.flatMap(cell => {
    const text = cell.token.startsWith('$') ? card.tokens[cell.token.slice(1)] : values[cell.token];
    if (!text) return [];
    const style = cellStyle(cell);
    for (const rule of cell.rules ?? []) {
      if (rule.equals !== undefined && text !== rule.equals) continue;
      if (rule.starts_with !== undefined && !text.startsWith(rule.starts_with)) continue;
      if (rule.ends_with !== undefined && !text.endsWith(rule.ends_with)) continue;
      if (rule.contains !== undefined && !text.includes(rule.contains)) continue;
      Object.assign(style, cellStyle(rule));
    }
    if (style.hide) return [];
    delete style.hide;
    return [{ token: cell.token, text, ...style }];
  })).filter(row => row.length);
}

// No watcher process or idle timer: stat at most once per interval while in use,
// parse only on change, and keep the last valid styles during partial saves.
export function createDesktopStyleCache(configPath, { now = Date.now, checkMs = 2000 } = {}) {
  const colorMap = { ...fallbackColors(), revision: 0, configStale: false };
  let nextCheck = -Infinity, stamp = null;
  const refresh = () => {
    if (now() < nextCheck) return colorMap;
    nextCheck = now() + checkMs;
    try {
      const stat = fs.statSync(configPath);
      const nextStamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
      if (stamp === nextStamp) return colorMap;
      const loaded = loadHarnessColors(configPath, { strict: true });
      Object.assign(colorMap, loaded, { revision: colorMap.revision + 1, configStale: false });
      stamp = nextStamp;
    } catch {
      colorMap.configStale = true;
    }
    return colorMap;
  };
  refresh();
  return { colorMap, refresh };
}

/// Pick the colour the desktop sidebar would use for this agent: a harness token
/// reported by the pane (e.g. harness_ompplan) wins, then the agent's own colour.
export function harnessColor(colorMap, harness, tokens = {}) {
  if (isParkedAgent(harness)) {
    return colorMap.colors[harness] || colorMap.colors[baseAgent(harness)]
      || FALLBACK_HARNESS_COLORS[baseAgent(harness)] || FALLBACK_DEFAULT_COLOR;
  }
  for (const key of Object.keys(tokens ?? {})) {
    if (!key.startsWith('harness_')) continue;
    const mapped = colorMap.tokenColors?.[key];
    if (mapped) return mapped;
  }
  if (!harness) return colorMap.defaultColor;
  const key = String(harness).toLowerCase();
  return (
    colorMap.colors[key] ||
    colorMap.colors[baseAgent(key)] ||
    FALLBACK_HARNESS_COLORS[baseAgent(key)] ||
    FALLBACK_HARNESS_COLORS[key] ||
    colorMap.defaultColor ||
    FALLBACK_DEFAULT_COLOR
  );
}

export function harnessLabel(harness) {
  if (!harness) return HARNESS_LABELS.terminal;
  return HARNESS_LABELS[baseAgent(String(harness).toLowerCase())] || String(harness);
}

/// Which order the desktop agent panel uses (`ui.agent_panel_sort`). `spaces`
/// (the Herdr default) walks workspaces → tabs → panes; `priority` sorts by
/// attention (blocked, then unseen-idle, then working, then seen-idle).
export function loadAgentPanelSort(configPath) {
  try {
    const config = parseToml(fs.readFileSync(configPath, 'utf8'));
    const value = String(config?.ui?.agent_panel_sort ?? 'spaces').trim().toLowerCase();
    // "workspaces" is an accepted alias for "spaces" in Herdr's own config.
    return value === 'priority' ? 'priority' : 'spaces';
  } catch {
    return 'spaces';
  }
}
