import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { createApiKey } from "../services/public-api/api-keys";

/**
 * Task #230: End-to-end coverage for the partner visits + patients
 * date-range filters.
 *
 * Mirrors the matrix already exercised by
 * `public-api-bills-date-range.integration.test.ts`:
 *   - date-only and full-ISO bounds
 *   - the inclusive end-of-day rule for date-only `to`
 *   - 400 on garbage / inverted range
 *   - exact-window behaviour with explicit datetime `to`
 *
 * `/v1/visits?from=&to=` filters by `opd_visits.visit_date`.
 * `/v1/patients?from=&to=` filters by `patients.created_at` (registration date).
 *
 * Everything is seeded inside a fresh branch with an API key pinned to
 * that branch, so the routes' branch-scope clauses isolate us from any
 * pre-existing data in org_id=1.
 */

const TAG = `__vpdr__${process.pid}_${Date.now().toString(36)}`;
const ORG_ID = 1;

let app: any;
let request: any;

let branchId = 0;
let doctorId = 0;
let apiKeyId = 0;
let apiKey = "";

const seededPatientIds: number[] = [];
const seededVisitIds: number[] = [];

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

async function insertPatient(opts: {
  createdAt: string;
  registeredAt?: string;
}): Promise<number> {
  // Task #868: `registered_at` is a real column distinct from
  // `created_at`. We default it to `createdAt` so existing test cases —
  // which only ever cared about a single registration timestamp —
  // continue to behave the same way. Cases that need the two to diverge
  // (the backfilled-migration scenario) pass `registeredAt` explicitly.
  const mrn = `p${seededPatientIds.length}_${Math.random().toString(36).slice(2, 12)}`.slice(0, 20);
  const registeredAt = opts.registeredAt ?? opts.createdAt;
  const r = await exec(sql`
    INSERT INTO patients
      (mrn, first_name, last_name, date_of_birth, gender, phone, status,
       registration_branch_id, registered_at, created_at)
    VALUES
      (${mrn}, 'DR', 'Range', '1990-01-01', 'M', '0000000000', 'active',
       ${branchId}, ${registeredAt}::timestamptz, ${opts.createdAt}::timestamptz)
    RETURNING id
  `);
  const id = Number((r.rows[0] as any).id);
  seededPatientIds.push(id);
  return id;
}

async function insertVisit(opts: {
  patientId: number;
  visitDate: string;
  createdAt?: string;
}): Promise<number> {
  // `created_at` is optional and only set when the test explicitly
  // wants it to differ from `visit_date` (used by the dateField=
  // tests). Otherwise the column defaults to NOW(), which lines up
  // with the existing default-bucketing assertions.
  // COALESCE picks the override when present and otherwise lets
  // PG's NOW() default apply — we can't pass `DEFAULT` through a
  // bound parameter, so we substitute NOW() in the COALESCE branch.
  const createdAtParam = opts.createdAt ?? null;
  const r = await exec(sql`
    INSERT INTO opd_visits
      (patient_id, doctor_id, branch_id, visit_status, status, visit_date,
       created_at)
    VALUES
      (${opts.patientId}, ${doctorId}, ${branchId}, 'registered_paid', 'in_progress',
       ${opts.visitDate}::timestamptz,
       COALESCE(${createdAtParam}::timestamptz, NOW()))
    RETURNING id
  `);
  const id = Number((r.rows[0] as any).id);
  seededVisitIds.push(id);
  return id;
}

function seededIds(body: { data: Array<{ id: number }> }, mineSet: Set<number>): number[] {
  return body.data.map((r) => Number(r.id)).filter((id) => mineSet.has(id));
}

// Patients (by registered_at; created_at == registered_at for this group)
let pat_jan = 0;          // registered_at 2026-01-15
let pat_feb = 0;          // registered_at 2026-02-20
let pat_apr = 0;          // registered_at 2026-04-15T12:00:00Z
let pat_apr30_late = 0;   // registered_at 2026-04-30T23:30:00Z (proves end-of-day)

// Task #868: patients whose `registered_at` and `created_at` deliberately
// diverge so `dateField=registered_at` (default) and
// `dateField=created_at` produce different result sets.
//   - pat_backfilled_legacy: a legacy migration — registered with the
//     hospital long ago (Jun 2025) but the row was inserted into HIMS
//     much later (May 2026 system-time).
//   - pat_fresh_today: a brand-new walk-in registered the same day the
//     row landed in HIMS (May 2026), used as the control alongside the
//     backfilled patient to prove the toggle is bucket-by-bucket.
let pat_backfilled_legacy = 0;
let pat_fresh_today = 0;

// Visits (by visit_date) — share a single patient anchor
let visitAnchorPatient = 0;
let vis_jan = 0;          // visit_date 2026-01-15
let vis_feb = 0;          // visit_date 2026-02-20
let vis_apr = 0;          // visit_date 2026-04-15T12:00:00Z
let vis_apr30_late = 0;   // visit_date 2026-04-30T23:30:00Z
// Task #265: visit whose visit_date and created_at deliberately diverge
// so dateField=created_at vs the default visit_date produce different
// result sets. visit_date 2026-01-15 (Jan), created_at 2026-05-10 (May).
let vis_late_entry = 0;

beforeAll(async () => {
  // Task #868: ensure `patients.registered_at` exists before the very
  // first INSERT — older databases may pre-date the schema change, and
  // the bootstrap (which runs in src/index.ts, not src/app.ts) might
  // not have executed yet in this test process.
  await exec(sql`
    ALTER TABLE patients
      ADD COLUMN IF NOT EXISTS registered_at timestamptz
  `);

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

  // ── Branch + doctor ──────────────────────────────────────────────────
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`.slice(0, 20)}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const dep = await exec(sql`
    INSERT INTO departments (name) VALUES (${`${TAG}-dep`}) RETURNING id
  `);
  const departmentId = Number((dep.rows[0] as any).id);
  const doc = await exec(sql`
    INSERT INTO doctors (first_name, last_name, specialization, department_id, phone, license_number, is_available)
    VALUES ('Date', 'Range', 'gen', ${departmentId}, '0000000000', ${`${TAG}-lic`}, true)
    RETURNING id
  `);
  doctorId = Number((doc.rows[0] as any).id);

  // ── API key pinned to this branch with both scopes ────────────────────
  const created = await createApiKey({
    orgId: ORG_ID,
    branchId,
    name: `${TAG}-key`,
    scopes: ["patients:read", "visits:read"],
  });
  apiKey = created.fullKey;
  apiKeyId = created.id;

  // ── Patients seeded across the matrix ─────────────────────────────────
  pat_jan = await insertPatient({ createdAt: "2026-01-15T10:00:00Z" });
  pat_feb = await insertPatient({ createdAt: "2026-02-20T10:00:00Z" });
  pat_apr = await insertPatient({ createdAt: "2026-04-15T12:00:00Z" });
  pat_apr30_late = await insertPatient({ createdAt: "2026-04-30T23:30:00Z" });

  // Task #868: divergent registered_at / created_at pair — proves the
  // toggle now binds to a real, separate column.
  pat_backfilled_legacy = await insertPatient({
    registeredAt: "2025-06-15T10:00:00Z",
    createdAt:    "2026-05-10T09:00:00Z",
  });
  pat_fresh_today = await insertPatient({
    registeredAt: "2026-05-10T09:00:00Z",
    createdAt:    "2026-05-10T09:00:00Z",
  });

  // ── Visits all hang off a single anchor patient so patientId filters
  // don't accidentally narrow the test set ──────────────────────────────
  visitAnchorPatient = await insertPatient({ createdAt: "2025-01-01T00:00:00Z" });
  // Task #265: pin every visit's created_at to a known timestamp
  // OUTSIDE the dateField=created_at probe window (May 2026) so the
  // late-entry visit is the only May match. Without this the default
  // NOW() would put every test-run row in the current month and the
  // dateField assertions would fail every May.
  vis_jan = await insertVisit({
    patientId: visitAnchorPatient,
    visitDate: "2026-01-15T10:00:00Z",
    createdAt: "2026-01-15T10:00:00Z",
  });
  vis_feb = await insertVisit({
    patientId: visitAnchorPatient,
    visitDate: "2026-02-20T10:00:00Z",
    createdAt: "2026-02-20T10:00:00Z",
  });
  vis_apr = await insertVisit({
    patientId: visitAnchorPatient,
    visitDate: "2026-04-15T12:00:00Z",
    createdAt: "2026-04-15T12:00:00Z",
  });
  vis_apr30_late = await insertVisit({
    patientId: visitAnchorPatient,
    visitDate: "2026-04-30T23:30:00Z",
    createdAt: "2026-04-30T23:30:00Z",
  });
  // Late-entered visit — happened in Jan, recorded in May. The only
  // seeded visit that lands in the May 2026 system window.
  vis_late_entry = await insertVisit({
    patientId: visitAnchorPatient,
    visitDate: "2026-01-15T10:00:00Z",
    createdAt: "2026-05-10T09:00:00Z",
  });
});

afterAll(async () => {
  if (seededVisitIds.length) {
    await exec(sql`DELETE FROM opd_visits WHERE id = ANY(${sql.raw(`ARRAY[${seededVisitIds.join(",")}]::int[]`)})`);
  }
  if (seededPatientIds.length) {
    await exec(sql`DELETE FROM patients WHERE id = ANY(${sql.raw(`ARRAY[${seededPatientIds.join(",")}]::int[]`)})`);
  }
  if (apiKeyId) await exec(sql`DELETE FROM public_api_keys WHERE id = ${apiKeyId}`);
  if (doctorId) await exec(sql`DELETE FROM doctors WHERE id = ${doctorId}`);
  if (branchId) await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
});

describe("Task #230: GET /api/v1/patients date-range filter", () => {
  const mine = () => new Set(seededPatientIds);

  it("date-only from/to selects patients registered in window", async () => {
    const r = await request()
      .get("/api/v1/patients")
      .query({ from: "2026-02-01", to: "2026-02-28", limit: 200 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    expect(seededIds(r.body, mine()).sort()).toEqual([pat_feb].sort());
  });

  it("date-only `to` is inclusive of end-of-day", async () => {
    // pat_apr30_late was registered at 2026-04-30T23:30:00Z. A
    // date-only to=2026-04-30 must include it.
    const r = await request()
      .get("/api/v1/patients")
      .query({ from: "2026-04-01", to: "2026-04-30", limit: 200 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine());
    expect(ids).toContain(pat_apr);
    expect(ids).toContain(pat_apr30_late);
    expect(ids).not.toContain(pat_jan);
    expect(ids).not.toContain(pat_feb);
  });

  it("explicit datetime `to` is NOT extended to end-of-day", async () => {
    const r = await request()
      .get("/api/v1/patients")
      .query({
        from: "2026-04-15T00:00:00Z",
        to:   "2026-04-30T23:00:00Z",
        limit: 200,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine());
    expect(ids).toContain(pat_apr);
    expect(ids).not.toContain(pat_apr30_late);
  });

  it("rejects invalid `from` with 400", async () => {
    const r = await request()
      .get("/api/v1/patients")
      .query({ from: "garbage" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/from/);
  });

  it("rejects invalid `to` with 400 (bad calendar values)", async () => {
    const r = await request()
      .get("/api/v1/patients")
      .query({ to: "2026-13-99" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/to/);
  });

  it("rejects numeric/garbage `from` with 400", async () => {
    const r = await request()
      .get("/api/v1/patients")
      .query({ from: "1" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
  });

  it("rejects from > to with 400", async () => {
    const r = await request()
      .get("/api/v1/patients")
      .query({ from: "2026-04-30", to: "2026-04-01" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/from.*to|on or before/);
  });
});

describe("Task #230: GET /api/v1/visits date-range filter", () => {
  const mine = () => new Set(seededVisitIds);

  it("date-only from/to selects visits in window by visit_date", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({ from: "2026-02-01", to: "2026-02-28", limit: 200 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    expect(seededIds(r.body, mine()).sort()).toEqual([vis_feb].sort());
  });

  it("date-only `to` is inclusive of end-of-day", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({ from: "2026-04-01", to: "2026-04-30", limit: 200 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine());
    expect(ids).toContain(vis_apr);
    expect(ids).toContain(vis_apr30_late);
    expect(ids).not.toContain(vis_jan);
    expect(ids).not.toContain(vis_feb);
  });

  it("explicit datetime `to` is NOT extended to end-of-day", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({
        from: "2026-04-15T00:00:00Z",
        to:   "2026-04-30T23:00:00Z",
        limit: 200,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine());
    expect(ids).toContain(vis_apr);
    expect(ids).not.toContain(vis_apr30_late);
  });

  it("full-ISO datetime bounds narrow to the exact window", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({
        from: "2026-04-15T00:00:00Z",
        to:   "2026-04-15T23:59:59Z",
        limit: 200,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    expect(seededIds(r.body, mine())).toEqual([vis_apr]);
  });

  it("rejects invalid `from` with 400", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({ from: "garbage" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/from/);
  });

  it("rejects invalid `to` with 400 (bad calendar values)", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({ to: "2026-13-99" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/to/);
  });

  it("rejects numeric/garbage `from` with 400", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({ from: "1" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
  });

  it("rejects from > to with 400", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({ from: "2026-04-30", to: "2026-04-01" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/from.*to|on or before/);
  });

  it("combines patientId with from/to correctly", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({
        patientId: visitAnchorPatient,
        from: "2026-04-01",
        to:   "2026-04-30",
        limit: 200,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine()).sort((a, b) => a - b);
    expect(ids).toEqual([vis_apr, vis_apr30_late].sort((a, b) => a - b));
  });
});

describe("Task #265: GET /api/v1/visits dateField=", () => {
  const mine = () => new Set(seededVisitIds);

  it("default (no dateField) buckets by visit_date — Jan window picks up the late-entered visit too", async () => {
    // Both vis_jan and vis_late_entry have visit_date 2026-01-15.
    const r = await request()
      .get("/api/v1/visits")
      .query({ from: "2026-01-01", to: "2026-01-31", limit: 500 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine()).sort((a, b) => a - b);
    expect(ids).toEqual([vis_jan, vis_late_entry].sort((a, b) => a - b));
  });

  it("dateField=visit_date is the explicit form of the default", async () => {
    const a = await request()
      .get("/api/v1/visits")
      .query({ from: "2026-01-01", to: "2026-01-31", limit: 500 })
      .set("X-Api-Key", apiKey);
    const b = await request()
      .get("/api/v1/visits")
      .query({ from: "2026-01-01", to: "2026-01-31", dateField: "visit_date", limit: 500 })
      .set("X-Api-Key", apiKey);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(seededIds(a.body, mine()).sort()).toEqual(seededIds(b.body, mine()).sort());
  });

  it("dateField=created_at buckets by system created_at, not visit_date", async () => {
    // May window on created_at: only vis_late_entry (created_at 2026-05-10)
    // qualifies, even though its visit_date is back in Jan. The other
    // four seeded visits have created_at pinned to Jan/Feb/Apr to keep
    // this assertion stable regardless of when the test runs.
    const r = await request()
      .get("/api/v1/visits")
      .query({
        from: "2026-05-01",
        to:   "2026-05-31",
        dateField: "created_at",
        limit: 500,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine());
    expect(ids).toContain(vis_late_entry);
    expect(ids).not.toContain(vis_jan);
    expect(ids).not.toContain(vis_feb);
    expect(ids).not.toContain(vis_apr);
    expect(ids).not.toContain(vis_apr30_late);
  });

  it("dateField=created_at on the original Jan window EXCLUDES the late-entered visit but keeps vis_jan", async () => {
    // vis_late_entry was created in May, so a Jan window on created_at
    // must drop it — proving the toggle actually changes the bucketing
    // column rather than silently being ignored. vis_jan, whose
    // created_at is also in Jan, must still appear, distinguishing
    // this assertion from the default-bucketing one above.
    const r = await request()
      .get("/api/v1/visits")
      .query({
        from: "2026-01-01",
        to:   "2026-01-31",
        dateField: "created_at",
        limit: 500,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine()).sort((a, b) => a - b);
    expect(ids).toEqual([vis_jan].sort((a, b) => a - b));
    expect(ids).not.toContain(vis_late_entry);
  });

  it("rejects an unknown dateField with 400 and lists allowed values", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({ from: "2026-01-01", to: "2026-12-31", dateField: "effective" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/dateField/);
    expect(r.body.allowed).toEqual(["visit_date", "created_at"]);
  });

  it("rejects garbage dateField values too", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({ from: "2026-01-01", to: "2026-12-31", dateField: "garbage" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(r.body.allowed).toEqual(["visit_date", "created_at"]);
  });

  it("dateField match is case-insensitive", async () => {
    const r = await request()
      .get("/api/v1/visits")
      .query({
        from: "2026-05-01",
        to:   "2026-05-31",
        dateField: "Created_At",
        limit: 500,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    expect(seededIds(r.body, mine())).toContain(vis_late_entry);
  });
});

describe("Task #265: GET /api/v1/patients dateField=", () => {
  const mine = () => new Set(seededPatientIds);

  it("default (no dateField), dateField=registered_at and dateField=created_at agree on the April window for patients whose two timestamps coincide", async () => {
    // pat_apr and pat_apr30_late are seeded with registered_at ==
    // created_at, so all three toggle forms must return the same rows
    // for the April window. (The Task #868 block below covers the case
    // where the two timestamps deliberately diverge.)
    const a = await request()
      .get("/api/v1/patients")
      .query({ from: "2026-04-01", to: "2026-04-30", limit: 500 })
      .set("X-Api-Key", apiKey);
    const b = await request()
      .get("/api/v1/patients")
      .query({ from: "2026-04-01", to: "2026-04-30", dateField: "registered_at", limit: 500 })
      .set("X-Api-Key", apiKey);
    const c = await request()
      .get("/api/v1/patients")
      .query({ from: "2026-04-01", to: "2026-04-30", dateField: "created_at", limit: 500 })
      .set("X-Api-Key", apiKey);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(c.status).toBe(200);
    const ai = seededIds(a.body, mine()).sort();
    const bi = seededIds(b.body, mine()).sort();
    const ci = seededIds(c.body, mine()).sort();
    expect(bi).toEqual(ai);
    expect(ci).toEqual(ai);
    // Sanity — the window itself still selects the right rows.
    expect(ai).toEqual([pat_apr, pat_apr30_late].sort());
  });

  it("rejects an unknown dateField with 400 and lists allowed values", async () => {
    const r = await request()
      .get("/api/v1/patients")
      .query({ from: "2026-01-01", to: "2026-12-31", dateField: "visit_date" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/dateField/);
    expect(r.body.allowed).toEqual(["registered_at", "created_at"]);
  });

  it("rejects garbage dateField values too", async () => {
    const r = await request()
      .get("/api/v1/patients")
      .query({ from: "2026-01-01", to: "2026-12-31", dateField: "garbage" })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(400);
    expect(r.body.allowed).toEqual(["registered_at", "created_at"]);
  });

  it("dateField match is case-insensitive", async () => {
    const r = await request()
      .get("/api/v1/patients")
      .query({
        from: "2026-04-01",
        to:   "2026-04-30",
        dateField: "REGISTERED_AT",
        limit: 500,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    expect(seededIds(r.body, mine()).sort()).toEqual([pat_apr, pat_apr30_late].sort());
  });
});

describe("Task #868: GET /api/v1/patients dateField= now binds to the real registered_at column", () => {
  const mine = () => new Set(seededPatientIds);

  it("default (no dateField) buckets by registered_at — Jun-2025 window picks up the backfilled legacy patient even though the row was inserted in May 2026", async () => {
    // pat_backfilled_legacy: registered_at 2025-06-15, created_at 2026-05-10.
    // Without a real registered_at column the route used to fall back to
    // created_at, and this window would have been empty.
    const r = await request()
      .get("/api/v1/patients")
      .query({ from: "2025-06-01", to: "2025-06-30", limit: 500 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine());
    expect(ids).toContain(pat_backfilled_legacy);
    expect(ids).not.toContain(pat_fresh_today);
    // None of the other seeded patients have registered_at in Jun 2025.
    expect(ids).not.toContain(pat_jan);
    expect(ids).not.toContain(pat_feb);
    expect(ids).not.toContain(pat_apr);
    expect(ids).not.toContain(pat_apr30_late);
  });

  it("dateField=registered_at is the explicit form of the default — same Jun-2025 result set", async () => {
    const a = await request()
      .get("/api/v1/patients")
      .query({ from: "2025-06-01", to: "2025-06-30", limit: 500 })
      .set("X-Api-Key", apiKey);
    const b = await request()
      .get("/api/v1/patients")
      .query({ from: "2025-06-01", to: "2025-06-30", dateField: "registered_at", limit: 500 })
      .set("X-Api-Key", apiKey);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(seededIds(a.body, mine()).sort()).toEqual(seededIds(b.body, mine()).sort());
  });

  it("dateField=created_at on the same Jun-2025 window EXCLUDES the backfilled legacy patient", async () => {
    // The backfilled patient's row was inserted in May 2026, so a Jun
    // 2025 window on the system insert column must drop it. This is
    // the assertion that proves the toggle now changes the bucketing
    // column rather than aliasing both names to created_at.
    const r = await request()
      .get("/api/v1/patients")
      .query({
        from: "2025-06-01",
        to:   "2025-06-30",
        dateField: "created_at",
        limit: 500,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine());
    expect(ids).not.toContain(pat_backfilled_legacy);
  });

  it("dateField=created_at on the May-2026 window picks up BOTH the backfilled patient and the fresh walk-in (they were both inserted then)", async () => {
    const r = await request()
      .get("/api/v1/patients")
      .query({
        from: "2026-05-01",
        to:   "2026-05-31",
        dateField: "created_at",
        limit: 500,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine()).sort((a, b) => a - b);
    expect(ids).toEqual([pat_backfilled_legacy, pat_fresh_today].sort((a, b) => a - b));
  });

  it("dateField=registered_at on the May-2026 window picks up ONLY the fresh walk-in — the backfilled patient registered last year", async () => {
    // This is the partner-facing money shot for the task: "patients
    // newly registered this week" reports get the right answer even
    // when the org has imported historical records with their original
    // registration dates preserved.
    const r = await request()
      .get("/api/v1/patients")
      .query({
        from: "2026-05-01",
        to:   "2026-05-31",
        dateField: "registered_at",
        limit: 500,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body, mine());
    expect(ids).toContain(pat_fresh_today);
    expect(ids).not.toContain(pat_backfilled_legacy);
  });

  it("response payload exposes the new registered_at field alongside created_at", async () => {
    const r = await request()
      .get("/api/v1/patients")
      .query({
        from: "2026-05-01",
        to:   "2026-05-31",
        dateField: "created_at",
        limit: 500,
      })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);
    const row = r.body.data.find((x: { id: number }) => Number(x.id) === pat_backfilled_legacy);
    expect(row).toBeTruthy();
    expect(typeof row.registered_at).toBe("string");
    expect(typeof row.created_at).toBe("string");
    // The two columns are independent for this row, so their string
    // values must differ — proves the SELECT actually reads both.
    expect(row.registered_at).not.toEqual(row.created_at);
    expect(new Date(row.registered_at).toISOString()).toBe("2025-06-15T10:00:00.000Z");
    expect(new Date(row.created_at).toISOString()).toBe("2026-05-10T09:00:00.000Z");
  });
});
