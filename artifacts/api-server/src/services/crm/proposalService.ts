/**
 * Proposal Service (Spec Part 4 — proposals)
 *
 * Side effects implemented:
 *   - createProposal generates PROP-YYYY-NNNNN, allocates a public-link
 *     token, computes totals from line items.
 *   - sendProposal stamps sentAt + proposalStatus="sent".
 *   - acceptProposal stamps acceptedAt + proposalStatus="accepted" AND
 *     spawns a contract row (CNT-YYYY-NNNNN) inside the same transaction.
 *   - rejectProposal stamps rejectedAt + proposalStatus="rejected".
 */
import { and, eq } from "drizzle-orm";
import {
  db,
  crmProposalsTable,
  crmProposalLineItemsTable,
  crmContractsTable,
} from "@workspace/db";
import type { CrmActor } from "./types";
import {
  branchVisibilityClause,
  generateNumber,
  generatePublicToken,
  NUMBER_PREFIXES,
} from "./crmUtils";

export interface ProposalLineItem {
  itemName: string;
  description?: string | null;
  quantity?: number | string;
  unitPrice?: number | string;
  discountPct?: number | string;
  isRecurring?: boolean;
  billingFrequency?: string | null;
  lineType?: string | null;
}

export interface CreateProposalInput {
  dealId?: number | null;
  accountId: number;
  contactId?: number | null;
  proposalTitle?: string | null;
  executiveSummary?: string | null;
  scopeOfWork?: string | null;
  termsConditions?: string | null;
  validityDays?: number;
  lineItems: ProposalLineItem[];
  taxAmount?: number | string | null;
  discountPct?: number | string | null;
  signatureRequired?: boolean;
}

export async function createProposal(
  actor: CrmActor,
  input: CreateProposalInput,
): Promise<{ id: number; proposalNumber: string; publicToken: string; totalAmount: string }> {
  const proposalNumber = await generateNumber(
    NUMBER_PREFIXES.proposal,
    actor.orgId,
    crmProposalsTable,
    crmProposalsTable.proposalNumber,
    crmProposalsTable.orgId,
  );
  const publicToken = generatePublicToken();

  // Compute subtotal + total from the line items (server-side, never trust
  // client totals).
  let subtotal = 0;
  for (const li of input.lineItems) {
    const qty = Number(li.quantity ?? 1);
    const price = Number(li.unitPrice ?? 0);
    const lineDiscPct = Number(li.discountPct ?? 0);
    const gross = qty * price;
    const net = gross - (gross * lineDiscPct) / 100;
    subtotal += net;
  }
  const discountPct = Number(input.discountPct ?? 0);
  const discountAmount = (subtotal * discountPct) / 100;
  const taxAmount = Number(input.taxAmount ?? 0);
  const totalAmount = subtotal - discountAmount + taxAmount;

  const validityDays = input.validityDays ?? 30;
  const validUntil = new Date(Date.now() + validityDays * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(crmProposalsTable)
      .values({
        orgId: actor.orgId,
        branchId: actor.branchId ?? null,
        proposalNumber,
        dealId: input.dealId ?? null,
        accountId: input.accountId,
        contactId: input.contactId ?? null,
        proposalTitle: input.proposalTitle ?? null,
        proposalStatus: "draft",
        versionNumber: 1,
        executiveSummary: input.executiveSummary ?? null,
        scopeOfWork: input.scopeOfWork ?? null,
        termsConditions: input.termsConditions ?? null,
        validityDays,
        validUntil,
        subtotal: subtotal.toFixed(2),
        discountPct: discountPct.toFixed(2),
        discountAmount: discountAmount.toFixed(2),
        taxAmount: taxAmount.toFixed(2),
        totalAmount: totalAmount.toFixed(2),
        publicLinkToken: publicToken,
        publicLink: `/api/crm/proposals/public/${publicToken}`,
        signatureRequired: input.signatureRequired ?? false,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      })
      .returning({ id: crmProposalsTable.id });
    if (!row) throw new Error("Failed to insert crm_proposals row");

    if (input.lineItems.length > 0) {
      const lineRows: Array<typeof crmProposalLineItemsTable.$inferInsert> =
        input.lineItems.map((li, idx) => {
          const qty = Number(li.quantity ?? 1);
          const price = Number(li.unitPrice ?? 0);
          const lineDiscPct = Number(li.discountPct ?? 0);
          const gross = qty * price;
          const total = gross - (gross * lineDiscPct) / 100;
          return {
            proposalId: row.id,
            orgId: actor.orgId,
            lineType: li.lineType ?? "one_time",
            itemName: li.itemName,
            description: li.description ?? null,
            quantity: String(qty),
            unitPrice: String(price.toFixed(2)),
            discountPct: String(lineDiscPct.toFixed(2)),
            totalPrice: total.toFixed(2),
            isRecurring: li.isRecurring ?? false,
            billingFrequency: li.billingFrequency ?? null,
            displayOrder: idx + 1,
          };
        });
      await tx.insert(crmProposalLineItemsTable).values(lineRows);
    }
    return { id: row.id };
  });

  return {
    id: result.id,
    proposalNumber,
    publicToken,
    totalAmount: totalAmount.toFixed(2),
  };
}

export async function sendProposal(
  actor: CrmActor,
  id: number,
): Promise<{ updated: number }> {
  const branchClause = branchVisibilityClause(actor, {
    branchId: crmProposalsTable.branchId,
  });
  const res = await db
    .update(crmProposalsTable)
    .set({
      proposalStatus: "sent",
      sentAt: new Date(),
      updatedBy: actor.userId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(crmProposalsTable.id, id),
        eq(crmProposalsTable.orgId, actor.orgId),
        ...(branchClause ? [branchClause] : []),
      ),
    )
    .returning({ id: crmProposalsTable.id });
  return { updated: res.length };
}

export interface AcceptProposalResult {
  proposalId: number;
  contractId: number;
  contractNumber: string;
}

export async function acceptProposal(
  actor: CrmActor,
  id: number,
  signedByName?: string,
  signatureIp?: string,
): Promise<AcceptProposalResult> {
  const contractNumber = await generateNumber(
    NUMBER_PREFIXES.contract,
    actor.orgId,
    crmContractsTable,
    crmContractsTable.contractNumber,
    crmContractsTable.orgId,
  );

  const branchClause = branchVisibilityClause(actor, {
    branchId: crmProposalsTable.branchId,
  });

  return await db.transaction(async (tx) => {
    const [proposal] = await tx
      .select()
      .from(crmProposalsTable)
      .where(
        and(
          eq(crmProposalsTable.id, id),
          eq(crmProposalsTable.orgId, actor.orgId),
          ...(branchClause ? [branchClause] : []),
        ),
      )
      .limit(1);
    if (!proposal) throw new Error(`Proposal ${id} not found`);
    if (proposal.proposalStatus === "accepted") {
      throw new Error(`Proposal ${id} already accepted`);
    }

    await tx
      .update(crmProposalsTable)
      .set({
        proposalStatus: "accepted",
        acceptedAt: new Date(),
        signedByName: signedByName ?? null,
        signedAt: signedByName ? new Date() : null,
        signatureIp: signatureIp ?? null,
        updatedBy: actor.userId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(crmProposalsTable.id, id),
          eq(crmProposalsTable.orgId, actor.orgId),
          ...(branchClause ? [branchClause] : []),
        ),
      );

    // Compute contract end date from validity days as a default. Caller can
    // adjust later via the contract service.
    const today = new Date();
    const startDate = today.toISOString().slice(0, 10);
    const endDate = new Date(today.getTime() + 365 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const [contract] = await tx
      .insert(crmContractsTable)
      .values({
        orgId: actor.orgId,
        branchId: actor.branchId ?? proposal.branchId ?? null,
        contractNumber,
        accountId: proposal.accountId,
        dealId: proposal.dealId,
        proposalId: id,
        contractName: proposal.proposalTitle ?? `Contract for proposal ${proposal.proposalNumber}`,
        contractType: "subscription",
        contractStatus: "active",
        contractValue: proposal.totalAmount,
        monthlyValue: proposal.monthlyRecurring,
        startDate,
        endDate,
        renewalReminderDays: 60,
        renewalStatus: "not_due",
        autoRenew: false,
        createdBy: actor.userId,
      })
      .returning({
        id: crmContractsTable.id,
        contractNumber: crmContractsTable.contractNumber,
      });
    if (!contract) throw new Error("Failed to insert crm_contracts row");

    return {
      proposalId: id,
      contractId: contract.id,
      contractNumber: contract.contractNumber ?? contractNumber,
    };
  });
}

export async function rejectProposal(
  actor: CrmActor,
  id: number,
): Promise<{ updated: number }> {
  const branchClause = branchVisibilityClause(actor, {
    branchId: crmProposalsTable.branchId,
  });
  const res = await db
    .update(crmProposalsTable)
    .set({
      proposalStatus: "rejected",
      rejectedAt: new Date(),
      updatedBy: actor.userId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(crmProposalsTable.id, id),
        eq(crmProposalsTable.orgId, actor.orgId),
        ...(branchClause ? [branchClause] : []),
      ),
    )
    .returning({ id: crmProposalsTable.id });
  return { updated: res.length };
}

/** Public lookup by token — used by the unauthenticated viewer route. */
export async function getProposalByPublicToken(
  token: string,
): Promise<typeof crmProposalsTable.$inferSelect | null> {
  const rows = await db
    .select()
    .from(crmProposalsTable)
    .where(eq(crmProposalsTable.publicLinkToken, token))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  // Bump view counter (best-effort).
  try {
    await db
      .update(crmProposalsTable)
      .set({
        viewedAt: row.viewedAt ?? new Date(),
        viewCount: (row.viewCount ?? 0) + 1,
      })
      .where(eq(crmProposalsTable.id, row.id));
  } catch {
    /* ignore */
  }
  return row;
}

