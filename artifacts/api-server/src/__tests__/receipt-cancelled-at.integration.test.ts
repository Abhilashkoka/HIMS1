import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #822: Cover the `payment_receipts.cancelled_at` stamp on the
 * receipt-reversal route end-to-end.
 *
 * POST /api/billing/engine/receipts/:id/cancel (billing-engine.ts ~L1390)
 * sets `is_cancelled = true`, `cancelled_by`, `cancellation_reason` and
 * `cancelled_at = NOW()` on the original receipt, then inserts a reversal
 * receipt (negative amount, `REV-`-prefixed payment_reference). Like the
 * bill-cancellation paths guarded by Task #242, the `cancelled_at` stamp
 * had no automated test, so a refactor could silently drop it and degrade
 * the "who reversed which receipt and when" trail used by partner reports
 * and finance reconciliation.
 *
 * This drives the real HTTP route against a freshly-paid bill + receipt and
 * asserts both halves of the reversal: the original receipt's `cancelled_at`
 * is non-null and recent, and the reversal receipt row exists with a
 * negative amount and a `REV-`-prefixed payment reference.
 *
 * NOTE (deviation from task wording): the task says "REV-prefixed receipt
 * number", but the route puts the `REV-` prefix on `payment_reference`
 * (the reversal's own receipt_number is the standard `RCP/...` sequence).
 * The assertions therefore check `payment_reference` for the `REV-` prefix.
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__rca__${process.pid}_${Date.now().toString(36)}`;
const SHORT = `R${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 1;

let branchId = 0;
let patientId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";

const seededBillIds: number[] = [];

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

beforeAll(async () => {
  // Older DBs may pre-date the cancellation columns; make sure the stamp
  // column exists before the route ever touches it.
  await exec(sql`
    ALTER TABLE payment_receipts
      ADD COLUMN IF NOT EXISTS cancelled_at timestamptz
  `);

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
    VALUES (${`${TAG}-br`.slice(0, 20)}, ${`${TAG} branch`}, 'branch', true) RETURNING id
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
    VALUES (${`${SHORT}-pt`}, 'Reversed', 'Receipt', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);
});

afterAll(async () => {
  // Order matters: receipts reference patient_bills, so drop receipts first.
  if (seededBillIds.length) {
    const billIdList = sql.raw(`ARRAY[${seededBillIds.join(",")}]::int[]`);
    await exec(sql`DELETE FROM payment_receipts WHERE bill_id = ANY(${billIdList})`).catch(() => {});
    await exec(sql`DELETE FROM patient_bills WHERE id = ANY(${billIdList})`).catch(() => {});
  }
  if (patientId)       await exec(sql`DELETE FROM patients WHERE id = ${patientId}`).catch(() => {});
  if (adminSessionId)  await exec(sql`DELETE FROM auth_sessions WHERE id = ${adminSessionId}`).catch(() => {});
  if (adminUserId)     await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserId}`).catch(() => {});
  if (branchId)        await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`).catch(() => {});
});

/**
 * Seed a fully-paid bill plus the cash receipt that paid it, mirroring what
 * a real over-the-counter payment leaves behind. Returns the ids/number the
 * reversal route needs.
 */
async function insertPaidBillWithReceipt(): Promise<{
  billId: number;
  receiptId: number;
  receiptNumber: string;
}> {
  const r = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status
    )
    VALUES (
      ${ORG_ID}, ${branchId}, ${`${SHORT}-${Math.random().toString(36).slice(2, 10)}`},
      ${patientId}, 'opd', '[]'::jsonb, 500, 500, '500', '0', 'paid'
    ) RETURNING id
  `);
  const billId = Number((r.rows[0] as any).id);
  seededBillIds.push(billId);

  const receiptNumber = `${SHORT}-rcpt-${Math.random().toString(36).slice(2, 8)}`;
  const rc = await exec(sql`
    INSERT INTO payment_receipts (
      org_id, branch_id, receipt_number, bill_id, patient_id,
      payment_mode, amount
    )
    VALUES (
      ${ORG_ID}, ${branchId}, ${receiptNumber}, ${billId}, ${patientId},
      'cash', '500'
    ) RETURNING id
  `);
  const receiptId = Number((rc.rows[0] as any).id);
  return { billId, receiptId, receiptNumber };
}

async function readReceiptCancel(receiptId: number): Promise<{
  cancelled_at: string | null;
  is_cancelled: boolean;
  cancelled_by: number | null;
}> {
  const r = await exec(sql`
    SELECT cancelled_at, is_cancelled, cancelled_by
    FROM payment_receipts WHERE id = ${receiptId}
  `);
  return r.rows[0] as any;
}

function assertRecent(ts: string | null) {
  expect(ts).not.toBeNull();
  const ms = new Date(ts as string).getTime();
  expect(Number.isFinite(ms)).toBe(true);
  // Generous skew for DB-clock vs Node-clock; the route just ran NOW().
  const ageMs = Date.now() - ms;
  expect(ageMs).toBeGreaterThanOrEqual(-5_000);
  expect(ageMs).toBeLessThan(60_000);
}

describe("Task #822: reversing a paid receipt stamps payment_receipts.cancelled_at", () => {
  it("stamps cancelled_at on the original receipt and creates the reversal receipt", async () => {
    const { billId, receiptId, receiptNumber } = await insertPaidBillWithReceipt();

    const before = await readReceiptCancel(receiptId);
    expect(before.cancelled_at).toBeNull();
    expect(before.is_cancelled).toBe(false);

    const r = await request()
      .post(`/api/billing/engine/receipts/${receiptId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Duplicate payment" });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(typeof r.body.reversalReceipt).toBe("string");

    // Half 1: the original receipt is marked cancelled, with a recent stamp
    // and the reversing admin recorded as the canceller.
    const after = await readReceiptCancel(receiptId);
    expect(after.is_cancelled).toBe(true);
    expect(Number(after.cancelled_by)).toBe(adminUserId);
    assertRecent(after.cancelled_at);

    // Half 2: a reversal receipt row exists for the same bill — negative
    // amount, REV-prefixed payment_reference pointing at the original.
    const reversalRes = await exec(sql`
      SELECT amount, payment_reference, receipt_number, is_cancelled
      FROM payment_receipts
      WHERE bill_id = ${billId} AND id <> ${receiptId}
    `);
    expect(reversalRes.rows.length).toBe(1);
    const reversal = reversalRes.rows[0] as any;
    expect(Number(reversal.amount)).toBe(-500);
    expect(reversal.payment_reference).toBe(`REV-${receiptNumber}`);
    expect(String(reversal.payment_reference).startsWith("REV-")).toBe(true);
    // The reversal row itself is not a cancelled receipt.
    expect(reversal.is_cancelled).toBe(false);
    // The route's reported reversal number matches the persisted row.
    expect(reversal.receipt_number).toBe(r.body.reversalReceipt);
  });

  it("refuses to reverse an already-cancelled receipt (no double-stamp)", async () => {
    const { receiptId } = await insertPaidBillWithReceipt();

    const first = await request()
      .post(`/api/billing/engine/receipts/${receiptId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Wrong amount" });
    expect(first.status).toBe(200);

    const firstStamp = (await readReceiptCancel(receiptId)).cancelled_at;
    expect(firstStamp).not.toBeNull();

    const second = await request()
      .post(`/api/billing/engine/receipts/${receiptId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Wrong amount again" });
    expect(second.status).toBe(400);

    // The original stamp must be untouched by the rejected second attempt.
    const afterStamp = (await readReceiptCancel(receiptId)).cancelled_at;
    expect(afterStamp).toBe(firstStamp);
  });
});
