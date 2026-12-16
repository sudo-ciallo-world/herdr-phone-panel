// Shared helpers for the tests that talk to the real Herdr server.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { createPanelServer } from '../src/server.mjs';
import { createLogger } from '../src/log.mjs';
import { HerdrPipe } from '../src/herdr-pipe.mjs';

export const PIPE_PATH = loadConfig().herdrPipe;
// The verification harness needs workspace.create/close for throwaway panes;
// the panel's own pipe instance never widens the allowlist.
export const EXTRA_METHODS = ['workspace.create', 'workspace.close'];
export const RAW_PIPE = () =>
  new HerdrPipe({ pipePath: PIPE_PATH, timeoutMs: 8000, extraMethods: EXTRA_METHODS });

export async function herdrAvailable() {
  try {
    await RAW_PIPE().call('ping', {});
    return true;
  } catch {
    return false;
  }
}

/// Starts an isolated panel process (temp state dir, random token) in front of the
/// real Herdr server and calls `run` with handles. Skips the test when Herdr is down.
export async function withLiveHerdr(t, run) {
  if (!(await herdrAvailable())) {
    t.skip(`Herdr pipe not reachable at ${PIPE_PATH}`);
    return;
  }
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-panel-live-'));
  const config = loadConfig({
    PANEL_HOSTS: '127.0.0.1',
    PANEL_PORT: '0',
    PANEL_TOKEN: 'live-test-token-0123456789',
    PANEL_STATE_DIR: stateDir,
    HERDR_PIPE: PIPE_PATH,
    PANEL_LOG_LEVEL: 'debug',
  });
  const logger = createLogger({ file: config.logFile, level: 'debug', stdout: false });
  const panel = createPanelServer(config, { logger });
  const base = () => `http://127.0.0.1:${panel.server.address().port}`;
  const cookie = async () => {
    const res = await fetch(`${base()}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: config.token }),
    });
    return (res.headers.getSetCookie?.() ?? []).join('; ').split(';')[0];
  };
  try {
    await panel.start();
    await run({
      panel,
      config,
      base,
      cookie,
      api: async (route, options = {}) => {
        const jar = options.cookie ?? (await cookie());
        return fetch(`${base()}${route}`, {
          ...options,
          headers: { ...(options.headers ?? {}), cookie: jar },
        });
      },
    });
  } finally {
    await panel.stop();
    await logger.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

export async function focusState(pipe = RAW_PIPE()) {
  const result = await pipe.call('session.snapshot', {});
  const snapshot = result.snapshot ?? result;
  return {
    workspace: snapshot.focused_workspace_id,
    tab: snapshot.focused_tab_id,
    pane: snapshot.focused_pane_id,
    workspaces: snapshot.workspaces.length,
    tabs: snapshot.tabs.length,
    panes: snapshot.panes.length,
    agents: snapshot.agents.length,
    layout: JSON.stringify(snapshot.layouts),
  };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitForAsync(predicate, timeoutMs, what, intervalMs = 300) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await predicate();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${what} (last: ${typeof last === 'string' ? last.slice(0, 300) : last})`);
}
