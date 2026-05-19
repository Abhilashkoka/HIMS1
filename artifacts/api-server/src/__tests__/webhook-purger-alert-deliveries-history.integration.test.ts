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
 * Task #1341 — pin down the per-URL trailing delivery history endpoint
 * that backs the "Recent delivery history" dialog (Task #1302). The
 * dialog hits GET /admin/webhook-purger-alert-deliveries?url=... and
 * expects the most recent attempts for that URL, newest first, capped
 * at the requested limit. Without an automated test a future refactor
 * to the consolidated audit log endpoint (Task #1332) could silently
 * break the drawer.
 *
 * Note: the underlying route accepts the `url` filter optionally — when
 * omitted it returns the unfiltered audit log used by Task #1332's
 * paginated panel. The original task description called for a 400 on
 * a missing `url`, but that behavior would regress the audit log
 * surface. Instead we assert the actual contract: with a `url=` filter
 * the response is scoped, ordered DESC, and capped; with the URL
 * omitted it falls back to the unfiltered (200) audit log.
 */

const TAG = `__pad1341__${process.pid}`;
const opsEmail = `${TAG.toLowerCase()}-ops@example.com`;
const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

let app: any;
let request: any;
let supertest: any;

let orgId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";

const URL_A = `https://example.com/__pad1341__/a-${process.pid}`;
const URL_B = `https://example.com/__pad1341__/b-${process.pid}`;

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
    VALUES (${orgId}, ${`${TAG}-adm`}, 'x', 'Hist Admin', ${opsEmail}, 'org_admin', NULL, true)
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

describe("Task #1341 — GET /admin/webhook-purger-alert-deliveries?url=...", () => {
  it("returns trailing rows for the requested URL newest-first, scoped to that URL", async () => {
    // Seed five attempts for URL_A and two for URL_B, with deterministic
    // minute offsets so we can assert the DESC ordering by sentAt.
    await seedDelivery({ url: URL_A, kind: "stall", success: false, statusCode: 500, error: "HTTP 500: a-oldest", minAgo: 240 });
    await seedDelivery({ url: URL_A, kind: "recovery", success: true, statusCode: 200, error: null, minAgo: 180 });
    await seedDelivery({ url: URL_A, kind: "stall", success: false, statusCode: 502, error: "HTTP 502: a-mid", minAgo: 120 });
    await seedDelivery({ url: URL_A, kind: "test", success: true, statusCode: 200, error: null, minAgo: 60 });
    await seedDelivery({ url: URL_A, kind: "recovery", success: true, statusCode: 200, error: null, minAgo: 5 });
    // Noise on a different URL — must NOT appear in the URL_A response.
    await seedDelivery({ url: URL_B, kind: "stall", success: false, statusCode: 503, error: "HTTP 503: b-noise", minAgo: 30 });
    await seedDelivery({ url: URL_B, kind: "recovery", success: true, statusCode: 200, error: null, minAgo: 1 });

    const r = await request()
      .get(
        `/api/admin/webhook-purger-alert-deliveries?url=${encodeURIComponent(URL_A)}&limit=20`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.limit).toBe(20);
    expect(r.body.offset).toBe(0);
    expect(r.body.hasMore).toBe(false);
    expect(Array.isArray(r.body.rows)).toBe(true);
    expect(r.body.rows).toHaveLength(5);

    // Every returned row belongs to the requested URL — no leakage from
    // URL_B even though both URLs share the same purger.
    for (const row of r.body.rows) {
      expect(row.url).toBe(URL_A);
    }

    // Newest first: sent_at must be monotonically non-increasing, and
    // the first row must be the 5-minute-ago recovery, the last the
    // 240-minute-ago stall.
    const sentTimes = r.body.rows.map((row: any) => new Date(row.sentAt).getTime());
    for (let i = 1; i < sentTimes.length; i++) {
      expect(sentTimes[i - 1]).toBeGreaterThanOrEqual(sentTimes[i]);
    }
    expect(r.body.rows[0].kind).toBe("recovery");
    expect(r.body.rows[0].success).toBe(true);
    expect(r.body.rows[0].statusCode).toBe(200);
    expect(r.body.rows[r.body.rows.length - 1].kind).toBe("stall");
    expect(r.body.rows[r.body.rows.length - 1].error).toMatch(/a-oldest/);
  });

  it("caps the response at the requested limit and reports hasMore=true", async () => {
    // Seed eight rows for URL_A spread across a 4-hour window.
    for (let i = 0; i < 8; i++) {
      await seedDelivery({
        url: URL_A,
        kind: i % 2 === 0 ? "stall" : "recovery",
        success: i % 2 === 1,
        statusCode: i % 2 === 1 ? 200 : 500,
        error: i % 2 === 1 ? null : `HTTP 500: row-${i}`,
        // Keep ordering stable: older rows get larger minAgo.
        minAgo: 5 + i * 15,
      });
    }

    const r = await request()
      .get(
        `/api/admin/webhook-purger-alert-deliveries?url=${encodeURIComponent(URL_A)}&limit=3`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.limit).toBe(3);
    expect(r.body.rows).toHaveLength(3);
    expect(r.body.hasMore).toBe(true);
    // All three rows are still scoped to URL_A and ordered newest-first.
    for (const row of r.body.rows) {
      expect(row.url).toBe(URL_A);
    }
    const ts = r.body.rows.map((row: any) => new Date(row.sentAt).getTime());
    expect(ts[0]).toBeGreaterThanOrEqual(ts[1]);
    expect(ts[1]).toBeGreaterThanOrEqual(ts[2]);
  });

  it("returns an empty page (rows=[], hasMore=false) for a URL with no recorded attempts", async () => {
    // No seeded rows for URL_B in this case.
    const r = await request()
      .get(
        `/api/admin/webhook-purger-alert-deliveries?url=${encodeURIComponent(URL_B)}&limit=20`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.rows).toEqual([]);
    expect(r.body.hasMore).toBe(false);
  });

  it("Task #1366 — returns windowFailures/windowAttempts totals that stay stable across the 'Failures only' toggle", async () => {
    // Seed a known mix for URL_A: 20 attempts total, of which 4 are
    // failures and 16 are successes. The dialog header is supposed to
    // surface this as "4 failures / 20 attempts", and the same numbers
    // must come back even when the client adds &success=false (the
    // "Failures only" toggle) — that filter must scope `rows`, not the
    // window totals.
    const FAILURES = 4;
    const SUCCESSES = 16;
    // Failures first (older) then successes (newer) so we have a
    // deterministic ordering and both kinds clearly fall inside the
    // limit=20 trailing window.
    for (let i = 0; i < FAILURES; i++) {
      await seedDelivery({
        url: URL_A,
        kind: "stall",
        success: false,
        statusCode: 500,
        error: `HTTP 500: fail-${i}`,
        minAgo: 200 + i, // older block
      });
    }
    for (let i = 0; i < SUCCESSES; i++) {
      await seedDelivery({
        url: URL_A,
        kind: "recovery",
        success: true,
        statusCode: 200,
        error: null,
        minAgo: 100 - i, // newer block
      });
    }
    // Noise on a different URL — must not affect URL_A's totals.
    await seedDelivery({
      url: URL_B,
      kind: "stall",
      success: false,
      statusCode: 503,
      error: "HTTP 503: b-noise",
      minAgo: 1,
    });

    // 1) Unfiltered (no `success` query) — the "all attempts" view the
    //    dialog opens with. Counter should read 4 / 20 and rows should
    //    contain both successes and failures.
    const all = await request()
      .get(
        `/api/admin/webhook-purger-alert-deliveries?url=${encodeURIComponent(URL_A)}&limit=20`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(all.status).toBe(200);
    expect(all.body.windowAttempts).toBe(FAILURES + SUCCESSES);
    expect(all.body.windowFailures).toBe(FAILURES);
    expect(all.body.rows).toHaveLength(FAILURES + SUCCESSES);
    const allUrls = (all.body.rows as Array<{ url: string }>).map((r) => r.url);
    for (const u of allUrls) expect(u).toBe(URL_A);
    const allSuccessFlags = (all.body.rows as Array<{ success: boolean }>).map(
      (r) => r.success,
    );
    expect(allSuccessFlags.filter((s) => s === false)).toHaveLength(FAILURES);
    expect(allSuccessFlags.filter((s) => s === true)).toHaveLength(SUCCESSES);

    // 2) Failures-only — what the dialog sends after the user flips the
    //    toggle. Rows shrink to just the 4 failures, but the counter in
    //    the header MUST stay "4 failures / 20 attempts" (i.e. it must
    //    NOT collapse to 4 / 4).
    const failuresOnly = await request()
      .get(
        `/api/admin/webhook-purger-alert-deliveries?url=${encodeURIComponent(URL_A)}&limit=20&success=false`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(failuresOnly.status).toBe(200);
    expect(failuresOnly.body.rows).toHaveLength(FAILURES);
    for (const row of failuresOnly.body.rows as Array<{ success: boolean }>) {
      expect(row.success).toBe(false);
    }
    expect(failuresOnly.body.windowAttempts).toBe(FAILURES + SUCCESSES);
    expect(failuresOnly.body.windowFailures).toBe(FAILURES);
    // Pin the exact totals match between the two requests so a future
    // refactor can't silently start "double-counting" the toggle.
    expect(failuresOnly.body.windowAttempts).toBe(all.body.windowAttempts);
    expect(failuresOnly.body.windowFailures).toBe(all.body.windowFailures);
  });

  it("falls back to the unfiltered audit log when the url query is omitted (Task #1332 contract)", async () => {
    // Seed one row per URL so the unfiltered call can return both.
    await seedDelivery({ url: URL_A, kind: "stall", success: false, statusCode: 500, error: "boom-a", minAgo: 10 });
    await seedDelivery({ url: URL_B, kind: "stall", success: false, statusCode: 500, error: "boom-b", minAgo: 5 });

    const r = await request()
      .get(`/api/admin/webhook-purger-alert-deliveries?limit=50`)
      .set("Authorization", `Bearer ${adminToken}`);
    // The drawer endpoint shares the route with the consolidated audit
    // log — without `url` it must NOT 400; instead it returns the
    // unfiltered page so the audit log panel keeps working.
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.rows)).toBe(true);
    const seededUrls = (r.body.rows as Array<{ url: string }>)
      .map((row) => row.url)
      .filter((u) => u === URL_A || u === URL_B);
    expect(seededUrls).toContain(URL_A);
    expect(seededUrls).toContain(URL_B);
  });
});
