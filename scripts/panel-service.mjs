#!/usr/bin/env node
// Panel service control: start | stop | status | restart.
// Keeps one hidden background node process and records its pid in runtime/panel.pid.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME = path.join(ROOT, 'runtime');
const PID_FILE = path.join(RUNTIME, 'panel.pid');
const OUT_LOG = path.join(RUNTIME, 'service.out.log');
const ERR_LOG = path.join(RUNTIME, 'service.err.log');
const SERVER = path.join(ROOT, 'src', 'server.mjs');

function loadPort() {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'panel.config.json'), 'utf8'));
    if (Number.isFinite(config.port)) return Number(config.port);
  } catch {
    /* fall through to the default */
  }
  return 8787;
}

function pids() {
  try {
    return fs
      .readFileSync(PID_FILE, 'utf8')
      .split(/\s+/)
      .map((value) => Number(value.trim()))
      .filter((value) => Number.isInteger(value) && value > 0);
  } catch {
    return [];
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/// A pid from the file may have been reused by an unrelated process, so the
/// command line must still be our server before anything is killed.
function isOurServer(pid) {
  if (!alive(pid)) return false;
  try {
    const query = `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Select-Object -ExpandProperty CommandLine`;
    const command = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', query], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    return command.includes('server.mjs') && command.toLowerCase().includes('herdr-phone-panel');
  } catch {
    return false;
  }
}

async function healthy(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

async function waitHealthy(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const health = await healthy(port);
    if (health?.herdr?.ping) return health;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return null;
}

async function start(supervise = false) {
  const port = loadPort();
  const running = pids().filter(isOurServer);
  const health = await healthy(port);
  if (running.length && health?.herdr?.ping) {
    console.log(`panel already running (pid ${running.join(', ')}) on port ${port}`);
    return 0;
  }
  if (!running.length && health) {
    console.error(`port ${port} responds, but the pid file does not identify its owner; refusing to start a duplicate`);
    return 1;
  }
  for (const pid of pids()) {
    if (!isOurServer(pid)) {
      console.log(`ignoring stale pid ${pid} (not our server process)`);
      continue;
    }
    console.log(`stopping stale panel pid ${pid}`);
    try {
      process.kill(pid);
    } catch {
      /* already gone */
    }
  }
  fs.mkdirSync(RUNTIME, { recursive: true });
  const out = fs.openSync(OUT_LOG, 'a');
  const err = fs.openSync(ERR_LOG, 'a');
  let child;
  try {
    child = spawn(process.execPath, [SERVER], {
      cwd: ROOT,
      windowsHide: true,
      stdio: ['ignore', out, err],
      env: { ...process.env, PANEL_LOG_STDOUT: '0' },
    });
  } finally {
    // The child owns its copies of these handles now; keeping ours open makes
    // the parent's exit race with the child's stdio on Windows.
    fs.closeSync(out);
    fs.closeSync(err);
  }
  const exited = supervise ? new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  }) : null;
  if (!supervise) child.unref();
  fs.writeFileSync(PID_FILE, `${child.pid}\n`);
  const ready = await waitHealthy(port);
  if (!ready) {
    console.error(`panel did not become healthy on port ${port}; see ${ERR_LOG} and ${path.join(RUNTIME, 'panel.log')}`);
    return 1;
  }
  console.log(`panel started (pid ${child.pid}) on port ${port}`);
  console.log(`log: ${path.join(RUNTIME, 'panel.log')}`);
  // Task Scheduler can close the process job when its launcher exits.
  if (exited) return exited;
  return 0;
}

function stop() {
  const tracked = pids();
  const running = tracked.filter(isOurServer);
  if (!running.length) {
    console.log(
      tracked.length ? 'panel is not running (pid file points at another process)' : 'panel is not running',
    );
  }
  for (const pid of running) {
    try {
      process.kill(pid);
      console.log(`panel stopped (pid ${pid})`);
    } catch (err) {
      console.error(`could not stop pid ${pid}: ${err.message}`);
    }
  }
  fs.rmSync(PID_FILE, { force: true });
  return 0;
}

async function status() {
  const port = loadPort();
  const owned = pids().filter(isOurServer);
  const health = await healthy(port);
  console.log(`pid:    ${owned.length ? owned.join(', ') : 'not running'}`);
  console.log(`health: ${health?.herdr?.ping ? 'ok' : health ? 'degraded (Herdr unreachable)' : 'unreachable'}`);
  console.log(`port:   ${port}`);
  console.log(`log:    ${path.join(RUNTIME, 'panel.log')}`);
  if (health) console.log(`detail: ${JSON.stringify(health)}`);
  return health?.herdr?.ping ? 0 : 1;
}

const action = (process.argv[2] ?? 'status').toLowerCase();
const handlers = {
  start,
  serve: () => start(true),
  stop: async () => stop(),
  restart: async () => {
    stop();
    await new Promise((resolve) => setTimeout(resolve, 400));
    return start();
  },
  status,
};

if (!handlers[action]) {
  console.error(`usage: node scripts/panel-service.mjs <start|serve|stop|restart|status>`);
  process.exitCode = 2;
} else {
  // No process.exit(): let stdio handles drain so a parent that spawned us
  // (verification harness) never sees a handle-closing assertion.
  handlers[action]().then(
    (code) => {
      process.exitCode = code ?? 0;
    },
    (err) => {
      console.error(err.message);
      process.exitCode = 1;
    },
  );
}
