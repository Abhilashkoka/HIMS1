/**
 * Task #563 — POST /api/crm/accounts/:id/health/recompute
 *
 * Verifies the manual health-score recompute route in `routes/crm.ts`:
 *   - rejects callers whose token has no orgId,
 *   - 404s when the account belongs to a different org,
 *   - 403s when a non-admin caller is not the account owner,
 *   - 200s for the owner and for org-wide admins,
 *   - delegates to `recomputeAccountHealthScore` and returns its result,
 *   - rate-limits per (user, account) pair so a click-storm cannot drive
 *     unbounded AI traffic.
 *
 * The test stands up a minimal Express app with just the CRM router mounted,
 * mocks the auth middleware to inject `req.user` directly, and stubs the DB
 * + recompute service so the route logic is exercised in isolation.
 */
import "./setup";
import { describe, it, expect, beforeEach, vi } from "vitest";
import express from "express";
import request from "supertest";

// In-memory store of accounts the mocked DB returns.
type FakeAccount = {
  id: number;
  orgId: number;
  branchId: number | null;
  assignedTo: number | null;
  hmisOrgId: number | null;
  deletedAt: Date | null;
  accountName: string;
};
const accounts: FakeAccount[] = [];

function selectAccount(filter: {
  id: number;
  orgId: number;
}): FakeAccount[] {
  return accounts.filter(
    (a) => a.id === filter.id && a.orgId === filter.orgId && !a.deletedAt,
  );
}

// ---- Mocks ---------------------------------------------------------------

vi.mock("@workspace/db", () => {
  const crmAccountsTable = {
    id: { name: "id" },
    orgId: { name: "org_id" },
    deletedAt: { name: "deleted_at" },
  } as any;
  // The CRM routes module references many tables at import time (the list
  // selectors build column maps eagerly). The recompute route itself only
  // touches `crmAccountsTable`, but we still need every name the module
  // dereferences, otherwise import fails before any test runs. Use a
  // Proxy that vivifies any column access on demand.
  const tableProxy = (name: string) =>
    new Proxy(
      { _: { name } },
      {
        get: (target, prop: string | symbol) => {
          const cache = target as any;
          if (prop in cache) return cache[prop as any];
          const stub = { name: String(prop) };
          cache[prop as any] = stub;
          return stub;
        },
      },
    );
  return {
    db: {
      select: () => ({
        from: () => ({
          where: (_cond: any) => ({
            limit: (_n: number) => {
              // The route always builds the where clause as
              // and(eq(id, X), eq(orgId, Y), isNull(deletedAt)) — we read
              // those out of the captured filter set on the request below.
              const f = (globalThis as any).__nextAccountFilter;
              if (!f) return [];
              return selectAccount(f);
            },
          }),
        }),
      }),
    },
    crmAccountsTable,
    authBranchesTable: tableProxy("auth_branches"),
    authUsersTable: tableProxy("auth_users"),
    crmLeadsTable: tableProxy("crm_leads"),
    crmContactsTable: tableProxy("crm_contacts"),
    crmDealsTable: tableProxy("crm_deals"),
    crmDealStageHistoryTable: tableProxy("crm_deal_stage_history"),
    crmPipelinesTable: tableProxy("crm_pipelines"),
    crmPipelineStagesTable: tableProxy("crm_pipeline_stages"),
    crmActivitiesTable: tableProxy("crm_activities"),
    crmTasksTable: tableProxy("crm_tasks"),
    crmCampaignsTable: tableProxy("crm_campaigns"),
    crmCampaignRecipientsTable: tableProxy("crm_campaign_recipients"),
    crmProposalsTable: tableProxy("crm_proposals"),
    crmProposalLineItemsTable: tableProxy("crm_proposal_line_items"),
    crmOnboardingsTable: tableProxy("crm_onboardings"),
    crmOnboardingTasksTable: tableProxy("crm_onboarding_tasks"),
    crmPartnersTable: tableProxy("crm_partners"),
    crmPartnerReferralsTable: tableProxy("crm_partner_referrals"),
  };
});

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

const recomputeMock = vi.fn();
vi.mock("../services/crm/healthScoreService", () => ({
  recomputeAccountHealthScore: (acc: any) => recomputeMock(acc),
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

// Drizzle helpers used by the route — collapse to objects we can inspect so
// the mocked `select` knows which row to return.
vi.mock("drizzle-orm", () => {
  let pendingId: number | null = null;
  let pendingOrg: number | null = null;
  return {
    and: (..._args: any[]) => {
      // After all eq/isNull calls, stash the captured filter for the next
      // select invocation.
      (globalThis as any).__nextAccountFilter = {
        id: pendingId,
        orgId: pendingOrg,
      };
      pendingId = null;
      pendingOrg = null;
      return { _and: true };
    },
    eq: (col: any, val: any) => {
      if (col?.name === "id") pendingId = val;
      if (col?.name === "org_id") pendingOrg = val;
      return { _eq: true };
    },
    isNull: (_col: any) => ({ _isNull: true }),
  };
});

// ---- App -----------------------------------------------------------------

let app: express.Express;
beforeEach(async () => {
  vi.resetModules();
  accounts.length = 0;
  recomputeMock.mockReset();
  recomputeMock.mockResolvedValue({
    accountId: 1,
    hmisOrgId: 42,
    compositeScore: 87,
    scoreGrade: "A",
    churnRisk: "low",
    source: "ai_service",
  });

  // Re-import after mocks so the router picks them up.
  const crmRouter = (await import("../routes/crm")).default;
  app = express();
  app.use(express.json());
  app.use("/api", crmRouter);
});

function call(
  user: { userId: number; role: string; orgId: number } | null,
  accountId: number,
) {
  const req = request(app).post(
    `/api/crm/accounts/${accountId}/health/recompute`,
  );
  if (user) req.set("x-test-user", JSON.stringify(user));
  return req;
}

// ---- Tests ---------------------------------------------------------------

describe("POST /api/crm/accounts/:id/health/recompute", () => {
  it("rejects unauthenticated callers", async () => {
    const res = await call(null, 1);
    expect(res.status).toBe(401);
    expect(recomputeMock).not.toHaveBeenCalled();
  });

  it("rejects tokens missing an orgId", async () => {
    accounts.push({
      id: 1,
      orgId: 7,
      branchId: null,
      assignedTo: 99,
      hmisOrgId: 42,
      deletedAt: null,
      accountName: "Acme",
    });
    // userId/role present but orgId absent → tenant-scope helper denies.
    const res = await call({ userId: 99, role: "sales_rep" } as any, 1);
    expect(res.status).toBe(403);
    expect(recomputeMock).not.toHaveBeenCalled();
  });

  it("404s when the account is in another org", async () => {
    accounts.push({
      id: 1,
      orgId: 7,
      branchId: null,
      assignedTo: 99,
      hmisOrgId: 42,
      deletedAt: null,
      accountName: "Acme",
    });
    const res = await call({ userId: 99, role: "org_admin", orgId: 8 }, 1);
    expect(res.status).toBe(404);
    expect(recomputeMock).not.toHaveBeenCalled();
  });

  it("403s when a non-admin caller does not own the account", async () => {
    accounts.push({
      id: 1,
      orgId: 7,
      branchId: null,
      assignedTo: 99,
      hmisOrgId: 42,
      deletedAt: null,
      accountName: "Acme",
    });
    const res = await call({ userId: 5, role: "sales_rep", orgId: 7 }, 1);
    expect(res.status).toBe(403);
    expect(recomputeMock).not.toHaveBeenCalled();
  });

  it("allows the account owner to recompute", async () => {
    accounts.push({
      id: 1,
      orgId: 7,
      branchId: null,
      assignedTo: 99,
      hmisOrgId: 42,
      deletedAt: null,
      accountName: "Acme",
    });
    const res = await call({ userId: 99, role: "sales_rep", orgId: 7 }, 1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      accountId: 1,
      compositeScore: 87,
      scoreGrade: "A",
      churnRisk: "low",
      source: "ai_service",
    });
    expect(recomputeMock).toHaveBeenCalledTimes(1);
  });

  it("allows an org admin to recompute even if they do not own the account", async () => {
    accounts.push({
      id: 1,
      orgId: 7,
      branchId: null,
      assignedTo: 99,
      hmisOrgId: 42,
      deletedAt: null,
      accountName: "Acme",
    });
    const res = await call(
      { userId: 1, role: "org_admin", orgId: 7 },
      1,
    );
    expect(res.status).toBe(200);
    expect(recomputeMock).toHaveBeenCalledTimes(1);
  });

  it("rate-limits a single (user, account) pair after the 5th attempt", async () => {
    accounts.push({
      id: 1,
      orgId: 7,
      branchId: null,
      assignedTo: 99,
      hmisOrgId: 42,
      deletedAt: null,
      accountName: "Acme",
    });
    const user = { userId: 99, role: "sales_rep", orgId: 7 };
    for (let i = 0; i < 5; i++) {
      const ok = await call(user, 1);
      expect(ok.status).toBe(200);
    }
    const denied = await call(user, 1);
    expect(denied.status).toBe(429);
  });

  it("rejects a non-positive account id with 400", async () => {
    const res = await request(app)
      .post(`/api/crm/accounts/0/health/recompute`)
      .set(
        "x-test-user",
        JSON.stringify({ userId: 99, role: "sales_rep", orgId: 7 }),
      );
    expect(res.status).toBe(400);
    expect(recomputeMock).not.toHaveBeenCalled();
  });

  it("returns 500 when the recompute service throws", async () => {
    accounts.push({
      id: 1,
      orgId: 7,
      branchId: null,
      assignedTo: 99,
      hmisOrgId: 42,
      deletedAt: null,
      accountName: "Acme",
    });
    recomputeMock.mockRejectedValueOnce(new Error("AI down"));
    const res = await call({ userId: 99, role: "sales_rep", orgId: 7 }, 1);
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ error: "Health score recompute failed" });
  });
});
