/* No page or API caching: terminal content and login sessions stay on the server. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

async function receipt(data, kind) {
  if (!data?.deliveryId || !data?.subscriptionId) return;
  await fetch('/api/push/receipt', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: data.subscriptionId, deliveryId: data.deliveryId, kind }),
  }).catch(() => {});
}

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { /* Still display a visible notification. */ }
  event.waitUntil((async () => {
    await self.registration.showNotification(data.title || 'Herdr', {
      body: data.body ?? '有任务等待处理',
      icon: '/icon-192.png', badge: '/icon-192.png',
      tag: data.tag || 'herdr-summary', data,
      silent: false,
    });
    await receipt(data, 'received');
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const data = event.notification.data ?? {};
    await receipt(data, 'opened');
    const url = new URL('/', self.location.origin).href;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => new URL(client.url).origin === self.location.origin);
    if (existing) await existing.focus();
    else await self.clients.openWindow(url);
  })());
});
