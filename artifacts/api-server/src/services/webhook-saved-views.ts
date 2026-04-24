/**
 * Sanitization helpers for the per-user saved Webhook Subscriptions
 * filter views (Task #297). The shape mirrors the `SavedView` interface
 * in `WebhookSubscriptions.tsx` so a list round-tripped through the API
 * is interchangeable with the localStorage fallback the client falls
 * back to when the API is unavailable.
 *
 * Centralising the sanitizer here means the GET, the PUT, and any
 * future bulk import / migration share one source of truth for what a
 * "valid view" looks like — the same rules already enforced client-side
 * (valid sort enum, non-negative numeric strings, dedupe by name) so
 * the two stores can never diverge in surprising ways.
 */

export type SavedWebhookViewSort =
  | "bytes_desc" | "bytes_asc"
  | "rows_desc" | "rows_asc"
  | "url_asc" | "url_desc"
  | "branch_asc" | "branch_desc"
  | null;

export interface SavedWebhookView {
  name: string;
  subSort: SavedWebhookViewSort;
  minMb: string;
  minRows: string;
  subUrlQuery: string;
}

const VALID_SORTS = new Set<string>([
  "bytes_desc", "bytes_asc",
  "rows_desc", "rows_asc",
  "url_asc", "url_desc",
  "branch_asc", "branch_desc",
]);

function sanitizeNumStr(v: unknown): string {
  if (typeof v !== "string" || v === "") return "";
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? v : "";
}

export function sanitizeWebhookSavedViews(input: unknown): SavedWebhookView[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: SavedWebhookView[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const v = raw as Record<string, unknown>;
    const nameRaw = v.name;
    if (typeof nameRaw !== "string") continue;
    const name = nameRaw.trim();
    if (!name || name.length > 60 || seen.has(name)) continue;
    seen.add(name);
    const sortRaw = v.subSort;
    const sort: SavedWebhookViewSort =
      typeof sortRaw === "string" && VALID_SORTS.has(sortRaw)
        ? (sortRaw as SavedWebhookViewSort)
        : null;
    out.push({
      name,
      subSort: sort,
      minMb: sanitizeNumStr(v.minMb),
      minRows: sanitizeNumStr(v.minRows),
      subUrlQuery: typeof v.subUrlQuery === "string"
        ? v.subUrlQuery.slice(0, 512)
        : "",
    });
  }
  return out;
}
