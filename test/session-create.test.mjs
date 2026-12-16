import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionCreator } from '../src/session-create.mjs';

const machineId = '16427ed4b26de74dae5b14e86691dd42';
function fixture(t, failStart = false) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-create-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const config = { stateDir, remoteMachineIds: [machineId] }, calls = [];
  const runner = async args => {
    calls.push(args);
    const command = args[0] === '--machine' ? args.slice(2) : args;
    if (command[0] === 'machine') return JSON.stringify([{ id: machineId, enabled: true }]);
    if (command[0] === 'api') return JSON.stringify({ result: { workspaces: [{ workspace_id: 'w2B' }] } });
    if (command[0] === 'pane') return command[1] === 'get'
      ? '{"pane":{"terminal_id":"test-terminal"}}' : '{"process_info":{"shell_pid":123}}';
    if (command[0] === 'agent') {
      if (failStart) throw new Error('launch failure');
      return '{"result":{}}';
    }
    return JSON.stringify({ result: { root_pane: { pane_id: 'w9:p1', terminal_id: 'test-terminal', cwd: command[command.indexOf('--cwd') + 1] } } });
  };
  return { config, calls, runner, creator: new SessionCreator(config, runner), cwd: stateDir };
}
test('creates an unfocused tab in the chosen folder and starts the chosen agent once', async t => {
  const f = fixture(t), input = { operationId: 'create-test-1', cwd: f.cwd, harness: 'codex', workspaceId: 'w2B' };
  const [a, b] = await Promise.all([f.creator.create(input), f.creator.create(input)]);
  assert.equal(a.phase, 'terminal-created'); assert.deepEqual(a, b);
  await f.creator.jobs.get(input.operationId);
  assert.equal((await f.creator.get(input.operationId)).phase, 'ready');
  const create = f.calls.find(args => args[0] === 'tab');
  assert.ok(create.includes('--no-focus'));
  assert.equal(create[create.indexOf('--cwd') + 1], f.cwd);
  assert.equal(f.calls.filter(args => args[0] === 'tab').length, 1);
  assert.equal(f.calls.filter(args => args[0] === 'agent' && args[1] === 'start').length, 1);
  assert.match(f.calls.find(args => args[0] === 'agent')[2], /^[a-z][a-z0-9_-]{0,31}$/);
  assert.deepEqual(f.calls.filter(args => args[1] === 'rename'), [['agent', 'rename', 'w9:p1', '--clear']]);
  await new SessionCreator(f.config, f.runner).create(input);
  assert.equal(f.calls.length, 6);
});
test('saved remote profile scopes creation and shell-only sessions do not launch an agent', async t => {
  const f = fixture(t);
  const result = await f.creator.create({ operationId: 'create-remote', machineId, cwd: '/tmp', harness: 'terminal' });
  assert.equal(result.paneId, `r:${machineId}:w9:p1`);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[1].slice(0, 4), ['--machine', machineId, 'workspace', 'create']);
});
test('Claude creation forwards the requested permission mode to the canonical launcher once', async t => {
  const f = fixture(t);
  const input = { operationId: 'create-claude-test', cwd: f.cwd, harness: 'claude', workspaceId: 'w2B' };
  const result = await f.creator.create(input);
  await f.creator.jobs.get(input.operationId);
  assert.equal((await f.creator.get(input.operationId)).phase, 'ready');
  assert.ok(result.paneId);
  const start = f.calls.find(args => args[0] === 'agent');
  assert.equal(start[start.indexOf('--kind') + 1], 'claude');
  assert.deepEqual(start.slice(start.indexOf('--') + 1), ['--permission-mode', 'bypassPermissions']);
  await f.creator.create(input);
  assert.equal(f.calls.filter(args => args[0] === 'agent' && args[1] === 'start').length, 1);
});
test('invalid directory, workspace, agent and unknown machine never spawn a creation', async t => {
  const f = fixture(t), base = { operationId: 'create-invalid', cwd: f.cwd };
  for (const extra of [{ cwd: 'relative' }, { cwd: path.join(f.cwd, 'missing') },
    { machineId: 'forged' }, { workspaceId: '--help' }, { harness: 'powershell -command anything' }]) {
    await assert.rejects(f.creator.create({ ...base, ...extra }));
  }
  assert.equal(f.calls.length, 0);
});
test('partial startup preserves created pane and never launches a duplicate on retry', async t => {
  const f = fixture(t, true), input = { operationId: 'partial-create', cwd: f.cwd };
  await f.creator.create(input);
  await f.creator.jobs.get(input.operationId);
  const result = await f.creator.get(input.operationId);
  assert.equal(result.phase, 'agent-start-unconfirmed');
  assert.equal(result.paneId, 'w9:p1');
  await f.creator.create(input);
  assert.equal(f.calls.filter(c => c[0] === 'workspace').length, 1);
  assert.equal(f.calls.filter(c => c[0] === 'agent').length, 1);
  await assert.rejects(f.creator.create({ ...input, harness: 'omp' }), { code: 'operation_id_conflict' });
});
test('returns a terminal before a slow agent finishes and reconciles timeout with snapshot', async t => {
  const f = fixture(t);
  let finish;
  f.creator.runner = async args => {
    if (args[0] === 'agent') return new Promise((resolve, reject) => { finish = () => reject(new Error('timeout')); });
    if (args[0] === 'api') return JSON.stringify({ panes: [{ pane_id: 'w9:p1', terminal_id: 'test-terminal', agent: 'codex' }] });
    return f.runner(args);
  };
  const result = await f.creator.create({ operationId: 'slow-start-test', cwd: f.cwd });
  assert.equal(result.phase, 'terminal-created');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.creator.get(result.operationId)).phase, 'starting-agent');
  finish(); await f.creator.jobs.get(result.operationId);
  assert.equal((await f.creator.get(result.operationId)).phase, 'ready');
});
test('restart marks interrupted creation unconfirmed without replay; recent folders deduplicate', async t => {
  const f = fixture(t);
  f.creator.records = {
    'interrupted-start': { operationId: 'interrupted-start', target: { cwd: f.cwd, machineId: '', harness: 'codex' }, phase: 'creating' },
  };
  f.creator.save();
  const recovered = new SessionCreator(f.config, f.runner);
  assert.equal((await recovered.get('interrupted-start')).phase, 'creation-unconfirmed');
  assert.equal(f.calls.length, 0);
  assert.deepEqual(recovered.list().recentDirectories, [{ machineId: '', cwd: f.cwd }]);
});
test('recycled pane identity never starts an agent and stage logs contain no input', async t => {
  const f = fixture(t), logs = [];
  f.creator.logger = { info: (message, fields) => logs.push(fields), warn: (message, fields) => logs.push(fields) };
  const run = f.creator.runner;
  f.creator.runner = args => args[0] === 'pane' && args[1] === 'get'
    ? Promise.resolve('{"pane":{"terminal_id":"replacement"}}') : run(args);
  const result = await f.creator.create({ operationId: 'recycled-pane-test', cwd: f.cwd, label: 'PRIVATE-INPUT' });
  await f.creator.jobs.get(result.operationId);
  assert.equal((await f.creator.get(result.operationId)).error, 'pane_replaced');
  assert.equal(f.calls.filter(c => c[0] === 'agent').length, 0);
  assert.ok(logs.some(row => row.phase === 'terminal-create' && row.ms >= 0));
  assert.equal(JSON.stringify(logs).includes(f.cwd), false);
  assert.equal(JSON.stringify(logs).includes('PRIVATE-INPUT'), false);
});
test('late readiness must match both terminal identity and requested harness', async t => {
  const f = fixture(t, true);
  const result = await f.creator.create({ operationId: 'late-identity-test', cwd: f.cwd });
  await f.creator.jobs.get(result.operationId);
  f.creator.runner = async () => JSON.stringify({ panes: [{ pane_id: 'w9:p1', terminal_id: 'replaced', agent: 'codex' }] });
  assert.equal((await f.creator.get(result.operationId)).phase, 'agent-start-unconfirmed');
  f.creator.runner = async () => JSON.stringify({ panes: [{ pane_id: 'w9:p1', terminal_id: 'test-terminal', agent: 'omp' }] });
  assert.equal((await f.creator.get(result.operationId)).phase, 'agent-start-unconfirmed');
  f.creator.runner = async () => JSON.stringify({ panes: [{ pane_id: 'w9:p1', terminal_id: 'test-terminal', agent: 'codex' }] });
  assert.equal((await f.creator.get(result.operationId)).phase, 'ready');
});
test('failed workspace preflight reports that no terminal was created', async t => {
  const f = fixture(t);
  const result = await f.creator.create({ operationId: 'missing-workspace', cwd: f.cwd, workspaceId: 'w99' });
  assert.equal(result.phase, 'rejected');
  assert.equal(result.error, 'workspace_not_found');
  assert.equal(f.calls.length, 1);
});
test('a full journal drops the oldest finished creations instead of refusing forever', async t => {
  const f = fixture(t);
  for (let i = 0; i < 256; i++) {
    await f.creator.create({ operationId: `old-create-${String(i).padStart(3, '0')}`, cwd: f.cwd, harness: 'terminal' });
  }
  const latest = await f.creator.create({ operationId: 'create-after-full', cwd: f.cwd, harness: 'terminal' });
  assert.equal(latest.phase, 'ready');
  const ids = Object.keys(f.creator.records);
  assert.equal(ids.length, 193);
  assert.ok(!ids.includes('old-create-000'));
  assert.ok(ids.includes('old-create-255'));
  assert.equal(Object.keys(new SessionCreator(f.config, f.runner).records).length, 193);
});
test('a failed name cleanup still reports the started agent as ready', async t => {
  const f = fixture(t);
  f.creator.runner = args => args[1] === 'rename' ? Promise.reject(new Error('rename failure')) : f.runner(args);
  const result = await f.creator.create({ operationId: 'rename-fails-test', cwd: f.cwd });
  await f.creator.jobs.get(result.operationId);
  assert.equal((await f.creator.get(result.operationId)).phase, 'ready');
});
test('new-session defaults follow Herdr new_cwd and the configured home workspace', async t => {
  const f = fixture(t);
  const file = path.join(f.config.stateDir, 'config.toml');
  f.config.herdrConfigPath = file;
  const toml = lines => fs.writeFileSync(file, lines.join('\n'));
  toml(['[ui]', "new_cwd = 'C:\elsewhere'", '[terminal]', `new_cwd = '${f.cwd}'`, '[other]']);
  assert.deepEqual(f.creator.list().defaults, { cwd: f.cwd, workspace: 'debug+dev' });
  toml(['[terminal]', `new_cwd = ${JSON.stringify(f.cwd)}`]);
  assert.equal(f.creator.list().defaults.cwd, f.cwd);
  for (const lines of [['[terminal]', 'new_cwd = "follow"'], ['[terminal]', `new_cwd = '${path.join(f.cwd, 'missing')}'`], []]) {
    toml(lines);
    assert.equal(f.creator.list().defaults.cwd, null);
  }
  f.config.defaultWorkspace = 'osint';
  assert.equal(f.creator.list().defaults.workspace, 'osint');
});
