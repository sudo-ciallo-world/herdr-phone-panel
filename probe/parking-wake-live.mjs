import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { loadConfig, ROOT } from '../src/config.mjs';
import { createPanelServer } from '../src/server.mjs';
import { RAW_PIPE, sleep, waitForAsync } from '../test/live-helpers.mjs';

const pipe = RAW_PIPE(), evidence = [];
const production = process.argv.includes('--production') ? loadConfig() : null;
const stateDir = fs.mkdtempSync(path.join(ROOT, 'runtime/TEST-parking-'));
const config = loadConfig({ ...process.env, PANEL_HOSTS: '127.0.0.1', PANEL_PORT: '0',
  PANEL_STATE_DIR: stateDir, PANEL_TOKEN: 'phone-fixture-isolated-token' });
config.hosts = ['127.0.0.1']; config.remoteMachineIds = [];
const panel = production ? null : createPanelServer(config);
if (panel) await panel.start();
const base = `http://127.0.0.1:${production?.port ?? panel.server.address().port}`;
const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: production ? production.token || fs.readFileSync(production.tokenFile, 'utf8').trim() : config.token }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie()[0].split(';')[0];
const api = async (route, body) => {
  const r = await fetch(base + route, { method: body ? 'POST' : 'GET', headers: { cookie, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const value = await r.json();
  assert.ok(r.ok, value.error); return value;
};
try {
  for (const mode of ['legacy-kitty', 'restored-journal']) {
    let owned;
    try {
      const made = await pipe.call('workspace.create', { label: 'PHONE-WORKFLOW-TEST', cwd: ROOT, focus: false });
      const pane = made.root_pane ?? made.pane;
      owned = { pane: pane.pane_id, terminal: pane.terminal_id, workspace: pane.pane_id.split(':')[0] };
      const got = await pipe.call('pane.get', { pane_id: owned.pane });
      const info = await pipe.call('pane.process_info', { pane_id: owned.pane });
      const journal = path.join(stateDir, `${mode}.json`), history = path.join(stateDir, `${mode}-history.jsonl`);
      const receipt = path.join(stateDir, `${mode}-receipt.json`);
      fs.writeFileSync(history, '{}\n');
      const saved = { ...(got.pane ?? got), agent: 'codex', session_id: `TEST-${mode}-${Date.now()}`,
        title: 'PHONE-WORKFLOW-TEST', terminal_title_stripped: 'PHONE-WORKFLOW-TEST',
        resume_argv: ['python', 'TEST-only'], thread: { rollout_path: history },
        process_info: info.process_info ?? info };
      if (mode === 'restored-journal') saved.terminal_id = 'TEST-old-terminal';
      fs.writeFileSync(journal, JSON.stringify({ phone_fixture: true, fixture_terminal: owned.terminal,
        legacy_kitty: mode === 'legacy-kitty', interrupted_startup: mode === 'restored-journal',
        receipt, pane: saved, status: 'starting', family: [] }));
      await sleep(1000);
      await pipe.call('pane.send_text', { pane_id: owned.pane,
        text: `python "${path.join(ROOT, 'probe/parking-waiter-fixture.py')}" "${journal}"` });
      await pipe.call('pane.send_keys', { pane_id: owned.pane, keys: ['enter'] });
      await waitForAsync(async () => {
        const record = JSON.parse(fs.readFileSync(journal, 'utf8'));
        return record.status === 'parked';
      }, 20000, 'owned waiter parked');
      const start = Date.now();
      const keysRoute = `/api/panes/${owned.pane}/keys`;
      const value = { terminalId: owned.terminal, keys: ['enter'] };
      const results = await Promise.all([api(keysRoute, value), api(keysRoute, value)]);
      assert.equal(results[0].startedAt, results[1].startedAt);
      await waitForAsync(async () => (await api(`/api/panes/${owned.pane}/wake?terminalId=${owned.terminal}`)).phase === 'ready',
        20000, 'owned fixture ready');
      assert.deepEqual(JSON.parse(fs.readFileSync(receipt, 'utf8')), { emptyPrompt: true });
      evidence.push({ mode, ms: Date.now() - start, ready: true, duplicateSuppressed: true, emptyPrompt: true,
        terminalRebound: JSON.parse(fs.readFileSync(journal, 'utf8')).pane.terminal_id === owned.terminal });
      console.log(JSON.stringify(evidence.at(-1)));
    } finally {
      if (owned) {
        const raw = await pipe.call('session.snapshot', {}), snapshot = raw.snapshot ?? raw;
        assert.equal(snapshot.workspaces.find(w => w.workspace_id === owned.workspace)?.label, 'PHONE-WORKFLOW-TEST');
        assert.equal(snapshot.panes.find(p => p.pane_id === owned.pane)?.terminal_id, owned.terminal);
        await pipe.call('workspace.close', { workspace_id: owned.workspace });
      }
    }
  }
} finally {
  fs.writeFileSync(`runtime/TEST-parking-wake-${production ? 'production' : 'live'}.json`, JSON.stringify(evidence, null, 2));
  if (panel) await panel.stop();
}
