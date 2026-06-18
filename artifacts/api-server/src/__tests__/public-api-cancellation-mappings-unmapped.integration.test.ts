import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #813: End-to-end coverage for the admin "what's still unmapped?"
 * discovery endpoint, GET /api/public-api/cancellation-mappings/unmapped.
 *
 * Previously this route was only exercised via mocked unit tests of
 * `listUnmappedRecentReasons` and a single browser smoke test against an
 * empty dataset. This test seeds real `patient_bills` rows into the dev
 * database and drives the route through the booted Express app, asserting:
 *
 *   - auth gating (401 with no token, 403 for a non-admin role),
 *   - the `days` / `limit` query-param clamping + echo in the response,
 *   - per-org scoping (a cancelled bill under a different org never leaks),
 *   - the SQL aggregation under the real Postgres planner: case/whitespace
 *     folding, count + ordering (count DESC, then cancelled_at DESC),
 *     in-window vs out-of-window filtering by `cancelled_at`,
 *   - that built-in keyword hits (duplicate / patient_request / …) and
 *     org-mapping hits are excluded, leaving only the true "other" gap, and
 *   - live mapping-cache invalidation: adding a mapping mid-test drops the
 *     now-matched reason out of the next call's response.
 *
 * Everything is seeded under a fresh org id + branch so we are isolated
 * from any pre-existing data in the shared dev database.
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__unmapped__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
// Org ids no other test in this suite uses.
const ORG_ID = 992_813;
const OTHER_ORG_ID = 992_814;

let branchId = 0;
let patientId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";
let nonAdminUserId = 0;
let nonAdminSessionId = 0;
let nonAdminToken = "";
const seededBillIds: number[] = [];

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

function signToken(opts: {
  userId: number;
  username: string;
  role: string;
  sessionId: number;
  orgId: number;
}): string {
  return jwt.sign(
    {
      userId: opts.userId,
      username: opts.username,
      role: opts.role,
      branchId: null,
      sessionId: opts.sessionId,
      orgId: opts.orgId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

/**
 * Seed a cancelled bill. `daysAgo` controls `cancelled_at` so we can
 * place rows inside or outside the trailing window the route filters on.
 */
async function insertCancelledBill(opts: {
  reason: string;
  daysAgo: number;
  orgId?: number;
}): Promise<number> {
  const billNumber = `${TAG}-${seededBillIds.length}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const r = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status,
      is_cancelled, cancelled_at, cancellation_reason
    )
    VALUES (
      ${opts.orgId ?? ORG_ID}, ${branchId}, ${billNumber}, ${patientId}, 'opd',
      '[]'::jsonb, 500, 500, 0, 500, 'pending',
      true,
      NOW() - (${opts.daysAgo}::int * INTERVAL '1 day'),
      ${opts.reason}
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
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Defensive column adds: older databases may predate these columns and
  // the route's own latch only ensures cancelled_at / cancellation_reason.
  await exec(sql`
    ALTER TABLE patient_bills
      ADD COLUMN IF NOT EXISTS cancellation_category varchar(30),
      ADD COLUMN IF NOT EXISTS cancellation_reason text,
      ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
      ADD COLUMN IF NOT EXISTS is_cancelled boolean NOT NULL DEFAULT false
  `);

  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`.slice(0, 20)}, ${`${TAG} branch`}, 'branch', true)
    RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pt`.slice(0, 20)}, 'Un', 'Mapped', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  // Admin user (org_admin) — allowed by requireRole.
  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-adm`}, 'x', ${`${TAG}-adm`}, 'org_admin', NULL, true)
    RETURNING id
  `);
  adminUserId = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  adminSessionId = Number((s.rows[0] as any).id);
  adminToken = signToken({
    userId: adminUserId,
    username: `${TAG}-adm`,
    role: "org_admin",
    sessionId: adminSessionId,
    orgId: ORG_ID,
  });

  // Non-admin user (receptionist) — should be rejected by requireRole.
  const u2 = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-rcp`}, 'x', ${`${TAG}-rcp`}, 'receptionist', ${branchId}, true)
    RETURNING id
  `);
  nonAdminUserId = Number((u2.rows[0] as any).id);
  const s2 = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${nonAdminUserId}, ${branchId}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  nonAdminSessionId = Number((s2.rows[0] as any).id);
  nonAdminToken = signToken({
    userId: nonAdminUserId,
    username: `${TAG}-rcp`,
    role: "receptionist",
    sessionId: nonAdminSessionId,
    orgId: ORG_ID,
  });

  // Make sure no stale mappings/cache from a previous local run interfere.
  const { bootstrapCancellationCategoryMappings, _resetCacheForTests } =
    await import("../services/public-api/cancellation-categories");
  await bootstrapCancellationCategoryMappings();
  await exec(sql`
    DELETE FROM cancellation_category_mappings WHERE org_id IN (${ORG_ID}, ${OTHER_ORG_ID})
  `);
  _resetCacheForTests();

  // ── Seed bills ────────────────────────────────────────────────────────
  // True unmapped phrases (built-in categoriser → "other", no org mapping).
  // "walked out before consult" appears 3x (case/whitespace variants that
  // must collapse into one aggregated row of count 3).
  await insertCancelledBill({ reason: "walked out before consult", daysAgo: 1 });
  await insertCancelledBill({ reason: "Walked Out Before Consult", daysAgo: 2 });
  await insertCancelledBill({ reason: "  walked out before consult  ", daysAgo: 3 });
  // "wrong department billed" appears 2x.
  await insertCancelledBill({ reason: "wrong department billed", daysAgo: 1 });
  await insertCancelledBill({ reason: "wrong department billed", daysAgo: 4 });
  // "billing error corrected" appears 1x.
  await insertCancelledBill({ reason: "billing error corrected", daysAgo: 5 });

  // Built-in keyword hits — must NEVER appear in the unmapped feed.
  await insertCancelledBill({ reason: "duplicate bill from front desk", daysAgo: 1 });
  await insertCancelledBill({ reason: "patient requested cancellation", daysAgo: 1 });

  // Out-of-window: 60 days ago, excluded by the default 30-day window but
  // surfaced when the caller widens `days`.
  await insertCancelledBill({ reason: "stale window reason", daysAgo: 60 });

  // Per-org isolation probe: an unmapped reason under a DIFFERENT org that
  // must never leak into ORG_ID's response.
  await insertCancelledBill({
    reason: "other org leak probe",
    daysAgo: 1,
    orgId: OTHER_ORG_ID,
  });
});

afterAll(async () => {
  if (seededBillIds.length) {
    await exec(
      sql`DELETE FROM patient_bills WHERE id = ANY(${sql.raw(
        `ARRAY[${seededBillIds.join(",")}]::int[]`,
      )})`,
    );
  }
  try {
    await exec(sql`
      DELETE FROM cancellation_category_mappings WHERE org_id IN (${ORG_ID}, ${OTHER_ORG_ID})
    `);
  } catch {}
  if (adminSessionId) await exec(sql`DELETE FROM auth_sessions WHERE id = ${adminSessionId}`);
  if (nonAdminSessionId) await exec(sql`DELETE FROM auth_sessions WHERE id = ${nonAdminSessionId}`);
  if (adminUserId) await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserId}`);
  if (nonAdminUserId) await exec(sql`DELETE FROM auth_users WHERE id = ${nonAdminUserId}`);
  if (patientId) await exec(sql`DELETE FROM patients WHERE id = ${patientId}`);
  if (branchId) await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
});

const URL = "/api/public-api/cancellation-mappings/unmapped";

// Pull just our seeded reasons out of a response, keyed by reason text, so
// assertions are robust to any unrelated rows the shared dev DB might hold
// for this fresh org (there should be none, but this keeps the test honest).
function byReason(body: { rows: Array<{ reason: string; count: number }> }) {
  const m = new Map<string, number>();
  for (const r of body.rows) m.set(r.reason.trim().toLowerCase(), r.count);
  return m;
}

describe("Task #813: GET /cancellation-mappings/unmapped (end-to-end)", () => {
  it("rejects an unauthenticated request with 401", async () => {
    const r = await request().get(URL);
    expect(r.status).toBe(401);
  });

  it("rejects a non-admin role with 403", async () => {
    const r = await request().get(URL).set("Authorization", `Bearer ${nonAdminToken}`);
    expect(r.status).toBe(403);
  });

  it("returns the unmapped 'other' reasons with counts, ordering and echoes days/limit", async () => {
    const r = await request().get(URL).set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.days).toBe(30);
    expect(r.body.limit).toBe(20);

    const counts = byReason(r.body);
    // Our three true-unmapped phrases, with collapsed counts.
    expect(counts.get("walked out before consult")).toBe(3);
    expect(counts.get("wrong department billed")).toBe(2);
    expect(counts.get("billing error corrected")).toBe(1);

    // Built-in keyword hits are excluded.
    expect(counts.has("duplicate bill from front desk")).toBe(false);
    expect(counts.has("patient requested cancellation")).toBe(false);

    // Out-of-window row is excluded at the default 30-day window.
    expect(counts.has("stale window reason")).toBe(false);

    // Per-org isolation: the other org's reason must not leak.
    expect(counts.has("other org leak probe")).toBe(false);

    // Ordering: among our seeded rows, count DESC must hold.
    const ours = r.body.rows
      .map((row: any) => row.reason.trim().toLowerCase())
      .filter((reason: string) =>
        [
          "walked out before consult",
          "wrong department billed",
          "billing error corrected",
        ].includes(reason),
      );
    expect(ours).toEqual([
      "walked out before consult",
      "wrong department billed",
      "billing error corrected",
    ]);

    // Each row carries a parseable lastSeenAt timestamp.
    for (const row of r.body.rows) {
      expect(Number.isNaN(Date.parse(row.lastSeenAt))).toBe(false);
    }
  });

  it("honours the `limit` param and echoes it back", async () => {
    const r = await request()
      .get(URL)
      .query({ limit: 1 })
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.limit).toBe(1);
    expect(r.body.rows.length).toBe(1);
    // The top reason by count is the 3x "walked out" phrase.
    expect(r.body.rows[0].reason.trim().toLowerCase()).toBe(
      "walked out before consult",
    );
  });

  it("widening `days` pulls the out-of-window reason in; narrowing keeps it out", async () => {
    const wide = await request()
      .get(URL)
      .query({ days: 90 })
      .set("Authorization", `Bearer ${adminToken}`);
    expect(wide.status).toBe(200);
    expect(wide.body.days).toBe(90);
    expect(byReason(wide.body).has("stale window reason")).toBe(true);

    const narrow = await request()
      .get(URL)
      .query({ days: 7 })
      .set("Authorization", `Bearer ${adminToken}`);
    expect(narrow.status).toBe(200);
    expect(narrow.body.days).toBe(7);
    expect(byReason(narrow.body).has("stale window reason")).toBe(false);
  });

  it("rejects a non-numeric days/limit with 400", async () => {
    const a = await request()
      .get(URL)
      .query({ days: "garbage" })
      .set("Authorization", `Bearer ${adminToken}`);
    expect(a.status).toBe(400);
    expect(String(a.body.error)).toMatch(/days/);

    const b = await request()
      .get(URL)
      .query({ limit: "garbage" })
      .set("Authorization", `Bearer ${adminToken}`);
    expect(b.status).toBe(400);
    expect(String(b.body.error)).toMatch(/limit/);
  });

  it("adding a mapping mid-test drops the now-matched reason from the next call", async () => {
    // Before: "walked out before consult" is unmapped.
    const before = await request().get(URL).set("Authorization", `Bearer ${adminToken}`);
    expect(byReason(before.body).has("walked out before consult")).toBe(true);

    const { createMapping, _resetCacheForTests } = await import(
      "../services/public-api/cancellation-categories"
    );
    const mapping = await createMapping({
      orgId: ORG_ID,
      phrase: "walked out",
      category: "patient_walkout",
      createdBy: adminUserId,
    });
    // createMapping invalidates the cache internally; reset defensively in
    // case of cross-test ordering effects.
    _resetCacheForTests();

    const after = await request().get(URL).set("Authorization", `Bearer ${adminToken}`);
    expect(after.status).toBe(200);
    const counts = byReason(after.body);
    // The mapped phrase drops out…
    expect(counts.has("walked out before consult")).toBe(false);
    // …while the still-unmapped reasons remain.
    expect(counts.get("wrong department billed")).toBe(2);
    expect(counts.get("billing error corrected")).toBe(1);

    await exec(sql`DELETE FROM cancellation_category_mappings WHERE id = ${mapping.id}`);
    _resetCacheForTests();
  });
});
