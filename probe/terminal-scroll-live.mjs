import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../src/config.mjs';
import { RAW_PIPE, waitForAsync, sleep, withLiveHerdr, focusState } from '../test/live-helpers.mjs';
import { createTerminalPager } from '../src/terminal-scroll.mjs';
import { scrollRemoteTerminal } from '../src/remote-terminal-scroll.mjs';
import { RemoteMachines } from '../src/remote-machines.mjs';

const config = loadConfig();
const pipe = RAW_PIPE(), before = await focusState(pipe);
const evidence = {};
const deployed = process.argv.includes('--deployed');
const runPanel = deployed ? async run => {
  const base = `http://127.0.0.1:${config.port}`;
  const login = await fetch(`${base}/api/login`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  assert.equal((await fetch(`${base}/terminal-scroll.js`, { headers: { cookie } })).status, 200);
  return run({ api: (route, options = {}) => fetch(`${base}${route}`, {
    ...options, headers: { ...options.headers, cookie },
  }) });
} : run => withLiveHerdr({ skip: reason => { throw new Error(reason); } }, run);
let workspace;
if (!process.argv.includes('--remote-only')) {
try {
  await runPanel(async ({ api }) => {
    const made = await pipe.call('workspace.create', { label: 'TEST-phone-native-history', focus: false });
    workspace = (made.workspace ?? made).workspace_id;
    const pane = await waitForAsync(async () => {
      const s = await pipe.call('session.snapshot', {});
      return (s.snapshot ?? s).panes.find(p => p.workspace_id === workspace);
    }, 10000, 'owned terminal');
    await sleep(800);
    await pipe.call('pane.send_text', { pane_id: pane.pane_id,
      text: '1..1600 | ForEach-Object { Write-Output ("TEST LOCAL HISTORY " + $_) }' });
    await pipe.call('pane.send_keys', { pane_id: pane.pane_id, keys: ['enter'] });
    const read = async () => {
      const response = await api(`/api/panes/${pane.pane_id}/read?source=visible&lines=1000&ansi=1`);
      assert.equal(response.status, 200);
      return response.json();
    };
    await waitForAsync(async () => (await read()).text.includes('HISTORY 1600'), 15000, 'terminal history');
    const action = async value => {
      const response = await api(`/api/panes/${pane.pane_id}/action`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ terminalId: pane.terminal_id, action: value }) });
      assert.equal(response.status, 200, await response.text());
    };
    await action({ kind: 'scroll', direction: 'up' });
    assert.ok((await read()).scroll.offset_from_bottom > 0);
    await createTerminalPager(config).scroll(pane.pane_id, 1300);
    const earlier = await read();
    assert.ok(earlier.scroll.offset_from_bottom >= 1300);
    assert.match(earlier.text, /TEST LOCAL HISTORY [123]\d\d\b/);
    await action({ kind: 'latest' });
    const latest = await read();
    assert.equal(latest.scroll.offset_from_bottom, 0);
    assert.match(latest.text, /TEST LOCAL HISTORY 1600\b/);
    evidence.local = { pass: true, deployed, actualAPI: true, retainedRows: 1600, viewedOffset: 1300, returnedToLatest: true };
  });
} finally {
  if (workspace) await pipe.call('workspace.close', { workspace_id: workspace });
}
const after = await focusState(pipe);
for (const key of ['workspace', 'tab', 'pane']) assert.equal(after[key], before[key], 'active destination must stay unchanged');
assert.deepEqual(JSON.parse(after.layout).find(l => l.tab_id === before.tab),
  JSON.parse(before.layout).find(l => l.tab_id === before.tab), 'active terminal geometry must stay unchanged');
}

const machine = config.remoteMachineIds[0];
if (machine && !process.argv.includes('--local-only')) {
  const cli = args => {
    const stdout = execFileSync(config.herdrExecutable, ['--machine', machine, ...args],
      { windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  };
  const json = args => { const value = JSON.parse(cli(args)); return value.result ?? value; };
  const snapshot = () => { const s = json(['api', 'snapshot']); return s.snapshot ?? s; };
  const remoteBefore = snapshot();
  let remoteWorkspace;
  const remotes = new RemoteMachines({ ids: [machine], executable: config.herdrExecutable, colorMap: { colors: new Map() } });
  try {
    const made = json(['workspace', 'create', '--label', 'TEST-phone-remote-history', '--no-focus']);
    remoteWorkspace = (made.workspace ?? made).workspace_id;
    const pane = made.root_pane ?? made.pane;
    assert.ok(remoteWorkspace && pane?.pane_id);
    await sleep(800);
    cli(['pane', 'send-text', pane.pane_id, "seq 1 1600 | sed 's/^/TEST REMOTE HISTORY /'"]);
    cli(['pane', 'send-keys', pane.pane_id, 'enter']);
    await waitForAsync(async () => cli(['pane', 'read', pane.pane_id, '--source', 'visible', '--lines', '1000']).includes('HISTORY 1600'),
      15000, 'remote retained history');
    const profiles = JSON.parse(execFileSync(config.herdrExecutable, ['machine', 'list', '--json'],
      { windowsHide: true, encoding: 'utf8', timeout: 10000 }));
    const target = profiles.find(p => p.id === machine && p.enabled)?.target;
    assert.ok(target);
    await remotes.write(`r:${machine}:${pane.pane_id}`, `r:${machine}:${pane.terminal_id}`,
      'action', { kind: 'scroll', direction: 'up' });
    await scrollRemoteTerminal(target, pane.pane_id, pane.terminal_id, 'scroll', 1300);
    const early = cli(['pane', 'read', pane.pane_id, '--source', 'visible', '--lines', '1000']);
    assert.match(early, /TEST REMOTE HISTORY [123]\d\d\b/);
    await remotes.write(`r:${machine}:${pane.pane_id}`, `r:${machine}:${pane.terminal_id}`, 'action', { kind: 'latest' });
    assert.match(cli(['pane', 'read', pane.pane_id, '--source', 'visible', '--lines', '1000']), /HISTORY 1600\b/);
    const current = snapshot();
    assert.equal(current.focused_workspace_id, remoteBefore.focused_workspace_id);
    assert.equal(current.focused_pane_id, remoteBefore.focused_pane_id);
    evidence.remote = { pass: true, actualSSH: true, actualSocket: true, retainedRows: 1600,
      viewedOffset: 1300, returnedToLatest: true, focusPreserved: true };
  } catch (error) {
    console.error('REMOTE owned scroll test:', error.cause?.stderr?.slice(-1800) ?? error.message);
    throw error;
  } finally {
    remotes.close();
    if (remoteWorkspace) cli(['workspace', 'close', remoteWorkspace]);
  }
}
fs.mkdirSync('probe/evidence', { recursive: true });
fs.writeFileSync(`probe/evidence/terminal-scroll-${deployed ? 'deployed' : 'live'}.json`, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence));
