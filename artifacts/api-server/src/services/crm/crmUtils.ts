/**
 * CRM Utilities (Spec Part 4.1)
 *
 * Shared helpers used by every per-entity CRM service:
 *
 *   - generateNumber(prefix, orgId, table, column)
 *       Atomic, per-(org, year) counter for human-readable ids:
 *       LEAD-2026-00001, DEAL-2026-00001, etc.
 *
 *   - calcWeightedValue(value, probabilityPct)
 *       deal_value * probability / 100, rounded to 2 decimals.
 *
 *   - createNotification(...)
 *       Inserts a row into crm_notifications. Never throws.
 *
 *   - generatePublicToken()
 *       crypto.randomBytes(32).toString("hex"). Used for proposal public links.
 *
 * No HMIS tables are touched here. No AI calls are made here.
 */
import crypto from "crypto";
import {
  and,
  eq,
  like,
  or,
  sql,
  desc,
  getTableName,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import {
  db,
  crmNotificationsTable,
} from "@workspace/db";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { isHqRole, type CrmActor } from "./types";

const NUMBER_LOCK_NAMESPACE = 8842; // arbitrary, app-unique

/**
 * Generate the next human-readable id of the form `<PREFIX>-<YEAR>-<NNNNN>`
 * for a given org, scoped to a particular table+column.
 *
 * Implementation:
 *   - Take a Postgres advisory transaction lock keyed by
 *     (NUMBER_LOCK_NAMESPACE, table-name-hash, orgId) so concurrent callers
 *     for the same (table, org) serialize and never collide.
 *   - Find the highest existing number for the current (org, year, prefix).
 *   - Return the next padded sequence.
 */
export async function generateNumber(
  prefix: string,
  orgId: number,
  table: PgTable,
  column: PgColumn,
  orgIdColumn: PgColumn,
): Promise<string> {
  const year = new Date().getUTCFullYear();
  // `getTableName` is the only Drizzle-exported helper that is guaranteed to
  // return the runtime table name across all driver versions. Earlier code
  // tried `(table)._.name`, which is a TYPE-only accessor — it does not
  // exist on the runtime table object and crashed at runtime the moment a
  // real Drizzle table (rather than the in-memory test mock) was passed in.
  const tableName = getTableName(table);
  // Stable 32-bit hash of the table name so different tables don't share locks.
  let hash = 0;
  for (let i = 0; i < tableName.length; i++) {
    hash = (hash * 31 + tableName.charCodeAt(i)) | 0;
  }

  return await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${NUMBER_LOCK_NAMESPACE}::int, ((${hash}::int # ${orgId}::int))::int)`,
    );
    const pattern = `${prefix}-${year}-%`;
    const rows = await tx
      .select({ value: sql<string>`${column as AnyColumn}` })
      .from(table)
      .where(
        and(
          eq(orgIdColumn as AnyColumn, orgId),
          like(column as AnyColumn, pattern),
        ),
      )
      .orderBy(desc(column as AnyColumn))
      .limit(1);

    let next = 1;
    if (rows.length > 0 && rows[0]?.value) {
      const last = String(rows[0].value);
      const tail = last.split("-").pop() ?? "0";
      const parsed = parseInt(tail, 10);
      if (Number.isFinite(parsed) && parsed >= 0) next = parsed + 1;
    }
    return `${prefix}-${year}-${String(next).padStart(5, "0")}`;
  });
}

/**
 * Weighted value = value * probabilityPct / 100, rounded to 2 decimals.
 * Returns a string suitable for Postgres NUMERIC(15,2) columns.
 * Returns null if either input is null/undefined/non-finite.
 */
export function calcWeightedValue(
  value: number | string | null | undefined,
  probabilityPct: number | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  if (probabilityPct === null || probabilityPct === undefined) return null;
  const v = typeof value === "string" ? Number(value) : value;
  const p = typeof probabilityPct === "string" ? Number(probabilityPct) : probabilityPct;
  if (!Number.isFinite(v) || !Number.isFinite(p)) return null;
  const weighted = (v * p) / 100;
  return weighted.toFixed(2);
}

export interface CreateNotificationInput {
  userId: number;
  orgId: number;
  branchId?: number | null;
  notificationType: string;
  title: string;
  message: string;
  entityType?: string | null;
  entityId?: number | null;
  actionUrl?: string | null;
  priority?: "low" | "normal" | "high" | "urgent";
  aiGenerated?: boolean;
}

/**
 * Insert a row into crm_notifications. Never throws — errors are logged and
 * swallowed so notification failures cannot break the caller's main write.
 */
export async function createNotification(
  input: CreateNotificationInput,
): Promise<void> {
  try {
    await db.insert(crmNotificationsTable).values({
      userId: input.userId,
      orgId: input.orgId,
      branchId: input.branchId ?? null,
      notificationType: input.notificationType,
      title: input.title,
      message: input.message,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      actionUrl: input.actionUrl ?? null,
      priority: input.priority ?? "normal",
      aiGenerated: input.aiGenerated ?? false,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      "[CRM] createNotification failed:",
      err instanceof Error ? err.message : String(err),
    );
  }
}

/** Cryptographically random 64-char hex token for public proposal links. */
export function generatePublicToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export const NUMBER_PREFIXES = {
  lead: "LEAD",
  deal: "DEAL",
  proposal: "PROP",
  contract: "CNT",
  onboarding: "ONB",
  partner: "PART",
} as const;

/**
 * Build the standard CRM visibility predicate for a row that has
 * `branchId`, `visibility` and `assignedTo` columns.
 *
 * Branch users see a row when ANY of:
 *   - row.branchId == actor.branchId
 *   - row.visibility in ('org', 'shared')
 *   - row.assignedTo == actor.userId
 *
 * HQ roles (super_admin / org_admin / hq_manager) bypass branch filtering
 * entirely and see every row in their org.
 *
 * Callers compose this with their own org-scope filter (always enforced
 * by every CRM service on every read/write).
 */
export interface BranchScopedColumns {
  branchId: PgColumn;
  visibility?: PgColumn;
  assignedTo?: PgColumn;
}

export function branchVisibilityClause(
  actor: CrmActor,
  cols: BranchScopedColumns,
): SQL | undefined {
  if (isHqRole(actor.role)) return undefined;
  const clauses: SQL[] = [];
  if (actor.branchId !== null && actor.branchId !== undefined) {
    clauses.push(eq(cols.branchId, actor.branchId));
  }
  if (cols.visibility) {
    clauses.push(sql`${cols.visibility} in ('org','shared')`);
  }
  if (cols.assignedTo) {
    clauses.push(eq(cols.assignedTo, actor.userId));
  }
  if (clauses.length === 0) return undefined;
  return or(...clauses);
}
