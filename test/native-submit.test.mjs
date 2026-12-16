import assert from 'node:assert/strict';
import test from 'node:test';
import { needsNativeSubmit, sendNativeSubmit } from '../src/native-submit.mjs';

test('native submit is restricted to one Windows Codex Ctrl+Shift+Enter', () => {
  assert.equal(needsNativeSubmit('codex', ['ctrl+shift+enter'], 'win32'), true);
  for (const [harness, keys, platform] of [
    ['claude', ['ctrl+shift+enter'], 'win32'],
    ['codex', ['enter'], 'win32'],
    ['codex', ['ctrl+shift+enter', 'enter'], 'win32'],
    ['codex', ['ctrl+shift+enter'], 'linux'],
  ]) assert.equal(needsNativeSubmit(harness, keys, platform), false);
});
test('plain wake uses no modifiers and rejects a changed harness', async () => {
  let agent = 'parked-codex';
  const pipe = { call: async method => method === 'pane.process_info'
    ? { shell_pid: 123 } : { pane: { terminal_id: 'term', agent } } };
  let args;
  await sendNativeSubmit(pipe, 'w1:p1', 'term', async (...values) => { args = values; }, 'enter', 'parked-codex');
  assert.deepEqual(args[1], ['123', 'enter']);
  assert.equal(args[2].windowsHide, true);
  agent = 'codex';
  await assert.rejects(sendNativeSubmit(pipe, 'w1:p1', 'term', async () => assert.fail('no write'), 'enter', 'parked-codex'),
    { code: 'pane_not_parked' });
});

test('native helper uses only the server-resolved console and rechecks terminal identity', async () => {
  const calls = [];
  const pipe = { call: async (method, params) => {
    calls.push({ method, params });
    return method === 'pane.process_info' ? { process_info: { shell_pid: 1234 } }
      : { pane: { terminal_id: 'term_a' } };
  } };
  const executions = [];
  await sendNativeSubmit(pipe, 'w1:p1', 'term_a', async (...args) => executions.push(args));
  assert.deepEqual(calls.map(c => c.method), ['pane.process_info', 'pane.get']);
  assert.deepEqual(executions[0].slice(1), [['1234'], { windowsHide: true, timeout: 5000 }]);
  assert.ok(executions[0][0].endsWith('submit-key.exe'));
  await assert.rejects(sendNativeSubmit(pipe, 'w1:p1', 'term_replaced', async () => {
    assert.fail('must not write to a replaced console');
  }), /pane_replaced/);
  await assert.rejects(sendNativeSubmit(pipe, 'w1:p1', '', async () => {
    assert.fail('must not write without identity');
  }), /identity_required/);
});
