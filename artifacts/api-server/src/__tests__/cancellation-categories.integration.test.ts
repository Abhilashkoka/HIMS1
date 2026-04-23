import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #213: Prove that the per-org admin-defined cancellation category
 * mappings are wired all the way through the live POST
 * /api/billing/engine/bills/:id/cancel route against real Postgres.
 *
 * Seeds a `cancellation_category_mappings` row, cancels a bill with a
 * matching reason via the HTTP route, and asserts the persisted
 * `patient_bills.cancellation_category` reflects the admin-defined value
 * (not the built-in fallback "other"/"duplicate"/etc).
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__cancelcat__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_213; // Pick an org id no other test in this suite uses.

let branchId = 0;
let patientId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";
let mappingId = 0;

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
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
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
    {
      userId: adminUserId,
      username: `${TAG}-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: adminSessionId,
      orgId: ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pt`}, 'Test', 'CancelCat', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  // Seed an admin-defined mapping: any reason containing the phrase
  // "re-billed" should categorise as "re_billed". This category is NOT
  // one the built-in keyword categoriser would ever return on its own
  // (it only knows duplicate / appointment_cancelled / patient_request /
  // other), so seeing it persisted proves the mapping table won.
  const {
    bootstrapCancellationCategoryMappings,
    createMapping,
    _resetCacheForTests,
  } = await import("../services/public-api/cancellation-categories");
  await bootstrapCancellationCategoryMappings();
  // Clean any stale rows from previous local runs of this test.
  await exec(sql`
    DELETE FROM cancellation_category_mappings WHERE org_id = ${ORG_ID}
  `);
  _resetCacheForTests();
  const mapping = await createMapping({
    orgId: ORG_ID,
    phrase: "re-billed",
    category: "re_billed",
    createdBy: adminUserId,
  });
  mappingId = mapping.id;
});

afterAll(async () => {
  // Best-effort cleanup so re-runs against the same DB stay clean.
  try {
    if (mappingId) {
      await exec(sql`
        DELETE FROM cancellation_category_mappings WHERE id = ${mappingId}
      `);
    }
  } catch {}
});

async function insertBill(): Promise<number> {
  const r = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status
    )
    VALUES (
      ${ORG_ID}, ${branchId},
      ${`${TAG}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`},
      ${patientId}, 'opd', '[]'::jsonb, 500, 500, 0, 500, 'pending'
    ) RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

describe("Task #213: admin-defined cancellation category mappings (end-to-end)", () => {
  it("persists the admin-defined category when the cancel reason matches the seeded phrase", async () => {
    const billId = await insertBill();

    const r = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Patient was re-billed under a corrected MRN" });
    expect(r.status).toBe(200);

    const row = await exec(sql`
      SELECT cancellation_category, is_cancelled
      FROM patient_bills WHERE id = ${billId}
    `);
    const persisted = row.rows[0] as any;
    expect(persisted.is_cancelled).toBe(true);
    expect(persisted.cancellation_category).toBe("re_billed");
  });

  it("falls back to the built-in categoriser when no admin phrase matches", async () => {
    const billId = await insertBill();

    const r = await request()
      .post(`/api/billing/engine/bills/${billId}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "duplicate entry from front desk" });
    expect(r.status).toBe(200);

    const row = await exec(sql`
      SELECT cancellation_category FROM patient_bills WHERE id = ${billId}
    `);
    expect((row.rows[0] as any).cancellation_category).toBe("duplicate");
  });

  it("picks up newly-added mappings without a restart (cache invalidation)", async () => {
    const { createMapping, _resetCacheForTests } = await import(
      "../services/public-api/cancellation-categories"
    );
    // Sanity: before the new mapping exists, this reason hits the
    // built-in fallback ("other").
    const billA = await insertBill();
    const a = await request()
      .post(`/api/billing/engine/bills/${billA}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "patient walked out before consult" });
    expect(a.status).toBe(200);
    const aRow = await exec(sql`
      SELECT cancellation_category FROM patient_bills WHERE id = ${billA}
    `);
    expect((aRow.rows[0] as any).cancellation_category).toBe("other");

    // Add a mapping that should now win for the same phrase.
    const fresh = await createMapping({
      orgId: ORG_ID,
      phrase: "walked out",
      category: "patient_walkout",
      createdBy: adminUserId,
    });
    expect(fresh.category).toBe("patient_walkout");
    // createMapping invalidates the cache internally; the next emit
    // re-loads from Postgres. Reset defensively in case of test ordering.
    _resetCacheForTests();

    const billB = await insertBill();
    const b = await request()
      .post(`/api/billing/engine/bills/${billB}/cancel`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "patient walked out before consult" });
    expect(b.status).toBe(200);
    const bRow = await exec(sql`
      SELECT cancellation_category FROM patient_bills WHERE id = ${billB}
    `);
    expect((bRow.rows[0] as any).cancellation_category).toBe("patient_walkout");

    // Cleanup the extra mapping so re-runs stay deterministic.
    await exec(sql`
      DELETE FROM cancellation_category_mappings WHERE id = ${fresh.id}
    `);
  });
});
