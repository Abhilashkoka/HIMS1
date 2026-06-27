import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  cacheAppointments,
  cacheHepResponse,
  clearAppointmentQueue,
  clearCachedAppointments,
  clearCachedHep,
  clearQueue,
  describeAppointmentRejectionCode,
  describeRejectionCode,
  enqueueAppointmentAction,
  enqueueSubmission,
  flushAppointmentQueue,
  flushQueue,
  formatRejectedAppointmentNotice,
  formatRejectedDate,
  formatRejectedNotice,
  getOldestAppointmentQueuedAt,
  getOldestQueuedAt,
  is4xxRejection,
  isLikelyOffline,
  isNetworkFailure,
  loadAppointmentQueue,
  loadCachedAppointments,
  loadCachedHep,
  loadQueue,
  removeFromAppointmentQueue,
  removeFromQueue,
  type PortalComplianceLogBody,
  type QueuedAppointmentAction,
  type RejectedAppointmentAction,
  type RejectedSubmission,
} from "../physio-portal-offline";
import type {
  PhysioPortalHepResponse,
  PhysioPortalMyAppointment,
  PhysioPortalMyAppointmentsResponse,
} from "../physio-portal-api";

/**
 * Task #1079 contract tests. These pin the three behaviours the
 * patient portal relies on to stay usable without signal:
 *
 *  1. The HEP response is cached on every successful fetch and is
 *     dropped (along with stale queued submissions) when the
 *     therapist publishes a new HEP version.
 *  2. Daily compliance submissions queue per-day, replay in order,
 *     and stop on first failure so they survive a still-offline
 *     reconnect.
 *  3. `isNetworkFailure` keeps server errors (which should surface)
 *     out of the offline fallback path.
 */

const TOKEN = "tok-abc";

function makeResponse(version = 1): PhysioPortalHepResponse {
  return {
    hep: {
      id: 7,
      hepName: "Knee rehab",
      hepVersion: version,
      hepStatus: "active",
      issuedDate: "2026-05-01",
      validUntil: "2026-06-01",
      overallFrequency: "daily",
      specialInstructions: null,
    },
    patient: { firstName: "Sam" },
    exercises: [
      {
        id: 101,
        hepId: 7,
        exerciseLibraryId: null,
        exerciseName: "Quad set",
        description: null,
        sets: 3,
        reps: 10,
        holdSeconds: 5,
        frequencyPerDay: 1,
        restBetweenSets: 30,
        bodyPosition: null,
        equipmentNeeded: null,
        imageUrl: null,
        videoUrl: null,
        therapistNotes: null,
        painLimit: null,
        displayOrder: 1,
        createdAt: "2026-05-01T00:00:00.000Z",
      },
    ],
    recentLogs: [],
  };
}

function makeBody(logDate: string, overrides: Partial<PortalComplianceLogBody> = {}): PortalComplianceLogBody {
  return {
    overallCompliance: "done",
    exercisesCompleted: { "101": true, painScore: 2 },
    painScore: 2,
    patientNotes: undefined,
    logDate,
    ...overrides,
  };
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("HEP response cache", () => {
  it("returns null when nothing has been cached for this token", () => {
    expect(loadCachedHep(TOKEN)).toBeNull();
  });

  it("round-trips a fetched response so the page can render offline", () => {
    const r = makeResponse(2);
    cacheHepResponse(TOKEN, r, 1_700_000_000_000);
    const cached = loadCachedHep(TOKEN);
    expect(cached).not.toBeNull();
    expect(cached!.hepVersion).toBe(2);
    expect(cached!.savedAt).toBe(1_700_000_000_000);
    expect(cached!.response.hep.hepName).toBe("Knee rehab");
    expect(cached!.response.exercises).toHaveLength(1);
  });

  it("scopes cache by token so two patients in the same browser don't collide", () => {
    cacheHepResponse("alice", makeResponse(1));
    cacheHepResponse("bob", { ...makeResponse(9), hep: { ...makeResponse(9).hep, hepName: "Bob's HEP" } });
    expect(loadCachedHep("alice")!.hepVersion).toBe(1);
    expect(loadCachedHep("bob")!.response.hep.hepName).toBe("Bob's HEP");
  });

  it("ignores corrupt cache entries instead of throwing", () => {
    window.localStorage.setItem(`hims-portal-hep-cache:${TOKEN}`, "{not json");
    expect(loadCachedHep(TOKEN)).toBeNull();
  });

  it("clearCachedHep removes the entry", () => {
    cacheHepResponse(TOKEN, makeResponse(1));
    clearCachedHep(TOKEN);
    expect(loadCachedHep(TOKEN)).toBeNull();
  });

  it("dropping a stale HEP version also drops queued submissions tagged with the old version", () => {
    cacheHepResponse(TOKEN, makeResponse(1));
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1);
    expect(loadQueue(TOKEN)).toHaveLength(1);

    // Therapist publishes v2 — next online fetch overwrites the cache.
    cacheHepResponse(TOKEN, makeResponse(2));

    expect(loadCachedHep(TOKEN)!.hepVersion).toBe(2);
    expect(loadQueue(TOKEN)).toEqual([]);
  });

  it("re-caching the same HEP version preserves queued submissions for that version", () => {
    cacheHepResponse(TOKEN, makeResponse(3));
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 3);
    const { dropped, cacheWriteFailed } = cacheHepResponse(TOKEN, makeResponse(3));
    expect(loadQueue(TOKEN)).toHaveLength(1);
    // Same-version recache must not surface a "couldn't be saved"
    // notice — nothing was actually dropped (Task #1144).
    expect(dropped).toEqual([]);
    // Cache write succeeded so no Task #1217 warning either.
    expect(cacheWriteFailed).toBe(false);
  });

  /**
   * Task #1144 — the supersede path used to silently throw away
   * every queued offline submission tagged with the old HEP
   * version. cacheHepResponse now hands those entries back to the
   * caller as RejectedSubmission rows so the portal can render the
   * same per-day "Your update for X couldn't be saved" notice that
   * the 4xx flush path (Task #1132) introduced.
   */
  it("returns the dropped queued submissions when a new HEP version supersedes the cached one (Task #1144)", () => {
    cacheHepResponse(TOKEN, makeResponse(1));
    enqueueSubmission(TOKEN, makeBody("2026-05-03"), 1, 100);
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1, 200);

    const { dropped } = cacheHepResponse(TOKEN, makeResponse(2));

    expect(dropped).toHaveLength(2);
    expect(dropped.map((d) => d.logDate).sort()).toEqual([
      "2026-05-03",
      "2026-05-04",
    ]);
    // Code is HEP_VERSION_STALE so the existing describeRejectionCode
    // translation ("Your physio updated your programme…") kicks in
    // and the patient sees the right reason.
    for (const r of dropped) {
      expect(r.code).toBe("HEP_VERSION_STALE");
      // Status is 0 because this is a client-side drop, not a server
      // response — there is no HTTP status to report.
      expect(r.status).toBe(0);
      expect(r.id).toMatch(/.+/);
    }
    expect(loadQueue(TOKEN)).toEqual([]);
  });

  it("returns only the entries actually dropped — same-version queue items survive", () => {
    cacheHepResponse(TOKEN, makeResponse(1));
    enqueueSubmission(TOKEN, makeBody("2026-05-03"), 1);
    // A queued entry already tagged for v2 (e.g. tab refreshed
    // mid-publish) should not be dropped when v2 lands.
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 2);

    const { dropped } = cacheHepResponse(TOKEN, makeResponse(2));

    expect(dropped.map((d) => d.logDate)).toEqual(["2026-05-03"]);
    expect(loadQueue(TOKEN).map((e) => e.body.logDate)).toEqual(["2026-05-04"]);
  });

  it("returns an empty array when nothing was previously cached so a first-ever fetch is a no-op", () => {
    enqueueSubmission(TOKEN, makeBody("2026-05-03"), 7);
    const { dropped } = cacheHepResponse(TOKEN, makeResponse(7));
    expect(dropped).toEqual([]);
    // First-ever cache write must not nuke a queue we just enqueued
    // (the patient may have queued before the first successful fetch).
    expect(loadQueue(TOKEN)).toHaveLength(1);
  });

  /**
   * Task #1217 — when the patient's phone is full, the
   * `localStorage.setItem` for the HEP cache envelope throws (almost
   * always `QuotaExceededError`). Before this task we silently
   * swallowed it and the page rendered fine — but the *next* time
   * the patient opened the portal without signal they'd see the
   * generic "this link doesn't seem to work" error instead of their
   * cached programme. `cacheHepResponse` now flags the failure on
   * the result so the portal can warn them up-front.
   */
  describe("cache write quota failures (Task #1217)", () => {
    function stubQuotaFailureOnCacheWrites(): void {
      // Only fail the HEP cache key — leave queue writes etc.
      // alone so this test exercises the cache-write path in
      // isolation.
      const real = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key === `hims-portal-hep-cache:${TOKEN}`) {
          throw new DOMException(
            "The quota has been exceeded.",
            "QuotaExceededError",
          );
        }
        return real.call(this, key, value);
      });
    }

    it("flags cacheWriteFailed: true when localStorage.setItem throws on the cache key", () => {
      stubQuotaFailureOnCacheWrites();

      const result = cacheHepResponse(TOKEN, makeResponse(1));

      expect(result.cacheWriteFailed).toBe(true);
      // Nothing was actually persisted, so a follow-up read returns
      // null — the patient genuinely has no offline copy.
      expect(loadCachedHep(TOKEN)).toBeNull();
      // No supersede happened (nothing was previously cached) so
      // there is no per-day drop list either.
      expect(result.dropped).toEqual([]);
    });

    it("flags cacheWriteFailed: false on a successful cache write so callers don't false-positive", () => {
      const result = cacheHepResponse(TOKEN, makeResponse(1));
      expect(result.cacheWriteFailed).toBe(false);
      expect(loadCachedHep(TOKEN)).not.toBeNull();
    });

    it("still drops superseded queue entries even when the cache write itself failed", () => {
      // Patient is holding a v1 cache + a v1-tagged queued entry.
      // Server now returns v2. The cache write for v2 fails (full
      // disk), but we must still prune the now-stale queue entry —
      // otherwise a later flush would POST it against v2 and the
      // server would reject it.
      cacheHepResponse(TOKEN, makeResponse(1));
      enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1);

      stubQuotaFailureOnCacheWrites();

      const result = cacheHepResponse(TOKEN, makeResponse(2));
      expect(result.cacheWriteFailed).toBe(true);
      expect(result.dropped).toHaveLength(1);
      expect(result.dropped[0].code).toBe("HEP_VERSION_STALE");
      expect(loadQueue(TOKEN)).toEqual([]);
    });
  });

  it("dropped entries flow through formatRejectedNotice so they render as patient-language lines", () => {
    cacheHepResponse(TOKEN, makeResponse(1));
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1);

    const { dropped } = cacheHepResponse(TOKEN, makeResponse(2));
    const lines = formatRejectedNotice(dropped, new Date(2026, 4, 10));

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Your update for Mon 4 May couldn't be saved/);
    expect(lines[0]).toMatch(/updated your programme/i);
  });
});

describe("compliance submission queue", () => {
  it("enqueueSubmission appends a queued entry with id, queuedAt and version", () => {
    const result = enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1, 1_700_000_000_000);
    expect(result.entry.id).toMatch(/.+/);
    expect(result.entry.queuedAt).toBe(1_700_000_000_000);
    expect(result.entry.hepVersion).toBe(1);
    // A normal enqueue persisted cleanly — no rejection to surface.
    expect(result.rejected).toBeNull();
    expect(loadQueue(TOKEN)).toHaveLength(1);
  });

  it("a second submission for the same day replaces the first (only the latest attempt survives)", () => {
    enqueueSubmission(TOKEN, makeBody("2026-05-04", { patientNotes: "first" }), 1);
    enqueueSubmission(TOKEN, makeBody("2026-05-04", { patientNotes: "second" }), 1);
    const q = loadQueue(TOKEN);
    expect(q).toHaveLength(1);
    expect(q[0].body.patientNotes).toBe("second");
  });

  it("submissions for different days both stay in the queue", () => {
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1);
    enqueueSubmission(TOKEN, makeBody("2026-05-05"), 1);
    expect(loadQueue(TOKEN).map((e) => e.body.logDate)).toEqual([
      "2026-05-04",
      "2026-05-05",
    ]);
  });

  it("removeFromQueue / clearQueue work as expected", () => {
    const a = enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1);
    enqueueSubmission(TOKEN, makeBody("2026-05-05"), 1);
    removeFromQueue(TOKEN, a.entry.id);
    expect(loadQueue(TOKEN).map((e) => e.body.logDate)).toEqual(["2026-05-05"]);
    clearQueue(TOKEN);
    expect(loadQueue(TOKEN)).toEqual([]);
  });

  it("loadQueue returns [] when storage holds garbage", () => {
    window.localStorage.setItem(`hims-portal-hep-queue:${TOKEN}`, "{not json");
    expect(loadQueue(TOKEN)).toEqual([]);
  });

  /**
   * Task #1198 — when the device's localStorage is full, the
   * `setItem` inside `writeQueue` throws (`QuotaExceededError` on
   * shared/older Android phones). Before this task we silently
   * swallowed the error, leaving the patient with the same "Saved
   * locally, will sync when online" reassurance Task #1144 was meant
   * to fix. Now we surface the un-persisted entry so the caller can
   * render the per-day "couldn't be saved" notice with a quota-
   * specific reason line.
   */
  describe("quota failures (Task #1198)", () => {
    function stubQuotaFailureOnQueueWrites(): void {
      // We only stub setItem for the queue key — leaving other keys
      // (e.g. the HEP cache, used by setup) untouched so the test
      // exercises the enqueue path in isolation.
      const real = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key === `hims-portal-hep-queue:${TOKEN}`) {
          const err = new DOMException(
            "The quota has been exceeded.",
            "QuotaExceededError",
          );
          throw err;
        }
        return real.call(this, key, value);
      });
    }

    it("returns the un-persisted entry as a STORAGE_FULL rejection when the queue write throws", () => {
      stubQuotaFailureOnQueueWrites();

      const result = enqueueSubmission(
        TOKEN,
        makeBody("2026-05-04"),
        1,
        1_700_000_000_000,
      );

      expect(result.entry.body.logDate).toBe("2026-05-04");
      expect(result.entry.id).toMatch(/.+/);
      expect(result.rejected).not.toBeNull();
      expect(result.rejected).toMatchObject({
        id: result.entry.id,
        logDate: "2026-05-04",
        // Status 0 = client-side drop, no server response.
        status: 0,
        code: "STORAGE_FULL",
      });
      // The queue genuinely doesn't have the entry — we mustn't
      // pretend it was saved.
      expect(loadQueue(TOKEN)).toEqual([]);
    });

    it("still returns rejected: null on a successful enqueue (no false positives)", () => {
      const result = enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1, 100);
      expect(result.rejected).toBeNull();
      expect(loadQueue(TOKEN)).toHaveLength(1);
    });

    it("the rejection flows through formatRejectedNotice as a patient-language line that names the day and the reason", () => {
      stubQuotaFailureOnQueueWrites();

      const result = enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1);
      expect(result.rejected).not.toBeNull();
      const lines = formatRejectedNotice([result.rejected!], new Date(2026, 4, 10));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/Your update for Mon 4 May couldn't be saved/);
      expect(lines[0]).toMatch(/storage is full/i);
      expect(lines[0]).toMatch(/freeing some space/i);
      expect(lines[0]).toMatch(/different device/i);
    });
  });
});

describe("flushQueue", () => {
  it("sends each queued submission in queued-at order and removes successes", async () => {
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1, 100);
    enqueueSubmission(TOKEN, makeBody("2026-05-05"), 1, 200);
    const send = vi.fn(async () => ({ ok: true }));

    const result = await flushQueue(TOKEN, send);

    expect(result.sent).toBe(2);
    expect(result.failed).toBe(0);
    expect(result.remaining).toBe(0);
    expect(send.mock.calls.map((c) => (c[0] as PortalComplianceLogBody).logDate)).toEqual([
      "2026-05-04",
      "2026-05-05",
    ]);
    expect(loadQueue(TOKEN)).toEqual([]);
  });

  it("stops on first failure and keeps the rest queued for the next reconnect", async () => {
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1, 100);
    enqueueSubmission(TOKEN, makeBody("2026-05-05"), 1, 200);
    const send = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(Object.assign(new Error("boom"), { status: undefined }));

    const result = await flushQueue(TOKEN, send);

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.rejected).toEqual([]);
    expect(result.remaining).toBe(1);
    expect(loadQueue(TOKEN).map((e) => e.body.logDate)).toEqual(["2026-05-05"]);
  });

  it("returns a no-op result when the queue is empty", async () => {
    const send = vi.fn();
    const result = await flushQueue(TOKEN, send);
    expect(result).toEqual({ sent: 0, failed: 0, rejected: [], remaining: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it("drops a 4xx-rejected entry instead of retrying it forever, and continues with the rest (Task #1116)", async () => {
    // Two queued days. The first one is bad data the server will
    // permanently reject (e.g. validation failed); the second is
    // fine. Without the 4xx-drop behaviour the bad entry would
    // block every later entry behind it on every reconnect.
    enqueueSubmission(TOKEN, makeBody("2026-05-04", { patientNotes: "bad" }), 1, 100);
    enqueueSubmission(TOKEN, makeBody("2026-05-05"), 1, 200);
    const send = vi
      .fn()
      .mockRejectedValueOnce({ status: 400, code: "PORTAL_LOG_INVALID", message: "no good" })
      .mockResolvedValueOnce({ ok: true });

    const result = await flushQueue(TOKEN, send);

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]).toMatchObject({
      logDate: "2026-05-04",
      status: 400,
      code: "PORTAL_LOG_INVALID",
    });
    expect(result.remaining).toBe(0);
    expect(loadQueue(TOKEN)).toEqual([]);
  });

  it("treats 5xx as transient: keeps the entry queued and stops the loop (Task #1116)", async () => {
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1, 100);
    enqueueSubmission(TOKEN, makeBody("2026-05-05"), 1, 200);
    const send = vi
      .fn()
      .mockRejectedValueOnce({ status: 503, code: "UPSTREAM_DOWN" });

    const result = await flushQueue(TOKEN, send);

    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.rejected).toEqual([]);
    expect(result.remaining).toBe(2);
    expect(loadQueue(TOKEN).map((e) => e.body.logDate)).toEqual([
      "2026-05-04",
      "2026-05-05",
    ]);
    // We stop after the first non-4xx failure so we don't spam a
    // brittle server.
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a single stuck 4xx entry is dropped so the queue empties on the next manual retry (Task #1116)", async () => {
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1, 100);
    const send = vi
      .fn()
      .mockRejectedValue({ status: 422, code: "HEP_VERSION_STALE" });

    const result = await flushQueue(TOKEN, send);

    expect(result.sent).toBe(0);
    expect(result.rejected).toHaveLength(1);
    expect(result.remaining).toBe(0);
    expect(loadQueue(TOKEN)).toEqual([]);
  });
});

describe("getOldestQueuedAt", () => {
  it("returns null when the queue is empty so the banner can hide the age line", () => {
    expect(getOldestQueuedAt(TOKEN)).toBeNull();
  });

  it("returns the smallest queuedAt across all entries", () => {
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1, 300);
    enqueueSubmission(TOKEN, makeBody("2026-05-05"), 1, 100);
    enqueueSubmission(TOKEN, makeBody("2026-05-06"), 1, 200);
    expect(getOldestQueuedAt(TOKEN)).toBe(100);
  });
});

describe("is4xxRejection", () => {
  it("returns true for 400-499 status codes", () => {
    expect(is4xxRejection({ status: 400 })).toBe(true);
    expect(is4xxRejection({ status: 404 })).toBe(true);
    expect(is4xxRejection({ status: 422 })).toBe(true);
    expect(is4xxRejection({ status: 499 })).toBe(true);
  });

  it("returns false for 5xx, network errors, and missing status", () => {
    expect(is4xxRejection({ status: 500 })).toBe(false);
    expect(is4xxRejection({ status: 503 })).toBe(false);
    expect(is4xxRejection(new TypeError("Failed to fetch"))).toBe(false);
    expect(is4xxRejection({ code: "OFFLINE" })).toBe(false);
    expect(is4xxRejection(null)).toBe(false);
    expect(is4xxRejection(undefined)).toBe(false);
  });
});

describe("isNetworkFailure", () => {
  it("flags fetch-style TypeErrors as network failures", () => {
    expect(isNetworkFailure(new TypeError("Failed to fetch"))).toBe(true);
  });

  it("flags errors without a numeric status (offline path)", () => {
    expect(isNetworkFailure({ code: "OFFLINE" })).toBe(true);
  });

  it("does NOT flag PortalApiError responses (server returned 4xx/5xx)", () => {
    expect(isNetworkFailure({ status: 404, code: "INVALID_HEP_TOKEN" })).toBe(false);
    expect(isNetworkFailure({ status: 500, code: "PHYSIO_PUBLIC_HEP_LOG_FAILED" })).toBe(false);
  });

  it("safely handles null / undefined", () => {
    expect(isNetworkFailure(null)).toBe(false);
    expect(isNetworkFailure(undefined)).toBe(false);
  });
});

describe("isLikelyOffline", () => {
  it("returns true when navigator.onLine is false", () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect(isLikelyOffline()).toBe(true);
  });

  it("returns false when navigator.onLine is true (best-effort hint)", () => {
    vi.stubGlobal("navigator", { onLine: true });
    expect(isLikelyOffline()).toBe(false);
  });
});

/**
 * Task #1132 — when an offline submission is rejected, the toast
 * has to tell the patient *which day* was lost and, if the server
 * gave a known reason code, *why*. Otherwise a patient who logged
 * for several days on the bus has no way to know which day to
 * re-enter.
 */
describe("describeRejectionCode", () => {
  it("translates HEP_VERSION_STALE into patient language about a re-published programme", () => {
    expect(describeRejectionCode("HEP_VERSION_STALE")).toMatch(/updated your programme/i);
  });

  it("translates the codes the public log endpoint can return on a 4xx", () => {
    expect(describeRejectionCode("HEP_NOT_ACTIVE")).toMatch(/paused/i);
    expect(describeRejectionCode("INVALID_HEP_TOKEN")).toMatch(/expired|replaced/i);
    expect(describeRejectionCode("INVALID_BODY")).toMatch(/server's checks/i);
    expect(describeRejectionCode("PORTAL_LOG_INVALID")).toMatch(/server's checks/i);
  });

  it("returns null for unknown codes (caller should fall back to a generic message)", () => {
    expect(describeRejectionCode("WHATEVER")).toBeNull();
    expect(describeRejectionCode(undefined)).toBeNull();
  });

  /**
   * Task #1198 — `STORAGE_FULL` is the new code surfaced by
   * `enqueueSubmission` when localStorage refuses the write (almost
   * always a `QuotaExceededError` on a shared/older Android phone).
   * The translation has to point at *both* possible fixes the
   * patient can take themselves — clearing some space *or* using a
   * different device — because we can't know which is realistic for
   * any given phone.
   */
  it("translates STORAGE_FULL into patient language about freeing space or switching device", () => {
    const out = describeRejectionCode("STORAGE_FULL");
    expect(out).not.toBeNull();
    expect(out!).toMatch(/storage is full/i);
    expect(out!).toMatch(/freeing some space/i);
    expect(out!).toMatch(/different device/i);
  });
});

describe("formatRejectedDate", () => {
  // Pin "today" so the test is stable regardless of when CI runs.
  const today = new Date(2026, 4, 5); // 5 May 2026 (Tue)

  it('renders today as "today"', () => {
    expect(formatRejectedDate("2026-05-05", today)).toBe("today");
  });

  it('renders the previous day as "yesterday"', () => {
    expect(formatRejectedDate("2026-05-04", today)).toBe("yesterday");
  });

  it("renders an arbitrary date as a short weekday/day/month label", () => {
    // 4 May 2026 is a Monday — we render with weekday + day + month
    // so the patient can map "Mon 4 May" back to a day they remember.
    const out = formatRejectedDate("2026-05-04", new Date(2026, 4, 10));
    expect(out).toMatch(/Mon/);
    expect(out).toMatch(/4/);
    expect(out).toMatch(/May/);
  });

  it("falls back to the raw string when the input isn't a valid date", () => {
    expect(formatRejectedDate("not-a-date", today)).toBe("not-a-date");
    expect(formatRejectedDate("2026-13-40", today)).toBe("2026-13-40");
  });
});

describe("formatRejectedNotice", () => {
  const today = new Date(2026, 4, 10); // 10 May 2026

  function rej(logDate: string, code?: string): RejectedSubmission {
    return { id: `r-${logDate}`, logDate, status: 400, code };
  }

  it("names the day of a single rejected submission so the patient knows what to re-enter", () => {
    const lines = formatRejectedNotice([rej("2026-05-04")], today);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Your update for Mon 4 May couldn't be saved/);
    expect(lines[0]).toMatch(/Please log it again/);
  });

  it("explains a known reason code in patient language when present", () => {
    const lines = formatRejectedNotice([rej("2026-05-04", "HEP_VERSION_STALE")], today);
    expect(lines[0]).toMatch(/Your update for Mon 4 May couldn't be saved/);
    expect(lines[0]).toMatch(/updated your programme/i);
    // Should not also tack on the generic fallback when we have a real reason.
    expect(lines[0]).not.toMatch(/Please log it again/);
  });

  it("emits one line per rejected day so multi-day offline batches are all named", () => {
    const lines = formatRejectedNotice(
      [rej("2026-05-04"), rej("2026-05-06", "HEP_VERSION_STALE")],
      today,
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/Mon 4 May/);
    expect(lines[1]).toMatch(/Wed 6 May/);
    expect(lines[1]).toMatch(/updated your programme/i);
  });

  it("falls back to the generic 'please log it again' for unknown codes", () => {
    const lines = formatRejectedNotice([rej("2026-05-04", "WEIRD_NEW_CODE")], today);
    expect(lines[0]).toMatch(/Please log it again/);
  });
});

/**
 * Task #1130 — appointments cache + queue. Mirrors the HEP coverage
 * above so the sister page at `/physio/portal/appointments/:token`
 * survives the same outage shape: cached read on a network failure,
 * actions queued per (apptId, kind), replay in queued-at order, 4xx
 * rejections dropped, transient failures kept for the next reconnect.
 */
function makeAppt(overrides: Partial<PhysioPortalMyAppointment> = {}): PhysioPortalMyAppointment {
  return {
    id: 7700,
    appointmentDate: "2026-05-10",
    startTime: "10:00",
    endTime: "10:30",
    appointmentType: "follow_up",
    appointmentStatus: "scheduled",
    patientConfirmedAt: null,
    rescheduleRequestedAt: null,
    rescheduleRequestReason: null,
    ...overrides,
  };
}

function makeAppts(): PhysioPortalMyAppointmentsResponse {
  return {
    patient: { firstName: "Asha" },
    upcoming: [makeAppt()],
    past: [],
  };
}

describe("appointments cache", () => {
  it("returns null when nothing has been cached for this token", () => {
    expect(loadCachedAppointments(TOKEN)).toBeNull();
  });

  it("round-trips the response so the page can render offline", () => {
    cacheAppointments(TOKEN, makeAppts(), 1_700_000_000_000);
    const cached = loadCachedAppointments(TOKEN);
    expect(cached).not.toBeNull();
    expect(cached!.savedAt).toBe(1_700_000_000_000);
    expect(cached!.response.upcoming).toHaveLength(1);
    expect(cached!.response.upcoming[0].id).toBe(7700);
  });

  it("scopes cache by token so two patients in the same browser don't collide", () => {
    cacheAppointments("alice", { ...makeAppts(), patient: { firstName: "Alice" } });
    cacheAppointments("bob", { ...makeAppts(), patient: { firstName: "Bob" } });
    expect(loadCachedAppointments("alice")!.response.patient!.firstName).toBe("Alice");
    expect(loadCachedAppointments("bob")!.response.patient!.firstName).toBe("Bob");
  });

  it("ignores corrupt cache entries instead of throwing", () => {
    window.localStorage.setItem(`hims-portal-appts-cache:${TOKEN}`, "{not json");
    expect(loadCachedAppointments(TOKEN)).toBeNull();
  });

  it("clearCachedAppointments removes the entry", () => {
    cacheAppointments(TOKEN, makeAppts());
    clearCachedAppointments(TOKEN);
    expect(loadCachedAppointments(TOKEN)).toBeNull();
  });

  /**
   * Task #1283 — when the patient's phone is full, the
   * `localStorage.setItem` for the appointments cache envelope throws
   * (almost always `QuotaExceededError`). Before this task we silently
   * swallowed it and the page rendered fine — but the *next* time the
   * patient opened the portal without signal they'd see the generic
   * "this link doesn't seem to work" error instead of their cached
   * list. `cacheAppointments` now flags the failure on the result so
   * the portal can warn them up-front (mirrors `cacheHepResponse`,
   * Task #1217).
   */
  describe("cache write quota failures (Task #1283)", () => {
    function stubQuotaFailureOnCacheWrites(): void {
      // Only fail the appointments cache key — leave queue writes etc.
      // alone so this test exercises the cache-write path in isolation.
      const real = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key === `hims-portal-appts-cache:${TOKEN}`) {
          throw new DOMException(
            "The quota has been exceeded.",
            "QuotaExceededError",
          );
        }
        return real.call(this, key, value);
      });
    }

    it("flags cacheWriteFailed: true when localStorage.setItem throws on the cache key", () => {
      stubQuotaFailureOnCacheWrites();

      const result = cacheAppointments(TOKEN, makeAppts());

      expect(result.cacheWriteFailed).toBe(true);
      // Nothing was actually persisted, so a follow-up read returns
      // null — the patient genuinely has no offline copy.
      expect(loadCachedAppointments(TOKEN)).toBeNull();
    });

    it("flags cacheWriteFailed: false on a successful cache write so callers don't false-positive", () => {
      const result = cacheAppointments(TOKEN, makeAppts());
      expect(result.cacheWriteFailed).toBe(false);
      expect(loadCachedAppointments(TOKEN)).not.toBeNull();
    });
  });
});

describe("appointment action queue", () => {
  it("enqueueAppointmentAction appends a queued entry with id and queuedAt", () => {
    const result = enqueueAppointmentAction(
      TOKEN,
      { kind: "confirm", apptId: 7700 },
      1_700_000_000_000,
    );
    expect(result.entry.id).toMatch(/.+/);
    expect(result.entry.queuedAt).toBe(1_700_000_000_000);
    expect(result.entry.action).toEqual({ kind: "confirm", apptId: 7700 });
    expect(result.rejected).toBeNull();
    expect(loadAppointmentQueue(TOKEN)).toHaveLength(1);
  });

  it("dedupes per (apptId, kind) so a panicked double-tap fires one POST on reconnect", () => {
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7700 }, 100);
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7700 }, 200);
    const q = loadAppointmentQueue(TOKEN);
    expect(q).toHaveLength(1);
    expect(q[0].queuedAt).toBe(200);
  });

  it("a fresh reschedule reason replaces an earlier one for the same appointment", () => {
    enqueueAppointmentAction(
      TOKEN,
      { kind: "reschedule", apptId: 7700, reason: "first" },
      100,
    );
    enqueueAppointmentAction(
      TOKEN,
      { kind: "reschedule", apptId: 7700, reason: "second" },
      200,
    );
    const q = loadAppointmentQueue(TOKEN);
    expect(q).toHaveLength(1);
    expect(q[0].action).toEqual({ kind: "reschedule", apptId: 7700, reason: "second" });
  });

  it("keeps confirm and reschedule for the same appointment as separate entries", () => {
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7700 }, 100);
    enqueueAppointmentAction(
      TOKEN,
      { kind: "reschedule", apptId: 7700, reason: "x" },
      200,
    );
    expect(loadAppointmentQueue(TOKEN)).toHaveLength(2);
  });

  it("queues actions for different appointments independently", () => {
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7700 }, 100);
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7800 }, 200);
    expect(loadAppointmentQueue(TOKEN).map((e) => e.action.apptId)).toEqual([7700, 7800]);
  });

  it("removeFromAppointmentQueue / clearAppointmentQueue work as expected", () => {
    const a = enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7700 });
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7800 });
    removeFromAppointmentQueue(TOKEN, a.entry.id);
    expect(loadAppointmentQueue(TOKEN).map((e) => e.action.apptId)).toEqual([7800]);
    clearAppointmentQueue(TOKEN);
    expect(loadAppointmentQueue(TOKEN)).toEqual([]);
  });

  /**
   * Task #1216 — sister behaviour to the HEP queue's STORAGE_FULL
   * coverage (Task #1198). When the device's localStorage is full,
   * the `setItem` inside `writeAppointmentQueue` throws
   * (`QuotaExceededError` on shared/older Android phones). Before
   * this task we silently swallowed the error, leaving the patient
   * with the misleading "Saved locally, will sync when online"
   * reassurance — so they'd turn up to the appointment thinking
   * they'd confirmed when they actually hadn't. Now we surface the
   * un-persisted action so the caller can render the per-action
   * "couldn't be saved" notice with a quota-specific reason line.
   */
  describe("quota failures (Task #1216)", () => {
    function stubQuotaFailureOnApptQueueWrites(): void {
      // We only stub setItem for the appointment queue key — leaving
      // other keys (e.g. the appointments cache used by setup)
      // untouched so the test exercises the enqueue path in isolation.
      const real = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key === `hims-portal-appts-queue:${TOKEN}`) {
          throw new DOMException(
            "The quota has been exceeded.",
            "QuotaExceededError",
          );
        }
        return real.call(this, key, value);
      });
    }

    it("returns the un-persisted entry as a STORAGE_FULL rejection when the queue write throws", () => {
      stubQuotaFailureOnApptQueueWrites();

      const result = enqueueAppointmentAction(
        TOKEN,
        { kind: "confirm", apptId: 7700 },
        1_700_000_000_000,
      );

      expect(result.entry.action).toEqual({ kind: "confirm", apptId: 7700 });
      expect(result.entry.id).toMatch(/.+/);
      expect(result.rejected).not.toBeNull();
      expect(result.rejected).toMatchObject({
        id: result.entry.id,
        apptId: 7700,
        kind: "confirm",
        // Status 0 = client-side drop, no server response.
        status: 0,
        code: "STORAGE_FULL",
      });
      // The queue genuinely doesn't have the entry — we mustn't
      // pretend it was saved.
      expect(loadAppointmentQueue(TOKEN)).toEqual([]);
    });

    it("tags reschedule rejections with the reschedule kind so the notice picks the right verb", () => {
      stubQuotaFailureOnApptQueueWrites();

      const result = enqueueAppointmentAction(TOKEN, {
        kind: "reschedule",
        apptId: 7800,
        reason: "double booked",
      });

      expect(result.rejected).not.toBeNull();
      expect(result.rejected).toMatchObject({
        apptId: 7800,
        kind: "reschedule",
        status: 0,
        code: "STORAGE_FULL",
      });
      expect(loadAppointmentQueue(TOKEN)).toEqual([]);
    });

    it("still returns rejected: null on a successful enqueue (no false positives)", () => {
      const result = enqueueAppointmentAction(
        TOKEN,
        { kind: "confirm", apptId: 7700 },
        100,
      );
      expect(result.rejected).toBeNull();
      expect(loadAppointmentQueue(TOKEN)).toHaveLength(1);
    });

    it("the rejection flows through formatRejectedAppointmentNotice as a patient-language line that names the session and the reason", () => {
      stubQuotaFailureOnApptQueueWrites();

      const result = enqueueAppointmentAction(TOKEN, {
        kind: "confirm",
        apptId: 7700,
      });
      expect(result.rejected).not.toBeNull();
      const appts = [
        makeAppt({ id: 7700, appointmentDate: "2026-05-04", startTime: "10:00" }),
      ];
      const lines = formatRejectedAppointmentNotice(
        [result.rejected!],
        appts,
        new Date(2026, 4, 10),
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/Your request to confirm your session on Mon 4 May at 10:00 AM couldn't be saved/);
      expect(lines[0]).toMatch(/storage is full/i);
      expect(lines[0]).toMatch(/freeing some space/i);
      expect(lines[0]).toMatch(/different device/i);
    });

    it("describeAppointmentRejectionCode translates STORAGE_FULL with the same wording the HEP queue uses", () => {
      const out = describeAppointmentRejectionCode("STORAGE_FULL");
      expect(out).not.toBeNull();
      expect(out!).toMatch(/storage is full/i);
      expect(out!).toMatch(/freeing some space/i);
      expect(out!).toMatch(/different device/i);
      // Sanity: the exact same line both surfaces show.
      expect(out).toBe(describeRejectionCode("STORAGE_FULL"));
    });
  });

  it("loadAppointmentQueue returns [] when storage holds garbage", () => {
    window.localStorage.setItem(`hims-portal-appts-queue:${TOKEN}`, "{not json");
    expect(loadAppointmentQueue(TOKEN)).toEqual([]);
  });

  it("loadAppointmentQueue filters out entries with unknown action kinds", () => {
    window.localStorage.setItem(
      `hims-portal-appts-queue:${TOKEN}`,
      JSON.stringify([
        { id: "a", queuedAt: 1, action: { kind: "weird", apptId: 1 } },
        { id: "b", queuedAt: 2, action: { kind: "confirm", apptId: 7700 } },
      ]),
    );
    const q = loadAppointmentQueue(TOKEN);
    expect(q).toHaveLength(1);
    expect(q[0].id).toBe("b");
  });
});

describe("getOldestAppointmentQueuedAt", () => {
  it("returns null on an empty queue", () => {
    expect(getOldestAppointmentQueuedAt(TOKEN)).toBeNull();
  });

  it("returns the smallest queuedAt across all entries", () => {
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 1 }, 300);
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 2 }, 100);
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 3 }, 200);
    expect(getOldestAppointmentQueuedAt(TOKEN)).toBe(100);
  });
});

describe("flushAppointmentQueue", () => {
  it("sends each queued action in queued-at order and applies the returned appointment", async () => {
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7700 }, 100);
    enqueueAppointmentAction(
      TOKEN,
      { kind: "reschedule", apptId: 7800, reason: "later" },
      200,
    );
    const send = vi.fn(async (action: QueuedAppointmentAction) => ({
      appointment: makeAppt({
        id: action.apptId,
        patientConfirmedAt: action.kind === "confirm" ? "2026-05-10T10:00:00Z" : null,
        rescheduleRequestedAt:
          action.kind === "reschedule" ? "2026-05-10T10:00:00Z" : null,
      }),
    }));

    const result = await flushAppointmentQueue(TOKEN, send);

    expect(result.sent).toBe(2);
    expect(result.failed).toBe(0);
    expect(result.remaining).toBe(0);
    expect(result.applied.map((a) => a.id)).toEqual([7700, 7800]);
    // Replay order matches queued-at, not insertion.
    expect(send.mock.calls.map((c) => (c[0] as QueuedAppointmentAction).apptId)).toEqual([
      7700, 7800,
    ]);
    expect(loadAppointmentQueue(TOKEN)).toEqual([]);
  });

  it("stops on first transient failure and keeps the rest queued for the next reconnect", async () => {
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7700 }, 100);
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7800 }, 200);
    const send = vi
      .fn()
      .mockResolvedValueOnce({ appointment: makeAppt({ id: 7700, patientConfirmedAt: "x" }) })
      .mockRejectedValueOnce(Object.assign(new Error("boom"), { status: undefined }));

    const result = await flushAppointmentQueue(TOKEN, send);

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.rejected).toEqual([]);
    expect(result.remaining).toBe(1);
    expect(loadAppointmentQueue(TOKEN).map((e) => e.action.apptId)).toEqual([7800]);
  });

  it("drops a 4xx-rejected entry instead of retrying it forever, and continues with the rest", async () => {
    // The server rejects the first action permanently (e.g. the
    // appointment has been moved to a non-scheduled status). Without
    // the 4xx-drop behaviour the bad entry would block every later
    // entry behind it on every reconnect — same Task #1116 reasoning
    // as the HEP queue.
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7700 }, 100);
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7800 }, 200);
    const send = vi
      .fn()
      .mockRejectedValueOnce({ status: 409, code: "APPT_NOT_CONFIRMABLE" })
      .mockResolvedValueOnce({
        appointment: makeAppt({ id: 7800, patientConfirmedAt: "x" }),
      });

    const result = await flushAppointmentQueue(TOKEN, send);

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]).toMatchObject({
      apptId: 7700,
      kind: "confirm",
      status: 409,
      code: "APPT_NOT_CONFIRMABLE",
    });
    expect(result.remaining).toBe(0);
    expect(loadAppointmentQueue(TOKEN)).toEqual([]);
  });

  it("treats 5xx as transient: keeps the entry queued and stops the loop", async () => {
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7700 }, 100);
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: 7800 }, 200);
    const send = vi
      .fn()
      .mockRejectedValueOnce({ status: 503, code: "UPSTREAM_DOWN" });

    const result = await flushAppointmentQueue(TOKEN, send);

    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.rejected).toEqual([]);
    expect(result.remaining).toBe(2);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("returns a no-op result when the queue is empty", async () => {
    const send = vi.fn();
    const result = await flushAppointmentQueue(TOKEN, send);
    expect(result).toEqual({ sent: 0, failed: 0, rejected: [], remaining: 0, applied: [] });
    expect(send).not.toHaveBeenCalled();
  });
});

/**
 * Task #1183 — when an offline confirm or reschedule is rejected,
 * the notice must tell the patient *which appointment* was lost so
 * they can re-tap the right row. Mirrors the HEP `describeRejectionCode`
 * coverage for the codes the appointment endpoints can return on a 4xx.
 */
describe("describeAppointmentRejectionCode", () => {
  it("translates APPT_NOT_CONFIRMABLE into patient language about a changed session", () => {
    const out = describeAppointmentRejectionCode("APPT_NOT_CONFIRMABLE");
    expect(out).not.toBeNull();
    expect(out!).toMatch(/changed/i);
    expect(out!).toMatch(/confirm/i);
  });

  it("translates APPT_NOT_RESCHEDULABLE into patient language pointing at calling the clinic", () => {
    const out = describeAppointmentRejectionCode("APPT_NOT_RESCHEDULABLE");
    expect(out).not.toBeNull();
    expect(out!).toMatch(/can't be rescheduled/i);
    expect(out!).toMatch(/call the clinic/i);
  });

  it("translates APPT_NOT_FOUND into patient language about a missing session", () => {
    const out = describeAppointmentRejectionCode("APPT_NOT_FOUND");
    expect(out).not.toBeNull();
    expect(out!).toMatch(/no longer on your list/i);
  });

  it("translates INVALID_HEP_TOKEN into patient language about an expired link", () => {
    const out = describeAppointmentRejectionCode("INVALID_HEP_TOKEN");
    expect(out).not.toBeNull();
    expect(out!).toMatch(/expired|replaced/i);
  });

  it("returns null for unknown codes (caller should fall back to generic)", () => {
    expect(describeAppointmentRejectionCode("WHATEVER")).toBeNull();
    expect(describeAppointmentRejectionCode(undefined)).toBeNull();
  });
});

describe("formatRejectedAppointmentNotice", () => {
  const today = new Date(2026, 4, 10); // 10 May 2026

  function makeRej(
    apptId: number,
    kind: "confirm" | "reschedule",
    code?: string,
  ): RejectedAppointmentAction {
    return { id: `r-${apptId}-${kind}`, apptId, kind, status: 409, code };
  }

  it("names the appointment date and time so the patient knows which row was lost", () => {
    const appts = [
      makeAppt({ id: 7700, appointmentDate: "2026-05-04", startTime: "10:00" }),
    ];
    const lines = formatRejectedAppointmentNotice(
      [makeRej(7700, "confirm", "APPT_NOT_CONFIRMABLE")],
      appts,
      today,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/confirm/i);
    expect(lines[0]).toMatch(/Mon 4 May/);
    expect(lines[0]).toMatch(/10:00 AM/);
    expect(lines[0]).toMatch(/changed/i);
  });

  it("uses 'reschedule' wording for reschedule rejections", () => {
    const appts = [
      makeAppt({ id: 7800, appointmentDate: "2026-05-12", startTime: "14:30" }),
    ];
    const lines = formatRejectedAppointmentNotice(
      [makeRej(7800, "reschedule", "APPT_NOT_RESCHEDULABLE")],
      appts,
      today,
    );
    expect(lines[0]).toMatch(/reschedule/i);
    expect(lines[0]).toMatch(/2:30 PM/);
    expect(lines[0]).toMatch(/call the clinic/i);
  });

  it("emits one line per dropped action across a multi-day batch", () => {
    const appts = [
      makeAppt({ id: 7700, appointmentDate: "2026-05-04", startTime: "10:00" }),
      makeAppt({ id: 7800, appointmentDate: "2026-05-12", startTime: "14:30" }),
      makeAppt({ id: 7900, appointmentDate: "2026-05-15", startTime: "09:15" }),
    ];
    const lines = formatRejectedAppointmentNotice(
      [
        makeRej(7700, "confirm", "APPT_NOT_CONFIRMABLE"),
        makeRej(7800, "reschedule", "APPT_NOT_RESCHEDULABLE"),
        makeRej(7900, "confirm", "APPT_NOT_FOUND"),
      ],
      appts,
      today,
    );
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/Mon 4 May/);
    expect(lines[1]).toMatch(/Tue 12 May/);
    expect(lines[1]).toMatch(/2:30 PM/);
    expect(lines[2]).toMatch(/Fri 15 May/);
    expect(lines[2]).toMatch(/9:15 AM/);
    expect(lines[2]).toMatch(/no longer on your list/i);
  });

  it("falls back to 'your session' when the appointment is no longer in the cached list", () => {
    const lines = formatRejectedAppointmentNotice(
      [makeRej(9999, "confirm", "APPT_NOT_FOUND")],
      [],
      today,
    );
    expect(lines[0]).toMatch(/Your request to confirm your session couldn't be saved/);
    expect(lines[0]).toMatch(/no longer on your list/i);
    // Should not produce "on null" / "at " for missing data.
    expect(lines[0]).not.toMatch(/null|undefined|on \./);
  });

  it("omits the time when the appointment row has a date but no startTime", () => {
    const appts = [
      makeAppt({ id: 7700, appointmentDate: "2026-05-04", startTime: null }),
    ];
    const lines = formatRejectedAppointmentNotice(
      [makeRej(7700, "confirm")],
      appts,
      today,
    );
    expect(lines[0]).toMatch(/Mon 4 May/);
    expect(lines[0]).not.toMatch(/ at /);
  });

  it("falls back to a generic 'please try again' for unknown codes", () => {
    const appts = [
      makeAppt({ id: 7700, appointmentDate: "2026-05-04", startTime: "10:00" }),
    ];
    const lines = formatRejectedAppointmentNotice(
      [makeRej(7700, "confirm", "WEIRD_NEW_CODE")],
      appts,
      today,
    );
    expect(lines[0]).toMatch(/Please try again/);
  });
});
