import "./setup";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import { listWebhookAlertDeliveries } from "../services/webhook-purger-alert";

/**
 * Task #1353 — Task #1340 added a "Failures only" toggle to the per-URL
 * delivery history dialog and a new `success=false` query-param branch
 * in the backend audit log route. This test pins both halves of that
 * contract:
 *   1. The service-layer call (`listWebhookAlertDeliveries` — the
 *      function the task description refers to as
 *      `listWebhookDeliveriesForUrl`) honors `{ success: false }` and
 *      returns only failure rows for the given URL.
 *   2. The HTTP route (`GET /admin/webhook-purger-alert-deliveries`)
 *      passes `success=false` through to the SQL filter so the dialog
 *      can rely on server-side scoping rather than client-side row
 *      pruning.
 */

const TAG = `__pad1353__${process.pid}`;
const opsEmail = `${TAG.toLowerCase()}-ops@example.com`;
const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

let app: any;
let request: any;
let supertest: any;

let orgId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";

const URL_A = `https://example.com/__pad1353__/a-${process.pid}`;
const URL_B = `https://example.com/__pad1353__/b-${process.pid}`;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function clearDeliveries() {
  await pool.query(
    `DELETE FROM webhook_purger_alert_delivery WHERE url IN ($1, $2)`,
    [URL_A, URL_B],
  );
}

async function seedDelivery(opts: {
  url: string;
  kind: "stall" | "consecutive_failures" | "recovery" | "test";
  success: boolean;
  statusCode: number | null;
  error: string | null;
  minAgo: number;
}) {
  await pool.query(
    `INSERT INTO webhook_purger_alert_delivery
       (url, purger, kind, success, status_code, error, sent_at)
     VALUES
       ($1, 'delivery_body', $2, $3, $4, $5,
        NOW() - ($6 || ' minutes')::interval)`,
    [
      opts.url,
      opts.kind,
      opts.success,
      opts.statusCode,
      opts.error,
      opts.minAgo,
    ],
  );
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

  // Force the delivery audit table to exist before the first INSERT —
  // the service module creates it lazily on first read/write.
  await listWebhookAlertDeliveries({ limit: 1, offset: 0 });

  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`.slice(0, 12)}, true) RETURNING id
  `);
  orgId = Number((oa.rows[0] as any).id);

  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-adm`}, 'x', 'Failures Admin', ${opsEmail}, 'org_admin', NULL, true)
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
});

describe("Task #1353 — Failures-only filter on per-URL delivery history", () => {
  it("listWebhookAlertDeliveries({ url, success: false }) returns only failure rows for that URL", async () => {
    // Seed a mix of successes and failures for URL_A plus a failure on
    // URL_B that must NOT bleed into the URL_A result even when the
    // failures-only filter is on.
    await seedDelivery({ url: URL_A, kind: "stall", success: false, statusCode: 500, error: "HTTP 500: a-fail-old", minAgo: 240 });
    await seedDelivery({ url: URL_A, kind: "recovery", success: true, statusCode: 200, error: null, minAgo: 180 });
    await seedDelivery({ url: URL_A, kind: "consecutive_failures", success: false, statusCode: 502, error: "HTTP 502: a-fail-mid", minAgo: 120 });
    await seedDelivery({ url: URL_A, kind: "test", success: true, statusCode: 200, error: null, minAgo: 60 });
    await seedDelivery({ url: URL_A, kind: "stall", success: false, statusCode: 504, error: "HTTP 504: a-fail-new", minAgo: 10 });
    await seedDelivery({ url: URL_B, kind: "stall", success: false, statusCode: 503, error: "HTTP 503: b-noise", minAgo: 5 });

    const page = await listWebhookAlertDeliveries({
      url: URL_A,
      success: false,
      limit: 20,
      offset: 0,
    });

    expect(page.rows).toHaveLength(3);
    for (const row of page.rows) {
      expect(row.url).toBe(URL_A);
      expect(row.success).toBe(false);
    }

    // Newest-first ordering preserved under the failure filter.
    const errs = page.rows.map((r) => r.error ?? "");
    expect(errs[0]).toMatch(/a-fail-new/);
    expect(errs[1]).toMatch(/a-fail-mid/);
    expect(errs[2]).toMatch(/a-fail-old/);

    // Sanity: the unfiltered call would have returned all five URL_A
    // rows, so the failures-only branch is genuinely narrowing the SQL.
    const unfiltered = await listWebhookAlertDeliveries({
      url: URL_A,
      limit: 20,
      offset: 0,
    });
    expect(unfiltered.rows).toHaveLength(5);
  });

  it("GET /admin/webhook-purger-alert-deliveries?url=...&success=false scopes the response to failure rows", async () => {
    await seedDelivery({ url: URL_A, kind: "stall", success: false, statusCode: 500, error: "HTTP 500: route-fail-1", minAgo: 90 });
    await seedDelivery({ url: URL_A, kind: "recovery", success: true, statusCode: 200, error: null, minAgo: 45 });
    await seedDelivery({ url: URL_A, kind: "stall", success: false, statusCode: 502, error: "HTTP 502: route-fail-2", minAgo: 5 });

    const r = await request()
      .get(
        `/api/admin/webhook-purger-alert-deliveries?url=${encodeURIComponent(URL_A)}&success=false&limit=20`,
      )
      .set("Authorization", `Bearer ${adminToken}`);

    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.rows)).toBe(true);
    expect(r.body.rows).toHaveLength(2);
    for (const row of r.body.rows) {
      expect(row.url).toBe(URL_A);
      expect(row.success).toBe(false);
    }
    // Newest failure first.
    expect(r.body.rows[0].error).toMatch(/route-fail-2/);
    expect(r.body.rows[1].error).toMatch(/route-fail-1/);

    // Without the toggle the same URL still surfaces the success row,
    // confirming the filter is what's dropping it (not unrelated test
    // isolation).
    const rOff = await request()
      .get(
        `/api/admin/webhook-purger-alert-deliveries?url=${encodeURIComponent(URL_A)}&limit=20`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(rOff.status).toBe(200);
    expect(rOff.body.rows).toHaveLength(3);
    expect(rOff.body.rows.some((row: any) => row.success === true)).toBe(true);
  });
});
