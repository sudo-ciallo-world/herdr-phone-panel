// Federation through saved Herdr machines; only explicit pane reads and input.
import { execFile } from 'node:child_process';
import { buildView } from './snapshot.mjs';
import { codexContext, codexQuestionMenu } from '../public/terminal-context.js';
import { readRemoteQueueKeys } from './remote-keymap.mjs';
import { performTerminalAction } from './terminal-actions.mjs';
import { scrollRemoteTerminal } from './remote-terminal-scroll.mjs';
import { moveRemoteOrder } from './remote-order.mjs';
import { uploadRemoteImage } from './remote-upload.mjs';
import { readRemoteHistory } from './remote-history.mjs';
import { AgentLifecycle } from './agent-lifecycle.mjs';
import { closeRemotePane } from './remote-close.mjs';

const PROFILE_ID = /^[a-f0-9]{32}$/;
const RAW_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const SOURCES = new Map([['visible', 'visible'], ['recent', 'recent'], ['recent_unwrapped', 'recent-unwrapped']]);
export const isRemotePane = id => String(id).startsWith('r:');
const scoped = (machine, id) => id ? `r:${machine}:${id}` : null;
const failure = (code, status = 503) => Object.assign(new Error(code), { code, status });
const REMOTE_TEXT_CHUNK_BYTES = 8 * 1024;

function* utf8Chunks(text, maxBytes = REMOTE_TEXT_CHUNK_BYTES) {
  let start = 0;
  let bytes = 0;
  for (let offset = 0; offset < text.length;) {
    const code = text.codePointAt(offset);
    const width = code > 0xffff ? 2 : 1;
    const nextBytes = Buffer.byteLength(text.slice(offset, offset + width), 'utf8');
    if (bytes && bytes + nextBytes > maxBytes) {
      yield text.slice(start, offset);
      start = offset;
      bytes = 0;
    }
    bytes += nextBytes;
    offset += width;
  }
  if (start < text.length) yield text.slice(start);
}

async function sendRemoteText(invoke, machineId, paneId, text) {
  for (const chunk of utf8Chunks(text)) {
    const output = await invoke(['--machine', machineId, 'pane', 'send-text', paneId, chunk]);
    if (String(output).trim()) throw failure('remote_write_unconfirmed', 502);
  }
}

export class RemoteMachines {
  constructor({ ids = [], executable = 'herdr', colorMap, logger, runner, scrollRunner = scrollRemoteTerminal,
    keymapReader = readRemoteQueueKeys, orderRunner = moveRemoteOrder, uploadRunner = uploadRemoteImage,
    historyRunner = readRemoteHistory, closeRunner, snapshotMs = 15000, now = Date.now } = {}) {
    if (!Array.isArray(ids) || ids.length > 4 || ids.some(id => !PROFILE_ID.test(id))) {
      throw new Error('remoteMachineIds must be at most four saved Herdr profile IDs');
    }
    this.entries = new Map([...new Set(ids)].map(id => [id, {
      id, label: `远端 ${id.slice(0, 8)}`, view: null, connected: false,
      error: null, lastOkAt: null, nextAt: 0, pending: null, failures: 0,
    }]));
    this.colorMap = colorMap;
    this.keymapReader = keymapReader;
    this.scrollRunner = scrollRunner;
    this.orderRunner = orderRunner;
    this.uploadRunner = uploadRunner;
    this.historyRunner = historyRunner;
    this.closeRunner = closeRunner;
    this.lifecycleBusy = false;
    this.logger = logger;
    this.now = now;
    this.snapshotMs = snapshotMs;
    this.listeners = new Set();
    this.reads = new Map();
    this.writes = new Set();
    this.pasteNotBefore = new Map();
    this.controller = new AbortController();
    this.closed = false;
    this.active = 0;
    this.orderBusy = false;
    this.runner = runner ?? (args => new Promise((resolve, reject) => {
      execFile(executable, args, {
        windowsHide: true, encoding: 'utf8', timeout: 12000, maxBuffer: 8 * 1024 * 1024,
        signal: this.controller.signal,
      }, (err, stdout) => err ? reject(failure('remote_unavailable')) : resolve(stdout));
    }));
  }

  onChange(listener) { this.listeners.add(listener); }
  changed() {
    if (!this.closed) for (const listener of this.listeners) listener();
  }
  async invoke(args) {
    if (this.closed) throw failure('remote_unavailable');
    if (this.active >= 2) throw failure('remote_busy', 429);
    this.active++;
    try { return await this.runner(args); }
    finally { this.active--; }
  }
  async invokeScroll(entry, card, kind, value) {
    if (this.closed) throw failure('remote_unavailable');
    if (this.active >= 2) throw failure('remote_busy', 429);
    this.active++;
    try {
      return await this.scrollRunner(entry.target, card.paneId, card.terminalId, kind, value,
        { signal: this.controller.signal });
    } finally { this.active--; }
  }
  async invokeCapability(fn) {
    if (this.closed) throw failure('remote_unavailable');
    if (this.active >= 2) throw failure('remote_busy', 429);
    this.active++;
    try { return await fn({ signal: this.controller.signal }); }
    finally { this.active--; }
  }
  async refresh() {
    // Sequential across profiles: at most one inventory request plus one read.
    for (const entry of this.entries.values()) await this.refreshEntry(entry);
  }
  async refreshEntry(entry) {
    if (this.closed) return;
    if (entry.pending) return entry.pending;
    if (this.now() < entry.nextAt) return;
    entry.pending = (async () => {
      try {
        const profiles = JSON.parse(await this.invoke(['machine', 'list', '--json']));
        const profile = profiles.find(p => p.id === entry.id && p.enabled === true);
        if (!profile) throw failure('remote_profile_disabled');
        entry.label = String(profile.label || entry.label).slice(0, 100);
        entry.target = profile.target;
        entry.session = profile.session ?? 'default';
        const response = JSON.parse(await this.invoke(['--machine', entry.id, 'api', 'snapshot']));
        const snapshot = response.result?.snapshot ?? response.result ?? response.snapshot;
        if (!snapshot || !Array.isArray(snapshot.panes) || !Array.isArray(snapshot.workspaces)) {
          throw failure('remote_invalid_response');
        }
        entry.view = buildView(snapshot, { colorMap: this.colorMap });
        entry.snapshot = snapshot;
        entry.styleRevision = this.colorMap.revision;
        entry.connected = true;
        entry.lastOkAt = this.now();
        entry.error = null;
        entry.failures = 0;
        entry.nextAt = this.now() + this.snapshotMs;
      } catch (err) {
        if (err.code === 'remote_busy') {
          entry.nextAt = this.now() + 1000;
          return;
        }
        entry.connected = false;
        entry.error = err.code === 'remote_profile_disabled' ? err.code : 'remote_unavailable';
        entry.failures++;
        entry.nextAt = this.now() + Math.min(120000, 15000 * 2 ** Math.min(entry.failures, 3));
        // Never log SSH stderr, paths, credentials or terminal output.
        this.logger?.warn('remote snapshot failed', { machineId: entry.id, code: entry.error });
      } finally {
        entry.pending = null;
        this.changed();
      }
    })();
    return entry.pending;
  }

  merge(local) {
    if (!this.entries.size) return local;
    const agents = [...local.agents], workspaces = [...local.workspaces];
    const counts = { ...local.counts };
    const sources = [];
    for (const entry of this.entries.values()) {
      sources.push({ id: entry.id, label: entry.label, connected: entry.connected,
        error: entry.error, lastOkAt: entry.lastOkAt, readOnly: false });
      if (!entry.view) continue;
      if (entry.snapshot && entry.styleRevision !== this.colorMap.revision) {
        entry.view = buildView(entry.snapshot, { colorMap: this.colorMap });
        entry.styleRevision = this.colorMap.revision;
      }
      const remoteCards = entry.view.agents.map(card => ({
        ...card, paneId: scoped(entry.id, card.paneId), terminalId: scoped(entry.id, card.terminalId),
        workspaceId: scoped(entry.id, card.workspaceId), tabId: scoped(entry.id, card.tabId),
        workspaceLabel: `${entry.label} · ${card.workspaceLabel}`,
        machineId: entry.id, machineLabel: entry.label, remote: true, readOnly: false,
        submitKey: ['codex', 'omp', 'pi'].includes(card.harness) ? 'remote-submit' : 'enter',
        queueKey: ['codex', 'omp', 'pi'].includes(card.harness) ? 'remote-native' : null,
        questionKey: card.harness === 'codex' ? 'remote-native' : null,
        questionBackKey: card.harness === 'codex' ? 'remote-native' : null,
        sourceConnected: entry.connected, readPollMs: 5000,
        sourceLastOkAt: entry.lastOkAt,
        sidebarRows: card.sidebarRows.map(row => row.map(segment =>
          !entry.connected && segment.token === 'state_icon' ? { ...segment, text: 'unknown' } : segment)),
        status: entry.connected ? card.status : 'unknown', focused: false,
      }));
      agents.push(...remoteCards);
      workspaces.push(...entry.view.workspaces.map(w => ({
        ...w, id: scoped(entry.id, w.id), label: `${entry.label} · ${w.label}`, focused: false,
        status: entry.connected ? w.status : 'unknown', machineId: entry.id,
        tabs: w.tabs.map(tab => ({ ...tab, id: scoped(entry.id, tab.id), focused: false })),
        agents: remoteCards.filter(card => card.workspaceId === scoped(entry.id, w.id)),
      })));
      for (const key of Object.keys(counts)) counts[key] += entry.view.counts[key] ?? 0;
    }
    return { ...local, agents, workspaces, counts, sources };
  }

  async history(id, { terminalId, cursor, lines, answer }) {
    const match = /^r:([a-f0-9]{32}):(.+)$/.exec(id);
    const entry = match && this.entries.get(match[1]);
    if (!entry || !RAW_ID.test(match[2])) throw failure('unknown_remote_pane', 404);
    await this.refreshEntry(entry);
    if (!entry.connected) throw failure(entry.error ?? 'remote_unavailable');
    const pane = entry.snapshot.panes.find(p => p.pane_id === match[2]);
    if (!pane || scoped(entry.id, pane.terminal_id) !== terminalId) throw failure('pane_replaced', 409);
    return this.invokeCapability(options => this.historyRunner(entry.target, pane.pane_id, pane.terminal_id,
      { cursor, lines, ...(answer && { answer }) }, options));
  }

  async read(id, { source, lines, ansi }) {
    const match = /^r:([a-f0-9]{32}):(.+)$/.exec(id);
    const entry = match && this.entries.get(match[1]);
    if (!entry || !RAW_ID.test(match[2])) throw failure('unknown_remote_pane', 404);
    if (!SOURCES.has(source) || !Number.isInteger(lines) || lines < 1 || lines > 5000) {
      throw failure('bad_remote_read', 400);
    }
    await this.refreshEntry(entry);
    if (!entry.connected) throw failure(entry.error ?? 'remote_unavailable');
    const card = entry.view.agents.find(card => card.paneId === match[2]);
    if (!card) throw failure('unknown_remote_pane', 404);
    const key = `${id}|${card.terminalId}|${source}|${lines}|${ansi}`;
    const cached = this.reads.get(key);
    if (cached?.pending) return cached.pending;
    if (cached && this.now() < cached.expires) {
      if (cached.error) throw failure(cached.error);
      return cached.value;
    }
    // Bound cache and SSH concurrency; no timer/polling runs without a caller.
    if (this.reads.size >= 128) {
      const removable = [...this.reads].find(([, read]) => !read.pending);
      if (removable) this.reads.delete(removable[0]);
      else throw failure('remote_busy', 429);
    }
    const slot = { pending: null, expires: 0 };
    this.reads.set(key, slot);
    slot.pending = (async () => {
      try {
        const text = await this.invoke(['--machine', entry.id, 'pane', 'read', card.paneId,
          '--source', SOURCES.get(source), '--lines', String(lines), '--format', ansi ? 'ansi' : 'text']);
        // The CLI prints terminal text, not the API JSON envelope.
        slot.value = { text, source, truncated: text.split('\n').length - 1 >= lines,
          revision: 0, harness: card.harness, terminalId: scoped(entry.id, card.terminalId),
          scroll: entry.snapshot.panes.find(p => p.pane_id === card.paneId)?.scroll ?? null };
        slot.expires = this.now() + 1500;
        return slot.value;
      } catch (err) {
        slot.error = err.code === 'remote_busy' ? err.code : 'remote_unavailable';
        slot.expires = this.now() + (slot.error === 'remote_busy' ? 250 : 10000);
        throw failure(slot.error, slot.error === 'remote_busy' ? 429 : 503);
      } finally {
        slot.pending = null;
      }
    })();
    return slot.pending;
  }
  async write(id, terminalId, kind, value) {
    const match = /^r:([a-f0-9]{32}):(.+)$/.exec(id);
    const entry = match && this.entries.get(match[1]);
    if (!entry || !RAW_ID.test(match[2])) throw failure('unknown_remote_pane', 404);
    if (!terminalId) throw failure('terminal_id_required', 400);
    if (!['text', 'keys', 'action', 'queue', 'answer', 'question'].includes(kind)) throw failure('unsupported_remote_operation', 400);
    if (this.writes.has(id)) throw failure('remote_write_busy', 423);
    this.writes.add(id);
    try {
      // A cached card is not write authority. Re-read the enabled profile and
      // terminal identity before each operation; never retry an uncertain write.
      if (entry.pending) await entry.pending;
      entry.nextAt = 0;
      await this.refreshEntry(entry);
      if (!entry.connected) throw failure(entry.error ?? 'remote_unavailable');
      const card = entry.view.agents.find(card => card.paneId === match[2]);
      if (!card) throw failure('unknown_remote_pane', 404);
      if (!card.terminalId || scoped(entry.id, card.terminalId) !== terminalId) {
        throw failure('pane_replaced', 409);
      }
      if (kind === 'keys') {
        if (value.includes('remote-submit')) {
          if (value.length !== 1 || !['codex', 'omp', 'pi'].includes(card.harness)) {
            throw failure('unsupported_key', 400);
          }
          let keys;
          try { keys = await this.invokeCapability(options => this.keymapReader(entry.target, options)); }
          catch { throw failure('remote_keymap_unavailable', 409); }
          const key = keys[`${card.harness}Submit`];
          if (!key) throw failure('submit_key_unavailable', 409);
          value = [key];
          entry.nextAt = 0;
          await this.refreshEntry(entry);
          if (!entry.connected || entry.view?.agents.find(candidate => candidate.paneId === card.paneId)?.terminalId !== card.terminalId) {
            throw failure('pane_replaced', 409);
          }
        }
        const delay = Math.max(0, (this.pasteNotBefore.get(id) ?? 0) - this.now());
        if (delay) {
          await new Promise(resolve => setTimeout(resolve, delay));
          entry.nextAt = 0;
          await this.refreshEntry(entry);
          if (!entry.connected || entry.view?.agents.find(candidate => candidate.paneId === card.paneId)?.terminalId !== card.terminalId) {
            throw failure('pane_replaced', 409);
          }
        }
      }
      if (kind === 'action') {
        try {
          return await performTerminalAction({
            action: value, harness: card.harness,
            verify: async () => {
              // No read cache: the profile and destination remain write authority.
              entry.nextAt = 0;
              await this.refreshEntry(entry);
              const current = entry.view?.agents.find(c => c.paneId === card.paneId);
              if (!entry.connected || current?.terminalId !== card.terminalId || current?.harness !== card.harness) {
                throw failure('pane_replaced', 409);
              }
            },
            read: async () => {
              const text = await this.invoke(['--machine', entry.id, 'pane', 'read', card.paneId,
                '--source', 'visible', '--lines', '1000', '--format', 'ansi']);
              return { text, truncated: text.split('\n').length - 1 >= 1000 };
            },
            send: async keys => {
              const output = await this.invoke(['--machine', entry.id, 'pane', 'send-keys', card.paneId, ...keys]);
              if (String(output).trim()) throw failure('remote_write_unconfirmed', 502);
            },
            position: async () => entry.snapshot.panes.find(p => p.pane_id === card.paneId)?.scroll ?? null,
            scroll: offset => this.invokeScroll(entry, card, 'scroll', offset),
            page: direction => this.invokeScroll(entry, card, 'page', direction),
            edit: key => this.invokeScroll(entry, card, 'edit', key),
          });
        } finally {
          for (const key of this.reads.keys()) if (key.startsWith(`${id}|`)) this.reads.delete(key);
        }
      }
      if (kind === 'question') {
        if (card.harness !== 'codex' || !['forward', 'back'].includes(value)) throw failure('question_unavailable', 409);
        let keys;
        try { keys = await this.invokeCapability(options => this.keymapReader(entry.target, options)); }
        catch { throw failure('remote_keymap_unavailable', 409); }
        const key = value === 'forward' ? keys.codexQuestion : keys.codexQuestionBack;
        if (!key) throw failure('question_key_unavailable', 409);
        entry.nextAt = 0;
        await this.refreshEntry(entry);
        if (!entry.connected || entry.view?.agents.find(candidate => candidate.paneId === card.paneId)?.terminalId !== card.terminalId) {
          throw failure('pane_replaced', 409);
        }
        try {
          const result = await this.invoke(['--machine', entry.id, 'pane', 'send-keys', card.paneId, key]);
          if (String(result).trim()) throw new Error('unconfirmed');
          return { ok: true, paneId: id, key };
        } catch { throw failure('remote_write_unconfirmed', 502); }
        finally { for (const cached of this.reads.keys()) if (cached.startsWith(`${id}|`)) this.reads.delete(cached); }
      }
      if (kind === 'queue' || kind === 'answer') {
        if (kind === 'answer' && card.harness !== 'codex') throw failure('question_unavailable', 409);
        if (['omp', 'pi'].includes(card.harness) && card.status === 'blocked') {
          throw failure('approval_or_question_pending', 409);
        }
        let keys;
        try { keys = await this.invokeCapability(options => this.keymapReader(entry.target, options)); }
        catch { throw failure('remote_keymap_unavailable', 409); }
        let key = kind === 'queue' ? keys[card.harness] : keys.codexSubmit;
        if (!key) throw failure(kind === 'queue' ? 'queue_key_unavailable' : 'question_key_unavailable', 409);
        entry.nextAt = 0;
        await this.refreshEntry(entry);
        if (!entry.connected || entry.view?.agents.find(candidate => candidate.paneId === card.paneId)?.terminalId !== card.terminalId) {
          throw failure('pane_replaced', 409);
        }
        let questionIdentity;
        if (card.harness === 'codex') {
          const raw = await this.invoke(['--machine', entry.id, 'pane', 'read', card.paneId,
            '--source', 'visible', '--lines', '1000', '--format', 'ansi']);
          if (kind === 'answer') {
            const question = codexQuestionMenu(raw);
            if (!question) throw failure('question_changed', 409);
            if (question.hasDraft) throw failure('question_has_draft', 409);
            questionIdentity = question.identity;
          } else {
            const context = codexContext(raw);
            if (context.state !== 'empty') throw failure(context.reason, 409);
          }
        }
        try {
          await sendRemoteText(this.invoke.bind(this), entry.id, card.paneId, value);
          await new Promise(resolve => setTimeout(resolve, 800));
          entry.nextAt = 0;
          await this.refreshEntry(entry);
          const current = entry.view?.agents.find(c => c.paneId === card.paneId);
          if (!entry.connected || current?.terminalId !== card.terminalId || current?.harness !== card.harness) {
            throw new Error('pane_replaced');
          }
          if (kind === 'answer') {
            const raw = await this.invoke(['--machine', entry.id, 'pane', 'read', card.paneId,
              '--source', 'visible', '--lines', '1000', '--format', 'ansi']);
            const question = codexQuestionMenu(raw);
            if (!question || question.identity !== questionIdentity) throw new Error('question_changed');
            key = question.submitKey ?? key;
          }
          const result = await this.invoke(['--machine', entry.id, 'pane', 'send-keys', card.paneId, key]);
          if (String(result).trim()) throw new Error('unconfirmed');
          return { ok: true, paneId: id, key, mode: kind };
        } catch { throw failure(kind === 'queue' ? 'queue_unconfirmed' : 'answer_unconfirmed', 502); }
        finally { for (const cached of this.reads.keys()) if (cached.startsWith(`${id}|`)) this.reads.delete(cached); }
      }
      if (kind === 'text' && card.harness === 'codex' && /^\/[a-z][a-z0-9-]*(?:[ \t].*)?$/i.test(value)) {
        const text = await this.invoke(['--machine', entry.id, 'pane', 'read', card.paneId,
          '--source', 'visible', '--lines', '1000', '--format', 'ansi']);
        const context = codexContext(text);
        if (context.state === 'dirty' && context.draft === value) return { ok: true, paneId: id, alreadyStaged: true };
        if (context.state !== 'empty') throw failure(context.reason, 409);
      }
      try {
        if (kind === 'text') {
          await sendRemoteText(this.invoke.bind(this), entry.id, card.paneId, value);
          if (this.pasteNotBefore.size >= 128) this.pasteNotBefore.delete(this.pasteNotBefore.keys().next().value);
          this.pasteNotBefore.set(id, this.now() + 800);
        } else {
          const output = await this.invoke(['--machine', entry.id, 'pane', 'send-keys', card.paneId, ...value]);
          if (String(output).trim()) throw failure('remote_write_unconfirmed', 502);
          this.pasteNotBefore.delete(id);
        }
      } catch (err) {
        if (err.code === 'remote_busy') throw err;
        throw failure('remote_write_unconfirmed', 502);
      } finally {
        for (const key of this.reads.keys()) if (key.startsWith(`${id}|`)) this.reads.delete(key);
      }
      return { ok: true, paneId: id, transport: 'remote-herdr' };
    } finally {
      this.writes.delete(id);
    }
  }

  async moveOrder(body) {
    const scopedId = /^r:([a-f0-9]{32}):(.+)$/.exec(String(body?.id ?? ''));
    const machineId = scopedId?.[1];
    const entry = machineId && this.entries.get(machineId);
    if (!entry || !RAW_ID.test(scopedId[2])) throw failure('unknown_remote_pane', 404);
    if (!['tabs', 'workspaces'].includes(body.scope)) throw failure('invalid_order', 400);
    if (this.orderBusy) throw failure('order_busy', 423);

    const strip = (value, { nullable = false } = {}) => {
      if (nullable && value === null) return null;
      const match = /^r:([a-f0-9]{32}):(.+)$/.exec(String(value ?? ''));
      if (!match || match[1] !== machineId || !RAW_ID.test(match[2])) throw failure('invalid_order', 400);
      return match[2];
    };
    const expectedOrder = Array.isArray(body.expectedOrder)
      ? body.expectedOrder.map(value => strip(value))
      : null;
    const normalized = {
      scope: body.scope,
      id: scopedId[2],
      beforeId: strip(body.beforeId, { nullable: true }),
      expectedOrder,
      ...(body.scope === 'tabs' ? { workspaceId: strip(body.workspaceId) } : {}),
    };
    if (!expectedOrder || expectedOrder.length > 2000) throw failure('invalid_order', 400);

    this.orderBusy = true;
    try {
      if (entry.pending) await entry.pending;
      entry.nextAt = 0;
      await this.refreshEntry(entry);
      if (!entry.connected || !entry.target) throw failure(entry.error ?? 'remote_unavailable');
      const result = await this.invokeCapability(options => this.orderRunner(entry.target, normalized,
        { ...options, session: entry.session }));
      entry.nextAt = 0;
      await this.refreshEntry(entry);
      return { ...result, order: result.order.map(value => scoped(machineId, value)), machineId };
    } catch (err) {
      if (err.code === 'order_changed' || err.code === 'invalid_order_target') throw failure(err.code, err.code === 'order_changed' ? 409 : 400);
      throw err.code ? err : failure('remote_order_unconfirmed', 502);
    } finally {
      this.orderBusy = false;
    }
  }

  async agentLifecycle(id, action, body) {
    const match = /^r:([a-f0-9]{32}):(.+)$/.exec(String(id));
    const entry = match && this.entries.get(match[1]);
    if (!entry || !RAW_ID.test(match[2])) throw failure('unknown_remote_pane', 404);
    if (this.lifecycleBusy || this.writes.has(id) || this.orderBusy) throw failure('agent_action_busy', 423);
    const strip = value => {
      const valueMatch = /^r:([a-f0-9]{32}):(.+)$/.exec(String(value ?? ''));
      if (!valueMatch || valueMatch[1] !== entry.id) throw failure('invalid_agent_action', 400);
      return valueMatch[2];
    };
    const normalized = { ...body, terminalId: strip(body.terminalId), tabId: strip(body.tabId),
      workspaceId: strip(body.workspaceId),
      ...(Array.isArray(body.expectedOrder) ? { expectedOrder: body.expectedOrder.map(strip) } : {}) };
    this.lifecycleBusy = true;
    this.writes.add(id);
    this.orderBusy = true;
    try {
      const read = async () => {
        if (entry.pending) await entry.pending;
        entry.nextAt = 0;
        await this.refreshEntry(entry);
        if (!entry.connected || !entry.target) throw failure(entry.error ?? 'remote_unavailable');
        return entry.snapshot;
      };
      const manager = new AgentLifecycle({ read,
        close: (paneId, terminalId) => this.closeRunner
          ? this.invokeCapability(options => this.closeRunner(entry.target, paneId, terminalId, options))
          : closeRemotePane(this.invoke.bind(this), entry.id, paneId, terminalId),
        ordering: { move: value => this.invokeCapability(options =>
          this.orderRunner(entry.target, value, { ...options, session: entry.session })) },
      });
      return await manager.run(match[2], action, normalized);
    } finally {
      this.lifecycleBusy = false;
      this.writes.delete(id);
      this.orderBusy = false;
      entry.nextAt = 0;
    }
  }

  async upload(id, terminalId, image) {
    const match = /^r:([a-f0-9]{32}):(.+)$/.exec(String(id));
    const entry = match && this.entries.get(match[1]);
    if (!entry || !RAW_ID.test(match[2])) throw failure('unknown_remote_pane', 404);
    if (!terminalId) throw failure('terminal_id_required', 400);
    if (this.writes.has(id)) throw failure('remote_write_busy', 423);
    this.writes.add(id);
    try {
      if (entry.pending) await entry.pending;
      entry.nextAt = 0;
      await this.refreshEntry(entry);
      if (!entry.connected || !entry.target) throw failure(entry.error ?? 'remote_unavailable');
      const card = entry.view?.agents.find(candidate => candidate.paneId === match[2]);
      if (!card) throw failure('unknown_remote_pane', 404);
      if (!card.terminalId || scoped(entry.id, card.terminalId) !== terminalId) {
        throw failure('pane_replaced', 409);
      }
      const result = await this.invokeCapability(options =>
        this.uploadRunner(entry.target, card.paneId, card.terminalId, image, options));
      return { ...result, ok: true, paneId: id, transport: 'remote-ssh' };
    } finally {
      this.writes.delete(id);
    }
  }

  close() {
    this.closed = true;
    this.controller.abort();
    this.listeners.clear();
    this.reads.clear();
  }
}
