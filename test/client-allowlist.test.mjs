import assert from 'node:assert/strict';
import test from 'node:test';
import { isAllowedClientIp } from '../src/server.mjs';

test('only the phone and the private cloud hop can reach the panel', () => {
  const allowed = ['100.64.0.1', '100.64.0.1'];
  assert.equal(isAllowedClientIp('100.64.0.1', allowed), true);
  assert.equal(isAllowedClientIp('100.64.0.1', allowed), true);
  assert.equal(isAllowedClientIp('100.64.0.1', allowed), false);
  assert.equal(isAllowedClientIp('127.0.0.1', allowed), true);
  assert.equal(isAllowedClientIp('::ffff:100.64.0.1', allowed), true);
});
