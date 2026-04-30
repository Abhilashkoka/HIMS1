import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

let app: any;
let request: any;

// Branch `code` is varchar(20). Keep the tag short enough that
// `${TAG}-a` still fits into 20 chars.
const TAG = `tolhist_${process.pid}`.slice(0, 18);
let branchA = 0;
let branchB = 0;
let userId = 0;
let token = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const a = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-a`}, ${`${TAG} A`}, 'branch', true) RETURNING id
  `);
  branchA = Number((a.rows[0] as any).id);
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-b`}, ${`${TAG} B`}, 'branch', true) RETURNING id
  `);
  branchB = Number((b.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-adm`}, 'x', ${`${TAG} Admin`}, 'org_admin', NULL, true) RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sessionId = Number((s.rows[0] as any).id);
  token = jwt.sign(
    { userId, username: `${TAG}-adm`, role: "org_admin", branchId: null, sessionId, orgId: 1 },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // Touch the tolerance endpoint once so the bootstrap creates the
  // fin_match_tolerances_history table before we INSERT into it.
  await request().get("/api/finance/match-tolerances").set("Authorization", `Bearer ${token}`);

  // Seed three history rows: one org default (older), one for branch A,
  // one for branch B (today, with tab/comma values to exercise CSV escaping).
  await pool.query(
    `INSERT INTO fin_match_tolerances_history (
       org_id, branch_id, action,
       prev_qty_tolerance_pct, prev_price_tolerance_pct, prev_total_tolerance_pct,
       prev_qty_tolerance_abs, prev_price_tolerance_abs, prev_total_tolerance_abs,
       new_qty_tolerance_pct, new_price_tolerance_pct, new_total_tolerance_pct,
       new_qty_tolerance_abs, new_price_tolerance_abs, new_total_tolerance_abs,
       changed_by, changed_at
     ) VALUES
       (1, NULL,      'create', NULL,NULL,NULL,NULL,NULL,NULL, 2,2,1,0,0,0, $1, NOW() - INTERVAL '5 days'),
       (1, $2,        'create', NULL,NULL,NULL,NULL,NULL,NULL, 5,5,5,0,0,0, $1, NOW() - INTERVAL '2 days'),
       (1, $3,        'update', 5,5,5,0,0,0,                  10,10,10,0,0,0, $1, NOW())`,
    [userId, branchA, branchB],
  );
});

describe("GET /api/finance/match-tolerances/history (filters & CSV export)", () => {
  it("returns JSON history including the tag rows and supports branch_id=org filter", async () => {
    const all = await request()
      .get("/api/finance/match-tolerances/history?limit=200")
      .set("Authorization", `Bearer ${token}`);
    expect(all.status).toBe(200);
    const ourRows = all.body.records.filter(
      (r: any) => r.changed_by === userId,
    );
    expect(ourRows.length).toBe(3);

    const orgOnly = await request()
      .get("/api/finance/match-tolerances/history?branch_id=org&limit=200")
      .set("Authorization", `Bearer ${token}`);
    expect(orgOnly.status).toBe(200);
    const orgOurs = orgOnly.body.records.filter(
      (r: any) => r.changed_by === userId,
    );
    expect(orgOurs.length).toBe(1);
    expect(orgOurs[0].branch_id).toBeNull();
  });

  it("filters by branch_id and date range", async () => {
    const branchOnly = await request()
      .get(`/api/finance/match-tolerances/history?branch_id=${branchA}&limit=200`)
      .set("Authorization", `Bearer ${token}`);
    expect(branchOnly.status).toBe(200);
    const ours = branchOnly.body.records.filter(
      (r: any) => r.changed_by === userId,
    );
    expect(ours.length).toBe(1);
    expect(ours[0].branch_id).toBe(branchA);

    // Restrict to recent window — should drop the 5-day-old org row and
    // the 2-day-old branchA row, keeping only today's branchB row.
    const today = new Date().toISOString().slice(0, 10);
    const recent = await request()
      .get(`/api/finance/match-tolerances/history?from_date=${today}&limit=200`)
      .set("Authorization", `Bearer ${token}`);
    expect(recent.status).toBe(200);
    const recentOurs = recent.body.records.filter(
      (r: any) => r.changed_by === userId,
    );
    expect(recentOurs.length).toBe(1);
    expect(recentOurs[0].branch_id).toBe(branchB);
  });

  it("rejects malformed date filters", async () => {
    const r = await request()
      .get(`/api/finance/match-tolerances/history?from_date=2025/01/01`)
      .set("Authorization", `Bearer ${token}`);
    expect(r.status).toBe(400);
  });

  it("rejects out-of-range calendar dates with 400, not 500", async () => {
    const r1 = await request()
      .get(`/api/finance/match-tolerances/history?from_date=2026-99-99`)
      .set("Authorization", `Bearer ${token}`);
    expect(r1.status).toBe(400);

    const r2 = await request()
      .get(`/api/finance/match-tolerances/history?to_date=2025-02-30`)
      .set("Authorization", `Bearer ${token}`);
    expect(r2.status).toBe(400);
  });

  it("streams a CSV with format=csv, including BOM, header row, and all matched rows", async () => {
    const r = await request()
      .get("/api/finance/match-tolerances/history?format=csv&limit=200")
      .set("Authorization", `Bearer ${token}`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/text\/csv/);
    expect(r.headers["content-disposition"]).toMatch(
      /attachment;\s*filename="match-tolerances-history-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const body: string = r.text;
    expect(body.charCodeAt(0)).toBe(0xfeff);
    const lines = body.replace(/^\ufeff/, "").trim().split(/\r\n/);
    const header = lines[0];
    expect(header).toBe(
      [
        "Changed At",
        "Changed By",
        "Scope",
        "Action",
        "Qty % (Before)", "Qty % (After)",
        "Qty Abs (Before)", "Qty Abs (After)",
        "Price % (Before)", "Price % (After)",
        "Price Abs (Before)", "Price Abs (After)",
        "Total % (Before)", "Total % (After)",
        "Total Abs (Before)", "Total Abs (After)",
      ].join(","),
    );
    // Filter to rows we created.
    const ours = lines.slice(1).filter(l => l.includes(`${TAG} Admin`));
    expect(ours.length).toBe(3);
    // Org default row should label scope as "Org default".
    expect(ours.some(l => l.includes(",Org default,"))).toBe(true);
    // Branch rows should resolve to branch names.
    expect(ours.some(l => l.includes(`${TAG} A`))).toBe(true);
    expect(ours.some(l => l.includes(`${TAG} B`))).toBe(true);
  });

  it("CSV export honors branch_id and date filters", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const r = await request()
      .get(`/api/finance/match-tolerances/history?format=csv&branch_id=${branchB}&from_date=${today}`)
      .set("Authorization", `Bearer ${token}`);
    expect(r.status).toBe(200);
    const body: string = r.text;
    const lines = body.replace(/^\ufeff/, "").trim().split(/\r\n/);
    const ours = lines.slice(1).filter(l => l.includes(`${TAG} Admin`));
    expect(ours.length).toBe(1);
    expect(ours[0]).toContain(`${TAG} B`);
    // Update row carries before/after values: 5%→10% on Qty %.
    expect(ours[0]).toContain("5%,10%");
  });
});
