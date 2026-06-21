// Task #1065: a configurable soft floor for staff-supplied original
// registration dates. The "Original registration date" field already
// rejects unparseable and future values, but an obvious typo like
// `1925` or `0202` still slips through and pollutes partner exports.
// This floor rejects dates older than a sensible earliest year so a
// fat-fingered century can't backfill a patient to before the hospital
// (or computerised record-keeping) plausibly existed.
//
// The floor is configurable via PATIENT_REGISTERED_AT_MIN_YEAR. When
// unset (or invalid) it defaults to DEFAULT_MIN_YEAR, which is early
// enough to accept genuinely old paper records migrated from another
// system, yet still catches the year-202 / year-1 class of typos.

export const DEFAULT_REGISTERED_AT_MIN_YEAR = 1900;

export function registeredAtMinYear(): number {
  const raw = process.env.PATIENT_REGISTERED_AT_MIN_YEAR;
  if (raw == null || raw.trim() === "") return DEFAULT_REGISTERED_AT_MIN_YEAR;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_REGISTERED_AT_MIN_YEAR;
  }
  return parsed;
}

// The earliest acceptable registration instant (UTC midnight, Jan 1 of
// the configured minimum year).
export function registeredAtFloor(): Date {
  return new Date(Date.UTC(registeredAtMinYear(), 0, 1, 0, 0, 0, 0));
}

export function registeredAtFloorError(): string {
  return `registeredAt cannot be before ${registeredAtMinYear()}`;
}

// True when `d` is older than the configured floor.
export function isBeforeRegisteredAtFloor(d: Date): boolean {
  return d.getTime() < registeredAtFloor().getTime();
}
