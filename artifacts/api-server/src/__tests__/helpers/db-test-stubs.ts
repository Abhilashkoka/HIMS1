/**
 * Shared test stubs for mocking `@workspace/db` in CRM route/service tests.
 *
 * `routes/crm.ts` (and the services it pulls in) imports a long list of
 * tables at module load and references many of their columns at top level
 * (e.g. ACCOUNT_FIELD_MAP). When a unit test stubs `@workspace/db`, it has
 * to hand back something for *every* table the module touches — otherwise
 * the import crashes before the test can even run. Hand-maintaining that
 * list in each test file means every time `routes/crm.ts` grows a new
 * table import, every CRM test breaks in the same boring way.
 *
 * This module centralises two things:
 *   1. `fakeTable(name)` — a Proxy that hands back a stable column object
 *      for any property access. Each column carries its parent table name
 *      so drizzle-orm helper mocks (eq/and/etc.) can identify which table
 *      a filter is targeting.
 *   2. `mockWorkspaceDb({ db, extraTables? })` — an object suitable to
 *      return from a `vi.mock("@workspace/db", ...)` factory. It includes
 *      a fake-table for every CRM/auth table referenced by `routes/crm.ts`
 *      and the services it composes, plus the caller-supplied `db` stub
 *      and any extra tables the specific test needs.
 *
 * Usage from a test file (note the *async* mock factory — that lets us
 * `await import` this helper from inside the hoisted `vi.mock` call):
 *
 * ```ts
 * vi.mock("@workspace/db", async () => {
 *   const { mockWorkspaceDb } = await import("./helpers/db-test-stubs");
 *   return mockWorkspaceDb({
 *     db: {
 *       select: () => ({ from: () => ({ where: () => ({ limit: () => [] }) }) }),
 *     },
 *   });
 * });
 * ```
 */

export function fakeTable(name: string): any {
  return new Proxy(
    {},
    {
      get: (_t, prop) => ({
        name: typeof prop === "string" ? prop : String(prop),
        table: name,
      }),
    },
  );
}

/**
 * Every CRM/auth table that `routes/crm.ts` (or a service it imports)
 * references at module load time. Add new entries here when a CRM route
 * starts importing a new table — that's the whole point of having a
 * shared list, so individual test files don't have to chase this down.
 */
export function crmWorkspaceDbTables(): Record<string, unknown> {
  return {
    // CRM domain
    crmAccountsTable: fakeTable("crm_accounts"),
    crmLeadsTable: fakeTable("crm_leads"),
    crmContactsTable: fakeTable("crm_contacts"),
    crmDealsTable: fakeTable("crm_deals"),
    crmDealStageHistoryTable: fakeTable("crm_deal_stage_history"),
    crmPipelinesTable: fakeTable("crm_pipelines"),
    crmPipelineStagesTable: fakeTable("crm_pipeline_stages"),
    crmActivitiesTable: fakeTable("crm_activities"),
    crmTasksTable: fakeTable("crm_tasks"),
    crmCampaignsTable: fakeTable("crm_campaigns"),
    crmCampaignRecipientsTable: fakeTable("crm_campaign_recipients"),
    crmProposalsTable: fakeTable("crm_proposals"),
    crmProposalLineItemsTable: fakeTable("crm_proposal_line_items"),
    crmOnboardingsTable: fakeTable("crm_onboardings"),
    crmOnboardingTasksTable: fakeTable("crm_onboarding_tasks"),
    crmPartnersTable: fakeTable("crm_partners"),
    crmPartnerReferralsTable: fakeTable("crm_partner_referrals"),
    crmContractsTable: fakeTable("crm_contracts"),
    crmAccountHealthScoresTable: fakeTable("crm_account_health_scores"),
    crmHealthRecomputeRunsTable: fakeTable("crm_health_recompute_runs"),
    crmHealthRecomputeRunAccountsTable: fakeTable(
      "crm_health_recompute_run_accounts",
    ),

    // Auth / shared
    authBranchesTable: fakeTable("auth_branches"),
    authUsersTable: fakeTable("auth_users"),
    rbacAuditLogsTable: fakeTable("rbac_audit_logs"),
  };
}

export interface MockWorkspaceDbOptions {
  /** The `db` export — usually a hand-crafted query/insert stub. */
  db: unknown;
  /**
   * Extra tables the specific test needs that aren't in the shared CRM
   * list. Use this for unrelated domains (HR, billing, etc.) so we don't
   * pollute every CRM test with tables it doesn't care about.
   */
  extraTables?: Record<string, unknown>;
}

export function mockWorkspaceDb(
  opts: MockWorkspaceDbOptions,
): Record<string, unknown> {
  return {
    db: opts.db,
    ...crmWorkspaceDbTables(),
    ...(opts.extraTables ?? {}),
  };
}
