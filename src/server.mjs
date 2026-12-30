// Herdr phone panel: HTTP + SSE server in front of the Herdr named-pipe API.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.mjs';
import { createLogger } from './log.mjs';
import { createAuth } from './auth.mjs';
import { HerdrPipe } from './herdr-pipe.mjs';
import { createDesktopStyleCache } from './harness-colors.mjs';
import { SessionWatcher } from './snapshot.mjs';
import { createRoutes } from './routes.mjs';
import { RemoteMachines, isRemotePane } from './remote-machines.mjs';
import { PushManager, handlePush } from './push.mjs';

// Task Scheduler starts tasks below normal priority, which starves the panel when the CPU is full.
try {
  os.setPriority(os.constants.priority.PRIORITY_NORMAL);
} catch {
  /* keep the inherited priority */
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

/// Same-origin check: a browser request that carries an Origin header must match
/// the Host it was sent to, otherwise it is a cross-site attempt.
function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser client (curl, service probes)
  try {
    const parsed = new URL(origin);
    return parsed.host === req.headers.host;
  } catch {
    return false;
  }
}

/// Host allowlist built from the addresses we actually bound, so a DNS-rebinding
/// style request that reaches us with an unexpected Host is rejected outright.
function buildHostAllowlist(boundHosts, proxyHosts = []) {
  const allowed = new Set();
  for (const { host, port } of boundHosts) {
    const name = host.includes(':') ? `[${host}]` : host;
    allowed.add(`${name}:${port}`.toLowerCase());
    if (host === '127.0.0.1' || host === '::1' || host === 'localhost') {
      allowed.add(`127.0.0.1:${port}`);
      allowed.add(`localhost:${port}`);
      allowed.add(`[::1]:${port}`);
    }
  }
  for (const host of proxyHosts) allowed.add(String(host).toLowerCase());
  return allowed;
}

export function isAllowedClientIp(remoteAddress, allowedClientIps) {
  if (allowedClientIps == null) return true;
  const ip = String(remoteAddress ?? '').replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1' || allowedClientIps.includes(ip);
}

export function requestClientIp(req, proxyHosts = []) {
  const direct = String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  const host = String(req.headers.host ?? '').toLowerCase();
  if ((direct === '127.0.0.1' || direct === '::1') && proxyHosts.includes(host)) {
    // Trust only the final hop supplied by the local proxy, not a client prefix.
    // Direct Tailscale connections cannot opt into forwarded-header handling.
    const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim();
    return forwarded || 'unknown_proxy_client';
  }
  return direct;
}

/// Coarse route label for logs: never the raw path or a pane id.
function routeLabel(pathname) {
  if (pathname === '/api/health' || pathname === '/healthz') return 'health';
  if (pathname === '/api/login') return 'login';
  if (pathname === '/api/logout') return 'logout';
  if (pathname === '/api/config') return 'config';
  if (pathname === '/api/session') return 'session';
  if (pathname === '/api/stream') return 'stream';
  if (/^\/api\/panes\/[^/]+\/read$/.test(pathname)) return 'pane.read';
  if (/^\/api\/panes\/[^/]+\/text$/.test(pathname)) return 'pane.send_text';
  if (/^\/api\/panes\/[^/]+\/keys$/.test(pathname)) return 'pane.send_keys';
  if (/^\/api\/panes\/[^/]+\/image$/.test(pathname)) return 'pane.image';
  if (/^\/api\/panes\/[^/]+\/(?:close|park)$/.test(pathname)) return 'pane.lifecycle';
  if (/^\/api\/panes\/[^/]+\/commands(?:\/(?:recover|draft))?$/.test(pathname)) return 'pane.command';
  if (pathname.startsWith('/api/')) return 'api.unknown';
  return 'static';
}

export function pageLanguage(setting, acceptLanguage = '') {
  if (setting === 'en' || setting === 'zh') return setting;
  return /^\s*zh\b/i.test(acceptLanguage) || !acceptLanguage ? 'zh' : 'en';
}

function serveStatic(res, config, pathname, acceptLanguage) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const full = path.resolve(config.publicDir, rel);
  if (!full.startsWith(path.resolve(config.publicDir))) {
    sendJson(res, 403, { error: 'forbidden' });
    return;
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }
    if (path.extname(full) === '.html' && pageLanguage(config.language, acceptLanguage) === 'en') {
      data = data.toString('utf8').replace('<html lang="zh-CN">', '<html lang="en">')
        .replace('</title>', '</title>\n    <script src="/i18n-en.js"></script>');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': path.extname(full) === '.html' ? 'private, no-store' : 'no-cache',
    });
    res.end(data);
  });
}

export function createPanelServer(config, {
  logger = createLogger({ file: null, level: 'warn' }), nativeSubmit, remoteRunner,
  remoteOrderRunner, remoteCloseRunner, remoteUploadRunner, remoteHistoryRunner, pushOptions, sessionRunner,
} = {}) {
  const desktopStyle = createDesktopStyleCache(config.herdrConfigPath);
  const { colorMap } = desktopStyle;
  const pipe = new HerdrPipe({
    pipePath: config.herdrPipe,
    logger,
    timeoutMs: config.herdrCallTimeoutMs,
  });
  const auth = createAuth({
    stateDir: config.stateDir,
    tokenFile: config.tokenFile,
    sessionKeyFile: config.sessionKeyFile,
    ttlHours: config.sessionTtlHours,
    logger,
    token: config.token,
  });
  const remotes = new RemoteMachines({ ids: config.remoteMachineIds, executable: config.herdrExecutable,
    colorMap, logger, runner: remoteRunner, orderRunner: remoteOrderRunner, uploadRunner: remoteUploadRunner,
    historyRunner: remoteHistoryRunner, closeRunner: remoteCloseRunner });
  const watcher = new SessionWatcher({ pipe, logger, colorMap, pollMs: config.sessionPollMs, remotes, refreshStyles: desktopStyle.refresh,
    statusEndpoint: config.herdrPipe });
  const routes = createRoutes({ config, pipe, watcher, colorMap, logger, auth, nativeSubmit, remotes, sessionRunner });
  const push = new PushManager(config, { logger, ...pushOptions });

  const sseClients = new Set();
  let allowedHosts = new Set();

  function sseSend(client, event, data) {
    try {
      client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      cleanup(client);
    }
  }

  function cleanup(client) {
    clearInterval(client.heartbeat);
    sseClients.delete(client);
    if (!sseClients.size) watcher.stop();
  }

  function broadcastSession() {
    if (!sseClients.size) return;
    const payload = { view: watcher.view, status: watcher.status };
    for (const client of sseClients) sseSend(client, 'session', payload);
  }

  watcher.onChange((kind) => {
    if (!sseClients.size) return;
    if (kind === 'session') broadcastSession();
    else for (const client of sseClients) sseSend(client, 'status', watcher.status);
  });
  watcher.onStatusChange((status) => {
    for (const client of sseClients) sseSend(client, 'status', status);
  });

  const handler = async (req, res) => {
    const started = Date.now();
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      sendJson(res, 400, { error: 'bad_url' });
      return;
    }
    const { pathname } = url;
    const route = routeLabel(pathname);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    if (pathname === '/' || pathname.endsWith('.html')) res.setHeader('Vary', 'Cookie');
    const clientIp = requestClientIp(req, config.proxyHosts);
    const allowedIps = config.allowedClientIps == null ? null : [
      ...config.allowedClientIps, ...config.hosts,
    ];
    if (!isAllowedClientIp(clientIp, allowedIps)) {
      sendJson(res, 403, { error: 'client_not_allowed' });
      return;
    }
    res.on('finish', () => {
      if (route !== 'static' && route !== 'stream') {
        logger.debug('request', { route, method: req.method, status: res.statusCode, ms: Date.now() - started });
      }
    });

    if (!isSameOrigin(req)) {
      logger.warn('cross-origin request rejected', { route });
      sendJson(res, 403, { error: 'cross_origin_rejected' });
      return;
    }
    const hostHeader = String(req.headers.host ?? '').toLowerCase();
    if (allowedHosts.size && !allowedHosts.has(hostHeader)) {
      logger.warn('host not allowed', { route });
      sendJson(res, 403, { error: 'host_not_allowed' });
      return;
    }

    try {
      if (pathname === '/api/health' || pathname === '/healthz') {
        let ping = false;
        try {
          await pipe.call('ping', {}, { timeoutMs: 2000 });
          ping = true;
        } catch {
          ping = false;
        }
        // Keep /api/health's process-liveness contract. /healthz is readiness.
        const ok = pathname === '/api/health' || ping;
        sendJson(res, ok ? 200 : 503, {
          ok, ready: ping,
          herdr: { ...watcher.status, ping },
          pipe: { calls: pipe.stats.calls, errors: pipe.stats.errors, reconnects: pipe.stats.reconnects },
          push: { subscriptions: push.state.subscriptions.length, lastScanAt: push.lastScanAt, lastError: push.lastError },
        });
        return;
      }
      if (pathname === '/api/login') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleLogin(req, res);
      }
      if (pathname === '/api/logout') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        res.writeHead(200, { 'Set-Cookie': auth.clearCookie(), 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      const sessionCheck = auth.inspectSession(req);
      const session = sessionCheck.session;
      const authed = Boolean(session);
      if (pathname.startsWith('/api/')) {
        if (!authed) {
          logger.info('session required', { route, reason: sessionCheck.reason });
          return sendJson(res, 401, { error: 'unauthorized' });
        }
      } else if (!authed && pathname === '/') {
        logger.info('session required', { route: 'entry', reason: sessionCheck.reason });
        res.writeHead(302, { Location: '/login.html', 'Cache-Control': 'private, no-store' });
        res.end();
        return;
      }

      if (authed && req.method === 'GET' && ['/', '/index.html', '/api/session', '/api/config'].includes(pathname)) {
        const renewed = auth.renewSession(session);
        if (renewed) res.setHeader('Set-Cookie', renewed.cookie);
      }

      if (pathname.startsWith('/api/push/')) return await handlePush(req, res, url, push);

      // Remote input uses dedicated SSH routing; unsupported operations must
      // never reach Windows submit, local command settlement or local uploads.
      const remoteWrite = /^\/api\/panes\/([^/]+)\//.exec(pathname);
      if (req.method !== 'GET' && remoteWrite && isRemotePane(decodeURIComponent(remoteWrite[1]))
          && !/^\/api\/panes\/[^/]+\/(?:text|keys|action|queue|question|question-answer|image|close|park)$/.test(pathname)) {
        return sendJson(res, 403, { error: 'remote_operation_unavailable' });
      }

      if (pathname === '/api/config') {
        desktopStyle.refresh();
        return sendJson(res, 200, routes.publicConfig());
      }
      if (pathname === '/api/session') return await routes.handleSession(req, res);
      if (pathname === '/api/order') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleOrder(req, res);
      }
      const lifecycleMatch = /^\/api\/panes\/([^/]+)\/(close|park)$/.exec(pathname);
      if (lifecycleMatch) {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleAgentLifecycle(req, res, decodeURIComponent(lifecycleMatch[1]), lifecycleMatch[2]);
      }
      if (pathname === '/api/sessions') {
        if (req.method === 'GET') return await routes.handleSessionProgress(req, res);
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleCreateSession(req, res);
      }
      const sessionProgress = /^\/api\/sessions\/([a-zA-Z0-9_-]{8,64})$/.exec(pathname);
      if (sessionProgress) {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleSessionProgress(req, res, sessionProgress[1]);
      }
      const wakeMatch = /^\/api\/panes\/([^/]+)\/wake$/.exec(pathname);
      if (wakeMatch) {
        if (!['GET', 'POST'].includes(req.method)) return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleWake(req, res, decodeURIComponent(wakeMatch[1]), url);
      }

      if (pathname === '/api/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        const client = {
          res,
          heartbeat: setInterval(() => {
            try {
              res.write(': ping\n\n');
            } catch {
              cleanup(client);
            }
          }, 15000),
        };
        client.heartbeat.unref?.();
        sseClients.add(client);
        req.on('close', () => cleanup(client));
        sseSend(client, 'session', { view: watcher.view, status: watcher.status });
        watcher.start();
        return;
      }

      const readMatch = /^\/api\/panes\/([^/]+)\/read$/.exec(pathname);
      if (readMatch) {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleRead(req, res, decodeURIComponent(readMatch[1]), url);
      }
      const textMatch = /^\/api\/panes\/([^/]+)\/text$/.exec(pathname);
      if (textMatch) {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleSendText(req, res, decodeURIComponent(textMatch[1]));
      }
      const keysMatch = /^\/api\/panes\/([^/]+)\/keys$/.exec(pathname);
      if (keysMatch) {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleSendKeys(req, res, decodeURIComponent(keysMatch[1]));
      }
      const actionMatch = /^\/api\/panes\/([^/]+)\/action$/.exec(pathname);
      if (actionMatch) {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleTerminalAction(req, res, decodeURIComponent(actionMatch[1]));
      }
      const queueMatch = /^\/api\/panes\/([^/]+)\/queue$/.exec(pathname);
      if (queueMatch) {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleQueue(req, res, decodeURIComponent(queueMatch[1]));
      }
      const answerMatch = /^\/api\/panes\/([^/]+)\/question-answer$/.exec(pathname);
      if (answerMatch) {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleQuestionAnswer(req, res, decodeURIComponent(answerMatch[1]));
      }
      const questionMatch = /^\/api\/panes\/([^/]+)\/question$/.exec(pathname);
      if (questionMatch) {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleRemoteQuestion(req, res, decodeURIComponent(questionMatch[1]));
      }
      const imageMatch = /^\/api\/panes\/([^/]+)\/image$/.exec(pathname);
      const commandMatch = /^\/api\/panes\/([^/]+)\/commands(?:\/(recover|draft))?$/.exec(pathname);
      if (commandMatch) {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleCommand(req, res, decodeURIComponent(commandMatch[1]), commandMatch[2] ?? null);
      }
      if (imageMatch) {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return await routes.handleUpload(req, res, decodeURIComponent(imageMatch[1]), url);
      }
      if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not_found' });

      return serveStatic(res, config, pathname, req.headers['accept-language']);
    } catch (err) {
      logger.error('request failed', { route, name: err.name });
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
      else res.end();
    }
  };

  // One http.Server per host: calling listen() twice on the same server drops
  // the first binding, so 127.0.0.1 and the Tailscale address need their own.
  const servers = [];

  return {
    get server() {
      return servers[0] ?? null;
    },
    servers,
    pipe,
    watcher,
    remotes,
    push,
    auth,
    colorMap,
    logger,
    start() {
      if (!config.hosts.length) return Promise.reject(new Error('no hosts configured'));
      const bound = [];
      return new Promise((resolve, reject) => {
        let settled = 0;
        const failures = [];
        for (const host of config.hosts) {
          const instance = http.createServer(handler);
          servers.push(instance);
          instance.once('error', (err) => {
            failures.push(`${host}: ${err.message}`);
            logger.warn('listen failed', { host, code: err.code ?? 'error' });
            settled += 1;
            if (settled === config.hosts.length) finish();
          });
          instance.listen(config.port, host, () => {
            bound.push({ host, port: instance.address().port });
            logger.info('listening', { host, port: instance.address().port });
            settled += 1;
            if (settled === config.hosts.length) finish();
          });
        }
        function finish() {
          allowedHosts = buildHostAllowlist(bound, config.proxyHosts);
          if (bound.length) {
            push.start();
            resolve(bound);
          }
          else reject(new Error(`could not bind any host (${failures.join('; ')})`));
        }
      });
    },
    stop() {
      const pushClosed = push.close();
      remotes.close();
      for (const client of [...sseClients]) cleanup(client);
      watcher.stop();
      return Promise.all(
        [pushClosed, ...servers.map(
          (instance) =>
            new Promise((resolve) => {
              instance.closeAllConnections?.();
              instance.close(() => resolve());
            }),
        )],
      ).then(() => undefined);
    },
  };
}

function main() {
  const config = loadConfig();
  const logger = createLogger({
    file: config.logFile,
    level: config.logLevel,
    stdout: config.logStdout,
  });
  const panel = createPanelServer(config, { logger });
  logger.info('panel starting', {
    hosts: config.hosts.join(','),
    port: config.port,
    colors: panel.colorMap.source,
    tokenSource: panel.auth.tokenOrigin,
    tokenFile: config.tokenFile,
    logFile: config.logFile,
  });
  if (!config.token) {
    logger.info('access token is stored in a file; read it there to sign in', { file: config.tokenFile });
  }

  panel.start().then(
    (bound) => {
      const urls = bound.map((entry) => `http://${entry.host}:${entry.port}/`);
      logger.info('panel ready', { urls: urls.join(' ') });
    },
    (err) => {
      logger.error('panel failed to start', { code: err.code ?? 'error' });
      process.exitCode = 1;
    },
  );

  const shutdown = async () => {
    logger.info('panel stopping');
    await panel.stop();
    await logger.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
