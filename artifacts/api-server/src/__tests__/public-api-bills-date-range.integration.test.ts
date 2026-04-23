import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { createApiKey } from "../services/public-api/api-keys";

/**
 * Task #218: End-to-end coverage for the partner bills date-range filter.
 *
 * Exercises GET /api/v1/bills?from=&to= against a freshly-seeded set of
 * `patient_bills` rows that span both cancelled and non-cancelled cases,
 * date-only and full-ISO bounds, the inclusive end-of-day rule for
 * date-only `to`, the bucket-by-`cancelled_at` semantics for cancelled
 * rows, validation of malformed inputs, the inverted-range check, and
 * the combination with `category=`.
 *
 * The test seeds everything inside a fresh branch and creates an API
 * key pinned to that branch so the route's `b.branch_id = k.branchId`
 * clause isolates us from any pre-existing data in org_id=1.
 */

const TAG = `__bdr__${process.pid}_${Date.now().toString(36)}`;
const ORG_ID = 1;

let app: any;
let request: any;

let branchId = 0;
let patientId = 0;
let apiKey = "";
let apiKeyId = 0;
const seededBillIds: number[] = [];

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

async function insertBill(opts: {
  billDate: string;          // ISO date or datetime
  cancelledAt?: string | null;
  cancellationReason?: string | null;
  cancellationCategory?: string | null;
  createdAt?: string | null;
}): Promise<number> {
  const billNumber = `${TAG}-${seededBillIds.length}-${Math.random().toString(36).slice(2, 8)}`;
  const isCancelled = opts.cancelledAt != null;
  const r = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status,
      bill_date, is_cancelled, cancelled_at, cancellation_reason, cancellation_category,
      created_at
    )
    VALUES (
      ${ORG_ID}, ${branchId}, ${billNumber}, ${patientId}, 'opd',
      '[]'::jsonb, 0, 0, 0, 0, 'pending',
      ${opts.billDate}::timestamptz, ${isCancelled},
      ${opts.cancelledAt ?? null}::timestamptz,
      ${opts.cancellationReason ?? null},
      ${opts.cancellationCategory ?? null},
      COALESCE(${opts.createdAt ?? null}::timestamptz, NOW())
    ) RETURNING id
  `);
  const id = Number((r.rows[0] as any).id);
  seededBillIds.push(id);
  return id;
}

// Convenience: turn a /v1/bills response into the set of seeded ids it
// returned (filters out anything we did not insert).
function seededIds(body: { data: Array<{ id: number }> }): number[] {
  const mine = new Set(seededBillIds);
  return body.data.map((r) => Number(r.id)).filter((id) => mine.has(id));
}

let bill_jan_open = 0;       // bill_date 2026-01-15, NOT cancelled
let bill_jan_cancelled = 0;  // bill_date 2026-01-15, cancelled_at 2026-03-15 (duplicate)
let bill_feb_open = 0;       // bill_date 2026-02-20, NOT cancelled
let bill_apr_cancelled = 0;  // bill_date 2026-04-01, cancelled_at 2026-04-15T12:00:00Z (other)
let bill_apr30_late = 0;     // cancelled_at 2026-04-30T23:30:00Z (proves date-only `to` end-of-day)
let bill_created_may = 0;    // bill_date 2026-01-15, created_at 2026-05-10 (proves dateField=created_at)
let bill_created_jun = 0;    // bill_date 2026-09-01, created_at 2026-06-20 (proves dateField=created_at)

beforeAll(async () => {
  // Boot app AFTER the rbac mock from ./setup is in place.
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message, err?.stack?.split("\n").slice(0, 3).join(" | "));
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Ensure the cancellation_category column exists (the route reads it
  // and the column is added on first backfill run; tests may execute
  // before that).
  await exec(sql`
    ALTER TABLE patient_bills
      ADD COLUMN IF NOT EXISTS cancellation_category varchar(30),
      ADD COLUMN IF NOT EXISTS cancellation_reason text,
      ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
      ADD COLUMN IF NOT EXISTS cancelled_by integer,
      ADD COLUMN IF NOT EXISTS is_cancelled boolean NOT NULL DEFAULT false
  `);

  // ── Branch + patient ──────────────────────────────────────────────────
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`.slice(0, 20)}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pt`.slice(0, 20)}, 'Date', 'Range', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  // ── API key pinned to our branch ──────────────────────────────────────
  const created = await createApiKey({
    orgId: ORG_ID,
    branchId,
    name: `${TAG}-key`,
    scopes: ["bills:read"],
  });
  apiKey = created.fullKey;
  apiKeyId = created.id;

  // ── Seeded bills ──────────────────────────────────────────────────────
  bill_jan_open = await insertBill({
    billDate: "2026-01-15T10:00:00Z",
  });
  bill_jan_cancelled = await insertBill({
    billDate: "2026-01-15T10:00:00Z",
    cancelledAt: "2026-03-15T10:00:00Z",
    cancellationReason: "duplicate bill",
    cancellationCategory: "duplicate",
  });
  bill_feb_open = await insertBill({
    billDate: "2026-02-20T10:00:00Z",
  });
  bill_apr_cancelled = await insertBill({
    billDate: "2026-04-01T10:00:00Z",
    cancelledAt: "2026-04-15T12:00:00Z",
    cancellationReason: "Wrong department billed",
    cancellationCategory: "other",
  });
  bill_apr30_late = await insertBill({
    billDate: "2026-04-29T10:00:00Z",
    cancelledAt: "2026-04-30T23:30:00Z",
    cancellationReason: "Patient requested cancellation",
    cancellationCategory: "patient_request",
  });
  // Late-entered bills: their effective date is in Jan/Sep but the row
  // landed in our system in May/June. Used to prove that
  // dateField=created_at buckets by system time and excludes rows that
  // would otherwise match the effective-date filter.
  bill_created_may = await insertBill({
    billDate: "2026-01-15T10:00:00Z",
    createdAt: "2026-05-10T08:00:00Z",
  });
  bill_created_jun = await insertBill({
    billDate: "2026-09-01T10:00:00Z",
    createdAt: "2026-06-20T08:00:00Z",
  });
});

afterAll(async () => {
  if (seededBillIds.length) {
    await exec(sql`DELETE FROM patient_bills WHERE id = ANY(${sql.raw(`ARRAY[${seededBillIds.join(",")}]::int[]`)})`);
  }
  if (apiKeyId) await exec(sql`DELETE FROM public_api_keys WHERE id = ${apiKeyId}`);
  if (patientId) await exec(sql`DELETE FROM patients WHERE id = ${patientId}`);
  if (branchId)  await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
});

describe("Task #218: GET /api/v1/bills date-range filter", () => {
  it("date-only from/to selects open bills bucketed by bill_date", async () => {
    // February window: only bill_feb_open (bill_date 2026-02-20) qualifies.
    // bill_jan_cancelled has bill_date in Jan but cancelled_at in March, so
    // its effective date is March — must NOT be returned.
    const r = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-02-01", to: "2026-02-28" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    expect(seededIds(r.body).sort()).toEqual([bill_feb_open].sort());
  });

  it("cancelled rows bucket by cancelled_at, not bill_date", async () => {
    // March window: bill_jan_cancelled (cancelled_at 2026-03-15) must be
    // returned even though its bill_date is 2026-01-15. The Jan-open bill
    // (bill_date 2026-01-15, no cancellation) must NOT be returned.
    const r = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-03-01", to: "2026-03-31" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body);
    expect(ids).toContain(bill_jan_cancelled);
    expect(ids).not.toContain(bill_jan_open);
    expect(ids).not.toContain(bill_feb_open);
  });

  it("date-only `to` is inclusive of the entire end-of-day", async () => {
    // bill_apr30_late cancelled at 2026-04-30T23:30:00Z. A date-only
    // to=2026-04-30 must include it (end-of-day rule).
    const r = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-04-01", to: "2026-04-30" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body);
    expect(ids).toContain(bill_apr30_late);
    expect(ids).toContain(bill_apr_cancelled);
    expect(ids).not.toContain(bill_jan_cancelled);
  });

  it("full-ISO datetime bounds narrow to the exact window", async () => {
    // A tight window around bill_apr_cancelled.cancelled_at (2026-04-15T12:00:00Z).
    const r = await request()
      .get("/api/v1/bills")
      .query({
        from: "2026-04-15T00:00:00Z",
        to:   "2026-04-15T23:59:59Z",
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    expect(seededIds(r.body)).toEqual([bill_apr_cancelled]);
  });

  it("rejects an invalid `from` with 400", async () => {
    const r = await request()
      .get("/api/v1/bills")
      .query({ from: "garbage" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/from/);
  });

  it("rejects an invalid `to` with 400", async () => {
    const r = await request()
      .get("/api/v1/bills")
      .query({ to: "2026-13-99" })   // bad month/day combo
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/to/);
  });

  it("rejects a numeric/garbage `from` value with 400", async () => {
    const r = await request()
      .get("/api/v1/bills")
      .query({ from: "1" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
  });

  it("rejects from > to with 400", async () => {
    const r = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-04-30", to: "2026-04-01" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/from.*to|on or before/);
  });

  it("combines `category=` with from/to correctly", async () => {
    // March window + category=duplicate: only bill_jan_cancelled
    // (cancelled_at 2026-03-15, category=duplicate) qualifies. The
    // "other"/"patient_request" cancelled rows in April must not appear,
    // and the open Jan bill must not appear (category implies cancelled).
    const r = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-03-01", to: "2026-04-30", category: "duplicate" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    expect(seededIds(r.body)).toEqual([bill_jan_cancelled]);
  });

  it("dateField=created_at buckets by system created_at, not bill/cancellation date", async () => {
    // May window on created_at: only bill_created_may (created_at 2026-05-10)
    // qualifies. Bills with bill_date in May would NOT match here, and the
    // late-entered Jan bill (bill_date 2026-01-15) DOES match because its
    // created_at falls in May.
    const r = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-05-01", to: "2026-05-31", dateField: "created_at" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body);
    expect(ids).toContain(bill_created_may);
    expect(ids).not.toContain(bill_created_jun);
    expect(ids).not.toContain(bill_jan_open);
    expect(ids).not.toContain(bill_apr_cancelled);
  });

  it("dateField=effective is the explicit form of the default behaviour", async () => {
    // Same window as the very first test, but with the explicit
    // dateField=effective. Result must be identical.
    const r = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-02-01", to: "2026-02-28", dateField: "effective" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    expect(seededIds(r.body).sort()).toEqual([bill_feb_open].sort());
  });

  it("default (no dateField) preserves effective-date semantics", async () => {
    // March window WITHOUT dateField vs WITH dateField=effective must
    // return the same set, proving the default is unchanged for existing
    // integrations.
    const a = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-03-01", to: "2026-03-31" })
      .set("X-Api-Key", apiKey);
    const b = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-03-01", to: "2026-03-31", dateField: "effective" })
      .set("X-Api-Key", apiKey);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(seededIds(a.body).sort()).toEqual(seededIds(b.body).sort());
  });

  it("rejects an unknown dateField with 400 and lists allowed values", async () => {
    const r = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-01-01", to: "2026-12-31", dateField: "bill_date" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/dateField/);
    expect(r.body.allowed).toEqual(["effective", "created_at"]);
  });

  it("returns the same row for an exact-day full-ISO window", async () => {
    // Sanity: a date-only `from` together with a full-ISO `to` should both
    // be accepted, and the end-of-day on `to` only kicks in when `to` is
    // date-only. With an explicit datetime `to`, we must NOT extend it.
    const r = await request()
      .get("/api/v1/bills")
      .query({
        from: "2026-04-15T00:00:00Z",
        to:   "2026-04-30T23:00:00Z",   // 23:00 — must EXCLUDE the 23:30 row
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body);
    // Positive: bill_apr_cancelled (cancelled_at 2026-04-15T12:00:00Z) is in window.
    expect(ids).toContain(bill_apr_cancelled);
    // Negative: bill_apr30_late (cancelled_at 2026-04-30T23:30:00Z) is past the
    // explicit datetime `to` and must NOT be extended to end-of-day.
    expect(ids).not.toContain(bill_apr30_late);
  });
});
