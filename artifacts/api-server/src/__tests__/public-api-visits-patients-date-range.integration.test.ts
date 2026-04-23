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

async function insertPatient(opts: { createdAt: string }): Promise<number> {
  const mrn = `p${seededPatientIds.length}_${Math.random().toString(36).slice(2, 12)}`.slice(0, 20);
  const r = await exec(sql`
    INSERT INTO patients
      (mrn, first_name, last_name, date_of_birth, gender, phone, status,
       registration_branch_id, created_at)
    VALUES
      (${mrn}, 'DR', 'Range', '1990-01-01', 'M', '0000000000', 'active',
       ${branchId}, ${opts.createdAt}::timestamptz)
    RETURNING id
  `);
  const id = Number((r.rows[0] as any).id);
  seededPatientIds.push(id);
  return id;
}

async function insertVisit(opts: { patientId: number; visitDate: string }): Promise<number> {
  const r = await exec(sql`
    INSERT INTO opd_visits
      (patient_id, doctor_id, branch_id, visit_status, status, visit_date)
    VALUES
      (${opts.patientId}, ${doctorId}, ${branchId}, 'registered_paid', 'in_progress',
       ${opts.visitDate}::timestamptz)
    RETURNING id
  `);
  const id = Number((r.rows[0] as any).id);
  seededVisitIds.push(id);
  return id;
}

function seededIds(body: { data: Array<{ id: number }> }, mineSet: Set<number>): number[] {
  return body.data.map((r) => Number(r.id)).filter((id) => mineSet.has(id));
}

// Patients (by created_at)
let pat_jan = 0;          // created_at 2026-01-15
let pat_feb = 0;          // created_at 2026-02-20
let pat_apr = 0;          // created_at 2026-04-15T12:00:00Z
let pat_apr30_late = 0;   // created_at 2026-04-30T23:30:00Z (proves end-of-day)

// Visits (by visit_date) — share a single patient anchor
let visitAnchorPatient = 0;
let vis_jan = 0;          // visit_date 2026-01-15
let vis_feb = 0;          // visit_date 2026-02-20
let vis_apr = 0;          // visit_date 2026-04-15T12:00:00Z
let vis_apr30_late = 0;   // visit_date 2026-04-30T23:30:00Z

beforeAll(async () => {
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

  // ── Visits all hang off a single anchor patient so patientId filters
  // don't accidentally narrow the test set ──────────────────────────────
  visitAnchorPatient = await insertPatient({ createdAt: "2025-01-01T00:00:00Z" });
  vis_jan = await insertVisit({ patientId: visitAnchorPatient, visitDate: "2026-01-15T10:00:00Z" });
  vis_feb = await insertVisit({ patientId: visitAnchorPatient, visitDate: "2026-02-20T10:00:00Z" });
  vis_apr = await insertVisit({ patientId: visitAnchorPatient, visitDate: "2026-04-15T12:00:00Z" });
  vis_apr30_late = await insertVisit({ patientId: visitAnchorPatient, visitDate: "2026-04-30T23:30:00Z" });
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
