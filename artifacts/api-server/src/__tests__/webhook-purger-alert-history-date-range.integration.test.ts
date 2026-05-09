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

/**
 * Task #1339 — Cover the new purger-alert date range filter end-to-end.
 *
 * Task #1298 added `?from=&to=` query params to:
 *   - GET /public-api/webhooks/purger-alert-history       (JSON)
 *   - GET /public-api/webhooks/purger-alert-history.csv   (CSV)
 *
 * The frontend test pins down the URL wiring, but nothing actually
 * hits the routes with a real DB and asserts:
 *
 *   1. Only rows whose `occurred_at` falls inside [from, to] are
 *      returned (rows just outside the window must be excluded), and
 *      the same window is honoured by both the JSON and CSV variants
 *      so the spreadsheet stays byte-aligned with the panel.
 *   2. A malformed `from` (or `to`) returns 400 with
 *      `{ error: "invalid_date_range" }` rather than silently widening
 *      the window back to the rolling ~30-day default — which would
 *      make a typo in the date picker look like "the filter worked".
 *
 * Mirrors the seed/auth scaffolding in
 * `webhook-purger-alert-history-csv.integration.test.ts` so the two
 * suites share an identical contract surface.
 */

const TAG = `__pahdr__${process.pid}`;
const opsEmail = `${TAG.toLowerCase()}-ops@example.com`;
const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

let app: any;
let request: any;
let supertest: any;

let orgId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function ensureHistoryTable() {
  // The service module creates the table lazily on first read/write —
  // force it to exist before our seed/clear hooks touch it directly.
  const { listPurgerAlertHistory } = await import(
    "../services/public-api/purger-failure-alerts"
  );
  await listPurgerAlertHistory({ limit: 1 });
}

async function clearHistory() {
  // Targeted cleanup tied to this test's TAG so we don't disturb rows
  // seeded by neighbouring suites that share the same dev DB.
  await pool.query(
    `DELETE FROM purger_failure_alert_history WHERE latest_error LIKE $1`,
    [`${TAG}-%`],
  );
}

async function seedHistoryRowAt(input: {
  marker: string;
  occurredAt: Date;
  purger?: "delivery_body" | "shared_view_events" | "filter_rescue";
}) {
  const purger = input.purger ?? "delivery_body";
  await pool.query(
    `INSERT INTO purger_failure_alert_history
       (purger_key, event_type, severity, streak_count, streak_started_at,
        failure_hours_elapsed, latest_error,
        email_attempted, email_sent, email_recipient_count,
        slack_attempted, slack_sent,
        webhook_attempted, webhook_sent, escalated, occurred_at)
     VALUES
       ($1, 'alerted', 'warning', 3,
        $2, 6, $3,
        true, true, 1,
        false, false,
        false, false, false, $4)`,
    [
      purger,
      new Date(input.occurredAt.getTime() - 60 * 60 * 1000).toISOString(),
      `${TAG}-${input.marker}`,
      input.occurredAt.toISOString(),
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

  await ensureHistoryTable();

  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`.slice(0, 12)}, true) RETURNING id
  `);
  orgId = Number((oa.rows[0] as any).id);

  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-adm`}, 'x', 'DateRange Admin', ${opsEmail}, 'org_admin', NULL, true)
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
  await clearHistory();
  try {
    await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${adminUserId}`);
    await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserId}`);
    await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgId}`);
  } catch {}
});

beforeEach(async () => {
  await clearHistory();
});

describe("Task #1339 — purger-alert-history ?from=&to= window filter", () => {
  // Pick a tight, deterministic window centred on a fixed historical
  // point (well outside the rolling ~30-day default) so we prove the
  // explicit `fromIso` actually overrides the default `sinceDays`
  // envelope rather than just intersecting with it.
  const WINDOW_FROM = new Date("2025-04-12T14:00:00.000Z");
  const WINDOW_TO = new Date("2025-04-12T18:00:00.000Z");

  // Three rows seeded around the window:
  //   - "before" : 1h before `from` → must NOT appear
  //   - "inside" : 2h after `from`  → must appear
  //   - "after"  : 1h after `to`    → must NOT appear
  // We assert against the markers we control rather than row counts so
  // unrelated rows the dev DB picks up don't poison the suite.
  async function seedAroundWindow() {
    await seedHistoryRowAt({
      marker: "before",
      occurredAt: new Date(WINDOW_FROM.getTime() - 60 * 60 * 1000),
    });
    await seedHistoryRowAt({
      marker: "inside",
      occurredAt: new Date(WINDOW_FROM.getTime() + 2 * 60 * 60 * 1000),
    });
    await seedHistoryRowAt({
      marker: "after",
      occurredAt: new Date(WINDOW_TO.getTime() + 60 * 60 * 1000),
    });
  }

  it("JSON route returns only rows whose occurred_at falls inside [from, to]", async () => {
    await seedAroundWindow();

    const r = await request()
      .get(
        `/api/public-api/webhooks/purger-alert-history?from=${encodeURIComponent(
          WINDOW_FROM.toISOString(),
        )}&to=${encodeURIComponent(WINDOW_TO.toISOString())}`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);

    const events: Array<{ latestError: string | null }> = r.body.events ?? [];
    const ourErrors = events
      .map((e) => e.latestError ?? "")
      .filter((e) => e.startsWith(`${TAG}-`));

    // Exactly the inside marker — the before/after rows must have been
    // filtered out by the SQL `occurred_at >= from AND <= to` clauses.
    expect(ourErrors).toEqual([`${TAG}-inside`]);
  });

  it("CSV route honours the same window so the spreadsheet matches the panel", async () => {
    await seedAroundWindow();

    const r = await request()
      .get(
        `/api/public-api/webhooks/purger-alert-history.csv?from=${encodeURIComponent(
          WINDOW_FROM.toISOString(),
        )}&to=${encodeURIComponent(WINDOW_TO.toISOString())}`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);

    // Inside marker must be present; before/after markers must not.
    expect(r.text).toContain(`${TAG}-inside`);
    expect(r.text).not.toContain(`${TAG}-before`);
    expect(r.text).not.toContain(`${TAG}-after`);
  });

  it("JSON route 400s on a malformed ?from instead of silently widening the window", async () => {
    // Seed a row outside the default rolling window so the failure
    // mode we're guarding against ("malformed input is ignored, full
    // ~30-day envelope is returned") would visibly leak it through.
    await seedHistoryRowAt({
      marker: "fallback-leak",
      occurredAt: new Date(WINDOW_FROM.getTime() + 2 * 60 * 60 * 1000),
    });

    const r = await request()
      .get(
        `/api/public-api/webhooks/purger-alert-history?from=not-a-date&to=${encodeURIComponent(
          WINDOW_TO.toISOString(),
        )}`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: "invalid_date_range" });
    // Belt-and-braces: no row data leaked into the error payload.
    expect(JSON.stringify(r.body)).not.toContain(`${TAG}-fallback-leak`);
  });

  it("JSON route 400s on a malformed ?to with the same error code", async () => {
    const r = await request()
      .get(
        `/api/public-api/webhooks/purger-alert-history?from=${encodeURIComponent(
          WINDOW_FROM.toISOString(),
        )}&to=garbage`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: "invalid_date_range" });
  });

  it("CSV route 400s on a malformed ?from with the same error code", async () => {
    // Same regression target as the JSON variant — a typo in the date
    // picker must not silently dump the rolling-window CSV.
    await seedHistoryRowAt({
      marker: "csv-fallback-leak",
      occurredAt: new Date(WINDOW_FROM.getTime() + 2 * 60 * 60 * 1000),
    });

    const r = await request()
      .get(
        `/api/public-api/webhooks/purger-alert-history.csv?from=not-a-date&to=${encodeURIComponent(
          WINDOW_TO.toISOString(),
        )}`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: "invalid_date_range" });
    expect(r.text ?? "").not.toContain(`${TAG}-csv-fallback-leak`);
  });
});
