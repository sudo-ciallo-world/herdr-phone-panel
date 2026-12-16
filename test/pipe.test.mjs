import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { HerdrPipe, HerdrError } from '../src/herdr-pipe.mjs';
import { ALLOWED_METHODS } from '../src/snapshot.mjs';
import { createMockHerdr } from './mock-herdr.mjs';
import { waitFor } from './helpers.mjs';

test('allowlist contains no layout- or focus-changing methods', () => {
  for (const forbidden of [
    'pane.focus',
    'agent.focus',
    'workspace.create',
    'workspace.focus',
    'tab.create',
    'tab.focus',
    'pane.split',
    'pane.close',
    'pane.resize',
    'pane.zoom',
    'pane.send_input',
    'server.stop',
    'layout.apply',
  ]) {
    assert.equal(ALLOWED_METHODS.has(forbidden), false, `${forbidden} must not be reachable`);
  }
});

test('call round-trips a request over the pipe', async () => {
  const mock = await createMockHerdr({ label: 'pipe-ok' });
  try {
    const pipe = new HerdrPipe({ pipePath: mock.pipePath, timeoutMs: 3000 });
    const result = await pipe.call('session.snapshot', {});
    assert.equal(result.snapshot.version, '0.0.0-test');
    assert.deepEqual(mock.methods(), ['session.snapshot']);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(pipe.stats.errors, 0, 'a successful call must not count as an error');
    assert.equal(pipe.stats.calls, 1);
  } finally {
    await mock.close();
  }
});

test('refuses methods outside the allowlist before touching the pipe', async () => {
  const mock = await createMockHerdr({ label: 'pipe-block' });
  try {
    const pipe = new HerdrPipe({ pipePath: mock.pipePath, timeoutMs: 3000 });
    for (const method of ['pane.focus', 'workspace.create', 'pane.close', 'server.stop', 'pane.send_input']) {
      await assert.rejects(
        () => pipe.call(method, { pane_id: 'w1:p1' }),
        (err) => err.code === 'method_not_allowed',
        `${method} must be blocked client-side`,
      );
    }
    assert.deepEqual(mock.methods(), [], 'blocked methods never reach the socket');
    assert.equal(pipe.stats.blocked, 5);

    const wide = new HerdrPipe({
      pipePath: mock.pipePath,
      timeoutMs: 3000,
      extraMethods: ['workspace.create'],
    });
    await assert.rejects(
      () => wide.call('workspace.close', { workspace_id: 'wA' }),
      (err) => err.code === 'method_not_allowed',
    );
    assert.equal((await wide.call('workspace.create', { label: 'x' })).result === undefined, true);
  } finally {
    await mock.close();
  }
});

test('surfaces herdr error frames', async () => {
  const mock = await createMockHerdr({ label: 'pipe-err' });
  try {
    const pipe = new HerdrPipe({ pipePath: mock.pipePath, timeoutMs: 3000 });
    await assert.rejects(
      () => pipe.call('pane.read', { pane_id: 'w1:p404', source: 'recent' }),
      (err) => err instanceof HerdrError && err.code === 'pane_not_found',
    );
  } finally {
    await mock.close();
  }
});

test('times out when the peer never replies', async () => {
  const pipePath = `\\\\.\\pipe\\herdr-phone-panel-silent-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(pipePath, resolve));
  try {
    const pipe = new HerdrPipe({ pipePath, timeoutMs: 250 });
    await assert.rejects(
      () => pipe.call('session.snapshot', {}),
      (err) => err.code === 'timeout',
    );
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('reports a missing pipe as unavailable', async () => {
  const pipe = new HerdrPipe({
    pipePath: `\\\\.\\pipe\\herdr-phone-panel-missing-${Date.now()}`,
    timeoutMs: 1000,
  });
  await assert.rejects(
    () => pipe.call('session.snapshot', {}),
    (err) => err.code === 'pipe_unavailable' || err.code === 'pipe_closed',
  );
});

test('subscriptions connect, reconnect on resubscribe, and deliver events', async () => {
  const mock = await createMockHerdr({ label: 'pipe-sub' });
  const statuses = [];
  const events = [];
  try {
    const pipe = new HerdrPipe({ pipePath: mock.pipePath, timeoutMs: 3000 });
    const handle = pipe.subscribe([{ type: 'pane.created' }], {
      onEvent: (event) => events.push(event),
      onStatus: (state) => statuses.push(state),
    });
    await waitFor(() => handle.connected, 2000, 'subscription to connect');
    mock.emitEvent({ event: 'pane_created', data: { pane_id: 'w1:p9' } });
    await waitFor(() => events.length === 1, 2000, 'event delivery');
    assert.equal(events[0].event, 'pane_created');

    handle.setSubscriptions([{ type: 'pane.updated' }]);
    await waitFor(() => handle.connected, 3000, 'resubscribe');
    await waitFor(() => mock.callsTo('events.subscribe').length >= 2, 2000, 'second subscribe call');
    assert.deepEqual(mock.callsTo('events.subscribe').at(-1).params, {
      subscriptions: [{ type: 'pane.updated' }],
    });
    handle.close();
    assert.equal(handle.connected, false);
  } finally {
    await mock.close();
  }
});
