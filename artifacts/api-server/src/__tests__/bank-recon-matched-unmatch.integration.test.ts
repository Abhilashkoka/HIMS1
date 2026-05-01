import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #772: Surface "Matched lines" + one-click Unmatch on the bank-recon
 * screen. This test exercises the new GET /api/finance/bank-recon/matched
 * endpoint — verifying it returns matched bank statement rows joined to
 * journal/payment/supplier metadata — and confirms POST /unmatch flips a
 * row back so it disappears from /matched and reappears on /unmatched.
 */

let app: any;
let request: any;

const TAG = `__brmatch__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_772;
const OTHER_ORG_ID = 991_773;

let branchId = 0;
let userId = 0;
let sessionId = 0;
let token = "";
let otherUserId = 0;
let otherSessionId = 0;
let otherToken = "";
let bankAccountId = 0;
let supplierId = 0;
let journalEntryId = 0;
let vendorPaymentId = 0;
let statementId = 0;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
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

  await exec(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_ID}, ${`${TAG}-org`}, ${`${TAG.slice(0, 12)}o`}, true)
    ON CONFLICT (id) DO NOTHING
  `);

  const b = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${ORG_ID}, ${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true)
    RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${ORG_ID}, ${`${TAG}-fa`}, 'x', ${`${TAG} Finance`}, 'finance_manager', NULL, true)
    RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionId = Number((s.rows[0] as any).id);
  token = jwt.sign(
    {
      userId,
      username: `${TAG}-fa`,
      role: "finance_manager",
      branchId: null,
      sessionId,
      orgId: ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  await exec(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${OTHER_ORG_ID}, ${`${TAG}-org2`}, ${`${TAG.slice(0, 11)}o2`}, true)
    ON CONFLICT (id) DO NOTHING
  `);
  const u2 = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${OTHER_ORG_ID}, ${`${TAG}-fa2`}, 'x', ${`${TAG} Finance 2`}, 'finance_manager', NULL, true)
    RETURNING id
  `);
  otherUserId = Number((u2.rows[0] as any).id);
  const s2 = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${otherUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  otherSessionId = Number((s2.rows[0] as any).id);
  otherToken = jwt.sign(
    {
      userId: otherUserId,
      username: `${TAG}-fa2`,
      role: "finance_manager",
      branchId: null,
      sessionId: otherSessionId,
      orgId: OTHER_ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const bank = await pool.query(
    `INSERT INTO fin_account_master
      (org_id, branch_id, account_code, account_name, account_type, is_posting_account, is_bank_account, bank_name, bank_account_number, ifsc_code, created_by)
     VALUES ($1, $2, $3, $4, 'asset', true, true, $5, '00012345', 'TEST0001234', $6) RETURNING id`,
    [ORG_ID, branchId, `${TAG}-bnk`, `${TAG} Test Bank`, `${TAG} Bank`, userId],
  );
  bankAccountId = Number(bank.rows[0].id);

  const sup = await pool.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code) VALUES ($1, $2, $2) RETURNING id`,
    [ORG_ID, `${TAG}-sup`],
  );
  supplierId = Number(sup.rows[0].id);

  // Posted vendor-payment journal entry that credits the bank.
  const je = await pool.query(
    `INSERT INTO fin_journal_entries
      (org_id, branch_id, entry_number, entry_date, entry_type, narration, total_debit, total_credit, status, source_module, prepared_by, created_by)
     VALUES ($1, $2, $3, CURRENT_DATE, 'payment', 'Test vendor payment', 5000, 5000, 'posted', 'vendor_payment', $4, $4) RETURNING id`,
    [ORG_ID, branchId, `${TAG}-JE`, userId],
  );
  journalEntryId = Number(je.rows[0].id);

  await pool.query(
    `INSERT INTO fin_journal_lines (journal_entry_id, account_id, debit_amount, credit_amount)
     VALUES ($1, $2, 0, 5000)`,
    [journalEntryId, bankAccountId],
  );

  const vp = await pool.query(
    `INSERT INTO fin_vendor_payments
      (org_id, branch_id, payment_number, payment_date, supplier_id, payment_mode, bank_account_id, gross_amount, net_amount, utr_number, status, prepared_by, created_by, journal_entry_id)
     VALUES ($1, $2, $3, CURRENT_DATE, $4, 'neft', $5, 5000, 5000, $6, 'posted', $7, $7, $8) RETURNING id`,
    [ORG_ID, branchId, `${TAG}-PAY`, supplierId, bankAccountId, `${TAG}UTR`, userId, journalEntryId],
  );
  vendorPaymentId = Number(vp.rows[0].id);

  // Bank statement row already linked to the journal (i.e. /match was called).
  const bs = await pool.query(
    `INSERT INTO fin_bank_statements
      (bank_account_id, transaction_date, description, debit_amount, balance, uploaded_by,
       matched_journal_entry_id, matched_at, matched_by, match_method, match_status)
     VALUES ($1, CURRENT_DATE, $2, 5000, 0, $3, $4, NOW(), $3, 'suggested', 'matched') RETURNING id`,
    [bankAccountId, `${TAG} test debit`, userId, journalEntryId],
  );
  statementId = Number(bs.rows[0].id);
});

afterAll(async () => {
  // Dependency-ordered cleanup.
  await pool.query(`DELETE FROM fin_bank_statements WHERE bank_account_id = $1`, [bankAccountId]).catch(() => {});
  await pool.query(`DELETE FROM fin_vendor_payments WHERE org_id = $1 AND payment_number LIKE $2`, [ORG_ID, `${TAG}-%`]).catch(() => {});
  await pool.query(`DELETE FROM fin_journal_lines WHERE journal_entry_id = $1`, [journalEntryId]).catch(() => {});
  await pool.query(`DELETE FROM fin_journal_entries WHERE org_id = $1 AND entry_number LIKE $2`, [ORG_ID, `${TAG}-%`]).catch(() => {});
  await pool.query(`DELETE FROM fin_suppliers WHERE org_id = $1 AND supplier_code LIKE $2`, [ORG_ID, `${TAG}-%`]).catch(() => {});
  await pool.query(`DELETE FROM fin_account_master WHERE org_id = $1 AND account_code LIKE $2`, [ORG_ID, `${TAG}-%`]).catch(() => {});
  await exec(sql`DELETE FROM auth_sessions WHERE user_id IN (${userId}, ${otherUserId})`).catch(() => {});
  await exec(sql`DELETE FROM auth_users WHERE id IN (${userId}, ${otherUserId})`).catch(() => {});
  await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`).catch(() => {});
  await exec(sql`DELETE FROM auth_organizations WHERE id IN (${ORG_ID}, ${OTHER_ORG_ID})`).catch(() => {});
});

describe("GET /finance/bank-recon/matched + POST /unmatch flow", () => {
  it("returns the matched row joined with journal + payment + supplier metadata", async () => {
    const res = await request()
      .get(`/api/finance/bank-recon/matched?bank_account_id=${bankAccountId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    const rows: any[] = res.body;
    expect(Array.isArray(rows)).toBe(true);
    const row = rows.find((r: any) => Number(r.statement_id) === statementId);
    expect(row, "expected the seeded matched statement row").toBeDefined();
    expect(Number(row.journal_entry_id)).toBe(journalEntryId);
    expect(Number(row.payment_id)).toBe(vendorPaymentId);
    expect(row.payment_number).toBe(`${TAG}-PAY`);
    expect(row.entry_number).toBe(`${TAG}-JE`);
    expect(row.supplier_name).toBe(`${TAG}-sup`);
    expect(row.utr_number).toBe(`${TAG}UTR`);
    expect(row.match_method).toBe("suggested");
    expect(row.matched_by_name).toBe(`${TAG} Finance`);
    expect(Number(row.statement_debit_amount)).toBe(5000);
  });

  it("hides the row from /unmatched while it is matched", async () => {
    const res = await request()
      .get(`/api/finance/bank-recon/unmatched?bank_account_id=${bankAccountId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    const rows: any[] = res.body;
    expect(rows.find((r: any) => Number(r.id) === statementId)).toBeUndefined();
  });

  it("rejects /matched for a different organisation's bank account", async () => {
    const res = await request()
      .get(`/api/finance/bank-recon/matched?bank_account_id=${bankAccountId}`)
      .set("Authorization", `Bearer ${otherToken}`);
    expect(res.status).toBe(404);
  });

  it("POST /unmatch removes the link and flips the row back to /unmatched", async () => {
    const r1 = await request()
      .post(`/api/finance/bank-recon/unmatch`)
      .set("Authorization", `Bearer ${token}`)
      .set("Content-Type", "application/json")
      .send({ statement_id: statementId });
    expect(r1.status).toBe(200);
    expect(r1.body.matched_journal_entry_id).toBeNull();

    const r2 = await request()
      .get(`/api/finance/bank-recon/matched?bank_account_id=${bankAccountId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(r2.status).toBe(200);
    expect((r2.body as any[]).find((r: any) => Number(r.statement_id) === statementId)).toBeUndefined();

    const r3 = await request()
      .get(`/api/finance/bank-recon/unmatched?bank_account_id=${bankAccountId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(r3.status).toBe(200);
    expect((r3.body as any[]).find((r: any) => Number(r.id) === statementId)).toBeDefined();
  });
});
