import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

/**
 * Indent approve / reject / submit flow integration tests.
 *
 * Mirrors the Inventory → Indents UI (artifacts/hims/src/pages/Inventory.tsx,
 * IndentsTab around line 1568) by exercising the same REST endpoints the UI
 * calls:
 *   POST  /api/inventory/indents          (create draft)
 *   PATCH /api/inventory/indents/:id      (submit / approve / reject /
 *                                          budget-blocked + override)
 *
 * Covers:
 *   1. Happy-path: draft → submitted → approved (the regression that the
 *      "Approve button bug" left undetected).
 *   2. Reject path: approval review with a rejection reason persists status
 *      "rejected" and the reason; rejecting without a reason is rejected.
 *   3. Budget-blocked override: approving an indent against a department whose
 *      budget is >100% utilised returns budgetGate="blocked", and the same
 *      request with budgetOverride=true + budgetOverrideRole="org_admin"
 *      transitions the indent to "approved".
 */

let app: any;
let request: any;
let supertest: any;
let authToken = "";

const TAG = `__indtest__${process.pid}`;
let branchId = 0;
let userId = 0;
let sessionId = 0;
let deptIdNoBudget = 0;
let deptIdWithBudget = 0;
let itemId = 0;
let allocationId = 0;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function createIndent(opts: {
  departmentId?: number;
  branchId?: number;
  requestedQty?: number;
}) {
  const r = await request()
    .post("/api/inventory/indents")
    .send({
      branchId: opts.branchId ?? branchId,
      departmentId: opts.departmentId,
      requestedBy: `${TAG}-requester`,
      requestDate: new Date().toISOString().slice(0, 10),
      priority: "normal",
      remarks: "indent-flow-test",
      items: [
        {
          itemId,
          requestedQty: opts.requestedQty ?? 5,
          currentStock: 0,
          reorderLevel: 10,
        },
      ],
    });
  expect(r.status).toBe(201);
  return r.body as { id: number; status: string; indentNumber: string };
}

async function fetchIndentItems(indentId: number) {
  const r = await request().get(`/api/inventory/indents/${indentId}/items`);
  expect(r.status).toBe(200);
  return r.body as Array<{ id: number; itemId: number; requestedQty: number; approvedQty: number | null }>;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message, err?.stack?.split("\n").slice(0, 3).join(" | "));
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;

  // Branch
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  // Auth: create org_admin user (so PATCH/GET can satisfy requireAuth +
  // assertBranchAllowed without restricting cross-branch ops in this suite).
  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-user`}, 'x', ${`${TAG}-user`}, 'org_admin', NULL, true) RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionId = Number((s.rows[0] as any).id);
  authToken = jwt.sign(
    { userId, username: `${TAG}-user`, role: "org_admin", branchId: null, sessionId, orgId: 1 },
    JWT_SECRET, { expiresIn: "1h" },
  );

  // All requests in this suite carry the org_admin auth header.
  request = () => {
    const agent = supertest(app);
    const wrap = (m: "get" | "post" | "patch" | "put" | "delete") => (url: string) =>
      (agent as any)[m](url).set("Authorization", `Bearer ${authToken}`);
    return { get: wrap("get"), post: wrap("post"), patch: wrap("patch"), put: wrap("put"), delete: wrap("delete") };
  };

  // Two departments: one without any budget (no gating) and one with a
  // budget allocation we'll deliberately overspend.
  const d1 = await exec(sql`
    INSERT INTO departments (name) VALUES (${`${TAG}-dep-nobudget`}) RETURNING id
  `);
  deptIdNoBudget = Number((d1.rows[0] as any).id);
  const d2 = await exec(sql`
    INSERT INTO departments (name) VALUES (${`${TAG}-dep-budget`}) RETURNING id
  `);
  deptIdWithBudget = Number((d2.rows[0] as any).id);

  // Inventory item to put on each indent.
  const it = await exec(sql`
    INSERT INTO inv_items (item_code, name, unit_of_measure, reorder_level, max_level, min_level, unit_cost)
    VALUES (${`${TAG}-it`}, 'Indent flow test item', 'Nos', 10, 100, 5, 25) RETURNING id
  `);
  itemId = Number((it.rows[0] as any).id);

  // Budget allocation for the gated department, using the financial year
  // computed exactly the same way the route does (April-start FY).
  const now = new Date();
  const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const fy = `${fyYear}-${(fyYear + 1).toString().slice(2)}`;

  const ba = await exec(sql`
    INSERT INTO budget_allocations (branch_id, department_id, financial_year, budget_head, allocated_amount, is_active)
    VALUES (${branchId}, ${deptIdWithBudget}, ${fy}, ${`${TAG}-head`}, 1000, true) RETURNING id
  `);
  allocationId = Number((ba.rows[0] as any).id);

  // Push utilisation to >100% so the route's budget gate trips.
  await exec(sql`
    INSERT INTO budget_utilization (allocation_id, reference_type, reference_id, amount, description)
    VALUES (${allocationId}, 'manual', 0, 1500, ${`${TAG}-overspend`})
  `);
});

describe("Indent approval flow (UI parity)", () => {
  it("draft → submitted → approved transitions and persists approved qty", async () => {
    const indent = await createIndent({ departmentId: deptIdNoBudget });
    expect(indent.status).toBe("draft");

    // Submit
    const submitted = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({ status: "submitted" });
    expect(submitted.status).toBe(200);
    expect(submitted.body.status).toBe("submitted");

    // Approve from review screen with an explicit approved qty for the line.
    const items = await fetchIndentItems(indent.id);
    expect(items.length).toBe(1);
    const reviewQty = 3;

    const approved = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({
        status: "approved",
        approvedBy: `${TAG}-admin`,
        approvalComments: "ok to proceed",
        items: [{ id: items[0].id, approvedQty: reviewQty }],
      });
    expect(approved.status).toBe(200);
    // No budget gate fields should leak when the indent has no budget setup.
    expect(approved.body.budgetGate).toBeUndefined();
    expect(approved.body.status).toBe("approved");
    expect(approved.body.approvedBy).toBe(`${TAG}-admin`);
    expect(approved.body.approvedAt).toBeTruthy();

    const finalItems = await fetchIndentItems(indent.id);
    expect(finalItems[0].approvedQty).toBe(reviewQty);
  });

  it("rejecting requires a reason and persists status=rejected with the reason", async () => {
    const indent = await createIndent({ departmentId: deptIdNoBudget });
    const submitted = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({ status: "submitted" });
    expect(submitted.status).toBe(200);

    // No reason → 400.
    const noReason = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({ status: "rejected" });
    expect(noReason.status).toBe(400);

    const reason = "Out of scope for this quarter";
    const rejected = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({ status: "rejected", rejectedReason: reason });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe("rejected");
    expect(rejected.body.rejectedReason).toBe(reason);
  });

  it("budget-blocked approve returns gate=blocked and override (org_admin) approves", async () => {
    const indent = await createIndent({
      departmentId: deptIdWithBudget,
      branchId,
    });
    const submitted = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({ status: "submitted" });
    expect(submitted.status).toBe(200);

    // First approve attempt: budget is overspent → gate=blocked, indent stays
    // in "submitted".
    const blocked = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({
        status: "approved",
        approvedBy: `${TAG}-admin`,
      });
    expect(blocked.status).toBe(200);
    expect(blocked.body.budgetGate).toBe("blocked");
    expect(Array.isArray(blocked.body.blocks)).toBe(true);
    expect(blocked.body.blocks.length).toBeGreaterThan(0);
    expect(blocked.body.blocks[0].utilization).toBeGreaterThan(100);

    const stillSubmitted = await request().get(
      `/api/inventory/indents?status=submitted`,
    );
    expect(stillSubmitted.status).toBe(200);
    expect(
      stillSubmitted.body.find((i: any) => i.id === indent.id)?.status,
    ).toBe("submitted");

    // Override path requires the budgetOverrideRole=org_admin.
    const wrongRole = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({
        status: "approved",
        approvedBy: `${TAG}-mgr`,
        budgetOverride: true,
        budgetOverrideBy: `${TAG}-mgr`,
        budgetOverrideRole: "branch_manager",
      });
    expect(wrongRole.status).toBe(403);

    const overridden = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({
        status: "approved",
        approvedBy: `${TAG}-org`,
        approvalComments: "exceptional approval",
        budgetOverride: true,
        budgetOverrideBy: `${TAG}-org`,
        budgetOverrideRole: "org_admin",
      });
    expect(overridden.status).toBe(200);
    expect(overridden.body.status).toBe("approved");
    expect(overridden.body.approvalComments).toContain("Budget Override");
  });
});
