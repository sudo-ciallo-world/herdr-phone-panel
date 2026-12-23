// Configuration loading. Env vars win over panel.config.json, which wins over defaults.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC_DIR = path.join(ROOT, 'public');

export const DEFAULT_HERDR_PIPE = `\\\\.\\pipe\\${path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'herdr', 'herdr.sock')}`;

function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`cannot parse ${file}: ${err.message}`);
  }
}

function toHostList(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  const hosts = list.map((h) => h.trim()).filter(Boolean);
  return hosts.length ? hosts : ['127.0.0.1'];
}

function toClientList(value) {
  if (value == null) return null;
  const clients = toHostList(value);
  if (clients.some((ip) => net.isIP(ip) !== 4 || !isAllowedListenHost(ip))) {
    throw new Error('allowedClientIps must contain only Tailscale IPv4 addresses');
  }
  return clients;
}

/// The panel is only allowed to expose itself on loopback or inside the
/// Tailscale CGNAT range (100.64.0.1/10). Wildcard and public addresses are
/// rejected outright instead of being silently downgraded.
function isAllowedListenHost(host) {
  const value = String(host).trim().toLowerCase();
  if (value === 'localhost' || value === '::1' || value === '[::1]') return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!v4) return false;
  const [a, b] = v4.slice(1).map(Number);
  if (v4.slice(1).some((part) => Number(part) > 255)) return false;
  if (a === 127) return true; // loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale / CGNAT
  return false;
}

export function assertListenHostsAllowed(hosts) {
  const rejected = hosts.filter((host) => !isAllowedListenHost(host));
  if (rejected.length) {
    throw new Error(
      `refusing to listen on ${rejected.join(', ')}: only loopback and Tailscale (100.64.0.1/10) addresses are allowed`,
    );
  }
  return hosts;
}

function toPositiveInt(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.trunc(n);
  if (i < min || i > max) return fallback;
  return i;
}

export function loadConfig(env = process.env, { root = ROOT } = {}) {
  const fileConfig = readJsonIfExists(path.join(root, 'panel.config.json')) ?? {};
  const appData =
    env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const stateDir = path.resolve(
    env.PANEL_STATE_DIR ?? fileConfig.stateDir ?? path.join(root, 'runtime'),
  );

  const hosts = toHostList(
    env.PANEL_HOSTS ?? env.PANEL_HOST ?? fileConfig.hosts ?? fileConfig.host ?? '127.0.0.1',
  );
  assertListenHostsAllowed(hosts);

  return {
    root,
    publicDir: PUBLIC_DIR,
    stateDir,
    hosts,
    allowedClientIps: toClientList(env.PANEL_ALLOWED_CLIENT_IPS ?? fileConfig.allowedClientIps),
    proxyHosts: fileConfig.proxyHosts ?? [],
    publicUrl: fileConfig.publicUrl ?? '',
    // 'en', 'zh' or 'auto' (follow the browser: Chinese for zh-*, otherwise English)
    language: ['en', 'zh'].includes(env.PANEL_LANGUAGE ?? fileConfig.language) ? (env.PANEL_LANGUAGE ?? fileConfig.language) : 'auto',
    pushPollMs: 5000,
    port: toPositiveInt(env.PANEL_PORT ?? fileConfig.port, 8787, { min: 0, max: 65535 }),
    // Tailscale address used by default when the operator opts in via panel.config.json.
    herdrPipe: env.HERDR_PIPE ?? fileConfig.herdrPipe ?? DEFAULT_HERDR_PIPE,
    herdrExecutable: fileConfig.herdrExecutable ?? 'herdr',
    remoteMachineIds: fileConfig.remoteMachineIds ?? [],
    defaultWorkspace: fileConfig.defaultWorkspace ?? 'debug+dev',
    herdrConfigPath:
      env.HERDR_CONFIG ?? fileConfig.herdrConfig ?? path.join(appData, 'herdr', 'config.toml'),
    herdrCallTimeoutMs: toPositiveInt(fileConfig.herdrCallTimeoutMs, 15000, { min: 500, max: 120000 }),
    token: env.PANEL_TOKEN ?? fileConfig.token ?? null,
    tokenFile: env.PANEL_TOKEN_FILE ?? path.join(stateDir, 'token.txt'),
    sessionKeyFile: path.join(stateDir, 'session.key'),
    uploadDir: path.join(stateDir, 'uploads'),
    logFile: env.PANEL_LOG_FILE ?? fileConfig.logFile ?? path.join(stateDir, 'panel.log'),
    logLevel: env.PANEL_LOG_LEVEL ?? fileConfig.logLevel ?? 'info',
    logStdout: env.PANEL_LOG_STDOUT !== '0',
    sessionTtlHours: toPositiveInt(env.PANEL_SESSION_TTL_HOURS ?? fileConfig.sessionTtlHours, 720, {
      min: 1,
      max: 24 * 365,
    }),
    readMaxLines: toPositiveInt(env.PANEL_READ_MAX_LINES ?? fileConfig.readMaxLines, 1000, { min: 20, max: 5000 }),
    readDefaultLines: toPositiveInt(env.PANEL_READ_DEFAULT_LINES ?? fileConfig.readDefaultLines, 160, { min: 20, max: 1000 }),
    sessionPollMs: toPositiveInt(env.PANEL_SESSION_POLL_MS ?? fileConfig.sessionPollMs, 2500, { min: 200, max: 30000 }),
    loginWindowMs: 5 * 60 * 1000,
    loginMaxAttempts: 10,
  };
}
