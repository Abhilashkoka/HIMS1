/**
 * Campaign Service (Spec Part 4 — campaigns)
 *
 * Side effects implemented:
 *   - launchCampaign flips status from "draft" → "active" and enqueues
 *     recipients into crm_campaign_recipients based on provided lead/contact
 *     ids. Each recipient row starts in status "pending"; the actual sending
 *     pipeline (WhatsApp / SMS / email) is handled outside this service.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  crmCampaignsTable,
  crmCampaignRecipientsTable,
  crmLeadsTable,
  crmContactsTable,
} from "@workspace/db";
import type { CrmActor } from "./types";
import { branchVisibilityClause } from "./crmUtils";

export interface CreateCampaignInput {
  campaignName: string;
  campaignType?: string | null;
  targetAudience?: string | null;
  startDate?: Date | null;
  endDate?: Date | null;
  scheduledAt?: Date | null;
  budget?: number | string | null;
  emailTemplateId?: number | null;
  subjectLine?: string | null;
}

export async function createCampaign(
  actor: CrmActor,
  input: CreateCampaignInput,
): Promise<{ id: number }> {
  const [row] = await db
    .insert(crmCampaignsTable)
    .values({
      orgId: actor.orgId,
      branchId: actor.branchId ?? null,
      campaignName: input.campaignName,
      campaignType: input.campaignType ?? null,
      status: "draft",
      targetAudience: input.targetAudience ?? null,
      startDate: input.startDate ?? null,
      endDate: input.endDate ?? null,
      scheduledAt: input.scheduledAt ?? null,
      budget: input.budget !== null && input.budget !== undefined ? String(input.budget) : null,
      emailTemplateId: input.emailTemplateId ?? null,
      subjectLine: input.subjectLine ?? null,
      createdBy: actor.userId,
    })
    .returning({ id: crmCampaignsTable.id });
  if (!row) throw new Error("Failed to insert crm_campaigns row");
  return { id: row.id };
}

export interface LaunchCampaignInput {
  leadIds?: number[];
  contactIds?: number[];
}

export interface LaunchCampaignResult {
  campaignId: number;
  recipientsQueued: number;
}

export async function launchCampaign(
  actor: CrmActor,
  campaignId: number,
  input: LaunchCampaignInput,
): Promise<LaunchCampaignResult> {
  return await db.transaction(async (tx) => {
    const campaignVisibility = branchVisibilityClause(actor, {
      branchId: crmCampaignsTable.branchId,
    });
    const [campaign] = await tx
      .select()
      .from(crmCampaignsTable)
      .where(
        and(
          eq(crmCampaignsTable.id, campaignId),
          eq(crmCampaignsTable.orgId, actor.orgId),
          ...(campaignVisibility ? [campaignVisibility] : []),
        ),
      )
      .limit(1);
    if (!campaign) throw new Error(`Campaign ${campaignId} not found`);
    if (campaign.status !== "draft" && campaign.status !== "scheduled") {
      throw new Error(
        `Campaign ${campaignId} cannot launch from status "${campaign.status}"`,
      );
    }

    // Resolve recipient contact info — branch isolation applied so a non-HQ
    // user cannot enqueue recipients outside their branch scope.
    const leadVisibility = branchVisibilityClause(actor, {
      branchId: crmLeadsTable.branchId,
      visibility: crmLeadsTable.visibility,
      assignedTo: crmLeadsTable.assignedTo,
    });
    const contactVisibility = branchVisibilityClause(actor, {
      branchId: crmContactsTable.branchId,
      visibility: crmContactsTable.visibility,
      assignedTo: crmContactsTable.assignedTo,
    });
    const rows: Array<typeof crmCampaignRecipientsTable.$inferInsert> = [];
    if (input.leadIds?.length) {
      const leads = await tx
        .select({
          id: crmLeadsTable.id,
          email: crmLeadsTable.email,
          phone: crmLeadsTable.phone,
        })
        .from(crmLeadsTable)
        .where(
          and(
            eq(crmLeadsTable.orgId, actor.orgId),
            inArray(crmLeadsTable.id, input.leadIds),
            ...(leadVisibility ? [leadVisibility] : []),
          ),
        );
      for (const l of leads) {
        rows.push({
          campaignId,
          orgId: actor.orgId,
          leadId: l.id,
          email: l.email,
          phone: l.phone,
          status: "pending",
        });
      }
    }
    if (input.contactIds?.length) {
      const contacts = await tx
        .select({
          id: crmContactsTable.id,
          email: crmContactsTable.primaryEmail,
          phone: crmContactsTable.primaryPhone,
          accountId: crmContactsTable.accountId,
        })
        .from(crmContactsTable)
        .where(
          and(
            eq(crmContactsTable.orgId, actor.orgId),
            inArray(crmContactsTable.id, input.contactIds),
            ...(contactVisibility ? [contactVisibility] : []),
          ),
        );
      for (const c of contacts) {
        rows.push({
          campaignId,
          orgId: actor.orgId,
          contactId: c.id,
          accountId: c.accountId ?? null,
          email: c.email,
          phone: c.phone,
          status: "pending",
        });
      }
    }

    if (rows.length > 0) {
      await tx.insert(crmCampaignRecipientsTable).values(rows);
    }

    await tx
      .update(crmCampaignsTable)
      .set({
        status: "active",
        startDate: campaign.startDate ?? new Date(),
        totalSent: sql`${crmCampaignsTable.totalSent} + 0`, // touched downstream
        updatedAt: new Date(),
      })
      .where(eq(crmCampaignsTable.id, campaignId));

    return { campaignId, recipientsQueued: rows.length };
  });
}

export async function pauseCampaign(
  actor: CrmActor,
  campaignId: number,
): Promise<{ updated: number }> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmCampaignsTable.branchId,
  });
  const res = await db
    .update(crmCampaignsTable)
    .set({ status: "paused", updatedAt: new Date() })
    .where(
      and(
        eq(crmCampaignsTable.id, campaignId),
        eq(crmCampaignsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .returning({ id: crmCampaignsTable.id });
  return { updated: res.length };
}

export async function listCampaigns(
  actor: CrmActor,
  opts: { limit?: number } = {},
): Promise<Array<typeof crmCampaignsTable.$inferSelect>> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmCampaignsTable.branchId,
  });
  return await db
    .select()
    .from(crmCampaignsTable)
    .where(
      and(
        eq(crmCampaignsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .limit(opts.limit ?? 50);
}

export async function getCampaign(
  actor: CrmActor,
  id: number,
): Promise<typeof crmCampaignsTable.$inferSelect | null> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmCampaignsTable.branchId,
  });
  const rows = await db
    .select()
    .from(crmCampaignsTable)
    .where(
      and(
        eq(crmCampaignsTable.id, id),
        eq(crmCampaignsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}
