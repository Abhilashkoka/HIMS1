// In-memory tracker of recent 5xx responses on this API replica.
// Per-process: each replica keeps its own bounded ring buffer.
import type { NextFunction, Request, Response } from "express";

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const ONE_MINUTE_MS = 60 * 1000;
const PER_MINUTE_BUCKET_COUNT = 15;
const DEFAULT_BUFFER_CAP = 5_000;
const DEFAULT_ALERT_THRESHOLD = 5;
// Task #662 — bound on the per-replica route → 5xx-samples map so a
// misbehaving caller (e.g. one synthesising thousands of distinct
// path patterns) can't grow the map without limit. Hitting the cap
// causes new routes to be dropped from bucketisation; samples are
// still counted toward the global ring buffer.
const DEFAULT_ROUTE_CAP = 256;
// Per-route ring of timestamps. Caps how many samples we retain
// for one route so a single noisy endpoint can't dominate memory.
const DEFAULT_ROUTE_SAMPLES_CAP = 500;
// How many offenders the snapshot exposes to the UI. Kept on the
// server side so a future UI rework doesn't have to re-derive it.
const TOP_ROUTES_LIMIT = 5;

interface TrackerState {
  buffer: number[];
  cap: number;
  startedAtMs: number;
  // Sticky once the buffer has had to drop a sample, so the UI can
  // keep flagging "lower bound" even after the buffer drains.
  capacityReached: boolean;
  // Per-route 5xx samples, bucketised by the sanitized Express route
  // pattern (`req.route?.path`) so dynamic segments collapse into one
  // bucket instead of fanning out into thousands of unique keys.
  routes: Map<string, number[]>;
  routeCap: number;
  routeSamplesCap: number;
  // Sticky once the route map has had to drop a *new* route because
  // it was full, so the UI can warn that the top-offenders list is
  // a lower bound (some routes may be missing entirely).
  routeCapacityReached: boolean;
}

function createState(
  cap: number = DEFAULT_BUFFER_CAP,
  routeCap: number = DEFAULT_ROUTE_CAP,
  routeSamplesCap: number = DEFAULT_ROUTE_SAMPLES_CAP,
): TrackerState {
  return {
    buffer: [],
    cap,
    startedAtMs: Date.now(),
    capacityReached: false,
    routes: new Map(),
    routeCap,
    routeSamplesCap,
    routeCapacityReached: false,
  };
}

let state: TrackerState = createState();

export function recordServerError(nowMs: number = Date.now()): void {
  if (!Number.isFinite(nowMs)) return;
  if (state.buffer.length >= state.cap) {
    state.buffer.shift();
    state.capacityReached = true;
  }
  state.buffer.push(nowMs);
}

// Task #662 — sanitize a per-request route key. We deliberately
// require the caller to have already pulled `req.route?.path` so
// dynamic segments (`/v1/bills/:id`) collapse into one bucket, not
// thousands. Returns null when:
//   - the value isn't a non-empty string (no route matched, e.g.
//     404 served by a fall-through handler) — we still record the
//     timestamp globally, just not under any route bucket.
//   - the cleaned key would exceed a sane length cap.
function normalizeRouteKey(routePath: string | undefined, baseUrl: string | undefined): string | null {
  if (typeof routePath !== "string") return null;
  const trimmedPath = routePath.trim();
  if (!trimmedPath) return null;
  // Include the router mount point (e.g. "/api") so two different
  // mounts that happen to share a sub-path stay distinguishable in
  // the offender list.
  const prefix = typeof baseUrl === "string" ? baseUrl.trim() : "";
  let key = prefix ? `${prefix}${trimmedPath.startsWith("/") ? "" : "/"}${trimmedPath}` : trimmedPath;
  // Defensive: collapse repeated slashes that can sneak in when
  // baseUrl already ends with "/" and routePath starts with "/".
  key = key.replace(/\/{2,}/g, "/");
  // Hard cap — keeps a runaway value from blowing up the offender
  // list cell width on the admin UI.
  if (key.length > 200) key = key.slice(0, 200);
  return key;
}

function recordRouteSample(routeKey: string | null, nowMs: number): void {
  if (!routeKey) return;
  let bucket = state.routes.get(routeKey);
  if (!bucket) {
    if (state.routes.size >= state.routeCap) {
      // Map is full; drop this new route so a hostile caller can't
      // grow it without bound. Existing routes still accumulate.
      state.routeCapacityReached = true;
      return;
    }
    bucket = [];
    state.routes.set(routeKey, bucket);
  }
  if (bucket.length >= state.routeSamplesCap) {
    bucket.shift();
  }
  bucket.push(nowMs);
}

export function __resetRecentErrorsTrackerForTests(
  cap?: number,
  routeCap?: number,
  routeSamplesCap?: number,
): void {
  state = createState(cap, routeCap, routeSamplesCap);
}

function readAlertThresholdFromEnv(): number {
  const raw = process.env["API_RECENT_ERRORS_ALERT_THRESHOLD"];
  if (typeof raw !== "string") return DEFAULT_ALERT_THRESHOLD;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_ALERT_THRESHOLD;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_ALERT_THRESHOLD;
  return Math.floor(n);
}

function readReplicaIdFromEnv(): string | null {
  const raw = process.env["API_REPLICA_ID"];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.length > 64 ? trimmed.slice(0, 64) : trimmed;
}

export interface RecentErrorRouteBucket {
  // Sanitized Express route pattern, e.g. "/api/v1/bills/:id". Comes
  // from `req.route?.path` (prefixed with the router mount point) so
  // dynamic segments don't fan out into thousands of unique keys.
  route: string;
  // Number of 5xx samples for this route inside the long (15m) window.
  count: number;
}

export interface RecentErrorCounts {
  last5mCount: number;
  last15mCount: number;
  windowShortMs: number;
  windowLongMs: number;
  // Per-minute histogram of 5xx counts over the long window, oldest
  // first. Length is always PER_MINUTE_BUCKET_COUNT (15) so the UI
  // sparkline has a stable x-axis. Bucket[N-1] is the in-progress
  // current minute (partial) and bucket[0] is the minute ending
  // (15 - 1) = 14 minutes before "now". Boundaries are aligned to
  // `nowMs` so each tick the window slides one minute forward.
  perMinuteBuckets: number[];
  bucketSizeMs: number;
  alertThreshold: number;
  observedSinceMs: number;
  capacityReached: boolean;
  replicaId: string | null;
  // Task #662 — top offending routes inside the long (15m) window,
  // sorted by descending count and capped at TOP_ROUTES_LIMIT. Empty
  // when no 5xx have been bucketised (e.g. only errors thrown before
  // a route matched, or the replica just started).
  topRoutesLong: RecentErrorRouteBucket[];
  // Sticky lower-bound flag for the route map: true once the cap on
  // unique routes was hit and at least one new route was dropped.
  routeCapacityReached: boolean;
}

export function getRecentErrorCounts(nowMs: number = Date.now()): RecentErrorCounts {
  const longCutoff = nowMs - FIFTEEN_MINUTES_MS;
  while (state.buffer.length > 0 && state.buffer[0]! < longCutoff) {
    state.buffer.shift();
  }

  const shortCutoff = nowMs - FIVE_MINUTES_MS;
  let last5mCount = 0;
  for (let i = state.buffer.length - 1; i >= 0; i--) {
    if (state.buffer[i]! >= shortCutoff) last5mCount++;
    else break;
  }

  // Per-minute histogram aligned to `nowMs` so the rightmost bucket
  // is the in-progress current minute. A timestamp lands in bucket
  // `i` iff (nowMs - PER_MINUTE_BUCKET_COUNT*ONE_MINUTE_MS) + i*ONE_MINUTE_MS
  // <= t < same + ONE_MINUTE_MS. We single-pass the already-trimmed
  // buffer (long window only) so this stays O(n) on a buffer that is
  // already capped to DEFAULT_BUFFER_CAP.
  const perMinuteBuckets = new Array<number>(PER_MINUTE_BUCKET_COUNT).fill(0);
  const histStart = nowMs - PER_MINUTE_BUCKET_COUNT * ONE_MINUTE_MS;
  for (const t of state.buffer) {
    if (t < histStart) continue;
    let idx = Math.floor((t - histStart) / ONE_MINUTE_MS);
    if (idx < 0) idx = 0;
    if (idx >= PER_MINUTE_BUCKET_COUNT) idx = PER_MINUTE_BUCKET_COUNT - 1;
    perMinuteBuckets[idx]! += 1;
  }

  // Prune each per-route bucket against the long-window cutoff and
  // build the top-N offenders list in one pass. Empty buckets are
  // removed so the route map naturally shrinks as old errors age
  // out — without this a once-noisy route would hold a slot in the
  // (bounded) map forever, starving newly-failing routes.
  const offenders: RecentErrorRouteBucket[] = [];
  for (const [route, samples] of state.routes) {
    while (samples.length > 0 && samples[0]! < longCutoff) {
      samples.shift();
    }
    if (samples.length === 0) {
      state.routes.delete(route);
      continue;
    }
    offenders.push({ route, count: samples.length });
  }
  // Sort descending by count, tie-break alphabetically so the order
  // is deterministic between snapshots (avoids the list shuffling on
  // every refresh when two routes have the same count).
  offenders.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.route.localeCompare(b.route);
  });
  const topRoutesLong = offenders.slice(0, TOP_ROUTES_LIMIT);

  return {
    last5mCount,
    last15mCount: state.buffer.length,
    windowShortMs: FIVE_MINUTES_MS,
    windowLongMs: FIFTEEN_MINUTES_MS,
    perMinuteBuckets,
    bucketSizeMs: ONE_MINUTE_MS,
    alertThreshold: readAlertThresholdFromEnv(),
    observedSinceMs: Math.max(0, nowMs - state.startedAtMs),
    capacityReached: state.capacityReached,
    replicaId: readReplicaIdFromEnv(),
    topRoutesLong,
    routeCapacityReached: state.routeCapacityReached,
  };
}

export function recordResponseOutcomes() {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.on("finish", () => {
      const code = res.statusCode;
      if (typeof code === "number" && code >= 500 && code < 600) {
        const now = Date.now();
        recordServerError(now);
        // `req.route` is populated by Express once a route handler
        // has matched; for 5xx thrown from an error-handler before
        // any route matched it will be undefined and we'll skip the
        // per-route bucket (the global count still increments).
        const routeKey = normalizeRouteKey(req.route?.path, req.baseUrl);
        recordRouteSample(routeKey, now);
      }
    });
    next();
  };
}
