/**
 * Push provider seam for the physio notifications dispatcher
 * (Task #1209).
 *
 * Mirrors the SMS / WhatsApp seams in `vc/sms-provider.ts` /
 * `vc/notifications-dispatcher.ts`: a tiny pluggable interface so
 * tests inject a mock, and a default Web Push implementation that
 * uses the `web-push` npm library when VAPID keys are configured.
 *
 * Subscriptions are stored in `physio_push_subscriptions` (one row
 * per browser install). The dispatcher fans a single
 * `physio_notifications_log` push row out to every subscription
 * belonging to the addressed therapist.
 *
 * On send failures the provider returns one of:
 *   - { ok: true } — push service accepted the message
 *   - { ok: false, gone: true } — endpoint is dead (HTTP 404/410);
 *     the caller MUST prune the row from the table
 *   - { ok: false, error } — transient failure; log + continue
 *
 * VAPID env vars (PHYSIO_PUSH_*):
 *   - PHYSIO_PUSH_VAPID_PUBLIC_KEY
 *   - PHYSIO_PUSH_VAPID_PRIVATE_KEY
 *   - PHYSIO_PUSH_VAPID_SUBJECT  (mailto: or https: URL)
 */

export interface PhysioPushSubscription {
  endpoint: string;
  /**
   * Transport flavour. `web` is fully wired today and goes through the
   * Web Push provider below. `expo` is RESERVED for a future mobile
   * rollout — the API accepts and stores `kind='expo'` rows so a
   * future client can register tokens, but the default provider does
   * NOT yet deliver to Expo endpoints (the seam returns
   * `unsupported subscription kind: expo`). Tests inject a mock
   * provider via `setPhysioPushProvider` if they need to exercise
   * Expo delivery in advance.
   */
  kind: "web" | "expo";
  p256dhKey: string | null;
  authKey: string | null;
}

export interface PhysioPushPayload {
  title: string;
  body: string;
  /** Deep-link the SW navigates to on notificationclick. */
  url: string;
  /** Stable tag so successive late-arrival pings collapse on screen. */
  tag?: string;
  /** Free-form metadata forwarded to the SW (e.g. notificationType). */
  data?: Record<string, unknown>;
}

export interface PhysioPushSendResult {
  ok: boolean;
  /** True when the endpoint is permanently dead (HTTP 404 / 410). */
  gone?: boolean;
  error?: string;
}

export interface PhysioPushProvider {
  send(
    sub: PhysioPushSubscription,
    payload: PhysioPushPayload,
  ): Promise<PhysioPushSendResult>;
}

/* ------------------------------------------------------------------ */
/* VAPID config                                                       */
/* ------------------------------------------------------------------ */

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export function getVapidConfig(): VapidConfig | null {
  const publicKey = process.env["PHYSIO_PUSH_VAPID_PUBLIC_KEY"];
  const privateKey = process.env["PHYSIO_PUSH_VAPID_PRIVATE_KEY"];
  const subject =
    process.env["PHYSIO_PUSH_VAPID_SUBJECT"] || "mailto:noreply@hims.local";
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject };
}

/* ------------------------------------------------------------------ */
/* Default Web Push provider — uses the `web-push` npm library when   */
/* available. Dynamic import keeps the dependency optional for tests. */
/* ------------------------------------------------------------------ */

let webPushModulePromise: Promise<unknown> | null = null;
async function loadWebPush(): Promise<{
  setVapidDetails: (sub: string, pub: string, priv: string) => void;
  sendNotification: (
    sub: {
      endpoint: string;
      keys: { p256dh: string; auth: string };
    },
    payload: string,
  ) => Promise<unknown>;
} | null> {
  if (!webPushModulePromise) {
    webPushModulePromise = import("web-push").catch(() => null);
  }
  const mod = (await webPushModulePromise) as
    | (typeof import("web-push") & { default?: typeof import("web-push") })
    | null;
  if (!mod) return null;
  // The `web-push` package exposes its API as the module default in
  // ESM but as named exports in CJS — handle both.
  const root = (mod.default ?? mod) as unknown as {
    setVapidDetails: (sub: string, pub: string, priv: string) => void;
    sendNotification: (
      sub: { endpoint: string; keys: { p256dh: string; auth: string } },
      payload: string,
    ) => Promise<unknown>;
  };
  return root;
}

const webPushProvider: PhysioPushProvider = {
  async send(sub, payload) {
    if (sub.kind !== "web") {
      return {
        ok: false,
        error: `unsupported subscription kind: ${sub.kind}`,
      };
    }
    if (!sub.p256dhKey || !sub.authKey) {
      return {
        ok: false,
        gone: true,
        error: "subscription missing p256dh/auth keys",
      };
    }
    const cfg = getVapidConfig();
    if (!cfg) {
      return {
        ok: false,
        error:
          "push transport not configured (set PHYSIO_PUSH_VAPID_PUBLIC_KEY + PHYSIO_PUSH_VAPID_PRIVATE_KEY)",
      };
    }
    const wp = await loadWebPush();
    if (!wp) {
      return {
        ok: false,
        error: "web-push library is not installed",
      };
    }
    try {
      wp.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
      await wp.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dhKey, auth: sub.authKey },
        },
        JSON.stringify(payload),
      );
      return { ok: true };
    } catch (e) {
      const err = e as { statusCode?: number; message?: string };
      const status = typeof err.statusCode === "number" ? err.statusCode : null;
      // RFC 8030 §7.3: 404 = subscription not found, 410 = gone. Both
      // mean we should drop the endpoint from our table.
      if (status === 404 || status === 410) {
        return { ok: false, gone: true, error: `web-push HTTP ${status}` };
      }
      return {
        ok: false,
        error: err.message ?? "web-push send failed",
      };
    }
  },
};

let activeProvider: PhysioPushProvider = webPushProvider;

export function setPhysioPushProvider(p: PhysioPushProvider): void {
  activeProvider = p;
}

export function resetPhysioPushProvider(): void {
  activeProvider = webPushProvider;
}

export function getPhysioPushProvider(): PhysioPushProvider {
  return activeProvider;
}
