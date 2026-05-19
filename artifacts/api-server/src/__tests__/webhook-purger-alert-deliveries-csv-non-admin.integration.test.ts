import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import { listWebhookAlertDeliveries } from "../services/webhook-purger-alert";

/**
 * Task #1380 — pin down that the new CSV export
 * (`/admin/webhook-purger-alert-deliveries.csv`, added in Task #1350
 * and contract-tested in Task #1368) is gated by the same `adminOnly`
 * middleware chain as the JSON list. The CSV carries the FULL
 * untruncated webhook signature + response snippet for every
 * delivery, so a future middleware refactor that silently widens
 * access would leak the most sensitive operational data we ship.
 *
 * This sibling to `webhook-purger-alert-deliveries-csv.integration.test.ts`
 * asserts that:
 *   - a non-admin token (e.g. `doctor`) is rejected (401/403)
 *   - an unauthenticated request (no Authorization header) is rejected
 */

const TAG = `__pad1380__${process.pid}`;
const docEmail = `${TAG.toLowerCase()}-doc@example.com`;
const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

let app: any;
let request: any;

let orgId = 0;
let doctorUserId = 0;
let doctorSessionId = 0;
let doctorToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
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

  // Force the delivery audit table to exist (the route's handler
  // touches it lazily on first read). The admin export test
  // intentionally does the same — even on a 401/403 path we want a
  // realistic state of the world.
  await listWebhookAlertDeliveries({ limit: 1, offset: 0 });

  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`.slice(0, 12)}, true) RETURNING id
  `);
  orgId = Number((oa.rows[0] as any).id);

  // Seed a non-admin user. `doctor` is one of the standard non-admin
  // roles (the other typical pick is `receptionist`); either one
  // proves the gate — the `adminOnly` middleware only permits
  // `org_admin` and `super_admin`.
  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-doc`}, 'x', 'CSV Doctor', ${docEmail}, 'doctor', NULL, true)
    RETURNING id
  `);
  doctorUserId = Number((ua.rows[0] as any).id);

  const sa = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${doctorUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  doctorSessionId = Number((sa.rows[0] as any).id);

  doctorToken = jwt.sign(
    {
      userId: doctorUserId,
      username: `${TAG}-doc`,
      role: "doctor",
      branchId: null,
      sessionId: doctorSessionId,
      orgId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${doctorUserId}`);
    await exec(sql`DELETE FROM auth_users WHERE id = ${doctorUserId}`);
    await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgId}`);
  } catch {}
});

describe("Task #1380 — GET /admin/webhook-purger-alert-deliveries.csv is admin-only", () => {
  it("rejects a non-admin (doctor) JWT with 401/403 and does NOT emit a CSV body", async () => {
    const r = await request()
      .get(`/api/admin/webhook-purger-alert-deliveries.csv`)
      .set("Authorization", `Bearer ${doctorToken}`);
    expect([401, 403]).toContain(r.status);
    // Must not have served the CSV by mistake — neither the content
    // type nor the attachment disposition should leak through.
    const ct = String(r.headers["content-type"] ?? "");
    expect(ct).not.toMatch(/^text\/csv/);
    const cd = String(r.headers["content-disposition"] ?? "");
    expect(cd).not.toMatch(/attachment/i);
    // And the body must not look like our CSV header.
    const body =
      typeof r.text === "string"
        ? r.text
        : Buffer.isBuffer(r.body)
          ? (r.body as Buffer).toString("utf8")
          : JSON.stringify(r.body ?? {});
    expect(body).not.toMatch(/sent_at,purger,kind,url/);
  });

  it("rejects an unauthenticated request (no Authorization header)", async () => {
    const r = await request().get(
      `/api/admin/webhook-purger-alert-deliveries.csv`,
    );
    expect([401, 403]).toContain(r.status);
    const ct = String(r.headers["content-type"] ?? "");
    expect(ct).not.toMatch(/^text\/csv/);
    const cd = String(r.headers["content-disposition"] ?? "");
    expect(cd).not.toMatch(/attachment/i);
    const body =
      typeof r.text === "string"
        ? r.text
        : Buffer.isBuffer(r.body)
          ? (r.body as Buffer).toString("utf8")
          : JSON.stringify(r.body ?? {});
    expect(body).not.toMatch(/sent_at,purger,kind,url/);
  });
});
