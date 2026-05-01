import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #202: Cover bill cancellation webhooks for pharmacy and IPD bills too.
 *
 * Task #194 (`bill-cancellation-webhook.integration.test.ts`) only exercised
 * the OPD bill cancel and the appointment cancel-refund flows. The other cancel
 * paths still had no end-to-end coverage that asserts `billing.cancelled`
 * (and where applicable, `billing.refunded`) is enqueued exactly once. This
 * file fills those gaps:
 *
 *   - POST /api/billing/engine/bills/:id/cancel  (bill_type='pharmacy')
 *   - POST /api/billing/engine/bills/:id/cancel  (bill_type='ipd')
 *   - POST /api/billing/engine/receipts/:id/cancel  (emits billing.refunded)
 *
 * Each test asserts:
 *   - exactly one webhook delivery is enqueued per cancel call
 *   - re-cancelling the same row does NOT fan out a second delivery
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__bcphipd__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 1;

let branchId = 0;
let patientId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";
let subscriptionId = 0;

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

async function deliveriesForEvent(eventId: string) {
  const r = await exec(sql`
    SELECT id, event_type, event_id, subscription_id
    FROM webhook_deliveries
    WHERE subscription_id = ${subscriptionId} AND event_id = ${eventId}
  `);
  return r.rows as Array<{ id: number; event_type: string; event_id: string }>;
}

/**
 * The route emits webhooks fire-and-forget (`void emitEvent(...)`), so the
 * delivery row may not be visible the instant the HTTP response returns.
 * Poll briefly for the row to appear.
 */
async function waitForDeliveries(eventId: string, expected: number, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  let rows = await deliveriesForEvent(eventId);
  while (rows.length < expected && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
    rows = await deliveriesForEvent(eventId);
  }
  return rows;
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
    {
      userId: adminUserId,
      username: `${TAG}-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: adminSessionId,
      orgId: ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pt`}, 'Test', 'Cancel', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  // Org-wide subscription that should receive both billing.cancelled and
  // billing.refunded events for any branch under this org.
  const { createSubscription } = await import("../services/public-api/webhooks");
  const sub = await createSubscription({
    orgId: ORG_ID,
    branchId: null,
    url: `https://hooks.example.com/${TAG}`,
    eventTypes: ["billing.cancelled", "billing.refunded"],
    createdBy: adminUserId,
  });
  subscriptionId = sub.id;
});

async function insertBill(opts: {
  billType: "opd" | "pharmacy" | "ipd";
  paid?: boolean;
  admissionId?: number | null;
}): Promise<number> {
  const paid = opts.paid === true;
  // patient_bills.bill_number is varchar(40); keep it short.
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const billNumber = `T202-${opts.billType[0]}-${suffix}`;
  const r = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type, admission_id,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status
    )
    VALUES (
      ${ORG_ID}, ${branchId}, ${billNumber},
      ${patientId}, ${opts.billType}, ${opts.admissionId ?? null},
      '[]'::jsonb, 500, 500,
      ${paid ? "500" : "0"}, ${paid ? "0" : "500"}, ${paid ? "paid" : "pending"}
    ) RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

describe("Task #202: pharmacy + IPD bill cancel emit billing.cancelled exactly once", () => {
  it("POST /billing/engine/bills/:id/cancel on a pharmacy bill enqueues a single billing.cancelled delivery", async () => {
    const billId = await insertBill({ billType: "pharmacy" });

    const r = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Wrong drug dispensed" });
    expect(r.status).toBe(200);

    const eventId = `billing.cancelled:${billId}`;
    const rows = await waitForDeliveries(eventId, 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].event_type).toBe("billing.cancelled");
  });

  it("a second cancel attempt on the same pharmacy bill does NOT enqueue another billing.cancelled", async () => {
    const billId = await insertBill({ billType: "pharmacy" });

    const first = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Initial pharmacy cancel" });
    expect(first.status).toBe(200);

    const eventId = `billing.cancelled:${billId}`;
    const after1 = await waitForDeliveries(eventId, 1);
    expect(after1).toHaveLength(1);

    const second = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Re-cancel pharmacy" });
    expect(second.status).toBe(200);

    // Give any fire-and-forget emit a chance to land before re-asserting.
    await new Promise((r) => setTimeout(r, 200));
    const after2 = await deliveriesForEvent(eventId);
    expect(after2).toHaveLength(1);
    expect(after2[0].id).toBe(after1[0].id);
  });

  it("POST /billing/engine/bills/:id/cancel on an IPD bill enqueues a single billing.cancelled delivery", async () => {
    // admission_id on patient_bills has no FK; a synthetic value is fine and
    // the cancel route doesn't dereference it.
    const billId = await insertBill({ billType: "ipd", admissionId: 999_999 });

    const r = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "IPD discharge cancelled" });
    expect(r.status).toBe(200);

    const eventId = `billing.cancelled:${billId}`;
    const rows = await waitForDeliveries(eventId, 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].event_type).toBe("billing.cancelled");
  });

  it("a second cancel attempt on the same IPD bill does NOT enqueue another billing.cancelled", async () => {
    const billId = await insertBill({ billType: "ipd", admissionId: 999_998 });

    const first = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "First IPD cancel" });
    expect(first.status).toBe(200);

    const eventId = `billing.cancelled:${billId}`;
    const after1 = await waitForDeliveries(eventId, 1);
    expect(after1).toHaveLength(1);

    const second = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Second IPD cancel" });
    expect(second.status).toBe(200);

    await new Promise((r) => setTimeout(r, 200));
    const after2 = await deliveriesForEvent(eventId);
    expect(after2).toHaveLength(1);
    expect(after2[0].id).toBe(after1[0].id);
  });
});

describe("Task #202: receipt cancel route emits billing.refunded exactly once", () => {
  async function insertPaidBillWithReceipt(billType: "opd" | "pharmacy" | "ipd") {
    const billId = await insertBill({ billType, paid: true });
    // payment_receipts.receipt_number is varchar(40); keep it short.
    const receiptNumber = `T202-r-${billId}-${Math.random().toString(36).slice(2, 6)}`;
    const r = await exec(sql`
      INSERT INTO payment_receipts (
        org_id, branch_id, receipt_number, bill_id, patient_id,
        payment_mode, amount
      )
      VALUES (
        ${ORG_ID}, ${branchId}, ${receiptNumber}, ${billId}, ${patientId},
        'cash', '500'
      ) RETURNING id
    `);
    const receiptId = Number((r.rows[0] as any).id);
    return { billId, receiptId };
  }

  it("POST /billing/engine/receipts/:id/cancel enqueues a single billing.refunded delivery", async () => {
    const { receiptId } = await insertPaidBillWithReceipt("opd");

    const r = await request()
      .post(`/api/billing/engine/receipts/${receiptId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Patient refund" });
    expect(r.status).toBe(200);

    const eventId = `billing.refunded:${receiptId}`;
    const rows = await waitForDeliveries(eventId, 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].event_type).toBe("billing.refunded");
  });

  it("a second cancel attempt on the same receipt does NOT enqueue another billing.refunded", async () => {
    const { receiptId } = await insertPaidBillWithReceipt("opd");

    const first = await request()
      .post(`/api/billing/engine/receipts/${receiptId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "First refund" });
    expect(first.status).toBe(200);

    const eventId = `billing.refunded:${receiptId}`;
    const after1 = await waitForDeliveries(eventId, 1);
    expect(after1).toHaveLength(1);

    // Receipt route guards against double-cancel with a 400 response, so it
    // physically cannot re-emit. Confirm both: the 400, and that no extra
    // delivery row appeared.
    const second = await request()
      .post(`/api/billing/engine/receipts/${receiptId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Second refund" });
    expect(second.status).toBe(400);

    await new Promise((r) => setTimeout(r, 200));
    const after2 = await deliveriesForEvent(eventId);
    expect(after2).toHaveLength(1);
    expect(after2[0].id).toBe(after1[0].id);
  });

  it("receipt cancel on a pharmacy bill also emits a single billing.refunded delivery", async () => {
    const { receiptId } = await insertPaidBillWithReceipt("pharmacy");

    const r = await request()
      .post(`/api/billing/engine/receipts/${receiptId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Pharmacy refund" });
    expect(r.status).toBe(200);

    const eventId = `billing.refunded:${receiptId}`;
    const rows = await waitForDeliveries(eventId, 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].event_type).toBe("billing.refunded");
  });

  it("receipt cancel on an IPD bill also emits a single billing.refunded delivery", async () => {
    const { receiptId } = await insertPaidBillWithReceipt("ipd");

    const r = await request()
      .post(`/api/billing/engine/receipts/${receiptId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "IPD refund" });
    expect(r.status).toBe(200);

    const eventId = `billing.refunded:${receiptId}`;
    const rows = await waitForDeliveries(eventId, 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].event_type).toBe("billing.refunded");
  });
});
