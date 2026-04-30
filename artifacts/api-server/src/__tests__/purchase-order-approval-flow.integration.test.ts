import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

/**
 * Purchase Order approve / reject flow integration tests.
 *
 * Mirrors the Inventory → Purchase Orders UI (artifacts/hims/src/pages/Inventory.tsx,
 * PurchaseOrdersTab around line 2167) by exercising the same REST endpoints
 * the UI calls:
 *   POST  /api/inventory/purchase-orders          (create draft)
 *   PATCH /api/inventory/purchase-orders/:id      (submit / approve / reject)
 *
 * Covers:
 *   1. Happy-path: draft → submitted → approved transitions and persists
 *      approver / approval comments.
 *   2. Reject path: rejecting without a reason returns 400; rejecting with
 *      a reason persists status="rejected" and the reason.
 *   3. Idempotency: re-approving an already-approved PO must NOT insert
 *      additional budget_utilization rows for the same PO (double-spend
 *      regression guard).
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__potest__${process.pid}`;
let branchId = 0;
let vendorId = 0;
let itemId = 0;
let departmentId = 0;
let allocationId = 0;
let adminUserId = 0, adminSessionId = 0, adminToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function createPo(opts: { indentId?: number } = {}) {
  const r = await request()
    .post("/api/inventory/purchase-orders")
    .send({
      branchId,
      vendorId,
      indentId: opts.indentId,
      orderDate: new Date().toISOString().slice(0, 10),
      remarks: "po-flow-test",
      createdBy: `${TAG}-creator`,
      items: [
        {
          itemId,
          quantity: 4,
          unitRate: "50",
          gstRate: "18",
        },
      ],
    });
  expect(r.status).toBe(201);
  return r.body as { id: number; status: string; poNumber: string };
}

/**
 * Insert an approved indent directly via SQL so the PO can link to it via
 * indentId. The PATCH /purchase-orders/:id approve handler only inserts a
 * budget_utilization row when po.indentId → indent.departmentId resolves to
 * an active budget allocation, so we wire all three up here.
 */
async function createApprovedIndentForBudget(): Promise<number> {
  const ind = await exec(sql`
    INSERT INTO inv_indents (
      indent_number, branch_id, department_id, requested_by, request_date,
      priority, status
    ) VALUES (
      ${`IND-${process.pid}-${Math.random().toString(36).slice(2, 8)}`},
      ${branchId}, ${departmentId}, ${`${TAG}-requester`}, now(),
      'normal', 'approved'
    ) RETURNING id
  `);
  return Number((ind.rows[0] as any).id);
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
  request = () => supertest(app);

  // Branch
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  // Vendor (PO requires a vendor FK)
  const v = await exec(sql`
    INSERT INTO inv_vendors (name, is_active)
    VALUES (${`${TAG}-vendor`}, true) RETURNING id
  `);
  vendorId = Number((v.rows[0] as any).id);

  // Inventory item to put on each PO
  const it = await exec(sql`
    INSERT INTO inv_items (item_code, name, unit_of_measure, reorder_level, max_level, min_level, unit_cost)
    VALUES (${`${TAG}-it`}, 'PO flow test item', 'Nos', 10, 100, 5, 50) RETURNING id
  `);
  itemId = Number((it.rows[0] as any).id);

  // Department + active budget allocation so PO approval will hit the
  // budget_utilization insert path (only triggered when the PO has an indent
  // whose department has an active allocation in the current FY).
  const dep = await exec(sql`
    INSERT INTO departments (name) VALUES (${`${TAG}-dep`}) RETURNING id
  `);
  departmentId = Number((dep.rows[0] as any).id);

  const now = new Date();
  const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const fy = `${fyYear}-${(fyYear + 1).toString().slice(2)}`;
  const ba = await exec(sql`
    INSERT INTO budget_allocations (branch_id, department_id, financial_year, budget_head, allocated_amount, is_active)
    VALUES (${branchId}, ${departmentId}, ${fy}, ${`${TAG}-head`}, 100000, true) RETURNING id
  `);
  allocationId = Number((ba.rows[0] as any).id);

  // Admin user + session for authenticated GET /inventory/purchase-orders calls.
  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-adm`}, 'x', ${`${TAG}-adm`}, 'org_admin', NULL, true) RETURNING id
  `);
  adminUserId = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminSessionId = Number((s.rows[0] as any).id);
  adminToken = jwt.sign(
    { userId: adminUserId, username: `${TAG}-adm`, role: "org_admin", branchId: null, sessionId: adminSessionId, orgId: 1 },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

describe("Purchase Order approval flow (UI parity)", () => {
  it("draft → submitted → approved transitions and persists approver", async () => {
    const po = await createPo();
    expect(po.status).toBe("draft");
    expect(po.poNumber).toBeTruthy();

    // Submit
    const submitted = await request()
      .patch(`/api/inventory/purchase-orders/${po.id}`)
      .send({ status: "submitted" });
    expect(submitted.status).toBe(200);
    expect(submitted.body.status).toBe("submitted");

    // Approve
    const approved = await request()
      .patch(`/api/inventory/purchase-orders/${po.id}`)
      .send({
        status: "approved",
        approvedBy: `${TAG}-admin`,
        approvalComments: "ok to proceed",
      });
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe("approved");
    expect(approved.body.approvedBy).toBe(`${TAG}-admin`);
    expect(approved.body.approvedAt).toBeTruthy();

    // Verify list endpoint reflects approved status
    const list = await request().get(`/api/inventory/purchase-orders?status=approved`).set("Authorization", `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    expect(list.body.find((p: any) => p.id === po.id)?.status).toBe("approved");
  });

  it("rejecting requires a reason and persists status=rejected with the reason", async () => {
    const po = await createPo();
    const submitted = await request()
      .patch(`/api/inventory/purchase-orders/${po.id}`)
      .send({ status: "submitted" });
    expect(submitted.status).toBe(200);

    // No reason → 400.
    const noReason = await request()
      .patch(`/api/inventory/purchase-orders/${po.id}`)
      .send({ status: "rejected" });
    expect(noReason.status).toBe(400);

    const reason = "Vendor pricing exceeds quote";
    const rejected = await request()
      .patch(`/api/inventory/purchase-orders/${po.id}`)
      .send({ status: "rejected", rejectedReason: reason });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe("rejected");
    expect(rejected.body.rejectedReason).toBe(reason);
  });

  it("re-approving an already-approved PO does not double-charge the budget", async () => {
    // Create an indent + PO so the approve handler will try to write a
    // budget_utilization row (otherwise the indentId/department/allocation
    // chain short-circuits and there's nothing to assert about).
    const indentId = await createApprovedIndentForBudget();
    const po = await createPo({ indentId });

    const submitted = await request()
      .patch(`/api/inventory/purchase-orders/${po.id}`)
      .send({ status: "submitted" });
    expect(submitted.status).toBe(200);

    // First approval: should create exactly one budget_utilization row for
    // (referenceType="PO", referenceId=po.id).
    const firstApproved = await request()
      .patch(`/api/inventory/purchase-orders/${po.id}`)
      .send({
        status: "approved",
        approvedBy: `${TAG}-admin`,
        approvalComments: "first approval",
      });
    expect(firstApproved.status).toBe(200);
    expect(firstApproved.body.status).toBe("approved");

    const afterFirst = await exec(sql`
      SELECT COUNT(*)::int AS c FROM budget_utilization
      WHERE reference_type = 'PO' AND reference_id = ${po.id}
    `);
    expect(Number((afterFirst.rows[0] as any).c)).toBe(1);

    // Re-approve twice more (simulating duplicate clicks / retried calls /
    // an admin re-approving an already-approved PO). Each call should still
    // succeed (200) but must NOT insert another budget_utilization row.
    const secondApproved = await request()
      .patch(`/api/inventory/purchase-orders/${po.id}`)
      .send({
        status: "approved",
        approvedBy: `${TAG}-admin`,
        approvalComments: "duplicate click",
      });
    expect(secondApproved.status).toBe(200);
    expect(secondApproved.body.status).toBe("approved");

    const thirdApproved = await request()
      .patch(`/api/inventory/purchase-orders/${po.id}`)
      .send({
        status: "approved",
        approvedBy: `${TAG}-admin`,
        approvalComments: "retried call",
      });
    expect(thirdApproved.status).toBe(200);
    expect(thirdApproved.body.status).toBe("approved");

    const afterRepeats = await exec(sql`
      SELECT COUNT(*)::int AS c FROM budget_utilization
      WHERE reference_type = 'PO' AND reference_id = ${po.id}
    `);
    expect(Number((afterRepeats.rows[0] as any).c)).toBe(1);
  });
});
