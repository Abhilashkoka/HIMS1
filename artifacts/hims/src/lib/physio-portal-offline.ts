/**
 * Physio patient portal — offline cache + queue (Task #1079).
 *
 * The patient portal at `/physio/portal/hep/:token` is unauthenticated
 * and is the page patients hit at home / in the gym / on the bus —
 * exactly the places where mobile data is flaky. This module backs the
 * portal with two small token-scoped pieces of localStorage state:
 *
 *   1. A cached copy of the most recent successful HEP fetch so the
 *      page renders even when the network is offline. The cache is
 *      versioned by `hep.hepVersion`; whenever the therapist publishes
 *      a new version, the next online fetch overwrites the cache and
 *      drops any queued log that targeted the old version.
 *
 *   2. A queue of compliance log submissions that failed to reach the
 *      server (network down or fetch threw). Patients see "Saved
 *      locally, will sync when online" immediately, and the queue is
 *      replayed when connectivity returns.
 *
 * We use localStorage (not IndexedDB) because the payloads are small
 * (one HEP, ~14 days of logs, a handful of queued submissions) and
 * sync access keeps the React render path simple. Everything is
 * keyed by the URL token so two patients sharing the same browser
 * (rare but possible) don't see each other's data.
 *
 * All helpers are defensive: they swallow JSON / quota errors so a
 * corrupt cache entry can never break the live portal.
 */
import type { PhysioPortalHepResponse } from "./physio-portal-api";

const CACHE_PREFIX = "hims-portal-hep-cache:";
const QUEUE_PREFIX = "hims-portal-hep-queue:";

/** Body shape accepted by `POST /api/physio/public/hep/:token/log`. */
export interface PortalComplianceLogBody {
  overallCompliance: "done" | "partial" | "not_done";
  exercisesCompleted?: Record<string, boolean | number> | null;
  painScore?: number;
  patientNotes?: string;
  /**
   * Always set when queueing so a submission made offline at 11pm and
   * replayed at 1am the next day still lands on the day the patient
   * intended.
   */
  logDate: string;
}

export interface QueuedComplianceLog {
  id: string;
  body: PortalComplianceLogBody;
  /** ms epoch — used for ordering and for the "queued Xm ago" hint. */
  queuedAt: number;
  /**
   * HEP version this submission was prepared against. Replays for a
   * stale version are dropped on cache invalidation so we don't post
   * yesterday's exercise IDs against today's programme.
   */
  hepVersion: number;
}

interface CachedHep {
  /** Schema version for the cache envelope itself; bump if shape changes. */
  schema: 1;
  savedAt: number;
  hepVersion: number;
  response: PhysioPortalHepResponse;
}

function cacheKey(token: string): string {
  return `${CACHE_PREFIX}${token}`;
}

function queueKey(token: string): string {
  return `${QUEUE_PREFIX}${token}`;
}

function safeStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/* ── HEP cache ───────────────────────────────────────────────────── */

/**
 * Persist the most recent successful HEP fetch. Always overwrites,
 * which is how a newly-published HEP version invalidates the cache:
 * the next successful online fetch replaces the v1 entry with v2 and
 * any queued submission still tagged v1 is dropped from the queue.
 */
export function cacheHepResponse(
  token: string,
  response: PhysioPortalHepResponse,
  now: number = Date.now(),
): void {
  const store = safeStorage();
  if (!store) return;
  const previous = loadCachedHep(token);
  const envelope: CachedHep = {
    schema: 1,
    savedAt: now,
    hepVersion: response.hep.hepVersion,
    response,
  };
  try {
    store.setItem(cacheKey(token), JSON.stringify(envelope));
  } catch {
    /* quota or serialization failure — fall through, cache is best-effort */
  }
  // Drop any queued submission targeting an older HEP version. The
  // therapist has changed the programme, so replaying old completions
  // would be misleading.
  if (previous && previous.hepVersion !== response.hep.hepVersion) {
    pruneQueueForVersion(token, response.hep.hepVersion);
  }
}

export function loadCachedHep(
  token: string,
): { savedAt: number; hepVersion: number; response: PhysioPortalHepResponse } | null {
  const store = safeStorage();
  if (!store) return null;
  const raw = store.getItem(cacheKey(token));
  if (!raw) return null;
  try {
    const env = JSON.parse(raw) as CachedHep;
    if (!env || env.schema !== 1 || !env.response || typeof env.hepVersion !== "number") {
      return null;
    }
    return { savedAt: env.savedAt, hepVersion: env.hepVersion, response: env.response };
  } catch {
    return null;
  }
}

export function clearCachedHep(token: string): void {
  const store = safeStorage();
  if (!store) return;
  try {
    store.removeItem(cacheKey(token));
  } catch {
    /* ignore */
  }
}

/* ── Submission queue ────────────────────────────────────────────── */

export function loadQueue(token: string): QueuedComplianceLog[] {
  const store = safeStorage();
  if (!store) return [];
  const raw = store.getItem(queueKey(token));
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (e): e is QueuedComplianceLog =>
        !!e && typeof e.id === "string" && !!e.body && typeof e.queuedAt === "number",
    );
  } catch {
    return [];
  }
}

function writeQueue(token: string, queue: QueuedComplianceLog[]): void {
  const store = safeStorage();
  if (!store) return;
  try {
    store.setItem(queueKey(token), JSON.stringify(queue));
  } catch {
    /* ignore quota */
  }
}

/**
 * Add a submission to the queue. If a queued entry already targets the
 * same `logDate`, it is replaced — the most recent attempt for a given
 * day is the one the patient meant, and we don't want a single offline
 * day to balloon into N rows on the server when connectivity returns.
 */
export function enqueueSubmission(
  token: string,
  body: PortalComplianceLogBody,
  hepVersion: number,
  now: number = Date.now(),
): QueuedComplianceLog {
  const id = makeId();
  const entry: QueuedComplianceLog = { id, body, hepVersion, queuedAt: now };
  const next = loadQueue(token).filter((e) => e.body.logDate !== body.logDate);
  next.push(entry);
  writeQueue(token, next);
  return entry;
}

export function removeFromQueue(token: string, id: string): void {
  const next = loadQueue(token).filter((e) => e.id !== id);
  writeQueue(token, next);
}

export function clearQueue(token: string): void {
  writeQueue(token, []);
}

/** Drop queued submissions that don't match the live HEP version. */
function pruneQueueForVersion(token: string, currentVersion: number): void {
  const next = loadQueue(token).filter((e) => e.hepVersion === currentVersion);
  writeQueue(token, next);
}

/**
 * Replay every queued submission in queued-at order. Each submission
 * is sent through the caller-supplied `send` function so the portal
 * can use its existing `physioPortalPost` helper (and unit tests can
 * pass a stub). On the first failure we stop, keep the rest in the
 * queue, and return so a future reconnect can try again.
 */
export async function flushQueue(
  token: string,
  send: (body: PortalComplianceLogBody) => Promise<unknown>,
): Promise<{ sent: number; failed: number; remaining: number }> {
  const queue = loadQueue(token).slice().sort((a, b) => a.queuedAt - b.queuedAt);
  let sent = 0;
  let failed = 0;
  for (const entry of queue) {
    try {
      await send(entry.body);
      removeFromQueue(token, entry.id);
      sent += 1;
    } catch {
      failed += 1;
      break;
    }
  }
  return { sent, failed, remaining: loadQueue(token).length };
}

/* ── Misc ────────────────────────────────────────────────────────── */

function makeId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through */
  }
  return `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * `navigator.onLine === false` is a strong "we're offline" signal but
 * `true` is not a strong "we're online" signal — captive portals and
 * dead Wi-Fi still report true. Callers should treat this as a hint
 * and fall back to the cache whenever a fetch throws.
 */
export function isLikelyOffline(): boolean {
  try {
    return typeof navigator !== "undefined" && navigator.onLine === false;
  } catch {
    return false;
  }
}

/**
 * Distinguishes a network-level failure (TypeError from fetch, no
 * `status`) from a server response we got back but didn't like
 * (PortalApiError, has `status`). Network failures should fall back
 * to cache / queue; server errors should surface as before.
 */
export function isNetworkFailure(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof TypeError) return true;
  if (typeof err === "object" && err !== null) {
    if (!("status" in err)) return true;
    const s = (err as { status: unknown }).status;
    return typeof s !== "number";
  }
  return false;
}
