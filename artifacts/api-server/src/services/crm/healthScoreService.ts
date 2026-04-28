/**
 * Health Score Service (Spec Part 4 — health-scores)
 *
 * Recomputes the health score of a single account from the latest HMIS
 * usage / billing / engagement signals, persists it to
 * crm_account_health_scores, and stamps the rolling fields on
 * crm_accounts. Used by the nightly scheduler and by manual recompute UI.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  db,
  crmAccountsTable,
  crmAccountHealthScoresTable,
  crmContractsTable,
  authUsersTable,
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
import { getAccount } from "./accountService";
import type { CrmActor } from "./types";

export interface RecomputeResult {
  accountId: number;
  hmisOrgId: number | null;
  compositeScore: number | null;
  scoreGrade: string | null;
  churnRisk: string | null;
  source: "ai_service" | "fallback" | "skipped";
}

/**
 * Identifies who/what triggered a recompute. Persisted on the
 * `crm_account_health_scores` row so the Account 360 health card can show
 * "Refreshed 2 min ago by Priya" when a rep clicks Refresh, and
 * distinguish that from the nightly scheduler's overwrite.
 *
 * - `source: "manual"` ⇒ a rep clicked Refresh. `triggeredBy` MUST be
 *   their auth_users.id so the card can render their name.
 * - `source: "scheduled"` ⇒ the nightly job. `triggeredBy` stays null.
 *
 * Defaulting to `scheduled` keeps the contract safe for any future caller
 * that forgets to thread the actor through — the row is recorded as a
 * scheduled run rather than being silently attributed to no one.
 */
export interface RecomputeTrigger {
  source: "manual" | "scheduled";
  triggeredBy?: number | null;
}

export async function recomputeAccountHealthScore(
  account: typeof crmAccountsTable.$inferSelect,
  trigger: RecomputeTrigger = { source: "scheduled", triggeredBy: null },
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
    // Provenance — see RecomputeTrigger doc above. Manual rows carry the
    // rep's user id; scheduled rows leave triggeredBy null.
    triggerSource: trigger.source,
    triggeredBy:
      trigger.source === "manual" ? trigger.triggeredBy ?? null : null,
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
 * Snapshot returned to the Account 360 customer-health card.  Mirrors the
 * `CrmAccountHealth` shape declared in `artifacts/hims/src/lib/crm/api.ts`
 * — keep the two in sync.
 */
export interface AccountHealthSnapshot {
  id: number;
  accountId: number;
  compositeScore: number | null;
  scoreGrade: string | null;
  churnRisk: string | null;
  trend: string | null;
  usageScore: number | null;
  paymentScore: number | null;
  supportScore: number | null;
  engagementScore: number | null;
  npsScore: number | null;
  upsellOpportunity: boolean | null;
  upsellModules: string[] | null;
  aiSummary: string | null;
  computedAt: string | null;
  /**
   * Renewal info pulled from the latest active row in `crm_contracts`.
   * Null when the account has no active contract — the UI hides the
   * renewal pill in that case.
   */
  renewalDate: string | null;
  renewalStatus: string | null;
  /**
   * The most recent *manual* recompute for this account, if any. Surfaced
   * so the Account 360 health card can render "Refreshed 2 min ago by
   * Priya" — letting two reps sharing an account see whether a fresh
   * click would even help. Null when no manual refresh has ever happened
   * (only the nightly scheduler has run).
   */
  lastManualRefreshAt: string | null;
  lastManualRefreshByUserId: number | null;
  lastManualRefreshByName: string | null;
}

/**
 * Load the latest health-score snapshot for a single account, scoped to the
 * caller's org and branch visibility.  Returns null when:
 *   - the account does not exist or is outside the actor's scope, OR
 *   - the account has never had a snapshot computed (customer-success
 *     module disabled / not yet run).
 *
 * The frontend's `useAccountHealth` hook hides the slot on a null body, so
 * a null return is the canonical "no card to render" signal.
 */
export async function getAccountHealthSnapshot(
  actor: CrmActor,
  accountId: number,
): Promise<AccountHealthSnapshot | null> {
  // Reuse the org+branch-scoped getter so we get the same isolation rules
  // every other Account 360 widget uses.  A row from another org (or one
  // the actor cannot see) returns null here, which the caller surfaces
  // as a 200 + null body — the UI hides the card silently.
  const account = await getAccount(actor, accountId);
  if (!account) return null;

  const rows = await db
    .select()
    .from(crmAccountHealthScoresTable)
    .where(
      and(
        eq(crmAccountHealthScoresTable.accountId, accountId),
        eq(crmAccountHealthScoresTable.orgId, actor.orgId),
      ),
    )
    .orderBy(desc(crmAccountHealthScoresTable.computedAt))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  const upsellModules = Array.isArray(row.upsellModules)
    ? (row.upsellModules as unknown[]).filter(
        (x: unknown): x is string => typeof x === "string",
      )
    : null;

  // Surface renewal info from the latest active contract on the account so
  // the customer-health card can show "renews in 28 days, due_soon" without
  // a second round-trip to the contract drawer. The CRM convention is that
  // the most recently created active contract is the current one — when an
  // older contract is renewed, a new active row supersedes it.
  const contractRows = await db
    .select({
      endDate: crmContractsTable.endDate,
      renewalStatus: crmContractsTable.renewalStatus,
    })
    .from(crmContractsTable)
    .where(
      and(
        eq(crmContractsTable.accountId, accountId),
        eq(crmContractsTable.orgId, actor.orgId),
        eq(crmContractsTable.contractStatus, "active"),
      ),
    )
    .orderBy(desc(crmContractsTable.createdAt))
    .limit(1);

  const contract = contractRows[0] ?? null;

  // Find the most recent *manual* recompute so the card can show
  // "Refreshed 2 min ago by Priya" even when the nightly scheduler has
  // since overwritten the latest snapshot. Done as a separate query
  // (rather than a join) so the existing health-snapshot select remains
  // untouched and the empty-snapshot early-return above still avoids
  // any extra DB work.
  const manualRows = await db
    .select()
    .from(crmAccountHealthScoresTable)
    .where(
      and(
        eq(crmAccountHealthScoresTable.accountId, accountId),
        eq(crmAccountHealthScoresTable.orgId, actor.orgId),
        eq(crmAccountHealthScoresTable.triggerSource, "manual"),
      ),
    )
    .orderBy(desc(crmAccountHealthScoresTable.computedAt))
    .limit(1);

  const manualRow = manualRows[0] ?? null;
  let lastManualRefreshAt: string | null = null;
  let lastManualRefreshByUserId: number | null = null;
  let lastManualRefreshByName: string | null = null;
  if (manualRow) {
    lastManualRefreshAt =
      manualRow.computedAt instanceof Date
        ? manualRow.computedAt.toISOString()
        : (manualRow.computedAt as string | null) ?? null;
    lastManualRefreshByUserId = manualRow.triggeredBy ?? null;

    if (lastManualRefreshByUserId !== null) {
      // Org-scope the user lookup so cross-tenant ID collisions (or a
      // future org-merger) cannot leak a name from another tenant into
      // this card. The actor.orgId guard is the single source of truth
      // for tenant isolation throughout this service.
      const userRows = await db
        .select({
          id: authUsersTable.id,
          fullName: authUsersTable.fullName,
        })
        .from(authUsersTable)
        .where(
          and(
            eq(authUsersTable.id, lastManualRefreshByUserId),
            eq(authUsersTable.orgId, actor.orgId),
          ),
        )
        .limit(1);
      lastManualRefreshByName = userRows[0]?.fullName ?? null;
    }
  }

  return {
    id: row.id,
    accountId: row.accountId,
    compositeScore: row.compositeScore ?? null,
    scoreGrade: row.scoreGrade ?? null,
    churnRisk: row.churnRisk ?? null,
    trend: row.trend ?? null,
    usageScore: row.usageScore ?? null,
    paymentScore: row.paymentScore ?? null,
    supportScore: row.supportScore ?? null,
    engagementScore: row.engagementScore ?? null,
    npsScore: row.npsScore ?? null,
    upsellOpportunity: row.upsellOpportunity ?? null,
    upsellModules,
    aiSummary: row.aiSummary ?? null,
    computedAt:
      row.computedAt instanceof Date
        ? row.computedAt.toISOString()
        : (row.computedAt as string | null) ?? null,
    renewalDate: contract?.endDate ?? null,
    renewalStatus: contract?.renewalStatus ?? null,
    lastManualRefreshAt,
    lastManualRefreshByUserId,
    lastManualRefreshByName,
  };
}

/**
 * Recompute health scores for every customer account that has an hmis_org_id.
 *
 * Called by the nightly scheduler (no `orgId` arg → every customer account
 * across every org) and by the admin-triggered bulk refresh in
 * `POST /api/crm/health/recompute-all` (with `orgId` set → scoped to the
 * caller's org so an admin can never trigger work in another tenant).
 *
 * Returns a `{ok, failed, total}` tally — `total` is the number of accounts
 * the run picked up before any AI calls; `ok + failed` may be less than
 * `total` only if `recomputeAccountHealthScore` itself throws synchronously,
 * but in practice every per-account error is caught here so the two sides
 * match.
 */
/**
 * Shape of a single snapshot row as fed to {@link buildPreviousSnapshotMap}.
 * Mirrors the columns selected by the customer-health list endpoint's
 * trailing-snapshots query — kept loose (`Date | string | null`) on
 * `computedAt` so callers don't have to normalise before invoking.
 */
export interface PreviousSnapshotInput {
  accountId: number;
  score: number | null;
  computedAt: Date | string | null;
  usageScore: number | null;
  paymentScore: number | null;
  supportScore: number | null;
  engagementScore: number | null;
  npsScore: number | null;
}

export interface PreviousSnapshotEntry {
  computedAt: string;
  compositeScore: number | null;
  usageScore: number | null;
  paymentScore: number | null;
  supportScore: number | null;
  engagementScore: number | null;
  npsScore: number | null;
}

/**
 * Pick the *second-most-recent* snapshot per account from a flat list of
 * snapshots already ordered newest→oldest by the caller. Powers the
 * "Payments dropped 22 pts since last week" delta callout on the CRM
 * Customer Health dashboard — the latest snapshot is rendered alongside
 * the row's main columns, and this entry is the comparison baseline.
 *
 * Behaviour:
 *   - Accounts with only one snapshot are skipped (nothing to compare to).
 *   - "Second" is chosen rather than "yesterday" so accounts on weekly /
 *     monthly recompute cadences still get a meaningful baseline instead
 *     of a perpetually-empty delta.
 *   - `computedAt` is normalised to an ISO string so the response is
 *     JSON-stable regardless of whether the driver returned a Date.
 *
 * @param snapshotsNewestFirst Bulk-fetched snapshots, already ordered by
 *   `computedAt DESC`. Must be sorted — this helper does not re-sort.
 */
export function buildPreviousSnapshotMap(
  snapshotsNewestFirst: readonly PreviousSnapshotInput[],
): Map<number, PreviousSnapshotEntry> {
  const orderedByAccount = new Map<number, PreviousSnapshotInput[]>();
  for (const snap of snapshotsNewestFirst) {
    const ordered = orderedByAccount.get(snap.accountId) ?? [];
    ordered.push(snap);
    orderedByAccount.set(snap.accountId, ordered);
  }
  const result = new Map<number, PreviousSnapshotEntry>();
  for (const [accId, ordered] of orderedByAccount) {
    if (ordered.length < 2) continue;
    const prev = ordered[1];
    result.set(accId, {
      computedAt:
        prev.computedAt instanceof Date
          ? prev.computedAt.toISOString()
          : (prev.computedAt as string | null) ?? "",
      compositeScore: prev.score ?? null,
      usageScore: prev.usageScore ?? null,
      paymentScore: prev.paymentScore ?? null,
      supportScore: prev.supportScore ?? null,
      engagementScore: prev.engagementScore ?? null,
      npsScore: prev.npsScore ?? null,
    });
  }
  return result;
}

export async function recomputeAll(orgId?: number): Promise<{
  ok: number;
  failed: number;
  total: number;
}> {
  const filters = [
    eq(crmAccountsTable.accountCategory, "customer"),
    isNull(crmAccountsTable.deletedAt),
    sql`${crmAccountsTable.hmisOrgId} is not null`,
  ];
  if (typeof orgId === "number") {
    filters.push(eq(crmAccountsTable.orgId, orgId));
  }
  const accounts = await db
    .select()
    .from(crmAccountsTable)
    .where(and(...filters));
  let ok = 0;
  let failed = 0;
  for (const acc of accounts) {
    try {
      // Explicit scheduler attribution — see RecomputeTrigger doc.
      await recomputeAccountHealthScore(acc, {
        source: "scheduled",
        triggeredBy: null,
      });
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
