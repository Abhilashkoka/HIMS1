import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: vi.fn(async () => true),
  getMailTransport: () => null,
}));

import * as emailService from "../services/email";
const sentMail = emailService.sendMail as unknown as ReturnType<typeof vi.fn>;

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  getPurgerAlertSettings,
  listPurgerAlertState,
  runPurgerAlertTest,
  tickPurgerAlerts,
  updatePurgerAlertSettings,
} from "../services/webhook-purger-alert";
import {
  runPurgerSchedulerTick,
  updatePurgerDigestSettings,
} from "../services/webhook-purger-digest";

const TAG = `__patest__${process.pid}`;
const opsEmail = `${TAG.toLowerCase()}-ops@example.com`;
let orgId = 0;
let userId = 0;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function clearPurgeRuns() {
  await pool.query(`DELETE FROM webhook_purge_runs WHERE error LIKE $1 OR error IS NULL`, [`${TAG}%`]);
  await pool.query(`DELETE FROM webhook_shared_view_events_purge_history WHERE error LIKE $1 OR error IS NULL`, [`${TAG}%`]);
}

async function seedDeliveryRun(minAgo: number, success: boolean, errTag = `${TAG}-boom`) {
  await pool.query(
    `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - ($1 || ' minutes')::interval, $2, 5, $3, $4)`,
    [minAgo, success ? 1 : 0, success, success ? null : errTag],
  );
}

async function seedSharedRun(minAgo: number, success: boolean, errTag = `${TAG}-boom`) {
  await pool.query(
    `INSERT INTO webhook_shared_view_events_purge_history
       (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - ($1 || ' minutes')::interval, $2, 5, $3, $4)`,
    [minAgo, success ? 1 : 0, success, success ? null : errTag],
  );
}

async function resetAlertState() {
  // listPurgerAlertState() lazily ensures the alert state table exists,
  // so we always have something to reset even before any tick has run.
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

beforeAll(async () => {
  await import("../app");

  // Wait for both purge history tables to exist (bootstrap is async).
  for (let i = 0; i < 30; i++) {
    const r = await db.execute(sql`
      SELECT
        (SELECT 1 FROM information_schema.tables WHERE table_name='webhook_purge_runs') AS d,
        (SELECT 1 FROM information_schema.tables WHERE table_name='webhook_shared_view_events_purge_history') AS s
    `);
    const row = r.rows[0] as { d: number | null; s: number | null };
    if (row?.d && row?.s) break;
    await new Promise(res => setTimeout(res, 100));
  }

  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`.slice(0, 12)}, true) RETURNING id
  `);
  orgId = Number((oa.rows[0] as any).id);
  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, is_active)
    VALUES (${orgId}, ${`${TAG}-fin`}, 'x', 'Finance', ${opsEmail}, 'finance_manager', true)
    RETURNING id
  `);
  userId = Number((ua.rows[0] as any).id);

  await updatePurgerAlertSettings({
    alertEnabled: true,
    stallMinutes: 60,
    consecutiveFailures: 3,
    extraRecipients: [],
  });
});

afterAll(async () => {
  await clearPurgeRuns();
  await exec(sql`DELETE FROM auth_users WHERE id = ${userId}`);
  await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgId}`);
});

beforeEach(async () => {
  sentMail.mockClear();
  await clearPurgeRuns();
  await resetAlertState();
});

describe("webhook purger alert settings", () => {
  it("persists and validates alert settings", async () => {
    const u = await updatePurgerAlertSettings({
      stallMinutes: 30,
      consecutiveFailures: 5,
      extraRecipients: ["Pager@Example.COM"],
    });
    expect(u.stallMinutes).toBe(30);
    expect(u.consecutiveFailures).toBe(5);
    expect(u.extraRecipients).toContain("pager@example.com");

    await expect(
      updatePurgerAlertSettings({ stallMinutes: 0 }),
    ).rejects.toThrow(/stallMinutes/);
    await expect(
      updatePurgerAlertSettings({ consecutiveFailures: 0 }),
    ).rejects.toThrow(/consecutiveFailures/);

    // Restore baseline for subsequent tests.
    await updatePurgerAlertSettings({
      stallMinutes: 60,
      consecutiveFailures: 3,
      extraRecipients: [],
    });
  });
});

describe("tickPurgerAlerts", () => {
  it("does nothing when alerts are disabled", async () => {
    await updatePurgerAlertSettings({ alertEnabled: false });
    const r = await tickPurgerAlerts();
    expect(r.status).toBe("disabled");
    expect(sentMail).not.toHaveBeenCalled();
    await updatePurgerAlertSettings({ alertEnabled: true });
  });

  it("fires an alert when delivery-body purger is stalled, and only once", async () => {
    // Last successful tick is well outside the 60-minute stall window.
    await seedDeliveryRun(120, true);
    // Some recent shared-view ticks so that purger stays healthy.
    await seedSharedRun(5, true);

    const r1 = await tickPurgerAlerts();
    expect(r1.status).toBe("alerts_sent");
    expect(r1.alertsSent).toBeGreaterThanOrEqual(1);
    expect(r1.evaluations.find(e => e.purgerType === "delivery_body")?.status).toBe("alerting");
    expect(r1.evaluations.find(e => e.purgerType === "shared_view_events")?.status).toBe("healthy");

    const subjects = sentMail.mock.calls.map(c => (c[0] as { subject: string }).subject);
    expect(subjects.every(s => s.includes("Purger alert"))).toBe(true);
    // Per-recipient send: every call has a single string `to`.
    for (const call of sentMail.mock.calls) {
      const to = (call[0] as { to: unknown }).to;
      expect(typeof to === "string" || (Array.isArray(to) && to.length === 1)).toBe(true);
    }

    sentMail.mockClear();

    // A second tick with the same conditions must NOT re-send the alert.
    const r2 = await tickPurgerAlerts();
    expect(r2.status).toBe("no_changes");
    expect(sentMail).not.toHaveBeenCalled();

    const state = await listPurgerAlertState();
    const dbState = state.find(s => s.purgerType === "delivery_body");
    expect(dbState?.state).toBe("alerting");
    expect(dbState?.lastAlertSentAt).not.toBeNull();
  });

  it("sends a recovery email when the purger ticks successfully again", async () => {
    // Start in an alerting state.
    await seedDeliveryRun(120, true);
    await seedSharedRun(5, true);
    const initial = await tickPurgerAlerts();
    expect(initial.status).toBe("alerts_sent");
    sentMail.mockClear();

    // Now record a fresh successful tick and re-evaluate.
    await seedDeliveryRun(0, true);

    const r = await tickPurgerAlerts();
    expect(r.status).toBe("recoveries_sent");
    expect(r.recoveriesSent).toBeGreaterThanOrEqual(1);
    const subjects = sentMail.mock.calls.map(c => (c[0] as { subject: string }).subject);
    expect(subjects.every(s => /recovered/i.test(s))).toBe(true);

    const state = await listPurgerAlertState();
    const dbState = state.find(s => s.purgerType === "delivery_body");
    expect(dbState?.state).toBe("healthy");
    expect(dbState?.lastRecoverySentAt).not.toBeNull();
  });

  it("alerts on N consecutive failures even within the stall window", async () => {
    // Recent successes keep us within stall window, but the most recent
    // 3 ticks are failures → consecutive_failures kind.
    await seedDeliveryRun(40, true);
    await seedDeliveryRun(20, false);
    await seedDeliveryRun(10, false);
    await seedDeliveryRun(1, false);
    await seedSharedRun(5, true);

    const r = await tickPurgerAlerts();
    expect(r.status).toBe("alerts_sent");
    const ev = r.evaluations.find(e => e.purgerType === "delivery_body");
    expect(ev?.status).toBe("alerting");
    expect(ev?.kind).toBe("consecutive_failures");
  });

  it("retries the alert on the next tick when every send fails (does not commit transition)", async () => {
    // Stalled purger: nothing has run within the (default 60-min) stall
    // window. First tick: SMTP is down, every send fails, state must NOT
    // transition to alerting. Second tick: SMTP is back, the alert must
    // actually go out.
    await seedDeliveryRun(180, true);
    await seedSharedRun(5, true);

    sentMail.mockImplementationOnce(async () => false);
    sentMail.mockImplementationOnce(async () => false);
    sentMail.mockImplementationOnce(async () => false);

    const r1 = await tickPurgerAlerts();
    expect(r1.status).toBe("send_failed");
    expect(r1.alertsSent).toBe(0);
    expect(r1.transitions).toBe(0);

    const mid = await listPurgerAlertState();
    const midState = mid.find(s => s.purgerType === "delivery_body");
    // Critical: state must remain healthy so the next tick re-detects
    // the transition and retries delivery.
    expect(midState?.state).toBe("healthy");
    expect(midState?.lastAlertSentAt).toBeNull();

    sentMail.mockImplementation(async () => true);
    const r2 = await tickPurgerAlerts();
    expect(r2.alertsSent).toBeGreaterThanOrEqual(1);
    expect(r2.transitions).toBeGreaterThanOrEqual(1);

    const after = await listPurgerAlertState();
    const afterState = after.find(s => s.purgerType === "delivery_body");
    expect(afterState?.state).toBe("alerting");
    expect(afterState?.lastAlertSentAt).not.toBeNull();
  });

  it("alerts when consecutiveFailures threshold is greater than 50", async () => {
    // Regression: the history loader previously hard-capped at 50 rows, so
    // any threshold above 50 could never trigger. Seed >60 consecutive
    // failures (with one older success so the stall path stays inactive)
    // and expect a consecutive_failures alert at threshold = 60.
    await updatePurgerAlertSettings({
      stallMinutes: 10080, // 7 days — keep stall path inactive
      consecutiveFailures: 60,
    });
    try {
      // One older successful tick within the stall window so lastSuccess
      // is recent enough to avoid the stall path.
      await seedDeliveryRun(200, true);
      // 60 failing runs more recent than the success.
      for (let i = 60; i >= 1; i--) {
        await seedDeliveryRun(i, false);
      }
      // One healthy shared-view run so the OTHER purger doesn't alert.
      await seedSharedRun(1, true);

      const r = await tickPurgerAlerts();
      expect(r.status).toBe("alerts_sent");
      const ev = r.evaluations.find(e => e.purgerType === "delivery_body");
      expect(ev?.status).toBe("alerting");
      expect(ev?.kind).toBe("consecutive_failures");
    } finally {
      await updatePurgerAlertSettings({
        stallMinutes: 60,
        consecutiveFailures: 3,
      });
    }
  });
});

describe("runPurgerAlertTest", () => {
  it("delivers a synthetic test alert per recipient and does not change state", async () => {
    await updatePurgerAlertSettings({ extraRecipients: ["pager@example.com"] });
    sentMail.mockClear();

    const before = await listPurgerAlertState();
    const r = await runPurgerAlertTest("delivery_body");
    expect(r.status).toBe("sent");
    expect(r.recipientCount).toBeGreaterThanOrEqual(1);
    expect(sentMail.mock.calls.length).toBe(r.recipientCount);
    for (const call of sentMail.mock.calls) {
      const arg = call[0] as { subject: string; to: unknown };
      expect(arg.subject).toMatch(/Purger alert/);
      const to = arg.to;
      expect(typeof to === "string" || (Array.isArray(to) && to.length === 1)).toBe(true);
    }
    const after = await listPurgerAlertState();
    // State rows for both purgers must be unchanged by a test send.
    for (const s of before) {
      const a = after.find(x => x.purgerType === s.purgerType)!;
      expect(a.state).toBe(s.state);
      expect(a.lastAlertSentAt).toBe(s.lastAlertSentAt);
    }

    await updatePurgerAlertSettings({ extraRecipients: [] });
  });
});

// Touch the digest module so the new alert columns roll out alongside
// the existing settings table even if a test only imports the digest path.
describe("settings table compatibility", () => {
  it("digest update still works after alert columns are added", async () => {
    const u = await updatePurgerDigestSettings({ enabled: true });
    expect(u.enabled).toBe(true);
    const a = await getPurgerAlertSettings();
    expect(typeof a.stallMinutes).toBe("number");
  });
});

describe("runPurgerSchedulerTick", () => {
  it("ticks the alert evaluator every minute even when the daily digest is not due", async () => {
    // Force a stalled purger that *should* alert. If the scheduler
    // short-circuits when the digest tick has nothing to do (the bug
    // we previously shipped), no alert email goes out and the state
    // stays healthy. With the fix in place, the alert tick runs
    // regardless and we get the transition + send.
    await updatePurgerDigestSettings({ enabled: true }); // already-sent today is fine
    await updatePurgerAlertSettings({
      alertEnabled: true,
      stallMinutes: 60,
      consecutiveFailures: 3,
      extraRecipients: [],
    });
    await seedDeliveryRun(180, true);
    await seedSharedRun(5, true);
    sentMail.mockClear();

    await runPurgerSchedulerTick();

    const after = await listPurgerAlertState();
    const dbState = after.find(s => s.purgerType === "delivery_body");
    expect(dbState?.state).toBe("alerting");
    expect(sentMail.mock.calls.length).toBeGreaterThan(0);
  });
});
