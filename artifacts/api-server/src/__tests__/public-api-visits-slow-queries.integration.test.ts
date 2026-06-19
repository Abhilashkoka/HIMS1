import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { createApiKey } from "../services/public-api/api-keys";

/**
 * Slow `/v1/visits` audit log.
 *
 * Mirrors the slow `/v1/bills` audit-log test. Verifies:
 *  1. With a 0ms threshold and sampleRate=1, every `/v1/visits` call is
 *     logged with org/branch/filters/db-time/plan summary.
 *  2. With sampleRate=0, slow calls are NOT logged (sampling is honoured).
 *  3. With the default 250ms threshold, a fast call is NOT logged.
 *  4. The admin list endpoint returns the captured rows for the caller's
 *     org and respects branch scope.
 *  5. The admin config endpoint validates and persists threshold + rate
 *     + retention, and the retention purger deletes aged rows.
 *  6. The detail endpoint surfaces the raw EXPLAIN plan + rendered SQL.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__slowvisits__${process.pid}_${Date.now().toString(36)}`;
const ORG_ID = 1;

let app: any;
let request: any;

let branchId = 0;
let patientId = 0;
let departmentId = 0;
let doctorId = 0;
let visitId = 0;
let apiKey = "";
let apiKeyId = 0;
let orgAdminToken = "";

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

function tokenFor(opts: {
  uid: number; sid: number; role: string; orgId: number; branchId: number | null;
}) {
  return jwt.sign(
    {
      userId: opts.uid, username: TAG, role: opts.role,
      branchId: opts.branchId, sessionId: opts.sid, orgId: opts.orgId,
    },
    JWT_SECRET, { expiresIn: "1h" },
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const { bootstrapVisitsSlowQueries } = await import(
    "../services/public-api/visits-slow-queries"
  );
  await bootstrapVisitsSlowQueries();
  const { bootstrapVisitsPatientsIndexes } = await import(
    "../services/public-api/visits-patients-indexes"
  );
  await bootstrapVisitsPatientsIndexes();

  // Branch + patient + visit so the SELECT actually has rows to return,
  // then an API key pinned to the branch so the route's branch_id clause
  // isolates us from any pre-existing data.
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`.slice(0, 20)}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, org_id, registration_branch_id)
    VALUES (${`${TAG}-pt`.slice(0, 20)}, 'Slow', 'Visits', '1990-01-01', 'M', '0000000000', 'active', ${ORG_ID}, ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  const dep = await exec(sql`INSERT INTO departments (name) VALUES (${`${TAG}-dep`}) RETURNING id`);
  departmentId = Number((dep.rows[0] as any).id);
  const doc = await exec(sql`
    INSERT INTO doctors (first_name, last_name, specialization, department_id, phone, license_number, is_available)
    VALUES ('Slow', 'Doc', 'gen', ${departmentId}, '0000000000', ${`${TAG}-lic`}, true) RETURNING id
  `);
  doctorId = Number((doc.rows[0] as any).id);

  const v = await exec(sql`
    INSERT INTO opd_visits (patient_id, doctor_id, branch_id, visit_date, status, created_at)
    VALUES (${patientId}, ${doctorId}, ${branchId}, '2026-04-15T10:00:00Z'::timestamptz, 'completed', NOW())
    RETURNING id
  `);
  visitId = Number((v.rows[0] as any).id);

  const created = await createApiKey({
    orgId: ORG_ID, branchId, name: `${TAG}-key`, scopes: ["visits:read"],
  });
  apiKey = created.fullKey;
  apiKeyId = created.id;

  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${TAG + "-admin"}, 'x', ${TAG + "-admin"}, 'org_admin', NULL, true) RETURNING id
  `);
  const uid = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${uid}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sid = Number((s.rows[0] as any).id);
  orgAdminToken = tokenFor({ uid, sid, role: "org_admin", orgId: ORG_ID, branchId: null });

  await exec(sql`DELETE FROM public_api_visits_slow_queries WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM public_api_visits_slow_query_config WHERE org_id = ${ORG_ID}`);
});

afterAll(async () => {
  if (visitId) await exec(sql`DELETE FROM opd_visits WHERE id = ${visitId}`);
  if (apiKeyId) await exec(sql`DELETE FROM public_api_keys WHERE id = ${apiKeyId}`);
  if (doctorId) await exec(sql`DELETE FROM doctors WHERE id = ${doctorId}`);
  if (departmentId) await exec(sql`DELETE FROM departments WHERE id = ${departmentId}`);
  if (patientId) await exec(sql`DELETE FROM patients WHERE id = ${patientId}`);
  if (branchId)  await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
  await exec(sql`DELETE FROM public_api_visits_slow_queries WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM public_api_visits_slow_query_config WHERE org_id = ${ORG_ID}`);
});

async function countSlowRows(): Promise<number> {
  const r = await exec(sql`
    SELECT COUNT(*)::int AS n
    FROM public_api_visits_slow_queries
    WHERE org_id = ${ORG_ID} AND api_key_id = ${apiKeyId}
  `);
  return Number((r.rows[0] as any).n);
}

// Wait briefly for the post-response audit write to flush. The route
// fires the slow-log INSERT after `res.json(...)` returns, so the
// supertest .then() can resolve before the row is visible.
async function waitForSlowRows(target: number): Promise<number> {
  for (let i = 0; i < 20; i += 1) {
    const n = await countSlowRows();
    if (n >= target) return n;
    await new Promise((r) => setTimeout(r, 50));
  }
  return countSlowRows();
}

describe("slow /v1/visits audit log", () => {
  it("config endpoint returns defaults when no row exists", async () => {
    await exec(sql`DELETE FROM public_api_visits_slow_query_config WHERE org_id = ${ORG_ID}`);
    const r = await request()
      .get("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.thresholdMs).toBe(250);
    expect(r.body.sampleRate).toBe(1);
    expect(r.body.retentionDays).toBe(30);
  });

  it("config PUT validates and persists threshold + sampleRate", async () => {
    const r = await request()
      .put("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1 });
    expect(r.status).toBe(200);
    expect(r.body.thresholdMs).toBe(0);
    expect(r.body.sampleRate).toBe(1);

    const bad = await request()
      .put("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: -1, sampleRate: 1 });
    expect(bad.status).toBe(400);

    const bad2 = await request()
      .put("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 100, sampleRate: 5 });
    expect(bad2.status).toBe(400);
  });

  it("logs every call when threshold=0 and sampleRate=1", async () => {
    await exec(sql`DELETE FROM public_api_visits_slow_queries WHERE org_id = ${ORG_ID}`);
    await request()
      .put("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1 });

    const r = await request()
      .get("/api/v1/visits")
      .query({ from: "2026-04-01", to: "2026-04-30", limit: 10 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);

    const n = await waitForSlowRows(1);
    expect(n).toBeGreaterThanOrEqual(1);

    const list = await request()
      .get("/api/public-api/visits/slow-queries")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.rows)).toBe(true);
    const mine = (list.body.rows as Array<Record<string, unknown>>).filter(
      (row) => Number(row.api_key_id) === apiKeyId,
    );
    expect(mine.length).toBeGreaterThanOrEqual(1);
    const row = mine[0]!;
    expect(Number(row.branch_id)).toBe(branchId);
    expect(typeof row.plan_summary).toBe("string");
    expect((row.plan_summary as string).length).toBeGreaterThan(0);
    expect(typeof row.db_time_ms).toBe("number");
    expect(Array.isArray(row.indexes_used)).toBe(true);
    expect(typeof row.seq_scan).toBe("boolean");
    const filters = row.filters as Record<string, unknown>;
    expect(filters.from).toBe("2026-04-01T00:00:00.000Z");
    expect(String(filters.to)).toMatch(/^2026-04-30T/);
    expect(filters.limit).toBe(10);
    expect(filters.dateField).toBe("visit_date");
  });

  it("does not log when sampleRate=0 (sampling is honoured)", async () => {
    await exec(sql`DELETE FROM public_api_visits_slow_queries WHERE org_id = ${ORG_ID}`);
    await request()
      .put("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 0 });

    const r = await request()
      .get("/api/v1/visits")
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);

    await new Promise((r) => setTimeout(r, 200));
    const n = await countSlowRows();
    expect(n).toBe(0);
  });

  it("does not log fast calls under the default 250ms threshold", async () => {
    await exec(sql`DELETE FROM public_api_visits_slow_queries WHERE org_id = ${ORG_ID}`);
    await request()
      .put("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 250, sampleRate: 1 });

    const r = await request()
      .get("/api/v1/visits")
      .query({ limit: 1 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);

    await new Promise((r) => setTimeout(r, 200));
    const n = await countSlowRows();
    expect(n).toBe(0);
  });

  it("requires admin auth on the listing + config endpoints", async () => {
    const list = await request().get("/api/public-api/visits/slow-queries");
    expect(list.status).toBe(401);
    const cfg = await request().get("/api/public-api/visits/slow-queries/config");
    expect(cfg.status).toBe(401);
    const put = await request()
      .put("/api/public-api/visits/slow-queries/config")
      .send({ thresholdMs: 0, sampleRate: 1 });
    expect(put.status).toBe(401);
  });

  it("captures the raw EXPLAIN plan + rendered SQL, exposed via the detail endpoint", async () => {
    await exec(sql`DELETE FROM public_api_visits_slow_queries WHERE org_id = ${ORG_ID}`);
    await request()
      .put("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1 });

    const call = await request()
      .get("/api/v1/visits")
      .query({ from: "2026-04-01", to: "2026-04-30", limit: 5 })
      .set("X-Api-Key", apiKey);
    expect(call.status).toBe(200);

    await waitForSlowRows(1);

    const list = await request()
      .get("/api/public-api/visits/slow-queries")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(list.status).toBe(200);
    const mine = (list.body.rows as Array<Record<string, unknown>>).filter(
      (row) => Number(row.api_key_id) === apiKeyId,
    );
    expect(mine.length).toBeGreaterThanOrEqual(1);
    const rowId = Number(mine[0]!.id);
    expect(mine[0]!).not.toHaveProperty("plan_json");

    const detail = await request()
      .get(`/api/public-api/visits/slow-queries/${rowId}`)
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(detail.status).toBe(200);
    expect(Number(detail.body.id)).toBe(rowId);
    expect(Array.isArray(detail.body.plan_json)).toBe(true);
    expect(detail.body.plan_json[0]).toHaveProperty("Plan");
    expect(typeof detail.body.sql_text).toBe("string");
    expect((detail.body.sql_text as string)).toMatch(/FROM opd_visits/i);
    expect(Array.isArray(detail.body.sql_params)).toBe(true);
    expect(detail.body.filters.limit).toBe(5);
  });

  it("returns 404 for an unknown id and 400 for a bad id", async () => {
    const missing = await request()
      .get("/api/public-api/visits/slow-queries/99999999")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(missing.status).toBe(404);

    const bad = await request()
      .get("/api/public-api/visits/slow-queries/not-a-number")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(bad.status).toBe(400);
  });

  it("requires admin auth on the detail endpoint", async () => {
    const r = await request().get("/api/public-api/visits/slow-queries/1");
    expect(r.status).toBe(401);
  });
});

describe("slow /v1/visits log retention purger", () => {
  it("config returns default retention (30d) and PUT validates + persists it", async () => {
    await exec(sql`DELETE FROM public_api_visits_slow_query_config WHERE org_id = ${ORG_ID}`);
    const def = await request()
      .get("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(def.status).toBe(200);
    expect(def.body.retentionDays).toBe(30);

    const ok = await request()
      .put("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1, retentionDays: 7 });
    expect(ok.status).toBe(200);
    expect(ok.body.retentionDays).toBe(7);

    const bad = await request()
      .put("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1, retentionDays: 0 });
    expect(bad.status).toBe(400);

    const preserve = await request()
      .put("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1 });
    expect(preserve.status).toBe(200);
    expect(preserve.body.retentionDays).toBe(7);
  });

  it("purges rows older than the org's retention window and records stats", async () => {
    const {
      purgeOldSlowVisitsQueries,
      getSlowVisitsQueryRetentionStats,
    } = await import("../services/public-api/visits-slow-queries");

    await exec(sql`DELETE FROM public_api_visits_slow_queries WHERE org_id = ${ORG_ID}`);
    await request()
      .put("/api/public-api/visits/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1, retentionDays: 30 });

    await exec(sql`
      INSERT INTO public_api_visits_slow_queries
        (org_id, branch_id, api_key_id, filters, db_time_ms, row_count,
         plan_summary, created_at)
      VALUES
        (${ORG_ID}, ${branchId}, ${apiKeyId}, '{}'::jsonb, 100, 0,
         'Limit', NOW() - interval '45 days'),
        (${ORG_ID}, ${branchId}, ${apiKeyId}, '{}'::jsonb, 100, 0,
         'Limit', NOW())
    `);

    const res = await purgeOldSlowVisitsQueries();
    expect(res.cleared).toBeGreaterThanOrEqual(1);

    const remaining = await countSlowRows();
    expect(remaining).toBe(1);

    const stats = await getSlowVisitsQueryRetentionStats(ORG_ID, null);
    expect(stats.retentionDays).toBe(30);
    expect(stats.lastPurgeAt).not.toBeNull();
    expect(stats.lastPurgeCleared).toBeGreaterThanOrEqual(1);
    expect(stats.totalRows).toBeGreaterThanOrEqual(1);
    expect(stats.bytesHeld).toBeGreaterThan(0);
  });

  it("retention-stats endpoint is admin-gated", async () => {
    const anon = await request().get(
      "/api/public-api/visits/slow-queries/retention-stats",
    );
    expect(anon.status).toBe(401);

    const ok = await request()
      .get("/api/public-api/visits/slow-queries/retention-stats")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(ok.status).toBe(200);
    expect(typeof ok.body.retentionDays).toBe("number");
    expect(typeof ok.body.totalRows).toBe("number");
    expect(typeof ok.body.bytesHeld).toBe("number");
  });
});
