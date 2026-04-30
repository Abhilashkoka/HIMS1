import { describe, it, expect, vi, afterEach } from "vitest";
import { formatCountdownClock, formatRetryAfterCopy } from "../Reports";

describe("formatCountdownClock", () => {
  it("renders sub-minute remaining as 00:SS, padded", () => {
    expect(formatCountdownClock(45_000)).toBe("00:45");
    expect(formatCountdownClock(5_000)).toBe("00:05");
    expect(formatCountdownClock(0)).toBe("00:00");
  });

  it("renders MM:SS for the 30-min window", () => {
    expect(formatCountdownClock(12 * 60_000 + 34_000)).toBe("12:34");
    expect(formatCountdownClock(29 * 60_000 + 59_000)).toBe("29:59");
  });

  it("rounds partial seconds up so the clock never undercounts", () => {
    expect(formatCountdownClock(30_400)).toBe("00:31");
  });

  it("clamps negative input to 00:00", () => {
    expect(formatCountdownClock(-5_000)).toBe("00:00");
  });

  it("falls back to H:MM:SS over an hour", () => {
    expect(formatCountdownClock(3_600_000 + 5 * 60_000 + 7_000)).toBe(
      "1:05:07",
    );
  });
});

describe("formatRetryAfterCopy", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders the live countdown plus wall-clock target", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-30T12:00:00Z"));
    const copy = formatRetryAfterCopy(
      new Date("2026-04-30T12:12:34Z").toISOString(),
    );
    expect(copy.startsWith("Try again in 12:34 (at ")).toBe(true);
    expect(copy.endsWith(").")).toBe(true);
  });

  it("flips to 'cooldown ended' once the deadline has passed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-30T12:30:00Z"));
    const copy = formatRetryAfterCopy(
      new Date("2026-04-30T12:00:00Z").toISOString(),
    );
    expect(copy.startsWith("You can try again now (cooldown ended at ")).toBe(
      true,
    );
  });

  it("returns empty string for malformed input", () => {
    expect(formatRetryAfterCopy("not-a-date")).toBe("");
  });
});
