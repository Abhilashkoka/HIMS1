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

vi.mock("@workspace/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: () => [] }),
      }),
    }),
  },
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
vi.mock("../services/crm/healthScoreService", () => ({
  recomputeAccountHealthScore: (acc: any) => recomputeAccountMock(acc),
  recomputeAll: (orgId?: number) => recomputeAllMock(orgId),
  getAccountHealthSnapshot: vi.fn(async () => null),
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
    expect(recomputeAllMock).toHaveBeenCalledWith(7);
  });

  it("allows super_admin", async () => {
    const res = await call({ userId: 9, role: "super_admin", orgId: 4 });
    expect(res.status).toBe(200);
    expect(recomputeAllMock).toHaveBeenCalledWith(4);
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
    expect(recomputeAllMock).toHaveBeenNthCalledWith(1, 7);
    expect(recomputeAllMock).toHaveBeenNthCalledWith(2, 8);
  });
});
