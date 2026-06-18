import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #823: Cover the `ot_advance_requests.cancelled_at` stamp end-to-end.
 *
 * `POST /api/billing/ot/cancel`
 * (`src/routes/billing-engine.ts`, around line 2981) sets
 * `ot_advance_requests.cancelled_at = NOW()` and computes a refund percent
 * from hours-before-surgery. Neither the stamp nor the policy calculation had
 * an automated guard, so a future refactor could silently drop the timestamp
 * (breaking the OT cancellation audit trail / partner refund reports) or
 * mis-compute the refund without anybody noticing until production.
 *
 * This file drives the actual HTTP route and asserts:
 *   - `cancelled_at` is populated and recent after a cancel
 *   - `ot_slot_status` flips to 'cancelled'
 *   - the >48h-before-surgery branch yields a 100% refund (guards the policy
 *     calculation, not just the stamp)
 *   - the <=24h-before-surgery branch yields the 50% refund tier (a second
 *     policy branch) and still stamps `cancelled_at`
 *
 * `ot_advance_requests` is NOT part of the Drizzle schema (it is provisioned
 * out-of-band in production), so `drizzle-kit push` does not create it in the
 * CI test database. We create it here with the columns the route reads/writes
 * (mirrors `ot-cancel-refund-webhook.integration.test.ts`).
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__otca__${process.pid}_${Date.now().toString(36)}`;
const SHORT = `O${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 1;

let branchId = 0;
let patientId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";

const seededOtIds: number[] = [];

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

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

  // `ot_advance_requests` is not in the Drizzle schema; create the subset of
  // columns the cancel route reads/writes so the test DB has the table.
  await exec(sql`
    CREATE TABLE IF NOT EXISTS ot_advance_requests (
      id BIGSERIAL PRIMARY KEY,
      org_id BIGINT,
      branch_id BIGINT,
      patient_id BIGINT,
      ot_booking_id BIGINT,
      surgeon_id BIGINT,
      anaesthetist_id BIGINT,
      procedure_name TEXT,
      cpt_code TEXT,
      ot_id BIGINT,
      scheduled_date TIMESTAMPTZ,
      scheduled_time TEXT,
      expected_duration_mins INTEGER,
      surgery_advance_rule_id BIGINT,
      estimated_procedure_cost NUMERIC,
      advance_required NUMERIC,
      advance_received NUMERIC DEFAULT 0,
      advance_receipt_number TEXT,
      ot_slot_status TEXT,
      payment_deadline TIMESTAMPTZ,
      cancellation_reason TEXT,
      cancelled_at TIMESTAMPTZ,
      cancellation_policy_applied JSONB,
      refund_amount NUMERIC,
      refund_status TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  // Older test DBs may have the table without cancelled_at; be defensive.
  await exec(sql`
    ALTER TABLE ot_advance_requests
      ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ
  `);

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
    VALUES (${`${SHORT}-pt`}, 'Test', 'OtCancelledAt', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);
});

afterAll(async () => {
  if (seededOtIds.length) {
    const idList = sql.raw(`ARRAY[${seededOtIds.join(",")}]::bigint[]`);
    await exec(sql`DELETE FROM ot_advance_requests WHERE id = ANY(${idList})`).catch(() => {});
  }
  if (patientId)      await exec(sql`DELETE FROM patients WHERE id = ${patientId}`).catch(() => {});
  if (adminSessionId) await exec(sql`DELETE FROM auth_sessions WHERE id = ${adminSessionId}`).catch(() => {});
  if (adminUserId)    await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserId}`).catch(() => {});
  if (branchId)       await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`).catch(() => {});
});

/**
 * Insert an OT advance request scheduled `hoursAhead` from now. With no
 * surgery_advance_rule_id, the route falls back to the default policy:
 *   > 48h  → 100% refund
 *   > 24h  → 75%
 *   else   → 50%
 */
async function insertOtAdvance(opts: { hoursAhead: number; advanceReceived?: number }): Promise<number> {
  const advanceReceived = opts.advanceReceived ?? 0;
  const scheduled = new Date(Date.now() + opts.hoursAhead * 60 * 60 * 1000);
  const r = await exec(sql`
    INSERT INTO ot_advance_requests (
      org_id, branch_id, patient_id, surgeon_id, procedure_name, scheduled_date,
      estimated_procedure_cost, advance_required, advance_received,
      ot_slot_status, advance_receipt_number
    ) VALUES (
      ${ORG_ID}, ${branchId}, ${patientId}, ${999999}, 'Appendectomy', ${scheduled.toISOString()},
      ${"45000"}, ${"22500"}, ${String(advanceReceived)},
      ${advanceReceived > 0 ? "slot_blocked" : "pending_payment"},
      ${advanceReceived > 0 ? `ADV/${TAG}/${opts.hoursAhead}` : null}
    ) RETURNING id
  `);
  const id = Number((r.rows[0] as any).id);
  seededOtIds.push(id);
  return id;
}

async function readOt(id: number): Promise<{ cancelled_at: string | null; ot_slot_status: string; refund_amount: string | null }> {
  const r = await exec(sql`
    SELECT cancelled_at, ot_slot_status, refund_amount FROM ot_advance_requests WHERE id = ${id}
  `);
  return r.rows[0] as { cancelled_at: string | null; ot_slot_status: string; refund_amount: string | null };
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

describe("Task #823: ot_advance_requests.cancelled_at is stamped on cancel", () => {
  it("cancel >48h before surgery stamps cancelled_at and applies the 100% refund tier", async () => {
    // 72h ahead → default policy's >48h branch → 100% refund.
    const otId = await insertOtAdvance({ hoursAhead: 72, advanceReceived: 22500 });

    const before = await readOt(otId);
    expect(before.cancelled_at).toBeNull();
    expect(before.ot_slot_status).not.toBe("cancelled");

    const r = await request()
      .post(`/api/billing/ot/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ advanceRequestId: otId, cancellationReason: "Surgeon unavailable" });
    expect(r.status).toBe(200);
    // Guards the policy calculation, not just the stamp.
    expect(r.body.refundPercent).toBe(100);
    expect(Number(r.body.refundAmount)).toBe(22500);

    const after = await readOt(otId);
    expect(after.ot_slot_status).toBe("cancelled");
    assertRecent(after.cancelled_at);
    expect(Number(after.refund_amount)).toBe(22500);
  });

  it("cancel <=24h before surgery stamps cancelled_at and applies the 50% refund tier", async () => {
    // 6h ahead → default policy's else branch → 50% refund. A second policy
    // branch so the test guards the tiered calculation, not just one path.
    const otId = await insertOtAdvance({ hoursAhead: 6, advanceReceived: 22500 });

    const before = await readOt(otId);
    expect(before.cancelled_at).toBeNull();

    const r = await request()
      .post(`/api/billing/ot/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ advanceRequestId: otId, cancellationReason: "Late cancel" });
    expect(r.status).toBe(200);
    expect(r.body.refundPercent).toBe(50);
    expect(Number(r.body.refundAmount)).toBe(11250);

    const after = await readOt(otId);
    expect(after.ot_slot_status).toBe("cancelled");
    assertRecent(after.cancelled_at);
  });

  it("cancel with no advance received still stamps cancelled_at", async () => {
    const otId = await insertOtAdvance({ hoursAhead: 72, advanceReceived: 0 });

    const r = await request()
      .post(`/api/billing/ot/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ advanceRequestId: otId, cancellationReason: "Patient withdrew" });
    expect(r.status).toBe(200);

    const after = await readOt(otId);
    expect(after.ot_slot_status).toBe("cancelled");
    assertRecent(after.cancelled_at);
  });
});
