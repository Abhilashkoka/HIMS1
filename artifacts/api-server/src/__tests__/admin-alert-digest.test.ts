import { describe, it, expect } from "vitest";
import {
  computeDigestDueState,
  computeNextTriggerAt,
  type DigestSettingsLike,
} from "../services/admin-alert-digest-schedule";

function baseSettings(overrides: Partial<DigestSettingsLike> = {}): DigestSettingsLike {
  return {
    enabled: true,
    frequency: "daily",
    hourOfDay: 13,
    minuteOfHour: 0,
    dayOfWeek: 1,
    timezone: "UTC",
    lastSentAt: null,
    lastPeriodId: null,
    updatedAt: null,
    ...overrides,
  } as DigestSettingsLike;
}

describe("computeDigestDueState", () => {
  it("returns not due when disabled", () => {
    const r = computeDigestDueState(
      baseSettings({ enabled: false }),
      new Date("2026-04-19T13:00:00Z"),
    );
    expect(r.due).toBe(false);
  });

  it("returns not due when frequency is off", () => {
    const r = computeDigestDueState(
      baseSettings({ frequency: "off" }),
      new Date("2026-04-19T13:00:00Z"),
    );
    expect(r.due).toBe(false);
  });

  it("daily UTC: not due before configured hour", () => {
    const r = computeDigestDueState(
      baseSettings({ frequency: "daily", hourOfDay: 13, timezone: "UTC" }),
      new Date("2026-04-19T12:59:00Z"),
    );
    expect(r.due).toBe(false);
  });

  it("daily UTC: due at configured hour, period id is YYYY-MM-DD", () => {
    const r = computeDigestDueState(
      baseSettings({ frequency: "daily", hourOfDay: 13, timezone: "UTC" }),
      new Date("2026-04-19T13:00:00Z"),
    );
    expect(r.due).toBe(true);
    expect(r.periodId).toBe("D-2026-04-19");
  });

  it("daily: not due again same period after lastPeriodId is set", () => {
    const r = computeDigestDueState(
      baseSettings({
        frequency: "daily",
        hourOfDay: 13,
        timezone: "UTC",
        lastPeriodId: "D-2026-04-19",
      }),
      new Date("2026-04-19T15:00:00Z"),
    );
    expect(r.due).toBe(false);
  });

  it("daily Asia/Kolkata (UTC+5:30): 13:00 IST corresponds to 07:30 UTC", () => {
    const before = computeDigestDueState(
      baseSettings({ frequency: "daily", hourOfDay: 13, timezone: "Asia/Kolkata" }),
      new Date("2026-04-19T07:00:00Z"),
    );
    expect(before.due).toBe(false);

    const at = computeDigestDueState(
      baseSettings({ frequency: "daily", hourOfDay: 13, timezone: "Asia/Kolkata" }),
      new Date("2026-04-19T07:30:00Z"),
    );
    expect(at.due).toBe(true);
  });

  it("hourly: due at configured minute, period id includes hour", () => {
    const r = computeDigestDueState(
      baseSettings({ frequency: "hourly", minuteOfHour: 30, timezone: "UTC" }),
      new Date("2026-04-19T13:30:00Z"),
    );
    expect(r.due).toBe(true);
    expect(r.periodId).toBe("H-2026-04-19T13");
  });

  it("hourly: not due before configured minute", () => {
    const r = computeDigestDueState(
      baseSettings({ frequency: "hourly", minuteOfHour: 30, timezone: "UTC" }),
      new Date("2026-04-19T13:29:00Z"),
    );
    expect(r.due).toBe(false);
  });

  it("weekly: due on configured weekday at configured time", () => {
    // 2026-04-20 is a Monday in UTC.
    const r = computeDigestDueState(
      baseSettings({
        frequency: "weekly",
        dayOfWeek: 1,
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "UTC",
      }),
      new Date("2026-04-20T09:00:00Z"),
    );
    expect(r.due).toBe(true);
    expect(r.periodId?.startsWith("W-")).toBe(true);
  });

  it("weekly: not due earlier in the same week", () => {
    // 2026-04-19 is a Sunday — before the configured Monday trigger.
    const r = computeDigestDueState(
      baseSettings({
        frequency: "weekly",
        dayOfWeek: 1,
        hourOfDay: 9,
        timezone: "UTC",
      }),
      new Date("2026-04-19T09:00:00Z"),
    );
    expect(r.due).toBe(false);
  });
});

describe("computeNextTriggerAt", () => {
  it("returns null when disabled", () => {
    const r = computeNextTriggerAt(
      baseSettings({ enabled: false }),
      new Date("2026-04-19T08:00:00Z"),
    );
    expect(r).toBeNull();
  });

  it("returns null when frequency is off", () => {
    const r = computeNextTriggerAt(
      baseSettings({ frequency: "off" }),
      new Date("2026-04-19T08:00:00Z"),
    );
    expect(r).toBeNull();
  });

  it("hourly: returns next minute mark within the same hour", () => {
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "hourly",
        minuteOfHour: 30,
        timezone: "UTC",
      }),
      new Date("2026-04-19T13:10:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-04-19T13:30:00.000Z");
  });

  it("hourly: rolls into the next hour when target minute already passed", () => {
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "hourly",
        minuteOfHour: 0,
        timezone: "UTC",
      }),
      new Date("2026-04-19T13:30:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-04-19T14:00:00.000Z");
  });

  it("hourly: when current minute equals target, returns the next hour (strictly future)", () => {
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "hourly",
        minuteOfHour: 0,
        timezone: "UTC",
      }),
      new Date("2026-04-19T09:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-04-19T10:00:00.000Z");
  });

  it("daily UTC: returns today's trigger when still in the future", () => {
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "daily",
        hourOfDay: 13,
        minuteOfHour: 0,
        timezone: "UTC",
      }),
      new Date("2026-04-19T11:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-04-19T13:00:00.000Z");
  });

  it("daily UTC: rolls to tomorrow when today's trigger has passed", () => {
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "daily",
        hourOfDay: 13,
        minuteOfHour: 0,
        timezone: "UTC",
      }),
      new Date("2026-04-19T15:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-04-20T13:00:00.000Z");
  });

  it("daily Asia/Kolkata (+05:30): 09:00 IST is 03:30 UTC the same day", () => {
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "daily",
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "Asia/Kolkata",
      }),
      new Date("2026-04-19T00:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-04-19T03:30:00.000Z");
  });

  it("daily across local-day boundary: late-night UTC after IST midnight rolls to next IST day", () => {
    // 2026-04-19T19:00:00Z is 2026-04-20 00:30 IST. Next 09:00 IST trigger
    // is 2026-04-20T03:30Z, NOT 2026-04-19T03:30Z (which is in the past).
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "daily",
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "Asia/Kolkata",
      }),
      new Date("2026-04-19T19:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-04-20T03:30:00.000Z");
  });

  it("weekly: returns this week's weekday when still in the future", () => {
    // 2026-04-19 is a Sunday in UTC; configured weekday Monday (1) at 09:00.
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "weekly",
        dayOfWeek: 1,
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "UTC",
      }),
      new Date("2026-04-19T09:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-04-20T09:00:00.000Z");
  });

  it("weekly: rolls to next week when configured weekday/time has passed", () => {
    // 2026-04-20 is Monday; 10:00Z is past the 09:00 trigger. Next: +7 days.
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "weekly",
        dayOfWeek: 1,
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "UTC",
      }),
      new Date("2026-04-20T10:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-04-27T09:00:00.000Z");
  });
});

describe("computeNextTriggerAt across DST transitions", () => {
  // These tests guard against the "next send drifts by an hour" bug: when the
  // next trigger falls on (or after) a DST transition, the UTC instant must
  // reflect the *post-transition* offset of the wall-clock trigger, not the
  // offset that was in effect when we asked.

  // ---------------------------------------------------------------------------
  // America/New_York — spring forward 2026-03-08 (02:00 EST -> 03:00 EDT),
  // fall back 2026-11-01 (02:00 EDT -> 01:00 EST). EST=UTC-5, EDT=UTC-4.
  // ---------------------------------------------------------------------------

  it("daily NY spring-forward: 09:00 local on the transition day is 13:00Z (EDT, UTC-4)", () => {
    // now = 06:00Z = 01:00 EST, still before the 02:00 gap. By 09:00 local the
    // clock has sprung forward to EDT, so 09:00 EDT = 13:00Z (not 14:00Z).
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "daily",
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "America/New_York",
      }),
      new Date("2026-03-08T06:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-03-08T13:00:00.000Z");
  });

  it("daily NY fall-back: 09:00 local on the transition day is 14:00Z (EST, UTC-5)", () => {
    // now = 05:00Z = 01:00 EDT (first pass), before the 02:00 EDT->01:00 EST
    // overlap. By 09:00 local the clock is back on EST, so 09:00 EST = 14:00Z.
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "daily",
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "America/New_York",
      }),
      new Date("2026-11-01T05:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-11-01T14:00:00.000Z");
  });

  it("weekly NY spring-forward: Sunday 09:00 on the transition day is 13:00Z (EDT)", () => {
    // 2026-03-08 is a Sunday (the spring-forward day). Asking the prior
    // Wednesday must land on 09:00 EDT = 13:00Z.
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "weekly",
        dayOfWeek: 0,
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "America/New_York",
      }),
      new Date("2026-03-04T09:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-03-08T13:00:00.000Z");
  });

  // ---------------------------------------------------------------------------
  // Europe/London — spring forward 2026-03-29 (01:00 GMT -> 02:00 BST),
  // fall back 2026-10-25 (02:00 BST -> 01:00 GMT). GMT=UTC+0, BST=UTC+1.
  // ---------------------------------------------------------------------------

  it("daily London spring-forward: 09:00 BST on the transition day is 08:00Z", () => {
    // now = 2026-03-28T22:00Z (GMT, day before). Today's 09:00 GMT already
    // passed, so it rolls to 2026-03-29; by 09:00 it's BST, giving 08:00Z.
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "daily",
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "Europe/London",
      }),
      new Date("2026-03-28T22:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-03-29T08:00:00.000Z");
  });

  it("daily London fall-back: 09:00 GMT on the transition day is 09:00Z", () => {
    // now = 2026-10-24T22:00Z (BST). Rolls to 2026-10-25; by 09:00 the clock
    // is back on GMT, so 09:00 GMT = 09:00Z (the offset shrank from +1 to +0).
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "daily",
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "Europe/London",
      }),
      new Date("2026-10-24T22:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-10-25T09:00:00.000Z");
  });

  it("weekly London spring-forward: Sunday 09:00 BST on the transition day is 08:00Z", () => {
    // 2026-03-29 is a Sunday (the spring-forward day).
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "weekly",
        dayOfWeek: 0,
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "Europe/London",
      }),
      new Date("2026-03-25T09:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-03-29T08:00:00.000Z");
  });

  it("weekly London fall-back: Sunday 09:00 GMT on the transition day is 09:00Z", () => {
    // 2026-10-25 is a Sunday (the fall-back day).
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "weekly",
        dayOfWeek: 0,
        hourOfDay: 9,
        minuteOfHour: 0,
        timezone: "Europe/London",
      }),
      new Date("2026-10-21T09:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-10-25T09:00:00.000Z");
  });

  // ---------------------------------------------------------------------------
  // Documented behaviour for local times that do not exist or are ambiguous.
  // computeNextTriggerAt does NOT throw or skip in these cases — it relies on
  // zonedTimeToUtc's iterative correction, which settles on a deterministic
  // instant. Real deployments configure quiet-hour triggers (e.g. 09:00) that
  // never land in a transition window, so this is acceptable best-effort
  // behaviour; these tests pin it down so any future change is intentional.
  // ---------------------------------------------------------------------------

  it("nonexistent local time (spring-forward gap) resolves to the hour BEFORE the gap", () => {
    // America/New_York 2026-03-08 jumps 02:00 -> 03:00, so 02:30 never occurs.
    // The iterative solver settles on 06:30Z, which reads back as 01:30 EST —
    // i.e. one hour before the gap rather than skipping forward into 03:30 EDT.
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "daily",
        hourOfDay: 2,
        minuteOfHour: 30,
        timezone: "America/New_York",
      }),
      new Date("2026-03-08T06:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-03-08T06:30:00.000Z");
  });

  it("ambiguous local time (fall-back overlap) resolves to the FIRST occurrence", () => {
    // America/New_York 2026-11-01 repeats 01:00-01:59 (EDT then EST). 01:30 is
    // ambiguous; the solver picks 05:30Z, which is 01:30 EDT — the first of the
    // two occurrences (before the clock falls back).
    const r = computeNextTriggerAt(
      baseSettings({
        frequency: "daily",
        hourOfDay: 1,
        minuteOfHour: 30,
        timezone: "America/New_York",
      }),
      new Date("2026-11-01T04:00:00Z"),
    );
    expect(r?.toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });
});
