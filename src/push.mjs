import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import webPush from 'web-push';

const MAX_SUBSCRIPTIONS = 16;
const MAX_DELIVERIES = 20;
const PUSH_HOSTS = ['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com'];

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new Error(`push state unreadable: ${path.basename(file)}`);
  }
}

function saveJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

export function validateSubscription(value) {
  let endpoint;
  try { endpoint = new URL(value?.endpoint); } catch { return null; }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash
      || (endpoint.port && endpoint.port !== '443')
      || !PUSH_HOSTS.some(host => endpoint.hostname === host
        || (host === 'web.push.apple.com' && endpoint.hostname.endsWith('.push.apple.com')))) return null;
  const p256dh = value?.keys?.p256dh;
  const auth = value?.keys?.auth;
  if (typeof p256dh !== 'string' || typeof auth !== 'string'
      || !/^[A-Za-z0-9_-]+={0,2}$/.test(p256dh) || !/^[A-Za-z0-9_-]+={0,2}$/.test(auth)
      || Buffer.from(p256dh, 'base64url').length !== 65
      || Buffer.from(p256dh, 'base64url')[0] !== 4
      || Buffer.from(auth, 'base64url').length !== 16) return null;
  try { crypto.ECDH.convertKey(Buffer.from(p256dh, 'base64url'), 'prime256v1'); }
  catch { return null; }
  return { endpoint: endpoint.href, expirationTime: null, keys: { p256dh, auth } };
}

// 提醒时机来自独立提醒服务 herdr-reminder；手机上只显示固定文字，不显示台词或计数。
export function summaryPayload(event) {
  // Opportunity events from the crypto monitor carry their own wording ("有xxx机会").
  if (typeof event.push_title === 'string' && event.push_title.trim()) {
    return {
      title: event.push_title.trim().slice(0, 80),
      body: typeof event.push_body === 'string' ? event.push_body.slice(0, 200) : '',
      tag: `opportunity-${Math.round(event.at_epoch * 1000)}`,
      url: '/',
      kind: 'opportunity',
    };
  }
  return {
    title: 'herdr需要你处理',
    body: '',
    // A new desktop alert is a new phone alert; retrying the same alert keeps its identity.
    tag: `herdr-summary-${Math.round(event.at_epoch * 1000)}`,
    url: '/',
    kind: 'summary',
  };
}

export const DEFAULT_REMINDER_FEED = 'X:/projects/research-build/herdr-reminder/runtime/alerts.json';
export const DEFAULT_EXTRA_FEEDS = ['X:/projects/research-build/crypto-meta-history/monitor/state/push-feed.json'];
const SUNSHINE_FEED = 'X:/projects/research-build/herdr-reminder/runtime/sunshine/alerts.json';

function readFeedFile(file) {
  return async () => {
    try { return JSON.parse(await fs.promises.readFile(file, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  };
}

// Main feed errors still surface; an unreadable extra feed is skipped so it cannot block herdr alerts.
function readFeeds(main, extras) {
  const readers = extras.map(readFeedFile);
  return async () => {
    const feed = await main();
    if (!Array.isArray(feed)) return feed;
    const merged = [...feed];
    for (const read of readers) {
      try {
        const extra = await read();
        if (Array.isArray(extra)) merged.push(...extra);
      } catch { /* ignore broken extra feed */ }
    }
    return merged;
  };
}

export class PushManager {
  constructor(config, {
    logger, sender = (...args) => webPush.sendNotification(...args), readFeed, now = Date.now,
  } = {}) {
    this.logger = logger;
    this.sender = sender;
    this.readFeed = readFeed ?? readFeeds(readFeedFile(config.reminderFeed || DEFAULT_REMINDER_FEED),
      [...new Set([...(config.extraFeeds ?? DEFAULT_EXTRA_FEEDS), config.sunshineFeed ?? SUNSHINE_FEED])]);
    this.now = now;
    this.subject = config.publicUrl || 'mailto:herdr@localhost';
    this.intervalMs = config.pushPollMs ?? 5000;
    this.stateFile = path.join(config.stateDir, 'push-subscriptions.json');
    const keyFile = path.join(config.stateDir, 'push-vapid.json');
    this.keys = loadJson(keyFile, null);
    if (!this.keys) {
      this.keys = webPush.generateVAPIDKeys();
      saveJson(keyFile, this.keys);
    }
    this.state = loadJson(this.stateFile, { version: 1, subscriptions: [] });
    if (this.state.version !== 1 || !Array.isArray(this.state.subscriptions)) throw new Error('invalid push state');
    this.timer = null;
    this.inflight = null;
    this.closed = false;
    this.lastScanAt = null;
    this.lastError = null;
  }

  save() { saveJson(this.stateFile, this.state); }

  status(id) {
    const row = this.state.subscriptions.find(item => item.id === id);
    return {
      enabled: true,
      publicKey: this.keys.publicKey,
      subscribed: Boolean(row),
      subscriptionCount: this.state.subscriptions.length,
      lastScanAt: this.lastScanAt,
      lastError: this.lastError,
      device: row ? {
        id: row.id, lastSent: row.lastSent ?? null,
        receivedAt: row.receivedAt ?? null, openedAt: row.openedAt ?? null,
        error: row.error ?? null,
        recentDeliveries: this.deliveries(row),
      } : null,
    };
  }

  subscribe(value) {
    const subscription = validateSubscription(value);
    if (!subscription) throw Object.assign(new Error('invalid_subscription'), { status: 400 });
    const id = crypto.createHash('sha256').update(subscription.endpoint).digest('hex');
    let row = this.state.subscriptions.find(item => item.id === id);
    if (row) {
      row.subscription = subscription;
    } else {
      if (this.state.subscriptions.length >= MAX_SUBSCRIPTIONS) {
        throw Object.assign(new Error('too_many_subscriptions'), { status: 409 });
      }
      row = { id, subscription, afterEpoch: this.now() / 1000, failures: 0, nextAttemptAt: 0 };
      this.state.subscriptions.push(row);
    }
    this.save();
    this.start();
    return { ok: true, id };
  }

  unsubscribe(id) {
    this.state.subscriptions = this.state.subscriptions.filter(item => item.id !== id);
    this.save();
    if (!this.state.subscriptions.length) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    return { ok: true };
  }

  deliveries(row) {
    const deliveries = Array.isArray(row.deliveries) ? row.deliveries : [];
    if (row.lastSent && !deliveries.some(item => item.deliveryId === row.lastSent.deliveryId)) {
      return [...deliveries, { ...row.lastSent, receivedAt: row.receivedAt ?? null, openedAt: row.openedAt ?? null }].slice(-MAX_DELIVERIES);
    }
    return deliveries;
  }

  receipt(id, deliveryId, kind) {
    const row = this.state.subscriptions.find(item => item.id === id);
    const delivery = row && this.deliveries(row).find(item => item.deliveryId === deliveryId);
    if (!delivery || !['received', 'opened'].includes(kind)) {
      throw Object.assign(new Error('unknown_delivery'), { status: 404 });
    }
    row.deliveries = this.deliveries(row);
    const field = kind === 'received' ? 'receivedAt' : 'openedAt';
    const at = delivery[field] ?? this.now();
    row.deliveries.find(item => item.deliveryId === deliveryId)[field] = at;
    if (row.lastSent?.deliveryId === deliveryId) row[field] = at;
    this.logger?.info('web push receipt', { kind, deliveryId });
    this.save();
    return { ok: true };
  }

  async deliver(row, payload) {
    const deliveryId = crypto.randomUUID();
    row.deliveries = this.deliveries(row);
    const delivery = { deliveryId, at: this.now(), kind: payload.kind, status: 'sending' };
    row.lastSent = delivery;
    row.deliveries.push(delivery);
    row.deliveries = row.deliveries.slice(-MAX_DELIVERIES);
    row.receivedAt = null;
    row.openedAt = null;
    this.save();
    try {
      await this.sender(row.subscription, JSON.stringify({
        ...payload, deliveryId, subscriptionId: row.id,
      }), {
        vapidDetails: { subject: this.subject, ...this.keys },
        TTL: 1800, urgency: 'high', timeout: 8000,
      });
      delivery.status = 'accepted';
      row.error = null;
      row.failures = 0;
      row.nextAttemptAt = 0;
      this.save();
      this.logger?.info('web push accepted', { deliveryId, kind: payload.kind });
      return true;
    } catch (error) {
      // web-push errors may contain the endpoint and subscription keys.
      const status = Number(error.statusCode) || 0;
      if (status === 404 || status === 410) this.unsubscribe(row.id);
      else {
        delivery.status = 'failed';
        row.failures += 1;
        row.error = status ? `push_http_${status}` : 'push_unavailable';
        row.nextAttemptAt = this.now() + Math.min(300000, 10000 * 2 ** Math.min(row.failures, 5));
        this.save();
      }
      this.logger?.warn('web push failed', { status });
      return false;
    }
  }

  async test(id) {
    const row = this.state.subscriptions.find(item => item.id === id);
    if (!row) throw Object.assign(new Error('subscription_not_found'), { status: 404 });
    if (row.testAfter > this.now()) throw Object.assign(new Error('test_rate_limited'), { status: 429 });
    row.testAfter = this.now() + 30000;
    const ok = await this.deliver(row, {
      title: 'Herdr 测试通知', body: '手机推送已接通', tag: `herdr-test-${this.now()}`, url: '/', kind: 'test',
    });
    if (!ok) throw Object.assign(new Error('push_delivery_failed'), { status: 502 });
    return { ok: true, accepted: true, deliveryId: row.lastSent.deliveryId };
  }

  start() {
    if (this.closed || this.timer || this.inflight || !this.state.subscriptions.length) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.inflight = this.scan().catch(() => {
        this.lastError = 'notification_feed_unavailable';
      }).finally(() => {
        this.inflight = null;
        this.start();
      });
    }, this.intervalMs);
    this.timer.unref?.();
  }

  async scan() {
    if (this.closed || !this.state.subscriptions.length) return;
    const feed = await this.readFeed();
    if (!Array.isArray(feed)) throw new Error('invalid_notification_feed');
    const events = feed.filter(event => Number.isFinite(event?.at_epoch) && typeof event.title === 'string')
      .sort((a, b) => a.at_epoch - b.at_epoch);
    this.lastScanAt = this.now();
    this.lastError = null;
    const rows = [...this.state.subscriptions];
    for (let index = 0; index < rows.length && !this.closed; index += 2) {
      await Promise.all(rows.slice(index, index + 2).map(async row => {
        if (row.nextAttemptAt > this.now()) return;
        for (const event of events) {
          if (this.closed || !this.state.subscriptions.includes(row)) break;
          if (event.at_epoch <= row.afterEpoch) continue;
          if (!await this.deliver(row, summaryPayload(event))) break;
          row.afterEpoch = event.at_epoch;
          this.save();
        }
      }));
    }
  }

  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    await this.inflight;
  }
}

export async function handlePush(req, res, url, push) {
  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === '/api/push/status' && req.method === 'GET') {
    return json(200, push.status(url.searchParams.get('id')));
  }
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!String(req.headers['content-type']).toLowerCase().startsWith('application/json')) {
    return json(415, { error: 'json_content_type_required' });
  }
  let body;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 16384) return json(413, { error: 'body_too_large' });
      chunks.push(chunk);
    }
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object') throw new Error('invalid_body');
  } catch { return json(400, { error: 'bad_request' }); }
  try {
    if (url.pathname === '/api/push/subscribe') return json(200, push.subscribe(body.subscription));
    if (url.pathname === '/api/push/unsubscribe') return json(200, push.unsubscribe(body.id));
    if (url.pathname === '/api/push/test') return json(200, await push.test(body.id));
    if (url.pathname === '/api/push/receipt') return json(200, push.receipt(body.id, body.deliveryId, body.kind));
    return json(404, { error: 'not_found' });
  } catch (error) {
    return json(error.status ?? 500, { error: error.status ? error.message : 'push_unavailable' });
  }
}
