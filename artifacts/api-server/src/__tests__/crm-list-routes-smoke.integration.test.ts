import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Task #686 — API-level smoke coverage for the CRM list routes.
//
// The customer-health route had been shipping a SQL query that Postgres
// rejected with "aggregate functions are not allowed in WHERE", but the
// existing 9-test unit suite only exercised the pure JS helper
// (`buildPreviousSnapshotMap`) and never actually executed the query.
// The bug stayed invisible until an end-to-end test seeded real rows
// and loaded the page in a browser.
//
// This file seeds a minimal org + branch + user + sample rows into the
// test database and asserts that each list endpoint returns HTTP 200
// with the seeded record present in `rows`. That alone catches any
// SQL-level regression (invalid GREATEST/aggregate usage, bad joins,
// missing columns, etc.) in CI long before the browser layer notices.

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__crmls${process.pid}`;
const SHORT = `crmls${process.pid}`.slice(0, 12);

let app: Express;
let request: ReturnType<typeof supertest>;

let orgId = 0;
let branchId = 0;
let userId = 0;
let sessionId = 0;
let token = "";
let accountId = 0;
let leadId = 0;
let pipelineId = 0;
let stageId = 0;
let dealId = 0;

const exec = (q: ReturnType<typeof sql>) => db.execute(q);

beforeAll(async () => {
  app = (await import("../app")).default;
  request = supertest(app);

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
    VALUES (${orgId}, ${`${TAG}-u`}, 'x', 'CRM List Tester', 'org_admin', ${branchId}, true)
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

  // One account, one health snapshot — enough for /customer-health to
  // execute its full latest-snapshot + previous-snapshot join.
  const acc = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, account_status)
    VALUES (${orgId}, ${branchId}, 'org', ${`${TAG} Acme Co`}, ${`${TAG}-acc`}, 'active')
    RETURNING id
  `);
  accountId = Number((acc.rows[0] as { id: number }).id);

  await exec(sql`
    INSERT INTO crm_account_health_scores (
      org_id, account_id,
      usage_score, payment_score, support_score, engagement_score, nps_score,
      composite_score, score_grade, churn_risk, trend, computed_at
    )
    VALUES (
      ${orgId}, ${accountId},
      80, 80, 80, 80, 80,
      80, 'A', 'low', 'flat', now()
    )
  `);

  const lead = await exec(sql`
    INSERT INTO crm_leads (org_id, branch_id, visibility, lead_name, company_name, lead_status)
    VALUES (${orgId}, ${branchId}, 'org', ${`${TAG} Lead`}, ${`${TAG} Co`}, 'new')
    RETURNING id
  `);
  leadId = Number((lead.rows[0] as { id: number }).id);

  const pipe = await exec(sql`
    INSERT INTO crm_pipelines (org_id, pipeline_name, is_default, is_active)
    VALUES (${orgId}, ${`${TAG} Pipeline`}, true, true)
    RETURNING id
  `);
  pipelineId = Number((pipe.rows[0] as { id: number }).id);

  const stage = await exec(sql`
    INSERT INTO crm_pipeline_stages (pipeline_id, org_id, stage_name, stage_key, display_order)
    VALUES (${pipelineId}, ${orgId}, 'Qualification', ${`${TAG}-stg`}, 1)
    RETURNING id
  `);
  stageId = Number((stage.rows[0] as { id: number }).id);

  const deal = await exec(sql`
    INSERT INTO crm_deals (
      org_id, branch_id, visibility,
      account_id, pipeline_id, stage_id, deal_name, deal_status, assigned_to
    )
    VALUES (
      ${orgId}, ${branchId}, 'org',
      ${accountId}, ${pipelineId}, ${stageId}, ${`${TAG} Deal`}, 'open', ${userId}
    )
    RETURNING id
  `);
  dealId = Number((deal.rows[0] as { id: number }).id);
}, 60000);

afterAll(async () => {
  const cleanup = [
    sql`DELETE FROM crm_deals WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_pipeline_stages WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_pipelines WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_leads WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_account_health_scores WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_accounts WHERE org_id = ${orgId}`,
    sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`,
    sql`DELETE FROM auth_users WHERE id = ${userId}`,
    sql`DELETE FROM auth_branches WHERE id = ${branchId}`,
    sql`DELETE FROM auth_organizations WHERE id = ${orgId}`,
  ];
  for (const q of cleanup) {
    try { await exec(q); } catch { /* ignore per-row cleanup errors */ }
  }
}, 60000);

describe("CRM list routes — DB-level smoke tests", () => {
  it("GET /api/crm/customer-health returns 200 with the seeded account", async () => {
    // This is the regression the task was filed for: the route previously
    // shipped GREATEST(...) inside a WHERE clause that referenced an aggregate,
    // and Postgres rejected the entire query.
    const res = await request
      .get("/api/crm/customer-health")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.rows)).toBe(true);
    const ids = (res.body.rows as Array<{ accountId: number | string }>)
      .map((r) => Number(r.accountId));
    expect(ids).toContain(accountId);
  });

  it("GET /api/crm/leads returns 200 with the seeded lead", async () => {
    const res = await request
      .get("/api/crm/leads")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.rows)).toBe(true);
    const ids = (res.body.rows as Array<{ id: number | string }>)
      .map((r) => Number(r.id));
    expect(ids).toContain(leadId);
  });

  it("GET /api/crm/deals returns 200 with the seeded deal", async () => {
    const res = await request
      .get("/api/crm/deals")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.rows)).toBe(true);
    const ids = (res.body.rows as Array<{ id: number | string }>)
      .map((r) => Number(r.id));
    expect(ids).toContain(dealId);
  });
});
