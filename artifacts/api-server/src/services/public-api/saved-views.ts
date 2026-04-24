import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

let bootstrapped = false;

export async function bootstrapSavedViews(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_saved_views (
      org_id         INTEGER NOT NULL,
      user_id        INTEGER NOT NULL,
      name           TEXT    NOT NULL,
      sub_sort       TEXT,
      min_mb         TEXT NOT NULL DEFAULT '',
      min_rows       TEXT NOT NULL DEFAULT '',
      sub_url_query  TEXT NOT NULL DEFAULT '',
      sort_order     INTEGER NOT NULL DEFAULT 0,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id, name)
    );
    ALTER TABLE webhook_saved_views
      ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX IF NOT EXISTS webhook_saved_views_owner_idx
      ON webhook_saved_views (org_id, user_id);
  `);
  bootstrapped = true;
  console.log("[PublicAPI] webhook_saved_views table ready");
}

export interface SavedView {
  name: string;
  subSort: string | null;
  minMb: string;
  minRows: string;
  subUrlQuery: string;
}

const VALID_SORTS = new Set([
  "bytes_desc", "bytes_asc",
  "rows_desc", "rows_asc",
  "url_asc", "url_desc",
  "branch_asc", "branch_desc",
]);

const sanitizeNumStr = (v: unknown): string => {
  if (typeof v !== "string" || v === "") return "";
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? v : "";
};

const sanitizeSort = (v: unknown): string | null =>
  typeof v === "string" && VALID_SORTS.has(v) ? v : null;

export function normalizeView(input: unknown): SavedView | null {
  if (!input || typeof input !== "object") return null;
  const v = input as Record<string, unknown>;
  const name = typeof v.name === "string" ? v.name.trim() : "";
  if (!name || name.length > 60) return null;
  return {
    name,
    subSort: sanitizeSort(v.subSort),
    minMb: sanitizeNumStr(v.minMb),
    minRows: sanitizeNumStr(v.minRows),
    subUrlQuery: typeof v.subUrlQuery === "string" ? v.subUrlQuery.slice(0, 200) : "",
  };
}

export async function listSavedViews(
  orgId: number, userId: number,
): Promise<SavedView[]> {
  await bootstrapSavedViews();
  const rows = await db.execute(sql`
    SELECT name, sub_sort, min_mb, min_rows, sub_url_query
    FROM webhook_saved_views
    WHERE org_id = ${orgId} AND user_id = ${userId}
    ORDER BY sort_order ASC, created_at ASC, name ASC
  `);
  const list = (rows as unknown as { rows: Array<{
    name: string; sub_sort: string | null; min_mb: string;
    min_rows: string; sub_url_query: string;
  }> }).rows;
  return list.map((r) => ({
    name: r.name,
    subSort: r.sub_sort,
    minMb: r.min_mb ?? "",
    minRows: r.min_rows ?? "",
    subUrlQuery: r.sub_url_query ?? "",
  }));
}

export async function upsertSavedView(opts: {
  orgId: number; userId: number; view: SavedView; sortOrder?: number;
}): Promise<SavedView> {
  await bootstrapSavedViews();
  const { orgId, userId, view, sortOrder } = opts;
  // When sortOrder is not provided, append to the end so newly-saved
  // chips show up after the admin's existing list (matches the
  // historical localStorage push-onto-array behaviour).
  let nextOrder = sortOrder;
  if (nextOrder === undefined) {
    const r = await db.execute(sql`
      SELECT COALESCE(MAX(sort_order), -1) + 1 AS next
      FROM webhook_saved_views
      WHERE org_id = ${orgId} AND user_id = ${userId}
    `);
    nextOrder = Number(((r as unknown as { rows: Array<{ next: number }> }).rows[0]?.next) ?? 0);
  }
  // On conflict we deliberately keep the existing sort_order unless the
  // caller passed `sortOrder` explicitly. Re-saving a chip from the
  // "Save view" dialog (single-view upsert) shouldn't yank it to the
  // end of the chip row — admins expect the chip to stay where they
  // last left it. The replace=true flow always passes sortOrder
  // explicitly so its ordering still wins.
  const explicitOrder = sortOrder !== undefined;
  await db.execute(sql`
    INSERT INTO webhook_saved_views
      (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, sort_order)
    VALUES
      (${orgId}, ${userId}, ${view.name}, ${view.subSort},
       ${view.minMb}, ${view.minRows}, ${view.subUrlQuery}, ${nextOrder})
    ON CONFLICT (org_id, user_id, name) DO UPDATE SET
      sub_sort      = EXCLUDED.sub_sort,
      min_mb        = EXCLUDED.min_mb,
      min_rows      = EXCLUDED.min_rows,
      sub_url_query = EXCLUDED.sub_url_query,
      sort_order    = ${explicitOrder
        ? sql`EXCLUDED.sort_order`
        : sql`webhook_saved_views.sort_order`},
      updated_at    = NOW()
  `);
  return view;
}

export async function deleteSavedView(
  orgId: number, userId: number, name: string,
): Promise<boolean> {
  await bootstrapSavedViews();
  const r = await db.execute(sql`
    DELETE FROM webhook_saved_views
    WHERE org_id = ${orgId} AND user_id = ${userId} AND name = ${name}
    RETURNING name
  `);
  return ((r as unknown as { rows: unknown[] }).rows.length ?? 0) > 0;
}

/**
 * Wholesale replacement of a user's saved views list. Used by the
 * "Manage views" dialog where the admin may have renamed and/or
 * reordered any number of chips at once: trying to compute a minimal
 * diff (rename vs delete vs reorder) gets fragile fast (especially with
 * swap-style renames like A→B and B→A), and the chip list is tiny, so
 * a clean delete-then-insert in a single transaction is the simplest
 * way to land a consistent end state.
 */
export class DuplicateSavedViewNameError extends Error {
  constructor(public readonly name: string) {
    super(`duplicate_name:${name}`);
  }
}

export async function replaceSavedViews(opts: {
  orgId: number; userId: number; views: SavedView[];
}): Promise<SavedView[]> {
  await bootstrapSavedViews();
  const { orgId, userId, views } = opts;
  // Pre-validate duplicates so the route can return a deterministic 400
  // instead of a generic 500 from the (org_id, user_id, name) PK
  // violation that the INSERT loop below would otherwise raise.
  const seen = new Set<string>();
  for (const v of views) {
    if (seen.has(v.name)) throw new DuplicateSavedViewNameError(v.name);
    seen.add(v.name);
  }
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      DELETE FROM webhook_saved_views
      WHERE org_id = ${orgId} AND user_id = ${userId}
    `);
    for (let i = 0; i < views.length; i++) {
      const v = views[i]!;
      await tx.execute(sql`
        INSERT INTO webhook_saved_views
          (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, sort_order)
        VALUES
          (${orgId}, ${userId}, ${v.name}, ${v.subSort},
           ${v.minMb}, ${v.minRows}, ${v.subUrlQuery}, ${i})
      `);
    }
  });
  return listSavedViews(orgId, userId);
}
