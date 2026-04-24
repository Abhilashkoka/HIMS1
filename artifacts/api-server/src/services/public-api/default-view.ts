/**
 * Per-user "Default view" baseline for the Active subscriptions toolbar
 * (Task #306). Mirrors the per-user keying that the named saved views
 * got in Task #297 so an admin who sets a default on their laptop also
 * sees it on their tablet.
 *
 * Stored as a single row per (org_id, user_id) — a default is a single
 * baseline, not a list, so no ordering or composite key on `name` here.
 * pageSize is included because admins frequently treat "show me 50 rows
 * at a time" as part of their default layout (matches the client's
 * DefaultView interface in WebhookSubscriptions.tsx).
 *
 * Task #310 added `device_label` and surfaces `updated_at` to the API:
 * admins occasionally find their toolbar in an unexpected baseline
 * because they (or, in the future, an assistant) updated the default
 * from another device. Returning a friendly device label and the
 * server's updated_at lets the chip's tooltip explain "Set 3 hours ago
 * from Chrome on Mac" so the admin can immediately reconcile what
 * happened.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

let bootstrapped = false;

export async function bootstrapDefaultView(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_default_views (
      org_id         INTEGER NOT NULL,
      user_id        INTEGER NOT NULL,
      sub_sort       TEXT,
      min_mb         TEXT NOT NULL DEFAULT '',
      min_rows       TEXT NOT NULL DEFAULT '',
      sub_url_query  TEXT NOT NULL DEFAULT '',
      page_size      INTEGER NOT NULL DEFAULT 25,
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id)
    );
  `);
  // Task #310: forward-additive column for the device that last
  // overwrote this user's default. Old rows get NULL until the next
  // PUT, which is fine — the chip just doesn't show the device suffix
  // for those.
  await db.execute(sql`
    ALTER TABLE webhook_default_views
    ADD COLUMN IF NOT EXISTS device_label TEXT
  `);
  bootstrapped = true;
  console.log("[PublicAPI] webhook_default_views table ready");
}

export interface DefaultView {
  subSort: string | null;
  minMb: string;
  minRows: string;
  subUrlQuery: string;
  pageSize: number;
}

/**
 * GET / PUT response payload (Task #310). `view` is null when the
 * admin has no saved default; in that case `updatedAt` and
 * `deviceLabel` are also null. `updatedAt` is an ISO-8601 string so
 * the client can do its own relative-time formatting.
 */
export interface DefaultViewWithMeta {
  view: DefaultView | null;
  updatedAt: string | null;
  deviceLabel: string | null;
}

const VALID_SORTS = new Set([
  "bytes_desc", "bytes_asc",
  "rows_desc", "rows_asc",
  "url_asc", "url_desc",
  "branch_asc", "branch_desc",
]);

const VALID_PAGE_SIZES = new Set([10, 25, 50, 100]);
const DEFAULT_PAGE_SIZE = 25;

const sanitizeNumStr = (v: unknown): string => {
  if (typeof v !== "string" || v === "") return "";
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? v : "";
};

const sanitizeSort = (v: unknown): string | null =>
  typeof v === "string" && VALID_SORTS.has(v) ? v : null;

const sanitizePageSize = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && VALID_PAGE_SIZES.has(n) ? n : DEFAULT_PAGE_SIZE;
};

export function normalizeDefaultView(input: unknown): DefaultView | null {
  if (!input || typeof input !== "object") return null;
  const v = input as Record<string, unknown>;
  return {
    subSort: sanitizeSort(v.subSort),
    minMb: sanitizeNumStr(v.minMb),
    minRows: sanitizeNumStr(v.minRows),
    subUrlQuery:
      typeof v.subUrlQuery === "string" ? v.subUrlQuery.slice(0, 200) : "",
    pageSize: sanitizePageSize(v.pageSize),
  };
}

/**
 * Best-effort User-Agent → "<browser> on <os>" label so the chip
 * tooltip reads naturally ("Set 3 hours ago from Chrome on Mac")
 * rather than dumping the raw UA string. Deliberately tiny — full UA
 * parsing isn't worth a dependency for a tooltip hint, and unknown
 * combinations gracefully fall through to "browser" / "device".
 *
 * Returns null when there's nothing usable so the caller can store
 * NULL rather than a misleading "browser on device" placeholder.
 */
export function parseDeviceLabel(
  userAgent: string | undefined | null,
): string | null {
  if (!userAgent || typeof userAgent !== "string") return null;
  const ua = userAgent.slice(0, 300);
  if (!ua.trim()) return null;

  // Order matters: Edge/Opera identify as Chrome too, so check those
  // first. Safari has Chrome's WebKit string in some embeds, so it
  // goes last.
  let browser: string | null = null;
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/.test(ua)) browser = "Opera";
  else if (/Firefox\//.test(ua)) browser = "Firefox";
  else if (/Chrome\//.test(ua)) browser = "Chrome";
  else if (/Safari\//.test(ua)) browser = "Safari";

  let os: string | null = null;
  if (/iPad/.test(ua)) os = "iPad";
  else if (/iPhone/.test(ua)) os = "iPhone";
  else if (/Android/.test(ua)) os = "Android";
  else if (/Windows/.test(ua)) os = "Windows";
  else if (/Mac OS X|Macintosh/.test(ua)) os = "Mac";
  else if (/Linux/.test(ua)) os = "Linux";

  if (!browser && !os) return null;
  return `${browser ?? "browser"} on ${os ?? "device"}`;
}

function toIso(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  // pg returns timestamps as Date objects via node-postgres; some
  // drivers/tests return strings. Fall through to Date() for safety.
  const d = new Date(v as string);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

export async function getDefaultView(
  orgId: number, userId: number,
): Promise<DefaultViewWithMeta> {
  await bootstrapDefaultView();
  const r = await db.execute(sql`
    SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size,
           updated_at, device_label
    FROM webhook_default_views
    WHERE org_id = ${orgId} AND user_id = ${userId}
    LIMIT 1
  `);
  const row = (r as unknown as { rows: Array<{
    sub_sort: string | null;
    min_mb: string;
    min_rows: string;
    sub_url_query: string;
    page_size: number;
    updated_at: unknown;
    device_label: string | null;
  }> }).rows[0];
  if (!row) return { view: null, updatedAt: null, deviceLabel: null };
  return {
    view: {
      subSort: row.sub_sort,
      minMb: row.min_mb ?? "",
      minRows: row.min_rows ?? "",
      subUrlQuery: row.sub_url_query ?? "",
      pageSize: sanitizePageSize(row.page_size),
    },
    updatedAt: toIso(row.updated_at),
    deviceLabel: row.device_label ?? null,
  };
}

export async function setDefaultView(opts: {
  orgId: number; userId: number; view: DefaultView;
  deviceLabel?: string | null;
}): Promise<DefaultViewWithMeta> {
  await bootstrapDefaultView();
  const { orgId, userId, view, deviceLabel = null } = opts;
  const r = await db.execute(sql`
    INSERT INTO webhook_default_views
      (org_id, user_id, sub_sort, min_mb, min_rows, sub_url_query,
       page_size, device_label)
    VALUES
      (${orgId}, ${userId}, ${view.subSort}, ${view.minMb},
       ${view.minRows}, ${view.subUrlQuery}, ${view.pageSize},
       ${deviceLabel})
    ON CONFLICT (org_id, user_id) DO UPDATE SET
      sub_sort      = EXCLUDED.sub_sort,
      min_mb        = EXCLUDED.min_mb,
      min_rows      = EXCLUDED.min_rows,
      sub_url_query = EXCLUDED.sub_url_query,
      page_size     = EXCLUDED.page_size,
      device_label  = EXCLUDED.device_label,
      updated_at    = NOW()
    RETURNING updated_at, device_label
  `);
  const row = (r as unknown as { rows: Array<{
    updated_at: unknown;
    device_label: string | null;
  }> }).rows[0];
  return {
    view,
    updatedAt: row ? toIso(row.updated_at) : null,
    deviceLabel: row?.device_label ?? deviceLabel,
  };
}

export async function clearDefaultView(
  orgId: number, userId: number,
): Promise<boolean> {
  await bootstrapDefaultView();
  const r = await db.execute(sql`
    DELETE FROM webhook_default_views
    WHERE org_id = ${orgId} AND user_id = ${userId}
    RETURNING user_id
  `);
  return ((r as unknown as { rows: unknown[] }).rows.length ?? 0) > 0;
}
