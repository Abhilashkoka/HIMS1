/**
 * Health Score Service (Spec Part 4 — health-scores)
 *
 * Recomputes the health score of a single account from the latest HMIS
 * usage / billing / engagement signals, persists it to
 * crm_account_health_scores, and stamps the rolling fields on
 * crm_accounts. Used by the nightly scheduler and by manual recompute UI.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  db,
  crmAccountsTable,
  crmAccountHealthScoresTable,
} from "@workspace/db";
import {
  getOrgUsage,
  getOrgBillingHealth,
  getOrgModulesActive,
  getOrgLastLogin,
  getOrgSupportTickets,
  getOrgUserCount,
} from "./hmisAdapter";
import { computeAccountHealth } from "./crmAiService";
import { createNotification } from "./crmUtils";

export interface RecomputeResult {
  accountId: number;
  hmisOrgId: number | null;
  compositeScore: number | null;
  scoreGrade: string | null;
  churnRisk: string | null;
  source: "ai_service" | "fallback" | "skipped";
}

export async function recomputeAccountHealthScore(
  account: typeof crmAccountsTable.$inferSelect,
): Promise<RecomputeResult> {
  if (!account.hmisOrgId) {
    return {
      accountId: account.id,
      hmisOrgId: null,
      compositeScore: null,
      scoreGrade: null,
      churnRisk: null,
      source: "skipped",
    };
  }

  const [usage, billing, modules, lastLogin, tickets, users] = await Promise.all([
    getOrgUsage(account.hmisOrgId),
    getOrgBillingHealth(account.hmisOrgId),
    getOrgModulesActive(account.hmisOrgId),
    getOrgLastLogin(account.hmisOrgId),
    getOrgSupportTickets(account.hmisOrgId),
    getOrgUserCount(account.hmisOrgId),
  ]);

  // Map raw signals into 0-100 sub-scores. Conservative heuristics — the AI
  // service returns better numbers when reachable.
  const sessions = usage.sessionsLast30d ?? 0;
  const overdue = billing.overdueInvoices ?? 0;
  const daysSince = lastLogin.daysSinceLastLogin;

  const usageScore = Math.min(100, Math.round((sessions / 30) * 50)); // 30 sess/mo ≈ 50
  const paymentScore = overdue === 0 ? 100 : Math.max(0, 80 - overdue * 10);
  const supportScore = Math.max(0, 100 - (tickets.openCriticalTickets ?? 0) * 25);
  const engagementScore =
    daysSince === null
      ? 30
      : daysSince <= 1
      ? 100
      : daysSince <= 7
      ? 70
      : daysSince <= 30
      ? 40
      : 10;

  const result = await computeAccountHealth(
    {
      accountId: account.id,
      usageScore,
      paymentScore,
      supportScore,
      engagementScore,
      openCriticalTickets: tickets.openCriticalTickets ?? 0,
      overdueInvoices: overdue,
      daysSinceLastLogin: daysSince,
      modulesUsed: modules.modules,
      modulesAvailable: modules.modules,
    },
    {
      orgId: account.orgId,
      entityType: "account",
      entityId: account.id,
    },
  );

  await db.insert(crmAccountHealthScoresTable).values({
    orgId: account.orgId,
    accountId: account.id,
    hmisOrgId: account.hmisOrgId,
    usageScore: result.usageScore,
    paymentScore: result.paymentScore,
    supportScore: result.supportScore,
    engagementScore: result.engagementScore,
    npsScore: result.npsScore,
    compositeScore: result.compositeScore,
    scoreGrade: result.scoreGrade,
    churnRisk: result.churnRisk,
    upsellOpportunity: result.upsellOpportunity,
    upsellModules: result.upsellModules,
    aiSummary: result.aiSummary,
    trend: result.trend,
  });

  await db
    .update(crmAccountsTable)
    .set({
      aiHealthScore: result.compositeScore,
      aiHealthGrade: result.scoreGrade,
      aiChurnRisk: result.churnRisk,
      aiUpsellFlag: result.upsellOpportunity,
      aiSuggestedModules: result.upsellModules,
      aiLastComputed: new Date(),
    })
    .where(eq(crmAccountsTable.id, account.id));

  // Notify the account owner if churn risk is elevated.
  if (
    (result.churnRisk === "high" || result.churnRisk === "critical") &&
    account.assignedTo
  ) {
    await createNotification({
      userId: account.assignedTo,
      orgId: account.orgId,
      branchId: account.branchId,
      notificationType: "health_score_drop",
      title: `Churn risk: ${account.accountName}`,
      message: `Health score is ${result.compositeScore} (${result.scoreGrade}). Risk: ${result.churnRisk}.`,
      entityType: "account",
      entityId: account.id,
      actionUrl: `/crm/accounts/${account.id}/health`,
      priority: result.churnRisk === "critical" ? "urgent" : "high",
      aiGenerated: true,
    });
  }

  return {
    accountId: account.id,
    hmisOrgId: account.hmisOrgId,
    compositeScore: result.compositeScore,
    scoreGrade: result.scoreGrade,
    churnRisk: result.churnRisk,
    source: result.source,
  };
}

/**
 * Recompute health scores for every customer account that has an hmis_org_id.
 * Called by the nightly scheduler. Returns a {ok, failed, total} tally.
 */
export async function recomputeAll(): Promise<{
  ok: number;
  failed: number;
  total: number;
}> {
  const accounts = await db
    .select()
    .from(crmAccountsTable)
    .where(
      and(
        eq(crmAccountsTable.accountCategory, "customer"),
        isNull(crmAccountsTable.deletedAt),
        sql`${crmAccountsTable.hmisOrgId} is not null`,
      ),
    );
  let ok = 0;
  let failed = 0;
  for (const acc of accounts) {
    try {
      await recomputeAccountHealthScore(acc);
      ok++;
    } catch (err) {
      failed++;
      // eslint-disable-next-line no-console
      console.error(
        `[CRM HealthScore] recompute failed for account ${acc.id}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
  return { ok, failed, total: accounts.length };
}
