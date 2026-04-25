/**
 * Cross-process bus for shared-view "someone is editing" presence pings
 * (Task #405).
 *
 * Background: the in-memory `presenceMap` in
 * `services/public-api/saved-views.ts` only sees pings that landed on
 * this API process. As soon as the API is scaled to two or more
 * replicas (zero-downtime deploys, load balancing, HA), an admin on
 * replica A would never see an admin editing on replica B — the
 * indicator would silently disagree across tabs depending on which
 * replica the SSE happened to land on.
 *
 * This module fans presence operations (`ping` / `clear`) out to every
 * replica via Redis pub/sub when `REDIS_URL` is set. Each replica
 * applies the inbound op to its OWN local `presenceMap` (with a fresh
 * `lastSeenAt`), so:
 *
 *   - `listSharedViewPresenceForOrg` on any replica reflects the
 *     globally-merged editor list (used to seed the chip-row indicator
 *     on first load / SSE reconnect).
 *   - The local emit-on-change path still drives the existing
 *     SSE forwarder, so connected admins on any replica see other
 *     replicas' editors join/leave within ~1s of the publishing tick.
 *   - The 12s TTL sweeper continues to evict stale editors locally,
 *     even when the originating replica restarts mid-session — the
 *     receiving replica's `lastSeenAt` only gets bumped while
 *     heartbeats keep flowing across the bus, so a crashed publisher
 *     drops out within (TTL + sweep tick) ≈ 17s on every other replica
 *     without any replica-to-replica handshake.
 *
 * When `REDIS_URL` is unset (single-process dev / tests), this module
 * is a deliberate no-op: `publishPresenceOp` does nothing, no
 * subscriber is opened, and the existing in-process fast path in
 * `saved-views.ts` is preserved verbatim. The narrow Redis surface
 * mirrors the cache (`lib/cache.ts`) and queue (`lib/queue.ts`)
 * adapters so operators only need to wire one env var to opt the
 * presence indicator into multi-replica mode.
 */

import IORedis, { type Redis } from "ioredis";
import { randomUUID } from "node:crypto";

export type PresenceOp =
  | {
      kind: "ping";
      orgId: number;
      viewName: string;
      userId: number;
      actorName: string | null;
      // Wall-clock instant the editor first joined the live editor
      // set on the publishing replica (Task #400). Carried across the
      // bus so every replica's `presenceMap` agrees on a single
      // "started editing at ~3m ago" reference, instead of each
      // replica resetting it to the moment the bus event arrived.
      // Optional so a stale event from before the upgrade still
      // applies — receivers fall back to `now`.
      firstSeenAt?: number;
      // Wall-clock instant the editor last did something in the
      // dialog on the publishing replica (Task #400). Decoupled from
      // the heartbeat so an editor with the dialog open but no
      // recent typing shows up faded-amber across every replica
      // consistently. Optional so a stale event from before the
      // upgrade still applies — receivers fall back to their own
      // `existing.lastActivityAt` if any, otherwise `now`.
      lastActivityAt?: number;
    }
  | {
      kind: "clear";
      orgId: number;
      viewName: string;
      userId: number;
    };

interface BusEnvelope {
  // Process-unique identifier so each replica can ignore its own
  // publishes (it has already applied the op locally before publishing
  // — re-applying would just bump `lastSeenAt` for a no-op but would
  // also re-fire the emit-on-change path on stale entries).
  instanceId: string;
  op: PresenceOp;
}

// Single Redis pub/sub channel for all shared-view presence ops. Kept
// distinct from the cache/queue namespaces so an operator inspecting
// Redis traffic with `redis-cli MONITOR` can tell presence apart at a
// glance, and so a future presence-feature key can land alongside this
// one without colliding with cache entries.
const CHANNEL = "hims:shared_view_presence_ops";

const INSTANCE_ID = randomUUID();

let publisher: Redis | null = null;
let subscriber: Redis | null = null;
let initialized = false;
let applyHandler: ((op: PresenceOp) => void | Promise<void>) | null = null;

export function getPresenceBusInstanceId(): string {
  return INSTANCE_ID;
}

/** True when REDIS_URL was set at boot and pub/sub is live. */
export function isPresenceBusEnabled(): boolean {
  return publisher !== null && subscriber !== null;
}

/**
 * Wire up the cross-replica bus. Idempotent — safe to call from the
 * presence sweeper bootstrap. The `applyOp` callback is invoked for
 * every op received from OTHER replicas; the calling replica's own
 * publishes are filtered out by `instanceId` so they never round-trip.
 *
 * Without REDIS_URL, this logs the disabled state once and returns
 * without opening any sockets — preserving the in-process fast path.
 */
export function initPresenceBus(
  applyOp: (op: PresenceOp) => void | Promise<void>,
): void {
  if (initialized) return;
  initialized = true;
  applyHandler = applyOp;
  const url = process.env.REDIS_URL;
  if (!url) {
    console.log(
      "[PresenceBus] disabled (set REDIS_URL to propagate shared-view presence across replicas)",
    );
    return;
  }
  try {
    // ioredis splits commands and pub/sub onto separate connections by
    // requirement: a connection in subscribe mode can only receive
    // pub/sub frames, not issue arbitrary commands. The publisher
    // mirrors the cache adapter's tuning (autopipelining for cheap
    // burst publishes); the subscriber turns retries off so a
    // long-lived disconnect surfaces as a logged error rather than a
    // tight reconnect loop competing with the cache's own retries.
    publisher = new IORedis(url, {
      maxRetriesPerRequest: 3,
      enableAutoPipelining: true,
    });
    subscriber = new IORedis(url, {
      maxRetriesPerRequest: null,
      enableAutoPipelining: false,
    });
    publisher.on("error", (err) =>
      console.error("[PresenceBus] publisher error:", err.message),
    );
    subscriber.on("error", (err) =>
      console.error("[PresenceBus] subscriber error:", err.message),
    );
    subscriber.subscribe(CHANNEL).catch((err) =>
      console.error("[PresenceBus] subscribe failed:", (err as Error).message),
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
      if (!env || typeof env.instanceId !== "string" || !env.op) return;
      // Self-publish: already applied locally before publishing.
      if (env.instanceId === INSTANCE_ID) return;
      const op = env.op;
      if (!isValidOp(op)) return;
      const handler = applyHandler;
      if (!handler) return;
      Promise.resolve(handler(op)).catch((err) =>
        console.error(
          "[PresenceBus] handler error:",
          (err as Error).message ?? String(err),
        ),
      );
    });
    console.log(
      `[PresenceBus] enabled (instance=${INSTANCE_ID.slice(0, 8)})`,
    );
  } catch (err) {
    console.error(
      "[PresenceBus] init failed (degrading to single-process mode):",
      (err as Error).message,
    );
    publisher = null;
    subscriber = null;
  }
}

function isValidOp(op: unknown): op is PresenceOp {
  if (!op || typeof op !== "object") return false;
  const o = op as Record<string, unknown>;
  if (typeof o.viewName !== "string" || o.viewName.length === 0) return false;
  if (typeof o.orgId !== "number" || !Number.isFinite(o.orgId)) return false;
  if (typeof o.userId !== "number" || !Number.isFinite(o.userId)) return false;
  if (o.kind === "ping") {
    return o.actorName === null || typeof o.actorName === "string";
  }
  if (o.kind === "clear") return true;
  return false;
}

/**
 * Fire-and-forget publish of a presence op to every other replica.
 * No-op when the bus is disabled (REDIS_URL unset). Errors are logged
 * but swallowed — a Redis blip must NEVER take down the in-process
 * presence path or the HTTP handler that triggered the op.
 */
export function publishPresenceOp(op: PresenceOp): void {
  if (!publisher) return;
  const env: BusEnvelope = { instanceId: INSTANCE_ID, op };
  publisher.publish(CHANNEL, JSON.stringify(env)).catch((err) =>
    console.error(
      "[PresenceBus] publish failed:",
      (err as Error).message ?? String(err),
    ),
  );
}

/** Graceful shutdown. Safe to call when the bus was never initialised. */
export async function shutdownPresenceBus(): Promise<void> {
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
export function __resetPresenceBusForTests(): void {
  initialized = false;
  applyHandler = null;
}
