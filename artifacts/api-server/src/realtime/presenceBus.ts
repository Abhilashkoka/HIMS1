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
      // Resolved profile photo URL for the editor (Task #399).
      // Resolved on the publishing replica from
      // `hr_employees.photo` via `auth_users.employee_id`, then
      // carried across the bus so receiving replicas don't have to
      // re-query the DB on every cross-replica join. Optional so a
      // stale event from before the upgrade still applies — receivers
      // fall back to whatever they already had locally for the same
      // user, and ultimately to `null` (the chip renderer treats
      // null as "fall back to the initials bubble").
      avatarUrl?: string | null;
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

// Task #707 — request/response channels for fan-out aggregation of the
// per-replica presence release counters (Task #684). The request frame
// carries a correlation id; every listening replica replies on the
// response channel with its local snapshot tagged with `replicaId`.
// Kept on dedicated channels (separate from the ops channel above) so
// the presence-op hot path can't be slowed by stats traffic and so an
// operator running `redis-cli MONITOR` can tell the two apart at a
// glance.
const STATS_REQ_CHANNEL = "hims:shared_view_presence_stats_req";
const STATS_RESP_CHANNEL = "hims:shared_view_presence_stats_resp";

const INSTANCE_ID = randomUUID();

let publisher: Redis | null = null;
let subscriber: Redis | null = null;
let initialized = false;
let applyHandler: ((op: PresenceOp) => void | Promise<void>) | null = null;

// Task #707 — pluggable provider so the bus doesn't need to import
// saved-views (which would be a cycle). saved-views registers its
// `getSharedViewPresenceReleaseCounters` here once at boot, and the
// stats-request handler invokes it to build a response frame.
// `unknown` keeps presenceBus generic — it only forwards the snapshot.
let localStatsProvider: (() => unknown) | null = null;

// In-flight aggregation collectors keyed by correlation id. The
// requester registers a collector before publishing and removes it
// when the wait window elapses. Responses for an unknown correlation
// id are silently dropped (late replier after timeout, or a frame
// from a sibling test using the same Redis).
const inflightStatsCollectors = new Map<
  string,
  (replicaId: string, instanceId: string, snapshot: unknown) => void
>();

export function getPresenceBusInstanceId(): string {
  return INSTANCE_ID;
}

/**
 * Operator-set replica name (`API_REPLICA_ID`) when present, falling
 * back to the short prefix of this process's INSTANCE_ID. Used as the
 * per-replica label in the fleet-wide presence-release-stats fan-out
 * so admins see "api-prod-2" instead of an opaque UUID. Same 64-char
 * cap as `readReplicaId()` in `services/public-api/system-status.ts`
 * so a runaway env value can't blow up the wire payload.
 */
export function getPresenceBusReplicaLabel(): string {
  const raw = process.env["API_REPLICA_ID"];
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      return trimmed.length > 64 ? trimmed.slice(0, 64) : trimmed;
    }
  }
  return INSTANCE_ID.slice(0, 8);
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
    // Subscribe to the ops channel AND both stats channels on the
    // same dedicated subscriber so we only open one extra socket. The
    // ops channel carries presence ping/clear traffic; the two stats
    // channels carry the Task #707 request/response fan-out used by
    // the /presence-release-stats endpoint to aggregate per-replica
    // counters across the fleet.
    subscriber.subscribe(CHANNEL, STATS_REQ_CHANNEL, STATS_RESP_CHANNEL).catch((err) =>
      console.error("[PresenceBus] subscribe failed:", (err as Error).message),
    );
    subscriber.on("message", (channel, message) => {
      if (channel === STATS_REQ_CHANNEL) {
        handleStatsRequest(message);
        return;
      }
      if (channel === STATS_RESP_CHANNEL) {
        handleStatsResponse(message);
        return;
      }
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
    if (o.actorName !== null && typeof o.actorName !== "string") return false;
    // avatarUrl is optional; reject only an explicit non-null,
    // non-string value (a malformed publisher trying to inject a
    // non-URL payload). Missing/null/string all pass — receivers
    // collapse missing/null to the local fallback.
    if (
      o.avatarUrl !== undefined &&
      o.avatarUrl !== null &&
      typeof o.avatarUrl !== "string"
    ) {
      return false;
    }
    return true;
  }
  if (o.kind === "clear") return true;
  return false;
}

// ── Task #707: cross-replica counter aggregation ───────────────────

interface StatsRequestFrame {
  correlationId: string;
  requesterInstanceId: string;
}

interface StatsResponseFrame {
  correlationId: string;
  instanceId: string;
  replicaId: string;
  snapshot: unknown;
}

/**
 * Register the local counter snapshot provider that this replica
 * publishes when another replica issues a stats request. Idempotent
 * — passing a new provider overrides the previous one (useful in
 * tests). Pass `null` to disable responses on this replica.
 */
export function setPresenceReleaseStatsProvider(
  provider: (() => unknown) | null,
): void {
  localStatsProvider = provider;
}

function handleStatsRequest(message: string): void {
  if (!publisher || !localStatsProvider) return;
  let req: StatsRequestFrame | null = null;
  try {
    const parsed = JSON.parse(message) as unknown;
    if (parsed && typeof parsed === "object") req = parsed as StatsRequestFrame;
  } catch {
    return;
  }
  if (!req || typeof req.correlationId !== "string") return;
  // Don't reply to our own request — the requester adds its own
  // local snapshot synchronously to avoid a needless round trip.
  if (req.requesterInstanceId === INSTANCE_ID) return;
  let snapshot: unknown;
  try {
    snapshot = localStatsProvider();
  } catch (err) {
    console.error(
      "[PresenceBus] stats provider threw:",
      (err as Error).message ?? String(err),
    );
    return;
  }
  const resp: StatsResponseFrame = {
    correlationId: req.correlationId,
    instanceId: INSTANCE_ID,
    replicaId: getPresenceBusReplicaLabel(),
    snapshot,
  };
  publisher.publish(STATS_RESP_CHANNEL, JSON.stringify(resp)).catch((err) =>
    console.error(
      "[PresenceBus] stats response publish failed:",
      (err as Error).message ?? String(err),
    ),
  );
}

function handleStatsResponse(message: string): void {
  let resp: StatsResponseFrame | null = null;
  try {
    const parsed = JSON.parse(message) as unknown;
    if (parsed && typeof parsed === "object") resp = parsed as StatsResponseFrame;
  } catch {
    return;
  }
  if (!resp || typeof resp.correlationId !== "string") return;
  if (typeof resp.instanceId !== "string" || typeof resp.replicaId !== "string") return;
  // Drop our own self-publish — the requester already included its
  // local snapshot synchronously.
  if (resp.instanceId === INSTANCE_ID) return;
  const collector = inflightStatsCollectors.get(resp.correlationId);
  if (!collector) return;
  collector(resp.replicaId, resp.instanceId, resp.snapshot);
}

export interface FleetPresenceReleaseReplica<T> {
  // Operator-set replica label (API_REPLICA_ID) or short prefix of
  // the bus instance id when unset. Stable for the life of a process.
  replicaId: string;
  // Internal bus instance id — strictly unique per process so an
  // admin UI can dedupe responses even if two replicas were given
  // the same API_REPLICA_ID by mistake.
  instanceId: string;
  // Per-replica counter snapshot, shape decided by the caller-side
  // provider registered via `setPresenceReleaseStatsProvider`.
  snapshot: T;
}

/**
 * Fan out a stats request to every replica and collect responses for
 * `timeoutMs` (default 250ms — small enough to keep the admin
 * endpoint responsive, large enough to absorb pub/sub round-trip
 * latency on a healthy Redis). Always includes this replica's own
 * snapshot synchronously so single-replica deployments pay zero
 * network cost (no Redis publish, no wait). When the bus is disabled,
 * returns just the local snapshot without any wait at all.
 *
 * The generic `T` is whatever the provider returns; the route layer
 * narrows it back to the documented counter shape.
 */
export async function requestFleetPresenceReleaseStats<T>(
  timeoutMs = 250,
): Promise<Array<FleetPresenceReleaseReplica<T>>> {
  const provider = localStatsProvider;
  const localReplicaId = getPresenceBusReplicaLabel();
  const local: FleetPresenceReleaseReplica<T> | null = provider
    ? {
        replicaId: localReplicaId,
        instanceId: INSTANCE_ID,
        snapshot: provider() as T,
      }
    : null;
  // Bus disabled (single-process dev / tests, or REDIS_URL unset):
  // there's nobody else to ask, so skip the Redis round trip entirely.
  if (!publisher || !subscriber) {
    return local ? [local] : [];
  }
  const correlationId = randomUUID();
  const responses: Array<FleetPresenceReleaseReplica<T>> = local ? [local] : [];
  const seenInstanceIds = new Set<string>(local ? [INSTANCE_ID] : []);
  await new Promise<void>((resolve) => {
    inflightStatsCollectors.set(correlationId, (replicaId, instanceId, snapshot) => {
      // Defensive dedupe: if Redis happens to redeliver a response
      // (or a misconfigured replica replies twice) we keep the first
      // one rather than inflating the fleet view.
      if (seenInstanceIds.has(instanceId)) return;
      seenInstanceIds.add(instanceId);
      responses.push({ replicaId, instanceId, snapshot: snapshot as T });
    });
    const req: StatsRequestFrame = {
      correlationId,
      requesterInstanceId: INSTANCE_ID,
    };
    publisher!.publish(STATS_REQ_CHANNEL, JSON.stringify(req)).catch((err) =>
      console.error(
        "[PresenceBus] stats request publish failed:",
        (err as Error).message ?? String(err),
      ),
    );
    setTimeout(resolve, timeoutMs);
  });
  inflightStatsCollectors.delete(correlationId);
  return responses;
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

/**
 * Cross-replica live-stream lease tracker for the saved-views SSE
 * route (Task #623). Used to gate the tab-close fast-clear: the route
 * only invokes `clearAllSharedViewPresenceForUser` after `release`
 * confirms no other live SSE streams from the same user remain
 * anywhere in the fleet.
 *
 * Bus-enabled (REDIS_URL set): each open stream owns a unique field
 * inside a Redis HASH keyed per-(orgId,userId). `acquire` HSETs the
 * field and EXPIREs the whole hash; `refresh` (called from the SSE
 * heartbeat) re-HSETs and EXPIREs idempotently so a long-lived stream
 * is always reflected even if the key briefly disappears (Redis
 * eviction, restart, transient blip); `release` HDELs the field and
 * returns true iff the resulting HLEN is zero. Pipelined for
 * atomicity. ALL Redis errors throw — the route fails closed and
 * lets the TTL sweeper handle eviction rather than risk a false
 * fast-clear from stale local state.
 *
 * Bus-disabled (REDIS_URL unset, single-process dev/tests): per-key
 * Set<streamId> in-process. Globally correct because there's only
 * one process; mirrors the Redis HASH semantics so tests cover both
 * paths through the same surface.
 *
 * The hash TTL is generous and is refreshed on every heartbeat
 * (every 30s today). As long as heartbeats keep flowing the key
 * cannot expire under a live stream; if heartbeats stop for
 * STREAM_HASH_TTL_S we deliberately let the key drop so a wedged or
 * crashed replica can't keep the slot held forever — the surviving
 * replicas will simply not see it as a "blocking" lease anymore,
 * and the worst case degrades to TTL-sweeper eviction.
 */
const STREAM_HASH_TTL_S = 300;
const localStreamLeases = new Map<string, Set<string>>();
const streamHashKey = (orgId: number, userId: number) =>
  `hims:saved_view_streams:${orgId}:${userId}`;

function leaseKey(orgId: number, userId: number): string {
  return `${orgId}::${userId}`;
}

function makeStreamId(): string {
  return randomUUID();
}

/**
 * Acquire a per-stream lease and return its opaque id, which the
 * caller must thread through `refreshStreamLease` and
 * `releaseStreamLease`. Throws on Redis failure when the bus is
 * enabled — callers MUST treat a thrown error as "fast-clear
 * unavailable for this stream" and not fall back to any local state.
 */
export async function acquireStreamLease(opts: {
  orgId: number;
  userId: number;
}): Promise<string> {
  const streamId = makeStreamId();
  if (publisher) {
    const key = streamHashKey(opts.orgId, opts.userId);
    const pipeline = publisher.multi();
    pipeline.hset(key, streamId, "1");
    pipeline.expire(key, STREAM_HASH_TTL_S);
    const results = await pipeline.exec();
    if (!results) throw new Error("redis pipeline returned no results");
    for (const [err] of results) {
      if (err) throw err;
    }
    return streamId;
  }
  const k = leaseKey(opts.orgId, opts.userId);
  let set = localStreamLeases.get(k);
  if (!set) {
    set = new Set();
    localStreamLeases.set(k, set);
  }
  set.add(streamId);
  return streamId;
}

/**
 * Re-HSET the field and bump the hash TTL so a long-lived stream
 * stays counted even if the key was evicted between heartbeats.
 * Throws on Redis failure when bus-enabled. No-op (in-process leases
 * have no TTL) when bus-disabled.
 */
export async function refreshStreamLease(opts: {
  orgId: number;
  userId: number;
  streamId: string;
}): Promise<void> {
  if (publisher) {
    const key = streamHashKey(opts.orgId, opts.userId);
    const pipeline = publisher.multi();
    pipeline.hset(key, opts.streamId, "1");
    pipeline.expire(key, STREAM_HASH_TTL_S);
    const results = await pipeline.exec();
    if (!results) throw new Error("redis pipeline returned no results");
    for (const [err] of results) {
      if (err) throw err;
    }
  }
}

/**
 * Release the lease and report whether this was the last live stream
 * for the user across the fleet. Throws on Redis failure when
 * bus-enabled — callers MUST treat a thrown error as "do not fast
 * clear" and let the TTL sweeper recover, never fall back to local
 * state for a global-liveness decision.
 */
export async function releaseStreamLease(opts: {
  orgId: number;
  userId: number;
  streamId: string;
}): Promise<boolean> {
  if (publisher) {
    const key = streamHashKey(opts.orgId, opts.userId);
    const pipeline = publisher.multi();
    pipeline.hdel(key, opts.streamId);
    pipeline.hlen(key);
    const results = await pipeline.exec();
    if (!results) throw new Error("redis pipeline returned no results");
    for (const [err] of results) {
      if (err) throw err;
    }
    // wasLast = true ONLY when this call actually removed THIS
    // stream's field AND the resulting hash is empty. If HDEL
    // returned 0 the field was already gone (Redis restart, key
    // eviction, missed refresh, or a duplicate release race) — in
    // that case we have NOT proven we removed the last live stream
    // and must fail closed (return false), letting the TTL sweeper
    // handle eviction. We deliberately do NOT issue an extra DEL
    // when HLEN reaches 0: Redis already removes empty hashes
    // automatically, and a follow-up DEL would race with a brand
    // new stream that just acquired the same per-user key, wiping
    // its lease and letting the next close falsely report wasLast.
    const hdelRaw = results[0]?.[1];
    const removed = typeof hdelRaw === "number" ? hdelRaw : Number(hdelRaw ?? 0);
    const lenRaw = results[1]?.[1];
    const remaining = typeof lenRaw === "number" ? lenRaw : Number(lenRaw ?? 0);
    return removed === 1 && remaining === 0;
  }
  const k = leaseKey(opts.orgId, opts.userId);
  const set = localStreamLeases.get(k);
  // Same fail-closed contract as the Redis path: only report wasLast
  // when this call actually removed THIS stream's id AND the user
  // now has no live streams. A missing Set or unknown stream id
  // means we cannot prove anything about other live tabs and must
  // fall back to the TTL sweeper.
  if (!set) return false;
  const removed = set.delete(opts.streamId);
  if (set.size === 0) localStreamLeases.delete(k);
  return removed && set.size === 0;
}

/**
 * Test-only: swap the underlying Redis client so a unit test can
 * exercise the Redis-failure code path without spinning up Redis.
 * Pass `null` to reset back to the no-Redis local fallback.
 */
export function __setPresenceBusPublisherForTests(stub: Redis | null): void {
  publisher = stub;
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
  localStatsProvider = null;
  inflightStatsCollectors.clear();
  localStreamLeases.clear();
}
