import { describe, it, expect, beforeAll, afterAll } from "vitest";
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
 * Verifies all required paths and that toggle resolution is per-org
 * (no cross-tenant bleed):
 *   1. Org has VC OFF                  → 403 { code: "VC_MODULE_DISABLED" }
 *   2. Org has VC ON, branch has it OFF → 403 { code: "BRANCH_VC_DISABLED" }
 *   3. Org + branch both ON            → next() proceeds (200 from downstream)
 *   4. Org A has VC OFF, Org B has VC ON → callers from each org get
 *      independent verdicts (per-tenant isolation)
 *
 * Admins are NOT exempted — VC is a paid addon, so org/super admins of
 * orgs that haven't bought it must also be blocked at the API edge.
 */

const ORG_A = 999_001;
const ORG_B = 999_002;
const BRANCH_A = 999_991;
const JWT_SECRET = "test-vc-secret";

function buildApp() {
  const app = express();
  app.use("/vc", vcFeatureGuard);
  app.get("/vc/healthz", (_req, res) => res.json({ vc: "ok" }));
  return app;
}

function tokenFor(orgId: number, role: string, branchId: number | null) {
  return jwt.sign({ role, branchId, userId: 1, orgId }, JWT_SECRET);
}

// Both unique indexes on `module_toggles` are PARTIAL — one for the
// org-scope row (`WHERE branch_id IS NULL`) and one for branch-scope
// rows (`WHERE branch_id IS NOT NULL`). Postgres requires the partial
// predicate in the ON CONFLICT inference clause to match exactly,
// otherwise it errors with `42P10`. We just delete + insert to side-
// step that brittleness — these helpers are test-only.
async function setOrgToggle(orgId: number, enabled: boolean) {
  await db.execute(sql`
    DELETE FROM module_toggles
    WHERE org_id = ${orgId} AND branch_id IS NULL AND module_key = 'vc';
  `);
  await db.execute(sql`
    INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled, updated_at)
    VALUES (${orgId}, NULL, 'vc', ${enabled}, NOW());
  `);
}

async function setBranchToggle(orgId: number, branchId: number, enabled: boolean | null) {
  await db.execute(sql`
    DELETE FROM module_toggles
    WHERE org_id = ${orgId} AND branch_id = ${branchId} AND module_key = 'vc';
  `);
  if (enabled === null) return;
  await db.execute(sql`
    INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled, updated_at)
    VALUES (${orgId}, ${branchId}, 'vc', ${enabled}, NOW());
  `);
}

async function clearOrgToggle(orgId: number) {
  await db.execute(sql`
    DELETE FROM module_toggles WHERE org_id = ${orgId} AND module_key = 'vc';
  `);
}

describe("vcFeatureGuard (integration)", () => {
  beforeAll(async () => {
    process.env.SESSION_SECRET = JWT_SECRET;
    await ensureModuleTogglesTable();
    await clearOrgToggle(ORG_A);
    await clearOrgToggle(ORG_B);
  });

  afterAll(async () => {
    await clearOrgToggle(ORG_A);
    await clearOrgToggle(ORG_B);
  });

  it("returns 403 with code VC_MODULE_DISABLED when org has VC off (admins NOT exempt)", async () => {
    await setOrgToggle(ORG_A, false);
    const app = buildApp();
    for (const role of ["doctor", "org_admin", "super_admin", "vc_coordinator"]) {
      const res = await request(app)
        .get("/vc/healthz")
        .set("Authorization", `Bearer ${tokenFor(ORG_A, role, null)}`);
      expect(res.status, `role=${role}`).toBe(403);
      expect(res.body.code, `role=${role}`).toBe("VC_MODULE_DISABLED");
    }
  });

  it("returns 403 with code BRANCH_VC_DISABLED when org has VC on but branch is excluded", async () => {
    await setOrgToggle(ORG_A, true);
    await setBranchToggle(ORG_A, BRANCH_A, false);
    const app = buildApp();
    const res = await request(app)
      .get("/vc/healthz")
      .set("Authorization", `Bearer ${tokenFor(ORG_A, "doctor", BRANCH_A)}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("BRANCH_VC_DISABLED");
  });

  it("proceeds (200) when org and branch both have VC enabled", async () => {
    await setOrgToggle(ORG_A, true);
    await setBranchToggle(ORG_A, BRANCH_A, true);
    const app = buildApp();
    const res = await request(app)
      .get("/vc/healthz")
      .set("Authorization", `Bearer ${tokenFor(ORG_A, "doctor", BRANCH_A)}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ vc: "ok" });
  });

  it("isolates verdicts per-org (no cross-tenant bleed)", async () => {
    // Org A: VC OFF. Org B: VC ON. The same code path must give
    // different answers based on the JWT's `orgId` claim.
    await clearOrgToggle(ORG_A);
    await clearOrgToggle(ORG_B);
    await setOrgToggle(ORG_A, false);
    await setOrgToggle(ORG_B, true);
    const app = buildApp();

    const blockedForA = await request(app)
      .get("/vc/healthz")
      .set("Authorization", `Bearer ${tokenFor(ORG_A, "doctor", null)}`);
    expect(blockedForA.status).toBe(403);
    expect(blockedForA.body.code).toBe("VC_MODULE_DISABLED");

    const okForB = await request(app)
      .get("/vc/healthz")
      .set("Authorization", `Bearer ${tokenFor(ORG_B, "doctor", null)}`);
    expect(okForB.status).toBe(200);
    expect(okForB.body).toEqual({ vc: "ok" });
  });

  it("falls through to downstream auth when no Bearer token is supplied", async () => {
    await setOrgToggle(ORG_A, true);
    const app = buildApp();
    // No Authorization header → guard does NOT 403; downstream handler
    // would normally 401 via requireAuth, but here our test handler is
    // open so we get 200. This proves the guard is not blocking
    // unauthenticated traffic on its own.
    const res = await request(app).get("/vc/healthz");
    expect(res.status).toBe(200);
  });
});
