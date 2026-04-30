import { describe, it, expect } from "vitest";
import { buildSubScores, biggestDelta } from "../CustomerHealth";
import type { CrmCustomerHealthRow } from "@/lib/crm/api";

// Task #588 — focused coverage for the inline expand-row helpers that
// power the "Payments dropped 22 pts since last week" delta callout on
// the CRM Customer Health page. The pure helpers are easy to reason
// about in isolation and pin down the contract the UI depends on:
//  - buildSubScores must zip the 5 current sub-scores against the
//    previous snapshot, returning null deltas (not 0) when either side
//    is absent so the UI can render an em-dash instead of "+0".
//  - biggestDelta must pick the largest *absolute* movement, ignoring
//    null/zero deltas, so a -22 wins over a +5 even though +5 sorts
//    higher numerically.

function makeRow(overrides: Partial<CrmCustomerHealthRow> = {}): CrmCustomerHealthRow {
  return {
    accountId: 1,
    accountName: "Acme",
    industry: null,
    arrCents: null,
    employees: null,
    ownerId: null,
    ownerName: null,
    healthStatus: "healthy",
    compositeScore: 70,
    riskFlags: [],
    lastSnapshotAt: "2026-04-20T00:00:00.000Z",
    snapshotCount: 2,
    snapshots: [],
    usageScore: 70,
    paymentScore: 60,
    supportScore: 80,
    engagementScore: 75,
    npsScore: 65,
    aiSummary: null,
    previousSnapshot: {
      computedAt: "2026-04-13T00:00:00.000Z",
      compositeScore: 80,
      usageScore: 72,
      paymentScore: 82,
      supportScore: 78,
      engagementScore: 75,
      npsScore: 60,
    },
    ...overrides,
  };
}

describe("buildSubScores", () => {
  it("returns 5 sub-scores with current/previous/delta zipped", () => {
    const subs = buildSubScores(makeRow());
    expect(subs).toHaveLength(5);
    const byKey = Object.fromEntries(subs.map((s) => [s.key, s]));
    expect(byKey.payment).toMatchObject({
      label: "Payments",
      current: 60,
      previous: 82,
      delta: -22,
    });
    expect(byKey.engagement).toMatchObject({ current: 75, previous: 75, delta: 0 });
    expect(byKey.nps).toMatchObject({ current: 65, previous: 60, delta: 5 });
  });

  it("returns null deltas when previousSnapshot is missing", () => {
    const subs = buildSubScores(makeRow({ previousSnapshot: null }));
    expect(subs).toHaveLength(5);
    for (const s of subs) {
      expect(s.previous).toBeNull();
      expect(s.delta).toBeNull();
    }
    // Current scores still flow through so the UI can render them.
    expect(subs.find((s) => s.key === "payment")?.current).toBe(60);
  });

  it("returns null delta when only one side has a score", () => {
    const subs = buildSubScores(
      makeRow({
        usageScore: null,
        previousSnapshot: {
          computedAt: "2026-04-13T00:00:00.000Z",
          compositeScore: 80,
          usageScore: 50,
          paymentScore: 82,
          supportScore: 78,
          engagementScore: 75,
          npsScore: 60,
        },
      }),
    );
    const usage = subs.find((s) => s.key === "usage")!;
    expect(usage.current).toBeNull();
    expect(usage.previous).toBe(50);
    expect(usage.delta).toBeNull();
  });
});

describe("biggestDelta", () => {
  it("picks the largest absolute delta (negative beats smaller positive)", () => {
    const top = biggestDelta(buildSubScores(makeRow()));
    expect(top?.key).toBe("payment");
    expect(top?.delta).toBe(-22);
  });

  it("returns null when every sub-score has a null delta", () => {
    const top = biggestDelta(buildSubScores(makeRow({ previousSnapshot: null })));
    expect(top).toBeNull();
  });

  it("returns null when every sub-score is flat (delta === 0)", () => {
    const flat = makeRow({
      usageScore: 50,
      paymentScore: 50,
      supportScore: 50,
      engagementScore: 50,
      npsScore: 50,
      previousSnapshot: {
        computedAt: "2026-04-13T00:00:00.000Z",
        compositeScore: 50,
        usageScore: 50,
        paymentScore: 50,
        supportScore: 50,
        engagementScore: 50,
        npsScore: 50,
      },
    });
    expect(biggestDelta(buildSubScores(flat))).toBeNull();
  });

  it("ignores null/zero deltas and ties broken by first occurrence", () => {
    const row = makeRow({
      usageScore: 80,
      paymentScore: 50,
      supportScore: null,
      engagementScore: 90,
      npsScore: 60,
      previousSnapshot: {
        computedAt: "2026-04-13T00:00:00.000Z",
        compositeScore: 70,
        usageScore: 80, // delta 0 → ignored
        paymentScore: 60, // delta -10
        supportScore: 75, // null current → null delta, ignored
        engagementScore: 80, // delta +10 (ties payment in absolute value)
        npsScore: 60, // delta 0 → ignored
      },
    });
    const top = biggestDelta(buildSubScores(row));
    // Strictly greater wins; ties keep the first encountered (payment, key order).
    expect(top?.key).toBe("payment");
    expect(top?.delta).toBe(-10);
  });

  it("a positive movement wins when nothing else has bigger absolute delta", () => {
    const row = makeRow({
      usageScore: 95,
      paymentScore: 60,
      supportScore: 80,
      engagementScore: 75,
      npsScore: 65,
      previousSnapshot: {
        computedAt: "2026-04-13T00:00:00.000Z",
        compositeScore: 70,
        usageScore: 70, // +25 ← biggest
        paymentScore: 65, // -5
        supportScore: 78, // +2
        engagementScore: 75, // 0
        npsScore: 60, // +5
      },
    });
    const top = biggestDelta(buildSubScores(row));
    expect(top?.key).toBe("usage");
    expect(top?.delta).toBe(25);
  });
});

