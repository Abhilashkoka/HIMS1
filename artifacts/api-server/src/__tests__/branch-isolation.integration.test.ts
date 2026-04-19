import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__bisotest__${process.pid}`;

/**
 * Branch-isolation integration tests
 *
 * These tests boot the real Express app in-process (with the RBAC engine
 * mocked at `setup.ts`) and exercise representative list / detail / write
 * endpoints from each branch-aware module:
 *   - inventory (inv_stock_balance)
 *   - billing (patient_bills)
 *   - OPD (opd_visits)
 *   - pharmacy dispensing (dispense_orders)
 *   - pharmacy billing (pharmacy_bills)
 *   - pharmacy returns (pharmacy_returns)
 *   - pharmacy reports (daily-dispensing)
 *   - lab orders (patients.registration_branch_id link)
 *   - financial reports (payment_receipts + patient_bills)
 *
 * For each module we assert:
 *   1. A branch-scoped user only ever sees their own branch's records.
 *   2. A branch-scoped user cannot read or mutate the other branch's records.
 *   3. An org_admin sees everything across both branches.
 */

let app: any;
let request: any;
let supertest: any;

let branchAId = 0;
let branchBId = 0;
let orgAdminUserId = 0;
let orgAdminSessionId = 0;
let superAdminUserId = 0;
let superAdminSessionId = 0;
let branchAUserId = 0;
let branchAUserSessionId = 0;
let branchBUserId = 0;
let branchBUserSessionId = 0;
let patientAId = 0;
let patientBId = 0;
let doctorId = 0;
let invItemId = 0;
let stockAId = 0;
let stockBId = 0;
let drugMasterId = 0;
let pharmStockAId = 0;
let pharmStockBId = 0;
let opdVisitAId = 0;
let opdVisitBId = 0;
let billAId = 0;
let billBId = 0;
let receiptAId = 0;
let receiptBId = 0;
let pharmBillAId = 0;
let pharmBillBId = 0;
let returnAId = 0;
let returnBId = 0;
let dispenseAId = 0;
let dispenseBId = 0;
let labReportAId = 0;
let labReportBId = 0;
let preauthAId = 0;
let preauthBId = 0;
let opdQueueAId = 0;
let opdQueueBId = 0;
let clinicalProtocolId = 0;
let riskScoreAId = 0;
let riskScoreBId = 0;
let protocolAdherenceAId = 0;
let protocolAdherenceBId = 0;

function tokenFor(userId: number, username: string, role: string, branchId: number | null, sessionId: number) {
  return jwt.sign({ userId, username, role, branchId, sessionId }, JWT_SECRET, { expiresIn: "1h" });
}

let orgToken = "";
let superToken = "";
let aToken = "";
let bToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function insertBranch(code: string, name: string): Promise<number> {
  const r = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${code}, ${name}, 'branch', true) RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

async function insertUser(username: string, role: string, branchId: number | null): Promise<number> {
  const r = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${username}, 'x', ${username}, ${role}, ${branchId}, true) RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

async function insertSession(userId: number, branchId: number | null): Promise<number> {
  const r = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

async function insertPatient(branchId: number, suffix: string): Promise<number> {
  const r = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${TAG + "-" + suffix}, ${"Test"}, ${suffix}, '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

async function insertDoctor(): Promise<number> {
  // doctors needs a department; create a department first
  const dep = await exec(sql`
    INSERT INTO departments (name, description)
    VALUES (${TAG + "-dep"}, 'iso test') RETURNING id
  `).catch(async () => {
    // Some envs use different columns; fall back to plain name
    return exec(sql`INSERT INTO departments (name) VALUES (${TAG + "-dep"}) RETURNING id`);
  });
  const depId = Number((dep.rows[0] as any).id);
  const r = await exec(sql`
    INSERT INTO doctors (first_name, last_name, specialization, department_id, phone, license_number, is_available)
    VALUES (${"DocFirst"}, ${TAG}, 'gen', ${depId}, '111', ${TAG + "-lic"}, true) RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

beforeAll(async () => {
  // Boot app AFTER the rbac mock from ./setup is in place.
  const mod = await import("../app");
  app = mod.default;
  // Surface route handler errors as JSON instead of express 5's default HTML
  // 500 page so failing tests show the actual cause.
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message, err?.stack?.split("\n").slice(0, 3).join(" | "));
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // ── Branches ──────────────────────────────────────────────────────────
  branchAId = await insertBranch(`${TAG}-A`, `${TAG} A`);
  branchBId = await insertBranch(`${TAG}-B`, `${TAG} B`);

  // ── Users + sessions ──────────────────────────────────────────────────
  orgAdminUserId = await insertUser(`${TAG}-org`, "org_admin", null);
  orgAdminSessionId = await insertSession(orgAdminUserId, null);
  superAdminUserId = await insertUser(`${TAG}-super`, "super_admin", null);
  superAdminSessionId = await insertSession(superAdminUserId, null);
  branchAUserId = await insertUser(`${TAG}-a`, "pharmacy_manager", branchAId);
  branchAUserSessionId = await insertSession(branchAUserId, branchAId);
  branchBUserId = await insertUser(`${TAG}-b`, "pharmacy_manager", branchBId);
  branchBUserSessionId = await insertSession(branchBUserId, branchBId);

  orgToken = tokenFor(orgAdminUserId, `${TAG}-org`, "org_admin", null, orgAdminSessionId);
  superToken = tokenFor(superAdminUserId, `${TAG}-super`, "super_admin", null, superAdminSessionId);
  aToken = tokenFor(branchAUserId, `${TAG}-a`, "pharmacy_manager", branchAId, branchAUserSessionId);
  bToken = tokenFor(branchBUserId, `${TAG}-b`, "pharmacy_manager", branchBId, branchBUserSessionId);

  // ── Patients & doctor ─────────────────────────────────────────────────
  patientAId = await insertPatient(branchAId, "A");
  patientBId = await insertPatient(branchBId, "B");
  doctorId = await insertDoctor();

  // ── Inventory: shared item, branch-scoped stock balances ──────────────
  const itemRes = await exec(sql`
    INSERT INTO inv_items (item_code, name)
    VALUES (${TAG + "-item"}, 'Test Item') RETURNING id
  `);
  invItemId = Number((itemRes.rows[0] as any).id);
  const sa = await exec(sql`
    INSERT INTO inv_stock_balance (item_id, current_qty, branch_id) VALUES (${invItemId}, 100, ${branchAId}) RETURNING id
  `);
  stockAId = Number((sa.rows[0] as any).id);
  const sb = await exec(sql`
    INSERT INTO inv_stock_balance (item_id, current_qty, branch_id) VALUES (${invItemId}, 200, ${branchBId}) RETURNING id
  `);
  stockBId = Number((sb.rows[0] as any).id);

  // Pharmacy stock (pharmacy_stock) for /pharmacy/inventory/stock isolation test.
  const dm = await exec(sql`
    INSERT INTO drug_master (brand_name, generic_name)
    VALUES (${TAG + "-drug"}, ${TAG + "-gen"}) RETURNING id
  `);
  drugMasterId = Number((dm.rows[0] as any).id);
  const psA = await exec(sql`
    INSERT INTO pharmacy_stock (branch_id, drug_master_id, batch_no, qty_available)
    VALUES (${branchAId}, ${drugMasterId}, ${TAG + "-bA"}, 50) RETURNING id
  `);
  pharmStockAId = Number((psA.rows[0] as any).id);
  const psB = await exec(sql`
    INSERT INTO pharmacy_stock (branch_id, drug_master_id, batch_no, qty_available)
    VALUES (${branchBId}, ${drugMasterId}, ${TAG + "-bB"}, 60) RETURNING id
  `);
  pharmStockBId = Number((psB.rows[0] as any).id);

  // ── OPD visits ────────────────────────────────────────────────────────
  const va = await exec(sql`
    INSERT INTO opd_visits (patient_id, doctor_id, branch_id, visit_status, status)
    VALUES (${patientAId}, ${doctorId}, ${branchAId}, 'registered_paid', 'in_progress') RETURNING id
  `);
  opdVisitAId = Number((va.rows[0] as any).id);
  const vb = await exec(sql`
    INSERT INTO opd_visits (patient_id, doctor_id, branch_id, visit_status, status)
    VALUES (${patientBId}, ${doctorId}, ${branchBId}, 'registered_paid', 'in_progress') RETURNING id
  `);
  opdVisitBId = Number((vb.rows[0] as any).id);

  // ── Patient bills + payment receipts (billing + financial-reports) ────
  const today = new Date().toISOString().slice(0, 10);
  const billA = await exec(sql`
    INSERT INTO patient_bills (branch_id, bill_number, patient_id, bill_type, items, subtotal, net_amount)
    VALUES (${branchAId}, ${TAG + "-billA"}, ${patientAId}, 'opd', '[]'::jsonb, 100, 100) RETURNING id
  `);
  billAId = Number((billA.rows[0] as any).id);
  const billB = await exec(sql`
    INSERT INTO patient_bills (branch_id, bill_number, patient_id, bill_type, items, subtotal, net_amount)
    VALUES (${branchBId}, ${TAG + "-billB"}, ${patientBId}, 'opd', '[]'::jsonb, 200, 200) RETURNING id
  `);
  billBId = Number((billB.rows[0] as any).id);
  const recA = await exec(sql`
    INSERT INTO payment_receipts (branch_id, receipt_number, bill_id, patient_id, payment_mode, amount, receipt_date)
    VALUES (${branchAId}, ${TAG + "-recA"}, ${billAId}, ${patientAId}, 'cash', 100, ${today}::date) RETURNING id
  `);
  receiptAId = Number((recA.rows[0] as any).id);
  const recB = await exec(sql`
    INSERT INTO payment_receipts (branch_id, receipt_number, bill_id, patient_id, payment_mode, amount, receipt_date)
    VALUES (${branchBId}, ${TAG + "-recB"}, ${billBId}, ${patientBId}, 'cash', 200, ${today}::date) RETURNING id
  `);
  receiptBId = Number((recB.rows[0] as any).id);

  // ── Pharmacy bills ────────────────────────────────────────────────────
  const pbA = await exec(sql`
    INSERT INTO pharmacy_bills (branch_id, bill_number, bill_type, items, subtotal, net_amount, payment_status)
    VALUES (${branchAId}, ${TAG + "-pbA"}, 'retail', '[]'::jsonb, 50, 50, 'paid') RETURNING id
  `);
  pharmBillAId = Number((pbA.rows[0] as any).id);
  const pbB = await exec(sql`
    INSERT INTO pharmacy_bills (branch_id, bill_number, bill_type, items, subtotal, net_amount, payment_status)
    VALUES (${branchBId}, ${TAG + "-pbB"}, 'retail', '[]'::jsonb, 60, 60, 'paid') RETURNING id
  `);
  pharmBillBId = Number((pbB.rows[0] as any).id);

  // ── Pharmacy returns ──────────────────────────────────────────────────
  const prA = await exec(sql`
    INSERT INTO pharmacy_returns (branch_id, return_number, return_type, items, total_refund_amount)
    VALUES (${branchAId}, ${TAG + "-prA"}, 'patient_return', '[]'::jsonb, 10) RETURNING id
  `);
  returnAId = Number((prA.rows[0] as any).id);
  const prB = await exec(sql`
    INSERT INTO pharmacy_returns (branch_id, return_number, return_type, items, total_refund_amount)
    VALUES (${branchBId}, ${TAG + "-prB"}, 'patient_return', '[]'::jsonb, 20) RETURNING id
  `);
  returnBId = Number((prB.rows[0] as any).id);

  // ── Dispense orders (need a pharm_patients row in each branch) ────────
  // pharm_patients minimal insert; columns vary, use known-safe set.
  const ppA = await exec(sql`
    INSERT INTO pharm_patients (name, phone) VALUES (${TAG + "-ppA"}, '111') RETURNING id
  `);
  const ppAId = Number((ppA.rows[0] as any).id);
  const ppB = await exec(sql`
    INSERT INTO pharm_patients (name, phone) VALUES (${TAG + "-ppB"}, '222') RETURNING id
  `);
  const ppBId = Number((ppB.rows[0] as any).id);

  const dispA = await exec(sql`
    INSERT INTO dispense_orders (branch_id, dispense_number, patient_id, status)
    VALUES (${branchAId}, ${TAG + "-dispA"}, ${ppAId}, 'queued') RETURNING id
  `);
  dispenseAId = Number((dispA.rows[0] as any).id);
  const dispB = await exec(sql`
    INSERT INTO dispense_orders (branch_id, dispense_number, patient_id, status)
    VALUES (${branchBId}, ${TAG + "-dispB"}, ${ppBId}, 'queued') RETURNING id
  `);
  dispenseBId = Number((dispB.rows[0] as any).id);

  // Dispense items so /pharmacy/reports/daily-dispensing returns rows for both branches.
  await exec(sql`
    INSERT INTO dispense_items (dispense_order_id, drug_master_id, brand_name, generic_name, qty_dispensed, mrp)
    VALUES (${dispenseAId}, ${drugMasterId}, ${TAG + "-drug"}, ${TAG + "-gen"}, 3, 10)
  `);
  await exec(sql`
    INSERT INTO dispense_items (dispense_order_id, drug_master_id, brand_name, generic_name, qty_dispensed, mrp)
    VALUES (${dispenseBId}, ${drugMasterId}, ${TAG + "-drug"}, ${TAG + "-gen"}, 5, 10)
  `);

  // ── TPA preauth requests (branch-scoped via preauth_requests.branch_id) ─
  // Make sure the column exists; the bootstrap is idempotent and may not have
  // run in this test environment.
  const { bootstrapTpaBranchColumns } = await import("../services/tpa-branch-bootstrap");
  const { ensurePreauthTables } = await import("../seed/tpa-seed");
  await ensurePreauthTables();
  await bootstrapTpaBranchColumns();

  const preA = await exec(sql`
    INSERT INTO preauth_requests (preauth_number, patient_id, branch_id, status, admission_type)
    VALUES (${TAG + "-preA"}, ${patientAId}, ${branchAId}, 'submitted', 'planned') RETURNING id
  `);
  preauthAId = Number((preA.rows[0] as any).id);
  const preB = await exec(sql`
    INSERT INTO preauth_requests (preauth_number, patient_id, branch_id, status, admission_type)
    VALUES (${TAG + "-preB"}, ${patientBId}, ${branchBId}, 'submitted', 'planned') RETURNING id
  `);
  preauthBId = Number((preB.rows[0] as any).id);

  // ── Lab reports linked through patients.registration_branch_id ────────
  const labA = await exec(sql`
    INSERT INTO lab_reports (patient_id, doctor_id, test_name, test_category)
    VALUES (${patientAId}, ${doctorId}, ${TAG + "-labA"}, 'hematology') RETURNING id
  `);
  labReportAId = Number((labA.rows[0] as any).id);
  const labB = await exec(sql`
    INSERT INTO lab_reports (patient_id, doctor_id, test_name, test_category)
    VALUES (${patientBId}, ${doctorId}, ${TAG + "-labB"}, 'hematology') RETURNING id
  `);
  labReportBId = Number((labB.rows[0] as any).id);

  // ── OPD queue entries (branch-scoped) ────────────────────────────────
  const qa = await exec(sql`
    INSERT INTO opd_queue (branch_id, patient_id, doctor_id, token_number, status, priority, chief_complaint)
    VALUES (${branchAId}, ${patientAId}, ${doctorId}, 9001, 'waiting', 'normal', ${TAG + "-qA"}) RETURNING id
  `);
  opdQueueAId = Number((qa.rows[0] as any).id);
  const qb = await exec(sql`
    INSERT INTO opd_queue (branch_id, patient_id, doctor_id, token_number, status, priority, chief_complaint)
    VALUES (${branchBId}, ${patientBId}, ${doctorId}, 9002, 'waiting', 'normal', ${TAG + "-qB"}) RETURNING id
  `);
  opdQueueBId = Number((qb.rows[0] as any).id);

  // ── CDSS: clinical protocol + risk_scores + protocol_adherence_log ───
  const cp = await exec(sql`
    INSERT INTO clinical_protocols (protocol_code, protocol_name, specialty, trigger_keywords, protocol_steps, is_active)
    VALUES (${TAG + "-proto"}, ${TAG + " Sepsis Bundle"}, 'general',
            ${JSON.stringify(["sepsis", "fever"])}::jsonb,
            ${JSON.stringify([{ id: 1, name: "Lactate" }])}::jsonb,
            true) RETURNING id
  `);
  clinicalProtocolId = Number((cp.rows[0] as any).id);

  const rsA = await exec(sql`
    INSERT INTO risk_scores (visit_id, patient_id, score_type, score_value, score_interpretation, inputs_used, alert_triggered)
    VALUES (${opdVisitAId}, ${patientAId}, ${TAG + "-news"}, 3, 'low', '{}'::jsonb, false) RETURNING id
  `);
  riskScoreAId = Number((rsA.rows[0] as any).id);
  const rsB = await exec(sql`
    INSERT INTO risk_scores (visit_id, patient_id, score_type, score_value, score_interpretation, inputs_used, alert_triggered)
    VALUES (${opdVisitBId}, ${patientBId}, ${TAG + "-news"}, 5, 'medium', '{}'::jsonb, false) RETURNING id
  `);
  riskScoreBId = Number((rsB.rows[0] as any).id);

  const paA = await exec(sql`
    INSERT INTO protocol_adherence_log (visit_id, patient_id, protocol_id, steps_total, steps_completed, steps_missing,
      missing_step_ids, override_reasons, adherence_percent, ai_diagnosis_suggestions, ai_suggestions_accepted)
    VALUES (${opdVisitAId}, ${patientAId}, ${clinicalProtocolId}, 3, 2, 1,
      '[]'::jsonb, '[]'::jsonb, 67, '{}'::jsonb, '{}'::jsonb) RETURNING id
  `);
  protocolAdherenceAId = Number((paA.rows[0] as any).id);
  const paB = await exec(sql`
    INSERT INTO protocol_adherence_log (visit_id, patient_id, protocol_id, steps_total, steps_completed, steps_missing,
      missing_step_ids, override_reasons, adherence_percent, ai_diagnosis_suggestions, ai_suggestions_accepted)
    VALUES (${opdVisitBId}, ${patientBId}, ${clinicalProtocolId}, 3, 1, 2,
      '[]'::jsonb, '[]'::jsonb, 33, '{}'::jsonb, '{}'::jsonb) RETURNING id
  `);
  protocolAdherenceBId = Number((paB.rows[0] as any).id);
}, 60000);

afterAll(async () => {
  // Clean up everything tagged with TAG. Order matters for FKs.
  const cleanup = [
    sql`DELETE FROM preauth_requests WHERE id IN (${preauthAId}, ${preauthBId})`,
    sql`DELETE FROM protocol_adherence_log WHERE id IN (${protocolAdherenceAId}, ${protocolAdherenceBId})`,
    sql`DELETE FROM protocol_adherence_log WHERE visit_id IN (${opdVisitAId}, ${opdVisitBId})`,
    sql`DELETE FROM risk_scores WHERE id IN (${riskScoreAId}, ${riskScoreBId})`,
    sql`DELETE FROM risk_scores WHERE visit_id IN (${opdVisitAId}, ${opdVisitBId})`,
    sql`DELETE FROM clinical_protocols WHERE id = ${clinicalProtocolId}`,
    sql`DELETE FROM opd_queue WHERE id IN (${opdQueueAId}, ${opdQueueBId})`,
    sql`DELETE FROM opd_queue WHERE branch_id IN (${branchAId}, ${branchBId})`,
    sql`DELETE FROM lab_reports WHERE id IN (${labReportAId}, ${labReportBId})`,
    sql`DELETE FROM dispense_items WHERE dispense_order_id IN (${dispenseAId}, ${dispenseBId})`,
    sql`DELETE FROM dispense_orders WHERE id IN (${dispenseAId}, ${dispenseBId})`,
    sql`DELETE FROM pharm_patients WHERE name LIKE ${TAG + "%"}`,
    sql`DELETE FROM pharmacy_returns WHERE id IN (${returnAId}, ${returnBId})`,
    sql`DELETE FROM pharmacy_bills WHERE id IN (${pharmBillAId}, ${pharmBillBId})`,
    sql`DELETE FROM payment_receipts WHERE id IN (${receiptAId}, ${receiptBId})`,
    sql`DELETE FROM patient_bills WHERE id IN (${billAId}, ${billBId})`,
    sql`DELETE FROM opd_visits WHERE id IN (${opdVisitAId}, ${opdVisitBId})`,
    sql`DELETE FROM inv_stock_balance WHERE id IN (${stockAId}, ${stockBId})`,
    sql`DELETE FROM inv_items WHERE id = ${invItemId}`,
    sql`DELETE FROM pharmacy_stock WHERE id IN (${pharmStockAId}, ${pharmStockBId})`,
    sql`DELETE FROM drug_master WHERE id = ${drugMasterId}`,
    sql`DELETE FROM patients WHERE id IN (${patientAId}, ${patientBId})`,
    sql`DELETE FROM doctors WHERE last_name = ${TAG}`,
    sql`DELETE FROM departments WHERE name = ${TAG + "-dep"}`,
    sql`DELETE FROM auth_sessions WHERE id IN (${orgAdminSessionId}, ${superAdminSessionId}, ${branchAUserSessionId}, ${branchBUserSessionId})`,
    sql`DELETE FROM auth_users WHERE id IN (${orgAdminUserId}, ${superAdminUserId}, ${branchAUserId}, ${branchBUserId})`,
    sql`DELETE FROM auth_branches WHERE id IN (${branchAId}, ${branchBId})`,
  ];
  for (const q of cleanup) {
    try { await exec(q); } catch (e) { /* swallow per-row cleanup errors */ }
  }
  await pool.end();
}, 60000);

function get(path: string, token: string) {
  return request().get(path).set("Authorization", `Bearer ${token}`);
}
function post(path: string, token: string, body: any) {
  return request().post(path).set("Authorization", `Bearer ${token}`).send(body);
}
function patch(path: string, token: string, body: any) {
  return request().patch(path).set("Authorization", `Bearer ${token}`).send(body);
}

describe("branch isolation: inventory stock (inv_stock_balance via /inventory/stock)", () => {
  it("branch A user only sees branch A stock; branch B mirror; org_admin sees both", async () => {
    const ra = await get(`/api/inventory/stock`, aToken).expect(200);
    const rb = await get(`/api/inventory/stock`, bToken).expect(200);
    const rorg = await get(`/api/inventory/stock`, orgToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(stockAId);
    expect(ids(ra.body)).not.toContain(stockBId);
    expect(ids(rb.body)).toContain(stockBId);
    expect(ids(rb.body)).not.toContain(stockAId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([stockAId, stockBId]));
  });

  it("unauthenticated requests are rejected", async () => {
    const r = await request().get(`/api/inventory/stock`);
    expect(r.status).toBe(401);
  });
});

describe("branch isolation: OPD visits (/opd/visits)", () => {
  it("branch user only sees own branch visits; org_admin sees both", async () => {
    const ra = await get(`/api/opd/visits`, aToken).expect(200);
    const rb = await get(`/api/opd/visits`, bToken).expect(200);
    const rorg = await get(`/api/opd/visits`, orgToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(opdVisitAId);
    expect(ids(ra.body)).not.toContain(opdVisitBId);
    expect(ids(rb.body)).toContain(opdVisitBId);
    expect(ids(rb.body)).not.toContain(opdVisitAId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([opdVisitAId, opdVisitBId]));
  });

  it("branch A user cannot read a branch B visit by id", async () => {
    const r = await get(`/api/opd/visits/${opdVisitBId}`, aToken);
    expect(r.status).toBe(404);
  });

  it("branch A user PATCHing the status of a branch B visit is rejected (404)", async () => {
    const r = await patch(`/api/opd/visits/${opdVisitBId}/status`, aToken, { status: "cancelled" });
    expect(r.status).toBe(404);
  });
});

describe("branch isolation: billing engine (/billing/engine/bills, patient_bills)", () => {
  it("list endpoint filters patient_bills by branch; org_admin sees both", async () => {
    const ra = await get(`/api/billing/engine/bills?limit=200`, aToken).expect(200);
    const rb = await get(`/api/billing/engine/bills?limit=200`, bToken).expect(200);
    const rorg = await get(`/api/billing/engine/bills?limit=200`, orgToken).expect(200);
    const ids = (body: any) => (body?.bills ?? []).map((r: any) => Number(r.id));
    expect(ids(ra.body)).toContain(billAId);
    expect(ids(ra.body)).not.toContain(billBId);
    expect(ids(rb.body)).toContain(billBId);
    expect(ids(rb.body)).not.toContain(billAId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([billAId, billBId]));
  });

  it("branch A user fetching branch B bill by id is rejected (403)", async () => {
    const cross = await get(`/api/billing/engine/bills/${billBId}`, aToken);
    expect(cross.status).toBe(403);
    const own = await get(`/api/billing/engine/bills/${billAId}`, aToken);
    expect(own.status).toBe(200);
  });

  it("branch A user POSTing a bill with branchId=B is rejected (403)", async () => {
    const r = await post(`/api/billing/engine/bills`, aToken, {
      patientId: patientAId,
      billType: "opd",
      branchId: branchBId,
      items: [{ serviceName: "Cross-branch attempt", quantity: 1, unitRate: 10 }],
    });
    expect(r.status).toBe(403);
  });

  it("org_admin POSTing a bill with branchId=B succeeds and stays in branch B", async () => {
    const r = await post(`/api/billing/engine/bills`, orgToken, {
      patientId: patientBId,
      billType: "opd",
      branchId: branchBId,
      items: [{ serviceName: TAG + "-orgcrossbill", quantity: 1, unitRate: 5 }],
    });
    expect(r.status).toBe(201);
    expect(Number(r.body.branch_id)).toBe(branchBId);
    // Cleanup: remove the org-admin-created bill so afterAll doesn't leak it.
    await exec(sql`DELETE FROM patient_bills WHERE id = ${Number(r.body.id)}`);
  });
});

describe("branch isolation: pharmacy billing (/pharmacy/billing/bills)", () => {
  it("list endpoint filters by branch; org_admin sees both", async () => {
    const ra = await get(`/api/pharmacy/billing/bills?limit=200`, aToken).expect(200);
    const rb = await get(`/api/pharmacy/billing/bills?limit=200`, bToken).expect(200);
    const rorg = await get(`/api/pharmacy/billing/bills?limit=200`, orgToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(pharmBillAId);
    expect(ids(ra.body)).not.toContain(pharmBillBId);
    expect(ids(rb.body)).toContain(pharmBillBId);
    expect(ids(rb.body)).not.toContain(pharmBillAId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([pharmBillAId, pharmBillBId]));
  });

  it("branch A user cannot fetch a branch B bill by id (404)", async () => {
    const r = await get(`/api/pharmacy/billing/bills/${pharmBillBId}`, aToken);
    expect(r.status).toBe(404);
    const ok = await get(`/api/pharmacy/billing/bills/${pharmBillAId}`, aToken);
    expect(ok.status).toBe(200);
  });

  it("branch A user PATCH on branch B bill is rejected (404 due to branch filter)", async () => {
    const r = await patch(`/api/pharmacy/billing/bills/${pharmBillBId}/payment`, aToken, {
      payment_status: "paid",
      payment_mode: "cash",
    });
    expect(r.status).toBe(404);
  });
});

describe("branch isolation: pharmacy returns (/pharmacy/returns)", () => {
  it("list filters by branch; org_admin sees both", async () => {
    const ra = await get(`/api/pharmacy/returns`, aToken).expect(200);
    const rb = await get(`/api/pharmacy/returns`, bToken).expect(200);
    const rorg = await get(`/api/pharmacy/returns`, orgToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(returnAId);
    expect(ids(ra.body)).not.toContain(returnBId);
    expect(ids(rb.body)).toContain(returnBId);
    expect(ids(rb.body)).not.toContain(returnAId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([returnAId, returnBId]));
  });

  it("branch A user cannot fetch a branch B return by id", async () => {
    const r = await get(`/api/pharmacy/returns/${returnBId}`, aToken);
    expect(r.status).toBe(404);
  });

  it("branch A user PATCHing the status of a branch B return is rejected (404)", async () => {
    const r = await patch(`/api/pharmacy/returns/${returnBId}/status`, aToken, {
      status: "completed",
      approved_by: TAG + "-cross",
    });
    expect(r.status).toBe(404);
  });

  it("branch A user POST tags the new return with their own branch (never branch B)", async () => {
    const r = await post(`/api/pharmacy/returns`, aToken, {
      return_type: "patient_return",
      branch_id: branchBId, // attempt to spoof
      items: [{ drug_name: TAG + "-w", qty_returned: 1, mrp: 1, refund_line_total: 1 }],
      total_refund_amount: 1,
      approved_by: TAG + "-a",
    });
    expect(r.status).toBe(201);
    expect(Number(r.body.branch_id)).toBe(branchAId);
    await exec(sql`DELETE FROM pharmacy_returns WHERE id = ${Number(r.body.id)}`);
  });
});

describe("branch isolation: pharmacy dispensing (/pharmacy/dispensing/orders)", () => {
  it("list filters by branch; org_admin sees both", async () => {
    const ra = await get(`/api/pharmacy/dispensing/orders`, aToken).expect(200);
    const rb = await get(`/api/pharmacy/dispensing/orders`, bToken).expect(200);
    const rorg = await get(`/api/pharmacy/dispensing/orders`, orgToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(dispenseAId);
    expect(ids(ra.body)).not.toContain(dispenseBId);
    expect(ids(rb.body)).toContain(dispenseBId);
    expect(ids(rb.body)).not.toContain(dispenseAId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([dispenseAId, dispenseBId]));
  });

  it("branch A user cannot fetch a branch B dispense order by id", async () => {
    const r = await get(`/api/pharmacy/dispensing/orders/${dispenseBId}`, aToken);
    expect(r.status).toBe(404);
  });
});

describe("branch isolation: lab reports (filtered via patients.registration_branch_id)", () => {
  it("list filters by patient registration branch; org_admin sees both", async () => {
    const ra = await get(`/api/lab-reports`, aToken).expect(200);
    const rb = await get(`/api/lab-reports`, bToken).expect(200);
    const rorg = await get(`/api/lab-reports`, orgToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(labReportAId);
    expect(ids(ra.body)).not.toContain(labReportBId);
    expect(ids(rb.body)).toContain(labReportBId);
    expect(ids(rb.body)).not.toContain(labReportAId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([labReportAId, labReportBId]));
  });

  it("branch A user cannot fetch a branch B lab report by id (403)", async () => {
    const r = await get(`/api/lab-reports/${labReportBId}`, aToken);
    expect(r.status).toBe(403);
  });

  it("branch A user POSTing a lab report for a branch B patient is rejected (403)", async () => {
    const r = await post(`/api/lab-reports`, aToken, {
      patientId: patientBId,
      doctorId,
      testName: TAG + "-cross",
      testCategory: "hematology",
    });
    expect(r.status).toBe(403);
  });
});

describe("branch isolation: financial reports (/financial-reports/daily-collection)", () => {
  it("daily collection totals are scoped to the user's branch; org_admin sees both", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const url = `/api/financial-reports/daily-collection?from=${today}&to=${today}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const totalA = Number(ra.body?.summary?.total_collected ?? 0);
    const totalB = Number(rb.body?.summary?.total_collected ?? 0);
    const totalOrg = Number(rorg.body?.summary?.total_collected ?? 0);
    expect(totalA).toBeGreaterThanOrEqual(100);
    expect(totalB).toBeGreaterThanOrEqual(200);
    // org admin's total includes both branches' contributions
    expect(totalOrg).toBeGreaterThanOrEqual(totalA + totalB);
  });

  it("branch A user cannot widen scope by passing branchId=B explicitly (returns no data)", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const url = `/api/financial-reports/daily-collection?from=${today}&to=${today}&branchId=${branchBId}`;
    const r = await get(url, aToken).expect(200);
    expect(Number(r.body?.summary?.total_collected ?? 0)).toBe(0);
  });
});

describe("branch isolation: pharmacy reports (/pharmacy/reports/daily-dispensing)", () => {
  it("daily dispensing rows filter by branch; org_admin sees both", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const url = `/api/pharmacy/reports/daily-dispensing?from=${today}&to=${today}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const numbers = (body: any) =>
      (body?.rows ?? []).map((r: any) => String(r.dispense_number));
    const aNums = numbers(ra.body);
    const bNums = numbers(rb.body);
    const orgNums = numbers(rorg.body);

    // Branch A user sees branch A's dispense order, never branch B's.
    expect(aNums).toContain(`${TAG}-dispA`);
    expect(aNums).not.toContain(`${TAG}-dispB`);
    // Branch B user sees branch B's dispense order, never branch A's.
    expect(bNums).toContain(`${TAG}-dispB`);
    expect(bNums).not.toContain(`${TAG}-dispA`);
    // Org admin sees both.
    expect(orgNums).toEqual(expect.arrayContaining([`${TAG}-dispA`, `${TAG}-dispB`]));

    // Summary totals reflect the same scoping (branch A summary counts only its row).
    const aQty = Number(ra.body?.summary?.total_qty ?? 0);
    const bQty = Number(rb.body?.summary?.total_qty ?? 0);
    expect(aQty).toBeGreaterThanOrEqual(3);
    expect(bQty).toBeGreaterThanOrEqual(5);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/operational/preauth-pending)", () => {
  it("preauth-pending list filters by branch; org_admin sees both", async () => {
    const url = `/api/tpa-reports/operational/preauth-pending?limit=500`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const ids = (body: any) => (body?.data ?? []).map((r: any) => Number(r.id));
    expect(ids(ra.body)).toContain(preauthAId);
    expect(ids(ra.body)).not.toContain(preauthBId);
    expect(ids(rb.body)).toContain(preauthBId);
    expect(ids(rb.body)).not.toContain(preauthAId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([preauthAId, preauthBId]));
  });

  it("branch A user cannot widen scope by passing branch=B explicitly (returns no row from branch B)", async () => {
    const url = `/api/tpa-reports/operational/preauth-pending?limit=500&branch=${branchBId}`;
    const r = await get(url, aToken).expect(200);
    const ids = (r.body?.data ?? []).map((row: any) => Number(row.id));
    expect(ids).not.toContain(preauthBId);
    expect(ids).not.toContain(preauthAId);
  });
});

describe("branch isolation: OPD queue (/opd/queue)", () => {
  it("list filters by branch; org_admin sees both", async () => {
    const ra = await get(`/api/opd/queue`, aToken).expect(200);
    const rb = await get(`/api/opd/queue`, bToken).expect(200);
    const rorg = await get(`/api/opd/queue`, orgToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(opdQueueAId);
    expect(ids(ra.body)).not.toContain(opdQueueBId);
    expect(ids(rb.body)).toContain(opdQueueBId);
    expect(ids(rb.body)).not.toContain(opdQueueAId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([opdQueueAId, opdQueueBId]));
  });

  it("queue stats are scoped to the user's branch; org_admin spans both", async () => {
    const ra = await get(`/api/opd/queue/stats`, aToken).expect(200);
    const rb = await get(`/api/opd/queue/stats`, bToken).expect(200);
    const rorg = await get(`/api/opd/queue/stats`, orgToken).expect(200);
    const aTotal = Number(ra.body?.totalToday ?? 0);
    const bTotal = Number(rb.body?.totalToday ?? 0);
    const orgTotal = Number(rorg.body?.totalToday ?? 0);
    expect(aTotal).toBeGreaterThanOrEqual(1);
    expect(bTotal).toBeGreaterThanOrEqual(1);
    expect(orgTotal).toBeGreaterThanOrEqual(aTotal + bTotal);
  });

  it("branch A user PATCHing a branch B queue entry is rejected (403)", async () => {
    const r = await patch(`/api/opd/queue/${opdQueueBId}`, aToken, { status: "cancelled" });
    expect(r.status).toBe(403);
  });

  it("branch A user DELETEing a branch B queue entry is rejected (403)", async () => {
    const r = await request().delete(`/api/opd/queue/${opdQueueBId}`).set("Authorization", `Bearer ${aToken}`);
    expect(r.status).toBe(403);
  });

  it("branch A user POST always tags the new queue entry with their own branch (never branch B)", async () => {
    const r = await post(`/api/opd/queue`, aToken, {
      patientId: patientAId,
      doctorId,
      priority: "normal",
      chiefComplaint: TAG + "-spoof",
      branch_id: branchBId, // attempt to spoof
    });
    expect(r.status).toBe(201);
    expect(Number(r.body.branchId ?? r.body.branch_id)).toBe(branchAId);
    await exec(sql`DELETE FROM opd_queue WHERE id = ${Number(r.body.id)}`);
  });

  it("org_admin POST with branch_id=B creates the entry in branch B", async () => {
    const r = await post(`/api/opd/queue`, orgToken, {
      patientId: patientBId,
      doctorId,
      priority: "normal",
      chiefComplaint: TAG + "-orgB",
      branch_id: branchBId,
    });
    expect(r.status).toBe(201);
    expect(Number(r.body.branchId ?? r.body.branch_id)).toBe(branchBId);
    await exec(sql`DELETE FROM opd_queue WHERE id = ${Number(r.body.id)}`);
  });
});

describe("branch isolation: CDSS (/opd/cdss/*)", () => {
  it("risk-scores for own visit returns rows; cross-branch visit is rejected (403); org_admin sees both", async () => {
    const ra = await get(`/api/opd/cdss/risk-scores/${opdVisitAId}`, aToken).expect(200);
    const aIds = ra.body.map((r: any) => Number(r.id));
    expect(aIds).toContain(riskScoreAId);

    const cross = await get(`/api/opd/cdss/risk-scores/${opdVisitBId}`, aToken);
    expect(cross.status).toBe(403);

    const rorgA = await get(`/api/opd/cdss/risk-scores/${opdVisitAId}`, orgToken).expect(200);
    const rorgB = await get(`/api/opd/cdss/risk-scores/${opdVisitBId}`, orgToken).expect(200);
    expect(rorgA.body.map((r: any) => Number(r.id))).toContain(riskScoreAId);
    expect(rorgB.body.map((r: any) => Number(r.id))).toContain(riskScoreBId);
  });

  it("analyse-vitals for a cross-branch visit is rejected (403)", async () => {
    const r = await post(`/api/opd/cdss/analyse-vitals`, aToken, {
      visit_id: opdVisitBId,
      patient_id: patientBId,
      vitals: { respiratory_rate: 18, spo2: 98, temperature: 37, bp_systolic: 120, pulse_rate: 80 },
    });
    expect(r.status).toBe(403);
  });

  it("analyse-vitals on own visit succeeds and writes a risk_score scoped to the visit", async () => {
    const r = await post(`/api/opd/cdss/analyse-vitals`, aToken, {
      visit_id: opdVisitAId,
      patient_id: patientAId,
      vitals: { respiratory_rate: 30, spo2: 90, temperature: 39.5, bp_systolic: 85, pulse_rate: 135 },
    });
    expect(r.status).toBe(200);
    expect(r.body).toHaveProperty("news");
    // Cross-branch user (B) must not see the freshly-written rows for visit A.
    const cross = await get(`/api/opd/cdss/risk-scores/${opdVisitAId}`, bToken);
    expect(cross.status).toBe(403);
    // Cleanup any rows we just inserted for visit A so other tests stay deterministic.
    await exec(sql`DELETE FROM risk_scores WHERE visit_id = ${opdVisitAId} AND id <> ${riskScoreAId}`);
  });

  it("protocol-adherence for a cross-branch visit is rejected (403)", async () => {
    const r = await post(`/api/opd/cdss/protocol-adherence`, aToken, {
      visit_id: opdVisitBId,
      patient_id: patientBId,
      protocol_id: clinicalProtocolId,
      steps_total: 3,
      steps_completed: 1,
      steps_missing: 2,
      missing_step_ids: [],
      override_reasons: [],
      ai_diagnosis_suggestions: {},
      ai_suggestions_accepted: {},
    });
    expect(r.status).toBe(403);
  });

  it("protocol-adherence on own visit succeeds for branch user", async () => {
    const r = await post(`/api/opd/cdss/protocol-adherence`, aToken, {
      visit_id: opdVisitAId,
      patient_id: patientAId,
      protocol_id: clinicalProtocolId,
      steps_total: 4,
      steps_completed: 4,
      steps_missing: 0,
      missing_step_ids: [],
      override_reasons: [],
      ai_diagnosis_suggestions: {},
      ai_suggestions_accepted: {},
    });
    expect(r.status).toBe(200);
    const newId = Number(r.body?.id);
    if (newId) await exec(sql`DELETE FROM protocol_adherence_log WHERE id = ${newId}`);
  });

  it("clinical protocols catalogue is shared (all roles see active protocols)", async () => {
    const ra = await get(`/api/opd/cdss/protocols`, aToken).expect(200);
    const rb = await get(`/api/opd/cdss/protocols`, bToken).expect(200);
    const rorg = await get(`/api/opd/cdss/protocols`, orgToken).expect(200);
    const has = (rows: any[]) => rows.some(r => Number(r.id) === clinicalProtocolId);
    // The protocol catalogue is org-wide (not branch-specific) and must be
    // visible to branch-scoped users from either branch as well as org admin.
    expect(has(ra.body)).toBe(true);
    expect(has(rb.body)).toBe(true);
    expect(has(rorg.body)).toBe(true);
  });
});

describe("branch isolation: CDSS analyse-diagnosis (/opd/cdss/analyse-diagnosis)", () => {
  it("cross-branch visit is rejected (403)", async () => {
    const r = await post(`/api/opd/cdss/analyse-diagnosis`, aToken, {
      visit_id: opdVisitBId,
      patient_id: patientBId,
      diagnosis: "fever",
      patient_context: {},
      clinical_context: {},
    });
    expect(r.status).toBe(403);
  });

  it("own-branch visit succeeds for branch user (route swallows AI failures)", async () => {
    const r = await post(`/api/opd/cdss/analyse-diagnosis`, aToken, {
      visit_id: opdVisitAId,
      patient_id: patientAId,
      diagnosis: "fever",
      patient_context: {},
      clinical_context: {},
    });
    expect(r.status).toBe(200);
    // Catalogue match is branch-agnostic; the seeded protocol with the "fever"
    // trigger keyword must be returned.
    const ids = (r.body?.matching_protocols ?? []).map((p: any) => Number(p.id));
    expect(ids).toContain(clinicalProtocolId);
  });

  it("org_admin can analyse a diagnosis on either branch's visit", async () => {
    const ra = await post(`/api/opd/cdss/analyse-diagnosis`, orgToken, {
      visit_id: opdVisitAId,
      patient_id: patientAId,
      diagnosis: "fever",
      patient_context: {},
      clinical_context: {},
    });
    expect(ra.status).toBe(200);
    const rb = await post(`/api/opd/cdss/analyse-diagnosis`, orgToken, {
      visit_id: opdVisitBId,
      patient_id: patientBId,
      diagnosis: "fever",
      patient_context: {},
      clinical_context: {},
    });
    expect(rb.status).toBe(200);
  });
});

describe("branch isolation: super_admin parity for OPD queue + CDSS", () => {
  it("super_admin sees both branches' OPD queue entries", async () => {
    const r = await get(`/api/opd/queue`, superToken).expect(200);
    const ids = (r.body || []).map((row: any) => Number(row.id));
    expect(ids).toEqual(expect.arrayContaining([opdQueueAId, opdQueueBId]));
  });

  it("super_admin can fetch risk scores for visits in either branch", async () => {
    const ra = await get(`/api/opd/cdss/risk-scores/${opdVisitAId}`, superToken).expect(200);
    const rb = await get(`/api/opd/cdss/risk-scores/${opdVisitBId}`, superToken).expect(200);
    expect(ra.body.map((r: any) => Number(r.id))).toContain(riskScoreAId);
    expect(rb.body.map((r: any) => Number(r.id))).toContain(riskScoreBId);
  });

  it("super_admin can analyse-vitals for either branch's visit (and rows are scoped per visit)", async () => {
    const ra = await post(`/api/opd/cdss/analyse-vitals`, superToken, {
      visit_id: opdVisitAId,
      patient_id: patientAId,
      vitals: { respiratory_rate: 18, spo2: 97, temperature: 37, bp_systolic: 120, pulse_rate: 80 },
    });
    expect(ra.status).toBe(200);
    const rb = await post(`/api/opd/cdss/analyse-vitals`, superToken, {
      visit_id: opdVisitBId,
      patient_id: patientBId,
      vitals: { respiratory_rate: 19, spo2: 96, temperature: 37, bp_systolic: 118, pulse_rate: 82 },
    });
    expect(rb.status).toBe(200);
    // Branch A user must still only see scores for visit A, not visit B,
    // even after super_admin wrote rows on both visits.
    const cross = await get(`/api/opd/cdss/risk-scores/${opdVisitBId}`, aToken);
    expect(cross.status).toBe(403);
    // Cleanup the super-admin-inserted rows so other tests stay deterministic.
    await exec(sql`DELETE FROM risk_scores WHERE visit_id IN (${opdVisitAId}, ${opdVisitBId}) AND id NOT IN (${riskScoreAId}, ${riskScoreBId})`);
  });

  it("super_admin can write protocol-adherence on either branch's visit", async () => {
    const ra = await post(`/api/opd/cdss/protocol-adherence`, superToken, {
      visit_id: opdVisitAId,
      patient_id: patientAId,
      protocol_id: clinicalProtocolId,
      steps_total: 4, steps_completed: 4, steps_missing: 0,
      missing_step_ids: [], override_reasons: [],
      ai_diagnosis_suggestions: {}, ai_suggestions_accepted: {},
    });
    expect(ra.status).toBe(200);
    const rb = await post(`/api/opd/cdss/protocol-adherence`, superToken, {
      visit_id: opdVisitBId,
      patient_id: patientBId,
      protocol_id: clinicalProtocolId,
      steps_total: 4, steps_completed: 3, steps_missing: 1,
      missing_step_ids: [], override_reasons: [],
      ai_diagnosis_suggestions: {}, ai_suggestions_accepted: {},
    });
    expect(rb.status).toBe(200);
    const idA = Number(ra.body?.id), idB = Number(rb.body?.id);
    if (idA) await exec(sql`DELETE FROM protocol_adherence_log WHERE id = ${idA}`);
    if (idB) await exec(sql`DELETE FROM protocol_adherence_log WHERE id = ${idB}`);
  });
});
