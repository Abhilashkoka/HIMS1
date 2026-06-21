import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Task #1061: Admin EXPLAIN ANALYZE introspection for `/v1/patients`.
 *
 * Mirrors `public-api-bills-explain.integration.test.ts`. Verifies:
 *  1. The route requires authentication.
 *  2. An org_admin can fetch a plan + summary; the JSON shape is stable.
 *  3. The `dateField` toggle (registered_at default / created_at) is
 *     honoured and reflected in the summary's expected index.
 *  4. The branch-scoped variant (branchId=) reports the branch composite
 *     as the expected index.
 *  5. Invalid `from`/`to`/`dateField` returns 400 with a clear error.
 *  6. Cross-tenant safety: the org_id in the explained query is the
 *     caller's org, not whatever is in the request URL.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__patientsexplain__${process.pid}_${Date.now().toString(36)}`;

let app: any;
let request: any;

let orgAdminToken = "";
const ORG_X = 99237;

function tokenFor(opts: {
  uid: number; sid: number; role: string; orgId: number; branchId: number | null;
}) {
  return jwt.sign(
    { userId: opts.uid, username: TAG, role: opts.role, branchId: opts.branchId, sessionId: opts.sid, orgId: opts.orgId },
    JWT_SECRET, { expiresIn: "1h" },
  );
}

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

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

  // Make sure the patients date-range indexes exist so EXPLAIN ANALYZE
  // has something to pick up. The boot path does the same on app import —
  // best-effort + idempotent.
  const { bootstrapPatientsRegisteredAtIndexes, _resetBootstrapForTests } =
    await import("../services/public-api/patients-registered-at-indexes");
  try {
    _resetBootstrapForTests();
    await bootstrapPatientsRegisteredAtIndexes();
  } catch { /* idempotent */ }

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
  orgAdminToken = tokenFor({ uid, sid, role: "org_admin", orgId: ORG_X, branchId: null });
});

describe("Task #1061: GET /api/public-api/patients/explain", () => {
  it("requires authentication", async () => {
    const r = await request().get("/api/public-api/patients/explain");
    expect(r.status).toBe(401);
  });

  it("returns a parseable plan + summary for an org_admin", async () => {
    const r = await request()
      .get("/api/public-api/patients/explain?from=2026-01-01&to=2026-01-31")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.orgId).toBe(ORG_X);
    expect(r.body.branchId).toBeNull();
    expect(r.body.filters.from).toBe("2026-01-01T00:00:00.000Z");
    expect(r.body.filters.to).toBeTruthy();
    expect(r.body.filters.dateField).toBe("registered_at");
    expect(r.body.filters.limit).toBe(50);
    expect(r.body.summary).toBeDefined();
    expect(typeof r.body.summary.executionTimeMs).toBe("number");
    expect(typeof r.body.summary.planningTimeMs).toBe("number");
    expect(Array.isArray(r.body.summary.indexesUsed)).toBe(true);
    expect(r.body.summary.expectedIndex).toBe("patients_org_registered_at_idx");
    expect(typeof r.body.summary.usesPatientsDateRangeIndex).toBe("boolean");
    expect(typeof r.body.summary.topNodeType).toBe("string");
    // Plan is the raw EXPLAIN JSON output (an array with one element).
    expect(Array.isArray(r.body.plan)).toBe(true);
    expect(r.body.plan[0]?.Plan).toBeDefined();
  });

  it("honours the dateField=created_at toggle", async () => {
    const r = await request()
      .get("/api/public-api/patients/explain?dateField=created_at")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.filters.dateField).toBe("created_at");
    expect(r.body.summary.expectedIndex).toBe("patients_org_created_at_idx");
  });

  it("reports the branch composite when branchId is supplied", async () => {
    const r = await request()
      .get("/api/public-api/patients/explain?branchId=7")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.branchId).toBe(7);
    expect(r.body.summary.expectedIndex).toBe("patients_org_branch_registered_at_idx");
  });

  it("reports the branch+created_at composite when branchId + dateField=created_at", async () => {
    const r = await request()
      .get("/api/public-api/patients/explain?branchId=7&dateField=created_at")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.branchId).toBe(7);
    expect(r.body.summary.expectedIndex).toBe("patients_org_branch_created_at_idx");
  });

  it("rejects invalid 'from' with 400", async () => {
    const r = await request()
      .get("/api/public-api/patients/explain?from=not-a-date")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/from/i);
  });

  it("rejects from > to with 400", async () => {
    const r = await request()
      .get("/api/public-api/patients/explain?from=2026-03-01&to=2026-01-01")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/from/i);
  });

  it("rejects an invalid dateField with 400", async () => {
    const r = await request()
      .get("/api/public-api/patients/explain?dateField=updated_at")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/dateField/i);
    expect(r.body.allowed).toEqual(["registered_at", "created_at"]);
  });

  it("clamps a negative limit to a valid value instead of 500ing", async () => {
    const r = await request()
      .get("/api/public-api/patients/explain?limit=-1")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.filters.limit).toBe(1);
  });

  it("clamps an oversized limit down to the 200 hard cap", async () => {
    const r = await request()
      .get("/api/public-api/patients/explain?limit=9999")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.filters.limit).toBe(200);
  });

  it("rejects an invalid branchId with 400", async () => {
    const r = await request()
      .get("/api/public-api/patients/explain?branchId=-1")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/branchId/i);
  });

  it("explains the caller's org_id, not anything from the URL", async () => {
    const r = await request()
      .get("/api/public-api/patients/explain")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.orgId).toBe(ORG_X);
    // The plan should contain the literal org_id filter for this caller.
    const planJson = JSON.stringify(r.body.plan);
    expect(planJson).toContain(`org_id = ${ORG_X}`);
  });
});
