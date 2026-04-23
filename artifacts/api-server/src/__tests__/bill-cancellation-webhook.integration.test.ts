import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #194: Cover bill cancellation end-to-end with an integration test.
 *
 * Drives the actual HTTP routes:
 *   - POST /api/billing/engine/bills/:id/cancel
 *   - POST /api/billing/appointment/cancel-refund
 *
 * Asserts that exactly one `billing.cancelled` webhook delivery is enqueued
 * per cancel operation (idempotent on a second cancel attempt) and that on
 * the appointment refund path it fires alongside `billing.refunded`.
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__billcancel__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 1;

let branchId = 0;
let patientId = 0;
let doctorId = 0;
let depId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";
let subscriptionId = 0;

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

async function deliveriesFor(eventId: string) {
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
  let rows = await deliveriesFor(eventId);
  while (rows.length < expected && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
    rows = await deliveriesFor(eventId);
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
    { userId: adminUserId, username: `${TAG}-adm`, role: "org_admin", branchId: null, sessionId: adminSessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pt`}, 'Test', 'Cancel', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  const dep = await exec(sql`
    INSERT INTO departments (name) VALUES (${`${TAG}-dep`}) RETURNING id
  `);
  depId = Number((dep.rows[0] as any).id);
  const d = await exec(sql`
    INSERT INTO doctors (first_name, last_name, specialization, department_id, phone, license_number, is_available)
    VALUES ('Doc', ${TAG}, 'gen', ${depId}, '111', ${`${TAG}-lic`}, true) RETURNING id
  `);
  doctorId = Number((d.rows[0] as any).id);

  // Create a webhook subscription that should receive both billing.cancelled
  // and billing.refunded events for this branch (org-wide subscription).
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

async function insertBill(opts: { paid?: boolean } = {}): Promise<number> {
  const paid = opts.paid === true;
  const r = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status
    )
    VALUES (
      ${ORG_ID}, ${branchId}, ${`${TAG}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`},
      ${patientId}, 'opd', '[]'::jsonb, 500, 500,
      ${paid ? "500" : "0"}, ${paid ? "0" : "500"}, ${paid ? "paid" : "pending"}
    ) RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

async function insertAppointmentBill(opts: { paid?: boolean } = {}): Promise<{ appointmentId: number; billId: number }> {
  const paid = opts.paid === true;
  const billId = await insertBill({ paid });
  // Appointment in the future so 100% refund applies on the paid path.
  const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const a = await exec(sql`
    INSERT INTO appointments (
      patient_id, doctor_id, appointment_date, type, status,
      payment_status, bill_id, org_id, branch_id
    )
    VALUES (
      ${patientId}, ${doctorId}, ${futureDate}::timestamptz, 'consultation', 'scheduled',
      ${paid ? "paid" : "payment_pending"}, ${billId}, ${ORG_ID}, ${branchId}
    ) RETURNING id
  `);
  const appointmentId = Number((a.rows[0] as any).id);
  await exec(sql`
    INSERT INTO appointment_bills (
      bill_id, appointment_id, doctor_id, visit_type, consultation_rate
    )
    VALUES (${billId}, ${appointmentId}, ${doctorId}, 'new', 500)
  `);
  if (paid) {
    await exec(sql`
      INSERT INTO payment_receipts (
        org_id, branch_id, receipt_number, bill_id, patient_id,
        payment_mode, amount
      )
      VALUES (
        ${ORG_ID}, ${branchId}, ${`${TAG}-rcpt-${appointmentId}`}, ${billId}, ${patientId},
        'cash', '500'
      )
    `);
  }
  return { appointmentId, billId };
}

describe("Task #194: bill cancellation enqueues exactly one billing.cancelled webhook", () => {
  it("POST /billing/engine/bills/:id/cancel enqueues a single billing.cancelled delivery", async () => {
    const billId = await insertBill();

    const r = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Wrong patient" });
    expect(r.status).toBe(200);

    const eventId = `billing.cancelled:${billId}`;
    const rows = await waitForDeliveries(eventId, 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].event_type).toBe("billing.cancelled");
  });

  it("a second cancel attempt on the same bill does NOT enqueue another billing.cancelled", async () => {
    const billId = await insertBill();

    const first = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "First cancel" });
    expect(first.status).toBe(200);

    const eventId = `billing.cancelled:${billId}`;
    const after1 = await waitForDeliveries(eventId, 1);
    expect(after1).toHaveLength(1);

    const second = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Second cancel" });
    expect(second.status).toBe(200);

    // Give any fire-and-forget emit a chance to land before re-asserting.
    await new Promise((r) => setTimeout(r, 200));
    const after2 = await deliveriesFor(eventId);
    expect(after2).toHaveLength(1);
    expect(after2[0].id).toBe(after1[0].id);
  });

  it("appointment cancel-refund (no payment) enqueues a single billing.cancelled and no billing.refunded", async () => {
    const { appointmentId, billId } = await insertAppointmentBill({ paid: false });

    const r = await request()
      .post(`/api/billing/appointment/cancel-refund`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ appointmentId, reason: "Patient no-show" });
    expect(r.status).toBe(200);
    expect(r.body.refundAmount).toBe(0);

    const cancelEvent = `billing.cancelled:${billId}`;
    const refundEvent = `billing.refunded:`;
    const cancelRows = await waitForDeliveries(cancelEvent, 1);
    expect(cancelRows).toHaveLength(1);
    expect(cancelRows[0].event_type).toBe("billing.cancelled");

    // No refund event should have fired for this bill (no payment was made).
    const refunds = await exec(sql`
      SELECT id FROM webhook_deliveries
      WHERE subscription_id = ${subscriptionId}
        AND event_type = 'billing.refunded'
        AND event_id LIKE ${refundEvent + "%"}
        AND payload->>'billId' = ${String(billId)}
    `);
    expect(refunds.rows).toHaveLength(0);
  });

  it("appointment cancel-refund (paid) enqueues billing.cancelled AND billing.refunded", async () => {
    const { appointmentId, billId } = await insertAppointmentBill({ paid: true });

    const r = await request()
      .post(`/api/billing/appointment/cancel-refund`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ appointmentId, reason: "Doctor cancelled clinic" });
    expect(r.status).toBe(200);
    expect(Number(r.body.refundAmount)).toBeGreaterThan(0);

    const cancelEvent = `billing.cancelled:${billId}`;
    const cancelRows = await waitForDeliveries(cancelEvent, 1);
    expect(cancelRows).toHaveLength(1);
    expect(cancelRows[0].event_type).toBe("billing.cancelled");

    // Wait for the billing.refunded delivery (eventId is keyed off the
    // refund receipt id, not the bill id, so look it up by billId payload).
    const deadline = Date.now() + 3000;
    let refundRows: any[] = [];
    while (Date.now() < deadline) {
      const q = await exec(sql`
        SELECT id, event_type, event_id FROM webhook_deliveries
        WHERE subscription_id = ${subscriptionId}
          AND event_type = 'billing.refunded'
          AND payload->>'billId' = ${String(billId)}
      `);
      refundRows = q.rows as any[];
      if (refundRows.length >= 1) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(refundRows).toHaveLength(1);

    // And cancelling the same appointment again does not fan out a second
    // billing.cancelled delivery (idempotent).
    const second = await request()
      .post(`/api/billing/appointment/cancel-refund`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ appointmentId, reason: "Doctor cancelled clinic" });
    expect(second.status).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    const after = await deliveriesFor(cancelEvent);
    expect(after).toHaveLength(1);
  });
});
