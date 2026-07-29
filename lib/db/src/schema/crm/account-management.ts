import {
  pgTable,
  serial,
  varchar,
  text,
  boolean,
  timestamp,
  integer,
  numeric,
  jsonb,
  date,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";
import { crmAccountsTable } from "./accounts";
import { crmDealsTable } from "./pipelines";
import { crmProposalsTable } from "./proposals";

export const crmContractsTable = pgTable(
  "crm_contracts",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),
    contractNumber: varchar("contract_number", { length: 50 }),

    accountId: integer("account_id").notNull().references(() => crmAccountsTable.id),
    dealId: integer("deal_id").references(() => crmDealsTable.id),
    proposalId: integer("proposal_id").references(() => crmProposalsTable.id),

    contractName: varchar("contract_name", { length: 300 }),
    contractType: varchar("contract_type", { length: 50 }),
    contractStatus: varchar("contract_status", { length: 30 }).default("active"),

    contractValue: numeric("contract_value", { precision: 15, scale: 2 }),
    monthlyValue: numeric("monthly_value", { precision: 15, scale: 2 }),
    paymentTerms: varchar("payment_terms", { length: 100 }),

    startDate: date("start_date"),
    endDate: date("end_date"),
    renewalReminderDays: integer("renewal_reminder_days").default(60),
    renewalStatus: varchar("renewal_status", { length: 30 }),
    autoRenew: boolean("auto_renew").default(false),

    contractPdfUrl: varchar("contract_pdf_url", { length: 500 }),
    signedCopyUrl: varchar("signed_copy_url", { length: 500 }),

    modulesCovered: jsonb("modules_covered"),

    createdBy: integer("created_by").references(() => authUsersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    accountIdx: index("idx_crm_contracts_account").on(t.accountId),
    endDateIdx: index("idx_crm_contracts_end_date").on(t.endDate),
    orgContractNumberIdx: uniqueIndex(
      "crm_contracts_org_contract_number_uniq",
    ).on(t.orgId, t.contractNumber),
  }),
);

/**
 * Owner-targeted renewal-slip alert tracking + per-account mute
 * (Task #1441). One row per account.
 *
 * Dedup: `lastNotifiedStage` records the most severe renewal stage the
 * account owner has already been notified about, so the daily scan fires
 * once when the account crosses into `due_soon` and again when it escalates
 * to `overdue` — never repeatedly on every tick. When the underlying
 * contract is renewed/extended (stage falls back to null), the scan resets
 * `lastNotifiedStage` so a future slip re-alerts.
 *
 * Mute: `mutedStage` lets the owner silence the notification once they've
 * acted. It is severity-gated — muting at `overdue` (the UI default)
 * suppresses everything; muting at `due_soon` still lets the more urgent
 * `overdue` escalation through.
 */
export const crmAccountRenewalAlertsTable = pgTable(
  "crm_account_renewal_alerts",
  {
    accountId: integer("account_id")
      .primaryKey()
      .references(() => crmAccountsTable.id),
    orgId: integer("org_id")
      .notNull()
      .references(() => authOrganizationsTable.id),
    lastNotifiedStage: varchar("last_notified_stage", { length: 20 }),
    lastNotifiedAt: timestamp("last_notified_at", { withTimezone: true }),
    mutedStage: varchar("muted_stage", { length: 20 }),
    mutedByUserId: integer("muted_by_user_id").references(
      () => authUsersTable.id,
    ),
    mutedAt: timestamp("muted_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    orgIdx: index("idx_crm_account_renewal_alerts_org").on(t.orgId),
  }),
);

export const crmAccountHealthScoresTable = pgTable(
  "crm_account_health_scores",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
    accountId: integer("account_id").notNull().references(() => crmAccountsTable.id),
    hmisOrgId: integer("hmis_org_id").references(() => authOrganizationsTable.id),

    usageScore: integer("usage_score"),
    paymentScore: integer("payment_score"),
    supportScore: integer("support_score"),
    engagementScore: integer("engagement_score"),
    npsScore: integer("nps_score"),

    compositeScore: integer("composite_score"),
    scoreGrade: varchar("score_grade", { length: 5 }),
    churnRisk: varchar("churn_risk", { length: 20 }),
    upsellOpportunity: boolean("upsell_opportunity").default(false),
    upsellModules: jsonb("upsell_modules"),

    aiSummary: text("ai_summary"),
    trend: varchar("trend", { length: 20 }),
    computedAt: timestamp("computed_at", { withTimezone: true }).defaultNow(),

    // Task #569 — provenance for the recompute that produced this row.
    //   triggerSource = "scheduled" → nightly bulk job (recomputeAll).
    //   triggerSource = "manual"    → on-demand click from the Account 360
    //                                  health card; triggeredBy is the rep.
    // The pair lets reps see "Refreshed 2 min ago by Priya" so they don't
    // double-click after a colleague just refreshed.
    triggerSource: varchar("trigger_source", { length: 20 })
      .notNull()
      .default("scheduled"),
    triggeredBy: integer("triggered_by").references(() => authUsersTable.id),
  },
  (t) => ({
    // Powers the "latest manual refresh" lookup the health card surfaces.
    accountTriggerComputedIdx: index(
      "idx_crm_account_health_scores_account_trigger",
    ).on(t.accountId, t.triggerSource, t.computedAt),
  }),
);

/**
 * Task #586 — Per-org log of every bulk health-score recompute.
 *
 * The service-level `recomputeAll` (manual button + nightly scheduler)
 * walks every customer account in an org and writes one row to this
 * table when it finishes. The row carries:
 *   - `triggerSource`      — "manual" (admin clicked Recompute on
 *                             /crm/reports) or "scheduled" (nightly job).
 *   - `triggeredBy`        — auth_users.id of the admin who clicked,
 *                             or NULL for scheduler runs.
 *   - `okCount`/`failedCount`/`totalCount` — tally returned by the run.
 *   - `startedAt`/`completedAt` — wall-clock window of the run.
 *
 * The Customer-Success admin card on /crm/reports reads the most recent
 * row to render "Last bulk recompute: <timestamp>, <ok>/<total> succeeded"
 * and to derive the rate-limit lockout window so admins don't keep
 * pressing the button into a 429.
 */
export const crmHealthRecomputeRunsTable = pgTable(
  "crm_health_recompute_runs",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id")
      .notNull()
      .references(() => authOrganizationsTable.id),
    triggerSource: varchar("trigger_source", { length: 20 }).notNull(),
    triggeredBy: integer("triggered_by").references(() => authUsersTable.id),
    okCount: integer("ok_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    totalCount: integer("total_count").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    // "Latest run for this org" is the dominant access pattern (one read
    // every time the admin opens /crm/reports).  Covers both "any source"
    // and "filter by source" because we want to derive the rate-limit
    // lockout from the latest manual run specifically.
    orgCompletedIdx: index("idx_crm_health_recompute_runs_org_completed").on(
      t.orgId,
      t.completedAt,
    ),
    orgTriggerCompletedIdx: index(
      "idx_crm_health_recompute_runs_org_trigger_completed",
    ).on(t.orgId, t.triggerSource, t.completedAt),
  }),
);

/**
 * Task #650 — Per-account outcome of one row in
 * `crm_health_recompute_runs`. The "Recent recomputes" history list on
 * /crm/reports surfaces `ok/total · N failed` per run, but until this
 * table existed admins still had to dig through application logs to
 * find out *which* accounts failed in a given run. Recording one row
 * per (run, account) lets the UI drill down into a run and list the
 * failed accounts with the truncated error excerpt, so a "three nights
 * in a row" failure pattern can be triaged in-product.
 *
 * Schema notes:
 *   - `runId` cascades on delete so the daily cleanup job that prunes
 *     aged `crm_health_recompute_runs` rows (Task #655) doesn't leave
 *     orphan outcome rows behind.
 *   - `status` is "ok" | "failed" mirroring the per-run tally; we keep
 *     both outcomes (not just failures) so a future "see which accounts
 *     this run actually touched" view doesn't need a schema change.
 *   - `errorMessage` is capped at 500 chars by the writer so a runaway
 *     stack trace can't bloat the table; a NULL means the row succeeded.
 *   - `(runId, accountId)` is unique — `recomputeAll` only attempts each
 *     account once per run, and we want a second insert from a buggy
 *     caller to fail loudly rather than silently double-count.
 */
export const crmHealthRecomputeRunAccountsTable = pgTable(
  "crm_health_recompute_run_accounts",
  {
    id: serial("id").primaryKey(),
    runId: integer("run_id")
      .notNull()
      .references(() => crmHealthRecomputeRunsTable.id, {
        onDelete: "cascade",
      }),
    accountId: integer("account_id")
      .notNull()
      .references(() => crmAccountsTable.id),
    status: varchar("status", { length: 10 }).notNull(),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    // Dominant access pattern: "show me the per-account outcomes for
    // this run" (admin clicks a row in /crm/reports). The drill-down
    // panel filters to status='failed', so leading with runId keeps
    // both the unfiltered and filtered reads on the same index.
    runStatusIdx: index("idx_crm_health_recompute_run_accounts_run_status").on(
      t.runId,
      t.status,
    ),
    runAccountUniq: uniqueIndex(
      "crm_health_recompute_run_accounts_run_account_uniq",
    ).on(t.runId, t.accountId),
  }),
);

/**
 * Task #640 — Per-org overrides for the nightly health-score alert
 * thresholds. The sweep in `healthRecomputeAlerts.ts` resolves each
 * threshold with the precedence: per-org override (this table) → env
 * var → built-in default. Storing the overrides per-org (rather than
 * globally) lets a chatty tenant lift their failure-ratio ceiling
 * without making every other org noisy too.
 *
 * `failureRatioPct` is stored as an integer percent (0–100) instead of
 * a float, so the UI input ("alert above %") round-trips losslessly
 * and admins reading the row never see `0.249999998` in the JSON.
 */
export const crmHealthAlertSettingsTable = pgTable(
  "crm_health_alert_settings",
  {
    orgId: integer("org_id")
      .primaryKey()
      .references(() => authOrganizationsTable.id),
    /** NULL → fall through to env/default. */
    staleHours: integer("stale_hours"),
    /** Integer percent 1..100; NULL → fall through to env/default. */
    failureRatioPct: integer("failure_ratio_pct"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: integer("updated_by").references(() => authUsersTable.id),
  },
);
