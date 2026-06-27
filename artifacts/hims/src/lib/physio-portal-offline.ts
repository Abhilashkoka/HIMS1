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
import type {
  PhysioPortalHepResponse,
  PhysioPortalMyAppointment,
  PhysioPortalMyAppointmentsResponse,
} from "./physio-portal-api";

const CACHE_PREFIX = "hims-portal-hep-cache:";
const QUEUE_PREFIX = "hims-portal-hep-queue:";
const APPTS_CACHE_PREFIX = "hims-portal-appts-cache:";
const APPTS_QUEUE_PREFIX = "hims-portal-appts-queue:";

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
  /**
   * Task #1199 — the HEP version this submission was prepared
   * against. Sent on every POST so the server can recognise a
   * queued row that survived a programme re-publish, drop it with
   * `HEP_VERSION_STALE`, and email the patient. The frontend cache
   * also carries `hepVersion` separately on the queue envelope for
   * its own client-side pruning, but the wire shape duplicates the
   * field so both sides can independently catch the supersede.
   */
  hepVersion?: number;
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
 * Outcome of a `cacheHepResponse` call.
 *
 * `dropped` is the per-day list of queued submissions thrown away
 * because the cache supersede (v1 → v2) made them stale (Task #1144).
 * Callers feed it straight into `formatRejectedNotice`.
 *
 * `cacheWriteFailed` is `true` when the underlying
 * `localStorage.setItem` for the HEP cache envelope threw — almost
 * always a `QuotaExceededError` on a shared/older Android phone. The
 * page in front of the patient renders fine right now (the response
 * is in memory), but the next time they open the portal with no
 * signal they'll see the generic "this link doesn't seem to work"
 * error instead of their cached programme. The portal surfaces a
 * one-time warning so they can act before they're stranded without
 * signal (Task #1217).
 */
export interface CacheHepResponseResult {
  dropped: RejectedSubmission[];
  cacheWriteFailed: boolean;
}

/**
 * Persist the most recent successful HEP fetch. Always overwrites,
 * which is how a newly-published HEP version invalidates the cache:
 * the next successful online fetch replaces the v1 entry with v2 and
 * any queued submission still tagged v1 is dropped from the queue.
 *
 * Returns `{ dropped, cacheWriteFailed }`:
 *  - `dropped` lists the queued submissions thrown away by a HEP
 *    version supersede so the caller can render the per-day
 *    "couldn't be saved" notice (Task #1144). Same-version re-caches
 *    return `[]` and callers don't need to special-case them.
 *  - `cacheWriteFailed` is `true` when the storage write was
 *    refused (typically `QuotaExceededError`). Reserved as its own
 *    field rather than a synthetic `RejectedSubmission` because the
 *    failure isn't tied to a specific log day — the patient needs a
 *    different warning ("we couldn't save your programme for offline
 *    use") rather than a per-day "your update for X" line
 *    (Task #1217).
 */
export function cacheHepResponse(
  token: string,
  response: PhysioPortalHepResponse,
  now: number = Date.now(),
): CacheHepResponseResult {
  const store = safeStorage();
  if (!store) return { dropped: [], cacheWriteFailed: false };
  const previous = loadCachedHep(token);
  const envelope: CachedHep = {
    schema: 1,
    savedAt: now,
    hepVersion: response.hep.hepVersion,
    response,
  };
  let cacheWriteFailed = false;
  try {
    store.setItem(cacheKey(token), JSON.stringify(envelope));
  } catch {
    // Quota or serialization failure — the live page still renders
    // from the in-memory response, but the next offline open will
    // have no cache to fall back to. Flag it so the caller can warn
    // the patient (Task #1217).
    cacheWriteFailed = true;
  }
  // Drop any queued submission targeting an older HEP version. The
  // therapist has changed the programme, so replaying old completions
  // would be misleading. Surface the dropped entries so the caller
  // can tell the patient *which day(s)* were lost (Task #1144).
  let dropped: RejectedSubmission[] = [];
  if (previous && previous.hepVersion !== response.hep.hepVersion) {
    const droppedEntries = pruneQueueForVersion(token, response.hep.hepVersion);
    dropped = droppedEntries.map((entry) => ({
      id: entry.id,
      logDate: entry.body.logDate,
      // Status 0 = "no server response", this is a client-side drop
      // triggered by a cache supersede, not a server rejection.
      status: 0,
      code: "HEP_VERSION_STALE",
    }));
  }
  return { dropped, cacheWriteFailed };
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

/**
 * Persist the queue. Returns `true` when the write actually landed in
 * storage and `false` when it was swallowed (no storage available, or
 * `setItem` threw — most commonly a `QuotaExceededError` on a phone
 * that's run out of space). Callers in the enqueue path use the
 * `false` return to surface a per-day "couldn't be saved" notice
 * (Task #1198) rather than reassuring the patient that their update
 * was queued when it actually wasn't.
 */
function writeQueue(token: string, queue: QueuedComplianceLog[]): boolean {
  const store = safeStorage();
  if (!store) return false;
  try {
    store.setItem(queueKey(token), JSON.stringify(queue));
    return true;
  } catch {
    return false;
  }
}

/**
 * Result of an attempted enqueue. `entry` is always the entry we
 * tried to persist (so the caller can still optimistically render
 * something if it wants), but `rejected` is non-null when the write
 * was dropped on the floor — typically a `QuotaExceededError` on a
 * device that's run out of storage. Callers feed `rejected` into the
 * same `formatRejectedNotice` path Tasks #1132 and #1144 use so the
 * patient sees *which day* couldn't be saved (Task #1198) instead of
 * the misleading "Saved locally, will sync when online" reassurance
 * that used to fire even when the queue write silently failed.
 */
export interface EnqueueSubmissionResult {
  entry: QueuedComplianceLog;
  rejected: RejectedSubmission | null;
}

/**
 * Add a submission to the queue. If a queued entry already targets the
 * same `logDate`, it is replaced — the most recent attempt for a given
 * day is the one the patient meant, and we don't want a single offline
 * day to balloon into N rows on the server when connectivity returns.
 *
 * Returns `{ entry, rejected }`: `rejected` is non-null when the
 * underlying `localStorage.setItem` threw (almost always a quota
 * error on an older / shared Android phone). In that case the
 * submission is *not* on disk and the queue is left in its previous
 * state, so the caller must surface the per-day notice rather than
 * pretending the entry was saved.
 */
export function enqueueSubmission(
  token: string,
  body: PortalComplianceLogBody,
  hepVersion: number,
  now: number = Date.now(),
): EnqueueSubmissionResult {
  const id = makeId();
  const entry: QueuedComplianceLog = { id, body, hepVersion, queuedAt: now };
  const next = loadQueue(token).filter((e) => e.body.logDate !== body.logDate);
  next.push(entry);
  const persisted = writeQueue(token, next);
  if (!persisted) {
    return {
      entry,
      rejected: {
        id,
        logDate: body.logDate,
        // Status 0 = no server response — this is a client-side drop
        // caused by the browser refusing the localStorage write.
        status: 0,
        code: "STORAGE_FULL",
      },
    };
  }
  return { entry, rejected: null };
}

export function removeFromQueue(token: string, id: string): void {
  const next = loadQueue(token).filter((e) => e.id !== id);
  writeQueue(token, next);
}

export function clearQueue(token: string): void {
  writeQueue(token, []);
}

/**
 * Drop queued submissions that don't match the live HEP version and
 * return the entries that were removed. Callers (currently only
 * `cacheHepResponse`) use the returned list to surface a per-day
 * "couldn't be saved" notice to the patient (Task #1144) — without
 * that the supersede would silently throw away offline work.
 */
function pruneQueueForVersion(
  token: string,
  currentVersion: number,
): QueuedComplianceLog[] {
  const queue = loadQueue(token);
  const dropped: QueuedComplianceLog[] = [];
  const next: QueuedComplianceLog[] = [];
  for (const entry of queue) {
    if (entry.hepVersion === currentVersion) {
      next.push(entry);
    } else {
      dropped.push(entry);
    }
  }
  if (dropped.length > 0) writeQueue(token, next);
  return dropped;
}

/**
 * A queued submission the server rejected with a 4xx. We drop these
 * from the queue (re-trying would be pointless — the server will keep
 * saying no) and surface them so the UI can show a one-time toast
 * explaining that the patient's saved update couldn't be sent.
 */
export interface RejectedSubmission {
  id: string;
  logDate: string;
  status: number;
  code?: string;
  message?: string;
}

/**
 * Patient-language explanation for a known server reason code (Task
 * #1132). Returns `null` for codes we don't have a human translation
 * for — the caller should fall back to a generic "please log it
 * again" message in that case rather than dumping the raw code on
 * the patient.
 *
 * The codes covered here are the ones the public log endpoint
 * (`POST /api/physio/public/hep/:token/log`) can return on a 4xx,
 * plus `HEP_VERSION_STALE` which the offline queue itself surfaces
 * when a programme has been re-published while the patient was
 * disconnected.
 */
export function describeRejectionCode(code: string | undefined): string | null {
  switch (code) {
    case "HEP_VERSION_STALE":
      return "Your physio updated your programme — please log today against the new version.";
    case "HEP_NOT_ACTIVE":
      return "Your physio has paused this programme.";
    case "INVALID_HEP_TOKEN":
      return "Your programme link has expired or been replaced — please ask your physio for a new one.";
    case "INVALID_BODY":
    case "PORTAL_LOG_INVALID":
      return "Some of the values didn't pass the server's checks — please re-enter today's update.";
    case "STORAGE_FULL":
      // Surfaced by enqueueSubmission when localStorage.setItem throws
      // (typically a QuotaExceededError on a shared/older Android phone
      // — Task #1198). Without this the patient sees the same "Saved
      // locally, will sync when online" reassurance as a normal queue
      // and has no idea their day was actually dropped.
      return "Your phone's storage is full — try freeing some space or use a different device.";
    default:
      return null;
  }
}

/**
 * Render a `YYYY-MM-DD` log date in the patient-friendly form used in
 * the rejected-update notice — "today" / "yesterday" when relevant,
 * otherwise a short "Mon 4 May" style label. Falls back to the raw
 * string if the input isn't a parseable date so we never show a
 * blank notice.
 */
export function formatRejectedDate(logDate: string, today: Date = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(logDate);
  if (!m) return logDate;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getFullYear() !== y ||
    dt.getMonth() !== mo - 1 ||
    dt.getDate() !== d
  ) {
    return logDate;
  }
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  if (logDate === todayKey) return "today";
  const yest = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const yestKey = `${yest.getFullYear()}-${String(yest.getMonth() + 1).padStart(2, "0")}-${String(yest.getDate()).padStart(2, "0")}`;
  if (logDate === yestKey) return "yesterday";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(dt);
  } catch {
    return logDate;
  }
}

/**
 * Build the patient-facing notice for one or more queued
 * submissions the server rejected (Task #1132). Each rejection
 * becomes its own line so the patient knows *which day* was lost
 * and *why* — without that detail the previous "1 saved update
 * couldn't be synced" toast left them guessing which day to
 * re-enter after several offline days on the bus.
 */
export function formatRejectedNotice(
  rejected: RejectedSubmission[],
  today: Date = new Date(),
): string[] {
  return rejected.map((r) => {
    const dateStr = formatRejectedDate(r.logDate, today);
    const reason = describeRejectionCode(r.code);
    const head = `Your update for ${dateStr} couldn't be saved.`;
    return reason ? `${head} ${reason}` : `${head} Please log it again.`;
  });
}

export interface FlushQueueResult {
  sent: number;
  failed: number;
  /** Entries dropped because the server returned a 4xx response. */
  rejected: RejectedSubmission[];
  remaining: number;
}

/**
 * Returns the `queuedAt` of the oldest entry in the queue, or `null`
 * if the queue is empty. Used by the offline banner to render
 * "oldest update Xm ago" so a stuck queue is visible to the patient.
 */
export function getOldestQueuedAt(token: string): number | null {
  const q = loadQueue(token);
  if (q.length === 0) return null;
  let oldest = q[0].queuedAt;
  for (const e of q) if (e.queuedAt < oldest) oldest = e.queuedAt;
  return oldest;
}

/**
 * True when the error came back with a 4xx status. These are
 * permanent rejections from the server's point of view (bad token,
 * stale HEP version, validation failure) so we should drop the
 * queued entry rather than retry it forever — see Task #1116.
 *
 * 5xx is *not* treated as a permanent rejection: those are usually
 * transient and the patient's submission deserves another chance on
 * the next reconnect, so the loop still stops on a 5xx like before.
 */
export function is4xxRejection(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if (!("status" in err)) return false;
  const s = (err as { status: unknown }).status;
  return typeof s === "number" && s >= 400 && s < 500;
}

/**
 * Replay every queued submission in queued-at order. Each submission
 * is sent through the caller-supplied `send` function so the portal
 * can use its existing `physioPortalPost` helper (and unit tests can
 * pass a stub).
 *
 *  - Success → drop the entry, continue to the next.
 *  - 4xx response → drop the entry, record it in `rejected`, and
 *    continue to the next. The server will never accept this
 *    submission, so retrying it forever would block every later
 *    queued update behind it (Task #1116).
 *  - Anything else (network error, 5xx, …) → keep the entry, stop
 *    the loop, and let the next reconnect / "Try now" tap retry.
 */
export async function flushQueue(
  token: string,
  send: (body: PortalComplianceLogBody) => Promise<unknown>,
): Promise<FlushQueueResult> {
  const queue = loadQueue(token).slice().sort((a, b) => a.queuedAt - b.queuedAt);
  let sent = 0;
  let failed = 0;
  const rejected: RejectedSubmission[] = [];
  for (const entry of queue) {
    try {
      // Task #1199 — replays must carry the HEP version they were
      // prepared against on the wire so the server can spot a stale
      // row that survived a re-publish (the client-side prune in
      // `cacheHepResponse` is best-effort, e.g. the cache may have
      // been evicted) and email the patient. We always favour the
      // entry's own `hepVersion` over anything the caller may have
      // baked into the body.
      await send({ ...entry.body, hepVersion: entry.hepVersion });
      removeFromQueue(token, entry.id);
      sent += 1;
    } catch (e) {
      if (is4xxRejection(e)) {
        removeFromQueue(token, entry.id);
        const er = e as { status: number; code?: string; message?: string };
        rejected.push({
          id: entry.id,
          logDate: entry.body.logDate,
          status: er.status,
          code: er.code,
          message: er.message,
        });
        continue;
      }
      failed += 1;
      break;
    }
  }
  return { sent, failed, rejected, remaining: loadQueue(token).length };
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

/* ── Appointments cache + queue (Task #1130) ─────────────────────── */

/**
 * The sister page at `/physio/portal/appointments/:token` needs the
 * exact same outage protection the HEP portal got in Task #1079: a
 * patient who taps "See and confirm your appointments" from the HEP
 * portal must still see their list — and still be able to confirm or
 * ask for a reschedule — when the network drops out on the bus.
 *
 * The shape mirrors the HEP cache/queue:
 *   - `cacheAppointments` / `loadCachedAppointments` keep the most
 *     recent successful GET so the next offline mount can render
 *     from disk.
 *   - `enqueueAppointmentAction` records a confirm or reschedule
 *     intent, deduped per (apptId, kind) so a panicked double-tap
 *     doesn't fire two POSTs once we reconnect.
 *   - `flushAppointmentQueue` replays in queued-at order, drops 4xx
 *     rejections (same Task #1116 reasoning as the HEP queue), and
 *     stops on transient errors so the next reconnect can finish
 *     the job.
 *
 * Appointments do not have a "version" the way HEPs do — the server
 * is the source of truth and there's no equivalent invalidation
 * trigger — so the cache is just last-write-wins with no version
 * field on the envelope.
 */

interface CachedAppointments {
  schema: 1;
  savedAt: number;
  response: PhysioPortalMyAppointmentsResponse;
}

export type QueuedAppointmentAction =
  | { kind: "confirm"; apptId: number }
  | { kind: "reschedule"; apptId: number; reason?: string };

export interface QueuedAppointmentEntry {
  id: string;
  action: QueuedAppointmentAction;
  /** ms epoch — used for ordering and the "queued Xm ago" banner hint. */
  queuedAt: number;
}

function apptsCacheKey(token: string): string {
  return `${APPTS_CACHE_PREFIX}${token}`;
}

function apptsQueueKey(token: string): string {
  return `${APPTS_QUEUE_PREFIX}${token}`;
}

/**
 * Outcome of a `cacheAppointments` call.
 *
 * `cacheWriteFailed` is `true` when the underlying
 * `localStorage.setItem` for the appointments cache envelope threw —
 * almost always a `QuotaExceededError` on a shared/older Android
 * phone. The page in front of the patient renders fine right now (the
 * response is in memory), but the next time they open the portal with
 * no signal they'll see the generic "this link doesn't seem to work"
 * error instead of their cached appointment list. The portal surfaces
 * a one-time warning so they can act before they're stranded without
 * signal — mirrors the HEP cache's Task #1217 contract.
 */
export interface CacheAppointmentsResult {
  cacheWriteFailed: boolean;
}

/**
 * Persist the most recent successful appointments GET so a later
 * offline mount can render the list from disk. Always overwrites
 * (last-write-wins) — appointments have no version the way HEPs do.
 *
 * Returns `{ cacheWriteFailed }`: `true` when the storage write was
 * refused (typically `QuotaExceededError`). The live page still
 * renders from the in-memory response, but the next offline open will
 * have no cache to fall back to, so the caller surfaces a one-time
 * warning to the patient (mirrors `cacheHepResponse`, Task #1217).
 */
export function cacheAppointments(
  token: string,
  response: PhysioPortalMyAppointmentsResponse,
  now: number = Date.now(),
): CacheAppointmentsResult {
  const store = safeStorage();
  if (!store) return { cacheWriteFailed: false };
  const envelope: CachedAppointments = { schema: 1, savedAt: now, response };
  try {
    store.setItem(apptsCacheKey(token), JSON.stringify(envelope));
  } catch {
    // Quota or serialization failure — the live page still renders
    // from the in-memory response, but the next offline open will
    // have no cache to fall back to. Flag it so the caller can warn
    // the patient (mirrors cacheHepResponse, Task #1217).
    return { cacheWriteFailed: true };
  }
  return { cacheWriteFailed: false };
}

export function loadCachedAppointments(
  token: string,
): { savedAt: number; response: PhysioPortalMyAppointmentsResponse } | null {
  const store = safeStorage();
  if (!store) return null;
  const raw = store.getItem(apptsCacheKey(token));
  if (!raw) return null;
  try {
    const env = JSON.parse(raw) as CachedAppointments;
    if (!env || env.schema !== 1 || !env.response) return null;
    return { savedAt: env.savedAt, response: env.response };
  } catch {
    return null;
  }
}

export function clearCachedAppointments(token: string): void {
  const store = safeStorage();
  if (!store) return;
  try {
    store.removeItem(apptsCacheKey(token));
  } catch {
    /* ignore */
  }
}

export function loadAppointmentQueue(token: string): QueuedAppointmentEntry[] {
  const store = safeStorage();
  if (!store) return [];
  const raw = store.getItem(apptsQueueKey(token));
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (e): e is QueuedAppointmentEntry =>
        !!e &&
        typeof e.id === "string" &&
        typeof e.queuedAt === "number" &&
        !!e.action &&
        typeof e.action.apptId === "number" &&
        (e.action.kind === "confirm" || e.action.kind === "reschedule"),
    );
  } catch {
    return [];
  }
}

/**
 * Persist the appointment queue. Returns `true` when the write
 * actually landed in storage and `false` when it was swallowed (no
 * storage available, or `setItem` threw — most commonly a
 * `QuotaExceededError` on a phone that's run out of space). Mirrors
 * `writeQueue` for the HEP queue (Task #1198) so the enqueue path
 * can surface a per-action "couldn't be saved" notice instead of
 * reassuring the patient that their confirm/reschedule was queued
 * when it actually wasn't (Task #1216).
 */
function writeAppointmentQueue(
  token: string,
  queue: QueuedAppointmentEntry[],
): boolean {
  const store = safeStorage();
  if (!store) return false;
  try {
    store.setItem(apptsQueueKey(token), JSON.stringify(queue));
    return true;
  } catch {
    return false;
  }
}

/**
 * Result of an attempted enqueue. `entry` is always the entry we
 * tried to persist, but `rejected` is non-null when the write was
 * dropped on the floor — typically a `QuotaExceededError` on a
 * device that's run out of storage. Callers feed `rejected` into
 * the same `formatRejectedAppointmentNotice` path Task #1183 uses
 * so the patient sees *which session* couldn't be saved (Task
 * #1216) instead of the misleading "Saved locally, will sync when
 * online" reassurance that used to fire even when the queue write
 * silently failed.
 */
export interface EnqueueAppointmentActionResult {
  entry: QueuedAppointmentEntry;
  rejected: RejectedAppointmentAction | null;
}

/**
 * Append (or replace) a queued action. We dedupe by `(apptId, kind)`
 * so a patient who taps "I'll be there" twice in rapid succession
 * still produces a single POST on reconnect — and a fresh reschedule
 * reason replaces an earlier one for the same appointment.
 *
 * Returns `{ entry, rejected }`: `rejected` is non-null when the
 * underlying `localStorage.setItem` threw (almost always a quota
 * error on an older / shared Android phone). In that case the
 * action is *not* on disk and the queue is left in its previous
 * state, so the caller must surface the per-action notice rather
 * than pretending the confirm/reschedule was saved.
 */
export function enqueueAppointmentAction(
  token: string,
  action: QueuedAppointmentAction,
  now: number = Date.now(),
): EnqueueAppointmentActionResult {
  const id = makeId();
  const entry: QueuedAppointmentEntry = { id, action, queuedAt: now };
  const next = loadAppointmentQueue(token).filter(
    (e) => !(e.action.apptId === action.apptId && e.action.kind === action.kind),
  );
  next.push(entry);
  const persisted = writeAppointmentQueue(token, next);
  if (!persisted) {
    return {
      entry,
      rejected: {
        id,
        apptId: action.apptId,
        kind: action.kind,
        // Status 0 = no server response — this is a client-side drop
        // caused by the browser refusing the localStorage write.
        status: 0,
        code: "STORAGE_FULL",
      },
    };
  }
  return { entry, rejected: null };
}

export function removeFromAppointmentQueue(token: string, id: string): void {
  const next = loadAppointmentQueue(token).filter((e) => e.id !== id);
  writeAppointmentQueue(token, next);
}

export function clearAppointmentQueue(token: string): void {
  writeAppointmentQueue(token, []);
}

export function getOldestAppointmentQueuedAt(token: string): number | null {
  const q = loadAppointmentQueue(token);
  if (q.length === 0) return null;
  let oldest = q[0].queuedAt;
  for (const e of q) if (e.queuedAt < oldest) oldest = e.queuedAt;
  return oldest;
}

/**
 * One rejected appointment action — same shape and intent as
 * `RejectedSubmission` for the HEP queue but tagged with the action
 * kind / appointment id so the UI can name the right thing.
 */
export interface RejectedAppointmentAction {
  id: string;
  apptId: number;
  kind: "confirm" | "reschedule";
  status: number;
  code?: string;
  message?: string;
}

export interface FlushAppointmentQueueResult {
  sent: number;
  failed: number;
  rejected: RejectedAppointmentAction[];
  remaining: number;
  /** Appointment rows the server returned for successfully replayed actions. */
  applied: PhysioPortalMyAppointment[];
}

/**
 * Patient-language explanation for a known server reason code on a
 * rejected appointment action (Task #1183). Returns `null` for codes
 * we don't have a translation for so the caller falls back to a
 * generic "please try again" line rather than dumping the raw code
 * on the patient.
 *
 * Mirrors `describeRejectionCode` for the HEP queue but covers the
 * codes the appointment endpoints
 * (`POST /api/physio/public/my-appointments/:token/:apptId/confirm`
 * and `.../reschedule`) can return on a 4xx — most commonly when the
 * appointment moved to a non-scheduled status (cancelled, completed)
 * while the patient was offline.
 */
export function describeAppointmentRejectionCode(
  code: string | undefined,
): string | null {
  switch (code) {
    case "APPT_NOT_CONFIRMABLE":
      return "This session has changed since you tapped — please check the latest list and confirm again if it's still on.";
    case "APPT_NOT_RESCHEDULABLE":
      return "This session can't be rescheduled here anymore — please call the clinic.";
    case "APPT_NOT_FOUND":
      return "This session is no longer on your list — your clinic may have cancelled or moved it.";
    case "INVALID_HEP_TOKEN":
      return "Your appointments link has expired or been replaced — please ask your physio for a new one.";
    case "STORAGE_FULL":
      // Surfaced by enqueueAppointmentAction when localStorage.setItem
      // throws (typically a QuotaExceededError on a shared/older
      // Android phone — Task #1216). Without this the patient sees
      // the same "Saved locally, will sync when online" reassurance
      // as a normal queue and has no idea their tap was actually
      // dropped — they'd show up to the appointment thinking they
      // confirmed when they hadn't. Reuses the same patient-language
      // wording as `describeRejectionCode` for the HEP queue (Task
      // #1198) so both surfaces tell the patient the same thing.
      return "Your phone's storage is full — try freeing some space or use a different device.";
    default:
      return null;
  }
}

/**
 * Render an appointment's `HH:MM[:SS]` start time as a 12-hour
 * "10:00 AM" label. Falls back to the raw input if the shape isn't
 * what we expect so we never strand the patient with a blank label.
 */
function formatRejectedTime(t: string): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(t);
  if (!m) return t;
  const h = Number(m[1]);
  const mm = m[2];
  const am = h < 12;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mm} ${am ? "AM" : "PM"}`;
}

/**
 * Build the patient-facing notice for one or more queued appointment
 * actions the server rejected (Task #1183). Each rejection becomes
 * its own line that names *which* appointment was lost — date and
 * (when known) start time — and *why* in patient language. Without
 * this detail a patient who queued confirms / reschedules for
 * several upcoming sessions over a multi-day outage had no way to
 * tell which row to re-tap.
 *
 * `appointments` is the union of upcoming + past from the latest
 * cached or fetched `PhysioPortalMyAppointmentsResponse`. When the
 * appointment is no longer in either list (e.g. the server dropped
 * it entirely) we fall back to "your session" rather than leaving a
 * blank — the reason code usually carries enough context on its own.
 */
export function formatRejectedAppointmentNotice(
  rejected: RejectedAppointmentAction[],
  appointments: PhysioPortalMyAppointment[],
  today: Date = new Date(),
): string[] {
  return rejected.map((r) => {
    const verb = r.kind === "confirm" ? "confirm" : "reschedule";
    const appt = appointments.find((a) => a.id === r.apptId);
    let when = "your session";
    if (appt && appt.appointmentDate) {
      const dateStr = formatRejectedDate(appt.appointmentDate, today);
      const timeStr = appt.startTime ? formatRejectedTime(appt.startTime) : null;
      when = timeStr
        ? `your session on ${dateStr} at ${timeStr}`
        : `your session on ${dateStr}`;
    }
    const head = `Your request to ${verb} ${when} couldn't be saved.`;
    const reason = describeAppointmentRejectionCode(r.code);
    return reason ? `${head} ${reason}` : `${head} Please try again.`;
  });
}

/**
 * Replay every queued appointment action in queued-at order. Mirrors
 * `flushQueue` for HEP submissions:
 *  - success → drop the entry, record the returned appointment so
 *    the UI can refresh the row in place.
 *  - 4xx → drop the entry, record the rejection so the UI can name
 *    the lost action (Task #1116).
 *  - anything else (network, 5xx) → keep the entry, stop the loop.
 */
export async function flushAppointmentQueue(
  token: string,
  send: (
    action: QueuedAppointmentAction,
  ) => Promise<{ appointment: PhysioPortalMyAppointment }>,
): Promise<FlushAppointmentQueueResult> {
  const queue = loadAppointmentQueue(token).slice().sort((a, b) => a.queuedAt - b.queuedAt);
  let sent = 0;
  let failed = 0;
  const rejected: RejectedAppointmentAction[] = [];
  const applied: PhysioPortalMyAppointment[] = [];
  for (const entry of queue) {
    try {
      const r = await send(entry.action);
      removeFromAppointmentQueue(token, entry.id);
      if (r && r.appointment) applied.push(r.appointment);
      sent += 1;
    } catch (e) {
      if (is4xxRejection(e)) {
        removeFromAppointmentQueue(token, entry.id);
        const er = e as { status: number; code?: string; message?: string };
        rejected.push({
          id: entry.id,
          apptId: entry.action.apptId,
          kind: entry.action.kind,
          status: er.status,
          code: er.code,
          message: er.message,
        });
        continue;
      }
      failed += 1;
      break;
    }
  }
  return {
    sent,
    failed,
    rejected,
    remaining: loadAppointmentQueue(token).length,
    applied,
  };
}
