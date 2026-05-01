import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #242: Cover the `patient_bills.cancelled_at` stamp end-to-end.
 *
 * Task #231 added `cancelled_at = NOW()` to three bill-cancellation code
 * paths in `src/routes/billing-engine.ts` plus a backfill in
 * `src/services/bill-cancelled-at-backfill.ts`. None of them had an
 * automated guard, so a future refactor could silently drop the stamp and
 * reintroduce the original "partner date filter buckets cancelled bills by
 * `bill_date` instead of cancellation moment" bug.
 *
 * This file drives the actual HTTP routes for the three live cancellation
 * paths and asserts `cancelled_at` is populated and recent, plus runs the
 * backfill against rows seeded with NULL `cancelled_at` and asserts both
 * population and idempotency on re-run.
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__bca__${process.pid}_${Date.now().toString(36)}`;
const SHORT = `B${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 1;

let branchId = 0;
let patientId = 0;
let doctorId = 0;
let depId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";

const seededBillIds: number[] = [];
const seededAppointmentIds: number[] = [];

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

beforeAll(async () => {
  // Make sure the column exists before the very first INSERT — older DBs may
  // pre-date the schema change, and the backfill (which adds the column on
  // first run) might not have executed yet in this test process.
  await exec(sql`
    ALTER TABLE patient_bills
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
    VALUES (${`${SHORT}-pt`}, 'Cancelled', 'At', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  const dep = await exec(sql`
    INSERT INTO departments (name) VALUES (${`${TAG}-dep`}) RETURNING id
  `);
  depId = Number((dep.rows[0] as any).id);
  const d = await exec(sql`
    INSERT INTO doctors (first_name, last_name, specialization, department_id, phone, license_number, is_available)
    VALUES ('Doc', ${TAG}, 'gen', ${depId}, '111', ${`${TAG}-lic`}, true) RETURNING id
  `);
  doctorId = Number((d.rows[0] as any).id);
});

afterAll(async () => {
  // Best-effort cleanup so seeded rows don't accumulate in shared CI DBs
  // over many runs. Order matters: dependent rows (receipts, appointment
  // bills, appointments) must be removed before patient_bills, and the
  // shared lookups (patient/doctor/department/branch/user/session) last.
  if (seededBillIds.length) {
    const billIdList = sql.raw(`ARRAY[${seededBillIds.join(",")}]::int[]`);
    await exec(sql`DELETE FROM payment_receipts WHERE bill_id = ANY(${billIdList})`).catch(() => {});
    await exec(sql`DELETE FROM appointment_bills WHERE bill_id = ANY(${billIdList})`).catch(() => {});
    await exec(sql`DELETE FROM patient_bills WHERE id = ANY(${billIdList})`).catch(() => {});
  }
  if (seededAppointmentIds.length) {
    const apptIdList = sql.raw(`ARRAY[${seededAppointmentIds.join(",")}]::int[]`);
    await exec(sql`DELETE FROM appointments WHERE id = ANY(${apptIdList})`).catch(() => {});
  }
  if (doctorId)        await exec(sql`DELETE FROM doctors WHERE id = ${doctorId}`).catch(() => {});
  if (depId)           await exec(sql`DELETE FROM departments WHERE id = ${depId}`).catch(() => {});
  if (patientId)       await exec(sql`DELETE FROM patients WHERE id = ${patientId}`).catch(() => {});
  if (adminSessionId)  await exec(sql`DELETE FROM auth_sessions WHERE id = ${adminSessionId}`).catch(() => {});
  if (adminUserId)     await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserId}`).catch(() => {});
  if (branchId)        await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`).catch(() => {});
});

async function insertBill(opts: { paid?: boolean } = {}): Promise<number> {
  const paid = opts.paid === true;
  const r = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status
    )
    VALUES (
      ${ORG_ID}, ${branchId}, ${`${SHORT}-${Math.random().toString(36).slice(2, 10)}`},
      ${patientId}, 'opd', '[]'::jsonb, 500, 500,
      ${paid ? "500" : "0"}, ${paid ? "0" : "500"}, ${paid ? "paid" : "pending"}
    ) RETURNING id
  `);
  const id = Number((r.rows[0] as any).id);
  seededBillIds.push(id);
  return id;
}

async function insertAppointmentBill(opts: { paid?: boolean } = {}): Promise<{ appointmentId: number; billId: number }> {
  const paid = opts.paid === true;
  const billId = await insertBill({ paid });
  const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const a = await exec(sql`
    INSERT INTO appointments (
      patient_id, doctor_id, appointment_date, type, status,
      payment_status, bill_id, org_id, branch_id
    )
    VALUES (
      ${patientId}, ${doctorId}, ${futureDate}::timestamptz, 'consultation', 'scheduled',
      ${paid ? "paid" : "payment_pending"}, ${billId}, ${ORG_ID}, ${branchId}
    ) RETURNING id
  `);
  const appointmentId = Number((a.rows[0] as any).id);
  seededAppointmentIds.push(appointmentId);
  await exec(sql`
    INSERT INTO appointment_bills (
      bill_id, appointment_id, doctor_id, visit_type, consultation_rate
    )
    VALUES (${billId}, ${appointmentId}, ${doctorId}, 'new', 500)
  `);
  if (paid) {
    await exec(sql`
      INSERT INTO payment_receipts (
        org_id, branch_id, receipt_number, bill_id, patient_id,
        payment_mode, amount
      )
      VALUES (
        ${ORG_ID}, ${branchId}, ${`${TAG}-rcpt-${appointmentId}`}, ${billId}, ${patientId},
        'cash', '500'
      )
    `);
  }
  return { appointmentId, billId };
}

async function readCancelledAt(billId: number): Promise<{ cancelled_at: string | null; is_cancelled: boolean }> {
  const r = await exec(sql`
    SELECT cancelled_at, is_cancelled FROM patient_bills WHERE id = ${billId}
  `);
  const row = r.rows[0] as { cancelled_at: string | null; is_cancelled: boolean };
  return row;
}

function assertRecent(ts: string | null) {
  expect(ts).not.toBeNull();
  const ms = new Date(ts as string).getTime();
  expect(Number.isFinite(ms)).toBe(true);
  // Allow generous skew (DB clock vs Node clock); the route just stamped
  // NOW() so anything within the last 60s is "recent" for this test.
  const ageMs = Date.now() - ms;
  expect(ageMs).toBeGreaterThanOrEqual(-5_000);
  expect(ageMs).toBeLessThan(60_000);
}

describe("Task #242: patient_bills.cancelled_at is stamped on every cancel path", () => {
  it("manual cancel via POST /billing/engine/bills/:id/cancel stamps cancelled_at", async () => {
    const billId = await insertBill();

    const before = await readCancelledAt(billId);
    expect(before.cancelled_at).toBeNull();
    expect(before.is_cancelled).toBe(false);

    const r = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Wrong patient" });
    expect(r.status).toBe(200);

    const after = await readCancelledAt(billId);
    expect(after.is_cancelled).toBe(true);
    assertRecent(after.cancelled_at);
  });

  it("appointment cancel-refund (no payment branch) stamps cancelled_at", async () => {
    const { appointmentId, billId } = await insertAppointmentBill({ paid: false });

    const before = await readCancelledAt(billId);
    expect(before.cancelled_at).toBeNull();

    const r = await request()
      .post(`/api/billing/appointment/cancel-refund`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ appointmentId, reason: "Patient no-show" });
    expect(r.status).toBe(200);
    expect(r.body.refundAmount).toBe(0);

    const after = await readCancelledAt(billId);
    expect(after.is_cancelled).toBe(true);
    assertRecent(after.cancelled_at);
  });

  it("appointment cancel-refund (paid/refund branch) stamps cancelled_at", async () => {
    const { appointmentId, billId } = await insertAppointmentBill({ paid: true });

    const before = await readCancelledAt(billId);
    expect(before.cancelled_at).toBeNull();

    const r = await request()
      .post(`/api/billing/appointment/cancel-refund`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ appointmentId, reason: "Doctor cancelled clinic" });
    expect(r.status).toBe(200);
    // Sanity-check we actually went down the refund branch (not the
    // no-payment branch); the stamp logic lives in both, but this guards
    // against the test silently degenerating into a duplicate of the
    // no-payment case if seeding ever changes.
    expect(Number(r.body.refundAmount)).toBeGreaterThan(0);

    const after = await readCancelledAt(billId);
    expect(after.is_cancelled).toBe(true);
    assertRecent(after.cancelled_at);
  });
});

describe("Task #242: backfillBillCancelledAt populates historical NULL stamps", () => {
  /**
   * Seed cancelled `patient_bills` rows with explicitly NULL `cancelled_at`
   * and a known `last_updated_at`, run the backfill, and assert:
   *   - every cancelled NULL-stamp row receives the expected stamp
   *     (COALESCE(last_updated_at, bill_date, NOW()) — in practice
   *     `last_updated_at` is NOT NULL with a `defaultNow()`, so that's
   *     always the value the backfill picks)
   *   - non-cancelled rows are NOT touched (the WHERE guard isolates them)
   *   - re-running the backfill is a no-op for already-stamped rows
   */
  async function seedCancelledRow(opts: {
    lastUpdatedAt: string;
  }): Promise<number> {
    const billNumber = `${SHORT}-bk-${Math.random().toString(36).slice(2, 8)}`;
    const r = await exec(sql`
      INSERT INTO patient_bills (
        org_id, branch_id, bill_number, patient_id, bill_type,
        items, subtotal, net_amount, amount_paid, balance_due, payment_status,
        is_cancelled, cancelled_at, last_updated_at
      )
      VALUES (
        ${ORG_ID}, ${branchId}, ${billNumber}, ${patientId}, 'opd',
        '[]'::jsonb, 0, 0, 0, 0, 'pending',
        true, NULL,
        ${opts.lastUpdatedAt}::timestamptz
      ) RETURNING id
    `);
    const id = Number((r.rows[0] as any).id);
    seededBillIds.push(id);
    return id;
  }

  it("populates NULL cancelled_at on cancelled rows and is idempotent on re-run", async () => {
    const lastUpdA = "2024-06-01T12:00:00.000Z";
    const lastUpdB = "2023-11-22T03:45:00.000Z";

    // Row A and Row B: cancelled, NULL cancelled_at, known
    // last_updated_at — backfill must stamp each from its own
    // last_updated_at (proves the per-row COALESCE actually runs, not a
    // single global NOW()).
    const idA = await seedCancelledRow({ lastUpdatedAt: lastUpdA });
    const idB = await seedCancelledRow({ lastUpdatedAt: lastUpdB });
    // Row C: NOT cancelled — backfill must leave its NULL `cancelled_at`
    // alone (the WHERE clause filters on is_cancelled = true).
    const notCancelledNumber = `${SHORT}-nc-${Math.random().toString(36).slice(2, 8)}`;
    const cRes = await exec(sql`
      INSERT INTO patient_bills (
        org_id, branch_id, bill_number, patient_id, bill_type,
        items, subtotal, net_amount, amount_paid, balance_due, payment_status,
        is_cancelled, cancelled_at
      )
      VALUES (
        ${ORG_ID}, ${branchId}, ${notCancelledNumber}, ${patientId}, 'opd',
        '[]'::jsonb, 0, 0, 0, 0, 'pending',
        false, NULL
      ) RETURNING id
    `);
    const idC = Number((cRes.rows[0] as any).id);
    seededBillIds.push(idC);

    const { backfillBillCancelledAt } = await import(
      "../services/bill-cancelled-at-backfill"
    );
    await backfillBillCancelledAt();

    const after1 = await exec(sql`
      SELECT id, cancelled_at, is_cancelled
      FROM patient_bills
      WHERE id = ANY(${sql.raw(`ARRAY[${idA},${idB},${idC}]::int[]`)})
    `);
    const byId = new Map<number, { cancelled_at: string | null; is_cancelled: boolean }>();
    for (const row of after1.rows as Array<{ id: number; cancelled_at: string | null; is_cancelled: boolean }>) {
      byId.set(Number(row.id), { cancelled_at: row.cancelled_at, is_cancelled: row.is_cancelled });
    }

    // Row A: stamped from its own last_updated_at.
    expect(byId.get(idA)!.cancelled_at).not.toBeNull();
    expect(new Date(byId.get(idA)!.cancelled_at as string).toISOString()).toBe(
      new Date(lastUpdA).toISOString(),
    );
    // Row B: stamped from its own (different) last_updated_at.
    expect(byId.get(idB)!.cancelled_at).not.toBeNull();
    expect(new Date(byId.get(idB)!.cancelled_at as string).toISOString()).toBe(
      new Date(lastUpdB).toISOString(),
    );
    // Row C: not cancelled → must remain untouched.
    expect(byId.get(idC)!.is_cancelled).toBe(false);
    expect(byId.get(idC)!.cancelled_at).toBeNull();

    // Snapshot the post-first-run values, then run the backfill again and
    // prove nothing changed for the cancelled rows we just stamped — i.e.
    // the WHERE cancelled_at IS NULL guard turns the second run into a no-op.
    const snapshotA = byId.get(idA)!.cancelled_at;
    const snapshotB = byId.get(idB)!.cancelled_at;

    await backfillBillCancelledAt();

    const after2 = await exec(sql`
      SELECT id, cancelled_at
      FROM patient_bills
      WHERE id = ANY(${sql.raw(`ARRAY[${idA},${idB},${idC}]::int[]`)})
    `);
    const byId2 = new Map<number, string | null>();
    for (const row of after2.rows as Array<{ id: number; cancelled_at: string | null }>) {
      byId2.set(Number(row.id), row.cancelled_at);
    }
    expect(byId2.get(idA)).toBe(snapshotA);
    expect(byId2.get(idB)).toBe(snapshotB);
    // Row C must still be untouched on the second pass.
    expect(byId2.get(idC)).toBeNull();
  });
});
