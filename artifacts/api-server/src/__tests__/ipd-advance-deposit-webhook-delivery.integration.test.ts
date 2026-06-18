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
 * Task #805 — End-to-end webhook delivery for IPD advance deposits.
 *
 * `emitAdvanceDepositReceived` / `emitAdvanceDepositRefunded` have unit
 * coverage at the helper level (mocked `emitEvent`), but nothing proved the
 * four wired-in routes actually trigger a real `webhook_deliveries` row with
 * the right payload, branch fan-out, and stable eventId. This test boots the
 * real Express app, points real `webhook_subscriptions` rows at a local HTTP
 * receiver, and asserts the full path through:
 *
 *   1. POST /ipd/deposits                 → ipd.advance_deposit.received
 *   2. POST /ipd/deposits/topup           → ipd.advance_deposit.received
 *   3. POST /ipd/bed-blocking/:id/pay     → ipd.advance_deposit.received
 *   4. PATCH /ipd/refunds/:id (process)   → ipd.advance_deposit.refunded
 *
 * For each it checks the delivered envelope shape, the running deposit
 * balance, the stable `eventId` (`<event>:<rowId>`), and the signed
 * transport headers.
 *
 * It also verifies:
 *   - Branch isolation: an org-wide (NULL) subscriber and a same-branch
 *     subscriber both receive the event, but a subscriber pinned to a
 *     DIFFERENT branch never does.
 *   - Idempotency: re-running the refund `process` action (after resetting
 *     the row back to `approved`) does NOT create a second delivery — the
 *     (subscription_id, event_id) UNIQUE constraint dedupes it.
 *
 * Catches regressions where a future refactor drops the emit call, breaks
 * the branch routing, or starts double-delivering on retry.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__advwh__${process.pid}`;
const ORG_ID = 1;

let app: any;
let request: any;

let server: http.Server;
let port = 0;

type Received = {
  url: string;
  headers: Record<string, string>;
  body: string;
  parsed: any;
};
const received: Received[] = [];

// Distinct receiver paths so we can tell which subscription each delivery
// landed on without joining back to the DB.
const ORG_PATH = "/hook-org";
const A_PATH = "/hook-a";
const B_PATH = "/hook-b";

let branchAId = 0;
let branchBId = 0;
let userId = 0;
let sessionId = 0;
let token = "";
let patientId = 0;
let doctorId = 0;

let subOrgId = 0;
let subAId = 0;
let subBId = 0;
let subASecret = "";

const EVENT_RECEIVED = "ipd.advance_deposit.received";
const EVENT_REFUNDED = "ipd.advance_deposit.refunded";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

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
      received.push({ url: req.url ?? "", headers, body, parsed });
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

  const bA = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-a`.slice(0, 20)}, ${`${TAG} a`}, 'branch', true) RETURNING id
  `);
  branchAId = Number((bA.rows[0] as any).id);

  const bB = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-b`.slice(0, 20)}, ${`${TAG} b`}, 'branch', true) RETURNING id
  `);
  branchBId = Number((bB.rows[0] as any).id);

  // org_admin so all branch-scope checks pass (resolveRequestBranchScope
  // returns null for admins), but we deliberately stamp the JWT with
  // branchId = branchA so every emit carries sourceBranchId = branchA. That
  // lets us prove the fan-out actually routes by the originating branch.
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
      branchId: branchAId,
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
    VALUES ('Adv', 'Doc', 'gen', ${departmentId}, '0000000000', ${`${TAG}-lic`}, true)
    RETURNING id
  `);
  doctorId = Number((doc.rows[0] as any).id);

  const p = await exec(sql`
    INSERT INTO patients
      (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES
      (${`${TAG}-mrn`.slice(0, 20)}, 'Adv', 'Patient', '1990-01-01', 'M', '0000000000', 'active', ${branchAId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  const { createSubscription } = await import("../services/public-api/webhooks");

  const subOrg = await createSubscription({
    orgId: ORG_ID,
    branchId: null,
    url: `http://127.0.0.1:${port}${ORG_PATH}`,
    eventTypes: [EVENT_RECEIVED, EVENT_REFUNDED],
    createdBy: userId,
  });
  subOrgId = subOrg.id;

  const subA = await createSubscription({
    orgId: ORG_ID,
    branchId: branchAId,
    url: `http://127.0.0.1:${port}${A_PATH}`,
    eventTypes: [EVENT_RECEIVED, EVENT_REFUNDED],
    createdBy: userId,
  });
  subAId = subA.id;
  subASecret = subA.secret;

  const subB = await createSubscription({
    orgId: ORG_ID,
    branchId: branchBId,
    url: `http://127.0.0.1:${port}${B_PATH}`,
    eventTypes: [EVENT_RECEIVED, EVENT_REFUNDED],
    createdBy: userId,
  });
  subBId = subB.id;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  for (const id of [subOrgId, subAId, subBId]) {
    try {
      await exec(sql`DELETE FROM webhook_deliveries WHERE subscription_id = ${id}`);
    } catch {}
    try {
      await exec(sql`DELETE FROM webhook_subscriptions WHERE id = ${id}`);
    } catch {}
  }
});

async function freshAdmission(): Promise<number> {
  const r = await exec(sql`
    INSERT INTO ipd_admissions (patient_id, doctor_id, branch_id, status)
    VALUES (${patientId}, ${doctorId}, ${branchAId}, 'admitted')
    RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

async function freshAvailableBed(): Promise<number> {
  const w = await exec(sql`
    INSERT INTO wards (name, branch_id) VALUES (${`${TAG}-ward-${Date.now()}`}, ${branchAId}) RETURNING id
  `);
  const wardId = Number((w.rows[0] as any).id);
  const b = await exec(sql`
    INSERT INTO beds (bed_number, ward_id, status)
    VALUES (${`BB-${Date.now()}-${Math.floor(Math.random() * 1e4)}`.slice(0, 20)}, ${wardId}, 'available')
    RETURNING id
  `);
  return Number((b.rows[0] as any).id);
}

// All deliveries (any subscription) matching an event type + payload predicate.
function deliveries(eventType: string, predicate: (data: any) => boolean): Received[] {
  return received.filter(
    (m) => m.headers["x-hims-event-type"] === eventType && predicate(m.parsed?.data),
  );
}

function byPath(rows: Received[], path: string): Received[] {
  return rows.filter((m) => m.url === path);
}

function verifyWireSignature(secret: string, body: string, header: string): boolean {
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const [k, v] = p.trim().split("=");
      return [k, v];
    }),
  ) as { t?: string; v1?: string };
  if (!parts.t || !parts.v1) return false;
  const { createHmac } = require("crypto") as typeof import("crypto");
  const expected = createHmac("sha256", secret).update(`${parts.t}.${body}`).digest("hex");
  return expected === parts.v1;
}

async function deliveryRowCount(subscriptionId: number, eventId: string): Promise<number> {
  const r = await exec(sql`
    SELECT COUNT(*)::int AS c FROM webhook_deliveries
    WHERE subscription_id = ${subscriptionId} AND event_id = ${eventId}
  `);
  return Number((r.rows[0] as any).c);
}

describe("Task #805: IPD advance-deposit → signed webhook delivery", () => {
  it("POST /ipd/deposits delivers ipd.advance_deposit.received to org-wide + same-branch subscribers, not the other branch", async () => {
    received.length = 0;
    const admissionId = await freshAdmission();

    const r = await request()
      .post("/api/ipd/deposits")
      .set("Authorization", `Bearer ${token}`)
      .send({
        patientId,
        admissionId,
        depositType: "admission",
        amount: 5000,
        paymentMode: "cash",
      });
    expect(r.status).toBe(201);
    const depositId = Number(r.body.id);
    expect(depositId).toBeGreaterThan(0);

    const match = (data: any) => Number(data?.depositId) === depositId;
    // org-wide + branchA subscribers each get exactly one delivery.
    await waitForDeliveries(() => byPath(deliveries(EVENT_RECEIVED, match), ORG_PATH).length >= 1
      && byPath(deliveries(EVENT_RECEIVED, match), A_PATH).length >= 1);

    const all = deliveries(EVENT_RECEIVED, match);
    expect(byPath(all, ORG_PATH)).toHaveLength(1);
    expect(byPath(all, A_PATH)).toHaveLength(1);
    // Branch isolation: subscriber pinned to a DIFFERENT branch never sees it.
    expect(byPath(all, B_PATH)).toHaveLength(0);

    const d = byPath(all, A_PATH)[0]!;
    expect(d.parsed.type).toBe(EVENT_RECEIVED);
    expect(typeof d.parsed.id).toBe("string");
    expect(d.parsed.id).toBe(`${EVENT_RECEIVED}:${depositId}`);
    expect(d.parsed.data.depositId).toBe(depositId);
    expect(d.parsed.data.depositType).toBe("admission");
    expect(d.parsed.data.patientId).toBe(patientId);
    expect(d.parsed.data.admissionId).toBe(admissionId);
    expect(d.parsed.data.branchId).toBe(branchAId);
    expect(Number(d.parsed.data.amount)).toBe(5000);
    expect(d.parsed.data.paymentMode).toBe("cash");
    expect(typeof d.parsed.data.depositNumber).toBe("string");
    expect(Number(d.parsed.data.depositBalanceAfter)).toBe(5000);
    expect(Number(d.parsed.data.receiptId)).toBeGreaterThan(0);

    // Signed transport headers.
    const sig = d.headers["x-hims-signature"];
    expect(sig).toBeTruthy();
    expect(d.headers["x-hims-event-type"]).toBe(EVENT_RECEIVED);
    expect(d.headers["x-hims-event-id"]).toBe(d.parsed.id);
    expect(verifyWireSignature(subASecret, d.body, sig!)).toBe(true);

    // A real delivery row exists for both matched subscriptions, none for B.
    expect(await deliveryRowCount(subOrgId, d.parsed.id)).toBe(1);
    expect(await deliveryRowCount(subAId, d.parsed.id)).toBe(1);
    expect(await deliveryRowCount(subBId, d.parsed.id)).toBe(0);
  });

  it("POST /ipd/deposits/topup delivers ipd.advance_deposit.received with the running balance after top-up", async () => {
    received.length = 0;
    const admissionId = await freshAdmission();

    // Seed an initial deposit so the top-up's running balance is cumulative.
    const seed = await request()
      .post("/api/ipd/deposits")
      .set("Authorization", `Bearer ${token}`)
      .send({ patientId, admissionId, amount: 2000, paymentMode: "cash" });
    expect(seed.status).toBe(201);
    const seedDepositId = Number(seed.body.id);
    await waitForDeliveries(() =>
      deliveries(EVENT_RECEIVED, (d) => Number(d?.depositId) === seedDepositId).length >= 1,
    );

    const r = await request()
      .post("/api/ipd/deposits/topup")
      .set("Authorization", `Bearer ${token}`)
      .send({ patientId, admissionId, amount: 3000, paymentMode: "upi" });
    expect(r.status).toBe(201);
    const depositId = Number(r.body.deposit.id);
    expect(Number(r.body.newBalance)).toBe(5000);

    const match = (data: any) => Number(data?.depositId) === depositId;
    await waitForDeliveries(() => byPath(deliveries(EVENT_RECEIVED, match), A_PATH).length >= 1);

    const all = deliveries(EVENT_RECEIVED, match);
    expect(byPath(all, ORG_PATH)).toHaveLength(1);
    expect(byPath(all, A_PATH)).toHaveLength(1);
    expect(byPath(all, B_PATH)).toHaveLength(0);

    const d = byPath(all, A_PATH)[0]!;
    expect(d.parsed.id).toBe(`${EVENT_RECEIVED}:${depositId}`);
    expect(d.parsed.data.depositType).toBe("topup");
    expect(d.parsed.data.admissionId).toBe(admissionId);
    expect(d.parsed.data.branchId).toBe(branchAId);
    expect(d.parsed.data.paymentMode).toBe("upi");
    expect(Number(d.parsed.data.amount)).toBe(3000);
    // 2000 seed + 3000 top-up = 5000 cumulative ledger balance.
    expect(Number(d.parsed.data.depositBalanceAfter)).toBe(5000);
  });

  it("POST /ipd/bed-blocking/:id/pay delivers ipd.advance_deposit.received for the pre-admission deposit", async () => {
    received.length = 0;
    const bedId = await freshAvailableBed();

    const create = await request()
      .post("/api/ipd/bed-blocking")
      .set("Authorization", `Bearer ${token}`)
      .send({
        patientId,
        bedId,
        admissionType: "general",
        costEstimate: 10000,
      });
    expect(create.status).toBe(201);
    const requestId = Number(create.body.id);
    const advanceRequired = Number(create.body.advanceRequired);
    expect(advanceRequired).toBeGreaterThan(0);

    const r = await request()
      .post(`/api/ipd/bed-blocking/${requestId}/pay`)
      .set("Authorization", `Bearer ${token}`)
      .send({ amount: advanceRequired, paymentMode: "card", paymentReference: "TXN-BB-1" });
    expect(r.status).toBe(200);
    const depositId = Number(r.body.deposit.id);
    expect(depositId).toBeGreaterThan(0);

    const match = (data: any) => Number(data?.depositId) === depositId;
    await waitForDeliveries(() => byPath(deliveries(EVENT_RECEIVED, match), A_PATH).length >= 1);

    const all = deliveries(EVENT_RECEIVED, match);
    expect(byPath(all, ORG_PATH)).toHaveLength(1);
    expect(byPath(all, A_PATH)).toHaveLength(1);
    expect(byPath(all, B_PATH)).toHaveLength(0);

    const d = byPath(all, A_PATH)[0]!;
    expect(d.parsed.id).toBe(`${EVENT_RECEIVED}:${depositId}`);
    expect(d.parsed.data.depositType).toBe("pre_admission");
    expect(d.parsed.data.bedBlockingId).toBe(requestId);
    // Pre-admission deposits have no admission yet → admissionId null and no
    // ledger balance.
    expect(d.parsed.data.admissionId).toBeNull();
    expect(d.parsed.data.depositBalanceAfter).toBeNull();
    expect(d.parsed.data.branchId).toBe(branchAId);
    expect(Number(d.parsed.data.amount)).toBe(advanceRequired);
    expect(d.parsed.data.paymentMode).toBe("card");
  });

  it("PATCH /ipd/refunds/:id (process) delivers ipd.advance_deposit.refunded, and a retry does not double-deliver", async () => {
    received.length = 0;
    const admissionId = await freshAdmission();

    // Build a refundable balance: deposit 5000, no running-bill charges.
    const dep = await request()
      .post("/api/ipd/deposits")
      .set("Authorization", `Bearer ${token}`)
      .send({ patientId, admissionId, amount: 5000, paymentMode: "cash" });
    expect(dep.status).toBe(201);
    await waitForDeliveries(() =>
      deliveries(EVENT_RECEIVED, (d) => Number(d?.depositId) === Number(dep.body.id)).length >= 1,
    );

    const reqRefund = await request()
      .post("/api/ipd/refunds")
      .set("Authorization", `Bearer ${token}`)
      .send({ admissionId, patientId, refundAmount: 2000, refundMode: "cash", reason: "Excess deposit" });
    expect(reqRefund.status).toBe(201);
    const refundId = Number(reqRefund.body.id);

    const approve = await request()
      .patch(`/api/ipd/refunds/${refundId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "approve" });
    expect(approve.status).toBe(200);

    const process1 = await request()
      .patch(`/api/ipd/refunds/${refundId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "process", refundMode: "cash", refundReference: "RF-1" });
    expect(process1.status).toBe(200);

    const eventId = `${EVENT_REFUNDED}:${refundId}`;
    const match = (data: any) => Number(data?.refundId) === refundId;
    await waitForDeliveries(() => byPath(deliveries(EVENT_REFUNDED, match), A_PATH).length >= 1);

    const all = deliveries(EVENT_REFUNDED, match);
    expect(byPath(all, ORG_PATH)).toHaveLength(1);
    expect(byPath(all, A_PATH)).toHaveLength(1);
    expect(byPath(all, B_PATH)).toHaveLength(0);

    const d = byPath(all, A_PATH)[0]!;
    expect(d.parsed.type).toBe(EVENT_REFUNDED);
    expect(d.parsed.id).toBe(eventId);
    expect(d.parsed.data.refundId).toBe(refundId);
    expect(d.parsed.data.admissionId).toBe(admissionId);
    expect(d.parsed.data.patientId).toBe(patientId);
    expect(d.parsed.data.branchId).toBe(branchAId);
    expect(Number(d.parsed.data.amount)).toBe(2000);
    expect(d.parsed.data.refundMode).toBe("cash");
    expect(d.parsed.data.reason).toBe("Excess deposit");
    // 5000 deposit − 2000 refund = 3000 remaining ledger balance.
    expect(Number(d.parsed.data.depositBalanceAfter)).toBe(3000);

    const sig = d.headers["x-hims-signature"];
    expect(sig).toBeTruthy();
    expect(d.headers["x-hims-event-id"]).toBe(eventId);
    expect(verifyWireSignature(subASecret, d.body, sig!)).toBe(true);

    // One real delivery row per matched subscription, none for branch B.
    expect(await deliveryRowCount(subOrgId, eventId)).toBe(1);
    expect(await deliveryRowCount(subAId, eventId)).toBe(1);
    expect(await deliveryRowCount(subBId, eventId)).toBe(0);

    // Retry the process action: reset the row back to `approved` so the route
    // accepts it, then process again. The re-emit reuses the same eventId, so
    // the (subscription_id, event_id) UNIQUE constraint must keep the delivery
    // count at exactly one per subscription.
    await exec(sql`UPDATE ipd_refunds SET status = 'approved' WHERE id = ${refundId}`);
    const process2 = await request()
      .patch(`/api/ipd/refunds/${refundId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "process", refundMode: "cash", refundReference: "RF-1" });
    expect(process2.status).toBe(200);

    // Give any second flush a moment to (not) create a duplicate.
    await new Promise((r) => setTimeout(r, 300));
    expect(await deliveryRowCount(subOrgId, eventId)).toBe(1);
    expect(await deliveryRowCount(subAId, eventId)).toBe(1);
  });
});
