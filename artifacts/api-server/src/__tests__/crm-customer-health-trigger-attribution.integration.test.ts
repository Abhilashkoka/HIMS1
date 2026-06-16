import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest, { type SuperTest, type Test } from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Task #578 — end-to-end coverage for the trigger-attribution fields on
// GET /api/crm/customer-health. The list endpoint must:
//   1) Project `triggerSource`, `triggeredBy`, and the resolved
//      `triggeredByName` for the latest snapshot of each row, and
//   2) Honour `?triggerSource=manual|scheduled` and `?triggeredBy=<id>`
//      query params so customer-success reports can filter on them.

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__chta${process.pid}`;
const SHORT = `chta${process.pid}`.slice(0, 12);

interface CustomerHealthRow {
  accountId: number;
  triggerSource: "manual" | "scheduled" | null;
  triggeredBy: number | null;
  triggeredByName: string | null;
}
interface CustomerHealthBody { rows: CustomerHealthRow[]; total: number }

let app: Express;
let request: SuperTest<Test>;

let orgId = 0;
let branchId = 0;
let userId = 0;
let repId = 0;
let sessionId = 0;
let token = "";
let manualAccountId = 0;
let scheduledAccountId = 0;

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

  const u = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-u`}, 'x', 'CRM Tester', 'org_admin', ${branchId}, true)
    RETURNING id
  `);
  userId = Number((u.rows[0] as { id: number }).id);

  // Separate "rep" user — the one credited as having clicked Refresh.
  // Kept distinct from the caller so the test can verify name resolution
  // works for a third party, not just the request actor.
  const rep = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-rep`}, 'x', 'Priya Rep', 'csm', ${branchId}, true)
    RETURNING id
  `);
  repId = Number((rep.rows[0] as { id: number }).id);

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

  // Account A: latest snapshot is a manual refresh by `repId`.
  const acc1 = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, account_status)
    VALUES (${orgId}, ${branchId}, 'org', ${`${TAG} Manual`}, ${`${TAG}-manual`}, 'active')
    RETURNING id
  `);
  manualAccountId = Number((acc1.rows[0] as { id: number }).id);
  // Older scheduled snapshot.
  await exec(sql`
    INSERT INTO crm_account_health_scores (
      org_id, account_id, composite_score, score_grade, churn_risk, trend,
      trigger_source, triggered_by, computed_at
    )
    VALUES (${orgId}, ${manualAccountId}, 60, 'C', 'medium', 'flat',
            'scheduled', NULL, now() - interval '1 day')
  `);
  // Newer manual refresh by the rep — this is the "latest" the route should pick.
  await exec(sql`
    INSERT INTO crm_account_health_scores (
      org_id, account_id, composite_score, score_grade, churn_risk, trend,
      trigger_source, triggered_by, computed_at
    )
    VALUES (${orgId}, ${manualAccountId}, 72, 'B', 'low', 'up',
            'manual', ${repId}, now())
  `);

  // Account B: only a scheduled snapshot — triggeredBy should be null.
  const acc2 = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, account_status)
    VALUES (${orgId}, ${branchId}, 'org', ${`${TAG} Sched`}, ${`${TAG}-sched`}, 'active')
    RETURNING id
  `);
  scheduledAccountId = Number((acc2.rows[0] as { id: number }).id);
  await exec(sql`
    INSERT INTO crm_account_health_scores (
      org_id, account_id, composite_score, score_grade, churn_risk, trend,
      trigger_source, triggered_by, computed_at
    )
    VALUES (${orgId}, ${scheduledAccountId}, 80, 'A', 'low', 'flat',
            'scheduled', NULL, now())
  `);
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
    sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`,
    sql`DELETE FROM auth_users WHERE id IN (${userId}, ${repId})`,
    sql`DELETE FROM auth_branches WHERE id = ${branchId}`,
    sql`DELETE FROM auth_organizations WHERE id = ${orgId}`,
  ];
  for (const q of cleanup) {
    try { await exec(q); } catch { /* ignore per-row cleanup errors */ }
  }
}, 60000);

async function fetchRows(qs = ""): Promise<CustomerHealthBody> {
  const res = await request
    .get(`/api/crm/customer-health?limit=50${qs ? `&${qs}` : ""}`)
    .set("Authorization", `Bearer ${token}`)
    .expect(200);
  return res.body as CustomerHealthBody;
}

describe("GET /api/crm/customer-health — trigger-attribution wiring", () => {
  it("projects triggerSource, triggeredBy, and the resolved name for the latest snapshot", async () => {
    const body = await fetchRows();
    const manual = body.rows.find((r) => r.accountId === manualAccountId);
    expect(manual).toBeTruthy();
    expect(manual!.triggerSource).toBe("manual");
    expect(manual!.triggeredBy).toBe(repId);
    expect(manual!.triggeredByName).toBe("Priya Rep");

    const scheduled = body.rows.find((r) => r.accountId === scheduledAccountId);
    expect(scheduled).toBeTruthy();
    expect(scheduled!.triggerSource).toBe("scheduled");
    expect(scheduled!.triggeredBy).toBeNull();
    expect(scheduled!.triggeredByName).toBeNull();
  });

  it("filters to only manual-refresh accounts when triggerSource=manual", async () => {
    const body = await fetchRows("triggerSource=manual");
    const ids = body.rows.map((r) => r.accountId);
    expect(ids).toContain(manualAccountId);
    expect(ids).not.toContain(scheduledAccountId);
  });

  it("filters to only scheduled accounts when triggerSource=scheduled", async () => {
    const body = await fetchRows("triggerSource=scheduled");
    const ids = body.rows.map((r) => r.accountId);
    expect(ids).toContain(scheduledAccountId);
    expect(ids).not.toContain(manualAccountId);
  });

  it("filters by triggeredBy=<rep id> to surface accounts a specific rep refreshed", async () => {
    const body = await fetchRows(`triggeredBy=${repId}`);
    const ids = body.rows.map((r) => r.accountId);
    expect(ids).toEqual([manualAccountId]);
  });

  it("silently ignores invalid filter values (default list)", async () => {
    const body = await fetchRows("triggerSource=bogus&triggeredBy=not-a-number");
    const ids = body.rows.map((r) => r.accountId);
    expect(ids).toContain(manualAccountId);
    expect(ids).toContain(scheduledAccountId);
  });
});
