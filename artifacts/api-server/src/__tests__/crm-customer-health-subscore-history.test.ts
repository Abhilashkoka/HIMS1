/**
 * Task #620 — focused coverage for the customer-health list endpoint's
 * per-dimension trailing-snapshots fan-out.
 *
 * The GET /api/crm/customer-health route reuses the same bulk snapshot
 * fetch that powers the previous-snapshot delta and threads it into
 * `buildSubScoreHistoryMap` to produce the 4-week mini-trend the
 * inline expand-row sparklines render. The grouping logic lives in a
 * pure helper so we can pin its contract here without paying the cost
 * of a full route integration test.
 *
 * Properties under test:
 *   1. Each per-dimension series is capped at the requested limit.
 *   2. Output is oldest → newest so Recharts can plot left-to-right
 *      without resorting on the client.
 *   3. Snapshots whose value for a dimension is null are skipped for
 *      *that dimension only* — they still contribute to the other
 *      four dimensions.
 *   4. `Date` and ISO-string `computedAt` values both normalise to a
 *      stable ISO string in the response.
 *   5. Accounts with snapshots whose every dimension is null still get
 *      an empty entry per dimension (so the route can default-case
 *      consistently) — but accounts entirely absent from the input
 *      list never appear in the result.
 */
import { describe, it, expect } from "vitest";
import {
  buildSubScoreHistoryMap,
  type PreviousSnapshotInput,
} from "../services/crm/healthScoreService";

function snap(
  accountId: number,
  computedAt: Date | string,
  scores: {
    score?: number | null;
    usage?: number | null;
    payment?: number | null;
    support?: number | null;
    engagement?: number | null;
    nps?: number | null;
  } = {},
): PreviousSnapshotInput {
  return {
    accountId,
    computedAt,
    score: "score" in scores ? scores.score! : 50,
    usageScore: "usage" in scores ? scores.usage! : 50,
    paymentScore: "payment" in scores ? scores.payment! : 50,
    supportScore: "support" in scores ? scores.support! : 50,
    engagementScore: "engagement" in scores ? scores.engagement! : 50,
    npsScore: "nps" in scores ? scores.nps! : 50,
  };
}

describe("buildSubScoreHistoryMap", () => {
  it("returns oldest → newest series with all 5 dimensions populated", () => {
    // 3 snapshots for one account, sorted newest→oldest as the route
    // hands them in (ORDER BY computed_at DESC).
    const input: PreviousSnapshotInput[] = [
      snap(1, "2026-04-20T00:00:00.000Z", { payment: 60 }),
      snap(1, "2026-04-13T00:00:00.000Z", { payment: 70 }),
      snap(1, "2026-04-06T00:00:00.000Z", { payment: 80 }),
    ];
    const map = buildSubScoreHistoryMap(input, 4);
    const entry = map.get(1)!;

    // Order is oldest → newest after the helper's reverse pass.
    expect(entry.payment.map((p) => p.value)).toEqual([80, 70, 60]);
    expect(entry.payment.map((p) => p.computedAt)).toEqual([
      "2026-04-06T00:00:00.000Z",
      "2026-04-13T00:00:00.000Z",
      "2026-04-20T00:00:00.000Z",
    ]);

    // All 5 dimensions get their own list — usage/support/engagement/nps
    // default to 50 in the snap() helper so they round-trip too.
    expect(entry.usage).toHaveLength(3);
    expect(entry.support).toHaveLength(3);
    expect(entry.engagement).toHaveLength(3);
    expect(entry.nps).toHaveLength(3);
  });

  it("caps each series at the requested limit (4 by default)", () => {
    // 6 snapshots, request 4 — only the 4 most recent should survive
    // the per-dimension cap (oldest 2 are dropped).
    const input: PreviousSnapshotInput[] = [
      snap(1, "2026-04-27T00:00:00.000Z", { payment: 10 }),
      snap(1, "2026-04-20T00:00:00.000Z", { payment: 20 }),
      snap(1, "2026-04-13T00:00:00.000Z", { payment: 30 }),
      snap(1, "2026-04-06T00:00:00.000Z", { payment: 40 }),
      snap(1, "2026-03-30T00:00:00.000Z", { payment: 50 }),
      snap(1, "2026-03-23T00:00:00.000Z", { payment: 60 }),
    ];
    const entry = buildSubScoreHistoryMap(input, 4).get(1)!;
    // Oldest → newest, only the 4 most recent values.
    expect(entry.payment.map((p) => p.value)).toEqual([40, 30, 20, 10]);
    expect(entry.payment).toHaveLength(4);
  });

  it("skips null values per dimension without dropping the snapshot for other dimensions", () => {
    // The middle snapshot only has a payment score — usage is null
    // and should be skipped for the usage series only. Payments still
    // get all three points.
    const input: PreviousSnapshotInput[] = [
      snap(1, "2026-04-20T00:00:00.000Z", { usage: 70, payment: 60 }),
      snap(1, "2026-04-13T00:00:00.000Z", { usage: null, payment: 65 }),
      snap(1, "2026-04-06T00:00:00.000Z", { usage: 80, payment: 70 }),
    ];
    const entry = buildSubScoreHistoryMap(input, 4).get(1)!;
    expect(entry.usage.map((p) => p.value)).toEqual([80, 70]);
    expect(entry.payment.map((p) => p.value)).toEqual([70, 65, 60]);
  });

  it("normalises Date computedAt values to ISO strings", () => {
    const input: PreviousSnapshotInput[] = [
      snap(1, new Date("2026-04-20T00:00:00.000Z"), { payment: 60 }),
      snap(1, new Date("2026-04-13T12:30:00.000Z"), { payment: 70 }),
    ];
    const entry = buildSubScoreHistoryMap(input, 4).get(1)!;
    for (const p of entry.payment) {
      expect(typeof p.computedAt).toBe("string");
    }
    expect(entry.payment.map((p) => p.computedAt)).toEqual([
      "2026-04-13T12:30:00.000Z",
      "2026-04-20T00:00:00.000Z",
    ]);
  });

  it("groups multiple accounts independently and never crosses streams", () => {
    const input: PreviousSnapshotInput[] = [
      snap(1, "2026-04-20T00:00:00.000Z", { nps: 70 }),
      snap(2, "2026-04-20T00:00:00.000Z", { nps: 90 }),
      snap(1, "2026-04-13T00:00:00.000Z", { nps: 75 }),
      snap(2, "2026-04-13T00:00:00.000Z", { nps: 88 }),
    ];
    const map = buildSubScoreHistoryMap(input, 4);
    expect(map.size).toBe(2);
    expect(map.get(1)!.nps.map((p) => p.value)).toEqual([75, 70]);
    expect(map.get(2)!.nps.map((p) => p.value)).toEqual([88, 90]);
  });

  it("produces empty per-dimension lists when every score for an account is null", () => {
    // Account is in the input but every dimension is null — the entry
    // exists (so the route's `?? defaults` path stays simple) but each
    // list is empty.
    const input: PreviousSnapshotInput[] = [
      snap(1, "2026-04-20T00:00:00.000Z", {
        usage: null,
        payment: null,
        support: null,
        engagement: null,
        nps: null,
      }),
    ];
    const entry = buildSubScoreHistoryMap(input, 4).get(1)!;
    expect(entry.usage).toEqual([]);
    expect(entry.payment).toEqual([]);
    expect(entry.support).toEqual([]);
    expect(entry.engagement).toEqual([]);
    expect(entry.nps).toEqual([]);
  });

  it("returns an empty map for an empty input", () => {
    expect(buildSubScoreHistoryMap([], 4).size).toBe(0);
  });

  it("treats a missing computedAt defensively (empty string, no crash)", () => {
    const input: PreviousSnapshotInput[] = [
      { ...snap(1, ""), computedAt: null, paymentScore: 60 },
      snap(1, "2026-04-13T00:00:00.000Z", { payment: 70 }),
    ];
    const entry = buildSubScoreHistoryMap(input, 4).get(1)!;
    expect(entry.payment.map((p) => p.computedAt)).toEqual([
      "2026-04-13T00:00:00.000Z",
      "",
    ]);
  });
});
