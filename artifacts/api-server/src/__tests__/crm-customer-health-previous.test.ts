/**
 * Task #588 — focused coverage for the customer-health list endpoint's
 * previous-snapshot computation.
 *
 * The GET /api/crm/customer-health route fetches the trailing N snapshots
 * per account in a single query (newest→oldest) and then computes a
 * `previousSnapshot` per account so the dashboard can highlight the
 * biggest sub-score delta inline ("Payments dropped 22 pts since last
 * week"). The grouping logic is extracted into `buildPreviousSnapshotMap`
 * so we can pin its contract without paying the cost of a full route
 * integration test.
 *
 * Properties under test:
 *   1. Accounts with ≥2 snapshots get a `previousSnapshot` entry shaped
 *      from the *second* row in the per-account ordered list (latest
 *      stays in the main row).
 *   2. Accounts with exactly 1 snapshot are intentionally absent — the
 *      UI renders a "no prior snapshot" empty-state for them.
 *   3. `Date` and ISO-string `computedAt` values both normalise to a
 *      stable ISO string in the response.
 *   4. Each of the 5 sub-scores (usage/payment/support/engagement/nps)
 *      and the composite score flow through unmodified, so the frontend
 *      delta math has accurate inputs.
 */
import { describe, it, expect } from "vitest";
import {
  buildPreviousSnapshotMap,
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
  // Use `in` rather than `??` so explicitly-passed null values
  // (representing "no data") are preserved instead of being defaulted.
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

describe("buildPreviousSnapshotMap", () => {
  it("picks the second-most-recent snapshot per account", () => {
    // Two accounts, three snapshots each, already sorted newest→oldest
    // by the caller's ORDER BY computed_at DESC.
    const input: PreviousSnapshotInput[] = [
      snap(1, "2026-04-20T00:00:00.000Z", { score: 70, payment: 60 }),
      snap(2, "2026-04-20T00:00:00.000Z", { score: 90, payment: 95 }),
      snap(1, "2026-04-13T00:00:00.000Z", { score: 80, payment: 82 }),
      snap(2, "2026-04-13T00:00:00.000Z", { score: 88, payment: 90 }),
      snap(1, "2026-04-06T00:00:00.000Z", { score: 75, payment: 70 }),
      snap(2, "2026-04-06T00:00:00.000Z", { score: 86, payment: 85 }),
    ];
    const map = buildPreviousSnapshotMap(input);

    expect(map.size).toBe(2);
    expect(map.get(1)).toMatchObject({
      computedAt: "2026-04-13T00:00:00.000Z",
      compositeScore: 80,
      paymentScore: 82,
    });
    expect(map.get(2)).toMatchObject({
      computedAt: "2026-04-13T00:00:00.000Z",
      compositeScore: 88,
      paymentScore: 90,
    });
  });

  it("skips accounts with only one snapshot (no baseline to compare to)", () => {
    const input: PreviousSnapshotInput[] = [
      snap(1, "2026-04-20T00:00:00.000Z", { score: 70 }),
      snap(2, "2026-04-20T00:00:00.000Z", { score: 90 }),
      snap(2, "2026-04-13T00:00:00.000Z", { score: 88 }),
    ];
    const map = buildPreviousSnapshotMap(input);
    expect(map.has(1)).toBe(false); // only one snapshot ⇒ no entry
    expect(map.get(2)?.compositeScore).toBe(88);
  });

  it("returns an empty map when no account has ≥2 snapshots", () => {
    const input: PreviousSnapshotInput[] = [
      snap(1, "2026-04-20T00:00:00.000Z"),
      snap(2, "2026-04-20T00:00:00.000Z"),
    ];
    expect(buildPreviousSnapshotMap(input).size).toBe(0);
  });

  it("returns an empty map for an empty input", () => {
    expect(buildPreviousSnapshotMap([]).size).toBe(0);
  });

  it("normalises Date computedAt values to ISO strings", () => {
    // node-postgres can hand back either Date or string depending on
    // driver config — the response shape must be stable either way.
    const input: PreviousSnapshotInput[] = [
      snap(1, new Date("2026-04-20T00:00:00.000Z")),
      snap(1, new Date("2026-04-13T12:30:00.000Z"), { score: 60 }),
    ];
    const map = buildPreviousSnapshotMap(input);
    const prev = map.get(1)!;
    expect(typeof prev.computedAt).toBe("string");
    expect(prev.computedAt).toBe("2026-04-13T12:30:00.000Z");
    expect(prev.compositeScore).toBe(60);
  });

  it("preserves all 5 sub-scores from the previous snapshot verbatim", () => {
    // Drives the inline delta callout: the frontend subtracts these
    // five fields from the row's latest scores to find the biggest
    // mover, so each value has to round-trip unchanged.
    const input: PreviousSnapshotInput[] = [
      snap(7, "2026-04-20T00:00:00.000Z", { score: 70 }),
      snap(7, "2026-04-13T00:00:00.000Z", {
        score: 80,
        usage: 71,
        payment: 82,
        support: 78,
        engagement: 65,
        nps: 60,
      }),
    ];
    const prev = buildPreviousSnapshotMap(input).get(7)!;
    expect(prev).toEqual({
      computedAt: "2026-04-13T00:00:00.000Z",
      compositeScore: 80,
      usageScore: 71,
      paymentScore: 82,
      supportScore: 78,
      engagementScore: 65,
      npsScore: 60,
    });
  });

  it("propagates null sub-scores instead of coercing them to 0", () => {
    // When the customer-success module is partially configured, some
    // dimensions can legitimately be null (no data feed yet). The UI
    // distinguishes null ("no data") from 0 ("scored zero") via the
    // delta-pill rendering, so we must not paper over nulls here.
    const input: PreviousSnapshotInput[] = [
      snap(1, "2026-04-20T00:00:00.000Z"),
      snap(1, "2026-04-13T00:00:00.000Z", {
        score: null,
        usage: null,
        payment: 80,
        support: null,
        engagement: 75,
        nps: null,
      }),
    ];
    const prev = buildPreviousSnapshotMap(input).get(1)!;
    expect(prev.compositeScore).toBeNull();
    expect(prev.usageScore).toBeNull();
    expect(prev.paymentScore).toBe(80);
    expect(prev.supportScore).toBeNull();
    expect(prev.engagementScore).toBe(75);
    expect(prev.npsScore).toBeNull();
  });

  it("treats a missing computedAt defensively (empty string, no crash)", () => {
    const input: PreviousSnapshotInput[] = [
      snap(1, "2026-04-20T00:00:00.000Z"),
      { ...snap(1, ""), computedAt: null },
    ];
    expect(buildPreviousSnapshotMap(input).get(1)?.computedAt).toBe("");
  });
});
