/**
 * Physiotherapy IPD Rehab Orders integration test (Task #1076, Phase 11).
 *
 * Covers the four IPD-orders endpoints exercised by the IPD bed-record
 * integration:
 *
 *   - POST /api/physio/ipd-orders                       → create
 *   - POST /api/physio/ipd-orders/:id/advance-phase     → request phase
 *   - POST /api/physio/ipd-orders/:id/sign-off-phase    → surgeon signs
 *   - GET  /api/physio/ipd-orders/:id/alerts            → list alerts
 *   - POST /api/physio/ipd-orders/:id/alerts            → raise alert
 *
 * The phase-advancement flow honours the order's `phaseAdvancementAuth`
 * mode:
 *
 *   - `physio`           → phase applies immediately, no pending state
 *   - `surgeon_approval` → moves into pending_phase_*, requires sign-off
 *   - `joint`            → identical pending flow as surgeon_approval
 *
 * IDs are namespaced into the 1_076_xxx range so cleanup is precise and
 * test fixtures don't collide with other integration suites.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1076_${process.pid}`;

// `org_settings` is per-tenant, keyed on `org_id` (the multi-tenant
// discriminator from migration 0005). `physioFeatureGuard` reads
// `req.orgId` from the JWT and looks up the row by `org_id`, so the
// JWT carries the same org id that this suite seeds settings for.
// Per Task #1148 we never reference the surrogate `id` PK as a
// tenant key — we always go through `org_id`.
const ORG_ID = 1;
const BRANCH_ID = 1_076_991;
const DOCTOR_ID = 1_076_701;
const PATIENT_ID = 1_076_801;
const DEPT_ID = 1_076_501;
const USER_ID = 1_076_601;

// Each test uses its own admission id so the create-order idempotency
// guard does not cause cross-test contamination.
const ADMISSION_BASE = 1_076_900;
let nextAdmissionId = ADMISSION_BASE;
function freshAdmissionId(): number {
  nextAdmissionId += 1;
  return nextAdmissionId;
}

let app: any;
let request: any;
let token = "";

async function setPhysioFlags(opts: {
  moduleEnabled: boolean;
  ipdIntegration: boolean;
}): Promise<void> {
  // Per Task #1148, settings code paths key on `org_settings.org_id`.
  // Upsert by `org_id` so the row exists for first-run, then flip the
  // flags. The surrogate `id` PK is never referenced.
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled, physio_ipd_integration)
    VALUES (${ORG_ID}, ${opts.moduleEnabled}, ${opts.ipdIntegration})
    ON CONFLICT (org_id) DO UPDATE
      SET physio_module_enabled  = EXCLUDED.physio_module_enabled,
          physio_ipd_integration = EXCLUDED.physio_ipd_integration
  `);
}

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio IPD Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'IPD', 'Surgeon', 'Orthopaedics', ${DEPT_ID}, '+10000001076',
            ${`IPD-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${`IPD-MRN-${TAG}`}, 'IPD', 'Patient', '1980-06-15',
            'other', '+19999991076', ${`p1076@test.local`}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  // Physio module + IPD integration must be on so the feature guard
  // lets these requests through. setPhysioFlags upserts on `org_id`
  // (Task #1148) — see the ORG_ID note above.
  await setPhysioFlags({ moduleEnabled: true, ipdIntegration: true });
  // The shared admin session (id=1) is inactive in the seed DB which
  // makes `requireAuth` return 401. Re-activate it and refresh
  // last_active_at so the inactivity timer doesn't trip mid-suite.
  await db.execute(sql`
    UPDATE auth_sessions
       SET is_active = TRUE, last_active_at = NOW()
     WHERE id = 1
  `);
}

// Clean only this suite's rows. We deliberately scope by the
// admission-id range we mint via `freshAdmissionId` (1_076_900_001+)
// instead of `org_id = 1` so concurrent integration tests using the
// shared default org are not affected. Alerts cascade by joining
// through the rehab order id range.
const ADMISSION_RANGE_LO = ADMISSION_BASE + 1;
const ADMISSION_RANGE_HI = ADMISSION_BASE + 1_000_000;
async function clearOrgState(): Promise<void> {
  await db.execute(sql`
    DELETE FROM physio_ipd_surgeon_alerts
     WHERE ipd_admission_id BETWEEN ${ADMISSION_RANGE_LO} AND ${ADMISSION_RANGE_HI};
  `);
  await db.execute(sql`
    DELETE FROM physio_ipd_rehab_orders
     WHERE ipd_admission_id BETWEEN ${ADMISSION_RANGE_LO} AND ${ADMISSION_RANGE_HI};
  `);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
  await seedFixtures();
  token = jwt.sign(
    {
      userId: USER_ID,
      username: `ipd-${TAG}`,
      role: "physiotherapist",
      branchId: BRANCH_ID,
      orgId: ORG_ID,
      sessionId: 1,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

beforeEach(async () => {
  await clearOrgState();
});

afterAll(async () => {
  await clearOrgState();
  await db
    .execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`)
    .catch(() => {});
});

async function createOrder(
  phaseAdvancementAuth: "physio" | "surgeon_approval" | "joint",
  admissionId: number = freshAdmissionId(),
): Promise<{ id: number; admissionId: number }> {
  const res = await request()
    .post("/api/physio/ipd-orders")
    .set("Authorization", `Bearer ${token}`)
    .send({
      ipdAdmissionId: admissionId,
      patientId: PATIENT_ID,
      orderingDoctorId: DOCTOR_ID,
      surgeryType: "Total knee replacement",
      postOpDay: 1,
      weightBearingStatus: "WBAT",
      surgeonPrecautions: "No active extension past neutral",
      phaseAdvancementAuth,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body.id).toBeGreaterThan(0);
  expect(res.body.phaseAdvancementAuth).toBe(phaseAdvancementAuth);
  expect(Number(res.body.currentPhaseNumber)).toBe(1);
  expect(res.body.pendingPhaseNumber).toBeNull();
  return { id: Number(res.body.id), admissionId };
}

describe("Task #1076 — physio IPD rehab orders", () => {
  describe("POST /api/physio/ipd-orders", () => {
    it("creates an order seeded at phase 1 and is idempotent per active admission", async () => {
      const admissionId = freshAdmissionId();
      const created = await createOrder("physio", admissionId);

      // Same admission → should return the existing row at 200, not
      // insert a duplicate.
      const dup = await request()
        .post("/api/physio/ipd-orders")
        .set("Authorization", `Bearer ${token}`)
        .send({
          ipdAdmissionId: admissionId,
          patientId: PATIENT_ID,
          orderingDoctorId: DOCTOR_ID,
          phaseAdvancementAuth: "joint",
        });
      expect(dup.status).toBe(200);
      expect(Number(dup.body.id)).toBe(created.id);
      // The original phase auth mode is preserved — the duplicate POST
      // does NOT silently mutate it.
      expect(dup.body.phaseAdvancementAuth).toBe("physio");

      const r = await db.execute<{ c: string }>(sql`
        SELECT COUNT(*)::text AS c FROM physio_ipd_rehab_orders
         WHERE org_id = ${ORG_ID} AND ipd_admission_id = ${admissionId}
      `);
      expect(Number(r.rows[0]!.c)).toBe(1);
    });

    it("rejects an unknown phaseAdvancementAuth value with 400", async () => {
      const res = await request()
        .post("/api/physio/ipd-orders")
        .set("Authorization", `Bearer ${token}`)
        .send({
          ipdAdmissionId: freshAdmissionId(),
          patientId: PATIENT_ID,
          phaseAdvancementAuth: "nonsense",
        });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_BODY");
    });
  });

  describe("POST /:id/advance-phase honours phaseAdvancementAuth", () => {
    it("`physio` mode applies the phase immediately with no pending state", async () => {
      const { id } = await createOrder("physio");
      const res = await request()
        .post(`/api/physio/ipd-orders/${id}/advance-phase`)
        .set("Authorization", `Bearer ${token}`)
        .send({ targetPhase: 2, reason: "POD-1 mobilisation goals met" });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.pendingSignoff).toBe(false);
      expect(Number(res.body.order.currentPhaseNumber)).toBe(2);
      expect(res.body.order.pendingPhaseNumber).toBeNull();
      expect(res.body.order.lastPhaseAdvancedAt).toBeTruthy();
    });

    it("`surgeon_approval` mode parks the proposed phase as pending", async () => {
      const { id } = await createOrder("surgeon_approval");
      const res = await request()
        .post(`/api/physio/ipd-orders/${id}/advance-phase`)
        .set("Authorization", `Bearer ${token}`)
        .send({ targetPhase: 2 });
      expect(res.status).toBe(200);
      expect(res.body.pendingSignoff).toBe(true);
      // current phase MUST stay at 1 until the surgeon signs off.
      expect(Number(res.body.order.currentPhaseNumber)).toBe(1);
      expect(Number(res.body.order.pendingPhaseNumber)).toBe(2);
      expect(res.body.order.pendingPhaseRequestedAt).toBeTruthy();
      expect(Number(res.body.order.pendingPhaseRequestedBy)).toBe(USER_ID);
      expect(res.body.order.lastPhaseAdvancedAt).toBeNull();
    });

    it("`joint` mode also parks the phase as pending", async () => {
      const { id } = await createOrder("joint");
      const res = await request()
        .post(`/api/physio/ipd-orders/${id}/advance-phase`)
        .set("Authorization", `Bearer ${token}`)
        .send({ targetPhase: 3 });
      expect(res.status).toBe(200);
      expect(res.body.pendingSignoff).toBe(true);
      expect(Number(res.body.order.currentPhaseNumber)).toBe(1);
      expect(Number(res.body.order.pendingPhaseNumber)).toBe(3);
    });

    it("`forceImmediate` overrides the surgeon_approval pending flow", async () => {
      const { id } = await createOrder("surgeon_approval");
      const res = await request()
        .post(`/api/physio/ipd-orders/${id}/advance-phase`)
        .set("Authorization", `Bearer ${token}`)
        .send({ targetPhase: 2, forceImmediate: true });
      expect(res.status).toBe(200);
      expect(res.body.pendingSignoff).toBe(false);
      expect(Number(res.body.order.currentPhaseNumber)).toBe(2);
      expect(res.body.order.pendingPhaseNumber).toBeNull();
    });

    it("rejects a target phase that is not strictly ahead of current", async () => {
      const { id } = await createOrder("physio");
      const res = await request()
        .post(`/api/physio/ipd-orders/${id}/advance-phase`)
        .set("Authorization", `Bearer ${token}`)
        .send({ targetPhase: 1 });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("PHASE_NOT_ADVANCING");
    });
  });

  describe("POST /:id/sign-off-phase", () => {
    it("approves a pending phase and clears the pending columns", async () => {
      const { id } = await createOrder("surgeon_approval");
      // Stage a pending phase.
      const adv = await request()
        .post(`/api/physio/ipd-orders/${id}/advance-phase`)
        .set("Authorization", `Bearer ${token}`)
        .send({ targetPhase: 2 });
      expect(adv.body.pendingSignoff).toBe(true);

      const res = await request()
        .post(`/api/physio/ipd-orders/${id}/sign-off-phase`)
        .set("Authorization", `Bearer ${token}`)
        .send({ approve: true, notes: "ROM and pain within limits" });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.approved).toBe(true);
      expect(Number(res.body.order.currentPhaseNumber)).toBe(2);
      expect(res.body.order.pendingPhaseNumber).toBeNull();
      expect(res.body.order.pendingPhaseRequestedAt).toBeNull();
      expect(res.body.order.pendingPhaseRequestedBy).toBeNull();
      expect(res.body.order.lastPhaseAdvancedAt).toBeTruthy();
    });

    it("rejection clears the pending phase WITHOUT advancing current", async () => {
      const { id } = await createOrder("joint");
      const adv = await request()
        .post(`/api/physio/ipd-orders/${id}/advance-phase`)
        .set("Authorization", `Bearer ${token}`)
        .send({ targetPhase: 3 });
      expect(adv.body.pendingSignoff).toBe(true);

      const res = await request()
        .post(`/api/physio/ipd-orders/${id}/sign-off-phase`)
        .set("Authorization", `Bearer ${token}`)
        .send({ approve: false, notes: "Surgeon declined — surgical site warm" });
      expect(res.status).toBe(200);
      expect(res.body.approved).toBe(false);
      // Stays at phase 1 — the rejection only clears pending.
      expect(Number(res.body.order.currentPhaseNumber)).toBe(1);
      expect(res.body.order.pendingPhaseNumber).toBeNull();
    });

    it("returns 400 NO_PENDING_PHASE when no advancement is awaiting sign-off", async () => {
      const { id } = await createOrder("physio");
      const res = await request()
        .post(`/api/physio/ipd-orders/${id}/sign-off-phase`)
        .set("Authorization", `Bearer ${token}`)
        .send({ approve: true });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("NO_PENDING_PHASE");
    });
  });

  describe("alerts", () => {
    it("POST /:id/alerts persists with order context, GET /:id/alerts lists newest first", async () => {
      const { id } = await createOrder("physio");
      const a1 = await request()
        .post(`/api/physio/ipd-orders/${id}/alerts`)
        .set("Authorization", `Bearer ${token}`)
        .send({
          urgency: "high",
          concern: "Pain spike",
          message: "Pain score 8/10 unrelieved by analgesia after Phase-2 mobilisation.",
        });
      expect(a1.status, JSON.stringify(a1.body)).toBe(201);
      expect(a1.body.urgency).toBe("high");
      expect(Number(a1.body.ipdOrderId)).toBe(id);
      expect(Number(a1.body.raisedBy)).toBe(USER_ID);
      // Surgeon defaults to the order's ordering doctor when not given.
      expect(Number(a1.body.surgeonId)).toBe(DOCTOR_ID);

      const a2 = await request()
        .post(`/api/physio/ipd-orders/${id}/alerts`)
        .set("Authorization", `Bearer ${token}`)
        .send({
          urgency: "critical",
          message: "Sudden ROM regression — surgeon review requested.",
          aiGenerated: true,
          aiModelUsed: "gpt-4o-mini",
        });
      expect(a2.status).toBe(201);
      expect(a2.body.aiGenerated).toBe(true);
      expect(a2.body.aiModelUsed).toBe("gpt-4o-mini");

      const list = await request()
        .get(`/api/physio/ipd-orders/${id}/alerts`)
        .set("Authorization", `Bearer ${token}`);
      expect(list.status).toBe(200);
      expect(Array.isArray(list.body.alerts)).toBe(true);
      expect(list.body.alerts.length).toBe(2);
      // Newest first — a2 was created after a1.
      expect(Number(list.body.alerts[0].id)).toBe(Number(a2.body.id));
      expect(Number(list.body.alerts[1].id)).toBe(Number(a1.body.id));
    });

    it("rejects an alert without a message body (zod 400)", async () => {
      const { id } = await createOrder("physio");
      const res = await request()
        .post(`/api/physio/ipd-orders/${id}/alerts`)
        .set("Authorization", `Bearer ${token}`)
        .send({ urgency: "low" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_BODY");
    });

    it("returns 404 when raising an alert against an unknown order id", async () => {
      const res = await request()
        .post(`/api/physio/ipd-orders/9999999/alerts`)
        .set("Authorization", `Bearer ${token}`)
        .send({ message: "test" });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("NOT_FOUND");
    });

    it("POST /:id/alerts/:alertId/ack acknowledges an open alert and is idempotent", async () => {
      const { id } = await createOrder("physio");
      const raised = await request()
        .post(`/api/physio/ipd-orders/${id}/alerts`)
        .set("Authorization", `Bearer ${token}`)
        .send({ urgency: "high", message: "Surgeon review requested." });
      expect(raised.status).toBe(201);
      const alertId = Number(raised.body.id);

      const ack = await request()
        .post(`/api/physio/ipd-orders/${id}/alerts/${alertId}/ack`)
        .set("Authorization", `Bearer ${token}`);
      expect(ack.status, JSON.stringify(ack.body)).toBe(200);
      expect(ack.body.alreadyAcknowledged).toBe(false);
      expect(ack.body.alert.acknowledgedAt).toBeTruthy();
      expect(Number(ack.body.alert.acknowledgedBy)).toBe(USER_ID);

      // The alert row should now be acknowledged in the list view.
      const list = await request()
        .get(`/api/physio/ipd-orders/${id}/alerts`)
        .set("Authorization", `Bearer ${token}`);
      const updated = list.body.alerts.find(
        (a: { id: number }) => Number(a.id) === alertId,
      );
      expect(updated.acknowledgedAt).toBeTruthy();

      // Re-acknowledging is idempotent — returns the row unchanged.
      const ackAgain = await request()
        .post(`/api/physio/ipd-orders/${id}/alerts/${alertId}/ack`)
        .set("Authorization", `Bearer ${token}`);
      expect(ackAgain.status).toBe(200);
      expect(ackAgain.body.alreadyAcknowledged).toBe(true);
      expect(Number(ackAgain.body.alert.id)).toBe(alertId);
    });

    it("returns 404 ALERT_NOT_FOUND when acknowledging an unknown alert id", async () => {
      const { id } = await createOrder("physio");
      const res = await request()
        .post(`/api/physio/ipd-orders/${id}/alerts/9999999/ack`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("ALERT_NOT_FOUND");
    });

    it("returns 404 NOT_FOUND when acknowledging against an unknown order id", async () => {
      const res = await request()
        .post(`/api/physio/ipd-orders/9999999/alerts/1/ack`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("NOT_FOUND");
    });
  });

  describe("GET /by-admission/:admissionId", () => {
    it("returns the order + phases + alerts envelope after a referral creates one", async () => {
      const { id, admissionId } = await createOrder("surgeon_approval");
      // Raise an alert so we can confirm the alerts array surfaces it.
      await request()
        .post(`/api/physio/ipd-orders/${id}/alerts`)
        .set("Authorization", `Bearer ${token}`)
        .send({ message: "Bedside check requested." });

      const res = await request()
        .get(`/api/physio/ipd-orders/by-admission/${admissionId}`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.order).not.toBeNull();
      expect(Number(res.body.order.id)).toBe(id);
      expect(res.body.order.phaseAdvancementAuth).toBe("surgeon_approval");
      expect(Array.isArray(res.body.phases)).toBe(true);
      expect(Array.isArray(res.body.alerts)).toBe(true);
      expect(res.body.alerts.length).toBe(1);
    });

    it("returns an empty envelope (order=null) when there is no active order", async () => {
      const res = await request()
        .get(`/api/physio/ipd-orders/by-admission/${freshAdmissionId()}`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.order).toBeNull();
      expect(res.body.phases).toEqual([]);
      expect(res.body.alerts).toEqual([]);
    });
  });

  describe("physioIpdIntegration off (gating)", () => {
    // The IPD-orders router is mounted under `/api/physio/*`, which is
    // protected by the shared `physioFeatureGuard`. That guard reads
    // `physio_module_enabled` from `org_settings` via
    // `getPhysioSettings(orgId)` (queries `WHERE org_id = ?`). After
    // Task #1122 normalised the org_settings schema (org_id column +
    // non-partial UNIQUE index, backfilled `org_id = id`), the gate
    // now correctly observes the master flag, so disabling the module
    // makes the route reject with 403 PHYSIO_MODULE_DISABLED.
    //
    // The IPD integration sub-flag (`physioIpdIntegration`) is NOT
    // enforced at the API edge — the route guard only checks the
    // master flag. UI hiding behaviour for the sub-flag is covered by
    // the hims `IpdPhysioIntegrationGate.test.tsx` tests.
    it("disabling the master physio module blocks the IPD-orders route with PHYSIO_MODULE_DISABLED", async () => {
      try {
        await setPhysioFlags({ moduleEnabled: false, ipdIntegration: true });
        const res = await request()
          .get(`/api/physio/ipd-orders`)
          .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe("PHYSIO_MODULE_DISABLED");
      } finally {
        await setPhysioFlags({ moduleEnabled: true, ipdIntegration: true });
      }
    });

    it("rejects unauthenticated requests with 401 (auth fence is independent of the feature guard)", async () => {
      const res = await request().get(`/api/physio/ipd-orders`);
      expect(res.status).toBe(401);
    });
  });
});
