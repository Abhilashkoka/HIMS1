import "../setup";

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

/**
 * Task #862 — the PUT /payments/gateways/:gateway route must refuse to flip a
 * probe-gated gateway (PayU/PhonePe) from test → live unless a *fresh*
 * successful sandbox probe exists for the scope. This exercises the full HTTP
 * path:
 *
 *   1. test → live with no probe ever recorded   → 422 SANDBOX_PROBE_REQUIRED
 *   2. POST /sandbox-probe records an outcome     → 201
 *   3. GET  /sandbox-probe reports it as "fresh"
 *   4. test → live now that a fresh probe exists  → 200
 *   5. a stale probe (back-dated past the window) → 422 again
 */

const TAG = `probe_${process.pid.toString(36)}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 1;

let app: Express;
let request: () => ReturnType<typeof supertest>;

let branchId = 0;
let adminToken = "";

interface IdRow {
  id: number;
}

async function execId(q: ReturnType<typeof sql>): Promise<number> {
  const r = (await db.execute(q)) as unknown as { rows: IdRow[] };
  return Number(r.rows[0]!.id);
}

function tokenFor(userId: number, role: string, scopeBranchId: number | null, sessionId: number): string {
  return jwt.sign(
    { userId, username: `${TAG}-${role}`, fullName: `${TAG} ${role}`, role, branchId: scopeBranchId, sessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

async function seedUser(suffix: string, role: string, scopeBranchId: number | null): Promise<{ userId: number; sessionId: number }> {
  const username = `${TAG}-${suffix}`;
  const userId = await execId(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${username}, 'x', ${username}, ${role}, ${scopeBranchId}, true)
    RETURNING id
  `);
  const sessionId = await execId(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${scopeBranchId}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  return { userId, sessionId };
}

beforeAll(async () => {
  const mod = await import("../../app");
  app = mod.default as Express;
  request = () => supertest(app);

  branchId = await execId(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${ORG_ID}, ${`${TAG}-br`}, ${`${TAG} br`}, 'branch', true) RETURNING id
  `);

  const admin = await seedUser("admin", "branch_admin", branchId);
  adminToken = tokenFor(admin.userId, "branch_admin", branchId, admin.sessionId);

  // A PayU gateway row in TEST mode for this branch scope. We keep it disabled
  // so the live-flip isn't blocked by the separate "secrets must be present"
  // guard — we want to isolate the sandbox-probe guard here.
  await db.execute(sql`
    INSERT INTO payments_gateway_settings (
      org_id, branch_id, gateway, enabled, mode,
      key_id_masked, secret_ref, webhook_secret_ref, default_for_currencies
    ) VALUES (
      ${ORG_ID}, ${branchId}, 'payu', false, 'test',
      'merchant_x', ${`${TAG}_SALT`}, ${`${TAG}_WH`}, '["INR"]'::jsonb
    )
  `);
});

afterAll(async () => {
  await db.execute(sql`DELETE FROM payments_sandbox_probes WHERE org_id = ${ORG_ID} AND branch_id = ${branchId}`);
  await db.execute(sql`DELETE FROM payments_gateway_settings WHERE org_id = ${ORG_ID} AND branch_id = ${branchId}`);
  await db.execute(sql`DELETE FROM auth_sessions WHERE branch_id = ${branchId}`);
  // logAuditTrail writes immutable audit_trail_tpa rows that FK-reference this
  // branch (and the trigger forbids deleting them), so the branch + its admin
  // user can't be removed. Leave them — the per-pid TAG keeps the residue
  // unique and harmless across runs. Best-effort delete in case no audit rows
  // were written.
  try {
    await db.execute(sql`DELETE FROM auth_users WHERE branch_id = ${branchId}`);
    await db.execute(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
  } catch {
    /* branch retained by immutable audit-trail FK — acceptable test residue */
  }
});

describe("PUT /api/payments/gateways/:gateway live-flip sandbox-probe guard", () => {
  it("rejects test → live with 422 when no probe has been recorded", async () => {
    const res = await request()
      .put("/api/payments/gateways/payu")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ branchId, mode: "live", enabled: false });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe("SANDBOX_PROBE_REQUIRED");
    expect(res.body.probeStatus).toBe("missing");
    expect(res.body.runbook).toMatch(/payments-sandbox-probe/);

    // The row must still be in test mode — the rejected PUT writes nothing.
    const row = (await db.execute(sql`
      SELECT mode FROM payments_gateway_settings WHERE org_id = ${ORG_ID} AND branch_id = ${branchId} AND gateway = 'payu'
    `)) as unknown as { rows: Array<{ mode: string }> };
    expect(row.rows[0]!.mode).toBe("test");
  });

  it("records a sandbox probe and reports it as fresh", async () => {
    const rec = await request()
      .post("/api/payments/gateways/payu/sandbox-probe")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ branchId, capturedAmount: 49900, refundedAmount: 100, notes: "integration test probe" });

    expect(rec.status).toBe(201);
    expect(rec.body.probe.gateway).toBe("payu");
    expect(rec.body.probe.capturedAmount).toBe(49900);
    expect(rec.body.probe.refundedAmount).toBe(100);
    expect(rec.body.status.status).toBe("fresh");

    const get = await request()
      .get(`/api/payments/gateways/payu/sandbox-probe?branchId=${branchId}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(get.status).toBe(200);
    expect(get.body.status.status).toBe("fresh");
    expect(get.body.history.length).toBeGreaterThanOrEqual(1);
    expect(get.body.required).toBe(true);
  });

  it("allows test → live once a fresh probe exists", async () => {
    const res = await request()
      .put("/api/payments/gateways/payu")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ branchId, mode: "live", enabled: false });

    expect(res.status).toBe(200);
    expect(res.body.settings?.mode).toBe("live");
  });

  it("rejects again when the only probe is stale (older than the freshness window)", async () => {
    // Put the gateway back to test mode so the guard is on the transition path.
    await db.execute(sql`
      UPDATE payments_gateway_settings SET mode = 'test'
      WHERE org_id = ${ORG_ID} AND branch_id = ${branchId} AND gateway = 'payu'
    `);
    // Back-date every probe well past the default 30-day window.
    await db.execute(sql`
      UPDATE payments_sandbox_probes SET created_at = now() - interval '400 days'
      WHERE org_id = ${ORG_ID} AND branch_id = ${branchId} AND gateway = 'payu'
    `);

    const res = await request()
      .put("/api/payments/gateways/payu")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ branchId, mode: "live", enabled: false });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe("SANDBOX_PROBE_REQUIRED");
    expect(res.body.probeStatus).toBe("stale");
  });
});
