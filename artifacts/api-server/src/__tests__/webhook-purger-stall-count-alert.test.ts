import { describe, it, expect } from "vitest";
import {
  evaluateStallCount,
  renderStallCountAlertEmail,
  renderStallCountRecoveryEmail,
} from "../services/webhook-purger-stall-count-alert";

const NOW = new Date("2026-04-25T12:00:00Z");
// One tick per minute — matches production cadence for the
// delivery-body purger and makes the gap-stall threshold (2× interval
// = 2 minutes) easy to reason about in tests.
const INTERVAL_MS = 60_000;

function tickAt(min: number, status: "ok" | "error") {
  return {
    ranAt: new Date(NOW.getTime() - min * 60_000).toISOString(),
    status,
  };
}

describe("evaluateStallCount", () => {
  it("returns healthy with zero count when there is no history", () => {
    const r = evaluateStallCount({
      runs: [],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 3,
      now: NOW,
    });
    expect(r.status).toBe("healthy");
    expect(r.stallCount).toBe(0);
    expect(r.threshold).toBe(3);
    expect(r.windowHours).toBe(24);
  });

  it("counts errored ticks inside the window as stalls", () => {
    const r = evaluateStallCount({
      runs: [
        tickAt(1, "error"),
        tickAt(2, "ok"),
        tickAt(3, "error"),
        tickAt(4, "ok"),
        tickAt(5, "error"),
      ],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 3,
      now: NOW,
    });
    expect(r.stallCount).toBe(3);
    expect(r.status).toBe("alerting");
  });

  it("ignores errored ticks that fell outside the window", () => {
    // The newest tick is errored AND inside the 24h window. Its gap
    // to the next-older tick (which is outside the window) is huge,
    // so the gap-stall rule adds 1 too — matching the
    // `getDeliveryBodyRetentionStats.stalls24h` definition exactly.
    // The two outside-the-window errored ticks contribute nothing.
    const r = evaluateStallCount({
      runs: [
        tickAt(60, "error"), // 1h ago — inside window
        tickAt(60 * 25, "error"), // 25h ago — outside 24h window
        tickAt(60 * 26, "error"), // outside
      ],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 5,
      now: NOW,
    });
    expect(r.stallCount).toBe(2);
    expect(r.status).toBe("healthy");
  });

  it("only counts stalls inside the window even when older ticks are erroring", () => {
    // Sanity-check: with only out-of-window ticks, count is 0 and
    // status is healthy — the rolling window genuinely throws away
    // old failures.
    const r = evaluateStallCount({
      runs: [
        tickAt(60 * 25, "error"),
        tickAt(60 * 26, "error"),
        tickAt(60 * 27, "error"),
      ],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 1,
      now: NOW,
    });
    expect(r.stallCount).toBe(0);
    expect(r.status).toBe("healthy");
  });

  it("counts gap stalls when successive ticks are more than 2x the interval apart", () => {
    // Two ticks 5 minutes apart with a 1-minute interval → gap (5m) >
    // 2 minute threshold → counts as a stall on the newer tick.
    const r = evaluateStallCount({
      runs: [tickAt(1, "ok"), tickAt(6, "ok")],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 1,
      now: NOW,
    });
    expect(r.stallCount).toBe(1);
    expect(r.status).toBe("alerting");
  });

  it("does not count gaps when successive ticks are within 2x the interval", () => {
    const r = evaluateStallCount({
      runs: [tickAt(1, "ok"), tickAt(2, "ok"), tickAt(3, "ok")],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 1,
      now: NOW,
    });
    expect(r.stallCount).toBe(0);
    expect(r.status).toBe("healthy");
  });

  it("treats an errored tick + a long gap on the same row as two stalls", () => {
    // Newest tick is errored AND the gap to the next-newest tick is
    // longer than 2× the interval — both signals should fire so the
    // count matches the admin-page sparkline definition exactly.
    const r = evaluateStallCount({
      runs: [tickAt(1, "error"), tickAt(10, "ok")],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 1,
      now: NOW,
    });
    expect(r.stallCount).toBe(2);
    expect(r.status).toBe("alerting");
  });

  it("is healthy when stall count equals threshold minus one", () => {
    const r = evaluateStallCount({
      runs: [tickAt(1, "error"), tickAt(2, "error")],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 3,
      now: NOW,
    });
    expect(r.stallCount).toBe(2);
    expect(r.status).toBe("healthy");
  });

  it("alerts at exactly the threshold (count >= threshold)", () => {
    const r = evaluateStallCount({
      runs: [tickAt(1, "error"), tickAt(2, "error"), tickAt(3, "error")],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 3,
      now: NOW,
    });
    expect(r.stallCount).toBe(3);
    expect(r.status).toBe("alerting");
  });

  it("disables gap detection when purgeIntervalMs is 0", () => {
    // Without a known interval we can't distinguish "scheduled gap"
    // from "stalled gap"; only errored ticks should count.
    const r = evaluateStallCount({
      runs: [tickAt(1, "ok"), tickAt(60, "ok"), tickAt(120, "error")],
      purgeIntervalMs: 0,
      windowHours: 24,
      threshold: 1,
      now: NOW,
    });
    expect(r.stallCount).toBe(1);
  });

  it("rejects malformed timestamps without throwing", () => {
    const r = evaluateStallCount({
      runs: [
        { ranAt: "not-a-date", status: "error" },
        tickAt(1, "error"),
      ],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 1,
      now: NOW,
    });
    expect(r.stallCount).toBe(1);
  });

  it("accepts unsorted history (sorts internally)", () => {
    // Sorted desc internally → 1m, 5m, 10m. Two errored ticks (1m,
    // 5m) plus two gap stalls (1m→5m gap=4m, 5m→10m gap=5m, both
    // exceed 2× the 1-minute interval). Total = 4. The point of the
    // test is that the same input produces the same count regardless
    // of input order; the sorted-version test "counts errored ticks
    // inside the window as stalls" already exercises the count path
    // directly.
    const r = evaluateStallCount({
      runs: [tickAt(10, "ok"), tickAt(1, "error"), tickAt(5, "error")],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 2,
      now: NOW,
    });
    expect(r.stallCount).toBe(4);
    expect(r.status).toBe("alerting");

    const sorted = evaluateStallCount({
      runs: [tickAt(1, "error"), tickAt(5, "error"), tickAt(10, "ok")],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 24,
      threshold: 2,
      now: NOW,
    });
    expect(sorted.stallCount).toBe(r.stallCount);
  });

  it("reports the rolling window in the result", () => {
    const r = evaluateStallCount({
      runs: [],
      purgeIntervalMs: INTERVAL_MS,
      windowHours: 6,
      threshold: 3,
      now: NOW,
    });
    expect(r.windowHours).toBe(6);
    expect(r.windowTo).toBe(NOW.toISOString());
    expect(new Date(r.windowFrom).getTime()).toBe(
      NOW.getTime() - 6 * 60 * 60 * 1000,
    );
  });
});

describe("stall-count alert email rendering", () => {
  it("renders the alert email with the stall count and threshold", () => {
    const r = renderStallCountAlertEmail(
      {
        status: "alerting",
        stallCount: 5,
        threshold: 3,
        windowHours: 24,
        windowFrom: "2026-04-24T12:00:00.000Z",
        windowTo: "2026-04-25T12:00:00.000Z",
      },
      "https://example.com/admin/webhooks",
    );
    expect(r.subject).toMatch(/delivery-body purger stalled/i);
    expect(r.subject).toContain("5");
    expect(r.subject).toContain("24h");
    expect(r.text).toContain("5");
    expect(r.text).toContain("3");
    expect(r.text).toContain("https://example.com/admin/webhooks");
    expect(r.html).toContain("https://example.com/admin/webhooks");
    expect(r.html).toContain("5");
  });

  it("uses singular noun when stall count is 1", () => {
    const r = renderStallCountAlertEmail(
      {
        status: "alerting",
        stallCount: 1,
        threshold: 1,
        windowHours: 24,
        windowFrom: "2026-04-24T12:00:00.000Z",
        windowTo: "2026-04-25T12:00:00.000Z",
      },
      "https://example.com/admin/webhooks",
    );
    expect(r.subject).toMatch(/1 time /);
  });

  it("renders a recovery email", () => {
    const r = renderStallCountRecoveryEmail(
      {
        status: "healthy",
        stallCount: 1,
        threshold: 3,
        windowHours: 24,
        windowFrom: "2026-04-24T12:00:00.000Z",
        windowTo: "2026-04-25T12:00:00.000Z",
      },
      "https://example.com/admin/webhooks",
      NOW,
    );
    expect(r.subject).toMatch(/recovered/i);
    expect(r.text).toContain("1");
    expect(r.text).toContain("3");
    expect(r.text).toContain(NOW.toISOString());
    expect(r.html).toContain("https://example.com/admin/webhooks");
  });
});
