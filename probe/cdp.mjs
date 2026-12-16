// Minimal Chromium DevTools helper for the throwaway Edge profile.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PROFILE = path.join(os.tmpdir(), 'hpp-edge-profile');

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Browser {
  constructor({ port = 9333, url = 'http://127.0.0.1:8787/', profile = PROFILE } = {}) {
    this.port = port;
    this.url = url;
    this.profile = profile;
    this.socket = null;
    this.pending = new Map();
    this.seq = 0;
    this.problems = [];
  }

  /// Console errors, CSP violations and uncaught exceptions seen by the page.
  #record(message) {
    if (message.method === 'Runtime.exceptionThrown') {
      this.problems.push(`exception: ${message.params?.exceptionDetails?.text ?? 'unknown'}`);
      return;
    }
    const entry = message.params?.entry;
    if (message.method === 'Log.entryAdded' && entry) {
      if (entry.level === 'error' || /Content Security Policy|Refused to/i.test(entry.text ?? '')) {
        this.problems.push(`${entry.level}: ${entry.text}`);
      }
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
      this.problems.push(`console.error: ${JSON.stringify(message.params.args ?? []).slice(0, 200)}`);
    }
  }

  async launch() {
    if (!(await this.#devtoolsUp())) {
      spawn(
        EDGE,
        [
          `--user-data-dir=${this.profile}`,
          `--remote-debugging-port=${this.port}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--window-size=440,880',
          this.url,
        ],
        { detached: true, stdio: 'ignore' },
      ).unref();
      if (!(await this.#devtoolsUp(20000))) throw new Error('devtools endpoint never came up');
    }
    const target = await this.#target();
    if (!target) throw new Error('no page target for the panel');
    this.socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve);
      this.socket.addEventListener('error', reject);
    });
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (!message.id) {
        this.#record(message);
        return;
      }
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
    });
    await this.send('Runtime.enable');
    await this.send('Page.enable');
    await this.send('Log.enable');
    return this;
  }

  send(method, params = {}) {
    const id = ++this.seq;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      throw new Error(
        `${details.exception?.description ?? details.text} (line ${details.lineNumber}, col ${details.columnNumber})`,
      );
    }
    return result.result.value;
  }

  async signIn(token) {
    const status = await this.eval(
      `(async () => (await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: ${JSON.stringify(
        token,
      )} }) })).status)()`,
    );
    if (status !== 200) throw new Error(`login failed with ${status}`);
    await this.send('Page.navigate', { url: this.url });
    await sleep(2500);
    return true;
  }

  /// The app may still be mid-redirect when the browser starts, so retry until
  /// the agent list is actually rendered.
  async ensureSignedIn(token, { attempts = 4 } = {}) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const path = await this.eval('location.pathname');
      const hasCards = await this.eval("document.querySelectorAll('.card').length > 0");
      if (hasCards) return true;
      if (path.includes('login.html')) {
        await this.signIn(token);
      } else {
        await sleep(1200);
      }
    }
    return this.eval("document.querySelectorAll('.card').length > 0");
  }

  /// Fills and submits the real login form (no fetch shortcut) so a broken CSP,
  /// a missing element or a JS error would make this fail.
  async signInViaForm(token) {
    await this.send('Page.navigate', { url: `${this.url.replace(/\/$/, '')}/login.html` });
    await sleep(1500);
    const prepared = await this.eval(`(() => {
      const input = document.getElementById('token');
      if (!input || !document.getElementById('submit')) return { error: 'login form elements missing' };
      input.focus();
      input.value = ${JSON.stringify(token)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { ok: true };
    })()`);
    if (prepared.error) throw new Error(prepared.error);
    // Submitting navigates, so the reply to this call may be lost: ignore it.
    await this.eval(`document.getElementById('submit').click()`).catch(() => {});
    await sleep(3000);
    return this.eval(`({
      path: location.pathname,
      cards: document.querySelectorAll('.card').length,
      error: document.getElementById('error')?.textContent ?? null,
    })`);
  }

  async #devtoolsUp(timeoutMs = 1500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${this.port}/json/version`);
        if (res.ok) return true;
      } catch {
        /* keep waiting */
      }
      await sleep(300);
    }
    return false;
  }

  async #target() {
    const res = await fetch(`http://127.0.0.1:${this.port}/json/list`);
    const targets = await res.json();
    return targets.find((t) => t.type === 'page' && t.url.startsWith(this.url.replace(/\/$/, '')));
  }

  close() {
    try {
      this.socket?.close();
    } catch {
      /* ignore */
    }
  }
}

export function killBrowser() {
  return import('node:child_process').then(
    ({ execFileSync }) =>
      new Promise((resolve) => {
        try {
          execFileSync(
            'powershell',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -like '*hpp-edge-profile*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
            ],
            { encoding: 'utf8', windowsHide: true, timeout: 20000 },
          );
        } catch {
          /* nothing running */
        }
        resolve();
      }),
  );
}

export function removeProfile() {
  return removeProfileAsync();
}

async function removeProfileAsync() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 1, retryDelay: 200 });
      return true;
    } catch {
      // Edge may still be releasing the profile directory; wait instead of spinning.
      await sleep(600);
    }
  }
  return false;
}
