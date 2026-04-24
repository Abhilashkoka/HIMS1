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

export async function getDefaultView(
  orgId: number, userId: number,
): Promise<DefaultView | null> {
  await bootstrapDefaultView();
  const r = await db.execute(sql`
    SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size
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
  }> }).rows[0];
  if (!row) return null;
  return {
    subSort: row.sub_sort,
    minMb: row.min_mb ?? "",
    minRows: row.min_rows ?? "",
    subUrlQuery: row.sub_url_query ?? "",
    pageSize: sanitizePageSize(row.page_size),
  };
}

export async function setDefaultView(opts: {
  orgId: number; userId: number; view: DefaultView;
}): Promise<DefaultView> {
  await bootstrapDefaultView();
  const { orgId, userId, view } = opts;
  await db.execute(sql`
    INSERT INTO webhook_default_views
      (org_id, user_id, sub_sort, min_mb, min_rows, sub_url_query, page_size)
    VALUES
      (${orgId}, ${userId}, ${view.subSort}, ${view.minMb},
       ${view.minRows}, ${view.subUrlQuery}, ${view.pageSize})
    ON CONFLICT (org_id, user_id) DO UPDATE SET
      sub_sort      = EXCLUDED.sub_sort,
      min_mb        = EXCLUDED.min_mb,
      min_rows      = EXCLUDED.min_rows,
      sub_url_query = EXCLUDED.sub_url_query,
      page_size     = EXCLUDED.page_size,
      updated_at    = NOW()
  `);
  return view;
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
