// HTTP endpoint handlers. Every Herdr method reachable from here is on an
// explicit allowlist; HTTP bodies are never turned into shell commands and
// arbitrary Herdr methods are never proxied.
import { harnessColor, harnessLabel } from './harness-colors.mjs';
import { isParkedAgent } from '../public/parked-agents.js';
import { commandsForHarness, loadSlashCommands } from './slash-commands.mjs';
import { legendForHarness, liveOverrides, loadKeyLegends } from './key-legends.mjs';
import { MAX_IMAGE_BYTES, readImageBody, saveImage } from './uploads.mjs';
import { needsNativeSubmit, sendNativeSubmit } from './native-submit.mjs';
import { createCodexCommands } from './codex-command.mjs';
import { codexContext, codexQuestionMenu, ompContext } from '../public/terminal-context.js';
import { terminalStatusline } from '../public/terminal-statusline.js';
import { isRemotePane } from './remote-machines.mjs';
import { SessionCreator } from './session-create.mjs';
import { SessionWaker } from './session-wake.mjs';
import { AgentOrder } from './reorder.mjs';
import { AgentLifecycle } from './agent-lifecycle.mjs';
import { performTerminalAction, validTerminalAction } from './terminal-actions.mjs';
import { createTerminalPager } from './terminal-scroll.mjs';
import { readSessionHistory, readNativeHistory } from './history-reader.mjs';

const PANE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const TEXT_BODY_LIMIT_BYTES = 64 * 1024 * 1024;
const HERDR_TEXT_CHUNK_BYTES = 512 * 1024;

function* utf8Chunks(text, maxBytes) {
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

async function sendTextChunks(send, text) {
  for (const chunk of utf8Chunks(text, HERDR_TEXT_CHUNK_BYTES)) await send(chunk);
}

// Herdr parses keys with its own parser (config::parse_key_combo) and rejects
// anything it does not know, so the panel only has to accept well-formed key
// names: modifier+modifier+... + one of a small set of key names.
export const KEY_PATTERN =
  /^(?:(?:ctrl|alt|shift)\+){0,3}(?:[a-z0-9]|enter|tab|esc|backspace|space|up|down|left|right|home|end|pageup|pagedown)$/;

// These names are not accepted by Herdr's key parser. Use the same terminal
// escape sequences as the existing viewport pager/editor, with xterm modifiers.
export function keyboardEscape(key) {
  const parts = key.split('+');
  const base = parts.pop();
  const end = { home: 'H', end: 'F', pageup: '5~', pagedown: '6~' }[base];
  if (!end) return null;
  const mod = 1 + Number(parts.includes('shift')) + 2 * Number(parts.includes('alt')) + 4 * Number(parts.includes('ctrl'));
  return mod === 1 ? `\x1b[${end}` : end.endsWith('~')
    ? `\x1b[${end[0]};${mod}~` : `\x1b[1;${mod}${end}`;
}

// Aliases accepted from callers, normalised to Herdr's canonical names.
export const KEY_ALIASES = {
  return: 'enter',
  escape: 'esc',
  'c-c': 'ctrl+c',
  bs: 'backspace',
};

/// The keys the panel offers by default, grouped for the legend/API surface.
export const ALLOWED_KEYS = new Set([
  'enter',
  'ctrl+enter',
  'shift+enter',
  'ctrl+shift+enter',
  'alt+enter',
  'ctrl+j',
  'esc',
  'ctrl+c',
  'ctrl+d',
  'backspace',
  'tab',
  'shift+tab',
  'space',
  'up',
  'down',
  'left',
  'right',
  'ctrl+l',
  'ctrl+o',
  'ctrl+p',
  'ctrl+t',
  'ctrl+u',
  'ctrl+x',
  'ctrl+r',
  ...'1234567890',
  'pageup', 'pagedown', 'home', 'end',
]);

export function normalizeKey(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  const aliased = KEY_ALIASES[value] ?? value;
  return KEY_PATTERN.test(aliased) && new Set(aliased.split('+')).size === aliased.split('+').length ? aliased : null;
}

function json(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

/// Writes and logins must be JSON: a cross-site form post cannot set that
/// content type without a CORS preflight, which this server never allows.
function requireJson(req) {
  const type = String(req.headers['content-type'] ?? '').toLowerCase();
  return type.startsWith('application/json');
}

function bodyError(res) {
  return json(res, 415, { error: 'json_content_type_required' });
}

/// HTTP status for each fail-closed write reason.
function writeStatusFor(reason) {
  if (reason === 'herdr_unavailable' || reason === 'pane_identity_unknown') return 503;
  if (reason === 'pane_replaced') return 409;
  if (reason === 'terminal_id_required') return 400;
  return 404;
}

async function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('invalid json body'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function createRoutes(ctx) {
  const { config, pipe, watcher, colorMap, logger, auth } = ctx;
  const nativeSubmit = ctx.nativeSubmit ?? sendNativeSubmit;
  const sessions = new SessionCreator(config, ctx.sessionRunner, logger);
  const waking = new SessionWaker({ stateDir: config.stateDir,
    inspect: async (paneId, terminalId) => {
      const result = await watcher.resolveWritablePane(paneId, terminalId);
      if (!result.ok) throw Object.assign(new Error(result.reason), { code: result.reason, status: writeStatusFor(result.reason) });
      return result.card;
    },
    send: (paneId, terminalId, harness) => commands.withWrite(terminalId, () =>
      nativeSubmit(pipe, paneId, terminalId, undefined, 'enter', harness)),
  });
  const ordering = new AgentOrder(config);
  const lifecycle = new AgentLifecycle({ config, ordering });
  const pager = createTerminalPager(config);
  const pasteNotBefore = new Map();
  const commands = createCodexCommands({ pipe, stateDir: config.stateDir,
    submit: (paneId, terminalId) => (needsNativeSubmit('codex', ['ctrl+shift+enter'])
      ? nativeSubmit(pipe, paneId, terminalId, undefined, 'enter', 'codex')
      : pipe.call('pane.send_keys', { pane_id: paneId, keys: ['enter'] })),
    verifyIdentity: async (paneId, terminalId) => {
      const resolved = await watcher.resolveWritablePane(paneId, terminalId);
      if (!resolved.ok) throw Object.assign(new Error(resolved.reason), {
        reason: resolved.reason, status: writeStatusFor(resolved.reason),
      });
      const got = await pipe.call('pane.get', { pane_id: paneId });
      const pane = got.pane ?? got;
      if (pane.terminal_id !== terminalId) throw Object.assign(new Error('pane_replaced'), { reason: 'pane_replaced' });
      return resolved.card;
    },
  });
  const publicConfig = () => ({
    defaultColor: colorMap.defaultColor,
    colors: colorMap.colors,
    colorSource: colorMap.source,
    harnessLabels: Object.fromEntries(
      Object.keys(colorMap.colors).map((key) => [key, harnessLabel(key)]),
    ),
    keys: [...ALLOWED_KEYS],
    read: { defaultLines: config.readDefaultLines, maxLines: config.readMaxLines },
    upload: { maxImageBytes: MAX_IMAGE_BYTES, types: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
    pollMs: config.sessionPollMs,
    publicUrl: config.publicUrl,
    agentPanelSort: colorMap.agentPanelSort ?? 'spaces',
    slashCommands: (() => {
      const loaded = loadSlashCommands();
      return {
        default: loaded.default,
        harnesses: Object.fromEntries(
          Object.entries(loaded.harnesses).map(([harness, list]) => [
            harness,
            commandsForHarness(loaded, harness),
          ]),
        ),
      };
    })(),
    keyLegends: (() => {
      const loaded = loadKeyLegends();
      const overrides = liveOverrides();
      return {
        sources: loaded.sources,
        default: legendForHarness(loaded, null, overrides),
        harnesses: Object.fromEntries(
          Object.keys(loaded.harnesses).map((harness) => [
            harness,
            legendForHarness(loaded, harness, overrides),
          ]),
        ),
      };
    })(),
    tokenOrigin: auth.tokenOrigin,
  });

  async function handleLogin(req, res) {
    const ip = req.socket.remoteAddress ?? 'unknown';
    if (!requireJson(req)) return bodyError(res);
    if (auth.isRateLimited(ip, config.loginWindowMs, config.loginMaxAttempts)) {
      logger.warn('login rate limited', { ip });
      return json(res, 429, { error: 'too_many_attempts' });
    }
    let body;
    try {
      body = await readJsonBody(req, 4096);
    } catch (err) {
      return json(res, err.status ?? 400, { error: 'bad_request' });
    }
    if (!auth.verifyToken(body.token)) {
      auth.registerFailure(ip, config.loginWindowMs, config.loginMaxAttempts);
      logger.warn('login rejected', { ip });
      return json(res, 401, { error: 'invalid_token' });
    }
    auth.clearFailures(ip);
    const session = auth.issueSession();
    logger.info('login accepted', { ip });
    return json(res, 200, { ok: true, expiresInMs: session.ttlMs }, { 'Set-Cookie': session.cookie });
  }

  async function handleSession(req, res) {
    const view = await watcher.refresh();
    return json(res, 200, { view, status: watcher.status });
  }

  async function handleOrder(req, res) {
    if (!requireJson(req)) return bodyError(res);
    try {
      const body = await readJsonBody(req, 64 * 1024);
      const result = isRemotePane(body.id) || isRemotePane(body.workspaceId)
        ? await ctx.remotes.moveOrder(body)
        : await ordering.move(body);
      const view = await watcher.refresh({ force: true });
      return json(res, 200, { ...result, view });
    } catch (err) {
      logger.warn('agent order failed', { code: err.code ?? 'order_error' });
      return json(res, err.status ?? 503, { error: err.code ?? 'herdr_unavailable' });
    }
  }

  async function handleAgentLifecycle(req, res, paneId, action) {
    if (!requireJson(req)) return bodyError(res);
    try {
      const body = await readJsonBody(req, 64 * 1024);
      const result = isRemotePane(paneId)
        ? await ctx.remotes.agentLifecycle(paneId, action, body)
        : await lifecycle.run(paneId, action, body);
      const view = await watcher.refresh({ force: true });
      return json(res, 200, { ...result, view });
    } catch (error) {
      logger.warn('agent action failed', { code: error.code ?? 'agent_action_unavailable' });
      return json(res, error.status ?? 503, { error: error.code ?? 'agent_action_unavailable' });
    }
  }

  async function handleCreateSession(req, res) {
    if (!requireJson(req)) return bodyError(res);
    try {
      const body = await readJsonBody(req, 4096);
      const result = await sessions.create(body);
      if (body.machineId && ctx.remotes.entries.has(body.machineId)) {
        ctx.remotes.entries.get(body.machineId).nextAt = 0;
        ctx.remotes.refresh().catch(() => {});
      }
      watcher.refresh().catch(() => {});
      return json(res, ['terminal-created', 'starting-agent'].includes(result.phase) ? 202 : 200, result);
    } catch (err) {
      return json(res, err.status ?? 400, { error: err.code ?? 'invalid_session_request' });
    }
  }
  async function handleSessionProgress(req, res, operationId) {
    try { return json(res, 200, operationId ? await sessions.get(operationId) : sessions.list()); }
    catch (err) { return json(res, err.status ?? 502, { error: err.code ?? 'session_progress_unavailable' }); }
  }
  async function handleWake(req, res, paneId, url) {
    try {
      if (!PANE_ID.test(paneId)) return json(res, 400, { error: 'bad_pane_id' });
      if (req.method === 'GET' && !url.searchParams.get('terminalId')) return json(res, 400, { error: 'terminal_id_required' });
      if (req.method === 'GET') return json(res, 200,
        await waking.get(paneId, url.searchParams.get('terminalId')) ?? { phase: 'idle' });
      if (!requireJson(req)) return bodyError(res);
      const body = await readJsonBody(req, 4096);
      const card = await acceptWrite(req, res, paneId, body);
      if (!card) return;
      return json(res, 202, await waking.start(paneId, card.terminalId));
    } catch (err) {
      return json(res, err.status ?? 502, { error: err.code ?? 'wake_unconfirmed' });
    }
  }

  async function handleRead(req, res, paneId, url) {
    if (!PANE_ID.test(paneId) && !isRemotePane(paneId)) return json(res, 400, { error: 'bad_pane_id' });
    const source = url.searchParams.get('source') ?? 'recent';
    if (!['recent', 'visible', 'recent_unwrapped'].includes(source)) {
      return json(res, 400, { error: 'bad_source' });
    }
    const requested = Number(url.searchParams.get('lines') ?? config.readDefaultLines);
    const lines = Number.isFinite(requested)
      ? Math.min(Math.max(Math.trunc(requested), 1), config.readMaxLines)
      : config.readDefaultLines;
    // ansi=1 keeps the agent UI colours for the phone (the renderer runs client-side).
    const ansi = url.searchParams.get('ansi') === '1';
    if (url.searchParams.get('history') === '1') {
      const terminalId = url.searchParams.get('terminalId');
      const cursor = url.searchParams.get('cursor') || undefined;
      const answer = url.searchParams.get('answer') || undefined;
      if (answer && answer !== 'previous') return json(res, 400, { error: 'bad_history_action' });
      if (!terminalId) return json(res, 400, { error: 'terminal_id_required' });
      if (cursor && (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor))) {
        return json(res, 400, { error: 'bad_history_cursor' });
      }
      try {
        let result;
        if (isRemotePane(paneId)) result = await ctx.remotes.history(paneId, { terminalId, cursor, lines, ...(answer && { answer }) });
        else {
          const got = await pipe.call('pane.get', { pane_id: paneId });
          const pane = got.pane ?? got;
          if (pane.terminal_id !== terminalId) return json(res, 409, { error: 'pane_replaced' });
          result = await readSessionHistory(pane, { cursor, lines, answer });
          if (!result && answer) return json(res, 409, { error: 'answer_history_unavailable' });
          result ??= await readNativeHistory(pane, { cursor, lines, selection: pager.selection, lineEnd: pager.lineEnd,
              recent: count => pipe.call('pane.read', { pane_id: paneId, source: 'recent', lines: count })
                .then(value => value.read ?? value) });
        }
        return json(res, 200, { ...result, paneId, source, truncated: false });
      } catch (error) {
        logger.warn('history page read failed', { code: error.code ?? 'history_unavailable' });
        return json(res, error.status ?? 502, { error: error.code ?? 'history_unavailable' });
      }
    }

    if (isRemotePane(paneId)) {
      try {
        const read = await ctx.remotes.read(paneId, { source, lines, ansi });
        const viewport = source === 'visible' ? read
          : ['codex', 'omp'].includes(read.harness)
            ? await ctx.remotes.read(paneId, { source: 'visible', lines: 1000, ansi: true }).catch(() => null)
            : null;
        const context = viewport && read.harness === 'codex' ? codexContext(viewport.text, viewport)
          : viewport && read.harness === 'omp' ? ompContext(viewport.text, viewport) : null;
        if (context) delete context.draft;
        return json(res, 200, {
          paneId, source, text: read.text, ansi, truncated: read.truncated, revision: read.revision,
          readOnly: false, context, commandState: null,
          scroll: read.scroll ?? null,
          desktopStatus: viewport && !viewport.truncated
            ? terminalStatusline(viewport.text, read.harness).text : null,
        });
      } catch (err) {
        logger.warn('remote pane read failed', { code: err.code ?? 'remote_unavailable' });
        return json(res, err.status ?? 503, { error: err.code ?? 'remote_unavailable' });
      }
    }

    const known = watcher.view.agents.some((card) => card.paneId === paneId);
    if (!known) {
      const resolved = await watcher.resolvePane(paneId);
      if (!resolved.ok) {
        return json(res, resolved.reason === 'herdr_unavailable' ? 503 : 404, { error: resolved.reason });
      }
    }

    try {
      const result = await pipe.call('pane.read', {
        pane_id: paneId,
        source,
        lines,
        format: ansi ? 'ansi' : 'text',
        strip_ansi: !ansi,
      });
      const read = result.read ?? result;
      const scroll = await pager.position(paneId);
      const card = watcher.view.agents.find(c => c.paneId === paneId);
      // History polling also supplies a current footer, from a separate bounded
      // visible read. This never resizes/focuses the desktop terminal.
      const viewport = source === 'visible' ? read : ['codex', 'omp'].includes(card?.harness)
        ? await pipe.call('pane.read', { pane_id: paneId, source: 'visible', lines: 1000, format: 'ansi', strip_ansi: false })
          .then(r => r.read ?? r) : null;
      const context = viewport && card?.harness === 'codex' ? codexContext(viewport.text, viewport)
        : viewport && card?.harness === 'omp' ? ompContext(viewport.text, viewport) : null;
      if (context) delete context.draft;
      logger.info('pane read', { paneId, source, lines, ansi, bytes: read.text?.length ?? 0 });
      return json(res, 200, {
        paneId,
        source: read.source ?? source,
        text: typeof read.text === 'string' ? read.text : '',
        ansi,
        truncated: Boolean(read.truncated),
        revision: read.revision ?? 0,
        context,
        desktopStatus: viewport && !viewport.truncated ? terminalStatusline(viewport.text, card?.harness).text : null,
        commandState: commands.state(card?.terminalId),
        scroll,
      });
    } catch (err) {
      logger.warn('pane read failed', { paneId, code: err.code ?? 'error' });
      return json(res, 502, { error: err.code ?? 'herdr_error' });
    }
  }

  /// Shared validation for the two write routes.
  async function acceptWrite(req, res, paneId, body) {
    if (!PANE_ID.test(paneId)) {
      json(res, 400, { error: 'bad_pane_id' });
      return null;
    }
    const terminalId = typeof body.terminalId === 'string' ? body.terminalId : '';
    if (!terminalId) {
      json(res, 400, { error: 'terminal_id_required' });
      return null;
    }
    const resolved = await watcher.resolveWritablePane(paneId, terminalId);
    if (!resolved.ok) {
      json(res, writeStatusFor(resolved.reason), { error: resolved.reason });
      return null;
    }
    // Independent confirmation straight from Herdr, so a stale or forged view
    // cannot redirect input into a different terminal on the same pane id.
    try {
      const got = await pipe.call('pane.get', { pane_id: paneId });
      const pane = got.pane ?? got;
      if (!pane?.terminal_id) {
        json(res, 503, { error: 'pane_identity_unknown' });
        return null;
      }
      if (pane.terminal_id !== terminalId) {
        json(res, 409, { error: 'pane_replaced' });
        return null;
      }
      return { ...resolved.card, writeSession: pane.agent_session?.value, writeAgent: pane.agent };
    } catch (err) {
      const reason =
        err.code === 'pane_not_found' || err.code === 'pane_not_found_error' ? 'unknown_pane' : 'herdr_unavailable';
      logger.warn('pane identity check failed', { paneId, code: err.code ?? 'error' });
      json(res, writeStatusFor(reason), { error: reason });
      return null;
    }
  }

  async function checkWriteTarget(paneId, card) {
    const got = await pipe.call('pane.get', { pane_id: paneId });
    const pane = got.pane ?? got;
    if (pane.terminal_id !== card.terminalId || pane.agent !== card.writeAgent
        || pane.agent_session?.value !== card.writeSession) {
      throw Object.assign(new Error('pane_replaced'), { code: 'pane_replaced', status: 409 });
    }
  }

  async function writePart(paneId, card, part) {
    await checkWriteTarget(paneId, card);
    return pipe.call(part.keys ? 'pane.send_keys' : 'pane.send_text', { pane_id: paneId, ...part });
  }

  async function handleSendText(req, res, paneId) {
    if (!PANE_ID.test(paneId) && !isRemotePane(paneId)) return json(res, 400, { error: 'bad_pane_id' });
    if (!requireJson(req)) return bodyError(res);
    let body;
    try {
      body = await readJsonBody(req, TEXT_BODY_LIMIT_BYTES);
    } catch (err) {
      return json(res, err.status ?? 400, { error: 'bad_request' });
    }
    const text = typeof body.text === 'string' ? body.text : '';
    if (!text) return json(res, 400, { error: 'empty_text' });
    if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) {
      return json(res, 400, { error: 'control_chars_not_allowed' });
    }

    if (isRemotePane(paneId)) {
      try { return json(res, 200, await ctx.remotes.write(paneId, body.terminalId, 'text', text)); }
      catch (err) { return json(res, err.status ?? 502, { error: err.code ?? 'remote_write_unconfirmed' }); }
    }
    const card = await acceptWrite(req, res, paneId, body);
    if (!card) return undefined;

    try {
      await commands.withWrite(card.terminalId, async () => {
        if (card.harness === 'codex' && /^\/[a-z][a-z0-9-]*(?:[ \t].*)?$/i.test(text)) {
          const result = await pipe.call('pane.read', { pane_id: paneId, source: 'visible',
            lines: 1000, format: 'ansi', strip_ansi: false });
          const frame = result.read ?? result;
          const context = codexContext(frame.text, frame);
          if (context.state === 'dirty' && context.draft === text) return;
          if (context.state !== 'empty') throw Object.assign(new Error('terminal_draft'), {
            code: context.reason, status: 409,
          });
        }
        await sendTextChunks(chunk => writePart(paneId, card, { text: chunk }), text);
        if (card.harness === 'codex') {
          // A successful pipe response means queued input, not settled paste.
          pasteNotBefore.delete(card.terminalId);
          if (pasteNotBefore.size >= 256) pasteNotBefore.delete(pasteNotBefore.keys().next().value);
          pasteNotBefore.set(card.terminalId, Date.now() + 800);
        }
      });
      logger.info('pane send_text', { paneId, bytes: Buffer.byteLength(text, 'utf8') });
      return json(res, 200, { ok: true, paneId, bytes: Buffer.byteLength(text, 'utf8') });
    } catch (err) {
      logger.warn('pane send_text failed', { paneId, code: err.code ?? 'error' });
      return json(res, err.status ?? 502, { error: err.reason ?? err.code ?? 'herdr_error' });
    }
  }

  async function handleSendKeys(req, res, paneId) {
    if (!PANE_ID.test(paneId) && !isRemotePane(paneId)) return json(res, 400, { error: 'bad_pane_id' });
    if (!requireJson(req)) return bodyError(res);
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return json(res, err.status ?? 400, { error: 'bad_request' });
    }
    const raw = Array.isArray(body.keys) ? body.keys : [];
    if (!raw.length) return json(res, 400, { error: 'no_keys' });
    if (raw.length > 8) return json(res, 400, { error: 'too_many_keys' });
    const keys = [];
    for (const candidate of raw) {
      if (isRemotePane(paneId) && candidate === 'remote-submit' && raw.length === 1) {
        keys.push(candidate);
        continue;
      }
      const normalized = normalizeKey(candidate);
      if (!normalized) return json(res, 400, { error: 'unsupported_key' });
      keys.push(normalized);
    }

    if (isRemotePane(paneId)) {
      // Remote Herdr's keys RPC cannot use local escape-sequence fallback.
      if (keys.some(keyboardEscape)) return json(res, 400, { error: 'remote_unsupported_key' });
      try { return json(res, 200, await ctx.remotes.write(paneId, body.terminalId, 'keys', keys)); }
      catch (err) { return json(res, err.status ?? 502, { error: err.code ?? 'remote_write_unconfirmed' }); }
    }
    const card = await acceptWrite(req, res, paneId, body);
    if (!card) return undefined;

    try {
      if (isParkedAgent(card.harness) && keys.length === 1 && keys[0] === 'enter') {
        return json(res, 202, await waking.start(paneId, card.terminalId));
      }
      let native = needsNativeSubmit(card.harness, keys);
      await commands.withWrite(card.terminalId, async () => {
        if (native || (card.harness === 'codex' && keys.length === 1 && keys[0] === 'enter')) {
          const delay = Math.max(0, (pasteNotBefore.get(card.terminalId) ?? 0) - Date.now());
          if (delay) await new Promise(resolve => setTimeout(resolve, delay));
          const current = await watcher.resolveWritablePane(paneId, card.terminalId);
          if (!current.ok || current.card.harness !== 'codex') throw Object.assign(new Error('pane_replaced'), { code: 'pane_replaced' });
          if (native || needsNativeSubmit('codex', ['ctrl+shift+enter'])) {
            const result = await pipe.call('pane.read', { pane_id: paneId, source: 'visible',
              lines: 1000, format: 'ansi', strip_ansi: false });
            const frame = result.read ?? result;
            const context = codexContext(frame.text, frame);
            // Slash commands need a plain Enter, but Codex 0.172 on Windows
            // ignores Herdr's Enter there; only the native console Enter works.
            // Menus keep Herdr's Enter (verified to select there).
            if (context.state === 'dirty' && /^\/[a-z][a-z0-9-]*(?:[ \t].*)?$/i.test(context.draft)) native = 'enter';
          }
          await checkWriteTarget(paneId, card);
          if (native === 'enter') await nativeSubmit(pipe, paneId, card.terminalId, undefined, 'enter', 'codex');
          else if (native) await nativeSubmit(pipe, paneId, card.terminalId);
          else await pipe.call('pane.send_keys', { pane_id: paneId, keys: ['enter'] });
          pasteNotBefore.delete(card.terminalId);
        }
        else {
          let group = [];
          const flush = async () => {
            if (group.length) await writePart(paneId, card, { keys: group });
            group = [];
          };
          for (const key of keys) {
            const text = keyboardEscape(key);
            if (text === null) group.push(key);
            else {
              await flush();
              await writePart(paneId, card, { text });
            }
          }
          await flush();
        }
      });
      const transport = native ? 'windows-console' : keys.some(keyboardEscape) ? 'herdr-escape' : 'herdr-keys';
      logger.info('pane send_keys', { paneId, count: keys.length, transport });
      return json(res, 200, { ok: true, paneId, keys, transport });
    } catch (err) {
      logger.warn('pane send_keys failed', { paneId, code: err.code ?? 'error' });
      return json(res, err.status ?? 502, { error: err.reason ?? err.code ?? 'herdr_error' });
    }
  }

  async function handleTerminalAction(req, res, paneId) {
    if (!PANE_ID.test(paneId) && !isRemotePane(paneId)) return json(res, 400, { error: 'bad_pane_id' });
    if (!requireJson(req)) return bodyError(res);
    let body;
    try { body = await readJsonBody(req); }
    catch { return json(res, 400, { error: 'bad_request' }); }
    if (!validTerminalAction(body.action)) return json(res, 400, { error: 'invalid_terminal_action' });
    if (isRemotePane(paneId)) {
      try { return json(res, 200, await ctx.remotes.write(paneId, body.terminalId, 'action', body.action)); }
      catch (err) { return json(res, err.status ?? 502, { error: err.code ?? 'terminal_action_unconfirmed' }); }
    }
    const card = await acceptWrite(req, res, paneId, body);
    if (!card) return;
    try {
      const result = await commands.withWrite(card.terminalId, () => performTerminalAction({
        action: body.action, harness: card.harness,
        verify: async () => {
          const resolved = await watcher.resolveWritablePane(paneId, card.terminalId);
          const got = await pipe.call('pane.get', { pane_id: paneId });
          if (!resolved.ok || resolved.card.harness !== card.harness || (got.pane ?? got).terminal_id !== card.terminalId) {
            throw Object.assign(new Error('pane_replaced'), { code: 'pane_replaced', status: 409 });
          }
        },
        read: async () => {
          const result = await pipe.call('pane.read', { pane_id: paneId, source: 'visible',
            lines: 1000, format: 'ansi', strip_ansi: false });
          return result.read ?? result;
        },
        send: keys => writePart(paneId, card, { keys }),
        page: direction => pager.page(paneId, direction),
        wheel: (direction, ticks) => pager.wheel(paneId, direction, ticks),
        edit: key => pager.edit(paneId, key),
        position: () => pager.position(paneId),
        scroll: offset => pager.scroll(paneId, offset),
      }));
      return json(res, 200, result);
    } catch (err) {
      return json(res, err.status ?? 502, { error: err.reason ?? err.code ?? 'terminal_action_unconfirmed' });
    }
  }

  async function handleQueue(req, res, paneId) {
    if (!PANE_ID.test(paneId) && !isRemotePane(paneId)) return json(res, 400, { error: 'bad_pane_id' });
    if (!requireJson(req)) return bodyError(res);
    let body;
    try { body = await readJsonBody(req, TEXT_BODY_LIMIT_BYTES); }
    catch { return json(res, 400, { error: 'bad_request' }); }
    const text = body.text;
    if (typeof text !== 'string' || !text.trim() ||
        /[\u0000-\u0008\u000b-\u001f\u007f]/.test(text) || /^\s*\//.test(text)) {
      return json(res, 400, { error: 'queue_requires_message' });
    }
    if (isRemotePane(paneId)) {
      try { return json(res, 200, await ctx.remotes.write(paneId, body.terminalId, 'queue', text)); }
      catch (err) { return json(res, err.status ?? 502, { error: err.code ?? 'remote_write_unconfirmed' }); }
    }
    const card = await acceptWrite(req, res, paneId, body);
    if (!card) return;
    const key = legendForHarness(loadKeyLegends(), card.harness).queueKey;
    if (!key || !normalizeKey(key)) return json(res, 409, { error: 'queue_key_unavailable' });
    if (['omp', 'pi'].includes(card.harness) && card.status === 'blocked') {
      return json(res, 409, { error: 'approval_or_question_pending' });
    }
    let attempted = false;
    try {
      await commands.withWrite(card.terminalId, async () => {
        if (card.harness === 'codex') {
          const result = await pipe.call('pane.read', { pane_id: paneId, source: 'visible',
            lines: 1000, format: 'ansi', strip_ansi: false });
          const frame = result.read ?? result;
          const context = codexContext(frame.text, frame);
          if (context.state !== 'empty') throw Object.assign(new Error(context.reason), { code: context.reason, status: 409 });
        }
        attempted = true;
        await sendTextChunks(chunk => writePart(paneId, card, { text: chunk }), text);
        await new Promise(resolve => setTimeout(resolve, 800));
        const current = await watcher.resolveWritablePane(paneId, card.terminalId);
        if (!current.ok || current.card.harness !== card.harness) throw new Error('pane_replaced');
        await writePart(paneId, card, { keys: [key] });
      });
      return json(res, 200, { ok: true, paneId, key, mode: 'queue' });
    } catch (err) {
      return json(res, attempted ? 502 : err.status ?? 502,
        { error: attempted ? 'queue_unconfirmed' : err.code ?? 'queue_unavailable' });
    }
  }

  async function handleQuestionAnswer(req, res, paneId) {
    if (!PANE_ID.test(paneId) && !isRemotePane(paneId)) return json(res, 400, { error: 'bad_pane_id' });
    if (!requireJson(req)) return bodyError(res);
    let body;
    try { body = await readJsonBody(req, TEXT_BODY_LIMIT_BYTES); }
    catch { return json(res, 400, { error: 'bad_request' }); }
    const text = body.text;
    if (typeof text !== 'string' || !text.trim() ||
        /[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) return json(res, 400, { error: 'invalid_answer' });
    if (isRemotePane(paneId)) {
      try { return json(res, 200, await ctx.remotes.write(paneId, body.terminalId, 'answer', text)); }
      catch (err) { return json(res, err.status ?? 502, { error: err.code ?? 'answer_unconfirmed' }); }
    }
    const card = await acceptWrite(req, res, paneId, body);
    if (!card) return;
    if (card.harness !== 'codex') return json(res, 409, { error: 'question_unavailable' });
    let attempted = false;
    try {
      await commands.withWrite(card.terminalId, async () => {
        const read = async () => {
          const r = await pipe.call('pane.read', { pane_id: paneId, source: 'visible', lines: 1000, format: 'ansi', strip_ansi: false });
          const frame = r.read ?? r;
          return !frame.truncated && codexQuestionMenu(frame.text);
        };
        const question = await read();
        if (!question) throw Object.assign(new Error('question_changed'), { code: 'question_changed', status: 409 });
        if (question.hasDraft) throw Object.assign(new Error('question_has_draft'), { code: 'question_has_draft', status: 409 });
        attempted = true;
        await sendTextChunks(chunk => writePart(paneId, card, { text: chunk }), text);
        await new Promise(resolve => setTimeout(resolve, 800));
        const current = await watcher.resolveWritablePane(paneId, card.terminalId);
        const after = await read();
        if (!current.ok || current.card.harness !== 'codex' || !after || after.identity !== question.identity) throw new Error('question_changed');
        const key = after.submitKey ?? legendForHarness(loadKeyLegends(), 'codex').submitKey;
        await checkWriteTarget(paneId, card);
        if (needsNativeSubmit('codex', [key])) await nativeSubmit(pipe, paneId, card.terminalId);
        else await pipe.call('pane.send_keys', { pane_id: paneId, keys: [key] });
      });
      return json(res, 200, { ok: true });
    } catch (err) {
      return json(res, attempted ? 502 : err.status ?? 502,
        { error: attempted ? 'answer_unconfirmed' : err.code ?? 'question_unavailable' });
    }
  }

  async function handleRemoteQuestion(req, res, paneId) {
    if (!isRemotePane(paneId)) return json(res, 400, { error: 'bad_remote_pane_id' });
    if (!requireJson(req)) return bodyError(res);
    let body;
    try { body = await readJsonBody(req, 4096); }
    catch { return json(res, 400, { error: 'bad_request' }); }
    if (!['forward', 'back'].includes(body.direction)) return json(res, 400, { error: 'invalid_question_direction' });
    try { return json(res, 200, await ctx.remotes.write(paneId, body.terminalId, 'question', body.direction)); }
    catch (err) { return json(res, err.status ?? 502, { error: err.code ?? 'remote_write_unconfirmed' }); }
  }

  async function handleCommand(req, res, paneId, action = null) {
    if (!PANE_ID.test(paneId)) return json(res, 400, { error: 'bad_pane_id' });
    if (!requireJson(req)) return bodyError(res);
    let body;
    try { body = await readJsonBody(req, 4096); }
    catch (err) { return json(res, err.status ?? 400, { error: 'bad_request' }); }
    if (action !== 'draft' && (!/^[a-zA-Z0-9_-]{8,64}$/.test(body.operationId ?? '') || (action !== 'recover' && !['/model', '/plan'].includes(body.command)))) {
      return json(res, 400, { error: 'invalid_command_operation' });
    }
    if (body.replaceDraftHash !== undefined && !/^[a-f0-9]{64}$/.test(body.replaceDraftHash)) {
      return json(res, 400, { error: 'invalid_draft_confirmation' });
    }
    const card = await acceptWrite(req, res, paneId, body);
    if (!card) return undefined;
    if (card.harness !== 'codex') return json(res, 400, { error: 'unsupported_command_harness' });
    try {
      const input = { paneId, terminalId: card.terminalId, operationId: body.operationId, command: body.command };
      if (action === 'draft') return json(res, 200, await commands.preview(input));
      if (body.replaceDraftHash) input.replaceDraftHash = body.replaceDraftHash;
      const result = await (action === 'recover' ? commands.recover(input) : commands.start(input));
      logger.info('command operation', { paneId, command: result.command, phase: result.phase });
      return json(res, result.phase === 'rejected' ? 409 : 200, result);
    } catch (err) {
      return json(res, err.status ?? 502, { error: err.reason ?? 'command_error' });
    }
  }

  let uploadsInFlight = 0;
  async function handleUpload(req, res, paneId, url) {
    // A cross-site HTML form cannot set this header; the session cookie and
    // same-origin/Host checks in server.mjs apply here as on every other API.
    if (req.headers['x-herdr-panel-upload'] !== '1') return json(res, 415, { error: 'upload_header_required' });
    const terminalId = url.searchParams.get('terminalId');
    if (!PANE_ID.test(paneId) && !isRemotePane(paneId)) return json(res, 400, { error: 'bad_pane_id' });
    if (!isRemotePane(paneId) && !(await acceptWrite(req, res, paneId, { terminalId }))) return undefined;
    if (uploadsInFlight >= 2) return json(res, 429, { error: 'upload_busy' });
    uploadsInFlight += 1;
    try {
      const image = await readImageBody(req);
      if (isRemotePane(paneId)) {
        const result = await ctx.remotes.upload(paneId, terminalId, image);
        logger.info('remote pane image uploaded', { paneId, bytes: image.bytes.length });
        return json(res, 200, result);
      }
      const saved = await saveImage(config.uploadDir, image);
      logger.info('pane image uploaded', { paneId, bytes: image.bytes.length });
      return json(res, 200, { ok: true, path: saved, bytes: image.bytes.length });
    } catch (err) {
      logger.warn('pane image upload failed', { paneId, code: err.status ? err.message : 'storage_error' });
      return json(res, err.status ?? 503, { error: err.status ? err.message : 'upload_unavailable' });
    } finally {
      uploadsInFlight -= 1;
    }
  }

  return {
    publicConfig,
    handleLogin,
    handleSession,
    handleOrder,
    handleAgentLifecycle,
    handleCreateSession,
    handleSessionProgress,
    handleWake,
    handleRead,
    handleSendText,
    handleSendKeys,
    handleTerminalAction,
    handleQueue,
    handleQuestionAnswer,
    handleRemoteQuestion,
    handleCommand,
    handleUpload,
    colorFor: (harness) => harnessColor(colorMap, harness),
  };
}
