import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest, { type SuperTest, type Test } from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Task #700 — branch-isolation coverage for GET /api/crm/customer-health.
//
// The sibling suite (crm-customer-health-subscore-history.integration.test.ts)
// boots as `org_admin`, which hits the HQ-bypass branch in
// `branchVisibilityClause` and therefore sees every account in the org. That
// gives us no signal at all about whether the snapshot fan-out used to build
// `subScoreHistory` honours per-branch visibility for non-HQ callers.
//
// This suite seeds two accounts in two different branches (each with
// `visibility = 'branch'` and `assignedTo = NULL` so the OR-predicate
// degenerates to a pure branch_id equality), each with multiple snapshots,
// plus one `branch_admin` user per branch. It then asserts that each user's
// GET /api/crm/customer-health response contains only their own branch's
// account in `rows`, that the `subScoreHistory` payload is the per-branch
// account's series, and that the other branch's account (and its trend
// data) never leaks through.

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__chshbi${process.pid}`;
const SHORT = `chshbi${process.pid}`.slice(0, 12);

interface SubScorePoint { value: number; computedAt: string }
interface SubScoreHistory {
  usage: SubScorePoint[];
  payment: SubScorePoint[];
  support: SubScorePoint[];
  engagement: SubScorePoint[];
  nps: SubScorePoint[];
}
interface CustomerHealthRow {
  accountId: number;
  subScoreHistory: SubScoreHistory;
}
interface CustomerHealthBody { rows: CustomerHealthRow[] }

let app: Express;
let request: SuperTest<Test>;

let orgId = 0;
let branchAId = 0;
let branchBId = 0;
let userAId = 0;
let userBId = 0;
let sessionAId = 0;
let sessionBId = 0;
let tokenA = "";
let tokenB = "";
let accountAId = 0;
let accountBId = 0;

const exec = (q: ReturnType<typeof sql>) => db.execute(q);

function signToken(params: {
  userId: number;
  username: string;
  branchId: number;
  sessionId: number;
}): string {
  return jwt.sign(
    {
      userId: params.userId,
      username: params.username,
      role: "branch_admin",
      branchId: params.branchId,
      sessionId: params.sessionId,
      orgId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

beforeAll(async () => {
  app = (await import("../app")).default;
  request = supertest(app) as unknown as typeof request;

  const o = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${SHORT}, true) RETURNING id
  `);
  orgId = Number((o.rows[0] as { id: number }).id);

  const bA = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-bra`}, ${`${TAG} branch A`}, 'branch', true)
    RETURNING id
  `);
  branchAId = Number((bA.rows[0] as { id: number }).id);

  const bB = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-brb`}, ${`${TAG} branch B`}, 'branch', true)
    RETURNING id
  `);
  branchBId = Number((bB.rows[0] as { id: number }).id);

  // Non-HQ users, one per branch. `branch_admin` deliberately falls through
  // to the OR-clause path in branchVisibilityClause so the test exercises
  // the real predicate the route wires up for branch-scoped callers.
  const uA = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-ua`}, 'x', 'Branch A Admin', 'branch_admin', ${branchAId}, true)
    RETURNING id
  `);
  userAId = Number((uA.rows[0] as { id: number }).id);

  const uB = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-ub`}, 'x', 'Branch B Admin', 'branch_admin', ${branchBId}, true)
    RETURNING id
  `);
  userBId = Number((uB.rows[0] as { id: number }).id);

  const sA = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userAId}, ${branchAId}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  sessionAId = Number((sA.rows[0] as { id: number }).id);

  const sB = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userBId}, ${branchBId}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  sessionBId = Number((sB.rows[0] as { id: number }).id);

  tokenA = signToken({ userId: userAId, username: `${TAG}-ua`, branchId: branchAId, sessionId: sessionAId });
  tokenB = signToken({ userId: userBId, username: `${TAG}-ub`, branchId: branchBId, sessionId: sessionBId });

  // Both accounts use visibility='branch' and assignedTo=NULL so the only
  // surviving disjunct in branchVisibilityClause for a branch-scoped caller
  // is `branch_id = <their branch>`. If the snapshot fan-out ever skipped
  // that predicate, branch A's user would see branch B's account (and its
  // sub-score series), which is exactly the regression we're guarding.
  const accA = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, account_status)
    VALUES (${orgId}, ${branchAId}, 'branch', ${`${TAG} A-only`}, ${`${TAG}-a-only`}, 'active')
    RETURNING id
  `);
  accountAId = Number((accA.rows[0] as { id: number }).id);

  const accB = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, account_status)
    VALUES (${orgId}, ${branchBId}, 'branch', ${`${TAG} B-only`}, ${`${TAG}-b-only`}, 'active')
    RETURNING id
  `);
  accountBId = Number((accB.rows[0] as { id: number }).id);

  // Per-branch sub-score values are intentionally disjoint (A: 11/22/33,
  // B: 77/88/99) so an assertion on the returned series can prove the row
  // belongs to the requester's branch and not just that the right account
  // id came back.
  for (const point of [
    { payment: 11, daysAgo: 21 },
    { payment: 22, daysAgo: 14 },
    { payment: 33, daysAgo: 0 },
  ]) {
    await exec(sql`
      INSERT INTO crm_account_health_scores (
        org_id, account_id,
        usage_score, payment_score, support_score, engagement_score, nps_score,
        composite_score, score_grade, churn_risk, trend, ai_summary, computed_at
      )
      VALUES (
        ${orgId}, ${accountAId},
        70, ${point.payment}, 65, 60, 55,
        ${point.payment}, 'B', 'low', 'flat', NULL,
        now() - (${point.daysAgo} || ' days')::interval
      )
    `);
  }
  for (const point of [
    { payment: 77, daysAgo: 21 },
    { payment: 88, daysAgo: 14 },
    { payment: 99, daysAgo: 0 },
  ]) {
    await exec(sql`
      INSERT INTO crm_account_health_scores (
        org_id, account_id,
        usage_score, payment_score, support_score, engagement_score, nps_score,
        composite_score, score_grade, churn_risk, trend, ai_summary, computed_at
      )
      VALUES (
        ${orgId}, ${accountBId},
        70, ${point.payment}, 65, 60, 55,
        ${point.payment}, 'B', 'low', 'flat', NULL,
        now() - (${point.daysAgo} || ' days')::interval
      )
    `);
  }
}, 60000);

afterAll(async () => {
  const cleanup = [
    sql`DELETE FROM crm_account_health_scores WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_accounts WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_pipeline_stages WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_pipelines WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_email_templates WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_teams WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_lead_sources WHERE org_id = ${orgId}`,
    sql`DELETE FROM auth_sessions WHERE id IN (${sessionAId}, ${sessionBId})`,
    sql`DELETE FROM auth_users WHERE id IN (${userAId}, ${userBId})`,
    sql`DELETE FROM auth_branches WHERE id IN (${branchAId}, ${branchBId})`,
    sql`DELETE FROM auth_organizations WHERE id = ${orgId}`,
  ];
  for (const q of cleanup) {
    try { await exec(q); } catch { /* ignore per-row cleanup errors */ }
  }
}, 60000);

async function fetchRowsAs(token: string): Promise<CustomerHealthRow[]> {
  const res = await request
    .get("/api/crm/customer-health?limit=50")
    .set("Authorization", `Bearer ${token}`)
    .expect(200);
  return (res.body as CustomerHealthBody).rows;
}

describe("GET /api/crm/customer-health — branch isolation for subScoreHistory", () => {
  it("returns only branch A's account (with its own sub-score series) to a branch A user", async () => {
    const rows = await fetchRowsAs(tokenA);
    const ourIds = rows.map((r) => r.accountId);

    expect(ourIds).toContain(accountAId);
    expect(ourIds).not.toContain(accountBId);

    const mine = rows.find((r) => r.accountId === accountAId)!;
    expect(mine.subScoreHistory.payment.map((p) => p.value)).toEqual([11, 22, 33]);
    // Defence-in-depth: nothing from branch B's disjoint series should be
    // visible inside branch A's snapshot payload.
    const allValues = [
      ...mine.subScoreHistory.usage,
      ...mine.subScoreHistory.payment,
      ...mine.subScoreHistory.support,
      ...mine.subScoreHistory.engagement,
      ...mine.subScoreHistory.nps,
    ].map((p) => p.value);
    for (const leaked of [77, 88, 99]) {
      expect(allValues).not.toContain(leaked);
    }
  });

  it("returns only branch B's account (with its own sub-score series) to a branch B user", async () => {
    const rows = await fetchRowsAs(tokenB);
    const ourIds = rows.map((r) => r.accountId);

    expect(ourIds).toContain(accountBId);
    expect(ourIds).not.toContain(accountAId);

    const mine = rows.find((r) => r.accountId === accountBId)!;
    expect(mine.subScoreHistory.payment.map((p) => p.value)).toEqual([77, 88, 99]);
    const allValues = [
      ...mine.subScoreHistory.usage,
      ...mine.subScoreHistory.payment,
      ...mine.subScoreHistory.support,
      ...mine.subScoreHistory.engagement,
      ...mine.subScoreHistory.nps,
    ].map((p) => p.value);
    for (const leaked of [11, 22, 33]) {
      expect(allValues).not.toContain(leaked);
    }
  });
});
