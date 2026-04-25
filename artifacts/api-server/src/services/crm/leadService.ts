/**
 * Lead Service (Spec Part 4 — leads)
 *
 * Side effects implemented:
 *   - createLead generates a LEAD-YYYY-NNNNN number and (best-effort) runs
 *     scoreLead via the AI wrapper to populate aiScore / aiScoreGrade.
 *   - convertLead promotes a lead into an account + deal in a single
 *     transaction. The deal lands on the org's default pipeline's first
 *     stage. Stamps converted_* fields on the lead.
 */
import { and, eq, isNull } from "drizzle-orm";
import {
  db,
  crmLeadsTable,
  crmAccountsTable,
  crmDealsTable,
  crmPipelinesTable,
  crmPipelineStagesTable,
} from "@workspace/db";
import type { CrmActor } from "./types";
import {
  generateNumber,
  calcWeightedValue,
  NUMBER_PREFIXES,
  branchVisibilityClause,
} from "./crmUtils";
import { scoreLead } from "./crmAiService";

export interface CreateLeadInput {
  leadName: string;
  companyName?: string | null;
  designation?: string | null;
  phone?: string | null;
  email?: string | null;
  city?: string | null;
  state?: string | null;
  leadSource?: string | null;
  productInterest?: string | null;
  estimatedValue?: number | string | null;
  leadRating?: "hot" | "warm" | "cold" | null;
  campaignId?: number | null;
  visibility?: "branch" | "org" | "shared" | null;
  assignedTo?: number | null;
}

export async function createLead(
  actor: CrmActor,
  input: CreateLeadInput,
): Promise<{ id: number; leadNumber: string }> {
  const leadNumber = await generateNumber(
    NUMBER_PREFIXES.lead,
    actor.orgId,
    crmLeadsTable,
    crmLeadsTable.leadNumber,
    crmLeadsTable.orgId,
  );

  const [row] = await db
    .insert(crmLeadsTable)
    .values({
      orgId: actor.orgId,
      branchId: actor.branchId ?? null,
      visibility: input.visibility ?? "branch",
      leadNumber,
      leadName: input.leadName,
      companyName: input.companyName ?? null,
      designation: input.designation ?? null,
      phone: input.phone ?? null,
      email: input.email ?? null,
      city: input.city ?? null,
      state: input.state ?? null,
      leadSource: input.leadSource ?? null,
      leadRating: input.leadRating ?? null,
      productInterest: input.productInterest ?? null,
      estimatedValue:
        input.estimatedValue === null || input.estimatedValue === undefined
          ? null
          : String(input.estimatedValue),
      assignedTo: input.assignedTo ?? actor.userId,
      assignedAt: new Date(),
      campaignId: input.campaignId ?? null,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    })
    .returning({ id: crmLeadsTable.id, leadNumber: crmLeadsTable.leadNumber });
  if (!row) throw new Error("Failed to insert crm_leads row");

  // Best-effort lead scoring. Spec Rule 4 — never block writes.
  void (async () => {
    try {
      const r = await scoreLead(
        {
          leadId: row.id,
          leadStatus: "new",
          leadRating: input.leadRating ?? null,
          leadSource: input.leadSource ?? null,
          estimatedValue:
            input.estimatedValue === null || input.estimatedValue === undefined
              ? null
              : Number(input.estimatedValue),
          productInterest: input.productInterest ?? null,
          hasEmail: !!input.email,
          hasPhone: !!input.phone,
          companyName: input.companyName ?? null,
          designation: input.designation ?? null,
        },
        {
          orgId: actor.orgId,
          userId: actor.userId,
          entityType: "lead",
          entityId: row.id,
        },
      );
      const grade = r.score >= 80 ? "A" : r.score >= 60 ? "B" : r.score >= 40 ? "C" : "D";
      await db
        .update(crmLeadsTable)
        .set({
          aiScore: r.score,
          aiScoreGrade: grade,
          aiScoreReason: r.reason,
          aiNextAction: r.nextAction,
          aiScoredAt: new Date(),
        })
        .where(eq(crmLeadsTable.id, row.id));
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(
        `[CRM] lead ${row.id} scoring failed:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  })();

  return { id: row.id, leadNumber: row.leadNumber ?? leadNumber };
}

export interface ConvertLeadInput {
  /** If omitted, account name defaults to lead.companyName || lead.leadName. */
  accountName?: string;
  pipelineId?: number;
  expectedCloseDays?: number;
}

export interface ConvertLeadResult {
  accountId: number;
  dealId: number;
  dealNumber: string;
}

export async function convertLead(
  actor: CrmActor,
  leadId: number,
  input: ConvertLeadInput = {},
): Promise<ConvertLeadResult> {
  const leadVisibility = branchVisibilityClause(actor, {
    branchId: crmLeadsTable.branchId,
    visibility: crmLeadsTable.visibility,
    assignedTo: crmLeadsTable.assignedTo,
  });
  const [lead] = await db
    .select()
    .from(crmLeadsTable)
    .where(
      and(
        eq(crmLeadsTable.id, leadId),
        eq(crmLeadsTable.orgId, actor.orgId),
        isNull(crmLeadsTable.deletedAt),
        ...(leadVisibility ? [leadVisibility] : []),
      ),
    )
    .limit(1);
  if (!lead) throw new Error(`Lead ${leadId} not found in org ${actor.orgId}`);
  if (lead.convertedAccountId) {
    throw new Error(`Lead ${leadId} already converted (account ${lead.convertedAccountId})`);
  }

  // Resolve target pipeline + first stage. All lookups are org-scoped so a
  // caller-supplied pipelineId can never reference another tenant's pipeline.
  let pipelineId = input.pipelineId;
  if (pipelineId) {
    const [p] = await db
      .select({ id: crmPipelinesTable.id })
      .from(crmPipelinesTable)
      .where(
        and(
          eq(crmPipelinesTable.id, pipelineId),
          eq(crmPipelinesTable.orgId, actor.orgId),
        ),
      )
      .limit(1);
    if (!p) {
      throw new Error(
        `Pipeline ${pipelineId} not found in org ${actor.orgId}`,
      );
    }
  } else {
    const [p] = await db
      .select({ id: crmPipelinesTable.id })
      .from(crmPipelinesTable)
      .where(
        and(
          eq(crmPipelinesTable.orgId, actor.orgId),
          eq(crmPipelinesTable.isDefault, true),
        ),
      )
      .limit(1);
    if (!p) {
      const [anyP] = await db
        .select({ id: crmPipelinesTable.id })
        .from(crmPipelinesTable)
        .where(eq(crmPipelinesTable.orgId, actor.orgId))
        .limit(1);
      if (!anyP) throw new Error(`No pipeline configured for org ${actor.orgId}`);
      pipelineId = anyP.id;
    } else {
      pipelineId = p.id;
    }
  }
  // Constrain stage lookup to the actor's org as a defense-in-depth check on
  // top of the pipeline filter — pipelineId is now guaranteed in-org above.
  const [stage] = await db
    .select({ id: crmPipelineStagesTable.id, prob: crmPipelineStagesTable.probabilityPct })
    .from(crmPipelineStagesTable)
    .where(
      and(
        eq(crmPipelineStagesTable.pipelineId, pipelineId),
        eq(crmPipelineStagesTable.orgId, actor.orgId),
      ),
    )
    .orderBy(crmPipelineStagesTable.displayOrder)
    .limit(1);
  if (!stage) throw new Error(`Pipeline ${pipelineId} has no stages`);

  const dealNumber = await generateNumber(
    NUMBER_PREFIXES.deal,
    actor.orgId,
    crmDealsTable,
    crmDealsTable.dealNumber,
    crmDealsTable.orgId,
  );

  const result = await db.transaction(async (tx) => {
    const accountName = input.accountName ?? lead.companyName ?? lead.leadName;
    const [acc] = await tx
      .insert(crmAccountsTable)
      .values({
        orgId: actor.orgId,
        branchId: lead.branchId ?? actor.branchId ?? null,
        visibility: lead.visibility ?? "branch",
        accountName,
        primaryEmail: lead.email ?? null,
        primaryPhone: lead.phone ?? null,
        city: lead.city ?? null,
        state: lead.state ?? null,
        leadSource: lead.leadSource ?? null,
        assignedTo: lead.assignedTo ?? actor.userId,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      })
      .returning({ id: crmAccountsTable.id });
    if (!acc) throw new Error("Failed to insert account during lead conversion");

    const dealValue = lead.estimatedValue ? String(lead.estimatedValue) : null;
    const probabilityPct = stage.prob ?? 10;
    const weighted = calcWeightedValue(dealValue, probabilityPct);

    const expected = input.expectedCloseDays ?? 30;
    const closeDate = new Date(Date.now() + expected * 24 * 60 * 60 * 1000);
    const [deal] = await tx
      .insert(crmDealsTable)
      .values({
        orgId: actor.orgId,
        branchId: lead.branchId ?? actor.branchId ?? null,
        visibility: lead.visibility ?? "branch",
        dealNumber,
        accountId: acc.id,
        pipelineId,
        stageId: stage.id,
        convertedFromLead: lead.id,
        dealName: `${accountName} — ${lead.productInterest ?? "HMIS"}`,
        productInterest: lead.productInterest ?? null,
        dealValue,
        probabilityPct,
        weightedValue: weighted,
        expectedCloseDate: closeDate.toISOString().slice(0, 10),
        assignedTo: lead.assignedTo ?? actor.userId,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      })
      .returning({ id: crmDealsTable.id, dealNumber: crmDealsTable.dealNumber });
    if (!deal) throw new Error("Failed to insert deal during lead conversion");

    await tx
      .update(crmLeadsTable)
      .set({
        leadStatus: "converted",
        convertedAt: new Date(),
        convertedAccountId: acc.id,
        convertedDealId: deal.id,
        convertedBy: actor.userId,
        updatedBy: actor.userId,
        updatedAt: new Date(),
      })
      .where(eq(crmLeadsTable.id, lead.id));

    return { accountId: acc.id, dealId: deal.id, dealNumber: deal.dealNumber ?? dealNumber };
  });

  return result;
}
