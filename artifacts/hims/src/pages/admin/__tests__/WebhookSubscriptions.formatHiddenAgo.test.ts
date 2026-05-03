import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { formatHiddenAgo } from "../WebhookSubscriptions"

// Anchor "now" at a fixed instant so every bucket boundary below is
// deterministic. The helper reads Date.now() directly, so we freeze the
// clock with vi.useFakeTimers() and feed it inputs computed relative to
// NOW. This is a pure-function unit test — no DOM, no React Query, no
// userEvent — so fake timers are safe here (unlike the popover-level
// tests in WebhookSubscriptions.test.tsx, which require real timers).
const NOW = new Date("2026-05-03T12:00:00.000Z").getTime()

const DAY_MS = 24 * 60 * 60 * 1000

function isoDaysAgo(days: number): string {
  return new Date(NOW - days * DAY_MS).toISOString()
}

function isoMsAgo(ms: number): string {
  return new Date(NOW - ms).toISOString()
}

describe("formatHiddenAgo", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe("nullish / unparseable input", () => {
    it("returns 'Hidden recently' for null", () => {
      expect(formatHiddenAgo(null)).toBe("Hidden recently")
    })

    it("returns 'Hidden recently' for undefined", () => {
      expect(formatHiddenAgo(undefined)).toBe("Hidden recently")
    })

    it("returns 'Hidden recently' for empty string", () => {
      expect(formatHiddenAgo("")).toBe("Hidden recently")
    })

    it("returns 'Hidden recently' for unparseable strings", () => {
      expect(formatHiddenAgo("not-a-date")).toBe("Hidden recently")
    })
  })

  describe("future / today bucket (< 1 day)", () => {
    it("collapses future timestamps to 'Hidden today' (clock skew)", () => {
      const future = new Date(NOW + 60 * 60 * 1000).toISOString()
      expect(formatHiddenAgo(future)).toBe("Hidden today")
    })

    it("returns 'Hidden today' for the exact NOW instant", () => {
      expect(formatHiddenAgo(new Date(NOW).toISOString())).toBe("Hidden today")
    })

    it("returns 'Hidden today' for a few seconds ago", () => {
      expect(formatHiddenAgo(isoMsAgo(5_000))).toBe("Hidden today")
    })

    it("returns 'Hidden today' for several hours ago (still < 1 day)", () => {
      expect(formatHiddenAgo(isoMsAgo(23 * 60 * 60 * 1000))).toBe(
        "Hidden today",
      )
    })
  })

  describe("yesterday bucket (exactly 1 day)", () => {
    it("returns 'Hidden yesterday' at exactly 1 day", () => {
      expect(formatHiddenAgo(isoDaysAgo(1))).toBe("Hidden yesterday")
    })

    it("returns 'Hidden yesterday' just before crossing into 2 days", () => {
      expect(formatHiddenAgo(isoMsAgo(2 * DAY_MS - 1))).toBe("Hidden yesterday")
    })
  })

  describe("N days ago bucket (2..6 days)", () => {
    it("returns 'Hidden 2 days ago' at the lower edge", () => {
      expect(formatHiddenAgo(isoDaysAgo(2))).toBe("Hidden 2 days ago")
    })

    it("returns 'Hidden 3 days ago'", () => {
      expect(formatHiddenAgo(isoDaysAgo(3))).toBe("Hidden 3 days ago")
    })

    it("returns 'Hidden 6 days ago' at the upper edge", () => {
      expect(formatHiddenAgo(isoDaysAgo(6))).toBe("Hidden 6 days ago")
    })

    it("uses plural 'days' even at the 2-day boundary (no singular branch)", () => {
      expect(formatHiddenAgo(isoDaysAgo(2))).toMatch(/ days ago$/)
    })
  })

  describe("weeks bucket (7..27 days → 1..3 weeks via floor(days/7))", () => {
    it("returns 'Hidden 1 week ago' at exactly 7 days (singular)", () => {
      expect(formatHiddenAgo(isoDaysAgo(7))).toBe("Hidden 1 week ago")
    })

    it("returns 'Hidden 1 week ago' at 13 days (just below 2 weeks)", () => {
      expect(formatHiddenAgo(isoDaysAgo(13))).toBe("Hidden 1 week ago")
    })

    it("returns 'Hidden 2 weeks ago' at exactly 14 days (plural)", () => {
      expect(formatHiddenAgo(isoDaysAgo(14))).toBe("Hidden 2 weeks ago")
    })

    it("returns 'Hidden 3 weeks ago' at 21 days", () => {
      expect(formatHiddenAgo(isoDaysAgo(21))).toBe("Hidden 3 weeks ago")
    })

    it("returns 'Hidden 4 weeks ago' at 28 days (top of weeks bucket, weeks < 5)", () => {
      expect(formatHiddenAgo(isoDaysAgo(28))).toBe("Hidden 4 weeks ago")
    })

    it("returns 'Hidden 4 weeks ago' at 29 days (still weeks=4)", () => {
      expect(formatHiddenAgo(isoDaysAgo(29))).toBe("Hidden 4 weeks ago")
    })
  })

  describe("months bucket (floor(days/30) crossover)", () => {
    it("returns 'Hidden 1 month ago' at 35 days (weeks=5 → months bucket, singular)", () => {
      // 30 days still resolves to weeks=4 < 5 → "4 weeks ago"; the months
      // bucket only kicks in once floor(days/7) >= 5, i.e. at 35 days.
      expect(formatHiddenAgo(isoDaysAgo(35))).toBe("Hidden 1 month ago")
    })

    it("returns 'Hidden 1 month ago' at 45 days (months=1)", () => {
      expect(formatHiddenAgo(isoDaysAgo(45))).toBe("Hidden 1 month ago")
    })

    it("returns 'Hidden 2 months ago' at 60 days (plural)", () => {
      expect(formatHiddenAgo(isoDaysAgo(60))).toBe("Hidden 2 months ago")
    })

    it("returns 'Hidden 6 months ago' at 180 days", () => {
      expect(formatHiddenAgo(isoDaysAgo(180))).toBe("Hidden 6 months ago")
    })

    it("returns 'Hidden 11 months ago' at 330 days (just below 12 months)", () => {
      expect(formatHiddenAgo(isoDaysAgo(330))).toBe("Hidden 11 months ago")
    })
  })

  describe("years bucket (months >= 12)", () => {
    it("returns 'Hidden 1 year ago' at 365 days (singular)", () => {
      expect(formatHiddenAgo(isoDaysAgo(365))).toBe("Hidden 1 year ago")
    })

    it("returns 'Hidden 1 year ago' just before 2 years (729 days)", () => {
      expect(formatHiddenAgo(isoDaysAgo(729))).toBe("Hidden 1 year ago")
    })

    it("returns 'Hidden 2 years ago' at 730 days (plural)", () => {
      expect(formatHiddenAgo(isoDaysAgo(730))).toBe("Hidden 2 years ago")
    })

    it("returns 'Hidden 5 years ago' at 5*365 days", () => {
      expect(formatHiddenAgo(isoDaysAgo(5 * 365))).toBe("Hidden 5 years ago")
    })
  })
})
