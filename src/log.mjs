// Structured logger. Never logs secrets, terminal text, or user input.
import fs from 'node:fs';
import path from 'node:path';

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const SECRET_PATTERN = /(^|[^A-Za-z0-9_-])(?:[A-Za-z0-9_-]{32,})/g;

export function createLogger({ file = null, level = 'info', stdout = true } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const secrets = new Set();
  let stream = null;

  if (file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    rotateIfNeeded(file);
    stream = fs.createWriteStream(file, { flags: 'a' });
    stream.on('error', () => {
      stream = null;
    });
  }

  function registerSecret(value) {
    if (typeof value === 'string' && value.length >= 8) secrets.add(value);
  }

  function scrub(text) {
    let out = String(text);
    for (const secret of secrets) out = out.split(secret).join('[redacted]');
    out = out.replace(SECRET_PATTERN, (match, prefix) => `${prefix}[redacted]`);
    return out;
  }

  function write(name, msg, fields) {
    if ((LEVELS[name] ?? 99) > threshold) return;
    const record = { ts: new Date().toISOString(), level: name, msg: scrub(msg) };
    if (fields && typeof fields === 'object') {
      for (const [key, value] of Object.entries(fields)) {
        if (value === undefined) continue;
        record[key] = typeof value === 'string' ? scrub(value) : value;
      }
    }
    const line = JSON.stringify(record);
    if (stream) {
      stream.write(line + '\n');
      if (stream.bytesWritten > MAX_LOG_BYTES) {
        stream.end();
        rotateIfNeeded(file, stream.bytesWritten);
        stream = fs.createWriteStream(file, { flags: 'a' });
      }
    }
    if (stdout) {
      const stream_ = name === 'error' || name === 'warn' ? process.stderr : process.stdout;
      stream_.write(line + '\n');
    }
  }

  return {
    registerSecret,
    scrub,
    error: (msg, fields) => write('error', msg, fields),
    warn: (msg, fields) => write('warn', msg, fields),
    info: (msg, fields) => write('info', msg, fields),
    debug: (msg, fields) => write('debug', msg, fields),
    close: () => new Promise((resolve) => (stream ? stream.end(resolve) : resolve())),
  };
}

function rotateIfNeeded(file, size) {
  try {
    if (size === undefined) {
      const stat = fs.statSync(file);
      size = stat.size;
    }
    if (size > MAX_LOG_BYTES) fs.renameSync(file, `${file}.1`);
  } catch {
    /* missing file or rename race: nothing to do */
  }
}
