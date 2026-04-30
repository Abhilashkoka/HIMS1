import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

/**
 * "Convert approved indent → Purchase Order" flow integration test.
 *
 * Exercises the bridge endpoint between the indent and PO flows that the UI
 * uses when an approved indent is converted into a Purchase Order:
 *   POST /api/inventory/purchase-orders/from-indent/:indentId
 *
 * Covers:
 *   1. Happy path: create + submit + approve an indent, then post to the
 *      from-indent route. A PO is created carrying the indent's items, and
 *      the source indent flips to status="converted_to_po".
 *   2. Guard: posting against an indent that is not in the "approved" state
 *      (here, still "submitted") is rejected with HTTP 400.
 */

let app: any;
let request: any;
let supertest: any;
let authToken = "";

const TAG = `__pofi__${process.pid}`;
let branchId = 0;
let userId = 0;
let sessionId = 0;
let departmentId = 0;
let vendorId = 0;
let itemId = 0;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function createIndent() {
  const r = await request()
    .post("/api/inventory/indents")
    .send({
      branchId,
      departmentId,
      requestedBy: `${TAG}-requester`,
      requestDate: new Date().toISOString().slice(0, 10),
      priority: "normal",
      remarks: "po-from-indent-test",
      items: [
        {
          itemId,
          requestedQty: 6,
          currentStock: 0,
          reorderLevel: 10,
        },
      ],
    });
  expect(r.status).toBe(201);
  return r.body as { id: number; status: string; indentNumber: string };
}

async function fetchIndentItems(indentId: number) {
  const r = await request().get(`/api/inventory/indents/${indentId}/items`);
  expect(r.status).toBe(200);
  return r.body as Array<{ id: number; itemId: number; requestedQty: number; approvedQty: number | null }>;
}

async function fetchPoItems(poId: number) {
  const r = await request().get(`/api/inventory/purchase-orders/${poId}/items`);
  expect(r.status).toBe(200);
  return r.body as Array<{ id: number; itemId: number; quantity: number }>;
}

async function fetchIndent(indentId: number) {
  const rows = await exec(sql`SELECT status FROM inv_indents WHERE id = ${indentId}`);
  return rows.rows[0] as { status: string } | undefined;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message, err?.stack?.split("\n").slice(0, 3).join(" | "));
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;

  // Branch
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  // Auth: org_admin user + session for endpoints that require auth (the
  // indent PATCH/GET routes use requireAuth + attachBranchScope).
  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-user`}, 'x', ${`${TAG}-user`}, 'org_admin', NULL, true) RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionId = Number((s.rows[0] as any).id);
  authToken = jwt.sign(
    { userId, username: `${TAG}-user`, role: "org_admin", branchId: null, sessionId, orgId: 1 },
    JWT_SECRET, { expiresIn: "1h" },
  );

  // All requests in this suite carry the org_admin auth header.
  request = () => {
    const agent = supertest(app);
    const wrap = (m: "get" | "post" | "patch" | "put" | "delete") => (url: string) =>
      (agent as any)[m](url).set("Authorization", `Bearer ${authToken}`);
    return { get: wrap("get"), post: wrap("post"), patch: wrap("patch"), put: wrap("put"), delete: wrap("delete") };
  };

  // Department (no budget allocation, so the indent approval skips the
  // budget gate and reliably reaches "approved" state).
  const d = await exec(sql`
    INSERT INTO departments (name) VALUES (${`${TAG}-dep`}) RETURNING id
  `);
  departmentId = Number((d.rows[0] as any).id);

  // Vendor (PO requires a vendor FK).
  const v = await exec(sql`
    INSERT INTO inv_vendors (name, is_active)
    VALUES (${`${TAG}-vendor`}, true) RETURNING id
  `);
  vendorId = Number((v.rows[0] as any).id);

  // Inventory item used on each indent line.
  const it = await exec(sql`
    INSERT INTO inv_items (item_code, name, unit_of_measure, reorder_level, max_level, min_level, unit_cost)
    VALUES (${`${TAG}-it`}, 'PO-from-indent test item', 'Nos', 10, 100, 5, 75) RETURNING id
  `);
  itemId = Number((it.rows[0] as any).id);
});

describe("Convert approved indent → PO (from-indent bridge route)", () => {
  it("creates a PO from the indent's items and flips the indent to converted_to_po", async () => {
    const indent = await createIndent();

    // Submit
    const submitted = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({ status: "submitted" });
    expect(submitted.status).toBe(200);
    expect(submitted.body.status).toBe("submitted");

    // Approve from review screen with an explicit approved qty so we can
    // check the PO carries that exact qty (the route prefers approvedQty
    // over requestedQty when emitting PO lines).
    const indentItems = await fetchIndentItems(indent.id);
    expect(indentItems.length).toBe(1);
    const approvedQty = 4;
    const approved = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({
        status: "approved",
        approvedBy: `${TAG}-admin`,
        approvalComments: "ok",
        items: [{ id: indentItems[0].id, approvedQty }],
      });
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe("approved");

    // Convert: the bridge route doesn't require auth itself, but the request
    // helper attaches the bearer header uniformly which the route accepts.
    const conv = await request()
      .post(`/api/inventory/purchase-orders/from-indent/${indent.id}`)
      .send({
        vendorId,
        createdBy: `${TAG}-buyer`,
        remarks: "auto-generated from indent",
      });
    expect(conv.status).toBe(201);
    expect(conv.body.id).toBeTruthy();
    expect(conv.body.poNumber).toBeTruthy();
    expect(Number(conv.body.indentId)).toBe(indent.id);
    expect(Number(conv.body.vendorId)).toBe(vendorId);
    expect(Number(conv.body.branchId)).toBe(branchId);

    // The PO's line items mirror the indent's items (same itemId, same
    // approved qty).
    const poItems = await fetchPoItems(conv.body.id);
    expect(poItems.length).toBe(1);
    expect(Number(poItems[0].itemId)).toBe(itemId);
    expect(Number(poItems[0].quantity)).toBe(approvedQty);

    // The source indent has been flipped to "converted_to_po".
    const after = await fetchIndent(indent.id);
    expect(after?.status).toBe("converted_to_po");
  });

  it("rejects conversion when the indent is not approved (returns 400)", async () => {
    // Fresh indent, only submitted (not approved).
    const indent = await createIndent();
    const submitted = await request()
      .patch(`/api/inventory/indents/${indent.id}`)
      .send({ status: "submitted" });
    expect(submitted.status).toBe(200);
    expect(submitted.body.status).toBe("submitted");

    const conv = await request()
      .post(`/api/inventory/purchase-orders/from-indent/${indent.id}`)
      .send({
        vendorId,
        createdBy: `${TAG}-buyer`,
      });
    expect(conv.status).toBe(400);
    expect(String(conv.body?.error || "")).toMatch(/approved/i);

    // The indent should remain "submitted" — the failed conversion must not
    // mutate its status.
    const after = await fetchIndent(indent.id);
    expect(after?.status).toBe("submitted");
  });
});
