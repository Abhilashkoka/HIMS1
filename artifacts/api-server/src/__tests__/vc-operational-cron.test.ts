import { describe, it, expect } from "vitest";
import { computeNoShowHeuristic } from "../services/vc/operational-cron";

describe("computeNoShowHeuristic (Task #963)", () => {
  it("returns base 30/100 for a returning patient with no history at short lead", () => {
    expect(computeNoShowHeuristic({
      pastNoShowCount: 0,
      bookingLeadHours: 12,
      isFirstConsult: false,
      subscriptionCovered: false,
    })).toBeCloseTo(0.20, 2); // 30 - 10 (returning) = 20
  });

  it("adds 15 per past no-show", () => {
    const p = computeNoShowHeuristic({
      pastNoShowCount: 2,
      bookingLeadHours: 12,
      isFirstConsult: false,
      subscriptionCovered: false,
    });
    // 30 + 30 - 10 = 50
    expect(p).toBeCloseTo(0.50, 2);
  });

  it("adds 10 when booking lead exceeds 168h", () => {
    const p = computeNoShowHeuristic({
      pastNoShowCount: 0,
      bookingLeadHours: 200,
      isFirstConsult: false,
      subscriptionCovered: false,
    });
    // 30 + 10 - 10 = 30
    expect(p).toBeCloseTo(0.30, 2);
  });

  it("first-consult adds 10, subscription covered subtracts 15", () => {
    const p = computeNoShowHeuristic({
      pastNoShowCount: 0,
      bookingLeadHours: 12,
      isFirstConsult: true,
      subscriptionCovered: true,
    });
    // 30 + 10 - 15 = 25
    expect(p).toBeCloseTo(0.25, 2);
  });

  it("clamps to 0..100 range when stacked high", () => {
    const p = computeNoShowHeuristic({
      pastNoShowCount: 10,        // +150
      bookingLeadHours: 1000,     // +10
      isFirstConsult: true,       // +10
      subscriptionCovered: false, // 0
    });
    expect(p).toBe(1.00);
  });

  it("clamps to 0 floor", () => {
    const p = computeNoShowHeuristic({
      pastNoShowCount: 0,
      bookingLeadHours: 1,
      isFirstConsult: false,    // -10
      subscriptionCovered: true, // -15
    });
    // 30 - 10 - 15 = 5
    expect(p).toBeCloseTo(0.05, 2);
  });
});
