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

/**
 * Convert a wall-clock instant (year/month/day/hour/minute) interpreted in the
 * given IANA timezone into the corresponding UTC `Date`. Implemented by
 * iterative correction so it works for any zone Intl knows about, including
 * fractional-hour offsets like Asia/Kolkata (+05:30).
 *
 * Best-effort across DST gaps/overlaps: for nonexistent local times the
 * returned instant lands close to the requested wall clock but may differ by
 * the DST jump amount. Acceptable for the digest preview because real
 * deployments configure quiet hours like 09:00 IST that are never affected.
 */
function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  tz: string,
): Date {
  let ts = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 4; i++) {
    const zp = getZonedParts(new Date(ts), tz);
    const desired = Date.UTC(year, month - 1, day, hour, minute, 0);
    const observed = Date.UTC(
      zp.year,
      zp.month - 1,
      zp.day,
      zp.hour,
      zp.minute,
      0,
    );
    const diff = desired - observed;
    if (diff === 0) return new Date(ts);
    ts += diff;
  }
  return new Date(ts);
}

/**
 * Compute the next strictly-future instant at which the digest will fire,
 * given the supplied settings, or `null` when the digest is disabled / off.
 *
 * "Strictly future" means: if `now` already matches the trigger to the
 * minute, the returned timestamp is the *following* period's trigger (e.g.
 * for hourly @ minute 0, asking at 09:00:00 returns 10:00:00). This matches
 * the admin's mental model of "when will the next digest go out from here".
 *
 * The returned Date is a UTC instant; render it in the user's chosen
 * timezone for display.
 */
export function computeNextTriggerAt(
  settings: DigestSettingsLike,
  now: Date,
): Date | null {
  if (!settings.enabled || settings.frequency === "off") {
    return null;
  }
  const z = getZonedParts(now, settings.timezone);

  if (settings.frequency === "hourly") {
    // Local minute repeats every hour; the offset between UTC minute and
    // local minute is preserved by zoned-time arithmetic. Step forward by
    // (target - current + 60) % 60 minutes — and if that's 0, jump a full
    // hour so the result is strictly in the future.
    const minutesUntil =
      ((settings.minuteOfHour - z.minute + 60) % 60) || 60;
    return new Date(now.getTime() + minutesUntil * 60 * 1000);
  }

  if (settings.frequency === "daily") {
    const candidateToday = zonedTimeToUtc(
      z.year,
      z.month,
      z.day,
      settings.hourOfDay,
      settings.minuteOfHour,
      settings.timezone,
    );
    if (candidateToday.getTime() > now.getTime()) {
      return candidateToday;
    }
    // Roll to the next local day. Using noon UTC of (z.day + 1) as a probe
    // avoids the DST-gap edges around midnight; we then read back the local
    // y/m/d and build the trigger from there.
    const probe = new Date(Date.UTC(z.year, z.month - 1, z.day + 1, 12, 0, 0));
    const nz = getZonedParts(probe, settings.timezone);
    return zonedTimeToUtc(
      nz.year,
      nz.month,
      nz.day,
      settings.hourOfDay,
      settings.minuteOfHour,
      settings.timezone,
    );
  }

  // weekly
  const daysAhead = (settings.dayOfWeek - z.weekday + 7) % 7;
  const probe = new Date(
    Date.UTC(z.year, z.month - 1, z.day + daysAhead, 12, 0, 0),
  );
  const bz = getZonedParts(probe, settings.timezone);
  const candidate = zonedTimeToUtc(
    bz.year,
    bz.month,
    bz.day,
    settings.hourOfDay,
    settings.minuteOfHour,
    settings.timezone,
  );
  if (candidate.getTime() > now.getTime()) {
    return candidate;
  }
  const nextProbe = new Date(
    Date.UTC(z.year, z.month - 1, z.day + daysAhead + 7, 12, 0, 0),
  );
  const nz = getZonedParts(nextProbe, settings.timezone);
  return zonedTimeToUtc(
    nz.year,
    nz.month,
    nz.day,
    settings.hourOfDay,
    settings.minuteOfHour,
    settings.timezone,
  );
}
