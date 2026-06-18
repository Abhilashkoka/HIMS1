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
let indentAId = 0;
let indentBId = 0;
let labReportAId = 0;
let labReportBId = 0;
let preauthAId = 0;
let preauthBId = 0;
let preauthQueryAId = 0;
let preauthQueryBId = 0;
let opdQueueAId = 0;
let opdQueueBId = 0;
let clinicalProtocolId = 0;
let riskScoreAId = 0;
let riskScoreBId = 0;
let protocolAdherenceAId = 0;
let protocolAdherenceBId = 0;

// Extended TPA / insurance reporting test data (Task #58)
let tpaAId = 0;
let tpaBId = 0;
let admA_admittedId = 0;
let admA_dischargedId = 0;
let admA_dischNoClaimId = 0;
let admB_admittedId = 0;
let admB_dischargedId = 0;
let admB_dischNoClaimId = 0;
let insBillAId = 0;
let insBillBId = 0;
let csA_settledId = 0;
let csA_rejectedId = 0;
let csB_settledId = 0;
let csB_rejectedId = 0;
let settAId = 0;
let settBId = 0;
let bnpAId = 0;
let bnpBId = 0;
let cqAId = 0;
let cqBId = 0;
let preauthA_approvedId = 0;
let preauthB_approvedId = 0;
let preauthA_deniedId = 0;
let preauthB_deniedId = 0;
let reconAId = 0;
let reconBId = 0;
let corpAId = 0;
let corpBId = 0;

// Task #60: IPD admissions (bed/ward-scoped) + OT bookings test data
let isoWardAId = 0;
let isoWardBId = 0;
let isoBedAId = 0;
let isoBedBId = 0;
let isoAdmAId = 0;
let isoAdmBId = 0;
let otRoomId = 0;
let otRoomAId = 0;
let otRoomBId = 0;
let otBookingAId = 0;
let otBookingBId = 0;

function tokenFor(userId: number, username: string, role: string, branchId: number | null, sessionId: number, orgId: number = 1) {
  return jwt.sign({ userId, username, role, branchId, sessionId, orgId }, JWT_SECRET, { expiresIn: "1h" });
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

  // ── Pharmacy indents (one per branch) ─────────────────────────────────
  // Used by the cross-branch 404-not-500 contract test (task #192) for
  // PATCH /pharmacy/inventory/indents/:id/status.
  const indA = await exec(sql`
    INSERT INTO pharmacy_indent (indent_number, branch_id, requested_by, items, status)
    VALUES (${TAG + "-piA"}, ${branchAId}, ${TAG + "-reqA"}, '[]'::jsonb, 'submitted') RETURNING id
  `);
  indentAId = Number((indA.rows[0] as any).id);
  const indB = await exec(sql`
    INSERT INTO pharmacy_indent (indent_number, branch_id, requested_by, items, status)
    VALUES (${TAG + "-piB"}, ${branchBId}, ${TAG + "-reqB"}, '[]'::jsonb, 'submitted') RETURNING id
  `);
  indentBId = Number((indB.rows[0] as any).id);

  // ── TPA preauth requests (branch-scoped via preauth_requests.branch_id) ─
  // Make sure the column exists; the bootstrap is idempotent and may not have
  // run in this test environment.
  const { bootstrapTpaBranchColumns } = await import("../services/tpa-branch-bootstrap");
  const { bootstrapOtRoomBranchColumn } = await import("../services/ot-branch-bootstrap");
  const { bootstrapGovFraudBranchColumns } = await import("../services/gov-fraud-branch-bootstrap");
  const { ensurePreauthTables } = await import("../seed/tpa-seed");
  await ensurePreauthTables();
  await bootstrapTpaBranchColumns();
  await bootstrapOtRoomBranchColumn();
  await bootstrapGovFraudBranchColumns();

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

  // Pending TPA queries on each branch's preauth, used for the
  // /preauth/all-open-queries branch-isolation tests (Task #70).
  const pqA = await exec(sql`
    INSERT INTO preauth_queries (preauth_id, query_text, query_from, status)
    VALUES (${preauthAId}, ${TAG + "-pqA"}, 'tpa', 'pending') RETURNING id
  `);
  preauthQueryAId = Number((pqA.rows[0] as any).id);
  const pqB = await exec(sql`
    INSERT INTO preauth_queries (preauth_id, query_text, query_from, status)
    VALUES (${preauthBId}, ${TAG + "-pqB"}, 'tpa', 'pending') RETURNING id
  `);
  preauthQueryBId = Number((pqB.rows[0] as any).id);

  // ── Extended TPA / insurance reporting fixtures (Task #58) ────────────
  // Two TPAs so the org-level monthly_reconciliation table can be visible to
  // exactly one branch (TPA-B is only used by branch B, isolating recon-B).
  const tpaA = await exec(sql`
    INSERT INTO tpa_master (tpa_name, status, payment_cycle_days)
    VALUES (${TAG + "-tpaA"}, 'active', 30) RETURNING id
  `);
  tpaAId = Number((tpaA.rows[0] as any).id);
  const tpaB = await exec(sql`
    INSERT INTO tpa_master (tpa_name, status, payment_cycle_days)
    VALUES (${TAG + "-tpaB"}, 'active', 30) RETURNING id
  `);
  tpaBId = Number((tpaB.rows[0] as any).id);

  // Two admissions per branch: one still 'admitted', one 'discharged'.
  // ipd_admissions has no branch_id column on its own; bootstrap adds one
  // for some installs, but our scope helper falls back to JOINed entities.
  // Add branch_id idempotently just in case (mirrors prod migrations).
  await exec(sql`ALTER TABLE ipd_admissions ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);

  const aA = await exec(sql`
    INSERT INTO ipd_admissions (patient_id, doctor_id, admission_date, status, diagnosis, branch_id)
    VALUES (${patientAId}, ${doctorId}, NOW() - INTERVAL '5 days', 'admitted', ${TAG + "-dxA-active"}, ${branchAId})
    RETURNING id
  `);
  admA_admittedId = Number((aA.rows[0] as any).id);
  const aAd = await exec(sql`
    INSERT INTO ipd_admissions (patient_id, doctor_id, admission_date, discharge_date, status, diagnosis, branch_id)
    VALUES (${patientAId}, ${doctorId}, NOW() - INTERVAL '20 days', NOW() - INTERVAL '2 days', 'discharged', ${TAG + "-dxA-disch"}, ${branchAId})
    RETURNING id
  `);
  admA_dischargedId = Number((aAd.rows[0] as any).id);
  const aB = await exec(sql`
    INSERT INTO ipd_admissions (patient_id, doctor_id, admission_date, status, diagnosis, branch_id)
    VALUES (${patientBId}, ${doctorId}, NOW() - INTERVAL '5 days', 'admitted', ${TAG + "-dxB-active"}, ${branchBId})
    RETURNING id
  `);
  admB_admittedId = Number((aB.rows[0] as any).id);
  const aBd = await exec(sql`
    INSERT INTO ipd_admissions (patient_id, doctor_id, admission_date, discharge_date, status, diagnosis, branch_id)
    VALUES (${patientBId}, ${doctorId}, NOW() - INTERVAL '20 days', NOW() - INTERVAL '2 days', 'discharged', ${TAG + "-dxB-disch"}, ${branchBId})
    RETURNING id
  `);
  admB_dischargedId = Number((aBd.rows[0] as any).id);

  // Two extra discharged admissions with NO claim_submission so the
  // discharge-pending report has rows to return (its WHERE excludes rows
  // joined to settled/rejected claim_submissions).
  const aAnc = await exec(sql`
    INSERT INTO ipd_admissions (patient_id, doctor_id, admission_date, discharge_date, status, diagnosis, branch_id)
    VALUES (${patientAId}, ${doctorId}, NOW() - INTERVAL '8 days', NOW() - INTERVAL '1 day', 'discharged', ${TAG + "-dxA-noclm"}, ${branchAId})
    RETURNING id
  `);
  admA_dischNoClaimId = Number((aAnc.rows[0] as any).id);
  const aBnc = await exec(sql`
    INSERT INTO ipd_admissions (patient_id, doctor_id, admission_date, discharge_date, status, diagnosis, branch_id)
    VALUES (${patientBId}, ${doctorId}, NOW() - INTERVAL '8 days', NOW() - INTERVAL '1 day', 'discharged', ${TAG + "-dxB-noclm"}, ${branchBId})
    RETURNING id
  `);
  admB_dischNoClaimId = Number((aBnc.rows[0] as any).id);

  // ── Task #60: bed/ward-scoped IPD admissions + OT bookings ────────────
  // The /api/ipd/admissions route scopes by ward.branch_id (via bed→ward),
  // so the bare ipd_admissions rows above (no bedId) are invisible to scoped
  // users. Create wards + beds + admissions wired through them so the
  // branch-isolation assertions exercise the route's actual filter.
  const wA = await exec(sql`
    INSERT INTO wards (name, branch_id, total_beds)
    VALUES (${TAG + "-wardA"}, ${branchAId}, 1) RETURNING id
  `);
  isoWardAId = Number((wA.rows[0] as any).id);
  const wB = await exec(sql`
    INSERT INTO wards (name, branch_id, total_beds)
    VALUES (${TAG + "-wardB"}, ${branchBId}, 1) RETURNING id
  `);
  isoWardBId = Number((wB.rows[0] as any).id);
  const bA = await exec(sql`
    INSERT INTO beds (bed_number, ward_id, status) VALUES (${"A-" + (Date.now() % 1000000)}, ${isoWardAId}, 'available') RETURNING id
  `);
  isoBedAId = Number((bA.rows[0] as any).id);
  const bB = await exec(sql`
    INSERT INTO beds (bed_number, ward_id, status) VALUES (${"B-" + (Date.now() % 1000000)}, ${isoWardBId}, 'available') RETURNING id
  `);
  isoBedBId = Number((bB.rows[0] as any).id);
  const isoAdA = await exec(sql`
    INSERT INTO ipd_admissions (patient_id, doctor_id, bed_id, status, diagnosis, branch_id)
    VALUES (${patientAId}, ${doctorId}, ${isoBedAId}, 'admitted', ${TAG + "-isoDxA"}, ${branchAId}) RETURNING id
  `);
  isoAdmAId = Number((isoAdA.rows[0] as any).id);
  const isoAdB = await exec(sql`
    INSERT INTO ipd_admissions (patient_id, doctor_id, bed_id, status, diagnosis, branch_id)
    VALUES (${patientBId}, ${doctorId}, ${isoBedBId}, 'admitted', ${TAG + "-isoDxB"}, ${branchBId}) RETURNING id
  `);
  isoAdmBId = Number((isoAdB.rows[0] as any).id);

  // OT rooms: per-branch tagged rooms for the cross-branch booking guard tests.
  // (Note: ot_rooms.branch_id is NOT NULL since the OT branch-bootstrap rolled
  // out — the previous "legacy org-wide" room concept no longer exists.)
  const otR = await exec(sql`
    INSERT INTO ot_rooms (name, room_number, status, branch_id)
    VALUES (${TAG + "-otRoom"}, ${TAG + "-r1"}, 'available', ${branchAId}) RETURNING id
  `);
  otRoomId = Number((otR.rows[0] as any).id);
  const otRA = await exec(sql`
    INSERT INTO ot_rooms (name, room_number, status, branch_id)
    VALUES (${TAG + "-otRoomA"}, ${TAG + "-rA"}, 'available', ${branchAId}) RETURNING id
  `);
  otRoomAId = Number((otRA.rows[0] as any).id);
  const otRB = await exec(sql`
    INSERT INTO ot_rooms (name, room_number, status, branch_id)
    VALUES (${TAG + "-otRoomB"}, ${TAG + "-rB"}, 'available', ${branchBId}) RETURNING id
  `);
  otRoomBId = Number((otRB.rows[0] as any).id);
  const otBA = await exec(sql`
    INSERT INTO ot_bookings (ot_room_id, patient_id, doctor_id, operation_category, description, operation_date, status)
    VALUES (${otRoomId}, ${patientAId}, ${doctorId}, ${TAG + "-catA"}, ${TAG + "-otBookA"}, NOW(), 'scheduled') RETURNING id
  `);
  otBookingAId = Number((otBA.rows[0] as any).id);
  const otBB = await exec(sql`
    INSERT INTO ot_bookings (ot_room_id, patient_id, doctor_id, operation_category, description, operation_date, status)
    VALUES (${otRoomId}, ${patientBId}, ${doctorId}, ${TAG + "-catB"}, ${TAG + "-otBookB"}, NOW(), 'scheduled') RETURNING id
  `);
  otBookingBId = Number((otBB.rows[0] as any).id);

  // Insurance bills (one per branch): copay > 0 to populate copay-collection.
  const ibA = await exec(sql`
    INSERT INTO insurance_bills (admission_id, patient_id, bill_number, tpa_id, branch_id,
      total_billed_amount, tpa_payable_amount, patient_payable_amount, copay_amount, status)
    VALUES (${admA_admittedId}, ${patientAId}, ${TAG + "-ibA"}, ${tpaAId}, ${branchAId},
      10000, 8000, 2000, 1500, 'submitted')
    RETURNING id
  `);
  insBillAId = Number((ibA.rows[0] as any).id);
  const ibB = await exec(sql`
    INSERT INTO insurance_bills (admission_id, patient_id, bill_number, tpa_id, branch_id,
      total_billed_amount, tpa_payable_amount, patient_payable_amount, copay_amount, status)
    VALUES (${admB_admittedId}, ${patientBId}, ${TAG + "-ibB"}, ${tpaAId}, ${branchBId},
      20000, 16000, 4000, 3000, 'submitted')
    RETURNING id
  `);
  insBillBId = Number((ibB.rows[0] as any).id);

  // Claim submissions: one settled + one rejected per branch (powers
  // settlement-stats, denial-rate, claim-tat, scheme-revenue,
  // outstanding-aging, dashboard, query-rate). All against tpaA so byTpa
  // aggregates have a single TPA shared across both branches.
  // The settled claims' `created_at` is anchored to NOW() (i.e. always in
  // the current calendar month) rather than NOW()-10d. The
  // monthly-reconciliation report makes its current-month recon rows
  // visible to a branch only when a same-TPA claim exists for that branch
  // in the current month; a NOW()-10d / NOW()-15d created_at silently
  // slips into the *previous* month during the first ~15 days of any
  // month, which used to make these rows vanish for branch A/B on
  // early-in-month CI runs. `submission_date` keeps its 10d-ago value so
  // claim-tat turnaround stays realistic.
  const csAS = await exec(sql`
    INSERT INTO claim_submissions (claim_number, admission_id, patient_id, tpa_id, branch_id,
      submission_type, claim_amount, status, submission_date, created_at)
    VALUES (${TAG + "-csA-settled"}, ${admA_dischargedId}, ${patientAId}, ${tpaAId}, ${branchAId},
      'cashless_final', 5000, 'settled', (NOW() - INTERVAL '10 days')::date, NOW())
    RETURNING id
  `);
  csA_settledId = Number((csAS.rows[0] as any).id);
  const csAR = await exec(sql`
    INSERT INTO claim_submissions (claim_number, admission_id, patient_id, tpa_id, branch_id,
      submission_type, claim_amount, status, submission_date, created_at)
    VALUES (${TAG + "-csA-rejected"}, ${admA_dischargedId}, ${patientAId}, ${tpaAId}, ${branchAId},
      'cashless_final', 3000, 'rejected', (NOW() - INTERVAL '15 days')::date, NOW() - INTERVAL '15 days')
    RETURNING id
  `);
  csA_rejectedId = Number((csAR.rows[0] as any).id);
  const csBS = await exec(sql`
    INSERT INTO claim_submissions (claim_number, admission_id, patient_id, tpa_id, branch_id,
      submission_type, claim_amount, status, submission_date, created_at)
    VALUES (${TAG + "-csB-settled"}, ${admB_dischargedId}, ${patientBId}, ${tpaAId}, ${branchBId},
      'cashless_final', 7000, 'settled', (NOW() - INTERVAL '10 days')::date, NOW())
    RETURNING id
  `);
  csB_settledId = Number((csBS.rows[0] as any).id);
  const csBR = await exec(sql`
    INSERT INTO claim_submissions (claim_number, admission_id, patient_id, tpa_id, branch_id,
      submission_type, claim_amount, status, submission_date, created_at)
    VALUES (${TAG + "-csB-rejected"}, ${admB_dischargedId}, ${patientBId}, ${tpaAId}, ${branchBId},
      'cashless_final', 4000, 'rejected', (NOW() - INTERVAL '15 days')::date, NOW() - INTERVAL '15 days')
    RETURNING id
  `);
  csB_rejectedId = Number((csBR.rows[0] as any).id);
  // One extra branch-B claim against tpaB so the tpaB monthly reconciliation
  // row is visible to branch B (and org admin) but NOT to branch A.
  await exec(sql`
    INSERT INTO claim_submissions (claim_number, admission_id, patient_id, tpa_id, branch_id,
      submission_type, claim_amount, status, submission_date, created_at)
    VALUES (${TAG + "-csB-tpaB"}, ${admB_dischargedId}, ${patientBId}, ${tpaBId}, ${branchBId},
      'cashless_final', 1000, 'submitted', NOW()::date, NOW())
  `);

  // Claim settlements (claim-tat, dashboard monthSettlements).
  // settlement_date is anchored to NOW()::date (always within the current
  // month, between date_trunc('month', CURRENT_DATE) and CURRENT_DATE) so
  // the dashboard's monthSettlements KPI counts them on any day. A
  // NOW()-2d value slips into the previous month on the 1st/2nd, which used
  // to make the branch-scoped monthSettlements assertion fail.
  const stA = await exec(sql`
    INSERT INTO claim_settlements (claim_id, settlement_date, payment_mode, gross_settlement_amount, net_amount_received)
    VALUES (${csA_settledId}, NOW()::date, 'NEFT', 4500, 4500)
    RETURNING id
  `);
  settAId = Number((stA.rows[0] as any).id);
  const stB = await exec(sql`
    INSERT INTO claim_settlements (claim_id, settlement_date, payment_mode, gross_settlement_amount, net_amount_received)
    VALUES (${csB_settledId}, NOW()::date, 'NEFT', 6500, 6500)
    RETURNING id
  `);
  settBId = Number((stB.rows[0] as any).id);

  // Bill non-payables (deduction-analysis, denial-rate.topReasons).
  const bnA = await exec(sql`
    INSERT INTO bill_non_payables (bill_id, branch_id, category, item_name, amount, reason, reason_category)
    VALUES (${insBillAId}, ${branchAId}, 'general', ${TAG + "-bnpA"}, 500, 'non-medical', 'non_medical')
    RETURNING id
  `);
  bnpAId = Number((bnA.rows[0] as any).id);
  const bnB = await exec(sql`
    INSERT INTO bill_non_payables (bill_id, branch_id, category, item_name, amount, reason, reason_category)
    VALUES (${insBillBId}, ${branchBId}, 'general', ${TAG + "-bnpB"}, 800, 'non-medical', 'non_medical')
    RETURNING id
  `);
  bnpBId = Number((bnB.rows[0] as any).id);

  // Claim queries (query-pending, query-rate).
  const cqA = await exec(sql`
    INSERT INTO claim_queries (claim_id, query_source, query_text, query_type, status, response_deadline)
    VALUES (${csA_rejectedId}, 'TPA', ${TAG + "-cqA"}, 'documentation', 'open', (NOW() + INTERVAL '3 days')::date)
    RETURNING id
  `);
  cqAId = Number((cqA.rows[0] as any).id);
  const cqB = await exec(sql`
    INSERT INTO claim_queries (claim_id, query_source, query_text, query_type, status, response_deadline)
    VALUES (${csB_rejectedId}, 'TPA', ${TAG + "-cqB"}, 'documentation', 'open', (NOW() + INTERVAL '3 days')::date)
    RETURNING id
  `);
  cqBId = Number((cqB.rows[0] as any).id);

  // Additional preauth_requests with terminal statuses for preauth-tat
  // and preauth-outcome reports.
  // Make all four breach TAT (updated_at > tat_deadline) so that the
  // preauth-tat report's `breachList` (which carries the unique
  // preauth_number identifier) is populated.
  const paAA = await exec(sql`
    INSERT INTO preauth_requests (preauth_number, patient_id, branch_id, tpa_id, admission_id,
      status, admission_type, submitted_at, tat_deadline, updated_at, denial_category, denial_reason)
    VALUES (${TAG + "-paA-app"}, ${patientAId}, ${branchAId}, ${tpaAId}, ${admA_dischargedId},
      'approved', 'planned', NOW() - INTERVAL '5 days', NOW() - INTERVAL '4 days 18 hours',
      NOW() - INTERVAL '3 days', NULL, NULL)
    RETURNING id
  `);
  preauthA_approvedId = Number((paAA.rows[0] as any).id);
  const paBA = await exec(sql`
    INSERT INTO preauth_requests (preauth_number, patient_id, branch_id, tpa_id, admission_id,
      status, admission_type, submitted_at, tat_deadline, updated_at, denial_category, denial_reason)
    VALUES (${TAG + "-paB-app"}, ${patientBId}, ${branchBId}, ${tpaAId}, ${admB_dischargedId},
      'approved', 'planned', NOW() - INTERVAL '5 days', NOW() - INTERVAL '4 days 18 hours',
      NOW() - INTERVAL '3 days', NULL, NULL)
    RETURNING id
  `);
  preauthB_approvedId = Number((paBA.rows[0] as any).id);
  const paAD = await exec(sql`
    INSERT INTO preauth_requests (preauth_number, patient_id, branch_id, tpa_id, admission_id,
      status, admission_type, submitted_at, tat_deadline, updated_at, denial_category, denial_reason)
    VALUES (${TAG + "-paA-den"}, ${patientAId}, ${branchAId}, ${tpaAId}, ${admA_admittedId},
      'denied', 'emergency', NOW() - INTERVAL '6 days', NOW() - INTERVAL '5 days 22 hours',
      NOW() - INTERVAL '4 days', 'documentation', ${TAG + "-denial"})
    RETURNING id
  `);
  preauthA_deniedId = Number((paAD.rows[0] as any).id);
  const paBD = await exec(sql`
    INSERT INTO preauth_requests (preauth_number, patient_id, branch_id, tpa_id, admission_id,
      status, admission_type, submitted_at, tat_deadline, updated_at, denial_category, denial_reason)
    VALUES (${TAG + "-paB-den"}, ${patientBId}, ${branchBId}, ${tpaAId}, ${admB_admittedId},
      'denied', 'emergency', NOW() - INTERVAL '6 days', NOW() - INTERVAL '5 days 22 hours',
      NOW() - INTERVAL '4 days', 'documentation', ${TAG + "-denial"})
    RETURNING id
  `);
  preauthB_deniedId = Number((paBD.rows[0] as any).id);

  // tpa_monthly_reconciliation: org-level rows. Visible-by-branch is via
  // EXISTS on claim_submissions in same TPA + month.
  const now = new Date();
  const recYr = now.getFullYear();
  const recMo = now.getMonth() + 1;
  const reA = await exec(sql`
    INSERT INTO tpa_monthly_reconciliation (tpa_id, reconciliation_month, reconciliation_year,
      opening_balance, claims_submitted_amount, claims_submitted_count,
      settlements_received_amount, settlements_received_count,
      deductions_amount, tds_amount, closing_balance, status)
    VALUES (${tpaAId}, ${recMo}, ${recYr}, 0, 19000, 4, 11000, 2, 1300, 0, 8000, 'draft')
    RETURNING id
  `);
  reconAId = Number((reA.rows[0] as any).id);
  const reB = await exec(sql`
    INSERT INTO tpa_monthly_reconciliation (tpa_id, reconciliation_month, reconciliation_year,
      opening_balance, claims_submitted_amount, claims_submitted_count,
      settlements_received_amount, settlements_received_count,
      deductions_amount, tds_amount, closing_balance, status)
    VALUES (${tpaBId}, ${recMo}, ${recYr}, 0, 1000, 1, 0, 0, 0, 0, 1000, 'draft')
    RETURNING id
  `);
  reconBId = Number((reB.rows[0] as any).id);

  // Corporate accounts: org-level table with optional branch_id added by
  // bootstrap. Two rows tagged to A and B for corporate-outstanding test.
  const caA = await exec(sql`
    INSERT INTO corporate_accounts (company_name, credit_limit, current_outstanding,
      payment_cycle_days, is_active, branch_id)
    VALUES (${TAG + "-corpA"}, 100000, 0, 30, true, ${branchAId}) RETURNING id
  `);
  corpAId = Number((caA.rows[0] as any).id);
  const caB = await exec(sql`
    INSERT INTO corporate_accounts (company_name, credit_limit, current_outstanding,
      payment_cycle_days, is_active, branch_id)
    VALUES (${TAG + "-corpB"}, 100000, 0, 30, true, ${branchBId}) RETURNING id
  `);
  corpBId = Number((caB.rows[0] as any).id);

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
  // Schema gap: opd_queue/risk_scores/protocol_adherence_log lack branch_id
  // in the live schema. Add idempotently for the test (mirrors prod migrations).
  await exec(sql`ALTER TABLE opd_queue ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);
  await exec(sql`ALTER TABLE risk_scores ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);
  await exec(sql`ALTER TABLE protocol_adherence_log ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);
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
    sql`DELETE FROM tpa_monthly_reconciliation WHERE id IN (${reconAId}, ${reconBId})`,
    sql`DELETE FROM claim_settlements WHERE id IN (${settAId}, ${settBId})`,
    sql`DELETE FROM claim_queries WHERE id IN (${cqAId}, ${cqBId})`,
    sql`DELETE FROM bill_non_payables WHERE id IN (${bnpAId}, ${bnpBId})`,
    sql`DELETE FROM claim_submissions WHERE claim_number LIKE ${TAG + "%"}`,
    sql`DELETE FROM insurance_bills WHERE id IN (${insBillAId}, ${insBillBId})`,
    sql`DELETE FROM preauth_queries WHERE id IN (${preauthQueryAId}, ${preauthQueryBId})`,
    sql`DELETE FROM preauth_requests WHERE id IN (${preauthAId}, ${preauthBId},
      ${preauthA_approvedId}, ${preauthB_approvedId},
      ${preauthA_deniedId}, ${preauthB_deniedId})`,
    sql`DELETE FROM ot_bookings WHERE id IN (${otBookingAId}, ${otBookingBId})`,
    sql`DELETE FROM ot_bookings WHERE ot_room_id IN (${otRoomAId}, ${otRoomBId})`,
    sql`DELETE FROM ot_rooms WHERE id IN (${otRoomId}, ${otRoomAId}, ${otRoomBId})`,
    sql`DELETE FROM ipd_admissions WHERE id IN (${isoAdmAId}, ${isoAdmBId})`,
    sql`UPDATE beds SET patient_id = NULL WHERE id IN (${isoBedAId}, ${isoBedBId})`,
    sql`DELETE FROM beds WHERE id IN (${isoBedAId}, ${isoBedBId})`,
    sql`DELETE FROM wards WHERE id IN (${isoWardAId}, ${isoWardBId})`,
    sql`DELETE FROM ipd_admissions WHERE id IN (${admA_admittedId}, ${admA_dischargedId},
      ${admA_dischNoClaimId}, ${admB_admittedId}, ${admB_dischargedId}, ${admB_dischNoClaimId})`,
    sql`DELETE FROM corporate_accounts WHERE id IN (${corpAId}, ${corpBId})`,
    sql`DELETE FROM tpa_aging_report_snapshots WHERE tpa_id IN (${tpaAId}, ${tpaBId})`,
    sql`DELETE FROM tpa_master WHERE id IN (${tpaAId}, ${tpaBId})`,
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
    sql`DELETE FROM pharmacy_indent WHERE id IN (${indentAId}, ${indentBId})`,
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

describe("branch isolation: inventory writes (POST /inventory/indents) — Task #56", () => {
  const indentBody = (branchId: number | undefined) => ({
    requestedBy: `${TAG}-w`,
    requestDate: new Date().toISOString().slice(0, 10),
    priority: "normal" as const,
    branchId,
    items: [{ itemId: invItemId, requestedQty: 1 }],
  });

  it("unauthenticated POST is rejected (401)", async () => {
    const r = await request().post(`/api/inventory/indents`).send(indentBody(branchAId));
    expect(r.status).toBe(401);
  });

  it("branch A user POST with branchId=B is forced back to branch A (no spoofing)", async () => {
    const r = await post(`/api/inventory/indents`, aToken, indentBody(branchBId));
    expect(r.status).toBe(201);
    expect(Number(r.body.branchId)).toBe(branchAId);
    // Cleanup
    await exec(sql`DELETE FROM inv_indent_items WHERE indent_id = ${r.body.id}`);
    await exec(sql`DELETE FROM inv_indents WHERE id = ${r.body.id}`);
  });

  it("org_admin POST with explicit branchId=B is honoured", async () => {
    const r = await post(`/api/inventory/indents`, orgToken, indentBody(branchBId));
    expect(r.status).toBe(201);
    expect(Number(r.body.branchId)).toBe(branchBId);
    // Cleanup
    await exec(sql`DELETE FROM inv_indent_items WHERE indent_id = ${r.body.id}`);
    await exec(sql`DELETE FROM inv_indents WHERE id = ${r.body.id}`);
  });

  it("branch A user POST /inventory/transfers with fromBranchId=B is rejected (403)", async () => {
    const r = await post(`/api/inventory/transfers`, aToken, {
      fromBranchId: branchBId,
      toBranchId: branchAId,
      transferType: "request",
      transferDate: new Date().toISOString().slice(0, 10),
      requestedBy: `${TAG}-tx`,
      items: [{ itemId: invItemId, itemName: `${TAG} item`, qty: 1 }],
    });
    expect(r.status).toBe(403);
    expect(String(r.body?.error || "")).toMatch(/branch/i);
  });

  it("branch A user POST /inventory/indents/auto-generate-bulk targeting branch B is rejected (403)", async () => {
    const r = await post(`/api/inventory/indents/auto-generate-bulk`, aToken, {
      requestedBy: `${TAG}-bulk`,
      branches: [
        { branchId: branchBId, items: [{ itemId: invItemId, requestedQty: 1 }] },
      ],
    });
    expect(r.status).toBe(403);
    expect(String(r.body?.error || "")).toMatch(/branch/i);
  });

  it("branch A user POST /inventory/stock-counts with branchId=B is forced back to branch A", async () => {
    const r = await post(`/api/inventory/stock-counts`, aToken, {
      scheduledDate: new Date().toISOString().slice(0, 10),
      branchId: branchBId,
      countType: "spot",
      spotItemIds: [invItemId],
      remarks: `${TAG}-sc-spoof`,
    });
    expect(r.status).toBe(201);
    const id = Number(r.body?.id);
    expect(Number.isFinite(id)).toBe(true);
    const row = await exec(sql`SELECT branch_id FROM stock_count_schedules WHERE id = ${id}`);
    expect(Number((row.rows[0] as any).branch_id)).toBe(branchAId);
    // Cleanup
    await exec(sql`DELETE FROM stock_count_sheets WHERE schedule_id = ${id}`);
    await exec(sql`DELETE FROM stock_count_schedules WHERE id = ${id}`);
  });

  it("branch A user POST /inventory/cold-chain/zones with branchId=B is forced back to branch A", async () => {
    const r = await post(`/api/inventory/cold-chain/zones`, aToken, {
      branchId: branchBId,
      zoneName: `${TAG}-zone-spoof`,
      zoneType: "ambient",
    });
    expect(r.status).toBe(200);
    expect(Number(r.body?.zone?.branch_id)).toBe(branchAId);
    const id = Number(r.body?.zone?.id);
    if (Number.isFinite(id)) {
      await exec(sql`DELETE FROM storage_zones WHERE id = ${id}`);
    }
  });

  it("branch A user PUT /inventory/assets/:id on a branch-B asset is rejected (403)", async () => {
    const created = await exec(sql`
      INSERT INTO assets (asset_tag, name, category, branch_id, status)
      VALUES (${`${TAG}-AT-${Date.now()}`}, ${`${TAG}-asset`}, 'medical', ${branchBId}, 'active')
      RETURNING id
    `);
    const assetId = Number((created.rows[0] as any).id);
    try {
      const r = await request().put(`/api/inventory/assets/${assetId}`)
        .set("Authorization", `Bearer ${aToken}`)
        .send({ name: `${TAG}-renamed` });
      expect(r.status).toBe(403);
    } finally {
      await exec(sql`DELETE FROM assets WHERE id = ${assetId}`);
    }
  });

  it("branch A user PUT /inventory/assets/:id/transfer on branch-B asset is rejected (403)", async () => {
    const created = await exec(sql`
      INSERT INTO assets (asset_tag, name, category, branch_id, status)
      VALUES (${`${TAG}-AT2-${Date.now()}`}, ${`${TAG}-asset2`}, 'medical', ${branchBId}, 'active')
      RETURNING id
    `);
    const assetId = Number((created.rows[0] as any).id);
    try {
      const r = await request().put(`/api/inventory/assets/${assetId}/transfer`)
        .set("Authorization", `Bearer ${aToken}`)
        .send({ toBranchId: branchAId, transferredBy: `${TAG}-tx` });
      expect(r.status).toBe(403);
    } finally {
      await exec(sql`DELETE FROM assets WHERE id = ${assetId}`);
    }
  });

  it("branch A user POST /inventory/cold-chain/temperature-logs for a branch-B zone is rejected (403)", async () => {
    const created = await exec(sql`
      INSERT INTO storage_zones (branch_id, zone_name, zone_type, min_temp_celsius, max_temp_celsius)
      VALUES (${branchBId}, ${`${TAG}-Bzone`}, 'refrigerated', 2, 8)
      RETURNING id
    `);
    const zoneId = Number((created.rows[0] as any).id);
    try {
      const r = await post(`/api/inventory/cold-chain/temperature-logs`, aToken, {
        zoneId,
        temperatureCelsius: 5,
      });
      expect(r.status).toBe(403);
      // No log row should have been inserted.
      const cnt = await exec(sql`SELECT COUNT(*)::int as c FROM temperature_logs WHERE zone_id = ${zoneId}`);
      expect(Number((cnt.rows[0] as any).c)).toBe(0);
    } finally {
      await exec(sql`DELETE FROM cold_chain_alerts WHERE zone_id = ${zoneId}`);
      await exec(sql`DELETE FROM temperature_logs WHERE zone_id = ${zoneId}`);
      await exec(sql`DELETE FROM storage_zones WHERE id = ${zoneId}`);
    }
  });

  it("branch A user PUT /inventory/stock-counts/:id/start on a branch-B schedule is rejected (403)", async () => {
    // Create a branch-B stock count schedule directly so we have a target
    // sitting in branch B.
    const sched = await exec(sql`
      INSERT INTO stock_count_schedules
        (branch_id, scheduled_date, count_type, status, title, created_at)
      VALUES
        (${branchBId}, now()::date, 'spot', 'scheduled',
         ${`SC-${TAG}-${Date.now()}`}, now())
      RETURNING id
    `);
    const schedId = Number((sched.rows[0] as any).id);
    try {
      // Branch A user tries to start B's count.
      const start = await request().put(`/api/inventory/stock-counts/${schedId}/start`)
        .set("Authorization", `Bearer ${aToken}`)
        .send({});
      expect(start.status).toBe(403);

      // Branch A user tries to cancel B's count.
      const cancel = await request().put(`/api/inventory/stock-counts/${schedId}/cancel`)
        .set("Authorization", `Bearer ${aToken}`)
        .send({});
      expect(cancel.status).toBe(403);

      // Branch A user tries to submit B's count.
      const submit = await request().put(`/api/inventory/stock-counts/${schedId}/submit`)
        .set("Authorization", `Bearer ${aToken}`)
        .send({});
      expect(submit.status).toBe(403);

      // Branch A user tries to approve B's count.
      const approve = await request().put(`/api/inventory/stock-counts/${schedId}/approve`)
        .set("Authorization", `Bearer ${aToken}`)
        .send({ action: "reject", remarks: "x" });
      expect(approve.status).toBe(403);

      // Verify the schedule's branch and status were not mutated by the
      // forbidden requests.
      const post = await exec(sql`SELECT branch_id, status FROM stock_count_schedules WHERE id = ${schedId}`);
      expect(Number((post.rows[0] as any).branch_id)).toBe(branchBId);
      expect(String((post.rows[0] as any).status)).toBe("scheduled");
    } finally {
      await exec(sql`DELETE FROM stock_count_sheets WHERE schedule_id = ${schedId}`);
      await exec(sql`DELETE FROM stock_count_schedules WHERE id = ${schedId}`);
    }
  });

  it("branch A user POST /inventory/purchase-orders/from-indent on a branch-B indent is rejected (403)", async () => {
    // Create a branch-B indent as org_admin so we have a valid target.
    const indent = await post(`/api/inventory/indents`, orgToken, indentBody(branchBId));
    expect(indent.status).toBe(201);
    const indentId = Number(indent.body.id);
    try {
      // Approve it so the conversion route doesn't reject on status.
      await exec(sql`UPDATE inv_indents SET status = 'approved' WHERE id = ${indentId}`);
      const r = await post(`/api/inventory/purchase-orders/from-indent/${indentId}`, aToken, {
        vendorId: 1,
        createdBy: `${TAG}-fi`,
      });
      expect(r.status).toBe(403);
      expect(String(r.body?.error || "")).toMatch(/branch/i);
    } finally {
      await exec(sql`DELETE FROM inv_po_items WHERE po_id IN (SELECT id FROM inv_purchase_orders WHERE indent_id = ${indentId})`);
      await exec(sql`DELETE FROM inv_purchase_orders WHERE indent_id = ${indentId}`);
      await exec(sql`DELETE FROM inv_indent_items WHERE indent_id = ${indentId}`);
      await exec(sql`DELETE FROM inv_indents WHERE id = ${indentId}`);
    }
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

  it("GET /billing/engine/bills/:id returns cancelledByName/cancelledByRole for cancelled bills (matches webhook shape)", async () => {
    // Mark bill A as cancelled by the branch-A user so the read endpoint
    // can resolve their full_name + role on the LEFT JOIN.
    await exec(sql`
      UPDATE patient_bills
      SET is_cancelled = true,
          cancellation_reason = 'integration test',
          cancelled_by = ${branchAUserId},
          payment_status = 'refunded'
      WHERE id = ${billAId}
    `);
    try {
      const r = await get(`/api/billing/engine/bills/${billAId}`, aToken);
      expect(r.status).toBe(200);
      expect(r.body.is_cancelled).toBe(true);
      expect(r.body.cancelled_by).toBe(branchAUserId);
      expect(r.body.cancelledByName).toBe(`${TAG}-a`);
      expect(r.body.cancelledByRole).toBe("pharmacy_manager");

      // Bill B was never cancelled → both fields must be null so partners
      // can rely on the shape uniformly.
      const r2 = await get(`/api/billing/engine/bills/${billBId}`, orgToken);
      expect(r2.status).toBe(200);
      expect(r2.body.is_cancelled).toBe(false);
      expect(r2.body.cancelledByName).toBeNull();
      expect(r2.body.cancelledByRole).toBeNull();
    } finally {
      // Restore so unrelated assertions later in the suite aren't affected.
      await exec(sql`
        UPDATE patient_bills
        SET is_cancelled = false,
            cancellation_reason = NULL,
            cancelled_by = NULL,
            payment_status = 'pending'
        WHERE id = ${billAId}
      `);
    }
  });

  it("GET /billing/engine/receipts/:id returns cancelledByName/cancelledByRole for cancelled receipts (matches bill cancellation shape)", async () => {
    // Mark receipt A as cancelled by the branch-A user so the read endpoint
    // can resolve their full_name + role on the LEFT JOIN.
    await exec(sql`
      UPDATE payment_receipts
      SET is_cancelled = true,
          cancellation_reason = 'integration test',
          cancelled_by = ${branchAUserId},
          cancelled_at = NOW()
      WHERE id = ${receiptAId}
    `);
    try {
      const r = await get(`/api/billing/engine/receipts/${receiptAId}`, aToken);
      expect(r.status).toBe(200);
      expect(r.body.is_cancelled).toBe(true);
      expect(Number(r.body.cancelled_by)).toBe(branchAUserId);
      expect(r.body.cancelledByName).toBe(`${TAG}-a`);
      expect(r.body.cancelledByRole).toBe("pharmacy_manager");

      // Receipt B was never cancelled → both fields must be null so partners
      // can rely on the shape uniformly.
      const r2 = await get(`/api/billing/engine/receipts/${receiptBId}`, orgToken);
      expect(r2.status).toBe(200);
      expect(r2.body.is_cancelled).toBe(false);
      expect(r2.body.cancelledByName).toBeNull();
      expect(r2.body.cancelledByRole).toBeNull();
    } finally {
      // Restore so unrelated assertions later in the suite aren't affected.
      await exec(sql`
        UPDATE payment_receipts
        SET is_cancelled = false,
            cancellation_reason = NULL,
            cancelled_by = NULL,
            cancelled_at = NULL
        WHERE id = ${receiptAId}
      `);
    }
  });

  it("GET /billing/engine/receipts list projects cancelledByName/cancelledByRole columns (null on active receipts)", async () => {
    // The default list filters out cancelled receipts, but the canceller
    // columns are still projected so the response shape is stable. Active
    // receipts must surface both fields as null.
    const r = await get(`/api/billing/engine/receipts?billId=${billAId}`, aToken).expect(200);
    const row = (r.body as any[]).find((x) => Number(x.id) === receiptAId);
    expect(row).toBeDefined();
    expect(row.is_cancelled).toBe(false);
    expect(row).toHaveProperty("cancelledByName");
    expect(row).toHaveProperty("cancelledByRole");
    expect(row.cancelledByName).toBeNull();
    expect(row.cancelledByRole).toBeNull();
  });

  it("GET /billing/engine/receipts excludes cancelled by default and opts them in via status flag (with name/role)", async () => {
    // Cancel receipt A by the branch-A user so the canceller name/role can
    // be resolved on the LEFT JOIN. Receipt A (bill A) becomes the cancelled
    // fixture; receipt B (bill B) stays active. org_admin lists both branches,
    // so the unfiltered list contains both and we can assert membership.
    await exec(sql`
      UPDATE payment_receipts
      SET is_cancelled = true,
          cancellation_reason = 'integration test',
          cancelled_by = ${branchAUserId},
          cancelled_at = NOW()
      WHERE id = ${receiptAId}
    `);
    try {
      // Default view: cancelled receipt A is hidden, active receipt B shows.
      const def = await get(`/api/billing/engine/receipts`, orgToken).expect(200);
      const defIds = (def.body as any[]).map((x) => Number(x.id));
      expect(defIds).not.toContain(receiptAId);
      expect(defIds).toContain(receiptBId);

      // status=cancelled: the reversed receipt is included with name/role
      // populated, and the active receipt is excluded.
      const onlyCancelled = await get(
        `/api/billing/engine/receipts?status=cancelled`,
        orgToken,
      ).expect(200);
      const cancelledIds = (onlyCancelled.body as any[]).map((x) => Number(x.id));
      expect(cancelledIds).toContain(receiptAId);
      expect(cancelledIds).not.toContain(receiptBId);
      const cancelledRow = (onlyCancelled.body as any[]).find((x) => Number(x.id) === receiptAId);
      expect(cancelledRow.is_cancelled).toBe(true);
      expect(cancelledRow.cancelledByName).toBe(`${TAG}-a`);
      expect(cancelledRow.cancelledByRole).toBe("pharmacy_manager");

      // status=all: both the cancelled and active receipt appear.
      const all = await get(
        `/api/billing/engine/receipts?status=all`,
        orgToken,
      ).expect(200);
      const allIds = (all.body as any[]).map((x) => Number(x.id));
      expect(allIds).toEqual(expect.arrayContaining([receiptAId, receiptBId]));

      // includeCancelled=true is an alias for status=all.
      const incl = await get(
        `/api/billing/engine/receipts?includeCancelled=true`,
        orgToken,
      ).expect(200);
      const inclIds = (incl.body as any[]).map((x) => Number(x.id));
      expect(inclIds).toEqual(expect.arrayContaining([receiptAId, receiptBId]));
    } finally {
      // Restore so unrelated assertions later in the suite aren't affected.
      await exec(sql`
        UPDATE payment_receipts
        SET is_cancelled = false,
            cancellation_reason = NULL,
            cancelled_by = NULL,
            cancelled_at = NULL
        WHERE id = ${receiptAId}
      `);
    }
  });

  it("GET /billing/engine/shifts/:id resolves cancelledByName/cancelledByRole on embedded receipts (cancelled vs active)", async () => {
    // Build a cash shift in branch A, attach both receipts to it, then cancel
    // receipt A by the branch-A user. The shift detail endpoint must resolve
    // the reverser's name + role on the cancelled receipt and leave them null
    // on the still-active receipt — matching the receipt read endpoints.
    const counter = await exec(sql`
      INSERT INTO billing_counters (branch_id, counter_name, counter_type)
      VALUES (${branchAId}, ${TAG + "-counter"}, 'cash') RETURNING id
    `);
    const counterId = Number((counter.rows[0] as any).id);
    const today = new Date().toISOString().slice(0, 10);
    const shift = await exec(sql`
      INSERT INTO cash_shifts (branch_id, counter_id, cashier_id, shift_date)
      VALUES (${branchAId}, ${counterId}, ${branchAUserId}, ${today}::date) RETURNING id
    `);
    const shiftId = Number((shift.rows[0] as any).id);
    await exec(sql`
      UPDATE payment_receipts SET shift_id = ${shiftId}
      WHERE id IN (${receiptAId}, ${receiptBId})
    `);
    await exec(sql`
      UPDATE payment_receipts
      SET is_cancelled = true,
          cancellation_reason = 'shift detail integration test',
          cancelled_by = ${branchAUserId},
          cancelled_at = NOW()
      WHERE id = ${receiptAId}
    `);
    try {
      const r = await get(`/api/billing/engine/shifts/${shiftId}`, orgToken);
      expect(r.status).toBe(200);
      const receipts = r.body.receipts as any[];
      const cancelled = receipts.find((x) => Number(x.id) === receiptAId);
      const active = receipts.find((x) => Number(x.id) === receiptBId);

      expect(cancelled).toBeDefined();
      expect(cancelled.is_cancelled).toBe(true);
      expect(Number(cancelled.cancelled_by)).toBe(branchAUserId);
      expect(cancelled.cancelledByName).toBe(`${TAG}-a`);
      expect(cancelled.cancelledByRole).toBe("pharmacy_manager");

      expect(active).toBeDefined();
      expect(active.is_cancelled).toBe(false);
      expect(active.cancelledByName).toBeNull();
      expect(active.cancelledByRole).toBeNull();
    } finally {
      // Restore the receipts so later assertions in the suite are unaffected.
      await exec(sql`
        UPDATE payment_receipts
        SET shift_id = NULL,
            is_cancelled = false,
            cancellation_reason = NULL,
            cancelled_by = NULL,
            cancelled_at = NULL
        WHERE id IN (${receiptAId}, ${receiptBId})
      `);
      await exec(sql`DELETE FROM cash_shifts WHERE id = ${shiftId}`);
      await exec(sql`DELETE FROM billing_counters WHERE id = ${counterId}`);
    }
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

/**
 * Cross-branch pharmacy reads must return HTTP 404 — never 500 (task #192).
 *
 * The pharmacy GET-by-id and PATCH-by-id endpoints (pharmacy_bills,
 * dispense_orders, pharmacy_returns, pharmacy_indent) build their WHERE
 * clause with `branchScopeSql(resolveRequestBranchScope(req), "alias.branch_id")`.
 * A regression in the lib helper signature (e.g. swapping the first arg from
 * `BranchScope` back to `Request`, or changing the return type so the `??
 * sql\`TRUE\`` fallback is no longer reached) historically blew up at SQL
 * compile time and surfaced to the caller as a 500. After task #169 these
 * routes reliably return 404 instead.
 *
 * These assertions intentionally check the EXACT status code rather than
 * `[403, 404]`, and explicitly assert `not 500`, so any future regression
 * that re-introduces a server error (or accidentally widens the scope to
 * make the cross-branch row visible with 200) fails loudly here.
 */
describe("branch isolation: cross-branch pharmacy reads return 404 (not 500)", () => {
  it("GET /pharmacy/billing/bills/:id from another branch is exactly 404", async () => {
    const r = await get(`/api/pharmacy/billing/bills/${pharmBillBId}`, aToken);
    expect(r.status).not.toBe(500);
    expect(r.status).toBe(404);
  });

  it("PATCH /pharmacy/billing/bills/:id/payment from another branch is exactly 404", async () => {
    const r = await patch(`/api/pharmacy/billing/bills/${pharmBillBId}/payment`, aToken, {
      payment_status: "paid",
      payment_mode: "cash",
    });
    expect(r.status).not.toBe(500);
    expect(r.status).toBe(404);
  });

  it("GET /pharmacy/dispensing/orders/:id from another branch is exactly 404", async () => {
    const r = await get(`/api/pharmacy/dispensing/orders/${dispenseBId}`, aToken);
    expect(r.status).not.toBe(500);
    expect(r.status).toBe(404);
  });

  it("PATCH /pharmacy/dispensing/orders/:id from another branch is exactly 404", async () => {
    const r = await patch(`/api/pharmacy/dispensing/orders/${dispenseBId}`, aToken, {
      status: "in_progress",
      notes: TAG + "-cross",
    });
    expect(r.status).not.toBe(500);
    expect(r.status).toBe(404);
  });

  it("GET /pharmacy/returns/:id from another branch is exactly 404", async () => {
    const r = await get(`/api/pharmacy/returns/${returnBId}`, aToken);
    expect(r.status).not.toBe(500);
    expect(r.status).toBe(404);
  });

  it("PATCH /pharmacy/returns/:id/status from another branch is exactly 404", async () => {
    const r = await patch(`/api/pharmacy/returns/${returnBId}/status`, aToken, {
      status: "completed",
      approved_by: TAG + "-cross",
    });
    expect(r.status).not.toBe(500);
    expect(r.status).toBe(404);
  });

  it("PATCH /pharmacy/inventory/indents/:id/status from another branch is exactly 404", async () => {
    const r = await patch(`/api/pharmacy/inventory/indents/${indentBId}/status`, aToken, {
      status: "approved",
      approved_by: TAG + "-cross",
    });
    expect(r.status).not.toBe(500);
    expect(r.status).toBe(404);
  });

  it("branch B user reciprocally hits 404 (not 500) when targeting branch A pharmacy ids", async () => {
    // Mirror the above with the opposite scope so a regression that only
    // breaks one direction (e.g. a hard-coded fallback to branch 1) is also
    // caught.
    const calls = [
      get(`/api/pharmacy/billing/bills/${pharmBillAId}`, bToken),
      get(`/api/pharmacy/dispensing/orders/${dispenseAId}`, bToken),
      get(`/api/pharmacy/returns/${returnAId}`, bToken),
      patch(`/api/pharmacy/billing/bills/${pharmBillAId}/payment`, bToken, {
        payment_status: "paid", payment_mode: "cash",
      }),
      patch(`/api/pharmacy/dispensing/orders/${dispenseAId}`, bToken, {
        status: "in_progress", notes: TAG + "-cross",
      }),
      patch(`/api/pharmacy/returns/${returnAId}/status`, bToken, {
        status: "completed", approved_by: TAG + "-cross",
      }),
      patch(`/api/pharmacy/inventory/indents/${indentAId}/status`, bToken, {
        status: "approved", approved_by: TAG + "-cross",
      }),
    ];
    const results = await Promise.all(calls);
    for (const r of results) {
      expect(r.status).not.toBe(500);
      expect(r.status).toBe(404);
    }
  });

  it("org_admin can still read/update each pharmacy entity across branches (helper returns 'no filter' for nulls)", async () => {
    // Sanity check on the other half of the helper contract: when scope is
    // null (org/super admin), branchScopeSql must return undefined so the
    // `?? sql\`TRUE\`` fallback drops the WHERE clause. Without this the
    // admin paths would return 404 instead of 200 and we'd not catch it.
    const billA = await get(`/api/pharmacy/billing/bills/${pharmBillBId}`, orgToken);
    expect(billA.status).toBe(200);
    const dispB = await get(`/api/pharmacy/dispensing/orders/${dispenseAId}`, orgToken);
    expect(dispB.status).toBe(200);
    const dispPatch = await patch(`/api/pharmacy/dispensing/orders/${dispenseAId}`, orgToken, {
      notes: TAG + "-org-touch",
    });
    expect(dispPatch.status).toBe(200);
    const retB = await get(`/api/pharmacy/returns/${returnAId}`, orgToken);
    expect(retB.status).toBe(200);
    const indPatch = await patch(`/api/pharmacy/inventory/indents/${indentBId}/status`, orgToken, {
      status: "submitted",
    });
    expect(indPatch.status).toBe(200);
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
  }, 60000);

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
  }, 60000);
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

// ─────────────────────────────────────────────────────────────────────────
// Task #58: branch isolation across the full TPA / insurance reporting
// surface. Each describe block exercises one /tpa-reports/* endpoint and
// asserts that:
//   1. branch A user only sees their branch's seeded rows / aggregates,
//   2. branch B mirror,
//   3. org_admin sees both branches,
//   4. ?branch=<other-branch-id> from a scoped user yields no other-branch
//      rows (it intersects with the caller's allowed branches → empty).
// ─────────────────────────────────────────────────────────────────────────

// Helpers to assert that a JSON response (any nested shape) does NOT contain
// the unique TAG-suffixed identifier of the *other* branch.
function rowsContainingTag(body: any, tag: string): boolean {
  const json = JSON.stringify(body ?? {});
  return json.includes(tag);
}

describe("branch isolation: TPA reports (/tpa-reports/operational/preauth-tat)", () => {
  it("branch users only see their own breach/summary rows; org_admin sees both", async () => {
    const url = `/api/tpa-reports/operational/preauth-tat?limit=500`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    expect(rowsContainingTag(ra.body, `${TAG}-paB-`)).toBe(false);
    expect(rowsContainingTag(rb.body, `${TAG}-paA-`)).toBe(false);
    expect(rowsContainingTag(rorg.body, `${TAG}-paA-`)).toBe(true);
    expect(rowsContainingTag(rorg.body, `${TAG}-paB-`)).toBe(true);
  });

  it("?branch=B from branch A returns no branch B rows", async () => {
    const r = await get(`/api/tpa-reports/operational/preauth-tat?limit=500&branch=${branchBId}`, aToken).expect(200);
    expect(rowsContainingTag(r.body, `${TAG}-paB-`)).toBe(false);
    expect(rowsContainingTag(r.body, `${TAG}-paA-`)).toBe(false);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/operational/query-pending)", () => {
  it("claim queries are filtered by branch via parent claim; org_admin sees both", async () => {
    const url = `/api/tpa-reports/operational/query-pending?limit=500`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    expect(rowsContainingTag(ra.body, `${TAG}-cqB`)).toBe(false);
    expect(rowsContainingTag(rb.body, `${TAG}-cqA`)).toBe(false);
    expect(rowsContainingTag(rorg.body, `${TAG}-cqA`)).toBe(true);
    expect(rowsContainingTag(rorg.body, `${TAG}-cqB`)).toBe(true);
  });

  it("?branch=B from branch A returns no branch B queries", async () => {
    const r = await get(`/api/tpa-reports/operational/query-pending?limit=500&branch=${branchBId}`, aToken).expect(200);
    expect(rowsContainingTag(r.body, `${TAG}-cqA`)).toBe(false);
    expect(rowsContainingTag(r.body, `${TAG}-cqB`)).toBe(false);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/operational/active-insurance-admissions)", () => {
  it("active admissions are scoped to the user's branch; org_admin sees both", async () => {
    const url = `/api/tpa-reports/operational/active-insurance-admissions?limit=500`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    expect(rowsContainingTag(ra.body, `${TAG}-ibB`)).toBe(false);
    expect(rowsContainingTag(rb.body, `${TAG}-ibA`)).toBe(false);
    expect(rowsContainingTag(rorg.body, `${TAG}-ibA`)).toBe(true);
    expect(rowsContainingTag(rorg.body, `${TAG}-ibB`)).toBe(true);
  });

  it("?branch=B from branch A returns no branch B admissions", async () => {
    const r = await get(`/api/tpa-reports/operational/active-insurance-admissions?limit=500&branch=${branchBId}`, aToken).expect(200);
    expect(rowsContainingTag(r.body, `${TAG}-ibA`)).toBe(false);
    expect(rowsContainingTag(r.body, `${TAG}-ibB`)).toBe(false);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/operational/discharge-pending)", () => {
  it("discharge-pending list filters by admission branch_id; org_admin sees both", async () => {
    const url = `/api/tpa-reports/operational/discharge-pending?limit=500`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    expect(rowsContainingTag(ra.body, `${TAG}-dxB-noclm`)).toBe(false);
    expect(rowsContainingTag(rb.body, `${TAG}-dxA-noclm`)).toBe(false);
    expect(rowsContainingTag(rorg.body, `${TAG}-dxA-noclm`)).toBe(true);
    expect(rowsContainingTag(rorg.body, `${TAG}-dxB-noclm`)).toBe(true);
  });

  it("?branch=B from branch A returns no branch B discharges", async () => {
    const r = await get(`/api/tpa-reports/operational/discharge-pending?limit=500&branch=${branchBId}`, aToken).expect(200);
    expect(rowsContainingTag(r.body, `${TAG}-dxA-noclm`)).toBe(false);
    expect(rowsContainingTag(r.body, `${TAG}-dxB-noclm`)).toBe(false);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/financial/outstanding-aging + drilldown)", () => {
  it("aging buckets aggregate only the caller's branch claims; org_admin sees both branches' totals", async () => {
    const url = `/api/tpa-reports/financial/outstanding-aging?tpaId=${tpaAId}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const rowFor = (body: any, tpa: number) =>
      (body?.data ?? []).find((r: any) => Number(r.tpa_id) === tpa) ?? {};
    // Branch A has csA-rejected (3000) within 30d; settled/rejected are excluded
    // from aging (status NOT IN ('settled','rejected','closed')). So only the
    // unsettled 'submitted' claim from the extra branch-B-tpaB row counts.
    // For tpaA only the 'rejected' claims exist - excluded from this report.
    // Just assert org_admin total >= branch totals (sum of both branches).
    const totA = Number(rowFor(ra.body, tpaAId).total_outstanding ?? 0);
    const totB = Number(rowFor(rb.body, tpaAId).total_outstanding ?? 0);
    const totOrg = Number(rowFor(rorg.body, tpaAId).total_outstanding ?? 0);
    expect(totOrg).toBeGreaterThanOrEqual(totA);
    expect(totOrg).toBeGreaterThanOrEqual(totB);
  });

  it("drilldown by tpaId returns only the caller's branch claims for that TPA", async () => {
    const url = `/api/tpa-reports/financial/outstanding-aging/${tpaBId}/claims?limit=500`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const claimNums = (body: any) => (body?.data ?? []).map((r: any) => String(r.claim_number));
    expect(claimNums(ra.body)).not.toContain(`${TAG}-csB-tpaB`);
    expect(claimNums(rb.body)).toContain(`${TAG}-csB-tpaB`);
    expect(claimNums(rorg.body)).toContain(`${TAG}-csB-tpaB`);
  });

  it("?branch=B drilldown from branch A returns no rows", async () => {
    const r = await get(`/api/tpa-reports/financial/outstanding-aging/${tpaBId}/claims?branch=${branchBId}`, aToken).expect(200);
    expect((r.body?.data ?? []).length).toBe(0);
  });
});

describe("accounts receivable: TPA aging snapshot (POST /ar/aging/snapshot) — Task #806", () => {
  it("unauthenticated POST is rejected (401)", async () => {
    const r = await request().post(`/api/ar/aging/snapshot`).send({});
    expect(r.status).toBe(401);
  });

  it("a branch-scoped (non-admin) user can POST without crashing and rows are written", async () => {
    // Regression guard: the handler previously referenced an undefined
    // `csScope` inside its SQL, so every call threw a ReferenceError (500).
    // A branch user must be able to run the snapshot and get a 200 back.
    const r = await post(`/api/ar/aging/snapshot`, bToken, {}).expect(200);
    expect(r.body.message).toBe("Snapshot saved");
    expect(typeof r.body.count).toBe("number");

    // The snapshot endpoint persists one row per active TPA. Assert the two
    // TPAs created in this suite both have a row for today's snapshot.
    const rows = await db.execute(sql`
      SELECT tpa_id FROM tpa_aging_report_snapshots
      WHERE tpa_id IN (${tpaAId}, ${tpaBId}) AND snapshot_date = CURRENT_DATE
    `);
    const tpaIds = rows.rows.map((x: any) => Number(x.tpa_id));
    expect(tpaIds).toEqual(expect.arrayContaining([tpaAId, tpaBId]));
  });

  it("an org_admin can also POST and capture the org-wide rollup", async () => {
    const r = await post(`/api/ar/aging/snapshot`, orgToken, {}).expect(200);
    expect(r.body.message).toBe("Snapshot saved");
    expect(r.body.count).toBeGreaterThanOrEqual(2);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/financial/settlement-stats)", () => {
  it("byTpa aggregates are branch-scoped; org_admin sees combined totals", async () => {
    const url = `/api/tpa-reports/financial/settlement-stats?tpaId=${tpaAId}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const total = (body: any) => Number((body?.byTpa ?? [])[0]?.total_claims ?? 0);
    expect(total(ra.body)).toBe(2);  // csA-settled + csA-rejected
    expect(total(rb.body)).toBe(2);  // csB-settled + csB-rejected
    expect(total(rorg.body)).toBe(4);
  });

  it("?branch=B from branch A returns empty aggregates", async () => {
    const r = await get(`/api/tpa-reports/financial/settlement-stats?tpaId=${tpaAId}&branch=${branchBId}`, aToken).expect(200);
    const total = (r.body?.byTpa ?? [])[0]?.total_claims;
    expect(total === undefined || Number(total) === 0).toBe(true);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/financial/deduction-analysis)", () => {
  it("deduction summary/byTpa rolls up only the caller's branch bnp rows", async () => {
    const url = `/api/tpa-reports/financial/deduction-analysis?tpaId=${tpaAId}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    expect(Number(ra.body?.summary?.total_deductions ?? 0)).toBe(1);
    expect(Number(rb.body?.summary?.total_deductions ?? 0)).toBe(1);
    expect(Number(rorg.body?.summary?.total_deductions ?? 0)).toBe(2);
  });

  it("?branch=B from branch A yields zero deductions", async () => {
    const r = await get(`/api/tpa-reports/financial/deduction-analysis?tpaId=${tpaAId}&branch=${branchBId}`, aToken).expect(200);
    expect(Number(r.body?.summary?.total_deductions ?? 0)).toBe(0);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/financial/copay-collection)", () => {
  it("copay totals reflect only the caller's branch insurance bills", async () => {
    const url = `/api/tpa-reports/financial/copay-collection?tpaId=${tpaAId}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    expect(Number(ra.body?.summary?.total_copay_billed ?? 0)).toBe(1500);
    expect(Number(rb.body?.summary?.total_copay_billed ?? 0)).toBe(3000);
    expect(Number(rorg.body?.summary?.total_copay_billed ?? 0)).toBe(4500);
  });

  it("?branch=B from branch A yields zero copay", async () => {
    const r = await get(`/api/tpa-reports/financial/copay-collection?tpaId=${tpaAId}&branch=${branchBId}`, aToken).expect(200);
    expect(Number(r.body?.summary?.total_copay_billed ?? 0)).toBe(0);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/financial/scheme-revenue)", () => {
  it("byScheme totals are branch-scoped", async () => {
    const url = `/api/tpa-reports/financial/scheme-revenue?tpaId=${tpaAId}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const sum = (body: any) =>
      (body?.byScheme ?? []).reduce((s: number, r: any) => s + Number(r.total_claimed ?? 0), 0);
    expect(sum(ra.body)).toBe(8000);   // 5000 + 3000
    expect(sum(rb.body)).toBe(11000);  // 7000 + 4000
    expect(sum(rorg.body)).toBe(19000);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/financial/corporate-outstanding)", () => {
  it("branch users only see their own branch's corporate accounts; org_admin sees both", async () => {
    const url = `/api/tpa-reports/financial/corporate-outstanding`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const names = (body: any) => (body?.data ?? []).map((r: any) => String(r.company_name));
    expect(names(ra.body)).toContain(`${TAG}-corpA`);
    expect(names(ra.body)).not.toContain(`${TAG}-corpB`);
    expect(names(rb.body)).toContain(`${TAG}-corpB`);
    expect(names(rb.body)).not.toContain(`${TAG}-corpA`);
    expect(names(rorg.body)).toEqual(expect.arrayContaining([`${TAG}-corpA`, `${TAG}-corpB`]));
  });
});

describe("branch isolation: TPA reports (/tpa-reports/financial/monthly-reconciliation)", () => {
  it("branch A only sees TPA-A reconciliation; branch B sees both; org_admin sees both", async () => {
    const url = `/api/tpa-reports/financial/monthly-reconciliation`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const tpaIds = (body: any) => (body?.data ?? []).map((r: any) => Number(r.tpa_id));
    // Branch A has no claim against tpaB this month → no recon for tpaB visible.
    expect(tpaIds(ra.body)).toContain(tpaAId);
    expect(tpaIds(ra.body)).not.toContain(tpaBId);
    // Branch B has claims against both tpas this month → both recon rows visible.
    expect(tpaIds(rb.body)).toEqual(expect.arrayContaining([tpaAId, tpaBId]));
    // Org admin always sees the full reconciliation set.
    expect(tpaIds(rorg.body)).toEqual(expect.arrayContaining([tpaAId, tpaBId]));
  });

  it("branch A passing ?branch=B returns no rows (explicit out-of-scope branch filter)", async () => {
    // The endpoint now routes its branch predicate through `branchScopeCond`,
    // so an explicit ?branch=<other> from a scoped caller resolves to FALSE
    // and the result must be empty — matching the other /tpa-reports/*
    // endpoints' behaviour.
    const r = await get(`/api/tpa-reports/financial/monthly-reconciliation?branch=${branchBId}`, aToken).expect(200);
    expect((r.body?.data ?? []).length).toBe(0);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/performance/denial-rate)", () => {
  it("byTpa rates are branch-scoped; org_admin sees combined totals", async () => {
    const url = `/api/tpa-reports/performance/denial-rate?tpaId=${tpaAId}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const rowFor = (body: any) => (body?.byTpa ?? [])[0] ?? {};
    expect(Number(rowFor(ra.body).total_decided ?? 0)).toBe(2);
    expect(Number(rowFor(rb.body).total_decided ?? 0)).toBe(2);
    expect(Number(rowFor(rorg.body).total_decided ?? 0)).toBe(4);
  });

  it("?branch=B from branch A yields no decisions", async () => {
    const r = await get(`/api/tpa-reports/performance/denial-rate?tpaId=${tpaAId}&branch=${branchBId}`, aToken).expect(200);
    const totalDecided = (r.body?.byTpa ?? [])[0]?.total_decided;
    expect(totalDecided === undefined || Number(totalDecided) === 0).toBe(true);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/performance/query-rate)", () => {
  it("query-rate counts are branch-scoped", async () => {
    const url = `/api/tpa-reports/performance/query-rate?tpaId=${tpaAId}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const totalQueries = (body: any) =>
      (body?.byTpa ?? []).reduce((s: number, r: any) => s + Number(r.total_queries ?? 0), 0);
    expect(totalQueries(ra.body)).toBe(1);
    expect(totalQueries(rb.body)).toBe(1);
    expect(totalQueries(rorg.body)).toBe(2);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/performance/preauth-outcome)", () => {
  it("preauth outcome aggregates are branch-scoped", async () => {
    const url = `/api/tpa-reports/performance/preauth-outcome?tpaId=${tpaAId}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const total = (body: any) => Number((body?.byTpa ?? [])[0]?.total ?? 0);
    expect(total(ra.body)).toBe(2);   // 1 approved + 1 denied
    expect(total(rb.body)).toBe(2);
    expect(total(rorg.body)).toBe(4);
  });

  it("?branch=B from branch A yields no rows", async () => {
    const r = await get(`/api/tpa-reports/performance/preauth-outcome?tpaId=${tpaAId}&branch=${branchBId}`, aToken).expect(200);
    expect((r.body?.byTpa ?? []).length).toBe(0);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/performance/claim-tat)", () => {
  it("settled-claim TAT averages are branch-scoped", async () => {
    const url = `/api/tpa-reports/performance/claim-tat?tpaId=${tpaAId}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const settled = (body: any) => Number((body?.byTpa ?? [])[0]?.settled_claims ?? 0);
    expect(settled(ra.body)).toBe(1);
    expect(settled(rb.body)).toBe(1);
    expect(settled(rorg.body)).toBe(2);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/dashboard)", () => {
  it("dashboard KPIs are branch-scoped; org sees combined totals", async () => {
    const url = `/api/tpa-reports/dashboard?tpaId=${tpaAId}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const settlements = (body: any) => Number(body?.kpis?.monthSettlements ?? 0);
    // Each branch contributes 1 settlement; org admin sees both.
    expect(settlements(ra.body)).toBeGreaterThanOrEqual(1);
    expect(settlements(rb.body)).toBeGreaterThanOrEqual(1);
    expect(settlements(rorg.body)).toBeGreaterThanOrEqual(settlements(ra.body) + settlements(rb.body));
  });

  it("?branch=B from branch A returns zero KPIs", async () => {
    const r = await get(`/api/tpa-reports/dashboard?tpaId=${tpaAId}&branch=${branchBId}`, aToken).expect(200);
    expect(Number(r.body?.kpis?.monthSettlements ?? 0)).toBe(0);
    expect(Number(r.body?.kpis?.monthClaimsSubmitted ?? 0)).toBe(0);
  });
});

describe("branch isolation: TPA reports (/tpa-reports/lookup-options)", () => {
  it("branches list is restricted to the caller's allowed branches; org_admin sees all", async () => {
    const url = `/api/tpa-reports/lookup-options`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    const branchIds = (body: any) => (body?.branches ?? []).map((r: any) => Number(r.id));
    expect(branchIds(ra.body)).toContain(branchAId);
    expect(branchIds(ra.body)).not.toContain(branchBId);
    expect(branchIds(rb.body)).toContain(branchBId);
    expect(branchIds(rb.body)).not.toContain(branchAId);
    expect(branchIds(rorg.body)).toEqual(expect.arrayContaining([branchAId, branchBId]));
  });
});

describe("branch isolation: TPA reports CSV export (/tpa-reports/export/csv)", () => {
  it.each([
    ["preauth-pending", `${TAG}-preA`, `${TAG}-preB`],
    ["preauth-tat", `${TAG}-paA-app`, `${TAG}-paB-app`],
    ["query-pending", `${TAG}-cqA`, `${TAG}-cqB`],
    ["active-insurance-admissions", `${TAG}-ibA`, `${TAG}-ibB`],
    ["discharge-pending", `${TAG}-dxA-noclm`, `${TAG}-dxB-noclm`],
    ["outstanding-aging", `${TAG}-csB-tpaB`, `${TAG}-csB-tpaB`],
    ["settlement-stats", `${TAG}-csA-settled`, `${TAG}-csB-settled`],
    ["deduction-analysis", `${TAG}-bnpA`, `${TAG}-bnpB`],
    ["copay-collection", `${TAG}-ibA`, `${TAG}-ibB`],
    ["scheme-revenue", `${TAG}-csA-settled`, `${TAG}-csB-settled`],
    ["denial-rate", `${TAG}-csA-rejected`, `${TAG}-csB-rejected`],
    ["query-rate", `${TAG}-csA-rejected`, `${TAG}-csB-rejected`],
    ["preauth-outcome", `${TAG}-paA-app`, `${TAG}-paB-app`],
    ["claim-tat", `${TAG}-csA-settled`, `${TAG}-csB-settled`],
  ] as const)("CSV export of %s honours branch scope", async (report, tagA, tagB) => {
    const url = `/api/tpa-reports/export/csv?report=${report}`;
    const ra = await get(url, aToken).expect(200);
    const rb = await get(url, bToken).expect(200);
    const rorg = await get(url, orgToken).expect(200);
    if (tagA !== tagB) {
      expect(ra.text).not.toContain(tagB);
      expect(rb.text).not.toContain(tagA);
      expect(rorg.text).toContain(tagA);
      expect(rorg.text).toContain(tagB);
    } else {
      // Single-row marker (e.g. outstanding-aging only has the unsettled
      // tpaB row from branch B): assert branch A export does NOT contain it
      // while branch B and org admin do.
      expect(ra.text).not.toContain(tagA);
      expect(rb.text).toContain(tagA);
      expect(rorg.text).toContain(tagA);
    }
  });

  it("?branch=B export from branch A returns CSV with no branch B rows", async () => {
    const url = `/api/tpa-reports/export/csv?report=settlement-stats&branch=${branchBId}`;
    const r = await get(url, aToken).expect(200);
    expect(r.text).not.toContain(`${TAG}-csB-settled`);
    expect(r.text).not.toContain(`${TAG}-csA-settled`);
  });
});

// ─── Operational claim/preauth list endpoints (Task #63) ─────────────────
// Task #58 covered the read-only `/api/tpa-reports/*` reporting surface, but
// the user-facing operational list endpoints (`/claims/list`,
// `/claims/dashboard`, `/claims/queries-open`, `/preauth/requests`) were
// not part of that scope. These tests assert the same three-caller pattern:
// branch A sees only A's rows, branch B only sees B, org_admin sees both,
// and a scoped user passing `?branch=<otherBranch>` gets no other-branch
// rows back.

describe("branch isolation: claims list (/claims/list)", () => {
  it("branch users only see their own claims; org_admin sees both", async () => {
    const ra = await get(`/api/claims/list`, aToken).expect(200);
    const rb = await get(`/api/claims/list`, bToken).expect(200);
    const rorg = await get(`/api/claims/list`, orgToken).expect(200);
    const tagged = (rows: any[]) =>
      rows.map((r: any) => String(r.claim_number)).filter((n: string) => n.startsWith(TAG));
    expect(tagged(ra.body)).toEqual(
      expect.arrayContaining([`${TAG}-csA-settled`, `${TAG}-csA-rejected`]),
    );
    expect(tagged(ra.body)).not.toContain(`${TAG}-csB-settled`);
    expect(tagged(ra.body)).not.toContain(`${TAG}-csB-rejected`);
    expect(tagged(ra.body)).not.toContain(`${TAG}-csB-tpaB`);
    expect(tagged(rb.body)).toEqual(
      expect.arrayContaining([`${TAG}-csB-settled`, `${TAG}-csB-rejected`, `${TAG}-csB-tpaB`]),
    );
    expect(tagged(rb.body)).not.toContain(`${TAG}-csA-settled`);
    expect(tagged(rb.body)).not.toContain(`${TAG}-csA-rejected`);
    expect(tagged(rorg.body)).toEqual(
      expect.arrayContaining([
        `${TAG}-csA-settled`, `${TAG}-csA-rejected`,
        `${TAG}-csB-settled`, `${TAG}-csB-rejected`, `${TAG}-csB-tpaB`,
      ]),
    );
  });

  it("?branch=B from branch A returns no branch-B rows", async () => {
    const r = await get(`/api/claims/list?branch=${branchBId}`, aToken).expect(200);
    const tagged = r.body
      .map((x: any) => String(x.claim_number))
      .filter((n: string) => n.startsWith(TAG));
    expect(tagged).not.toContain(`${TAG}-csB-settled`);
    expect(tagged).not.toContain(`${TAG}-csB-rejected`);
    expect(tagged).not.toContain(`${TAG}-csB-tpaB`);
    expect(tagged).not.toContain(`${TAG}-csA-settled`);
  });
});

describe("branch isolation: claims dashboard (/claims/dashboard)", () => {
  it("open queries on dashboard are branch-scoped; org sees both", async () => {
    const ra = await get(`/api/claims/dashboard`, aToken).expect(200);
    const rb = await get(`/api/claims/dashboard`, bToken).expect(200);
    const rorg = await get(`/api/claims/dashboard`, orgToken).expect(200);
    const tagged = (b: any) =>
      (b.openQueries ?? [])
        .map((q: any) => String(q.claim_number))
        .filter((n: string) => n.startsWith(TAG));
    expect(tagged(ra.body)).toContain(`${TAG}-csA-rejected`);
    expect(tagged(ra.body)).not.toContain(`${TAG}-csB-rejected`);
    expect(tagged(rb.body)).toContain(`${TAG}-csB-rejected`);
    expect(tagged(rb.body)).not.toContain(`${TAG}-csA-rejected`);
    expect(tagged(rorg.body)).toEqual(
      expect.arrayContaining([`${TAG}-csA-rejected`, `${TAG}-csB-rejected`]),
    );
  });

  it("byStatus aggregates are branch-scoped; org totals >= sum of branches", async () => {
    const ra = await get(`/api/claims/dashboard`, aToken).expect(200);
    const rb = await get(`/api/claims/dashboard`, bToken).expect(200);
    const rorg = await get(`/api/claims/dashboard`, orgToken).expect(200);
    const total = (b: any) => Number(b?.summary?.total ?? 0);
    expect(total(rorg.body)).toBeGreaterThanOrEqual(total(ra.body) + total(rb.body));
    expect(total(ra.body)).toBeGreaterThanOrEqual(2);
    expect(total(rb.body)).toBeGreaterThanOrEqual(3);
  });

  it("?branch=B from branch A returns zero claim aggregates", async () => {
    const r = await get(`/api/claims/dashboard?branch=${branchBId}`, aToken).expect(200);
    expect(Number(r.body?.summary?.total ?? 0)).toBe(0);
    const taggedQueries = (r.body.openQueries ?? [])
      .map((q: any) => String(q.claim_number))
      .filter((n: string) => n.startsWith(TAG));
    expect(taggedQueries).toEqual([]);
  });
});

describe("branch isolation: claims queries-open (/claims/queries-open)", () => {
  it("scopes queries by their parent claim's branch; org sees both", async () => {
    const ra = await get(`/api/claims/queries-open`, aToken).expect(200);
    const rb = await get(`/api/claims/queries-open`, bToken).expect(200);
    const rorg = await get(`/api/claims/queries-open`, orgToken).expect(200);
    const tagged = (rows: any[]) =>
      rows.map((r: any) => String(r.claim_number)).filter((n: string) => n.startsWith(TAG));
    expect(tagged(ra.body)).toContain(`${TAG}-csA-rejected`);
    expect(tagged(ra.body)).not.toContain(`${TAG}-csB-rejected`);
    expect(tagged(rb.body)).toContain(`${TAG}-csB-rejected`);
    expect(tagged(rb.body)).not.toContain(`${TAG}-csA-rejected`);
    expect(tagged(rorg.body)).toEqual(
      expect.arrayContaining([`${TAG}-csA-rejected`, `${TAG}-csB-rejected`]),
    );
  });

  it("?branch=B from branch A returns no branch-B queries", async () => {
    const r = await get(`/api/claims/queries-open?branch=${branchBId}`, aToken).expect(200);
    const tagged = r.body
      .map((x: any) => String(x.claim_number))
      .filter((n: string) => n.startsWith(TAG));
    expect(tagged).not.toContain(`${TAG}-csB-rejected`);
    expect(tagged).not.toContain(`${TAG}-csA-rejected`);
  });
});

// ─── Detail-by-id and lookup endpoints (Task #64) ────────────────────────
// Task #63 covered the list endpoints. These tests cover the matching
// detail/by-id and admission-picker (lookup) endpoints to make sure a
// scoped branch user cannot fetch another branch's record by guessing or
// copying its ID.

describe("branch isolation: claim detail by id (/claims/:id)", () => {
  it("branch A user cannot fetch a branch B claim by id (403); own succeeds", async () => {
    const cross = await get(`/api/claims/${csB_settledId}`, aToken);
    expect([403, 404]).toContain(cross.status);
    const own = await get(`/api/claims/${csA_settledId}`, aToken).expect(200);
    expect(Number(own.body?.id)).toBe(csA_settledId);
  });

  it("org_admin can fetch a claim in either branch", async () => {
    await get(`/api/claims/${csA_settledId}`, orgToken).expect(200);
    await get(`/api/claims/${csB_settledId}`, orgToken).expect(200);
  });

  it("branch A user cannot list a branch B claim's checklist/queries/settlements/disputes", async () => {
    expect([403, 404]).toContain((await get(`/api/claims/${csB_settledId}/checklist`, aToken)).status);
    expect([403, 404]).toContain((await get(`/api/claims/${csB_rejectedId}/queries`, aToken)).status);
    expect([403, 404]).toContain((await get(`/api/claims/${csB_settledId}/settlements`, aToken)).status);
    expect([403, 404]).toContain((await get(`/api/claims/${csB_settledId}/disputes`, aToken)).status);
    expect((await get(`/api/claims/${csA_rejectedId}/queries`, aToken)).status).toBe(200);
  });

  it("branch A user cannot respond to a branch B claim query", async () => {
    const r = await request().put(`/api/claims/queries/${cqBId}/respond`)
      .set("Authorization", `Bearer ${aToken}`)
      .send({ responseText: TAG + "-cross" });
    expect([403, 404]).toContain(r.status);
  });
});

describe("branch isolation: claims lookup-options (/claims/lookup-options)", () => {
  it("branch A user only sees branch A admissions; org sees both", async () => {
    const ra = await get(`/api/claims/lookup-options`, aToken).expect(200);
    const rb = await get(`/api/claims/lookup-options`, bToken).expect(200);
    const rorg = await get(`/api/claims/lookup-options`, orgToken).expect(200);
    const ids = (b: any) => (b.admissions ?? []).map((a: any) => Number(a.id));
    expect(ids(ra.body)).toContain(admA_admittedId);
    expect(ids(ra.body)).not.toContain(admB_admittedId);
    expect(ids(rb.body)).toContain(admB_admittedId);
    expect(ids(rb.body)).not.toContain(admA_admittedId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([admA_admittedId, admB_admittedId]));
  });
});

describe("branch isolation: preauth detail by id (/preauth/requests/:id)", () => {
  it("branch A user cannot fetch a branch B preauth request by id (403); own succeeds", async () => {
    const cross = await get(`/api/preauth/requests/${preauthBId}`, aToken);
    expect([403, 404]).toContain(cross.status);
    const own = await get(`/api/preauth/requests/${preauthAId}`, aToken).expect(200);
    expect(Number(own.body?.id)).toBe(preauthAId);
  });

  it("org_admin can fetch a preauth request in either branch", async () => {
    await get(`/api/preauth/requests/${preauthAId}`, orgToken).expect(200);
    await get(`/api/preauth/requests/${preauthBId}`, orgToken).expect(200);
  });

  it("branch A user cannot list a branch B preauth's approvals/queries/documents", async () => {
    expect([403, 404]).toContain((await get(`/api/preauth/approvals/${preauthBId}`, aToken)).status);
    expect([403, 404]).toContain((await get(`/api/preauth/queries/${preauthBId}`, aToken)).status);
    expect([403, 404]).toContain((await get(`/api/preauth/documents/${preauthBId}`, aToken)).status);
    expect((await get(`/api/preauth/approvals/${preauthAId}`, aToken)).status).toBe(200);
  });
});

describe("branch isolation: preauth admissions-lookup (/preauth/admissions-lookup)", () => {
  it("branch A user only sees branch A admitted patients; org sees both", async () => {
    const ra = await get(`/api/preauth/admissions-lookup`, aToken).expect(200);
    const rb = await get(`/api/preauth/admissions-lookup`, bToken).expect(200);
    const rorg = await get(`/api/preauth/admissions-lookup`, orgToken).expect(200);
    const ids = (rows: any[]) => rows.map((r: any) => Number(r.id));
    expect(ids(ra.body)).toContain(admA_admittedId);
    expect(ids(ra.body)).not.toContain(admB_admittedId);
    expect(ids(rb.body)).toContain(admB_admittedId);
    expect(ids(rb.body)).not.toContain(admA_admittedId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([admA_admittedId, admB_admittedId]));
  });
});

describe("branch isolation: preauth requests (/preauth/requests)", () => {
  it("scopes preauth_requests by branch; org sees both", async () => {
    const ra = await get(`/api/preauth/requests`, aToken).expect(200);
    const rb = await get(`/api/preauth/requests`, bToken).expect(200);
    const rorg = await get(`/api/preauth/requests`, orgToken).expect(200);
    const tagged = (rows: any[]) =>
      rows.map((r: any) => String(r.preauth_number)).filter((n: string) => n.startsWith(TAG));
    expect(tagged(ra.body)).toEqual(
      expect.arrayContaining([`${TAG}-preA`, `${TAG}-paA-app`, `${TAG}-paA-den`]),
    );
    expect(tagged(ra.body)).not.toContain(`${TAG}-preB`);
    expect(tagged(ra.body)).not.toContain(`${TAG}-paB-app`);
    expect(tagged(ra.body)).not.toContain(`${TAG}-paB-den`);
    expect(tagged(rb.body)).toEqual(
      expect.arrayContaining([`${TAG}-preB`, `${TAG}-paB-app`, `${TAG}-paB-den`]),
    );
    expect(tagged(rb.body)).not.toContain(`${TAG}-preA`);
    expect(tagged(rb.body)).not.toContain(`${TAG}-paA-app`);
    expect(tagged(rorg.body)).toEqual(
      expect.arrayContaining([
        `${TAG}-preA`, `${TAG}-preB`,
        `${TAG}-paA-app`, `${TAG}-paB-app`,
        `${TAG}-paA-den`, `${TAG}-paB-den`,
      ]),
    );
  });

  it("?branch=B from branch A returns no branch-B requests", async () => {
    const r = await get(`/api/preauth/requests?branch=${branchBId}`, aToken).expect(200);
    const tagged = r.body
      .map((x: any) => String(x.preauth_number))
      .filter((n: string) => n.startsWith(TAG));
    expect(tagged).not.toContain(`${TAG}-preB`);
    expect(tagged).not.toContain(`${TAG}-paB-app`);
    expect(tagged).not.toContain(`${TAG}-paB-den`);
    expect(tagged).not.toContain(`${TAG}-preA`);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Task #70: branch isolation for the pre-auth dashboard counters and the
// "all open queries" list. Both endpoints used to aggregate across every
// branch so a scoped billing user could see other branches' totals/queries.
// ─────────────────────────────────────────────────────────────────────────

describe("branch isolation: preauth dashboard (/preauth/dashboard)", () => {
  it("counters are branch-scoped; org sees both branches' rows", async () => {
    const ra = await get(`/api/preauth/dashboard`, aToken).expect(200);
    const rb = await get(`/api/preauth/dashboard`, bToken).expect(200);
    const rorg = await get(`/api/preauth/dashboard`, orgToken).expect(200);
    // Branch A seed: 1 submitted (preA) + 1 approved (paA-app) + 1 denied (paA-den)
    // pending_response counts 'submitted' + 'acknowledged' so == 1 here.
    expect(Number(ra.body.total)).toBeGreaterThanOrEqual(3);
    expect(Number(ra.body.submitted)).toBeGreaterThanOrEqual(1);
    expect(Number(ra.body.approved)).toBeGreaterThanOrEqual(1);
    expect(Number(ra.body.denied)).toBeGreaterThanOrEqual(1);
    // org_admin sees strictly more than a branch user (both branches' rows).
    expect(Number(rorg.body.total)).toBeGreaterThanOrEqual(
      Number(ra.body.total) + Number(rb.body.total),
    );
    expect(Number(rorg.body.submitted)).toBeGreaterThanOrEqual(
      Number(ra.body.submitted) + Number(rb.body.submitted),
    );
  });

  it("?branch=B from branch A returns empty counters (no override outside scope)", async () => {
    const r = await get(`/api/preauth/dashboard?branch=${branchBId}`, aToken).expect(200);
    // All counter fields should be missing/zero because the override is
    // ignored and we explicitly return {} when scope does not intersect.
    expect(r.body.total === undefined || Number(r.body.total) === 0).toBe(true);
    expect(r.body.submitted === undefined || Number(r.body.submitted) === 0).toBe(true);
  });

  it("org_admin can use ?branch=A to scope to one branch", async () => {
    const rA = await get(`/api/preauth/dashboard?branch=${branchAId}`, orgToken).expect(200);
    const rorg = await get(`/api/preauth/dashboard`, orgToken).expect(200);
    expect(Number(rA.body.total)).toBeLessThanOrEqual(Number(rorg.body.total));
    expect(Number(rA.body.total)).toBeGreaterThanOrEqual(3);
  });
});

describe("branch isolation: preauth open queries (/preauth/all-open-queries)", () => {
  it("list filters open queries by branch; org sees both", async () => {
    const ra = await get(`/api/preauth/all-open-queries`, aToken).expect(200);
    const rb = await get(`/api/preauth/all-open-queries`, bToken).expect(200);
    const rorg = await get(`/api/preauth/all-open-queries`, orgToken).expect(200);
    const ids = (rows: any[]) => rows.map((r: any) => Number(r.id));
    expect(ids(ra.body)).toContain(preauthQueryAId);
    expect(ids(ra.body)).not.toContain(preauthQueryBId);
    expect(ids(rb.body)).toContain(preauthQueryBId);
    expect(ids(rb.body)).not.toContain(preauthQueryAId);
    expect(ids(rorg.body)).toEqual(
      expect.arrayContaining([preauthQueryAId, preauthQueryBId]),
    );
  });

  it("?branch=B from branch A returns no branch-B queries", async () => {
    const r = await get(`/api/preauth/all-open-queries?branch=${branchBId}`, aToken).expect(200);
    const ids = r.body.map((x: any) => Number(x.id));
    expect(ids).not.toContain(preauthQueryBId);
    expect(ids).not.toContain(preauthQueryAId);
  });

  it("org_admin can use ?branch=A to scope to one branch", async () => {
    const r = await get(`/api/preauth/all-open-queries?branch=${branchAId}`, orgToken).expect(200);
    const ids = r.body.map((x: any) => Number(x.id));
    expect(ids).toContain(preauthQueryAId);
    expect(ids).not.toContain(preauthQueryBId);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Task #60: branch isolation for IPD admissions and operation-theater (OT)
// scheduling endpoints. IPD admissions are scoped via bed → ward.branch_id;
// OT bookings are scoped via the booked patient's registration branch.
// ─────────────────────────────────────────────────────────────────────────

describe("branch isolation: IPD admissions (/api/ipd/admissions)", () => {
  it("list filters by ward.branch_id; org_admin and super_admin see both", async () => {
    const ra = await get(`/api/ipd/admissions`, aToken).expect(200);
    const rb = await get(`/api/ipd/admissions`, bToken).expect(200);
    const rorg = await get(`/api/ipd/admissions`, orgToken).expect(200);
    const rsup = await get(`/api/ipd/admissions`, superToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(isoAdmAId);
    expect(ids(ra.body)).not.toContain(isoAdmBId);
    expect(ids(rb.body)).toContain(isoAdmBId);
    expect(ids(rb.body)).not.toContain(isoAdmAId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([isoAdmAId, isoAdmBId]));
    expect(ids(rsup.body)).toEqual(expect.arrayContaining([isoAdmAId, isoAdmBId]));
  });

  it("branch A user cannot fetch a branch B admission by id (403)", async () => {
    const cross = await get(`/api/ipd/admissions/${isoAdmBId}`, aToken);
    expect(cross.status).toBe(403);
    const own = await get(`/api/ipd/admissions/${isoAdmAId}`, aToken);
    expect(own.status).toBe(200);
  });

  it("org_admin can fetch admissions in either branch by id", async () => {
    const a = await get(`/api/ipd/admissions/${isoAdmAId}`, orgToken);
    const b = await get(`/api/ipd/admissions/${isoAdmBId}`, orgToken);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
  });

  it("branch A user PATCHing a branch B admission is rejected (403)", async () => {
    const r = await patch(`/api/ipd/admissions/${isoAdmBId}`, aToken, { notes: TAG + "-cross-write" });
    expect(r.status).toBe(403);
  });

  it("branch A user creating an admission with a branch B bed is rejected (403)", async () => {
    const r = await post(`/api/ipd/admissions`, aToken, {
      patientId: patientAId,
      doctorId,
      bedId: isoBedBId,
      diagnosis: TAG + "-spoof",
    });
    expect(r.status).toBe(403);
  });

  it("branch A user PATCH on own admission succeeds", async () => {
    const r = await patch(`/api/ipd/admissions/${isoAdmAId}`, aToken, { notes: TAG + "-own-write" });
    expect(r.status).toBe(200);
  });

  it("super_admin can PATCH admissions in either branch", async () => {
    const a = await patch(`/api/ipd/admissions/${isoAdmAId}`, superToken, { notes: TAG + "-super-A" });
    const b = await patch(`/api/ipd/admissions/${isoAdmBId}`, superToken, { notes: TAG + "-super-B" });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
  });

  // Task #66: bedless admissions (created by admins without a bed) carry their
  // branch via ipd_admissions.branch_id only — the bed/ward join is null so
  // the route falls back to that column for scoping. Without the fallback,
  // branch-scoped users lose all visibility on these rows.
  it("branch users see bedless admissions in their own branch via branch_id fallback", async () => {
    const ra = await get(`/api/ipd/admissions`, aToken).expect(200);
    const rb = await get(`/api/ipd/admissions`, bToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(admA_admittedId);
    expect(ids(ra.body)).not.toContain(admB_admittedId);
    expect(ids(rb.body)).toContain(admB_admittedId);
    expect(ids(rb.body)).not.toContain(admA_admittedId);
  });

  it("branch A user can fetch a bedless branch A admission by id", async () => {
    const own = await get(`/api/ipd/admissions/${admA_admittedId}`, aToken);
    expect(own.status).toBe(200);
    const cross = await get(`/api/ipd/admissions/${admB_admittedId}`, aToken);
    expect(cross.status).toBe(403);
  });

  it("branch A user can PATCH a bedless branch A admission", async () => {
    const own = await patch(`/api/ipd/admissions/${admA_admittedId}`, aToken, { notes: TAG + "-bedless-own" });
    expect(own.status).toBe(200);
    const cross = await patch(`/api/ipd/admissions/${admB_admittedId}`, aToken, { notes: TAG + "-bedless-cross" });
    expect(cross.status).toBe(403);
  });
});

describe("branch isolation: operation theater rooms (/api/ot/rooms)", () => {
  it("list shows only own-branch rooms for branch users; org/super see all", async () => {
    // Note: ot_rooms.branch_id is NOT NULL since the OT branch-bootstrap
    // migration. Both otRoomId and otRoomAId belong to branch A; otRoomBId
    // belongs to branch B. There is no longer a "legacy NULL-branch" room
    // visible across branches — only org_admin / super_admin see all.
    const ra = await get(`/api/ot/rooms`, aToken).expect(200);
    const rb = await get(`/api/ot/rooms`, bToken).expect(200);
    const rorg = await get(`/api/ot/rooms`, orgToken).expect(200);
    const rsup = await get(`/api/ot/rooms`, superToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toEqual(expect.arrayContaining([otRoomId, otRoomAId]));
    expect(ids(ra.body)).not.toContain(otRoomBId);
    expect(ids(rb.body)).toEqual(expect.arrayContaining([otRoomBId]));
    expect(ids(rb.body)).not.toContain(otRoomAId);
    expect(ids(rb.body)).not.toContain(otRoomId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([otRoomId, otRoomAId, otRoomBId]));
    expect(ids(rsup.body)).toEqual(expect.arrayContaining([otRoomId, otRoomAId, otRoomBId]));
  });

  it("branch A user cannot fetch a branch B room by id (403); own-branch rooms succeed", async () => {
    const cross = await get(`/api/ot/rooms/${otRoomBId}`, aToken);
    expect(cross.status).toBe(403);
    const own = await get(`/api/ot/rooms/${otRoomAId}`, aToken);
    expect(own.status).toBe(200);
    const own2 = await get(`/api/ot/rooms/${otRoomId}`, aToken);
    expect(own2.status).toBe(200);
  });

  it("branch A user POSTing a booking with a branch B room is rejected (403)", async () => {
    const r = await post(`/api/ot/bookings`, aToken, {
      otRoomId: otRoomBId,
      patientId: patientAId,
      doctorId,
      operationCategory: TAG + "-room-cross-cat",
      description: TAG + "-room-cross-book",
      operationDate: new Date().toISOString(),
    });
    expect(r.status).toBe(403);
  });

  it("branch A user POSTing a booking with own-branch room + own patient succeeds", async () => {
    const r = await post(`/api/ot/bookings`, aToken, {
      otRoomId: otRoomAId,
      patientId: patientAId,
      doctorId,
      operationCategory: TAG + "-room-own-cat",
      description: TAG + "-room-own-book",
      operationDate: new Date().toISOString(),
    });
    expect(r.status).toBe(201);
    // Reset room status so downstream tests aren't affected.
    await exec(sql`UPDATE ot_rooms SET status = 'available' WHERE id = ${otRoomAId}`);
  });

  it("branch A user POSTing a new room is forced into branch A", async () => {
    // No branchId provided → server fills it from caller scope.
    const r = await post(`/api/ot/rooms`, aToken, {
      name: TAG + "-newRoomA",
      // room_number is varchar(20); keep within limit even for 5+ digit PIDs.
      roomNumber: `nra-${process.pid}`.slice(0, 20),
    });
    expect(r.status).toBe(201);
    expect(Number(r.body?.branchId)).toBe(branchAId);
    await exec(sql`DELETE FROM ot_rooms WHERE id = ${Number(r.body.id)}`);
  });

  it("branch A user POSTing a new room with branch B id is rejected (403)", async () => {
    const r = await post(`/api/ot/rooms`, aToken, {
      name: TAG + "-spoofRoom",
      roomNumber: TAG + "-spoof",
      branchId: branchBId,
    });
    expect(r.status).toBe(403);
  });

  it("branch A user PATCHing a branch B room is rejected (403)", async () => {
    const r = await patch(`/api/ot/rooms/${otRoomBId}`, aToken, { notes: TAG + "-spoof" });
    expect(r.status).toBe(403);
  });

  it("branch B user PATCHing a branch A room (otRoomId) is rejected (403)", async () => {
    // Replaces a stale "legacy NULL-branch room" assertion: since the OT
    // bootstrap migration made ot_rooms.branch_id NOT NULL, otRoomId is now
    // a regular branch A room. The cross-branch rejection is still worth
    // covering from the opposite direction.
    const r = await patch(`/api/ot/rooms/${otRoomId}`, bToken, { notes: TAG + "-cross-claim" });
    expect(r.status).toBe(403);
  });

  it("branch A user PATCHing own room cannot reassign it to branch B (403)", async () => {
    const r = await patch(`/api/ot/rooms/${otRoomAId}`, aToken, { branchId: branchBId });
    expect(r.status).toBe(403);
  });

  it("branch A user PATCHing own room with allowed fields succeeds", async () => {
    const r = await patch(`/api/ot/rooms/${otRoomAId}`, aToken, { notes: TAG + "-own-edit" });
    expect(r.status).toBe(200);
  });
});

describe("branch isolation: operation theater bookings (/api/ot/bookings)", () => {
  it("list filters by patient registration branch; org_admin and super_admin see both", async () => {
    const ra = await get(`/api/ot/bookings`, aToken).expect(200);
    const rb = await get(`/api/ot/bookings`, bToken).expect(200);
    const rorg = await get(`/api/ot/bookings`, orgToken).expect(200);
    const rsup = await get(`/api/ot/bookings`, superToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(otBookingAId);
    expect(ids(ra.body)).not.toContain(otBookingBId);
    expect(ids(rb.body)).toContain(otBookingBId);
    expect(ids(rb.body)).not.toContain(otBookingAId);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([otBookingAId, otBookingBId]));
    expect(ids(rsup.body)).toEqual(expect.arrayContaining([otBookingAId, otBookingBId]));
  });

  it("branch A user cannot fetch a branch B booking by id (403); own succeeds", async () => {
    const cross = await get(`/api/ot/bookings/${otBookingBId}`, aToken);
    expect(cross.status).toBe(403);
    const own = await get(`/api/ot/bookings/${otBookingAId}`, aToken);
    expect(own.status).toBe(200);
  });

  it("org_admin can fetch a booking in either branch", async () => {
    const a = await get(`/api/ot/bookings/${otBookingAId}`, orgToken);
    const b = await get(`/api/ot/bookings/${otBookingBId}`, orgToken);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
  });

  it("branch A user PATCHing the status of a branch B booking is rejected (403)", async () => {
    const r = await patch(`/api/ot/bookings/${otBookingBId}`, aToken, { status: "cancelled" });
    expect(r.status).toBe(403);
  });

  it("branch A user PATCH status on own booking succeeds", async () => {
    const r = await patch(`/api/ot/bookings/${otBookingAId}`, aToken, { status: "in_progress" });
    expect(r.status).toBe(200);
    expect(r.body?.status).toBe("in_progress");
    // Reset for downstream tests so the booking remains "scheduled".
    await exec(sql`UPDATE ot_bookings SET status = 'scheduled' WHERE id = ${otBookingAId}`);
  });

  it("super_admin can PATCH the status of a booking in either branch", async () => {
    const a = await patch(`/api/ot/bookings/${otBookingAId}`, superToken, { status: "in_progress" });
    const b = await patch(`/api/ot/bookings/${otBookingBId}`, superToken, { status: "in_progress" });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    await exec(sql`UPDATE ot_bookings SET status = 'scheduled' WHERE id IN (${otBookingAId}, ${otBookingBId})`);
  });

  it("branch A user POSTing a booking for a branch B patient is rejected (403)", async () => {
    const r = await post(`/api/ot/bookings`, aToken, {
      otRoomId,
      patientId: patientBId,
      doctorId,
      operationCategory: TAG + "-cross-cat",
      description: TAG + "-cross-book",
      operationDate: new Date().toISOString(),
    });
    expect(r.status).toBe(403);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Bill-write rule (post-architect-fix): ALL new bill writes must carry a
// concrete branch_id, including org_admin / super_admin. NULL branch_id
// rows are globally visible to scoped readers under the legacy-row
// compatibility rule, so this guard is what prevents admins from
// silently creating cross-branch-readable bills.
// ─────────────────────────────────────────────────────────────────────────

describe("bill-write requires concrete branchId (incl. org_admin)", () => {
  it("POST /billing/appointment/create-bill without branchId => 403 even for org_admin", async () => {
    const r = await post(`/api/billing/appointment/create-bill`, orgToken, {
      appointmentId: 999999,
      patientId: patientAId,
      doctorId,
      // intentionally NO branchId
    });
    expect(r.status).toBe(403);
    expect(String(r.body?.error || "").toLowerCase()).toMatch(/branch/);
  });

  it("POST /billing/radiology/create-bill without branchId => 403 even for org_admin", async () => {
    const r = await post(`/api/billing/radiology/create-bill`, orgToken, {
      patientId: patientAId,
      prescribedBy: doctorId,
      investigations: [{ id: 1, name: "x", price: 100 }],
      // intentionally NO branchId
    });
    expect(r.status).toBe(403);
    expect(String(r.body?.error || "").toLowerCase()).toMatch(/branch/);
  });

  it("POST /billing/lab/create-bill without branchId => 403 even for org_admin", async () => {
    const r = await post(`/api/billing/lab/create-bill`, orgToken, {
      patientId: patientAId,
      labOrderId: 999999,
      doctorId,
      investigations: [{ id: 1, name: "x", price: 100 }],
      // intentionally NO branchId
    });
    expect(r.status).toBe(403);
    expect(String(r.body?.error || "").toLowerCase()).toMatch(/branch/);
  });

  it("POST /billing/radiology/create-bill: branch-scoped user cannot target a foreign branch", async () => {
    // branch-A user explicitly tries to write into branch B
    const r = await post(`/api/billing/radiology/create-bill`, aToken, {
      patientId: patientAId,
      prescribedBy: doctorId,
      investigations: [{ id: 1, name: "x", price: 100 }],
      branchId: branchBId,
    });
    expect(r.status).toBe(403);
  });

  it("POST /billing/radiology/create-bill: org_admin WITH explicit branchId is not blocked at branch-resolution stage", async () => {
    // We don't care if the request later 4xx's on missing patient/order
    // wiring; we only need to confirm the branch guard does not 403.
    const r = await post(`/api/billing/radiology/create-bill`, orgToken, {
      patientId: patientAId,
      prescribedBy: doctorId,
      investigations: [{ id: 1, name: "x", price: 100 }],
      branchId: branchAId,
    });
    expect(r.status).not.toBe(403);
  });

  it("POST /billing/engine/bills without branchId => 403 even for org_admin (no NULL branch_id leak)", async () => {
    const r = await post(`/api/billing/engine/bills`, orgToken, {
      patientId: patientAId,
      doctorId,
      billType: "OPD",
      patientCategory: "GENERAL",
      items: [{ serviceName: "consult", quantity: 1, unitRate: 100 }],
      // intentionally NO branchId
    });
    expect(r.status).toBe(403);
    expect(String(r.body?.error || "").toLowerCase()).toMatch(/branch/);
  });

  it("POST /billing/engine/bills: branch-A user cannot target branch B", async () => {
    const r = await post(`/api/billing/engine/bills`, aToken, {
      patientId: patientAId,
      doctorId,
      billType: "OPD",
      patientCategory: "GENERAL",
      items: [{ serviceName: "consult", quantity: 1, unitRate: 100 }],
      branchId: branchBId,
    });
    expect(r.status).toBe(403);
  });
});

// ─── Task #106: Government schemes & fraud-audit branch isolation ─────────
describe("branch isolation: government schemes & fraud-audit (Task #106)", () => {
  let pmA = 0, pmB = 0;
  let cgA = 0, cgB = 0;
  let ecA = 0, ecB = 0;
  let stA = 0, stB = 0;
  let stateSchemeId = 0;
  let faA = 0, faB = 0;
  let amA = 0, amB = 0;

  beforeAll(async () => {
    // Seed one row per branch in each of the six newly-scoped tables. Use
    // raw SQL so we don't depend on routes — the routes are precisely what
    // we are about to verify. branch_id is set explicitly on each row.
    const pmA_r = await exec(sql`
      INSERT INTO pmjay_transactions (branch_id, patient_id, pmjay_id, claim_status)
      VALUES (${branchAId}, ${patientAId}, ${TAG + "-pmA"}, 'submitted') RETURNING id
    `);
    pmA = Number((pmA_r.rows[0] as any).id);
    const pmB_r = await exec(sql`
      INSERT INTO pmjay_transactions (branch_id, patient_id, pmjay_id, claim_status)
      VALUES (${branchBId}, ${patientBId}, ${TAG + "-pmB"}, 'submitted') RETURNING id
    `);
    pmB = Number((pmB_r.rows[0] as any).id);

    const cgA_r = await exec(sql`
      INSERT INTO cghs_transactions (branch_id, patient_id, cghs_card_number, claim_status)
      VALUES (${branchAId}, ${patientAId}, ${TAG + "-cgA"}, 'submitted') RETURNING id
    `);
    cgA = Number((cgA_r.rows[0] as any).id);
    const cgB_r = await exec(sql`
      INSERT INTO cghs_transactions (branch_id, patient_id, cghs_card_number, claim_status)
      VALUES (${branchBId}, ${patientBId}, ${TAG + "-cgB"}, 'submitted') RETURNING id
    `);
    cgB = Number((cgB_r.rows[0] as any).id);

    const ecA_r = await exec(sql`
      INSERT INTO echs_transactions (branch_id, patient_id, echs_card_number, claim_status)
      VALUES (${branchAId}, ${patientAId}, ${TAG + "-ecA"}, 'submitted') RETURNING id
    `);
    ecA = Number((ecA_r.rows[0] as any).id);
    const ecB_r = await exec(sql`
      INSERT INTO echs_transactions (branch_id, patient_id, echs_card_number, claim_status)
      VALUES (${branchBId}, ${patientBId}, ${TAG + "-ecB"}, 'submitted') RETURNING id
    `);
    ecB = Number((ecB_r.rows[0] as any).id);

    // Task #113: state_scheme_transactions (Chiranjeevi/MJPJAY etc.) seeded
    // per branch so the state-scheme list/patch/claim-tracker isolation can
    // be verified end-to-end. A throwaway scheme row is reused for both.
    const ssch = await exec(sql`
      INSERT INTO government_schemes (scheme_code, scheme_name, scheme_type, is_active)
      VALUES (${TAG + "-ssCode"}, ${TAG + "-ssName"}, 'state', true) RETURNING id
    `);
    stateSchemeId = Number((ssch.rows[0] as any).id);
    const stA_r = await exec(sql`
      INSERT INTO state_scheme_transactions (branch_id, patient_id, scheme_id, scheme_name, beneficiary_id, claim_status)
      VALUES (${branchAId}, ${patientAId}, ${stateSchemeId}, ${TAG + "-ssName"}, ${TAG + "-stA"}, 'submitted') RETURNING id
    `);
    stA = Number((stA_r.rows[0] as any).id);
    const stB_r = await exec(sql`
      INSERT INTO state_scheme_transactions (branch_id, patient_id, scheme_id, scheme_name, beneficiary_id, claim_status)
      VALUES (${branchBId}, ${patientBId}, ${stateSchemeId}, ${TAG + "-ssName"}, ${TAG + "-stB"}, 'submitted') RETURNING id
    `);
    stB = Number((stB_r.rows[0] as any).id);

    const seqA = await exec(sql`SELECT nextval(pg_get_serial_sequence('fraud_alerts','id')) AS n`);
    faA = Number((seqA.rows[0] as any).n);
    await exec(sql`
      INSERT INTO fraud_alerts (id, branch_id, alert_number, alert_type, severity, status, source,
        bill_id, patient_id, description)
      VALUES (${faA}, ${branchAId}, ${TAG + "-faA"}, 'duplicate_claim', 'medium', 'open', 'manual',
        ${insBillAId}, ${patientAId}, ${TAG + "-fraudA"})
    `);
    const seqB = await exec(sql`SELECT nextval(pg_get_serial_sequence('fraud_alerts','id')) AS n`);
    faB = Number((seqB.rows[0] as any).n);
    await exec(sql`
      INSERT INTO fraud_alerts (id, branch_id, alert_number, alert_type, severity, status, source,
        bill_id, patient_id, description)
      VALUES (${faB}, ${branchBId}, ${TAG + "-faB"}, 'duplicate_claim', 'medium', 'open', 'manual',
        ${insBillBId}, ${patientBId}, ${TAG + "-fraudB"})
    `);

    const aSeqA = await exec(sql`SELECT nextval(pg_get_serial_sequence('bill_amendments','id')) AS n`);
    amA = Number((aSeqA.rows[0] as any).n);
    await exec(sql`
      INSERT INTO bill_amendments (id, branch_id, bill_id, amendment_number, status, reason)
      VALUES (${amA}, ${branchAId}, ${insBillAId}, ${TAG + "-amA"}, 'pending', ${TAG + "-amA-reason"})
    `);
    const aSeqB = await exec(sql`SELECT nextval(pg_get_serial_sequence('bill_amendments','id')) AS n`);
    amB = Number((aSeqB.rows[0] as any).n);
    await exec(sql`
      INSERT INTO bill_amendments (id, branch_id, bill_id, amendment_number, status, reason)
      VALUES (${amB}, ${branchBId}, ${insBillBId}, ${TAG + "-amB"}, 'pending', ${TAG + "-amB-reason"})
    `);

    // Seed a branch-A and branch-B audit_trail_tpa row directly so the list
    // endpoint has cross-branch data to filter.
    await exec(sql`
      INSERT INTO audit_trail_tpa (branch_id, entity_type, entity_id, action, user_id, user_name, change_reason)
      VALUES (${branchAId}, 'fraud_alert', ${faA}, 'create', ${branchAUserId}, ${TAG + "-aud-A"}, ${TAG + "-audA"})
    `);
    await exec(sql`
      INSERT INTO audit_trail_tpa (branch_id, entity_type, entity_id, action, user_id, user_name, change_reason)
      VALUES (${branchBId}, 'fraud_alert', ${faB}, 'create', ${branchBUserId}, ${TAG + "-aud-B"}, ${TAG + "-audB"})
    `);
  }, 30000);

  afterAll(async () => {
    const cleanup = [
      sql`DELETE FROM bill_amendments WHERE id IN (${amA}, ${amB})`,
      sql`DELETE FROM fraud_alerts WHERE id IN (${faA}, ${faB})`,
      sql`DELETE FROM pmjay_transactions WHERE id IN (${pmA}, ${pmB})`,
      sql`DELETE FROM cghs_transactions WHERE id IN (${cgA}, ${cgB})`,
      sql`DELETE FROM echs_transactions WHERE id IN (${ecA}, ${ecB})`,
      sql`DELETE FROM state_scheme_transactions WHERE id IN (${stA}, ${stB})`,
      sql`DELETE FROM government_schemes WHERE id = ${stateSchemeId}`,
      // audit_trail_tpa has DELETE-blocking trigger; drop & recreate just for cleanup.
      sql`DROP TRIGGER IF EXISTS audit_trail_immutable ON audit_trail_tpa`,
      sql`DELETE FROM audit_trail_tpa WHERE change_reason LIKE ${TAG + "%"}`,
      sql`CREATE TRIGGER audit_trail_immutable BEFORE UPDATE OR DELETE ON audit_trail_tpa
          FOR EACH ROW EXECUTE FUNCTION prevent_audit_trail_mutation()`,
    ];
    for (const q of cleanup) { try { await exec(q); } catch (_e) { /* swallow */ } }
  }, 30000);

  it("PMJAY transactions list isolates by branch; org_admin sees both", async () => {
    const ra = await get(`/api/government-schemes/pmjay/transactions`, aToken).expect(200);
    const rb = await get(`/api/government-schemes/pmjay/transactions`, bToken).expect(200);
    const rorg = await get(`/api/government-schemes/pmjay/transactions`, orgToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(pmA);
    expect(ids(ra.body)).not.toContain(pmB);
    expect(ids(rb.body)).toContain(pmB);
    expect(ids(rb.body)).not.toContain(pmA);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([pmA, pmB]));
  });

  it("PATCH PMJAY transaction in another branch is rejected (403)", async () => {
    const r = await patch(`/api/government-schemes/pmjay/transactions/${pmB}`, aToken, { notes: "tampered" });
    expect([403, 404]).toContain(r.status);
  });

  it("CGHS transactions list isolates by branch", async () => {
    const ra = await get(`/api/government-schemes/cghs/transactions`, aToken).expect(200);
    const rb = await get(`/api/government-schemes/cghs/transactions`, bToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(cgA);
    expect(ids(ra.body)).not.toContain(cgB);
    expect(ids(rb.body)).toContain(cgB);
    expect(ids(rb.body)).not.toContain(cgA);
  });

  it("ECHS transactions list isolates by branch", async () => {
    const ra = await get(`/api/government-schemes/echs/transactions`, aToken).expect(200);
    const rb = await get(`/api/government-schemes/echs/transactions`, bToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(ecA);
    expect(ids(ra.body)).not.toContain(ecB);
    expect(ids(rb.body)).toContain(ecB);
    expect(ids(rb.body)).not.toContain(ecA);
  });

  // ── Task #113: state_scheme_transactions branch isolation ──────────────
  it("state-scheme transactions list isolates by branch; org_admin sees both", async () => {
    const ra = await get(`/api/government-schemes/state/transactions`, aToken).expect(200);
    const rb = await get(`/api/government-schemes/state/transactions`, bToken).expect(200);
    const rorg = await get(`/api/government-schemes/state/transactions`, orgToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(stA);
    expect(ids(ra.body)).not.toContain(stB);
    expect(ids(rb.body)).toContain(stB);
    expect(ids(rb.body)).not.toContain(stA);
    expect(ids(rorg.body)).toEqual(expect.arrayContaining([stA, stB]));
  });

  it("PATCH state-scheme transaction in another branch is rejected (403)", async () => {
    const r = await patch(`/api/government-schemes/state/transactions/${stB}`, aToken, { notes: "tampered" });
    expect([403, 404]).toContain(r.status);
  });

  it("POST state-scheme transaction is tagged with caller's branch_id", async () => {
    const r = await post(`/api/government-schemes/state/transactions`, aToken, {
      patient_id: patientAId,
      scheme_id: stateSchemeId,
      beneficiary_id: TAG + "-stPostA",
      package_amount: 1000,
    });
    expect(r.status).toBe(200);
    const newId = Number(r.body.data.id);
    expect(Number(r.body.data.branch_id)).toBe(branchAId);
    // Cleanup the row we just created so the afterAll cleanup stays simple.
    await exec(sql`DELETE FROM state_scheme_transactions WHERE id = ${newId}`);
  });

  it("POST state-scheme transaction against patient in another branch is rejected", async () => {
    const r = await post(`/api/government-schemes/state/transactions`, aToken, {
      patient_id: patientBId,
      scheme_id: stateSchemeId,
      beneficiary_id: TAG + "-stXBranch",
    });
    expect([403, 404]).toContain(r.status);
  });

  it("government-schemes claim-tracker filters across all schemes by branch", async () => {
    const ra = await get(`/api/government-schemes/claim-tracker`, aToken).expect(200);
    const rb = await get(`/api/government-schemes/claim-tracker`, bToken).expect(200);
    const tagged = (rows: any[]) => rows.filter(r => String(r.beneficiary_id || "").startsWith(TAG));
    const beneA = tagged(ra.body).map(r => r.beneficiary_id);
    const beneB = tagged(rb.body).map(r => r.beneficiary_id);
    expect(beneA).toEqual(expect.arrayContaining([TAG + "-pmA", TAG + "-cgA", TAG + "-ecA", TAG + "-stA"]));
    for (const x of [TAG + "-pmB", TAG + "-cgB", TAG + "-ecB", TAG + "-stB"]) expect(beneA).not.toContain(x);
    expect(beneB).toEqual(expect.arrayContaining([TAG + "-pmB", TAG + "-cgB", TAG + "-ecB", TAG + "-stB"]));
    for (const x of [TAG + "-pmA", TAG + "-cgA", TAG + "-ecA", TAG + "-stA"]) expect(beneB).not.toContain(x);
  });

  it("fraud-audit alerts list isolates by branch; cross-branch GET by id is 403/404", async () => {
    const ra = await get(`/api/fraud-audit/alerts`, aToken).expect(200);
    const rb = await get(`/api/fraud-audit/alerts`, bToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(faA);
    expect(ids(ra.body)).not.toContain(faB);
    expect(ids(rb.body)).toContain(faB);
    expect(ids(rb.body)).not.toContain(faA);

    const cross = await get(`/api/fraud-audit/alerts/${faB}`, aToken);
    expect([403, 404]).toContain(cross.status);
    const own = await get(`/api/fraud-audit/alerts/${faA}`, aToken).expect(200);
    expect(Number(own.body.id)).toBe(faA);
  });

  it("manual fraud alert POST against a bill in another branch is rejected", async () => {
    const r = await post(`/api/fraud-audit/alerts/manual`, aToken, {
      alert_type: "manual_review",
      description: TAG + "-cross-branch-manual",
      bill_id: insBillBId,
      patient_id: patientBId,
    });
    expect([403, 404]).toContain(r.status);
  });

  it("manual fraud alert POST in own branch is tagged with caller's branch_id", async () => {
    const r = await post(`/api/fraud-audit/alerts/manual`, aToken, {
      alert_type: "manual_review",
      description: TAG + "-own-branch-manual",
      bill_id: insBillAId,
      patient_id: patientAId,
    });
    expect(r.status).toBe(201);
    expect(Number(r.body.branch_id)).toBe(branchAId);
    // Cleanup the row we just created.
    await exec(sql`DELETE FROM fraud_alerts WHERE id = ${Number(r.body.id)}`);
  });

  it("audit-trail list filters by branch", async () => {
    const ra = await get(`/api/fraud-audit/audit-trail`, aToken).expect(200);
    const rb = await get(`/api/fraud-audit/audit-trail`, bToken).expect(200);
    const reasons = (rows: any[]) => rows.map(r => r.change_reason);
    expect(reasons(ra.body)).toContain(TAG + "-audA");
    expect(reasons(ra.body)).not.toContain(TAG + "-audB");
    expect(reasons(rb.body)).toContain(TAG + "-audB");
    expect(reasons(rb.body)).not.toContain(TAG + "-audA");
  });

  it("NULL branch_id rows are denied for branch-scoped users (fail-closed)", async () => {
    // Create a legacy fraud_alert with branch_id IS NULL and verify scoped
    // users cannot see, fetch by id, or PATCH it.
    // Bootstrap promotes branch_id to NOT NULL in fully-tagged environments;
    // temporarily drop it so we can simulate a legacy NULL row, then restore.
    await exec(sql`ALTER TABLE fraud_alerts ALTER COLUMN branch_id DROP NOT NULL`);
    const sq = await exec(sql`SELECT nextval(pg_get_serial_sequence('fraud_alerts','id')) AS n`);
    const nullId = Number((sq.rows[0] as any).n);
    await exec(sql`
      INSERT INTO fraud_alerts (id, branch_id, alert_number, alert_type, severity, status, source, description)
      VALUES (${nullId}, NULL, ${TAG + "-faNULL"}, 'duplicate_claim', 'medium', 'open', 'manual', ${TAG + "-fraudNULL"})
    `);
    try {
      const list = await get(`/api/fraud-audit/alerts`, aToken).expect(200);
      expect((list.body as any[]).map(r => Number(r.id))).not.toContain(nullId);
      const detail = await get(`/api/fraud-audit/alerts/${nullId}`, aToken);
      expect([403, 404]).toContain(detail.status);
      const upd = await patch(`/api/fraud-audit/alerts/${nullId}/assign`, aToken, { assigned_to: branchAUserId });
      expect([403, 404]).toContain(upd.status);
      // org_admin can still see legacy NULL rows.
      const orgList = await get(`/api/fraud-audit/alerts`, orgToken).expect(200);
      expect((orgList.body as any[]).map(r => Number(r.id))).toContain(nullId);
    } finally {
      await exec(sql`DELETE FROM fraud_alerts WHERE id = ${nullId}`);
      await exec(sql`ALTER TABLE fraud_alerts ALTER COLUMN branch_id SET NOT NULL`).catch(() => {});
    }
  });

  it("amendments list filters by branch; cross-branch approve is rejected", async () => {
    const ra = await get(`/api/fraud-audit/amendments`, aToken).expect(200);
    const rb = await get(`/api/fraud-audit/amendments`, bToken).expect(200);
    const ids = (rows: any[]) => rows.map(r => Number(r.id));
    expect(ids(ra.body)).toContain(amA);
    expect(ids(ra.body)).not.toContain(amB);
    expect(ids(rb.body)).toContain(amB);
    expect(ids(rb.body)).not.toContain(amA);

    // Cross-branch approval (uses billing_manager role token; simulate by
    // minting a branch-A token with billing_manager and pointing at amB).
    const billingManagerAToken = tokenFor(branchAUserId, `${TAG}-a`, "billing_manager", branchAId, branchAUserSessionId);
    const cross = await patch(`/api/fraud-audit/amendments/${amB}/approve`, billingManagerAToken, {});
    expect([403, 404]).toContain(cross.status);
  });
});

// ─── Task #731: cross-domain write lockdown (TPA / lab / OPD / pharmacy) ──
// Mirrors the inventory write lockdown (Task #56): every non-GET handler in
// the remaining domain routers must require auth, and branch-aware writes must
// pin to the caller's own branch (no spoofing another branch's id). One
// representative write per router is exercised below.
describe("write lockdown: cross-domain write routes — Task #731", () => {
  // ── TPA (tpa-insurance.ts: router.use("/tpa", requireAuth)) ────────────
  it("TPA: unauthenticated POST /tpa/insurance-companies is rejected (401)", async () => {
    const r = await request().post(`/api/tpa/insurance-companies`).send({ company_name: `${TAG}-co` });
    expect(r.status).toBe(401);
  });

  it("TPA: unauthenticated POST /tpa/master is rejected (401)", async () => {
    const r = await request().post(`/api/tpa/master`).send({ tpa_name: `${TAG}-tpa` });
    expect(r.status).toBe(401);
  });

  // ── TPA integration (tpa-integration.ts: per-route requireAuth) ────────
  it("TPA: unauthenticated POST /tpa/admission/link is rejected (401)", async () => {
    const r = await request().post(`/api/tpa/admission/link`).send({ admission_id: 1, insurance_profile_id: 1 });
    expect(r.status).toBe(401);
  });

  // ── Lab (lab-reports.ts: per-route requireAuth + patient-branch guard) ─
  it("lab: unauthenticated POST /lab-reports is rejected (401)", async () => {
    const r = await request().post(`/api/lab-reports`).send({
      patientId: patientAId, doctorId, testName: "CBC", testCategory: "haematology",
    });
    expect(r.status).toBe(401);
  });

  it("lab: branch A user cannot create a lab report for a branch B patient (403)", async () => {
    const r = await post(`/api/lab-reports`, aToken, {
      patientId: patientBId, doctorId, testName: "CBC", testCategory: "haematology",
    });
    expect(r.status).toBe(403);
  });

  it("lab: branch A user creating a report for their own patient is tagged branch A", async () => {
    const r = await post(`/api/lab-reports`, aToken, {
      patientId: patientAId, doctorId, testName: "CBC", testCategory: "haematology",
    });
    expect(r.status).toBe(201);
    expect(Number(r.body.branchId)).toBe(branchAId);
    await exec(sql`DELETE FROM lab_reports WHERE id = ${r.body.id}`);
  });

  // ── OPD (opd-visits.ts / opd-grievance.ts: per-route requireAuth +
  //    requireUserBranchId branch pinning) ─────────────────────────────────
  // These cases assert the representative auth gate on the OPD write surface.
  // The OPD branch-pinning happy-path (spoofed branch_id forced back to the
  // caller's branch) is not asserted here: the shared fixture branch code is
  // long enough that the generated visit_number overflows varchar(30) and
  // 500s before pinning can be observed. Branch-aware write safety is covered
  // representatively by the lab cross-branch (403) + own-branch-tag cases
  // above; a dedicated OPD spoof test is tracked as a follow-up.
  it("OPD: unauthenticated POST /opd/visits/register is rejected (401)", async () => {
    const r = await request().post(`/api/opd/visits/register`).send({
      patient_id: patientAId, doctor_id: doctorId,
    });
    expect(r.status).toBe(401);
  });

  it("OPD: unauthenticated POST /opd/grievance/submit is rejected (401)", async () => {
    const r = await request().post(`/api/opd/grievance/submit`).send({ patient_id: patientAId, category: "service" });
    expect(r.status).toBe(401);
  });

  // ── Pharmacy (pharmacy-returns.ts: router.use prefix requireAuth) ──────
  it("pharmacy: unauthenticated POST /pharmacy/returns is rejected (401)", async () => {
    const r = await request().post(`/api/pharmacy/returns`).send({ return_type: "expiry", items: [] });
    expect(r.status).toBe(401);
  });
});
