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
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__potest__${process.pid}`;
let branchId = 0;
let vendorId = 0;
let itemId = 0;
let adminUserId = 0, adminSessionId = 0, adminToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function createPo() {
  const r = await request()
    .post("/api/inventory/purchase-orders")
    .send({
      branchId,
      vendorId,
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
});
