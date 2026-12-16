// Single-token access control: one shared password, exchanged for a signed
// HttpOnly cookie. No third-party deps, no token material in logs or responses.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const COOKIE_NAME = 'herdr_panel';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readSecretFile(file) {
  try {
    const value = fs.readFileSync(file, 'utf8').trim();
    return value.length >= 16 ? value : null;
  } catch {
    return null;
  }
}

function writeSecretFile(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, `${value}\n`, { mode: 0o600 });
}

/// Byte-exact, constant-time comparison. Going through String() would decode a
/// SHA-256 digest as UTF-8 (lossy) and could make different digests compare equal.
export function timingSafeBufferEqual(a, b) {
  const bufA = Buffer.isBuffer(a) ? a : Buffer.from(String(a));
  const bufB = Buffer.isBuffer(b) ? b : Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createAuth({ stateDir, tokenFile, sessionKeyFile, ttlHours, logger, token: providedToken }) {
  ensureDir(stateDir);

  let token = providedToken || process.env.PANEL_TOKEN || readSecretFile(tokenFile);
  const fromEnv = Boolean(providedToken || process.env.PANEL_TOKEN);
  let tokenOrigin = fromEnv ? 'environment' : 'file';
  if (!token) {
    token = crypto.randomBytes(32).toString('base64url');
    writeSecretFile(tokenFile, token);
    tokenOrigin = 'generated';
  } else if (tokenOrigin === 'file' && !fs.existsSync(tokenFile)) {
    writeSecretFile(tokenFile, token);
  }

  let sessionKey = readSecretFile(sessionKeyFile);
  if (!sessionKey) {
    sessionKey = crypto.randomBytes(32).toString('hex');
    writeSecretFile(sessionKeyFile, sessionKey);
  }

  logger?.registerSecret(token);
  logger?.registerSecret(sessionKey);

  const ttlMs = ttlHours * 3600 * 1000;
  const tokenDigest = crypto.createHash('sha256').update(token).digest();
  const attempts = new Map();

  function sign(expires) {
    return crypto.createHmac('sha256', sessionKey).update(`v1:${expires}`).digest('base64url');
  }

  function safeEqual(a, b) {
    return timingSafeBufferEqual(a, b);
  }

  function verifyToken(candidate) {
    if (typeof candidate !== 'string' || !candidate) return false;
    return safeEqual(crypto.createHash('sha256').update(candidate).digest(), tokenDigest);
  }

  function issueSession() {
    const expires = Date.now() + ttlMs;
    const value = `${expires}.${sign(expires)}`;
    return {
      value,
      ttlMs,
      cookie: `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(ttlMs / 1000)}`,
    };
  }

  function clearCookie() {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
  }

  function parseCookies(header) {
    const out = {};
    if (!header) return out;
    for (const part of String(header).split(';')) {
      const index = part.indexOf('=');
      if (index < 0) continue;
      out[part.slice(0, index).trim()] = part.slice(index + 1).trim();
    }
    return out;
  }

  function inspectSession(req) {
    const raw = parseCookies(req.headers.cookie)[COOKIE_NAME];
    if (!raw) return { session: null, reason: 'cookie_missing' };
    const dot = raw.lastIndexOf('.');
    if (dot <= 0) return { session: null, reason: 'cookie_malformed' };
    const expires = Number(raw.slice(0, dot));
    const signature = raw.slice(dot + 1);
    if (!Number.isFinite(expires)) return { session: null, reason: 'cookie_malformed' };
    if (!safeEqual(sign(expires), signature)) return { session: null, reason: 'cookie_invalid_signature' };
    if (expires <= Date.now()) return { session: null, reason: 'cookie_expired' };
    return { session: { expires }, reason: null };
  }

  function sessionFromRequest(req) {
    return inspectSession(req).session;
  }

  function isAuthed(req) {
    return Boolean(sessionFromRequest(req));
  }

  // Renew only a verified, unexpired session once half its lifetime is left.
  // Old 30-day cookies migrate automatically; fresh cookies are not rewritten
  // on every poll. The original token never needs to be stored by the browser.
  function renewSession(session) {
    const remaining = session?.expires - Date.now();
    return remaining > 0 && remaining < ttlMs / 2 ? issueSession() : null;
  }

  function registerFailure(ip, windowMs, maxAttempts) {
    const now = Date.now();
    const entry = attempts.get(ip) ?? { count: 0, first: now };
    if (now - entry.first > windowMs) {
      entry.count = 0;
      entry.first = now;
    }
    entry.count += 1;
    attempts.set(ip, entry);
    return entry.count > maxAttempts;
  }

  function clearFailures(ip) {
    attempts.delete(ip);
  }

  function isRateLimited(ip, windowMs, maxAttempts) {
    const entry = attempts.get(ip);
    if (!entry) return false;
    if (Date.now() - entry.first > windowMs) {
      attempts.delete(ip);
      return false;
    }
    return entry.count >= maxAttempts;
  }

  return {
    cookieName: COOKIE_NAME,
    tokenOrigin,
    tokenFile,
    verifyToken,
    issueSession,
    clearCookie,
    isAuthed,
    sessionFromRequest,
    inspectSession,
    renewSession,
    registerFailure,
    clearFailures,
    isRateLimited,
    ttlMs,
  };
}
