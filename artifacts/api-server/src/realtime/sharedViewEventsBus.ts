/**
 * Cross-process bus for shared-view edit/delete events (Task #459).
 *
 * Background: `recordSharedViewEvent` in
 * `services/public-api/saved-views.ts` writes a row to
 * `webhook_shared_view_events` AND fans the change out on the local
 * in-process `SHARED_VIEW_EVENTS_CHANNEL` so the SSE stream forwards a
 * toast within seconds of an admin clicking Save (instead of waiting
 * for the next 60s REST poll). When the API is scaled to two or more
 * replicas, the in-process emitter only reaches admins whose SSE
 * stream happens to land on the SAME replica that received the
 * write. Admins on other replicas wait the full 60s.
 *
 * This module mirrors the presence bus (Task #405,
 * `realtime/presenceBus.ts`) for the edit/delete channel: the
 * publishing replica fires the event onto its own emitter as before
 * AND publishes a Redis pub/sub envelope; every other replica's
 * subscriber re-emits the payload onto its own local emitter so the
 * existing SSE forwarder there picks it up unchanged. Self-publishes
 * are filtered by `instanceId` so the originating replica never
 * round-trips its own event back through the local emitter and
 * double-fires the toast.
 *
 * When `REDIS_URL` is unset (single-process dev / tests), this module
 * is a deliberate no-op: `publishSharedViewEvent` does nothing, no
 * subscriber is opened, and the existing in-process fast path is
 * preserved verbatim — single-process unit tests in
 * `webhook-shared-view-events-realtime.test.ts` keep passing
 * unchanged.
 */

import IORedis, { type Redis } from "ioredis";
import { randomUUID } from "node:crypto";

// The wire payload mirrors the object passed to
// `emitter.emitChange(SHARED_VIEW_EVENTS_CHANNEL, ...)` in
// `recordSharedViewEvent`. Kept as a permissive record because the
// SSE forwarder already treats the payload as opaque JSON and the
// fields evolve over time (snapshot, targetUserId, hideReason, …);
// a strict shape here would force every new field to land in two
// places. Receivers run light shape checks below before re-emitting.
export type SharedViewEventPayload = Record<string, unknown>;

interface BusEnvelope {
  // Process-unique identifier so each replica can ignore its own
  // publishes (it has already emitted locally before publishing —
  // re-emitting via the bus would double-fire the toast).
  instanceId: string;
  payload: SharedViewEventPayload;
}

// Distinct Redis pub/sub channel from presence so an operator
// running `redis-cli MONITOR` can tell event traffic from presence
// traffic at a glance, and so a presence subscriber can never
// accidentally apply an edit/delete event (and vice versa).
const CHANNEL = "hims:shared_view_events";

const INSTANCE_ID = randomUUID();

let publisher: Redis | null = null;
let subscriber: Redis | null = null;
let initialized = false;
let applyHandler:
  | ((payload: SharedViewEventPayload) => void | Promise<void>)
  | null = null;

export function getSharedViewEventsBusInstanceId(): string {
  return INSTANCE_ID;
}

/** True when REDIS_URL was set at boot and pub/sub is live. */
export function isSharedViewEventsBusEnabled(): boolean {
  return publisher !== null && subscriber !== null;
}

/**
 * Wire up the cross-replica bus. Idempotent — safe to call from the
 * shared-view bootstrap. The `applyEvent` callback is invoked for
 * every event received from OTHER replicas; the calling replica's
 * own publishes are filtered out by `instanceId` so they never
 * round-trip.
 *
 * Without REDIS_URL, this logs the disabled state once and returns
 * without opening any sockets — preserving the in-process fast path.
 */
export function initSharedViewEventsBus(
  applyEvent: (payload: SharedViewEventPayload) => void | Promise<void>,
): void {
  if (initialized) return;
  initialized = true;
  applyHandler = applyEvent;
  const url = process.env.REDIS_URL;
  if (!url) {
    console.log(
      "[SharedViewEventsBus] disabled (set REDIS_URL to propagate shared-view edit/delete events across replicas)",
    );
    return;
  }
  try {
    publisher = new IORedis(url, {
      maxRetriesPerRequest: 3,
      enableAutoPipelining: true,
    });
    subscriber = new IORedis(url, {
      maxRetriesPerRequest: null,
      enableAutoPipelining: false,
    });
    publisher.on("error", (err) =>
      console.error("[SharedViewEventsBus] publisher error:", err.message),
    );
    subscriber.on("error", (err) =>
      console.error("[SharedViewEventsBus] subscriber error:", err.message),
    );
    subscriber.subscribe(CHANNEL).catch((err) =>
      console.error(
        "[SharedViewEventsBus] subscribe failed:",
        (err as Error).message,
      ),
    );
    subscriber.on("message", (channel, message) => {
      if (channel !== CHANNEL) return;
      let env: BusEnvelope | null = null;
      try {
        const parsed = JSON.parse(message) as unknown;
        if (parsed && typeof parsed === "object") {
          env = parsed as BusEnvelope;
        }
      } catch {
        // Drop malformed frames silently — a misbehaving publisher
        // shouldn't be able to crash this replica's pub/sub loop.
        return;
      }
      if (!env || typeof env.instanceId !== "string") return;
      // Self-publish: already emitted locally before publishing.
      if (env.instanceId === INSTANCE_ID) return;
      const payload = env.payload;
      if (!isValidPayload(payload)) return;
      const handler = applyHandler;
      if (!handler) return;
      Promise.resolve(handler(payload)).catch((err) =>
        console.error(
          "[SharedViewEventsBus] handler error:",
          (err as Error).message ?? String(err),
        ),
      );
    });
    console.log(
      `[SharedViewEventsBus] enabled (instance=${INSTANCE_ID.slice(0, 8)})`,
    );
  } catch (err) {
    console.error(
      "[SharedViewEventsBus] init failed (degrading to single-process mode):",
      (err as Error).message,
    );
    publisher = null;
    subscriber = null;
  }
}

function isValidPayload(p: unknown): p is SharedViewEventPayload {
  if (!p || typeof p !== "object") return false;
  const o = p as Record<string, unknown>;
  // The minimum fields every consumer (SSE filter + toast renderer)
  // depends on. Anything missing one of these is treated as a
  // malformed publish and dropped rather than re-emitted onto the
  // local emitter where it would silently break the SSE filter.
  if (typeof o.orgId !== "number" || !Number.isFinite(o.orgId)) return false;
  if (typeof o.viewName !== "string" || o.viewName.length === 0) return false;
  if (typeof o.action !== "string" || o.action.length === 0) return false;
  return true;
}

/**
 * Fire-and-forget publish of an edit/delete event to every other
 * replica. No-op when the bus is disabled (REDIS_URL unset). Errors
 * are logged but swallowed — a Redis blip must NEVER take down the
 * in-process emit path or the HTTP handler that triggered the
 * write.
 */
export function publishSharedViewEvent(payload: SharedViewEventPayload): void {
  if (!publisher) return;
  const env: BusEnvelope = { instanceId: INSTANCE_ID, payload };
  publisher.publish(CHANNEL, JSON.stringify(env)).catch((err) =>
    console.error(
      "[SharedViewEventsBus] publish failed:",
      (err as Error).message ?? String(err),
    ),
  );
}

/** Graceful shutdown. Safe to call when the bus was never initialised. */
export async function shutdownSharedViewEventsBus(): Promise<void> {
  initialized = false;
  applyHandler = null;
  const p = publisher;
  const s = subscriber;
  publisher = null;
  subscriber = null;
  await Promise.allSettled([
    p?.quit().catch(() => undefined),
    s?.quit().catch(() => undefined),
  ]);
}

/** Test-only: forget any wiring so a sibling test can re-init. */
export function __resetSharedViewEventsBusForTests(): void {
  initialized = false;
  applyHandler = null;
}
