const CACHE_NAME = 'hims-pwa-v1';
const MASTER_CACHE = 'hims-master-data-v1';
const OFFLINE_QUEUE_KEY = 'hims-offline-queue';

const STATIC_ASSETS = [
  '/',
  '/favicon.svg',
  '/manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== MASTER_CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/inventory/items') ||
      url.pathname.startsWith('/api/inventory/vendors') ||
      url.pathname.startsWith('/api/inventory/departments') ||
      url.pathname.startsWith('/api/inventory/branches') ||
      url.pathname.startsWith('/api/tpa/master') ||
      url.pathname.startsWith('/api/ar/dashboard') ||
      url.pathname.startsWith('/api/ar/aging')) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const clone = response.clone();
          caches.open(MASTER_CACHE).then((cache) => cache.put(event.request, clone));
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }
  if (event.request.method === 'GET') {
    event.respondWith(
      fetch(event.request).catch(() => caches.match(event.request))
    );
  }
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SYNC_OFFLINE_QUEUE') {
    syncOfflineQueue();
  }
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-offline-queue') {
    event.waitUntil(syncOfflineQueue());
  }
});

self.addEventListener('push', (event) => {
  let data = { title: 'HIMS Alert', body: 'New notification', tag: 'hims-alert' };
  if (event.data) {
    try { data = { ...data, ...event.data.json() }; } catch {}
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      icon: '/favicon.svg',
      badge: '/favicon.svg',
      data: data,
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  let targetUrl = '/mobile';
  if (data.type === 'query_alert') targetUrl = '/mobile#query-alerts';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const existing = clients.find((c) => c.url.includes('/mobile'));
      if (existing) { existing.focus(); return; }
      return self.clients.openWindow(targetUrl);
    })
  );
});

async function syncOfflineQueue() {
  const clients = await self.clients.matchAll();
  clients.forEach((client) => {
    client.postMessage({ type: 'SYNC_STARTED' });
  });
  clients.forEach((client) => {
    client.postMessage({ type: 'SYNC_COMPLETE' });
  });
}
