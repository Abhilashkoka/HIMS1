/**
 * VC corporate plans cron jobs (Task #962).
 *
 * Two monthly ticks share a single `setInterval` schedule:
 *   1. Consolidated invoice generator — runs near the start of each
 *      month for the previous month's billing cycle.
 *   2. AI Function 13 utilisation flag — when a plan's utilisation
 *      drops below 30 %, calls `flagCorporateUtilisationRisk` and
 *      writes a CRM task on the linked CRM account so the success
 *      team can re-engage HR.
 *
 * Both jobs are idempotent. The invoice unique index
 * `(corporate_plan_id, billing_month)` and the lookback dedup window
 * for CRM tasks make repeat ticks safe.
 */
import { db, crmTasksTable, crmAccountsTable, authUsersTable } from "@workspace/db";
import { and, eq, gte, sql } from "drizzle-orm";
import {
  computeCorporateUtilisationStats,
  generateConsolidatedInvoice,
} from "./corporate";
import { flagCorporateUtilisationRisk } from "./ai-service";

const TICK_HOURS = Number(process.env["VC_CORP_CRON_HOURS"] ?? "24");
const TICK_MS = Math.max(1, TICK_HOURS) * 60 * 60 * 1000;
const UTILISATION_THRESHOLD = 0.3;

let timer: NodeJS.Timeout | null = null;

/**
 * Generate consolidated invoices for every active corporate plan for
 * the calendar month containing `forMonth` (defaults to last month).
 */
export async function runMonthlyInvoiceSweep(now: Date = new Date()): Promise<{ scanned: number; issued: number }> {
  // Last completed month: subtract 1 from the calendar month.
  const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const plans = await db.execute(sql`
    SELECT id FROM vc_corporate_plans
     WHERE status = 'active'
  `);
  const rows = (plans as unknown as { rows: Array<{ id: number }> }).rows;
  let issued = 0;
  for (const r of rows) {
    try {
      const result = await generateConsolidatedInvoice(Number(r.id), target);
      if (result) issued += 1;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[VC Corp Cron] invoice failed for plan:", r.id, e);
    }
  }
  return { scanned: rows.length, issued };
}

/**
 * Scan all active corporate plans, compute utilisation, and for every
 * plan under the 30% threshold call AI Function 13 + create a CRM
 * task. Dedup window: 30 days per plan (a single follow-up task
 * per plan per month).
 */
export async function runUtilisationFlagSweep(now: Date = new Date()): Promise<{ scanned: number; flagged: number; tasksCreated: number }> {
  const stats = await computeCorporateUtilisationStats(now);
  let flagged = 0;
  let tasksCreated = 0;
  for (const stat of stats) {
    if (stat.seatsPurchased <= 0) continue;
    if (stat.utilisationRate >= UTILISATION_THRESHOLD) continue;
    flagged += 1;
    try {
      const created = await createUtilisationCrmTask(stat, now);
      if (created) tasksCreated += 1;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[VC Corp Cron] AI utilisation task failed for plan:", stat.planId, e);
    }
  }
  return { scanned: stats.length, flagged, tasksCreated };
}

async function createUtilisationCrmTask(
  stat: Awaited<ReturnType<typeof computeCorporateUtilisationStats>>[number],
  now: Date,
): Promise<boolean> {
  // Resolve linked CRM account id (column added in bootstrap ALTER).
  const planRow = await db.execute(sql`
    SELECT crm_account_id FROM vc_corporate_plans WHERE id = ${stat.planId} LIMIT 1
  `);
  const crmAccountId = (planRow as unknown as { rows: Array<{ crm_account_id: number | null }> })
    .rows[0]?.crm_account_id ?? null;

  // Dedup: skip if a task with the same plan reference was created in
  // the last 30 days. We tag tasks via task_description containing
  // `vc-corp-plan:<id>` so the lookup is index-friendly enough for the
  // small task table without a new column.
  const sinceCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const existing = await db
    .select({ id: crmTasksTable.id })
    .from(crmTasksTable)
    .where(
      and(
        eq(crmTasksTable.taskType, "vc_corporate_utilisation"),
        gte(crmTasksTable.createdAt, sinceCutoff),
        sql`${crmTasksTable.taskDescription} LIKE ${`%vc-corp-plan:${stat.planId}%`}`,
      ),
    )
    .limit(1);
  if (existing[0]) return false;

  // Resolve task owner: assigned_to of the linked CRM account when
  // available; otherwise fall back to the org's first org_admin user.
  // crm_tasks.assigned_to is NOT NULL so we must always have a value.
  let assignedTo: number | null = null;
  let branchId: number | null = null;
  if (crmAccountId != null) {
    const [acc] = await db
      .select({ assignedTo: crmAccountsTable.assignedTo, branchId: crmAccountsTable.branchId })
      .from(crmAccountsTable)
      .where(eq(crmAccountsTable.id, crmAccountId))
      .limit(1);
    if (acc) {
      assignedTo = acc.assignedTo ?? null;
      branchId = acc.branchId ?? null;
    }
  }
  if (assignedTo == null) {
    const [admin] = await db
      .select({ id: authUsersTable.id })
      .from(authUsersTable)
      .where(and(eq(authUsersTable.orgId, stat.orgId), eq(authUsersTable.role, "org_admin")))
      .limit(1);
    assignedTo = admin?.id ?? null;
  }
  if (assignedTo == null) {
    // No admin to assign — log and skip rather than insert with null
    // and violate the FK/NOT NULL constraint.
    // eslint-disable-next-line no-console
    console.warn("[VC Corp Cron] no org_admin to assign CRM task for plan", stat.planId);
    return false;
  }

  // Best-effort AI talking points — a failure falls back to a templated
  // recommendation so we still create the task.
  let aiSummary: string | null = null;
  let recommendedAction = "renewal_outreach";
  try {
    const ai = await flagCorporateUtilisationRisk(
      {
        planName: stat.corporateName,
        contractedSeats: stat.seatsPurchased,
        activeUsers30d: stat.activeUsers30d,
        avgConsultsPerUser30d:
          stat.activeUsers30d > 0 ? stat.consultsThisMonth / stat.activeUsers30d : 0,
        contractMonthsRemaining: stat.contractMonthsRemaining,
      },
      { orgId: stat.orgId, branchId, patientId: null },
    );
    if (ai.success) {
      const out = ai.data as { summary?: string; recommended_action?: string };
      aiSummary = typeof out.summary === "string" ? out.summary : null;
      if (typeof out.recommended_action === "string") recommendedAction = out.recommended_action;
    }
  } catch {
    /* ignore — fall through to template */
  }

  const utilPct = (stat.utilisationRate * 100).toFixed(1);
  const description =
    `Utilisation is at ${utilPct}% (${stat.consultsThisMonth} consults across ` +
    `${stat.activeUsers30d}/${stat.seatsPurchased} active seats). ` +
    `AI recommended action: ${recommendedAction}. ` +
    (aiSummary ?? "Reach out to HR to drive adoption or assess churn risk.") +
    ` [vc-corp-plan:${stat.planId}]`;

  const dueDate = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  await db.insert(crmTasksTable).values({
    orgId: stat.orgId,
    branchId,
    taskTitle: `Re-engage ${stat.corporateName} (low VC utilisation)`,
    taskDescription: description,
    taskType: "vc_corporate_utilisation",
    priority: "high",
    status: "pending",
    dueDate,
    reminderMinutes: 60,
    assignedTo,
    accountId: crmAccountId,
    createdBy: assignedTo,
  });
  return true;
}

export async function runVcCorporateTick(now: Date = new Date()) {
  const results: Record<string, unknown> = {};
  // Only run the invoice sweep on the 1st-3rd of the month so we
  // don't pile up redundant scans every day.
  if (now.getUTCDate() <= 3) {
    try {
      results.invoices = await runMonthlyInvoiceSweep(now);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[VC Corp Cron] invoice sweep failed:", e);
    }
  }
  try {
    results.utilisation = await runUtilisationFlagSweep(now);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[VC Corp Cron] utilisation sweep failed:", e);
  }
  return results;
}

export function startVcCorporateScheduler(): void {
  if (timer != null) return;
  if (process.env["VC_CORP_CRON_DISABLED"] === "1") return;
  timer = setInterval(() => {
    runVcCorporateTick().catch((e) => {
      // eslint-disable-next-line no-console
      console.error("[VC Corp Cron] tick failed:", e);
    });
  }, TICK_MS);
  // eslint-disable-next-line no-console
  console.log(`[VC Corp Cron] Corporate cron started (every ${TICK_HOURS}h).`);
}

export function stopVcCorporateScheduler(): void {
  if (timer != null) {
    clearInterval(timer);
    timer = null;
  }
}
