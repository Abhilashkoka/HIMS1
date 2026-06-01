import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__findigest148__${process.pid}`;
const SHORT = `f148-${process.pid}`.slice(0, 20);
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

interface ExecResult<T = Record<string, unknown>> { rows: T[] }
async function exec<T = Record<string, unknown>>(q: ReturnType<typeof sql>): Promise<ExecResult<T>> {
  return (await db.execute(q)) as unknown as ExecResult<T>;
}

let orgId = 0;
let otherOrgId = 0;
let branchId = 0;
let otherBranchId = 0;
let crossOrgBranchId = 0;
let adminUserId = 0;
let adminToken = "";
let viewerUserId = 0;
let viewerToken = "";
let financeUserId = 0;
let financeToken = "";

const PERIOD_OLD = `${TAG}-2026-W17`;
const PERIOD_NEW = `${TAG}-2026-W18`;
const PERIOD_OTHER_BRANCH = `${TAG}-2026-W18-other`;
const PERIOD_CROSS_ORG = `${TAG}-2026-W18-x`;

function makeToken(userId: number, sessionId: number, username: string, role: string, oId: number, bId: number | null) {
  return jwt.sign(
    { userId, username, role, branchId: bId, sessionId, orgId: oId },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  // Force-create the log table by calling the helper once.
  const svc = await import("../services/finance-override-digest");
  await svc.listFinanceOverrideDigestLog({ orgId: null, branchScope: null, limit: 1 });

  const o = await exec<{ id: number }>(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${SHORT}, true) RETURNING id
  `);
  orgId = Number(o.rows[0]!.id);

  const o2 = await exec<{ id: number }>(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-other-org`}, ${`${SHORT}-x`.slice(0, 20)}, true) RETURNING id
  `);
  otherOrgId = Number(o2.rows[0]!.id);

  const b = await exec<{ id: number }>(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`br1-${process.pid}`.slice(0, 20)}, ${`${TAG} branch one`}, 'branch', true) RETURNING id
  `);
  branchId = Number(b.rows[0]!.id);

  const b2 = await exec<{ id: number }>(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`br2-${process.pid}`.slice(0, 20)}, ${`${TAG} branch two`}, 'branch', true) RETURNING id
  `);
  otherBranchId = Number(b2.rows[0]!.id);

  const b3 = await exec<{ id: number }>(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${otherOrgId}, ${`br3-${process.pid}`.slice(0, 20)}, ${`${TAG} cross-org branch`}, 'branch', true) RETURNING id
  `);
  crossOrgBranchId = Number(b3.rows[0]!.id);

  // Org admin user (org-wide branch scope)
  const ua = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-adm`}, 'x', ${`${TAG}-adm`}, 'org_admin', NULL, true) RETURNING id
  `);
  adminUserId = Number(ua.rows[0]!.id);
  const sa = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminToken = makeToken(adminUserId, Number(sa.rows[0]!.id), `${TAG}-adm`, "org_admin", orgId, null);

  // Finance manager (RBAC view permission via legacy role mapping; org-wide)
  const uf = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-fin`}, 'x', ${`${TAG}-fin`}, 'finance_manager', NULL, true) RETURNING id
  `);
  financeUserId = Number(uf.rows[0]!.id);
  const sf = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${financeUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  financeToken = makeToken(financeUserId, Number(sf.rows[0]!.id), `${TAG}-fin`, "finance_manager", orgId, null);

  // Doctor (no finance "view" RBAC, no admin role) → 403 path
  const uv = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-doc`}, 'x', ${`${TAG}-doc`}, 'doctor', ${branchId}, true) RETURNING id
  `);
  viewerUserId = Number(uv.rows[0]!.id);
  const sv = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${viewerUserId}, ${branchId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  viewerToken = makeToken(viewerUserId, Number(sv.rows[0]!.id), `${TAG}-doc`, "doctor", orgId, branchId);

  await exec(sql`
    DELETE FROM finance_override_digest_log
     WHERE branch_id IN (${branchId}, ${otherBranchId}, ${crossOrgBranchId})
  `);

  // Use future sent_at offsets so these rows remain newest globally
  // even if other tests run in the same vitest worker.
  await exec(sql`
    INSERT INTO finance_override_digest_log
      (branch_id, period_id, override_count, total_amount, recipient_count, status, sent_at)
    VALUES
      (${branchId}, ${PERIOD_OLD}, 3, 12345.67, 2, 'sent',
       NOW() + interval '1 hour'),
      (${branchId}, ${PERIOD_NEW}, 0, 0, 0, 'skipped_no_overrides',
       NOW() + interval '2 hours'),
      (${otherBranchId}, ${PERIOD_OTHER_BRANCH}, 5, 99999.99, 4, 'sent',
       NOW() + interval '3 hours'),
      (${crossOrgBranchId}, ${PERIOD_CROSS_ORG}, 1, 1.00, 1, 'sent',
       NOW() + interval '4 hours')
  `);
});

afterAll(async () => {
  try {
    await exec(sql`
      DELETE FROM finance_override_digest_log
       WHERE branch_id IN (${branchId}, ${otherBranchId}, ${crossOrgBranchId})
    `);
    for (const uid of [viewerUserId, financeUserId, adminUserId]) {
      if (uid) {
        await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${uid}`);
        await exec(sql`DELETE FROM auth_users WHERE id = ${uid}`);
      }
    }
    if (branchId) await exec(sql`DELETE FROM auth_branches WHERE id IN (${branchId}, ${otherBranchId}, ${crossOrgBranchId})`);
    if (orgId) await exec(sql`DELETE FROM auth_organizations WHERE id IN (${orgId}, ${otherOrgId})`);
  } catch { /* best-effort */ }
});

interface LogEntry {
  branchId: number;
  branchName: string | null;
  branchCode: string | null;
  periodId: string;
  status: string;
  overrideCount: number;
  totalAmount: number;
  recipientCount: number;
  sentAt: string;
}

describe("GET /api/finance/override-digest-log", () => {
  it("returns this-org rows newest first with branch name and the documented wire shape", async () => {
    const res = await request()
      .get("/api/finance/override-digest-log?limit=200")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.entries)).toBe(true);
    const entries: LogEntry[] = res.body.entries;
    const ours = entries.filter(e => [branchId, otherBranchId].includes(e.branchId));
    expect(ours).toHaveLength(3);

    // Cross-org row must NOT appear via the org filter.
    expect(entries.find(e => e.branchId === crossOrgBranchId)).toBeUndefined();

    // Newest first: other-branch (now+3h) > branch+W18 (now+2h) > branch+W17 (now+1h)
    const idxOtherBranch = ours.findIndex(e => e.periodId === PERIOD_OTHER_BRANCH);
    const idxNew = ours.findIndex(e => e.periodId === PERIOD_NEW);
    const idxOld = ours.findIndex(e => e.periodId === PERIOD_OLD);
    expect(idxOtherBranch).toBeLessThan(idxNew);
    expect(idxNew).toBeLessThan(idxOld);

    const old = ours.find(e => e.periodId === PERIOD_OLD)!;
    expect(old.branchId).toBe(branchId);
    expect(old.branchName).toBe(`${TAG} branch one`);
    expect(old.branchCode).toBe(`br1-${process.pid}`.slice(0, 20));
    expect(old.status).toBe("sent");
    expect(old.overrideCount).toBe(3);
    expect(old.totalAmount).toBeCloseTo(12345.67, 2);
    expect(old.recipientCount).toBe(2);
    expect(typeof old.sentAt).toBe("string");
    expect(Number.isFinite(new Date(old.sentAt).getTime())).toBe(true);

    const skipped = ours.find(e => e.periodId === PERIOD_NEW)!;
    expect(skipped.status).toBe("skipped_no_overrides");
    expect(skipped.overrideCount).toBe(0);
  });

  it("filters by branch_id when allowed", async () => {
    const res = await request()
      .get(`/api/finance/override-digest-log?branch_id=${branchId}&limit=200`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const entries: LogEntry[] = res.body.entries;
    const ours = entries.filter(e => [branchId, otherBranchId].includes(e.branchId));
    expect(ours).toHaveLength(2);
    expect(ours.every(e => e.branchId === branchId)).toBe(true);
  });

  it("rejects an invalid branch_id with 400", async () => {
    const res = await request()
      .get(`/api/finance/override-digest-log?branch_id=notanumber`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(400);
  });

  it("respects from_date / to_date on sent_at", async () => {
    // Today should still match all four +Nh future rows; tomorrow's date
    // window should skip rows whose sent_at is more than 24h out.
    const today = new Date().toISOString().slice(0, 10);
    const all = await request()
      .get(`/api/finance/override-digest-log?from_date=${today}&to_date=${today}&limit=200`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(all.status).toBe(200);
    const ours = (all.body.entries as LogEntry[]).filter(
      e => [branchId, otherBranchId].includes(e.branchId),
    );
    expect(ours.length).toBeGreaterThanOrEqual(1);

    // A from_date strictly in the future excludes everything.
    const fut = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const none = await request()
      .get(`/api/finance/override-digest-log?from_date=${fut}&limit=200`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(none.status).toBe(200);
    const oursFut = (none.body.entries as LogEntry[]).filter(
      e => [branchId, otherBranchId].includes(e.branchId),
    );
    expect(oursFut).toHaveLength(0);
  });

  it("clamps the limit and falls back to a safe default", async () => {
    const huge = await request()
      .get(`/api/finance/override-digest-log?limit=999999`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(huge.status).toBe(200);
    expect((huge.body.entries as LogEntry[]).length).toBeLessThanOrEqual(200);

    for (const q of ["abc", "-5", "0"]) {
      const r = await request()
        .get(`/api/finance/override-digest-log?limit=${q}`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(r.status).toBe(200);
      expect((r.body.entries as LogEntry[]).length).toBeLessThanOrEqual(50);
    }
  });

  it("rejects unauthenticated callers with 401", async () => {
    const res = await request().get("/api/finance/override-digest-log");
    expect(res.status).toBe(401);
    expect(res.body?.entries).toBeUndefined();
  });
});

describe("POST /api/finance/override-digest-log/send-now", () => {
  it("rejects non-admins with 403", async () => {
    const res = await request()
      .post("/api/finance/override-digest-log/send-now")
      .set("Authorization", `Bearer ${financeToken}`);
    expect(res.status).toBe(403);
  });

  it("rejects unauthenticated callers with 401", async () => {
    const res = await request().post("/api/finance/override-digest-log/send-now");
    expect(res.status).toBe(401);
  });

  it("admin trigger returns a results array", async () => {
    const res = await request()
      .post("/api/finance/override-digest-log/send-now")
      .set("Authorization", `Bearer ${adminToken}`);
    // The digest service walks every active branch and may decide to
    // skip (no overrides / no recipients / email disabled). What we
    // assert here is just the contract: 200 + an array.
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.results)).toBe(true);
  });

  it("admin resend for a single branch_id runs only that branch", async () => {
    const res = await request()
      .post("/api/finance/override-digest-log/send-now")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ branch_id: branchId });
    expect(res.status).toBe(200);
    const results: Array<{ branchId: number }> = res.body.results;
    expect(Array.isArray(results)).toBe(true);
    // Exactly one active branch matched, and it is the one requested.
    expect(results).toHaveLength(1);
    expect(results[0]!.branchId).toBe(branchId);
  });

  it("a single-branch resend persists a current-period row and refreshes it in place on repeat", async () => {
    // Read the branch's current-period (real ISO-week "W-…") rows before the
    // resend. The seed rows above use synthetic TAG-prefixed period ids, so a
    // forced resend lands on a distinct, real period row that we can isolate.
    async function currentPeriodRows() {
      const r = await exec<{ period_id: string; status: string; sent_at: Date }>(sql`
        SELECT period_id, status, sent_at
          FROM finance_override_digest_log
         WHERE branch_id = ${branchId} AND period_id LIKE 'W-%'
         ORDER BY sent_at DESC
      `);
      return r.rows;
    }

    const first = await request()
      .post("/api/finance/override-digest-log/send-now")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ branch_id: branchId });
    expect(first.status).toBe(200);

    const afterFirst = await currentPeriodRows();
    // Exactly one real current-period row for this branch was recorded.
    expect(afterFirst).toHaveLength(1);
    const firstSentAt = new Date(afterFirst[0]!.sent_at).getTime();
    const periodId = afterFirst[0]!.period_id;

    // Resend again — the forced run must upsert-UPDATE the same (branch, period)
    // row in place (refreshing sent_at) rather than inserting a duplicate.
    await new Promise(r => setTimeout(r, 1100));
    const second = await request()
      .post("/api/finance/override-digest-log/send-now")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ branch_id: branchId });
    expect(second.status).toBe(200);

    const afterSecond = await currentPeriodRows();
    // Still exactly one row for the period — updated, not duplicated.
    expect(afterSecond).toHaveLength(1);
    expect(afterSecond[0]!.period_id).toBe(periodId);
    expect(new Date(afterSecond[0]!.sent_at).getTime()).toBeGreaterThan(firstSentAt);
  });

  it("rejects an invalid branch_id with 400", async () => {
    const res = await request()
      .post("/api/finance/override-digest-log/send-now")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ branch_id: "notanumber" });
    expect(res.status).toBe(400);
  });

  it("rejects a branch_id outside the caller's org/branch scope with 403", async () => {
    const res = await request()
      .post("/api/finance/override-digest-log/send-now")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ branch_id: crossOrgBranchId });
    expect(res.status).toBe(403);
  });
});
