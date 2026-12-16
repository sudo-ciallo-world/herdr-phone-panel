// Minimal NDJSON client for the Herdr Windows named-pipe socket API.
//
// Protocol: one JSON object per line.
//   request  { "id": string, "method": string, "params": object }
//   success  { "id": string, "result": object }
//   error    { "id": string|"", "error": { "code": string, "message": string } }
//
// Every call opens its own short-lived pipe connection (the same pattern the
// Herdr CLI and plugins use). Subscriptions use one dedicated long-lived
// connection with generation-guarded reconnects.
import net from 'node:net';
import { ALLOWED_METHODS, MethodNotAllowedError, assertMethodAllowed } from './allowlist.mjs';

const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const SUBSCRIBE_ACK_TIMEOUT_MS = 10000;

export class HerdrError extends Error {
  constructor(message, code = 'herdr_error') {
    super(message);
    this.name = 'HerdrError';
    this.code = code;
  }
}

function splitLines(state, chunk, onLine) {
  state.buffer += chunk;
  if (state.buffer.length > MAX_FRAME_BYTES) {
    const error = new HerdrError('herdr frame exceeded the size limit', 'frame_too_large');
    state.buffer = '';
    throw error;
  }
  let index;
  while ((index = state.buffer.indexOf('\n')) >= 0) {
    const line = state.buffer.slice(0, index);
    state.buffer = state.buffer.slice(index + 1);
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue; // ignore malformed frames, the caller's timeout covers real failures
    }
    onLine(message);
  }
}

export class HerdrPipe {
  #pipePath;
  #logger;
  #timeoutMs;
  #maxConcurrent;
  #extraMethods;
  #active = 0;
  #waiters = [];
  #seq = 0;
  #stats = { calls: 0, errors: 0, blocked: 0, subscriptions: 0, reconnects: 0 };

  constructor({ pipePath, logger, timeoutMs = 15000, maxConcurrent = 12, extraMethods = [] }) {
    this.#pipePath = pipePath;
    this.#logger = logger;
    this.#timeoutMs = timeoutMs;
    this.#maxConcurrent = maxConcurrent;
    // Extra methods are feature-scoped capabilities (such as ordering), fixed
    // by the caller at construction; HTTP requests cannot choose methods.
    this.#extraMethods = extraMethods.length ? new Set(extraMethods) : null;
  }

  get stats() {
    return { ...this.#stats, active: this.#active, queued: this.#waiters.length };
  }

  /// One request/response round trip on a fresh connection. Fail-closed: any
  /// method outside the allowlist is rejected before a socket is opened.
  async call(method, params = {}, { timeoutMs } = {}) {
    if (!ALLOWED_METHODS.has(method) && !this.#extraMethods?.has(method)) {
      this.#stats.blocked += 1;
      throw new MethodNotAllowedError(method);
    }
    await this.#acquire();
    try {
      this.#stats.calls += 1;
      return await this.#callOnce(method, params, timeoutMs ?? this.#timeoutMs);
    } finally {
      this.#release();
    }
  }

  async #callOnce(method, params, timeoutMs) {
    const id = `hp${++this.#seq}`;
    const payload = `${JSON.stringify({ id, method, params })}\n`;
    const socket = net.connect(this.#pipePath);
    socket.setEncoding('utf8');

    return new Promise((resolve, reject) => {
      const state = { buffer: '' };
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        fn(value);
      };
      const fail = (message, code) => {
        if (settled) return;
        this.#stats.errors += 1;
        finish(reject, new HerdrError(message, code));
      };
      const timer = setTimeout(() => fail(`herdr call timed out: ${method}`, 'timeout'), timeoutMs);

      socket.on('connect', () => socket.write(payload));
      socket.on('data', (chunk) => {
        try {
          splitLines(state, chunk, (message) => {
            // Protocol-level errors come back without an id.
            if (message.id !== id && !(message.error && !message.id)) return;
            if (message.error) {
              fail(
                `herdr ${method} failed: ${message.error.message}`,
                message.error.code || 'herdr_error',
              );
            } else {
              finish(resolve, message.result ?? {});
            }
          });
        } catch (err) {
          fail(err.message, err.code ?? 'protocol_error');
        }
      });
      socket.on('error', (err) => {
        this.#logger?.warn?.('herdr pipe connection failed', { osCode: err.code ?? 'unknown' });
        fail(`herdr pipe error: ${err.message}`, 'pipe_unavailable');
      });
      socket.on('close', () => fail(`herdr pipe closed before a reply: ${method}`, 'pipe_closed'));
    });
  }

  /// Dedicated long-lived connection streaming subscription events.
  /// Returns a handle with { connected, setSubscriptions, close }.
  subscribe(subscriptions, { onEvent, onStatus, reconnectMaxMs = 15000 } = {}) {
    this.#stats.subscriptions += 1;
    assertMethodAllowed('events.subscribe');

    let wanted = subscriptions;
    let socket = null;
    let ready = false;
    let closed = false;
    let generation = 0;
    let retry = 0;
    let retryTimer = null;
    let ackTimer = null;
    const state = { buffer: '' };

    const status = (name, detail) => {
      try {
        onStatus?.(name, detail);
      } catch {
        /* listener errors must not kill the stream */
      }
    };

    const teardown = (gen, detail, { reconnect = true } = {}) => {
      if (gen !== generation) return; // stale socket callback: ignore
      generation += 1;
      clearTimeout(ackTimer);
      const wasReady = ready;
      ready = false;
      const dying = socket;
      socket = null;
      state.buffer = '';
      if (dying) {
        dying.removeAllListeners();
        dying.destroy();
      }
      if (closed) return;
      if (wasReady) {
        this.#stats.reconnects += 1;
        status('disconnected', detail);
      }
      if (!reconnect) return;
      retry = Math.min(retry + 1, 6);
      const delay = Math.min(500 * 2 ** (retry - 1), reconnectMaxMs);
      retryTimer = setTimeout(open, delay);
    };

    const open = () => {
      if (closed) return;
      generation += 1;
      const gen = generation;
      const id = `hs${++this.#seq}`;
      const sock = net.connect(this.#pipePath);
      sock.setEncoding('utf8');
      socket = sock;

      sock.on('connect', () => {
        if (gen !== generation) return;
        ackTimer = setTimeout(() => teardown(gen, 'subscribe ack timeout'), SUBSCRIBE_ACK_TIMEOUT_MS);
        sock.write(
          `${JSON.stringify({ id, method: 'events.subscribe', params: { subscriptions: wanted } })}\n`,
        );
      });
      sock.on('data', (chunk) => {
        if (gen !== generation) return;
        try {
          splitLines(state, chunk, (message) => {
            if (gen !== generation) return;
            if (!ready) {
              // An error frame without an id is a protocol-level rejection.
              if (message.error && !message.id) {
                status('error', message.error.code ?? 'subscribe_failed');
                teardown(gen, 'subscribe rejected');
                return;
              }
              if (message.id !== id) return;
              if (message.error) {
                status('error', message.error.code ?? 'subscribe_failed');
                teardown(gen, 'subscribe rejected');
                return;
              }
              clearTimeout(ackTimer);
              ready = true;
              retry = 0; // only a confirmed subscription resets the backoff
              status('connected');
              return;
            }
            if (message.error) {
              this.#logger?.warn?.('herdr subscription error frame', {
                code: message.error.code ?? 'unknown',
              });
              return;
            }
            try {
              onEvent?.(message);
            } catch (err) {
              this.#logger?.warn?.('subscription listener failed', { message: err.message });
            }
          });
        } catch (err) {
          teardown(gen, err.message);
        }
      });
      sock.on('error', (err) => teardown(gen, err.message));
      sock.on('close', () => teardown(gen, 'connection closed'));
    };

    open();

    return {
      get connected() {
        return ready;
      },
      setSubscriptions(next) {
        wanted = next;
        if (socket) teardown(generation, 'resubscribing');
      },
      close() {
        closed = true;
        clearTimeout(retryTimer);
        teardown(generation, 'closed locally', { reconnect: false });
      },
    };
  }

  #acquire() {
    if (this.#active < this.#maxConcurrent) {
      this.#active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.#waiters.push(() => {
        this.#active += 1;
        resolve();
      });
    });
  }

  #release() {
    this.#active -= 1;
    const next = this.#waiters.shift();
    if (next) next();
  }
}
