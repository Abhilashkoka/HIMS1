import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Integration coverage for the two-direction bank-recon flow:
 *   GET  /api/finance/bank-recon/suggestions
 *   GET  /api/finance/bank-recon/unmatched-payments
 *   POST /api/finance/bank-recon/match
 *
 * The endpoints now reconcile BOTH outgoing vendor payments (statement DEBIT
 * ↔ vendor-payment journal CREDIT on the bank) and incoming customer/patient
 * receipts (statement CREDIT ↔ receipt journal DEBIT on the bank). These
 * tests verify that:
 *   - suggestions + unmatched-payments tag each candidate with the right
 *     `direction`,
 *   - an outgoing debit row matches its vendor-payment journal,
 *   - an incoming credit row matches its receipt journal,
 *   - cross-direction matches (debit ↔ receipt, credit ↔ vendor-payment) are
 *     rejected, and
 *   - confirming a match actually links the statement row to the journal entry
 *     and flips its status to 'matched'.
 *
 * Follows the jwt + direct-SQL fixture pattern from
 * three-way-match.integration.test.ts and bank-recon-matched-unmatch.
 */

let app: any;
let request: any;

const TAG = `__brsm__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

let orgId = 0;
let branchId = 0;
let userId = 0;
let sessionId = 0;
let token = "";
let bankAccountId = 0;
let supplierId = 0;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

let jeSeq = 0;
function uniq(prefix: string) {
  jeSeq += 1;
  return `${TAG}-${prefix}-${jeSeq}`;
}

// Outgoing: a posted vendor-payment journal that CREDITS the bank account,
// plus the matching fin_vendor_payments row.
async function seedVendorPayment(opts: {
  date: string;
  amount: number;
  utr?: string | null;
  cheque?: string | null;
}): Promise<{ journalEntryId: number; paymentId: number }> {
  const je = await pool.query(
    `INSERT INTO fin_journal_entries
       (org_id, branch_id, entry_number, entry_date, entry_type, narration,
        total_debit, total_credit, status, source_module, prepared_by, created_by, posted_at)
     VALUES ($1,$2,$3,$4,'payment','vendor payment seed',$5,$5,'posted','vendor_payment',$6,$6,NOW())
     RETURNING id`,
    [orgId, branchId, uniq("VPJE"), opts.date, opts.amount, userId],
  );
  const journalEntryId = Number(je.rows[0].id);
  await pool.query(
    `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount)
     VALUES ($1, 1, $2, 0, $3)`,
    [journalEntryId, bankAccountId, opts.amount],
  );
  const vp = await pool.query(
    `INSERT INTO fin_vendor_payments
       (org_id, branch_id, payment_number, payment_date, supplier_id, payment_mode,
        bank_account_id, gross_amount, net_amount, utr_number, cheque_number,
        status, prepared_by, created_by, journal_entry_id)
     VALUES ($1,$2,$3,$4,$5,'neft',$6,$7,$7,$8,$9,'posted',$10,$10,$11)
     RETURNING id`,
    [
      orgId, branchId, uniq("VP"), opts.date, supplierId, bankAccountId,
      opts.amount, opts.utr ?? null, opts.cheque ?? null, userId, journalEntryId,
    ],
  );
  return { journalEntryId, paymentId: Number(vp.rows[0].id) };
}

// Incoming: a posted receipt journal that DEBITS the bank account. The
// source_module must be on the incoming allowlist for the bank-recon
// endpoints to treat it as a receipt.
async function seedReceiptJournal(opts: {
  date: string;
  amount: number;
  sourceModule?: string;
  narration?: string;
}): Promise<number> {
  const je = await pool.query(
    `INSERT INTO fin_journal_entries
       (org_id, branch_id, entry_number, entry_date, entry_type, narration,
        total_debit, total_credit, status, source_module, source_id, prepared_by, created_by, posted_at)
     VALUES ($1,$2,$3,$4,'receipt',$5,$6,$6,'posted',$7,$8,$9,$9,NOW())
     RETURNING id`,
    [
      orgId, branchId, uniq("RCJE"), opts.date,
      opts.narration ?? "receipt seed", opts.amount,
      opts.sourceModule ?? "patient_receipt", 999_000 + jeSeq, userId,
    ],
  );
  const journalEntryId = Number(je.rows[0].id);
  await pool.query(
    `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount)
     VALUES ($1, 1, $2, $3, 0)`,
    [journalEntryId, bankAccountId, opts.amount],
  );
  return journalEntryId;
}

async function seedStatement(opts: {
  date: string;
  debit?: number;
  credit?: number;
  description?: string;
  cheque?: string | null;
}): Promise<number> {
  const bs = await pool.query(
    `INSERT INTO fin_bank_statements
       (bank_account_id, transaction_date, description, cheque_number,
        debit_amount, credit_amount, balance, match_status, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,0,'unmatched',$7)
     RETURNING id`,
    [
      bankAccountId, opts.date, opts.description ?? "stmt seed",
      opts.cheque ?? null, opts.debit ?? 0, opts.credit ?? 0, userId,
    ],
  );
  return Number(bs.rows[0].id);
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

  // Wait for the bank-recon match columns to be present (added in
  // bootstrapFinanceTables on first request).
  for (let i = 0; i < 30; i++) {
    const r = await exec(sql`
      SELECT 1 FROM information_schema.columns
       WHERE table_name='fin_bank_statements' AND column_name='matched_journal_entry_id'
    `);
    if (r.rows.length > 0) break;
    await new Promise(res => setTimeout(res, 100));
  }

  const o = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG.slice(0, 12)}O`}, true) RETURNING id
  `);
  orgId = Number((o.rows[0] as any).id);

  const b = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-fa`}, 'x', ${`${TAG} Finance`}, 'finance_manager', NULL, true)
    RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionId = Number((s.rows[0] as any).id);
  token = jwt.sign(
    { userId, username: `${TAG}-fa`, role: "finance_manager", branchId: null, sessionId, orgId },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const bank = await pool.query(
    `INSERT INTO fin_account_master
      (org_id, branch_id, account_code, account_name, account_type, account_subtype,
       is_posting_account, is_bank_account, created_by)
     VALUES ($1,$2,$3,$4,'asset','bank',true,true,$5) RETURNING id`,
    [orgId, branchId, `${TAG}-bnk`, `${TAG} Bank`, userId],
  );
  bankAccountId = Number(bank.rows[0].id);

  const sup = await pool.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code) VALUES ($1,$2,$2) RETURNING id`,
    [orgId, `${TAG}-sup`],
  );
  supplierId = Number(sup.rows[0].id);
});

afterAll(async () => {
  await pool.query(`DELETE FROM fin_bank_statements WHERE bank_account_id = $1`, [bankAccountId]).catch(() => {});
  await pool.query(`DELETE FROM fin_vendor_payments WHERE org_id = $1`, [orgId]).catch(() => {});
  await pool.query(`DELETE FROM fin_journal_lines WHERE account_id = $1`, [bankAccountId]).catch(() => {});
  await pool.query(`DELETE FROM fin_journal_entries WHERE org_id = $1`, [orgId]).catch(() => {});
  await pool.query(`DELETE FROM fin_suppliers WHERE org_id = $1`, [orgId]).catch(() => {});
  await pool.query(`DELETE FROM fin_account_master WHERE org_id = $1`, [orgId]).catch(() => {});
  await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${userId}`).catch(() => {});
  await exec(sql`DELETE FROM auth_users WHERE id = ${userId}`).catch(() => {});
  await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`).catch(() => {});
  await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgId}`).catch(() => {});
});

describe("GET /finance/bank-recon/suggestions: two-direction scoring", () => {
  it("suggests an outgoing pair (stmt debit ↔ vendor-payment credit) tagged direction=outgoing with a UTR boost", async () => {
    const date = "2026-06-10";
    const { journalEntryId } = await seedVendorPayment({ date, amount: 7500, utr: "UTROUT001" });
    const stmtId = await seedStatement({
      date, debit: 7500, description: "NEFT OUT REF UTROUT001 ACME", cheque: null,
    });

    const res = await request()
      .get(`/api/finance/bank-recon/suggestions?bank_account_id=${bankAccountId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);

    const sug = (res.body as any[]).find(
      (x) => Number(x.statement_id) === stmtId && Number(x.journal_entry_id) === journalEntryId,
    );
    expect(sug, "expected the outgoing suggestion").toBeDefined();
    expect(sug.direction).toBe("outgoing");
    expect(Number(sug.amount)).toBe(7500);
    expect(sug.days_apart).toBe(0);
    // base amount + UTR (100) + same-day (30) ⇒ a strong score.
    expect(sug.score).toBeGreaterThanOrEqual(130);
    expect(sug.reasons).toContain("UTR");
    expect(sug.supplier_name).toBe(`${TAG}-sup`);

    await pool.query(`DELETE FROM fin_bank_statements WHERE id = $1`, [stmtId]);
  });

  it("suggests an incoming pair (stmt credit ↔ receipt debit) tagged direction=incoming", async () => {
    const date = "2026-06-11";
    const journalEntryId = await seedReceiptJournal({ date, amount: 4200, narration: "Receipt from patient" });
    const stmtId = await seedStatement({
      date, credit: 4200, description: "IMPS IN RECEIPT", cheque: null,
    });

    const res = await request()
      .get(`/api/finance/bank-recon/suggestions?bank_account_id=${bankAccountId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);

    const sug = (res.body as any[]).find(
      (x) => Number(x.statement_id) === stmtId && Number(x.journal_entry_id) === journalEntryId,
    );
    expect(sug, "expected the incoming suggestion").toBeDefined();
    expect(sug.direction).toBe("incoming");
    expect(Number(sug.amount)).toBe(4200);
    expect(sug.days_apart).toBe(0);
    expect(sug.source_module).toBe("patient_receipt");
    expect(sug.reasons).toContain("amount");

    await pool.query(`DELETE FROM fin_bank_statements WHERE id = $1`, [stmtId]);
  });

  it("does not cross-suggest: a debit row never pairs with a receipt and a credit row never pairs with a vendor payment", async () => {
    const date = "2026-06-12";
    const vp = await seedVendorPayment({ date, amount: 3333 });
    const receiptJe = await seedReceiptJournal({ date, amount: 3333 });
    // Debit statement (outgoing) at the SAME amount as the receipt journal.
    const debitStmt = await seedStatement({ date, debit: 3333, description: "OUTFLOW" });
    // Credit statement (incoming) at the SAME amount as the vendor payment.
    const creditStmt = await seedStatement({ date, credit: 3333, description: "INFLOW" });

    const res = await request()
      .get(`/api/finance/bank-recon/suggestions?bank_account_id=${bankAccountId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    const rows = res.body as any[];

    // Debit row must only pair with the vendor payment, never the receipt.
    expect(rows.some((x) => Number(x.statement_id) === debitStmt && Number(x.journal_entry_id) === vp.journalEntryId)).toBe(true);
    expect(rows.some((x) => Number(x.statement_id) === debitStmt && Number(x.journal_entry_id) === receiptJe)).toBe(false);
    // Credit row must only pair with the receipt, never the vendor payment.
    expect(rows.some((x) => Number(x.statement_id) === creditStmt && Number(x.journal_entry_id) === receiptJe)).toBe(true);
    expect(rows.some((x) => Number(x.statement_id) === creditStmt && Number(x.journal_entry_id) === vp.journalEntryId)).toBe(false);

    await pool.query(`DELETE FROM fin_bank_statements WHERE id = ANY($1::int[])`, [[debitStmt, creditStmt]]);
  });
});

describe("GET /finance/bank-recon/unmatched-payments: direction tagging", () => {
  it("returns outgoing vendor payments and incoming receipts each tagged with their direction", async () => {
    const date = "2026-06-13";
    const vp = await seedVendorPayment({ date, amount: 6100 });
    const receiptJe = await seedReceiptJournal({ date, amount: 2700 });

    const res = await request()
      .get(`/api/finance/bank-recon/unmatched-payments?bank_account_id=${bankAccountId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    const rows = res.body as any[];

    const out = rows.find((x) => Number(x.journal_entry_id) === vp.journalEntryId);
    expect(out, "expected the outgoing vendor payment").toBeDefined();
    expect(out.direction).toBe("outgoing");
    expect(Number(out.payment_id)).toBe(vp.paymentId);
    expect(Number(out.bank_credit_amount)).toBe(6100);

    const inc = rows.find((x) => Number(x.journal_entry_id) === receiptJe);
    expect(inc, "expected the incoming receipt").toBeDefined();
    expect(inc.direction).toBe("incoming");
    expect(inc.source_module).toBe("patient_receipt");
    expect(Number(inc.bank_debit_amount)).toBe(2700);
  });
});

describe("POST /finance/bank-recon/match: direction-aware linking", () => {
  it("links an outgoing debit row to its vendor-payment journal", async () => {
    const date = "2026-06-14";
    const { journalEntryId } = await seedVendorPayment({ date, amount: 9100 });
    const stmtId = await seedStatement({ date, debit: 9100, description: "OUT 9100" });

    const res = await request()
      .post(`/api/finance/bank-recon/match`)
      .set("Authorization", `Bearer ${token}`)
      .send({ statement_id: stmtId, journal_entry_id: journalEntryId, method: "manual" });
    expect(res.status).toBe(200);
    expect(Number(res.body.matched_journal_entry_id)).toBe(journalEntryId);
    expect(res.body.match_status).toBe("matched");

    // Confirm the link persisted to the row.
    const row = await pool.query(
      `SELECT matched_journal_entry_id, match_status, match_method, matched_by
         FROM fin_bank_statements WHERE id = $1`,
      [stmtId],
    );
    expect(Number(row.rows[0].matched_journal_entry_id)).toBe(journalEntryId);
    expect(row.rows[0].match_status).toBe("matched");
    expect(row.rows[0].match_method).toBe("manual");
    expect(Number(row.rows[0].matched_by)).toBe(userId);
  });

  it("links an incoming credit row to its receipt journal", async () => {
    const date = "2026-06-14";
    const journalEntryId = await seedReceiptJournal({ date, amount: 5400 });
    const stmtId = await seedStatement({ date, credit: 5400, description: "IN 5400" });

    const res = await request()
      .post(`/api/finance/bank-recon/match`)
      .set("Authorization", `Bearer ${token}`)
      .send({ statement_id: stmtId, journal_entry_id: journalEntryId, method: "suggested" });
    expect(res.status).toBe(200);
    expect(Number(res.body.matched_journal_entry_id)).toBe(journalEntryId);
    expect(res.body.match_status).toBe("matched");

    const row = await pool.query(
      `SELECT matched_journal_entry_id, match_status FROM fin_bank_statements WHERE id = $1`,
      [stmtId],
    );
    expect(Number(row.rows[0].matched_journal_entry_id)).toBe(journalEntryId);
    expect(row.rows[0].match_status).toBe("matched");
  });

  it("rejects a cross-direction match: a debit row cannot link to a receipt journal", async () => {
    const date = "2026-06-15";
    const receiptJe = await seedReceiptJournal({ date, amount: 1500 });
    const stmtId = await seedStatement({ date, debit: 1500, description: "OUT vs receipt" });

    const res = await request()
      .post(`/api/finance/bank-recon/match`)
      .set("Authorization", `Bearer ${token}`)
      .send({ statement_id: stmtId, journal_entry_id: receiptJe, method: "manual" });
    expect(res.status).toBe(400);
    expect(String(res.body.error || "").toLowerCase()).toContain("vendor-payment");

    // The row must remain unmatched.
    const row = await pool.query(
      `SELECT matched_journal_entry_id, match_status FROM fin_bank_statements WHERE id = $1`,
      [stmtId],
    );
    expect(row.rows[0].matched_journal_entry_id).toBeNull();
    expect(row.rows[0].match_status).toBe("unmatched");
  });

  it("rejects a cross-direction match: a credit row cannot link to a vendor-payment journal", async () => {
    const date = "2026-06-15";
    const { journalEntryId } = await seedVendorPayment({ date, amount: 1600 });
    const stmtId = await seedStatement({ date, credit: 1600, description: "IN vs vendor payment" });

    const res = await request()
      .post(`/api/finance/bank-recon/match`)
      .set("Authorization", `Bearer ${token}`)
      .send({ statement_id: stmtId, journal_entry_id: journalEntryId, method: "manual" });
    expect(res.status).toBe(400);
    expect(String(res.body.error || "").toLowerCase()).toContain("receipt source");

    const row = await pool.query(
      `SELECT matched_journal_entry_id, match_status FROM fin_bank_statements WHERE id = $1`,
      [stmtId],
    );
    expect(row.rows[0].matched_journal_entry_id).toBeNull();
    expect(row.rows[0].match_status).toBe("unmatched");
  });

  it("rejects an amount mismatch even in the correct direction", async () => {
    const date = "2026-06-16";
    const { journalEntryId } = await seedVendorPayment({ date, amount: 2000 });
    const stmtId = await seedStatement({ date, debit: 2500, description: "OUT amount mismatch" });

    const res = await request()
      .post(`/api/finance/bank-recon/match`)
      .set("Authorization", `Bearer ${token}`)
      .send({ statement_id: stmtId, journal_entry_id: journalEntryId, method: "manual" });
    expect(res.status).toBe(400);
    expect(String(res.body.error || "").toLowerCase()).toContain("mismatch");

    const row = await pool.query(
      `SELECT matched_journal_entry_id FROM fin_bank_statements WHERE id = $1`,
      [stmtId],
    );
    expect(row.rows[0].matched_journal_entry_id).toBeNull();
  });
});

describe("POST /finance/bank-recon/unmatch: frees the journal for re-matching", () => {
  async function getSuggestions() {
    const res = await request()
      .get(`/api/finance/bank-recon/suggestions?bank_account_id=${bankAccountId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    return res.body as any[];
  }
  async function getUnmatchedPayments() {
    const res = await request()
      .get(`/api/finance/bank-recon/unmatched-payments?bank_account_id=${bankAccountId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    return res.body as any[];
  }
  async function matchStmt(stmtId: number, journalEntryId: number, method = "manual") {
    return request()
      .post(`/api/finance/bank-recon/match`)
      .set("Authorization", `Bearer ${token}`)
      .send({ statement_id: stmtId, journal_entry_id: journalEntryId, method });
  }
  async function unmatchStmt(stmtId: number) {
    return request()
      .post(`/api/finance/bank-recon/unmatch`)
      .set("Authorization", `Bearer ${token}`)
      .send({ statement_id: stmtId });
  }

  it("outgoing: matching, unmatching, then re-matching a vendor payment to a different statement row", async () => {
    const date = "2026-06-17";
    const { journalEntryId } = await seedVendorPayment({ date, amount: 4800, utr: "UTRUNDO01" });
    const stmtA = await seedStatement({ date, debit: 4800, description: "OUT UNDO A UTRUNDO01" });
    const stmtB = await seedStatement({ date, debit: 4800, description: "OUT UNDO B UTRUNDO01" });

    // Before matching, the journal is offered as both a suggestion and an
    // unmatched payment.
    expect((await getSuggestions()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(true);
    expect((await getUnmatchedPayments()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(true);

    // Match it to the first statement row.
    const m1 = await matchStmt(stmtA, journalEntryId);
    expect(m1.status).toBe(200);
    expect(Number(m1.body.matched_journal_entry_id)).toBe(journalEntryId);

    // Once taken, the journal disappears from both lists.
    expect((await getSuggestions()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(false);
    expect((await getUnmatchedPayments()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(false);

    // Undo the match — the link is cleared and the row goes back to unmatched.
    const u = await unmatchStmt(stmtA);
    expect(u.status).toBe(200);
    expect(u.body.matched_journal_entry_id).toBeNull();
    expect(u.body.match_status).toBe("unmatched");
    const rowA = await pool.query(
      `SELECT matched_journal_entry_id, match_status, matched_by, match_method FROM fin_bank_statements WHERE id = $1`,
      [stmtA],
    );
    expect(rowA.rows[0].matched_journal_entry_id).toBeNull();
    expect(rowA.rows[0].match_status).toBe("unmatched");
    expect(rowA.rows[0].matched_by).toBeNull();
    expect(rowA.rows[0].match_method).toBeNull();

    // The freed journal reappears in both lists — it isn't stranded as "taken".
    expect((await getSuggestions()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(true);
    expect((await getUnmatchedPayments()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(true);

    // And it can be matched again to a different statement row.
    const m2 = await matchStmt(stmtB, journalEntryId);
    expect(m2.status).toBe(200);
    expect(Number(m2.body.matched_journal_entry_id)).toBe(journalEntryId);

    await pool.query(`DELETE FROM fin_bank_statements WHERE id = ANY($1::int[])`, [[stmtA, stmtB]]);
  });

  it("incoming: matching, unmatching, then re-matching a receipt to the same statement row", async () => {
    const date = "2026-06-18";
    const journalEntryId = await seedReceiptJournal({ date, amount: 3900, narration: "Undo receipt" });
    const stmtId = await seedStatement({ date, credit: 3900, description: "IN UNDO 3900" });

    expect((await getSuggestions()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(true);
    expect((await getUnmatchedPayments()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(true);

    const m1 = await matchStmt(stmtId, journalEntryId, "suggested");
    expect(m1.status).toBe(200);
    expect(Number(m1.body.matched_journal_entry_id)).toBe(journalEntryId);

    expect((await getSuggestions()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(false);
    expect((await getUnmatchedPayments()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(false);

    const u = await unmatchStmt(stmtId);
    expect(u.status).toBe(200);
    expect(u.body.matched_journal_entry_id).toBeNull();
    expect(u.body.match_status).toBe("unmatched");

    // Freed receipt journal is suggestible/unmatched again.
    expect((await getSuggestions()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(true);
    expect((await getUnmatchedPayments()).some((x) => Number(x.journal_entry_id) === journalEntryId)).toBe(true);

    // Re-match the same statement row to the same freed journal.
    const m2 = await matchStmt(stmtId, journalEntryId, "suggested");
    expect(m2.status).toBe(200);
    expect(Number(m2.body.matched_journal_entry_id)).toBe(journalEntryId);
    const row = await pool.query(
      `SELECT matched_journal_entry_id, match_status FROM fin_bank_statements WHERE id = $1`,
      [stmtId],
    );
    expect(Number(row.rows[0].matched_journal_entry_id)).toBe(journalEntryId);
    expect(row.rows[0].match_status).toBe("matched");

    await pool.query(`DELETE FROM fin_bank_statements WHERE id = $1`, [stmtId]);
  });

  it("returns 400 when unmatching a row that is not currently matched", async () => {
    const date = "2026-06-19";
    const stmtId = await seedStatement({ date, debit: 1200, description: "NEVER MATCHED" });

    const u = await unmatchStmt(stmtId);
    expect(u.status).toBe(400);
    expect(String(u.body.error || "").toLowerCase()).toContain("not matched");

    await pool.query(`DELETE FROM fin_bank_statements WHERE id = $1`, [stmtId]);
  });
});
