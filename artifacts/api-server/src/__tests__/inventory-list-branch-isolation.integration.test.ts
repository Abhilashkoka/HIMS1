import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__invlistiso__${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
// Short prefix for varchar(30) columns like po_number / grn_number.
const SHORT = `T${Date.now().toString(36).slice(-6)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * Branch-isolation tests for inventory list endpoints:
 *   GET /inventory/purchase-orders
 *   GET /inventory/grn
 *   GET /inventory/shortage-analysis
 *
 * Also exercises the shared `branchId` query-param policy:
 *   - non-numeric → 400
 *   - out-of-scope numeric → 403
 *   - in-scope numeric → 200 (filtered)
 */

let app: any;
let request: any;
let supertest: any;

let branchAId = 0;
let branchBId = 0;
let userAId = 0, sessionAId = 0, tokenA = "";
let userBId = 0, sessionBId = 0, tokenB = "";
let adminUserId = 0, adminSessionId = 0, tokenAdmin = "";
let vendorId = 0;
let itemId = 0;
let poAId = 0, poBId = 0;
let approvedPoAId = 0, approvedPoBId = 0;
let grnAId = 0, grnBId = 0;
let issueAId = 0, issueBId = 0;
let adjAId = 0, adjBId = 0;
let transferAId = 0, transferBId = 0, transferAtoBId = 0;
let disposalAId = 0, disposalBId = 0;
let returnAId = 0, returnBId = 0;

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

function tokenFor(uid: number, username: string, role: string, bId: number | null, sid: number, orgId = 1) {
  return jwt.sign({ userId: uid, username, role, branchId: bId, sessionId: sid, orgId }, JWT_SECRET, { expiresIn: "1h" });
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Two branches.
  const a = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${"L" + Math.random().toString(36).slice(2, 8).toUpperCase()}, ${TAG + "-A"}, 'branch', true) RETURNING id
  `);
  branchAId = Number((a.rows[0] as any).id);
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${"L" + Math.random().toString(36).slice(2, 8).toUpperCase()}, ${TAG + "-B"}, 'branch', true) RETURNING id
  `);
  branchBId = Number((b.rows[0] as any).id);

  // Branch-scoped users + admin.
  const uA = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${TAG + "-userA"}, 'x', ${TAG + "-userA"}, 'inventory_manager', ${branchAId}, true) RETURNING id
  `);
  userAId = Number((uA.rows[0] as any).id);
  const sA = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userAId}, ${branchAId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionAId = Number((sA.rows[0] as any).id);
  tokenA = tokenFor(userAId, TAG + "-userA", "inventory_manager", branchAId, sessionAId);

  const uB = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${TAG + "-userB"}, 'x', ${TAG + "-userB"}, 'inventory_manager', ${branchBId}, true) RETURNING id
  `);
  userBId = Number((uB.rows[0] as any).id);
  const sB = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userBId}, ${branchBId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionBId = Number((sB.rows[0] as any).id);
  tokenB = tokenFor(userBId, TAG + "-userB", "inventory_manager", branchBId, sessionBId);

  const uAdmin = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${TAG + "-admin"}, 'x', ${TAG + "-admin"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminUserId = Number((uAdmin.rows[0] as any).id);
  const sAdmin = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminSessionId = Number((sAdmin.rows[0] as any).id);
  tokenAdmin = tokenFor(adminUserId, TAG + "-admin", "org_admin", null, adminSessionId);

  // Vendor (FK required by PO + GRN) and inventory item (FK for stock-balance).
  const vd = await exec(sql`
    INSERT INTO inv_vendors (name) VALUES (${TAG + "-vendor"}) RETURNING id
  `);
  vendorId = Number((vd.rows[0] as any).id);
  const it = await exec(sql`
    INSERT INTO inv_items (item_code, name, reorder_level)
    VALUES (${"I" + Math.random().toString(36).slice(2, 10).toUpperCase()}, ${TAG + "-item"}, 10) RETURNING id
  `);
  itemId = Number((it.rows[0] as any).id);

  // Seed one PO per branch, one GRN per branch, and one low-stock balance per
  // branch (currentQty=0 < reorder_level=10) so shortage-analysis returns rows.
  const poA = await exec(sql`
    INSERT INTO inv_purchase_orders (po_number, branch_id, vendor_id, order_date, status)
    VALUES (${SHORT + "-poA"}, ${branchAId}, ${vendorId}, CURRENT_DATE, 'draft') RETURNING id
  `);
  poAId = Number((poA.rows[0] as any).id);
  const poB = await exec(sql`
    INSERT INTO inv_purchase_orders (po_number, branch_id, vendor_id, order_date, status)
    VALUES (${SHORT + "-poB"}, ${branchBId}, ${vendorId}, CURRENT_DATE, 'draft') RETURNING id
  `);
  poBId = Number((poB.rows[0] as any).id);

  const grnA = await exec(sql`
    INSERT INTO inv_grn (grn_number, branch_id, vendor_id, received_by, receive_date, status)
    VALUES (${SHORT + "-grnA"}, ${branchAId}, ${vendorId}, ${TAG + "-rcv"}, CURRENT_DATE, 'pending') RETURNING id
  `);
  grnAId = Number((grnA.rows[0] as any).id);
  const grnB = await exec(sql`
    INSERT INTO inv_grn (grn_number, branch_id, vendor_id, received_by, receive_date, status)
    VALUES (${SHORT + "-grnB"}, ${branchBId}, ${vendorId}, ${TAG + "-rcv"}, CURRENT_DATE, 'pending') RETURNING id
  `);
  grnBId = Number((grnB.rows[0] as any).id);

  await exec(sql`
    INSERT INTO inv_stock_balance (branch_id, item_id, current_qty)
    VALUES (${branchAId}, ${itemId}, 0)
  `);
  await exec(sql`
    INSERT INTO inv_stock_balance (branch_id, item_id, current_qty)
    VALUES (${branchBId}, ${itemId}, 0)
  `);

  // Approved (non-complete) POs for /inventory/approved-pos-for-grn.
  const apA = await exec(sql`
    INSERT INTO inv_purchase_orders (po_number, branch_id, vendor_id, order_date, status, delivery_status)
    VALUES (${SHORT + "-apA"}, ${branchAId}, ${vendorId}, CURRENT_DATE, 'approved', 'pending') RETURNING id
  `);
  approvedPoAId = Number((apA.rows[0] as any).id);
  const apB = await exec(sql`
    INSERT INTO inv_purchase_orders (po_number, branch_id, vendor_id, order_date, status, delivery_status)
    VALUES (${SHORT + "-apB"}, ${branchBId}, ${vendorId}, CURRENT_DATE, 'approved', 'pending') RETURNING id
  `);
  approvedPoBId = Number((apB.rows[0] as any).id);

  // Issue notes (one per branch).
  const isA = await exec(sql`
    INSERT INTO inv_issue_notes (issue_number, branch_id, issue_type, issued_by, issue_date, status)
    VALUES (${SHORT + "-isA"}, ${branchAId}, 'department', ${TAG + "-iss"}, CURRENT_DATE, 'issued') RETURNING id
  `);
  issueAId = Number((isA.rows[0] as any).id);
  const isB = await exec(sql`
    INSERT INTO inv_issue_notes (issue_number, branch_id, issue_type, issued_by, issue_date, status)
    VALUES (${SHORT + "-isB"}, ${branchBId}, 'department', ${TAG + "-iss"}, CURRENT_DATE, 'issued') RETURNING id
  `);
  issueBId = Number((isB.rows[0] as any).id);

  // Stock adjustments (one per branch).
  const ajA = await exec(sql`
    INSERT INTO inv_stock_adjustments
      (adjustment_number, item_id, branch_id, adjustment_type, adjustment_qty, reason_code, adjusted_by, authorized_by, adjustment_date, status)
    VALUES (${SHORT + "-ajA"}, ${itemId}, ${branchAId}, 'positive', 1, 'stock_found', ${TAG + "-adj"}, ${TAG + "-adj"}, CURRENT_DATE, 'pending') RETURNING id
  `);
  adjAId = Number((ajA.rows[0] as any).id);
  const ajB = await exec(sql`
    INSERT INTO inv_stock_adjustments
      (adjustment_number, item_id, branch_id, adjustment_type, adjustment_qty, reason_code, adjusted_by, authorized_by, adjustment_date, status)
    VALUES (${SHORT + "-ajB"}, ${itemId}, ${branchBId}, 'positive', 1, 'stock_found', ${TAG + "-adj"}, ${TAG + "-adj"}, CURRENT_DATE, 'pending') RETURNING id
  `);
  adjBId = Number((ajB.rows[0] as any).id);

  // Transfers — intra-branch on each side so OR-scope clearly excludes the other branch.
  const trA = await exec(sql`
    INSERT INTO inv_stock_transfers
      (transfer_number, from_branch_id, to_branch_id, from_department, to_department, transfer_date, status)
    VALUES (${SHORT + "-trA"}, ${branchAId}, ${branchAId}, 'd1', 'd2', CURRENT_DATE, 'requested') RETURNING id
  `);
  transferAId = Number((trA.rows[0] as any).id);
  const trB = await exec(sql`
    INSERT INTO inv_stock_transfers
      (transfer_number, from_branch_id, to_branch_id, from_department, to_department, transfer_date, status)
    VALUES (${SHORT + "-trB"}, ${branchBId}, ${branchBId}, 'd1', 'd2', CURRENT_DATE, 'requested') RETURNING id
  `);
  transferBId = Number((trB.rows[0] as any).id);
  // Cross-branch transfer A→B: must be visible to BOTH branch-A and branch-B users (OR-scope).
  const trAB = await exec(sql`
    INSERT INTO inv_stock_transfers
      (transfer_number, from_branch_id, to_branch_id, from_department, to_department, transfer_date, status)
    VALUES (${SHORT + "-trAB"}, ${branchAId}, ${branchBId}, 'd1', 'd2', CURRENT_DATE, 'requested') RETURNING id
  `);
  transferAtoBId = Number((trAB.rows[0] as any).id);

  // Disposals (one per branch).
  const dpA = await exec(sql`
    INSERT INTO inv_disposal_notes (disposal_number, branch_id, disposal_date, disposal_type, status, disposed_by)
    VALUES (${SHORT + "-dpA"}, ${branchAId}, CURRENT_DATE, 'expired', 'pending', ${TAG + "-dsp"}) RETURNING id
  `);
  disposalAId = Number((dpA.rows[0] as any).id);
  const dpB = await exec(sql`
    INSERT INTO inv_disposal_notes (disposal_number, branch_id, disposal_date, disposal_type, status, disposed_by)
    VALUES (${SHORT + "-dpB"}, ${branchBId}, CURRENT_DATE, 'expired', 'pending', ${TAG + "-dsp"}) RETURNING id
  `);
  disposalBId = Number((dpB.rows[0] as any).id);

  // Department returns (one per branch).
  const rtA = await exec(sql`
    INSERT INTO inv_department_returns (return_number, branch_id, return_date, returned_by, status)
    VALUES (${SHORT + "-rtA"}, ${branchAId}, CURRENT_DATE, ${TAG + "-ret"}, 'pending') RETURNING id
  `);
  returnAId = Number((rtA.rows[0] as any).id);
  const rtB = await exec(sql`
    INSERT INTO inv_department_returns (return_number, branch_id, return_date, returned_by, status)
    VALUES (${SHORT + "-rtB"}, ${branchBId}, CURRENT_DATE, ${TAG + "-ret"}, 'pending') RETURNING id
  `);
  returnBId = Number((rtB.rows[0] as any).id);
});

afterAll(async () => {
  await exec(sql`DELETE FROM inv_stock_balance WHERE item_id = ${itemId}`);
  for (const rid of [returnAId, returnBId]) if (rid) await exec(sql`DELETE FROM inv_department_returns WHERE id = ${rid}`);
  for (const did of [disposalAId, disposalBId]) if (did) await exec(sql`DELETE FROM inv_disposal_notes WHERE id = ${did}`);
  for (const tid of [transferAId, transferBId, transferAtoBId]) if (tid) await exec(sql`DELETE FROM inv_stock_transfers WHERE id = ${tid}`);
  for (const aid of [adjAId, adjBId]) if (aid) await exec(sql`DELETE FROM inv_stock_adjustments WHERE id = ${aid}`);
  for (const iid of [issueAId, issueBId]) if (iid) await exec(sql`DELETE FROM inv_issue_notes WHERE id = ${iid}`);
  for (const gid of [grnAId, grnBId]) if (gid) await exec(sql`DELETE FROM inv_grn WHERE id = ${gid}`);
  for (const pid of [poAId, poBId, approvedPoAId, approvedPoBId]) if (pid) await exec(sql`DELETE FROM inv_purchase_orders WHERE id = ${pid}`);
  if (itemId) await exec(sql`DELETE FROM inv_items WHERE id = ${itemId}`);
  if (vendorId) await exec(sql`DELETE FROM inv_vendors WHERE id = ${vendorId}`);
  for (const sid of [sessionAId, sessionBId, adminSessionId]) {
    if (sid) await exec(sql`DELETE FROM auth_sessions WHERE id = ${sid}`);
  }
  for (const uid of [userAId, userBId, adminUserId]) {
    if (uid) await exec(sql`DELETE FROM auth_users WHERE id = ${uid}`);
  }
  for (const bid of [branchAId, branchBId]) {
    if (bid) await exec(sql`DELETE FROM auth_branches WHERE id = ${bid}`);
  }
});

describe("GET /inventory/purchase-orders — branch isolation", () => {
  it("requires authentication", async () => {
    await request().get("/api/inventory/purchase-orders").expect(401);
  });
  it("branch A user only sees branch A's POs", async () => {
    const r = await request().get("/api/inventory/purchase-orders").set("Authorization", `Bearer ${tokenA}`).expect(200);
    const ids = r.body.map((x: any) => x.id);
    expect(ids).toContain(poAId);
    expect(ids).not.toContain(poBId);
  });
  it("branch B user only sees branch B's POs", async () => {
    const r = await request().get("/api/inventory/purchase-orders").set("Authorization", `Bearer ${tokenB}`).expect(200);
    const ids = r.body.map((x: any) => x.id);
    expect(ids).toContain(poBId);
    expect(ids).not.toContain(poAId);
  });
  it("org_admin sees both branches' POs", async () => {
    const r = await request().get("/api/inventory/purchase-orders").set("Authorization", `Bearer ${tokenAdmin}`).expect(200);
    const ids = r.body.map((x: any) => x.id);
    expect(ids).toContain(poAId);
    expect(ids).toContain(poBId);
  });
});

describe("GET /inventory/grn — branch isolation", () => {
  it("requires authentication", async () => {
    await request().get("/api/inventory/grn").expect(401);
  });
  it("branch A user only sees branch A's GRNs", async () => {
    const r = await request().get("/api/inventory/grn").set("Authorization", `Bearer ${tokenA}`).expect(200);
    const ids = r.body.map((x: any) => x.id);
    expect(ids).toContain(grnAId);
    expect(ids).not.toContain(grnBId);
  });
  it("branch B user only sees branch B's GRNs", async () => {
    const r = await request().get("/api/inventory/grn").set("Authorization", `Bearer ${tokenB}`).expect(200);
    const ids = r.body.map((x: any) => x.id);
    expect(ids).toContain(grnBId);
    expect(ids).not.toContain(grnAId);
  });
  it("org_admin sees both branches' GRNs", async () => {
    const r = await request().get("/api/inventory/grn").set("Authorization", `Bearer ${tokenAdmin}`).expect(200);
    const ids = r.body.map((x: any) => x.id);
    expect(ids).toContain(grnAId);
    expect(ids).toContain(grnBId);
  });
});

describe("GET /inventory/shortage-analysis — branch isolation", () => {
  function branchIdsIn(body: any): number[] {
    // Endpoint groups by branch and returns `{ branches: [{ branchId, ... }], ... }`.
    const arr = Array.isArray(body?.branches) ? body.branches : [];
    return arr.map((x: any) => Number(x.branchId)).filter((n: number) => Number.isFinite(n));
  }
  it("requires authentication", async () => {
    await request().get("/api/inventory/shortage-analysis").expect(401);
  });
  it("branch A user shortage report only contains branch A", async () => {
    const r = await request().get("/api/inventory/shortage-analysis").set("Authorization", `Bearer ${tokenA}`).expect(200);
    const bids = branchIdsIn(r.body);
    expect(bids).toContain(branchAId);
    expect(bids).not.toContain(branchBId);
  });
  it("branch B user shortage report only contains branch B", async () => {
    const r = await request().get("/api/inventory/shortage-analysis").set("Authorization", `Bearer ${tokenB}`).expect(200);
    const bids = branchIdsIn(r.body);
    expect(bids).toContain(branchBId);
    expect(bids).not.toContain(branchAId);
  });
  it("org_admin shortage report contains both branches", async () => {
    const r = await request().get("/api/inventory/shortage-analysis").set("Authorization", `Bearer ${tokenAdmin}`).expect(200);
    const bids = branchIdsIn(r.body);
    expect(bids).toContain(branchAId);
    expect(bids).toContain(branchBId);
  });
});

describe("branchId query-param policy (uniform across list endpoints)", () => {
  const endpoints = [
    "/api/inventory/purchase-orders",
    "/api/inventory/grn",
    "/api/inventory/shortage-analysis",
  ];

  for (const ep of endpoints) {
    it(`${ep} — invalid branchId returns 400`, async () => {
      const r = await request().get(`${ep}?branchId=not-a-number`).set("Authorization", `Bearer ${tokenA}`).expect(400);
      expect(r.body.error).toMatch(/Invalid branchId/i);
    });

    it(`${ep} — out-of-scope branchId returns 403 for branch-scoped user`, async () => {
      const r = await request().get(`${ep}?branchId=${branchBId}`).set("Authorization", `Bearer ${tokenA}`).expect(403);
      expect(r.body.error).toMatch(/not permitted/i);
    });

    it(`${ep} — in-scope branchId returns 200`, async () => {
      await request().get(`${ep}?branchId=${branchAId}`).set("Authorization", `Bearer ${tokenA}`).expect(200);
    });

    it(`${ep} — org_admin can pass any branchId`, async () => {
      await request().get(`${ep}?branchId=${branchBId}`).set("Authorization", `Bearer ${tokenAdmin}`).expect(200);
    });
  }

  it("rejects branchId sent as a list (array) for branch-scoped user", async () => {
    const r = await request()
      .get(`/api/inventory/purchase-orders?branchId=${branchAId}&branchId=${branchBId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(400);
    expect(r.body.error).toMatch(/Duplicate query parameter: branchId|Invalid branchId/i);
  });
  it("rejects branchId sent as a list (array) for org_admin too", async () => {
    await request()
      .get(`/api/inventory/grn?branchId=${branchAId}&branchId=${branchBId}`)
      .set("Authorization", `Bearer ${tokenAdmin}`)
      .expect(400);
  });
  it("rejects branchId sent as a list across all listed endpoints", async () => {
    for (const ep of [
      "/api/inventory/purchase-orders",
      "/api/inventory/grn",
      "/api/inventory/shortage-analysis",
    ]) {
      await request()
        .get(`${ep}?branchId=${branchAId}&branchId=${branchBId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .expect(400);
    }
  });
  it("rejects partial-numeric branchId like '1abc'", async () => {
    const r = await request().get("/api/inventory/purchase-orders?branchId=1abc").set("Authorization", `Bearer ${tokenA}`).expect(400);
    expect(r.body.error).toMatch(/Invalid branchId/i);
  });
  it("rejects float branchId like '1.5'", async () => {
    await request().get("/api/inventory/purchase-orders?branchId=1.5").set("Authorization", `Bearer ${tokenA}`).expect(400);
  });
  it("rejects negative/zero branchId", async () => {
    await request().get("/api/inventory/purchase-orders?branchId=0").set("Authorization", `Bearer ${tokenA}`).expect(400);
    await request().get("/api/inventory/purchase-orders?branchId=-3").set("Authorization", `Bearer ${tokenA}`).expect(400);
  });

  // Task #150: Other id-style query params should also fail-closed when sent
  // as a list, with a meaningful "Invalid <name>" response message.
  it("rejects itemId sent as a list (array) on /api/inventory/stock", async () => {
    const r = await request()
      .get(`/api/inventory/stock?itemId=1&itemId=2`)
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(400);
    expect(r.body.error).toMatch(/Duplicate query parameter: itemId|Invalid itemId/i);
  });
});

describe("Additional inventory list endpoints — branch isolation", () => {
  // Endpoint -> { idA, idB, key } where `key` is the field on each row containing the row id.
  const cases: Array<{ name: string; path: string; idA: () => number; idB: () => number; idKey?: string }> = [
    { name: "approved-pos-for-grn", path: "/api/inventory/approved-pos-for-grn", idA: () => approvedPoAId, idB: () => approvedPoBId },
    { name: "issues",               path: "/api/inventory/issues",               idA: () => issueAId,       idB: () => issueBId },
    { name: "adjustments",          path: "/api/inventory/adjustments",          idA: () => adjAId,         idB: () => adjBId },
    { name: "transfers",            path: "/api/inventory/transfers",            idA: () => transferAId,    idB: () => transferBId },
    { name: "disposals",            path: "/api/inventory/disposals",            idA: () => disposalAId,    idB: () => disposalBId },
    { name: "returns",              path: "/api/inventory/returns",              idA: () => returnAId,      idB: () => returnBId },
  ];

  for (const c of cases) {
    describe(`GET ${c.path}`, () => {
      it("requires authentication", async () => {
        await request().get(c.path).expect(401);
      });
      it("branch A user only sees branch A's record", async () => {
        const r = await request().get(c.path).set("Authorization", `Bearer ${tokenA}`).expect(200);
        const ids = (r.body as any[]).map(x => Number(x.id));
        expect(ids).toContain(c.idA());
        expect(ids).not.toContain(c.idB());
      });
      it("branch B user only sees branch B's record", async () => {
        const r = await request().get(c.path).set("Authorization", `Bearer ${tokenB}`).expect(200);
        const ids = (r.body as any[]).map(x => Number(x.id));
        expect(ids).toContain(c.idB());
        expect(ids).not.toContain(c.idA());
      });
      it("org_admin sees both branches' records", async () => {
        const r = await request().get(c.path).set("Authorization", `Bearer ${tokenAdmin}`).expect(200);
        const ids = (r.body as any[]).map(x => Number(x.id));
        expect(ids).toContain(c.idA());
        expect(ids).toContain(c.idB());
      });
      it("rejects invalid branchId '1abc'", async () => {
        await request().get(`${c.path}?branchId=1abc`).set("Authorization", `Bearer ${tokenA}`).expect(400);
      });
      it("rejects out-of-scope branchId (403)", async () => {
        await request().get(`${c.path}?branchId=${c.idB() ? branchBId : branchBId}`).set("Authorization", `Bearer ${tokenA}`).expect(403);
      });
      it("accepts in-scope branchId (200)", async () => {
        await request().get(`${c.path}?branchId=${branchAId}`).set("Authorization", `Bearer ${tokenA}`).expect(200);
      });
    });
  }

  it("transfers OR-scope: cross-branch A→B is visible to BOTH branch A and branch B users", async () => {
    const rA = await request().get("/api/inventory/transfers").set("Authorization", `Bearer ${tokenA}`).expect(200);
    const idsA = (rA.body as any[]).map(x => Number(x.id));
    expect(idsA).toContain(transferAtoBId);

    const rB = await request().get("/api/inventory/transfers").set("Authorization", `Bearer ${tokenB}`).expect(200);
    const idsB = (rB.body as any[]).map(x => Number(x.id));
    expect(idsB).toContain(transferAtoBId);
  });
});
