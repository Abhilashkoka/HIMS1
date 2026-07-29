/**
 * Health Score Service (Spec Part 4 — health-scores)
 *
 * Recomputes the health score of a single account from the latest HMIS
 * usage / billing / engagement signals, persists it to
 * crm_account_health_scores, and stamps the rolling fields on
 * crm_accounts. Used by the nightly scheduler and by manual recompute UI.
 */
import { and, count, desc, eq, gt, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import {
  db,
  crmAccountsTable,
  crmAccountHealthScoresTable,
  crmContractsTable,
  crmHealthRecomputeRunsTable,
  crmHealthRecomputeRunAccountsTable,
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
import { getRenewalAlertState } from "./renewalAlertService";
import type { CrmActor } from "./types";

export interface AccountContractSummary {
  id: number;
  endDate: string | null;
  renewalStatus: string | null;
  contractValue: string | null;
}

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

/**
 * Cooldown window (in seconds) between manual health-score recomputes for
 * the same account, *regardless of which user clicked Refresh*. The
 * per-(user, account) `crmHealthRecomputeLimiter` already stops a single
 * rep from spamming the button, but doesn't catch two reps sharing the
 * account from each triggering an AI recompute seconds apart. This
 * cross-user cooldown closes that gap.
 *
 * Configurable via `CRM_HEALTH_MANUAL_REFRESH_COOLDOWN_SECONDS` so ops can
 * tighten or loosen the window without a code change. Defaults to 60 s,
 * matching the UX in HealthSlot.tsx.
 */
export function getManualRefreshCooldownSeconds(): number {
  const raw = process.env.CRM_HEALTH_MANUAL_REFRESH_COOLDOWN_SECONDS;
  if (!raw) return 60;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 60;
  return Math.floor(n);
}

/**
 * Result of {@link getSecondsSinceLastManualRefresh}. Includes the trigger
 * user id and timestamp so the route can build a useful 429 body
 * ("Priya refreshed this 12 s ago — wait 48 s") without re-querying.
 */
export interface LastManualRefreshInfo {
  /** Seconds since the most recent manual recompute, or null if none. */
  secondsSince: number | null;
  /** ISO timestamp of that recompute, or null. */
  computedAt: string | null;
  /** `auth_users.id` that triggered it, or null. */
  triggeredBy: number | null;
  /** Display name of the triggering user, org-scoped. Null if not found. */
  triggeredByName: string | null;
}

/**
 * "How long ago did *anyone* on this org last click Refresh on this
 * account?" — used to enforce the cross-user manual-refresh cooldown on
 * `POST /api/crm/accounts/:id/health/recompute`. Org-scoped so a row from
 * another tenant can never bleed in. Returns `secondsSince: null` when no
 * manual refresh has ever happened for this account.
 */
export async function getSecondsSinceLastManualRefresh(
  accountId: number,
  orgId: number,
): Promise<LastManualRefreshInfo> {
  const rows = await db
    .select({
      computedAt: crmAccountHealthScoresTable.computedAt,
      triggeredBy: crmAccountHealthScoresTable.triggeredBy,
    })
    .from(crmAccountHealthScoresTable)
    .where(
      and(
        eq(crmAccountHealthScoresTable.accountId, accountId),
        eq(crmAccountHealthScoresTable.orgId, orgId),
        eq(crmAccountHealthScoresTable.triggerSource, "manual"),
      ),
    )
    .orderBy(desc(crmAccountHealthScoresTable.computedAt))
    .limit(1);

  const row = rows[0];
  if (!row || !row.computedAt) {
    return {
      secondsSince: null,
      computedAt: null,
      triggeredBy: null,
      triggeredByName: null,
    };
  }

  const computedAtDate =
    row.computedAt instanceof Date ? row.computedAt : new Date(row.computedAt as string);
  const secondsSince = Math.max(
    0,
    Math.floor((Date.now() - computedAtDate.getTime()) / 1000),
  );

  let triggeredByName: string | null = null;
  if (row.triggeredBy !== null && row.triggeredBy !== undefined) {
    const userRows = await db
      .select({ fullName: authUsersTable.fullName })
      .from(authUsersTable)
      .where(
        and(
          eq(authUsersTable.id, row.triggeredBy),
          eq(authUsersTable.orgId, orgId),
        ),
      )
      .limit(1);
    triggeredByName = userRows[0]?.fullName ?? null;
  }

  return {
    secondsSince,
    computedAt: computedAtDate.toISOString(),
    triggeredBy: row.triggeredBy ?? null,
    triggeredByName,
  };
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
   * Owner-targeted renewal-slip alert state (Task #1441). `renewalAlertMuted`
   * is true when the owner has silenced the due_soon/overdue notification for
   * this account. `renewalAlertCanMute` is true when the caller is allowed to
   * toggle that mute (account owner or org admin) — the Account 360 card uses
   * it to show/hide the mute toggle so a non-owner never sees a button that
   * would 403.
   */
  renewalAlertMuted: boolean;
  renewalAlertCanMute: boolean;
  secondaryContracts: AccountContractSummary[];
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

  // Renewal-slip alert mute state (Task #1441). Only the account owner or an
  // org admin may toggle the mute — surface `renewalAlertCanMute` so the card
  // shows the toggle to exactly those callers (a non-owner would 403).
  const renewalAlertState = await getRenewalAlertState(actor.orgId, accountId);
  const isRenewalOrgAdmin =
    actor.role === "org_admin" || actor.role === "super_admin";
  const renewalAlertCanMute =
    isRenewalOrgAdmin || account.assignedTo === actor.userId;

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

  // Surface renewal info from the most *relevant* active contract on the
  // account so the customer-health card can show "renews in 28 days,
  // due_soon" without a second round-trip to the contract drawer.
  //
  // "Most relevant" = the contract with the **earliest upcoming endDate**,
  // ties broken by **highest contractValue**. Rationale: when an account
  // has more than one active contract (e.g. an add-on running alongside
  // the main subscription), customer success cares about whichever one
  // is about to lapse first — that's the conversation to have. If two
  // contracts share an endDate, the higher-value one is the headline
  // commercial commitment and wins the tiebreak. Contracts with a null
  // endDate (open-ended) sort last; contracts with a null contractValue
  // also sort last within a tie. An older "most recently created" pick
  // would surface an add-on while the main subscription is about to
  // renew, which is exactly the bug this orders around.
  const contractRows = await db
    .select({
      id: crmContractsTable.id,
      endDate: crmContractsTable.endDate,
      renewalStatus: crmContractsTable.renewalStatus,
      contractValue: crmContractsTable.contractValue,
    })
    .from(crmContractsTable)
    .where(
      and(
        eq(crmContractsTable.accountId, accountId),
        eq(crmContractsTable.orgId, actor.orgId),
        eq(crmContractsTable.contractStatus, "active"),
      ),
    )
    .orderBy(
      sql`${crmContractsTable.endDate} asc nulls last`,
      sql`${crmContractsTable.contractValue} desc nulls last`,
    )
    ;

  const contract = contractRows[0] ?? null;
  const secondaryContracts = contractRows.slice(1).map((c) => ({
    id: c.id,
    endDate: c.endDate ?? null,
    renewalStatus: c.renewalStatus ?? null,
    contractValue: c.contractValue ?? null,
  }));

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
    renewalAlertMuted: renewalAlertState.muted,
    renewalAlertCanMute,
    secondaryContracts,
    lastManualRefreshAt,
    lastManualRefreshByUserId,
    lastManualRefreshByName,
  };
}

/**
 * One row in the per-account "Recent recomputes" audit log surfaced under
 * the Account 360 health card. Mirrors a single `crm_account_health_scores`
 * row plus a resolved user name for manual triggers so the UI does not have
 * to round-trip to /users for every entry (Task #580).
 *
 * `triggerSource` is `null` only for legacy snapshots written before
 * Task #569 added the column - we keep the field optional so older rows
 * still render (the UI labels them "unknown source").
 */
export interface AccountHealthHistoryEntry {
  id: number;
  computedAt: string | null;
  triggerSource: "manual" | "scheduled" | null;
  triggeredBy: number | null;
  triggeredByName: string | null;
  compositeScore: number | null;
  scoreGrade: string | null;
  churnRisk: string | null;
}

/** Hard cap on rows returned by {@link getAccountHealthHistory}. */
export const ACCOUNT_HEALTH_HISTORY_MAX_LIMIT = 50;
/** Default page size for {@link getAccountHealthHistory}. */
export const ACCOUNT_HEALTH_HISTORY_DEFAULT_LIMIT = 10;

/**
 * Load the chronological "Recent recomputes" audit log for one account
 * (newest first), scoped to the caller org and branch visibility. Powers
 * the collapsible history panel under the Account 360 health card so
 * customer-success leads can spot click-storms, AI failures, or suspicious
 * activity without dropping to the DB (Task #580).
 *
 * Returns `null` when the account does not exist or is outside the actor scope -
 * same convention as {@link getAccountHealthSnapshot}, so the caller emits
 * `200` + `null` and the UI hides the panel silently rather than letting
 * the endpoint be used to probe account IDs across orgs.
 *
 * Returns `[]` when the account exists but has no snapshots yet.
 *
 * `limit` is clamped to {@link ACCOUNT_HEALTH_HISTORY_MAX_LIMIT}; invalid
 * values fall back to {@link ACCOUNT_HEALTH_HISTORY_DEFAULT_LIMIT}.
 */
export async function getAccountHealthHistory(
  actor: CrmActor,
  accountId: number,
  limit: number = ACCOUNT_HEALTH_HISTORY_DEFAULT_LIMIT,
): Promise<AccountHealthHistoryEntry[] | null> {
  // Reuse the same org+branch-scoped getter every other Account 360 widget
  // uses. A row from another org (or one the actor cannot see) returns
  // null here - the route layer turns it into 200 + null body.
  const account = await getAccount(actor, accountId);
  if (!account) return null;

  const safeLimit =
    Number.isFinite(limit) && limit > 0
      ? Math.min(Math.floor(limit), ACCOUNT_HEALTH_HISTORY_MAX_LIMIT)
      : ACCOUNT_HEALTH_HISTORY_DEFAULT_LIMIT;

  const rows = await db
    .select({
      id: crmAccountHealthScoresTable.id,
      computedAt: crmAccountHealthScoresTable.computedAt,
      triggerSource: crmAccountHealthScoresTable.triggerSource,
      triggeredBy: crmAccountHealthScoresTable.triggeredBy,
      compositeScore: crmAccountHealthScoresTable.compositeScore,
      scoreGrade: crmAccountHealthScoresTable.scoreGrade,
      churnRisk: crmAccountHealthScoresTable.churnRisk,
    })
    .from(crmAccountHealthScoresTable)
    .where(
      and(
        eq(crmAccountHealthScoresTable.accountId, accountId),
        eq(crmAccountHealthScoresTable.orgId, actor.orgId),
      ),
    )
    .orderBy(desc(crmAccountHealthScoresTable.computedAt))
    .limit(safeLimit);

  if (rows.length === 0) return [];

  // Batch-resolve the rep names for manual rows. Org-scope the user lookup
  // so cross-tenant ID collisions cannot leak a name from another tenant
  // into the audit log - same isolation rule as the snapshot endpoint.
  const userIds = Array.from(
    new Set(
      rows
        .map((r) => r.triggeredBy)
        .filter((v): v is number => typeof v === "number"),
    ),
  );
  const userNames = new Map<number, string | null>();
  if (userIds.length > 0) {
    const userRows = await db
      .select({
        id: authUsersTable.id,
        fullName: authUsersTable.fullName,
      })
      .from(authUsersTable)
      .where(
        and(
          inArray(authUsersTable.id, userIds),
          eq(authUsersTable.orgId, actor.orgId),
        ),
      );
    for (const u of userRows) {
      userNames.set(u.id, u.fullName ?? null);
    }
  }

  return rows.map((r) => {
    const ts =
      r.triggerSource === "manual" || r.triggerSource === "scheduled"
        ? r.triggerSource
        : null;
    return {
      id: r.id,
      computedAt:
        r.computedAt instanceof Date
          ? r.computedAt.toISOString()
          : (r.computedAt as string | null) ?? null,
      triggerSource: ts,
      triggeredBy: r.triggeredBy ?? null,
      triggeredByName:
        r.triggeredBy != null ? userNames.get(r.triggeredBy) ?? null : null,
      compositeScore: r.compositeScore ?? null,
      scoreGrade: r.scoreGrade ?? null,
      churnRisk: r.churnRisk ?? null,
    };
  });
}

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

/** Sub-score columns compared between snapshots. */
const SUB_SCORE_KEYS = [
  "usageScore",
  "paymentScore",
  "supportScore",
  "engagementScore",
  "npsScore",
] as const satisfies ReadonlyArray<
  Exclude<keyof PreviousSnapshotInput, "accountId" | "score" | "computedAt">
>;

interface SubScores {
  usageScore: number | null;
  paymentScore: number | null;
  supportScore: number | null;
  engagementScore: number | null;
  npsScore: number | null;
}

/**
 * Largest sub-score drop in points between `prev` and `curr`. Mirrors the
 * `biggestDropPts = GREATEST(0, prev - curr, …)` SQL used by the customer
 * health list endpoint, so unit tests can lock the contract without a DB.
 * Returns 0 when no sub-score dropped or when `prev` is null.
 */
export function biggestSubScoreDropPts(
  curr: SubScores,
  prev: SubScores | null,
): number {
  if (!prev) return 0;
  let max = 0;
  for (const key of SUB_SCORE_KEYS) {
    const c = curr[key];
    const p = prev[key];
    if (c === null || p === null) continue;
    const drop = p - c;
    if (drop > max) max = drop;
  }
  return max;
}

/**
 * Largest sub-score rise in points between `prev` and `curr`. Counterpart
 * to {@link biggestSubScoreDropPts}; mirrors `biggestRisePts` SQL.
 */
export function biggestSubScoreRisePts(
  curr: SubScores,
  prev: SubScores | null,
): number {
  if (!prev) return 0;
  let max = 0;
  for (const key of SUB_SCORE_KEYS) {
    const c = curr[key];
    const p = prev[key];
    if (c === null || p === null) continue;
    const rise = c - p;
    if (rise > max) max = rise;
  }
  return max;
}

/**
 * `minDrop` filter contract: an account passes when its biggest sub-score
 * drop is ≥ minDrop AND ≥ its biggest sub-score rise — i.e. the dominant
 * weekly movement is a drop of N+ points. Mirrors the WHERE clause built
 * by the customer-health list endpoint when `minDrop` is supplied.
 */
export function matchesMinDropFilter(
  curr: SubScores,
  prev: SubScores | null,
  minDrop: number,
): boolean {
  if (minDrop <= 0) return true;
  const drop = biggestSubScoreDropPts(curr, prev);
  if (drop < minDrop) return false;
  const rise = biggestSubScoreRisePts(curr, prev);
  return drop >= rise;
}

/**
 * Sub-score with the largest *absolute* delta between `curr` and `prev`.
 * Mirrors the front-end's `biggestDelta()` in CustomerHealth.tsx so the
 * "Biggest mover" cell on the dashboard and the corresponding column in
 * the CSV export name the same dimension and report the same signed
 * delta (negative when the dimension dropped, positive when it rose).
 *
 * Returns `null` when there is no previous snapshot to compare against,
 * when every dimension is null on either side, or when nothing actually
 * moved.
 */
export interface SubScoreMover {
  key: "usage" | "payment" | "support" | "engagement" | "nps";
  label: string;
  current: number;
  previous: number;
  /** Signed: negative for a drop, positive for a rise. */
  delta: number;
}

const SUB_SCORE_MOVER_DIMS: ReadonlyArray<{
  key: SubScoreMover["key"];
  label: string;
  field: keyof SubScores;
}> = [
  { key: "usage", label: "Usage", field: "usageScore" },
  { key: "payment", label: "Payments", field: "paymentScore" },
  { key: "support", label: "Support", field: "supportScore" },
  { key: "engagement", label: "Engagement", field: "engagementScore" },
  { key: "nps", label: "NPS", field: "npsScore" },
];

export function biggestSubScoreMover(
  curr: SubScores,
  prev: SubScores | null,
): SubScoreMover | null {
  if (!prev) return null;
  let best: SubScoreMover | null = null;
  for (const dim of SUB_SCORE_MOVER_DIMS) {
    const c = curr[dim.field];
    const p = prev[dim.field];
    if (c === null || c === undefined) continue;
    if (p === null || p === undefined) continue;
    const delta = c - p;
    if (delta === 0) continue;
    if (best === null || Math.abs(delta) > Math.abs(best.delta)) {
      best = {
        key: dim.key,
        label: dim.label,
        current: c,
        previous: p,
        delta,
      };
    }
  }
  return best;
}

/**
 * Options threaded into `recomputeAll` for the manual route. When the
 * route has already pre-claimed a row in `crm_health_recompute_runs` via
 * `claimManualBulkRecompute` (so it could enforce the per-org cooldown
 * atomically against the DB), it passes the pre-allocated `existingRunId`
 * + `startedAt` here so we UPDATE that row at the end instead of
 * inserting a fresh one. Without this we'd end up with two rows per
 * manual click — the placeholder one the route inserted to claim the
 * cooldown slot and the completion one this function would otherwise
 * insert — and the /crm/reports card would render "0/0 succeeded" until
 * the second row landed.
 */
export interface RecomputeAllOptions {
  existingRunId?: number;
  startedAt?: Date;
}

/**
 * Per-dimension trailing series shipped to the inline expand-row in the
 * Customer Health dashboard. Each list is ordered oldest → newest so
 * Recharts can plot left-to-right without further sorting on the client,
 * and points whose dimension was null in that snapshot are skipped so
 * the line never has to interpolate over gaps.
 */
export interface SubScoreHistoryEntry {
  usage: Array<{ value: number; computedAt: string }>;
  payment: Array<{ value: number; computedAt: string }>;
  support: Array<{ value: number; computedAt: string }>;
  engagement: Array<{ value: number; computedAt: string }>;
  nps: Array<{ value: number; computedAt: string }>;
}

/**
 * Build per-dimension sparkline series for each account from the same
 * flat snapshot list the previous-snapshot helper consumes. Keeps the
 * route handler free of nested grouping and lets the contract be unit
 * tested independently.
 *
 * The input must already be sorted newest → oldest by the caller (same
 * ORDER BY computed_at DESC the route uses for the previous-snapshot
 * pass). Each per-dimension series is capped at `limit` snapshots and
 * then reversed so the dashboard can plot left-to-right.
 *
 * Snapshots whose value for a given dimension is null are skipped for
 * *that dimension only* — a row with a null `npsScore` still contributes
 * to the usage/payment/support/engagement series. This avoids forcing
 * the chart to fabricate or interpolate values for empty cells.
 *
 * Accounts with zero usable points across all dimensions are omitted
 * entirely so the response stays compact.
 */
export function buildSubScoreHistoryMap(
  snapshotsNewestFirst: readonly PreviousSnapshotInput[],
  limit: number,
): Map<number, SubScoreHistoryEntry> {
  const dims: Array<{
    key: keyof SubScoreHistoryEntry;
    field: keyof Pick<
      PreviousSnapshotInput,
      | "usageScore"
      | "paymentScore"
      | "supportScore"
      | "engagementScore"
      | "npsScore"
    >;
  }> = [
    { key: "usage", field: "usageScore" },
    { key: "payment", field: "paymentScore" },
    { key: "support", field: "supportScore" },
    { key: "engagement", field: "engagementScore" },
    { key: "nps", field: "npsScore" },
  ];

  const result = new Map<number, SubScoreHistoryEntry>();
  for (const snap of snapshotsNewestFirst) {
    let entry = result.get(snap.accountId);
    if (!entry) {
      entry = { usage: [], payment: [], support: [], engagement: [], nps: [] };
      result.set(snap.accountId, entry);
    }
    const computedAt =
      snap.computedAt instanceof Date
        ? snap.computedAt.toISOString()
        : (snap.computedAt as string | null) ?? "";
    for (const dim of dims) {
      const value = snap[dim.field];
      if (value === null || value === undefined) continue;
      const list = entry[dim.key];
      if (list.length >= limit) continue;
      list.push({ value, computedAt });
    }
  }

  // Newest → oldest collection order is convenient for the cap, but the
  // chart wants oldest → newest so the most recent point is on the right.
  for (const entry of result.values()) {
    entry.usage.reverse();
    entry.payment.reverse();
    entry.support.reverse();
    entry.engagement.reverse();
    entry.nps.reverse();
  }
  return result;
}

/**
 * Per-org slice of a `recomputeAll` result. Surfaced so the nightly
 * scheduler can fan out one audit row per tenant — a single aggregate
 * row would never appear in any tenant's org-scoped audit feed (rows
 * with `orgId = null` are filtered out), leaving org admins blind to
 * scheduled activity on their own data.
 */
export interface RecomputeOrgBreakdown {
  orgId: number;
  ok: number;
  failed: number;
  total: number;
}

export interface RecomputeAllResult {
  ok: number;
  failed: number;
  total: number;
  /**
   * One entry per org that the run actually touched (always exactly one
   * entry when `recomputeAll` is called with a specific `orgId`; one per
   * customer-bearing tenant when called by the nightly scheduler with no
   * `orgId`). Empty when the multi-org branch finds no orgs with eligible
   * customer accounts.
   */
  perOrg: RecomputeOrgBreakdown[];
}

/**
 * Recompute health scores for every customer account that has an hmis_org_id.
 *
 * Called by the nightly scheduler (no `orgId` arg → every customer account
 * across every org) and by the admin-triggered bulk refresh in
 * `POST /api/crm/health/recompute-all` (with `orgId` set → scoped to the
 * caller's org so an admin can never trigger work in another tenant).
 *
 * When called for a specific org, persists a row in
 * `crm_health_recompute_runs` with the resulting tally so the
 * customer-success admin card on /crm/reports can show "Last bulk
 * recompute: <timestamp>, <ok>/<total> succeeded" and derive the
 * rate-limit lockout window. When called without an `orgId` (nightly
 * scheduler), splits the work per-org and writes one run row for each so
 * every tenant sees its own freshness datapoint — a single global row
 * would conflate every org's tally and be useless to admins.
 *
 * Returns a `{ok, failed, total, perOrg}` tally — `total` is the number of
 * accounts the run picked up before any AI calls; `ok + failed` may be
 * less than `total` only if `recomputeAccountHealthScore` itself throws
 * synchronously, but in practice every per-account error is caught here
 * so the two sides match. The `perOrg` array carries the same numbers
 * sliced per tenant so the nightly scheduler can write a per-org audit
 * row visible to that tenant's admins (Task #613).
 */
export async function recomputeAll(
  orgId?: number,
  trigger: RecomputeTrigger = { source: "scheduled", triggeredBy: null },
  options: RecomputeAllOptions = {},
): Promise<RecomputeAllResult> {
  // No-orgId path: walk distinct orgs that have any matching customer
  // accounts and recurse per-org. We persist one run row per org so the
  // admin card on /crm/reports has a meaningful "last run" datapoint
  // even when the tally came from the nightly scheduler rather than a
  // manual click.
  if (typeof orgId !== "number") {
    const orgRows = await db
      .selectDistinct({ orgId: crmAccountsTable.orgId })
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
    let total = 0;
    const perOrg: RecomputeOrgBreakdown[] = [];
    for (const r of orgRows) {
      // The fan-out is always the scheduler path — `existingRunId` only
      // ever makes sense for a single-org manual call, so we deliberately
      // do not propagate `options` to per-org recursion.
      const t = await recomputeAll(r.orgId, trigger);
      ok += t.ok;
      failed += t.failed;
      total += t.total;
      // Each per-org recursion always returns exactly one perOrg entry
      // (the typeof orgId === "number" branch below), but we splat the
      // array rather than relying on that invariant so a future change
      // to the per-org branch doesn't silently drop tenant breakdowns.
      perOrg.push(...t.perOrg);
    }
    return { ok, failed, total, perOrg };
  }

  const startedAt = options.startedAt ?? new Date();
  const accounts = await db
    .select()
    .from(crmAccountsTable)
    .where(
      and(
        eq(crmAccountsTable.accountCategory, "customer"),
        isNull(crmAccountsTable.deletedAt),
        sql`${crmAccountsTable.hmisOrgId} is not null`,
        eq(crmAccountsTable.orgId, orgId),
      ),
    );

  let ok = 0;
  let failed = 0;
  // Per-account outcomes recorded into `crm_health_recompute_run_accounts`
  // after the run row id is known (Task #650). Collecting them in memory
  // and bulk-inserting once at the end keeps the per-account loop free
  // of an extra round-trip and avoids a half-written outcomes table if
  // the process dies mid-loop.
  const perAccountOutcomes: Array<{
    accountId: number;
    status: "ok" | "failed";
    errorMessage: string | null;
  }> = [];
  for (const acc of accounts) {
    try {
      await recomputeAccountHealthScore(acc, trigger);
      ok++;
      perAccountOutcomes.push({
        accountId: acc.id,
        status: "ok",
        errorMessage: null,
      });
    } catch (err) {
      failed++;
      const message = err instanceof Error ? err.message : String(err);
      // eslint-disable-next-line no-console
      console.error(
        `[CRM HealthScore] recompute failed for account ${acc.id}:`,
        message,
      );
      perAccountOutcomes.push({
        accountId: acc.id,
        status: "failed",
        // Cap the excerpt — the drill-down panel only needs enough to
        // identify the failure mode, and an uncapped stack trace would
        // bloat the outcomes table and the JSON response indefinitely.
        errorMessage: message.length > 500 ? message.slice(0, 500) : message,
      });
    }
  }

  const completedAt = new Date();
  // Persist the tally so /crm/reports can render "Last bulk recompute:
  // <timestamp>, <ok>/<total> succeeded" without re-walking the
  // health-score table. Manual runs carry the admin's user id;
  // scheduled runs leave triggeredBy null. Failures here must not
  // mask the real result — log and continue.
  let runIdForOutcomes: number | null = null;
  try {
    if (typeof options.existingRunId === "number") {
      // Manual path: the route already inserted a placeholder row inside
      // the cooldown-claim transaction. Update it in place so the
      // /crm/reports card and downstream cooldown reads see one
      // authoritative row per click — keyed by id, so we never collide
      // with a row owned by a parallel scheduler tick.
      await db
        .update(crmHealthRecomputeRunsTable)
        .set({
          okCount: ok,
          failedCount: failed,
          totalCount: accounts.length,
          completedAt,
        })
        .where(eq(crmHealthRecomputeRunsTable.id, options.existingRunId));
      runIdForOutcomes = options.existingRunId;
    } else {
      const inserted = await db
        .insert(crmHealthRecomputeRunsTable)
        .values({
          orgId,
          triggerSource: trigger.source,
          triggeredBy:
            trigger.source === "manual" ? trigger.triggeredBy ?? null : null,
          okCount: ok,
          failedCount: failed,
          totalCount: accounts.length,
          startedAt,
          completedAt,
        })
        .returning({ id: crmHealthRecomputeRunsTable.id });
      runIdForOutcomes = inserted[0]?.id ?? null;
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      `[CRM HealthScore] failed to record recompute run for org ${orgId}:`,
      err instanceof Error ? err.message : String(err),
    );
  }

  // Task #650 — persist per-account outcomes so the /crm/reports
  // drill-down panel can list which accounts failed in a given run
  // without admins having to dig through application logs. Failures
  // here are swallowed because the run-row tally above is the
  // authoritative summary and we don't want a hiccup on a satellite
  // audit table to mask the recompute result reaching the admin.
  if (runIdForOutcomes !== null && perAccountOutcomes.length > 0) {
    try {
      await db.insert(crmHealthRecomputeRunAccountsTable).values(
        perAccountOutcomes.map((o) => ({
          runId: runIdForOutcomes!,
          accountId: o.accountId,
          status: o.status,
          errorMessage: o.errorMessage,
        })),
      );
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(
        `[CRM HealthScore] failed to record per-account outcomes for run ${runIdForOutcomes}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  return {
    ok,
    failed,
    total: accounts.length,
    perOrg: [{ orgId, ok, failed, total: accounts.length }],
  };
}

/**
 * Cooldown between consecutive *manual* bulk recomputes for the same org.
 * The 30-minute window is enforced by `claimManualBulkRecompute`, which
 * reads the latest manual row from `crm_health_recompute_runs` so the
 * lockout survives an api-server restart and stays consistent across any
 * number of api-server replicas (Task #619). This constant is also
 * surfaced to the /crm/reports admin card so the UI's countdown matches
 * the server-side gate down to the millisecond.
 */
export const BULK_RECOMPUTE_COOLDOWN_MS = 30 * 60 * 1000;

/**
 * 429 message body sent by the route when an admin clicks Recompute
 * while the org is still inside its 30-minute cooldown. Exported so the
 * route handler and any future caller can return the exact same shape
 * the UI already understands. Kept verbatim from the previous
 * `crmHealthRecomputeAllLimiter` message so existing client-side
 * matching does not regress.
 */
export const BULK_RECOMPUTE_BLOCKED_MESSAGE =
  "A bulk health-score recompute was already triggered for your organisation recently. Please wait before running it again.";

/**
 * Two-int key passed to Postgres `pg_advisory_xact_lock(int, int)` when
 * we serialize per-org claim attempts. The first int namespaces the
 * lock so it can never collide with an unrelated advisory lock used
 * elsewhere in the app; the second is the orgId. Holding the lock for
 * the brief read-then-insert window makes the cooldown check
 * race-proof even when two api-server instances each accept a click in
 * the same tick.
 */
const BULK_RECOMPUTE_LOCK_NAMESPACE = 0x6c1ca7e;

/**
 * Outcome of an attempt to claim the per-org cooldown slot. `ok: true`
 * means the row was inserted and the caller should run the recompute,
 * passing `runId` + `startedAt` back into `recomputeAll` so the same
 * row is finalised at the end. `ok: false` means the org is still in
 * cooldown — the caller should respond 429 and surface
 * `nextAvailableAt` (matches the value the /crm/reports card derives).
 */
export type ClaimManualBulkRecomputeResult =
  | { ok: true; runId: number; startedAt: Date }
  | { ok: false; nextAvailableAt: Date };

/**
 * Atomically check the per-org bulk-recompute cooldown and, if open,
 * insert a placeholder run row that immediately closes the slot for
 * the next 30 minutes.
 *
 * Why this is the source of truth (Task #619)
 * -------------------------------------------
 * The route used to gate bulk recomputes with an in-memory
 * `express-rate-limit` bucket (`crmHealthRecomputeAllLimiter`). That
 * bucket lived in the api-server process, so:
 *   - restarting the api-server reset every org's cooldown to zero,
 *     letting an admin re-trigger immediately after a deploy and
 *     double-billing the AI provider, and
 *   - running more than one api-server replica gave each replica its
 *     own bucket — the org's effective limit was N×1/30min instead of
 *     1/30min.
 * The `crm_health_recompute_runs` table is durable and shared, so we
 * derive the cooldown from the latest *manual* row there. The
 * /crm/reports admin card already reads from the same place to render
 * "Available again in N min", so the surfaced UI lockout and the
 * server-side gate now agree by construction.
 *
 * Concurrency
 * -----------
 * Two clicks landing at the same wall-clock instant on the same org
 * could both observe "no recent manual run" and both proceed. We
 * serialize the read-then-insert with a per-org Postgres advisory
 * transaction lock so only one of them ever wins the slot; the other
 * sees the freshly-inserted placeholder and bounces with `ok: false`.
 * The lock is released the moment the transaction commits (well
 * before the actual recompute starts) — we are NOT holding it across
 * the long-running AI calls.
 *
 * Returns the placeholder row id and `startedAt` on success so the
 * caller can pass them back into `recomputeAll(orgId, trigger,
 * { existingRunId, startedAt })` and have that row updated with the
 * final tally instead of inserting a duplicate.
 */
/**
 * Canonical "latest manual run" selector — used by BOTH
 * `claimManualBulkRecompute` (server-side enforcement) and
 * `getLastBulkRecompute` (the UI's `nextAvailableAt`). Always order by
 * `startedAt DESC` so that the row whose 30-min cooldown is in flight
 * is the same row in both code paths, even when runs overlap (e.g. a
 * long-running recompute crosses the cooldown boundary and a second
 * one starts before the first one finishes — `completedAt DESC` would
 * pick the *second* row that finished first, while `startedAt DESC`
 * picks the *latest started* row, matching what the user sees as "the
 * most recent click").
 *
 * `client` accepts either the top-level `db` or an in-flight
 * transaction so the claim path can read inside its advisory lock.
 */
export async function findLatestManualBulkRecomputeRow(
  client: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  orgId: number,
) {
  const rows = await client
    .select()
    .from(crmHealthRecomputeRunsTable)
    .where(
      and(
        eq(crmHealthRecomputeRunsTable.orgId, orgId),
        eq(crmHealthRecomputeRunsTable.triggerSource, "manual"),
      ),
    )
    .orderBy(desc(crmHealthRecomputeRunsTable.startedAt))
    .limit(1);
  return rows[0] ?? null;
}

export async function claimManualBulkRecompute(
  orgId: number,
  triggeredBy: number | null,
): Promise<ClaimManualBulkRecomputeResult> {
  return await db.transaction(async (tx) => {
    // Per-org advisory lock — namespace prevents collisions with any
    // other advisory-lock user in the app. Released automatically when
    // the transaction commits or rolls back.
    await tx.execute(
      sql`select pg_advisory_xact_lock(${BULK_RECOMPUTE_LOCK_NAMESPACE}, ${orgId})`,
    );

    const latest = await findLatestManualBulkRecomputeRow(tx, orgId);
    if (latest) {
      const startedAt =
        latest.startedAt instanceof Date
          ? latest.startedAt
          : new Date(latest.startedAt as unknown as string);
      const next = new Date(startedAt.getTime() + BULK_RECOMPUTE_COOLDOWN_MS);
      if (next.getTime() > Date.now()) {
        return { ok: false, nextAvailableAt: next };
      }
    }

    const startedAt = new Date();
    // Pre-insert with the current tally zeroed out and `completedAt`
    // pinned to `startedAt`. `recomputeAll` will UPDATE this row via
    // `existingRunId` once the work finishes. The placeholder row is
    // what closes the cooldown slot for follow-up clicks — without
    // it, two clicks 100ms apart would both pass the read and both
    // start a recompute.
    const inserted = await tx
      .insert(crmHealthRecomputeRunsTable)
      .values({
        orgId,
        triggerSource: "manual",
        triggeredBy,
        okCount: 0,
        failedCount: 0,
        totalCount: 0,
        startedAt,
        completedAt: startedAt,
      })
      .returning({ id: crmHealthRecomputeRunsTable.id });

    return { ok: true, runId: inserted[0].id, startedAt };
  });
}

/**
 * Snapshot of the most recent bulk recompute for an org, surfaced to the
 * customer-success admin card on /crm/reports. `lastRun` is null when
 * the org has never had a bulk recompute (e.g. customer-success module
 * was disabled before the nightly scheduler ever ticked); the UI shows
 * a "never run" placeholder in that case.
 *
 * `nextAvailableAt` is derived from the most recent *manual* run only —
 * scheduled runs do not consume the rate-limiter budget because the
 * scheduler bypasses the route and calls the service directly. We
 * anchor on `startedAt` (not `completedAt`) so the surfaced lockout
 * matches the route-level rate limiter, which starts its 30-min window
 * the moment the request is accepted. Anchoring on `completedAt` would
 * overstate the lockout by however long the recompute took to finish
 * (often a few minutes) and confuse admins who see "Available again
 * in 32 min" while the API is already willing to accept a click.
 */
export interface LastBulkRecomputeSummary {
  lastRun: {
    id: number;
    completedAt: string;
    startedAt: string;
    triggerSource: "manual" | "scheduled";
    triggeredBy: number | null;
    triggeredByName: string | null;
    ok: number;
    failed: number;
    total: number;
  } | null;
  nextAvailableAt: string | null;
  cooldownMs: number;
}

/**
 * Read the latest bulk recompute summary for an org. Two reads:
 *   1. The most recent run of any kind — drives the timestamp + tally.
 *   2. The most recent *manual* run — drives the lockout window.
 * They're often the same row; we fetch both so a recent scheduled run
 * doesn't fool the UI into disabling the manual button.
 *
 * The "latest manual" lookup goes through `findLatestManualBulkRecomputeRow`
 * so the UI's `nextAvailableAt` can never disagree with the row that
 * `claimManualBulkRecompute` enforces against, even when manual runs
 * overlap (long-running recompute + a follow-up after the cooldown
 * elapses).
 */
export async function getLastBulkRecompute(
  orgId: number,
): Promise<LastBulkRecomputeSummary> {
  const latestRows = await db
    .select()
    .from(crmHealthRecomputeRunsTable)
    .where(eq(crmHealthRecomputeRunsTable.orgId, orgId))
    .orderBy(desc(crmHealthRecomputeRunsTable.completedAt))
    .limit(1);

  const latestManual = await findLatestManualBulkRecomputeRow(db, orgId);
  const latest = latestRows[0] ?? null;

  let triggeredByName: string | null = null;
  if (latest && latest.triggeredBy != null) {
    // Org-scope the user lookup so a future cross-tenant ID collision
    // can never leak a name from another org into this card.
    const userRows = await db
      .select({
        id: authUsersTable.id,
        fullName: authUsersTable.fullName,
      })
      .from(authUsersTable)
      .where(
        and(
          eq(authUsersTable.id, latest.triggeredBy),
          eq(authUsersTable.orgId, orgId),
        ),
      )
      .limit(1);
    triggeredByName = userRows[0]?.fullName ?? null;
  }

  let nextAvailableAt: string | null = null;
  if (latestManual) {
    // Anchor on startedAt to match the route-level rate limiter, which
    // marks the bucket as spent the instant it accepts the request (not
    // when the recompute finishes). See the doc comment on
    // LastBulkRecomputeSummary for the full rationale.
    const startedAt =
      latestManual.startedAt instanceof Date
        ? latestManual.startedAt
        : new Date(latestManual.startedAt as unknown as string);
    const next = new Date(startedAt.getTime() + BULK_RECOMPUTE_COOLDOWN_MS);
    if (next.getTime() > Date.now()) {
      nextAvailableAt = next.toISOString();
    }
  }

  return {
    lastRun: latest
      ? {
          id: latest.id,
          completedAt:
            latest.completedAt instanceof Date
              ? latest.completedAt.toISOString()
              : new Date(latest.completedAt as unknown as string).toISOString(),
          startedAt:
            latest.startedAt instanceof Date
              ? latest.startedAt.toISOString()
              : new Date(latest.startedAt as unknown as string).toISOString(),
          triggerSource:
            latest.triggerSource === "manual" ? "manual" : "scheduled",
          triggeredBy: latest.triggeredBy ?? null,
          triggeredByName,
          ok: latest.okCount,
          failed: latest.failedCount,
          total: latest.totalCount,
        }
      : null,
    nextAvailableAt,
    cooldownMs: BULK_RECOMPUTE_COOLDOWN_MS,
  };
}

/**
 * One row in the "Recent recomputes" history list rendered under the
 * customer-success admin card on /crm/reports (Task #617). Same shape
 * as `LastBulkRecomputeSummary.lastRun` so the UI can reuse the
 * timestamp / source / tally rendering it already has for the headline
 * line — the history is just N of these in reverse chronological order.
 */
export interface BulkRecomputeRunEntry {
  id: number;
  completedAt: string;
  startedAt: string;
  triggerSource: "manual" | "scheduled";
  triggeredBy: number | null;
  triggeredByName: string | null;
  ok: number;
  failed: number;
  total: number;
}

/**
 * Hard ceiling on how many recent runs a single request can ask for.
 * Customer success only ever needs the last few weeks of nightly runs
 * plus any ad-hoc manual clicks, so 50 is more than enough headroom for
 * the UI's default of 10. Capping it server-side keeps a curious caller
 * from asking for thousands of rows just to render a 10-row list.
 */
const MAX_RECENT_BULK_RECOMPUTE_LIMIT = 50;

/**
 * Read the most recent bulk recompute runs for an org, newest first.
 * Powers the "Recent recomputes" section of the customer-success admin
 * card on /crm/reports — admins use it to spot patterns like "the
 * nightly job has been failing for three nights" or "we hit a spike
 * of failures last Tuesday afternoon" that the single "last run" line
 * can't surface (Task #617).
 *
 * Triggered-by names are resolved in a single batched lookup org-scoped
 * to the caller's org so a future cross-tenant ID collision can't leak
 * a name from another org into the list.
 *
 * The `limit` is clamped to `[1, MAX_RECENT_BULK_RECOMPUTE_LIMIT]` —
 * callers asking for more silently get the cap, not an error, because
 * the UI never needs the difference and bouncing a 51 would just be
 * noise in the inspector.
 */
export async function getRecentBulkRecomputes(
  orgId: number,
  limit: number,
  options: {
    /** Inclusive lower bound on `completedAt`. */
    from?: Date | null;
    /** Inclusive upper bound on `completedAt`. */
    to?: Date | null;
    /** When true, restrict to runs whose `failedCount > 0`. */
    failedOnly?: boolean;
    /** Offset for paging through filtered results. */
    offset?: number;
    /**
     * Task #671 — when true, restrict to rows whose `triggerSource =
     * 'scheduled'`. Powers the "Recent scheduled runs" sub-section on
     * /crm/reports so admins can see at a glance whether the nightly
     * job has been ticking, without manual runs muddying the list.
     */
    scheduledOnly?: boolean;
  } = {},
): Promise<{ rows: BulkRecomputeRunEntry[]; total: number }> {
  const safeLimit = Math.max(
    1,
    Math.min(
      MAX_RECENT_BULK_RECOMPUTE_LIMIT,
      Number.isFinite(limit) ? Math.floor(limit) : 10,
    ),
  );
  const safeOffset = Math.max(
    0,
    Number.isFinite(options.offset) ? Math.floor(options.offset as number) : 0,
  );

  // Compose the same WHERE for the page query and the total-count query so
  // the table footer ("Showing 11–20 of 47") stays consistent with the
  // rows we just returned. Each filter is opt-in — when none are set the
  // call collapses to "newest 10 for this org", matching the pre-Task-#649
  // behaviour the existing "Recent recomputes" list depends on.
  const filters = [eq(crmHealthRecomputeRunsTable.orgId, orgId)];
  if (options.from instanceof Date && !Number.isNaN(options.from.getTime())) {
    filters.push(gte(crmHealthRecomputeRunsTable.completedAt, options.from));
  }
  if (options.to instanceof Date && !Number.isNaN(options.to.getTime())) {
    filters.push(lte(crmHealthRecomputeRunsTable.completedAt, options.to));
  }
  if (options.failedOnly) {
    filters.push(gt(crmHealthRecomputeRunsTable.failedCount, 0));
  }
  if (options.scheduledOnly) {
    filters.push(eq(crmHealthRecomputeRunsTable.triggerSource, "scheduled"));
  }
  const whereClause = filters.length === 1 ? filters[0] : and(...filters);

  const rows = await db
    .select()
    .from(crmHealthRecomputeRunsTable)
    .where(whereClause)
    .orderBy(desc(crmHealthRecomputeRunsTable.completedAt))
    .limit(safeLimit)
    .offset(safeOffset);

  // Always report the unpaged total so the UI footer can size its pager.
  // Cheap: filtered by (orgId, completedAt) which the runs table already
  // indexes for the newest-first read path above.
  const [{ value: total } = { value: 0 }] = await db
    .select({ value: count() })
    .from(crmHealthRecomputeRunsTable)
    .where(whereClause);

  if (rows.length === 0) return { rows: [], total: Number(total) };

  // Batch-resolve triggered-by names so a 10-row list doesn't fan out
  // into 10 sequential user lookups. Only manual rows can have a
  // triggeredBy, and we org-scope the lookup so an ID that somehow
  // belongs to another tenant cannot leak its name into the list.
  const triggeredByIds = Array.from(
    new Set(
      rows
        .map((r) => r.triggeredBy)
        .filter((id): id is number => typeof id === "number"),
    ),
  );
  const nameById = new Map<number, string>();
  if (triggeredByIds.length > 0) {
    const userRows = await db
      .select({ id: authUsersTable.id, fullName: authUsersTable.fullName })
      .from(authUsersTable)
      .where(
        and(
          eq(authUsersTable.orgId, orgId),
          inArray(authUsersTable.id, triggeredByIds),
        ),
      );
    for (const u of userRows) {
      if (u.fullName) nameById.set(u.id, u.fullName);
    }
  }

  return {
    rows: rows.map((row) => ({
      id: row.id,
      completedAt:
        row.completedAt instanceof Date
          ? row.completedAt.toISOString()
          : new Date(row.completedAt as unknown as string).toISOString(),
      startedAt:
        row.startedAt instanceof Date
          ? row.startedAt.toISOString()
          : new Date(row.startedAt as unknown as string).toISOString(),
      triggerSource: row.triggerSource === "manual" ? "manual" : "scheduled",
      triggeredBy: row.triggeredBy ?? null,
      triggeredByName:
        row.triggeredBy != null ? nameById.get(row.triggeredBy) ?? null : null,
      ok: row.okCount,
      failed: row.failedCount,
      total: row.totalCount,
    })),
    total: Number(total),
  };
}

/**
 * Task #650 — One per-account row returned by
 * `GET /api/crm/health/recompute-all/runs/:runId/accounts`. Surfaces in
 * the drill-down panel under the /crm/reports "Recent recomputes" list
 * so admins can see *which* accounts failed in a given run without
 * digging through application logs. Account name/number are joined
 * server-side so the UI doesn't have to fan out N account lookups.
 */
export interface BulkRecomputeRunAccountOutcome {
  accountId: number;
  accountName: string | null;
  accountNumber: string | null;
  status: "ok" | "failed";
  errorMessage: string | null;
  recordedAt: string;
}

/**
 * Read per-account outcomes for one bulk recompute run, optionally
 * filtered to failures only. Always re-checks the run's `orgId` against
 * the caller-supplied `orgId` so an admin from one tenant cannot peek
 * at outcomes from another tenant's run by guessing the run id —
 * mirrors the org-scoping that the parent run list already enforces.
 *
 * Returns `null` when the run id does not belong to the caller's org
 * (or doesn't exist) so the route can respond with 404 without
 * distinguishing "missing" from "not yours" — same posture as the
 * other CRM drill-down endpoints.
 *
 * `failedOnly` is honoured server-side because the drill-down panel
 * only ever cares about failures, and fetching only the failed rows
 * keeps the payload tiny for runs with thousands of OK accounts.
 */
export async function getRecomputeRunAccountOutcomes(
  orgId: number,
  runId: number,
  options: { failedOnly?: boolean } = {},
): Promise<BulkRecomputeRunAccountOutcome[] | null> {
  // First confirm the run belongs to the caller's org. Cheap (PK
  // lookup + equality on org_id) and cleanly separates the 404 path
  // from the "run exists but is empty" path the join below produces.
  const runRows = await db
    .select({ id: crmHealthRecomputeRunsTable.id })
    .from(crmHealthRecomputeRunsTable)
    .where(
      and(
        eq(crmHealthRecomputeRunsTable.id, runId),
        eq(crmHealthRecomputeRunsTable.orgId, orgId),
      ),
    )
    .limit(1);
  if (runRows.length === 0) return null;

  const whereExpr = options.failedOnly
    ? and(
        eq(crmHealthRecomputeRunAccountsTable.runId, runId),
        eq(crmHealthRecomputeRunAccountsTable.status, "failed"),
      )
    : eq(crmHealthRecomputeRunAccountsTable.runId, runId);

  const rows = await db
    .select({
      accountId: crmHealthRecomputeRunAccountsTable.accountId,
      status: crmHealthRecomputeRunAccountsTable.status,
      errorMessage: crmHealthRecomputeRunAccountsTable.errorMessage,
      createdAt: crmHealthRecomputeRunAccountsTable.createdAt,
      accountName: crmAccountsTable.accountName,
      accountNumber: crmAccountsTable.accountCode,
    })
    .from(crmHealthRecomputeRunAccountsTable)
    .leftJoin(
      crmAccountsTable,
      eq(crmAccountsTable.id, crmHealthRecomputeRunAccountsTable.accountId),
    )
    .where(whereExpr)
    // Failed first, then by account id for a stable order — admins
    // scanning a multi-screen list want failures grouped together.
    .orderBy(
      desc(crmHealthRecomputeRunAccountsTable.status),
      crmHealthRecomputeRunAccountsTable.accountId,
    );

  return rows.map((row) => ({
    accountId: row.accountId,
    accountName: row.accountName ?? null,
    accountNumber: row.accountNumber ?? null,
    status: row.status === "failed" ? "failed" : "ok",
    errorMessage: row.errorMessage ?? null,
    recordedAt:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : new Date(row.createdAt as unknown as string).toISOString(),
  }));
}

/**
 * Default retention window for `crm_health_recompute_runs` rows. After
 * this many days, the daily cleanup job deletes the row regardless of
 * outcome. The /crm/reports recent-runs list caps at
 * MAX_RECENT_BULK_RECOMPUTE_LIMIT (50) and is keyed off the most recent
 * `completedAt`s anyway, so historical rows past the retention window
 * add no signal to admins — only bytes. Override per environment with
 * `CRM_HEALTH_RECOMPUTE_RUNS_RETENTION_DAYS`.
 */
export const HEALTH_RECOMPUTE_RUNS_RETENTION_DAYS = 90;

/**
 * Safety threshold for reconciling stale "in-progress" placeholder rows
 * inserted by `claimManualBulkRecompute`. The placeholder closes the
 * 30-minute cooldown slot atomically, then `recomputeAll` updates it
 * with the final tally + a real `completedAt` once the work finishes.
 * If the recompute crashes / is killed mid-run, the placeholder stays
 * with `completedAt = startedAt` and zeroed counts, which the
 * /crm/reports admin card and audit feed both render forever as an
 * empty "0/0 succeeded" run.
 *
 * After this many hours past `startedAt`, the cleanup job stamps
 * `completedAt = now()` so the row visibly stops being the latest
 * "in-progress" one. The original 30-minute cooldown has already
 * expired by the time we reconcile, so this never affects throttling
 * — it's purely a UI / audit-feed hygiene concern. Override per
 * environment with `CRM_HEALTH_RECOMPUTE_STALE_PLACEHOLDER_HOURS`.
 */
export const HEALTH_RECOMPUTE_STALE_PLACEHOLDER_HOURS = 1;

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

export function getHealthRecomputeRunsRetentionDays(): number {
  return readPositiveIntEnv(
    "CRM_HEALTH_RECOMPUTE_RUNS_RETENTION_DAYS",
    HEALTH_RECOMPUTE_RUNS_RETENTION_DAYS,
  );
}

export function getHealthRecomputeStalePlaceholderHours(): number {
  return readPositiveIntEnv(
    "CRM_HEALTH_RECOMPUTE_STALE_PLACEHOLDER_HOURS",
    HEALTH_RECOMPUTE_STALE_PLACEHOLDER_HOURS,
  );
}

export interface CleanupHealthRecomputeRunsOptions {
  retentionDays?: number;
  stalePlaceholderHours?: number;
  /** Injected for deterministic tests. Defaults to `new Date()`. */
  now?: Date;
}

export interface CleanupHealthRecomputeRunsResult {
  reconciledStale: number;
  prunedOld: number;
  retentionDays: number;
  stalePlaceholderHours: number;
}

/**
 * Trim and reconcile `crm_health_recompute_runs`. Called by the daily
 * scheduler tick — see `crmSchedulers.runHealthRecomputeRunsCleanup`.
 *
 * Two passes, in order:
 *
 *   1. Retention prune —
 *      DELETE rows older than `retentionDays`. The cutoff is applied
 *      to `startedAt` (not `completedAt`) so that ancient placeholders
 *      whose `completedAt = startedAt` are also caught: anything that
 *      began before the retention window is removed outright, whether
 *      it ever finished or not. A "long" run that started before the
 *      cutoff but only finished afterwards is in practice impossible —
 *      `recomputeAll` walks accounts in a single tight loop measured
 *      in seconds — so this is the safe anchor.
 *
 *   2. Stale-placeholder reconcile —
 *      `claimManualBulkRecompute` inserts a row with
 *      `completedAt = startedAt` and zeroed counts to claim the
 *      30-minute cooldown atomically; `recomputeAll` then updates that
 *      row when the work finishes (so a healthy run always ends with
 *      `completedAt > startedAt`). If the recompute crashed/was killed
 *      mid-run, the placeholder lingers as a perpetual "in-progress"
 *      row that the /crm/reports card and audit feed both render as
 *      "0/0 succeeded". For placeholders that survived the prune
 *      (i.e. inside the retention window) but are older than
 *      `stalePlaceholderHours`, we mark them unambiguously failed:
 *      `completedAt = now()`, `failedCount = 1`, `totalCount = 1`.
 *      The card now renders "0/1 succeeded" instead of the misleading
 *      "0/0 succeeded". The original 30-min cooldown has long since
 *      expired by then, so this never affects throttling — it is
 *      purely UI / audit hygiene.
 *
 * Prune runs *before* reconcile so an ancient placeholder is deleted
 * outright rather than refreshed back into the active window.
 *
 * The cleanup intentionally operates across all orgs in a single
 * statement per pass — the rows already carry an `orgId` so a global
 * DELETE is per-org by construction, and a per-org loop would be
 * wasteful for what is otherwise two trivial range writes. The
 * scheduler caller writes a single audit-log row summarising the
 * totals via `recordHealthRecomputeRunsCleanupAudit`.
 */
export async function cleanupHealthRecomputeRuns(
  opts: CleanupHealthRecomputeRunsOptions = {},
): Promise<CleanupHealthRecomputeRunsResult> {
  const retentionDays =
    opts.retentionDays ?? getHealthRecomputeRunsRetentionDays();
  const stalePlaceholderHours =
    opts.stalePlaceholderHours ?? getHealthRecomputeStalePlaceholderHours();
  const now = opts.now ?? new Date();

  // Step 1 — prune rows past the retention window. Anchored on
  // `startedAt` so an ancient placeholder (completedAt = startedAt =
  // long ago) is deleted, not just any row whose work happens to have
  // finished long ago.
  const retentionCutoff = new Date(
    now.getTime() - retentionDays * 24 * 60 * 60 * 1000,
  );
  const pruned = await db
    .delete(crmHealthRecomputeRunsTable)
    .where(lt(crmHealthRecomputeRunsTable.startedAt, retentionCutoff))
    .returning({ id: crmHealthRecomputeRunsTable.id });

  // Step 2 — reconcile stale placeholders that survived the prune.
  // Identified by `completedAt = startedAt` (set in
  // `claimManualBulkRecompute`) AND `startedAt` older than the safety
  // threshold. Real runs always have `completedAt` strictly after
  // `startedAt` (timestamp(6) precision is enough to separate even a
  // sub-millisecond no-op recompute), so the equality check uniquely
  // targets placeholder rows. We bump `failedCount`/`totalCount` to 1
  // so the row is rendered "0/1 succeeded" — unambiguously failed —
  // instead of the misleading "0/0 succeeded" the placeholder shape
  // produces.
  const staleCutoff = new Date(
    now.getTime() - stalePlaceholderHours * 60 * 60 * 1000,
  );
  const reconciled = await db
    .update(crmHealthRecomputeRunsTable)
    .set({ completedAt: now, failedCount: 1, totalCount: 1 })
    .where(
      and(
        eq(
          crmHealthRecomputeRunsTable.completedAt,
          crmHealthRecomputeRunsTable.startedAt,
        ),
        lt(crmHealthRecomputeRunsTable.startedAt, staleCutoff),
      ),
    )
    .returning({ id: crmHealthRecomputeRunsTable.id });

  return {
    reconciledStale: reconciled.length,
    prunedOld: pruned.length,
    retentionDays,
    stalePlaceholderHours,
  };
}
