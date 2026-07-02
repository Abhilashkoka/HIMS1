// Shared date helpers for the webhook audit-history surfaces — the
// big shared-view audit panel on WebhookSubscriptions and the
// per-subscription Edit history dialog. Both turn the same
// YYYY-MM-DD date pickers into the UTC start-of-day / end-of-day ISO
// timestamps the audit endpoints expect on `afterCreatedAt` /
// `beforeCreatedAt`, and both offer the same quick-pick presets, so a
// single converter keeps the panel query and the CSV export aligned.

// Convert an HTML <input type="date"> value (YYYY-MM-DD) into the
// inclusive start-of-day or end-of-day ISO timestamp the shared-view
// audit endpoints expect. Returns null for empty / structurally
// invalid input so the query builder can simply omit the param.
//
// The boundary is computed in the admin's LOCAL timezone (00:00:00
// and 23:59:59.999 local) and then serialised as a UTC ISO instant
// via `Date.prototype.toISOString()`. This is what an admin typically
// means when they pick "2026-05-20" — "everything that happened on
// the 20th in my day". The wire format is UTC ISO 8601, so the server
// side (which compares against `created_at` UTC timestamps) needs no
// changes.
export function dateInputToBoundary(value: string, edge: "start" | "end"): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!Number.isFinite(y) || !Number.isFinite(mo) || !Number.isFinite(d)) return null;
  const local = edge === "start"
    ? new Date(y, mo - 1, d, 0, 0, 0, 0)
    : new Date(y, mo - 1, d, 23, 59, 59, 999);
  const ms = local.getTime();
  if (!Number.isFinite(ms)) return null;
  return local.toISOString();
}

// Format a Date as a YYYY-MM-DD string in the admin's LOCAL timezone,
// for seeding <input type="date"> values from the quick-pick presets.
export function formatLocalDateInputValue(d: Date): string {
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

export type HistoryDatePresetId = "last7" | "last30" | "quarter" | "ytd";
export interface HistoryDatePreset {
  id: HistoryDatePresetId;
  label: string;
  // Returns inclusive {fromDate, toDate} as YYYY-MM-DD in local time.
  compute: (now: Date) => { fromDate: string; toDate: string };
}
export const HISTORY_DATE_PRESETS: readonly HistoryDatePreset[] = [
  {
    id: "last7",
    label: "Last 7 days",
    compute: (now) => {
      const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const from = new Date(to);
      // 7 days inclusive of today → subtract 6 to span a 7-day window.
      from.setDate(from.getDate() - 6);
      return { fromDate: formatLocalDateInputValue(from), toDate: formatLocalDateInputValue(to) };
    },
  },
  {
    id: "last30",
    label: "Last 30 days",
    compute: (now) => {
      const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const from = new Date(to);
      from.setDate(from.getDate() - 29);
      return { fromDate: formatLocalDateInputValue(from), toDate: formatLocalDateInputValue(to) };
    },
  },
  {
    id: "quarter",
    label: "This quarter",
    compute: (now) => {
      const quarterStartMonth = Math.floor(now.getMonth() / 3) * 3;
      const from = new Date(now.getFullYear(), quarterStartMonth, 1);
      const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      return { fromDate: formatLocalDateInputValue(from), toDate: formatLocalDateInputValue(to) };
    },
  },
  {
    id: "ytd",
    label: "Year to date",
    compute: (now) => {
      const from = new Date(now.getFullYear(), 0, 1);
      const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      return { fromDate: formatLocalDateInputValue(from), toDate: formatLocalDateInputValue(to) };
    },
  },
] as const;

// Narrow an arbitrary string to a known preset id, or null. Used when
// re-reading a persisted preference written by an older client that may
// no longer carry a valid id.
export function normalizeHistoryDatePresetId(
  v: unknown,
): HistoryDatePresetId | null {
  return typeof v === "string"
    && HISTORY_DATE_PRESETS.some((p) => p.id === v)
    ? (v as HistoryDatePresetId)
    : null;
}

// Recompute a preset's inclusive {fromDate, toDate} range against `now`.
// Returns null when the id is absent or doesn't match a known preset
// (e.g. a stale id persisted by an older client) so callers can fall
// back to the literal stored dates.
export function recomputePresetRange(
  id: HistoryDatePresetId | null | undefined,
  now: Date,
): { fromDate: string; toDate: string } | null {
  if (id == null) return null;
  const preset = HISTORY_DATE_PRESETS.find((p) => p.id === id);
  return preset ? preset.compute(now) : null;
}

// Derive which preset (if any) a literal from/to range corresponds to,
// evaluated against `now`. Used on the realtime path where a peer
// device pushes only resolved dates: when those dates equal a preset's
// freshly-computed range, treat that preset as active so the quick-pick
// highlight (and the "remember last preset" persistence) stay in sync.
export function derivePresetId(
  fromDate: string,
  toDate: string,
  now: Date,
): HistoryDatePresetId | null {
  if (!fromDate || !toDate) return null;
  for (const p of HISTORY_DATE_PRESETS) {
    const r = p.compute(now);
    if (r.fromDate === fromDate && r.toDate === toDate) return p.id;
  }
  return null;
}
