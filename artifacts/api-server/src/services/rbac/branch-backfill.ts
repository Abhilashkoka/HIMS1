import { db, authUsersTable, rbacUserRolesTable } from "@workspace/db";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { invalidateAllCaches } from "./engine";

export interface BackfillResult {
  scanned: number;
  updated: number;
  skippedNoUserBranch: number;
  skippedAlreadyScoped: number;
}

/**
 * One-time backfill: for each user_roles row whose scope is currently
 * "all branches" (branch_id IS NULL AND (branch_ids IS NULL OR branch_ids = '{}')),
 * set branch_ids to [auth_users.branch_id] when the user has a primary branch.
 *
 * Idempotent: rows that already carry an explicit scope are left alone, and
 * rows whose user has no primary branch are skipped (they remain "all branches").
 *
 * Re-run any time by calling this function (e.g. via the bootstrap path or a
 * one-off script) — see replit.md for instructions.
 */
export async function backfillUserRoleBranches(): Promise<BackfillResult> {
  const rows = await db
    .select({
      id: rbacUserRolesTable.id,
      userId: rbacUserRolesTable.userId,
      branchId: rbacUserRolesTable.branchId,
      branchIds: rbacUserRolesTable.branchIds,
      userBranchId: authUsersTable.branchId,
    })
    .from(rbacUserRolesTable)
    .leftJoin(authUsersTable, eq(authUsersTable.id, rbacUserRolesTable.userId));

  let updated = 0;
  let skippedNoUserBranch = 0;
  let skippedAlreadyScoped = 0;

  for (const r of rows) {
    const hasScope = r.branchId != null || (r.branchIds != null && r.branchIds.length > 0);
    if (hasScope) { skippedAlreadyScoped++; continue; }
    if (r.userBranchId == null) { skippedNoUserBranch++; continue; }

    const written = await db.update(rbacUserRolesTable)
      .set({ branchIds: [r.userBranchId] })
      .where(and(
        eq(rbacUserRolesTable.id, r.id),
        isNull(rbacUserRolesTable.branchId),
        or(
          isNull(rbacUserRolesTable.branchIds),
          sql`${rbacUserRolesTable.branchIds} = '{}'::int[]`,
        ),
      ))
      .returning({ id: rbacUserRolesTable.id });
    if (written.length > 0) updated++;
    else skippedAlreadyScoped++;
  }

  if (updated > 0) await invalidateAllCaches();

  return { scanned: rows.length, updated, skippedNoUserBranch, skippedAlreadyScoped };
}
