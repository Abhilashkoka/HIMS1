import { describe, it, expect } from "vitest";
import {
  HISTORY_DATE_PRESETS,
  normalizeHistoryDatePresetId,
  recomputePresetRange,
  derivePresetId,
} from "./auditHistoryDates";

// Task #1439 — the audit panel persists which quick-pick preset the
// admin last activated so it can re-anchor the range to "today" on the
// next visit. These pure helpers back that behaviour: re-narrowing a
// stored id, recomputing its range against an arbitrary "now", and
// deriving the active preset from resolved dates on the realtime path.

// A fixed reference instant well away from any boundary so the
// arithmetic below is unambiguous (mid-month, mid-quarter).
const NOW = new Date(2026, 4, 20); // 2026-05-20 (May = month index 4)

describe("normalizeHistoryDatePresetId", () => {
  it("accepts every known preset id", () => {
    for (const p of HISTORY_DATE_PRESETS) {
      expect(normalizeHistoryDatePresetId(p.id)).toBe(p.id);
    }
  });

  it("rejects unknown / non-string values", () => {
    expect(normalizeHistoryDatePresetId("last5")).toBeNull();
    expect(normalizeHistoryDatePresetId("")).toBeNull();
    expect(normalizeHistoryDatePresetId(undefined)).toBeNull();
    expect(normalizeHistoryDatePresetId(null)).toBeNull();
    expect(normalizeHistoryDatePresetId(7)).toBeNull();
  });
});

describe("recomputePresetRange", () => {
  it("returns null for a null/unknown id", () => {
    expect(recomputePresetRange(null, NOW)).toBeNull();
    expect(recomputePresetRange(undefined, NOW)).toBeNull();
    // @ts-expect-error — intentionally passing a stale id from an older client
    expect(recomputePresetRange("last90", NOW)).toBeNull();
  });

  it("re-anchors 'Last 7 days' to the given now (inclusive of today)", () => {
    expect(recomputePresetRange("last7", NOW)).toEqual({
      fromDate: "2026-05-14",
      toDate: "2026-05-20",
    });
  });

  it("re-anchors 'Last 30 days' to the given now", () => {
    expect(recomputePresetRange("last30", NOW)).toEqual({
      fromDate: "2026-04-21",
      toDate: "2026-05-20",
    });
  });

  it("anchors 'This quarter' to the quarter start", () => {
    expect(recomputePresetRange("quarter", NOW)).toEqual({
      fromDate: "2026-04-01",
      toDate: "2026-05-20",
    });
  });

  it("anchors 'Year to date' to Jan 1", () => {
    expect(recomputePresetRange("ytd", NOW)).toEqual({
      fromDate: "2026-01-01",
      toDate: "2026-05-20",
    });
  });

  it("tracks a moving 'now' so the same id yields a different range later", () => {
    const later = new Date(2026, 4, 27); // one week on
    expect(recomputePresetRange("last7", later)).toEqual({
      fromDate: "2026-05-21",
      toDate: "2026-05-27",
    });
  });
});

describe("derivePresetId", () => {
  it("derives the preset whose freshly-computed range matches the dates", () => {
    const r = recomputePresetRange("last7", NOW)!;
    expect(derivePresetId(r.fromDate, r.toDate, NOW)).toBe("last7");
  });

  it("returns null for a literal range that matches no preset", () => {
    expect(derivePresetId("2026-05-01", "2026-05-10", NOW)).toBeNull();
  });

  it("returns null when either bound is empty", () => {
    expect(derivePresetId("", "2026-05-20", NOW)).toBeNull();
    expect(derivePresetId("2026-05-14", "", NOW)).toBeNull();
  });

  it("does not match a preset's stale dates against a later now", () => {
    const stale = recomputePresetRange("last7", NOW)!; // anchored to May 20
    const later = new Date(2026, 4, 27);
    // Same dates, but a week later they're no longer "last 7 days".
    expect(derivePresetId(stale.fromDate, stale.toDate, later)).toBeNull();
  });
});
