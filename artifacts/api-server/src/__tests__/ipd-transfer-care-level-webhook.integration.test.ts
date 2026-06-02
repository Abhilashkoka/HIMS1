import "./setup";

// Loopback webhook URLs are blocked by validateEgressUrl unless dev mode is on.
// Must be set BEFORE the webhooks/abdm modules are imported (transitively
// happens when ../app is loaded in beforeAll).
process.env.ABDM_HIP_DEV_MODE = "true";

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import http from "http";

/**
 * Task #789 — End-to-end ICU step-up / step-down care-level webhook flow.
 *
 * The care-level fields on `admission.transferred` (oldCareLevel /
 * newCareLevel / careLevelChanged) are unit-tested at the helper
 * (`deriveCareLevel`) and emitter (`emitAdmissionTransferred`) level, but
 * nothing exercised the full PATCH `/ipd/admissions/:id` bed-reassignment
 * branch. That route resolves the ward names through a beds→wards join on
 * both the existing admission and the target bed, then feeds them into the
 * emitter. A future refactor of that join (or the wards-table schema) could
 * quietly stop populating the ward names, and the emitter would silently
 * default both care levels to `null` — producing `careLevelChanged: false`
 * for a real ICU→general step-down without any test catching it.
 *
 * This test boots the real Express app, seeds an ICU ward and a general
 * ward (each with a bed) in the same branch, creates an admission in the
 * ICU bed, points a real `webhook_subscriptions` row at a local HTTP
 * receiver, and asserts:
 *
 *   1. ICU → general bed swap delivers one `admission.transferred` whose
 *      body carries oldCareLevel "icu", newCareLevel "general",
 *      careLevelChanged true.
 *   2. ICU → another ICU ward (intra-ICU swap) delivers a body with
 *      oldCareLevel "icu", newCareLevel "icu", careLevelChanged false.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__icuwh__${process.pid}`;
const ORG_ID = 1;

let app: any;
let request: any;

let server: http.Server;
let port = 0;

type Received = {
  headers: Record<string, string>;
  body: string;
  parsed: any;
};
const received: Received[] = [];

let branchId = 0;
let userId = 0;
let sessionId = 0;
let token = "";
let patientId = 0;
let doctorId = 0;

let icuWardId = 0;
let icu2WardId = 0;
let generalWardId = 0;
let icuBedId = 0;
let icu2BedId = 0;
let generalBedId = 0;

let subId = 0;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

// Wait for the route's fire-and-forget flush (kicked off by emitEvent) to
// land deliveries on the local receiver. Direct polling against `received`
// is enough — no need to drive flushPending() ourselves.
async function waitForDeliveries(
  predicate: () => boolean,
  timeoutMs = 8000,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (predicate()) return;
    if (Date.now() - start > timeoutMs) {
      throw new Error("timeout waiting for webhook deliveries");
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  // Local HTTP receiver so we can assert what the flusher actually POSTs.
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf-8");
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = String(v);
      let parsed: any = null;
      try {
        parsed = JSON.parse(body);
      } catch {}
      received.push({ headers, body, parsed });
      res.statusCode = 200;
      res.end("ok");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as any).port;

  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`.slice(0, 20)}, ${`${TAG} br`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-u`}, 'x', ${`${TAG}-u`}, 'org_admin', NULL, true) RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);

  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionId = Number((s.rows[0] as any).id);

  token = jwt.sign(
    {
      userId,
      username: `${TAG}-u`,
      role: "org_admin",
      branchId: null,
      sessionId,
      orgId: ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const dep = await exec(sql`
    INSERT INTO departments (name) VALUES (${`${TAG}-dep`}) RETURNING id
  `);
  const departmentId = Number((dep.rows[0] as any).id);

  const doc = await exec(sql`
    INSERT INTO doctors (first_name, last_name, specialization, department_id, phone, license_number, is_available)
    VALUES ('Icu', 'Doc', 'gen', ${departmentId}, '0000000000', ${`${TAG}-lic`}, true)
    RETURNING id
  `);
  doctorId = Number((doc.rows[0] as any).id);

  const p = await exec(sql`
    INSERT INTO patients
      (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES
      (${`${TAG}-mrn`.slice(0, 20)}, 'Step', 'Down', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  // Two ICU wards (to exercise the intra-ICU swap) and one general ward.
  // Care level is derived from the ward NAME via keyword matching, so the
  // names must contain the acuity keywords the deriver looks for.
  const icuWard = await exec(sql`
    INSERT INTO wards (name, branch_id) VALUES ('Medical ICU', ${branchId}) RETURNING id
  `);
  icuWardId = Number((icuWard.rows[0] as any).id);

  const icu2Ward = await exec(sql`
    INSERT INTO wards (name, branch_id) VALUES ('Cardiac ICU', ${branchId}) RETURNING id
  `);
  icu2WardId = Number((icu2Ward.rows[0] as any).id);

  const generalWard = await exec(sql`
    INSERT INTO wards (name, branch_id) VALUES ('General Ward A', ${branchId}) RETURNING id
  `);
  generalWardId = Number((generalWard.rows[0] as any).id);

  const icuBed = await exec(sql`
    INSERT INTO beds (bed_number, ward_id, status) VALUES ('ICU-1', ${icuWardId}, 'occupied') RETURNING id
  `);
  icuBedId = Number((icuBed.rows[0] as any).id);

  const icu2Bed = await exec(sql`
    INSERT INTO beds (bed_number, ward_id, status) VALUES ('ICU2-1', ${icu2WardId}, 'available') RETURNING id
  `);
  icu2BedId = Number((icu2Bed.rows[0] as any).id);

  const generalBed = await exec(sql`
    INSERT INTO beds (bed_number, ward_id, status) VALUES ('GEN-1', ${generalWardId}, 'available') RETURNING id
  `);
  generalBedId = Number((generalBed.rows[0] as any).id);

  // Use the real createSubscription so the secret/url are stored exactly the
  // way the flusher reads them.
  const { createSubscription } = await import("../services/public-api/webhooks");
  const sub = await createSubscription({
    orgId: ORG_ID,
    branchId,
    url: `http://127.0.0.1:${port}/hook`,
    eventTypes: ["admission.transferred"],
    createdBy: userId,
  });
  subId = sub.id;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  try {
    await exec(sql`DELETE FROM webhook_deliveries WHERE subscription_id = ${subId}`);
  } catch {}
  try {
    await exec(sql`DELETE FROM webhook_subscriptions WHERE id = ${subId}`);
  } catch {}
});

async function freshAdmission(bedId: number): Promise<number> {
  const r = await exec(sql`
    INSERT INTO ipd_admissions (patient_id, doctor_id, bed_id, branch_id, status)
    VALUES (${patientId}, ${doctorId}, ${bedId}, ${branchId}, 'admitted')
    RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

function transfersFor(admissionId: number): Received[] {
  return received.filter(
    (m) =>
      m.headers["x-hims-event-type"] === "admission.transferred" &&
      Number(m.parsed?.data?.id) === admissionId,
  );
}

describe("Task #789: ICU step-up/step-down care-level webhook flow", () => {
  it("ICU → general bed swap delivers admission.transferred with the step-down care levels", async () => {
    received.length = 0;
    const admissionId = await freshAdmission(icuBedId);

    const r = await request()
      .patch(`/api/ipd/admissions/${admissionId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ bedId: generalBedId });
    expect(r.status).toBe(200);
    expect(Number(r.body.bedId)).toBe(generalBedId);

    await waitForDeliveries(() => transfersFor(admissionId).length >= 1);
    const delivered = transfersFor(admissionId);
    expect(delivered).toHaveLength(1);

    const d = delivered[0]!;
    expect(d.parsed.type).toBe("admission.transferred");
    expect(Number(d.parsed.data.oldBedId)).toBe(icuBedId);
    expect(Number(d.parsed.data.newBedId)).toBe(generalBedId);

    // The crux: ward names resolved through the route's joins must produce
    // the real acuity tiers, not null defaults.
    expect(d.parsed.data.oldCareLevel).toBe("icu");
    expect(d.parsed.data.newCareLevel).toBe("general");
    expect(d.parsed.data.careLevelChanged).toBe(true);

    // Transport headers present and consistent.
    expect(d.headers["x-hims-event-type"]).toBe("admission.transferred");
    expect(d.headers["x-hims-event-id"]).toBe(d.parsed.id);
  });

  it("intra-ICU swap delivers admission.transferred with careLevelChanged false", async () => {
    received.length = 0;
    const admissionId = await freshAdmission(icuBedId);

    const r = await request()
      .patch(`/api/ipd/admissions/${admissionId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ bedId: icu2BedId });
    expect(r.status).toBe(200);
    expect(Number(r.body.bedId)).toBe(icu2BedId);

    await waitForDeliveries(() => transfersFor(admissionId).length >= 1);
    const delivered = transfersFor(admissionId);
    expect(delivered).toHaveLength(1);

    const d = delivered[0]!;
    expect(Number(d.parsed.data.oldBedId)).toBe(icuBedId);
    expect(Number(d.parsed.data.newBedId)).toBe(icu2BedId);
    expect(d.parsed.data.oldCareLevel).toBe("icu");
    expect(d.parsed.data.newCareLevel).toBe("icu");
    expect(d.parsed.data.careLevelChanged).toBe(false);
  });
});
