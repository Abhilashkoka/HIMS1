/// <reference lib="WebWorker" />
// Built by vite-plugin-pwa (injectManifest) and emitted as
// `dist/public/sw.js`. The build replaces `self.__WB_MANIFEST` with the
// hashed app-shell manifest so Workbox precaches it on install and
// evicts stale entries on activate.
import {
  precacheAndRoute,
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
} from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

const MASTER_CACHE = "hims-master-data-v1";

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// SPA navigation fallback: serve cached index.html for any in-app
// route (e.g. /physio/portal/hep/:token) so deep links work offline.
// API and SW assets are excluded so they keep hitting their own
// handlers / network.
registerRoute(
  new NavigationRoute(createHandlerBoundToURL("/index.html"), {
    denylist: [/^\/api\//, /^\/sw\.js$/, /^\/manifest\.json$/],
  }),
);

self.addEventListener("install", () => {
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    url.pathname.startsWith("/api/inventory/items") ||
    url.pathname.startsWith("/api/inventory/vendors") ||
    url.pathname.startsWith("/api/inventory/departments") ||
    url.pathname.startsWith("/api/inventory/branches") ||
    url.pathname.startsWith("/api/tpa/master") ||
    url.pathname.startsWith("/api/ar/dashboard") ||
    url.pathname.startsWith("/api/ar/aging")
  ) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const clone = response.clone();
          void caches
            .open(MASTER_CACHE)
            .then((cache) => cache.put(event.request, clone));
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(event.request);
          if (cached) return cached;
          return new Response("", { status: 504 });
        }),
    );
    return;
  }
});

self.addEventListener("message", (event) => {
  const data = event.data as { type?: string } | undefined;
  if (data && data.type === "SYNC_OFFLINE_QUEUE") {
    void syncOfflineQueue();
  }
});

self.addEventListener("sync", ((event: Event & { tag?: string; waitUntil: (p: Promise<unknown>) => void }) => {
  if (event.tag === "sync-offline-queue") {
    event.waitUntil(syncOfflineQueue());
  }
}) as EventListener);

self.addEventListener("push", (event) => {
  let data: { title: string; body: string; tag: string; type?: string } = {
    title: "HIMS Alert",
    body: "New notification",
    tag: "hims-alert",
  };
  if (event.data) {
    try {
      data = { ...data, ...(event.data.json() as typeof data) };
    } catch {
      /* ignore malformed push payloads */
    }
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      icon: "/favicon.svg",
      badge: "/favicon.svg",
      data,
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = (event.notification.data ?? {}) as { type?: string };
  let targetUrl = "/mobile";
  if (data.type === "query_alert") targetUrl = "/mobile#query-alerts";
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        const existing = clients.find((c) => c.url.includes("/mobile"));
        if (existing) {
          void existing.focus();
          return;
        }
        return self.clients.openWindow(targetUrl).then(() => undefined);
      }),
  );
});

async function syncOfflineQueue(): Promise<void> {
  const clients = await self.clients.matchAll();
  clients.forEach((client) => {
    client.postMessage({ type: "SYNC_STARTED" });
  });
  clients.forEach((client) => {
    client.postMessage({ type: "SYNC_COMPLETE" });
  });
}
