/**
 * Task #570 — POST /api/crm/health/recompute-all
 *
 * Verifies the admin-only bulk health-score recompute route in
 * `routes/crm.ts`:
 *   - rejects unauthenticated callers,
 *   - rejects tokens missing an orgId,
 *   - rejects non-admin callers (sales reps, branch admins, etc.),
 *   - allows org_admin / super_admin and forwards their orgId to the
 *     service so the recompute is scoped to the caller's tenant,
 *   - returns the {ok, failed, total} tally from the service,
 *   - returns 500 when the service throws,
 *   - rate-limits the second invocation from the same org.
 *
 * The test mocks the service layer so we exercise the route's auth /
 * scoping behaviour in isolation, without standing up the real DB or AI
 * adapters.
 */
import "./setup";
import { describe, it, expect, beforeEach, vi } from "vitest";
import express from "express";
import request from "supertest";

// ---- Mocks ---------------------------------------------------------------

// crm.ts pulls a long list of tables at module load and references many of
// their columns at top level (e.g. ACCOUNT_FIELD_MAP). Returning a Proxy for
// every table gives us a stable column object for any name without having
// to enumerate them — the route under test never executes a real query
// because the service layer is mocked.
function fakeTable(name: string) {
  return new Proxy(
    {},
    {
      get: (_t, prop) => ({
        name: typeof prop === "string" ? prop : String(prop),
        table: name,
      }),
    },
  ) as any;
}

// Captures every `db.insert(rbacAuditLogsTable).values({...})` payload so
// the audit-trail tests can assert on actor / outcome / tally without
// touching the real DB.
const auditInsertMock = vi.fn();

vi.mock("@workspace/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: () => [] }),
      }),
    }),
    insert: (_table: any) => ({
      values: (row: any) => {
        auditInsertMock(row);
        return Promise.resolve();
      },
    }),
  },
  crmAccountsTable: fakeTable("crm_accounts"),
  crmAccountHealthScoresTable: fakeTable("crm_account_health_scores"),
  crmContractsTable: fakeTable("crm_contracts"),
  crmHealthRecomputeRunsTable: fakeTable("crm_health_recompute_runs"),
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
  rbacAuditLogsTable: fakeTable("rbac_audit_logs"),
  authBranchesTable: fakeTable("auth_branches"),
  authUsersTable: fakeTable("auth_users"),
}));

vi.mock("../middleware/auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    const u = (req.headers["x-test-user"] as string | undefined)
      ? JSON.parse(req.headers["x-test-user"] as string)
      : null;
    if (u) req.user = u;
    next();
  },
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../middleware/crm-auto-seed", () => ({
  crmAutoSeed: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../services/crm-seed", () => ({
  seedCrmForOrg: vi.fn(),
  _resetCrmSeedCache: vi.fn(),
}));

const recomputeAllMock = vi.fn();
const recomputeAccountMock = vi.fn();
const getLastBulkRecomputeMock = vi.fn();
const getRecentBulkRecomputesMock = vi.fn();
vi.mock("../services/crm/healthScoreService", () => ({
  recomputeAccountHealthScore: (acc: any) => recomputeAccountMock(acc),
  recomputeAll: (orgId?: number, trigger?: any) =>
    recomputeAllMock(orgId, trigger),
  getAccountHealthSnapshot: vi.fn(async () => null),
  getLastBulkRecompute: (orgId: number) => getLastBulkRecomputeMock(orgId),
  getRecentBulkRecomputes: (orgId: number, limit: number) =>
    getRecentBulkRecomputesMock(orgId, limit),
}));

vi.mock("../lib/tenant-scope", () => ({
  requireUserOrgId: (req: any, res: any) => {
    const u = req.user;
    if (!u) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    if (typeof u.orgId !== "number") {
      res.status(403).json({ error: "User has no organization assignment" });
      return null;
    }
    return u.orgId;
  },
}));

vi.mock("../lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

// drizzle-orm helpers — the route doesn't actually run any query in this
// suite (the service is mocked), but the module imports them at top-level.
vi.mock("drizzle-orm", () => ({
  and: (..._args: any[]) => ({ _and: true }),
  or: (..._args: any[]) => ({ _or: true }),
  eq: (_col: any, _val: any) => ({ _eq: true }),
  isNull: (_col: any) => ({ _isNull: true }),
  inArray: (..._args: any[]) => ({ _inArray: true }),
  count: () => ({ _count: true }),
  sql: Object.assign(
    (..._args: any[]) => ({ _sql: true }),
    { raw: (_s: string) => ({ _sqlRaw: true }) },
  ),
  desc: (..._args: any[]) => ({ _desc: true }),
  asc: (..._args: any[]) => ({ _asc: true }),
}));

// ---- App -----------------------------------------------------------------

let app: express.Express;
beforeEach(async () => {
  vi.resetModules();
  recomputeAllMock.mockReset();
  recomputeAllMock.mockResolvedValue({ ok: 12, failed: 1, total: 13 });
  auditInsertMock.mockReset();
  getLastBulkRecomputeMock.mockReset();
  getLastBulkRecomputeMock.mockResolvedValue({
    lastRun: null,
    nextAvailableAt: null,
    cooldownMs: 30 * 60 * 1000,
  });
  getRecentBulkRecomputesMock.mockReset();
  getRecentBulkRecomputesMock.mockResolvedValue([]);

  const crmRouter = (await import("../routes/crm")).default;
  app = express();
  app.use(express.json());
  app.use("/api", crmRouter);
});

function call(user: { userId: number; role: string; orgId?: number } | null) {
  const req = request(app).post(`/api/crm/health/recompute-all`);
  if (user) req.set("x-test-user", JSON.stringify(user));
  return req;
}

function callLastRun(
  user: { userId: number; role: string; orgId?: number } | null,
) {
  const req = request(app).get(`/api/crm/health/recompute-all/last-run`);
  if (user) req.set("x-test-user", JSON.stringify(user));
  return req;
}

function callRuns(
  user: { userId: number; role: string; orgId?: number } | null,
  query?: Record<string, string | number>,
) {
  const req = request(app).get(`/api/crm/health/recompute-all/runs`);
  if (query) req.query(query);
  if (user) req.set("x-test-user", JSON.stringify(user));
  return req;
}

// ---- Tests ---------------------------------------------------------------

describe("POST /api/crm/health/recompute-all", () => {
  it("rejects unauthenticated callers", async () => {
    const res = await call(null);
    expect(res.status).toBe(401);
    expect(recomputeAllMock).not.toHaveBeenCalled();
  });

  it("rejects tokens missing an orgId", async () => {
    const res = await call({ userId: 1, role: "org_admin" });
    expect(res.status).toBe(403);
    expect(recomputeAllMock).not.toHaveBeenCalled();
  });

  it("rejects sales reps even with a valid orgId", async () => {
    const res = await call({ userId: 1, role: "sales_rep", orgId: 7 });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      error: expect.stringMatching(/org admin/i),
    });
    expect(recomputeAllMock).not.toHaveBeenCalled();
  });

  it("rejects branch admins", async () => {
    const res = await call({ userId: 1, role: "branch_admin", orgId: 7 });
    expect(res.status).toBe(403);
    expect(recomputeAllMock).not.toHaveBeenCalled();
  });

  it("allows org_admin and forwards the caller's orgId", async () => {
    const res = await call({ userId: 1, role: "org_admin", orgId: 7 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: 12, failed: 1, total: 13 });
    expect(recomputeAllMock).toHaveBeenCalledTimes(1);
    // The route now tags the manual click with the admin's user id so the
    // /crm/reports admin card can render "Manually triggered by Priya"
    // and so the per-org run record carries the right provenance.
    expect(recomputeAllMock).toHaveBeenCalledWith(7, {
      source: "manual",
      triggeredBy: 1,
    });
  });

  it("allows super_admin", async () => {
    const res = await call({ userId: 9, role: "super_admin", orgId: 4 });
    expect(res.status).toBe(200);
    expect(recomputeAllMock).toHaveBeenCalledWith(4, {
      source: "manual",
      triggeredBy: 9,
    });
  });

  it("returns 500 when the service throws", async () => {
    recomputeAllMock.mockRejectedValueOnce(new Error("AI down"));
    const res = await call({ userId: 1, role: "org_admin", orgId: 7 });
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      error: "Bulk health score recompute failed",
    });
  });

  it("rate-limits the second admin call from the same org", async () => {
    const admin = { userId: 1, role: "org_admin", orgId: 7 };
    const first = await call(admin);
    expect(first.status).toBe(200);
    const second = await call(admin);
    expect(second.status).toBe(429);
    // Service should only have run once — the limiter blocks before the
    // handler dispatches.
    expect(recomputeAllMock).toHaveBeenCalledTimes(1);
  });

  it("does not let a different admin in the same org bypass the limit", async () => {
    const adminA = { userId: 1, role: "org_admin", orgId: 7 };
    const adminB = { userId: 2, role: "super_admin", orgId: 7 };
    const first = await call(adminA);
    expect(first.status).toBe(200);
    const second = await call(adminB);
    expect(second.status).toBe(429);
  });

  it("does not let a non-admin burn the org's limiter quota before an admin tries", async () => {
    const rep = { userId: 5, role: "sales_rep", orgId: 7 };
    const admin = { userId: 1, role: "org_admin", orgId: 7 };
    // The rep should bounce off the admin gate well before the limiter sees
    // the request — six attempts, all 403s, none of them count.
    for (let i = 0; i < 6; i++) {
      const denied = await call(rep);
      expect(denied.status).toBe(403);
    }
    // The org's bucket is still empty, so the admin's first call goes
    // through. If the limiter had been mounted ahead of the role check this
    // would come back 429 — that's exactly the regression we're guarding.
    const allowed = await call(admin);
    expect(allowed.status).toBe(200);
    expect(recomputeAllMock).toHaveBeenCalledTimes(1);
  });

  it("does not let admins in other orgs share the same budget", async () => {
    const adminOrg7 = { userId: 1, role: "org_admin", orgId: 7 };
    const adminOrg8 = { userId: 2, role: "org_admin", orgId: 8 };
    const first = await call(adminOrg7);
    expect(first.status).toBe(200);
    const second = await call(adminOrg8);
    // Different org → different limiter bucket → still allowed.
    expect(second.status).toBe(200);
    expect(recomputeAllMock).toHaveBeenNthCalledWith(1, 7, {
      source: "manual",
      triggeredBy: 1,
    });
    expect(recomputeAllMock).toHaveBeenNthCalledWith(2, 8, {
      source: "manual",
      triggeredBy: 2,
    });
  });
});

describe("GET /api/crm/health/recompute-all/last-run", () => {
  it("rejects unauthenticated callers", async () => {
    const res = await callLastRun(null);
    expect(res.status).toBe(401);
    expect(getLastBulkRecomputeMock).not.toHaveBeenCalled();
  });

  it("rejects sales reps even with a valid orgId", async () => {
    const res = await callLastRun({ userId: 1, role: "sales_rep", orgId: 7 });
    expect(res.status).toBe(403);
    expect(getLastBulkRecomputeMock).not.toHaveBeenCalled();
  });

  it("rejects branch admins", async () => {
    const res = await callLastRun({
      userId: 1,
      role: "branch_admin",
      orgId: 7,
    });
    expect(res.status).toBe(403);
    expect(getLastBulkRecomputeMock).not.toHaveBeenCalled();
  });

  it("rejects tokens missing an orgId", async () => {
    const res = await callLastRun({ userId: 1, role: "org_admin" });
    expect(res.status).toBe(403);
    expect(getLastBulkRecomputeMock).not.toHaveBeenCalled();
  });

  it("returns the summary scoped to the caller's org for org_admin", async () => {
    getLastBulkRecomputeMock.mockResolvedValueOnce({
      lastRun: {
        id: 42,
        completedAt: "2026-04-27T12:00:00.000Z",
        startedAt: "2026-04-27T11:59:30.000Z",
        triggerSource: "manual",
        triggeredBy: 1,
        triggeredByName: "Priya",
        ok: 9,
        failed: 1,
        total: 10,
      },
      nextAvailableAt: "2026-04-27T12:30:00.000Z",
      cooldownMs: 30 * 60 * 1000,
    });
    const res = await callLastRun({ userId: 1, role: "org_admin", orgId: 7 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      lastRun: {
        id: 42,
        triggerSource: "manual",
        triggeredByName: "Priya",
        ok: 9,
        failed: 1,
        total: 10,
      },
      nextAvailableAt: "2026-04-27T12:30:00.000Z",
      cooldownMs: 30 * 60 * 1000,
    });
    // The handler must scope the lookup to the caller's orgId — never an
    // org id from the body or query string.
    expect(getLastBulkRecomputeMock).toHaveBeenCalledWith(7);
  });

  it("returns the null-shape when the org has no runs yet", async () => {
    getLastBulkRecomputeMock.mockResolvedValueOnce({
      lastRun: null,
      nextAvailableAt: null,
      cooldownMs: 30 * 60 * 1000,
    });
    const res = await callLastRun({ userId: 9, role: "super_admin", orgId: 4 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      lastRun: null,
      nextAvailableAt: null,
      cooldownMs: 30 * 60 * 1000,
    });
    expect(getLastBulkRecomputeMock).toHaveBeenCalledWith(4);
  });

  it("returns 500 when the service throws", async () => {
    getLastBulkRecomputeMock.mockRejectedValueOnce(new Error("db down"));
    const res = await callLastRun({ userId: 1, role: "org_admin", orgId: 7 });
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      error: "Failed to load last bulk recompute summary",
    });
  });
});

// ---- Recent runs history endpoint ---------------------------------------
//
// Task #617 — admins need a short trailing list of bulk recomputes so
// they can spot patterns the single "last run" line can't surface
// (failing nightly job, spike of failures on a specific afternoon).
// The endpoint reuses the same admin gate as `/last-run`, scopes the
// lookup to the caller's org, and clamps the limit server-side.
describe("GET /api/crm/health/recompute-all/runs", () => {
  it("rejects unauthenticated callers", async () => {
    const res = await callRuns(null);
    expect(res.status).toBe(401);
    expect(getRecentBulkRecomputesMock).not.toHaveBeenCalled();
  });

  it("rejects sales reps even with a valid orgId", async () => {
    const res = await callRuns({ userId: 1, role: "sales_rep", orgId: 7 });
    expect(res.status).toBe(403);
    expect(getRecentBulkRecomputesMock).not.toHaveBeenCalled();
  });

  it("rejects branch admins", async () => {
    const res = await callRuns({
      userId: 1,
      role: "branch_admin",
      orgId: 7,
    });
    expect(res.status).toBe(403);
    expect(getRecentBulkRecomputesMock).not.toHaveBeenCalled();
  });

  it("rejects tokens missing an orgId", async () => {
    const res = await callRuns({ userId: 1, role: "org_admin" });
    expect(res.status).toBe(403);
    expect(getRecentBulkRecomputesMock).not.toHaveBeenCalled();
  });

  it("returns the runs scoped to the caller's org for org_admin", async () => {
    getRecentBulkRecomputesMock.mockResolvedValueOnce([
      {
        id: 99,
        completedAt: "2026-04-27T12:00:00.000Z",
        startedAt: "2026-04-27T11:59:30.000Z",
        triggerSource: "manual",
        triggeredBy: 1,
        triggeredByName: "Priya",
        ok: 9,
        failed: 1,
        total: 10,
      },
      {
        id: 98,
        completedAt: "2026-04-26T02:00:00.000Z",
        startedAt: "2026-04-26T01:59:00.000Z",
        triggerSource: "scheduled",
        triggeredBy: null,
        triggeredByName: null,
        ok: 10,
        failed: 0,
        total: 10,
      },
    ]);
    const res = await callRuns({ userId: 1, role: "org_admin", orgId: 7 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      runs: [
        { id: 99, triggerSource: "manual", triggeredByName: "Priya" },
        { id: 98, triggerSource: "scheduled", triggeredByName: null },
      ],
    });
    // Default limit is 10 when the query string is absent.
    expect(getRecentBulkRecomputesMock).toHaveBeenCalledWith(7, 10);
  });

  it("forwards a valid limit query param to the service", async () => {
    getRecentBulkRecomputesMock.mockResolvedValueOnce([]);
    const res = await callRuns(
      { userId: 9, role: "super_admin", orgId: 4 },
      { limit: 25 },
    );
    expect(res.status).toBe(200);
    expect(getRecentBulkRecomputesMock).toHaveBeenCalledWith(4, 25);
  });

  it("falls back to 10 when limit is missing or invalid", async () => {
    // A non-numeric / negative limit should not 400 the caller — the UI's
    // default of 10 is a fine answer and bouncing the request would just
    // produce a worse failure mode for a polling list.
    getRecentBulkRecomputesMock.mockResolvedValueOnce([]);
    const res = await callRuns(
      { userId: 1, role: "org_admin", orgId: 7 },
      { limit: "banana" as unknown as string },
    );
    expect(res.status).toBe(200);
    expect(getRecentBulkRecomputesMock).toHaveBeenCalledWith(7, 10);
  });

  it("returns an empty list when the org has no runs yet", async () => {
    getRecentBulkRecomputesMock.mockResolvedValueOnce([]);
    const res = await callRuns({ userId: 9, role: "super_admin", orgId: 4 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ runs: [] });
    expect(getRecentBulkRecomputesMock).toHaveBeenCalledWith(4, 10);
  });

  it("returns 500 when the service throws", async () => {
    getRecentBulkRecomputesMock.mockRejectedValueOnce(new Error("db down"));
    const res = await callRuns({ userId: 1, role: "org_admin", orgId: 7 });
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      error: "Failed to load recent bulk recomputes",
    });
  });
});

// ---- Audit-trail behaviour ----------------------------------------------
//
// Task #587: every successful, errored, and rate-limit-blocked call
// must drop a row into rbac_audit_logs with the actor's userId / orgId /
// ip, the resulting tally, and the trigger source. Without these rows
// an org admin reviewing a usage spike can't tell who pressed the
// button or whether further attempts were absorbed by the limiter.
describe("POST /api/crm/health/recompute-all — audit trail", () => {
  it("writes a single 'allowed' audit row on success with the tally", async () => {
    const admin = {
      userId: 11,
      username: "admin@acme.test",
      role: "org_admin",
      orgId: 7,
      branchId: 3,
    };
    const res = await call(admin);
    expect(res.status).toBe(200);
    expect(auditInsertMock).toHaveBeenCalledTimes(1);
    const row = auditInsertMock.mock.calls[0][0];
    expect(row).toMatchObject({
      moduleKey: "crm_health",
      actionKey: "recompute_all",
      result: "allowed",
      orgId: 7,
      userId: 11,
      userName: "admin@acme.test",
      branchId: 3,
      httpMethod: "POST",
    });
    expect(row.denyReason).toBe("[manual] ok=12 failed=1 total=13");
    expect(row.apiEndpoint).toContain("/api/crm/health/recompute-all");
    expect(typeof row.ipAddress === "string" || row.ipAddress === null).toBe(
      true,
    );
  });

  it("writes a 'denied' audit row when the service throws", async () => {
    recomputeAllMock.mockRejectedValueOnce(new Error("AI down"));
    const admin = { userId: 11, role: "org_admin", orgId: 7 };
    const res = await call(admin);
    expect(res.status).toBe(500);
    expect(auditInsertMock).toHaveBeenCalledTimes(1);
    const row = auditInsertMock.mock.calls[0][0];
    expect(row).toMatchObject({
      moduleKey: "crm_health",
      actionKey: "recompute_all",
      result: "denied",
      orgId: 7,
      userId: 11,
    });
    expect(row.denyReason).toBe("[manual] error=AI down");
  });

  it("writes a 'denied' audit row when the limiter blocks the second call", async () => {
    const admin = { userId: 11, role: "org_admin", orgId: 7 };
    const first = await call(admin);
    expect(first.status).toBe(200);
    const second = await call(admin);
    expect(second.status).toBe(429);

    // First insert is the success row, second is the rate-limited block.
    expect(auditInsertMock).toHaveBeenCalledTimes(2);
    const blocked = auditInsertMock.mock.calls[1][0];
    expect(blocked).toMatchObject({
      moduleKey: "crm_health",
      actionKey: "recompute_all",
      result: "denied",
      orgId: 7,
      userId: 11,
      httpMethod: "POST",
    });
    expect(blocked.denyReason).toBe("[manual] rate_limited");
  });

  it("does not write an audit row when the admin gate denies the request", async () => {
    // Non-admins must be rejected before the audit / limiter layers run —
    // otherwise a sales rep accidentally clicking refresh would litter
    // the inspector with denied rows that have nothing to do with bulk
    // recompute and obscure the real admin actions.
    const rep = { userId: 5, role: "sales_rep", orgId: 7 };
    const res = await call(rep);
    expect(res.status).toBe(403);
    expect(auditInsertMock).not.toHaveBeenCalled();
  });

  it("does not write an audit row when authentication is missing", async () => {
    const res = await call(null);
    expect(res.status).toBe(401);
    expect(auditInsertMock).not.toHaveBeenCalled();
  });
});

// ---- Scheduler audit-trail behaviour ------------------------------------
//
// The nightly scheduler must drop a row tagged source=scheduler so that
// admins reviewing the inspector can distinguish an AI usage spike
// caused by automation from one caused by a human pressing the button.
// We exercise the scheduler's `runHealthRecompute` directly via the
// `__testing` hook so the test does not have to wait for a real tick.
describe("CRM scheduler — bulk health-score recompute audit", () => {
  it("writes an [scheduler] audit row with the tally on a successful nightly run", async () => {
    vi.resetModules();
    auditInsertMock.mockReset();
    recomputeAllMock.mockReset();
    recomputeAllMock.mockResolvedValueOnce({ ok: 120, failed: 2, total: 122 });

    const { __testing } = await import("../services/crm/crmSchedulers");
    await __testing.runHealthRecompute();

    expect(recomputeAllMock).toHaveBeenCalledTimes(1);
    // No orgId arg → the scheduler walks every tenant in one pass.
    // (The mock wrapper forwards the positional arg, which is undefined.)
    expect(recomputeAllMock).toHaveBeenCalledWith(undefined);
    expect(auditInsertMock).toHaveBeenCalledTimes(1);
    const row = auditInsertMock.mock.calls[0][0];
    expect(row).toMatchObject({
      moduleKey: "crm_health",
      actionKey: "recompute_all",
      result: "allowed",
      // Global system actor — orgId null because the run is org-wide.
      orgId: null,
      userId: null,
      userName: "system:crm-scheduler",
    });
    expect(row.denyReason).toBe("[scheduler] ok=120 failed=2 total=122");
  });

  it("writes a denied [scheduler] audit row when the nightly run throws", async () => {
    vi.resetModules();
    auditInsertMock.mockReset();
    recomputeAllMock.mockReset();
    recomputeAllMock.mockRejectedValueOnce(new Error("provider 503"));

    const { __testing } = await import("../services/crm/crmSchedulers");
    await expect(__testing.runHealthRecompute()).rejects.toThrow(
      "provider 503",
    );

    expect(auditInsertMock).toHaveBeenCalledTimes(1);
    const row = auditInsertMock.mock.calls[0][0];
    expect(row).toMatchObject({
      moduleKey: "crm_health",
      actionKey: "recompute_all",
      result: "denied",
      orgId: null,
      userName: "system:crm-scheduler",
    });
    expect(row.denyReason).toBe("[scheduler] error=provider 503");
  });
});
