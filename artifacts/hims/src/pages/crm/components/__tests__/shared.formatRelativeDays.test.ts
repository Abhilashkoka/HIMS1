import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { formatRelativeDays } from "../shared";

/**
 * `formatRelativeDays` drives the visible renewal countdown on the
 * customer-health card. These tests lock in the exact phrasing (and the
 * singular/plural handling) so a future reword of "renews today" or a flip
 * of the "overdue by" prefix is caught immediately.
 */

// Fixed "now" so the day-granularity comparison is deterministic.
const NOW = new Date("2026-05-27T12:00:00Z");

/**
 * Builds an ISO timestamp that lands on the local calendar day `days` away
 * from the frozen "now", at local noon. Anchoring to local components keeps
 * the assertions timezone-independent — `formatRelativeDays` compares at
 * day granularity in local time.
 */
function dayOffset(days: number): string {
  const now = new Date();
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + days,
    12,
    0,
    0,
  ).toISOString();
}

describe("formatRelativeDays", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("says 'renews today' for the same calendar day", () => {
    expect(formatRelativeDays(dayOffset(0))).toBe("renews today");
  });

  it("uses the singular 'day' one day in the future", () => {
    expect(formatRelativeDays(dayOffset(1))).toBe("in 1 day");
  });

  it("uses the plural 'days' several days in the future", () => {
    expect(formatRelativeDays(dayOffset(28))).toBe("in 28 days");
  });

  it("uses the singular 'day' one day overdue", () => {
    expect(formatRelativeDays(dayOffset(-1))).toBe("overdue by 1 day");
  });

  it("uses the plural 'days' several days overdue", () => {
    expect(formatRelativeDays(dayOffset(-3))).toBe("overdue by 3 days");
  });

  it("returns null for null, undefined, empty, and unparseable input", () => {
    expect(formatRelativeDays(null)).toBeNull();
    expect(formatRelativeDays(undefined)).toBeNull();
    expect(formatRelativeDays("")).toBeNull();
    expect(formatRelativeDays("not-a-date")).toBeNull();
  });
});
