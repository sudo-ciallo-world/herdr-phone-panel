import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import webPush from 'web-push';
import { PushManager, validateSubscription, summaryPayload } from '../src/push.mjs';
import { requestClientIp, isAllowedClientIp } from '../src/server.mjs';
import { startTestPanel } from './helpers.mjs';

function subscription(endpoint = 'https://web.push.apple.com/test-device') {
  const peer = crypto.createECDH('prime256v1');
  peer.generateKeys();
  return { endpoint, keys: {
    p256dh: peer.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  } };
}

function fixture(t, options = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-push-test-'));
  const config = { stateDir, publicUrl: 'https://herdr.example.com', pushPollMs: 60000 };
  const sent = [];
  let now = 100000;
  let events = [];
  const sender = async (sub, payload, opts) => {
    // Exercise the actual library's encryption/VAPID construction without sending.
    const request = webPush.generateRequestDetails(sub, payload, opts);
    assert.equal(request.headers['Content-Encoding'], 'aes128gcm');
    assert.match(request.headers.Authorization, /^vapid /);
    sent.push(JSON.parse(payload));
    return { statusCode: 201 };
  };
  const manager = new PushManager(config, {
    now: () => now,
    sender,
    readFeed: async () => events,
    ...options,
  });
  t.after(async () => { await manager.close(); fs.rmSync(stateDir, { recursive: true, force: true }); });
  return {
    manager, config, sent,
    time(value) { now = value; },
    events(value) { events = value; },
  };
}

const batch = (at_epoch = 101) => ({
  id: `a${at_epoch}`, at_epoch, title: '完成了喵 塔菲', body: '任务 A、任务 B',
});

test('subscriptions accept valid Apple/FCM keys and reject arbitrary URLs and malformed keys', () => {
  assert.ok(validateSubscription(subscription()));
  assert.ok(validateSubscription(subscription('https://fcm.googleapis.com/fcm/send/test')));
  for (const url of [
    'http://web.push.apple.com/test', 'https://127.0.0.1:9870/test',
    'https://web.push.apple.com.evil.example/test', 'https://web.push.apple.com:8443/test',
    'https://user@example.com/test', 'https://example.com/test',
  ]) assert.equal(validateSubscription(subscription(url)), null);
  assert.equal(validateSubscription({ ...subscription(), keys: { p256dh: 'junk', auth: 'junk' } }), null);
});

test('the production sender executes the real web-push encryption and HTTP request', async t => {
  const requests = [];
  t.mock.method(https, 'request', (options, callback) => {
    const request = new EventEmitter();
    const bodies = [];
    request.write = value => bodies.push(value);
    request.end = () => queueMicrotask(() => {
      requests.push({ options, bytes: Buffer.concat(bodies).length });
      const response = new EventEmitter();
      response.statusCode = 201;
      response.headers = {};
      callback(response);
      response.emit('end');
    });
    return request;
  });
  const f = fixture(t, { sender: undefined });
  const { id } = f.manager.subscribe(subscription());
  await f.manager.test(id);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.hostname, 'web.push.apple.com');
  assert.equal(requests[0].options.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(requests[0].options.timeout, 8000);
  assert.ok(requests[0].bytes > 100);
  assert.equal(f.manager.status(id).device.lastSent.status, 'accepted');
});

test('new subscriptions skip historical alerts, send fixed reminder text, and deduplicate', async t => {
  const f = fixture(t);
  const { id } = f.manager.subscribe(subscription());
  f.events([batch(99), { ...batch(100.5), title: undefined }, batch()]);
  await f.manager.scan();
  await f.manager.scan();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].title, 'herdr需要你处理');
  assert.equal(f.sent[0].body, '');
  assert.equal(/项完成/.test(JSON.stringify(f.sent)), false);
  assert.equal(f.manager.status(id).device.lastSent.status, 'accepted');
  assert.equal(f.manager.status(id).device.receivedAt, null);
});

test('each desktop batch alerts separately and retrying a batch retains its notification identity', () => {
  assert.notEqual(summaryPayload(batch(101)).tag, summaryPayload(batch(102)).tag);
  assert.equal(summaryPayload(batch(101)).tag, summaryPayload(batch(101)).tag);
});

test('the separate Sunshine queue delivers its exact title once without touching the main feed', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-sunshine-test-'));
  const sunshineFeed = path.join(stateDir, 'sunshine', 'alerts.json');
  const reminderFeed = path.join(stateDir, 'main.json');
  const sent = [];
  const manager = new PushManager({ stateDir, reminderFeed, extraFeeds: [], sunshineFeed }, {
    now: () => 100000,
    sender: async (sub, payload) => { sent.push(JSON.parse(payload)); return { statusCode: 201 }; },
  });
  t.after(async () => { await manager.close(); fs.rmSync(stateDir, { recursive: true, force: true }); });
  manager.subscribe(subscription());
  const title = '虚拟屏 2556x1179 已就绪，可以连 Moonlight';
  fs.mkdirSync(path.dirname(sunshineFeed));
  fs.writeFileSync(sunshineFeed, JSON.stringify([{ id: 'sunshine-vdd-1', at_epoch: 101,
    title, push_title: title, push_body: '' }]));
  await manager.scan();
  await manager.scan();
  assert.deepEqual(sent.map(({ title, body }) => ({ title, body })), [{ title, body: '' }]);
  assert.equal(fs.existsSync(reminderFeed), false);
});

test('subscription state and VAPID keys survive restart without replaying a delivered batch', async t => {
  const f = fixture(t);
  f.manager.subscribe(subscription());
  f.events([batch()]);
  await f.manager.scan();
  await f.manager.close();
  const restarted = new PushManager(f.config, {
    now: () => 110000,
    sender: async () => { throw new Error('must not send again'); },
    readFeed: async () => [batch()],
  });
  t.after(() => restarted.close());
  assert.equal(restarted.keys.publicKey, f.manager.keys.publicKey);
  assert.equal(restarted.state.subscriptions.length, 1);
  await restarted.scan();
  assert.equal(restarted.state.subscriptions[0].failures, 0);
});

test('expired subscriptions are removed after HTTP 410', async t => {
  const f = fixture(t, { sender: async () => { throw { statusCode: 410 }; } });
  f.manager.subscribe(subscription());
  f.events([batch()]);
  await f.manager.scan();
  assert.equal(f.manager.state.subscriptions.length, 0);
});

test('temporary delivery failure preserves the event cursor and backs off before retrying', async t => {
  let calls = 0;
  const f = fixture(t, { sender: async () => {
    calls++;
    if (calls === 1) throw { statusCode: 503 };
  } });
  f.manager.subscribe(subscription());
  f.events([batch()]);
  await f.manager.scan();
  await f.manager.scan();
  assert.equal(calls, 1);
  assert.equal(f.manager.state.subscriptions[0].afterEpoch, 100);
  f.time(140000);
  await f.manager.scan();
  assert.equal(calls, 2);
  assert.equal(f.manager.state.subscriptions[0].afterEpoch, 101);
});

test('device receipt and opening require the matching delivery identifier', async t => {
  const f = fixture(t);
  const { id } = f.manager.subscribe(subscription());
  const sent = await f.manager.test(id);
  assert.throws(() => f.manager.receipt(id, 'wrong', 'received'), /unknown_delivery/);
  f.manager.receipt(id, sent.deliveryId, 'received');
  f.manager.receipt(id, sent.deliveryId, 'opened');
  assert.equal(f.manager.status(id).device.receivedAt, 100000);
  assert.equal(f.manager.status(id).device.openedAt, 100000);
  await assert.rejects(() => f.manager.test(id), /test_rate_limited/);
});

test('a receipt arriving before the push service response is retained', async t => {
  let manager;
  const f = fixture(t, { sender: async (_sub, payload) => {
    const data = JSON.parse(payload);
    manager.receipt(data.subscriptionId, data.deliveryId, 'received');
  } });
  manager = f.manager;
  const { id } = manager.subscribe(subscription());
  await manager.test(id);
  assert.equal(manager.status(id).device.receivedAt, 100000);
});

test('a delayed receipt for a prior summary survives a newer test notification and restart', async t => {
  const f = fixture(t);
  const { id } = f.manager.subscribe(subscription());
  f.events([batch()]);
  await f.manager.scan();
  const summary = f.manager.status(id).device.lastSent.deliveryId;
  const latest = await f.manager.test(id);
  f.time(120000);
  f.manager.receipt(id, summary, 'received');
  f.manager.receipt(id, summary, 'opened');
  const device = f.manager.status(id).device;
  assert.equal(device.lastSent.deliveryId, latest.deliveryId);
  assert.equal(device.receivedAt, null, 'old receipt must not claim newest notification was displayed');
  assert.equal(device.recentDeliveries.find(item => item.deliveryId === summary).receivedAt, 120000);
  const restarted = new PushManager(f.config);
  t.after(() => restarted.close());
  const history = restarted.status(id).device.recentDeliveries;
  assert.equal(history.length, 2);
  assert.equal(history.find(item => item.deliveryId === summary).openedAt, 120000);
});

test('existing last-delivery state migrates without losing its receipt and history stays bounded', async t => {
  const f = fixture(t);
  const { id } = f.manager.subscribe(subscription());
  const row = f.manager.state.subscriptions[0];
  row.lastSent = { deliveryId: 'legacy', at: 90000, kind: 'summary', status: 'accepted' };
  row.receivedAt = 91000;
  await f.manager.deliver(row, summaryPayload(batch()));
  assert.equal(f.manager.status(id).device.recentDeliveries[0].receivedAt, 91000);
  f.manager.receipt(id, 'legacy', 'opened');
  for (let index = 0; index < 22; index++) await f.manager.deliver(row, summaryPayload(batch(102 + index)));
  assert.equal(f.manager.status(id).device.recentDeliveries.length, 20);
  assert.throws(() => f.manager.receipt(id, 'legacy', 'received'), /unknown_delivery/);
});

test('push polling stays stopped when no devices are subscribed', async t => {
  const f = fixture(t, { readFeed: async () => { throw new Error('unexpected feed access'); } });
  f.manager.start();
  await f.manager.scan();
  assert.equal(f.manager.timer, null);
});

test('only trusted loopback reverse proxy requests use forwarded client IPs', () => {
  const proxyHosts = ['host.tailnet.ts.net:10443'];
  const request = (remoteAddress, host, forwarded) => ({
    socket: { remoteAddress }, headers: { host, 'x-forwarded-for': forwarded },
  });
  assert.equal(requestClientIp(request('127.0.0.1', proxyHosts[0], '100.64.0.1'), proxyHosts), '100.64.0.1');
  assert.equal(requestClientIp(request('100.64.0.1', proxyHosts[0], '100.64.0.1'), proxyHosts), '100.64.0.1');
  assert.equal(requestClientIp(request('127.0.0.1', proxyHosts[0], '100.64.0.1, 100.64.0.1'), proxyHosts), '100.64.0.1');
  assert.equal(requestClientIp(request('127.0.0.1', 'localhost:8787', '100.64.0.1'), proxyHosts), '127.0.0.1');
  assert.equal(isAllowedClientIp(requestClientIp(request('127.0.0.1', proxyHosts[0], undefined), proxyHosts), ['100.64.0.1']), false);
});

test('push endpoints require a session, JSON writes, validate subscriptions and expose no private keys', async t => {
  const panel = await startTestPanel({ label: 'push-api' });
  t.after(() => panel.stop());
  assert.equal((await panel.get('/api/push/status')).status, 401);
  const { cookie } = await panel.login();
  const response = await panel.get('/api/push/status', { headers: { cookie } });
  const state = await response.json();
  assert.equal(state.subscribed, false);
  assert.equal(JSON.stringify(state).includes(panel.panel.push.keys.privateKey), false);
  const post = (body, type = 'application/json') => panel.get('/api/push/subscribe', {
    method: 'POST', headers: { cookie, 'Content-Type': type }, body: JSON.stringify(body),
  });
  assert.equal((await post({}, 'text/plain')).status, 415);
  assert.equal((await post({ subscription: { endpoint: 'https://127.0.0.1/' } })).status, 400);
  const saved = await (await post({ subscription: subscription() })).json();
  assert.match(saved.id, /^[a-f0-9]{64}$/);
  const status = await (await panel.get(`/api/push/status?id=${saved.id}`, { headers: { cookie } })).json();
  assert.equal(status.subscribed, true);
  assert.equal(JSON.stringify(status).includes('web.push.apple.com'), false);
});

test('opportunity events use their own title and body; plain events keep the fixed wording', () => {
  const p = summaryPayload({ at_epoch: 200, title: 'x', push_title: '有币安 Alpha 拉新机会', push_body: '邀请 3 人得 15U' });
  assert.equal(p.title, '有币安 Alpha 拉新机会');
  assert.equal(p.body, '邀请 3 人得 15U');
  assert.equal(p.kind, 'opportunity');
  assert.equal(summaryPayload(batch(101)).title, 'herdr需要你处理');
});

test('extra opportunity feed is merged with the reminder feed and a broken extra feed is ignored', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-push-feeds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const main = path.join(dir, 'alerts.json');
  const extra = path.join(dir, 'push-feed.json');
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(main, JSON.stringify([batch(150)]));
  fs.writeFileSync(extra, JSON.stringify([{ at_epoch: 160, title: 'o', push_title: '有测试机会', push_body: 'b' }]));
  fs.writeFileSync(broken, '{not json');
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-push-test-'));
  const sent = [];
  const manager = new PushManager({ stateDir, pushPollMs: 60000, reminderFeed: main, extraFeeds: [extra, broken, path.join(dir, 'missing.json')] }, {
    now: () => 100000, sender: async (_s, payload) => { sent.push(JSON.parse(payload)); return { statusCode: 201 }; },
  });
  t.after(async () => { await manager.close(); fs.rmSync(stateDir, { recursive: true, force: true }); });
  manager.subscribe(subscription());
  await manager.scan();
  assert.deepEqual(sent.map(item => item.title), ['herdr需要你处理', '有测试机会']);
});
