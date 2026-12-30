// Reads Herdr's session.snapshot and turns it into the panel's view model.
// Read-only: this module never calls a focus/scroll/mutating Herdr method.
import { harnessColor, harnessLabel, desktopRows, ALLOWED_TOKEN_KEY } from './harness-colors.mjs';
import { followStatus } from './status-feed.mjs';

export { ALLOWED_METHODS } from './allowlist.mjs';

const SHELL_STATUS = 'unknown';

function pickTitle(pane, tab) {
  const title = typeof pane.title === 'string' ? pane.title.trim() : '';
  if (title) return { title, titleSource: 'title' };
  const stripped = typeof pane.terminal_title_stripped === 'string' ? pane.terminal_title_stripped.trim() : '';
  if (stripped) return { title: stripped, titleSource: 'terminal_title_stripped' };
  return {
    title: `tab ${tab?.label || tab?.number || '?'}（Herdr 未提供标题）`,
    titleSource: 'placeholder',
  };
}

function sanitizeTokens(tokens) {
  if (!tokens || typeof tokens !== 'object') return {};
  const out = {};
  for (const [key, value] of Object.entries(tokens)) {
    if (!ALLOWED_TOKEN_KEY.test(key)) continue;
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    out[key] = trimmed.slice(0, 120);
  }
  return out;
}

export const STATUS_PRIORITY = {
  blocked: 4,
  done: 3, // Herdr models "done" as idle-not-yet-seen, which the desktop ranks above working
  working: 2,
  idle: 1,
  unknown: 0,
};

/// Mirrors Herdr's `agent_panel_sort = "priority"`: attention first, then the
/// most recent state change. Falls back to the given (Spaces) order for ties.
/// (Herdr also distinguishes idle-seen from idle-unseen; the API exposes that as
/// the `done` status, so the ranking above is faithful.)
export function sortAgentsByPriority(cards) {
  return cards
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

export function buildView(snapshot, { colorMap }) {
  const workspaces = snapshot.workspaces ?? [];
  const tabs = snapshot.tabs ?? [];
  const panes = snapshot.panes ?? [];
  const agentRows = snapshot.agents ?? [];

  const agentByPane = new Map(agentRows.map((row) => [row.pane_id, row]));
  const tabById = new Map(tabs.map((tab) => [tab.tab_id, tab]));
  const tabsByWorkspace = new Map();
  for (const tab of tabs) {
    if (!tabsByWorkspace.has(tab.workspace_id)) tabsByWorkspace.set(tab.workspace_id, []);
    tabsByWorkspace.get(tab.workspace_id).push(tab);
  }
  const panesByTab = new Map();
  for (const pane of panes) {
    if (!panesByTab.has(pane.tab_id)) panesByTab.set(pane.tab_id, []);
    panesByTab.get(pane.tab_id).push(pane);
  }
  const workspaceById = new Map(workspaces.map((workspace) => [workspace.workspace_id, workspace]));

  // Desktop (Spaces) order: workspaces in order, then tabs in tab order, then
  // panes in layout order. This is exactly what agent_panel_entries_from does.
  const orderedPanes = [];
  const tabIndexByTab = new Map();
  for (const workspace of workspaces) {
    const workspaceTabs = tabsByWorkspace.get(workspace.workspace_id) ?? [];
    workspaceTabs.forEach((tab, index) => tabIndexByTab.set(tab.tab_id, index));
    for (const tab of workspaceTabs) {
      for (const pane of panesByTab.get(tab.tab_id) ?? []) orderedPanes.push(pane);
    }
  }
  // Any pane whose workspace is not in the snapshot still gets listed.
  for (const pane of panes) {
    if (!orderedPanes.includes(pane)) orderedPanes.push(pane);
  }

  const cards = [];
  // Delegated child sessions carry `spawned_by=<parent session id>`. Only the
  // resolved parent pane id leaves the server; the session ids stay private.
  const spawnedBy = new Map();
  const paneBySession = new Map();
  for (const pane of orderedPanes) {
    const tab = tabById.get(pane.tab_id);
    const workspace = workspaceById.get(pane.workspace_id);
    const agentRow = agentByPane.get(pane.pane_id) ?? pane;
    const harness = agentRow.agent ?? null;
    const workspaceTabCount = (tabsByWorkspace.get(pane.workspace_id) ?? []).length;
    const tokens = sanitizeTokens({ ...pane.tokens, ...agentRow.tokens });
    // A parent whose spawned child is still working (token written by herdr-session-parking)
    // reads as working, matching the desktop sidebar; blocked keeps its own state.
    const rawStatus = harness ? agentRow.agent_status ?? 'unknown' : SHELL_STATUS;
    const activity = { ...pane.tokens, ...agentRow.tokens };
    const baseStatus = harness === 'agy' && activity.agy_db_state === 'idle' &&
      ['working', 'unknown'].includes(rawStatus) ? 'idle' : rawStatus;
    const groupRunning = activity.session_parked !== 'true' && (activity.child_running ||
      activity.bg_running === 'true' || (harness === 'agy' && activity.agy_db_state === 'working'));
    const status = groupRunning && ['idle', 'done', 'unknown'].includes(baseStatus) ? 'working' : baseStatus;
    const { title, titleSource } = pickTitle({ ...pane, ...agentRow }, tab);
    const displayAgent = String(agentRow.display_agent ?? pane.display_agent ?? '').trim() || harnessLabel(harness);
    const card = {
      paneId: pane.pane_id,
      terminalId: pane.terminal_id ?? agentRow.terminal_id ?? null,
      workspaceId: pane.workspace_id,
      workspaceLabel: workspace?.label ?? pane.workspace_id,
      workspaceNumber: workspace?.number ?? 0,
      tabId: pane.tab_id,
      tabNumber: tab?.number ?? 0,
      tabLabel: tab?.label ?? '',
      tabIndex: tabIndexByTab.get(pane.tab_id) ?? 0,
      // Herdr only renders the tab token when the workspace holds more than one tab.
      showTabLabel: workspaceTabCount > 1,
      stateChangeSeq: Number(agentRow.state_change_seq ?? 0),
      harness,
      harnessLabel: harnessLabel(harness),
      displayAgent,
      color: harnessColor(colorMap, harness, tokens),
      status,
      title,
      titleSource,
      kind: harness ? 'agent' : 'terminal',
      focused: Boolean(agentRow.focused),
      cwd: pane.foreground_cwd || pane.cwd || null,
      tokens,
      model: tokens.model ?? null,
      separator: harness === 'maki' && /[━─]{3,}/u.test(title) && /[━─]{2,}/u.test(displayAgent),
      retentionSeparator: pane.tokens?.sidebar_separator === 'workspace-retention',
    };
    for (const session of [(agentRow.agent_session ?? pane.agent_session)?.value,
      activity.agy_title_session, activity.parked_session_id, activity.claude_title_session,
      pane.terminal_id, pane.pane_id]) {
      if (session && !paneBySession.has(String(session))) paneBySession.set(String(session), card.paneId);
    }
    const parentSession = String(pane.tokens?.spawned_by ?? agentRow.tokens?.spawned_by ?? '').trim();
    if (parentSession && !card.separator) spawnedBy.set(card, parentSession);
    card.sidebarRows = desktopRows(card, colorMap);
    const identity = card.sidebarRows.flat().find(segment => segment.fg
      && (segment.token === 'agent' || segment.token.startsWith('$harness_')));
    if (identity) card.color = identity.fg;
    cards.push(card);
  }

  // Desktop folds a child under the nearest main row above it; prefer the real
  // parent when its session is known and sits in the same workspace.
  let lastMain = null;
  for (const card of cards) {
    card.child = spawnedBy.has(card);
    if (card.separator) { lastMain = null; continue; }
    if (!card.child) { lastMain = card; card.parentPaneId = null; continue; }
    const known = cards.find(other => other.paneId === paneBySession.get(spawnedBy.get(card)));
    const parent = known && known.workspaceId === card.workspaceId && !spawnedBy.has(known) ? known
      : lastMain?.workspaceId === card.workspaceId ? lastMain : null;
    card.parentPaneId = parent?.paneId ?? null;
    if (!parent) card.child = false;
  }

  const cardsByWorkspace = new Map();
  for (const card of cards) {
    if (!cardsByWorkspace.has(card.workspaceId)) cardsByWorkspace.set(card.workspaceId, []);
    cardsByWorkspace.get(card.workspaceId).push(card);
  }

  const workspaceViews = workspaces.map((workspace) => {
    const workspaceTabs = (tabsByWorkspace.get(workspace.workspace_id) ?? []).map((tab) => ({
        id: tab.tab_id,
        number: tab.number,
        label: tab.label,
        focused: Boolean(tab.focused),
        status: tab.agent_status ?? 'unknown',
        paneCount: tab.pane_count ?? (panesByTab.get(tab.tab_id) ?? []).length,
      }));
    const workspaceCards = cardsByWorkspace.get(workspace.workspace_id) ?? [];
    const activePane = (panesByTab.get(workspace.active_tab_id) ?? [])[0];
    return {
      id: workspace.workspace_id,
      number: workspace.number,
      label: workspace.label,
      cwd: workspace.cwd || activePane?.foreground_cwd || activePane?.cwd || workspaceCards.find(card => card.cwd)?.cwd || null,
      focused: Boolean(workspace.focused),
      status: workspace.agent_status ?? 'unknown',
      tabCount: workspaceTabs.length,
      paneCount: workspace.pane_count ?? 0,
      agentCount: workspaceCards.filter((card) => card.kind === 'agent').length,
      tabs: workspaceTabs,
      agents: workspaceCards,
    };
  });

  // Flat list keeps the desktop (Spaces) order; the client may re-sort by
  // attention with sortAgentsByPriority.
  const flatAgents = cards.slice();

  return {
    generatedAt: new Date().toISOString(),
    herdr: { version: snapshot.version ?? null, protocol: snapshot.protocol ?? null, connected: true },
    desktopStyle: { revision: colorMap.revision ?? 0, stale: colorMap.configStale ?? false,
      agentPanelSort: colorMap.agentPanelSort ?? 'spaces' },
    focused: {
      workspaceId: snapshot.focused_workspace_id ?? null,
      tabId: snapshot.focused_tab_id ?? null,
      paneId: snapshot.focused_pane_id ?? null,
    },
    counts: {
      workspaces: workspaces.length,
      tabs: tabs.length,
      panes: panes.length,
      agents: cards.filter((card) => card.kind === 'agent').length,
    },
    workspaces: workspaceViews,
    agents: flatAgents,
  };
}

export function viewSignature(view) {
  return JSON.stringify({
    focused: view.focused,
    counts: view.counts,
    connected: view.herdr?.connected ?? null,
    desktopStyle: view.desktopStyle,
    agents: view.agents.map((card) => [
      card.paneId,
      card.terminalId,
      card.harness,
      card.status,
      card.title,
      card.tabNumber,
      card.focused,
      card.model,
      card.cwd,
      card.color,
      card.sidebarRows,
      card.separator,
      card.retentionSeparator,
      card.stateChangeSeq,
    ]),
    workspaces: view.workspaces.map((w) => [w.id, w.label, w.cwd, w.status, w.tabCount]),
    tabs: view.workspaces.map((w) => w.tabs.map((t) => [t.id, t.label, t.number, t.status])),
  });
}

export function emptyView(message) {
  return {
    generatedAt: new Date().toISOString(),
    herdr: { version: null, protocol: null, connected: false, error: message ?? null },
    focused: { workspaceId: null, tabId: null, paneId: null },
    counts: { workspaces: 0, tabs: 0, panes: 0, agents: 0 },
    workspaces: [],
    agents: [],
  };
}

// Keeps a cached view fresh: polls Herdr, reacts to subscription events, and
// notifies listeners when something actually changed.
export class SessionWatcher {
  #pipe;
  #logger;
  #colorMap;
  #pollMs;
  #view = emptyView('not loaded yet');
  #signature = '';
  #listeners = new Set();
  #statusListeners = new Set();
  #status = { connected: false, subscribed: false, lastOkAt: null, lastError: null };
  #inFlight = null;
  #timer = null;
  #subscription = null;
  #subscribedPanes = '';
  #resubscribeTimer = null;
  #remotes;
  #refreshStyles;
  #statusEndpoint;
  #stopStatus;
  #covered = new Set();
  #desired = new Set();
  #directKey = '';
  #refreshTimer;

  constructor({ pipe, logger, colorMap, pollMs = 2500, remotes = null, refreshStyles = () => {}, statusEndpoint }) {
    this.#pipe = pipe;
    this.#logger = logger;
    this.#colorMap = colorMap;
    this.#pollMs = pollMs;
    this.#remotes = remotes;
    this.#refreshStyles = refreshStyles;
    this.#statusEndpoint = statusEndpoint;
    this.#remotes?.onChange(() => this.#emit('session'));
  }

  get view() {
    return this.#remotes?.merge(this.#view) ?? this.#view;
  }

  get status() {
    return { ...this.#status };
  }

  onChange(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onStatusChange(listener) {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  async refresh({ force = false } = {}) {
    this.#refreshStyles();
    // Remote failures/latency never block local inventory or local writes.
    this.#remotes?.refresh().catch(() => {});
    if (this.#inFlight) return this.#inFlight.then(() => this.view);
    this.#inFlight = (async () => {
      try {
        const result = await this.#pipe.call('session.snapshot', {});
        const snapshot = result.snapshot ?? result;
        const view = buildView(snapshot, { colorMap: this.#colorMap });
        const signature = viewSignature(view);
        const changed = signature !== this.#signature;
        const wasConnected = this.#status.connected;
        this.#view = view;
        this.#signature = signature;
        this.#setStatus({ connected: true, lastOkAt: Date.now(), lastError: null });
        this.#syncSubscriptions(view);
        // A recovered connection must always reach clients, even when the data
        // itself is unchanged, otherwise a stale "disconnected" view sticks.
        if (changed || force || !wasConnected) this.#emit('session');
        return this.view;
      } catch (err) {
        // Keep the last good data on screen (the phone must not lose context),
        // but mark the view as disconnected so writes fail closed.
        this.#view = { ...this.#view, herdr: { ...this.#view.herdr, connected: false, error: err.code ?? 'error' } };
        this.#setStatus({ connected: false, lastError: err.code ?? 'error' });
        this.#logger.warn('session snapshot failed', { code: err.code ?? 'error' });
        this.#emit('status');
        return this.view;
      } finally {
        this.#inFlight = null;
      }
    })();
    return this.#inFlight;
  }

  start() {
    this.refresh();
    if (!this.#timer) {
      this.#timer = setInterval(() => this.refresh(), this.#pollMs);
      this.#timer.unref?.();
    }
    this.#ensureSubscription();
  }

  stop() {
    clearInterval(this.#timer);
    clearTimeout(this.#resubscribeTimer);
    clearTimeout(this.#refreshTimer);
    this.#refreshTimer = null;
    this.#stopStatus?.();
    this.#stopStatus = undefined;
    this.#covered.clear();
    this.#desired.clear();
    this.#directKey = '';
    this.#timer = null;
    this.#subscription?.close();
    this.#subscription = null;
    this.#subscribedPanes = '';
    this.#setStatus({ subscribed: false });
  }

  #emit(kind) {
    for (const listener of this.#listeners) {
      try {
        listener(kind, this.view);
      } catch (err) {
        this.#logger.warn('view listener failed', { name: err.name });
      }
    }
  }

  #setStatus(patch) {
    const next = { ...this.#status, ...patch };
    const changed = JSON.stringify(next) !== JSON.stringify(this.#status);
    this.#status = next;
    if (changed) {
      for (const listener of this.#statusListeners) {
        try {
          listener(next);
        } catch {
          /* ignore */
        }
      }
    }
  }

  #structural() {
    return [
      'workspace.created',
      'workspace.closed',
      'workspace.renamed',
      'workspace.updated',
      'tab.created',
      'tab.closed',
      'tab.renamed',
      'tab.moved',
      'pane.created',
      'pane.closed',
      'pane.exited',
      'pane.agent_detected',
      'pane.updated',
      'layout.updated',
    ].map((type) => ({ type }));
  }

  #ensureSubscription() {
    if (this.#subscription) return;
    this.#subscription = this.#pipe.subscribe(this.#structural(), {
      onEvent: () => this.#scheduleRefresh(),
      onStatus: (state, detail) => {
        this.#setStatus({ subscribed: state === 'connected', lastError: state === 'error' ? detail : this.#status.lastError });
        if (state === 'connected') this.#scheduleRefresh();
      },
    });
    if (this.#statusEndpoint) {
      this.#stopStatus = followStatus(this.#statusEndpoint, pane => {
        if (this.#desired.has(pane)) this.#scheduleRefresh();
      }, ids => {
        this.#covered = ids;
        this.#applySubscriptions();
        this.#scheduleRefresh();
      });
    }
    this.#syncSubscriptions(this.#view);
  }

  #applySubscriptions() {
    if (!this.#subscription) return;
    // Keep global events on Herdr itself. A missing or partial relay always
    // falls back to the full, previous per-agent subscription.
    const shared = [...this.#desired].every(id => this.#covered.has(id));
    const key = shared ? '' : this.#subscribedPanes;
    if (key === this.#directKey) return;
    this.#directKey = key;
    const direct = shared ? [] : [...this.#desired].map(pane_id => ({type:'pane.agent_status_changed', pane_id}));
    this.#subscription.setSubscriptions([...this.#structural(), ...direct]);
  }

  #syncSubscriptions(view) {
    if (!this.#subscription) return;
    const panes = view.agents
      .filter((card) => card.kind === 'agent')
      .map((card) => card.paneId)
      .sort()
      .join(',');
    if (panes === this.#subscribedPanes) return;
    this.#subscribedPanes = panes;
    this.#desired = new Set(panes.split(',').filter(Boolean));
    clearTimeout(this.#resubscribeTimer);
    this.#resubscribeTimer = setTimeout(() => this.#applySubscriptions(), 1500);
  }

  #scheduleRefresh() {
    if (this.#refreshTimer || !this.#subscription) return;
    this.#refreshTimer = setTimeout(() => {
      this.#refreshTimer = null;
      this.refresh();
    }, 300);
  }

  /// Fail-closed pane resolution for reads: a stale cache is never trusted, but
  /// identity is not required.
  async resolvePane(paneId) {
    const view = await this.refresh();
    if (!view.herdr.connected) return { ok: false, reason: 'herdr_unavailable' };
    const card = view.agents.find((entry) => entry.paneId === paneId);
    if (!card) return { ok: false, reason: 'unknown_pane' };
    return { ok: true, card };
  }

  /// Strict resolution for writes: the snapshot must refresh successfully, the
  /// pane must still exist, and its terminal id must match the one the client
  /// opened. Anything unknown is refused.
  async resolveWritablePane(paneId, terminalId) {
    if (String(paneId).startsWith('r:')) return { ok: false, reason: 'remote_read_only' };
    if (!terminalId) return { ok: false, reason: 'terminal_id_required' };
    const resolved = await this.resolvePane(paneId);
    if (!resolved.ok) return resolved;
    if (!resolved.card.terminalId) return { ok: false, reason: 'pane_identity_unknown' };
    if (terminalId !== resolved.card.terminalId) return { ok: false, reason: 'pane_replaced' };
    return resolved;
  }
}
