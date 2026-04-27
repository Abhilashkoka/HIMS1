/**
 * Activity Service (Spec Part 4 — activities)
 *
 * Logs CRM activities (calls, meetings, emails, notes). Bumps the parent
 * deal's last_activity_date so the stale-deal scheduler stays accurate.
 */
import { eq, and } from "drizzle-orm";
import { db, crmActivitiesTable, crmDealsTable } from "@workspace/db";
import type { CrmActor } from "./types";
import { branchVisibilityClause } from "./crmUtils";

export interface CreateActivityInput {
  activityType: "call" | "meeting" | "email" | "note" | "task" | string;
  subject?: string | null;
  description?: string | null;
  outcome?: string | null;
  nextStep?: string | null;
  leadId?: number | null;
  accountId?: number | null;
  contactId?: number | null;
  dealId?: number | null;
  dueDate?: Date | null;
  isTask?: boolean;
  taskPriority?: string | null;
  callDurationMins?: number | null;
  callDirection?: string | null;
  meetingNotes?: string | null;
  emailSubject?: string | null;
  assignedTo?: number | null;
}

export async function createActivity(
  actor: CrmActor,
  input: CreateActivityInput,
): Promise<{ id: number }> {
  const [row] = await db
    .insert(crmActivitiesTable)
    .values({
      orgId: actor.orgId,
      branchId: actor.branchId ?? null,
      leadId: input.leadId ?? null,
      accountId: input.accountId ?? null,
      contactId: input.contactId ?? null,
      dealId: input.dealId ?? null,
      activityType: input.activityType,
      subject: input.subject ?? null,
      description: input.description ?? null,
      outcome: input.outcome ?? null,
      nextStep: input.nextStep ?? null,
      dueDate: input.dueDate ?? null,
      isTask: input.isTask ?? false,
      taskPriority: input.taskPriority ?? null,
      callDurationMins: input.callDurationMins ?? null,
      callDirection: input.callDirection ?? null,
      meetingNotes: input.meetingNotes ?? null,
      emailSubject: input.emailSubject ?? null,
      assignedTo: input.assignedTo ?? actor.userId,
      createdBy: actor.userId,
    })
    .returning({ id: crmActivitiesTable.id });
  if (!row) throw new Error("Failed to insert crm_activities row");

  // Bump parent deal's last_activity_date so the stale-deal scheduler stays
  // accurate. Best-effort — never throw.
  if (input.dealId) {
    try {
      await db
        .update(crmDealsTable)
        .set({ lastActivityDate: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(crmDealsTable.id, input.dealId),
            eq(crmDealsTable.orgId, actor.orgId),
          ),
        );
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(
        `[CRM] activity ${row.id}: bump deal.last_activity_date failed:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
  return { id: row.id };
}

export async function listActivities(
  actor: CrmActor,
  opts: { dealId?: number; accountId?: number; leadId?: number; limit?: number; offset?: number } = {},
): Promise<Array<typeof crmActivitiesTable.$inferSelect>> {
  const conds = [eq(crmActivitiesTable.orgId, actor.orgId)];
  if (opts.dealId) conds.push(eq(crmActivitiesTable.dealId, opts.dealId));
  if (opts.accountId) conds.push(eq(crmActivitiesTable.accountId, opts.accountId));
  if (opts.leadId) conds.push(eq(crmActivitiesTable.leadId, opts.leadId));
  const visibility = branchVisibilityClause(actor, {
    branchId: crmActivitiesTable.branchId,
    assignedTo: crmActivitiesTable.assignedTo,
  });
  if (visibility) conds.push(visibility);
  return await db
    .select()
    .from(crmActivitiesTable)
    .where(and(...conds))
    .limit(opts.limit ?? 100)
    .offset(opts.offset ?? 0);
}

export async function getActivity(
  actor: CrmActor,
  id: number,
): Promise<typeof crmActivitiesTable.$inferSelect | null> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmActivitiesTable.branchId,
    assignedTo: crmActivitiesTable.assignedTo,
  });
  const rows = await db
    .select()
    .from(crmActivitiesTable)
    .where(
      and(
        eq(crmActivitiesTable.id, id),
        eq(crmActivitiesTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function softDeleteActivity(
  actor: CrmActor,
  id: number,
): Promise<{ updated: number }> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmActivitiesTable.branchId,
    assignedTo: crmActivitiesTable.assignedTo,
  });
  const res = await db
    .delete(crmActivitiesTable)
    .where(
      and(
        eq(crmActivitiesTable.id, id),
        eq(crmActivitiesTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .returning({ id: crmActivitiesTable.id });
  return { updated: res.length };
}
