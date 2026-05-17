import "./setup";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import { listWebhookAlertDeliveries } from "../services/webhook-purger-alert";

/**
 * Task #1349 — admins can "Resend" a failed signed webhook delivery
 * from the audit log without waiting for the next scheduler tick.
 * This test pins the contract for the new
 *   POST /admin/webhook-purger-alert-deliveries/:id/resend
 * route:
 *   - Only failed rows with a persisted payload can be resent.
 *   - The original URL is re-POSTed with the original JSON body and a
 *     fresh signature (using the current signing secret).
 *   - A new audit row is appended; the original row is left untouched.
 *   - Successful and legacy (no payload) rows are rejected with a
 *     clear error.
 */

const TAG = `__pad1349__${process.pid}`;
const opsEmail = `${TAG.toLowerCase()}-ops@example.com`;
const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

let app: any;
let request: any;
let supertest: any;

let orgId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";

const URL_A = `https://example.com/__pad1349__/a-${process.pid}`;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function clearDeliveries() {
  await pool.query(
    `DELETE FROM webhook_purger_alert_delivery WHERE url = $1`,
    [URL_A],
  );
}

async function seedDelivery(opts: {
  url: string;
  kind: "stall" | "consecutive_failures" | "recovery" | "test";
  success: boolean;
  statusCode: number | null;
  error: string | null;
  minAgo: number;
  requestBody: unknown | null;
}): Promise<number> {
  const r = await pool.query(
    `INSERT INTO webhook_purger_alert_delivery
       (url, purger, kind, success, status_code, error, request_body, sent_at)
     VALUES
       ($1, 'delivery_body', $2, $3, $4, $5, $6,
        NOW() - ($7 || ' minutes')::interval)
     RETURNING id`,
    [
      opts.url,
      opts.kind,
      opts.success,
      opts.statusCode,
      opts.error,
      opts.requestBody === null ? null : JSON.stringify(opts.requestBody),
      opts.minAgo,
    ],
  );
  return Number(r.rows[0].id);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Force the delivery audit table (and the request_body column) to
  // exist before the first seed INSERT — the service module creates
  // both lazily on first read/write.
  await listWebhookAlertDeliveries({ limit: 1, offset: 0 });

  // Ensure a signing secret is configured so the resend path doesn't
  // short-circuit with `no_signing_secret`.
  await pool.query(
    `UPDATE webhook_purger_digest_settings
        SET alert_signing_secret = 'whsec_test_pad1349'
      WHERE id = 1`,
  );

  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`.slice(0, 12)}, true) RETURNING id
  `);
  orgId = Number((oa.rows[0] as any).id);

  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-adm`}, 'x', 'Resend Admin', ${opsEmail}, 'org_admin', NULL, true)
    RETURNING id
  `);
  adminUserId = Number((ua.rows[0] as any).id);

  const sa = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminSessionId = Number((sa.rows[0] as any).id);

  adminToken = jwt.sign(
    {
      userId: adminUserId,
      username: `${TAG}-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: adminSessionId,
      orgId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

afterAll(async () => {
  await clearDeliveries();
  try {
    await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${adminUserId}`);
    await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserId}`);
    await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgId}`);
  } catch {}
});

beforeEach(async () => {
  await clearDeliveries();
  vi.restoreAllMocks();
});

const ORIGINAL_PAYLOAD = {
  purger: "delivery_body" as const,
  purgerLabel: "Delivery-body purger",
  kind: "stall" as const,
  status: "alerting" as const,
  message: "No successful tick for 4h12m",
  since: "2026-05-17T10:00:00.000Z",
  dashboardUrl: "https://example.com/admin/webhooks",
};

describe("Task #1349 — POST /admin/webhook-purger-alert-deliveries/:id/resend", () => {
  it("re-POSTs the original payload to the original URL with a fresh signature and records a new audit row", async () => {
    const originalId = await seedDelivery({
      url: URL_A,
      kind: "stall",
      success: false,
      statusCode: 500,
      error: "HTTP 500: downstream down",
      minAgo: 30,
      requestBody: ORIGINAL_PAYLOAD,
    });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response("ok", { status: 200 }) as unknown as Response,
      );

    const r = await request()
      .post(`/api/admin/webhook-purger-alert-deliveries/${originalId}/resend`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.delivery.url).toBe(URL_A);
    expect(r.body.delivery.success).toBe(true);
    expect(r.body.delivery.statusCode).toBe(200);
    expect(r.body.delivery.kind).toBe("stall");
    // Fresh signature emitted by signPayload — non-null and prefixed
    // with `t=` per the signing format.
    expect(typeof r.body.delivery.signature).toBe("string");
    expect(r.body.delivery.signature).toMatch(/^t=\d+,v1=[0-9a-f]+$/);

    // Outbound fetch was called once against the original URL, with the
    // original payload bytes and the new signature header.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchSpy.mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(calledUrl).toBe(URL_A);
    expect(JSON.parse(init.body as string)).toEqual(ORIGINAL_PAYLOAD);
    const headers = init.headers as Record<string, string>;
    expect(headers["X-HIMS-Signature"]).toBe(r.body.delivery.signature);
    expect(headers["X-HIMS-Timestamp"]).toMatch(/^\d+$/);

    // Original row is untouched; a brand-new row was appended.
    const rows = await pool.query(
      `SELECT id, success FROM webhook_purger_alert_delivery
        WHERE url = $1 ORDER BY id ASC`,
      [URL_A],
    );
    expect(rows.rows).toHaveLength(2);
    expect(Number(rows.rows[0].id)).toBe(originalId);
    expect(rows.rows[0].success).toBe(false);
    expect(rows.rows[1].success).toBe(true);
  });

  it("returns 409 not_failed when the original row was already successful", async () => {
    const id = await seedDelivery({
      url: URL_A,
      kind: "recovery",
      success: true,
      statusCode: 200,
      error: null,
      minAgo: 5,
      requestBody: ORIGINAL_PAYLOAD,
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const r = await request()
      .post(`/api/admin/webhook-purger-alert-deliveries/${id}/resend`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(r.status).toBe(409);
    expect(r.body.reason).toBe("not_failed");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns 409 no_payload for legacy rows recorded without a request body", async () => {
    const id = await seedDelivery({
      url: URL_A,
      kind: "stall",
      success: false,
      statusCode: 500,
      error: "HTTP 500: legacy",
      minAgo: 60,
      requestBody: null,
    });

    const r = await request()
      .post(`/api/admin/webhook-purger-alert-deliveries/${id}/resend`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(r.status).toBe(409);
    expect(r.body.reason).toBe("no_payload");
  });

  it("returns 404 when the delivery id does not exist", async () => {
    const r = await request()
      .post(`/api/admin/webhook-purger-alert-deliveries/999999999/resend`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(404);
    expect(r.body.reason).toBe("not_found");
  });

  it("records the resend attempt even when the downstream URL still rejects it", async () => {
    const originalId = await seedDelivery({
      url: URL_A,
      kind: "consecutive_failures",
      success: false,
      statusCode: 502,
      error: "HTTP 502: bad gateway",
      minAgo: 15,
      requestBody: ORIGINAL_PAYLOAD,
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("still down", { status: 503 }) as unknown as Response,
    );

    const r = await request()
      .post(`/api/admin/webhook-purger-alert-deliveries/${originalId}/resend`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.delivery.success).toBe(false);
    expect(r.body.delivery.statusCode).toBe(503);
    expect(r.body.delivery.kind).toBe("consecutive_failures");

    const rows = await pool.query(
      `SELECT COUNT(*)::int AS c FROM webhook_purger_alert_delivery WHERE url = $1`,
      [URL_A],
    );
    expect(rows.rows[0].c).toBe(2);
  });
});
