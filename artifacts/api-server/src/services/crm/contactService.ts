/**
 * Contact Service (Spec Part 4 — contacts)
 *
 * Thin CRUD on crm_contacts. Visibility/branch filtering matches accounts.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, crmContactsTable } from "@workspace/db";
import type { CrmActor } from "./types";
import { branchVisibilityClause } from "./crmUtils";

export interface CreateContactInput {
  accountId?: number | null;
  firstName: string;
  lastName?: string | null;
  designation?: string | null;
  primaryPhone?: string | null;
  primaryEmail?: string | null;
  workEmail?: string | null;
  isPrimaryContact?: boolean;
  visibility?: "branch" | "org" | "shared" | null;
  assignedTo?: number | null;
}

export async function createContact(
  actor: CrmActor,
  input: CreateContactInput,
): Promise<{ id: number }> {
  const fullName = [input.firstName, input.lastName].filter(Boolean).join(" ");
  const [row] = await db
    .insert(crmContactsTable)
    .values({
      orgId: actor.orgId,
      branchId: actor.branchId ?? null,
      visibility: input.visibility ?? "branch",
      accountId: input.accountId ?? null,
      firstName: input.firstName,
      lastName: input.lastName ?? null,
      fullName,
      designation: input.designation ?? null,
      primaryPhone: input.primaryPhone ?? null,
      primaryEmail: input.primaryEmail ?? null,
      workEmail: input.workEmail ?? null,
      isPrimaryContact: input.isPrimaryContact ?? false,
      assignedTo: input.assignedTo ?? actor.userId,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    })
    .returning({ id: crmContactsTable.id });
  if (!row) throw new Error("Failed to insert crm_contacts row");
  return { id: row.id };
}

export async function listContacts(
  actor: CrmActor,
  opts: { accountId?: number; limit?: number; offset?: number } = {},
): Promise<Array<typeof crmContactsTable.$inferSelect>> {
  const conds = [
    eq(crmContactsTable.orgId, actor.orgId),
    isNull(crmContactsTable.deletedAt),
  ];
  if (opts.accountId) conds.push(eq(crmContactsTable.accountId, opts.accountId));
  const visibility = branchVisibilityClause(actor, {
    branchId: crmContactsTable.branchId,
    visibility: crmContactsTable.visibility,
    assignedTo: crmContactsTable.assignedTo,
  });
  if (visibility) conds.push(visibility);
  return await db
    .select()
    .from(crmContactsTable)
    .where(and(...conds))
    .limit(opts.limit ?? 50)
    .offset(opts.offset ?? 0);
}

export async function getContact(
  actor: CrmActor,
  id: number,
): Promise<typeof crmContactsTable.$inferSelect | null> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmContactsTable.branchId,
    visibility: crmContactsTable.visibility,
    assignedTo: crmContactsTable.assignedTo,
  });
  const rows = await db
    .select()
    .from(crmContactsTable)
    .where(
      and(
        eq(crmContactsTable.id, id),
        eq(crmContactsTable.orgId, actor.orgId),
        isNull(crmContactsTable.deletedAt),
        ...(visibility ? [visibility] : []),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function updateContact(
  actor: CrmActor,
  id: number,
  patch: Partial<CreateContactInput>,
): Promise<{ updated: number }> {
  const updates: Record<string, unknown> = {
    updatedBy: actor.userId,
    updatedAt: new Date(),
  };
  if (patch.firstName !== undefined) updates.firstName = patch.firstName;
  if (patch.lastName !== undefined) updates.lastName = patch.lastName;
  if (patch.firstName !== undefined || patch.lastName !== undefined) {
    updates.fullName = [
      patch.firstName ?? "",
      patch.lastName ?? "",
    ].filter(Boolean).join(" ");
  }
  if (patch.designation !== undefined) updates.designation = patch.designation;
  if (patch.primaryEmail !== undefined) updates.primaryEmail = patch.primaryEmail;
  if (patch.primaryPhone !== undefined) updates.primaryPhone = patch.primaryPhone;
  if (patch.assignedTo !== undefined) updates.assignedTo = patch.assignedTo;
  const visibility = branchVisibilityClause(actor, {
    branchId: crmContactsTable.branchId,
    visibility: crmContactsTable.visibility,
    assignedTo: crmContactsTable.assignedTo,
  });
  const res = await db
    .update(crmContactsTable)
    .set(updates)
    .where(
      and(
        eq(crmContactsTable.id, id),
        eq(crmContactsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .returning({ id: crmContactsTable.id });
  return { updated: res.length };
}

export async function softDeleteContact(
  actor: CrmActor,
  id: number,
): Promise<{ updated: number }> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmContactsTable.branchId,
    visibility: crmContactsTable.visibility,
    assignedTo: crmContactsTable.assignedTo,
  });
  const res = await db
    .update(crmContactsTable)
    .set({ deletedAt: new Date(), updatedBy: actor.userId })
    .where(
      and(
        eq(crmContactsTable.id, id),
        eq(crmContactsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .returning({ id: crmContactsTable.id });
  return { updated: res.length };
}
