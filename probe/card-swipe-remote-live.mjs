// Saved SSH profile acceptance. All mutations are confined to one owned workspace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig } from '../src/config.mjs';

const config = loadConfig(), machine = config.remoteMachineIds[0];
assert.ok(machine, 'a configured saved machine is required');
const exec = promisify(execFile), prefix = `r:${machine}:`;
async function command(args) {
  const { stdout } = await exec(config.herdrExecutable,
    ['--machine', machine, ...args], { windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
  const response = stdout.trim() ? JSON.parse(stdout) : {};
  return response.result ?? response;
}
const snapshot = async () => { const value = await command(['api', 'snapshot']); return value.snapshot ?? value; };
const before = await snapshot(), base = config.publicUrl || `http://127.0.0.1:${config.port}`;
let workspace;
try {
  const created = await command(['workspace', 'create', '--label', 'TEST-phone-swipe-remote', '--no-focus']);
  workspace = created.workspace.workspace_id;
  const marker = created.root_pane, source = 'custom:phone-swipe-test';
  await command(['pane', 'report-metadata', marker.pane_id, '--source', source,
    '--title', '────────────────────', '--display-agent', '━━━━ 保留分隔 ━━━━',
    '--token', 'sidebar_separator=workspace-retention']);
  await command(['pane', 'report-agent', marker.pane_id, '--source', source, '--agent', 'maki', '--state', 'idle']);
  const createdTab = await command(['tab', 'create', '--workspace', workspace, '--label', 'TEST-remote-swipe', '--no-focus']);
  const pane = createdTab.root_pane;
  await command(['pane', 'report-agent', pane.pane_id, '--source', source, '--agent', 'codex', '--state', 'idle']);
  const login = await fetch(new URL('/api/login', base), { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const current = await snapshot();
  const body = { terminalId: prefix + pane.terminal_id, workspaceId: prefix + workspace, tabId: prefix + pane.tab_id,
    expectedOrder: current.tabs.filter(tab => tab.workspace_id === workspace).map(tab => prefix + tab.tab_id),
    confirmed: true, confirmTab: true };
  const request = async action => {
    const response = await fetch(new URL(`/api/panes/${encodeURIComponent(prefix + pane.pane_id)}/${action}`, base),
      { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(45000) });
    const value = await response.json();
    assert.equal(response.status, 200, value.error);
    return value;
  };
  assert.equal((await request('park')).phase, 'moved-to-sleep-section');
  const moved = await snapshot(), tabs = moved.tabs.filter(tab => tab.workspace_id === workspace).map(tab => tab.tab_id);
  assert.ok(tabs.indexOf(pane.tab_id) < tabs.indexOf(marker.tab_id));
  assert.equal((await request('close')).phase, 'closed');
  const closed = await snapshot();
  assert.ok(!closed.panes.some(item => item.terminal_id === pane.terminal_id));
  assert.equal(closed.focused_pane_id, before.focused_pane_id);
  for (const original of before.panes) assert.ok(closed.panes.some(item => item.terminal_id === original.terminal_id));
  const evidence = { passed: true, savedMachineTransport: true, formalHttpsEntry: base.startsWith('https:'),
    actualRemoteOrderVerified: true, actualRemoteTestTerminalClosed: true,
    originalRemoteTerminalsPreserved: true, remoteFocusPreserved: true,
    nativeAgentParkingTested: false };
  fs.writeFileSync('probe/evidence/card-swipe-remote-deployed.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  if (workspace) await command(['workspace', 'close', workspace]);
}
