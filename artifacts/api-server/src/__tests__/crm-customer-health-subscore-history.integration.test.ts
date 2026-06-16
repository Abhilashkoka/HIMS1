import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest, { type SuperTest, type Test } from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Task #674 — end-to-end coverage for the per-dimension trailing-snapshot
// field on GET /api/crm/customer-health. The helper itself is unit-tested
// in crm-customer-health-subscore-history.test.ts; this suite covers the
// route plumbing (the bulk snapshot fan-out + JSON serialisation).

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__chsh${process.pid}`;
const SHORT = `chsh${process.pid}`.slice(0, 12);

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
let branchId = 0;
let userId = 0;
let sessionId = 0;
let token = "";
let multiSnapshotAccountId = 0;
let singleNullAccountId = 0;
let singleNonNullAccountId = 0;

const exec = (q: ReturnType<typeof sql>) => db.execute(q);

beforeAll(async () => {
  app = (await import("../app")).default;
  request = supertest(app) as unknown as typeof request;

  const o = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${SHORT}, true) RETURNING id
  `);
  orgId = Number((o.rows[0] as { id: number }).id);

  const b = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true)
    RETURNING id
  `);
  branchId = Number((b.rows[0] as { id: number }).id);

  // org_admin gets the branch-visibility HQ bypass so the route returns
  // every seeded account regardless of the branch they were created under.
  const u = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-u`}, 'x', 'CRM Tester', 'org_admin', ${branchId}, true)
    RETURNING id
  `);
  userId = Number((u.rows[0] as { id: number }).id);

  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  sessionId = Number((s.rows[0] as { id: number }).id);

  token = jwt.sign(
    { userId, username: `${TAG}-u`, role: "org_admin", branchId, sessionId, orgId },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // Account A: 4 weekly snapshots, oldest → newest payment 10/20/30/40.
  const acc1 = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, account_status)
    VALUES (${orgId}, ${branchId}, 'org', ${`${TAG} Multi`}, ${`${TAG}-multi`}, 'active')
    RETURNING id
  `);
  multiSnapshotAccountId = Number((acc1.rows[0] as { id: number }).id);
  for (const point of [
    { payment: 10, daysAgo: 28 },
    { payment: 20, daysAgo: 21 },
    { payment: 30, daysAgo: 14 },
    { payment: 40, daysAgo: 0 },
  ]) {
    await exec(sql`
      INSERT INTO crm_account_health_scores (
        org_id, account_id,
        usage_score, payment_score, support_score, engagement_score, nps_score,
        composite_score, score_grade, churn_risk, trend, ai_summary, computed_at
      )
      VALUES (
        ${orgId}, ${multiSnapshotAccountId},
        70, ${point.payment}, 65, 60, 55,
        ${point.payment}, 'B', 'low', 'flat', NULL,
        now() - (${point.daysAgo} || ' days')::interval
      )
    `);
  }

  // Account B: single snapshot with all sub-scores NULL → empty per-dim
  // arrays per the helper contract (null-value filtering).
  const acc2 = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, account_status)
    VALUES (${orgId}, ${branchId}, 'org', ${`${TAG} Solo-null`}, ${`${TAG}-solo-null`}, 'active')
    RETURNING id
  `);
  singleNullAccountId = Number((acc2.rows[0] as { id: number }).id);
  await exec(sql`
    INSERT INTO crm_account_health_scores (
      org_id, account_id,
      usage_score, payment_score, support_score, engagement_score, nps_score,
      composite_score, score_grade, churn_risk, trend, ai_summary, computed_at
    )
    VALUES (
      ${orgId}, ${singleNullAccountId},
      NULL, NULL, NULL, NULL, NULL,
      NULL, NULL, NULL, NULL, NULL,
      now()
    )
  `);

  // Account C: single snapshot with non-null sub-scores. The helper
  // intentionally returns a 1-element series here — the dashboard, not
  // the API, decides whether 1 point is enough to render a sparkline.
  // Pinning this contract keeps a future "drop accounts with <2
  // snapshots" change from silently breaking the response shape.
  const acc3 = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, account_status)
    VALUES (${orgId}, ${branchId}, 'org', ${`${TAG} Solo-nn`}, ${`${TAG}-solo-nn`}, 'active')
    RETURNING id
  `);
  singleNonNullAccountId = Number((acc3.rows[0] as { id: number }).id);
  await exec(sql`
    INSERT INTO crm_account_health_scores (
      org_id, account_id,
      usage_score, payment_score, support_score, engagement_score, nps_score,
      composite_score, score_grade, churn_risk, trend, ai_summary, computed_at
    )
    VALUES (
      ${orgId}, ${singleNonNullAccountId},
      82, 50, 73, 64, 71,
      68, 'B', 'low', 'flat', NULL,
      now()
    )
  `);
}, 60000);

afterAll(async () => {
  // Tear down in dependency order. The CRM auto-seed middleware
  // bootstraps default rows in crm_pipelines / crm_pipeline_stages /
  // crm_email_templates / crm_teams / crm_lead_sources for the tenant
  // — those FK back to the org and must be cleared before the org row
  // can go. We deliberately do NOT close the shared db pool here:
  // vitest runs API tests in a single fork, so other suites share it.
  const cleanup = [
    sql`DELETE FROM crm_account_health_scores WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_accounts WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_pipeline_stages WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_pipelines WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_email_templates WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_teams WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_lead_sources WHERE org_id = ${orgId}`,
    sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`,
    sql`DELETE FROM auth_users WHERE id = ${userId}`,
    sql`DELETE FROM auth_branches WHERE id = ${branchId}`,
    sql`DELETE FROM auth_organizations WHERE id = ${orgId}`,
  ];
  for (const q of cleanup) {
    try { await exec(q); } catch { /* ignore per-row cleanup errors */ }
  }
}, 60000);

async function fetchRows(): Promise<CustomerHealthRow[]> {
  const res = await request
    .get("/api/crm/customer-health?limit=50")
    .set("Authorization", `Bearer ${token}`)
    .expect(200);
  return (res.body as CustomerHealthBody).rows;
}

describe("GET /api/crm/customer-health — subScoreHistory wiring", () => {
  it("ships a 4-point oldest→newest payment series for an account with 4 snapshots", async () => {
    const rows = await fetchRows();
    const multi = rows.find((r) => r.accountId === multiSnapshotAccountId);
    expect(multi, "multi-snapshot account should appear in /customer-health rows").toBeTruthy();

    expect(multi!.subScoreHistory.payment.map((p) => p.value)).toEqual([10, 20, 30, 40]);

    // computedAt round-trips as ISO strings, oldest → newest, so Recharts
    // can plot left-to-right without the dashboard having to re-sort.
    const computedAts = multi!.subScoreHistory.payment.map((p) => p.computedAt);
    for (const t of computedAts) expect(typeof t).toBe("string");
    expect(computedAts).toEqual(computedAts.slice().sort());
  });

  it("ships empty per-dimension lists for an account whose only snapshot has all-null sub-scores", async () => {
    const rows = await fetchRows();
    const solo = rows.find((r) => r.accountId === singleNullAccountId);
    expect(solo, "single-snapshot/all-null account should still appear in rows").toBeTruthy();

    expect(solo!.subScoreHistory.usage).toEqual([]);
    expect(solo!.subScoreHistory.payment).toEqual([]);
    expect(solo!.subScoreHistory.support).toEqual([]);
    expect(solo!.subScoreHistory.engagement).toEqual([]);
    expect(solo!.subScoreHistory.nps).toEqual([]);
  });

  it("ships single-element per-dimension lists for an account with one non-null snapshot", async () => {
    // Pins the helper contract so a future "require ≥2 snapshots" change
    // can't silently flip this row to empty arrays.
    const rows = await fetchRows();
    const solo = rows.find((r) => r.accountId === singleNonNullAccountId);
    expect(solo, "single-snapshot/non-null account should appear in rows").toBeTruthy();

    expect(solo!.subScoreHistory.usage.map((p) => p.value)).toEqual([82]);
    expect(solo!.subScoreHistory.payment.map((p) => p.value)).toEqual([50]);
    expect(solo!.subScoreHistory.support.map((p) => p.value)).toEqual([73]);
    expect(solo!.subScoreHistory.engagement.map((p) => p.value)).toEqual([64]);
    expect(solo!.subScoreHistory.nps.map((p) => p.value)).toEqual([71]);
  });
});
