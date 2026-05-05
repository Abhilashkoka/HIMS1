/**
 * Task #1209 — browser-side opt-in for therapist push notifications.
 *
 * Wraps the Notification API + service-worker PushManager:
 *   - `getPushStatus()` reads the browser permission state and asks
 *     the server whether *this* endpoint is already registered.
 *   - `enablePush()` is the full opt-in flow: ask permission, fetch
 *     the VAPID public key, subscribe through the SW, POST the
 *     subscription to the server.
 *   - `disablePush()` unsubscribes locally and tells the server.
 *
 * All functions resolve to a `PhysioPushStatus` so the dashboard
 * card can render a single state string.
 */
import { authFetch } from "./authFetch";

export type PhysioPushPermission = "granted" | "denied" | "default";

export interface PhysioPushStatus {
  /** False when the browser has no PushManager / Notification APIs. */
  supported: boolean;
  /** False when the server is missing VAPID keys. */
  serverConfigured: boolean;
  /** Browser-level permission (Notification.permission). */
  permission: PhysioPushPermission;
  /** True when this device's endpoint is registered on the server. */
  subscribed: boolean;
  /** Last error to surface in the UI; null when everything is healthy. */
  error: string | null;
}

const VAPID_KEY_URL = "/api/physio/push-subscriptions/vapid-public-key";
const SUBS_URL = "/api/physio/push-subscriptions";

function isSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    typeof Notification !== "undefined"
  );
}

function urlBase64ToBuffer(base64String: string): ArrayBuffer {
  // Web Push VAPID keys are base64url. PushManager.subscribe wants a
  // BufferSource; we return a raw ArrayBuffer so the lib.dom typing
  // (which is picky about SharedArrayBuffer-tainted Uint8Array views)
  // is happy across both Chromium and Firefox typings.
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const buf = new ArrayBuffer(raw.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) view[i] = raw.charCodeAt(i);
  return buf;
}

async function fetchVapidPublicKey(): Promise<string | null> {
  const res = await authFetch(VAPID_KEY_URL);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = (await res.json()) as { publicKey?: string };
  return json.publicKey ?? null;
}

async function getActiveSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

async function isEndpointRegistered(endpoint: string): Promise<boolean> {
  const res = await authFetch(SUBS_URL);
  if (!res.ok) return false;
  const json = (await res.json()) as {
    subscriptions?: Array<{ endpoint: string }>;
  };
  return (json.subscriptions ?? []).some((s) => s.endpoint === endpoint);
}

export async function getPushStatus(): Promise<PhysioPushStatus> {
  if (!isSupported()) {
    return {
      supported: false,
      serverConfigured: false,
      permission: "denied",
      subscribed: false,
      error: null,
    };
  }
  let serverConfigured = false;
  let error: string | null = null;
  try {
    const key = await fetchVapidPublicKey();
    serverConfigured = key != null;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const permission = Notification.permission as PhysioPushPermission;
  let subscribed = false;
  try {
    const sub = await getActiveSubscription();
    if (sub) {
      subscribed = await isEndpointRegistered(sub.endpoint);
    }
  } catch (e) {
    error = error ?? (e instanceof Error ? e.message : String(e));
  }
  return { supported: true, serverConfigured, permission, subscribed, error };
}

export async function enablePush(): Promise<PhysioPushStatus> {
  if (!isSupported()) {
    return {
      supported: false,
      serverConfigured: false,
      permission: "denied",
      subscribed: false,
      error: "This browser does not support push notifications.",
    };
  }
  // Step 1 — server config check, so we don't ask for permission
  // only to fail when the VAPID key is missing.
  let publicKey: string | null;
  try {
    publicKey = await fetchVapidPublicKey();
  } catch (e) {
    return {
      supported: true,
      serverConfigured: false,
      permission: Notification.permission as PhysioPushPermission,
      subscribed: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  if (!publicKey) {
    return {
      supported: true,
      serverConfigured: false,
      permission: Notification.permission as PhysioPushPermission,
      subscribed: false,
      error:
        "Push notifications are not configured on this server yet. Ask your admin to enable them.",
    };
  }
  // Step 2 — request browser permission. `requestPermission` is a
  // synchronous user-gesture call in modern browsers; we still await
  // for the older Promise-based shape.
  let permission: PhysioPushPermission;
  try {
    permission = (await Notification.requestPermission()) as PhysioPushPermission;
  } catch (e) {
    return {
      supported: true,
      serverConfigured: true,
      permission: "denied",
      subscribed: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  if (permission !== "granted") {
    return {
      supported: true,
      serverConfigured: true,
      permission,
      subscribed: false,
      error:
        permission === "denied"
          ? "You blocked notifications in your browser. Re-enable them in site settings to receive late-arrival alerts."
          : null,
    };
  }
  // Step 3 — subscribe through the SW.
  let sub: PushSubscription;
  try {
    const reg = await navigator.serviceWorker.ready;
    const existing = await reg.pushManager.getSubscription();
    if (existing) {
      sub = existing;
    } else {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToBuffer(publicKey),
      });
    }
  } catch (e) {
    return {
      supported: true,
      serverConfigured: true,
      permission,
      subscribed: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  // Step 4 — register the subscription with the server. The endpoint
  // is the unique key, so re-running this is idempotent.
  const sj = sub.toJSON() as {
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
  };
  try {
    const res = await authFetch(SUBS_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        endpoint: sj.endpoint,
        keys: sj.keys,
        kind: "web",
        userAgent:
          typeof navigator !== "undefined" ? navigator.userAgent : undefined,
      }),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${t.slice(0, 200)}`);
    }
  } catch (e) {
    return {
      supported: true,
      serverConfigured: true,
      permission,
      subscribed: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  return {
    supported: true,
    serverConfigured: true,
    permission,
    subscribed: true,
    error: null,
  };
}

export async function disablePush(): Promise<PhysioPushStatus> {
  if (!isSupported()) {
    return {
      supported: false,
      serverConfigured: false,
      permission: "denied",
      subscribed: false,
      error: null,
    };
  }
  let endpoint: string | null = null;
  try {
    const sub = await getActiveSubscription();
    if (sub) {
      endpoint = sub.endpoint;
      await sub.unsubscribe().catch(() => false);
    }
  } catch {
    /* fall through — we still try to drop the server row */
  }
  if (endpoint) {
    try {
      await authFetch(SUBS_URL, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint }),
      });
    } catch {
      /* best-effort */
    }
  }
  return {
    supported: true,
    serverConfigured: true,
    permission: Notification.permission as PhysioPushPermission,
    subscribed: false,
    error: null,
  };
}
