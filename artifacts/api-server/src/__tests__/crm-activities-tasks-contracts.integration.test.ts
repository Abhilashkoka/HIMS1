import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest, { type SuperTest, type Test } from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * End-to-end integration coverage for the new CRM endpoints under
 * `/api/crm/{activities,tasks,contracts}` (Task #583).
 *
 * Why this exists:
 *   - The new endpoints were exercised manually only. This suite locks
 *     the wire contract — CRUD on each resource, the "mark complete"
 *     action on tasks, and the status-flip soft-delete semantics that
 *     differ per entity (activities = hard delete; tasks/contracts =
 *     flip status to "cancelled").
 *   - A multi-org fixture (org A and org B) proves a caller from org A
 *     cannot read, update, or delete a row that belongs to org B — the
 *     branch/visibility helpers in the service layer short-circuit to
 *     "not found" rather than 200/empty, which is the contract the UI
 *     relies on.
 *   - FK validation: a request body that references an account from
 *     another org must be rejected at the route boundary with 400,
 *     never persisted with a cross-tenant link.
 *
 * The schedulers/notifications side-effects of these tables are covered
 * by separate suites (`crm-followup-digest.integration.test.ts` for the
 * overdue digest, etc.). Here we only assert on the synchronous wire
 * shape.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__crmatcN${process.pid}`;
const SHORT_A = `cAA${process.pid}`.slice(0, 12);
const SHORT_B = `cBB${process.pid}`.slice(0, 12);

let app: Express;
let request: SuperTest<Test>;

interface OrgFixture {
  orgId: number;
  branchId: number;
  userId: number;
  sessionId: number;
  token: string;
  accountId: number;
}

let A: OrgFixture;
let B: OrgFixture;

const exec = (q: ReturnType<typeof sql>) => db.execute(q);

async function seedOrg(label: string, shortCode: string): Promise<OrgFixture> {
  const o = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-${label}-org`}, ${shortCode}, true) RETURNING id
  `);
  const orgId = Number((o.rows[0] as { id: number }).id);

  const b = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-${label}-br`}, ${`${TAG} ${label} branch`}, 'branch', true)
    RETURNING id
  `);
  const branchId = Number((b.rows[0] as { id: number }).id);

  const u = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-${label}-u`}, 'x', ${`CRM ${label} Tester`}, 'org_admin', ${branchId}, true)
    RETURNING id
  `);
  const userId = Number((u.rows[0] as { id: number }).id);

  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  const sessionId = Number((s.rows[0] as { id: number }).id);

  const token = jwt.sign(
    { userId, username: `${TAG}-${label}-u`, role: "org_admin", branchId, sessionId, orgId },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // A backing account so we can populate the accountId FK on
  // tasks/contracts/activities. account_name is the only NOT NULL beyond
  // org/branch/system defaults; visibility='org' keeps the row inside the
  // non-HQ branch user's visibility window even though our seeded actor
  // is org_admin (HQ-tier) and bypasses the filter anyway.
  const acc = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, account_status)
    VALUES (${orgId}, ${branchId}, 'org', ${`${TAG} ${label} Co`}, ${`${TAG}-${label}-acct`}, 'active')
    RETURNING id
  `);
  const accountId = Number((acc.rows[0] as { id: number }).id);

  return { orgId, branchId, userId, sessionId, token, accountId };
}

beforeAll(async () => {
  app = (await import("../app")).default;
  request = supertest(app) as unknown as typeof request;

  A = await seedOrg("A", SHORT_A);
  B = await seedOrg("B", SHORT_B);
}, 60000);

afterAll(async () => {
  // Order matters: child tables (activities/tasks/contracts) reference
  // accounts which reference orgs/branches/users; sessions reference
  // users; everything bottoms out at orgs.
  for (const f of [A, B]) {
    if (!f) continue;
    const cleanup = [
      sql`DELETE FROM crm_contracts WHERE org_id = ${f.orgId}`,
      sql`DELETE FROM crm_tasks WHERE org_id = ${f.orgId}`,
      sql`DELETE FROM crm_activities WHERE org_id = ${f.orgId}`,
      sql`DELETE FROM crm_accounts WHERE org_id = ${f.orgId}`,
      sql`DELETE FROM crm_pipeline_stages WHERE org_id = ${f.orgId}`,
      sql`DELETE FROM crm_pipelines WHERE org_id = ${f.orgId}`,
      sql`DELETE FROM crm_email_templates WHERE org_id = ${f.orgId}`,
      sql`DELETE FROM crm_teams WHERE org_id = ${f.orgId}`,
      sql`DELETE FROM crm_lead_sources WHERE org_id = ${f.orgId}`,
      sql`DELETE FROM auth_sessions WHERE id = ${f.sessionId}`,
      sql`DELETE FROM auth_users WHERE id = ${f.userId}`,
      sql`DELETE FROM auth_branches WHERE id = ${f.branchId}`,
      sql`DELETE FROM auth_organizations WHERE id = ${f.orgId}`,
    ];
    for (const q of cleanup) {
      try { await exec(q); } catch { /* best-effort per-row cleanup */ }
    }
  }
});

// ---------------------------------------------------------------------------
// ACTIVITIES — hard-delete semantics (no `deleted_at` on crm_activities)
// ---------------------------------------------------------------------------

describe("/api/crm/activities", () => {
  it("supports the full create / list / get / update / delete lifecycle", async () => {
    // CREATE
    const created = await request
      .post("/api/crm/activities")
      .set("Authorization", `Bearer ${A.token}`)
      .send({
        activityType: "call",
        subject: `${TAG} initial outreach`,
        description: "Discovery call",
        accountId: A.accountId,
        outcome: "interested",
      });
    expect(created.status).toBe(201);
    expect(typeof created.body.id).toBe("number");
    const activityId = created.body.id as number;

    // GET single
    const got = await request
      .get(`/api/crm/activities/${activityId}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(got.status).toBe(200);
    expect(got.body.id).toBe(activityId);
    expect(got.body.activityType).toBe("call");
    expect(got.body.subject).toBe(`${TAG} initial outreach`);
    expect(got.body.assignedTo).toBe(A.userId);

    // LIST — filter by accountId so we ignore unrelated rows leaked in by
    // bootstrap seeds in the shared dev database.
    const list = await request
      .get(`/api/crm/activities?accountId=${A.accountId}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.rows)).toBe(true);
    expect(list.body.rows.find((r: { id: number }) => r.id === activityId)).toBeDefined();
    expect(list.body.total).toBeGreaterThanOrEqual(1);

    // UPDATE
    const updated = await request
      .put(`/api/crm/activities/${activityId}`)
      .set("Authorization", `Bearer ${A.token}`)
      .send({ outcome: "scheduled_demo", nextStep: "demo on friday" });
    expect(updated.status).toBe(200);
    expect(updated.body.outcome).toBe("scheduled_demo");
    expect(updated.body.nextStep).toBe("demo on friday");

    // DELETE — hard delete (no `deleted_at` column). Verify the row is
    // gone from the DB, not just hidden.
    const deleted = await request
      .delete(`/api/crm/activities/${activityId}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.ok).toBe(true);

    const after = await request
      .get(`/api/crm/activities/${activityId}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(after.status).toBe(404);

    const dbRow = await exec(sql`
      SELECT id FROM crm_activities WHERE id = ${activityId}
    `);
    expect(dbRow.rows).toHaveLength(0);
  });

  it("rejects activityType=missing with 400", async () => {
    const res = await request
      .post("/api/crm/activities")
      .set("Authorization", `Bearer ${A.token}`)
      .send({ subject: "no type" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/activityType/);
  });

  it("rejects a cross-tenant accountId FK with 400 (org A cannot reference org B's account)", async () => {
    const res = await request
      .post("/api/crm/activities")
      .set("Authorization", `Bearer ${A.token}`)
      .send({
        activityType: "note",
        subject: `${TAG} leak attempt`,
        accountId: B.accountId,
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/accountId/);
    expect(res.body.fields?.accountId).toBe("Invalid");
  });

  it("hides another org's row: org B cannot read / update / delete an activity owned by org A", async () => {
    const created = await request
      .post("/api/crm/activities")
      .set("Authorization", `Bearer ${A.token}`)
      .send({
        activityType: "note",
        subject: `${TAG} private to A`,
        accountId: A.accountId,
      });
    expect(created.status).toBe(201);
    const id = created.body.id as number;

    // Read as B → must NOT see it. The visibility helper short-circuits
    // to 404, never 200/null.
    const readB = await request
      .get(`/api/crm/activities/${id}`)
      .set("Authorization", `Bearer ${B.token}`);
    expect(readB.status).toBe(404);

    // List as B → must NOT include the row even without an account filter.
    const listB = await request
      .get(`/api/crm/activities`)
      .set("Authorization", `Bearer ${B.token}`);
    expect(listB.status).toBe(200);
    expect(listB.body.rows.find((r: { id: number }) => r.id === id)).toBeUndefined();

    // Update as B → 404, and the row in A's tenant must be unchanged.
    const updB = await request
      .put(`/api/crm/activities/${id}`)
      .set("Authorization", `Bearer ${B.token}`)
      .send({ subject: "hijack" });
    expect(updB.status).toBe(404);

    // Delete as B → 404, row still exists for A.
    const delB = await request
      .delete(`/api/crm/activities/${id}`)
      .set("Authorization", `Bearer ${B.token}`);
    expect(delB.status).toBe(404);

    const stillThere = await request
      .get(`/api/crm/activities/${id}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(stillThere.status).toBe(200);
    expect(stillThere.body.subject).toBe(`${TAG} private to A`);

    // Cleanup so we don't leak rows into the next test.
    await request
      .delete(`/api/crm/activities/${id}`)
      .set("Authorization", `Bearer ${A.token}`);
  });
});

// ---------------------------------------------------------------------------
// TASKS — soft-delete by status-flip to "cancelled" (no `deleted_at` column)
// ---------------------------------------------------------------------------

describe("/api/crm/tasks", () => {
  it("supports the full create / list / get / update lifecycle", async () => {
    const created = await request
      .post("/api/crm/tasks")
      .set("Authorization", `Bearer ${A.token}`)
      .send({
        taskTitle: `${TAG} follow up`,
        taskType: "call",
        priority: "high",
        accountId: A.accountId,
        dueDate: new Date(Date.now() + 24 * 3600_000).toISOString(),
      });
    expect(created.status).toBe(201);
    const taskId = created.body.id as number;

    const got = await request
      .get(`/api/crm/tasks/${taskId}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(got.status).toBe(200);
    expect(got.body.id).toBe(taskId);
    expect(got.body.taskTitle).toBe(`${TAG} follow up`);
    expect(got.body.priority).toBe("high");
    expect(got.body.status).toBe("pending");

    const list = await request
      .get(`/api/crm/tasks?accountId=${A.accountId}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(list.status).toBe(200);
    expect(list.body.rows.find((r: { id: number }) => r.id === taskId)).toBeDefined();

    // `?mine=1` exercises listMyTasks which pins assignedTo=actor.userId
    // and bypasses the branch-visibility OR clause.
    const mine = await request
      .get("/api/crm/tasks?mine=1")
      .set("Authorization", `Bearer ${A.token}`);
    expect(mine.status).toBe(200);
    expect(mine.body.rows.find((r: { id: number }) => r.id === taskId)).toBeDefined();

    const upd = await request
      .put(`/api/crm/tasks/${taskId}`)
      .set("Authorization", `Bearer ${A.token}`)
      .send({ priority: "urgent", taskDescription: "bumped up" });
    expect(upd.status).toBe(200);
    expect(upd.body.priority).toBe("urgent");
    expect(upd.body.taskDescription).toBe("bumped up");

    // Cleanup
    await request
      .delete(`/api/crm/tasks/${taskId}`)
      .set("Authorization", `Bearer ${A.token}`);
  });

  it("POST /tasks/:id/complete flips status to 'completed' and stamps completedAt", async () => {
    const created = await request
      .post("/api/crm/tasks")
      .set("Authorization", `Bearer ${A.token}`)
      .send({ taskTitle: `${TAG} to complete`, accountId: A.accountId });
    expect(created.status).toBe(201);
    const taskId = created.body.id as number;

    const done = await request
      .post(`/api/crm/tasks/${taskId}/complete`)
      .set("Authorization", `Bearer ${A.token}`)
      .send({ notes: "done on the call" });
    expect(done.status).toBe(200);
    expect(done.body.ok).toBe(true);

    const got = await request
      .get(`/api/crm/tasks/${taskId}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(got.status).toBe(200);
    expect(got.body.status).toBe("completed");
    expect(got.body.completedAt).toBeTruthy();
    expect(got.body.completedNotes).toBe("done on the call");
  });

  it("DELETE /tasks/:id is a status-flip soft-delete to 'cancelled' (row stays)", async () => {
    const created = await request
      .post("/api/crm/tasks")
      .set("Authorization", `Bearer ${A.token}`)
      .send({ taskTitle: `${TAG} to cancel`, accountId: A.accountId });
    expect(created.status).toBe(201);
    const taskId = created.body.id as number;

    const del = await request
      .delete(`/api/crm/tasks/${taskId}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(del.status).toBe(200);
    expect(del.body.ok).toBe(true);

    // Row is still in the DB — the route flips status rather than purging.
    const dbRow = await exec(sql`
      SELECT status FROM crm_tasks WHERE id = ${taskId}
    `);
    expect(dbRow.rows).toHaveLength(1);
    expect((dbRow.rows[0] as { status: string }).status).toBe("cancelled");

    // The service-level read still surfaces the row (no `deleted_at`
    // filter on tasks); the UI hides cancelled tasks at the list-filter
    // layer instead.
    const got = await request
      .get(`/api/crm/tasks/${taskId}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(got.status).toBe(200);
    expect(got.body.status).toBe("cancelled");
  });

  it("rejects taskTitle=missing with 400", async () => {
    const res = await request
      .post("/api/crm/tasks")
      .set("Authorization", `Bearer ${A.token}`)
      .send({ priority: "high" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/taskTitle/);
  });

  it("rejects a cross-tenant accountId FK on create with 400", async () => {
    const res = await request
      .post("/api/crm/tasks")
      .set("Authorization", `Bearer ${A.token}`)
      .send({ taskTitle: `${TAG} leak`, accountId: B.accountId });
    expect(res.status).toBe(400);
    expect(res.body.fields?.accountId).toBe("Invalid");
  });

  it("hides another org's task: org B cannot read / complete / delete a task owned by org A", async () => {
    const created = await request
      .post("/api/crm/tasks")
      .set("Authorization", `Bearer ${A.token}`)
      .send({ taskTitle: `${TAG} private task`, accountId: A.accountId });
    expect(created.status).toBe(201);
    const id = created.body.id as number;

    const readB = await request
      .get(`/api/crm/tasks/${id}`)
      .set("Authorization", `Bearer ${B.token}`);
    expect(readB.status).toBe(404);

    const compB = await request
      .post(`/api/crm/tasks/${id}/complete`)
      .set("Authorization", `Bearer ${B.token}`)
      .send({});
    expect(compB.status).toBe(404);

    const delB = await request
      .delete(`/api/crm/tasks/${id}`)
      .set("Authorization", `Bearer ${B.token}`);
    expect(delB.status).toBe(404);

    // The row must still exist with the original pending status for A.
    const dbRow = await exec(sql`
      SELECT status FROM crm_tasks WHERE id = ${id}
    `);
    expect(dbRow.rows).toHaveLength(1);
    expect((dbRow.rows[0] as { status: string }).status).toBe("pending");
  });
});

// ---------------------------------------------------------------------------
// CONTRACTS — soft-delete by status-flip to "cancelled" via the service
// ---------------------------------------------------------------------------

describe("/api/crm/contracts", () => {
  it("supports the full create / list / get / update lifecycle", async () => {
    const created = await request
      .post("/api/crm/contracts")
      .set("Authorization", `Bearer ${A.token}`)
      .send({
        accountId: A.accountId,
        contractName: `${TAG} annual subscription`,
        contractType: "subscription",
        contractValue: 120000,
        monthlyValue: 10000,
        paymentTerms: "monthly",
        startDate: "2026-01-01",
        endDate: "2026-12-31",
      });
    expect(created.status).toBe(201);
    expect(typeof created.body.id).toBe("number");
    expect(typeof created.body.contractNumber).toBe("string");
    expect(created.body.contractNumber.length).toBeGreaterThan(0);
    const contractId = created.body.id as number;

    const got = await request
      .get(`/api/crm/contracts/${contractId}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(got.status).toBe(200);
    expect(got.body.id).toBe(contractId);
    expect(got.body.contractStatus).toBe("active");
    expect(got.body.accountId).toBe(A.accountId);
    // Numeric columns come back as decimal strings from drizzle/pg.
    expect(String(got.body.contractValue)).toBe("120000.00");

    const list = await request
      .get(`/api/crm/contracts?accountId=${A.accountId}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(list.status).toBe(200);
    expect(list.body.rows.find((r: { id: number }) => r.id === contractId)).toBeDefined();

    const upd = await request
      .put(`/api/crm/contracts/${contractId}`)
      .set("Authorization", `Bearer ${A.token}`)
      .send({ contractName: `${TAG} renamed`, paymentTerms: "quarterly" });
    expect(upd.status).toBe(200);
    expect(upd.body.contractName).toBe(`${TAG} renamed`);
    expect(upd.body.paymentTerms).toBe("quarterly");
  });

  it("rejects accountId=missing with 400", async () => {
    const res = await request
      .post("/api/crm/contracts")
      .set("Authorization", `Bearer ${A.token}`)
      .send({ contractName: "no account" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/accountId/);
  });

  it("rejects a cross-tenant accountId FK on create with 400", async () => {
    const res = await request
      .post("/api/crm/contracts")
      .set("Authorization", `Bearer ${A.token}`)
      .send({ accountId: B.accountId, contractName: `${TAG} leak` });
    expect(res.status).toBe(400);
    expect(res.body.fields?.accountId).toBe("Invalid");
  });

  it("DELETE /contracts/:id flips contractStatus to 'cancelled' rather than purging the row", async () => {
    const created = await request
      .post("/api/crm/contracts")
      .set("Authorization", `Bearer ${A.token}`)
      .send({
        accountId: A.accountId,
        contractName: `${TAG} to cancel`,
        contractValue: 1000,
      });
    expect(created.status).toBe(201);
    const id = created.body.id as number;

    const del = await request
      .delete(`/api/crm/contracts/${id}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(del.status).toBe(200);
    expect(del.body.ok).toBe(true);

    const dbRow = await exec(sql`
      SELECT contract_status FROM crm_contracts WHERE id = ${id}
    `);
    expect(dbRow.rows).toHaveLength(1);
    expect((dbRow.rows[0] as { contract_status: string }).contract_status).toBe("cancelled");

    // The service-level get still returns the row; the renewal scheduler
    // filters on contractStatus='active' so the cancelled row drops out
    // of the renewal pipeline naturally.
    const got = await request
      .get(`/api/crm/contracts/${id}`)
      .set("Authorization", `Bearer ${A.token}`);
    expect(got.status).toBe(200);
    expect(got.body.contractStatus).toBe("cancelled");
  });

  it("hides another org's contract: org B cannot read / update / delete a contract owned by org A", async () => {
    const created = await request
      .post("/api/crm/contracts")
      .set("Authorization", `Bearer ${A.token}`)
      .send({
        accountId: A.accountId,
        contractName: `${TAG} private contract`,
        contractValue: 5000,
      });
    expect(created.status).toBe(201);
    const id = created.body.id as number;

    const readB = await request
      .get(`/api/crm/contracts/${id}`)
      .set("Authorization", `Bearer ${B.token}`);
    expect(readB.status).toBe(404);

    const updB = await request
      .put(`/api/crm/contracts/${id}`)
      .set("Authorization", `Bearer ${B.token}`)
      .send({ contractName: "hijack" });
    expect(updB.status).toBe(404);

    const delB = await request
      .delete(`/api/crm/contracts/${id}`)
      .set("Authorization", `Bearer ${B.token}`);
    expect(delB.status).toBe(404);

    // Row must still be active and untouched in org A's tenant.
    const dbRow = await exec(sql`
      SELECT contract_status, contract_name FROM crm_contracts WHERE id = ${id}
    `);
    expect(dbRow.rows).toHaveLength(1);
    const row = dbRow.rows[0] as { contract_status: string; contract_name: string };
    expect(row.contract_status).toBe("active");
    expect(row.contract_name).toBe(`${TAG} private contract`);
  });
});
