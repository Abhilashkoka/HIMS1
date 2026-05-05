import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  cacheHepResponse,
  clearCachedHep,
  clearQueue,
  describeRejectionCode,
  enqueueSubmission,
  flushQueue,
  formatRejectedDate,
  formatRejectedNotice,
  getOldestQueuedAt,
  is4xxRejection,
  isLikelyOffline,
  isNetworkFailure,
  loadCachedHep,
  loadQueue,
  removeFromQueue,
  type PortalComplianceLogBody,
  type RejectedSubmission,
} from "../physio-portal-offline";
import type { PhysioPortalHepResponse } from "../physio-portal-api";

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
    const dropped = cacheHepResponse(TOKEN, makeResponse(3));
    expect(loadQueue(TOKEN)).toHaveLength(1);
    // Same-version recache must not surface a "couldn't be saved"
    // notice — nothing was actually dropped (Task #1144).
    expect(dropped).toEqual([]);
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

    const dropped = cacheHepResponse(TOKEN, makeResponse(2));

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

    const dropped = cacheHepResponse(TOKEN, makeResponse(2));

    expect(dropped.map((d) => d.logDate)).toEqual(["2026-05-03"]);
    expect(loadQueue(TOKEN).map((e) => e.body.logDate)).toEqual(["2026-05-04"]);
  });

  it("returns an empty array when nothing was previously cached so a first-ever fetch is a no-op", () => {
    enqueueSubmission(TOKEN, makeBody("2026-05-03"), 7);
    const dropped = cacheHepResponse(TOKEN, makeResponse(7));
    expect(dropped).toEqual([]);
    // First-ever cache write must not nuke a queue we just enqueued
    // (the patient may have queued before the first successful fetch).
    expect(loadQueue(TOKEN)).toHaveLength(1);
  });

  it("dropped entries flow through formatRejectedNotice so they render as patient-language lines", () => {
    cacheHepResponse(TOKEN, makeResponse(1));
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1);

    const dropped = cacheHepResponse(TOKEN, makeResponse(2));
    const lines = formatRejectedNotice(dropped, new Date(2026, 4, 10));

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Your update for Mon 4 May couldn't be saved/);
    expect(lines[0]).toMatch(/updated your programme/i);
  });
});

describe("compliance submission queue", () => {
  it("enqueueSubmission appends a queued entry with id, queuedAt and version", () => {
    const entry = enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1, 1_700_000_000_000);
    expect(entry.id).toMatch(/.+/);
    expect(entry.queuedAt).toBe(1_700_000_000_000);
    expect(entry.hepVersion).toBe(1);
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
    removeFromQueue(TOKEN, a.id);
    expect(loadQueue(TOKEN).map((e) => e.body.logDate)).toEqual(["2026-05-05"]);
    clearQueue(TOKEN);
    expect(loadQueue(TOKEN)).toEqual([]);
  });

  it("loadQueue returns [] when storage holds garbage", () => {
    window.localStorage.setItem(`hims-portal-hep-queue:${TOKEN}`, "{not json");
    expect(loadQueue(TOKEN)).toEqual([]);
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
