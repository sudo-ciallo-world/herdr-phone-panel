import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { createPanelServer } from '../src/server.mjs';
import { createLogger } from '../src/log.mjs';
import { createMockHerdr } from './mock-herdr.mjs';

export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
export const TEST_TOKEN = 'test-token-0123456789abcdef';

export async function startTestPanel({
  label = 'test', token = TEST_TOKEN, level = 'debug', pollMs = 400, remoteMachineIds = [],
  remoteRunner, remoteOrderRunner, remoteUploadRunner, remoteHistoryRunner, herdrConfigPath, sessionRunner, language = 'zh',
} = {}) {
  const mock = await createMockHerdr({ label });
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), `herdr-panel-${label}-`));
  const config = loadConfig({
    PANEL_HOSTS: '127.0.0.1',
    PANEL_LANGUAGE: language,
    PANEL_PORT: '0',
    PANEL_TOKEN: token,
    PANEL_STATE_DIR: stateDir,
    PANEL_LOG_LEVEL: level,
    PANEL_SESSION_POLL_MS: String(pollMs),
    HERDR_PIPE: mock.pipePath,
    HERDR_CONFIG: herdrConfigPath ?? path.join(FIXTURES, 'config.toml'),
  });
  config.hosts = ['127.0.0.1'];
  // Tests never inherit production remote targets or contact a real SSH machine.
  config.remoteMachineIds = remoteMachineIds;
  const logger = createLogger({ file: config.logFile, level, stdout: false });
  const nativeSubmissions = [];
  const panel = createPanelServer(config, {
    logger, remoteRunner, remoteOrderRunner, remoteUploadRunner, remoteHistoryRunner,
    sessionRunner: sessionRunner ?? (async () => { throw Object.assign(new Error('test_runner_required'), { code: 'test_runner_required' }); }),
    nativeSubmit: async (_pipe, paneId, terminalId, _execute, key) => {
    nativeSubmissions.push({ paneId, terminalId, ...(key ? { key } : {}) });
    },
  });
  await panel.start();
  const address = panel.server.address();
  const port = typeof address === 'object' && address ? address.port : config.port;
  const base = `http://127.0.0.1:${port}`;

  const login = async () => {
    const res = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const cookies = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
    return { res, cookie: cookies.filter(Boolean).join('; ').split(';')[0] };
  };

  const get = (route, options = {}) =>
    fetch(`${base}${route}`, { ...options, headers: { ...(options.headers ?? {}) } });

  return {
    mock,
    nativeSubmissions,
    panel,
    config,
    logger,
    stateDir,
    base,
    token,
    login,
    get,
    async stop() {
      await panel.stop();
      await mock.close();
      await logger.close();
      fs.rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

export function readLog(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

export async function waitFor(predicate, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}
