import "./setup";

// Loopback webhook URLs are blocked by validateEgressUrl unless dev mode is on.
// Must be set BEFORE the webhooks/abdm modules are imported (transitively
// happens when ../app is loaded in beforeAll).
process.env.ABDM_HIP_DEV_MODE = "true";

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import http from "http";

/**
 * Task #175 — End-to-end webhook delivery for partial payments + refunds.
 *
 * Task #155 added unit coverage for the emit helpers, but nothing exercised
 * the full path from `POST /billing/engine/payments` through the webhook
 * fan-out and signed delivery. This test boots the real Express app, points
 * a real `webhook_subscriptions` row at a local HTTP receiver, and asserts:
 *
 *   1. Multiple receipts in one POST → one signed `billing.payment_received`
 *      delivery per receipt, with running amountPaid / balanceDue /
 *      paymentStatus that match the post-receipt running totals.
 *   2. Reversing a receipt via `/receipts/:id/cancel` produces one signed
 *      `billing.refunded` delivery whose payload reflects the post-refund
 *      bill state.
 *   3. None of the delivered bodies leak PII — patient first/last name, the
 *      patient's Aadhaar number, or the full PAN of a card payment.
 *
 * Catches regressions where a future refactor accidentally drops the emit
 * call, breaks the running-balance math when several receipts are submitted
 * at once, or starts shipping PII inside the public webhook envelope.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__paywh__${process.pid}`;
const ORG_ID = 1;

let app: any;
let request: any;

let server: http.Server;
let port = 0;

type Received = {
  headers: Record<string, string>;
  body: string;
  parsed: any;
};
const received: Received[] = [];

let branchId = 0;
let userId = 0;
let sessionId = 0;
let token = "";
let patientId = 0;
let subId = 0;
let subSecret = "";

const PATIENT_FIRST = "ConfidentialFNxyz";
const PATIENT_LAST  = "SecretLNqrs";
const PATIENT_AADHAAR = "999988887777";
const FULL_PAN = "4111111111111111";

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

// Drive the webhook flusher in-test instead of waiting for the 15s periodic
// timer. The route's `void flushPending()` after each emit is best-effort —
// if a second emit fires while the first flush is still running, the second
// returns early (module-level `flushing` guard) and its row only ships on
// the next tick. Polling here keeps the test fast without changing the
// production behavior.
async function waitForDeliveries(
  predicate: () => boolean,
  timeoutMs = 8000,
): Promise<void> {
  const { flushPending } = await import("../services/public-api/webhooks");
  const start = Date.now();
  for (;;) {
    if (predicate()) return;
    try { await flushPending(); } catch {}
    if (predicate()) return;
    if (Date.now() - start > timeoutMs) {
      throw new Error("timeout waiting for webhook deliveries");
    }
    await new Promise(r => setTimeout(r, 50));
  }
}

beforeAll(async () => {
  // Local HTTP receiver so we can assert what the flusher actually POSTs.
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf-8");
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = String(v);
      let parsed: any = null;
      try { parsed = JSON.parse(body); } catch {}
      received.push({ headers, body, parsed });
      res.statusCode = 200;
      res.end("ok");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as any).port;

  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`}, ${`${TAG} br`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-u`}, 'x', ${`${TAG}-u`}, 'org_admin', NULL, true) RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);

  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionId = Number((s.rows[0] as any).id);

  token = jwt.sign(
    { userId, username: `${TAG}-u`, role: "org_admin", branchId: null, sessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, aadhaar_number, status, registration_branch_id)
    VALUES (${TAG + "-mrn"}, ${PATIENT_FIRST}, ${PATIENT_LAST}, '1990-01-01', 'M', '0000000000', ${PATIENT_AADHAAR}, 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  // Use the real createSubscription so the secret/url are stored exactly the
  // way the flusher reads them (no parallel insert path that could drift).
  const { createSubscription } = await import("../services/public-api/webhooks");
  const sub = await createSubscription({
    orgId: ORG_ID,
    branchId,
    url: `http://127.0.0.1:${port}/hook`,
    eventTypes: ["billing.payment_received", "billing.refunded"],
    createdBy: userId,
  });
  subId = sub.id;
  subSecret = sub.secret;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  try { await exec(sql`DELETE FROM webhook_deliveries WHERE subscription_id = ${subId}`); } catch {}
  try { await exec(sql`DELETE FROM webhook_subscriptions WHERE id = ${subId}`); } catch {}
});

async function freshBill(net: number): Promise<{ id: number; billNumber: string }> {
  const billNumber = `${TAG}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const r = await exec(sql`
    INSERT INTO patient_bills
      (branch_id, bill_number, patient_id, bill_type, items,
       subtotal, net_amount, amount_paid, balance_due, payment_status)
    VALUES
      (${branchId}, ${billNumber}, ${patientId}, 'opd', '[]'::jsonb,
       ${String(net)}, ${String(net)}, '0', ${String(net)}, 'pending')
    RETURNING id
  `);
  return { id: Number((r.rows[0] as any).id), billNumber };
}

function deliveriesFor(eventType: string, billNumber: string): Received[] {
  return received.filter(
    (m) => m.headers["x-hims-event-type"] === eventType
      && m.parsed?.data?.billNumber === billNumber,
  );
}

function assertNoPii(body: string) {
  expect(body).not.toContain(PATIENT_FIRST);
  expect(body).not.toContain(PATIENT_LAST);
  expect(body).not.toContain(PATIENT_AADHAAR);
  expect(body).not.toContain(FULL_PAN);
  // Defence-in-depth: also assert the obvious key names are absent.
  expect(body.toLowerCase()).not.toContain("aadhaar");
  expect(body.toLowerCase()).not.toContain("first_name");
  expect(body.toLowerCase()).not.toContain("last_name");
  expect(body.toLowerCase()).not.toContain("patient_name");
}

function verifyWireSignature(secret: string, body: string, header: string): boolean {
  // Inline so we don't depend on test-tolerance behavior in the production
  // verifier; this just re-derives the hex MAC and compares.
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const [k, v] = p.trim().split("=");
      return [k, v];
    }),
  ) as { t?: string; v1?: string };
  if (!parts.t || !parts.v1) return false;
  const { createHmac } = require("crypto") as typeof import("crypto");
  const expected = createHmac("sha256", secret).update(`${parts.t}.${body}`).digest("hex");
  return expected === parts.v1;
}

describe("Task #175: billing payment → signed webhook delivery", () => {
  it("posts multiple receipts in one request and delivers one signed billing.payment_received per receipt with running totals", async () => {
    received.length = 0;

    const NET = 1000;
    const { id: billId, billNumber } = await freshBill(NET);

    // 3 receipts in one POST, paying 300 + 200 + 500 = 1000 → bill paid in full
    // through receipt-level partial deliveries. The last one should report
    // paymentStatus='paid'; the first two report 'partial'.
    const r = await request()
      .post("/api/billing/engine/payments")
      .set("Authorization", `Bearer ${token}`)
      .send({
        billId,
        payments: [
          { amount: 300, paymentMode: "cash" },
          { amount: 200, paymentMode: "upi", paymentReference: "UPI-REF-1" },
          // card payment — full PAN must NEVER appear in the delivered body,
          // only the masked card_last_4.
          { amount: 500, paymentMode: "card", cardLast4: "1111", paymentReference: FULL_PAN },
        ],
      });
    expect(r.status).toBe(201);
    expect(r.body.receipts).toHaveLength(3);
    expect(r.body.paymentStatus).toBe("paid");
    expect(Number(r.body.newBalance)).toBe(0);

    // Wait for the fire-and-forget flusher to deliver all 3 receipts.
    await waitForDeliveries(
      () => deliveriesFor("billing.payment_received", billNumber).length >= 3,
    );
    const delivered = deliveriesFor("billing.payment_received", billNumber);
    // Exactly 3 — no spurious extra deliveries (and no duplicates from the
    // dedupe path firing twice).
    expect(delivered).toHaveLength(3);

    // Sort by receivedAt to compare against the input payment order.
    delivered.sort((a, b) => {
      const ta = new Date(a.parsed.data.receivedAt).getTime();
      const tb = new Date(b.parsed.data.receivedAt).getTime();
      if (ta !== tb) return ta - tb;
      return Number(a.parsed.data.receiptId) - Number(b.parsed.data.receiptId);
    });

    const expectations = [
      { amount: 300, mode: "cash", paid: 300,  balance: 700, status: "partial" },
      { amount: 200, mode: "upi",  paid: 500,  balance: 500, status: "partial" },
      { amount: 500, mode: "card", paid: 1000, balance: 0,   status: "paid"    },
    ];

    for (let i = 0; i < 3; i++) {
      const d = delivered[i]!;
      const exp = expectations[i]!;

      // Envelope shape
      expect(d.parsed.type).toBe("billing.payment_received");
      expect(typeof d.parsed.id).toBe("string");
      expect(d.parsed.data.billNumber).toBe(billNumber);
      expect(d.parsed.data.billId).toBe(billId);

      // Running balance math — values are serialised as numeric strings
      // ("300" / "300.00"), so compare numerically.
      expect(Number(d.parsed.data.amount)).toBe(exp.amount);
      expect(d.parsed.data.paymentMode).toBe(exp.mode);
      expect(Number(d.parsed.data.amountPaid)).toBe(exp.paid);
      expect(Number(d.parsed.data.balanceDue)).toBe(exp.balance);
      expect(d.parsed.data.paymentStatus).toBe(exp.status);
      expect(Number(d.parsed.data.netAmount)).toBe(NET);

      // Signed transport headers
      const sig = d.headers["x-hims-signature"];
      expect(sig).toBeTruthy();
      expect(d.headers["x-hims-event-type"]).toBe("billing.payment_received");
      expect(d.headers["x-hims-event-id"]).toBe(d.parsed.id);
      expect(d.headers["x-hims-checksum-sha256"]).toMatch(/^[a-f0-9]{64}$/);
      expect(verifyWireSignature(subSecret, d.body, sig!)).toBe(true);

      // The card receipt is the one carrying full PAN in payment_reference.
      // Either the helper drops payment_reference entirely (current behavior)
      // or it must be masked — full PAN must not be in the wire body.
      assertNoPii(d.body);
    }

    // The card receipt's masked tail should still be present so partners can
    // reconcile transactions, even though full PAN is not.
    const cardDelivery = delivered[2]!;
    expect(cardDelivery.parsed.data.cardLast4).toBe("1111");
  });

  it("reverses a receipt via /receipts/:id/cancel and delivers a signed billing.refunded with post-refund balance", async () => {
    received.length = 0;

    const NET = 800;
    const { id: billId, billNumber } = await freshBill(NET);

    // Pay it down with a single 800 cash receipt to make the bill 'paid'.
    const pay = await request()
      .post("/api/billing/engine/payments")
      .set("Authorization", `Bearer ${token}`)
      .send({ billId, payments: [{ amount: 800, paymentMode: "cash" }] });
    expect(pay.status).toBe(201);
    const receiptId = Number(pay.body.receipts[0].id);

    await waitForDeliveries(
      () => deliveriesFor("billing.payment_received", billNumber).length >= 1,
    );

    // Reverse the receipt — billing_manager / org_admin only. We are org_admin.
    const cancel = await request()
      .post(`/api/billing/engine/receipts/${receiptId}/cancel`)
      .set("Authorization", `Bearer ${token}`)
      .send({ reason: "Patient overpaid" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.success).toBe(true);

    await waitForDeliveries(
      () => deliveriesFor("billing.refunded", billNumber).length >= 1,
    );
    const delivered = deliveriesFor("billing.refunded", billNumber);
    expect(delivered).toHaveLength(1);

    const d = delivered[0]!;
    expect(d.parsed.type).toBe("billing.refunded");
    expect(d.parsed.data.billNumber).toBe(billNumber);
    expect(d.parsed.data.billId).toBe(billId);
    // Amount is the abs(receipt.amount), running balance reverts to NET, paid to 0.
    expect(Number(d.parsed.data.amount)).toBe(800);
    expect(Number(d.parsed.data.amountPaid)).toBe(0);
    expect(Number(d.parsed.data.balanceDue)).toBe(NET);
    expect(d.parsed.data.paymentStatus).toBe("pending");
    expect(d.parsed.data.reason).toBe("Patient overpaid");
    expect(typeof d.parsed.data.reversalReceiptNumber).toBe("string");
    expect(d.parsed.data.reversalReceiptNumber.length).toBeGreaterThan(0);

    // Signed transport
    const sig = d.headers["x-hims-signature"];
    expect(sig).toBeTruthy();
    expect(d.headers["x-hims-event-type"]).toBe("billing.refunded");
    expect(verifyWireSignature(subSecret, d.body, sig!)).toBe(true);

    // No PII in the refund payload either.
    assertNoPii(d.body);
  });
});
