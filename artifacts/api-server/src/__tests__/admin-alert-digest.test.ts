import { describe, it, expect } from "vitest";
import { computeDigestDueState, type DigestSettingsLike } from "../services/admin-alert-digest-schedule";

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
