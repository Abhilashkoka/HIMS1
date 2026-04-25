/**
 * Account Service (Spec Part 4 — accounts)
 *
 * CRUD wrappers for crm_accounts with org+branch scoping.
 *
 * Side effects implemented here:
 *   - createAccount triggers an asynchronous AI duplicate scan (via
 *     crmAiService.checkDuplicateAccount) and stamps `aiDuplicateChecked`.
 *     Per Rule 4, the scan never blocks the insert.
 */
import { and, eq, isNull, ilike, sql } from "drizzle-orm";
import { db, crmAccountsTable } from "@workspace/db";
import type { CrmActor } from "./types";
import { isHqRole } from "./types";
import { branchVisibilityClause, createNotification } from "./crmUtils";
import { checkDuplicateAccount } from "./crmAiService";

export interface CreateAccountInput {
  accountName: string;
  accountType?: string | null;
  accountCategory?: string | null;
  industry?: string | null;
  primaryEmail?: string | null;
  primaryPhone?: string | null;
  city?: string | null;
  state?: string | null;
  hmisOrgId?: number | null;
  assignedTo?: number | null;
  visibility?: "branch" | "org" | "shared" | null;
}

export async function createAccount(
  actor: CrmActor,
  input: CreateAccountInput,
): Promise<{ id: number }> {
  const [row] = await db
    .insert(crmAccountsTable)
    .values({
      orgId: actor.orgId,
      branchId: actor.branchId ?? null,
      visibility: input.visibility ?? "branch",
      accountName: input.accountName,
      accountType: input.accountType ?? null,
      accountCategory: input.accountCategory ?? null,
      industry: input.industry ?? null,
      primaryEmail: input.primaryEmail ?? null,
      primaryPhone: input.primaryPhone ?? null,
      city: input.city ?? null,
      state: input.state ?? null,
      hmisOrgId: input.hmisOrgId ?? null,
      assignedTo: input.assignedTo ?? actor.userId,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    })
    .returning({ id: crmAccountsTable.id });

  if (!row) throw new Error("Failed to insert crm_accounts row");

  // Fire-and-forget AI duplicate check. Spec Rule 4 — never block the write.
  void runDuplicateScan(actor, row.id, input).catch((err) => {
    // eslint-disable-next-line no-console
    console.error(
      `[CRM] account ${row.id} duplicate scan failed:`,
      err instanceof Error ? err.message : String(err),
    );
  });

  return { id: row.id };
}

async function runDuplicateScan(
  actor: CrmActor,
  newAccountId: number,
  input: CreateAccountInput,
): Promise<void> {
  // Pull a small candidate set: same org, soft-delete safe, name prefix match.
  const candidates = await db
    .select({
      id: crmAccountsTable.id,
      accountName: crmAccountsTable.accountName,
      city: crmAccountsTable.city,
      primaryPhone: crmAccountsTable.primaryPhone,
      primaryEmail: crmAccountsTable.primaryEmail,
    })
    .from(crmAccountsTable)
    .where(
      and(
        eq(crmAccountsTable.orgId, actor.orgId),
        isNull(crmAccountsTable.deletedAt),
        ilike(crmAccountsTable.accountName, `%${input.accountName.slice(0, 6)}%`),
      ),
    )
    .limit(50);

  const others = candidates.filter((c) => c.id !== newAccountId);
  if (others.length === 0) {
    await db
      .update(crmAccountsTable)
      .set({ aiDuplicateChecked: true })
      .where(eq(crmAccountsTable.id, newAccountId));
    return;
  }

  const result = await checkDuplicateAccount(
    {
      accountName: input.accountName,
      city: input.city ?? null,
      primaryPhone: input.primaryPhone ?? null,
      primaryEmail: input.primaryEmail ?? null,
    },
    others,
    { orgId: actor.orgId, userId: actor.userId, entityType: "account", entityId: newAccountId },
  );

  const top = result.duplicates[0];
  await db
    .update(crmAccountsTable)
    .set({
      aiDuplicateChecked: true,
      duplicateOf: top && top.similarity >= 80 ? top.id : null,
    })
    .where(eq(crmAccountsTable.id, newAccountId));
}

export async function getAccount(
  actor: CrmActor,
  id: number,
): Promise<typeof crmAccountsTable.$inferSelect | null> {
  const rows = await db
    .select()
    .from(crmAccountsTable)
    .where(
      and(
        eq(crmAccountsTable.id, id),
        eq(crmAccountsTable.orgId, actor.orgId),
        isNull(crmAccountsTable.deletedAt),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (
    !isHqRole(actor.role) &&
    row.visibility === "branch" &&
    row.branchId !== (actor.branchId ?? null) &&
    row.assignedTo !== actor.userId
  ) {
    return null;
  }
  return row;
}

export async function listAccounts(
  actor: CrmActor,
  opts: { limit?: number; offset?: number; status?: string } = {},
): Promise<Array<typeof crmAccountsTable.$inferSelect>> {
  const conds = [
    eq(crmAccountsTable.orgId, actor.orgId),
    isNull(crmAccountsTable.deletedAt),
  ];
  if (opts.status) conds.push(eq(crmAccountsTable.accountStatus, opts.status));
  const visibility = branchVisibilityClause(actor, {
    branchId: crmAccountsTable.branchId,
    visibility: crmAccountsTable.visibility,
    assignedTo: crmAccountsTable.assignedTo,
  });
  if (visibility) conds.push(visibility);
  return await db
    .select()
    .from(crmAccountsTable)
    .where(and(...conds))
    .limit(opts.limit ?? 50)
    .offset(opts.offset ?? 0);
}

export async function updateAccount(
  actor: CrmActor,
  id: number,
  patch: Partial<CreateAccountInput>,
): Promise<{ updated: number }> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmAccountsTable.branchId,
    visibility: crmAccountsTable.visibility,
    assignedTo: crmAccountsTable.assignedTo,
  });
  const res = await db
    .update(crmAccountsTable)
    .set({
      ...(patch.accountName !== undefined ? { accountName: patch.accountName } : {}),
      ...(patch.industry !== undefined ? { industry: patch.industry } : {}),
      ...(patch.primaryEmail !== undefined ? { primaryEmail: patch.primaryEmail } : {}),
      ...(patch.primaryPhone !== undefined ? { primaryPhone: patch.primaryPhone } : {}),
      ...(patch.city !== undefined ? { city: patch.city } : {}),
      ...(patch.state !== undefined ? { state: patch.state } : {}),
      ...(patch.hmisOrgId !== undefined ? { hmisOrgId: patch.hmisOrgId } : {}),
      ...(patch.assignedTo !== undefined ? { assignedTo: patch.assignedTo } : {}),
      updatedBy: actor.userId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(crmAccountsTable.id, id),
        eq(crmAccountsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .returning({ id: crmAccountsTable.id });
  return { updated: res.length };
}

export async function softDeleteAccount(
  actor: CrmActor,
  id: number,
): Promise<{ updated: number }> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmAccountsTable.branchId,
    visibility: crmAccountsTable.visibility,
    assignedTo: crmAccountsTable.assignedTo,
  });
  const res = await db
    .update(crmAccountsTable)
    .set({ deletedAt: new Date(), updatedBy: actor.userId })
    .where(
      and(
        eq(crmAccountsTable.id, id),
        eq(crmAccountsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .returning({ id: crmAccountsTable.id });
  return { updated: res.length };
}

/**
 * Weekly at-risk scan: finds customer accounts marked high/critical churn risk
 * by the last health recompute and notifies their owner. Returns counts.
 * Called by the weekly churn scheduler.
 */
export async function runChurnScan(): Promise<{
  notified: number;
  skipped: number;
}> {
  const accounts = await db
    .select()
    .from(crmAccountsTable)
    .where(
      and(
        isNull(crmAccountsTable.deletedAt),
        sql`${crmAccountsTable.aiChurnRisk} in ('high','critical')`,
      ),
    );
  let notified = 0;
  let skipped = 0;
  for (const acc of accounts) {
    if (!acc.assignedTo) {
      skipped++;
      continue;
    }
    await createNotification({
      userId: acc.assignedTo,
      orgId: acc.orgId,
      branchId: acc.branchId,
      notificationType: "churn_risk_weekly",
      title: `Churn risk this week: ${acc.accountName}`,
      message: `Account is at ${acc.aiChurnRisk} risk (score ${acc.aiHealthScore ?? "n/a"}).`,
      entityType: "account",
      entityId: acc.id,
      actionUrl: `/crm/accounts/${acc.id}/health`,
      priority: acc.aiChurnRisk === "critical" ? "urgent" : "high",
      aiGenerated: true,
    });
    notified++;
  }
  return { notified, skipped };
}
