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

// Email transport is mocked so we never try to talk to a real SMTP server
// during the alert→recovery transitions we drive below. The mock returns
// `true` from `sendMail` so each delivered alert/recovery notification
// counts as "delivered" and gets appended to webhook_purger_alert_history
// (which is the contract this test is pinning down).
vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: vi.fn(async () => true),
  getMailTransport: () => null,
}));

import * as emailService from "../services/email";
const sentMail = emailService.sendMail as unknown as ReturnType<typeof vi.fn>;

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import {
  listPurgerAlertState,
  listPurgerAlertHistory,
  tickPurgerAlerts,
  updatePurgerAlertSettings,
  pruneOldAlertHistory,
  getAlertHistoryPruneStatus,
} from "../services/webhook-purger-alert";

/**
 * Task #1312 — Pin down the alert-history contract.
 *
 * Task #511 added `webhook_purger_alert_history`, a small append-only log
 * that records every delivered alert / recovery notification fired by
 * `tickPurgerAlerts`. The Purger Alerts admin UI consumes that log via
 * GET /admin/webhook-purger-alert-history. Without an automated test, a
 * future refactor to the alert pipeline could silently stop appending
 * rows and the UI would just look empty.
 *
 * This file covers two contract surfaces:
 *
 *   1. The service-layer write path: an alert→recovery transition for the
 *      delivery-body purger lands exactly two rows in
 *      `webhook_purger_alert_history`, with the right `purger_type`,
 *      `kind`, `message`, and `recipients_count`.
 *   2. The HTTP read path: GET /admin/webhook-purger-alert-history
 *      returns those rows newest-first and exposes `hasMore` correctly
 *      when the caller pages through them with limit/offset.
 */

const TAG = `__pahist__${process.pid}`;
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

async function clearAlertHistory() {
  await pool.query(`DELETE FROM webhook_purger_alert_history`);
}

async function clearPurgeRuns() {
  // The alert evaluator reads recent ticks from these tables — wiping them
  // between tests guarantees deterministic stall/recovery transitions and
  // keeps the filter-rescue purger's synthesized history empty so it
  // stays "healthy" (no ticks recorded yet).
  await pool.query(`DELETE FROM webhook_purge_runs`);
  await pool.query(`DELETE FROM webhook_shared_view_events_purge_history`);
  await pool.query(`DELETE FROM webhook_filter_rescue_purge_state WHERE id = 1`);
}

async function resetAlertState() {
  // listPurgerAlertState() lazily creates the table if our test runs
  // before the digest module has had a chance to bootstrap it.
  await listPurgerAlertState();
  await db.execute(sql`
    UPDATE webhook_purger_alert_state
       SET state = 'healthy',
           state_since = NOW(),
           last_kind = NULL,
           last_message = NULL,
           last_alert_sent_at = NULL,
           last_recovery_sent_at = NULL,
           updated_at = NOW()
  `);
}

async function seedDeliveryRun(minAgo: number, success: boolean) {
  await pool.query(
    `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - ($1 || ' minutes')::interval, $2, 5, $3, $4)`,
    [minAgo, success ? 1 : 0, success, success ? null : `${TAG}-boom`],
  );
}

async function seedSharedRun(minAgo: number, success: boolean) {
  await pool.query(
    `INSERT INTO webhook_shared_view_events_purge_history
       (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - ($1 || ' minutes')::interval, $2, 5, $3, $4)`,
    [minAgo, success ? 1 : 0, success, success ? null : `${TAG}-boom`],
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  // Surface route handler errors as JSON so failing assertions point at
  // the real cause instead of an opaque 500 HTML page.
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Wait for the purge-history tables to exist (bootstrap is async).
  for (let i = 0; i < 30; i++) {
    const r = await db.execute(sql`
      SELECT
        (SELECT 1 FROM information_schema.tables WHERE table_name='webhook_purge_runs') AS d,
        (SELECT 1 FROM information_schema.tables WHERE table_name='webhook_shared_view_events_purge_history') AS s
    `);
    const row = r.rows[0] as { d: number | null; s: number | null };
    if (row?.d && row?.s) break;
    await new Promise((res) => setTimeout(res, 100));
  }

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

  // Baseline alert thresholds: a 60-min stall window and three consecutive
  // failures, with one ops recipient so the alert/recovery mailers always
  // have at least one recipient to deliver to (recipients_count > 0).
  await updatePurgerAlertSettings({
    alertEnabled: true,
    stallMinutes: 60,
    consecutiveFailures: 3,
    extraRecipients: [opsEmail],
  });

  // Force the history table to exist before any beforeEach runs — the
  // service module creates it lazily on first read/write, but our
  // beforeEach hook does a raw `DELETE` against it.
  await listPurgerAlertHistory({ limit: 1, offset: 0 });
});

afterAll(async () => {
  await clearAlertHistory();
  await clearPurgeRuns();
  try {
    await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${adminUserId}`);
    await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserId}`);
    await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgId}`);
  } catch {}
});

beforeEach(async () => {
  sentMail.mockClear();
  await clearPurgeRuns();
  await clearAlertHistory();
  await resetAlertState();
});

describe("Task #1312 — webhook_purger_alert_history is appended on alert + recovery", () => {
  it("records both the alert and the recovery row for a delivery-body stall→recovery cycle", async () => {
    // 1) Stall the delivery-body purger: the most recent successful tick
    //    is 120 min ago, well past the 60-min stall threshold. Keep the
    //    shared-view purger healthy with a fresh successful tick so we
    //    isolate the alert to a single purger type.
    await seedDeliveryRun(120, true);
    await seedSharedRun(5, true);

    const r1 = await tickPurgerAlerts();
    expect(r1.status).toBe("alerts_sent");
    expect(
      r1.evaluations.find((e) => e.purgerType === "delivery_body")?.status,
    ).toBe("alerting");

    // 2) Recover the purger: a brand-new successful tick lands. The next
    //    evaluator pass should fire a recovery email.
    await seedDeliveryRun(0, true);

    const r2 = await tickPurgerAlerts();
    expect(r2.status).toBe("recoveries_sent");

    // The history table must now hold exactly the two delivered
    // notifications for this purger — one alert, one recovery.
    const rows = await pool.query(
      `SELECT purger_type, kind, message, recipients_count, sent_at
         FROM webhook_purger_alert_history
        WHERE purger_type = 'delivery_body'
        ORDER BY sent_at ASC, id ASC`,
    );
    expect(rows.rows).toHaveLength(2);

    const [alertRow, recoveryRow] = rows.rows as Array<{
      purger_type: string;
      kind: string;
      message: string | null;
      recipients_count: number | string;
    }>;

    expect(alertRow.purger_type).toBe("delivery_body");
    expect(alertRow.kind).toBe("stall");
    expect(typeof alertRow.message).toBe("string");
    expect((alertRow.message ?? "").length).toBeGreaterThan(0);
    expect(Number(alertRow.recipients_count)).toBeGreaterThanOrEqual(1);

    expect(recoveryRow.purger_type).toBe("delivery_body");
    expect(recoveryRow.kind).toBe("recovery");
    // Recovery messages use a different copy than alert messages — make
    // sure we didn't accidentally re-log the stall message.
    expect(recoveryRow.message).not.toBe(alertRow.message);
    expect(Number(recoveryRow.recipients_count)).toBeGreaterThanOrEqual(1);
  });
});

describe("Task #1312 — GET /admin/webhook-purger-alert-history", () => {
  // Insert deterministic synthetic rows directly so we control sent_at
  // ordering and the total count for hasMore / paging assertions, without
  // depending on the alert evaluator's internal timing.
  async function seedHistoryRows(rows: Array<{
    purger: "delivery_body" | "shared_view_events" | "filter_rescue";
    kind: "stall" | "consecutive_failures" | "recovery";
    message: string;
    recipientsCount: number;
    sentMinAgo: number;
  }>) {
    for (const r of rows) {
      await pool.query(
        `INSERT INTO webhook_purger_alert_history
           (purger_type, kind, message, recipients_count, sent_at)
         VALUES ($1, $2, $3, $4, NOW() - ($5 || ' minutes')::interval)`,
        [r.purger, r.kind, r.message, r.recipientsCount, r.sentMinAgo],
      );
    }
  }

  it("returns delivered alert/recovery rows newest-first with hasMore paging", async () => {
    await seedHistoryRows([
      { purger: "delivery_body", kind: "stall", message: "oldest stall", recipientsCount: 1, sentMinAgo: 240 },
      { purger: "delivery_body", kind: "recovery", message: "first recovery", recipientsCount: 1, sentMinAgo: 180 },
      { purger: "shared_view_events", kind: "consecutive_failures", message: "shared failures", recipientsCount: 2, sentMinAgo: 120 },
      { purger: "delivery_body", kind: "stall", message: "second stall", recipientsCount: 3, sentMinAgo: 60 },
      { purger: "delivery_body", kind: "recovery", message: "newest recovery", recipientsCount: 3, sentMinAgo: 5 },
    ]);

    // First page: limit=2 → newest two rows, hasMore=true.
    const p1 = await request()
      .get("/api/admin/webhook-purger-alert-history?limit=2&offset=0")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(p1.status).toBe(200);
    expect(p1.body.limit).toBe(2);
    expect(p1.body.offset).toBe(0);
    expect(p1.body.hasMore).toBe(true);
    expect(p1.body.rows).toHaveLength(2);
    expect(p1.body.rows[0].message).toBe("newest recovery");
    expect(p1.body.rows[0].purgerType).toBe("delivery_body");
    expect(p1.body.rows[0].kind).toBe("recovery");
    expect(p1.body.rows[0].recipientsCount).toBe(3);
    expect(p1.body.rows[1].message).toBe("second stall");
    expect(p1.body.rows[1].kind).toBe("stall");
    // Newest-first: sentAt must be monotonically non-increasing.
    const ts0 = new Date(p1.body.rows[0].sentAt).getTime();
    const ts1 = new Date(p1.body.rows[1].sentAt).getTime();
    expect(ts0).toBeGreaterThanOrEqual(ts1);

    // Middle page: limit=2 offset=2 → still hasMore=true, with the
    // shared-view row and the first recovery (in that order).
    const p2 = await request()
      .get("/api/admin/webhook-purger-alert-history?limit=2&offset=2")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(p2.status).toBe(200);
    expect(p2.body.hasMore).toBe(true);
    expect(p2.body.rows).toHaveLength(2);
    expect(p2.body.rows[0].message).toBe("shared failures");
    expect(p2.body.rows[0].purgerType).toBe("shared_view_events");
    expect(p2.body.rows[0].kind).toBe("consecutive_failures");
    expect(p2.body.rows[0].recipientsCount).toBe(2);
    expect(p2.body.rows[1].message).toBe("first recovery");

    // Last page: limit=2 offset=4 → exactly 1 row left, hasMore=false.
    const p3 = await request()
      .get("/api/admin/webhook-purger-alert-history?limit=2&offset=4")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(p3.status).toBe(200);
    expect(p3.body.hasMore).toBe(false);
    expect(p3.body.rows).toHaveLength(1);
    expect(p3.body.rows[0].message).toBe("oldest stall");

    // Sanity-check the service-level reader matches the route output for
    // a full pull (default limit comfortably above 5 rows).
    const all = await listPurgerAlertHistory({ limit: 50, offset: 0 });
    expect(all.hasMore).toBe(false);
    expect(all.rows.map((r) => r.message)).toEqual([
      "newest recovery",
      "second stall",
      "shared failures",
      "first recovery",
      "oldest stall",
    ]);
  });
});

describe("Task #1318 — alert-history prune status surfaced to admins", () => {
  it("persists the last prune outcome and exposes it via the history route", async () => {
    // A row well beyond the default 365-day retention window so the
    // expired-rows rule has something deterministic to remove.
    await pool.query(
      `INSERT INTO webhook_purger_alert_history
         (purger_type, kind, message, recipients_count, sent_at)
       VALUES ($1, $2, $3, $4, NOW() - ($5 || ' days')::interval)`,
      ["delivery_body", "stall", "ancient stall", 1, 400],
    );

    const stats = await pruneOldAlertHistory();
    expect(stats.expiredRemoved).toBeGreaterThanOrEqual(1);

    // Service-level reader reflects the persisted timestamp + counts and
    // the active retention knobs (defaults: 365 days / 5000 rows).
    const status = await getAlertHistoryPruneStatus();
    expect(status.lastPrunedAt).not.toBeNull();
    expect(status.lastExpiredRemoved).toBeGreaterThanOrEqual(1);
    expect(status.retentionDays).toBe(365);
    expect(status.maxRows).toBe(5000);

    // HTTP read path: the history route embeds the same prune status so
    // the admin panel can render "Last pruned: X rows on Y" + the tooltip.
    const r = await request()
      .get("/api/admin/webhook-purger-alert-history?limit=5")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.body.pruneStatus).toBeTruthy();
    expect(r.body.pruneStatus.lastPrunedAt).toBeTruthy();
    expect(r.body.pruneStatus.lastExpiredRemoved).toBeGreaterThanOrEqual(1);
    expect(r.body.pruneStatus.retentionDays).toBe(365);
    expect(r.body.pruneStatus.maxRows).toBe(5000);
  });

  it("reports a null timestamp when nothing has been pruned yet", async () => {
    // Reset the persisted prune metadata so this assertion is independent
    // of whatever the prune above recorded.
    await pool.query(
      `UPDATE webhook_purger_digest_settings
          SET alert_history_last_pruned_at = NULL,
              alert_history_last_expired_removed = 0,
              alert_history_last_overflow_removed = 0
        WHERE id = 1`,
    );
    const status = await getAlertHistoryPruneStatus();
    expect(status.lastPrunedAt).toBeNull();
    expect(status.lastExpiredRemoved).toBe(0);
    expect(status.lastOverflowRemoved).toBe(0);
    // The retention window is still reported so the tooltip always works.
    expect(status.retentionDays).toBeGreaterThan(0);
    expect(status.maxRows).toBeGreaterThan(0);
  });
});
