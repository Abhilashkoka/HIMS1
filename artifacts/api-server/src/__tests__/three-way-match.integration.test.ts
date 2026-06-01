import "./setup";
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import * as rbacEngine from "../services/rbac/engine";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

/**
 * Three-way match integration tests for AP approvals.
 *
 * Exercises artifacts/api-server/src/routes/finance.ts:
 *   GET  /api/finance/purchase-invoices/:id/match
 *   POST /api/finance/purchase-invoices/:id/approve
 *
 * Covers boundary tolerance (just-inside / just-outside), header-only breach,
 * multi-GRN aggregation, missing-PO, zero-quantity edge, branch-level
 * tolerance override, override permission gate (privileged vs non-privileged).
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__twmtest__${process.pid}`;
let branchId = 0;
let otherBranchId = 0;
let vendorId = 0;
let itemId = 0;
let supplierId = 0;
let periodId = 0;
let adminUserId = 0, adminSessionId = 0, adminToken = "";
let userUserId = 0, userSessionId = 0, userToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function createPo(opts: {
  branch?: number;
  qty?: number;
  unitRate?: string;
  grandTotal?: string;
}) {
  const branch = opts.branch ?? branchId;
  const r = await pool.query(
    `INSERT INTO inv_purchase_orders (po_number, branch_id, vendor_id, order_date, status, total_amount, gst_amount, grand_total)
     VALUES ($1,$2,$3, CURRENT_DATE, 'approved', $4, 0, $5) RETURNING id`,
    [`${TAG}-PO-${Math.random().toString(36).slice(2, 8)}`, branch, vendorId, opts.grandTotal ?? "500", opts.grandTotal ?? "500"],
  );
  const poId = Number(r.rows[0].id);
  const it = await pool.query(
    `INSERT INTO inv_po_items (po_id, item_id, quantity, unit_rate, gst_rate, gst_amount, total_amount, received_qty, pending_qty)
     VALUES ($1,$2,$3,$4,0,0,$5,0,0) RETURNING id`,
    [poId, itemId, opts.qty ?? 10, opts.unitRate ?? "50", opts.grandTotal ?? "500"],
  );
  return { poId, poItemId: Number(it.rows[0].id) };
}

async function createGrn(poId: number, branch: number, qtyAccepted: number) {
  const r = await pool.query(
    `INSERT INTO inv_grn (grn_number, po_id, branch_id, vendor_id, received_by, receive_date, status)
     VALUES ($1,$2,$3,$4,'tester', CURRENT_DATE, 'approved') RETURNING id`,
    [`${TAG}-GRN-${Math.random().toString(36).slice(2, 8)}`, poId, branch, vendorId],
  );
  const grnId = Number(r.rows[0].id);
  await pool.query(
    `INSERT INTO inv_grn_items (grn_id, item_id, quantity_received, quantity_rejected, quantity_accepted, unit_rate, condition_ok)
     VALUES ($1,$2,$3,0,$3,'50', true)`,
    [grnId, itemId, qtyAccepted],
  );
  return grnId;
}

async function createInvoice(opts: {
  branch?: number;
  poId: number | null;
  threeWay?: boolean;
  total: string;
  lines?: Array<{ poItemId: number | null; itemId: number | null; qty: number; price: string }>;
}) {
  const branch = opts.branch ?? branchId;
  const sysRef = `${TAG}-PI-${Math.random().toString(36).slice(2, 8)}`;
  const r = await pool.query(
    `INSERT INTO fin_purchase_invoices
       (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date, due_date, period_id,
        gross_amount, taxable_amount, total_amount, net_payable, amount_outstanding, status,
        three_way_match, po_id)
     VALUES (1,$1,$2,$2,$3, CURRENT_DATE, CURRENT_DATE, $4, $5, $5, $5, $5, $5, 'draft', $6, $7) RETURNING id`,
    [branch, sysRef, supplierId, periodId, opts.total, opts.threeWay ?? true, opts.poId],
  );
  const invId = Number(r.rows[0].id);
  let lineNo = 1;
  for (const l of opts.lines ?? []) {
    await pool.query(
      `INSERT INTO fin_purchase_invoice_items (invoice_id, line_number, item_id, po_item_id, description, quantity, unit_price, line_total)
       VALUES ($1,$2,$3,$4,'tst',$5,$6,$7)`,
      [invId, lineNo++, l.itemId, l.poItemId, l.qty, l.price, (l.qty * Number(l.price)).toFixed(2)],
    );
  }
  return invId;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message, err?.stack?.split("\n").slice(0, 3).join(" | "));
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const b2 = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br2`}, ${`${TAG} branch 2`}, 'branch', true) RETURNING id
  `);
  otherBranchId = Number((b2.rows[0] as any).id);

  const v = await exec(sql`
    INSERT INTO inv_vendors (name, is_active)
    VALUES (${`${TAG}-vendor`}, true) RETURNING id
  `);
  vendorId = Number((v.rows[0] as any).id);

  const it = await exec(sql`
    INSERT INTO inv_items (item_code, name, unit_of_measure, reorder_level, max_level, min_level, unit_cost)
    VALUES (${`${TAG}-it`}, '3wm test item', 'Nos', 10, 100, 5, 50) RETURNING id
  `);
  itemId = Number((it.rows[0] as any).id);

  const sup = await pool.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code) VALUES (1,$1,$1) RETURNING id`,
    [`${TAG}-sup`],
  );
  supplierId = Number(sup.rows[0].id);

  const today = new Date();
  const fy = today.getMonth() >= 3
    ? `${today.getFullYear()}-${String(today.getFullYear() + 1).slice(2)}`
    : `${today.getFullYear() - 1}-${String(today.getFullYear()).slice(2)}`;
  const periodCode = `${TAG}-P`.slice(0, 40);
  const per = await pool.query(
    `INSERT INTO fin_financial_periods (org_id, financial_year, period_number, period_name, start_date, end_date, status)
     VALUES (1, $1, 1, $2, CURRENT_DATE, CURRENT_DATE, 'open')
     ON CONFLICT (org_id, financial_year, period_number) DO UPDATE SET period_name = EXCLUDED.period_name
     RETURNING id`,
    [fy, periodCode],
  );
  periodId = Number(per.rows[0].id);

  // Admin user (org_admin) - bypasses RBAC, has override permission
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

  // Non-admin user (no override permission)
  const u2 = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-usr`}, 'x', ${`${TAG}-usr`}, 'finance_user', NULL, true) RETURNING id
  `);
  userUserId = Number((u2.rows[0] as any).id);
  const s2 = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  userSessionId = Number((s2.rows[0] as any).id);
  userToken = jwt.sign(
    { userId: userUserId, username: `${TAG}-usr`, role: "finance_user", branchId: null, sessionId: userSessionId, orgId: 1 },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

afterEach(() => {
  // Reset hasPermission default behavior between tests so per-test tweaks
  // (e.g., denying override_match) do not leak.
  (rbacEngine.hasPermission as any).mockImplementation(async () => ({ allowed: true }));
});

describe("Three-way match: tolerance boundaries", () => {
  it("passes when invoice qty/price/total are exactly equal to PO and GRN", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    const invId = await createInvoice({
      poId, total: "500",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });

    const r = await request().get(`/api/finance/purchase-invoices/${invId}/match`).set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.passed).toBe(true);
    expect(r.body.applicable).toBe(true);
    expect(r.body.lines.length).toBe(1);
    expect(r.body.lines[0].passed).toBe(true);
  });

  it("passes when price breach is just inside the 2% default tolerance", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    // 2% of 50 = 1.00; 50.99 is inside line tolerance. Header total kept
    // within the 1% total tolerance (505 vs 500 = 1%).
    const invId = await createInvoice({
      poId, total: "505",
      lines: [{ poItemId, itemId, qty: 10, price: "50.99" }],
    });

    const r = await request().get(`/api/finance/purchase-invoices/${invId}/match`).set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.passed).toBe(true);
  });

  it("fails (422 on approve) when price breach is just outside the 2% tolerance", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    // 51.50 vs 50 = 3% breach > 2% default.
    const invId = await createInvoice({
      poId, total: "515",
      lines: [{ poItemId, itemId, qty: 10, price: "51.50" }],
    });

    const approve = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(approve.status).toBe(422);
    expect(approve.body.match.passed).toBe(false);
    const priceCheck = approve.body.match.lines[0].checks.find((c: any) => c.name === "unit_price_vs_po");
    expect(priceCheck.passed).toBe(false);
  });

  it("fails on header-only breach: lines pass but invoice total exceeds PO total beyond tolerance", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    // Lines match exactly (50 each, qty 10) so line check passes,
    // but we falsify the header total to 600 (20% > 1% default total tol).
    const invId = await createInvoice({
      poId, total: "600",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });

    const r = await request().get(`/api/finance/purchase-invoices/${invId}/match`).set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.passed).toBe(false);
    expect(r.body.lines.every((l: any) => l.passed)).toBe(true);
    expect(r.body.header.passed).toBe(false);
    expect(r.body.header.name).toBe("invoice_total_vs_po_total");
  });
});

describe("Three-way match: aggregation and edge cases", () => {
  it("aggregates received qty across multiple GRNs for the same PO line", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 4);
    await createGrn(poId, branchId, 6); // total accepted = 10
    const invId = await createInvoice({
      poId, total: "500",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });

    const r = await request().get(`/api/finance/purchase-invoices/${invId}/match`).set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.grn_count).toBe(2);
    expect(r.body.passed).toBe(true);
    const qtyCheck = r.body.lines[0].checks.find((c: any) => c.name === "qty_vs_grn");
    expect(qtyCheck.expected).toBe(10);
  });

  it("returns no_po_linked when invoice is flagged for three-way match but has no PO", async () => {
    const invId = await createInvoice({
      poId: null, threeWay: true, total: "100",
      lines: [{ poItemId: null, itemId, qty: 1, price: "100" }],
    });

    const approve = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(approve.status).toBe(422);
    expect(approve.body.match.errors).toContain("no_po_linked");
  });

  it("zero-qty invoice line still pass-checks against zero or any GRN qty", async () => {
    const { poId, poItemId } = await createPo({ qty: 0, unitRate: "50", grandTotal: "0" });
    // No GRN at all (grn_count = 0; received qty defaults to 0).
    const invId = await createInvoice({
      poId, total: "0",
      lines: [{ poItemId, itemId, qty: 0, price: "50" }],
    });

    const r = await request().get(`/api/finance/purchase-invoices/${invId}/match`).set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.passed).toBe(true);
    expect(r.body.lines[0].passed).toBe(true);
  });

  it("branch-level tolerance override allows an invoice that would fail under default tolerance", async () => {
    // Create branch-level tolerance: allow up to 10% on price.
    await pool.query(
      `INSERT INTO fin_match_tolerances (org_id, branch_id, qty_tolerance_pct, price_tolerance_pct, total_tolerance_pct)
       VALUES (1, $1, 10, 10, 10)
       ON CONFLICT (org_id, branch_id) DO UPDATE
         SET qty_tolerance_pct = 10, price_tolerance_pct = 10, total_tolerance_pct = 10`,
      [otherBranchId],
    );

    const { poId, poItemId } = await createPo({ branch: otherBranchId, qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, otherBranchId, 10);
    // 5% price breach: would fail at default 2%, passes at branch 10%.
    const invId = await createInvoice({
      branch: otherBranchId, poId, total: "525",
      lines: [{ poItemId, itemId, qty: 10, price: "52.50" }],
    });

    const r = await request().get(`/api/finance/purchase-invoices/${invId}/match`).set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.tolerance.branch_id).toBe(otherBranchId);
    expect(Number(r.body.tolerance.price_tolerance_pct)).toBe(10);
    expect(r.body.passed).toBe(true);
  });
});

describe("Three-way match: override permission gate", () => {
  it("privileged user (org_admin) can override a failed match with a reason and approve", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    const invId = await createInvoice({
      poId, total: "600",
      lines: [{ poItemId, itemId, qty: 10, price: "60" }], // 20% breach
    });

    // Without override → 422.
    const fail = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(fail.status).toBe(422);

    // Override reason too short → 400.
    const short = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ override: true, override_reason: "no" });
    expect(short.status).toBe(400);

    // With reason → 200 approved + overridden.
    const ok = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ override: true, override_reason: "Vendor invoice authorised by CFO" });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("approved");
    expect(ok.body.match_overridden).toBe(true);
    expect(ok.body.override_reason).toBe("Vendor invoice authorised by CFO");
  });

  it("raises a finance admin alert when an override is approved (so finance leads are notified via the existing digest)", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    const invId = await createInvoice({
      poId, total: "650",
      lines: [{ poItemId, itemId, qty: 10, price: "65" }], // 30% breach
    });

    const ok = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ override: true, override_reason: "CFO approved variance for emergency procurement" });
    expect(ok.status).toBe(200);
    expect(ok.body.match_overridden).toBe(true);

    const code = `finance.ap_invoice_override.1.${invId}`;
    const r = await pool.query(
      `SELECT code, title, severity, payload, status, org_id FROM admin_alerts WHERE code = $1`,
      [code],
    );
    expect(r.rows.length).toBe(1);
    const row = r.rows[0];
    expect(row.status).toBe("active");
    expect(row.severity).toBe("warning");
    expect(String(row.title)).toContain("override");
    const payload = row.payload as Record<string, unknown>;
    expect(payload.kind).toBe("ap_invoice_override");
    expect(payload.invoice_id).toBe(invId);
    expect(payload.supplier_id).toBe(supplierId);
    expect(payload.override_reason).toBe("CFO approved variance for emergency procurement");
    expect(Number(payload.breach_count)).toBeGreaterThan(0);
    expect(Array.isArray(payload.breach_summary)).toBe(true);
    expect((payload.breach_summary as string[]).length).toBeGreaterThan(0);
    expect(payload.approver_id).toBe(adminUserId);

    // Org-scoped read: alerts for org=1 surface; alerts for a foreign org
    // do NOT leak (verifies the multi-tenant scoping on listActiveAdminAlerts).
    const { listActiveAdminAlerts } = await import("../services/admin-alerts");
    expect(row.org_id).toBe(1);
    const inOrg = await listActiveAdminAlerts({ orgId: 1 });
    expect(inOrg.some(a => a.code === code)).toBe(true);
    const inOtherOrg = await listActiveAdminAlerts({ orgId: 999_999 });
    expect(inOtherOrg.some(a => a.code === code)).toBe(false);
    // Fail-closed: a request with no org context only sees untagged alerts.
    const noOrg = await listActiveAdminAlerts({ orgId: null });
    expect(noOrg.some(a => a.code === code)).toBe(false);

    // End-to-end: GET /notifications/admin-alerts must enforce the same
    // tenant scoping when called via the route (org=1 admin sees it, a
    // foreign-org admin does not).
    const inboxOrg1 = await request()
      .get(`/api/notifications/admin-alerts`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(inboxOrg1.status).toBe(200);
    expect(inboxOrg1.body.alerts.some((a: { code: string }) => a.code === code)).toBe(true);

    const foreignToken = jwt.sign(
      { userId: adminUserId, username: `${TAG}-adm`, role: "org_admin", branchId: null, sessionId: adminSessionId, orgId: 999_999 },
      JWT_SECRET,
      { expiresIn: "1h" },
    );
    const inboxForeign = await request()
      .get(`/api/notifications/admin-alerts`)
      .set("Authorization", `Bearer ${foreignToken}`);
    expect(inboxForeign.status).toBe(200);
    expect(inboxForeign.body.alerts.some((a: { code: string }) => a.code === code)).toBe(false);

    // Cleanup so subsequent runs don't accumulate.
    await pool.query(`DELETE FROM admin_alerts WHERE code = $1`, [code]);
  });

  it("does NOT raise an admin alert on a normal (non-overridden) approval", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    const invId = await createInvoice({
      poId, total: "500",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });

    const ok = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(ok.status).toBe(200);
    expect(ok.body.match_overridden).toBe(false);

    const code = `finance.ap_invoice_override.1.${invId}`;
    const r = await pool.query(`SELECT 1 FROM admin_alerts WHERE code = $1`, [code]);
    expect(r.rows.length).toBe(0);
  });

  it("non-privileged user gets 403 when attempting to override", async () => {
    // Deny the override_match permission for this test only; allow everything else.
    (rbacEngine.hasPermission as any).mockImplementation(async (
      _u: number, _o: number, _m: string, _s: any, _t: any, action: string,
    ) => ({ allowed: action !== "override_match" }));

    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    const invId = await createInvoice({
      poId, total: "600",
      lines: [{ poItemId, itemId, qty: 10, price: "60" }],
    });

    const denied = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${userToken}`)
      .send({ override: true, override_reason: "I would like to push this through anyway" });
    expect(denied.status).toBe(403);
    expect(String(denied.body.error || "").toLowerCase()).toContain("permission");

    // Invoice must remain not-approved.
    const row = await pool.query(`SELECT status, match_overridden FROM fin_purchase_invoices WHERE id=$1`, [invId]);
    expect(row.rows[0].status).not.toBe("approved");
    expect(row.rows[0].match_overridden).toBe(false);
  });
});

describe("Three-way match: tolerance source resolution", () => {
  // Each test owns its own branch so the per-branch tolerance row is
  // independent of every other test in this file. We also reset the
  // org-default row before each case so the precedence rules are exercised
  // from a clean slate.
  let srcBranchId = 0;

  async function setOrgDefault(present: boolean) {
    await pool.query(`DELETE FROM fin_match_tolerances WHERE org_id=1 AND branch_id IS NULL`);
    if (present) {
      await pool.query(
        `INSERT INTO fin_match_tolerances
           (org_id, branch_id, qty_tolerance_pct, price_tolerance_pct, total_tolerance_pct)
         VALUES (1, NULL, 5, 5, 5)`,
      );
    }
  }

  beforeAll(async () => {
    const b = await exec(sql`
      INSERT INTO auth_branches (code, name, branch_type, is_active)
      VALUES (${`${TAG}-s1`.slice(0, 20)}, ${`${TAG} src branch`}, 'branch', true) RETURNING id
    `);
    srcBranchId = Number((b.rows[0] as any).id);
  });

  it("resolves source=branch_override when a branch-level tolerance row exists", async () => {
    await setOrgDefault(true); // org default present, branch override should still win
    await pool.query(
      `INSERT INTO fin_match_tolerances
         (org_id, branch_id, qty_tolerance_pct, price_tolerance_pct, total_tolerance_pct)
       VALUES (1, $1, 7, 7, 7)
       ON CONFLICT (org_id, branch_id) DO UPDATE
         SET qty_tolerance_pct = 7, price_tolerance_pct = 7, total_tolerance_pct = 7`,
      [srcBranchId],
    );

    const { poId, poItemId } = await createPo({ branch: srcBranchId, qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, srcBranchId, 10);
    const invId = await createInvoice({
      branch: srcBranchId, poId, total: "500",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });

    const r = await request().get(`/api/finance/purchase-invoices/${invId}/match`).set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.tolerance.source).toBe("branch_override");
    expect(r.body.tolerance.branch_id).toBe(srcBranchId);

    const approve = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(approve.status).toBe(200);

    const row = await pool.query(`SELECT match_result FROM fin_purchase_invoices WHERE id=$1`, [invId]);
    const persisted = typeof row.rows[0].match_result === "string"
      ? JSON.parse(row.rows[0].match_result)
      : row.rows[0].match_result;
    expect(persisted.tolerance.source).toBe("branch_override");
    expect(persisted.tolerance.branch_id).toBe(srcBranchId);
  });

  it("resolves source=org_default when only an org-level row exists (no branch override)", async () => {
    // Use a fresh branch with no branch-level row; ensure org default exists.
    const b = await exec(sql`
      INSERT INTO auth_branches (code, name, branch_type, is_active)
      VALUES (${`${TAG}-o${Math.random().toString(36).slice(2, 5)}`.slice(0, 20)}, ${`${TAG} org-only branch`}, 'branch', true) RETURNING id
    `);
    const localBranch = Number((b.rows[0] as any).id);
    await pool.query(`DELETE FROM fin_match_tolerances WHERE org_id=1 AND branch_id=$1`, [localBranch]);
    await setOrgDefault(true);

    const { poId, poItemId } = await createPo({ branch: localBranch, qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, localBranch, 10);
    const invId = await createInvoice({
      branch: localBranch, poId, total: "500",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });

    const r = await request().get(`/api/finance/purchase-invoices/${invId}/match`).set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.tolerance.source).toBe("org_default");
    expect(r.body.tolerance.branch_id).toBeNull();

    const approve = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(approve.status).toBe(200);

    const row = await pool.query(`SELECT match_result FROM fin_purchase_invoices WHERE id=$1`, [invId]);
    const persisted = typeof row.rows[0].match_result === "string"
      ? JSON.parse(row.rows[0].match_result)
      : row.rows[0].match_result;
    expect(persisted.tolerance.source).toBe("org_default");
    expect(persisted.tolerance.branch_id).toBeNull();
  });

  it("resolves source=system_default when neither branch override nor org default exists", async () => {
    const b = await exec(sql`
      INSERT INTO auth_branches (code, name, branch_type, is_active)
      VALUES (${`${TAG}-d${Math.random().toString(36).slice(2, 5)}`.slice(0, 20)}, ${`${TAG} sys-default branch`}, 'branch', true) RETURNING id
    `);
    const localBranch = Number((b.rows[0] as any).id);
    await pool.query(`DELETE FROM fin_match_tolerances WHERE org_id=1 AND branch_id=$1`, [localBranch]);
    await setOrgDefault(false);

    const { poId, poItemId } = await createPo({ branch: localBranch, qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, localBranch, 10);
    const invId = await createInvoice({
      branch: localBranch, poId, total: "500",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });

    const r = await request().get(`/api/finance/purchase-invoices/${invId}/match`).set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.tolerance.source).toBe("system_default");
    expect(r.body.tolerance.branch_id).toBeNull();
    // Built-in default values flow through as well.
    expect(Number(r.body.tolerance.qty_tolerance_pct)).toBe(2);
    expect(Number(r.body.tolerance.price_tolerance_pct)).toBe(2);
    expect(Number(r.body.tolerance.total_tolerance_pct)).toBe(1);

    const approve = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(approve.status).toBe(200);

    const row = await pool.query(`SELECT match_result FROM fin_purchase_invoices WHERE id=$1`, [invId]);
    const persisted = typeof row.rows[0].match_result === "string"
      ? JSON.parse(row.rows[0].match_result)
      : row.rows[0].match_result;
    expect(persisted.tolerance.source).toBe("system_default");
    expect(persisted.tolerance.branch_id).toBeNull();
  });
});

interface JournalLineRow {
  line_number: number;
  account_code: string;
  debit_amount: string | number;
  credit_amount: string | number;
}

describe("Purchase invoice approval: supplier-side journal posting (Task #157)", () => {
  it("posts a balanced 2-line AP journal and links it back on a clean approval", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    const invId = await createInvoice({
      poId, total: "500",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });

    const ok = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("approved");
    expect(ok.body.journal_entry_id).toBeGreaterThan(0);

    const inv = await pool.query(
      `SELECT journal_entry_id FROM fin_purchase_invoices WHERE id=$1`,
      [invId],
    );
    expect(Number(inv.rows[0].journal_entry_id)).toBe(Number(ok.body.journal_entry_id));

    const je = await pool.query(
      `SELECT entry_type, status, source_module, source_id, total_debit, total_credit, org_id, branch_id
         FROM fin_journal_entries WHERE id=$1`,
      [ok.body.journal_entry_id],
    );
    expect(je.rows.length).toBe(1);
    expect(je.rows[0].entry_type).toBe("purchase");
    expect(je.rows[0].status).toBe("posted");
    expect(je.rows[0].source_module).toBe("purchase_invoice");
    expect(Number(je.rows[0].source_id)).toBe(invId);
    expect(Number(je.rows[0].org_id)).toBe(1);
    expect(Number(je.rows[0].branch_id)).toBe(branchId);
    expect(Number(je.rows[0].total_debit)).toBeCloseTo(500, 2);
    expect(Number(je.rows[0].total_credit)).toBeCloseTo(500, 2);

    const lines = await pool.query<JournalLineRow>(
      `SELECT jl.line_number, jl.debit_amount, jl.credit_amount, am.account_code
         FROM fin_journal_lines jl
         JOIN fin_account_master am ON am.id = jl.account_id
        WHERE jl.journal_entry_id = $1
        ORDER BY jl.line_number`,
      [ok.body.journal_entry_id],
    );
    expect(lines.rows.length).toBe(2);
    const inventoryLine = lines.rows.find(l => l.account_code === "1130");
    const apLine = lines.rows.find(l => l.account_code === "2101");
    expect(inventoryLine).toBeTruthy();
    expect(apLine).toBeTruthy();
    expect(Number(inventoryLine!.debit_amount)).toBeCloseTo(500, 2);
    expect(Number(inventoryLine!.credit_amount)).toBeCloseTo(0, 2);
    expect(Number(apLine!.debit_amount)).toBeCloseTo(0, 2);
    expect(Number(apLine!.credit_amount)).toBeCloseTo(500, 2);
  });

  it("posts a 3-line journal (Dr Inventory taxable, Dr GST ITC, Cr AP) on an ITC-eligible GST invoice", async () => {
    const sysRef = `${TAG}-PI-GST-${Math.random().toString(36).slice(2, 8)}`;
    const r = await pool.query(
      `INSERT INTO fin_purchase_invoices
         (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date, due_date, period_id,
          gross_amount, taxable_amount, cgst_amount, sgst_amount, total_amount, net_payable, amount_outstanding,
          status, three_way_match, po_id, itc_eligible)
       VALUES (1,$1,$2,$2,$3, CURRENT_DATE, CURRENT_DATE, $4, 500, 500, 45, 45, 590, 590, 590, 'draft', false, NULL, true)
       RETURNING id`,
      [branchId, sysRef, supplierId, periodId],
    );
    const invId = Number(r.rows[0].id);
    await pool.query(
      `INSERT INTO fin_purchase_invoice_items (invoice_id, line_number, item_id, description, quantity, unit_price, line_total)
       VALUES ($1, 1, $2, 'tst', 10, '50', '500')`,
      [invId, itemId],
    );

    const ok = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(ok.status).toBe(200);
    expect(ok.body.journal_entry_id).toBeGreaterThan(0);

    const lines = await pool.query<JournalLineRow>(
      `SELECT jl.line_number, jl.debit_amount, jl.credit_amount, am.account_code
         FROM fin_journal_lines jl
         JOIN fin_account_master am ON am.id = jl.account_id
        WHERE jl.journal_entry_id = $1
        ORDER BY jl.line_number`,
      [ok.body.journal_entry_id],
    );
    expect(lines.rows.length).toBe(3);
    const byCode = new Map(lines.rows.map(l => [l.account_code, l]));
    expect(Number(byCode.get("1130")!.debit_amount)).toBeCloseTo(500, 2);
    expect(Number(byCode.get("1140")!.debit_amount)).toBeCloseTo(90, 2);
    expect(Number(byCode.get("2101")!.credit_amount)).toBeCloseTo(590, 2);

    const totalDr = lines.rows.reduce((s, l) => s + Number(l.debit_amount), 0);
    const totalCr = lines.rows.reduce((s, l) => s + Number(l.credit_amount), 0);
    expect(totalDr).toBeCloseTo(totalCr, 2);
  });

  it("still posts a journal when the approval used an override", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    const invId = await createInvoice({
      poId, total: "600",
      lines: [{ poItemId, itemId, qty: 10, price: "60" }],
    });
    const ok = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ override: true, override_reason: "CFO authorised variance" });
    expect(ok.status).toBe(200);
    expect(ok.body.match_overridden).toBe(true);
    expect(ok.body.journal_entry_id).toBeGreaterThan(0);

    const je = await pool.query(
      `SELECT total_debit, total_credit FROM fin_journal_entries WHERE id = $1`,
      [ok.body.journal_entry_id],
    );
    expect(Number(je.rows[0].total_debit)).toBeCloseTo(600, 2);
    expect(Number(je.rows[0].total_credit)).toBeCloseTo(600, 2);
  });

  it("routes the debit to the supplied expense account when debit_account_code is given", async () => {
    const sysRef = `${TAG}-PI-EXP-${Math.random().toString(36).slice(2, 8)}`;
    const r = await pool.query(
      `INSERT INTO fin_purchase_invoices
         (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date, due_date, period_id,
          gross_amount, taxable_amount, total_amount, net_payable, amount_outstanding,
          status, three_way_match, po_id, itc_eligible)
       VALUES (1,$1,$2,$2,$3, CURRENT_DATE, CURRENT_DATE, $4, 1000, 1000, 1000, 1000, 1000, 'draft', false, NULL, false)
       RETURNING id`,
      [branchId, sysRef, supplierId, periodId],
    );
    const invId = Number(r.rows[0].id);

    const ok = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ debit_account_code: "5308" });
    expect(ok.status).toBe(200);

    const lines = await pool.query<JournalLineRow>(
      `SELECT jl.debit_amount, jl.credit_amount, am.account_code
         FROM fin_journal_lines jl
         JOIN fin_account_master am ON am.id = jl.account_id
        WHERE jl.journal_entry_id = $1
        ORDER BY jl.line_number`,
      [ok.body.journal_entry_id],
    );
    const byCode = new Map(lines.rows.map(l => [l.account_code, l]));
    expect(byCode.has("1130")).toBe(false);
    expect(Number(byCode.get("5308")!.debit_amount)).toBeCloseTo(1000, 2);
    expect(Number(byCode.get("2101")!.credit_amount)).toBeCloseTo(1000, 2);
  });

  it("rejects an invalid debit_account_code (liability account)", async () => {
    const sysRef = `${TAG}-PI-BADEXP-${Math.random().toString(36).slice(2, 8)}`;
    const r = await pool.query(
      `INSERT INTO fin_purchase_invoices
         (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date, due_date, period_id,
          gross_amount, taxable_amount, total_amount, net_payable, amount_outstanding,
          status, three_way_match, po_id, itc_eligible)
       VALUES (1,$1,$2,$2,$3, CURRENT_DATE, CURRENT_DATE, $4, 100, 100, 100, 100, 100, 'draft', false, NULL, false)
       RETURNING id`,
      [branchId, sysRef, supplierId, periodId],
    );
    const invId = Number(r.rows[0].id);
    const bad = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ debit_account_code: "2101" });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toMatch(/asset or expense/i);
    const inv = await pool.query(
      `SELECT status, journal_entry_id FROM fin_purchase_invoices WHERE id=$1`, [invId],
    );
    expect(inv.rows[0].status).toBe("draft");
    expect(inv.rows[0].journal_entry_id).toBeNull();
  });

  it("rejects a re-approval of an already-posted invoice and does not duplicate the journal", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    const invId = await createInvoice({
      poId, total: "500",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });
    const first = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(first.status).toBe(200);
    const firstJe = first.body.journal_entry_id;

    const second = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(second.status).toBe(400);

    const dupes = await pool.query(
      `SELECT COUNT(*)::int AS n FROM fin_journal_entries
        WHERE source_module='purchase_invoice' AND source_id=$1`,
      [invId],
    );
    expect(dupes.rows[0].n).toBe(1);
    const inv = await pool.query(
      `SELECT journal_entry_id FROM fin_purchase_invoices WHERE id=$1`, [invId],
    );
    expect(Number(inv.rows[0].journal_entry_id)).toBe(Number(firstJe));
  });
});

describe("Purchase invoice void: AP journal reversal (Task #157)", () => {
  async function netApBalance(jeIds: number[]): Promise<number> {
    if (jeIds.length === 0) return 0;
    const r = await pool.query(
      `SELECT COALESCE(SUM(jl.credit_amount - jl.debit_amount), 0) AS net
         FROM fin_journal_lines jl
         JOIN fin_account_master am ON am.id = jl.account_id
        WHERE am.account_code = '2101'
          AND jl.journal_entry_id = ANY($1::int[])`,
      [jeIds],
    );
    return Number(r.rows[0].net);
  }

  it("approve → void posts a mirrored reversing journal and nets AP back to zero", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    const invId = await createInvoice({
      poId, total: "500",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });

    const ok = await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(ok.status).toBe(200);
    const origJe = Number(ok.body.journal_entry_id);
    expect(origJe).toBeGreaterThan(0);

    // After approval the AP credit is sitting on the books.
    expect(await netApBalance([origJe])).toBeCloseTo(500, 2);

    const voided = await request()
      .post(`/api/finance/purchase-invoices/${invId}/void`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Invoice raised in error, voiding" });
    expect(voided.status).toBe(200);
    expect(voided.body.status).toBe("cancelled");
    const revId = Number(voided.body.reversal_journal_entry_id);
    expect(revId).toBeGreaterThan(0);

    // Net AP across the original + reversing entry is back to zero.
    expect(await netApBalance([origJe, revId])).toBeCloseTo(0, 2);

    // Reversal stamped back on the invoice; original journal marked reversed.
    const inv = await pool.query(
      `SELECT status, journal_entry_id, reversal_journal_entry_id FROM fin_purchase_invoices WHERE id=$1`,
      [invId],
    );
    expect(inv.rows[0].status).toBe("cancelled");
    expect(Number(inv.rows[0].journal_entry_id)).toBe(origJe);
    expect(Number(inv.rows[0].reversal_journal_entry_id)).toBe(revId);

    const origRow = await pool.query(`SELECT status FROM fin_journal_entries WHERE id=$1`, [origJe]);
    expect(origRow.rows[0].status).toBe("reversed");

    // The reversing entry mirrors the original: a reversal flag, the void
    // source module, and the same period_id + branch_id as the invoice.
    const rev = await pool.query(
      `SELECT is_reversal, source_module, source_id, period_id, branch_id, total_debit, total_credit
         FROM fin_journal_entries WHERE id=$1`,
      [revId],
    );
    expect(rev.rows[0].is_reversal).toBe(true);
    expect(rev.rows[0].source_module).toBe("purchase_invoice_void");
    expect(Number(rev.rows[0].source_id)).toBe(invId);
    expect(Number(rev.rows[0].branch_id)).toBe(branchId);
    expect(Number(rev.rows[0].total_debit)).toBeCloseTo(500, 2);
    expect(Number(rev.rows[0].total_credit)).toBeCloseTo(500, 2);

    const invRow = await pool.query(`SELECT period_id, branch_id FROM fin_purchase_invoices WHERE id=$1`, [invId]);
    expect(Number(rev.rows[0].period_id)).toBe(Number(invRow.rows[0].period_id));
    expect(Number(rev.rows[0].branch_id)).toBe(Number(invRow.rows[0].branch_id));

    // The reversing lines flip debit/credit relative to the original.
    const origLines = await pool.query<JournalLineRow>(
      `SELECT am.account_code, jl.debit_amount, jl.credit_amount
         FROM fin_journal_lines jl JOIN fin_account_master am ON am.id = jl.account_id
        WHERE jl.journal_entry_id=$1 ORDER BY jl.line_number`,
      [origJe],
    );
    const revLines = await pool.query<JournalLineRow>(
      `SELECT am.account_code, jl.debit_amount, jl.credit_amount
         FROM fin_journal_lines jl JOIN fin_account_master am ON am.id = jl.account_id
        WHERE jl.journal_entry_id=$1 ORDER BY jl.line_number`,
      [revId],
    );
    const origAp = origLines.rows.find(l => l.account_code === "2101")!;
    const revAp = revLines.rows.find(l => l.account_code === "2101")!;
    expect(Number(origAp.credit_amount)).toBeCloseTo(500, 2);
    expect(Number(revAp.debit_amount)).toBeCloseTo(500, 2);
    expect(Number(revAp.credit_amount)).toBeCloseTo(0, 2);
  });

  it("rejects a second void attempt with 400 and posts no duplicate reversal", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    const invId = await createInvoice({
      poId, total: "500",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });
    await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});

    const first = await request()
      .post(`/api/finance/purchase-invoices/${invId}/void`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "First void, correct" });
    expect(first.status).toBe(200);

    const second = await request()
      .post(`/api/finance/purchase-invoices/${invId}/void`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Second void attempt should fail" });
    expect(second.status).toBe(400);

    const reversals = await pool.query(
      `SELECT COUNT(*)::int AS n FROM fin_journal_entries
        WHERE source_module='purchase_invoice_void' AND source_id=$1`,
      [invId],
    );
    expect(reversals.rows[0].n).toBe(1);
  });

  it("rejects voiding a non-approved (draft) invoice with 400", async () => {
    const invId = await createInvoice({
      poId: null, threeWay: false, total: "300",
      lines: [{ poItemId: null, itemId, qty: 6, price: "50" }],
    });
    const r = await request()
      .post(`/api/finance/purchase-invoices/${invId}/void`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Trying to void a draft" });
    expect(r.status).toBe(400);

    const inv = await pool.query(`SELECT status FROM fin_purchase_invoices WHERE id=$1`, [invId]);
    expect(inv.rows[0].status).toBe("draft");
  });

  it("requires a reason of at least 5 characters", async () => {
    const { poId, poItemId } = await createPo({ qty: 10, unitRate: "50", grandTotal: "500" });
    await createGrn(poId, branchId, 10);
    const invId = await createInvoice({
      poId, total: "500",
      lines: [{ poItemId, itemId, qty: 10, price: "50" }],
    });
    await request()
      .post(`/api/finance/purchase-invoices/${invId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    const r = await request()
      .post(`/api/finance/purchase-invoices/${invId}/void`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "x" });
    expect(r.status).toBe(400);

    const inv = await pool.query(`SELECT status FROM fin_purchase_invoices WHERE id=$1`, [invId]);
    expect(inv.rows[0].status).toBe("approved");
  });
});
