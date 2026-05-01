/**
 * Shared ISO 8601 date-range parser for the partner v1 API.
 *
 * Originally inlined inside `GET /api/v1/bills`; lifted here so
 * `/v1/visits` and `/v1/patients` can apply the exact same validation
 * rules (date-only or full ISO, strict calendar check, inclusive
 * end-of-day for date-only `to`, 400 on garbage / inverted range).
 */

/**
 * Parse an ISO 8601 date or datetime string into a `Date`. Returns
 * `null` for anything that isn't ISO-shaped, fails the calendar
 * check, or that `new Date` can't parse.
 *
 * Examples accepted: `2026-04-01`, `2026-04-01T00:00:00Z`, `2026-04-01T12:30:00+05:30`.
 * Examples rejected: `garbage`, `1`, `2026-13-99`, `2026-02-31`.
 */
export function parseISODate(raw: string): Date | null {
  // Require an ISO-shaped string up front; `new Date()` will happily
  // parse "1" or "garbage" on some runtimes which we don't want here.
  const m = /^(\d{4})-(\d{2})-(\d{2})([T\s][\d:.+\-Z]+)?$/.exec(raw);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  // Strict calendar check — reject e.g. 2026-02-31 instead of letting
  // `new Date` silently roll over to March.
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() !== mo - 1 ||
    probe.getUTCDate() !== d
  ) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** True if `raw` is the date-only form `YYYY-MM-DD` (no time component). */
export function isDateOnly(raw: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(raw);
}

export type DateRangeResult =
  | { ok: true; from: Date | null; to: Date | null }
  | { ok: false; status: 400; error: string };

/**
 * Parse the `from=` / `to=` query params with the same rules the
 * `/v1/bills` route ships:
 *   - both are optional, both inclusive
 *   - date-only `to` is extended to end-of-day (23:59:59.999)
 *   - garbage / inverted ranges return a 400 error message
 *
 * Returns either `{ ok: true, from, to }` for the route to slot into
 * its WHERE clause, or `{ ok: false, status: 400, error }` for the
 * route to send back verbatim.
 */
export function parseDateRangeQuery(
  fromRawIn: unknown,
  toRawIn: unknown,
): DateRangeResult {
  const fromRaw = typeof fromRawIn === "string" ? fromRawIn.trim() : "";
  const toRaw = typeof toRawIn === "string" ? toRawIn.trim() : "";
  let fromDate: Date | null = null;
  let toDate: Date | null = null;
  if (fromRaw !== "") {
    fromDate = parseISODate(fromRaw);
    if (!fromDate) {
      return {
        ok: false,
        status: 400,
        error: "invalid 'from' date; expected ISO 8601 (e.g. 2026-04-01 or 2026-04-01T00:00:00Z)",
      };
    }
  }
  if (toRaw !== "") {
    toDate = parseISODate(toRaw);
    if (!toDate) {
      return {
        ok: false,
        status: 400,
        error: "invalid 'to' date; expected ISO 8601 (e.g. 2026-04-30 or 2026-04-30T23:59:59Z)",
      };
    }
    // Date-only `to` should include the entire day (treat as end-of-day).
    if (isDateOnly(toRaw)) {
      toDate = new Date(toDate.getTime() + 24 * 60 * 60 * 1000 - 1);
    }
  }
  if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
    return { ok: false, status: 400, error: "'from' must be on or before 'to'" };
  }
  return { ok: true, from: fromDate, to: toDate };
}

export type DateFieldResult<T extends string> =
  | { ok: true; value: T }
  | { ok: false; status: 400; error: string; allowed: readonly T[] };

/**
 * Parse an optional `dateField=` query param against an allow-list.
 *
 * Mirrors the validation `/v1/bills` ships inline (see public-api.ts):
 *   - missing/empty value falls through to `defaultValue`
 *   - case-insensitive match against `allowed`
 *   - anything else returns 400 with the allow-list verbatim so
 *     partners can render the choices in error messages / UIs.
 *
 * Lifted out so `/v1/visits` and `/v1/patients` can apply the exact
 * same shape — partners running reconciliation jobs ("which rows
 * landed in our system in this window") asked for the same
 * `created_at` toggle on the other two endpoints.
 */
export function parseDateFieldQuery<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  defaultValue: T,
): DateFieldResult<T> {
  const trimmed = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const value = (trimmed === "" ? defaultValue : trimmed) as T;
  if (!allowed.includes(value)) {
    return {
      ok: false,
      status: 400,
      error: `invalid 'dateField'; expected one of: ${allowed.join(", ")}`,
      allowed,
    };
  }
  return { ok: true, value };
}
