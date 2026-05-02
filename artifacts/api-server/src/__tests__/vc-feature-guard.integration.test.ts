import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { vcFeatureGuard } from "../middleware/vc-feature-guard";
import { ensureModuleTogglesTable } from "../services/module-toggles";

/**
 * Integration tests for `vcFeatureGuard` — the API edge gate for the
 * Virtual Consultation addon (spec §4).
 *
 * Verifies all three required paths:
 *   1. Org has VC OFF                  → 403 { code: "VC_MODULE_DISABLED" }
 *   2. Org has VC ON, branch has it OFF → 403 { code: "BRANCH_VC_DISABLED" }
 *   3. Org + branch both ON            → next() proceeds (200 from downstream)
 *
 * Admins are NOT exempted — VC is a paid addon, so org/super admins of
 * orgs that haven't bought it must also be blocked at the API edge.
 */

const ORG_ID = 1;
const TEST_BRANCH_ID = 9991;
const JWT_SECRET = "test-vc-secret";

function buildApp() {
  const app = express();
  app.use("/vc", vcFeatureGuard);
  app.get("/vc/healthz", (_req, res) => res.json({ vc: "ok" }));
  return app;
}

function tokenFor(role: string, branchId: number | null) {
  return jwt.sign({ role, branchId, userId: 1, orgId: ORG_ID }, JWT_SECRET);
}

async function setOrgToggle(enabled: boolean) {
  await db.execute(sql`
    INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled, updated_at)
    VALUES (${ORG_ID}, NULL, 'vc', ${enabled}, NOW())
    ON CONFLICT (org_id, module_key) WHERE branch_id IS NULL
    DO UPDATE SET is_enabled = EXCLUDED.is_enabled, updated_at = NOW();
  `);
}

async function setBranchToggle(branchId: number, enabled: boolean | null) {
  if (enabled === null) {
    await db.execute(sql`
      DELETE FROM module_toggles
      WHERE org_id = ${ORG_ID} AND branch_id = ${branchId} AND module_key = 'vc';
    `);
    return;
  }
  await db.execute(sql`
    INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled, updated_at)
    VALUES (${ORG_ID}, ${branchId}, 'vc', ${enabled}, NOW())
    ON CONFLICT (org_id, branch_id, module_key)
    DO UPDATE SET is_enabled = EXCLUDED.is_enabled, updated_at = NOW();
  `);
}

describe("vcFeatureGuard (integration)", () => {
  beforeAll(async () => {
    process.env.SESSION_SECRET = JWT_SECRET;
    await ensureModuleTogglesTable();
    // Reset to a clean known state.
    await setBranchToggle(TEST_BRANCH_ID, null);
  });

  afterAll(async () => {
    await setBranchToggle(TEST_BRANCH_ID, null);
  });

  it("returns 403 with code VC_MODULE_DISABLED when org has VC off (admins NOT exempt)", async () => {
    await setOrgToggle(false);
    const app = buildApp();
    for (const role of ["doctor", "org_admin", "super_admin", "vc_coordinator"]) {
      const res = await request(app)
        .get("/vc/healthz")
        .set("Authorization", `Bearer ${tokenFor(role, null)}`);
      expect(res.status, `role=${role}`).toBe(403);
      expect(res.body.code, `role=${role}`).toBe("VC_MODULE_DISABLED");
    }
  });

  it("returns 403 with code BRANCH_VC_DISABLED when org has VC on but branch is excluded", async () => {
    await setOrgToggle(true);
    await setBranchToggle(TEST_BRANCH_ID, false);
    const app = buildApp();
    const res = await request(app)
      .get("/vc/healthz")
      .set("Authorization", `Bearer ${tokenFor("doctor", TEST_BRANCH_ID)}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("BRANCH_VC_DISABLED");
  });

  it("proceeds (200) when org and branch both have VC enabled", async () => {
    await setOrgToggle(true);
    await setBranchToggle(TEST_BRANCH_ID, true);
    const app = buildApp();
    const res = await request(app)
      .get("/vc/healthz")
      .set("Authorization", `Bearer ${tokenFor("doctor", TEST_BRANCH_ID)}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ vc: "ok" });
  });

  it("falls through to downstream auth when no Bearer token is supplied", async () => {
    await setOrgToggle(true);
    await setBranchToggle(TEST_BRANCH_ID, true);
    const app = buildApp();
    // No Authorization header → guard does NOT 403; downstream handler
    // would normally 401 via requireAuth, but here our test handler is
    // open so we get 200. This proves the guard is not blocking
    // unauthenticated traffic on its own.
    const res = await request(app).get("/vc/healthz");
    expect(res.status).toBe(200);
  });
});
