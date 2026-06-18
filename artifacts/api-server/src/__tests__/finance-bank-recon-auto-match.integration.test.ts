import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #773 — POST /finance/bank-recon/statement should auto-link any
 * inserted bank-line / vendor-payment pair that is "obviously" the same
 * settlement: exact amount + same transaction date + a UTR or cheque
 * match. Pairs that fail any of those gates must be left for manual
 * review. Finance staff can disable the behaviour per bank account or
 * org-wide via /finance/bank-recon/settings.
 *
 * This test seeds one org with one bank account, three posted
 * vendor-payment journals (high-confidence UTR match, cheque match, and
 * weak description-only match), uploads the matching statement, and
 * asserts:
 *   - the response counts auto-matches and review rows correctly
 *   - the audit trail records method='auto'
 *   - turning auto-match off via PUT /settings makes a second batch
 *     leave everything for review
 */

let app: any;
let request: any;
let supertest: any;

// Keep the tag short enough to fit in the 20-char account_code /
// supplier_code columns alongside per-row suffixes below.
const TAG = `bk${process.pid % 100000}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

let orgId = 0;
let branchId = 0;
let userId = 0;
let bankAccountId = 0;
let supplierId = 0;
let token = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

function makeToken(
  uid: number,
  sessionId: number,
  username: string,
  oId: number,
  bId: number | null,
  role: string = "org_admin",
) {
  return jwt.sign(
    {
      userId: uid,
      username,
      role,
      branchId: bId,
      sessionId,
      orgId: oId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

// Seed one posted vendor-payment journal that the auto-matcher can see.
// `branch` defaults to the main branch but can be overridden so the
// branch-isolation test can park a journal in another branch.
async function seedVendorPaymentJournal(opts: {
  date: string;
  amount: number;
  utr?: string | null;
  cheque?: string | null;
  branch?: number;
}): Promise<number> {
  const branchForRow = opts.branch ?? branchId;
  const je = await pool.query(
    `INSERT INTO fin_journal_entries
       (org_id, branch_id, entry_number, entry_date, narration, total_debit, total_credit, status, source_module, prepared_by, posted_at)
     VALUES ($1,$2,$3,$4,'auto-match seed',$5,$5,'posted','vendor_payment',$6, NOW())
     RETURNING id`,
    [orgId, branchForRow, `${TAG}-JE-${Math.random().toString(36).slice(2, 8)}`, opts.date, opts.amount, userId],
  );
  const jeId = Number(je.rows[0].id);

  await pool.query(
    `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount)
     VALUES ($1, 1, $2, 0, $3)`,
    [jeId, bankAccountId, opts.amount],
  );

  await pool.query(
    `INSERT INTO fin_vendor_payments
       (org_id, branch_id, payment_number, payment_date, supplier_id, payment_mode,
        bank_account_id, gross_amount, net_amount, utr_number, cheque_number,
        status, journal_entry_id, prepared_by)
     VALUES ($1,$2,$3,$4,$5,'neft',$6,$7,$7,$8,$9,'paid',$10,$11)`,
    [
      orgId,
      branchForRow,
      `${TAG}-VP-${Math.random().toString(36).slice(2, 8)}`,
      opts.date,
      supplierId,
      bankAccountId,
      opts.amount,
      opts.utr ?? null,
      opts.cheque ?? null,
      jeId,
      userId,
    ],
  );

  return jeId;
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

  // Wait for the finance bootstrap to apply the Task #773 settings table.
  for (let i = 0; i < 30; i++) {
    const r = await db.execute(sql`
      SELECT 1 FROM information_schema.tables
       WHERE table_name='fin_bank_recon_settings'
    `);
    if (r.rows.length > 0) break;
    await new Promise(res => setTimeout(res, 100));
  }

  const o = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`}, true) RETURNING id
  `);
  orgId = Number((o.rows[0] as any).id);

  const b = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-u`}, 'x', 'Finance User', ${`${TAG}@example.com`}, 'org_admin', ${branchId}, true) RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);

  const sess = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  token = makeToken(userId, Number((sess.rows[0] as any).id), `${TAG}-u`, orgId, branchId);

  // Bank account for the org.
  const ba = await pool.query(
    `INSERT INTO fin_account_master
       (org_id, branch_id, account_code, account_name, account_type, account_subtype, is_bank_account, is_posting_account, created_by)
     VALUES ($1,$2,$3,'Auto Match Bank','asset','bank',true,true,$4)
     RETURNING id`,
    [orgId, branchId, `${TAG}-AC`, userId],
  );
  bankAccountId = Number(ba.rows[0].id);

  const sp = await pool.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code) VALUES ($1,$2,$2) RETURNING id`,
    [orgId, `${TAG}-sup`],
  );
  supplierId = Number(sp.rows[0].id);
});

afterAll(async () => {
  try {
    await pool.query(`DELETE FROM fin_bank_statements WHERE bank_account_id = $1`, [bankAccountId]);
    await pool.query(`DELETE FROM fin_vendor_payments WHERE org_id = $1`, [orgId]);
    await pool.query(`DELETE FROM fin_journal_lines WHERE account_id = $1`, [bankAccountId]);
    await pool.query(`DELETE FROM fin_journal_entries WHERE org_id = $1`, [orgId]);
    await pool.query(`DELETE FROM fin_bank_recon_settings WHERE org_id = $1`, [orgId]);
    await pool.query(`DELETE FROM fin_suppliers WHERE org_id = $1`, [orgId]);
    await pool.query(`DELETE FROM fin_account_master WHERE org_id = $1`, [orgId]);
    await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${userId}`);
    await exec(sql`DELETE FROM auth_users WHERE id = ${userId}`);
    await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
    await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgId}`);
  } catch (e) {
    // Best-effort cleanup; swallow so a failed earlier assert doesn't
    // mask itself with a teardown error.
  }
});

describe("Task #773: POST /finance/bank-recon/statement auto-matches obvious pairs", () => {
  it("links high-confidence UTR + cheque pairs and leaves the weak match for review", async () => {
    const day = "2026-04-15";
    const utrJe = await seedVendorPaymentJournal({ date: day, amount: 12345.67, utr: "UTR123ABC" });
    const chqJe = await seedVendorPaymentJournal({ date: day, amount: 8888.0, utr: null, cheque: "456789" });
    // Description-only seed: same amount + day but no UTR or cheque to
    // anchor the match; should NOT auto-link.
    await seedVendorPaymentJournal({ date: day, amount: 4321.0, utr: null, cheque: null });

    const upload = await request()
      .post("/api/finance/bank-recon/statement")
      .set("Authorization", `Bearer ${token}`)
      .send({
        bank_account_id: bankAccountId,
        transactions: [
          // High-confidence: description carries the UTR.
          { transaction_date: day, description: "NEFT-OUT REF UTR123ABC ACME", debit_amount: 12345.67 },
          // High-confidence: cheque number appears in the description.
          { transaction_date: day, description: "CHQ 456789 PAID", debit_amount: 8888.0 },
          // Weak: amount + day match but no UTR/cheque.
          { transaction_date: day, description: "MISC PAYMENT", debit_amount: 4321.0 },
          // Different day: even with the right UTR, dates don't match
          // so this row stays for review.
          { transaction_date: "2026-04-10", description: "NEFT REF UTR123ABC", debit_amount: 12345.67 },
        ],
      });

    expect(upload.status).toBe(200);
    expect(upload.body.inserted).toBe(4);
    expect(upload.body.auto_matched).toBe(2);
    // 4 debit rows inserted - 2 auto-matched = 2 left for review.
    expect(upload.body.needs_review).toBe(2);
    expect(upload.body.auto_match_enabled).toBe(true);

    const linked = await pool.query(
      `SELECT matched_journal_entry_id, match_method, match_status
         FROM fin_bank_statements
        WHERE bank_account_id = $1 AND matched_journal_entry_id IS NOT NULL
        ORDER BY id`,
      [bankAccountId],
    );
    expect(linked.rows.length).toBe(2);
    for (const row of linked.rows) {
      expect(row.match_method).toBe("auto");
      expect(row.match_status).toBe("matched");
    }
    const linkedJournals = linked.rows.map((r: any) => Number(r.matched_journal_entry_id)).sort();
    expect(linkedJournals).toEqual([utrJe, chqJe].sort());

    // Audit trail: each auto-match writes a 'match' row tagged 'auto'
    // against the just-linked statement IDs. Filter on those IDs so the
    // assertion isn't fooled by other tests writing similar rows.
    const linkedIds = linked.rows.map((r: any) => Number(r.matched_journal_entry_id));
    const audit = await pool.query(
      `SELECT change_reason, metadata FROM audit_trail_tpa
        WHERE entity_type = 'bank_statement'
          AND action = 'match'
          AND (metadata->>'method') = 'auto'
          AND (metadata->>'journal_entry_id')::int = ANY($1::int[])`,
      [linkedIds],
    );
    expect(audit.rows.length).toBe(2);
    for (const row of audit.rows) {
      expect(row.change_reason).toContain("auto-matched");
    }
  });

  it("respects the org-wide auto-match opt-out via PUT /finance/bank-recon/settings", async () => {
    // Disable auto-match for the whole org. The next upload's
    // suggestions must stay in the review queue regardless of how
    // confident they look.
    const off = await request()
      .put("/api/finance/bank-recon/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ bank_account_id: null, auto_match_enabled: false });
    expect(off.status).toBe(200);
    expect(off.body.auto_match_enabled).toBe(false);

    // Sanity-check the settings GET also reflects the change.
    const settings = await request()
      .get("/api/finance/bank-recon/settings")
      .set("Authorization", `Bearer ${token}`);
    expect(settings.status).toBe(200);
    expect(settings.body.org_default.auto_match_enabled).toBe(false);

    const day = "2026-04-22";
    await seedVendorPaymentJournal({ date: day, amount: 5555.55, utr: "UTRSKIPPED" });

    const upload = await request()
      .post("/api/finance/bank-recon/statement")
      .set("Authorization", `Bearer ${token}`)
      .send({
        bank_account_id: bankAccountId,
        transactions: [
          { transaction_date: day, description: "NEFT REF UTRSKIPPED PAYEE", debit_amount: 5555.55 },
        ],
      });
    expect(upload.status).toBe(200);
    expect(upload.body.inserted).toBe(1);
    expect(upload.body.auto_matched).toBe(0);
    expect(upload.body.needs_review).toBe(1);
    expect(upload.body.auto_match_enabled).toBe(false);

    // Per-account override flips it back on, even though the org
    // default still says "off". A subsequent upload should auto-link.
    const onForAccount = await request()
      .put("/api/finance/bank-recon/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ bank_account_id: bankAccountId, auto_match_enabled: true });
    expect(onForAccount.status).toBe(200);

    const day2 = "2026-04-29";
    const jeId = await seedVendorPaymentJournal({ date: day2, amount: 222.22, utr: "UTROVERRIDE" });
    const upload2 = await request()
      .post("/api/finance/bank-recon/statement")
      .set("Authorization", `Bearer ${token}`)
      .send({
        bank_account_id: bankAccountId,
        transactions: [
          { transaction_date: day2, description: "NEFT REF UTROVERRIDE", debit_amount: 222.22 },
        ],
      });
    expect(upload2.status).toBe(200);
    expect(upload2.body.auto_matched).toBe(1);
    expect(upload2.body.auto_match_enabled).toBe(true);

    const linked = await pool.query(
      `SELECT matched_journal_entry_id FROM fin_bank_statements
        WHERE bank_account_id = $1 AND match_method = 'auto'
          AND matched_journal_entry_id = $2`,
      [bankAccountId, jeId],
    );
    expect(linked.rows.length).toBe(1);
  });

  it("honors per-account tolerances: date window, amount slack, and require-UTR", async () => {
    // Reset state from the earlier tests: org default on, no per-account row.
    await pool.query(
      `DELETE FROM fin_bank_recon_settings WHERE org_id = $1 AND bank_account_id = $2`,
      [orgId, bankAccountId],
    );
    await pool.query(
      `UPDATE fin_bank_recon_settings SET auto_match_enabled = true
        WHERE org_id = $1 AND bank_account_id IS NULL`,
      [orgId],
    );

    // Strict baseline: a payment posted on the 1st, but the bank line lands
    // on the 3rd with the amount rounded up by 0.40. With strict defaults
    // neither the date nor the amount lines up, so it stays for review.
    const payDay = "2026-06-01";
    const bankDay = "2026-06-03";
    const lateJe = await seedVendorPaymentJournal({ date: payDay, amount: 1000.0, utr: "UTRLATE1" });

    const strict = await request()
      .post("/api/finance/bank-recon/statement")
      .set("Authorization", `Bearer ${token}`)
      .send({
        bank_account_id: bankAccountId,
        transactions: [
          { transaction_date: bankDay, description: "NEFT REF UTRLATE1", debit_amount: 1000.4 },
        ],
      });
    expect(strict.status).toBe(200);
    expect(strict.body.auto_matched).toBe(0);
    expect(strict.body.needs_review).toBe(1);

    // Loosen tolerances for this account: 3-day window + 0.50 amount slack.
    const tune = await request()
      .put("/api/finance/bank-recon/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({
        bank_account_id: bankAccountId,
        auto_match_enabled: true,
        date_window_days: 3,
        amount_tolerance: 0.5,
        require_utr: false,
      });
    expect(tune.status).toBe(200);
    expect(tune.body.date_window_days).toBe(3);
    expect(tune.body.amount_tolerance).toBe(0.5);

    // GET reflects the per-account override.
    const afterTune = await request()
      .get("/api/finance/bank-recon/settings")
      .set("Authorization", `Bearer ${token}`);
    const override = afterTune.body.account_overrides.find(
      (o: any) => o.bank_account_id === bankAccountId,
    );
    expect(override).toBeTruthy();
    expect(override.date_window_days).toBe(3);
    expect(override.amount_tolerance).toBe(0.5);
    expect(override.require_utr).toBe(false);

    // Same scenario now auto-links because both gates are within tolerance.
    const payDay2 = "2026-06-05";
    const bankDay2 = "2026-06-07";
    const lateJe2 = await seedVendorPaymentJournal({ date: payDay2, amount: 2000.0, utr: "UTRLATE2" });
    const loosened = await request()
      .post("/api/finance/bank-recon/statement")
      .set("Authorization", `Bearer ${token}`)
      .send({
        bank_account_id: bankAccountId,
        transactions: [
          { transaction_date: bankDay2, description: "NEFT REF UTRLATE2", debit_amount: 2000.4 },
        ],
      });
    expect(loosened.status).toBe(200);
    expect(loosened.body.auto_matched).toBe(1);
    const linked2 = await pool.query(
      `SELECT 1 FROM fin_bank_statements
        WHERE matched_journal_entry_id = $1 AND match_method = 'auto'`,
      [lateJe2],
    );
    expect(linked2.rows.length).toBe(1);

    // require_utr should block a cheque-only match that would otherwise pass.
    await request()
      .put("/api/finance/bank-recon/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({
        bank_account_id: bankAccountId,
        auto_match_enabled: true,
        date_window_days: 3,
        amount_tolerance: 0.5,
        require_utr: true,
      });
    const chequeDay = "2026-06-10";
    await seedVendorPaymentJournal({ date: chequeDay, amount: 3000.0, utr: null, cheque: "778899" });
    const chequeOnly = await request()
      .post("/api/finance/bank-recon/statement")
      .set("Authorization", `Bearer ${token}`)
      .send({
        bank_account_id: bankAccountId,
        transactions: [
          { transaction_date: chequeDay, description: "CHQ 778899 CLEARED", debit_amount: 3000.0 },
        ],
      });
    expect(chequeOnly.status).toBe(200);
    expect(chequeOnly.body.auto_matched).toBe(0);
    expect(chequeOnly.body.needs_review).toBe(1);

    // Silence unused-var lint for the strict-baseline journal id.
    expect(lateJe).toBeGreaterThan(0);

    // Clean up the per-account override so the next test starts neutral.
    await pool.query(
      `DELETE FROM fin_bank_recon_settings WHERE org_id = $1 AND bank_account_id = $2`,
      [orgId, bankAccountId],
    );
  });

  it("does not auto-link journals from branches outside the caller's scope", async () => {
    // Re-enable auto-match org-wide so this scenario isn't masked by the
    // opt-out toggled in the previous test.
    await pool.query(
      `UPDATE fin_bank_recon_settings SET auto_match_enabled = true
        WHERE org_id = $1 AND bank_account_id IS NULL`,
      [orgId],
    );

    // A second branch + a non-admin user scoped only to branch A. Because
    // the user's role is neither org_admin nor super_admin, the branch
    // scope helper restricts them to branchId from the JWT.
    const b2 = await pool.query(
      `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
         VALUES ($1,$2,$3,'branch',true) RETURNING id`,
      [orgId, `${TAG}-br2`, `${TAG} branch 2`],
    );
    const branchB = Number(b2.rows[0].id);

    const u2 = await pool.query(
      `INSERT INTO auth_users
         (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
       VALUES ($1,$2,'x','Branch User',$3,'finance_user',$4,true) RETURNING id`,
      [orgId, `${TAG}-u2`, `${TAG}2@example.com`, branchId],
    );
    const branchUserId = Number(u2.rows[0].id);
    const sess2 = await pool.query(
      `INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
         VALUES ($1,$2,now(),now() + interval '1 hour',true) RETURNING id`,
      [branchUserId, branchId],
    );
    const branchToken = makeToken(
      branchUserId,
      Number(sess2.rows[0].id),
      `${TAG}-u2`,
      orgId,
      branchId,
      "finance_user",
    );

    const day = "2026-05-04";
    // Out-of-scope journal: lives in branch B but credits the same bank.
    // Without branch-scope filtering the auto-matcher would happily link it.
    const outOfScopeJe = await seedVendorPaymentJournal({
      date: day,
      amount: 9999.0,
      utr: "UTRBRANCHB",
      branch: branchB,
    });

    try {
      const upload = await request()
        .post("/api/finance/bank-recon/statement")
        .set("Authorization", `Bearer ${branchToken}`)
        .send({
          bank_account_id: bankAccountId,
          transactions: [
            { transaction_date: day, description: "NEFT REF UTRBRANCHB", debit_amount: 9999.0 },
          ],
        });

      expect(upload.status).toBe(200);
      expect(upload.body.inserted).toBe(1);
      // Branch-scope filter must keep the branch B journal out of the
      // auto-match candidate set, so this lands in review instead.
      expect(upload.body.auto_matched).toBe(0);
      expect(upload.body.needs_review).toBe(1);

      const linked = await pool.query(
        `SELECT 1 FROM fin_bank_statements
          WHERE matched_journal_entry_id = $1`,
        [outOfScopeJe],
      );
      expect(linked.rows.length).toBe(0);
    } finally {
      // Local teardown so the global afterAll cleanup keeps working.
      await pool.query(`DELETE FROM auth_sessions WHERE user_id = $1`, [branchUserId]);
      await pool.query(`DELETE FROM auth_users WHERE id = $1`, [branchUserId]);
      await pool.query(`DELETE FROM auth_branches WHERE id = $1`, [branchB]);
    }
  });
});
