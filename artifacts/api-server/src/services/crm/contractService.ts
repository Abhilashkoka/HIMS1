/**
 * Contract Service (Spec Part 4 — contracts)
 *
 * Most contracts are spawned by acceptProposal. This service exposes
 * standalone CRUD plus the renewal helper used by the daily scheduler.
 */
import { and, eq, lte } from "drizzle-orm";
import { db, crmContractsTable } from "@workspace/db";
import type { CrmActor } from "./types";
import { branchVisibilityClause, generateNumber, NUMBER_PREFIXES } from "./crmUtils";

export interface CreateContractInput {
  accountId: number;
  dealId?: number | null;
  proposalId?: number | null;
  contractName?: string | null;
  contractType?: string | null;
  contractValue?: number | string | null;
  monthlyValue?: number | string | null;
  paymentTerms?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  renewalReminderDays?: number;
  autoRenew?: boolean;
}

export async function createContract(
  actor: CrmActor,
  input: CreateContractInput,
): Promise<{ id: number; contractNumber: string }> {
  const contractNumber = await generateNumber(
    NUMBER_PREFIXES.contract,
    actor.orgId,
    crmContractsTable,
    crmContractsTable.contractNumber,
    crmContractsTable.orgId,
  );
  const [row] = await db
    .insert(crmContractsTable)
    .values({
      orgId: actor.orgId,
      branchId: actor.branchId ?? null,
      contractNumber,
      accountId: input.accountId,
      dealId: input.dealId ?? null,
      proposalId: input.proposalId ?? null,
      contractName: input.contractName ?? null,
      contractType: input.contractType ?? "subscription",
      contractStatus: "active",
      contractValue:
        input.contractValue !== null && input.contractValue !== undefined
          ? String(input.contractValue)
          : null,
      monthlyValue:
        input.monthlyValue !== null && input.monthlyValue !== undefined
          ? String(input.monthlyValue)
          : null,
      paymentTerms: input.paymentTerms ?? null,
      startDate: input.startDate ?? null,
      endDate: input.endDate ?? null,
      renewalReminderDays: input.renewalReminderDays ?? 60,
      renewalStatus: "not_due",
      autoRenew: input.autoRenew ?? false,
      createdBy: actor.userId,
    })
    .returning({
      id: crmContractsTable.id,
      contractNumber: crmContractsTable.contractNumber,
    });
  if (!row) throw new Error("Failed to insert crm_contracts row");
  return { id: row.id, contractNumber: row.contractNumber ?? contractNumber };
}

/** Used by the renewal scheduler — system-level, runs across all orgs/branches. */
export async function findContractsDueForRenewal(
  thresholdDate: Date,
): Promise<Array<typeof crmContractsTable.$inferSelect>> {
  const dateStr = thresholdDate.toISOString().slice(0, 10);
  return await db
    .select()
    .from(crmContractsTable)
    .where(
      and(
        eq(crmContractsTable.contractStatus, "active"),
        eq(crmContractsTable.renewalStatus, "not_due"),
        lte(crmContractsTable.endDate, dateStr),
      ),
    );
}

export async function markContractRenewalDue(
  id: number,
): Promise<{ updated: number }> {
  const res = await db
    .update(crmContractsTable)
    .set({ renewalStatus: "due_soon", updatedAt: new Date() })
    .where(eq(crmContractsTable.id, id))
    .returning({ id: crmContractsTable.id });
  return { updated: res.length };
}

export async function listContracts(
  actor: CrmActor,
  opts: { accountId?: number; limit?: number; offset?: number } = {},
): Promise<Array<typeof crmContractsTable.$inferSelect>> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmContractsTable.branchId,
  });
  const conds = [eq(crmContractsTable.orgId, actor.orgId)];
  if (opts.accountId) conds.push(eq(crmContractsTable.accountId, opts.accountId));
  if (visibility) conds.push(visibility);
  return await db
    .select()
    .from(crmContractsTable)
    .where(and(...conds))
    .limit(opts.limit ?? 50)
    .offset(opts.offset ?? 0);
}

export async function getContract(
  actor: CrmActor,
  id: number,
): Promise<typeof crmContractsTable.$inferSelect | null> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmContractsTable.branchId,
  });
  const rows = await db
    .select()
    .from(crmContractsTable)
    .where(
      and(
        eq(crmContractsTable.id, id),
        eq(crmContractsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function updateContractStatus(
  actor: CrmActor,
  id: number,
  status: string,
): Promise<{ updated: number }> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmContractsTable.branchId,
  });
  const res = await db
    .update(crmContractsTable)
    .set({ contractStatus: status, updatedAt: new Date() })
    .where(
      and(
        eq(crmContractsTable.id, id),
        eq(crmContractsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .returning({ id: crmContractsTable.id });
  return { updated: res.length };
}
