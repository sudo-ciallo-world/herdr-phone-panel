import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { SessionWaker } from '../src/session-wake.mjs';

function fixture(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-wake-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  let harness = 'parked-codex', writes = 0, now = 0;
  const options = { stateDir, inspect: async () => ({ harness }), send: async () => { writes++; }, now: () => now, timeoutMs: 90 };
  return { options, waker: new SessionWaker(options), writes: () => writes,
    setHarness: value => { harness = value; }, setTime: value => { now = value; } };
}
test('concurrent wake and service restart only send one Enter; snapshot determines ready', async t => {
  const f = fixture(t);
  await Promise.all([f.waker.start('w1:p1', 'term'), f.waker.start('w1:p1', 'term')]);
  assert.equal(f.writes(), 1);
  const recovered = new SessionWaker(f.options);
  assert.equal((await recovered.start('w1:p1', 'term')).phase, 'waking');
  f.setHarness('codex');
  assert.equal((await recovered.get('w1:p1', 'term')).phase, 'ready');
  assert.equal(f.writes(), 1);
});
test('timeout never resends Enter and wrong harness never receives input', async t => {
  const f = fixture(t);
  f.setHarness('omp');
  await assert.rejects(f.waker.start('w1:p1', 'wrong'), { code: 'pane_not_parked' });
  assert.equal(f.writes(), 0);
  f.setHarness('parked-codex');
  await f.waker.start('w1:p1', 'term'); f.setTime(100);
  assert.equal((await f.waker.start('w1:p1', 'term')).phase, 'unconfirmed');
  assert.equal((await f.waker.get('w1:p1', 'term')).error, 'wake_timeout');
  assert.equal(f.writes(), 1);
});
test('a confirmed wake can be followed by another parking cycle in the same terminal', async t => {
  const f = fixture(t);
  await f.waker.start('w1:p1', 'term');
  f.setHarness('codex'); await f.waker.get('w1:p1', 'term');
  f.setHarness('parked-codex');
  await Promise.all([f.waker.start('w1:p1', 'term'), f.waker.start('w1:p1', 'term')]);
  assert.equal(f.writes(), 2);
});

for (const agent of ['claude', 'omp']) {
  test(`${agent} wakes once and is confirmed only as the same agent`, async t => {
    const f = fixture(t);
    f.setHarness(`parked-${agent}`);
    const sent = [];
    f.waker.send = async (...args) => sent.push(args);
    const waking = await f.waker.start('w1:p1', 'term');
    assert.equal(waking.agent, agent);
    assert.deepEqual(sent, [['w1:p1', 'term', `parked-${agent}`]]);
    f.setHarness('codex');
    assert.equal((await f.waker.get('w1:p1', 'term')).phase, 'waking');
    f.setHarness(agent);
    assert.equal((await f.waker.get('w1:p1', 'term')).phase, 'ready');
    f.setHarness(`parked-${agent}`);
    await f.waker.start('w1:p1', 'term');
    assert.equal(sent.length, 2);
  });
}
test('a full journal clears ready and hour-old unconfirmed wakes', async t => {
  const f = fixture(t);
  f.waker.records = Object.fromEntries(Array.from({ length: 256 }, (_, i) =>
    [`t${i}`, { paneId: 'w1:p1', terminalId: `t${i}`, phase: i % 2 ? 'ready' : 'unconfirmed', startedAt: 0 }]));
  f.setTime(3600001);
  assert.equal((await f.waker.start('w1:p1', 'fresh')).phase, 'waking');
  assert.equal(Object.keys(f.waker.records).length, 1);
});
