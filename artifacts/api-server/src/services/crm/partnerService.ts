/**
 * Partner Service (Spec Part 4 — partners)
 *
 * Standalone CRUD for crm_partners. Referrals are created when a partner
 * source is attached to a lead/deal.
 */
import { and, eq } from "drizzle-orm";
import { db, crmPartnersTable, crmPartnerReferralsTable } from "@workspace/db";
import type { CrmActor } from "./types";
import { branchVisibilityClause, generateNumber, NUMBER_PREFIXES } from "./crmUtils";

export interface CreatePartnerInput {
  partnerName: string;
  partnerType?: string | null;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  city?: string | null;
  state?: string | null;
  commissionType?: string | null;
  commissionPct?: number | string | null;
  commissionFixed?: number | string | null;
}

export async function createPartner(
  actor: CrmActor,
  input: CreatePartnerInput,
): Promise<{ id: number; partnerNumber: string }> {
  const partnerNumber = await generateNumber(
    NUMBER_PREFIXES.partner,
    actor.orgId,
    crmPartnersTable,
    crmPartnersTable.partnerNumber,
    crmPartnersTable.orgId,
  );
  const [row] = await db
    .insert(crmPartnersTable)
    .values({
      orgId: actor.orgId,
      branchId: actor.branchId ?? null,
      partnerNumber,
      partnerName: input.partnerName,
      partnerType: input.partnerType ?? null,
      contactName: input.contactName ?? null,
      phone: input.phone ?? null,
      email: input.email ?? null,
      city: input.city ?? null,
      state: input.state ?? null,
      commissionType: input.commissionType ?? null,
      commissionPct:
        input.commissionPct !== null && input.commissionPct !== undefined
          ? String(input.commissionPct)
          : null,
      commissionFixed:
        input.commissionFixed !== null && input.commissionFixed !== undefined
          ? String(input.commissionFixed)
          : null,
      createdBy: actor.userId,
    })
    .returning({ id: crmPartnersTable.id, partnerNumber: crmPartnersTable.partnerNumber });
  if (!row) throw new Error("Failed to insert crm_partners row");
  return { id: row.id, partnerNumber: row.partnerNumber ?? partnerNumber };
}

export interface CreateReferralInput {
  partnerId: number;
  leadId?: number | null;
  dealId?: number | null;
  accountId?: number | null;
  dealValue?: number | string | null;
  notes?: string | null;
}

export async function createReferral(
  actor: CrmActor,
  input: CreateReferralInput,
): Promise<{ id: number }> {
  const today = new Date().toISOString().slice(0, 10);
  const [row] = await db
    .insert(crmPartnerReferralsTable)
    .values({
      orgId: actor.orgId,
      branchId: actor.branchId ?? null,
      partnerId: input.partnerId,
      leadId: input.leadId ?? null,
      dealId: input.dealId ?? null,
      accountId: input.accountId ?? null,
      referralDate: today,
      referralStatus: "pending",
      dealValue:
        input.dealValue !== null && input.dealValue !== undefined
          ? String(input.dealValue)
          : null,
      notes: input.notes ?? null,
    })
    .returning({ id: crmPartnerReferralsTable.id });
  if (!row) throw new Error("Failed to insert crm_partner_referrals row");
  return { id: row.id };
}

export async function listPartners(
  actor: CrmActor,
  opts: { limit?: number } = {},
): Promise<Array<typeof crmPartnersTable.$inferSelect>> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmPartnersTable.branchId,
  });
  return await db
    .select()
    .from(crmPartnersTable)
    .where(
      and(
        eq(crmPartnersTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .limit(opts.limit ?? 50);
}

export async function getPartner(
  actor: CrmActor,
  id: number,
): Promise<typeof crmPartnersTable.$inferSelect | null> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmPartnersTable.branchId,
  });
  const rows = await db
    .select()
    .from(crmPartnersTable)
    .where(
      and(
        eq(crmPartnersTable.id, id),
        eq(crmPartnersTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function updatePartner(
  actor: CrmActor,
  id: number,
  patch: Partial<CreatePartnerInput>,
): Promise<{ updated: number }> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmPartnersTable.branchId,
  });
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (patch.partnerName !== undefined) set.partnerName = patch.partnerName;
  if (patch.partnerType !== undefined) set.partnerType = patch.partnerType;
  if (patch.contactName !== undefined) set.contactName = patch.contactName;
  if (patch.phone !== undefined) set.phone = patch.phone;
  if (patch.email !== undefined) set.email = patch.email;
  if (patch.city !== undefined) set.city = patch.city;
  if (patch.state !== undefined) set.state = patch.state;
  if (patch.commissionType !== undefined) set.commissionType = patch.commissionType;
  if (patch.commissionPct !== undefined)
    set.commissionPct = patch.commissionPct === null ? null : String(patch.commissionPct);
  if (patch.commissionFixed !== undefined)
    set.commissionFixed = patch.commissionFixed === null ? null : String(patch.commissionFixed);
  const res = await db
    .update(crmPartnersTable)
    .set(set)
    .where(
      and(
        eq(crmPartnersTable.id, id),
        eq(crmPartnersTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .returning({ id: crmPartnersTable.id });
  return { updated: res.length };
}

