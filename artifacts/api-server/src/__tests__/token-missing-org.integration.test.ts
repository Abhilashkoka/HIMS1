import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Phase 2c gate: writes require a token with `orgId`.
 *
 * The auth middleware must reject any POST/PUT/PATCH/DELETE whose JWT does not
 * carry an `orgId` claim with HTTP 401 + `code: "TOKEN_MISSING_ORG"`, so legacy
 * pre-Phase-2b tokens cannot be used to mutate data — regardless of any
 * individual route handler's carefulness.
 *
 * GET/HEAD/OPTIONS are still allowed during the grace period.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__tmoTest__${process.pid}`;

let app: any;
let request: any;
let userId = 0;
let sessionId = 0;

function mintToken(claims: Record<string, unknown>) {
  return jwt.sign(claims, JWT_SECRET, { expiresIn: "1h" });
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const u = await db.execute(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${TAG + "-u"}, 'x', ${TAG + "-u"}, 'pharmacy_manager', null, true)
    RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);
  const s = await db.execute(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, null, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  sessionId = Number((s.rows[0] as any).id);
});

afterAll(async () => {
  if (sessionId) await db.execute(sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`);
  if (userId) await db.execute(sql`DELETE FROM auth_users WHERE id = ${userId}`);
});

describe("TOKEN_MISSING_ORG: writes require orgId on the token", () => {
  const writeEndpoints: Array<{ method: "post" | "put" | "patch" | "delete"; path: string }> = [
    { method: "post", path: "/api/roster/assignments" },
    { method: "post", path: "/api/roster/callouts" },
    { method: "post", path: "/api/roster/swaps" },
    { method: "post", path: "/api/referral/partners" },
    { method: "post", path: "/api/referral/incoming" },
    { method: "put", path: "/api/roster/certifications/1" },
    { method: "patch", path: "/api/ot/bookings/1" },
    { method: "delete", path: "/api/roster/assignments/1" },
  ];

  for (const { method, path } of writeEndpoints) {
    it(`${method.toUpperCase()} ${path} → 401 TOKEN_MISSING_ORG when token has no orgId`, async () => {
      const token = mintToken({
        userId,
        username: TAG + "-u",
        role: "pharmacy_manager",
        branchId: null,
        sessionId,
        // orgId deliberately omitted
      });
      const res = await (request() as any)
        [method](path)
        .set("Authorization", `Bearer ${token}`)
        .send({});
      expect(res.status).toBe(401);
      expect(res.body?.code).toBe("TOKEN_MISSING_ORG");
    });
  }

  it("POST with orgId on token does NOT return TOKEN_MISSING_ORG (may fail for other reasons)", async () => {
    const token = mintToken({
      userId,
      username: TAG + "-u",
      role: "pharmacy_manager",
      branchId: null,
      sessionId,
      orgId: 1,
    });
    const res = await (request() as any)
      .post("/api/roster/assignments")
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(res.body?.code).not.toBe("TOKEN_MISSING_ORG");
  });

  it("GET is allowed without orgId during the read-grace period", async () => {
    const token = mintToken({
      userId,
      username: TAG + "-u",
      role: "pharmacy_manager",
      branchId: null,
      sessionId,
    });
    const res = await (request() as any)
      .get("/api/roster/config")
      .set("Authorization", `Bearer ${token}`);
    expect(res.body?.code).not.toBe("TOKEN_MISSING_ORG");
  });
});
