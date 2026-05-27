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

// Captures every `db.insert(rbacAuditLogsTable).values({...})` payload so
// the audit-trail tests can assert on actor / outcome / tally without
// touching the real DB.
const auditInsertMock = vi.fn();

// `routes/crm.ts` pulls a long list of tables at module load. The shared
// `mockWorkspaceDb` helper (see `helpers/db-test-stubs`) supplies a
// fake-table for every CRM/auth table the route module references, so we
// don't have to enumerate them here — the route under test never executes
// a real query because the service layer is mocked. The async factory
// shape lets us pull the helper in via dynamic import from inside the
// hoisted `vi.mock` call.
vi.mock("@workspace/db", async () => {
  const { mockWorkspaceDb } = await import("./helpers/db-test-stubs");
  return mockWorkspaceDb({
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
  });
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

const recomputeAllMock = vi.fn();
const recomputeAccountMock = vi.fn();
const getLastBulkRecomputeMock = vi.fn();
const getRecentBulkRecomputesMock = vi.fn();
const claimManualBulkRecomputeMock = vi.fn();

// Verbatim copy of the route's 429 body. Kept in the test file so a
// future refactor that accidentally changes the message text trips a
// test failure rather than silently breaking the UI's existing error
// matching.
const BULK_RECOMPUTE_BLOCKED_MESSAGE_FIXTURE =
  "A bulk health-score recompute was already triggered for your organisation recently. Please wait before running it again.";

vi.mock("../services/crm/healthScoreService", () => ({
  recomputeAccountHealthScore: (acc: any) => recomputeAccountMock(acc),
  // Spread the actual arguments so the scheduler's no-arg call records
  // exactly one undefined and the manual route's three-arg call records
  // all three — otherwise both look like `(undefined, undefined,
  // undefined)` and `toHaveBeenCalledWith(undefined)` stops being able
  // to tell them apart.
  recomputeAll: (...args: any[]) => recomputeAllMock(...args),
  getAccountHealthSnapshot: vi.fn(async () => null),
  getLastBulkRecompute: (orgId: number) => getLastBulkRecomputeMock(orgId),
  getRecentBulkRecomputes: (orgId: number, limit: number, options?: any) =>
    getRecentBulkRecomputesMock(orgId, limit, options),
  claimManualBulkRecompute: (orgId: number, triggeredBy: number | null) =>
    claimManualBulkRecomputeMock(orgId, triggeredBy),
  BULK_RECOMPUTE_BLOCKED_MESSAGE: BULK_RECOMPUTE_BLOCKED_MESSAGE_FIXTURE,
  BULK_RECOMPUTE_COOLDOWN_MS: 30 * 60 * 1000,
}));

/**
 * Simulates the durable per-org cooldown that
 * `claimManualBulkRecompute` enforces against
 * `crm_health_recompute_runs`. Tests can call `seedManualRunStartedAt`
 * to simulate "the DB says this org ran a manual recompute at <time>"
 * — including across module reloads — so we exercise the same
 * "second click within 30 minutes is rejected" path the real DB
 * guards, without any reliance on process-local limiter state.
 */
const COOLDOWN_MS = 30 * 60 * 1000;
const claimedManualStartedAt = new Map<number, Date>();
let nextRunId = 1000;

function seedManualRunStartedAt(orgId: number, startedAt: Date): void {
  claimedManualStartedAt.set(orgId, startedAt);
}

function defaultClaimImpl(orgId: number) {
  const prev = claimedManualStartedAt.get(orgId);
  if (prev) {
    const next = new Date(prev.getTime() + COOLDOWN_MS);
    if (next.getTime() > Date.now()) {
      return Promise.resolve({ ok: false, nextAvailableAt: next });
    }
  }
  const startedAt = new Date();
  claimedManualStartedAt.set(orgId, startedAt);
  nextRunId += 1;
  return Promise.resolve({ ok: true, runId: nextRunId, startedAt });
}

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
  // Default mock matches the real service shape (Task #613): aggregate
  // tally plus a perOrg breakdown the nightly scheduler uses to fan out
  // per-tenant audit rows. Manual-click tests don't care about perOrg
  // because the route only echoes the aggregate.
  recomputeAllMock.mockResolvedValue({
    ok: 12,
    failed: 1,
    total: 13,
    perOrg: [{ orgId: 7, ok: 12, failed: 1, total: 13 }],
  });
  auditInsertMock.mockReset();
  getLastBulkRecomputeMock.mockReset();
  getLastBulkRecomputeMock.mockResolvedValue({
    lastRun: null,
    nextAvailableAt: null,
    cooldownMs: 30 * 60 * 1000,
  });
  getRecentBulkRecomputesMock.mockReset();
  getRecentBulkRecomputesMock.mockResolvedValue({ rows: [], total: 0 });
  // Reset the durable cooldown simulator and (re)attach the default
  // claim impl. Stateful across calls within an `it` so back-to-back
  // POSTs see the prior run; cleared between `it`s so unrelated tests
  // don't leak state.
  claimedManualStartedAt.clear();
  claimManualBulkRecomputeMock.mockReset();
  claimManualBulkRecomputeMock.mockImplementation((orgId: number) =>
    defaultClaimImpl(orgId),
  );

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
    // and so the per-org run record carries the right provenance. The
    // 3rd arg threads the pre-claimed runId so the service updates that
    // row at the end instead of inserting a duplicate (Task #619).
    expect(recomputeAllMock).toHaveBeenCalledWith(
      7,
      { source: "manual", triggeredBy: 1 },
      expect.objectContaining({
        existingRunId: expect.any(Number),
        startedAt: expect.any(Date),
      }),
    );
    // The cooldown claim is keyed off the same orgId / triggeredBy pair
    // we forward to the service — proves the route never reads orgId
    // from the body when issuing the claim.
    expect(claimManualBulkRecomputeMock).toHaveBeenCalledWith(7, 1);
  });

  it("allows super_admin", async () => {
    const res = await call({ userId: 9, role: "super_admin", orgId: 4 });
    expect(res.status).toBe(200);
    expect(recomputeAllMock).toHaveBeenCalledWith(
      4,
      { source: "manual", triggeredBy: 9 },
      expect.objectContaining({ existingRunId: expect.any(Number) }),
    );
    expect(claimManualBulkRecomputeMock).toHaveBeenCalledWith(4, 9);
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
    expect(second.body).toMatchObject({
      error: BULK_RECOMPUTE_BLOCKED_MESSAGE_FIXTURE,
    });
    // Body carries the cooldown deadline so the UI's 429 toast can show
    // the live countdown.
    expect(typeof second.body.nextAvailableAt).toBe("string");
    expect(Number.isFinite(Date.parse(second.body.nextAvailableAt))).toBe(true);
    // The route returns the same `Retry-After` header it would when the
    // /crm/reports admin card derives `nextAvailableAt` from the same
    // run — the two are always in agreement now (Task #619).
    expect(Number(second.headers["retry-after"])).toBeGreaterThan(0);
    // Service should only have run once — the second click bounces off
    // the DB-backed cooldown before the handler invokes recomputeAll.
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

  it("does not let a non-admin burn the org's cooldown slot before an admin tries", async () => {
    const rep = { userId: 5, role: "sales_rep", orgId: 7 };
    const admin = { userId: 1, role: "org_admin", orgId: 7 };
    // The rep should bounce off the admin gate well before
    // claimManualBulkRecompute is even called — six attempts, all 403s,
    // none of them inserts a placeholder row that would lock real
    // admins out.
    for (let i = 0; i < 6; i++) {
      const denied = await call(rep);
      expect(denied.status).toBe(403);
    }
    expect(claimManualBulkRecomputeMock).not.toHaveBeenCalled();
    // The org's slot is still open, so the admin's first call goes
    // through. If the cooldown had been claimed ahead of the role check
    // this would come back 429 — that's exactly the regression we're
    // guarding.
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
    // Different org → different cooldown row → still allowed.
    expect(second.status).toBe(200);
    expect(recomputeAllMock).toHaveBeenNthCalledWith(
      1,
      7,
      { source: "manual", triggeredBy: 1 },
      expect.objectContaining({ existingRunId: expect.any(Number) }),
    );
    expect(recomputeAllMock).toHaveBeenNthCalledWith(
      2,
      8,
      { source: "manual", triggeredBy: 2 },
      expect.objectContaining({ existingRunId: expect.any(Number) }),
    );
  });

  // Task #619 invariant: the cooldown comes from the durable
  // `crm_health_recompute_runs` row, NOT from any in-memory bucket
  // inside the api-server process. We prove that by seeding "the DB
  // already has a recent manual run for this org" *and then* reloading
  // the route module — the freshly-imported route still bounces the
  // very first click with 429. Under the old in-memory limiter this
  // test would have been impossible to write; the limiter would have
  // started fresh after the reload and the click would have been
  // accepted.
  it("rejects a click within 30 minutes of a recorded run, even after the api-server module reloads", async () => {
    seedManualRunStartedAt(7, new Date(Date.now() - 5 * 60 * 1000));

    vi.resetModules();
    const crmRouter = (await import("../routes/crm")).default;
    app = express();
    app.use(express.json());
    app.use("/api", crmRouter);

    const admin = { userId: 1, role: "org_admin", orgId: 7 };
    const res = await call(admin);

    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({
      error: BULK_RECOMPUTE_BLOCKED_MESSAGE_FIXTURE,
    });
    // The deadline survives a module reload too — driven by the same
    // DB-backed claim, not in-memory limiter state.
    expect(typeof res.body.nextAvailableAt).toBe("string");
    expect(Number.isFinite(Date.parse(res.body.nextAvailableAt))).toBe(true);
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    // Critical: the recompute service must NOT have been invoked. If
    // any in-memory limiter state had been consulted instead of the
    // DB-backed claim, the first post-restart click would have been
    // accepted and the AI provider double-billed for this org.
    expect(recomputeAllMock).not.toHaveBeenCalled();
    // And the audit row for the blocked attempt is still written so
    // admins reviewing the inspector can see the click.
    const blocked = auditInsertMock.mock.calls.find(
      ([row]: [any]) => row?.denyReason === "[manual] rate_limited",
    );
    expect(blocked).toBeDefined();
  });

  it("returns 500 (and audits an error) when the cooldown claim itself throws", async () => {
    claimManualBulkRecomputeMock.mockRejectedValueOnce(
      new Error("postgres unreachable"),
    );
    const admin = { userId: 11, role: "org_admin", orgId: 7 };
    const res = await call(admin);
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      error: "Bulk health score recompute failed",
    });
    // We must not have started the recompute — the claim is the gate.
    expect(recomputeAllMock).not.toHaveBeenCalled();
    // The failed attempt is still recorded so admins reviewing a usage
    // spike see the dropped click rather than silence.
    const errored = auditInsertMock.mock.calls.find(
      ([row]: [any]) =>
        typeof row?.denyReason === "string" &&
        row.denyReason.startsWith("[manual] error="),
    );
    expect(errored).toBeDefined();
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
    getRecentBulkRecomputesMock.mockResolvedValueOnce({
      rows: [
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
      ],
      total: 2,
    });
    const res = await callRuns({ userId: 1, role: "org_admin", orgId: 7 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      runs: [
        { id: 99, triggerSource: "manual", triggeredByName: "Priya" },
        { id: 98, triggerSource: "scheduled", triggeredByName: null },
      ],
      total: 2,
    });
    // Default limit is 10 when the query string is absent; filter options
    // default to "no filter" so the existing pre-Task-#649 callers still
    // get the full newest-first stream.
    expect(getRecentBulkRecomputesMock).toHaveBeenCalledWith(7, 10, {
      from: null,
      to: null,
      failedOnly: false,
      offset: 0,
    });
  });

  it("forwards a valid limit query param to the service", async () => {
    getRecentBulkRecomputesMock.mockResolvedValueOnce({ rows: [], total: 0 });
    const res = await callRuns(
      { userId: 9, role: "super_admin", orgId: 4 },
      { limit: 25 },
    );
    expect(res.status).toBe(200);
    expect(getRecentBulkRecomputesMock).toHaveBeenCalledWith(
      4,
      25,
      expect.objectContaining({ offset: 0, failedOnly: false }),
    );
  });

  it("falls back to 10 when limit is missing or invalid", async () => {
    // A non-numeric / negative limit should not 400 the caller — the UI's
    // default of 10 is a fine answer and bouncing the request would just
    // produce a worse failure mode for a polling list.
    getRecentBulkRecomputesMock.mockResolvedValueOnce({ rows: [], total: 0 });
    const res = await callRuns(
      { userId: 1, role: "org_admin", orgId: 7 },
      { limit: "banana" as unknown as string },
    );
    expect(res.status).toBe(200);
    expect(getRecentBulkRecomputesMock).toHaveBeenCalledWith(
      7,
      10,
      expect.any(Object),
    );
  });

  it("returns an empty list when the org has no runs yet", async () => {
    getRecentBulkRecomputesMock.mockResolvedValueOnce({ rows: [], total: 0 });
    const res = await callRuns({ userId: 9, role: "super_admin", orgId: 4 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ runs: [], total: 0 });
    expect(getRecentBulkRecomputesMock).toHaveBeenCalledWith(
      4,
      10,
      expect.any(Object),
    );
  });

  // ---- Task #649 — filter knobs (date range + failed-only + paging) ----
  //
  // Customer-success leads investigating an incident need to scope past
  // the default 10-row window: "show me last week's nightly runs only" or
  // "show only runs that had failures > 0". The route accepts `from`,
  // `to`, `failedOnly`, and `offset` and forwards them verbatim to the
  // service so the same admin-gated, org-scoped query path is reused.

  it("parses ISO date range bounds and forwards them to the service", async () => {
    getRecentBulkRecomputesMock.mockResolvedValueOnce({ rows: [], total: 0 });
    const from = "2026-04-20T00:00:00.000Z";
    const to = "2026-04-27T23:59:59.999Z";
    const res = await callRuns(
      { userId: 1, role: "org_admin", orgId: 7 },
      { from, to },
    );
    expect(res.status).toBe(200);
    const [, , options] = getRecentBulkRecomputesMock.mock.calls[0];
    expect(options.from).toBeInstanceOf(Date);
    expect(options.to).toBeInstanceOf(Date);
    expect((options.from as Date).toISOString()).toBe(from);
    expect((options.to as Date).toISOString()).toBe(to);
  });

  it("silently drops invalid date filters instead of 400'ing the caller", async () => {
    // A half-typed date in the UI's filter field would otherwise bounce
    // the polling list with a noisy error toast. The service treats
    // null bounds as "no filter" and we want the same UX here.
    getRecentBulkRecomputesMock.mockResolvedValueOnce({ rows: [], total: 0 });
    const res = await callRuns(
      { userId: 1, role: "org_admin", orgId: 7 },
      { from: "not-a-date", to: "" },
    );
    expect(res.status).toBe(200);
    const [, , options] = getRecentBulkRecomputesMock.mock.calls[0];
    expect(options.from).toBeNull();
    expect(options.to).toBeNull();
  });

  it("accepts failedOnly=1 and failedOnly=true as the truthy flag", async () => {
    getRecentBulkRecomputesMock.mockResolvedValueOnce({ rows: [], total: 0 });
    const res1 = await callRuns(
      { userId: 1, role: "org_admin", orgId: 7 },
      { failedOnly: "1" },
    );
    expect(res1.status).toBe(200);
    expect(
      getRecentBulkRecomputesMock.mock.calls[0][2].failedOnly,
    ).toBe(true);

    getRecentBulkRecomputesMock.mockResolvedValueOnce({ rows: [], total: 0 });
    const res2 = await callRuns(
      { userId: 1, role: "org_admin", orgId: 7 },
      { failedOnly: "true" },
    );
    expect(res2.status).toBe(200);
    expect(
      getRecentBulkRecomputesMock.mock.calls[1][2].failedOnly,
    ).toBe(true);
  });

  it("treats any other failedOnly value as false", async () => {
    getRecentBulkRecomputesMock.mockResolvedValueOnce({ rows: [], total: 0 });
    const res = await callRuns(
      { userId: 1, role: "org_admin", orgId: 7 },
      { failedOnly: "0" },
    );
    expect(res.status).toBe(200);
    expect(
      getRecentBulkRecomputesMock.mock.calls[0][2].failedOnly,
    ).toBe(false);
  });

  it("forwards a positive offset for paging", async () => {
    getRecentBulkRecomputesMock.mockResolvedValueOnce({ rows: [], total: 47 });
    const res = await callRuns(
      { userId: 1, role: "org_admin", orgId: 7 },
      { offset: 20, limit: 10 },
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ runs: [], total: 47 });
    expect(getRecentBulkRecomputesMock).toHaveBeenCalledWith(
      7,
      10,
      expect.objectContaining({ offset: 20 }),
    );
  });

  it("clamps a negative or non-numeric offset to 0", async () => {
    getRecentBulkRecomputesMock.mockResolvedValueOnce({ rows: [], total: 0 });
    const res = await callRuns(
      { userId: 1, role: "org_admin", orgId: 7 },
      { offset: "-5" },
    );
    expect(res.status).toBe(200);
    expect(
      getRecentBulkRecomputesMock.mock.calls[0][2].offset,
    ).toBe(0);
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
// Task #587: every successful, errored, and cooldown-blocked call must
// drop a row into rbac_audit_logs with the actor's userId / orgId /
// ip, the resulting tally, and the trigger source. Without these rows
// an org admin reviewing a usage spike can't tell who pressed the
// button or whether further attempts were absorbed by the per-org
// cooldown gate.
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

  it("writes a 'denied' audit row when the cooldown blocks the second call", async () => {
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
// The nightly scheduler must drop one [scheduler] audit row *per tenant*
// it touched (Task #613) so that:
//   - admins reviewing the inspector can distinguish an AI usage spike
//     caused by automation from one caused by a human pressing the
//     button, AND
//   - org admins reviewing their own org-scoped audit feed can see the
//     scheduled run alongside any manual triggers (rows with
//     orgId = null are filtered out of the per-org view, so a single
//     global aggregate row would never reach them).
//
// We exercise the scheduler's `runHealthRecompute` directly via the
// `__testing` hook so the test does not have to wait for a real tick.
describe("CRM scheduler — bulk health-score recompute audit", () => {
  it("writes one [scheduler] audit row per org touched on a successful nightly run", async () => {
    vi.resetModules();
    auditInsertMock.mockReset();
    recomputeAllMock.mockReset();
    recomputeAllMock.mockResolvedValueOnce({
      ok: 120,
      failed: 2,
      total: 122,
      perOrg: [
        { orgId: 7, ok: 50, failed: 1, total: 51 },
        { orgId: 8, ok: 70, failed: 1, total: 71 },
      ],
    });

    const { __testing } = await import("../services/crm/crmSchedulers");
    await __testing.runHealthRecompute();

    expect(recomputeAllMock).toHaveBeenCalledTimes(1);
    // No orgId arg → the scheduler walks every tenant in one pass.
    // The mock wrapper spreads the actual argv, so a true zero-arg
    // call lands here as `[]` rather than `[undefined]` (which is the
    // shape the manual-route path produces). Asserting on `mock.calls`
    // directly keeps the two paths distinguishable.
    expect(recomputeAllMock.mock.calls[0]).toEqual([]);

    // Two perOrg slices → exactly two audit inserts, each scoped to its
    // own tenant so the org-scoped audit page surfaces them.
    expect(auditInsertMock).toHaveBeenCalledTimes(2);
    const rowOrg7 = auditInsertMock.mock.calls[0][0];
    expect(rowOrg7).toMatchObject({
      moduleKey: "crm_health",
      actionKey: "recompute_all",
      result: "allowed",
      orgId: 7,
      userId: null,
      userName: "system:crm-scheduler",
    });
    expect(rowOrg7.denyReason).toBe("[scheduler] ok=50 failed=1 total=51");

    const rowOrg8 = auditInsertMock.mock.calls[1][0];
    expect(rowOrg8).toMatchObject({
      moduleKey: "crm_health",
      actionKey: "recompute_all",
      result: "allowed",
      orgId: 8,
      userId: null,
      userName: "system:crm-scheduler",
    });
    expect(rowOrg8.denyReason).toBe("[scheduler] ok=70 failed=1 total=71");
  });

  it("writes a single null-org breadcrumb when the scheduler ticks but no orgs need recomputing", async () => {
    // Empty perOrg means the multi-org branch found no eligible
    // tenants. We still want a global breadcrumb so the admin audit
    // feed shows the scheduler is alive.
    vi.resetModules();
    auditInsertMock.mockReset();
    recomputeAllMock.mockReset();
    recomputeAllMock.mockResolvedValueOnce({
      ok: 0,
      failed: 0,
      total: 0,
      perOrg: [],
    });

    const { __testing } = await import("../services/crm/crmSchedulers");
    await __testing.runHealthRecompute();

    expect(auditInsertMock).toHaveBeenCalledTimes(1);
    const row = auditInsertMock.mock.calls[0][0];
    expect(row).toMatchObject({
      moduleKey: "crm_health",
      actionKey: "recompute_all",
      result: "allowed",
      orgId: null,
      userName: "system:crm-scheduler",
    });
    expect(row.denyReason).toBe("[scheduler] ok=0 failed=0 total=0");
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

    // The whole pass aborted before any per-org row could be written —
    // the only audit row is the global error breadcrumb.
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
