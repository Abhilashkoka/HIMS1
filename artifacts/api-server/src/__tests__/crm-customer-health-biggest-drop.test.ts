import { describe, it, expect } from "vitest";
import {
  biggestSubScoreDropPts,
  biggestSubScoreRisePts,
  matchesMinDropFilter,
} from "../services/crm/healthScoreService";

// Pure-helper coverage for the SQL contract used by
// `GET /crm/customer-health` when `sort=biggestDrop` and/or `minDrop`
// query params are supplied. The route computes the same values in
// Postgres via GREATEST(...); these helpers mirror that contract so
// the semantics can be locked without a database round-trip.

const flat = {
  usageScore: 70,
  paymentScore: 70,
  supportScore: 70,
  engagementScore: 70,
  npsScore: 70,
};

describe("biggestSubScoreDropPts / biggestSubScoreRisePts", () => {
  it("returns 0 when prev is null (first snapshot)", () => {
    expect(biggestSubScoreDropPts(flat, null)).toBe(0);
    expect(biggestSubScoreRisePts(flat, null)).toBe(0);
  });

  it("returns 0 when nothing moved", () => {
    expect(biggestSubScoreDropPts(flat, flat)).toBe(0);
    expect(biggestSubScoreRisePts(flat, flat)).toBe(0);
  });

  it("picks the largest drop across the five sub-scores", () => {
    const curr = { ...flat, paymentScore: 50, npsScore: 65 }; // -20, -5
    expect(biggestSubScoreDropPts(curr, flat)).toBe(20);
    expect(biggestSubScoreRisePts(curr, flat)).toBe(0);
  });

  it("picks the largest rise across the five sub-scores", () => {
    const curr = { ...flat, usageScore: 95, supportScore: 80 }; // +25, +10
    expect(biggestSubScoreRisePts(curr, flat)).toBe(25);
    expect(biggestSubScoreDropPts(curr, flat)).toBe(0);
  });

  it("computes drop and rise independently when both directions move", () => {
    const curr = { ...flat, usageScore: 100, paymentScore: 60 }; // +30, -10
    expect(biggestSubScoreRisePts(curr, flat)).toBe(30);
    expect(biggestSubScoreDropPts(curr, flat)).toBe(10);
  });

  it("ignores sub-scores where either side is null", () => {
    const prev = { ...flat, usageScore: null };
    const curr = { ...flat, paymentScore: 50 };
    expect(biggestSubScoreDropPts(curr, prev)).toBe(20);
  });
});

describe("matchesMinDropFilter", () => {
  it("admits everything when minDrop is 0 or negative (filter disabled)", () => {
    expect(matchesMinDropFilter(flat, flat, 0)).toBe(true);
    expect(matchesMinDropFilter(flat, null, 0)).toBe(true);
    expect(matchesMinDropFilter(flat, flat, -5)).toBe(true);
  });

  it("rejects rows whose biggest drop is below the threshold", () => {
    const curr = { ...flat, paymentScore: 65 }; // -5
    expect(matchesMinDropFilter(curr, flat, 10)).toBe(false);
  });

  it("admits rows whose biggest drop meets the threshold and dominates rises", () => {
    const curr = { ...flat, paymentScore: 50 }; // -20
    expect(matchesMinDropFilter(curr, flat, 10)).toBe(true);
    expect(matchesMinDropFilter(curr, flat, 20)).toBe(true);
  });

  it("rejects rows where a rise is larger than any qualifying drop", () => {
    // Usage +30 dominates Payments -10; the dominant move is a rise.
    const curr = { ...flat, usageScore: 100, paymentScore: 60 };
    expect(matchesMinDropFilter(curr, flat, 5)).toBe(false);
  });

  it("admits rows where the drop ties the rise (drop wins on ties)", () => {
    // Both Usage +10 and Payments -10. Drop >= rise → passes.
    const curr = { ...flat, usageScore: 80, paymentScore: 60 };
    expect(matchesMinDropFilter(curr, flat, 5)).toBe(true);
  });

  it("rejects first-snapshot rows (no prev to compare)", () => {
    expect(matchesMinDropFilter(flat, null, 1)).toBe(false);
  });
});
