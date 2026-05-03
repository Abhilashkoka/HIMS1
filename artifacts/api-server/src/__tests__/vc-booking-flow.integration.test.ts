/**
 * Integration tests for VC booking flow (Task #957).
 *
 * Covers the spec-critical contracts:
 *   - bookSlot transactionally row-locks the slot: a concurrent
 *     second booker must hit `SLOT_TAKEN` (409) instead of producing
 *     two appointments for the same slot.
 *   - First successful booking returns a UUIDv4 join_token + a
 *     vc_booking_confirmed row in vc_notifications_log.
 *   - cancelAppointment re-opens the slot and writes a vc_cancelled
 *     notification.
 *   - The reminder scheduler is idempotent: running the same tick
 *     twice over the same upcoming appointment enqueues each
 *     (type, channel) row exactly once.
 *   - Reminder fan-out follows the spec channel rules per rule
 *     (24h → SMS+WhatsApp, 1h → WhatsApp, 15m → WhatsApp).
 *   - Admin PATCH /vc/slots/:id and GET /vc/appointments/:id are
 *     org-scoped; cross-tenant access returns 404.
 *   - Public consent endpoint upserts a single consent row per
 *     (appointment, type) and rejects bad / expired tokens.
 *   - Triage POST is non-blocking: if the AI service throws, the
 *     patient still gets a 201 + their triage form id.
 *
 * Auth + RBAC are stubbed so the tests focus on the service-layer +
 * route plumbing contracts; the real RBAC seed is exercised in the
 * vc-feature-guard integration test.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import {
  db,
  vcSlotsTable,
  vcAppointmentsTable,
  vcNotificationsLogTable,
  vcConsentsTable,
  vcTriageFormsTable,
  patientsTable,
} from "@workspace/db";
import { eq, sql } from "drizzle-orm";

const ORG = 999_911;
const OTHER_ORG = 999_912;
const BRANCH = null as number | null;
const TEST_USER_ID = 9_001;

vi.mock("../middleware/auth", () => ({
  requireAuth: (req: { user?: { orgId: number; userId: number; role: string; branchId: number | null } }, _res: unknown, next: () => void) => {
    req.user = { orgId: ORG, userId: TEST_USER_ID, role: "vc_coordinator", branchId: BRANCH };
    next();
  },
}));
vi.mock("../middleware/require-permission", () => ({
  requireRbac: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  attachBranchScope: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

// Triage AI failure test relies on mocking analyseTriageRisk. We
// install the mock here at module scope and override per-test with
// `vi.mocked(...)`.
vi.mock("../services/vc/ai-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/vc/ai-service")>();
  return {
    ...actual,
    vcAiService: {
      ...actual.vcAiService,
      analyseTriageRisk: vi.fn(async () => ({
        success: true as const,
        data: { risk_level: "low", rationale: "stub" },
        cached: false,
        latencyMs: 1,
      })),
    },
    analyseTriageRisk: vi.fn(async () => ({
      success: true as const,
      data: { risk_level: "low", rationale: "stub" },
      cached: false,
      latencyMs: 1,
    })),
  };
});

import slotsRouter from "../routes/vc/slots";
import appointmentsRouter from "../routes/vc/appointments";
import triageRouter from "../routes/vc/triage";
import consentRouter from "../routes/vc/consent";
import { ensureVcTables } from "../services/vc/bootstrap";
import { bookSlot, cancelAppointment } from "../services/vc/appointments";
import { runReminderTick } from "../services/vc/reminders";
import { vcAiService } from "../services/vc/ai-service";

let TEST_PATIENT_ID: number;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use("/api", slotsRouter);
  app.use("/api", appointmentsRouter);
  app.use("/api", triageRouter);
  app.use("/api", consentRouter);
  return app;
}

async function purgeOrg(orgId: number) {
  await db.delete(vcConsentsTable).where(eq(vcConsentsTable.orgId, orgId));
  await db.delete(vcTriageFormsTable).where(eq(vcTriageFormsTable.orgId, orgId));
  await db.delete(vcNotificationsLogTable).where(eq(vcNotificationsLogTable.orgId, orgId));
  await db.delete(vcAppointmentsTable).where(eq(vcAppointmentsTable.orgId, orgId));
  await db.delete(vcSlotsTable).where(eq(vcSlotsTable.orgId, orgId));
}

async function purge() {
  await purgeOrg(ORG);
  await purgeOrg(OTHER_ORG);
}

async function seedSlot(opts: { startAt?: Date; status?: string; orgId?: number } = {}): Promise<number> {
  const start = opts.startAt ?? new Date(Date.now() + 60 * 60 * 1000);
  const end = new Date(start.getTime() + 15 * 60 * 1000);
  const [s] = await db
    .insert(vcSlotsTable)
    .values({
      orgId: opts.orgId ?? ORG,
      branchId: BRANCH,
      doctorId: 12,
      slotDate: start.toISOString().slice(0, 10),
      startAt: start,
      endAt: end,
      durationMins: 15,
      feeAmount: "500.00",
      currency: "INR",
      status: opts.status ?? "open",
    })
    .returning({ id: vcSlotsTable.id });
  return s!.id;
}

async function ensureTestPatient(): Promise<number> {
  // Try to reuse any active patient — the patients table is global in
  // this schema (no org_id; see lib/db/src/schema/patients.ts), so any
  // active patient row is a valid test subject. If none exists we
  // insert one via raw SQL to avoid coupling to the patient insert
  // schema's evolving required fields.
  const existing = await db
    .select({ id: patientsTable.id })
    .from(patientsTable)
    .where(eq(patientsTable.status, "active"))
    .limit(1);
  if (existing.length > 0) return existing[0]!.id;
  const mrn = `VCT-${Date.now().toString().slice(-9)}`;
  const r = await db.execute(sql`
    INSERT INTO patients
      (mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES
      (${mrn}, 'VC', 'Test', NOW() - INTERVAL '30 years', 'other',
       '+910000000000', 'vc-test@example.com', 'active')
    RETURNING id
  `);
  const rows = (r as unknown as { rows: Array<{ id: number }> }).rows;
  return rows[0]!.id;
}

beforeAll(async () => {
  await ensureVcTables();
  TEST_PATIENT_ID = await ensureTestPatient();
  // The public token endpoints (triage / consent) re-check the VC
  // addon state from the appointment's org/branch — see
  // routes/vc/{triage,consent}.ts. The vc module's registry default
  // is `false` (it's an opt-in addon), so without an explicit
  // module_toggles row those endpoints would 403 in tests. Seed an
  // org-level "enabled" row for both test orgs.
  for (const orgId of [ORG, OTHER_ORG]) {
    await db.execute(sql`
      INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled, updated_at)
      VALUES (${orgId}, NULL, 'vc', TRUE, NOW())
      ON CONFLICT DO NOTHING
    `);
  }
});

afterAll(async () => {
  await purge();
});

beforeEach(async () => {
  await purge();
  vi.mocked(vcAiService.analyseTriageRisk).mockReset();
  vi.mocked(vcAiService.analyseTriageRisk).mockResolvedValue({
    success: true,
    data: { risk_level: "low", rationale: "stub" },
    cached: false,
    latencyMs: 1,
  } as unknown as Awaited<ReturnType<typeof vcAiService.analyseTriageRisk>>);
});

describe("VC booking — bookSlot transactional row-lock", () => {
  it("first booker wins, second booker gets SLOT_TAKEN", async () => {
    const slotId = await seedSlot();

    const [r1, r2] = await Promise.all([
      bookSlot({ orgId: ORG, branchId: BRANCH, slotId, patientId: TEST_PATIENT_ID }),
      bookSlot({ orgId: ORG, branchId: BRANCH, slotId, patientId: TEST_PATIENT_ID }),
    ]);

    const successes = [r1, r2].filter((r) => r.success);
    const failures = [r1, r2].filter((r) => !r.success);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.success).toBe(false);
    if (!failures[0]!.success) expect(failures[0]!.reason).toBe("SLOT_TAKEN");

    const [slot] = await db.select().from(vcSlotsTable).where(eq(vcSlotsTable.id, slotId));
    expect(slot?.status).toBe("booked");

    const appts = await db.select().from(vcAppointmentsTable).where(eq(vcAppointmentsTable.slotId, slotId));
    expect(appts).toHaveLength(1);
    expect(appts[0]!.status).toBe("scheduled");
    expect(appts[0]!.joinToken).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("returns SLOT_NOT_FOUND for an unknown slot id", async () => {
    const r = await bookSlot({ orgId: ORG, branchId: BRANCH, slotId: 99_999_999, patientId: TEST_PATIENT_ID });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.reason).toBe("SLOT_NOT_FOUND");
  });

  it("returns PATIENT_NOT_FOUND for an unknown patient id", async () => {
    const slotId = await seedSlot();
    const r = await bookSlot({ orgId: ORG, branchId: BRANCH, slotId, patientId: 99_999_999 });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.reason).toBe("PATIENT_NOT_FOUND");
    const [slot] = await db.select().from(vcSlotsTable).where(eq(vcSlotsTable.id, slotId));
    expect(slot?.status).toBe("open");
  });

  it("refuses to book a slot from a different org (cross-tenant guard)", async () => {
    const slotId = await seedSlot({ orgId: OTHER_ORG });
    const r = await bookSlot({ orgId: ORG, branchId: BRANCH, slotId, patientId: TEST_PATIENT_ID });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.reason).toBe("SLOT_NOT_FOUND");
    // The other-org slot was never touched.
    const [slot] = await db.select().from(vcSlotsTable).where(eq(vcSlotsTable.id, slotId));
    expect(slot?.status).toBe("open");
  });
});

describe("VC booking — POST /api/vc/appointments", () => {
  it("creates appointment + enqueues vc_booking_confirmed notifications", async () => {
    const slotId = await seedSlot();
    const res = await request(buildApp())
      .post("/api/vc/appointments")
      .send({ slotId, patientId: TEST_PATIENT_ID });
    expect(res.status).toBe(201);
    expect(res.body.appointmentId).toBeGreaterThan(0);
    expect(res.body.joinToken).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.paymentStatus).toBe("pending");

    await new Promise((r) => setTimeout(r, 250));
    const notes = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.appointmentId, res.body.appointmentId));
    const types = notes.map((n) => `${n.notificationType}:${n.channel}`);
    expect(types.length).toBeGreaterThan(0);
    for (const t of types) expect(t.startsWith("vc_booking_confirmed:")).toBe(true);
  });

  it("returns 409 SLOT_TAKEN when racing two HTTP bookings", async () => {
    const slotId = await seedSlot();
    const app = buildApp();
    const [a, b] = await Promise.all([
      request(app).post("/api/vc/appointments").send({ slotId, patientId: TEST_PATIENT_ID }),
      request(app).post("/api/vc/appointments").send({ slotId, patientId: TEST_PATIENT_ID }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);
  });
});

describe("VC booking — admin GET /api/vc/appointments/:id", () => {
  it("returns the appointment for the owning org and 404 cross-tenant", async () => {
    const slotId = await seedSlot();
    const r = await bookSlot({ orgId: ORG, branchId: BRANCH, slotId, patientId: TEST_PATIENT_ID });
    expect(r.success).toBe(true);
    if (!r.success) return;

    const app = buildApp();
    const ok = await request(app).get(`/api/vc/appointments/${r.appointmentId}`);
    expect(ok.status).toBe(200);
    expect(ok.body.id).toBe(r.appointmentId);

    // Plant an appointment in a different org and confirm the
    // request user (mocked into ORG) cannot read it.
    const otherSlot = await seedSlot({ orgId: OTHER_ORG });
    const otherAppt = await db
      .insert(vcAppointmentsTable)
      .values({
        orgId: OTHER_ORG,
        branchId: null,
        slotId: otherSlot,
        patientId: TEST_PATIENT_ID,
        doctorId: 12,
        status: "scheduled",
        scheduledAt: new Date(Date.now() + 3600_000),
        paymentStatus: "pending",
        feeChargedAmount: null,
        currency: "INR",
        joinToken: "00000000-0000-4000-8000-000000000099",
        joinTokenExpiresAt: new Date(Date.now() + 86400_000),
      })
      .returning({ id: vcAppointmentsTable.id });
    const cross = await request(app).get(`/api/vc/appointments/${otherAppt[0]!.id}`);
    expect(cross.status).toBe(404);
  });
});

describe("VC slots — admin PATCH /api/vc/slots/:id", () => {
  it("updates editable fields on an open slot and refuses to touch a booked one", async () => {
    const slotId = await seedSlot();
    const app = buildApp();
    const ok = await request(app)
      .patch(`/api/vc/slots/${slotId}`)
      .send({ feeAmount: "750.50", notes: "raised fee" });
    expect(ok.status).toBe(200);
    expect(ok.body.feeAmount).toBe("750.50");
    expect(ok.body.notes).toBe("raised fee");

    // Book it and try to PATCH again — must be rejected.
    const r = await bookSlot({ orgId: ORG, branchId: BRANCH, slotId, patientId: TEST_PATIENT_ID });
    expect(r.success).toBe(true);
    const blocked = await request(app)
      .patch(`/api/vc/slots/${slotId}`)
      .send({ feeAmount: "1000.00" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe("SLOT_NOT_EDITABLE");

    // And cross-tenant PATCH against an other-org open slot returns
    // the same 409 (we never reveal whether the row exists).
    const otherSlot = await seedSlot({ orgId: OTHER_ORG });
    const cross = await request(app)
      .patch(`/api/vc/slots/${otherSlot}`)
      .send({ notes: "should-not-apply" });
    expect(cross.status).toBe(409);
    const [otherRow] = await db.select().from(vcSlotsTable).where(eq(vcSlotsTable.id, otherSlot));
    expect(otherRow?.notes).toBeNull();
  });
});

describe("VC slots / appointments — branch-scope isolation by id", () => {
  // The mocked auth middleware sets `branchId=null` for the test
  // caller, which makes `resolveRequestBranchScope` return `[]`
  // (deny-all-branches). This is exactly what a branch-scoped user
  // with no allowed branches would see, so seeding rows in a
  // *different* branch within the same org gives us a precise check
  // that cross-branch ID lookups / mutations are denied even when the
  // org check passes.
  const FOREIGN_BRANCH = 9_999_001;

  it("GET /vc/slots/:id returns 404 for a slot in a foreign branch (same org)", async () => {
    const foreign = await db
      .insert(vcSlotsTable)
      .values({
        orgId: ORG,
        branchId: FOREIGN_BRANCH,
        doctorId: 12,
        slotDate: new Date(Date.now() + 3600_000).toISOString().slice(0, 10),
        startAt: new Date(Date.now() + 3600_000),
        endAt: new Date(Date.now() + 4500_000),
        durationMins: 15,
        status: "open",
        currency: "INR",
      })
      .returning({ id: vcSlotsTable.id });
    const r = await request(buildApp()).get(`/api/vc/slots/${foreign[0]!.id}`);
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("SLOT_NOT_FOUND");
  });

  it("PATCH /vc/slots/:id and DELETE /vc/slots/:id refuse a foreign-branch slot", async () => {
    const foreign = await db
      .insert(vcSlotsTable)
      .values({
        orgId: ORG,
        branchId: FOREIGN_BRANCH,
        doctorId: 13,
        slotDate: new Date(Date.now() + 3600_000).toISOString().slice(0, 10),
        startAt: new Date(Date.now() + 3600_000),
        endAt: new Date(Date.now() + 4500_000),
        durationMins: 15,
        status: "open",
        currency: "INR",
      })
      .returning({ id: vcSlotsTable.id });
    const app = buildApp();

    const patch = await request(app)
      .patch(`/api/vc/slots/${foreign[0]!.id}`)
      .send({ notes: "should-not-apply" });
    expect(patch.status).toBe(409);
    const [afterPatch] = await db.select().from(vcSlotsTable).where(eq(vcSlotsTable.id, foreign[0]!.id));
    expect(afterPatch?.notes).toBeNull();

    const del = await request(app).delete(`/api/vc/slots/${foreign[0]!.id}`).send({ reason: "x" });
    expect(del.status).toBe(409);
    const [afterDel] = await db.select().from(vcSlotsTable).where(eq(vcSlotsTable.id, foreign[0]!.id));
    expect(afterDel?.status).toBe("open");
  });

  it("POST /vc/appointments refuses to book a foreign-branch slot and never flips it", async () => {
    const foreign = await db
      .insert(vcSlotsTable)
      .values({
        orgId: ORG,
        branchId: FOREIGN_BRANCH,
        doctorId: 15,
        slotDate: new Date(Date.now() + 3600_000).toISOString().slice(0, 10),
        startAt: new Date(Date.now() + 3600_000),
        endAt: new Date(Date.now() + 4500_000),
        durationMins: 15,
        status: "open",
        currency: "INR",
      })
      .returning({ id: vcSlotsTable.id });
    const r = await request(buildApp())
      .post(`/api/vc/appointments`)
      .send({ slotId: foreign[0]!.id, patientId: TEST_PATIENT_ID });
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("SLOT_NOT_FOUND");
    const [stillOpen] = await db.select().from(vcSlotsTable).where(eq(vcSlotsTable.id, foreign[0]!.id));
    expect(stillOpen?.status).toBe("open");
  });

  it("GET /vc/appointments/:id and POST /cancel refuse a foreign-branch appointment", async () => {
    const foreignSlot = await db
      .insert(vcSlotsTable)
      .values({
        orgId: ORG,
        branchId: FOREIGN_BRANCH,
        doctorId: 14,
        slotDate: new Date(Date.now() + 3600_000).toISOString().slice(0, 10),
        startAt: new Date(Date.now() + 3600_000),
        endAt: new Date(Date.now() + 4500_000),
        durationMins: 15,
        status: "booked",
        currency: "INR",
      })
      .returning({ id: vcSlotsTable.id });
    const foreignAppt = await db
      .insert(vcAppointmentsTable)
      .values({
        orgId: ORG,
        branchId: FOREIGN_BRANCH,
        slotId: foreignSlot[0]!.id,
        patientId: TEST_PATIENT_ID,
        doctorId: 14,
        status: "scheduled",
        scheduledAt: new Date(Date.now() + 3600_000),
        paymentStatus: "pending",
        feeChargedAmount: null,
        currency: "INR",
        joinToken: "00000000-0000-4000-8000-000000000111",
        joinTokenExpiresAt: new Date(Date.now() + 86400_000),
      })
      .returning({ id: vcAppointmentsTable.id });

    const app = buildApp();
    const get = await request(app).get(`/api/vc/appointments/${foreignAppt[0]!.id}`);
    expect(get.status).toBe(404);

    const cancel = await request(app)
      .post(`/api/vc/appointments/${foreignAppt[0]!.id}/cancel`)
      .send({ reason: "should-not-apply" });
    expect(cancel.status).toBe(409);
    const [stillScheduled] = await db
      .select()
      .from(vcAppointmentsTable)
      .where(eq(vcAppointmentsTable.id, foreignAppt[0]!.id));
    expect(stillScheduled?.status).toBe("scheduled");
  });
});

describe("VC booking — cancellation re-opens slot", () => {
  it("cancelAppointment flips slot back to open + writes vc_cancelled", async () => {
    const slotId = await seedSlot();
    const r = await bookSlot({ orgId: ORG, branchId: BRANCH, slotId, patientId: TEST_PATIENT_ID });
    expect(r.success).toBe(true);
    if (!r.success) return;

    const c = await cancelAppointment({
      orgId: ORG,
      appointmentId: r.appointmentId,
      cancelledByUserId: TEST_USER_ID,
      reason: "patient asked to reschedule",
    });
    expect(c.cancelled).toBe(true);

    const [slot] = await db.select().from(vcSlotsTable).where(eq(vcSlotsTable.id, slotId));
    expect(slot?.status).toBe("open");
    const [appt] = await db
      .select()
      .from(vcAppointmentsTable)
      .where(eq(vcAppointmentsTable.id, r.appointmentId));
    expect(appt?.status).toBe("cancelled");
    expect(appt?.cancelReason).toBe("patient asked to reschedule");

    const c2 = await cancelAppointment({
      orgId: ORG,
      appointmentId: r.appointmentId,
      cancelledByUserId: TEST_USER_ID,
      reason: "ignored",
    });
    expect(c2.cancelled).toBe(false);
  });
});

describe("VC reminders — runReminderTick is idempotent and uses spec channels", () => {
  it("re-running the same tick does not duplicate notification rows", async () => {
    const startAt = new Date(Date.now() + 60 * 60 * 1000);
    const slotId = await seedSlot({ startAt });
    const r = await bookSlot({ orgId: ORG, branchId: BRANCH, slotId, patientId: TEST_PATIENT_ID });
    expect(r.success).toBe(true);
    if (!r.success) return;

    await db
      .delete(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.appointmentId, r.appointmentId));

    const t1 = await runReminderTick();
    const after1 = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.appointmentId, r.appointmentId));
    expect(after1.length).toBeGreaterThan(0);
    // The 1h rule fans out to WhatsApp only per spec.
    const channelByType = new Map<string, Set<string>>();
    for (const n of after1) {
      const set = channelByType.get(n.notificationType) ?? new Set<string>();
      set.add(n.channel);
      channelByType.set(n.notificationType, set);
    }
    expect(channelByType.get("vc_reminder_1h")).toEqual(new Set(["whatsapp"]));

    const t2 = await runReminderTick();
    const after2 = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.appointmentId, r.appointmentId));
    expect(after2.length).toBe(after1.length);
    expect(t2.enqueued).toBe(0);
    expect(t1.enqueued).toBeGreaterThan(0);
  });

  it("24h rule fans out to SMS + WhatsApp per spec", async () => {
    const startAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const slotId = await seedSlot({ startAt });
    const r = await bookSlot({ orgId: ORG, branchId: BRANCH, slotId, patientId: TEST_PATIENT_ID });
    expect(r.success).toBe(true);
    if (!r.success) return;
    await db
      .delete(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.appointmentId, r.appointmentId));

    await runReminderTick();
    const rows = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.appointmentId, r.appointmentId));
    const ch24h = new Set(
      rows.filter((n) => n.notificationType === "vc_reminder_24h").map((n) => n.channel),
    );
    expect(ch24h).toEqual(new Set(["sms", "whatsapp"]));
  });
});

describe("VC consent — POST /api/vc/consent/:joinToken", () => {
  async function bookAndGetToken() {
    const slotId = await seedSlot();
    const r = await bookSlot({ orgId: ORG, branchId: BRANCH, slotId, patientId: TEST_PATIENT_ID });
    if (!r.success) throw new Error("setup booking failed");
    return { token: r.joinToken, appointmentId: r.appointmentId };
  }

  it("creates a consent row + attaches it to the appointment", async () => {
    const { token, appointmentId } = await bookAndGetToken();
    const res = await request(buildApp())
      .post(`/api/vc/consent/${token}`)
      .send({
        consentType: "telemedicine",
        templateVersion: "v1",
        templateBody: "I consent to a telemedicine consultation.",
        agreed: true,
        signatureType: "checkbox",
      });
    expect(res.status).toBe(201);
    expect(res.body.consentId).toBeGreaterThan(0);
    expect(res.body.agreed).toBe(true);

    const [appt] = await db
      .select()
      .from(vcAppointmentsTable)
      .where(eq(vcAppointmentsTable.id, appointmentId));
    expect(appt?.consentId).toBe(res.body.consentId);
  });

  it("rejects a second submission and preserves the original audit row", async () => {
    const { token, appointmentId } = await bookAndGetToken();
    const app = buildApp();
    const first = await request(app)
      .post(`/api/vc/consent/${token}`)
      .send({ templateVersion: "v1", templateBody: "first body", agreed: false });
    expect(first.status).toBe(201);
    const second = await request(app)
      .post(`/api/vc/consent/${token}`)
      .send({ templateVersion: "v1", templateBody: "second body", agreed: true });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("CONSENT_ALREADY_SUBMITTED");
    expect(second.body.consentId).toBe(first.body.consentId);

    const rows = await db
      .select()
      .from(vcConsentsTable)
      .where(eq(vcConsentsTable.appointmentId, appointmentId));
    expect(rows).toHaveLength(1);
    // Original (first) row is preserved untouched.
    expect(rows[0]!.agreed).toBe(false);
    expect(rows[0]!.templateBody).toBe("first body");
  });

  it("returns 404 for an unknown join token", async () => {
    const fake = "00000000-0000-4000-8000-000000000000";
    const res = await request(buildApp())
      .post(`/api/vc/consent/${fake}`)
      .send({ templateVersion: "v1", templateBody: "x", agreed: true });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("APPOINTMENT_NOT_FOUND");
  });
});

describe("VC triage — POST /api/vc/triage/:joinToken AI failure is non-blocking", () => {
  it("returns 201 even when the AI service throws", async () => {
    vi.mocked(vcAiService.analyseTriageRisk).mockRejectedValueOnce(
      new Error("ai-service offline"),
    );
    const slotId = await seedSlot();
    const r = await bookSlot({ orgId: ORG, branchId: BRANCH, slotId, patientId: TEST_PATIENT_ID });
    expect(r.success).toBe(true);
    if (!r.success) return;

    const res = await request(buildApp())
      .post(`/api/vc/triage/${r.joinToken}`)
      .send({
        chiefComplaint: "fever and cough for 3 days",
        symptoms: [{ name: "fever", severity: "moderate" }],
      });
    expect(res.status).toBe(201);
    expect(res.body.triageFormId).toBeGreaterThan(0);
    expect(res.body.appointmentId).toBe(r.appointmentId);

    // The triage form row exists even though the AI write-back never
    // landed.
    const forms = await db
      .select()
      .from(vcTriageFormsTable)
      .where(eq(vcTriageFormsTable.appointmentId, r.appointmentId));
    expect(forms).toHaveLength(1);
    expect(forms[0]!.chiefComplaint).toBe("fever and cough for 3 days");

    // Settle the floating async write-back rejection so vitest does
    // not flag an unhandled promise after the test ends.
    await new Promise((rr) => setTimeout(rr, 100));
  });
});

/**
 * Task #977 — patient-facing triage / consent token contract.
 *
 * The triage and consent endpoints are mounted as PUBLIC routes that
 * are gated only by the appointment's `joinToken`. Token-validation,
 * expiry, repeat submissions, and the async AI risk-flag write-back
 * are not exercised by any other test in this suite, so this block
 * pins them down end-to-end.
 *
 * Lives in the same file (and therefore the same single-fork run) as
 * the rest of the VC booking flow so we share `ensureVcTables`,
 * patient seed, module-toggle row, and the `analyseTriageRisk` mock
 * already wired up at the top of the file.
 */
describe("VC public token — triage + consent end-to-end (Task #977)", () => {
  async function bookAndGetToken() {
    const slotId = await seedSlot();
    const r = await bookSlot({
      orgId: ORG,
      branchId: BRANCH,
      slotId,
      patientId: TEST_PATIENT_ID,
    });
    if (!r.success) throw new Error("setup booking failed");
    return { token: r.joinToken, appointmentId: r.appointmentId };
  }

  describe("triage", () => {
    it("accepts a valid token and persists the triage form", async () => {
      const { token, appointmentId } = await bookAndGetToken();
      const res = await request(buildApp())
        .post(`/api/vc/triage/${token}`)
        .send({
          chiefComplaint: "headache for two days",
          symptoms: [{ name: "headache", severity: "mild" }],
        });
      expect(res.status).toBe(201);
      expect(res.body.appointmentId).toBe(appointmentId);
      expect(res.body.triageFormId).toBeGreaterThan(0);

      const forms = await db
        .select()
        .from(vcTriageFormsTable)
        .where(eq(vcTriageFormsTable.appointmentId, appointmentId));
      expect(forms).toHaveLength(1);
      expect(forms[0]!.chiefComplaint).toBe("headache for two days");
    });

    it("rejects a missing/empty token with 404 (Express routes no path → 404 anyway, but explicit short token also 404s)", async () => {
      const res = await request(buildApp())
        .post(`/api/vc/triage/short`)
        .send({ chiefComplaint: "x" });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("INVALID_TOKEN");

      // And a request with no token at all (the path /api/vc/triage/
      // does not match the parameterised route) is also a 404 from
      // Express's default not-found handler. We assert here so a
      // future refactor that accidentally registers a catch-all does
      // not silently start serving this URL.
      const noToken = await request(buildApp())
        .post(`/api/vc/triage/`)
        .send({ chiefComplaint: "x" });
      expect(noToken.status).toBe(404);
    });

    it("rejects an unknown but well-formed token with 404", async () => {
      const fake = "00000000-0000-4000-8000-000000000abc";
      const res = await request(buildApp())
        .post(`/api/vc/triage/${fake}`)
        .send({ chiefComplaint: "x" });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("APPOINTMENT_NOT_FOUND");
    });

    it("rejects an expired join token with 404", async () => {
      const { token, appointmentId } = await bookAndGetToken();
      // Push the token's expiry into the past directly in the DB.
      await db
        .update(vcAppointmentsTable)
        .set({ joinTokenExpiresAt: new Date(Date.now() - 60_000) })
        .where(eq(vcAppointmentsTable.id, appointmentId));

      const res = await request(buildApp())
        .post(`/api/vc/triage/${token}`)
        .send({ chiefComplaint: "x" });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("TOKEN_EXPIRED");

      // No triage form was written.
      const forms = await db
        .select()
        .from(vcTriageFormsTable)
        .where(eq(vcTriageFormsTable.appointmentId, appointmentId));
      expect(forms).toHaveLength(0);
    });

    it("rejects a second-use submission with 409 and preserves the original form", async () => {
      const { token, appointmentId } = await bookAndGetToken();
      const app = buildApp();
      const first = await request(app)
        .post(`/api/vc/triage/${token}`)
        .send({ chiefComplaint: "first complaint" });
      expect(first.status).toBe(201);

      const second = await request(app)
        .post(`/api/vc/triage/${token}`)
        .send({ chiefComplaint: "second complaint" });
      expect(second.status).toBe(409);
      expect(second.body.code).toBe("TRIAGE_ALREADY_SUBMITTED");
      // The body echoes the original triageFormId so the SPA can
      // navigate the patient to the post-submit screen rather than
      // showing a duplicate-submit error.
      expect(second.body.triageFormId).toBe(first.body.triageFormId);

      const forms = await db
        .select()
        .from(vcTriageFormsTable)
        .where(eq(vcTriageFormsTable.appointmentId, appointmentId));
      expect(forms).toHaveLength(1);
      // Original chief complaint preserved — second submit did NOT
      // overwrite the row.
      expect(forms[0]!.chiefComplaint).toBe("first complaint");

      await new Promise((rr) => setTimeout(rr, 100));
    });

    it("persists the AI risk flag on the appointment after a successful submit", async () => {
      vi.mocked(vcAiService.analyseTriageRisk).mockResolvedValueOnce({
        success: true,
        data: { risk_level: "high", rationale: "chest pain + tachycardia" },
        cached: false,
        latencyMs: 1,
      } as unknown as Awaited<ReturnType<typeof vcAiService.analyseTriageRisk>>);

      const { token, appointmentId } = await bookAndGetToken();
      const res = await request(buildApp())
        .post(`/api/vc/triage/${token}`)
        .send({
          chiefComplaint: "severe chest pain radiating to left arm",
          vitals: { hr: 130, bp: "150/95" },
        });
      expect(res.status).toBe(201);

      // Wait for the fire-and-forget AI write-back to settle.
      const deadline = Date.now() + 3000;
      let appt: { aiTriageFlag: string | null } | undefined;
      while (Date.now() < deadline) {
        const rows = await db
          .select({ aiTriageFlag: vcAppointmentsTable.aiTriageFlag })
          .from(vcAppointmentsTable)
          .where(eq(vcAppointmentsTable.id, appointmentId));
        appt = rows[0];
        if (appt?.aiTriageFlag) break;
        await new Promise((rr) => setTimeout(rr, 50));
      }
      expect(appt?.aiTriageFlag).toBe("high");

      // And the same risk_level + rationale are mirrored on the form.
      const forms = await db
        .select()
        .from(vcTriageFormsTable)
        .where(eq(vcTriageFormsTable.appointmentId, appointmentId));
      expect(forms[0]!.aiUrgency).toBe("high");
      expect(forms[0]!.aiSummary).toBe("chest pain + tachycardia");
    });
  });

  describe("consent", () => {
    it("accepts a valid token and persists the consent row", async () => {
      const { token, appointmentId } = await bookAndGetToken();
      const res = await request(buildApp())
        .post(`/api/vc/consent/${token}`)
        .send({
          consentType: "telemedicine",
          templateVersion: "v1",
          templateBody: "I consent.",
          agreed: true,
        });
      expect(res.status).toBe(201);
      expect(res.body.appointmentId).toBe(appointmentId);
      expect(res.body.agreed).toBe(true);

      const rows = await db
        .select()
        .from(vcConsentsTable)
        .where(eq(vcConsentsTable.appointmentId, appointmentId));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.agreed).toBe(true);
    });

    it("rejects a missing/short token with 404", async () => {
      const res = await request(buildApp())
        .post(`/api/vc/consent/short`)
        .send({ templateVersion: "v1", templateBody: "x", agreed: true });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("INVALID_TOKEN");

      const noToken = await request(buildApp())
        .post(`/api/vc/consent/`)
        .send({ templateVersion: "v1", templateBody: "x", agreed: true });
      expect(noToken.status).toBe(404);
    });

    it("rejects an unknown but well-formed token with 404", async () => {
      const fake = "00000000-0000-4000-8000-000000000def";
      const res = await request(buildApp())
        .post(`/api/vc/consent/${fake}`)
        .send({ templateVersion: "v1", templateBody: "x", agreed: true });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("APPOINTMENT_NOT_FOUND");
    });

    it("rejects an expired join token with 404", async () => {
      const { token, appointmentId } = await bookAndGetToken();
      await db
        .update(vcAppointmentsTable)
        .set({ joinTokenExpiresAt: new Date(Date.now() - 60_000) })
        .where(eq(vcAppointmentsTable.id, appointmentId));

      const res = await request(buildApp())
        .post(`/api/vc/consent/${token}`)
        .send({ templateVersion: "v1", templateBody: "x", agreed: true });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("TOKEN_EXPIRED");

      const rows = await db
        .select()
        .from(vcConsentsTable)
        .where(eq(vcConsentsTable.appointmentId, appointmentId));
      expect(rows).toHaveLength(0);
    });

    it("rejects a second-use submission with 409 and preserves the original consent", async () => {
      const { token, appointmentId } = await bookAndGetToken();
      const app = buildApp();
      const first = await request(app)
        .post(`/api/vc/consent/${token}`)
        .send({
          consentType: "telemedicine",
          templateVersion: "v1",
          templateBody: "first body",
          agreed: false,
        });
      expect(first.status).toBe(201);

      const second = await request(app)
        .post(`/api/vc/consent/${token}`)
        .send({
          consentType: "telemedicine",
          templateVersion: "v1",
          templateBody: "second body",
          agreed: true,
        });
      expect(second.status).toBe(409);
      expect(second.body.code).toBe("CONSENT_ALREADY_SUBMITTED");
      expect(second.body.consentId).toBe(first.body.consentId);

      const rows = await db
        .select()
        .from(vcConsentsTable)
        .where(eq(vcConsentsTable.appointmentId, appointmentId));
      expect(rows).toHaveLength(1);
      // Original record preserved — the audit trail is what the
      // patient actually agreed to.
      expect(rows[0]!.agreed).toBe(false);
      expect(rows[0]!.templateBody).toBe("first body");
    });
  });
});
