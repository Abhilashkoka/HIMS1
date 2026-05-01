import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { createApiKey } from "../services/public-api/api-keys";

/**
 * Task #241: Surface `cancelled_at` on partner-facing bill exports.
 *
 * Now that every cancellation path stamps `cancelled_at` (Task #231),
 * GET /api/v1/bills should return that timestamp alongside the
 * existing `cancelled_by` so partner reports can render a meaningful
 * "cancelled by / cancelled on" pair instead of misleadingly reusing
 * `bill_date` (which is when the bill was originally raised).
 *
 * Asserts:
 *   1. A freshly cancelled bill (cancelled_at = NOW) appears in the
 *      cancelled-on date window for "today" — i.e. the cancelled
 *      bucket is filtered by `cancelled_at`, not `bill_date`, even
 *      when `bill_date` is months in the past.
 *   2. The response carries `cancelled_at` (ISO timestamp) and
 *      `cancelled_by` (auth_users.id) on the cancelled row.
 *   3. Open (never-cancelled) rows still expose `cancelled_at: null`
 *      so partner CSV exporters can rely on the column always being
 *      present.
 */

const TAG = `__bcat__${process.pid}_${Date.now().toString(36)}`;
const ORG_ID = 1;

let app: any;
let request: any;

let branchId = 0;
let patientId = 0;
let cancellerUserId = 0;
let apiKey = "";
let apiKeyId = 0;
const seededBillIds: number[] = [];

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

async function insertBill(opts: {
  billDate: string;
  cancelledAt?: string | null;
  cancelledBy?: number | null;
  cancellationReason?: string | null;
  cancellationCategory?: string | null;
}): Promise<number> {
  const billNumber = `${TAG}-${seededBillIds.length}-${Math.random().toString(36).slice(2, 8)}`;
  const isCancelled = opts.cancelledAt != null;
  const r = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status,
      bill_date, is_cancelled, cancelled_at, cancelled_by,
      cancellation_reason, cancellation_category
    )
    VALUES (
      ${ORG_ID}, ${branchId}, ${billNumber}, ${patientId}, 'opd',
      '[]'::jsonb, 0, 0, 0, 0, 'pending',
      ${opts.billDate}::timestamptz, ${isCancelled},
      ${opts.cancelledAt ?? null}::timestamptz,
      ${opts.cancelledBy ?? null},
      ${opts.cancellationReason ?? null},
      ${opts.cancellationCategory ?? null}
    ) RETURNING id
  `);
  const id = Number((r.rows[0] as any).id);
  seededBillIds.push(id);
  return id;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Make sure cancellation columns are present (bootstrap normally
  // handles this, but tests can race ahead of it).
  await exec(sql`
    ALTER TABLE patient_bills
      ADD COLUMN IF NOT EXISTS cancellation_category varchar(30),
      ADD COLUMN IF NOT EXISTS cancellation_reason text,
      ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
      ADD COLUMN IF NOT EXISTS cancelled_by integer,
      ADD COLUMN IF NOT EXISTS is_cancelled boolean NOT NULL DEFAULT false
  `);

  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`.slice(0, 20)}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pt`.slice(0, 20)}, 'Cancel', 'At', '1990-01-01', 'M', '0000000099', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  // A real auth_users row to play the role of the operator who
  // cancelled the bill — proves the response surfaces a real user id
  // alongside the timestamp.
  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, email, full_name, role, is_active)
    VALUES (
      ${`${TAG}-u`.slice(0, 24)},
      'x',
      ${`${TAG}@example.test`},
      'Test Canceller',
      'billing_manager',
      true
    )
    RETURNING id
  `);
  cancellerUserId = Number((u.rows[0] as any).id);

  const created = await createApiKey({
    orgId: ORG_ID,
    branchId,
    name: `${TAG}-key`,
    scopes: ["bills:read"],
  });
  apiKey = created.fullKey;
  apiKeyId = created.id;
});

afterAll(async () => {
  if (seededBillIds.length) {
    await exec(sql`DELETE FROM patient_bills WHERE id = ANY(${sql.raw(`ARRAY[${seededBillIds.join(",")}]::int[]`)})`);
  }
  if (apiKeyId) await exec(sql`DELETE FROM public_api_keys WHERE id = ${apiKeyId}`);
  if (cancellerUserId) await exec(sql`DELETE FROM auth_users WHERE id = ${cancellerUserId}`);
  if (patientId) await exec(sql`DELETE FROM patients WHERE id = ${patientId}`);
  if (branchId)  await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
});

describe("Task #241: GET /api/v1/bills surfaces cancelled_at", () => {
  it("a freshly cancelled bill (bill_date months ago, cancelled NOW) appears in today's cancelled-on window with cancelled_at + cancelled_by populated", async () => {
    // bill_date is months in the past; cancelled_at is "now". The
    // cancelled bucket must be filtered by cancelled_at, not bill_date,
    // so a today-window date filter must include this row.
    const nowIso = new Date().toISOString();
    const oldBillDateIso = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString();
    const cancelledTodayId = await insertBill({
      billDate: oldBillDateIso,
      cancelledAt: nowIso,
      cancelledBy: cancellerUserId,
      cancellationReason: "duplicate bill, cancelled today",
      cancellationCategory: "duplicate",
    });

    // Today as YYYY-MM-DD (date-only `to` is extended to end-of-day
    // by the route, so "today" reliably catches a NOW() timestamp).
    const today = new Date().toISOString().slice(0, 10);

    const r = await request()
      .get("/api/v1/bills")
      .query({ from: today, to: today, cancelled: "true", limit: 200 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);

    const rows = r.body.data as Array<{
      id: number;
      is_cancelled: boolean;
      cancelled_at: string | null;
      cancelled_by: number | null;
      bill_date: string | null;
    }>;

    const hit = rows.find((row) => row.id === cancelledTodayId);
    expect(hit).toBeDefined();
    expect(hit!.is_cancelled).toBe(true);
    // The timestamp comes back as an ISO string and parses cleanly.
    expect(hit!.cancelled_at).toBeTruthy();
    expect(Number.isNaN(new Date(hit!.cancelled_at as string).getTime())).toBe(false);
    // And it really is "now-ish", not the old bill_date.
    const cancelledMs = new Date(hit!.cancelled_at as string).getTime();
    const ageMs = Date.now() - cancelledMs;
    expect(ageMs).toBeGreaterThanOrEqual(0);
    expect(ageMs).toBeLessThan(60 * 60 * 1000); // within the last hour
    expect(hit!.cancelled_by).toBe(cancellerUserId);
    // bill_date is months ago — must NOT match the cancelled timestamp.
    expect(new Date(hit!.bill_date as string).getTime())
      .toBeLessThan(cancelledMs - 30 * 24 * 60 * 60 * 1000);
  });

  it("a bill cancelled in the past does NOT appear in today's cancelled-on window", async () => {
    // Cancelled 60 days ago — should not show up in a today-only
    // cancelled-on window even though bill_date might be very recent.
    const sixtyDaysAgoIso = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
    const oldCancellationId = await insertBill({
      billDate: new Date().toISOString(),
      cancelledAt: sixtyDaysAgoIso,
      cancelledBy: cancellerUserId,
      cancellationReason: "patient asked to cancel two months ago",
      cancellationCategory: "patient_request",
    });

    const today = new Date().toISOString().slice(0, 10);
    const r = await request()
      .get("/api/v1/bills")
      .query({ from: today, to: today, cancelled: "true", limit: 200 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = (r.body.data as Array<{ id: number }>).map((row) => row.id);
    expect(ids).not.toContain(oldCancellationId);
  });

  it("open (never-cancelled) rows expose cancelled_at: null and cancelled_by: null", async () => {
    const openId = await insertBill({
      billDate: new Date().toISOString(),
    });

    // No cancelled filter — open rows are included.
    const r = await request()
      .get("/api/v1/bills")
      .query({ limit: 200 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const open = (r.body.data as Array<{
      id: number;
      cancelled_at: string | null;
      cancelled_by: number | null;
      is_cancelled: boolean;
    }>).find((row) => row.id === openId);
    expect(open).toBeDefined();
    expect(open!.is_cancelled).toBe(false);
    expect(open!.cancelled_at).toBeNull();
    expect(open!.cancelled_by).toBeNull();
  });
});
