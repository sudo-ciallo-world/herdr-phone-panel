// Auth internals that must stay byte-exact and fail closed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuth, timingSafeBufferEqual } from '../src/auth.mjs';
import { startTestPanel } from './helpers.mjs';

test('digest comparison is byte-exact, not string-based', () => {
  // 0xff and 0xfe both decode to U+FFFD, so a String() round-trip would call
  // these equal while the raw bytes differ.
  const a = Buffer.from([0xff, 0x41, 0x00, 0x80]);
  const b = Buffer.from([0xfe, 0x41, 0x00, 0x80]);
  assert.equal(String(a) === String(b), true, 'the lossy string form is ambiguous');
  assert.equal(timingSafeBufferEqual(a, b), false, 'raw bytes must decide');
  assert.equal(timingSafeBufferEqual(a, Buffer.from(a)), true);
  assert.equal(timingSafeBufferEqual(a, Buffer.from([0xff])), false, 'length mismatch is false');
  assert.equal(timingSafeBufferEqual('abc', 'abd'), false);
  assert.equal(timingSafeBufferEqual('abc', 'abc'), true);
});

test('183-day cookies persist across restarts, migrate old sessions and reject expired or forged cookies', async (t) => {
  const panel = await startTestPanel({ label: 'long-session' });
  t.after(() => panel.stop());
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const settings = {
    stateDir: panel.stateDir, tokenFile: panel.config.tokenFile,
    sessionKeyFile: panel.config.sessionKeyFile, token: panel.token,
  };
  const oldAuth = createAuth({ ...settings, ttlHours: 720 });
  const oldSession = oldAuth.issueSession();
  const req = value => ({ headers: { cookie: `herdr_panel=${value}` } });
  const auth = createAuth({ ...settings, ttlHours: 4392 });
  const renewed = auth.renewSession(auth.sessionFromRequest(req(oldSession.value)));
  assert.ok(renewed, 'still-valid 30-day session migrates without a token');
  assert.equal(renewed.ttlMs, 183 * 86400 * 1000);
  assert.match(renewed.cookie, /HttpOnly; SameSite=Strict; Max-Age=15811200/);
  assert.equal(renewed.cookie.includes(panel.token), false);
  assert.equal(auth.renewSession(auth.sessionFromRequest(req(renewed.value))), null, 'no reissue on each poll');
  const restarted = createAuth({ ...settings, ttlHours: 4392 });
  assert.equal(restarted.isAuthed(req(renewed.value)), true, 'same persisted signing key survives restart');
  assert.equal(restarted.inspectSession({ headers: {} }).reason, 'cookie_missing');
  assert.equal(restarted.inspectSession(req('not-a-session')).reason, 'cookie_malformed');
  const forged = renewed.value.replace(/.$/, renewed.value.endsWith('A') ? 'B' : 'A');
  assert.equal(auth.sessionFromRequest(req(forged)), null);
  assert.equal(auth.inspectSession(req(forged)).reason, 'cookie_invalid_signature');
  now += 100 * 86400 * 1000;
  assert.ok(auth.renewSession(auth.sessionFromRequest(req(renewed.value))), 'active login renews in second half');
  now = Number(renewed.value.split('.')[0]);
  assert.equal(auth.sessionFromRequest(req(renewed.value)), null, 'expired cookie cannot renew');
  assert.equal(auth.inspectSession(req(renewed.value)).reason, 'cookie_expired');
  assert.equal(auth.renewSession(null), null);
});
