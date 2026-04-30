import { describe, it, expect } from "vitest";
import { biggestSubScoreMover } from "../services/crm/healthScoreService";

// Pure-helper coverage for the "Biggest Mover Sub-score" / "Biggest
// Mover Delta" columns added to the CSV export by Task #679. Mirrors
// the front-end `biggestDelta()` contract in CustomerHealth.tsx so the
// dashboard's "Biggest weekly change" cell and the CSV export name the
// same dimension and report the same signed delta for every row.

const flat = {
  usageScore: 70,
  paymentScore: 70,
  supportScore: 70,
  engagementScore: 70,
  npsScore: 70,
};

describe("biggestSubScoreMover", () => {
  it("returns null when there is no previous snapshot", () => {
    expect(biggestSubScoreMover(flat, null)).toBeNull();
  });

  it("returns null when nothing moved", () => {
    expect(biggestSubScoreMover(flat, flat)).toBeNull();
  });

  it("picks the dimension with the largest absolute delta (drop)", () => {
    const curr = { ...flat, paymentScore: 50, npsScore: 65 }; // -20, -5
    const top = biggestSubScoreMover(curr, flat);
    expect(top).toMatchObject({
      key: "payment",
      label: "Payments",
      current: 50,
      previous: 70,
      delta: -20,
    });
  });

  it("picks the dimension with the largest absolute delta (rise)", () => {
    const curr = { ...flat, usageScore: 95, supportScore: 80 }; // +25, +10
    const top = biggestSubScoreMover(curr, flat);
    expect(top).toMatchObject({
      key: "usage",
      label: "Usage",
      delta: 25,
    });
  });

  it("compares deltas by magnitude regardless of direction", () => {
    // Usage rose 10, NPS dropped 30 → NPS wins because |Δ| is larger.
    const curr = { ...flat, usageScore: 80, npsScore: 40 };
    const top = biggestSubScoreMover(curr, flat);
    expect(top?.key).toBe("nps");
    expect(top?.delta).toBe(-30);
  });

  it("preserves the sign of the delta so the CSV can prefix with +/-", () => {
    const dropTop = biggestSubScoreMover(
      { ...flat, paymentScore: 40 },
      flat,
    );
    expect(dropTop?.delta).toBeLessThan(0);

    const riseTop = biggestSubScoreMover(
      { ...flat, usageScore: 95 },
      flat,
    );
    expect(riseTop?.delta).toBeGreaterThan(0);
  });

  it("ignores dimensions where either side is null", () => {
    // Usage previous is null → skipped even though current dropped 30.
    // Payment previous is 70, current is 50 → drop of 20 wins.
    const prev = { ...flat, usageScore: null };
    const curr = { ...flat, usageScore: 40, paymentScore: 50 };
    const top = biggestSubScoreMover(curr, prev);
    expect(top?.key).toBe("payment");
    expect(top?.delta).toBe(-20);
  });

  it("returns null when every comparable dimension is null on one side", () => {
    const prev = {
      usageScore: null,
      paymentScore: null,
      supportScore: null,
      engagementScore: null,
      npsScore: null,
    };
    expect(biggestSubScoreMover(flat, prev)).toBeNull();
  });

  it("breaks ties on absolute magnitude in a stable, documented order", () => {
    // Usage +10 and NPS -10 tie on |Δ|. The helper iterates in
    // usage → payment → support → engagement → nps order and only
    // updates `best` on a *strictly greater* magnitude, so the first
    // dimension reached wins. Locking this so a future tweak doesn't
    // silently swap which dimension the dashboard cell labels.
    const curr = { ...flat, usageScore: 80, npsScore: 60 };
    const top = biggestSubScoreMover(curr, flat);
    expect(top?.key).toBe("usage");
    expect(top?.delta).toBe(10);
  });
});
