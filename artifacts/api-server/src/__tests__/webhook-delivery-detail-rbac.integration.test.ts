import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `wh180_${process.pid.toString(36)}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 1;

let branchAId = 0;
let branchBId = 0;
let orgAdminToken = "";
let branchAToken = "";
let branchBToken = "";

let deliveryAId = 0;
let deliveryBId = 0;
let deliveryOrgId = 0;

const PAYLOAD_A = { mark: "branch-A-secret", patient: { name: "Alice", phone: "+91-99999-00001" } };
const PAYLOAD_B = { mark: "branch-B-secret", patient: { name: "Bob", phone: "+91-99999-00002" } };
const PAYLOAD_O = { mark: "org-wide-secret", patient: { name: "Org", phone: "+91-99999-00003" } };

interface IdRow { id: number }

async function execId(q: ReturnType<typeof sql>): Promise<number> {
  const r = (await db.execute(q)) as unknown as { rows: IdRow[] };
  return Number(r.rows[0]!.id);
}

function tokenFor(userId: number, role: string, branchId: number | null, sessionId: number): string {
  return jwt.sign(
    { userId, username: `${TAG}-${role}`, role, branchId, sessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

async function seedUser(suffix: string, role: string, branchId: number | null): Promise<{ userId: number; sessionId: number }> {
  const username = `${TAG}-${suffix}`;
  const userId = await execId(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${username}, 'x', ${username}, ${role}, ${branchId}, true)
    RETURNING id
  `);
  const sessionId = await execId(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  return { userId, sessionId };
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  branchAId = await execId(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-A`}, ${`${TAG} A`}, 'branch', true) RETURNING id
  `);
  branchBId = await execId(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-B`}, ${`${TAG} B`}, 'branch', true) RETURNING id
  `);

  const org = await seedUser("o", "org_admin", null);
  orgAdminToken = tokenFor(org.userId, "org_admin", null, org.sessionId);
  const ba = await seedUser("a", "branch_admin", branchAId);
  branchAToken = tokenFor(ba.userId, "branch_admin", branchAId, ba.sessionId);
  const bb = await seedUser("b", "branch_admin", branchBId);
  branchBToken = tokenFor(bb.userId, "branch_admin", branchBId, bb.sessionId);

  const { createSubscription } = await import("../services/public-api/webhooks");
  const subA = await createSubscription({
    orgId: ORG_ID, branchId: branchAId,
    url: `https://hooks.example.com/${TAG}-A`,
    eventTypes: ["patient.created"], createdBy: org.userId,
  });
  const subB = await createSubscription({
    orgId: ORG_ID, branchId: branchBId,
    url: `https://hooks.example.com/${TAG}-B`,
    eventTypes: ["patient.created"], createdBy: org.userId,
  });
  const subOrg = await createSubscription({
    orgId: ORG_ID, branchId: null,
    url: `https://hooks.example.com/${TAG}-O`,
    eventTypes: ["patient.created"], createdBy: org.userId,
  });

  deliveryAId = await execId(sql`
    INSERT INTO webhook_deliveries (subscription_id, event_id, event_type, payload, status)
    VALUES (${subA.id}, ${`${TAG}-evtA`}, 'patient.created',
            ${JSON.stringify(PAYLOAD_A)}::jsonb, 'pending')
    RETURNING id
  `);
  deliveryBId = await execId(sql`
    INSERT INTO webhook_deliveries (subscription_id, event_id, event_type, payload, status)
    VALUES (${subB.id}, ${`${TAG}-evtB`}, 'patient.created',
            ${JSON.stringify(PAYLOAD_B)}::jsonb, 'pending')
    RETURNING id
  `);
  deliveryOrgId = await execId(sql`
    INSERT INTO webhook_deliveries (subscription_id, event_id, event_type, payload, status)
    VALUES (${subOrg.id}, ${`${TAG}-evtO`}, 'patient.created',
            ${JSON.stringify(PAYLOAD_O)}::jsonb, 'pending')
    RETURNING id
  `);
});

describe("GET /public-api/webhooks/deliveries/:id branch-scope RBAC", () => {
  it("branch-A admin can fetch the branch-A delivery's full payload", async () => {
    const res = await request()
      .get(`/api/public-api/webhooks/deliveries/${deliveryAId}`)
      .set("Authorization", `Bearer ${branchAToken}`);

    expect(res.status).toBe(200);
    expect(Number(res.body.row.id)).toBe(deliveryAId);
    expect(Number(res.body.row.branch_id)).toBe(branchAId);
    expect(res.body.row.payload).toEqual(PAYLOAD_A);
    expect(res.body.row.secret).toBeUndefined();
  });

  it("branch-A admin gets 404 for the branch-B delivery (no cross-branch leak)", async () => {
    const res = await request()
      .get(`/api/public-api/webhooks/deliveries/${deliveryBId}`)
      .set("Authorization", `Bearer ${branchAToken}`);

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
    const body = JSON.stringify(res.body);
    expect(body).not.toContain("branch-B-secret");
    expect(body).not.toContain("99999-00002");
  });

  it("branch-A admin gets 404 for the org-wide (NULL branch) delivery", async () => {
    const res = await request()
      .get(`/api/public-api/webhooks/deliveries/${deliveryOrgId}`)
      .set("Authorization", `Bearer ${branchAToken}`);

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
    const body = JSON.stringify(res.body);
    expect(body).not.toContain("org-wide-secret");
    expect(body).not.toContain("99999-00003");
  });

  it("branch-B admin sees its own delivery and 404s on branch-A and org-wide", async () => {
    const own = await request()
      .get(`/api/public-api/webhooks/deliveries/${deliveryBId}`)
      .set("Authorization", `Bearer ${branchBToken}`);
    expect(own.status).toBe(200);
    expect(Number(own.body.row.id)).toBe(deliveryBId);
    expect(own.body.row.payload).toEqual(PAYLOAD_B);

    const cross = await request()
      .get(`/api/public-api/webhooks/deliveries/${deliveryAId}`)
      .set("Authorization", `Bearer ${branchBToken}`);
    expect(cross.status).toBe(404);
    expect(JSON.stringify(cross.body)).not.toContain("branch-A-secret");

    const orgWide = await request()
      .get(`/api/public-api/webhooks/deliveries/${deliveryOrgId}`)
      .set("Authorization", `Bearer ${branchBToken}`);
    expect(orgWide.status).toBe(404);
    expect(JSON.stringify(orgWide.body)).not.toContain("org-wide-secret");
  });

  it("org admin can fetch all three deliveries", async () => {
    const resA = await request()
      .get(`/api/public-api/webhooks/deliveries/${deliveryAId}`)
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(resA.status).toBe(200);
    expect(Number(resA.body.row.branch_id)).toBe(branchAId);
    expect(resA.body.row.payload).toEqual(PAYLOAD_A);

    const resB = await request()
      .get(`/api/public-api/webhooks/deliveries/${deliveryBId}`)
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(resB.status).toBe(200);
    expect(Number(resB.body.row.branch_id)).toBe(branchBId);
    expect(resB.body.row.payload).toEqual(PAYLOAD_B);

    const resOrg = await request()
      .get(`/api/public-api/webhooks/deliveries/${deliveryOrgId}`)
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(resOrg.status).toBe(200);
    expect(resOrg.body.row.branch_id).toBeNull();
    expect(resOrg.body.row.payload).toEqual(PAYLOAD_O);
  });
});
