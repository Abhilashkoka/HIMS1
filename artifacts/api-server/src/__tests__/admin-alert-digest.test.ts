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
  };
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
