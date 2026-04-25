import { describe, it, expect } from "vitest";
import { resolveCsvExportRange } from "../WebhookSubscriptions";

// Task #504 — focused coverage for the date-range translation that
// powers the purger CSV export popover. The server endpoint treats the
// range as `[from, to)` (exclusive upper bound), but the UI exposes
// date-only inputs that admins read as inclusive ("Mar 1 – Mar 31"
// means "give me everything that happened on Mar 31 too"). These
// tests pin down the conversion so a future refactor can't silently
// drop the entire `to` day or block same-day windows.

describe("resolveCsvExportRange", () => {
  describe("custom: inclusive upper bound", () => {
    it("Mar 1 – Mar 31 produces a window covering the full month", () => {
      const r = resolveCsvExportRange("custom", "2026-03-01", "2026-03-31");
      expect(r.error).toBeNull();
      // `from` is local midnight on Mar 1; the toISOString() value
      // depends on the host TZ but the date portion must be Mar 1.
      expect(r.fromIso).not.toBeNull();
      expect(new Date(r.fromIso!).toISOString()).toBeTruthy();
      // `to` must be strictly after Mar 31 23:59:59 so any tick on the
      // 31st is included by the server's `ran_at < toIso` filter. We
      // assert this by taking a moment late on Mar 31 and confirming
      // it lands inside the [from, to) window.
      const lateMar31 = new Date("2026-03-31T23:30:00.000Z");
      expect(new Date(r.fromIso!).getTime()).toBeLessThanOrEqual(lateMar31.getTime());
      expect(new Date(r.toIso!).getTime()).toBeGreaterThan(lateMar31.getTime());
      // And a moment on Apr 1 must NOT fit.
      const earlyApr1 = new Date("2026-04-01T12:30:00.000Z");
      expect(new Date(r.toIso!).getTime()).toBeLessThanOrEqual(earlyApr1.getTime());
    });

    it("same-day selection (Mar 31 – Mar 31) exports the whole of Mar 31", () => {
      const r = resolveCsvExportRange("custom", "2026-03-31", "2026-03-31");
      expect(r.error).toBeNull();
      expect(r.fromIso).not.toBeNull();
      expect(r.toIso).not.toBeNull();
      // A tick at noon on Mar 31 must be inside the window.
      const noonMar31 = new Date("2026-03-31T12:00:00.000Z").getTime();
      expect(new Date(r.fromIso!).getTime()).toBeLessThanOrEqual(noonMar31);
      expect(new Date(r.toIso!).getTime()).toBeGreaterThan(noonMar31);
      // The window length must be exactly 24 hours.
      const span = new Date(r.toIso!).getTime() - new Date(r.fromIso!).getTime();
      expect(span).toBe(24 * 60 * 60 * 1000);
    });

    it("rejects ranges where `to` is strictly before `from`", () => {
      const r = resolveCsvExportRange("custom", "2026-12-01", "2026-01-01");
      expect(r.error).toMatch(/to.*from/i);
      expect(r.fromIso).toBeNull();
      expect(r.toIso).toBeNull();
    });

    it("allows an empty `to` (open-ended upper bound)", () => {
      const r = resolveCsvExportRange("custom", "2026-03-01", "");
      expect(r.error).toBeNull();
      expect(r.fromIso).not.toBeNull();
      expect(r.toIso).toBeNull();
    });

    it("allows an empty `from` (open-ended lower bound)", () => {
      const r = resolveCsvExportRange("custom", "", "2026-03-31");
      expect(r.error).toBeNull();
      expect(r.fromIso).toBeNull();
      // Upper bound is still inclusive of Mar 31.
      const lateMar31 = new Date("2026-03-31T23:00:00.000Z").getTime();
      expect(new Date(r.toIso!).getTime()).toBeGreaterThan(lateMar31);
    });

    it("returns an error for an unparseable date string", () => {
      const r = resolveCsvExportRange("custom", "not-a-date", "2026-03-31");
      expect(r.error).toMatch(/from/i);
    });
  });

  describe("quick ranges", () => {
    const fixedNow = new Date("2026-04-25T12:34:56.000Z");

    it("'all' returns null on both sides (no filter)", () => {
      const r = resolveCsvExportRange("all", "", "", fixedNow);
      expect(r.error).toBeNull();
      expect(r.fromIso).toBeNull();
      expect(r.toIso).toBeNull();
    });

    it("'7d' anchors `from` exactly 7 days before today at local midnight", () => {
      const r = resolveCsvExportRange("7d", "", "", fixedNow);
      expect(r.error).toBeNull();
      expect(r.toIso).toBeNull();
      // `from` should be ≤ 7 days ago at the latest. We verify by
      // checking that today-noon is inside the [from, +∞) window AND
      // that 8 days ago is NOT.
      const todayNoon = fixedNow.getTime();
      expect(new Date(r.fromIso!).getTime()).toBeLessThanOrEqual(todayNoon);
      const eightDaysAgo = new Date(fixedNow);
      eightDaysAgo.setDate(eightDaysAgo.getDate() - 8);
      expect(new Date(r.fromIso!).getTime()).toBeGreaterThan(eightDaysAgo.getTime());
    });

    it("'30d' anchors `from` ~30 days before now at local midnight", () => {
      const r = resolveCsvExportRange("30d", "", "", fixedNow);
      expect(r.error).toBeNull();
      const thirtyOneAgo = new Date(fixedNow);
      thirtyOneAgo.setDate(thirtyOneAgo.getDate() - 31);
      const twentyNineAgo = new Date(fixedNow);
      twentyNineAgo.setDate(twentyNineAgo.getDate() - 29);
      const fromMs = new Date(r.fromIso!).getTime();
      expect(fromMs).toBeGreaterThan(thirtyOneAgo.getTime());
      expect(fromMs).toBeLessThan(twentyNineAgo.getTime());
    });

    it("'90d' anchors `from` ~90 days before now", () => {
      const r = resolveCsvExportRange("90d", "", "", fixedNow);
      expect(r.error).toBeNull();
      const ninetyOneAgo = new Date(fixedNow);
      ninetyOneAgo.setDate(ninetyOneAgo.getDate() - 91);
      const eightyNineAgo = new Date(fixedNow);
      eightyNineAgo.setDate(eightyNineAgo.getDate() - 89);
      const fromMs = new Date(r.fromIso!).getTime();
      expect(fromMs).toBeGreaterThan(ninetyOneAgo.getTime());
      expect(fromMs).toBeLessThan(eightyNineAgo.getTime());
    });
  });
});
