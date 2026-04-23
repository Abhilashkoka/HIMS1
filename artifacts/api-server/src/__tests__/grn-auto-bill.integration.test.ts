import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #103: GRN approval auto-drafts a vendor purchase invoice.
 *
 * Mirrors the Inventory → GRN UI flow (Inventory.tsx GrnTab) by hitting:
 *   POST  /api/inventory/grn
 *   PATCH /api/inventory/grn/:id/approve
 *   GET   /api/finance/grns/:id/draft-bill
 *   GET   /api/finance/purchase-invoices/:id/grns
 *   POST  /api/finance/grns/:id/draft-bill   (manual fallback path)
 *
 * Asserts:
 *   1. Approval creates a draft fin_purchase_invoice with source_type='auto_grn'
 *      linked back to the source GRN, prefilled from GRN totals & lines.
 *   2. Re-approving / re-requesting is idempotent (no duplicate draft).
 *   3. Manual flow on a separate already-approved GRN returns the existing draft
 *      and never creates a second one for the same GRN.
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__grnbill__${process.pid}`;
let branchId = 0;
let vendorId = 0;
let itemId = 0;
let adminUserId = 0, adminSessionId = 0, adminToken = "";
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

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
    VALUES (${`${TAG}-vendor`}, ${`27AAAAA${process.pid}A1Z5`.slice(0, 15)}, true) RETURNING id
  `);
  vendorId = Number((v.rows[0] as any).id);

  const it = await exec(sql`
    INSERT INTO inv_items (item_code, name, unit_of_measure, reorder_level, max_level, min_level, unit_cost)
    VALUES (${`${TAG}-it`}, 'GRN bill test item', 'Nos', 10, 100, 5, 100) RETURNING id
  `);
  itemId = Number((it.rows[0] as any).id);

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

async function createGrn(invNo: string) {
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

describe("Task #103: GRN approval auto-drafts vendor bill", () => {
  it("approves a GRN and creates a single linked draft purchase invoice", async () => {
    const grn = await createGrn(`${TAG}-INV-1`);

    const approved = await request()
      .patch(`/api/inventory/grn/${grn.id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ approvedBy: `${TAG}-admin` });
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe("complete");
    expect(approved.body.autoDraftedBillId).toBeTruthy();

    const billId = approved.body.autoDraftedBillId;

    const lookup = await request()
      .get(`/api/finance/grns/${grn.id}/draft-bill`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(lookup.status).toBe(200);
    expect(lookup.body).toBeTruthy();
    expect(lookup.body.id).toBe(billId);
    expect(lookup.body.status).toBe("draft");
    expect(lookup.body.source_type).toBe("auto_grn");
    expect(lookup.body.branch_id).toBe(branchId);
    expect(Number(lookup.body.total_amount)).toBeCloseTo(1180, 0);

    const grnsForInv = await request()
      .get(`/api/finance/purchase-invoices/${billId}/grns`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(grnsForInv.status).toBe(200);
    expect(grnsForInv.body).toHaveLength(1);
    expect(grnsForInv.body[0].id).toBe(grn.id);

    const items = await request()
      .get(`/api/finance/purchase-invoices/${billId}/items`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(items.status).toBe(200);
    expect(items.body).toHaveLength(1);
    expect(Number(items.body[0].quantity)).toBe(10);
    expect(Number(items.body[0].unit_price)).toBeCloseTo(100, 2);

    // Re-call manual draft endpoint → idempotent: returns existing.
    const second = await request()
      .post(`/api/finance/grns/${grn.id}/draft-bill`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(second.status).toBe(200);
    expect(second.body.existing).toBe(true);
    expect(second.body.invoice.id).toBe(billId);

    // No second invoice exists for this GRN.
    const dupCheck = await exec(sql`
      SELECT COUNT(*)::int AS c FROM fin_purchase_invoice_grns WHERE grn_id = ${grn.id}
    `);
    expect(Number((dupCheck.rows[0] as any).c)).toBe(1);
  });

  it("manual fallback rejects pending GRN and works on approved one", async () => {
    const grn = await createGrn(`${TAG}-INV-2`);

    // Pending → 400
    const tooEarly = await request()
      .post(`/api/finance/grns/${grn.id}/draft-bill`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(tooEarly.status).toBe(400);

    const approved = await request()
      .patch(`/api/inventory/grn/${grn.id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ approvedBy: `${TAG}-admin` });
    expect(approved.status).toBe(200);

    // After auto-draft, manual call still returns existing.
    const manual = await request()
      .post(`/api/finance/grns/${grn.id}/draft-bill`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(manual.status).toBe(200);
    expect(manual.body.existing).toBe(true);
    expect(manual.body.invoice.id).toBe(approved.body.autoDraftedBillId);
  });
});
