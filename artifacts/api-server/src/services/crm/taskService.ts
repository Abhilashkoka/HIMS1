/**
 * Task Service (Spec Part 4 — tasks)
 *
 * CRUD on crm_tasks. completeTask stamps completed_at and flips status.
 */
import { and, eq, lt, inArray } from "drizzle-orm";
import { db, crmTasksTable } from "@workspace/db";
import type { CrmActor } from "./types";
import { branchVisibilityClause, createNotification } from "./crmUtils";

export interface CreateTaskInput {
  taskTitle: string;
  taskDescription?: string | null;
  taskType?: string | null;
  priority?: "low" | "medium" | "high" | "urgent";
  dueDate?: Date | null;
  reminderMinutes?: number | null;
  assignedTo?: number | null;
  leadId?: number | null;
  accountId?: number | null;
  dealId?: number | null;
  contactId?: number | null;
  activityId?: number | null;
}

export async function createTask(
  actor: CrmActor,
  input: CreateTaskInput,
): Promise<{ id: number }> {
  const [row] = await db
    .insert(crmTasksTable)
    .values({
      orgId: actor.orgId,
      branchId: actor.branchId ?? null,
      activityId: input.activityId ?? null,
      leadId: input.leadId ?? null,
      accountId: input.accountId ?? null,
      dealId: input.dealId ?? null,
      contactId: input.contactId ?? null,
      taskTitle: input.taskTitle,
      taskDescription: input.taskDescription ?? null,
      taskType: input.taskType ?? null,
      priority: input.priority ?? "medium",
      status: "pending",
      dueDate: input.dueDate ?? null,
      reminderMinutes: input.reminderMinutes ?? 30,
      assignedTo: input.assignedTo ?? actor.userId,
      createdBy: actor.userId,
    })
    .returning({ id: crmTasksTable.id });
  if (!row) throw new Error("Failed to insert crm_tasks row");
  return { id: row.id };
}

export async function completeTask(
  actor: CrmActor,
  id: number,
  notes?: string,
): Promise<{ updated: number }> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmTasksTable.branchId,
    assignedTo: crmTasksTable.assignedTo,
  });
  const res = await db
    .update(crmTasksTable)
    .set({
      status: "completed",
      completedAt: new Date(),
      completedNotes: notes ?? null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(crmTasksTable.id, id),
        eq(crmTasksTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .returning({ id: crmTasksTable.id });
  return { updated: res.length };
}

export async function getTask(
  actor: CrmActor,
  id: number,
): Promise<typeof crmTasksTable.$inferSelect | null> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmTasksTable.branchId,
    assignedTo: crmTasksTable.assignedTo,
  });
  const rows = await db
    .select()
    .from(crmTasksTable)
    .where(
      and(
        eq(crmTasksTable.id, id),
        eq(crmTasksTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function listMyTasks(
  actor: CrmActor,
  opts: { status?: string[]; limit?: number; offset?: number } = {},
): Promise<Array<typeof crmTasksTable.$inferSelect>> {
  const conds = [
    eq(crmTasksTable.orgId, actor.orgId),
    eq(crmTasksTable.assignedTo, actor.userId),
  ];
  if (opts.status?.length) conds.push(inArray(crmTasksTable.status, opts.status));
  return await db
    .select()
    .from(crmTasksTable)
    .where(and(...conds))
    .limit(opts.limit ?? 50)
    .offset(opts.offset ?? 0);
}

export async function listTasks(
  actor: CrmActor,
  opts: { status?: string[]; dealId?: number; accountId?: number; limit?: number; offset?: number } = {},
): Promise<Array<typeof crmTasksTable.$inferSelect>> {
  const conds = [eq(crmTasksTable.orgId, actor.orgId)];
  if (opts.status?.length) conds.push(inArray(crmTasksTable.status, opts.status));
  if (opts.dealId) conds.push(eq(crmTasksTable.dealId, opts.dealId));
  if (opts.accountId) conds.push(eq(crmTasksTable.accountId, opts.accountId));
  const visibility = branchVisibilityClause(actor, {
    branchId: crmTasksTable.branchId,
    assignedTo: crmTasksTable.assignedTo,
  });
  if (visibility) conds.push(visibility);
  return await db
    .select()
    .from(crmTasksTable)
    .where(and(...conds))
    .limit(opts.limit ?? 50)
    .offset(opts.offset ?? 0);
}

/** Used by the daily overdue scheduler. */
export async function findOverdueTasks(
  now: Date = new Date(),
): Promise<Array<typeof crmTasksTable.$inferSelect>> {
  return await db
    .select()
    .from(crmTasksTable)
    .where(
      and(
        inArray(crmTasksTable.status, ["pending", "in_progress"]),
        lt(crmTasksTable.dueDate, now),
      ),
    );
}

/**
 * Daily reminder pass: flips overdue tasks to status="overdue" and notifies
 * the assignee. Returns the count of tasks processed. Called by the
 * follow-up scheduler.
 */
export async function sendDailyReminders(): Promise<{
  processed: number;
  failed: number;
}> {
  const overdue = await findOverdueTasks();
  let failed = 0;
  for (const t of overdue) {
    try {
      await db
        .update(crmTasksTable)
        .set({ status: "overdue", updatedAt: new Date() })
        .where(eq(crmTasksTable.id, t.id));
      if (t.assignedTo) {
        await createNotification({
          userId: t.assignedTo,
          orgId: t.orgId,
          branchId: t.branchId,
          notificationType: "task_due",
          title: `Overdue task: ${t.taskTitle}`,
          message: `Task is past its due date (${t.dueDate?.toISOString?.() ?? "n/a"}).`,
          entityType: "task",
          entityId: t.id,
          actionUrl: `/crm/activities/tasks`,
          priority: "high",
          aiGenerated: false,
        });
      }
    } catch (err) {
      failed++;
      // eslint-disable-next-line no-console
      console.error(
        `[CRM Task] reminder for task ${t.id} failed:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
  return { processed: overdue.length, failed };
}
