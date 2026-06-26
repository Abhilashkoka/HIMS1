/**
 * Task #1270 — `enablePhysioForOrg` test helper guards the physio gate.
 *
 * The strict `physioFeatureGuard` mounted on `/api/physio/*` 403s every
 * request with `PHYSIO_MODULE_DISABLED` while `org_settings.physio_module_enabled`
 * is off, and physio defaults OFF in the module registry. Integration suites
 * that forget to flip this flag silently assert against a 403 instead of the
 * real handler (the failure mode Task #1191 caught).
 *
 * This test pins the helper's contract end-to-end against a real physio
 * route:
 *   1. With the addon OFF, the route 403s with PHYSIO_MODULE_DISABLED.
 *   2. After `enablePhysioForOrg(ORG_ID)`, the same route returns 200 and
 *      reaches the real handler.
 *   3. After the returned disposer runs, the route 403s again — proving the
 *      helper restores prior state and doesn't leak the flag across suites.
 */
import { enablePhysioForOrg } from "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const ORG_ID = 1_270_001;
const BRANCH_ID = 1_270_101;
const USER_ID = 1_270_201;
const TAG = `1270_${process.pid}`;

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

let app: any;
let request: any;
let token = "";
let sessionId = 0;

beforeAll(async () => {
  await db.execute(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_ID}, ${"Physio Guard Helper Org " + TAG}, ${"PHY1270-" + ORG_ID}, true)
    ON CONFLICT (id) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO auth_branches (id, org_id, name, code, is_active)
    VALUES (${BRANCH_ID}, ${ORG_ID}, ${"Physio Guard Branch " + TAG}, ${"PHB1270-" + BRANCH_ID}, true)
    ON CONFLICT (id) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO auth_users (id, username, password_hash, full_name, role, branch_id, org_id, is_active)
    VALUES (${USER_ID}, ${TAG + "-u"}, 'x', ${TAG + "-u"}, 'org_admin', ${BRANCH_ID}, ${ORG_ID}, true)
    ON CONFLICT (id) DO UPDATE SET is_active = true
  `);
  const s = await db.execute(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${USER_ID}, ${BRANCH_ID}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  sessionId = Number((s as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);

  token = jwt.sign(
    {
      userId: USER_ID,
      username: TAG + "-u",
      role: "org_admin",
      branchId: BRANCH_ID,
      sessionId,
      orgId: ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
});

afterAll(async () => {
  await db.execute(sql`DELETE FROM org_settings WHERE org_id = ${ORG_ID}`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_users WHERE id = ${USER_ID}`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_branches WHERE id = ${BRANCH_ID}`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_organizations WHERE id = ${ORG_ID}`).catch(() => {});
});

const auth = () => `Bearer ${token}`;

describe("Task #1270 — enablePhysioForOrg flips the physio feature gate", () => {
  it("403s PHYSIO_MODULE_DISABLED while the addon is off", async () => {
    const res = await request()
      .get("/api/physio/reports/summary")
      .set("Authorization", auth());

    expect(res.status).toBe(403);
    expect(res.body?.code).toBe("PHYSIO_MODULE_DISABLED");
  });

  it("returns 200 from the real handler once the helper enables the addon, then 403s again after the disposer restores state", async () => {
    const disablePhysio = await enablePhysioForOrg(ORG_ID);

    const enabled = await request()
      .get("/api/physio/reports/summary")
      .set("Authorization", auth());

    expect(enabled.status).toBe(200);
    // The summary handler always answers with the KPI envelope, so a 200
    // here proves we reached the handler rather than short-circuiting on
    // the guard.
    expect(enabled.body).toBeTypeOf("object");

    await disablePhysio();

    const restored = await request()
      .get("/api/physio/reports/summary")
      .set("Authorization", auth());

    expect(restored.status).toBe(403);
    expect(restored.body?.code).toBe("PHYSIO_MODULE_DISABLED");
  });
});
