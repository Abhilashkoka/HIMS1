import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__indenttest__${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

let app: any;
let request: any;
let supertest: any;

let branchId = 0;
let userId = 0;
let sessionId = 0;
let token = "";
let itemId = 0;
const createdIndentIds: number[] = [];

function tokenFor(uid: number, username: string, role: string, bId: number | null, sid: number, orgId = 1) {
  return jwt.sign({ userId: uid, username, role, branchId: bId, sessionId: sid, orgId }, JWT_SECRET, { expiresIn: "1h" });
}

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const br = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${"IT" + Math.random().toString(36).slice(2, 8).toUpperCase()}, ${TAG + "-branch"}, 'branch', true) RETURNING id
  `);
  branchId = Number((br.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${TAG + "-user"}, 'x', ${TAG + "-user"}, 'inventory_manager', ${branchId}, true) RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);

  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionId = Number((s.rows[0] as any).id);

  token = tokenFor(userId, TAG + "-user", "inventory_manager", branchId, sessionId);

  const it = await exec(sql`
    INSERT INTO inv_items (item_code, name)
    VALUES (${"IT" + Math.random().toString(36).slice(2, 10).toUpperCase()}, 'Indent Flow Test Item') RETURNING id
  `);
  itemId = Number((it.rows[0] as any).id);
});

afterAll(async () => {
  // TAG-based fallback so any indents created mid-test (before id was tracked)
  // are still cleaned up. The TAG is unique-per-process so this is safe.
  await exec(sql`DELETE FROM inv_indent_items WHERE indent_id IN (SELECT id FROM inv_indents WHERE requested_by = ${TAG + "-requester"})`);
  await exec(sql`DELETE FROM inv_indents WHERE requested_by = ${TAG + "-requester"}`);
  if (itemId) await exec(sql`DELETE FROM inv_items WHERE id = ${itemId}`);
  if (sessionId) await exec(sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`);
  if (userId) await exec(sql`DELETE FROM auth_users WHERE id = ${userId}`);
  if (branchId) await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
});

describe("inventory indent submit/approve/reject flow", () => {
  let createdId = 0;

  it("submits a new indent and returns 201 with an id + indentNumber", async () => {
    const body = {
      branchId,
      requestedBy: TAG + "-requester",
      requestDate: new Date().toISOString().slice(0, 10),
      priority: "normal" as const,
      items: [{ itemId, requestedQty: 5 }],
    };
    const r = await request()
      .post("/api/inventory/indents")
      .set("Authorization", `Bearer ${token}`)
      .send(body)
      .expect(201);
    expect(r.body.id).toBeTypeOf("number");
    expect(typeof r.body.indentNumber).toBe("string");
    expect(r.body.indentNumber).toMatch(/^IND-\d{4}-\d{4}$/);
    createdId = r.body.id;
    createdIndentIds.push(createdId);
  });

  it("rejects an indent payload missing items with 400", async () => {
    const r = await request()
      .post("/api/inventory/indents")
      .set("Authorization", `Bearer ${token}`)
      .send({
        branchId,
        requestedBy: TAG + "-requester",
        requestDate: new Date().toISOString().slice(0, 10),
        items: [],
      })
      .expect(400);
    expect(r.body.error).toBeDefined();
  });

  it("approves the submitted indent (status → approved)", async () => {
    const r = await request()
      .patch(`/api/inventory/indents/${createdId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "approved", approvedBy: TAG + "-approver", approvalComments: "ok" })
      .expect(200);
    // budgetGate path returns same shape but only when departmentId is set;
    // this indent has no departmentId so the row is updated directly.
    expect(r.body.status).toBe("approved");
    expect(r.body.approvedAt).toBeTruthy();
  });

  it("rejects status='rejected' without rejectedReason with 400", async () => {
    // Create a fresh indent so we don't mutate the approved one above.
    const created = await request()
      .post("/api/inventory/indents")
      .set("Authorization", `Bearer ${token}`)
      .send({
        branchId,
        requestedBy: TAG + "-requester",
        requestDate: new Date().toISOString().slice(0, 10),
        items: [{ itemId, requestedQty: 2 }],
      })
      .expect(201);
    createdIndentIds.push(created.body.id);

    const r = await request()
      .patch(`/api/inventory/indents/${created.body.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "rejected" })
      .expect(400);
    expect(r.body.error).toMatch(/reason/i);
  });

  it("rejects an indent with a reason (status → rejected)", async () => {
    const created = await request()
      .post("/api/inventory/indents")
      .set("Authorization", `Bearer ${token}`)
      .send({
        branchId,
        requestedBy: TAG + "-requester",
        requestDate: new Date().toISOString().slice(0, 10),
        items: [{ itemId, requestedQty: 3 }],
      })
      .expect(201);
    createdIndentIds.push(created.body.id);

    const r = await request()
      .patch(`/api/inventory/indents/${created.body.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "rejected", rejectedReason: "out of budget" })
      .expect(200);
    expect(r.body.status).toBe("rejected");
  });

  it("walks the full state machine: draft → submitted → approved", async () => {
    const created = await request()
      .post("/api/inventory/indents")
      .set("Authorization", `Bearer ${token}`)
      .send({
        branchId,
        requestedBy: TAG + "-requester",
        requestDate: new Date().toISOString().slice(0, 10),
        items: [{ itemId, requestedQty: 4 }],
      })
      .expect(201);
    createdIndentIds.push(created.body.id);
    expect(created.body.status).toBe("draft");

    const submitted = await request()
      .patch(`/api/inventory/indents/${created.body.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "submitted" })
      .expect(200);
    expect(submitted.body.status).toBe("submitted");

    const approved = await request()
      .patch(`/api/inventory/indents/${created.body.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "approved", approvedBy: TAG + "-approver" })
      .expect(200);
    expect(approved.body.status).toBe("approved");
    expect(approved.body.approvedAt).toBeTruthy();

    // Verify persisted state via DB readback.
    const r = await exec(sql`SELECT status FROM inv_indents WHERE id = ${created.body.id}`);
    expect((r.rows[0] as any).status).toBe("approved");
  });

  it("returns 404 when patching a non-existent indent id", async () => {
    const r = await request()
      .patch(`/api/inventory/indents/999999999`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "approved", approvedBy: TAG + "-approver" })
      .expect(404);
    expect(r.body.error).toBeDefined();
  });
});
