/**
 * Pure scheduling helpers for the admin alert email digest. Kept in a
 * separate module so unit tests can import them without pulling in the email
 * stack.
 */

export type DigestFrequency = "off" | "hourly" | "daily" | "weekly";

export interface DigestSettingsLike {
  enabled: boolean;
  frequency: DigestFrequency;
  hourOfDay: number; // 0-23
  minuteOfHour: number; // 0-59
  dayOfWeek: number; // 0=Sun..6=Sat
  timezone: string;
  lastPeriodId: string | null;
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

export function getZonedParts(date: Date, tz: string): ZonedParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
  });
  const parts = fmt.formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const wkMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return {
    year: parseInt(get("year"), 10),
    month: parseInt(get("month"), 10),
    day: parseInt(get("day"), 10),
    hour: parseInt(get("hour"), 10) % 24,
    minute: parseInt(get("minute"), 10),
    weekday: wkMap[get("weekday")] ?? 0,
  };
}

export function isoWeek(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month - 1, day));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export function computeDigestDueState(
  settings: DigestSettingsLike,
  now: Date,
): { due: boolean; periodId: string | null } {
  if (!settings.enabled || settings.frequency === "off") {
    return { due: false, periodId: null };
  }
  const z = getZonedParts(now, settings.timezone);

  if (settings.frequency === "hourly") {
    const periodId = `H-${z.year}-${String(z.month).padStart(2, "0")}-${String(z.day).padStart(2, "0")}T${String(z.hour).padStart(2, "0")}`;
    const due =
      z.minute >= settings.minuteOfHour && settings.lastPeriodId !== periodId;
    return { due, periodId };
  }

  if (settings.frequency === "daily") {
    const periodId = `D-${z.year}-${String(z.month).padStart(2, "0")}-${String(z.day).padStart(2, "0")}`;
    const reachedTrigger =
      z.hour > settings.hourOfDay ||
      (z.hour === settings.hourOfDay && z.minute >= settings.minuteOfHour);
    const due = reachedTrigger && settings.lastPeriodId !== periodId;
    return { due, periodId };
  }

  const wk = isoWeek(z.year, z.month, z.day);
  const periodId = `W-${wk}`;
  const reachedDay =
    z.weekday > settings.dayOfWeek ||
    (z.weekday === settings.dayOfWeek &&
      (z.hour > settings.hourOfDay ||
        (z.hour === settings.hourOfDay && z.minute >= settings.minuteOfHour)));
  const due = reachedDay && settings.lastPeriodId !== periodId;
  return { due, periodId };
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
