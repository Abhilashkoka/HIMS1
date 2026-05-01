import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #781: vendor-advance settle/void invariants.
 *
 * The advance-payment flow in artifacts/api-server/src/routes/finance.ts
 * enforces several guards that protect the books. These tests pin them down
 * end-to-end against a real database, exercising the actual HTTP routes:
 *
 *   POST /api/finance/vendor-payments              (create draft advance)
 *   POST /api/finance/vendor-payments/:id/approve  (post Dr 1150 / Cr Bank)
 *   POST /api/finance/vendor-payments/:id/void     (reverse approval)
 *   POST /api/finance/vendor-payments/:id/settle   (post Dr 2101 / Cr 1150)
 *
 * Cases covered (one per `it`):
 *   (a) settling more than `advance_outstanding` → 400, no state change
 *   (b) settling against another supplier's invoice → 400, no state change
 *   (c.1) settle on a draft advance → 400 "payment is draft"
 *   (c.2) settle on a voided advance → 400 "payment is voided"
 *   (e+d) happy path posts Dr 2101 / Cr 1150 with correct amounts and
 *         decrements both `advance_outstanding` and supplier outstanding;
 *         then plain /void after the partial settlement is rejected.
 *
 * Follow-ups (#858, #859) bundled into this same suite to share setup:
 *   (f) settling against an invoice in a different branch is rejected; the
 *       same-branch invoice still settles successfully (sanity check).
 *   (g) /void-with-reversals on a partially-settled advance reverses every
 *       settlement journal AND the original advance journal, restores the
 *       invoice + supplier outstanding, and marks the payment voided with
 *       cleared settlements and zero advance_outstanding.
 */

const TAG = `__vpadv__${process.pid}`;
const ORG_ID = 1;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

let app: any;
let request: any;

let branchId = 0;
let branchBId = 0;
let supplierAId = 0;
let supplierBId = 0;
let invoiceAId = 0;
let invoiceA2Id = 0;
let invoiceBId = 0;
let bankAccountId = 0;
let apAcctId = 0;
let advAcctId = 0;
let adminUserId = 0;
let adminToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function waitForRow(q: string, params: any[], maxMs = 5000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const r = await pool.query(q, params);
    if (r.rows.length > 0) return r.rows[0];
    await new Promise(res => setTimeout(res, 100));
  }
  throw new Error(`Timed out waiting for row from: ${q}`);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // The finance bootstrap seeds the chart of accounts and the financial
  // periods for org 1 asynchronously after the app loads. Wait for the
  // accounts and an open period to exist before continuing.
  await waitForRow(
    `SELECT id FROM fin_account_master WHERE org_id = $1 AND account_code = '1150' AND deleted_at IS NULL`,
    [ORG_ID],
  );
  await waitForRow(
    `SELECT id FROM fin_account_master WHERE org_id = $1 AND account_code = '2101' AND deleted_at IS NULL`,
    [ORG_ID],
  );
  await waitForRow(
    `SELECT id FROM fin_account_master WHERE org_id = $1 AND account_code = '1111' AND deleted_at IS NULL`,
    [ORG_ID],
  );
  await waitForRow(
    `SELECT id FROM fin_financial_periods WHERE org_id = $1 AND status = 'open' LIMIT 1`,
    [ORG_ID],
  );

  // Two branches: payments live in branch A; branch B exists only so we can
  // assert that a settle attempt against an invoice from another branch is
  // rejected (case (f), follow-up #859).
  const b = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${ORG_ID}, ${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);
  const bb = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${ORG_ID}, ${`${TAG}-brB`}, ${`${TAG} branch B`}, 'branch', true) RETURNING id
  `);
  branchBId = Number((bb.rows[0] as any).id);

  // Two suppliers, each starting with a known outstanding balance so we can
  // verify the settle endpoint decrements supplier outstanding.
  const sa = await pool.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code, current_outstanding)
     VALUES ($1,$2,$2,10000) RETURNING id`,
    [ORG_ID, `${TAG}-supA`],
  );
  supplierAId = Number(sa.rows[0].id);
  const sb = await pool.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code, current_outstanding)
     VALUES ($1,$2,$2,10000) RETURNING id`,
    [ORG_ID, `${TAG}-supB`],
  );
  supplierBId = Number(sb.rows[0].id);

  // One purchase invoice per supplier, both in the same branch as the test
  // payments so the supplier-mismatch case is the only difference between
  // the two.
  const ia = await pool.query(
    `INSERT INTO fin_purchase_invoices
       (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date,
        gross_amount, total_amount, net_payable, amount_outstanding, status)
     VALUES ($1,$2,$3,$4,$5,CURRENT_DATE,10000,10000,10000,10000,'approved') RETURNING id`,
    [ORG_ID, branchId, `${TAG}-INVA`, `${TAG}-INVA`, supplierAId],
  );
  invoiceAId = Number(ia.rows[0].id);
  const ib = await pool.query(
    `INSERT INTO fin_purchase_invoices
       (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date,
        gross_amount, total_amount, net_payable, amount_outstanding, status)
     VALUES ($1,$2,$3,$4,$5,CURRENT_DATE,10000,10000,10000,10000,'approved') RETURNING id`,
    [ORG_ID, branchId, `${TAG}-INVB`, `${TAG}-INVB`, supplierBId],
  );
  invoiceBId = Number(ib.rows[0].id);

  // A second invoice for supplier-A, but in branch B. Used by case (f) to
  // confirm that a payment created in branch A cannot settle against it.
  const ia2 = await pool.query(
    `INSERT INTO fin_purchase_invoices
       (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date,
        gross_amount, total_amount, net_payable, amount_outstanding, status)
     VALUES ($1,$2,$3,$4,$5,CURRENT_DATE,10000,10000,10000,10000,'approved') RETURNING id`,
    [ORG_ID, branchBId, `${TAG}-INVA2`, `${TAG}-INVA2`, supplierAId],
  );
  invoiceA2Id = Number(ia2.rows[0].id);

  // Cache the seeded account ids for journal-line assertions.
  const ba = await pool.query(
    `SELECT id FROM fin_account_master WHERE org_id = $1 AND account_code = '1111' AND deleted_at IS NULL`,
    [ORG_ID],
  );
  bankAccountId = Number(ba.rows[0].id);
  const ap = await pool.query(
    `SELECT id FROM fin_account_master WHERE org_id = $1 AND account_code = '2101' AND deleted_at IS NULL`,
    [ORG_ID],
  );
  apAcctId = Number(ap.rows[0].id);
  const adv = await pool.query(
    `SELECT id FROM fin_account_master WHERE org_id = $1 AND account_code = '1150' AND deleted_at IS NULL`,
    [ORG_ID],
  );
  advAcctId = Number(adv.rows[0].id);

  // Admin user + JWT. Putting branchId in the JWT makes `getUser(req).branchId`
  // return our branch on POST /finance/vendor-payments so the new payment
  // row lands in the same branch as the seeded invoices.
  const u = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${ORG_ID}, ${`${TAG}-adm`}, 'x', ${`${TAG}-adm`}, 'org_admin', NULL, true) RETURNING id
  `);
  adminUserId = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const adminSessionId = Number((s.rows[0] as any).id);
  adminToken = jwt.sign(
    {
      userId: adminUserId,
      username: `${TAG}-adm`,
      role: "org_admin",
      branchId,
      sessionId: adminSessionId,
      orgId: ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

async function createAdvance(grossAmount: number) {
  const r = await request()
    .post("/api/finance/vendor-payments")
    .set("Authorization", `Bearer ${adminToken}`)
    .send({
      payment_date: new Date().toISOString().slice(0, 10),
      supplier_id: supplierAId,
      payment_mode: "neft",
      bank_account_id: bankAccountId,
      gross_amount: grossAmount,
      tds_amount: 0,
      utr_number: `${TAG}-${Math.random().toString(36).slice(2, 10)}`,
      is_advance: true,
      notes: "task-781 advance",
    });
  expect(r.status).toBe(200);
  expect(r.body.is_advance).toBe(true);
  return r.body;
}

async function approveAdvance(paymentId: number) {
  const r = await request()
    .post(`/api/finance/vendor-payments/${paymentId}/approve`)
    .set("Authorization", `Bearer ${adminToken}`)
    .send({});
  expect(r.status).toBe(200);
  return r.body;
}

describe("Task #781: vendor advance settle/void invariants", () => {
  it("(a) rejects settling more than the remaining advance_outstanding", async () => {
    const adv = await createAdvance(10000);
    await approveAdvance(adv.id);

    const r = await request()
      .post(`/api/finance/vendor-payments/${adv.id}/settle`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ allocations: [{ invoice_id: invoiceAId, amount: 10001 }] });

    expect(r.status).toBe(400);
    expect(String(r.body.error || "")).toMatch(/exceeds remaining advance/i);

    // No state change: advance_outstanding still equal to gross.
    const cur = await pool.query(
      `SELECT advance_outstanding, advance_settlements FROM fin_vendor_payments WHERE id = $1`,
      [adv.id],
    );
    expect(Number(cur.rows[0].advance_outstanding)).toBeCloseTo(10000, 2);
    const settlements = Array.isArray(cur.rows[0].advance_settlements)
      ? cur.rows[0].advance_settlements
      : JSON.parse(cur.rows[0].advance_settlements || "[]");
    expect(settlements).toHaveLength(0);
  });

  it("(b) rejects settling against an invoice belonging to a different supplier", async () => {
    const adv = await createAdvance(10000);
    await approveAdvance(adv.id);

    const r = await request()
      .post(`/api/finance/vendor-payments/${adv.id}/settle`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ allocations: [{ invoice_id: invoiceBId, amount: 1000 }] });

    expect(r.status).toBe(400);
    expect(String(r.body.error || "")).toMatch(/validation failed/i);
    expect(JSON.stringify(r.body.details || [])).toMatch(/different supplier/i);

    // Supplier-B's invoice and supplier-B's outstanding are untouched.
    const inv = await pool.query(
      `SELECT amount_paid, amount_outstanding FROM fin_purchase_invoices WHERE id = $1`,
      [invoiceBId],
    );
    expect(Number(inv.rows[0].amount_paid)).toBeCloseTo(0, 2);
    expect(Number(inv.rows[0].amount_outstanding)).toBeCloseTo(10000, 2);

    const cur = await pool.query(
      `SELECT advance_outstanding FROM fin_vendor_payments WHERE id = $1`,
      [adv.id],
    );
    expect(Number(cur.rows[0].advance_outstanding)).toBeCloseTo(10000, 2);
  });

  it("(c.1) rejects settle on a draft advance (not yet approved)", async () => {
    const adv = await createAdvance(10000);
    // Intentionally NOT approved → status remains 'draft'.

    const r = await request()
      .post(`/api/finance/vendor-payments/${adv.id}/settle`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ allocations: [{ invoice_id: invoiceAId, amount: 1000 }] });

    expect(r.status).toBe(400);
    expect(String(r.body.error || "")).toMatch(/payment is draft/i);
  });

  it("(c.2) rejects settle on a voided advance", async () => {
    const adv = await createAdvance(10000);
    await approveAdvance(adv.id);

    // Void the advance with no prior settlements (allowed because settled=0).
    const v = await request()
      .post(`/api/finance/vendor-payments/${adv.id}/void`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "task-781 pre-settle void" });
    expect(v.status).toBe(200);

    const r = await request()
      .post(`/api/finance/vendor-payments/${adv.id}/settle`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ allocations: [{ invoice_id: invoiceAId, amount: 1000 }] });

    expect(r.status).toBe(400);
    expect(String(r.body.error || "")).toMatch(/payment is voided/i);
  });

  it("(e) happy path posts Dr 2101 / Cr 1150 and updates balances; (d) /void after partial settlement is rejected", async () => {
    const adv = await createAdvance(10000);
    await approveAdvance(adv.id);

    // Snapshot supplier + invoice outstanding before settling so the test is
    // robust against any state nudges from earlier cases.
    const invBefore = await pool.query(
      `SELECT amount_paid, amount_outstanding FROM fin_purchase_invoices WHERE id = $1`,
      [invoiceAId],
    );
    const supBefore = await pool.query(
      `SELECT current_outstanding FROM fin_suppliers WHERE id = $1`,
      [supplierAId],
    );
    const invOutBefore = Number(invBefore.rows[0].amount_outstanding);
    const invPaidBefore = Number(invBefore.rows[0].amount_paid);
    const supOutBefore = Number(supBefore.rows[0].current_outstanding);

    // Partial settle: 5000 of the 10000 advance against invoiceA.
    const r = await request()
      .post(`/api/finance/vendor-payments/${adv.id}/settle`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ allocations: [{ invoice_id: invoiceAId, amount: 5000 }] });
    expect(r.status).toBe(200);
    const settlementJournalId = r.body.settlement_journal_entry_id;
    expect(settlementJournalId).toBeTruthy();

    // Journal entry header is posted and balanced.
    const je = await pool.query(
      `SELECT entry_type, status, source_module, total_debit, total_credit
         FROM fin_journal_entries WHERE id = $1`,
      [settlementJournalId],
    );
    expect(je.rows[0].status).toBe("posted");
    expect(je.rows[0].source_module).toBe("vendor_advance_settle");
    expect(Number(je.rows[0].total_debit)).toBeCloseTo(5000, 2);
    expect(Number(je.rows[0].total_credit)).toBeCloseTo(5000, 2);

    // Journal lines: Dr 2101 (Accounts Payable) 5000 / Cr 1150 (Advance to Suppliers) 5000
    const lines = await pool.query(
      `SELECT account_id, debit_amount, credit_amount
         FROM fin_journal_lines WHERE journal_entry_id = $1 ORDER BY line_number`,
      [settlementJournalId],
    );
    expect(lines.rows).toHaveLength(2);
    const apLine = lines.rows.find((l: any) => Number(l.account_id) === apAcctId) as any;
    const advLine = lines.rows.find((l: any) => Number(l.account_id) === advAcctId) as any;
    expect(apLine).toBeTruthy();
    expect(advLine).toBeTruthy();
    expect(Number(apLine.debit_amount)).toBeCloseTo(5000, 2);
    expect(Number(apLine.credit_amount)).toBeCloseTo(0, 2);
    expect(Number(advLine.credit_amount)).toBeCloseTo(5000, 2);
    expect(Number(advLine.debit_amount)).toBeCloseTo(0, 2);

    // advance_outstanding decremented from 10000 → 5000 and a settlement
    // record was appended.
    const after = await pool.query(
      `SELECT advance_outstanding, advance_settlements
         FROM fin_vendor_payments WHERE id = $1`,
      [adv.id],
    );
    expect(Number(after.rows[0].advance_outstanding)).toBeCloseTo(5000, 2);
    const settlements = Array.isArray(after.rows[0].advance_settlements)
      ? after.rows[0].advance_settlements
      : JSON.parse(after.rows[0].advance_settlements || "[]");
    expect(settlements).toHaveLength(1);
    expect(Number(settlements[0].invoice_id)).toBe(invoiceAId);
    expect(Number(settlements[0].amount)).toBeCloseTo(5000, 2);
    expect(Number(settlements[0].journal_entry_id)).toBe(Number(settlementJournalId));

    // Invoice and supplier outstanding both fall by 5000.
    const invAfter = await pool.query(
      `SELECT amount_paid, amount_outstanding, status FROM fin_purchase_invoices WHERE id = $1`,
      [invoiceAId],
    );
    expect(Number(invAfter.rows[0].amount_paid)).toBeCloseTo(invPaidBefore + 5000, 2);
    expect(Number(invAfter.rows[0].amount_outstanding)).toBeCloseTo(invOutBefore - 5000, 2);

    const supAfter = await pool.query(
      `SELECT current_outstanding FROM fin_suppliers WHERE id = $1`,
      [supplierAId],
    );
    expect(Number(supAfter.rows[0].current_outstanding)).toBeCloseTo(
      Math.max(0, supOutBefore - 5000),
      2,
    );

    // (d) Now /void must refuse because half of the advance is already settled.
    const v = await request()
      .post(`/api/finance/vendor-payments/${adv.id}/void`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "task-781 attempted void after partial settle" });
    expect(v.status).toBe(400);
    expect(String(v.body.error || "")).toMatch(/already been settled/i);

    // Status remains approved — void was rejected before writing.
    const stillApproved = await pool.query(
      `SELECT status FROM fin_vendor_payments WHERE id = $1`,
      [adv.id],
    );
    expect(stillApproved.rows[0].status).toBe("approved");
  });

  it("(f) rejects settling against an invoice in a different branch; same-branch invoice still settles", async () => {
    // Follow-up #859: the settle route guards each invoice with
    // `branch_id IS NOT DISTINCT FROM payment.branch_id`. Without it, an
    // advance taken at branch A could quietly settle invoices at branch B
    // and silently corrupt branch-level outstandings / P&L.
    const adv = await createAdvance(10000); // payment lands in branch A
    await approveAdvance(adv.id);

    // Snapshot the cross-branch invoice so we can prove it's untouched.
    const invBBefore = await pool.query(
      `SELECT amount_paid, amount_outstanding FROM fin_purchase_invoices WHERE id = $1`,
      [invoiceA2Id],
    );

    const cross = await request()
      .post(`/api/finance/vendor-payments/${adv.id}/settle`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ allocations: [{ invoice_id: invoiceA2Id, amount: 1000 }] });
    expect(cross.status).toBe(400);
    expect(String(cross.body.error || "")).toMatch(/validation failed/i);
    expect(JSON.stringify(cross.body.details || [])).toMatch(/not found in this branch/i);

    // The branch-B invoice is byte-identical after the rejected attempt.
    const invBAfter = await pool.query(
      `SELECT amount_paid, amount_outstanding FROM fin_purchase_invoices WHERE id = $1`,
      [invoiceA2Id],
    );
    expect(Number(invBAfter.rows[0].amount_paid)).toBeCloseTo(
      Number(invBBefore.rows[0].amount_paid),
      2,
    );
    expect(Number(invBAfter.rows[0].amount_outstanding)).toBeCloseTo(
      Number(invBBefore.rows[0].amount_outstanding),
      2,
    );

    // The advance also wasn't decremented (rejection is pre-write).
    const advAfter = await pool.query(
      `SELECT advance_outstanding, advance_settlements FROM fin_vendor_payments WHERE id = $1`,
      [adv.id],
    );
    expect(Number(advAfter.rows[0].advance_outstanding)).toBeCloseTo(10000, 2);
    const settlementsAfter = Array.isArray(advAfter.rows[0].advance_settlements)
      ? advAfter.rows[0].advance_settlements
      : JSON.parse(advAfter.rows[0].advance_settlements || "[]");
    expect(settlementsAfter).toHaveLength(0);

    // Sanity: the same advance still settles cleanly against an invoice
    // that does live in branch A — proving the guard isn't over-strict.
    const ok = await request()
      .post(`/api/finance/vendor-payments/${adv.id}/settle`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ allocations: [{ invoice_id: invoiceAId, amount: 1000 }] });
    expect(ok.status).toBe(200);
    expect(ok.body.settlement_journal_entry_id).toBeTruthy();
  });

  it("(g) /void-with-reversals undoes settlement journals and restores invoice + supplier balances", async () => {
    // Follow-up #858: this is the only path that can clean up a partially
    // settled advance — the plain /void rejects once anything has been
    // settled (case (d)). A regression here would silently corrupt the books.
    const adv = await createAdvance(10000);
    const approved = await approveAdvance(adv.id);
    const advJeId = Number(approved.journal_entry_id);
    expect(advJeId).toBeTruthy();

    // Snapshot invoice + supplier outstanding before the partial settle so
    // the post-void state can be compared back to "as if nothing happened".
    const invBefore = await pool.query(
      `SELECT amount_paid, amount_outstanding FROM fin_purchase_invoices WHERE id = $1`,
      [invoiceAId],
    );
    const supBefore = await pool.query(
      `SELECT current_outstanding FROM fin_suppliers WHERE id = $1`,
      [supplierAId],
    );
    const invPaidBefore = Number(invBefore.rows[0].amount_paid);
    const invOutBefore = Number(invBefore.rows[0].amount_outstanding);
    const supOutBefore = Number(supBefore.rows[0].current_outstanding);

    // Partial settle: 2000 of the 10000 advance.
    const settle = await request()
      .post(`/api/finance/vendor-payments/${adv.id}/settle`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ allocations: [{ invoice_id: invoiceAId, amount: 2000 }] });
    expect(settle.status).toBe(200);
    const settleJeId = Number(settle.body.settlement_journal_entry_id);
    expect(settleJeId).toBeTruthy();

    // Void with reversals — must succeed even though something is settled.
    const v = await request()
      .post(`/api/finance/vendor-payments/${adv.id}/void-with-reversals`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "task-781 follow-up #858 coverage of unwind path" });
    expect(v.status).toBe(200);
    const advReversalId = Number(v.body.reversal_journal_entry_id);
    expect(advReversalId).toBeTruthy();

    // Both originals are now 'reversed' and `reversed_by` points at the
    // new reversal entry id (NOT a user id — the column is reused that way
    // by the void path; see finance.ts).
    const settleJeAfter = await pool.query(
      `SELECT status, reversed_by FROM fin_journal_entries WHERE id = $1`,
      [settleJeId],
    );
    expect(settleJeAfter.rows[0].status).toBe("reversed");
    expect(Number(settleJeAfter.rows[0].reversed_by)).toBeGreaterThan(0);

    const advJeAfter = await pool.query(
      `SELECT status, reversed_by FROM fin_journal_entries WHERE id = $1`,
      [advJeId],
    );
    expect(advJeAfter.rows[0].status).toBe("reversed");
    expect(Number(advJeAfter.rows[0].reversed_by)).toBe(advReversalId);

    // The advance reversal entry is posted, balanced, and tagged correctly.
    const advRev = await pool.query(
      `SELECT status, source_module, is_reversal, total_debit, total_credit, source_id
         FROM fin_journal_entries WHERE id = $1`,
      [advReversalId],
    );
    expect(advRev.rows[0].status).toBe("posted");
    expect(advRev.rows[0].source_module).toBe("vendor_payment_void");
    expect(advRev.rows[0].is_reversal).toBe(true);
    expect(Number(advRev.rows[0].source_id)).toBe(adv.id);
    expect(Number(advRev.rows[0].total_debit)).toBeCloseTo(
      Number(advRev.rows[0].total_credit),
      2,
    );

    // A separate settlement-reversal entry exists, also tagged correctly,
    // sourced to the same payment id, with debit=credit=2000 (matches the
    // settle amount we reversed).
    const settleRev = await pool.query(
      `SELECT id, status, source_module, is_reversal, total_debit, total_credit
         FROM fin_journal_entries
        WHERE source_module = 'vendor_payment_void'
          AND is_reversal = true
          AND source_id = $1
          AND id <> $2
        ORDER BY id`,
      [adv.id, advReversalId],
    );
    expect(settleRev.rows.length).toBeGreaterThanOrEqual(1);
    const sRev = settleRev.rows[0] as any;
    expect(sRev.status).toBe("posted");
    expect(sRev.is_reversal).toBe(true);
    expect(Number(sRev.total_debit)).toBeCloseTo(2000, 2);
    expect(Number(sRev.total_credit)).toBeCloseTo(2000, 2);

    // Invoice + supplier outstanding are fully restored to the pre-settle
    // snapshot — the unwind matches the original mutation exactly.
    const invAfter = await pool.query(
      `SELECT amount_paid, amount_outstanding FROM fin_purchase_invoices WHERE id = $1`,
      [invoiceAId],
    );
    expect(Number(invAfter.rows[0].amount_paid)).toBeCloseTo(invPaidBefore, 2);
    expect(Number(invAfter.rows[0].amount_outstanding)).toBeCloseTo(invOutBefore, 2);

    const supAfter = await pool.query(
      `SELECT current_outstanding FROM fin_suppliers WHERE id = $1`,
      [supplierAId],
    );
    expect(Number(supAfter.rows[0].current_outstanding)).toBeCloseTo(supOutBefore, 2);

    // Payment ends voided with cleared settlements and zero outstanding.
    const pay = await pool.query(
      `SELECT status, advance_outstanding, advance_settlements FROM fin_vendor_payments WHERE id = $1`,
      [adv.id],
    );
    expect(pay.rows[0].status).toBe("voided");
    expect(Number(pay.rows[0].advance_outstanding)).toBeCloseTo(0, 2);
    const settlements = Array.isArray(pay.rows[0].advance_settlements)
      ? pay.rows[0].advance_settlements
      : JSON.parse(pay.rows[0].advance_settlements || "[]");
    expect(settlements).toHaveLength(0);
  });
});
