// Config hardening: the panel may only expose itself on loopback or inside the
// Tailscale CGNAT range.
import assert from 'node:assert/strict';
import test from 'node:test';
import { assertListenHostsAllowed, loadConfig } from '../src/config.mjs';

test('accepts loopback and Tailscale addresses', () => {
  assert.doesNotThrow(() => assertListenHostsAllowed(['127.0.0.1']));
  assert.doesNotThrow(() => assertListenHostsAllowed(['127.0.0.1', '100.64.0.1']));
  assert.doesNotThrow(() => assertListenHostsAllowed(['localhost', '::1', '100.64.0.1', '100.64.0.1']));
});

test('rejects wildcard, public and LAN addresses', () => {
  for (const host of ['0.0.0.0', '::', '192.168.1.10', '10.0.0.5', '8.8.8.8', '100.63.0.1', '100.128.0.1', 'example.com']) {
    assert.throws(
      () => assertListenHostsAllowed([host]),
      /refusing to listen/,
      `${host} must be rejected`,
    );
  }
});

test('loadConfig reads hosts from the environment and validates them', () => {
  const config = loadConfig({ PANEL_HOSTS: '127.0.0.1,100.64.0.1', PANEL_PORT: '9000' });
  assert.deepEqual(config.hosts, ['127.0.0.1', '100.64.0.1']);
  assert.equal(config.port, 9000);
  assert.throws(() => loadConfig({ PANEL_HOSTS: '0.0.0.0' }), /refusing to listen/);
});

test('defaults stay on loopback', () => {
  const config = loadConfig({}, { root: '/nonexistent-root-for-defaults' });
  assert.deepEqual(config.hosts, ['127.0.0.1']);
  assert.equal(config.logStdout, true);
});

test('a private client allowlist rejects non-Tailscale addresses', () => {
  const config = loadConfig({}, { root: '/nonexistent-root-for-defaults' });
  assert.equal(config.allowedClientIps, null);
  assert.throws(() => loadConfig({ PANEL_ALLOWED_CLIENT_IPS: '8.8.8.8' }), /allowedClientIps/);
  assert.deepEqual(loadConfig({ PANEL_ALLOWED_CLIENT_IPS: '100.64.0.1' }).allowedClientIps, ['100.64.0.1']);
});
