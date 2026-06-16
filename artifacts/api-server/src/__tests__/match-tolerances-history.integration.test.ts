import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

/**
 * End-to-end coverage for the match-tolerance audit history.
 *
 * Exercises artifacts/api-server/src/routes/finance.ts:
 *   PUT  /api/finance/match-tolerances           → writes a history row
 *   GET  /api/finance/match-tolerances/history   → branch-scoped read
 *
 * Verifies:
 *   - PUT writes a 'create' history row with NULL prev values and the new
 *     values, in both org-default and branch-override scope
 *   - PUT writes an 'update' history row with the previous values captured
 *     from the existing row and the newly-saved values
 *   - GET history is branch-scoped: a branch-restricted user sees only
 *     their branch's rows + org-default rows, not other branches
 */

let app: any;
let request: any;

// auth_branches.code is varchar(20). Keep TAG short so `${TAG}-bX` fits.
const TAG = `tolaud_${process.pid}`.slice(0, 14);

let branchA = 0;
let branchB = 0;

let adminUserId = 0;
let adminToken = "";

let branchUserId = 0;
let branchUserToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function makeUser(opts: {
  username: string;
  role: string;
  branchId: number | null;
}): Promise<{ userId: number; token: string }> {
  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${opts.username}, 'x', ${opts.username}, ${opts.role}, ${opts.branchId}, true)
    RETURNING id
  `);
  const userId = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${opts.branchId}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  const sessionId = Number((s.rows[0] as any).id);
  const token = jwt.sign(
    {
      userId,
      username: opts.username,
      role: opts.role,
      branchId: opts.branchId,
      sessionId,
      orgId: 1,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
  return { userId, token };
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const a = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-a`.slice(0, 20)}, ${`${TAG} A`}, 'branch', true) RETURNING id
  `);
  branchA = Number((a.rows[0] as any).id);
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-b`.slice(0, 20)}, ${`${TAG} B`}, 'branch', true) RETURNING id
  `);
  branchB = Number((b.rows[0] as any).id);

  // Org admin (sees every branch).
  const adm = await makeUser({
    username: `${TAG}-adm`,
    role: "org_admin",
    branchId: null,
  });
  adminUserId = adm.userId;
  adminToken = adm.token;

  // Non-admin user pinned to branchA. With no rbac role rows, the engine's
  // getUserBranchScope falls back to auth_users.branch_id, so this user's
  // effective scope is [branchA].
  const fu = await makeUser({
    username: `${TAG}-fu`,
    role: "finance_user",
    branchId: branchA,
  });
  branchUserId = fu.userId;
  branchUserToken = fu.token;

  // Touch the route once so bootstrap creates fin_match_tolerances and
  // fin_match_tolerances_history before our INSERT/PUT calls run.
  await request().get("/api/finance/match-tolerances")
    .set("Authorization", `Bearer ${adminToken}`);
});

afterAll(async () => {
  // Restore global state so downstream test files (e.g. three-way-match)
  // don't see a polluted org-default tolerance row. branchA/branchB rows
  // belong to branches we created in this file, so they cannot affect
  // unrelated suites.
  await pool.query(`DELETE FROM fin_match_tolerances WHERE org_id=1 AND branch_id IS NULL`);
});

describe("PUT /api/finance/match-tolerances writes audit history", () => {
  it("writes a 'create' history row for the org-default scope (branch_id NULL, prev all NULL)", async () => {
    // Start clean for the org-default scope: no existing row, no prior history.
    await pool.query(`DELETE FROM fin_match_tolerances WHERE org_id=1 AND branch_id IS NULL`);
    await pool.query(
      `DELETE FROM fin_match_tolerances_history WHERE org_id=1 AND branch_id IS NULL AND changed_by=$1`,
      [adminUserId],
    );

    const r = await request()
      .put("/api/finance/match-tolerances")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        qty_tolerance_pct: 3,
        price_tolerance_pct: 4,
        total_tolerance_pct: 2,
        qty_tolerance_abs: 0,
        price_tolerance_abs: 0,
        total_tolerance_abs: 0,
      });
    expect(r.status).toBe(200);
    expect(r.body.branch_id).toBeNull();
    expect(Number(r.body.qty_tolerance_pct)).toBe(3);

    const hist = await pool.query(
      `SELECT * FROM fin_match_tolerances_history
       WHERE org_id=1 AND branch_id IS NULL AND changed_by=$1
       ORDER BY changed_at DESC, id DESC`,
      [adminUserId],
    );
    expect(hist.rows.length).toBe(1);
    const row = hist.rows[0];
    expect(row.action).toBe("create");
    // prev values must all be NULL on a create.
    expect(row.prev_qty_tolerance_pct).toBeNull();
    expect(row.prev_price_tolerance_pct).toBeNull();
    expect(row.prev_total_tolerance_pct).toBeNull();
    expect(row.prev_qty_tolerance_abs).toBeNull();
    expect(row.prev_price_tolerance_abs).toBeNull();
    expect(row.prev_total_tolerance_abs).toBeNull();
    // new values match the PUT body.
    expect(Number(row.new_qty_tolerance_pct)).toBe(3);
    expect(Number(row.new_price_tolerance_pct)).toBe(4);
    expect(Number(row.new_total_tolerance_pct)).toBe(2);
    expect(Number(row.new_qty_tolerance_abs)).toBe(0);
    expect(Number(row.new_price_tolerance_abs)).toBe(0);
    expect(Number(row.new_total_tolerance_abs)).toBe(0);
  });

  it("writes an 'update' history row for the org-default scope capturing the previous values", async () => {
    // Precondition: an org-default row already exists (from the create test
    // above). Re-PUT with new values and assert prev values match what was
    // saved before, new values match the second PUT.
    const r = await request()
      .put("/api/finance/match-tolerances")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        qty_tolerance_pct: 6,
        price_tolerance_pct: 7,
        total_tolerance_pct: 5,
        qty_tolerance_abs: 1,
        price_tolerance_abs: 2,
        total_tolerance_abs: 3,
      });
    expect(r.status).toBe(200);
    expect(Number(r.body.qty_tolerance_pct)).toBe(6);

    // Most recent history row for org-default scope by this admin.
    const hist = await pool.query(
      `SELECT * FROM fin_match_tolerances_history
       WHERE org_id=1 AND branch_id IS NULL AND changed_by=$1
       ORDER BY changed_at DESC, id DESC LIMIT 1`,
      [adminUserId],
    );
    expect(hist.rows.length).toBe(1);
    const row = hist.rows[0];
    expect(row.action).toBe("update");
    // prev values are the row that existed before this PUT (3/4/2/0/0/0).
    expect(Number(row.prev_qty_tolerance_pct)).toBe(3);
    expect(Number(row.prev_price_tolerance_pct)).toBe(4);
    expect(Number(row.prev_total_tolerance_pct)).toBe(2);
    expect(Number(row.prev_qty_tolerance_abs)).toBe(0);
    expect(Number(row.prev_price_tolerance_abs)).toBe(0);
    expect(Number(row.prev_total_tolerance_abs)).toBe(0);
    // new values are the PUT body.
    expect(Number(row.new_qty_tolerance_pct)).toBe(6);
    expect(Number(row.new_price_tolerance_pct)).toBe(7);
    expect(Number(row.new_total_tolerance_pct)).toBe(5);
    expect(Number(row.new_qty_tolerance_abs)).toBe(1);
    expect(Number(row.new_price_tolerance_abs)).toBe(2);
    expect(Number(row.new_total_tolerance_abs)).toBe(3);
  });

  it("writes a 'create' history row tagged to the branch when saving a branch override", async () => {
    // Clean state for branchA so we exercise the create path.
    await pool.query(`DELETE FROM fin_match_tolerances WHERE org_id=1 AND branch_id=$1`, [branchA]);
    await pool.query(
      `DELETE FROM fin_match_tolerances_history WHERE org_id=1 AND branch_id=$1 AND changed_by=$2`,
      [branchA, adminUserId],
    );

    const r = await request()
      .put("/api/finance/match-tolerances")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        branch_id: branchA,
        qty_tolerance_pct: 8,
        price_tolerance_pct: 9,
        total_tolerance_pct: 10,
      });
    expect(r.status).toBe(200);
    expect(r.body.branch_id).toBe(branchA);

    const hist = await pool.query(
      `SELECT * FROM fin_match_tolerances_history
       WHERE org_id=1 AND branch_id=$1 AND changed_by=$2
       ORDER BY changed_at DESC, id DESC`,
      [branchA, adminUserId],
    );
    expect(hist.rows.length).toBe(1);
    const row = hist.rows[0];
    expect(row.action).toBe("create");
    expect(row.branch_id).toBe(branchA);
    expect(row.prev_qty_tolerance_pct).toBeNull();
    expect(row.prev_price_tolerance_pct).toBeNull();
    expect(row.prev_total_tolerance_pct).toBeNull();
    expect(Number(row.new_qty_tolerance_pct)).toBe(8);
    expect(Number(row.new_price_tolerance_pct)).toBe(9);
    expect(Number(row.new_total_tolerance_pct)).toBe(10);
  });

  it("writes an 'update' history row for a branch override capturing the previous values", async () => {
    // Precondition: branchA row already exists (from create test above).
    const r = await request()
      .put("/api/finance/match-tolerances")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        branch_id: branchA,
        qty_tolerance_pct: 12,
        price_tolerance_pct: 13,
        total_tolerance_pct: 14,
      });
    expect(r.status).toBe(200);

    const hist = await pool.query(
      `SELECT * FROM fin_match_tolerances_history
       WHERE org_id=1 AND branch_id=$1 AND changed_by=$2
       ORDER BY changed_at DESC, id DESC LIMIT 1`,
      [branchA, adminUserId],
    );
    expect(hist.rows.length).toBe(1);
    const row = hist.rows[0];
    expect(row.action).toBe("update");
    expect(row.branch_id).toBe(branchA);
    expect(Number(row.prev_qty_tolerance_pct)).toBe(8);
    expect(Number(row.prev_price_tolerance_pct)).toBe(9);
    expect(Number(row.prev_total_tolerance_pct)).toBe(10);
    expect(Number(row.new_qty_tolerance_pct)).toBe(12);
    expect(Number(row.new_price_tolerance_pct)).toBe(13);
    expect(Number(row.new_total_tolerance_pct)).toBe(14);
  });
});

describe("DELETE /api/finance/match-tolerances writes a 'delete' history row", () => {
  it("captures prev_* values, NULL new_*, and the deleting user's id", async () => {
    // Clean state for branchA so we exercise create → delete in isolation.
    await pool.query(`DELETE FROM fin_match_tolerances WHERE org_id=1 AND branch_id=$1`, [branchA]);
    await pool.query(
      `DELETE FROM fin_match_tolerances_history WHERE org_id=1 AND branch_id=$1`,
      [branchA],
    );

    // 1) Create a branch override with distinguishable values.
    const created = await request()
      .put("/api/finance/match-tolerances")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        branch_id: branchA,
        qty_tolerance_pct: 21,
        price_tolerance_pct: 22,
        total_tolerance_pct: 23,
        qty_tolerance_abs: 4,
        price_tolerance_abs: 5,
        total_tolerance_abs: 6,
      });
    expect(created.status).toBe(200);

    // 2) Remove the override. The branch reverts to org-default and a 'delete'
    //    history row should be written.
    const removed = await request()
      .delete(`/api/finance/match-tolerances?branch_id=${branchA}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(removed.status).toBe(200);
    expect(removed.body.deleted).toBe(1);

    // The override row itself is gone.
    const remaining = await pool.query(
      `SELECT * FROM fin_match_tolerances WHERE org_id=1 AND branch_id=$1`,
      [branchA],
    );
    expect(remaining.rows.length).toBe(0);

    // Newest history row for branchA is the delete, with prev_* captured from
    // the override we removed, all new_* NULL, and changed_by = the admin who
    // issued the DELETE.
    const row = (await pool.query(
      `SELECT * FROM fin_match_tolerances_history
       WHERE org_id=1 AND branch_id=$1
       ORDER BY changed_at DESC, id DESC LIMIT 1`,
      [branchA],
    )).rows[0];
    expect(row.action).toBe("delete");
    expect(row.branch_id).toBe(branchA);
    expect(row.changed_by).toBe(adminUserId);
    // prev_* mirror the override that was removed.
    expect(Number(row.prev_qty_tolerance_pct)).toBe(21);
    expect(Number(row.prev_price_tolerance_pct)).toBe(22);
    expect(Number(row.prev_total_tolerance_pct)).toBe(23);
    expect(Number(row.prev_qty_tolerance_abs)).toBe(4);
    expect(Number(row.prev_price_tolerance_abs)).toBe(5);
    expect(Number(row.prev_total_tolerance_abs)).toBe(6);
    // new_* must all be NULL on a delete (the "after" state is org-default).
    expect(row.new_qty_tolerance_pct).toBeNull();
    expect(row.new_price_tolerance_pct).toBeNull();
    expect(row.new_total_tolerance_pct).toBeNull();
    expect(row.new_qty_tolerance_abs).toBeNull();
    expect(row.new_price_tolerance_abs).toBeNull();
    expect(row.new_total_tolerance_abs).toBeNull();
  });

  it("renders the delete row in the history list with blank 'after' values", async () => {
    // Self-contained: arrange a fresh create → delete on branchA so this test
    // does not depend on ordering relative to the write/no-op tests.
    await pool.query(`DELETE FROM fin_match_tolerances WHERE org_id=1 AND branch_id=$1`, [branchA]);
    await pool.query(`DELETE FROM fin_match_tolerances_history WHERE org_id=1 AND branch_id=$1`, [branchA]);
    const created = await request()
      .put("/api/finance/match-tolerances")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        branch_id: branchA,
        qty_tolerance_pct: 21,
        price_tolerance_pct: 22,
        total_tolerance_pct: 23,
        qty_tolerance_abs: 4,
        price_tolerance_abs: 5,
        total_tolerance_abs: 6,
      });
    expect(created.status).toBe(200);
    const removed = await request()
      .delete(`/api/finance/match-tolerances?branch_id=${branchA}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(removed.status).toBe(200);

    // The delete row must surface in the JSON list with the action label and
    // empty new_* ("after") cells.
    const list = await request()
      .get(`/api/finance/match-tolerances/history?branch_id=${branchA}&limit=200`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    const del = list.body.records.find((r: any) => r.action === "delete" && r.branch_id === branchA);
    expect(del).toBeTruthy();
    expect(del.new_qty_tolerance_pct).toBeNull();
    expect(del.new_total_tolerance_abs).toBeNull();
    expect(Number(del.prev_qty_tolerance_pct)).toBe(21);

    const csv = await request()
      .get(`/api/finance/match-tolerances/history?branch_id=${branchA}&format=csv`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");

    // Parse the CSV against its own header so column positions are not hardcoded.
    // The leading "\uFEFF" BOM is stripped before splitting the header row.
    const splitCsv = (line: string): string[] => {
      const out: string[] = [];
      let cur = "";
      let inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQ) {
          if (ch === '"') {
            if (line[i + 1] === '"') { cur += '"'; i++; } else { inQ = false; }
          } else cur += ch;
        } else if (ch === '"') inQ = true;
        else if (ch === ",") { out.push(cur); cur = ""; }
        else cur += ch;
      }
      out.push(cur);
      return out;
    };
    const rows = csv.text.replace(/^\uFEFF/, "").split("\r\n").filter((l: string) => l.length > 0);
    const header = splitCsv(rows[0]);
    const idx = (name: string) => header.indexOf(name);
    const deleteRow = rows.slice(1).map(splitCsv).find((c: any) => c[idx("Action")] === "delete");
    expect(deleteRow).toBeTruthy();
    // "Before" carries the captured override values; every "After" cell is blank.
    expect(deleteRow![idx("Qty % (Before)")]).toBe("21%");
    expect(deleteRow![idx("Qty Abs (Before)")]).toBe("4");
    expect(deleteRow![idx("Qty % (After)")]).toBe("");
    expect(deleteRow![idx("Qty Abs (After)")]).toBe("");
    expect(deleteRow![idx("Price % (After)")]).toBe("");
    expect(deleteRow![idx("Price Abs (After)")]).toBe("");
    expect(deleteRow![idx("Total % (After)")]).toBe("");
    expect(deleteRow![idx("Total Abs (After)")]).toBe("");
  });

  it("is a no-op (deleted:0, no new history row) when there is no override to remove", async () => {
    // branchA override was already removed above, so a second DELETE is a no-op.
    const before = (await pool.query(
      `SELECT COUNT(*)::int AS n FROM fin_match_tolerances_history WHERE org_id=1 AND branch_id=$1`,
      [branchA],
    )).rows[0].n;

    const removed = await request()
      .delete(`/api/finance/match-tolerances?branch_id=${branchA}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(removed.status).toBe(200);
    expect(removed.body.deleted).toBe(0);

    const after = (await pool.query(
      `SELECT COUNT(*)::int AS n FROM fin_match_tolerances_history WHERE org_id=1 AND branch_id=$1`,
      [branchA],
    )).rows[0].n;
    expect(after).toBe(before);
  });

  it("rejects a DELETE for a branch outside the caller's scope with 403 and writes no history", async () => {
    // Seed an override on branchB so there would be something to delete.
    await pool.query(`DELETE FROM fin_match_tolerances WHERE org_id=1 AND branch_id=$1`, [branchB]);
    await pool.query(
      `DELETE FROM fin_match_tolerances_history WHERE org_id=1 AND branch_id=$1`,
      [branchB],
    );
    const created = await request()
      .put("/api/finance/match-tolerances")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ branch_id: branchB, qty_tolerance_pct: 31, price_tolerance_pct: 32, total_tolerance_pct: 33 });
    expect(created.status).toBe(200);

    // Branch user is scoped to branchA only; deleting branchB must be blocked.
    const forbidden = await request()
      .delete(`/api/finance/match-tolerances?branch_id=${branchB}`)
      .set("Authorization", `Bearer ${branchUserToken}`);
    expect(forbidden.status).toBe(403);

    // The override is untouched and no delete history row was written.
    const still = await pool.query(
      `SELECT * FROM fin_match_tolerances WHERE org_id=1 AND branch_id=$1`,
      [branchB],
    );
    expect(still.rows.length).toBe(1);
    const delRows = await pool.query(
      `SELECT * FROM fin_match_tolerances_history WHERE org_id=1 AND branch_id=$1 AND action='delete'`,
      [branchB],
    );
    expect(delRows.rows.length).toBe(0);

    // Cleanup branchB so the later restore test starts clean.
    await pool.query(`DELETE FROM fin_match_tolerances WHERE org_id=1 AND branch_id=$1`, [branchB]);
    await pool.query(`DELETE FROM fin_match_tolerances_history WHERE org_id=1 AND branch_id=$1`, [branchB]);
  });

  it("requires branch_id (400) when no branch is supplied", async () => {
    const r = await request()
      .delete(`/api/finance/match-tolerances`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(400);
  });
});

describe("Restore a deleted branch override from history", () => {
  it("re-creates the override using prev_* values from the delete row and writes a 'create' history entry", async () => {
    // Arrange: clean state for branchB so we don't collide with other tests.
    await pool.query(`DELETE FROM fin_match_tolerances WHERE org_id=1 AND branch_id=$1`, [branchB]);
    await pool.query(
      `DELETE FROM fin_match_tolerances_history WHERE org_id=1 AND branch_id=$1`,
      [branchB],
    );

    // 1) Create a branch override with distinguishable values.
    const created = await request()
      .put("/api/finance/match-tolerances")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        branch_id: branchB,
        qty_tolerance_pct: 11,
        price_tolerance_pct: 12,
        total_tolerance_pct: 13,
        qty_tolerance_abs: 1,
        price_tolerance_abs: 2,
        total_tolerance_abs: 3,
      });
    expect(created.status).toBe(200);

    // 2) Remove the branch override so the next history row is a 'delete'
    //    capturing the values we just saved.
    const removed = await request()
      .delete(`/api/finance/match-tolerances?branch_id=${branchB}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(removed.status).toBe(200);

    const deleteRow = (await pool.query(
      `SELECT * FROM fin_match_tolerances_history
       WHERE org_id=1 AND branch_id=$1 AND action='delete'
       ORDER BY changed_at DESC, id DESC LIMIT 1`,
      [branchB],
    )).rows[0];
    expect(deleteRow).toBeTruthy();
    expect(Number(deleteRow.prev_qty_tolerance_pct)).toBe(11);

    // 3) Simulate the "Restore" button: PUT the prev_* values from the
    //    delete history row back as the new tolerance for the branch.
    const restored = await request()
      .put("/api/finance/match-tolerances")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        branch_id: branchB,
        qty_tolerance_pct: deleteRow.prev_qty_tolerance_pct,
        price_tolerance_pct: deleteRow.prev_price_tolerance_pct,
        total_tolerance_pct: deleteRow.prev_total_tolerance_pct,
        qty_tolerance_abs: deleteRow.prev_qty_tolerance_abs,
        price_tolerance_abs: deleteRow.prev_price_tolerance_abs,
        total_tolerance_abs: deleteRow.prev_total_tolerance_abs,
      });
    expect(restored.status).toBe(200);
    expect(restored.body.branch_id).toBe(branchB);
    expect(Number(restored.body.qty_tolerance_pct)).toBe(11);
    expect(Number(restored.body.price_tolerance_pct)).toBe(12);
    expect(Number(restored.body.total_tolerance_pct)).toBe(13);
    expect(Number(restored.body.qty_tolerance_abs)).toBe(1);
    expect(Number(restored.body.price_tolerance_abs)).toBe(2);
    expect(Number(restored.body.total_tolerance_abs)).toBe(3);

    // 4) Newest history row for branchB must be a 'create' (because the
    //    override row had been deleted), with NULL prev_* and the restored
    //    values as new_*.
    const latest = (await pool.query(
      `SELECT * FROM fin_match_tolerances_history
       WHERE org_id=1 AND branch_id=$1
       ORDER BY changed_at DESC, id DESC LIMIT 1`,
      [branchB],
    )).rows[0];
    expect(latest.action).toBe("create");
    expect(latest.prev_qty_tolerance_pct).toBeNull();
    expect(latest.prev_price_tolerance_pct).toBeNull();
    expect(latest.prev_total_tolerance_pct).toBeNull();
    expect(Number(latest.new_qty_tolerance_pct)).toBe(11);
    expect(Number(latest.new_price_tolerance_pct)).toBe(12);
    expect(Number(latest.new_total_tolerance_pct)).toBe(13);
    expect(Number(latest.new_qty_tolerance_abs)).toBe(1);
    expect(Number(latest.new_price_tolerance_abs)).toBe(2);
    expect(Number(latest.new_total_tolerance_abs)).toBe(3);

    // 5) The restore is permission-gated identically to editing tolerances
    //    (requireRbac finance/edit). A branch user not scoped to branchB
    //    must be rejected with 403.
    const forbidden = await request()
      .put("/api/finance/match-tolerances")
      .set("Authorization", `Bearer ${branchUserToken}`)
      .send({
        branch_id: branchB,
        qty_tolerance_pct: deleteRow.prev_qty_tolerance_pct,
        price_tolerance_pct: deleteRow.prev_price_tolerance_pct,
        total_tolerance_pct: deleteRow.prev_total_tolerance_pct,
      });
    expect(forbidden.status).toBe(403);
  });
});

describe("GET /api/finance/match-tolerances/history is branch-scoped", () => {
  it("returns rows in the user's branch scope only (org-default + own branch, never other branches)", async () => {
    // Seed three history rows tagged to a single distinguishable changed_by
    // so we can assert exactly which ones the branch user sees.
    //
    // We use the admin's userId as changed_by purely as a marker — the
    // visibility check the route enforces is on branch_id, not changed_by.
    await pool.query(
      `DELETE FROM fin_match_tolerances_history
       WHERE org_id=1 AND changed_by=$1 AND (branch_id IS NULL OR branch_id IN ($2,$3))`,
      [adminUserId, branchA, branchB],
    );
    await pool.query(
      `INSERT INTO fin_match_tolerances_history (
         org_id, branch_id, action,
         prev_qty_tolerance_pct, prev_price_tolerance_pct, prev_total_tolerance_pct,
         prev_qty_tolerance_abs, prev_price_tolerance_abs, prev_total_tolerance_abs,
         new_qty_tolerance_pct, new_price_tolerance_pct, new_total_tolerance_pct,
         new_qty_tolerance_abs, new_price_tolerance_abs, new_total_tolerance_abs,
         changed_by, changed_at
       ) VALUES
         (1, NULL, 'create', NULL,NULL,NULL,NULL,NULL,NULL, 2,2,1,0,0,0, $1, NOW() - INTERVAL '3 days'),
         (1, $2,   'create', NULL,NULL,NULL,NULL,NULL,NULL, 5,5,5,0,0,0, $1, NOW() - INTERVAL '2 days'),
         (1, $3,   'create', NULL,NULL,NULL,NULL,NULL,NULL, 7,7,7,0,0,0, $1, NOW() - INTERVAL '1 day')`,
      [adminUserId, branchA, branchB],
    );

    // Branch user (scope = [branchA]) should see the org-default row and
    // their own branchA row, but NOT branchB.
    const branchView = await request()
      .get("/api/finance/match-tolerances/history?limit=200")
      .set("Authorization", `Bearer ${branchUserToken}`);
    expect(branchView.status).toBe(200);
    const branchSeeded = branchView.body.records.filter(
      (r: any) => r.changed_by === adminUserId,
    );
    const branchIds = branchSeeded.map((r: any) => r.branch_id).sort(
      (x: any, y: any) => (x ?? -1) - (y ?? -1),
    );
    // Exactly NULL (org default) + branchA, no branchB leakage.
    expect(branchIds).toEqual([null, branchA]);
    expect(branchSeeded.some((r: any) => r.branch_id === branchB)).toBe(false);

    // Admin (scope = null) sees all three of our seeded rows.
    const adminView = await request()
      .get("/api/finance/match-tolerances/history?limit=200")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(adminView.status).toBe(200);
    const adminSeeded = adminView.body.records.filter(
      (r: any) => r.changed_by === adminUserId,
    );
    const adminBranchIds = adminSeeded.map((r: any) => r.branch_id).sort(
      (x: any, y: any) => (x ?? -1) - (y ?? -1),
    );
    expect(adminBranchIds).toEqual([null, branchA, branchB]);
  });

  it("rejects an explicit ?branch_id filter that is outside the caller's branch scope with 403", async () => {
    // branchB is NOT in the branch user's scope ([branchA]).
    const r = await request()
      .get(`/api/finance/match-tolerances/history?branch_id=${branchB}`)
      .set("Authorization", `Bearer ${branchUserToken}`);
    expect(r.status).toBe(403);
  });
});

describe("GET /api/finance/match-tolerances/history?format=csv is branch-scoped", () => {
  // The CSV export shares the branch-scope WHERE clause with the JSON read in
  // finance.ts (the scope is applied before the format branch). These tests
  // pin that down so a regression dropping the branch filter on the CSV path
  // can't silently leak other branches' tolerance edits into a downloaded
  // audit pack.
  function csvBodyLines(text: string): string[] {
    return text.replace(/^\ufeff/, "").trim().split(/\r\n/).slice(1);
  }

  beforeAll(async () => {
    // Seed three history rows tagged to the admin's userId as a marker so we
    // can isolate exactly the rows under test: one org-default, one branchA,
    // one branchB. The branch names ("${TAG} A"/"${TAG} B") and the admin's
    // full_name ("${TAG}-adm") are unique enough to filter CSV lines on.
    await pool.query(
      `DELETE FROM fin_match_tolerances_history
       WHERE org_id=1 AND changed_by=$1 AND (branch_id IS NULL OR branch_id IN ($2,$3))`,
      [adminUserId, branchA, branchB],
    );
    await pool.query(
      `INSERT INTO fin_match_tolerances_history (
         org_id, branch_id, action,
         prev_qty_tolerance_pct, prev_price_tolerance_pct, prev_total_tolerance_pct,
         prev_qty_tolerance_abs, prev_price_tolerance_abs, prev_total_tolerance_abs,
         new_qty_tolerance_pct, new_price_tolerance_pct, new_total_tolerance_pct,
         new_qty_tolerance_abs, new_price_tolerance_abs, new_total_tolerance_abs,
         changed_by, changed_at
       ) VALUES
         (1, NULL, 'create', NULL,NULL,NULL,NULL,NULL,NULL, 2,2,1,0,0,0, $1, NOW() - INTERVAL '3 days'),
         (1, $2,   'create', NULL,NULL,NULL,NULL,NULL,NULL, 5,5,5,0,0,0, $1, NOW() - INTERVAL '2 days'),
         (1, $3,   'create', NULL,NULL,NULL,NULL,NULL,NULL, 7,7,7,0,0,0, $1, NOW() - INTERVAL '1 day')`,
      [adminUserId, branchA, branchB],
    );
  });

  it("a branch-restricted user's CSV contains only org-default + own branch rows, never other branches", async () => {
    const r = await request()
      .get("/api/finance/match-tolerances/history?format=csv")
      .set("Authorization", `Bearer ${branchUserToken}`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/text\/csv/);

    // Restrict to the rows we seeded (changed_by = admin's full_name).
    const ours = csvBodyLines(r.text).filter((l) => l.includes(`${TAG}-adm`));
    // Org default + branchA only — two rows.
    expect(ours.length).toBe(2);
    expect(ours.some((l) => l.includes(",Org default,"))).toBe(true);
    expect(ours.some((l) => l.includes(`${TAG} A`))).toBe(true);
    // branchB must never leak into the branch user's downloaded CSV.
    expect(ours.some((l) => l.includes(`${TAG} B`))).toBe(false);
  });

  it("an org admin's CSV contains all branches (org-default + branchA + branchB)", async () => {
    const r = await request()
      .get("/api/finance/match-tolerances/history?format=csv")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);

    const ours = csvBodyLines(r.text).filter((l) => l.includes(`${TAG}-adm`));
    expect(ours.length).toBe(3);
    expect(ours.some((l) => l.includes(",Org default,"))).toBe(true);
    expect(ours.some((l) => l.includes(`${TAG} A`))).toBe(true);
    expect(ours.some((l) => l.includes(`${TAG} B`))).toBe(true);
  });
});
