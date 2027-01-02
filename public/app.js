/* Herdr phone panel frontend: list + single pane view. No frameworks. */
import { terminalMenu, claudeMenu, claudeEffort, agyMenu, agyComposerEmpty, ompModelMenu, codexQuestionMenu } from './terminal-context.js';
import { keyboardRows, digits, displayKey, createStickyKeys, createKeyQueue, bindKeyButton, claudeModelDigit } from './virtual-keyboard.js';
import { isParkedAgent } from './parked-agents.js';
import { terminalActions, claudeAnswerStarts } from './terminal-actions.js';
import { setupTerminalScroll, isAnsiTableLine } from './terminal-scroll.js';
import { setupTerminalSelection, copyText, setSelectableText } from './terminal-selection.js';
import { createHistoryWindow, addHistoryPage } from './history-window.js';
import { renderHistoryRecord } from './history-markdown.js';
import { setupPush } from './push.js';
import { setupSessionCreate } from './session-create.js';
import { setupSessionWake } from './session-wake.js';
import { setupReorder } from './reorder.js';
import { setupCardDrag } from './card-drag.js';
import { setupCardSwipe } from './card-swipe.js';
(() => {
  'use strict';

  const STATUS_CLASSES = { working: 1, blocked: 1, done: 1, idle: 1, unknown: 1 };

  // Herdr's own attention order (see agent_panel_sort = "priority"): blocked,
  // idle-not-yet-seen (reported as done), working, idle, unknown.
  const STATUS_PRIORITY = { blocked: 4, done: 3, working: 2, idle: 1, unknown: 0 };
  // What the phone shows instead of Herdr's raw status keys.
  const STATUS_LABELS = { blocked: '待处理', done: '已完成', working: '运行中', idle: '空闲', unknown: '未知' };
  const statusLabel = (status) => STATUS_LABELS[status] ?? status ?? '';
  const STREAM_RETRY_MIN_MS = 2000;
  const STREAM_RETRY_MAX_MS = 30000;
  // Returning from the background after this long, the event stream is rebuilt
  // rather than trusted: a frozen phone tab can keep a dead connection "open".
  const STREAM_STALE_AFTER_HIDDEN_MS = 5000;

  // xterm base colours tuned to Herdr's palette; truecolor frames carry their own RGB.
  const ANSI_PALETTE = [
    '#45475a', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#bac2de',
    '#585b70', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#cdd6f4',
  ];
  const ANSI_DEFAULT_FG = '#d7dbe8';
  const ANSI_DEFAULT_BG = '#0d0d14';
  const MAX_ANSI_SPANS = 6000;
  const PANE_POLL_MS = 1400;
  const FALLBACK_POLL_MS = 4000;

  const el = {
    banner: document.getElementById('banner'),
    bannerText: document.getElementById('banner-text'),
    listView: document.getElementById('list-view'),
    paneView: document.getElementById('pane-view'),
    summary: document.getElementById('summary'),
    foldToggle: document.getElementById('fold-toggle'),
    quickModel: document.getElementById('quick-model'),
    menuEffort: document.getElementById('menu-effort'),
    refresh: document.getElementById('refresh'),
    logout: document.getElementById('logout'),
    search: document.getElementById('search'),
    searchToggle: document.getElementById('search-toggle'),
    listOptions: document.getElementById('list-options'),
    listOptionsOpen: document.getElementById('list-options-open'),
    listOptionsClose: document.getElementById('list-options-close'),
    orderOpen: document.getElementById('order-open'),
    chips: document.getElementById('chips'),
    sources: document.getElementById('sources'),
    showShells: document.getElementById('show-shells'),
    sortToggle: document.getElementById('sort-toggle'),
    updated: document.getElementById('updated'),
    cards: document.getElementById('cards'),
    empty: document.getElementById('empty'),
    cardTemplate: document.getElementById('card-template'),
    back: document.getElementById('back'),
    paneDot: document.getElementById('pane-dot'),
    paneTitle: document.getElementById('pane-title'),
    paneSub: document.getElementById('pane-sub'),
    paneStatus: document.getElementById('pane-status'),
    termWrap: document.getElementById('term-wrap'),
    term: document.getElementById('term'),
    terminalLatest: document.getElementById('terminal-latest'),
    previousAnswer: document.getElementById('previous-answer'),
    terminalPageUp: document.getElementById('terminal-page-up'),
    terminalPageDown: document.getElementById('terminal-page-down'),
    termNote: document.getElementById('term-note'),
    outputMode: document.getElementById('output-mode'),
    openModel: document.getElementById('open-model'),
    openPlan: document.getElementById('open-plan'),
    terminalSettings: document.getElementById('terminal-settings'),
    fontSize: document.getElementById('font-size'),
    followOutput: document.getElementById('follow-output'),
    viewportRefresh: document.getElementById('viewport-refresh'),
    terminalContext: document.getElementById('terminal-context'),
    toolsClose: document.getElementById('tools-close'),
    draftResolution: document.getElementById('draft-resolution'),
    draftPreview: document.getElementById('draft-preview'),
    draftConfirm: document.getElementById('draft-confirm'),
    draftCancel: document.getElementById('draft-cancel'),
    restoreDraft: document.getElementById('restore-draft'),
    attachImage: document.getElementById('attach-image'),
    imageInput: document.getElementById('image-input'),
    commandsOpen: document.getElementById('commands-open'),
    commandsDialog: document.getElementById('commands-dialog'),
    commandsFilter: document.getElementById('commands-filter'),
    commandsList: document.getElementById('commands-list'),
    commandsNote: document.getElementById('commands-note'),
    questionShortcut: document.getElementById('question-shortcut'),
    menuTextForm: document.getElementById('menu-text-form'),
    menuText: document.getElementById('menu-text'),
    terminalTypeForm: document.getElementById('terminal-type-form'),
    terminalType: document.getElementById('terminal-type'),
    customKeyForm: document.getElementById('custom-key-form'),
    customKey: document.getElementById('custom-key'),
    customKeySend: document.getElementById('custom-key-send'),
    keyboardToggle: document.getElementById('keyboard-toggle'),
    keyboard: document.getElementById('virtual-keyboard'),
    menuDigits: document.getElementById('menu-digits'),
    wrapOutput: document.getElementById('wrap-output'),
    menuControls: document.getElementById('menu-controls'),
    menuDirections: document.getElementById('menu-directions'),
    menuSearchForm: document.getElementById('menu-search-form'),
    menuSearchInput: document.getElementById('menu-search-input'),
    ompMenuState: document.getElementById('omp-menu-state'),
    ompMenuSelection: document.getElementById('omp-menu-selection'),
    ompMenuFooter: document.getElementById('omp-menu-footer'),
    menuHint: document.getElementById('menu-hint'),
    menuUp: document.getElementById('menu-up'),
    menuDown: document.getElementById('menu-down'),
    menuSelect: document.getElementById('menu-select'),
    menuSession: document.getElementById('menu-session'),
    menuSessionOnly: document.getElementById('menu-session-only'),
    menuCancel: document.getElementById('menu-cancel'),
    menuDone: document.getElementById('menu-done'),
    menuExtra: document.getElementById('menu-extra'),
    menuChat: document.getElementById('menu-chat'),
    resolveUnknown: document.getElementById('resolve-unknown'),
    keys: document.querySelector('.keys'),
    keysHelp: document.getElementById('keys-help'),
    moreLines: document.getElementById('more-lines'),
    composer: document.getElementById('composer'),
    input: document.getElementById('input'),
    stage: document.getElementById('stage'),
    send: document.getElementById('send'),
    queueSend: document.getElementById('queue-send'),
    queueMore: document.getElementById('queue-more'),
    openQuestion: document.getElementById('open-question'),
    questionNext: document.getElementById('question-next'),
    questionBack: document.getElementById('question-back'),
    questionComposer: document.getElementById('question-composer'),
    questionInput: document.getElementById('question-input'),
    questionSend: document.getElementById('question-send'),
    steerSend: document.getElementById('steer-send'),
    commitStaged: document.getElementById('commit-staged'),
    histPrev: document.getElementById('hist-prev'),
    histNext: document.getElementById('hist-next'),
    palette: document.getElementById('slash-palette'),
    paletteList: document.getElementById('slash-list'),
    paletteTitle: document.getElementById('slash-title'),
    paletteScan: document.getElementById('slash-scan'),
    paletteClose: document.getElementById('palette-close'),
  };

  const selectableOutput = [el.term, el.terminalContext, el.termNote, el.paneTitle, el.paneSub, el.paneStatus];

  const state = {
    view: null,
    status: null,
    config: null,
    workspaceId: 'all',
    query: '',
    showShells: false,
    sortMode: 'spaces',
    sortOverridden: false,
    // Parents whose delegated child sessions are unfolded; folded by default.
    expandedParents: new Set(),
    selectedPaneId: null,
    paneOpen: false,
    // Frozen at open time: writes go to this exact pane identity, never to
    // whatever the latest list hands us.
    paneIdentity: null,
    pane: { raw: '', text: '', lines: 160, source: 'visible', loaded: false, lastReadAt: 0, error: null, staged: false, notice: null },
    menuOpen: null,
    menuSelection: '',
    terminalContext: null,
    commandState: null,
    pendingDraft: null,
    preferences: { fontSize: 12, follow: true, wrap: true },
    writeBusy: false,
    uploadBusy: false,
    streamOpen: false,
    streamFailed: false,
    // Sent-message history for the composer (memory only, never persisted).
    history: [],
    historyIndex: null,
    slash: { default: [], harnesses: {} },
    keyLegends: { default: null, harnesses: {} },
    paletteMode: 'slash',
    scannedCommands: [],
    listScrollTop: 0,
    lastUpdated: null,
  };

  let paneTimer = null;
  let paneGeneration = 0;
  let paneInFlightGen = null;
  let paneReadPromise = null;
  let paneReadRevision = 0;
  let terminalScroll = null;
  const smoothScroll = { pending: 0, running: false, activeUntil: 0, operation: null };
  function resetSmoothScroll() {
    smoothScroll.pending = 0;
    smoothScroll.running = false;
    smoothScroll.activeUntil = 0;
    smoothScroll.operation = null;
  }
  let terminalSelection = null;
  const keyboardPreference = 'herdr-panel:keyboard-open';
  let keyboardOpen = false;
  try { keyboardOpen = localStorage.getItem(keyboardPreference) === '1'; } catch { /* storage unavailable */ }
  const stickyKeys = createStickyKeys();
  const keyboardQueue = createKeyQueue();
  let keyboardOperation = null;
  let keyboardOverflow = false;
  let fallbackTimer = null;
  let stream = null;
  const stagedTerminals = new Set();
  const stagedSubmitKeys = new Map();
  const unknownTerminals = new Map();
  // Pane-specific and memory-only. Never keep terminal content in localStorage.
  const preservedDrafts = new Map();
  const composerDrafts = new Map();
  const questionDrafts = new Map();
  const sentHistories = new Map();
  let historyDraft = '';
  let uploadTarget = null;

  // ---------------------------------------------------------------- utilities
  function setBanner(text, kind) {
    if (!text) {
      el.banner.hidden = true;
      return;
    }
    el.bannerText.textContent = text;
    el.banner.className = kind ? `banner ${kind}` : 'banner';
    el.banner.hidden = false;
  }

  /// One place decides what the reconnect banner says, so list and pane views
  /// never disagree about whether Herdr is reachable.
  function updateBanner() {
    const card = findCard(state.selectedPaneId);
    if (state.paneOpen && card?.remote && !card.sourceConnected) {
      setBanner(`${card.machineLabel} 暂离线，保留上次内容，正在重试…`, 'offline');
      return;
    }
    if (!(state.paneOpen && card?.remote) && (state.view?.herdr?.connected === false || state.status?.connected === false)) {
      setBanner('本机 Herdr 未连接，正在重试…', 'offline');
      return;
    }
    if (state.streamFailed) {
      setBanner('正在重连…', '');
      return;
    }
    setBanner(null);
  }

  async function api(path, options = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      ...options,
    });
    if (res.status === 401) {
      location.replace('/login.html');
      throw new Error('unauthorized');
    }
    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    if (!res.ok) {
      const error = new Error((payload && payload.error) || `http_${res.status}`);
      error.status = res.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  function statusClass(status) {
    return `status status-${STATUS_CLASSES[status] ? status : 'unknown'}`;
  }

  // -------------------------------------------------------------- ansi render
  function rgb(r, g, b) {
    const clamp = (value) => Math.max(0, Math.min(255, Number.isFinite(value) ? value : 0));
    return `rgb(${clamp(r)}, ${clamp(g)}, ${clamp(b)})`;
  }

  function ansi256(index) {
    if (index < 8) return ANSI_PALETTE[index];
    if (index < 16) return ANSI_PALETTE[index];
    if (index >= 232) {
      const level = 8 + (index - 232) * 10;
      return rgb(level, level, level);
    }
    const n = index - 16;
    const steps = [0, 95, 135, 175, 215, 255];
    return rgb(steps[Math.floor(n / 36) % 6], steps[Math.floor(n / 6) % 6], steps[n % 6]);
  }

  function newAnsiStyle() {
    return { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false, reverse: false };
  }

  function applySgr(style, params) {
    const codes = params === '' ? [0] : params.split(';').map((value) => Number(value || 0));
    for (let index = 0; index < codes.length; index += 1) {
      const code = codes[index];
      if (code === 0) Object.assign(style, newAnsiStyle());
      else if (code === 1) style.bold = true;
      else if (code === 2) style.dim = true;
      else if (code === 3) style.italic = true;
      else if (code === 4) style.underline = true;
      else if (code === 7) style.reverse = true;
      else if (code === 22) {
        style.bold = false;
        style.dim = false;
      } else if (code === 23) style.italic = false;
      else if (code === 24) style.underline = false;
      else if (code === 27) style.reverse = false;
      else if (code >= 30 && code <= 37) style.fg = ANSI_PALETTE[code - 30];
      else if (code >= 90 && code <= 97) style.fg = ANSI_PALETTE[code - 90 + 8];
      else if (code === 39) style.fg = null;
      else if (code >= 40 && code <= 47) style.bg = ANSI_PALETTE[code - 40];
      else if (code >= 100 && code <= 107) style.bg = ANSI_PALETTE[code - 100 + 8];
      else if (code === 49) style.bg = null;
      else if (code === 38 || code === 48) {
        const target = code === 38 ? 'fg' : 'bg';
        const mode = codes[index + 1];
        if (mode === 5) {
          style[target] = ansi256(codes[index + 2] ?? 0);
          index += 2;
        } else if (mode === 2) {
          style[target] = rgb(codes[index + 2], codes[index + 3], codes[index + 4]);
          index += 4;
        }
      }
    }
  }

  function styleSpan(style) {
    const span = document.createElement('span');
    let fg = style.fg;
    let bg = style.bg;
    if (style.reverse) {
      const nextFg = bg ?? ANSI_DEFAULT_BG;
      bg = fg ?? ANSI_DEFAULT_FG;
      fg = nextFg;
    }
    if (fg) span.style.color = fg;
    if (bg) span.style.backgroundColor = bg;
    if (style.bold) span.style.fontWeight = '600';
    if (style.dim) span.style.opacity = '0.65';
    if (style.italic) span.style.fontStyle = 'italic';
    if (style.underline) span.style.textDecoration = 'underline';
    return span;
  }

  function isDefaultStyle(style) {
    return !style.fg && !style.bg && !style.bold && !style.dim && !style.italic && !style.underline && !style.reverse;
  }

  function trimLineEnd(fragment) {
    for (let guard = 0; guard < 64; guard += 1) {
      const last = fragment.lastChild;
      if (!last) return;
      if (last.nodeType === 3) {
        const trimmed = last.data.replace(/[ \t]+$/, '');
        if (trimmed === last.data) return;
        last.data = trimmed;
        if (!last.data) last.remove();
        else return;
      } else if (last.nodeType === 1) {
        trimLineEnd(last);
        if (!last.textContent) last.remove();
        else return;
      } else {
        return;
      }
    }
  }

  /// Renders SGR-coloured terminal text into DOM nodes (never innerHTML) and
  /// returns the plain text for line counting / fallback.
  function renderAnsiText(text, touch = null) {
    const fragment = document.createDocumentFragment();
    const escape = /\u001b\[([0-9;]*)m|\u001b\][^\u0007]*\u0007?|\u001b\[[0-9;?]*[A-Za-z]/g;
    const style = newAnsiStyle();
    let plain = '';
    let spanCount = 0;

    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const rendered = [];
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      const lineFragment = document.createDocumentFragment();
      let activeSpan = null;
      let cursor = 0;
      let linePlain = '';
      escape.lastIndex = 0;
      let match;
      const emit = (chunk) => {
        if (!chunk) return;
        plain += chunk;
        linePlain += chunk;
        if (isDefaultStyle(style) || spanCount >= MAX_ANSI_SPANS) {
          lineFragment.appendChild(document.createTextNode(chunk));
          return;
        }
        if (!activeSpan) {
          activeSpan = styleSpan(style);
          spanCount += 1;
          lineFragment.appendChild(activeSpan);
        }
        activeSpan.appendChild(document.createTextNode(chunk));
      };
      while ((match = escape.exec(line)) !== null) {
        emit(line.slice(cursor, match.index));
        cursor = match.index + match[0].length;
        if (match[1] !== undefined) {
          applySgr(style, match[1]);
          activeSpan = null; // A new SGR needs a new span, including on the same line.
        }
      }
      emit(line.slice(cursor));
      trimLineEnd(lineFragment);
      const option = touch?.menu?.options.find(option => option.line === lineIndex);
      rendered.push({
        lineFragment,
        linePlain,
        option,
        skipLatest: touch?.latest?.line === lineIndex,
      });
      if (lineIndex < lines.length - 1) plain += '\n';
    }

    const canTable = item => !item.option && !item.skipLatest && isAnsiTableLine(item.linePlain);
    for (let i = 0; i < rendered.length; ) {
      if (canTable(rendered[i])) {
        let j = i;
        while (j + 1 < rendered.length && canTable(rendered[j + 1])) j += 1;
        if (j > i) {
          const box = document.createElement('span');
          box.className = 'ansi-table-scroll';
          for (let k = i; k <= j; k += 1) {
            box.appendChild(rendered[k].lineFragment);
            if (k < j) box.appendChild(document.createTextNode('\n'));
          }
          fragment.appendChild(box);
          if (j < rendered.length - 1) fragment.appendChild(document.createTextNode('\n'));
          i = j + 1;
          continue;
        }
      }
      const item = rendered[i];
      if (item.option) {
        const operation = captureOperation();
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'terminal-hit';
        button.dataset.terminalAction = 'select';
        button.setAttribute('aria-pressed', String(item.option.selected));
        button.title = touch.menu.confirm ? '选择并确定' : '选中此回答';
        button.appendChild(item.lineFragment);
        button.addEventListener('click', () => {
          if (!outputHasSelection()) runTerminalAction({
            kind: 'select', menu: touch.menu.identity, option: item.option.id,
          }, { operation });
        });
        fragment.appendChild(button);
      } else if (!item.skipLatest) fragment.appendChild(item.lineFragment);
      if (i < rendered.length - 1) fragment.appendChild(document.createTextNode('\n'));
      i += 1;
    }

    return { fragment, plain };
  }

  function relativeTime(iso) {
    if (!iso) return '';
    const diff = Math.max(0, Date.now() - new Date(iso).getTime());
    if (diff < 5000) return '刚刚更新';
    if (diff < 60000) return `${Math.round(diff / 1000)} 秒前更新`;
    return `${Math.round(diff / 60000)} 分钟前更新`;
  }

  // ------------------------------------------------------------------- render
  function visibleCards() {
    if (!state.view) return [];
    const query = state.query.trim().toLowerCase();
    const workspaceFilter = state.workspaceId;
    const filtered = state.view.agents.filter((card) => {
      if (!state.showShells && card.kind !== 'agent') return false;
      if (workspaceFilter !== 'all' && card.workspaceId !== workspaceFilter) return false;
      if (!query) return true;
      const haystack = [
        card.title,
        card.harness,
        card.harnessLabel,
        card.displayAgent,
        card.machineLabel,
        card.tokens?.short_model,
        card.tokens?.vhr_task,
        card.workspaceLabel,
        `${card.workspaceNumber}:${card.workspaceLabel}`,
        card.tabLabel,
        `tab ${card.tabLabel}`,
        `#${card.tabLabel}`,
        card.status,
        card.model,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
    if (state.sortMode !== 'priority') return filtered; // server order == desktop order
    return filtered
      .map((card, index) => ({ card, index }))
      .sort((a, b) => {
        const rank = (STATUS_PRIORITY[b.card.status] ?? 0) - (STATUS_PRIORITY[a.card.status] ?? 0);
        if (rank !== 0) return rank;
        const seq = (b.card.stateChangeSeq ?? 0) - (a.card.stateChangeSeq ?? 0);
        if (seq !== 0) return seq;
        return a.index - b.index;
      })
      .map((entry) => entry.card);
  }

  let chipsSignature = '';
  function renderChips() {
    if (!state.view) return;
    // Count what the list actually shows: section dividers are not agents.
    // Folded child sessions are not main tasks, matching the header count.
    const perWorkspace = new Map();
    let total = 0;
    for (const card of state.view.agents) {
      if (card.separator || card.kind !== 'agent' || isFoldedChild(card)) continue;
      total += 1;
      perWorkspace.set(card.workspaceId, (perWorkspace.get(card.workspaceId) ?? 0) + 1);
    }
    const labelUses = new Map();
    for (const workspace of state.view.workspaces) labelUses.set(workspace.label, (labelUses.get(workspace.label) ?? 0) + 1);
    const workspaceChips = state.view.workspaces.map((workspace) => {
      const count = perWorkspace.get(workspace.id) ?? 0;
      // Two workspaces may share a name; only then is the desktop number worth the space.
      const name = labelUses.get(workspace.label) > 1 ? `${workspace.number}:${workspace.label}` : workspace.label;
      return {
        id: workspace.id,
        count,
        label: count ? `${name} ${count}` : name,
        title: `工作区 ${workspace.number} · ${workspace.tabCount} 个标签 · ${count} 个 Agent`,
      };
    });
    const chips = [
      { id: 'all', count: total, label: `全部 ${total}`, title: `${state.view.counts.workspaces} 个工作区 · ${total} 个 Agent` },
      // Workspaces that have agents come first so they are reachable without scrolling.
      ...workspaceChips.filter(chip => chip.count),
      ...workspaceChips.filter(chip => !chip.count),
    ];
    // The list refreshes every few seconds. Rebuilding identical chips would swap
    // the button out from under a finger (the tap is lost) and reset the scroll.
    const signature = JSON.stringify([state.workspaceId, chips.map(chip => [chip.id, chip.label])]);
    if (signature === chipsSignature) return;
    chipsSignature = signature;
    const scrollLeft = el.chips.scrollLeft;
    el.chips.replaceChildren(
      ...chips.map((chip) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `chip${state.workspaceId === chip.id ? ' active' : ''}${chip.count ? '' : ' chip-empty'}`;
        button.textContent = chip.label;
        button.title = chip.title;
        button.setAttribute('role', 'tab');
        button.setAttribute('aria-selected', String(state.workspaceId === chip.id));
        button.addEventListener('click', () => {
          state.workspaceId = chip.id;
          render();
        });
        return button;
      }),
    );
    el.chips.scrollLeft = scrollLeft;
  }

  let cardDrag;
  let cardSwipe;
  let sessionWake;
  // Delegated child sessions (spawned_by) fold under their main task like the
  // desktop sidebar: collapsed by default, one badge per parent to unfold it.
  function agentByPane() {
    return new Map((state.view?.agents ?? []).map(card => [card.paneId, card]));
  }
  function isFoldedChild(card, byPane = agentByPane()) {
    return Boolean(card.child && card.parentPaneId && byPane.has(card.parentPaneId));
  }

  function childGroups() {
    const groups = new Map();
    const byPane = agentByPane();
    for (const card of state.view?.agents ?? []) {
      if (!isFoldedChild(card, byPane)) continue;
      if (!groups.has(card.parentPaneId)) groups.set(card.parentPaneId, []);
      groups.get(card.parentPaneId).push(card);
    }
    return groups;
  }

  function foldedEntries(cards) {
    // A search shows every match flat; children keep their indent as a hint.
    if (state.query.trim()) return cards.map(card => ({ card, child: Boolean(card.child) }));
    const groups = childGroups();
    const shown = new Set(cards.map(card => card.paneId));
    const entries = [];
    for (const card of cards) {
      if (card.child && shown.has(card.parentPaneId) && groups.has(card.parentPaneId)) continue;
      const children = (groups.get(card.paneId) ?? []).filter(child => shown.has(child.paneId));
      entries.push({ card, children });
      if (children.length && state.expandedParents.has(card.paneId)) {
        for (const child of children) entries.push({ card: child, child: true, last: child === children.at(-1) });
      }
    }
    return entries;
  }

  function childBadge(card, children) {
    const open = state.expandedParents.has(card.paneId);
    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'card-children';
    const blocked = children.some(child => child.status === 'blocked');
    const working = children.some(child => child.status === 'working');
    if (blocked) badge.classList.add('child-blocked');
    else if (working) badge.classList.add('child-working');
    if (children.some(child => child.paneId === state.selectedPaneId)) badge.classList.add('child-selected');
    const label = document.createElement('span');
    label.textContent = `子任务 ${children.length}`;
    const caret = document.createElement('span');
    caret.className = 'card-children-caret';
    caret.setAttribute('aria-hidden', 'true');
    caret.textContent = open ? '▾' : '▸';
    badge.append(label, caret);
    badge.setAttribute('aria-expanded', String(open));
    badge.setAttribute('aria-label', `${open ? '收起' : '展开'} ${children.length} 个子任务${blocked ? '，有待处理' : working ? '，有运行中' : ''}`);
    badge.addEventListener('click', (event) => {
      event.stopPropagation();
      if (open) state.expandedParents.delete(card.paneId);
      else state.expandedParents.add(card.paneId);
      renderCards();
      paintFoldToggle();
    });
    return badge;
  }

  function paintFoldToggle() {
    const parents = [...childGroups().keys()];
    el.foldToggle.hidden = !parents.length;
    const allOpen = parents.length > 0 && parents.every(id => state.expandedParents.has(id));
    el.foldToggle.textContent = allOpen ? '全部收起' : '全部展开';
    el.foldToggle.setAttribute('aria-pressed', String(allOpen));
  }

  function toggleAllChildren() {
    const parents = [...childGroups().keys()];
    const allOpen = parents.every(id => state.expandedParents.has(id));
    state.expandedParents = allOpen ? new Set() : new Set(parents);
    renderCards();
    paintFoldToggle();
  }

  function renderCards() {
    if (cardDrag?.locked || cardSwipe?.locked) return;
    const cards = visibleCards();
    const fragment = document.createDocumentFragment();
    for (const { card, children, child, last } of foldedEntries(cards)) {
      const node = el.cardTemplate.content.firstElementChild.cloneNode(true);
      if (child) node.classList.add('child-card');
      if (last) node.classList.add('child-last');
      node.dataset.pane = card.paneId;
      node.dataset.workspace = card.workspaceId;
      node.dataset.tab = card.tabId;
      node.dataset.harness = card.harness ?? '';
      node.title = card.title;
      if (card.kind !== 'agent') node.classList.add('shell');
      if (card.paneId === state.selectedPaneId) node.classList.add('selected');
      const main = node.querySelector('.card-main');
      if (card.separator) renderSeparatorLabel(main, card);
      else renderDesktopRows(main, card);
      const connected = card.remote ? card.sourceConnected : state.view.herdr.connected;
      if (card.remote || !connected) {
        const source = document.createElement('span');
        source.className = `card-source${connected ? '' : ' source-offline'}`;
        source.textContent = card.remote
          ? `${card.machineLabel}${card.readOnly ? ' · 只读' : ''}${connected ? '' : ' · 离线缓存'}`
          : '本机 · 离线缓存';
        main.appendChild(source);
      }
      const status = node.querySelector('.card-open > .status');
      status.textContent = connected ? statusLabel(card.status) : '离线';
      status.className = statusClass(connected ? card.status : 'unknown');
      if (card.separator) {
        node.classList.add('separator');
        node.querySelector('.card-open').disabled = true;
        node.setAttribute('role', 'separator');
        status.remove();
      } else {
        node.addEventListener('click', () => openPane(card.paneId));
        if (isParkedAgent(card.harness) && sessionWake) {
          const wakeButton = sessionWake.button(card);
          wakeButton.disabled ||= !connected;
          node.querySelector('.card-face').appendChild(wakeButton);
        }
        if (children?.length) node.querySelector('.card-face').appendChild(childBadge(card, children));
      }
      cardSwipe?.decorate(node, card);
      fragment.appendChild(node);
    }
    const previousScroll = el.cards.scrollTop;
    el.cards.replaceChildren(fragment);
    el.cards.scrollTop = previousScroll;
    el.empty.hidden = cards.length > 0;
  }

  // The desktop sidebar draws a section divider as two rows of box characters
  // sized for a wide column. On a phone that wraps into noise, so only its
  // name is kept and the rules on either side are drawn by CSS.
  function separatorName(card) {
    const raw = (card.sidebarRows ?? []).map(segments => segments.map(segment => segment.text ?? '').join(' '))
      .map(text => text.replace(/[─-╿—=_~-]+/g, ' ').trim())
      .find(Boolean) ?? String(card.title ?? '').replace(/[─-╿—=_~-]+/g, ' ').trim();
    const parts = raw.split(/\s+/).filter(Boolean);
    // "运 行 中" is letter-spaced for the desktop; undo that, but keep real phrases.
    return parts.length > 1 && parts.every(part => [...part].length === 1) ? parts.join('') : parts.join(' ');
  }

  function renderSeparatorLabel(target, card) {
    const label = document.createElement('span');
    label.className = 'separator-label';
    label.textContent = separatorName(card);
    target.appendChild(label);
  }

  const squash = (text) => String(text ?? '').replace(/\s+/g, '').toLowerCase();
  // A tab named after its session repeats the title shown right next to it.
  function tabRepeatsTitle(card, tabText) {
    const tab = squash(tabText);
    return tab.length > 3 && !/^\d+$/.test(tab) && squash(card.title).includes(tab);
  }

  function renderDesktopRows(target, card) {
    const rows = card.sidebarRows ?? [];
    const classes = { agent: 'harness', workspace: 'ws', tab: 'tab', pane: 'card-title', '$short_model': 'card-model' };
    const hasTitleRow = rows.some(segments => segments.some(segment => segment.token === 'pane'));
    for (const segments of rows) {
      const row = document.createElement('span');
      row.className = 'desktop-row';
      for (const segment of segments) {
        if (segment.token === 'tab' && hasTitleRow && tabRepeatsTitle(card, segment.text)) continue;
        const span = document.createElement('span');
        span.dataset.token = segment.token;
        span.className = `desktop-token ${classes[segment.token] ?? (segment.token.startsWith('$harness_') ? 'harness' : '')}`;
        if (segment.token === 'state_icon') {
          const connected = card.remote ? card.sourceConnected : state.view.herdr.connected;
          span.className = `dot state-dot ${statusClass(connected ? segment.text : 'unknown')}`;
          span.setAttribute('aria-label', connected ? segment.text : '离线');
        } else {
          span.textContent = segment.text;
        }
        if (segment.fg) span.style.color = segment.fg;
        if (segment.bold !== undefined) span.style.fontWeight = segment.bold ? '650' : '400';
        if (segment.dim) span.classList.add('dim');
        row.appendChild(span);
      }
      target.appendChild(row);
    }
  }

  function renderSources() {
    const entries = [{ label: '本机', connected: state.view.herdr.connected, lastOkAt: state.status?.lastOkAt },
      ...(state.view.sources ?? [])];
    el.sources.replaceChildren(...entries.map(source => {
      const node = document.createElement('span');
      node.className = `source-state${source.connected ? '' : ' source-offline'}`;
      node.textContent = `${source.label} · ${source.connected ? '已连接' : source.error || source.lastOkAt ? '离线' : '连接中'}`;
      if (!source.connected && source.lastOkAt) node.title = `上次连接：${new Date(source.lastOkAt).toLocaleString()}`;
      return node;
    }));
    if (state.view.desktopStyle?.stale) {
      const node = document.createElement('span');
      node.className = 'source-offline';
      node.textContent = '桌面配置暂不可读 · 保留上次样式';
      el.sources.appendChild(node);
    }
  }

  function paintSortToggle() {
    el.sortToggle.textContent = state.sortMode === 'priority' ? '顺序：待处理优先' : '顺序：跟电脑一致';
    el.sortToggle.title =
      state.sortMode === 'priority'
        ? '待处理 > 已完成 > 运行中 > 空闲；点一下改回跟电脑一致'
        : '和电脑上 Herdr 侧边栏的顺序一致；点一下改成待处理优先';
  }

  function summaryText() {
    const tally = {};
    for (const card of state.view.agents) {
      if (card.separator || card.kind !== 'agent') continue;
      const connected = card.remote ? card.sourceConnected : state.view.herdr.connected;
      const status = connected ? card.status : 'unknown';
      tally[status] = (tally[status] ?? 0) + 1;
    }
    const parts = ['blocked', 'working', 'done', 'idle', 'unknown']
      .filter(status => tally[status])
      .map(status => `${tally[status]} ${statusLabel(status)}`);
    if (!parts.length) return '没有 Agent';
    const byPane = agentByPane();
    const main = state.view.agents.filter(card => !card.separator && card.kind === 'agent' && !isFoldedChild(card, byPane)).length;
    const children = state.view.agents.filter(card => card.kind === 'agent' && isFoldedChild(card, byPane)).length;
    return [`主任务 ${main}${children ? `（子 ${children}）` : ''}`, ...parts].join(' · ');
  }

  function render() {
    if (!state.view) return;    const { counts } = state.view;
    if (!state.sortOverridden && state.view.desktopStyle) {
      state.sortMode = state.view.desktopStyle.agentPanelSort;
      paintSortToggle();
    }
    el.summary.textContent = summaryText();
    el.summary.title = `${counts.workspaces} 个工作区 · ${counts.tabs} 个标签 · ${counts.agents} 个 Agent`;
    const unavailableSources = state.view.sources?.filter(source => !source.connected) ?? [];
    if (unavailableSources.length) el.summary.textContent += ` · 云端${unavailableSources.some(source => source.error) ? '暂离线' : '连接中'}`;
    el.updated.textContent = relativeTime(state.view.generatedAt);
    renderChips();
    renderSources();
    renderCards();
    paintFoldToggle();
    if (state.selectedPaneId) updatePaneHeader(state.selectedPaneId);
  }

  // --------------------------------------------------------------- pane view
  function findCard(paneId) {
    if (!state.view) return null;
    return state.view.agents.find((card) => card.paneId === paneId) || null;
  }

  /// True when the pane we opened no longer exists or now hosts a different
  /// terminal, in which case input must be blocked until the user re-selects.
  function paneIdentityChanged() {
    if (!state.paneOpen || !state.paneIdentity) return false;
    const card = findCard(state.paneIdentity.paneId);
    if (!card) return true;
    return card.terminalId !== state.paneIdentity.terminalId;
  }

  function applyComposerState() {
    const card = findCard(state.selectedPaneId);
    const readOnly = Boolean(card?.readOnly);
    el.input.placeholder = card?.remote ? '发给云端终端…' : '发给本机终端…';
    const blocked = Boolean(writeBlockedReason()) || Boolean(state.pendingDraft);
    updateTerminalScrollControls(blocked);
    el.terminalPageUp.disabled = state.writeBusy || !state.pane.loaded || Boolean(state.menuOpen);
    el.terminalPageDown.disabled = el.terminalPageUp.disabled;
    el.previousAnswer.hidden = currentHarness().replace(/^parked-/, '') !== 'claude';
    el.previousAnswer.disabled = Boolean(state.writeBusy || !state.pane.loaded || state.menuOpen
      || state.pane.answerBusy || state.pane.historyRefresh || paneIdentityChanged());
    el.previousAnswer.setAttribute('aria-busy', String(Boolean(state.pane.answerBusy)));
    el.previousAnswer.querySelector('span').textContent = state.pane.answerBusy ? '定位中…' : '上条回答';
    for (const button of el.term.querySelectorAll('[data-terminal-action]')) button.disabled = blocked || state.writeBusy;
    const inMenu = Boolean(state.menuOpen);
    const ompMenu = currentHarness() === 'omp' && state.pane.source === 'visible' ? ompModelMenu(state.pane.raw) : null;
    const question = currentHarness() === 'codex' && state.pane.source === 'visible' ? codexQuestionMenu(state.pane.raw) : null;
    const touchMenu = state.pane.source === 'visible' ? terminalActions(state.pane.raw, currentHarness(), state.pane).menu : null;
    el.menuSession.hidden = !touchMenu?.sessionConfirm;
    el.menuSessionOnly.disabled = blocked || state.writeBusy;
    const sessionConfirm = Boolean(touchMenu?.sessionConfirm && el.menuSessionOnly.checked);
    el.menuSelect.querySelector('span').textContent = question ? '提交' : '确定';
    el.menuSelect.querySelector('kbd').textContent = question?.submitKey && question.submitKey !== 'enter' ? '提交键' : sessionConfirm ? 'S' : 'Enter';
    el.menuSelect.querySelector('kbd').hidden = Boolean(question?.submitKey && question.submitKey !== 'enter');
    el.menuSelect.title = question ? `提交当前回答（${question.submitKey ?? legendForCurrentPane().submitKey}）`
      : sessionConfirm ? '仅当前会话确定（S）' : '终端 Enter 确定';
    el.menuSelect.setAttribute('aria-label', el.menuSelect.title);
    el.menuCancel.querySelector('kbd').hidden = Boolean(question);
    el.menuCancel.title = question ? '返回上一条提问或主输入' : '终端 Esc 返回';
    const showKeyboard = keyboardOpen && !readOnly;
    el.keyboardToggle.hidden = readOnly;
    el.keyboardToggle.setAttribute('aria-expanded', String(showKeyboard));
    el.keyboard.hidden = !showKeyboard;
    el.paneView.classList.toggle('keyboard-open', showKeyboard);
    // Model pickers adjust effort with ←/→: keep that row up even beside the keyboard.
    const effort = inMenu ? menuEffort() : null;
    el.menuDirections.hidden = !inMenu || readOnly || (showKeyboard && effort === null);
    el.menuDirections.classList.toggle('effort', effort !== null);
    el.menuEffort.hidden = effort === null;
    el.menuEffort.textContent = effort === null ? '' : `思考 ${effort || '—'}`;
    const [left, right] = effort === null ? ['←', '→'] : ['← 降低', '提高 →'];
    document.querySelector('#menu-left span').textContent = left;
    document.querySelector('#menu-right span').textContent = right;
    document.getElementById('menu-left').setAttribute('aria-label', effort === null ? '终端向左' : '降低思考档位');
    document.getElementById('menu-right').setAttribute('aria-label', effort === null ? '终端向右' : '提高思考档位');
    const codexModel = currentHarness() === 'codex';
    const quick = (Boolean(quickModelHarness()) || codexModel) && !readOnly;
    el.quickModel.hidden = !quick;
    el.quickModel.disabled = blocked || state.writeBusy || inMenu || (codexModel && Boolean(state.pane.staged));
    const quickTitle = codexModel ? '切换模型（发送 /model）' : '切换模型（Alt+P，不清空输入框）';
    if (el.quickModel.title !== quickTitle) {
      el.quickModel.title = quickTitle;
      el.quickModel.setAttribute('aria-label', codexModel ? '切换模型 /model' : '切换模型 Alt+P');
    }
    el.openModel.hidden = readOnly || quick;
    for (const key of ['tab', 'backspace']) document.getElementById(`menu-${key}`).hidden = !ompMenu;
    el.menuDigits.hidden = !inMenu || showKeyboard || readOnly;
    el.ompMenuState.hidden = !ompMenu;
    el.menuSearchForm.hidden = !ompMenu?.search;
    el.menuSearchInput.disabled = blocked || state.writeBusy;
    el.menuTextForm.hidden = !inMenu || Boolean(ompMenu?.search) || Boolean(question) || readOnly;
    for (const form of [el.menuTextForm, el.terminalTypeForm, el.customKeyForm]) {
      for (const control of form.elements) control.disabled = blocked || state.writeBusy;
    }
    el.commandsOpen.disabled = blocked || state.writeBusy || inMenu || state.pane.staged;
    el.ompMenuSelection.textContent = ompMenu?.selection ?? '';
    el.ompMenuFooter.textContent = ompMenu?.footer ?? '';
    el.openModel.querySelector('.key-label').textContent = currentHarness() === 'omp' ? '/switch' : '/model';
    const unresolved = Boolean(state.paneIdentity && unknownTerminals.has(state.paneIdentity.terminalId));
    el.composer.hidden = inMenu || readOnly;
    el.questionComposer.hidden = !question || readOnly;
    el.questionInput.disabled = blocked || (state.writeBusy && !keyboardOperation);
    el.questionSend.disabled = blocked || state.writeBusy;
    el.keys.hidden = readOnly;
    el.menuExtra.hidden = readOnly;
    el.menuControls.hidden = readOnly;
    // A harness without a plan command gets no dead button.
    el.openPlan.hidden = readOnly || !menuAction('plan');
    el.input.disabled = (state.writeBusy && !keyboardOperation) || inMenu || readOnly;
    el.send.disabled = blocked || state.writeBusy || inMenu || state.uploadBusy;
    el.stage.disabled = el.send.disabled;
    el.send.hidden = state.pane.staged;
    const queueKey = legendForCurrentPane().queueKey;
    const running = state.terminalContext?.running || card?.status === 'working';
    const slash = /^\s*\//.test(el.input.value);
    el.queueSend.hidden = Boolean(question) || !queueKey || state.pane.staged || slash;
    el.queueSend.disabled = el.send.disabled;
    el.queueMore.hidden = !queueKey;
    el.queueMore.disabled = el.send.disabled || Boolean(question) || state.pane.staged || slash || !el.input.value.trim();
    const questionKey = legendForCurrentPane().questionKey;
    for (const button of [el.openQuestion, el.questionShortcut, el.questionNext, el.questionBack]) {
      button.hidden = !questionKey;
      button.disabled = blocked || state.writeBusy;
    }
    el.questionNext.hidden = !questionKey || !question;
    el.questionBack.hidden = !questionKey || !question;
    el.openQuestion.title = questionKey ? `打开原生提问（${questionKey}）` : '';
    el.queueSend.title = card?.remote ? '按云端实际键位排队，本轮结束后执行' : `本轮结束后执行（${queueKey ?? ''}）`;
    el.steerSend.hidden = Boolean(question) || !running || !queueKey || state.pane.staged || slash;
    el.steerSend.disabled = el.send.disabled;
    if (running && queueKey && !slash && !question) el.send.hidden = true;
    el.stage.hidden = state.pane.staged;
    el.commitStaged.hidden = !state.pane.staged;
    el.commitStaged.disabled = blocked || state.writeBusy || inMenu;
    el.openModel.disabled = blocked || state.writeBusy || inMenu || !menuAction('model')
      || (state.pane.staged && !menuAction('model').keepsDraft);
    el.openPlan.disabled = blocked || state.writeBusy || inMenu || !menuAction('plan') || state.pane.staged;
    const planActive = Boolean(state.terminalContext?.planActive);
    el.openPlan.textContent = planActive ? 'Plan 已开启' : 'Plan /plan';
    el.openPlan.setAttribute('aria-pressed', String(planActive));
    el.openPlan.title = planActive ? `${card?.remote ? '云端' : '本机'}已显示 Plan mode`
      : '用 /plan 进入计划模式；已有草稿会先要求确认';
    el.restoreDraft.hidden = !preservedDrafts.has(state.paneIdentity?.terminalId);
    el.attachImage.disabled = blocked || state.writeBusy || state.uploadBusy || inMenu || state.pane.staged || Boolean(card?.readOnly);
    el.attachImage.title = card?.readOnly ? '此云端连接为只读' : card?.remote ? '上传图片到云端工作区' : '上传图片';
    el.attachImage.setAttribute('aria-busy', String(state.uploadBusy));
    el.attachImage.querySelector('span').textContent = state.uploadBusy ? '上传中' : '图片';
    el.attachImage.hidden = readOnly;
    el.outputMode.disabled = inMenu;
    for (const button of el.keys.querySelectorAll('button[data-key]')) button.disabled = blocked || state.writeBusy;
    for (const button of [...el.menuControls.querySelectorAll('button'), ...el.menuExtra.querySelectorAll('button')]) {
      if (button === el.menuDone || button === el.menuChat || button === el.resolveUnknown) continue;
      button.disabled = blocked || (state.writeBusy && !(keyboardOperation && button.hasAttribute('data-keyboard-key')));
    }
    const submitKey = captureOperation()?.submitKey;
    for (const button of el.keyboard.querySelectorAll('button')) {
      const key = button.dataset.keyboardKey;
      button.disabled = blocked || (state.writeBusy && !keyboardOperation) || (key === 'submit' && !submitKey);
      if (key.startsWith(':')) button.setAttribute('aria-pressed', String(stickyKeys.has(key.slice(1))));
      if (key === 'submit') {
        const binding = submitKey ? displayKey(submitKey) : '未知';
        button.lastElementChild.textContent = binding;
        button.setAttribute('aria-label', `提交（${binding}）`);
      }
    }
    el.menuChat.hidden = !inMenu;
    el.menuChat.disabled = state.writeBusy || looksLikeTerminalMenu(state.pane.text);
    el.resolveUnknown.hidden = !unresolved;
    el.resolveUnknown.disabled = state.writeBusy || !unresolved || state.pane.lastReadAt <= (unknownTerminals.get(state.paneIdentity?.terminalId) ?? 0)
      || Boolean(state.pane.error) || state.streamFailed || (card?.remote ? !card.sourceConnected : state.status?.connected !== true)
      || (state.commandState && !['unknown', 'staged'].includes(state.commandState.phase));
    el.menuHint.textContent = unresolved
      ? '结果未确认 · 核对画面后恢复操作'
      : state.menuOpen === 'opening' ? '等待终端确认 · 不重复输入'
      : ompMenu ? (ompMenu.kind === 'picker' ? '当前会话模型' : ompMenu.subdialog ? '模型角色设置' : ompMenu.scope ? '供应商／分类' : '模型列表')
      : question ? '提问 · 上下选，确定；也可输入文字回答'
      : inMenu ? '菜单选择 · 上下选，确定，返回'
        : '终端按键 · 不会发送手机草稿';
    const contextNames = { empty: '输入区就绪', dirty: '终端已有草稿', menu: '终端菜单', busy: '运行中', unknown: '输入状态未识别' };
    // Only say what is unusual: a healthy link and an unrecognised input state are not news.
    const linkDown = state.pane.error || state.streamFailed || (card?.remote ? !card.sourceConnected : state.status?.connected !== true);
    const inputState = inMenu ? '终端菜单' : contextNames[state.terminalContext?.state];
    const contextParts = [state.pane.source === 'visible' ? '当前视口' : '历史输出'];
    if (linkDown) contextParts.push('连接未恢复');
    if (readOnly) contextParts.push('云端只读 · 约 5 秒刷新');
    else {
      if (state.terminalContext?.running && inputState !== '运行中') contextParts.push('运行中');
      if (inputState) contextParts.push(inputState);
    }
    if (state.terminalContext?.planActive) contextParts.push('Plan mode');
    setSelectableText(el.terminalContext, contextParts.join(' · '));
    el.terminalContext.classList.toggle('context-alert', Boolean(linkDown));
    return blocked;
  }

  function looksLikeTerminalMenu(text) {
    return terminalMenu(text);
  }

  function syncMenuContext() {
    if (findCard(state.selectedPaneId)?.readOnly) {
      state.menuOpen = null;
      applyComposerState();
      return;
    }
    if (state.pane.source !== 'visible') return;
    const detected = looksLikeTerminalMenu(state.pane.text);
    const selection = (currentHarness() === 'omp' ? ompModelMenu(state.pane.raw)
      : currentHarness() === 'claude' ? claudeMenu(state.pane.raw)
      : currentHarness() === 'agy' ? agyMenu(state.pane.raw) : null)?.selection ?? '';
    if (selection && selection !== state.menuSelection) requestAnimationFrame(revealMenuSelection);
    state.menuSelection = selection;
    if (detected && (!state.menuOpen || state.menuOpen === 'opening')) {
      state.menuOpen = 'detected';
      state.pane.notice = null;
      el.termNote.hidden = true;
      requestAnimationFrame(revealMenuSelection);
    }
    else if (!detected && state.menuOpen && state.menuOpen !== 'opening') state.menuOpen = null;
    applyComposerState();
  }

  function currentHarness() {
    return String(findCard(state.selectedPaneId)?.harness ?? '').toLowerCase();
  }

  // Claude Code and agy open their model picker on Alt+P, even with a typed
  // draft in their input box, so the phone can switch without clearing it.
  function quickModelHarness() {
    return ['claude', 'agy'].includes(currentHarness()) ? currentHarness() : null;
  }

  // Effort label of the open model picker; '' when adjustable but unreadable,
  // null when the open menu has no ←/→ effort control.
  function menuEffort() {
    if (state.pane.source !== 'visible') return null;
    const harness = currentHarness();
    if (harness === 'claude') return claudeEffort(state.pane.raw);
    if (harness === 'agy') return agyMenu(state.pane.raw)?.effort ?? null;
    return null;
  }

  function menuAction(kind) {
    const harness = currentHarness();
    if (kind === 'model') {
      if (harness === 'pi') return { key: 'ctrl+l' };
      if (harness === 'omp') return { command: '/switch' };
      if (quickModelHarness()) return { key: 'alt+p', keepsDraft: true };
      if (harness === 'codex') return { command: '/model' };
    }
    if (kind === 'plan') {
      if (harness === 'codex') return { command: '/plan' };
      if (['claude', 'omp'].includes(harness)) return { command: '/plan' };
    }
    return null;
  }

  function setOutputMode(source, { anchor = null, page = null } = {}) {
    if (state.menuOpen && source !== 'visible') return;
    terminalSelection?.reset();
    selectingOutput = false;
    stopPanePolling(); // discard any in-flight response from the previous source
    state.pane.source = source;
    state.pane.anchor = anchor;
    state.pane.historyRefresh = source !== 'visible' && !page;
    state.pane.answerBusy = false;
    state.pane.history = createHistoryWindow();
    state.pane.historyDirection = 'up';
    state.pane.historyCursor = null;
    state.pane.raw = '';
    state.pane.loaded = false;
    el.terminalLatest.hidden = true;
    state.pane.lastReadAt = 0;
    state.pane.error = null;
    el.outputMode.hidden = true;
    el.outputMode.textContent = '当前视口';
    el.moreLines.hidden = true;
    el.termWrap.classList.remove('history-mode');
    updateHistoryControls();
    el.term.classList.toggle('nowrap', source === 'visible' && !state.preferences.wrap);
    if (page) applyHistoryPage(page);
    applyComposerState();
    schedulePaneRead();
  }

  function updatePaneHeader(paneId) {
    terminalSelection?.refresh();
    const card = findCard(paneId);
    if (!card) return;
    sessionWake?.update();
    const connected = card.remote ? card.sourceConnected : state.view.herdr.connected;
    const status = connected ? card.status : 'unknown';
    const stateIcon = card.sidebarRows?.flat().find(segment => segment.token === 'state_icon');
    el.paneDot.className = `dot state-dot ${statusClass(status)}`;
    el.paneDot.style.color = stateIcon?.fg ?? '';
    el.paneDot.setAttribute('aria-label', connected ? statusLabel(card.status) : '离线');
    setSelectableText(el.paneTitle, card.title);
    setSelectableText(el.paneSub, `${String(card.displayAgent || card.harnessLabel).replace(/^[\s─-╿]+/, '')} · ${card.workspaceLabel}${
      card.showTabLabel && !tabRepeatsTitle(card, card.tabLabel) ? ` · ${card.tabLabel}` : ''
    }`);
    el.paneSub.title = card.paneId;
    setSelectableText(el.paneStatus, card.remote && !card.sourceConnected ? '离线' : statusLabel(card.status));
    el.paneStatus.className = statusClass(card.status);
    applyComposerState();
    const stale = writeBlockedReason();
    const notice = state.pane.notice;
    setSelectableText(el.termNote, stale
      ? stale
      : notice && notice.until > Date.now()
        ? notice.text
      : '');
    el.termNote.hidden = !el.termNote.textContent;
  }

  let selectingOutput = false;
  function outputHasSelection() {
    const selection = window.getSelection();
    return Boolean(selection && !selection.isCollapsed &&
      selectableOutput.some(root => root.contains(selection.anchorNode) || root.contains(selection.focusNode)));
  }

  // Rows above the composer box (Claude, agy, Codex); the box and status rows
  // below it never move when the transcript scrolls, so they must not drive alignment.
  function transcriptRows(lines) {
    for (let index = lines.length - 2; index > 0; index--) {
      if (/^\s*─{20,}\s*$/.test(lines[index]) && /^\s*[❯>](?:\s|$)/.test(lines[index + 1])) return index;
      if (index >= lines.length - 12 && /^\s*[›»](?:\s|$)/.test(lines[index])) return index;
    }
    return lines.length;
  }

  // How far the old frame's rows moved in the new frame after a page key.
  function frameShift(oldLines, newLines) {
    const limitOld = transcriptRows(oldLines), limitNew = transcriptRows(newLines);
    let best = null, bestScore = 0;
    for (let shift = -limitOld; shift <= limitNew; shift++) {
      let score = 0;
      for (let index = Math.max(0, -shift); index < limitOld && index + shift < limitNew; index++) {
        const line = oldLines[index];
        if (line.trim().length > 3 && line === newLines[index + shift]) score++;
      }
      if (score > bestScore || (score === bestScore && best !== null && Math.abs(shift) < Math.abs(best))) {
        best = shift; bestScore = score;
      }
    }
    return bestScore >= 2 ? best : null;
  }

  // Viewport rect of the first character on rendered terminal row `index`.
  function termLineRect(index) {
    const walker = document.createTreeWalker(el.term, NodeFilter.SHOW_TEXT);
    let line = 0, node;
    while ((node = walker.nextNode())) {
      const text = node.data;
      let from = 0;
      while (line < index) {
        const newline = text.indexOf('\n', from);
        if (newline < 0) break;
        line++;
        from = newline + 1;
      }
      if (line > index) return null;
      if (line === index && from < text.length) {
        if (text[from] === '\n') return null;
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, from + 1);
        return range.getBoundingClientRect();
      }
    }
    return null;
  }

  // The topmost row the reader can see, so a page key can keep it in place.
  function readingRow() {
    const lines = (state.pane.text ?? '').split('\n');
    const top = el.termWrap.getBoundingClientRect().top;
    const limit = transcriptRows(lines);
    for (let index = 0; index < limit; index++) {
      if (lines[index].trim().length <= 3) continue;
      // Scrolled-up Claude pins the current prompt on row 0; it never moves.
      if (index === 0 && /^\s*❯\s/.test(lines[0])) continue;
      const rect = termLineRect(index);
      if (rect && rect.bottom > top) return { lines, index, offset: rect.top - top };
    }
    return null;
  }

  function keepReadingRow(keep) {
    const shift = frameShift(keep.lines, (state.pane.text ?? '').split('\n'));
    const rect = shift === null ? null : termLineRect(keep.index + shift);
    if (!rect) return false;
    el.termWrap.scrollTop += rect.top - el.termWrap.getBoundingClientRect().top - keep.offset;
    // 'same' = the terminal has not redrawn after the page key yet.
    return shift === 0 ? 'same' : 'moved';
  }

  function applyPaneText(raw, ansi, { pinnedEdge = null } = {}) {
    if (state.pane.loaded && (selectingOutput || outputHasSelection())) return;
    const wrap = el.termWrap;
    const oldTop = wrap.scrollTop;
    const distanceFromBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight;
    const touch = raw && ansi !== false && state.pane.source === 'visible'
      ? terminalActions(raw, currentHarness(), { truncated: state.pane.truncated }) : null;
    const terminalScrolledUp = Boolean(touch?.latest || state.pane.scroll?.offset_from_bottom > 0);
    const stickToBottom = !pinnedEdge && !terminalScrolledUp && state.preferences.follow && (distanceFromBottom < 48 || !state.pane.loaded);
    state.pane.raw = raw;
    const output = raw;
    if (!raw) {
      state.pane.text = '';
      el.term.textContent = '（没有输出）';
    } else if (ansi === false) {
      state.pane.text = output;
      el.term.textContent = output;
    } else {
      const { fragment, plain } = renderAnsiText(output, touch);
      state.pane.text = plain;
      el.term.replaceChildren(fragment);
    }
    state.pane.loaded = true;
    if (pinnedEdge === 'top') {
      state.pane.anchor = null;
      wrap.scrollTop = 0;
    } else if (pinnedEdge === 'bottom') {
      state.pane.anchor = null;
      wrap.scrollTop = wrap.scrollHeight;
    } else if (state.pane.anchor) {
      const anchor = state.pane.anchor;
      const kept = anchor.keep ? keepReadingRow(anchor.keep) : false;
      if (!kept) {
        if (anchor.edge === 'top') wrap.scrollTop = 0;
        else if (anchor.edge === 'bottom') wrap.scrollTop = wrap.scrollHeight;
        else if (anchor.edge === 'preserve-up' || anchor.edge === 'preserve-down') {
          wrap.scrollTop = Math.max(0, Math.min(anchor.oldTop ?? oldTop, wrap.scrollHeight));
        } else {
          wrap.scrollTop = Math.max(0, wrap.scrollHeight - wrap.clientHeight - (anchor.distance ?? 0) + (anchor.delta ?? 0));
        }
      }
      // The first read can beat the terminal's redraw; hold the row until it moves.
      state.pane.anchor = kept === 'same' && Date.now() < anchor.keep.until ? anchor : null;
    }
    else if (state.pane.source !== 'visible' && state.pane.loaded && !stickToBottom) wrap.scrollTop = oldTop;
    else if (stickToBottom) wrap.scrollTop = wrap.scrollHeight;
    else if (terminalScrolledUp) wrap.scrollTop = oldTop;
    // A reader parked on the frame's top edge stays there, so the next swipe up
    // still scrolls the terminal instead of first scrolling a few redrawn pixels.
    else if (state.pane.source === 'visible' && oldTop <= 2) wrap.scrollTop = 0;
    else wrap.scrollTop = Math.max(0, wrap.scrollHeight - wrap.clientHeight - distanceFromBottom);
  }

  function updateHistoryControls() {
    const history = state.pane.history;
    el.moreLines.disabled = Boolean(state.pane.historyRefresh || history?.complete);
    el.moreLines.textContent = state.pane.historyRefresh ? '正在加载…' : history?.complete ? '已到记录开头' : '更早记录';
  }

  function applyHistoryPage(payload) {
    if (selectingOutput || outputHasSelection()) return false;
    const wrap = el.termWrap, history = state.pane.history;
    const direction = state.pane.historyDirection;
    const oldTop = wrap.scrollTop, top = wrap.getBoundingClientRect().top;
    const children = [...el.term.children].filter(node => node.dataset.historyCursor);
    const marker = direction === 'down' ? children.at(-1)
      : children.find(node => node.getBoundingClientRect().bottom > top) ?? children[0];
    const markerTop = marker?.getBoundingClientRect().top;
    const nodes = new Map(children.map(node => [node.dataset.historyCursor, node]));
    const first = history.pages.length === 0;
    addHistoryPage(history, payload, direction);
    el.term.replaceChildren(...history.pages.map(page => {
      const cached = nodes.get(page.history.cursor);
      if (cached) return cached;
      const node = document.createElement('span');
      node.className = 'history-page';
      node.dataset.historyCursor = page.history.cursor;
      if (!page.history.records?.length) {
        if (page.ansi === false) node.textContent = page.text;
        else node.appendChild(renderAnsiText(page.text).fragment);
      } else {
        page.history.records.forEach((record, index, records) => {
          const part = document.createElement('span');
          part.className = 'history-record';
          part.dataset.historyPosition = record.cursor;
          part.dataset.previousPosition = record.previousCursor;
          part.dataset.answerStart = String(record.answerStart);
          const raw = page.text.slice(record.offset, records[index + 1]?.offset);
          part.appendChild(page.history.kind === 'session'
            ? renderHistoryRecord(raw, record.presentation) ?? renderAnsiText(raw).fragment
            : renderAnsiText(raw).fragment);
          node.appendChild(part);
        });
      }
      return node;
    }));
    state.pane.raw = history.pages.map(page => page.text).join('');
    state.pane.text = el.term.textContent;
    state.pane.loaded = true;
    if (first) {
      const anchor = state.pane.anchor;
      wrap.scrollTop = anchor?.edge === 'top' ? 0
        : Math.max(0, wrap.scrollHeight - wrap.clientHeight - (anchor?.distance ?? 0) + (anchor?.delta ?? 0));
    } else if (marker?.isConnected) wrap.scrollTop = oldTop + marker.getBoundingClientRect().top - markerTop;
    state.pane.anchor = null;
    terminalScroll?.reset();
    return true;
  }

  /// Single-flight pane polling: never overlap requests, discard answers from a
  /// pane that is no longer open, and reschedule only after the previous read
  /// settled so a slow Herdr cannot pile up requests.
  function runPaneRead({ initial = false } = {}) {
    const gen = paneGeneration;
    const paneId = state.selectedPaneId;
    if (!paneId || !state.paneOpen) return Promise.resolve();
    if (paneInFlightGen === gen) return paneReadPromise;
    clearTimeout(paneTimer);
    paneInFlightGen = gen;
    paneReadPromise = (async () => {
      for (;;) {
        const revision = paneReadRevision;
        await readPaneFrame({ initial, gen, paneId, revision });
        if (gen !== paneGeneration || !state.paneOpen || revision === paneReadRevision) break;
        initial = false;
      }
    })().finally(() => {
      if (paneInFlightGen === gen) { paneInFlightGen = null; paneReadPromise = null; }
      if (gen === paneGeneration && state.paneOpen) {
        clearTimeout(paneTimer);
        const card = findCard(paneId);
        paneTimer = setTimeout(runPaneRead, card?.remote && state.pane.error ? 15000 : card?.readPollMs ?? PANE_POLL_MS);
      }
    });
    return paneReadPromise;
  }

  async function readPaneFrame({ initial, gen, paneId, revision }) {
    if (!initial && (smoothScroll.running || Date.now() < smoothScroll.activeUntil)) return;
    const historyRead = state.pane.source !== 'visible' && state.pane.historyRefresh;
    const readSource = state.pane.source === 'visible' || !historyRead ? 'visible' : state.pane.source;
    if (initial) {
      el.term.textContent = '正在加载输出…';
      state.pane.loaded = false;
    }
    try {
      const historyQuery = historyRead
        ? `&history=1&terminalId=${encodeURIComponent(state.paneIdentity?.terminalId ?? '')}${
          state.pane.historyCursor ? `&cursor=${encodeURIComponent(state.pane.historyCursor)}` : ''}` : '';
      const payload = await api(`/api/panes/${encodeURIComponent(paneId)}/read?lines=${
        readSource === 'visible' ? 1000 : state.pane.lines}&source=${readSource}&ansi=1${historyQuery}`);
      if (gen !== paneGeneration || state.selectedPaneId !== paneId || revision !== paneReadRevision) return;
      state.pane.error = null;
      state.pane.lastReadAt = Date.now();
      const truncatedChanged = state.pane.truncated !== Boolean(payload.truncated);
      if (readSource === state.pane.source) state.pane.truncated = Boolean(payload.truncated);
      if (!payload.history) {
        state.terminalContext = payload.context;
        state.commandState = payload.commandState;
        state.pane.scroll = payload.scroll ?? null;
      }
      if (['unknown', 'staged'].includes(payload.commandState?.phase) && state.paneIdentity) {
        const id = state.paneIdentity.terminalId;
        if (!unknownTerminals.has(id)) unknownTerminals.set(id, payload.commandState.updatedAt);
        state.menuOpen = null;
        showPaneNote('命令结果未确认。请核对当前画面，再点“恢复操作”；不会自动重发。');
      }
      if (state.streamOpen) state.streamFailed = false;
      // Only touch the DOM when the payload actually changed: the poll repeats itself.
      if (historyRead && payload.history) {
        if (!payload.text && payload.history.kind === 'session') {
          const next = state.pane.historyDirection === 'down' ? payload.history.newerCursor : payload.history.nextCursor;
          if (next) {
            state.pane.historyCursor = next;
            schedulePaneRead();
            return;
          }
          if (state.pane.historyDirection === 'down') state.pane.history.forwardCursor = null;
          else { state.pane.history.complete = true; state.pane.history.nextCursor = null; }
          state.pane.historyRefresh = false;
          if (!state.pane.history.pages.length) {
            el.term.textContent = '（暂无可显示的对话记录）';
            state.pane.loaded = true;
            state.pane.raw = '';
            state.pane.text = '';
          }
        } else if (applyHistoryPage(payload)) state.pane.historyRefresh = false;
        updateHistoryControls();
      } else if (readSource === state.pane.source && (payload.text !== state.pane.raw || truncatedChanged || !state.pane.loaded)) {
        applyPaneText(payload.text || '', payload.ansi !== false);
      }
      syncMenuContext();
      updateBanner();
      updatePaneHeader(paneId);
    } catch (err) {
      if (gen !== paneGeneration || state.selectedPaneId !== paneId || revision !== paneReadRevision) return;
      if (historyRead && err.message === 'history_changed') {
        setOutputMode('recent');
        showPaneNote('会话记录已变化，正在重新加载。');
        return;
      }
      if (findCard(paneId)?.remote && err.message === 'remote_busy') {
        // A saturated SSH slot says nothing about connectivity or pane identity.
        // Keep the last frame and let the ordinary bounded poll refresh it.
        applyComposerState();
        return;
      }
      state.pane.error = err.message;
      // Keep whatever is on screen; only warn. Never resend anything.
      if (!findCard(paneId)?.remote) state.streamFailed = true;
      updateBanner();
      setSelectableText(el.termNote, `读取失败（${err.message}）· 显示的是最后一次成功的内容`);
      el.termNote.hidden = false;
      applyComposerState();
    }
  }

  function schedulePaneRead() {
    paneReadRevision += 1;
    clearTimeout(paneTimer);
    if (paneInFlightGen !== paneGeneration) paneTimer = setTimeout(runPaneRead, 0);
  }

  function stopPanePolling() {
    resetSmoothScroll();
    clearTimeout(paneTimer);
    paneTimer = null;
    paneGeneration += 1;
    paneInFlightGen = null;
    paneReadPromise = null;
  }

  async function openPane(paneId) {
    stickyKeys.clear();
    keyboardQueue.clear();
    if (state.paneOpen) saveComposerDraft();
    stopPanePolling();
    const card = findCard(paneId);
    state.selectedPaneId = paneId;
    state.paneOpen = true;
    state.paneIdentity = card ? { paneId, terminalId: card.terminalId } : null;
    el.input.value = composerDrafts.get(card?.terminalId) ?? '';
    el.questionInput.value = questionDrafts.get(card?.terminalId) ?? '';
    state.history = sentHistories.get(card?.terminalId) ?? [];
    state.historyIndex = null;
    historyDraft = '';
    autoGrow();
    state.pane.lines = state.config ? state.config.read.defaultLines : 160;
    state.pane.text = '';
    state.pane.error = null;
    state.pane.lastReadAt = 0;
    state.pane.staged = Boolean(card?.terminalId && stagedTerminals.has(card.terminalId));
    state.pane.notice = null;
    state.pane.scroll = null;
    state.terminalContext = null;
    state.commandState = null;
    state.pendingDraft = null;
    el.draftResolution.hidden = true;
    el.draftPreview.textContent = '';
    setTools(false);
    el.commandsDialog.close();
    el.menuText.value = '';
    el.terminalType.value = '';
    state.scannedCommands = [];
    state.menuOpen = null;
    el.palette.hidden = true;
    el.listView.hidden = true;
    el.paneView.hidden = false;
    setOutputMode('visible');
    state.paletteMode = 'slash';
    renderKeys();
    updatePaneHeader(paneId);
    renderCards();
    await runPaneRead({ initial: true });
  }

  function closePane() {
    stickyKeys.clear();
    keyboardQueue.clear();
    terminalSelection?.reset();
    selectingOutput = false;
    saveComposerDraft();
    dismissDraft();
    setTools(false);
    el.commandsDialog.close();
    stopPanePolling();
    state.paneOpen = false;
    state.paneIdentity = null;
    state.menuOpen = null;
    state.scannedCommands = [];
    el.palette.hidden = true;
    state.pane.text = '';
    state.pane.notice = null;
    el.paneView.hidden = true;
    el.listView.hidden = false;
    render();
  }

  /// Every multi-step operation carries one immutable destination and submit key.
  function captureOperation() {
    const identity = state.paneIdentity;
    return identity ? {
      paneId: identity.paneId,
      terminalId: identity.terminalId,
      generation: paneGeneration,
      harness: findCard(identity.paneId)?.harness,
      submitKey: stagedSubmitKeys.get(identity.terminalId)
        ?? findCard(identity.paneId)?.submitKey
        ?? (state.config?.keyLegends ? legendForCurrentPane().submitKey : null),
    } : null;
  }

  function operationStillCurrent(operation) {
    return Boolean(operation && state.paneOpen
      && operation.generation === paneGeneration
      && state.paneIdentity?.paneId === operation.paneId
      && state.paneIdentity?.terminalId === operation.terminalId
      && !paneIdentityChanged());
  }

  /// Fail closed on stale output, disconnected transport and ambiguous writes.
  function writeBlockedReason(operation = captureOperation()) {
    const card = findCard(operation?.paneId ?? state.selectedPaneId);
    if (card?.readOnly) return state.pane.error
      ? `云端读取失败（${state.pane.error}）· 保留上次内容；不会切换到本机`
      : '此云端连接为只读：可查看当前视口与历史输出，写入和上传已停用。';
    if (card?.remote && !card.sourceConnected) return '云端连接尚未恢复，输入已停用';
    const identity = operation;
    if (!identity?.terminalId) return '没有可用的 pane 身份，已取消发送；请返回列表重新选择';
    if (!operationStillCurrent(operation)) return 'pane 已切换或被替换；未向新 pane 发送';
    if (state.pendingDraft) return '请先确认或取消草稿处理；没有写入终端';
    if (unknownTerminals.has(identity.terminalId)) return '上次操作结果未确认；先核对当前视口，再解除禁写';
    if (state.commandState) return '终端命令处理中或尚未核对，暂不接受其他写入';
    if (state.streamFailed || (!card?.remote && (state.status?.connected !== true || state.view?.herdr?.connected === false))) {
      return '连接尚未恢复，输入已停用';
    }
    const checkedAt = Math.max(state.pane.lastReadAt, operation.checkedAt ?? 0);
    if (!state.pane.loaded || state.pane.error || Date.now() - checkedAt > (card?.remote ? 30000 : 10000)) {
      return '当前视口尚未确认，等刷新后再操作';
    }
    return null;
  }

  async function sendTextToPane(text, { silent = false, operation = captureOperation() } = {}) {
    const reason = writeBlockedReason(operation);
    if (reason) {
      if (!silent) applyComposerState();
      throw Object.assign(new Error(reason), { local: true });
    }
    await api(`/api/panes/${encodeURIComponent(operation.paneId)}/text`, {
      method: 'POST',
      body: JSON.stringify({ text, terminalId: operation.terminalId }),
    });
    operation.checkedAt = Date.now();
    if (operationStillCurrent(operation)) schedulePaneRead();
  }

  async function sendKeysToPane(keys, { silent = false, operation = captureOperation() } = {}) {
    const reason = writeBlockedReason(operation);
    if (reason) {
      if (!silent) applyComposerState();
      throw Object.assign(new Error(reason), { local: true });
    }
    await api(`/api/panes/${encodeURIComponent(operation.paneId)}/keys`, {
      method: 'POST',
      body: JSON.stringify({ keys, terminalId: operation.terminalId }),
    });
    operation.checkedAt = Date.now();
    if (operationStillCurrent(operation)) schedulePaneRead();
  }

  async function runTerminalAction(action, { operation = captureOperation() } = {}) {
    const reason = writeBlockedReason(operation);
    if (state.writeBusy || reason) return reason ? showPaneNote(reason) : undefined;
    state.writeBusy = true;
    applyComposerState();
    try {
      if (action.kind === 'select') {
        showPaneNote('正在确认终端选择…');
        const menu = terminalActions(state.pane.raw, currentHarness(), state.pane).menu;
        if (menu?.sessionConfirm && el.menuSessionOnly.checked) action = { ...action, confirmKey: 's' };
      }
      // Keep the row being read visually anchored on the phone while the
      // terminal scrolls, instead of jumping back to bottom/top.
      const keep = action.kind === 'scroll' ? readingRow() : null;
      if (keep) keep.until = Date.now() + 2500;
      const result = await api(`/api/panes/${encodeURIComponent(operation.paneId)}/action`, {
        method: 'POST', body: JSON.stringify({ terminalId: operation.terminalId, action }),
      });
      if (!operationStillCurrent(operation)) return;
      if (action.kind === 'select') {
        state.pane.notice = null;
        setSelectableText(el.termNote, '');
        el.termNote.hidden = true;
      }
      if (result.scroll) state.pane.scroll = result.scroll;
      if (action.kind === 'latest') {
        el.followOutput.checked = true;
        savePreferences();
        el.termWrap.scrollTop = el.termWrap.scrollHeight;
        el.termWrap.scrollLeft = 0;
      }
      if (action.kind === 'scroll') {
        state.pane.anchor = {
          edge: action.direction === 'up' ? 'preserve-up' : 'preserve-down',
          keep,
          oldTop: el.termWrap.scrollTop,
        };
      }
      schedulePaneRead();
    } catch (error) {
      if (ambiguousWrite(error)) markUnknown(operation);
      else if (operationStillCurrent(operation)) {
        showPaneNote(error.message === 'terminal_action_changed'
          ? '终端画面已变化，未继续操作，正在刷新。'
          : error.message === 'terminal_navigation_unconfirmed' ? '未确认选项移动，没有按确定。正在刷新，请核对选中项。'
          : error.message === 'terminal_scroll_unavailable' ? '当前终端画面不支持翻页，请先退出菜单或刷新视口。'
            : `触屏操作未完成：${error.message}`);
        schedulePaneRead();
      }
    } finally {
      if (operationStillCurrent(operation)) await runPaneRead();
      state.writeBusy = false;
      applyComposerState();
    }
  }

  function canScrollTerminal() {
    return state.paneOpen && state.pane.loaded && !state.writeBusy && !state.menuOpen && !state.pane.answerBusy
      && !state.pane.error && !paneIdentityChanged();
  }

  function updateTerminalScrollControls(blocked = Boolean(writeBlockedReason())) {
    const latest = state.pane.source === 'visible' && state.pane.loaded && !state.pane.truncated
      ? terminalActions(state.pane.raw, currentHarness()).latest : null;
    const nativeHistory = state.pane.scroll?.offset_from_bottom > 0;
    const localHistory = state.pane.source !== 'visible' || el.termWrap.scrollHeight - el.termWrap.scrollTop - el.termWrap.clientHeight > 48;
    el.terminalLatest.hidden = !latest && !localHistory && !nativeHistory;
    el.terminalLatest.disabled = state.writeBusy || ((Boolean(latest) || nativeHistory) && blocked);
    el.terminalLatest.textContent = state.writeBusy && latest ? '正在返回…' : latest?.label ?? '回到最新';
  }

  function loadOlderHistory(delta = 0) {
    if (!state.paneOpen || state.writeBusy || state.menuOpen || state.pane.answerBusy || paneIdentityChanged() || outputHasSelection()) return;
    const wrap = el.termWrap;
    const anchor = { distance: wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight, delta };
    if (state.pane.source === 'visible') {
      setOutputMode('recent', { anchor });
      return;
    }
    if (state.pane.historyRefresh || state.pane.history.complete) return;
    state.pane.historyDirection = 'up';
    state.pane.historyCursor = state.pane.history.nextCursor;
    state.pane.historyRefresh = true;
    updateHistoryControls();
    schedulePaneRead();
  }

  function loadNewerHistory() {
    const history = state.pane.history;
    if (state.pane.historyRefresh || state.pane.answerBusy || (!history?.newer.length && !history?.forwardCursor)) return;
    state.pane.historyDirection = 'down';
    state.pane.historyCursor = history.newer.at(-1) ?? history.forwardCursor;
    state.pane.historyRefresh = true;
    updateHistoryControls();
    schedulePaneRead();
  }

  function readingPosition() {
    if (state.pane.source === 'visible') return null;
    const top = el.termWrap.getBoundingClientRect().top;
    const record = [...el.term.querySelectorAll('[data-history-position]')]
      .find(node => node.getBoundingClientRect().bottom > top + 2);
    if (record) {
      const atStart = record.dataset.answerStart === 'true' && record.getBoundingClientRect().top >= top - 3;
      return atStart ? record.dataset.previousPosition : record.dataset.historyPosition;
    }
    return state.pane.history?.pages[0]?.history.cursor ?? null;
  }

  async function jumpPreviousAnswer() {
    if (!state.paneOpen || !state.paneIdentity || state.writeBusy || state.pane.answerBusy
        || state.pane.historyRefresh || state.menuOpen || paneIdentityChanged()) return;
    if (outputHasSelection()) { showPaneNote('请先取消文字选区，再定位回答。'); return; }
    if (currentHarness() === 'claude' && state.pane.source === 'visible') return jumpClaudeAnswer();
    let cursor = readingPosition();
    stopPanePolling();
    const gen = paneGeneration, paneId = state.selectedPaneId, terminalId = state.paneIdentity.terminalId;
    state.pane.answerBusy = true;
    applyComposerState();
    try {
      for (;;) {
        const payload = await api(`/api/panes/${encodeURIComponent(paneId)}/read?source=recent&history=1&answer=previous&lines=${
          state.pane.lines}&terminalId=${encodeURIComponent(terminalId)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        if (gen !== paneGeneration || paneId !== state.selectedPaneId || !state.paneOpen || paneIdentityChanged()) return;
        if (payload.answer?.found) {
          if (outputHasSelection()) { showPaneNote('已保留文字选区；取消选择后可重新定位。'); return; }
          setOutputMode('recent', { page: payload, anchor: { edge: 'top' } });
          return;
        }
        cursor = payload.answer?.nextCursor;
        if (!cursor) { showPaneNote('没有更早的回答了。'); return; }
      }
    } catch (error) {
      if (gen === paneGeneration && paneId === state.selectedPaneId) {
        showPaneNote(error.message === 'answer_history_unavailable' ? '此会话暂时无法读取回答记录。'
          : error.message === 'history_changed' ? '会话记录已变化，请返回最新后重试。' : `定位失败（${error.message}），可以重试。`);
      }
    } finally {
      if (gen === paneGeneration) {
        state.pane.answerBusy = false;
        applyComposerState();
        schedulePaneRead();
      }
    }
  }

  // Page the PC's full-screen Claude until a final answer starts above the row
  // being read, so the phone keeps the live, coloured terminal frame.
  async function pageClaude(direction, operation) {
    const old = (state.pane.text ?? '').split('\n');
    await api(`/api/panes/${encodeURIComponent(operation.paneId)}/action`, {
      method: 'POST', body: JSON.stringify({ terminalId: operation.terminalId, action: { kind: 'scroll', direction } }),
    });
    for (let tries = 0; tries < 15; tries++) {
      await new Promise(resolve => setTimeout(resolve, 120));
      schedulePaneRead();
      await runPaneRead();
      if (!operationStillCurrent(operation)) return null;
      const shift = frameShift(old, (state.pane.text ?? '').split('\n'));
      if (shift) return shift;
    }
    return 0;
  }

  function showFrameRow(index) {
    const rect = termLineRect(index);
    if (rect) el.termWrap.scrollTop += rect.top - el.termWrap.getBoundingClientRect().top - 4;
  }

  async function jumpClaudeAnswer() {
    const operation = captureOperation();
    const reason = writeBlockedReason(operation);
    if (reason) { showPaneNote(reason); return; }
    state.pane.answerBusy = true;
    applyComposerState();
    try {
      const wrap = el.termWrap;
      const scrolledUp = () => Boolean(terminalActions(state.pane.raw, 'claude', state.pane).latest);
      let lines = (state.pane.text ?? '').split('\n');
      const atEnd = !scrolledUp() && wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 48;
      let before = atEnd ? transcriptRows(lines) : readingRow()?.index ?? transcriptRows(lines);
      let pageRows = 0;
      for (let pages = 0; ; pages++) {
        const limit = transcriptRows(lines);
        const starts = claudeAnswerStarts(lines, { limit, live: !scrolledUp() }).filter(row => row < before);
        if (starts.length) {
          let row = starts.at(-1);
          // Bring more of the answer into the frame when it starts low on it.
          if (pageRows && row > limit / 2 && row - pageRows >= 1) {
            const shift = await pageClaude('down', operation);
            if (!operationStillCurrent(operation)) return;
            if (shift) row += shift;
          }
          showFrameRow(row);
          return;
        }
        if (pages >= 40) { showPaneNote('往上翻了 40 页仍没找到更早的回答。'); return; }
        const shift = await pageClaude('up', operation);
        if (!operationStillCurrent(operation)) return;
        if (!shift || shift < 0) { showPaneNote('没有更早的回答了。'); wrap.scrollTop = 0; return; }
        pageRows = shift;
        before += shift;
        lines = (state.pane.text ?? '').split('\n');
      }
    } catch (error) {
      if (operationStillCurrent(operation)) {
        showPaneNote(error.message === 'terminal_scroll_unavailable' ? '当前终端画面不支持翻页，请先退出菜单。'
          : `定位失败（${error.message}），可以重试。`);
      }
    } finally {
      state.pane.answerBusy = false;
      applyComposerState();
    }
  }

  function queueSmoothScroll(deltaLines, operation = captureOperation()) {
    if (!deltaLines || !operationStillCurrent(operation) || !canScrollTerminal() || outputHasSelection()) return;
    if (writeBlockedReason(operation)) return;
    const harness = currentHarness();
    if (!['codex', 'parked-codex', 'claude', 'agy', 'parked-agy'].includes(harness)
        && !(state.pane.scroll?.max_offset_from_bottom > 0)) return;
    smoothScroll.operation = operation;
    smoothScroll.pending = Math.max(-40, Math.min(40, smoothScroll.pending + deltaLines));
    smoothScroll.activeUntil = Date.now() + 500;
    if (!smoothScroll.running) drainSmoothScroll();
  }

  async function drainSmoothScroll() {
    if (smoothScroll.running) return;
    smoothScroll.running = true;
    try {
      while (smoothScroll.pending !== 0) {
        const op = smoothScroll.operation;
        if (!operationStillCurrent(op) || state.writeBusy || state.menuOpen || outputHasSelection()) break;
        const batch = smoothScroll.pending;
        smoothScroll.pending = 0;
        const direction = batch > 0 ? 'up' : 'down';
        const lines = Math.max(1, Math.min(30, Math.abs(batch)));
        smoothScroll.activeUntil = Date.now() + 500;
        const result = await api(`/api/panes/${encodeURIComponent(op.paneId)}/action`, {
          method: 'POST',
          body: JSON.stringify({ terminalId: op.terminalId, action: { kind: 'scroll', direction, lines } }),
        });
        if (!operationStillCurrent(op)) break;
        state.pane.lastReadAt = Date.now();
        if (result.scroll) state.pane.scroll = result.scroll;
        if (result.frame && typeof result.frame.text === 'string' && result.frame.text !== state.pane.raw) {
          applyPaneText(result.frame.text, result.frame.ansi !== false, {
            pinnedEdge: direction === 'up' ? 'top' : 'bottom',
          });
          updateTerminalScrollControls();
        }
      }
    } catch {
      // Quietly yield to normal polling on transient busy/network errors.
    } finally {
      smoothScroll.running = false;
      smoothScroll.pending = 0;
      smoothScroll.activeUntil = Date.now() + 250;
    }
  }

  function scrollTerminal(direction, operation = captureOperation(), { page = false, lines = null } = {}) {
    if (!operationStillCurrent(operation) || !canScrollTerminal() || outputHasSelection()) return;
    const wrap = el.termWrap;
    const distance = Math.max(80, wrap.clientHeight * 0.8);
    if (page && ((direction === 'up' && wrap.scrollTop > 2)
        || (direction === 'down' && wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight > 2))) {
      wrap.scrollBy({ top: direction === 'up' ? -distance : distance });
      return;
    }
    const harness = currentHarness();
    if (['codex', 'parked-codex', 'claude', 'agy', 'parked-agy'].includes(harness)
        || state.pane.scroll?.max_offset_from_bottom > 0) {
      const action = { kind: 'scroll', direction };
      if (lines && !page) action.lines = lines;
      return runTerminalAction(action, { operation });
    }
  }

  async function returnToLatest() {
    if (!state.paneOpen || state.writeBusy) return;
    if (state.pane.source !== 'visible') {
      setOutputMode('visible');
      const operation = captureOperation();
      await runPaneRead();
      if (!operationStillCurrent(operation)) return;
    }
    if (terminalActions(state.pane.raw, currentHarness(), state.pane).latest || state.pane.scroll?.offset_from_bottom > 0) {
      return runTerminalAction({ kind: 'latest' });
    }
    el.termWrap.scrollTop = el.termWrap.scrollHeight;
    el.termWrap.scrollLeft = 0;
    applyComposerState();
  }

  function showPaneNote(text) {
    state.pane.notice = { text, until: Date.now() + 12000 };
    setSelectableText(el.termNote, text);
    el.termNote.hidden = false;
  }

  function setStaged(staged, operation = captureOperation()) {
    const terminalId = operation?.terminalId;
    if (terminalId) {
      if (staged) {
        stagedTerminals.add(terminalId);
        stagedSubmitKeys.set(terminalId, operation.submitKey);
      } else {
        stagedTerminals.delete(terminalId);
        stagedSubmitKeys.delete(terminalId);
      }
    }
    if (state.paneOpen && state.paneIdentity?.terminalId === terminalId && !paneIdentityChanged()) {
      state.pane.staged = staged;
    }
  }

  function markUnknown(operation) {
    if (!operation?.terminalId) return;
    unknownTerminals.set(operation.terminalId, Date.now());
    if (operationStillCurrent(operation)) {
      showPaneNote('请求结果未确认：请核对当前画面，再点“恢复操作”；不会自动重发。');
      schedulePaneRead();
      applyComposerState();
    }
  }

  function ambiguousWrite(err) {
    return !err.local && (!err.status || err.status >= 500);
  }

  async function sendText({ stageOnly = false, queue = null } = {}) {
    const operation = captureOperation();
    const text = el.input.value;
    if (!operation) return;
    // Codex command-popup confirmation is Enter; ordinary prompts use the
    // configured three-key submit. Remember the distinction for stage-only.
    if (operation?.harness === 'codex' && text === '/mode') {
      showPaneNote('Codex 的计划命令是 /plan；没有发送 /mode。');
      return;
    }
    if (operation?.harness === 'codex' && !findCard(operation.paneId)?.remote && ['/model', '/plan'].includes(text) && !stageOnly) {
      return openCodexCommand(text, { fromComposer: true });
    }
    const slash = /^\/[a-z][a-z0-9-]*(?:[ \t].*)?$/i.test(text);
    if (queue === null) queue = Boolean(!stageOnly && !/^\s*\//.test(text) &&
      legendForCurrentPane().queueKey &&
      (state.terminalContext?.running || findCard(operation.paneId)?.status === 'working'));
    if (queue && slash) return showPaneNote('命令请用“发送”，不会放入消息队列。');
    if (queue) {
      operation.queueKey = legendForCurrentPane().queueKey;
      if (!operation.queueKey) return showPaneNote('此终端尚未确认排队键，没有发送。');
    }
    if (operation?.harness === 'codex' && slash) {
      operation.submitKey = 'enter';
    }
    if (!operation || !text || state.writeBusy || state.menuOpen || state.uploadBusy) return;
    if (state.pane.staged) {
      showPaneNote('终端已有仅输入的文字；请先点「提交」键，或用 Esc 取消，再发新内容。');
      return;
    }
    // Queue checks the live composer on the server; the polled frame can still
    // contain the prompt that the preceding submission has already consumed.
    if (operation.harness === 'codex' && state.terminalContext?.state === 'dirty' && !slash && !queue) {
      showPaneNote('电脑终端已有未提交草稿；没有追加文字。请先处理原草稿，或用「提交」仅发送终端现有内容。');
      return;
    }
    if (!stageOnly && !operation.submitKey) {
      showPaneNote('提交键未确认，请等配置恢复；没有发送文字。');
      return;
    }
    state.writeBusy = true;
    applyComposerState();
    let textSent = false;
    try {
      if (queue) {
        const reason = writeBlockedReason(operation);
        if (reason) throw Object.assign(new Error(reason), { local: true });
        await api(`/api/panes/${encodeURIComponent(operation.paneId)}/queue`, {
          method: 'POST', body: JSON.stringify({ text, terminalId: operation.terminalId }),
        });
      } else await sendTextToPane(text, { operation });
      textSent = true;
      rememberSent(text, operation.terminalId);
      if (composerDrafts.get(operation.terminalId) === text) composerDrafts.delete(operation.terminalId);
      if (state.paneOpen && state.paneIdentity?.terminalId === operation.terminalId && el.input.value === text) {
        setComposerValue('');
      }
      if (!stageOnly && !queue) await sendKeysToPane([operation.submitKey], { operation });
      setStaged(stageOnly, operation);
      if (stageOnly && operationStillCurrent(operation)) showPaneNote('文字已输入终端但未提交；点「提交已输入」继续。');
      else if (operationStillCurrent(operation)) showPaneNote(queue
        ? '已发送原生排队键；本轮结束后执行，空闲时直接开始。' : '文字和提交键已发送，正在刷新终端。');
      schedulePaneRead();
    } catch (err) {
      if (textSent) setStaged(true, operation);
      if (ambiguousWrite(err)) markUnknown(operation);
      else if (operationStillCurrent(operation)) {
        const detail = {
          queue_key_unavailable: '此终端未提供可用的排队键，没有发送',
          remote_keymap_unavailable: '无法读取云端实际键位，未发送提交键',
          approval_or_question_pending: '终端正在等待确认，请先处理确认；没有发送排队键',
        }[err.message] ?? err.message;
        showPaneNote(textSent
          ? `文字已输入终端，提交未完成（${detail}）；勿重发文字。`
          : `发送失败（${detail}）· 未重试`);
      }
    } finally {
      if (operationStillCurrent(operation)) await runPaneRead();
      state.writeBusy = false;
      applyComposerState();
    }
  }

  async function answerQuestion(operation, text) {
    if (!text.trim() || state.writeBusy) return;
    const reason = writeBlockedReason(operation);
    if (reason) return showPaneNote(reason);
    state.writeBusy = true; applyComposerState();
    try {
      await api(`/api/panes/${encodeURIComponent(operation.paneId)}/question-answer`, {
        method: 'POST', body: JSON.stringify({ terminalId: operation.terminalId, text }),
      });
      questionDrafts.delete(operation.terminalId);
      if (operationStillCurrent(operation)) { el.questionInput.value = ''; showPaneNote('回答已提交，正在同步提问状态。'); }
      schedulePaneRead();
    } catch (error) {
      if (ambiguousWrite(error)) markUnknown(operation);
      else if (operationStillCurrent(operation)) showPaneNote(error.message === 'question_has_draft'
        ? '电脑提问区已有回答草稿，未追加。可用终端提交键发送原回答，或先处理原草稿。'
        : error.message === 'question_changed' ? '终端提问已变化，未发送，请刷新后核对。'
          : `回答未发送：${error.message}`);
    } finally { state.writeBusy = false; applyComposerState(); }
  }

  async function sendKeys(keys, { operation = captureOperation() } = {}) {
    if (state.writeBusy) return;
    state.writeBusy = true;
    applyComposerState();
    for (const button of el.keys.querySelectorAll('button[data-key]')) button.disabled = true;
    try {
      await sendKeysToPane(keys, { operation });
      if (keys.length === 1 && keys[0] === operation?.submitKey) {
        setStaged(false, operation);
        if (operationStillCurrent(operation) && !state.menuOpen) showPaneNote(`提交键已发送（${keys[0]}），正在刷新终端。`);
      }
      return true;
    } catch (err) {
      if (ambiguousWrite(err)) markUnknown(operation);
      else if (operationStillCurrent(operation)) showPaneNote(`按键发送失败（${err.message}）· 未重试`);
      return false;
    } finally {
      if (operationStillCurrent(operation)) await runPaneRead();
      state.writeBusy = false;
      applyComposerState();
    }
  }

  function queueKeyboardKey(key, { sticky = false } = {}) {
    const operation = keyboardOperation ?? captureOperation();
    if (key.startsWith(':')) {
      stickyKeys.toggle(key.slice(1));
      applyComposerState();
      return;
    }
    const reason = writeBlockedReason(operation);
    if (reason || (state.writeBusy && !keyboardOperation)) {
      return showPaneNote(`按键未发送：${reason ?? '另一项操作正在进行'}`);
    }
    const base = key === 'submit' ? operation.submitKey : key;
    if (!base) return showPaneNote('提交键未确认，未发送按键。');
    const next = sticky ? stickyKeys.take(base) : base;
    // Keep commit, wake and other state-changing actions out of arrow batches.
    const single = next === operation.submitKey || !/^(?:up|down|left|right|backspace|space)$/.test(next);
    if (!keyboardQueue.add(next, single)) {
      keyboardOverflow = true;
      showPaneNote('按键太快，队列已满；超出的按键未发送。');
      applyComposerState();
      return;
    }
    if (!keyboardOperation) void drainKeyboard(operation);
    else applyComposerState();
  }

  async function drainKeyboard(operation) {
    keyboardOperation = operation;
    state.writeBusy = true;
    applyComposerState();
    try {
      let keys;
      while ((keys = keyboardQueue.next())) {
        const mapped = operationStillCurrent(operation) && operation.harness === 'claude'
          && state.pane.source === 'visible' && !state.pane.truncated && keys.length === 1
          ? claudeModelDigit(claudeMenu(state.pane.raw), keys[0]) : null;
        const sequence = mapped ?? keys;
        for (let offset = 0; offset < sequence.length; offset += 8) {
          await sendKeysToPane(sequence.slice(offset, offset + 8), { operation });
        }
        if (!mapped && keys.length === 1 && keys[0] === operation.submitKey) setStaged(false, operation);
        if (operationStillCurrent(operation)) {
          await runPaneRead();
          revealMenuSelection();
        }
      }
      if (keyboardOverflow && operationStillCurrent(operation)) showPaneNote('按键队列已处理；超出的按键未发送。');
    } catch (error) {
      const dropped = keyboardQueue.clear();
      const unconfirmed = ambiguousWrite(error);
      if (unconfirmed) markUnknown(operation);
      if (operationStillCurrent(operation)) {
        const remote = findCard(operation.paneId)?.remote;
        const unsupported = /unsupported_key|invalid_key/.test(error.message);
        const detail = remote && unsupported ? '远端不支持这个按键'
          : remote && unconfirmed ? '远端未确认，或不支持这个按键' : error.message;
        showPaneNote(`按键${unconfirmed ? '未确认' : '未发送'}（${detail}）${dropped ? `；已取消剩余 ${dropped} 键` : ''}。${unconfirmed ? '核对画面后恢复操作。' : ''}未重试。`);
      }
    } finally {
      keyboardOverflow = false;
      keyboardOperation = null;
      state.writeBusy = false;
      applyComposerState();
    }
  }

  function setupVirtualKeyboard() {
    const buttonFor = (key, sticky) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.keyboardKey = key;
      button.textContent = displayKey(key.replace(/^:/, ''));
      const direction = { up: '向上', down: '向下', left: '向左', right: '向右', backspace: '退格' }[key];
      if (direction) button.setAttribute('aria-label', direction);
      if (key.startsWith(':')) button.setAttribute('aria-pressed', 'false');
      if (key === 'submit') {
        const binding = document.createElement('span');
        binding.className = 'keyboard-binding';
        button.appendChild(binding);
      }
      bindKeyButton(button, () => queueKeyboardKey(key, { sticky }));
      return button;
    };
    for (const keys of keyboardRows) {
      const row = document.createElement('div');
      row.className = 'keyboard-row';
      row.append(...keys.map(key => buttonFor(key, true)));
      el.keyboard.appendChild(row);
    }
    el.menuDigits.append(...digits.map(key => buttonFor(key, false)));
    bindKeyButton(el.keyboardToggle, () => {
      if (findCard(state.selectedPaneId)?.readOnly) return;
      keyboardOpen = !keyboardOpen;
      stickyKeys.clear();
      try { localStorage.setItem(keyboardPreference, keyboardOpen ? '1' : '0'); } catch { /* storage unavailable */ }
      applyComposerState();
      if (keyboardOpen && state.pane.source === 'visible' && !outputHasSelection()) {
        requestAnimationFrame(() => {
          el.termWrap.scrollTop = el.termWrap.scrollHeight;
          revealMenuSelection();
        });
      }
    });
  }

  async function openAgentMenu(kind) {
    const action = menuAction(kind);
    if (!action || state.writeBusy || state.menuOpen) return;
    if (state.pane.source !== 'visible') {
      setOutputMode('visible');
      await runPaneRead();
    }
    if (findCard(state.selectedPaneId)?.remote && action.command) {
      if (el.input.value.trim() || state.pane.staged) return showPaneNote('请先处理当前草稿。');
      setComposerValue(action.command);
      return sendText();
    }
    if (currentHarness() === 'codex') return openCodexCommand(action.command);
    if (!action.keepsDraft && (el.input.value.trim() || state.pane.staged)) {
      showPaneNote('请先处理草稿或已输入终端的文字，再打开模型／模式菜单。');
      return;
    }
    const card = findCard(state.selectedPaneId);
    if (!card || card.kind !== 'agent') return;
    const operation = captureOperation();
    if (action.command && !operation?.submitKey) {
      showPaneNote('提交键未确认，菜单命令未发送。');
      return;
    }
    state.writeBusy = true;
    state.menuOpen = 'opening';
    applyComposerState();
    let commandSent = false;
    let fallbackNote = null;
    try {
      if (action.command) {
        await sendTextToPane(action.command, { operation });
        commandSent = true;
        await sendKeysToPane([operation.harness === 'codex' ? 'enter' : operation.submitKey], { operation });
      } else {
        await sendKeysToPane([action.key], { operation });
        if (String(operation.harness ?? '').toLowerCase() === 'agy' && action.key === 'alt+p') fallbackNote = await agyModelFallback(operation);
      }
      if (!operationStillCurrent(operation)) return;
      state.menuOpen = 'opening';
      setOutputMode('visible');
      showPaneNote(fallbackNote ?? `已向 ${card.harnessLabel} 发送命令，等待视口确认；若菜单未出现，请勿重复输入。`);
      const openingToken = state.menuOpeningToken = Symbol('menu-opening');
      setTimeout(() => {
        if (state.menuOpeningToken === openingToken
          && state.paneIdentity?.terminalId === operation.terminalId && state.menuOpen === 'opening') {
          state.menuOpen = null;
          showPaneNote('尚未识别菜单。请核对当前视口，终端导航键始终可用；没有自动重发。');
          applyComposerState();
        }
      }, 5000);
    } catch (err) {
      if (commandSent) setStaged(true, operation);
      if (ambiguousWrite(err)) markUnknown(operation);
      else if (operationStillCurrent(operation)) {
        state.menuOpen = null;
        showPaneNote(commandSent
          ? `命令已输入但未提交（${err.message}）；请核对视口。`
          : `打开菜单失败（${err.message}）· 未重试`);
      }
    } finally {
      state.writeBusy = false;
      applyComposerState();
    }
  }

  // agy sessions started before the Alt+P wrapper ignore Alt+P. If no model
  // picker shows up and the agy input box is provably empty, type /model once.
  async function agyModelFallback(operation) {
    let text = '';
    const deadline = Date.now() + 1800;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 450));
      if (!operationStillCurrent(operation)) return;
      const payload = await api(`/api/panes/${encodeURIComponent(operation.paneId)}/read?source=visible&lines=1000&ansi=1`);
      if (payload.truncated) return;
      text = payload.text;
      if (agyMenu(text)) return;
    }
    if (!operationStillCurrent(operation) || state.pane.staged || !operation.submitKey) return;
    const empty = agyComposerEmpty(text);
    if (empty !== true) {
      return empty === false ? '这个 agy 会话不支持 Alt+P（旧版启动）；输入框里有字，没有自动改发 /model。清空输入框再点，或重开这个会话。' : null;
    }
    await sendTextToPane('/model', { operation });
    await sendKeysToPane([operation.submitKey], { operation });
    return '这个 agy 会话不支持 Alt+P（旧版启动），已改发 /model 打开模型菜单。';
  }

  async function previewDraft(command, fromComposer) {
    const operation = captureOperation();
    const reason = writeBlockedReason(operation);
    if (reason || state.writeBusy) return showPaneNote(reason ?? '操作正在进行');
    state.writeBusy = true;
    applyComposerState();
    try {
      const preview = await api(`/api/panes/${encodeURIComponent(operation.paneId)}/commands/draft`, {
        method: 'POST', body: JSON.stringify({ terminalId: operation.terminalId }),
      });
      if (!operationStillCurrent(operation)) return;
      state.pendingDraft = { command, fromComposer, preview, operation };
      el.draftPreview.textContent = preview.text;
      el.draftConfirm.textContent = command === '/plan' ? '保留草稿并进入 Plan' : '保留草稿并打开模型';
      el.draftResolution.hidden = false;
      el.termNote.hidden = true;
    } catch (err) {
      if (operationStillCurrent(operation)) {
        showPaneNote((err.payload?.reason ?? err.payload?.error ?? err.message) === 'running_draft'
          ? '运行中的终端已有草稿；请先处理输入区，再切换模型或 Plan。没有中断任务、清空或发送草稿。'
          : `无法安全读取草稿（${err.payload?.error ?? err.message}）；没有清空或发送。请刷新视口。`);
        schedulePaneRead();
      }
    } finally {
      state.writeBusy = false;
      applyComposerState();
    }
  }

  function dismissDraft() {
    state.pendingDraft = null;
    el.draftResolution.hidden = true;
    el.draftPreview.textContent = '';
    applyComposerState();
  }

  async function openCodexCommand(command, { fromComposer = false, replaceDraftHash = null } = {}) {
    if (state.writeBusy || state.menuOpen || state.pane.staged) return;
    if (state.pane.source !== 'visible') {
      setOutputMode('visible');
      await runPaneRead();
    }
    const operation = captureOperation();
    const reason = writeBlockedReason(operation);
    if (reason) return showPaneNote(reason);
    // The polled frame can still show a command that has just been submitted.
    // Let the command endpoint check the live composer before offering recovery.
    state.writeBusy = true;
    state.menuOpen = 'opening';
    applyComposerState();
    showPaneNote('正在检查终端输入区并等待命令稳定；只提交一次，不自动重试。');
    const operationId = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
    try {
      const result = await api(`/api/panes/${encodeURIComponent(operation.paneId)}/commands`, {
        method: 'POST', body: JSON.stringify({ terminalId: operation.terminalId, operationId, command,
          ...(replaceDraftHash ? { replaceDraftHash } : {}) }),
      });
      if (!operationStillCurrent(operation)) return;
      state.menuOpen = result.outcome === 'model-menu' ? 'model' : null;
      state.commandState = null;
      if (fromComposer && result.textAttempted) { rememberSent(command, operation.terminalId); setComposerValue(''); }
      if (result.phase === 'confirmed') {
        showPaneNote(result.outcome === 'plan-active'
          ? `本机已确认 Plan mode${replaceDraftHash ? '；原草稿可在「更多」中取回' : ''}。`
          : '终端已确认模型菜单；用下方 ↑↓ 选择、Enter 确定、Esc 返回。');
      } else {
        state.commandState = result;
        markUnknown(operation);
      }
      schedulePaneRead();
    } catch (err) {
      if (!operationStillCurrent(operation)) return;
      state.menuOpen = null;
      if (ambiguousWrite(err)) markUnknown(operation);
      else {
        const explanations = {
          terminal_draft: '电脑终端已有未提交草稿；没有追加命令。请先处理原草稿。',
          running_draft: '运行中的终端已有草稿；没有自动中断任务或清空草稿。请先处理输入区。',
          cli_command_disabled_running: '本机 Codex 已收到命令，但明确禁止任务运行中切换 Plan。请在本轮结束后再点；没有中断任务，模型和其他按键仍可用。',
          composer_boundary_unknown: '无法确认终端输入区为空；没有发送。请检查当前视口。',
          terminal_operation_locked: '另一个操作正在处理或结果未确认；没有重复发送。',
          truncated_viewport: '终端视口不完整，未发送命令。',
          draft_changed: '电脑草稿在确认后发生变化，已停止切换；没有清空新草稿，请重新核对。',
          draft_clear_not_confirmed: '未能确认输入区已清空，已停止并禁写；没有再次清空或追加命令。',
        };
        showPaneNote(explanations[err.payload?.reason ?? err.message] ?? `命令未执行：${err.payload?.reason ?? err.message}`);
        if (!replaceDraftHash && (err.payload?.reason ?? err.message) === 'terminal_draft') {
          state.writeBusy = false;
          await previewDraft(command, fromComposer);
        }
      }
    } finally {
      if (operationStillCurrent(operation)) await runPaneRead();
      state.writeBusy = false;
      applyComposerState();
    }
  }

  function applyPreferences() {
    el.term.style.fontSize = `${state.preferences.fontSize}px`;
    el.fontSize.value = String(state.preferences.fontSize);
    el.followOutput.checked = state.preferences.follow;
    el.wrapOutput.checked = state.preferences.wrap;
    el.term.classList.toggle('nowrap', state.pane.source === 'visible' && !state.preferences.wrap);
  }

  function setTools(open) {
    if (open && !el.terminalSettings.open) el.terminalSettings.showModal();
    else if (!open && el.terminalSettings.open) el.terminalSettings.close();
    el.menuDone.setAttribute('aria-expanded', String(open));
  }

  function savePreferences() {
    state.preferences = { fontSize: Number(el.fontSize.value), follow: el.followOutput.checked, wrap: el.wrapOutput.checked };
    try { localStorage.setItem('herdr-terminal-preferences', JSON.stringify(state.preferences)); } catch { /* private mode */ }
    applyPreferences();
  }

  async function menuKey(key) {
    if (key === 'enter' && isParkedAgent(currentHarness())) return sessionWake?.wake(findCard(state.selectedPaneId));
    if (state.writeBusy) return;
    const menu = state.pane.source === 'visible' ? terminalActions(state.pane.raw, currentHarness(), state.pane).menu : null;
    if (key === 'enter' && menu?.confirm) {
      return runTerminalAction({ kind: 'select', menu: menu.identity, option: menu.options[menu.selected].id });
    }
    if (await sendKeys([key])) {
      revealMenuSelection();
    }
  }

  async function typeTerminal(input) {
    const text = input.value, operation = captureOperation();
    if (!text || state.writeBusy) return;
    const reason = writeBlockedReason(operation);
    if (reason) return showPaneNote(reason);
    if (/[\x00-\x1f\x7f]/.test(text)) return showPaneNote('终端直接输入仅接受单行文字。');
    state.writeBusy = true; applyComposerState();
    try {
      await sendTextToPane(text, { operation });
      if (operationStillCurrent(operation)) {
        input.value = '';
        input.blur();
        setTools(false);
        showPaneNote('文字已输入终端，未按提交键。');
      }
    } catch (error) {
      if (ambiguousWrite(error)) markUnknown(operation);
      else if (operationStillCurrent(operation)) showPaneNote(`输入未完成：${error.message}`);
    } finally { state.writeBusy = false; applyComposerState(); }
  }

  async function navigateQuestion(name = 'questionKey') {
    setTools(false);
    const key = legendForCurrentPane()[name];
    if (!key) return;
    if (state.pane.source !== 'visible') { setOutputMode('visible'); await runPaneRead(); }
    if (key !== 'remote-native') return menuKey(key);
    const operation = captureOperation(), reason = writeBlockedReason(operation);
    if (state.writeBusy || reason) return showPaneNote(reason ?? '正在操作');
    state.writeBusy = true; applyComposerState();
    try {
      await api(`/api/panes/${encodeURIComponent(operation.paneId)}/question`, { method: 'POST',
        body: JSON.stringify({ terminalId: operation.terminalId, direction: name === 'questionBackKey' ? 'back' : 'forward' }) });
      if (operationStillCurrent(operation)) schedulePaneRead();
    } catch (error) {
      if (ambiguousWrite(error)) markUnknown(operation);
      else if (operationStillCurrent(operation)) showPaneNote(`提问导航未完成：${error.message}`);
    } finally { state.writeBusy = false; applyComposerState(); }
  }

  function revealMenuSelection() {
    if (state.pane.source !== 'visible' || outputHasSelection()) return;
    const claude = currentHarness() === 'claude' ? claudeMenu(state.pane.raw) : null;
    const agy = !claude && currentHarness() === 'agy' ? agyMenu(state.pane.raw) : null;
    const picked = claude ?? agy;
    if (!picked && !ompModelMenu(state.pane.raw)) return;
    const lines = el.term.textContent.split('\n');
    const row = picked ? lines.findLastIndex(line => line.trim() === picked.selection)
      : lines.findIndex(line => line.includes('❯'));
    if (row < 0) return;
    const col = Math.max(0, lines[row].indexOf(agy ? '>' : '❯'));
    const style = getComputedStyle(el.term);
    const lineHeight = parseFloat(style.lineHeight);
    el.termWrap.scrollTop = Math.max(0, row * lineHeight - el.termWrap.clientHeight / 3);
    el.termWrap.scrollLeft = Math.max(0, col * parseFloat(style.fontSize) * 0.6 - 24);
  }

  async function searchMenu(event) {
    event.preventDefault();
    const operation = captureOperation();
    if (state.writeBusy || writeBlockedReason(operation)) return;
    state.writeBusy = true;
    applyComposerState();
    try {
      // Read again before replacing search text; never turn it into a chat message.
      const payload = await api(`/api/panes/${encodeURIComponent(operation.paneId)}/read?source=visible&lines=1000&ansi=1`);
      if (!operationStillCurrent(operation) || payload.truncated || !ompModelMenu(payload.text)?.search) {
        throw Object.assign(new Error('菜单已变化，请刷新后重试'), { local: true });
      }
      operation.checkedAt = Date.now();
      const query = el.menuSearchInput.value.trim();
      if (query.length > 120 || /[\x00-\x1f\x7f]/.test(query)) throw Object.assign(new Error('搜索限 120 字单行文字'), { local: true });
      await sendKeysToPane(['ctrl+u'], { operation });
      if (query) await sendTextToPane(query, { operation });
      el.menuSearchInput.blur();
    } catch (err) {
      if (ambiguousWrite(err)) markUnknown(operation);
      else if (operationStillCurrent(operation)) showPaneNote(`搜索未完成（${err.message}），没有按 Enter。`);
    } finally {
      state.writeBusy = false;
      applyComposerState();
      await runPaneRead();
      revealMenuSelection();
    }
  }

  async function uploadImages(files, identity = uploadTarget) {
    uploadTarget = null;
    el.imageInput.value = '';
    if (!files.length || state.writeBusy || state.uploadBusy || state.menuOpen || state.pane.staged) return;
    if (!identity || state.paneIdentity !== identity || paneIdentityChanged()) {
      return showPaneNote('上传目标已切换，请在目标 Agent 中重新选择图片。');
    }
    const remote = Boolean(findCard(identity.paneId)?.remote);
    const allowed = state.config?.upload?.types ?? [];
    const max = state.config?.upload?.maxImageBytes ?? 8 * 1024 * 1024;
    if (files.some(file => !allowed.includes(file.type) || file.size < 1 || file.size > max)) {
      showPaneNote(`本批未上传：仅支持每张 ${max / 1048576} MiB 以内的 PNG、JPEG、WebP、GIF（HEIC 请先转换）。`);
      return;
    }
    const reason = writeBlockedReason();
    if (reason) return showPaneNote(reason);
    state.uploadBusy = true;
    applyComposerState();
    let completed = 0;
    try {
      for (const file of files) {
        const target = findCard(identity.paneId);
        if (target?.terminalId !== identity.terminalId || (target.remote && !target.sourceConnected)) {
          throw new Error('上传目标已变化或离线');
        }
        const result = await api(
          `/api/panes/${encodeURIComponent(identity.paneId)}/image?terminalId=${encodeURIComponent(identity.terminalId)}`,
          { method: 'POST', headers: { 'Content-Type': file.type, 'X-Herdr-Panel-Upload': '1' }, body: file },
        );
        const current = state.paneOpen && state.paneIdentity?.paneId === identity.paneId
          && state.paneIdentity?.terminalId === identity.terminalId && !paneIdentityChanged();
        const draft = current ? el.input.value : composerDrafts.get(identity.terminalId) ?? '';
        const prefix = draft && !draft.endsWith('\n') ? '\n' : '';
        const attached = `${draft}${prefix}请读取这张图片文件：${result.path}`;
        composerDrafts.set(identity.terminalId, attached);
        completed++;
        if (current) {
          setComposerValue(attached);
          showPaneNote(`${completed}/${files.length} 张已上传到${remote ? '云端' : '电脑'}，已加入草稿，尚未发送。`);
        } else {
          showPaneNote(`${completed}/${files.length} 张已保留在原 Agent 草稿中，未发送到当前 Agent。`);
        }
      }
    } catch (err) {
      showPaneNote(`已上传 ${completed}/${files.length} 张；${err.message === 'upload_storage_full'
        ? '图片目录达到容量上限' : `上传未完成（${err.message}）`}。保留已上传图片，未重试剩余图片。`);
    } finally {
      state.uploadBusy = false;
      el.imageInput.value = '';
      applyComposerState();
    }
  }

  function autoGrow() {
    el.input.style.height = 'auto';
    el.input.style.height = `${Math.min(el.input.scrollHeight, 140)}px`;
  }

  // -------------------------------------------------------- composer history
  function rememberSent(text, id = state.paneIdentity?.terminalId) {
    const value = text.trim();
    if (!value || !id) return;
    const history = sentHistories.get(id) ?? [];
    if (history.at(-1) !== text) history.push(text);
    if (history.length > 50) history.shift();
    if (sentHistories.size >= 64 && !sentHistories.has(id)) sentHistories.delete(sentHistories.keys().next().value);
    sentHistories.set(id, history);
    if (id === state.paneIdentity?.terminalId) {
      state.history = history;
      state.historyIndex = null;
    }
  }

  function setComposerValue(text) {
    el.input.value = text;
    saveComposerDraft();
    autoGrow();
    const end = text.length;
    el.input.setSelectionRange?.(end, end);
    updateSlashPalette();
    applyComposerState();
  }

  function saveComposerDraft() {
    const id = state.paneIdentity?.terminalId;
    if (!id) return;
    if (el.input.value) {
      if (composerDrafts.size >= 64 && !composerDrafts.has(id)) {
        composerDrafts.delete(composerDrafts.keys().next().value);
      }
      composerDrafts.set(id, el.input.value);
    } else {
      composerDrafts.delete(id);
    }
  }

  function historyPrev() {
    if (!state.history.length) return false;
    if (state.historyIndex === null) historyDraft = el.input.value;
    state.historyIndex =
      state.historyIndex === null
        ? state.history.length - 1
        : Math.max(0, state.historyIndex - 1);
    setComposerValue(state.history[state.historyIndex]);
    return true;
  }

  function historyNext() {
    if (state.historyIndex === null) return false;
    state.historyIndex += 1;
    if (state.historyIndex >= state.history.length) {
      state.historyIndex = null;
      setComposerValue(historyDraft);
      return true;
    }
    setComposerValue(state.history[state.historyIndex]);
    return true;
  }

  // ------------------------------------------------------- slash command list
  function harnessSlashCommands() {
    const card = state.selectedPaneId ? findCard(state.selectedPaneId) : null;
    const harness = card?.harness ? String(card.harness).toLowerCase() : null;
    const specific = (harness && state.slash.harnesses[harness]) || [];
    const seen = new Set(specific.map((entry) => entry.cmd));
    const base = [...specific, ...(state.slash.default ?? []).filter((entry) => !seen.has(entry.cmd))];
    const scanned = state.scannedCommands.map((cmd) => ({ cmd, desc: '' }));
    const known = new Set(base.map((entry) => entry.cmd));
    return [...base, ...scanned.filter((entry) => !known.has(entry.cmd))];
  }

  // ------------------------------------------------------------ key legends
  function legendForCurrentPane() {
    const card = state.selectedPaneId ? findCard(state.selectedPaneId) : null;
    const harness = card?.harness ? String(card.harness).toLowerCase() : null;
    const specific = harness ? state.keyLegends.harnesses[harness] : null;
    const legend = specific ?? state.keyLegends.default ?? { submitKey: 'enter', keys: [] };
    if (!card?.remote) return legend;
    return { ...legend, submitKey: card.submitKey, queueKey: card.queueKey ?? null,
      questionKey: card.questionKey ?? null, questionBackKey: card.questionBackKey ?? null,
      liveSource: '云端实时键位',
      keys: [
        { key: card.submitKey, label: '提交', desc: '按云端当前提交键发送', submit: true, row: true },
        ...legend.keys.filter(entry => !entry.submit).map(entry =>
          entry.key === 'enter' ? { ...entry, desc: '原生 Enter／菜单确定' } : entry),
      ] };
  }

  function makeKeyButton(entry) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.key = entry.key;
    if (entry.submit) button.classList.add('is-submit');
    if (entry.accent) button.classList.add('is-accent');
    const key = document.createElement('span');
    key.className = 'k';
    key.textContent = entry.label;
    const fn = document.createElement('span');
    fn.className = 'f';
    fn.textContent = entry.submit ? '发送草稿／提交已输入' : entry.desc;
    button.append(key, fn);
    button.title = entry.key === 'remote-submit' ? entry.desc : `${entry.label}（${entry.key}）：${entry.desc}`;
    button.addEventListener('click', () => {
      setTools(false);
      if (state.paletteMode === 'legend') el.palette.hidden = true;
      if (entry.submit && el.input.value && !state.pane.staged) sendText();
      else if (entry.submit) {
        const operation = captureOperation();
        if (operation?.submitKey) sendKeys([operation.submitKey], { operation });
      } else sendKeys([entry.key]);
    });
    return button;
  }

  /// The key row is rebuilt per pane so each harness shows what its keys do.
  function renderKeys() {
    el.keys.replaceChildren(el.keysHelp, el.moreLines);
    el.keysHelp.textContent = '全部终端按键';
    applyComposerState();
  }

  function showLegendSheet() {
    const card = state.selectedPaneId ? findCard(state.selectedPaneId) : null;
    const legend = legendForCurrentPane();
    const harnessName = card?.harnessLabel ?? '通用';
    state.paletteMode = 'legend';
    el.paletteTitle.textContent = `终端按键 · ${harnessName}`;
    el.paletteScan.hidden = true;
    const items = legend.keys.map((entry) => {
      const row = makeKeyButton(entry);
      row.className = 'palette-item legend-item';
      return row;
    });
    const note = document.createElement('p');
    note.className = 'palette-empty';
    note.textContent = legend.liveSource
      ? `键位来源：${legend.liveSource}`
      : '终端按键';
    el.paletteList.replaceChildren(...items, note);
    el.palette.hidden = false;
  }

  function updateSlashPalette() {
    const value = el.input.value;
    if (!state.paneOpen || !value.startsWith('/') || /\s/.test(value)) {
      // A legend sheet stays open until the user starts a slash command.
      if (!(state.paletteMode === 'legend' && state.paneOpen)) el.palette.hidden = true;
      return;
    }
    state.paletteMode = 'slash';
    el.paletteScan.hidden = false;
    const prefix = value.toLowerCase();
    const matches = harnessSlashCommands()
      .filter((entry) => entry.cmd.toLowerCase().startsWith(prefix))
      .slice(0, 24);
    el.paletteTitle.textContent = matches.length
      ? `${matches.length} 个命令${state.scannedCommands.length ? '（含 pane 扫描）' : ''}`
      : '没有匹配的命令';
    if (!matches.length) {
      const empty = document.createElement('p');
      empty.className = 'palette-empty';
      empty.textContent = '可以读取当前视口中的命令；不会向终端输入。';
      el.paletteList.replaceChildren(empty);
      el.palette.hidden = false;
      return;
    }
    el.paletteList.replaceChildren(
      ...matches.map((entry) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'palette-item';
        const cmd = document.createElement('span');
        cmd.className = 'cmd';
        cmd.textContent = entry.cmd;
        const desc = document.createElement('span');
        desc.className = 'desc';
        desc.textContent = entry.desc ?? '';
        button.append(cmd, desc);
        button.addEventListener('click', () => {
          setComposerValue(entry.cmd);
          el.input.focus();
          el.palette.hidden = true;
        });
        return button;
      }),
    );
    el.palette.hidden = false;
  }

  function renderCommandBrowser() {
    const query = el.commandsFilter.value.trim().toLowerCase();
    const entries = harnessSlashCommands().filter(entry =>
      `${entry.cmd} ${entry.desc ?? ''}`.toLowerCase().includes(query));
    const nodes = entries.map(entry => {
      const button = document.createElement('button');
      button.type = 'button';
      const code = document.createElement('code'), label = document.createElement('span');
      code.textContent = entry.cmd; label.textContent = entry.desc ?? '';
      button.append(code, label);
      button.addEventListener('click', () => {
        if (el.input.value.trim()) {
          el.commandsNote.textContent = '输入框有未发送草稿，请先处理草稿。';
          el.commandsNote.hidden = false;
          return;
        }
        el.commandsDialog.close();
        setComposerValue(entry.cmd);
        el.palette.hidden = true;
        el.input.focus();
      });
      return button;
    });
    if (!nodes.length) {
      const empty = document.createElement('p');
      empty.textContent = '没有匹配的命令';
      nodes.push(empty);
    }
    el.commandsList.replaceChildren(...nodes);
  }

  /// Read only the current viewport; never type `/` or Esc behind the user's back.
  async function scanPaneMenu() {
    const operation = captureOperation();
    if (!operation) return;
    el.paletteScan.disabled = true;
    el.paletteTitle.textContent = '正在读取当前视口…';
    try {
      const res = await api(
        `/api/panes/${encodeURIComponent(operation.paneId)}/read?lines=80&source=visible`,
      );
      if (!operationStillCurrent(operation)) return;
      const found = new Set();
      for (const match of (res.text ?? '').matchAll(/\/([a-z][a-z0-9-]{1,22})/g)) {
        const token = match[1];
        if (token.includes('.')) continue;
        found.add(`/${token}`);
      }
      state.scannedCommands = [...found];
      updateSlashPalette();
    } catch (err) {
      el.paletteTitle.textContent = `扫描失败：${err.message}`;
    } finally {
      el.paletteScan.disabled = false;
    }
  }

  // ------------------------------------------------------------- data + live
  async function loadSession() {
    try {
      const payload = await api('/api/session');
      state.view = payload.view;
      state.status = payload.status;
      render();
      updateBanner();
      applyComposerState();
    } catch (err) {
      state.streamFailed = true;
      setBanner('无法连接面板服务，正在重试…', 'offline');
      applyComposerState();
    }
  }

  let streamRetryTimer = null;
  let streamRetryDelay = STREAM_RETRY_MIN_MS;

  // The browser retries a dropped stream by itself, but gives up for good when
  // the reconnect is answered with anything but an event stream (panel service
  // restarting, tunnel down while the computer sleeps). Without this the page
  // stayed on "正在重连…" with writes blocked until it was reloaded by hand.
  function scheduleStreamRetry() {
    if (streamRetryTimer || document.hidden) return;
    streamRetryTimer = setTimeout(() => {
      streamRetryTimer = null;
      connectStream();
    }, streamRetryDelay);
    streamRetryDelay = Math.min(streamRetryDelay * 2, STREAM_RETRY_MAX_MS);
  }

  function connectStream() {
    clearTimeout(streamRetryTimer);
    streamRetryTimer = null;
    if (stream) stream.close();
    state.streamOpen = false;
    stream = new EventSource('/api/stream');
    const source = stream;
    stream.addEventListener('open', () => {
      if (source !== stream) return;
      state.streamOpen = true;
      state.streamFailed = false;
      streamRetryDelay = STREAM_RETRY_MIN_MS;
      clearInterval(fallbackTimer);
      fallbackTimer = null;
      loadSession();
    });
    stream.addEventListener('session', (event) => {
      if (source !== stream) return;
      try {
        const payload = JSON.parse(event.data);
        state.view = payload.view;
        state.status = payload.status;
        state.streamFailed = false;
        render();
        updateBanner();
        applyComposerState();
      } catch {
        /* ignore malformed frame */
      }
    });
    stream.addEventListener('status', (event) => {
      if (source !== stream) return;
      try {
        state.status = JSON.parse(event.data);
        updateBanner();
        applyComposerState();
      } catch {
        /* ignore malformed frame */
      }
    });
    stream.addEventListener('error', () => {
      if (source !== stream) return;
      state.streamOpen = false;
      state.streamFailed = true;
      updateBanner();
      applyComposerState();
      if (!fallbackTimer) fallbackTimer = setInterval(loadSession, FALLBACK_POLL_MS);
      if (source.readyState === EventSource.CLOSED) scheduleStreamRetry();
    });
  }

  let hiddenAt = 0;
  // Called whenever the page may have missed events: back from the background,
  // restored from the page cache, or the network coming back.
  function resumeLive({ force = false } = {}) {
    const away = hiddenAt ? Date.now() - hiddenAt : 0;
    hiddenAt = 0;
    if (force || !stream || stream.readyState !== EventSource.OPEN || away > STREAM_STALE_AFTER_HIDDEN_MS) {
      streamRetryDelay = STREAM_RETRY_MIN_MS;
      connectStream();
    }
    loadSession();
    if (state.paneOpen) schedulePaneRead();
  }

  function setSearchOpen(open, { focus = false } = {}) {
    const show = open || Boolean(el.search.value);
    el.search.hidden = !show;
    el.searchToggle.setAttribute('aria-expanded', String(show));
    el.searchToggle.classList.toggle('active', show);
    if (show && focus) el.search.focus({ preventScroll: true });
  }

  // -------------------------------------------------------------------- boot
  async function boot() {
    try {
      state.config = await api('/api/config');
    } catch {
      state.config = { read: { defaultLines: 160, maxLines: 1000 } };
    }
    state.pane.lines = state.config.read.defaultLines;
    setupPush({ api, publicUrl: state.config.publicUrl });
    setupSessionCreate({ api, getView: () => state.view,
      currentCard: () => findCard(state.selectedPaneId), refresh: loadSession, openPane });
    sessionWake = setupSessionWake({ api, refresh: loadSession, render,
      currentCard: () => findCard(state.selectedPaneId) });
    setupReorder({ api, getView: () => state.view, refresh: loadSession, onManualOrder: () => {
      state.sortOverridden = true; state.sortMode = 'spaces'; paintSortToggle();
    } });
    cardDrag = setupCardDrag({
      list: el.cards,
      feedback: document.getElementById('card-order-feedback'),
      message: document.getElementById('card-order-message'),
      retry: document.getElementById('card-order-refresh'),
      api, getView: () => state.view, refresh: loadSession, render: renderCards,
      onManualOrder: () => {
        state.sortOverridden = true; state.sortMode = 'spaces'; paintSortToggle();
      },
    });
    cardSwipe = setupCardSwipe({ list: el.cards, api, getView: () => state.view,
      refresh: loadSession, render: renderCards, getDrag: () => cardDrag, onManualOrder: () => {
        state.sortOverridden = true; state.sortMode = 'spaces'; paintSortToggle();
      } });
    state.sortMode = state.config.agentPanelSort === 'priority' ? 'priority' : 'spaces';
    state.slash = state.config.slashCommands ?? { default: [], harnesses: {} };
    state.keyLegends = state.config.keyLegends ?? { default: null, harnesses: {} };
    paintSortToggle();
    renderKeys();
    await loadSession();
    connectStream();

    el.search.addEventListener('input', () => {
      state.query = el.search.value;
      renderCards();
    });
    el.showShells.addEventListener('change', () => {
      state.showShells = el.showShells.checked;
      renderCards();
    });
    el.sortToggle.addEventListener('click', () => {
      state.sortOverridden = true;
      state.sortMode = state.sortMode === 'priority' ? 'spaces' : 'priority';
      paintSortToggle();
      renderCards();
    });
    el.searchToggle.addEventListener('click', () => {
      if (el.search.hidden) {
        setSearchOpen(true, { focus: true });
        return;
      }
      el.search.value = '';
      state.query = '';
      renderCards();
      setSearchOpen(false);
    });
    el.search.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') el.search.blur();
    });
    el.listOptionsOpen.addEventListener('click', () => {
      if (!el.listOptions.open) el.listOptions.showModal();
    });
    el.listOptionsClose.addEventListener('click', () => el.listOptions.close());
    // Tapping the dimmed area outside the sheet closes it, like the other sheets.
    el.listOptions.addEventListener('click', (event) => {
      if (event.target === el.listOptions) el.listOptions.close();
    });
    el.listOptions.addEventListener('close', () => {
      clearTimeout(logoutArmTimer);
      logoutArmed = false;
      el.logout.textContent = '退出登录';
    });
    // The reorder sheet opens on top; two stacked sheets would trap the first one.
    el.orderOpen.addEventListener('click', () => el.listOptions.close());
    el.refresh.addEventListener('click', async () => {
      el.refresh.disabled = true;
      el.refresh.textContent = '刷新中…';
      try {
        if (!stream || stream.readyState !== EventSource.OPEN) connectStream();
        await loadSession();
      } finally {
        el.refresh.disabled = false;
        el.refresh.textContent = '立即刷新';
        el.listOptions.close();
      }
    });
    let logoutArmed = false;
    let logoutArmTimer;
    el.logout.addEventListener('click', async () => {
      // Signing out by a stray tap means typing the token again on a phone.
      if (!logoutArmed) {
        logoutArmed = true;
        el.logout.textContent = '再点一次确认退出';
        logoutArmTimer = setTimeout(() => {
          logoutArmed = false;
          el.logout.textContent = '退出登录';
        }, 4000);
        return;
      }
      clearTimeout(logoutArmTimer);
      try {
        await api('/api/logout', { method: 'POST' });
      } catch {
        /* ignore */
      }
      location.replace('/login.html');
    });
    el.back.addEventListener('click', closePane);
    el.composer.addEventListener('submit', (event) => {
      event.preventDefault();
      const running = state.terminalContext?.running || findCard(state.selectedPaneId)?.status === 'working';
      sendText({ queue: Boolean(running && legendForCurrentPane().queueKey && !/^\s*\//.test(el.input.value)) });
    });
    el.queueSend.addEventListener('click', () => sendText({ queue: true }));
    el.questionComposer.addEventListener('submit', event => {
      event.preventDefault();
      const operation = captureOperation();
      if (operation) answerQuestion(operation, el.questionInput.value);
    });
    el.questionInput.addEventListener('input', () => {
      const id = state.paneIdentity?.terminalId;
      if (!id) return;
      if (questionDrafts.size >= 32 && !questionDrafts.has(id)) questionDrafts.delete(questionDrafts.keys().next().value);
      questionDrafts.set(id, el.questionInput.value);
    });
    el.queueMore.addEventListener('click', () => { setTools(false); sendText({ queue: true }); });
    for (const [button, name] of [[el.openQuestion, 'questionKey'], [el.questionShortcut, 'questionKey'], [el.questionNext, 'questionKey'], [el.questionBack, 'questionBackKey']]) {
      button.addEventListener('click', () => navigateQuestion(name));
    }
    el.steerSend.addEventListener('click', () => { setTools(false); sendText({ queue: false }); });
    el.input.addEventListener('input', () => {
      saveComposerDraft();
      applyComposerState();
    });
    el.term.addEventListener('pointerdown', () => { selectingOutput = true; });
    document.addEventListener('pointerup', () => { selectingOutput = false; });
    document.addEventListener('pointercancel', () => { selectingOutput = false; });
    terminalSelection = setupTerminalSelection({
      element: el.term,
      elements: selectableOutput,
      tools: document.getElementById('selection-tools'),
      button: document.getElementById('selection-copy'),
      dismiss: document.getElementById('selection-dismiss'),
      status: document.getElementById('selection-status'),
      owner: () => state.paneOpen && !paneIdentityChanged() ? state.paneIdentity : null,
      fallback: text => {
        document.getElementById('copy-text').value = text;
        document.getElementById('copy-search').value = '';
        document.getElementById('copy-matches').textContent = '';
        document.getElementById('copy-status').textContent = '浏览器未允许直接复制，已保留所选文字。';
        copyMatch = -1;
        document.getElementById('copy-dialog').showModal();
        document.getElementById('copy-text').focus({ preventScroll: true });
        document.getElementById('copy-text').select();
      },
    });
    document.getElementById('copy-output').addEventListener('click', () => {
      setTools(false);
      document.getElementById('copy-text').value = state.pane.text;
      document.getElementById('copy-status').textContent = '';
      document.getElementById('copy-search').value = '';
      document.getElementById('copy-matches').textContent = '';
      copyMatch = -1;
      document.getElementById('copy-dialog').showModal();
    });
    document.getElementById('copy-close').addEventListener('click', () => document.getElementById('copy-dialog').close());
    document.getElementById('copy-select').addEventListener('click', () => document.getElementById('copy-text').select());
    let copyMatch = -1;
    const findOutput = (direction = 0) => {
      const text = document.getElementById('copy-text');
      const query = document.getElementById('copy-search').value.toLowerCase();
      const source = text.value.toLowerCase(), positions = [];
      if (query) {
        for (let start = 0; start <= source.length - query.length;) {
          const index = source.indexOf(query, start);
          if (index < 0) break;
          positions.push(index); start = index + query.length;
        }
      }
      copyMatch = positions.length ? (direction ? (copyMatch + direction + positions.length) % positions.length : 0) : -1;
      document.getElementById('copy-matches').textContent = query
        ? positions.length ? `${copyMatch + 1} / ${positions.length}` : '没有匹配' : '';
      if (copyMatch < 0) return;
      const index = positions[copyMatch];
      text.setSelectionRange(index, index + query.length);
      // Native textarea selection keeps copying available without rewriting ANSI output.
      if (direction) text.focus({ preventScroll: true });
      const line = text.value.slice(0, index).split('\n').length - 1;
      text.scrollTop = Math.max(0, line * parseFloat(getComputedStyle(text).lineHeight) - text.clientHeight / 2);
    };
    document.getElementById('copy-search').addEventListener('input', () => findOutput());
    document.getElementById('copy-prev').addEventListener('click', () => findOutput(-1));
    document.getElementById('copy-next').addEventListener('click', () => findOutput(1));
    document.getElementById('copy-selected').addEventListener('click', async () => {
      const text = document.getElementById('copy-text');
      if (text.selectionStart === text.selectionEnd) text.select();
      const selected = text.value.slice(text.selectionStart, text.selectionEnd);
      const copied = await copyText(selected);
      document.getElementById('copy-status').textContent = copied ? '已复制' : '文字已选中，请长按选择“复制”。';
    });
    el.stage.addEventListener('click', () => { setTools(false); sendText({ stageOnly: true }); });
    el.commitStaged.addEventListener('click', () => {
      const operation = captureOperation();
      if (!operation?.submitKey) return showPaneNote('提交键未确认，未发送按键。');
      sendKeys([operation.submitKey], { operation });
    });
    el.outputMode.addEventListener('click', () => {
      setOutputMode('visible');
    });
    el.openModel.addEventListener('click', () => openAgentMenu('model'));
    el.quickModel.addEventListener('click', () => openAgentMenu('model'));
    el.foldToggle.addEventListener('click', toggleAllChildren);
    el.openPlan.addEventListener('click', () => openAgentMenu('plan'));
    setupVirtualKeyboard();
    bindKeyButton(el.menuUp, () => queueKeyboardKey('up'));
    bindKeyButton(el.menuDown, () => queueKeyboardKey('down'));
    el.terminalLatest.addEventListener('click', returnToLatest);
    el.previousAnswer.addEventListener('click', jumpPreviousAnswer);
    for (const [button, direction] of [[el.terminalPageUp, 'up'], [el.terminalPageDown, 'down']]) {
      button.addEventListener('click', () => { setTools(false); scrollTerminal(direction, captureOperation(), { page: true }); });
    }
    terminalScroll = setupTerminalScroll({ element: el.termWrap, capture: captureOperation, current: operationStillCurrent,
      enabled: canScrollTerminal, selected: outputHasSelection, navigate: scrollTerminal,
      stream: queueSmoothScroll,
      prefetch: direction => state.pane.source !== 'visible' && !state.pane.historyRefresh
        && (direction === 'up' ? !state.pane.history?.complete : state.pane.history?.newer.length > 0 || Boolean(state.pane.history?.forwardCursor)),
      changed: () => { if (state.paneOpen) updateTerminalScrollControls(); } });
    el.menuSelect.addEventListener('click', () => {
      const question = currentHarness() === 'codex' ? codexQuestionMenu(state.pane.raw) : null;
      menuKey(question?.submitKey ?? (question ? legendForCurrentPane().submitKey : 'enter'));
    });
    el.menuCancel.addEventListener('click', () => {
      if (currentHarness() === 'codex' && codexQuestionMenu(state.pane.raw)) navigateQuestion('questionBackKey');
      else menuKey('esc');
    });
    for (const key of ['left', 'right', 'tab', 'backspace']) {
      bindKeyButton(document.getElementById(`menu-${key}`), () => queueKeyboardKey(key));
    }
    el.menuSearchForm.addEventListener('submit', searchMenu);
    for (const [form, input] of [[el.menuTextForm, el.menuText], [el.terminalTypeForm, el.terminalType]]) {
      form.addEventListener('submit', event => { event.preventDefault(); typeTerminal(input); });
    }
    for (const key of ['enter', 'tab', 'esc', 'backspace', 'space', 'up', 'down', 'left', 'right', 'pageup', 'pagedown', 'home', 'end', ...'abcdefghijklmnopqrstuvwxyz0123456789']) {
      const option = document.createElement('option');
      option.value = key; option.textContent = key.toUpperCase();
      el.customKey.appendChild(option);
    }
    const customKeyValue = () => [...el.customKeyForm.querySelectorAll('input:checked')]
      .map(input => input.value).concat(el.customKey.value).join('+');
    el.customKeyForm.addEventListener('change', () => {
      el.customKeySend.title = `发送 ${customKeyValue()}`;
      el.customKeySend.setAttribute('aria-label', el.customKeySend.title);
    });
    el.customKeyForm.addEventListener('submit', event => {
      event.preventDefault();
      const key = customKeyValue();
      setTools(false);
      menuKey(key);
    });
    el.commandsOpen.addEventListener('click', () => {
      el.commandsFilter.value = '';
      el.commandsNote.hidden = true;
      renderCommandBrowser();
      el.commandsDialog.showModal();
    });
    el.commandsFilter.addEventListener('input', renderCommandBrowser);
    document.getElementById('commands-close').addEventListener('click', () => el.commandsDialog.close());
    el.menuDone.addEventListener('click', () => setTools(!el.terminalSettings.open));
    el.menuSessionOnly.addEventListener('change', applyComposerState);
    for (const button of el.menuExtra.querySelectorAll('button[data-terminal-key]')) {
      button.addEventListener('click', () => { setTools(false); menuKey(button.dataset.terminalKey); });
    }
    for (const button of el.menuExtra.querySelectorAll('button[data-edit-key]')) {
      button.addEventListener('click', () => {
        setTools(false);
        runTerminalAction({ kind: 'edit', key: button.dataset.editKey });
      });
    }
    for (const button of document.querySelectorAll('[data-quick-command]')) {
      button.addEventListener('click', () => {
        setTools(false);
        if (el.input.value.trim()) return showPaneNote('输入框已有草稿，未覆盖。');
        setComposerValue(button.dataset.quickCommand);
      });
    }
    el.menuChat.addEventListener('click', () => {
      if (state.writeBusy || looksLikeTerminalMenu(state.pane.text)) return;
      state.menuOpen = null;
      setTools(false);
      applyComposerState();
      showPaneNote('已切回输入；若终端仍有菜单，请先用上方 Esc 返回。');
    });
    el.resolveUnknown.addEventListener('click', async () => {
      const identity = state.paneIdentity;
      if (!identity || el.resolveUnknown.disabled) return;
      if (state.commandState) {
        state.writeBusy = true;
        applyComposerState();
        try {
          await api(`/api/panes/${encodeURIComponent(identity.paneId)}/commands/recover`, { method: 'POST',
            body: JSON.stringify({ terminalId: identity.terminalId, operationId: state.commandState.operationId }) });
          if (state.paneIdentity !== identity) return;
          state.commandState = null;
        } catch (err) {
          showPaneNote(`尚不能解除：${err.message}；没有自动重发。`);
          return;
        } finally {
          state.writeBusy = false;
          applyComposerState();
        }
      }
      unknownTerminals.delete(identity.terminalId);
      setTools(false);
      applyComposerState();
      showPaneNote('已解除禁写。若上次文字已在终端，请不要重复发送。');
    });
    el.toolsClose.addEventListener('click', () => setTools(false));
    el.terminalSettings.addEventListener('close', () => el.menuDone.setAttribute('aria-expanded', 'false'));
    el.terminalSettings.addEventListener('click', event => {
      if (event.target !== el.terminalSettings) return;
      const rect = el.terminalSettings.getBoundingClientRect();
      if (event.clientY < rect.top || event.clientX < rect.left || event.clientX > rect.right) setTools(false);
    });
    el.draftCancel.addEventListener('click', dismissDraft);
    el.draftConfirm.addEventListener('click', async () => {
      const pending = state.pendingDraft;
      if (!pending || !operationStillCurrent(pending.operation)) return dismissDraft();
      if (preservedDrafts.size >= 8 && !preservedDrafts.has(pending.operation.terminalId)) {
        showPaneNote('手机已保留 8 个终端的草稿，请先取回；没有清空新的草稿。');
        return;
      }
      // Preserve BEFORE asking the server to clear. Keep it even on errors.
      const prior = preservedDrafts.get(pending.operation.terminalId) ?? [];
      if (prior.length >= 8) return showPaneNote('当前终端已保留 8 份草稿，请先取回；没有清空或切换。');
      prior.push(pending.preview.text);
      preservedDrafts.set(pending.operation.terminalId, prior);
      dismissDraft();
      await openCodexCommand(pending.command, { fromComposer: pending.fromComposer, replaceDraftHash: pending.preview.hash });
    });
    el.restoreDraft.addEventListener('click', () => {
      const prior = preservedDrafts.get(state.paneIdentity?.terminalId);
      if (!prior?.length) return;
      // Explicit local recovery, never a terminal write or auto-submit.
      const text = prior.pop();
      setComposerValue(el.input.value ? `${el.input.value}\n${text}` : text);
      if (!prior.length) preservedDrafts.delete(state.paneIdentity.terminalId);
      setTools(false);
      applyComposerState();
      showPaneNote('原草稿已取回手机输入框，尚未发送。页面刷新会清除内存中的未取回草稿。');
    });
    el.fontSize.addEventListener('change', savePreferences);
    el.followOutput.addEventListener('change', savePreferences);
    el.wrapOutput.addEventListener('change', savePreferences);
    el.viewportRefresh.addEventListener('click', () => {
      if (state.pane.source !== 'visible') setOutputMode('visible');
      else schedulePaneRead();
      setTools(false);
    });
    el.attachImage.addEventListener('click', () => {
      uploadTarget = state.paneIdentity;
      setTools(false);
      el.imageInput.click();
    });
    el.imageInput.addEventListener('change', () => uploadImages([...el.imageInput.files]));
    el.imageInput.addEventListener('cancel', () => { uploadTarget = null; });
    el.input.addEventListener('paste', event => {
      const files = [...(event.clipboardData?.items ?? [])].filter(item => item.kind === 'file')
        .map(item => item.getAsFile()).filter(Boolean);
      if (!files.length) return;
      event.preventDefault();
      if (el.attachImage.disabled) return showPaneNote('当前不能上传图片，请等正在执行的操作结束。');
      const text = event.clipboardData.getData('text/plain');
      if (text) {
        el.input.setRangeText(text, el.input.selectionStart, el.input.selectionEnd, 'end');
        el.input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      uploadImages(files, state.paneIdentity);
    });
    el.input.addEventListener('input', () => {
      autoGrow();
      updateSlashPalette();
    });
    el.input.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      const start = el.input.selectionStart ?? 0;
      const end = el.input.selectionEnd ?? 0;
      const onFirstLine = !el.input.value.slice(0, start).includes('\n');
      const onLastLine = !el.input.value.slice(end).includes('\n');
      if (event.key === 'ArrowUp' && onFirstLine) {
        if (historyPrev()) event.preventDefault();
      } else if (event.key === 'ArrowDown' && onLastLine) {
        if (historyNext()) event.preventDefault();
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        sendText();
      } else if (event.key === 'Escape') {
        el.palette.hidden = true;
      }
    });
    el.histPrev.addEventListener('click', () => { setTools(false); historyPrev(); });
    el.histNext.addEventListener('click', () => { setTools(false); historyNext(); });
    el.paletteScan.addEventListener('click', () => scanPaneMenu());
    el.paletteClose.addEventListener('click', () => { el.palette.hidden = true; });
    el.keysHelp.addEventListener('click', () => { setTools(false); showLegendSheet(); });
    for (const button of el.keys.querySelectorAll('button[data-key]')) {
      button.addEventListener('click', () => sendKeys([button.dataset.key]));
    }
    el.moreLines.addEventListener('click', () => {
      setTools(false);
      loadOlderHistory();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        stopPanePolling();
        state.pane.lastReadAt = 0;
        applyComposerState();
      } else {
        resumeLive();
      }
    });
    window.addEventListener('pageshow', (event) => { if (event.persisted) resumeLive({ force: true }); });
    window.addEventListener('online', () => resumeLive({ force: true }));
    window.addEventListener('beforeunload', () => stream?.close());
    setInterval(() => {
      if (state.view) el.updated.textContent = relativeTime(state.view.generatedAt);
    }, 15000);
  }

  try {
    const saved = JSON.parse(localStorage.getItem('herdr-terminal-preferences'));
    if ([10, 12, 14, 16].includes(saved?.fontSize) && typeof saved.follow === 'boolean') {
      state.preferences = { fontSize: saved.fontSize, follow: saved.follow, wrap: saved.wrap !== false };
    }
  } catch { /* storage is optional; never contains authentication or terminal data */ }
  applyPreferences();
  if (window.visualViewport) {
    let viewportFrame;
    const syncViewport = () => {
      cancelAnimationFrame(viewportFrame);
      viewportFrame = requestAnimationFrame(() => {
        const viewport = window.visualViewport;
        if (viewport.scale !== 1) return; // Leave accessibility zoom alone.
        document.documentElement.style.setProperty('--viewport-height', `${Math.round(viewport.height)}px`);
        document.documentElement.style.setProperty('--viewport-top', `${Math.round(viewport.offsetTop)}px`);
        if (state.menuOpen) revealMenuSelection();
      });
    };
    window.visualViewport.addEventListener('resize', syncViewport, { passive: true });
    window.visualViewport.addEventListener('scroll', syncViewport, { passive: true });
    syncViewport();
  }
  boot();
})();
