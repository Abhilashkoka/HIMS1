import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #803: Send a webhook when an operating theater slot is cancelled or
 * refunded.
 *
 * `POST /api/billing/ot/cancel` cancels an OT advance request, applies a
 * cancellation policy and (when an advance was received) issues a refund.
 * Unlike the OPD/pharmacy/IPD bill cancel flow and the receipt cancel flow —
 * both of which emit `billing.cancelled` / `billing.refunded` — this route
 * previously fired no partner webhook, so connected billing/CRM systems went
 * out-of-sync the moment an OT booking was cancelled.
 *
 * This file mirrors `bill-cancellation-pharmacy-ipd-receipt.integration.test.ts`
 * and asserts, for each event:
 *   - exactly one webhook delivery is enqueued per real cancel call
 *   - a re-cancel attempt (route returns 400) does NOT fan out a second delivery
 *
 * The OT event ids are namespaced (`billing.cancelled:ot-advance:<id>` /
 * `billing.refunded:ot-advance:<id>`) so they cannot collide with a real
 * patient_bills / payment_receipts cancellation that happens to share the same
 * numeric id.
 *
 * `ot_advance_requests` is NOT part of the Drizzle schema (it is provisioned
 * out-of-band in production), so `drizzle-kit push` does not create it in the
 * CI test database. We create it here with the columns the route reads/writes.
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__otcr__${process.pid}`;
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

  // `ot_advance_requests` is not in the Drizzle schema; create the subset of
  // columns the cancel route reads/writes so the test DB has the table.
  await exec(sql`
    CREATE TABLE IF NOT EXISTS ot_advance_requests (
      id BIGSERIAL PRIMARY KEY,
      org_id BIGINT,
      branch_id BIGINT,
      patient_id BIGINT,
      ot_booking_id BIGINT,
      surgeon_id BIGINT,
      anaesthetist_id BIGINT,
      procedure_name TEXT,
      cpt_code TEXT,
      ot_id BIGINT,
      scheduled_date TIMESTAMPTZ,
      scheduled_time TEXT,
      expected_duration_mins INTEGER,
      surgery_advance_rule_id BIGINT,
      estimated_procedure_cost NUMERIC,
      advance_required NUMERIC,
      advance_received NUMERIC DEFAULT 0,
      advance_receipt_number TEXT,
      ot_slot_status TEXT,
      payment_deadline TIMESTAMPTZ,
      cancellation_reason TEXT,
      cancelled_at TIMESTAMPTZ,
      cancellation_policy_applied JSONB,
      refund_amount NUMERIC,
      refund_status TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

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
    VALUES (${`${TAG}-pt`}, 'Test', 'OtCancel', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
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

/**
 * Insert an OT advance request. `daysAhead` keeps the surgery far enough in the
 * future that the default 100% refund tier applies (so the refund event fires
 * whenever an advance was received).
 */
async function insertOtAdvance(opts: { advanceReceived: number; daysAhead?: number }): Promise<number> {
  const daysAhead = opts.daysAhead ?? 30;
  const scheduled = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  // `surgeon_id` is NOT NULL but carries no FK constraint, so a synthetic
  // value is fine; the cancel route never dereferences the surgeon.
  const r = await exec(sql`
    INSERT INTO ot_advance_requests (
      org_id, branch_id, patient_id, surgeon_id, procedure_name, scheduled_date,
      estimated_procedure_cost, advance_required, advance_received,
      ot_slot_status, advance_receipt_number
    ) VALUES (
      ${ORG_ID}, ${branchId}, ${patientId}, ${999999}, 'Appendectomy', ${scheduled.toISOString()},
      ${"45000"}, ${"22500"}, ${String(opts.advanceReceived)},
      ${opts.advanceReceived > 0 ? "slot_blocked" : "pending_payment"},
      ${opts.advanceReceived > 0 ? `ADV/${TAG}` : null}
    ) RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

describe("Task #803: OT cancel emits billing.cancelled exactly once", () => {
  it("POST /billing/ot/cancel enqueues a single billing.cancelled delivery", async () => {
    const otId = await insertOtAdvance({ advanceReceived: 0 });

    const r = await request()
      .post(`/api/billing/ot/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ advanceRequestId: otId, cancellationReason: "Surgeon unavailable" });
    expect(r.status).toBe(200);

    const eventId = `billing.cancelled:ot-advance:${otId}`;
    const rows = await waitForDeliveries(eventId, 1);
    expect(rows).toHaveLength(1);
    expect(rows[0].event_type).toBe("billing.cancelled");
  });

  it("does NOT emit a billing.refunded when no advance was received", async () => {
    const otId = await insertOtAdvance({ advanceReceived: 0 });

    const r = await request()
      .post(`/api/billing/ot/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ advanceRequestId: otId, cancellationReason: "Patient withdrew" });
    expect(r.status).toBe(200);

    // Give any fire-and-forget emit a chance to land before asserting absence.
    await new Promise((res) => setTimeout(res, 300));
    const refundRows = await deliveriesForEvent(`billing.refunded:ot-advance:${otId}`);
    expect(refundRows).toHaveLength(0);
  });

  it("a second cancel attempt (400) does NOT enqueue another billing.cancelled", async () => {
    const otId = await insertOtAdvance({ advanceReceived: 0 });

    const first = await request()
      .post(`/api/billing/ot/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ advanceRequestId: otId, cancellationReason: "First cancel" });
    expect(first.status).toBe(200);

    const eventId = `billing.cancelled:ot-advance:${otId}`;
    const after1 = await waitForDeliveries(eventId, 1);
    expect(after1).toHaveLength(1);

    // The route guards against double-cancel with a 400, so it physically
    // cannot re-emit. Confirm both the 400 and that no extra row appeared.
    const second = await request()
      .post(`/api/billing/ot/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ advanceRequestId: otId, cancellationReason: "Re-cancel" });
    expect(second.status).toBe(400);

    await new Promise((res) => setTimeout(res, 200));
    const after2 = await deliveriesForEvent(eventId);
    expect(after2).toHaveLength(1);
    expect(after2[0].id).toBe(after1[0].id);
  });
});

describe("Task #803: OT cancel emits billing.refunded exactly once when an advance refund is generated", () => {
  it("POST /billing/ot/cancel on a request with an advance enqueues a single billing.refunded delivery", async () => {
    const otId = await insertOtAdvance({ advanceReceived: 22500 });

    const r = await request()
      .post(`/api/billing/ot/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ advanceRequestId: otId, cancellationReason: "Rescheduled" });
    expect(r.status).toBe(200);
    expect(Number(r.body.refundAmount)).toBeGreaterThan(0);

    const cancelledRows = await waitForDeliveries(`billing.cancelled:ot-advance:${otId}`, 1);
    expect(cancelledRows).toHaveLength(1);

    const refundEventId = `billing.refunded:ot-advance:${otId}`;
    const refundRows = await waitForDeliveries(refundEventId, 1);
    expect(refundRows).toHaveLength(1);
    expect(refundRows[0].event_type).toBe("billing.refunded");
  });

  it("a second cancel attempt (400) does NOT enqueue another billing.refunded", async () => {
    const otId = await insertOtAdvance({ advanceReceived: 22500 });

    const first = await request()
      .post(`/api/billing/ot/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ advanceRequestId: otId, cancellationReason: "First refund cancel" });
    expect(first.status).toBe(200);

    const refundEventId = `billing.refunded:ot-advance:${otId}`;
    const after1 = await waitForDeliveries(refundEventId, 1);
    expect(after1).toHaveLength(1);

    const second = await request()
      .post(`/api/billing/ot/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ advanceRequestId: otId, cancellationReason: "Second refund cancel" });
    expect(second.status).toBe(400);

    await new Promise((res) => setTimeout(res, 200));
    const after2 = await deliveriesForEvent(refundEventId);
    expect(after2).toHaveLength(1);
    expect(after2[0].id).toBe(after1[0].id);
  });
});
