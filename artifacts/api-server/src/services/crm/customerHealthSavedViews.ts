/**
 * Per-user named saved views for the CRM Customer Health page (Task #718).
 *
 * Each view captures the page's filter query-string verbatim (search +
 * risk + grade + sort + minDrop), so applying a view is "push this `?…`
 * into the URL" and `Download CSV` automatically points at the same
 * filtered set. Views are private to the (orgId, userId) that created
 * them; the name is unique per owner so re-saving "QBR — High risk B/C"
 * cleanly overwrites the previous definition.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { logger } from "../../lib/logger";

let bootstrapped = false;

const MAX_NAME_LEN = 80;
const MAX_QUERY_LEN = 500;
const MAX_VIEWS_PER_USER = 50;

export async function bootstrapCustomerHealthSavedViews(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS crm_customer_health_saved_views (
      id            BIGSERIAL PRIMARY KEY,
      org_id        INTEGER NOT NULL,
      user_id       INTEGER NOT NULL,
      name          VARCHAR(${sql.raw(String(MAX_NAME_LEN))}) NOT NULL,
      filter_query  TEXT NOT NULL DEFAULT '',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS
      crm_customer_health_saved_views_owner_name_idx
      ON crm_customer_health_saved_views (org_id, user_id, name)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS crm_customer_health_saved_views_owner_idx
      ON crm_customer_health_saved_views (org_id, user_id)
  `);
  bootstrapped = true;
}

export interface CustomerHealthSavedView {
  id: number;
  name: string;
  filterQuery: string;
  createdAt: string;
  updatedAt: string;
}

export class SavedViewValidationError extends Error {
  constructor(
    public readonly field: "name" | "filterQuery",
    public readonly reason: string,
  ) {
    super(reason);
  }
}

export class SavedViewLimitError extends Error {
  constructor() {
    super(`You can save at most ${MAX_VIEWS_PER_USER} views.`);
  }
}

export class SavedViewNameConflictError extends Error {
  constructor(public readonly name: string) {
    super(`A view named "${name}" already exists.`);
  }
}

export class SavedViewNotFoundError extends Error {
  constructor() {
    super("Saved view not found.");
  }
}

function normalizeName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new SavedViewValidationError("name", "Name is required.");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new SavedViewValidationError("name", "Name is required.");
  }
  if (trimmed.length > MAX_NAME_LEN) {
    throw new SavedViewValidationError(
      "name",
      `Name must be ${MAX_NAME_LEN} characters or fewer.`,
    );
  }
  return trimmed;
}

function normalizeFilterQuery(raw: unknown): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") {
    throw new SavedViewValidationError(
      "filterQuery",
      "Filter query must be a string.",
    );
  }
  // Drop a leading "?" if the caller forgot; we store the body only so
  // applying a view is a verbatim assignment to URLSearchParams.
  const stripped = raw.startsWith("?") ? raw.slice(1) : raw;
  if (stripped.length > MAX_QUERY_LEN) {
    throw new SavedViewValidationError(
      "filterQuery",
      `Filter query must be ${MAX_QUERY_LEN} characters or fewer.`,
    );
  }
  // Validate it parses as a URLSearchParams body — rejects raw control
  // chars / malformed `%` escapes. Anything that round-trips through
  // URLSearchParams is fine; we don't whitelist keys here so the field
  // stays forward-compatible with new filter chips on the page.
  try {
    // eslint-disable-next-line no-new
    new URLSearchParams(stripped);
  } catch {
    throw new SavedViewValidationError(
      "filterQuery",
      "Filter query is not a valid URL-encoded string.",
    );
  }
  return stripped;
}

function mapRow(row: {
  id: number | string;
  name: string;
  filter_query: string;
  created_at: unknown;
  updated_at: unknown;
}): CustomerHealthSavedView {
  const toIso = (v: unknown): string =>
    v instanceof Date
      ? v.toISOString()
      : new Date(String(v ?? "")).toISOString();
  return {
    id: Number(row.id),
    name: row.name,
    filterQuery: row.filter_query ?? "",
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function listSavedViews(
  orgId: number,
  userId: number,
): Promise<CustomerHealthSavedView[]> {
  await bootstrapCustomerHealthSavedViews();
  const r = await db.execute(sql`
    SELECT id, name, filter_query, created_at, updated_at
    FROM crm_customer_health_saved_views
    WHERE org_id = ${orgId} AND user_id = ${userId}
    ORDER BY name ASC
  `);
  const rows = (r as unknown as {
    rows: Array<{
      id: number | string;
      name: string;
      filter_query: string;
      created_at: unknown;
      updated_at: unknown;
    }>;
  }).rows;
  return rows.map(mapRow);
}

export async function createSavedView(opts: {
  orgId: number;
  userId: number;
  name: unknown;
  filterQuery: unknown;
}): Promise<CustomerHealthSavedView> {
  await bootstrapCustomerHealthSavedViews();
  const name = normalizeName(opts.name);
  const filterQuery = normalizeFilterQuery(opts.filterQuery);

  // Cheap pre-check on the per-user cap so the 4xx is precise. Race
  // with concurrent creates is fine — at worst we let the (MAX_+1)th
  // through; the next create from that user will get the error.
  const countR = await db.execute(sql`
    SELECT COUNT(*)::int AS n
    FROM crm_customer_health_saved_views
    WHERE org_id = ${opts.orgId} AND user_id = ${opts.userId}
  `);
  const n = Number(
    (countR as unknown as { rows: Array<{ n: number }> }).rows[0]?.n ?? 0,
  );
  if (n >= MAX_VIEWS_PER_USER) {
    throw new SavedViewLimitError();
  }

  try {
    const r = await db.execute(sql`
      INSERT INTO crm_customer_health_saved_views
        (org_id, user_id, name, filter_query)
      VALUES (${opts.orgId}, ${opts.userId}, ${name}, ${filterQuery})
      RETURNING id, name, filter_query, created_at, updated_at
    `);
    const row = (r as unknown as {
      rows: Array<{
        id: number | string;
        name: string;
        filter_query: string;
        created_at: unknown;
        updated_at: unknown;
      }>;
    }).rows[0]!;
    return mapRow(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new SavedViewNameConflictError(name);
    }
    throw err;
  }
}

export async function updateSavedView(opts: {
  orgId: number;
  userId: number;
  id: number;
  name?: unknown;
  filterQuery?: unknown;
}): Promise<CustomerHealthSavedView> {
  await bootstrapCustomerHealthSavedViews();
  const setName = opts.name !== undefined ? normalizeName(opts.name) : null;
  const setQuery =
    opts.filterQuery !== undefined
      ? normalizeFilterQuery(opts.filterQuery)
      : null;

  if (setName === null && setQuery === null) {
    // Nothing to update — just return the current row (or 404).
    const r = await db.execute(sql`
      SELECT id, name, filter_query, created_at, updated_at
      FROM crm_customer_health_saved_views
      WHERE id = ${opts.id} AND org_id = ${opts.orgId}
        AND user_id = ${opts.userId}
    `);
    const row = (r as unknown as {
      rows: Array<{
        id: number | string;
        name: string;
        filter_query: string;
        created_at: unknown;
        updated_at: unknown;
      }>;
    }).rows[0];
    if (!row) throw new SavedViewNotFoundError();
    return mapRow(row);
  }

  try {
    const r = await db.execute(sql`
      UPDATE crm_customer_health_saved_views SET
        name         = COALESCE(${setName}, name),
        filter_query = COALESCE(${setQuery}, filter_query),
        updated_at   = NOW()
      WHERE id = ${opts.id} AND org_id = ${opts.orgId}
        AND user_id = ${opts.userId}
      RETURNING id, name, filter_query, created_at, updated_at
    `);
    const row = (r as unknown as {
      rows: Array<{
        id: number | string;
        name: string;
        filter_query: string;
        created_at: unknown;
        updated_at: unknown;
      }>;
    }).rows[0];
    if (!row) throw new SavedViewNotFoundError();
    return mapRow(row);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new SavedViewNameConflictError(String(setName ?? ""));
    }
    throw err;
  }
}

export async function deleteSavedView(opts: {
  orgId: number;
  userId: number;
  id: number;
}): Promise<boolean> {
  await bootstrapCustomerHealthSavedViews();
  const r = await db.execute(sql`
    DELETE FROM crm_customer_health_saved_views
    WHERE id = ${opts.id} AND org_id = ${opts.orgId}
      AND user_id = ${opts.userId}
  `);
  const count =
    (r as unknown as { rowCount?: number | null }).rowCount ?? 0;
  if (!count) {
    logger.debug(
      { id: opts.id, orgId: opts.orgId, userId: opts.userId },
      "[CRM SavedViews] delete missed: row already gone or wrong owner",
    );
  }
  return count > 0;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: string }).code === "23505"
  );
}

export const SAVED_VIEW_LIMITS = {
  maxNameLen: MAX_NAME_LEN,
  maxQueryLen: MAX_QUERY_LEN,
  maxPerUser: MAX_VIEWS_PER_USER,
};
