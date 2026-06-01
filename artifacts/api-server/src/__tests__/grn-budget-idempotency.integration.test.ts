import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #733: Stop double-charging the budget when a goods receipt is processed twice.
 *
 * PATCH /api/inventory/grn/:id/approve charges the department/branch budget by
 * inserting a budget_utilization row with referenceType="GRN", referenceId=grnId.
 * Approving the same GRN more than once (duplicate click, retry, or a retry after
 * the budget insert succeeded but the status="complete" update did not commit)
 * must NOT insert a second budget_utilization row for that GRN.
 *
 * Asserts:
 *   1. A status-guard re-approve of an already-"complete" GRN is rejected (400)
 *      and leaves the GRN budget_utilization row count at exactly 1.
 *   2. The budget write is idempotent at the row level: even if the GRN is forced
 *      back to a non-complete status (simulating a partial-failure retry window),
 *      re-approving does not insert a second budget_utilization row.
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__grnbudget__${process.pid}`;
let branchId = 0;
let vendorId = 0;
let itemId = 0;
let departmentId = 0;
let allocationId = 0;
let adminUserId = 0, adminSessionId = 0, adminToken = "";
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

function currentFy() {
  const now = new Date();
  const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  return `${fyYear}-${(fyYear + 1).toString().slice(2)}`;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const v = await exec(sql`
    INSERT INTO inv_vendors (name, gstin, is_active)
    VALUES (${`${TAG}-vendor`}, ${`27BBBBB${process.pid}A1Z5`.slice(0, 15)}, true) RETURNING id
  `);
  vendorId = Number((v.rows[0] as any).id);

  const it = await exec(sql`
    INSERT INTO inv_items (item_code, name, unit_of_measure, reorder_level, max_level, min_level, unit_cost)
    VALUES (${`${TAG}-it`}, 'GRN budget test item', 'Nos', 10, 100, 5, 100) RETURNING id
  `);
  itemId = Number((it.rows[0] as any).id);

  const d = await exec(sql`
    INSERT INTO departments (name, is_active, branch_id)
    VALUES (${`${TAG}-dept`}, true, ${branchId}) RETURNING id
  `);
  departmentId = Number((d.rows[0] as any).id);

  const alloc = await exec(sql`
    INSERT INTO budget_allocations (branch_id, department_id, financial_year, budget_head, allocated_amount, is_active)
    VALUES (${branchId}, ${departmentId}, ${currentFy()}, 'capex', '1000000', true) RETURNING id
  `);
  allocationId = Number((alloc.rows[0] as any).id);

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

async function createDirectGrn(invNo: string) {
  const r = await request().post("/api/inventory/grn").set("Authorization", `Bearer ${adminToken}`).send({
    branchId, vendorId,
    receivedBy: `${TAG}-r`,
    receiveDate: new Date().toISOString().slice(0, 10),
    invoiceNumber: invNo,
    invoiceDate: new Date().toISOString().slice(0, 10),
    invoiceAmount: "1180",
    grnType: "manual",
    items: [
      { itemId, quantityReceived: 10, quantityRejected: 0, unitRate: "100",
        qcConditionOk: true, qcQtyMatches: true, qcExpiryValid: true },
    ],
  });
  expect(r.status).toBe(201);
  return r.body;
}

async function grnUtilCount(grnId: number) {
  const row = await exec(sql`
    SELECT COUNT(*)::int AS c FROM budget_utilization
    WHERE reference_type = 'GRN' AND reference_id = ${grnId}
  `);
  return Number((row.rows[0] as any).c);
}

describe("Task #733: GRN approval charges the budget exactly once", () => {
  it("charges the budget once and never double-charges on re-approval", async () => {
    const grn = await createDirectGrn(`${TAG}-INV-1`);

    const first = await request()
      .patch(`/api/inventory/grn/${grn.id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ approvedBy: `${TAG}-admin` });
    expect(first.status).toBe(200);
    expect(first.body.status).toBe("complete");

    expect(await grnUtilCount(grn.id)).toBe(1);

    // Re-approve a completed GRN → blocked by the status guard, no extra charge.
    const second = await request()
      .patch(`/api/inventory/grn/${grn.id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ approvedBy: `${TAG}-admin` });
    expect(second.status).toBe(400);
    expect(await grnUtilCount(grn.id)).toBe(1);

    // Simulate the partial-failure retry window: the budget insert committed but
    // the status="complete" update did not, so the GRN is back in a re-approvable
    // state. The row-level idempotency guard must still prevent a second charge.
    await exec(sql`UPDATE inv_grn SET status = 'pending', approved_by = NULL, approved_at = NULL WHERE id = ${grn.id}`);

    const third = await request()
      .patch(`/api/inventory/grn/${grn.id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ approvedBy: `${TAG}-admin` });
    expect(third.status).toBe(200);
    expect(third.body.status).toBe("complete");

    expect(await grnUtilCount(grn.id)).toBe(1);
  });
});
