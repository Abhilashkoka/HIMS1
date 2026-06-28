import "./setup";
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #1307 — integration coverage for the admin-tunable
// delivery-alert thresholds endpoints (Task #1289). Exercises the
// real Express stack against Postgres so role gating, Zod validation,
// and the persistence path are all covered end to end.
//
//   GET  /public-api/webhooks/delivery-alert-thresholds         (org)
//   PUT  /public-api/webhooks/delivery-alert-thresholds         (org)
//   PUT  /public-api/webhooks/:id/delivery-alert/thresholds     (sub)

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `wh1307_${process.pid.toString(36)}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_307;
const OTHER_ORG_ID = 991_308;

let branchAId = 0;
let orgAdminToken = "";
let branchAdminToken = "";
let nurseToken = "";
let subId = 0;
let otherOrgSubId = 0;
let orgAdminUserId = 0;

interface IdRow { id: number }

async function execId(q: ReturnType<typeof sql>): Promise<number> {
  const r = (await db.execute(q)) as unknown as { rows: IdRow[] };
  return Number(r.rows[0]!.id);
}

function tokenFor(
  userId: number,
  role: string,
  branchId: number | null,
  sessionId: number,
  orgId: number = ORG_ID,
): string {
  return jwt.sign(
    { userId, username: `${TAG}-${role}-${userId}`, role, branchId, sessionId, orgId },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

async function seedUser(suffix: string, role: string, branchId: number | null) {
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

  const org = await seedUser("org", "org_admin", null);
  orgAdminUserId = org.userId;
  orgAdminToken = tokenFor(org.userId, "org_admin", null, org.sessionId);

  const ba = await seedUser("ba", "branch_admin", branchAId);
  branchAdminToken = tokenFor(ba.userId, "branch_admin", branchAId, ba.sessionId);

  const nurse = await seedUser("nurse", "nurse", branchAId);
  nurseToken = tokenFor(nurse.userId, "nurse", branchAId, nurse.sessionId);

  const otherOrg = await seedUser("oo", "org_admin", null);
  // Token shape parity check; we don't issue requests as this user — the
  // cross-tenant assertion goes through the primary org's admin trying
  // to touch a foreign subscription id.
  void tokenFor(otherOrg.userId, "org_admin", null, otherOrg.sessionId, OTHER_ORG_ID);

  // Make sure both override tables exist before any test tries to truncate
  // them. The service lazily creates them on first call.
  const dfa = await import("../services/public-api/delivery-failure-alerts");
  await dfa.getOrgDeliveryAlertThresholds(ORG_ID);
  // Touch the per-subscription state table too so beforeEach can UPDATE it.
  await dfa.getDeliveryFailureAlertState(0, ORG_ID);
  const { createSubscription } = await import("../services/public-api/webhooks");
  const sub = await createSubscription({
    orgId: ORG_ID, branchId: branchAId,
    url: `https://hooks.example.com/${TAG}-sub`,
    eventTypes: ["patient.created"], createdBy: org.userId,
  });
  subId = sub.id;
  const otherSub = await createSubscription({
    orgId: OTHER_ORG_ID, branchId: null,
    url: `https://hooks.example.com/${TAG}-other`,
    eventTypes: ["patient.created"], createdBy: otherOrg.userId,
  });
  otherOrgSubId = otherSub.id;
});

beforeEach(async () => {
  // Reset both org rows and sub-override rows so each test starts from
  // the env defaults regardless of order.
  await db.execute(sql`
    DELETE FROM webhook_delivery_alert_thresholds
     WHERE org_id IN (${ORG_ID}, ${OTHER_ORG_ID})
  `);
  await db.execute(sql`
    UPDATE webhook_subscription_alert_state
       SET consec_failures_override = NULL,
           failure_hours_override = NULL,
           cooldown_hours_override = NULL
     WHERE subscription_id IN (${subId}, ${otherOrgSubId})
  `);
});

describe("GET /public-api/webhooks/delivery-alert-thresholds", () => {
  it("org admin sees an empty overrides row + env-default effective values + the limits", async () => {
    const res = await request()
      .get("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${orgAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.thresholds.orgId).toBe(ORG_ID);
    expect(res.body.thresholds.overrides).toEqual({
      consecFailures: null,
      failureHours: null,
      cooldownHours: null,
    });
    expect(res.body.thresholds.effective).toEqual(res.body.thresholds.envDefaults);
    expect(res.body.thresholds.updatedByUserId).toBeNull();
    expect(res.body.limits).toEqual({
      consecFailures: { min: 1, max: 1000 },
      failureHours: { min: 1, max: 720 },
      cooldownHours: { min: 1, max: 720 },
    });
  });

  it("rejects nurse role with 403", async () => {
    const res = await request()
      .get("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${nurseToken}`);
    expect(res.status).toBe(403);
  });

  it("rejects branch admin with 403 (org-level surface only)", async () => {
    const res = await request()
      .get("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${branchAdminToken}`);
    expect(res.status).toBe(403);
  });

  it("rejects unauthenticated callers with 401", async () => {
    const res = await request().get(
      "/api/public-api/webhooks/delivery-alert-thresholds",
    );
    expect(res.status).toBe(401);
  });
});

describe("PUT /public-api/webhooks/delivery-alert-thresholds", () => {
  it("persists org overrides and surfaces them on the next GET", async () => {
    const put = await request()
      .put("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ consecFailures: 12, failureHours: 4, cooldownHours: 6 });

    expect(put.status).toBe(200);
    expect(put.body.thresholds.overrides).toEqual({
      consecFailures: 12, failureHours: 4, cooldownHours: 6,
    });
    expect(put.body.thresholds.effective).toEqual({
      consecFailures: 12, failureHours: 4, cooldownHours: 6,
    });
    expect(Number(put.body.thresholds.updatedByUserId)).toBe(orgAdminUserId);

    const get = await request()
      .get("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(get.body.thresholds.overrides).toEqual({
      consecFailures: 12, failureHours: 4, cooldownHours: 6,
    });

    const row = (await db.execute(sql`
      SELECT consec_failures, failure_hours, cooldown_hours
        FROM webhook_delivery_alert_thresholds
       WHERE org_id = ${ORG_ID}
    `)) as unknown as {
      rows: Array<{ consec_failures: number | string; failure_hours: number | string; cooldown_hours: number | string }>;
    };
    expect(Number(row.rows[0]!.consec_failures)).toBe(12);
    expect(Number(row.rows[0]!.failure_hours)).toBe(4);
    expect(Number(row.rows[0]!.cooldown_hours)).toBe(6);
  });

  it("accepts NULL slots so admins can re-enable env fall-through", async () => {
    await request()
      .put("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ consecFailures: 12, failureHours: 4, cooldownHours: 6 });

    const cleared = await request()
      .put("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ consecFailures: null, failureHours: null, cooldownHours: null });

    expect(cleared.status).toBe(200);
    expect(cleared.body.thresholds.overrides).toEqual({
      consecFailures: null, failureHours: null, cooldownHours: null,
    });
    expect(cleared.body.thresholds.effective).toEqual(
      cleared.body.thresholds.envDefaults,
    );
  });

  it("rejects values below the lower bound", async () => {
    const res = await request()
      .put("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ consecFailures: 0 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_thresholds");
  });

  it("rejects values above the upper bound", async () => {
    const res = await request()
      .put("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ failureHours: 10_000 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_thresholds");
  });

  it("rejects unknown fields (strict schema)", async () => {
    const res = await request()
      .put("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ consecFailures: 5, surprise: "field" });
    expect(res.status).toBe(400);
  });

  it("rejects non-integer values", async () => {
    const res = await request()
      .put("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ cooldownHours: 1.5 });
    expect(res.status).toBe(400);
  });

  it("rejects branch admin with 403", async () => {
    const res = await request()
      .put("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${branchAdminToken}`)
      .send({ consecFailures: 7 });
    expect(res.status).toBe(403);
  });

  it("rejects nurse with 403 (no write through, no DB row created)", async () => {
    const res = await request()
      .put("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${nurseToken}`)
      .send({ consecFailures: 7 });
    expect(res.status).toBe(403);

    const r = (await db.execute(sql`
      SELECT 1 AS x FROM webhook_delivery_alert_thresholds WHERE org_id = ${ORG_ID}
    `)) as unknown as { rows: Array<{ x: number }> };
    expect(r.rows.length).toBe(0);
  });
});

describe("PUT /public-api/webhooks/:id/delivery-alert/thresholds", () => {
  it("persists per-subscription overrides and reflects them in the returned state", async () => {
    const put = await request()
      .put(`/api/public-api/webhooks/${subId}/delivery-alert/thresholds`)
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ consecFailures: 25, failureHours: null, cooldownHours: 8 });

    expect(put.status).toBe(200);
    expect(put.body.state.subscriptionId).toBe(subId);
    expect(put.body.state.consecFailuresOverride).toBe(25);
    expect(put.body.state.failureHoursOverride).toBeNull();
    expect(put.body.state.cooldownHoursOverride).toBe(8);
    // Resolved/effective: sub override > env default for cleared slot.
    expect(put.body.state.consecFailuresThreshold).toBe(25);
    expect(put.body.state.cooldownHours).toBe(8);
    expect(put.body.state.failureHoursThreshold).toBeGreaterThan(0);
  });

  it("merges org overrides into the resolved state when a sub slot is null", async () => {
    await request()
      .put("/api/public-api/webhooks/delivery-alert-thresholds")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ consecFailures: 9, failureHours: 2, cooldownHours: 3 });

    const put = await request()
      .put(`/api/public-api/webhooks/${subId}/delivery-alert/thresholds`)
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ consecFailures: 50, failureHours: null, cooldownHours: null });

    expect(put.status).toBe(200);
    expect(put.body.state.consecFailuresThreshold).toBe(50); // sub wins
    expect(put.body.state.failureHoursThreshold).toBe(2);    // org fills in
    expect(put.body.state.cooldownHours).toBe(3);            // org fills in
    expect(put.body.state.orgConsecFailures).toBe(9);
    expect(put.body.state.orgFailureHours).toBe(2);
    expect(put.body.state.orgCooldownHours).toBe(3);
  });

  it("branch admin can override a subscription within their branch", async () => {
    const res = await request()
      .put(`/api/public-api/webhooks/${subId}/delivery-alert/thresholds`)
      .set("Authorization", `Bearer ${branchAdminToken}`)
      .send({ consecFailures: 7 });
    expect(res.status).toBe(200);
    expect(res.body.state.consecFailuresOverride).toBe(7);
  });

  it("returns 404 when the subscription belongs to another org (cross-tenant guard)", async () => {
    const res = await request()
      .put(`/api/public-api/webhooks/${otherOrgSubId}/delivery-alert/thresholds`)
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ consecFailures: 5 });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");

    // And no state row was written for the foreign subscription.
    const r = (await db.execute(sql`
      SELECT consec_failures_override
        FROM webhook_subscription_alert_state
       WHERE subscription_id = ${otherOrgSubId}
    `)) as unknown as { rows: Array<{ consec_failures_override: number | null }> };
    const persisted = r.rows[0]?.consec_failures_override ?? null;
    expect(persisted).toBeNull();
  });

  it("rejects out-of-range values with 400", async () => {
    const res = await request()
      .put(`/api/public-api/webhooks/${subId}/delivery-alert/thresholds`)
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ cooldownHours: 0 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_thresholds");
  });

  it("rejects nurse role with 403", async () => {
    const res = await request()
      .put(`/api/public-api/webhooks/${subId}/delivery-alert/thresholds`)
      .set("Authorization", `Bearer ${nurseToken}`)
      .send({ consecFailures: 5 });
    expect(res.status).toBe(403);
  });

  it("rejects unauthenticated callers with 401", async () => {
    const res = await request()
      .put(`/api/public-api/webhooks/${subId}/delivery-alert/thresholds`)
      .send({ consecFailures: 5 });
    expect(res.status).toBe(401);
  });
});

// Task #1324/#1415 — the per-subscription threshold-change history
// endpoint must be scoped to BOTH the subscription id AND the caller's
// org, so a leaked subscription id from another tenant returns 404
// (matching the PUT guard above) instead of leaking that tenant's
// change history. The cross-tenant 404 is the security-critical case
// the audit table was added for, so it gets explicit coverage here.
describe("GET /public-api/webhooks/:id/delivery-alert/thresholds/audits", () => {
  it("returns the subscription's own change history for the owning org", async () => {
    // Make a change so there's at least one audit row to read back.
    const put = await request()
      .put(`/api/public-api/webhooks/${subId}/delivery-alert/thresholds`)
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ consecFailures: 42, failureHours: null, cooldownHours: null });
    expect(put.status).toBe(200);

    const res = await request()
      .get(`/api/public-api/webhooks/${subId}/delivery-alert/thresholds/audits`)
      .set("Authorization", `Bearer ${orgAdminToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.entries)).toBe(true);
    expect(res.body.entries.length).toBeGreaterThan(0);
    const latest = res.body.entries[0];
    expect(latest.scope).toBe("subscription");
    expect(Number(latest.subscriptionId)).toBe(subId);
    expect(latest.next.consecFailures).toBe(42);
    expect(Number(latest.changedByUserId)).toBe(orgAdminUserId);
  });

  it("returns 404 when the subscription belongs to another org (cross-tenant guard)", async () => {
    const res = await request()
      .get(
        `/api/public-api/webhooks/${otherOrgSubId}/delivery-alert/thresholds/audits`,
      )
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
    // The body must not leak the other tenant's history.
    expect(res.body.entries).toBeUndefined();
  });

  it("rejects nurse role with 403", async () => {
    const res = await request()
      .get(`/api/public-api/webhooks/${subId}/delivery-alert/thresholds/audits`)
      .set("Authorization", `Bearer ${nurseToken}`);
    expect(res.status).toBe(403);
  });

  it("rejects unauthenticated callers with 401", async () => {
    const res = await request().get(
      `/api/public-api/webhooks/${subId}/delivery-alert/thresholds/audits`,
    );
    expect(res.status).toBe(401);
  });
});
