import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { createApiKey } from "../services/public-api/api-keys";

/**
 * Task #250: slow `/v1/bills` audit log.
 *
 * Verifies:
 *  1. With a 0ms threshold and sampleRate=1, every `/v1/bills` call is
 *     logged with org/branch/filters/db-time/plan summary.
 *  2. With sampleRate=0, slow calls are NOT logged (sampling is honoured).
 *  3. With the default 250ms threshold, a fast call is NOT logged.
 *  4. The admin list endpoint returns the captured rows for the caller's
 *     org and respects branch scope.
 *  5. The admin config endpoint validates and persists threshold + rate.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__slowbills__${process.pid}_${Date.now().toString(36)}`;
const ORG_ID = 1;

let app: any;
let request: any;

let branchId = 0;
let patientId = 0;
let apiKey = "";
let apiKeyId = 0;
let orgAdminToken = "";
let billId = 0;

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

  await exec(sql`
    ALTER TABLE patient_bills
      ADD COLUMN IF NOT EXISTS cancellation_category varchar(30),
      ADD COLUMN IF NOT EXISTS cancellation_reason text,
      ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
      ADD COLUMN IF NOT EXISTS cancelled_by integer,
      ADD COLUMN IF NOT EXISTS is_cancelled boolean NOT NULL DEFAULT false
  `);

  // Best-effort bootstrap of the slow-queries tables before the app
  // import has finished spinning up — the per-call helpers also do
  // this, so calling it twice is safe.
  const { bootstrapBillsSlowQueries } = await import(
    "../services/public-api/bills-slow-queries"
  );
  await bootstrapBillsSlowQueries();

  // Branch + patient + bill so the SELECT actually has rows to return,
  // then an API key pinned to the branch so the route's branch_id
  // clause isolates us from any pre-existing data.
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`.slice(0, 20)}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pt`.slice(0, 20)}, 'Slow', 'Bills', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  const billRow = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status,
      bill_date, is_cancelled, created_at
    )
    VALUES (
      ${ORG_ID}, ${branchId}, ${`${TAG}-b1`.slice(0, 30)}, ${patientId}, 'opd',
      '[]'::jsonb, 0, 0, 0, 0, 'pending',
      '2026-04-15T10:00:00Z'::timestamptz, false, NOW()
    ) RETURNING id
  `);
  billId = Number((billRow.rows[0] as any).id);

  const created = await createApiKey({
    orgId: ORG_ID, branchId, name: `${TAG}-key`, scopes: ["bills:read"],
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

  // Wipe any prior log rows for this org so assertions on the row count
  // aren't polluted by other parallel tests writing into the same table.
  await exec(sql`DELETE FROM public_api_bills_slow_queries WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM public_api_bills_slow_query_config WHERE org_id = ${ORG_ID}`);
});

afterAll(async () => {
  if (billId) await exec(sql`DELETE FROM patient_bills WHERE id = ${billId}`);
  if (apiKeyId) await exec(sql`DELETE FROM public_api_keys WHERE id = ${apiKeyId}`);
  if (patientId) await exec(sql`DELETE FROM patients WHERE id = ${patientId}`);
  if (branchId)  await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
  await exec(sql`DELETE FROM public_api_bills_slow_queries WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM public_api_bills_slow_query_config WHERE org_id = ${ORG_ID}`);
});

async function countSlowRows(): Promise<number> {
  const r = await exec(sql`
    SELECT COUNT(*)::int AS n
    FROM public_api_bills_slow_queries
    WHERE org_id = ${ORG_ID} AND api_key_id = ${apiKeyId}
  `);
  return Number((r.rows[0] as any).n);
}

// Wait briefly for the post-response audit write to flush. The route
// fires the slow-log INSERT after `res.json(...)` returns, so the
// supertest .then() can resolve before the row is visible. We poll up
// to ~1s rather than sleep blindly to keep the suite snappy.
async function waitForSlowRows(target: number): Promise<number> {
  for (let i = 0; i < 20; i += 1) {
    const n = await countSlowRows();
    if (n >= target) return n;
    await new Promise((r) => setTimeout(r, 50));
  }
  return countSlowRows();
}

describe("Task #250: slow /v1/bills audit log", () => {
  it("config endpoint returns defaults when no row exists", async () => {
    await exec(sql`DELETE FROM public_api_bills_slow_query_config WHERE org_id = ${ORG_ID}`);
    const r = await request()
      .get("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.thresholdMs).toBe(250);
    expect(r.body.sampleRate).toBe(1);
  });

  it("config PUT validates and persists threshold + sampleRate", async () => {
    const r = await request()
      .put("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1 });
    expect(r.status).toBe(200);
    expect(r.body.thresholdMs).toBe(0);
    expect(r.body.sampleRate).toBe(1);

    const bad = await request()
      .put("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: -1, sampleRate: 1 });
    expect(bad.status).toBe(400);

    const bad2 = await request()
      .put("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 100, sampleRate: 5 });
    expect(bad2.status).toBe(400);
  });

  it("logs every call when threshold=0 and sampleRate=1", async () => {
    await exec(sql`DELETE FROM public_api_bills_slow_queries WHERE org_id = ${ORG_ID}`);
    // Threshold=0, sampleRate=1 forces a record on every successful call.
    await request()
      .put("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1 });

    const r = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-04-01", to: "2026-04-30", limit: 10 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);

    const n = await waitForSlowRows(1);
    expect(n).toBeGreaterThanOrEqual(1);

    const list = await request()
      .get("/api/public-api/bills/slow-queries")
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
    // date-only `to` is rolled forward to end-of-day inside the route
    // before being persisted; just assert the prefix to stay tolerant.
    expect(String(filters.to)).toMatch(/^2026-04-30T/);
    expect(filters.limit).toBe(10);
    expect(filters.dateField).toBe("effective");
  });

  it("does not log when sampleRate=0 (sampling is honoured)", async () => {
    await exec(sql`DELETE FROM public_api_bills_slow_queries WHERE org_id = ${ORG_ID}`);
    await request()
      .put("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 0 });

    const r = await request()
      .get("/api/v1/bills")
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);

    // Give the post-response path a moment, then assert nothing was
    // written. We can't poll-for-a-target here because the target is 0,
    // so just sleep briefly and check.
    await new Promise((r) => setTimeout(r, 200));
    const n = await countSlowRows();
    expect(n).toBe(0);
  });

  it("does not log fast calls under the default 250ms threshold", async () => {
    await exec(sql`DELETE FROM public_api_bills_slow_queries WHERE org_id = ${ORG_ID}`);
    await request()
      .put("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 250, sampleRate: 1 });

    const r = await request()
      .get("/api/v1/bills")
      .query({ limit: 1 })
      .set("X-Api-Key", apiKey);
    expect(r.status).toBe(200);

    await new Promise((r) => setTimeout(r, 200));
    const n = await countSlowRows();
    expect(n).toBe(0);
  });

  it("requires admin auth on the listing + config endpoints", async () => {
    const list = await request().get("/api/public-api/bills/slow-queries");
    expect(list.status).toBe(401);
    const cfg = await request().get("/api/public-api/bills/slow-queries/config");
    expect(cfg.status).toBe(401);
    const put = await request()
      .put("/api/public-api/bills/slow-queries/config")
      .send({ thresholdMs: 0, sampleRate: 1 });
    expect(put.status).toBe(401);
  });

  // ── Task #843: drill into one slow row's full plan + SQL ──────────────
  it("captures the raw EXPLAIN plan + rendered SQL, exposed via the detail endpoint", async () => {
    await exec(sql`DELETE FROM public_api_bills_slow_queries WHERE org_id = ${ORG_ID}`);
    await request()
      .put("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1 });

    const call = await request()
      .get("/api/v1/bills")
      .query({ from: "2026-04-01", to: "2026-04-30", limit: 5 })
      .set("X-Api-Key", apiKey);
    expect(call.status).toBe(200);

    await waitForSlowRows(1);

    // Grab the captured row id from the listing.
    const list = await request()
      .get("/api/public-api/bills/slow-queries")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(list.status).toBe(200);
    const mine = (list.body.rows as Array<Record<string, unknown>>).filter(
      (row) => Number(row.api_key_id) === apiKeyId,
    );
    expect(mine.length).toBeGreaterThanOrEqual(1);
    const rowId = Number(mine[0]!.id);
    // The listing deliberately omits the heavy fields.
    expect(mine[0]!).not.toHaveProperty("plan_json");

    const detail = await request()
      .get(`/api/public-api/bills/slow-queries/${rowId}`)
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(detail.status).toBe(200);
    expect(Number(detail.body.id)).toBe(rowId);
    // Raw EXPLAIN (FORMAT JSON) is an array whose first element has a Plan.
    expect(Array.isArray(detail.body.plan_json)).toBe(true);
    expect(detail.body.plan_json[0]).toHaveProperty("Plan");
    // Rendered SQL + bound params are captured.
    expect(typeof detail.body.sql_text).toBe("string");
    expect((detail.body.sql_text as string)).toMatch(/FROM patient_bills/i);
    expect(Array.isArray(detail.body.sql_params)).toBe(true);
    // Filter snapshot round-trips.
    expect(detail.body.filters.limit).toBe(5);
  });

  it("returns 404 for an unknown / out-of-scope id and 400 for a bad id", async () => {
    const missing = await request()
      .get("/api/public-api/bills/slow-queries/99999999")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(missing.status).toBe(404);

    const bad = await request()
      .get("/api/public-api/bills/slow-queries/not-a-number")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(bad.status).toBe(400);
  });

  it("requires admin auth on the detail endpoint", async () => {
    const r = await request().get("/api/public-api/bills/slow-queries/1");
    expect(r.status).toBe(401);
  });
});

describe("Task #842: slow-query log retention purger", () => {
  it("config returns default retention (30d) and PUT validates + persists it", async () => {
    await exec(sql`DELETE FROM public_api_bills_slow_query_config WHERE org_id = ${ORG_ID}`);
    const def = await request()
      .get("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(def.status).toBe(200);
    expect(def.body.retentionDays).toBe(30);

    const ok = await request()
      .put("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1, retentionDays: 7 });
    expect(ok.status).toBe(200);
    expect(ok.body.retentionDays).toBe(7);

    // Out-of-range retention rejected.
    const bad = await request()
      .put("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1, retentionDays: 0 });
    expect(bad.status).toBe(400);

    // Omitting retentionDays preserves the current value (7d).
    const preserve = await request()
      .put("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1 });
    expect(preserve.status).toBe(200);
    expect(preserve.body.retentionDays).toBe(7);
  });

  it("purges rows older than the org's retention window and records stats", async () => {
    const {
      purgeOldSlowBillsQueries,
      getSlowQueryRetentionStats,
    } = await import("../services/public-api/bills-slow-queries");

    await exec(sql`DELETE FROM public_api_bills_slow_queries WHERE org_id = ${ORG_ID}`);
    // Retention = 30d for this org.
    await request()
      .put("/api/public-api/bills/slow-queries/config")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ thresholdMs: 0, sampleRate: 1, retentionDays: 30 });

    // One old row (45d) and one fresh row.
    await exec(sql`
      INSERT INTO public_api_bills_slow_queries
        (org_id, branch_id, api_key_id, filters, db_time_ms, row_count,
         plan_summary, created_at)
      VALUES
        (${ORG_ID}, ${branchId}, ${apiKeyId}, '{}'::jsonb, 100, 0,
         'Limit', NOW() - interval '45 days'),
        (${ORG_ID}, ${branchId}, ${apiKeyId}, '{}'::jsonb, 100, 0,
         'Limit', NOW())
    `);

    const res = await purgeOldSlowBillsQueries();
    expect(res.cleared).toBeGreaterThanOrEqual(1);

    // The fresh row survives, the 45d row is gone.
    const remaining = await countSlowRows();
    expect(remaining).toBe(1);

    const stats = await getSlowQueryRetentionStats(ORG_ID, null);
    expect(stats.retentionDays).toBe(30);
    expect(stats.lastPurgeAt).not.toBeNull();
    expect(stats.lastPurgeCleared).toBeGreaterThanOrEqual(1);
    expect(stats.totalRows).toBeGreaterThanOrEqual(1);
    expect(stats.bytesHeld).toBeGreaterThan(0);
  });

  it("retention-stats endpoint is admin-gated", async () => {
    const anon = await request().get(
      "/api/public-api/bills/slow-queries/retention-stats",
    );
    expect(anon.status).toBe(401);

    const ok = await request()
      .get("/api/public-api/bills/slow-queries/retention-stats")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(ok.status).toBe(200);
    expect(typeof ok.body.retentionDays).toBe("number");
    expect(typeof ok.body.totalRows).toBe("number");
    expect(typeof ok.body.bytesHeld).toBe("number");
  });
});
