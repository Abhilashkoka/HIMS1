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
  listPurgerAlertHistory,
  listPurgerAlertState,
  listWebhookDeliverySummaries,
  postPurgerAlertWebhook,
  pruneOldAlertHistory,
  pruneOldWebhookDeliveries,
  runPurgerAlertTest,
  tickPurgerAlerts,
  updatePurgerAlertSettings,
  type PurgerAlertWebhookPayload,
} from "../services/webhook-purger-alert";
import {
  runPurgerSchedulerTick,
  updatePurgerDigestSettings,
} from "../services/webhook-purger-digest";
import {
  snoozePurgerAlert,
  unsnoozePurgerAlert,
} from "../services/public-api/purger-failure-alerts";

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
  // Task #625 — filter-rescue's tick state lives on a singleton row,
  // not a per-tick history table, so resetting between tests means
  // emptying the row rather than deleting matched-tag history.
  await pool.query(`DELETE FROM webhook_filter_rescue_purge_state WHERE id = 1`);
}

async function seedFilterRescueState(opts: {
  lastAttemptMinAgo: number;
  success: boolean;
  lastPurgeMinAgo?: number | null;
  consecutiveFailures?: number;
  lastError?: string | null;
}) {
  const lastError = opts.lastError ?? (opts.success ? null : `${TAG}-boom`);
  const consecutiveFailures = opts.consecutiveFailures ??
    (opts.success ? 0 : 1);
  // streak_started_at must align with the head of the streak so the
  // synthesized run history reflects the failure window correctly.
  await pool.query(
    `INSERT INTO webhook_filter_rescue_purge_state
       (id, last_purge_at, last_purge_cleared,
        last_attempt_at, last_attempt_success, last_error,
        consecutive_failures, streak_started_at, updated_at)
     VALUES (1,
             CASE WHEN $3::numeric IS NULL THEN NULL
                  ELSE NOW() - ($3 || ' minutes')::interval END,
             0,
             NOW() - ($1 || ' minutes')::interval,
             $2, $4,
             $5,
             CASE WHEN $5 > 0 THEN NOW() - ($1 || ' minutes')::interval ELSE NULL END,
             NOW())
     ON CONFLICT (id) DO UPDATE SET
       last_purge_at = EXCLUDED.last_purge_at,
       last_attempt_at = EXCLUDED.last_attempt_at,
       last_attempt_success = EXCLUDED.last_attempt_success,
       last_error = EXCLUDED.last_error,
       consecutive_failures = EXCLUDED.consecutive_failures,
       streak_started_at = EXCLUDED.streak_started_at,
       updated_at = NOW()`,
    [
      opts.lastAttemptMinAgo,
      opts.success,
      opts.lastPurgeMinAgo ?? null,
      lastError,
      consecutiveFailures,
    ],
  );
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

describe("tickPurgerAlerts — filter-rescue purger (Task #625)", () => {
  // Stall the other two purgers by seeding nothing (no history at all
  // → evaluator reports healthy) and only manipulate filter-rescue's
  // singleton state row so transitions in these tests are unambiguous.
  // The default `WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS` is 24h, so
  // the effective stall threshold is 2× = 2880 minutes (48h) — see
  // `effectiveStallMinutes` in webhook-purger-alert.ts.

  it("alerts when the filter-rescue purger has not ticked within the (interval-derived) stall threshold", async () => {
    // 3000 min ≈ 50h is past the 48h floor.
    await seedFilterRescueState({
      lastAttemptMinAgo: 3000,
      success: true, // last tick succeeded — but it was 50h ago
      lastPurgeMinAgo: 3000,
    });

    const r = await tickPurgerAlerts();
    expect(r.status).toBe("alerts_sent");
    const ev = r.evaluations.find(e => e.purgerType === "filter_rescue");
    expect(ev?.status).toBe("alerting");
    expect(ev?.kind).toBe("stall");
    // The two other purgers have no ticks → "no purger ticks recorded
    // yet", which is healthy.
    expect(r.evaluations.find(e => e.purgerType === "delivery_body")?.status).toBe("healthy");
    expect(r.evaluations.find(e => e.purgerType === "shared_view_events")?.status).toBe("healthy");

    // Per-recipient subject must mention the filter-rescue label so
    // on-call recognises which purger paged them.
    const subjects = sentMail.mock.calls.map(c => (c[0] as { subject: string }).subject);
    expect(subjects.some(s => s.includes("Filter-rescue events purger"))).toBe(true);

    // Re-evaluating with the same conditions must NOT re-page.
    sentMail.mockClear();
    const r2 = await tickPurgerAlerts();
    expect(r2.status).toBe("no_changes");
    expect(sentMail).not.toHaveBeenCalled();

    const state = await listPurgerAlertState();
    const fr = state.find(s => s.purgerType === "filter_rescue");
    expect(fr?.state).toBe("alerting");
    expect(fr?.lastKind).toBe("stall");
    expect(fr?.lastAlertSentAt).not.toBeNull();
  });

  it("sends a recovery email after a fresh successful tick (e.g. replica restart)", async () => {
    // 1) Stall the purger so we transition to alerting.
    await seedFilterRescueState({
      lastAttemptMinAgo: 3000,
      success: true,
      lastPurgeMinAgo: 3000,
    });
    const initial = await tickPurgerAlerts();
    expect(initial.status).toBe("alerts_sent");
    sentMail.mockClear();

    // 2) Replica recovers — a fresh successful tick lands. Update the
    // singleton state row to reflect that.
    await seedFilterRescueState({
      lastAttemptMinAgo: 0,
      success: true,
      lastPurgeMinAgo: 0,
    });

    const r = await tickPurgerAlerts();
    expect(r.status).toBe("recoveries_sent");
    expect(r.recoveriesSent).toBeGreaterThanOrEqual(1);
    const subjects = sentMail.mock.calls.map(c => (c[0] as { subject: string }).subject);
    expect(subjects.some(s => /recovered/i.test(s) && s.includes("Filter-rescue events purger"))).toBe(true);

    const state = await listPurgerAlertState();
    const fr = state.find(s => s.purgerType === "filter_rescue");
    expect(fr?.state).toBe("healthy");
    expect(fr?.lastRecoverySentAt).not.toBeNull();
  });

  it("honours WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS so env overrides do not cause false positives", async () => {
    // With the default 24h interval, a 90-min-old tick is well within
    // the 48h stall floor and must NOT alert. The configured admin
    // stallMinutes (60 min) would otherwise have fired here — proving
    // the per-purger floor wins.
    await seedFilterRescueState({
      lastAttemptMinAgo: 90,
      success: true,
      lastPurgeMinAgo: 90,
    });
    const r = await tickPurgerAlerts();
    const ev = r.evaluations.find(e => e.purgerType === "filter_rescue");
    expect(ev?.status).toBe("healthy");

    // Now override the interval to 1h. Effective threshold becomes
    // max(60, 60*2) = 120 min, so a 130-min-old tick should alert
    // and a 30-min-old tick should not.
    const previous = process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"];
    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = String(60 * 60 * 1000);
    try {
      await seedFilterRescueState({
        lastAttemptMinAgo: 30,
        success: true,
        lastPurgeMinAgo: 30,
      });
      const healthy = await tickPurgerAlerts();
      expect(healthy.evaluations.find(e => e.purgerType === "filter_rescue")?.status).toBe("healthy");

      // Reset the alert state so the next stall is detected as a
      // fresh transition rather than a no-op.
      await resetAlertState();

      await seedFilterRescueState({
        lastAttemptMinAgo: 130,
        success: true,
        lastPurgeMinAgo: 130,
      });
      sentMail.mockClear();
      const stalled = await tickPurgerAlerts();
      expect(stalled.evaluations.find(e => e.purgerType === "filter_rescue")?.status).toBe("alerting");
    } finally {
      if (previous === undefined) {
        delete process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"];
      } else {
        process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = previous;
      }
    }
  });

  it("skips evaluation entirely when the filter-rescue purger is disarmed (Task #632)", async () => {
    // Even with no ticks ever recorded — which would normally still
    // count as "healthy: no purger ticks recorded yet" — the disarmed
    // path must drop filter_rescue out of the evaluation list so we
    // never persist a stale state row for a purger that isn't
    // expected to run on this replica.
    const previous = process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"];
    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "0";
    try {
      await seedFilterRescueState({
        lastAttemptMinAgo: 9000, // 6+ days, would normally stall
        success: true,
        lastPurgeMinAgo: 9000,
      });
      const r = await tickPurgerAlerts();
      const fr = r.evaluations.find(e => e.purgerType === "filter_rescue");
      expect(fr).toBeUndefined();
      expect(sentMail).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) {
        delete process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"];
      } else {
        process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = previous;
      }
    }
  });

  it("treats a long failure streak as a consecutive_failures alert", async () => {
    // Last attempt was very recent (so the stall path stays inactive),
    // but the purger has racked up enough failures to cross the
    // configured consecutive-failures threshold (default 3).
    await seedFilterRescueState({
      lastAttemptMinAgo: 1,
      success: false,
      lastPurgeMinAgo: 60,
      consecutiveFailures: 3,
    });
    const r = await tickPurgerAlerts();
    expect(r.status).toBe("alerts_sent");
    const ev = r.evaluations.find(e => e.purgerType === "filter_rescue");
    expect(ev?.status).toBe("alerting");
    expect(ev?.kind).toBe("consecutive_failures");
    expect(ev?.consecutiveFailureCount).toBeGreaterThanOrEqual(3);
  });
});

describe("tickPurgerAlerts — filter-rescue mute (Task #694)", () => {
  // Clear any leftover snooze rows between tests so a previous test's
  // mute can't leak into the next one's evaluation.
  async function clearSnooze() {
    await db.execute(sql`
      UPDATE purger_failure_alert_state
         SET snoozed_until = NULL,
             snoozed_by_user_id = NULL,
             snoozed_at = NULL
       WHERE purger_key = 'filter_rescue'
    `);
  }

  it("does not page on-call while the filter-rescue purger is muted", async () => {
    // Stall the purger past the (interval-derived) 48h threshold.
    await seedFilterRescueState({
      lastAttemptMinAgo: 3000,
      success: true,
      lastPurgeMinAgo: 3000,
    });
    // Admin mutes the purger for the duration of a planned migration.
    await snoozePurgerAlert({
      purgerKey: "filter_rescue",
      hours: 4,
      userId,
    });
    try {
      sentMail.mockClear();
      const r = await tickPurgerAlerts();
      // Eval still reports alerting — the stall is real — but dispatch
      // must be suppressed AND the state must NOT flip to alerting,
      // otherwise un-snoozing wouldn't re-detect the transition.
      const ev = r.evaluations.find(e => e.purgerType === "filter_rescue");
      expect(ev?.status).toBe("alerting");
      expect(sentMail).not.toHaveBeenCalled();
      expect(r.alertsSent).toBe(0);

      const state = await listPurgerAlertState();
      const fr = state.find(s => s.purgerType === "filter_rescue");
      expect(fr?.state).toBe("healthy");
      expect(fr?.lastAlertSentAt).toBeNull();
      // The last_message refresh keeps the UI's "would be alerting"
      // banner current even while we're suppressing the page.
      expect(fr?.lastMessage ?? "").toMatch(/filter-rescue|stall/i);
    } finally {
      await clearSnooze();
    }
  });

  it("re-pages on the next tick once the snooze is lifted and the stall is still active", async () => {
    await seedFilterRescueState({
      lastAttemptMinAgo: 3000,
      success: true,
      lastPurgeMinAgo: 3000,
    });
    await snoozePurgerAlert({
      purgerKey: "filter_rescue",
      hours: 4,
      userId,
    });
    try {
      sentMail.mockClear();
      const muted = await tickPurgerAlerts();
      expect(sentMail).not.toHaveBeenCalled();
      expect(
        muted.evaluations.find(e => e.purgerType === "filter_rescue")?.status,
      ).toBe("alerting");

      // Admin lifts the mute. Stall is unchanged → the next tick must
      // detect the suppressed transition and page on-call.
      await unsnoozePurgerAlert({ purgerKey: "filter_rescue" });
      sentMail.mockClear();
      const r = await tickPurgerAlerts();
      expect(r.status).toBe("alerts_sent");
      expect(r.alertsSent).toBeGreaterThanOrEqual(1);
      const subjects = sentMail.mock.calls.map(c =>
        (c[0] as { subject: string }).subject,
      );
      expect(
        subjects.some(s => s.includes("Filter-rescue events purger")),
      ).toBe(true);

      const state = await listPurgerAlertState();
      const fr = state.find(s => s.purgerType === "filter_rescue");
      expect(fr?.state).toBe("alerting");
      expect(fr?.lastAlertSentAt).not.toBeNull();
    } finally {
      await clearSnooze();
    }
  });

  it("does not send a recovery email when the purger recovers while muted", async () => {
    // 1) Alert fires before the mute is applied (so prior state is
    //    'alerting'). Stall the purger and tick.
    await seedFilterRescueState({
      lastAttemptMinAgo: 3000,
      success: true,
      lastPurgeMinAgo: 3000,
    });
    const initial = await tickPurgerAlerts();
    expect(initial.status).toBe("alerts_sent");
    sentMail.mockClear();

    // 2) Admin mutes the purger before kicking off the planned work.
    await snoozePurgerAlert({
      purgerKey: "filter_rescue",
      hours: 4,
      userId,
    });
    try {
      // 3) Replica swap finishes, a fresh successful tick lands —
      //    the would-be recovery transition fires while muted.
      await seedFilterRescueState({
        lastAttemptMinAgo: 0,
        success: true,
        lastPurgeMinAgo: 0,
      });
      const r = await tickPurgerAlerts();
      // No recovery email — that's the whole point of the mute.
      expect(sentMail).not.toHaveBeenCalled();
      expect(r.recoveriesSent).toBe(0);
      // State stays 'alerting' so the operator can decide whether
      // to send a recovery email after lifting the mute (and so a
      // future stall isn't masked by a silent recovery flip).
      const state = await listPurgerAlertState();
      const fr = state.find(s => s.purgerType === "filter_rescue");
      expect(fr?.state).toBe("alerting");
    } finally {
      await clearSnooze();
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

describe("runPurgerAlertTest — per-URL webhook results (Task #1286)", () => {
  it("returns one ok:true and one ok:false (with status 500 + error) when one webhook URL is broken", async () => {
    const okUrl = "https://example.com/__patest__/ok";
    const failUrl = "https://example.com/__patest__/fail";

    // Wire two webhook URLs onto the singleton settings row. No email
    // recipients so the test exercises *only* the webhook fan-out.
    await updatePurgerAlertSettings({
      extraRecipients: [],
      webhookUrls: [okUrl, failUrl],
    });

    // Stub fetch so the OK URL responds 200 and the FAIL URL responds
    // 500 with a body the implementation will surface as the error
    // string. Anything else is a configuration mistake in the test.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input: Parameters<typeof fetch>[0]) => {
        const url = typeof input === "string" ? input : (input as URL).toString();
        if (url === okUrl) {
          return new Response("", { status: 200 });
        }
        if (url === failUrl) {
          return new Response("upstream is down", { status: 500 });
        }
        throw new Error(`unexpected fetch url ${url}`);
      });

    try {
      const r = await runPurgerAlertTest("delivery_body");

      // The synthetic test status is "sent" because at least one
      // destination accepted the POST. The per-URL grid is what
      // actually surfaces the broken URL to admins.
      expect(r.status).toBe("sent");
      expect(r.webhookConfigured).toBe(2);
      expect(r.webhookCount).toBe(1);
      expect(r.webhookResults).toBeDefined();
      const results = r.webhookResults!;
      expect(results.length).toBe(2);

      const okRow = results.find((x) => x.url === okUrl);
      const failRow = results.find((x) => x.url === failUrl);
      expect(okRow).toBeDefined();
      expect(failRow).toBeDefined();
      expect(okRow!.ok).toBe(true);
      expect(failRow!.ok).toBe(false);
      expect(failRow!.statusCode).toBe(500);
      expect(typeof failRow!.error).toBe("string");
      expect(failRow!.error!.length).toBeGreaterThan(0);
      expect(failRow!.error).toMatch(/500/);
    } finally {
      fetchSpy.mockRestore();
      await updatePurgerAlertSettings({ webhookUrls: [] });
    }
  });
});

describe("listWebhookDeliverySummaries — per-URL aggregation (Task #1286)", () => {
  it("picks the right last-success and last-error rows per URL", async () => {
    const okUrl = `https://example.com/__patest__/aggok-${process.pid}`;
    const failUrl = `https://example.com/__patest__/aggfail-${process.pid}`;

    // Clear any prior delivery rows for these URLs so the aggregation
    // below is deterministic across re-runs.
    await db.execute(sql`
      DELETE FROM webhook_purger_alert_delivery
       WHERE url IN (${okUrl}, ${failUrl})
    `);

    // Three rows for the OK URL: two successes (the newer one wins as
    // last-success) and one older failure that *must not* be picked
    // as last-success.
    const oldSuccess = new Date(Date.now() - 60 * 60 * 1000); // 1h ago
    const olderFailure = new Date(Date.now() - 90 * 60 * 1000); // 1.5h ago
    const newestSuccess = new Date(Date.now() - 5 * 60 * 1000); // 5m ago
    await db.execute(sql`
      INSERT INTO webhook_purger_alert_delivery
        (url, purger, kind, success, status_code, error, sent_at)
      VALUES
        (${okUrl}, 'delivery_body', 'stall', true,  200, NULL,
         ${oldSuccess.toISOString()}::timestamptz),
        (${okUrl}, 'delivery_body', 'stall', false, 503, 'HTTP 503: brief outage',
         ${olderFailure.toISOString()}::timestamptz),
        (${okUrl}, 'delivery_body', 'recovery', true, 200, NULL,
         ${newestSuccess.toISOString()}::timestamptz)
    `);

    // Two rows for the FAIL URL: an older success (must surface as
    // last-success) and a newer 500 (must surface as last-error with
    // its status code and error message).
    const failOldSuccess = new Date(Date.now() - 120 * 60 * 1000); // 2h ago
    const failNewestError = new Date(Date.now() - 1 * 60 * 1000); // 1m ago
    await db.execute(sql`
      INSERT INTO webhook_purger_alert_delivery
        (url, purger, kind, success, status_code, error, sent_at)
      VALUES
        (${failUrl}, 'delivery_body', 'stall', true,  200, NULL,
         ${failOldSuccess.toISOString()}::timestamptz),
        (${failUrl}, 'delivery_body', 'test',  false, 500, 'HTTP 500: upstream is down',
         ${failNewestError.toISOString()}::timestamptz)
    `);

    const summaries = await listWebhookDeliverySummaries([okUrl, failUrl]);
    expect(summaries.length).toBe(2);
    // Returned in input order so admins see rows in the same order
    // they configured them.
    expect(summaries[0].url).toBe(okUrl);
    expect(summaries[1].url).toBe(failUrl);

    const ok = summaries[0];
    expect(ok.lastSuccessAt).toBe(newestSuccess.toISOString());
    expect(ok.lastSuccessStatusCode).toBe(200);
    expect(ok.lastErrorAt).toBe(olderFailure.toISOString());
    expect(ok.lastErrorStatusCode).toBe(503);
    expect(ok.lastErrorMessage).toMatch(/503/);
    expect(ok.lastAttemptAt).toBe(newestSuccess.toISOString());

    const fail = summaries[1];
    expect(fail.lastSuccessAt).toBe(failOldSuccess.toISOString());
    expect(fail.lastSuccessStatusCode).toBe(200);
    expect(fail.lastErrorAt).toBe(failNewestError.toISOString());
    expect(fail.lastErrorStatusCode).toBe(500);
    expect(fail.lastErrorMessage).toMatch(/500/);
    expect(fail.lastErrorMessage).toMatch(/upstream is down/);
    expect(fail.lastAttemptAt).toBe(failNewestError.toISOString());

    // A URL that has never been exercised must still come back with
    // null fields so the UI can render a "never delivered" placeholder
    // instead of dropping the row.
    const unknownUrl = `https://example.com/__patest__/unused-${process.pid}`;
    const withUnknown = await listWebhookDeliverySummaries([unknownUrl]);
    expect(withUnknown.length).toBe(1);
    expect(withUnknown[0].url).toBe(unknownUrl);
    expect(withUnknown[0].lastSuccessAt).toBeNull();
    expect(withUnknown[0].lastErrorAt).toBeNull();
    expect(withUnknown[0].lastAttemptAt).toBeNull();

    await db.execute(sql`
      DELETE FROM webhook_purger_alert_delivery
       WHERE url IN (${okUrl}, ${failUrl})
    `);
  });
});

describe("listWebhookDeliverySummaries — signatureRejected (Task #1374)", () => {
  it("flags a URL whose trailing 3 attempts are all 401/403 with a non-empty response snippet", async () => {
    const url = `https://example.com/__patest__/sigrej-${process.pid}`;
    await db.execute(sql`
      DELETE FROM webhook_purger_alert_delivery WHERE url = ${url}
    `);
    // Three recent failures, all 401, two with a non-empty response snippet.
    const t = (mins: number) => new Date(Date.now() - mins * 60_000);
    await db.execute(sql`
      INSERT INTO webhook_purger_alert_delivery
        (url, purger, kind, success, status_code, error, response_snippet, sent_at)
      VALUES
        (${url}, 'delivery_body', 'stall', false, 401,
         'HTTP 401: invalid signature',
         '{"error":"invalid_signature"}',
         ${t(3).toISOString()}::timestamptz),
        (${url}, 'delivery_body', 'stall', false, 401,
         'HTTP 401: invalid signature',
         '{"error":"invalid_signature"}',
         ${t(2).toISOString()}::timestamptz),
        (${url}, 'delivery_body', 'stall', false, 403,
         'HTTP 403: forbidden',
         'denied by policy',
         ${t(1).toISOString()}::timestamptz)
    `);
    const [summary] = await listWebhookDeliverySummaries([url]);
    expect(summary.signatureRejected).toBe(true);
    expect(summary.signatureRejectionWindowSize).toBe(3);
    expect(summary.signatureRejectionStatusCodes).toEqual([401, 403]);
    await db.execute(sql`DELETE FROM webhook_purger_alert_delivery WHERE url = ${url}`);
  });

  it("clears the flag once a single 2xx delivery lands inside the same rolling window", async () => {
    const url = `https://example.com/__patest__/sigrej-recover-${process.pid}`;
    await db.execute(sql`
      DELETE FROM webhook_purger_alert_delivery WHERE url = ${url}
    `);
    const t = (mins: number) => new Date(Date.now() - mins * 60_000);
    // Three consecutive 401/403 failures with non-empty snippets → flagged.
    await db.execute(sql`
      INSERT INTO webhook_purger_alert_delivery
        (url, purger, kind, success, status_code, error, response_snippet, sent_at)
      VALUES
        (${url}, 'delivery_body', 'stall', false, 401,
         'HTTP 401: invalid signature',
         '{"error":"invalid_signature"}',
         ${t(3).toISOString()}::timestamptz),
        (${url}, 'delivery_body', 'stall', false, 401,
         'HTTP 401: invalid signature',
         '{"error":"invalid_signature"}',
         ${t(2).toISOString()}::timestamptz),
        (${url}, 'delivery_body', 'stall', false, 403,
         'HTTP 403: forbidden',
         'denied by policy',
         ${t(1).toISOString()}::timestamptz)
    `);
    let [s] = await listWebhookDeliverySummaries([url]);
    expect(s.signatureRejected).toBe(true);
    expect(s.signatureRejectionStatusCodes).toEqual([401, 403]);

    // A single successful (200) delivery lands more recently. The trailing
    // window now becomes [200, 403, 401] and the success short-circuits the
    // flag, so signatureRejected flips back to false and the banner clears.
    await db.execute(sql`
      INSERT INTO webhook_purger_alert_delivery
        (url, purger, kind, success, status_code, error, response_snippet, sent_at)
      VALUES
        (${url}, 'delivery_body', 'recovery', true, 200, NULL, NULL,
         ${t(0).toISOString()}::timestamptz)
    `);
    [s] = await listWebhookDeliverySummaries([url]);
    expect(s.signatureRejected).toBe(false);
    expect(s.signatureRejectionStatusCodes).toEqual([]);

    await db.execute(sql`DELETE FROM webhook_purger_alert_delivery WHERE url = ${url}`);
  });

  it("does NOT flag a URL when the trailing window includes a non-401/403 row, a success, or empty snippets", async () => {
    const url = `https://example.com/__patest__/sigrej-mixed-${process.pid}`;
    const t = (mins: number) => new Date(Date.now() - mins * 60_000);

    // Case A: a success in the window short-circuits the flag.
    await db.execute(sql`DELETE FROM webhook_purger_alert_delivery WHERE url = ${url}`);
    await db.execute(sql`
      INSERT INTO webhook_purger_alert_delivery
        (url, purger, kind, success, status_code, error, response_snippet, sent_at)
      VALUES
        (${url}, 'delivery_body', 'stall', false, 401, 'HTTP 401',
         'denied', ${t(3).toISOString()}::timestamptz),
        (${url}, 'delivery_body', 'stall', false, 401, 'HTTP 401',
         'denied', ${t(2).toISOString()}::timestamptz),
        (${url}, 'delivery_body', 'recovery', true, 200, NULL, NULL,
         ${t(1).toISOString()}::timestamptz)
    `);
    let [s] = await listWebhookDeliverySummaries([url]);
    expect(s.signatureRejected).toBe(false);
    expect(s.signatureRejectionStatusCodes).toEqual([]);

    // Case B: a 500 in the window (not a signature rejection) also clears it.
    await db.execute(sql`DELETE FROM webhook_purger_alert_delivery WHERE url = ${url}`);
    await db.execute(sql`
      INSERT INTO webhook_purger_alert_delivery
        (url, purger, kind, success, status_code, error, response_snippet, sent_at)
      VALUES
        (${url}, 'delivery_body', 'stall', false, 401, 'HTTP 401',
         'denied', ${t(3).toISOString()}::timestamptz),
        (${url}, 'delivery_body', 'stall', false, 500, 'HTTP 500: upstream',
         'oops', ${t(2).toISOString()}::timestamptz),
        (${url}, 'delivery_body', 'stall', false, 401, 'HTTP 401',
         'denied', ${t(1).toISOString()}::timestamptz)
    `);
    [s] = await listWebhookDeliverySummaries([url]);
    expect(s.signatureRejected).toBe(false);

    // Case C: trailing 401s but every response snippet is empty → too
    // ambiguous (likely a generic upstream proxy), so don't flag.
    await db.execute(sql`DELETE FROM webhook_purger_alert_delivery WHERE url = ${url}`);
    await db.execute(sql`
      INSERT INTO webhook_purger_alert_delivery
        (url, purger, kind, success, status_code, error, response_snippet, sent_at)
      VALUES
        (${url}, 'delivery_body', 'stall', false, 401, 'HTTP 401', NULL,
         ${t(3).toISOString()}::timestamptz),
        (${url}, 'delivery_body', 'stall', false, 401, 'HTTP 401', '',
         ${t(2).toISOString()}::timestamptz),
        (${url}, 'delivery_body', 'stall', false, 401, 'HTTP 401', '   ',
         ${t(1).toISOString()}::timestamptz)
    `);
    [s] = await listWebhookDeliverySummaries([url]);
    expect(s.signatureRejected).toBe(false);

    // Case D: only two rows recorded — window not yet populated.
    await db.execute(sql`DELETE FROM webhook_purger_alert_delivery WHERE url = ${url}`);
    await db.execute(sql`
      INSERT INTO webhook_purger_alert_delivery
        (url, purger, kind, success, status_code, error, response_snippet, sent_at)
      VALUES
        (${url}, 'delivery_body', 'stall', false, 401, 'HTTP 401',
         'denied', ${t(2).toISOString()}::timestamptz),
        (${url}, 'delivery_body', 'stall', false, 401, 'HTTP 401',
         'denied', ${t(1).toISOString()}::timestamptz)
    `);
    [s] = await listWebhookDeliverySummaries([url]);
    expect(s.signatureRejected).toBe(false);

    await db.execute(sql`DELETE FROM webhook_purger_alert_delivery WHERE url = ${url}`);
  });
});

describe("listWebhookDeliverySummaries — provider + pagerDutyRoutingKeyMissing (Task #1355)", () => {
  it("sets provider and pagerDutyRoutingKeyMissing correctly per provider hostname", async () => {
    const slackUrl = `https://hooks.slack.com/services/T000/B000/__patest__-${process.pid}`;
    const teamsUrl = `https://example.webhook.office.com/webhookb2/__patest__-${process.pid}`;
    const pdNoKeyUrl = `https://events.pagerduty.com/v2/enqueue`;
    const pdWithKeyQueryUrl = `https://events.pagerduty.com/v2/enqueue?routing_key=R0000000000000000000000000000001`;
    const pdWithKeyPathUrl = `https://events.eu.pagerduty.com/v2/enqueue/R0000000000000000000000000000002`;
    const opsgenieUrl = `https://api.opsgenie.com/v2/alerts`;
    const genericUrl = `https://example.com/__patest__/generic-${process.pid}`;
    const garbageUrl = `not-a-url`;

    const urls = [
      slackUrl,
      teamsUrl,
      pdNoKeyUrl,
      pdWithKeyQueryUrl,
      pdWithKeyPathUrl,
      opsgenieUrl,
      genericUrl,
      garbageUrl,
    ];
    await db.execute(sql`
      DELETE FROM webhook_purger_alert_delivery
       WHERE url IN (${sql.join(urls.map((u) => sql`${u}`), sql`, `)})
    `);

    const summaries = await listWebhookDeliverySummaries(urls);
    const byUrl = new Map(summaries.map((s) => [s.url, s]));

    expect(byUrl.get(slackUrl)?.provider).toBe("slack");
    expect(byUrl.get(slackUrl)?.pagerDutyRoutingKeyMissing).toBe(false);

    expect(byUrl.get(teamsUrl)?.provider).toBe("teams");
    expect(byUrl.get(teamsUrl)?.pagerDutyRoutingKeyMissing).toBe(false);

    // PagerDuty URL without a routing key (no query, no path suffix) →
    // provider=pagerduty AND the warning flag fires.
    expect(byUrl.get(pdNoKeyUrl)?.provider).toBe("pagerduty");
    expect(byUrl.get(pdNoKeyUrl)?.pagerDutyRoutingKeyMissing).toBe(true);

    // PagerDuty URLs WITH a routing key (either ?routing_key=... or
    // /v2/enqueue/<key>) must NOT flag the warning.
    expect(byUrl.get(pdWithKeyQueryUrl)?.provider).toBe("pagerduty");
    expect(byUrl.get(pdWithKeyQueryUrl)?.pagerDutyRoutingKeyMissing).toBe(false);

    expect(byUrl.get(pdWithKeyPathUrl)?.provider).toBe("pagerduty");
    expect(byUrl.get(pdWithKeyPathUrl)?.pagerDutyRoutingKeyMissing).toBe(false);

    expect(byUrl.get(opsgenieUrl)?.provider).toBe("opsgenie");
    expect(byUrl.get(opsgenieUrl)?.pagerDutyRoutingKeyMissing).toBe(false);

    expect(byUrl.get(genericUrl)?.provider).toBe("generic");
    expect(byUrl.get(genericUrl)?.pagerDutyRoutingKeyMissing).toBe(false);

    // Unparseable URLs fall back to "generic" and never flag the
    // PagerDuty warning.
    expect(byUrl.get(garbageUrl)?.provider).toBe("generic");
    expect(byUrl.get(garbageUrl)?.pagerDutyRoutingKeyMissing).toBe(false);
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

describe("pruneOldAlertHistory (Task #1311)", () => {
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM webhook_purger_alert_history`);
  });

  it("removes rows older than the configured retention window and keeps recent ones", async () => {
    const now = new Date();
    const old = new Date(now.getTime() - 400 * 24 * 60 * 60 * 1000);
    const recent = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000);
    for (const ts of [old, old, old, recent, recent]) {
      await db.execute(sql`
        INSERT INTO webhook_purger_alert_history
          (purger_type, kind, message, recipients_count, sent_at)
        VALUES ('delivery_body', 'stall', 'x', 1, ${ts.toISOString()}::timestamptz)
      `);
    }
    const stats = await pruneOldAlertHistory(now);
    expect(stats.expiredRemoved).toBe(3);
    const page = await listPurgerAlertHistory({ limit: 100 });
    expect(page.rows.length).toBe(2);
  });

  it("trims the table to the configured maximum row count", async () => {
    process.env.WEBHOOK_PURGER_ALERT_HISTORY_MAX_ROWS = "5";
    try {
      const now = new Date();
      // Insert 8 fresh rows, all within retention window. Trim should
      // leave the 5 most recent.
      for (let i = 0; i < 8; i++) {
        const ts = new Date(now.getTime() - i * 60_000);
        await db.execute(sql`
          INSERT INTO webhook_purger_alert_history
            (purger_type, kind, message, recipients_count, sent_at)
          VALUES ('delivery_body', 'stall', ${`r${i}`}, 1, ${ts.toISOString()}::timestamptz)
        `);
      }
      const stats = await pruneOldAlertHistory(now);
      expect(stats.expiredRemoved).toBe(0);
      expect(stats.overflowRemoved).toBe(3);
      const page = await listPurgerAlertHistory({ limit: 100 });
      expect(page.rows.length).toBe(5);
      // The newest 5 messages should survive (r0..r4).
      const messages = page.rows.map(r => r.message).sort();
      expect(messages).toEqual(["r0", "r1", "r2", "r3", "r4"]);
    } finally {
      delete process.env.WEBHOOK_PURGER_ALERT_HISTORY_MAX_ROWS;
    }
  });

  // Task #1317 — admins can pick the retention window / row cap in-app.
  it("round-trips the in-app history retention + max-row overrides", async () => {
    try {
      const s = await updatePurgerAlertSettings({
        historyRetentionDays: 30,
        historyMaxRows: 250,
      });
      expect(s.historyRetentionDays).toBe(30);
      expect(s.historyMaxRows).toBe(250);
      const reread = await getPurgerAlertSettings();
      expect(reread.historyRetentionDays).toBe(30);
      expect(reread.historyMaxRows).toBe(250);
    } finally {
      await db.execute(sql`
        UPDATE webhook_purger_digest_settings
           SET alert_history_retention_days = NULL,
               alert_history_max_rows = NULL
         WHERE id = 1
      `);
    }
  });

  it("prunes using the in-app retention override, ignoring the env default", async () => {
    try {
      // Settings override of 30 days takes precedence even though the
      // env/hardcoded default is 365.
      await updatePurgerAlertSettings({ historyRetentionDays: 30 });
      const now = new Date();
      const old = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
      const recent = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000);
      for (const ts of [old, old, recent]) {
        await db.execute(sql`
          INSERT INTO webhook_purger_alert_history
            (purger_type, kind, message, recipients_count, sent_at)
          VALUES ('delivery_body', 'stall', 'x', 1, ${ts.toISOString()}::timestamptz)
        `);
      }
      const stats = await pruneOldAlertHistory(now);
      expect(stats.expiredRemoved).toBe(2);
      const page = await listPurgerAlertHistory({ limit: 100 });
      expect(page.rows.length).toBe(1);
    } finally {
      await db.execute(sql`
        UPDATE webhook_purger_digest_settings
           SET alert_history_retention_days = NULL,
               alert_history_max_rows = NULL
         WHERE id = 1
      `);
    }
  });

  it("prunes using the in-app max-row override", async () => {
    try {
      await updatePurgerAlertSettings({ historyMaxRows: 100 });
      const s = await getPurgerAlertSettings();
      expect(s.historyMaxRows).toBe(100);
      const now = new Date();
      // Insert 102 fresh rows; the in-app cap of 100 should trim the 2
      // oldest, leaving exactly 100.
      for (let i = 0; i < 102; i++) {
        const ts = new Date(now.getTime() - i * 60_000);
        await db.execute(sql`
          INSERT INTO webhook_purger_alert_history
            (purger_type, kind, message, recipients_count, sent_at)
          VALUES ('delivery_body', 'stall', ${`o${i}`}, 1, ${ts.toISOString()}::timestamptz)
        `);
      }
      const stats = await pruneOldAlertHistory(now);
      expect(stats.overflowRemoved).toBe(2);
      const page = await listPurgerAlertHistory({ limit: 200 });
      expect(page.rows.length).toBe(100);
    } finally {
      await db.execute(sql`
        UPDATE webhook_purger_digest_settings
           SET alert_history_retention_days = NULL,
               alert_history_max_rows = NULL
         WHERE id = 1
      `);
    }
  });

  it("rejects out-of-range history knobs", async () => {
    await expect(
      updatePurgerAlertSettings({ historyRetentionDays: 0 }),
    ).rejects.toThrow(/historyRetentionDays/);
    await expect(
      updatePurgerAlertSettings({ historyRetentionDays: 4000 }),
    ).rejects.toThrow(/historyRetentionDays/);
    await expect(
      updatePurgerAlertSettings({ historyMaxRows: 10 }),
    ).rejects.toThrow(/historyMaxRows/);
    await expect(
      updatePurgerAlertSettings({ historyMaxRows: 2_000_000 }),
    ).rejects.toThrow(/historyMaxRows/);
  });
});

describe("pruneOldWebhookDeliveries (Task #1303)", () => {
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM webhook_purger_alert_delivery`);
  });

  it("removes rows older than the configured retention window but keeps the latest success and latest error per URL", async () => {
    await updatePurgerAlertSettings({ deliveryRetentionDays: 30 });
    const now = new Date();
    const old = (daysAgo: number) =>
      new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
    const url = "https://hooks.example.com/1";
    // 3 ancient successes, 2 ancient errors, plus 2 recent rows
    const seeds: Array<[string, boolean, number, string]> = [
      [url, true, 200, old(200)],
      [url, true, 200, old(150)],
      [url, true, 201, old(100)], // newest old success → must survive
      [url, false, 500, old(180)],
      [url, false, 502, old(120)], // newest old error → must survive
      [url, true, 200, old(5)],     // recent → survives via cutoff
      [url, false, 503, old(2)],    // recent → survives via cutoff
    ];
    for (const [u, ok, code, ts] of seeds) {
      await db.execute(sql`
        INSERT INTO webhook_purger_alert_delivery
          (url, purger, kind, success, status_code, error, sent_at)
        VALUES (${u}, 'delivery_body', 'stall', ${ok}, ${code}, NULL, ${ts}::timestamptz)
      `);
    }

    const stats = await pruneOldWebhookDeliveries(now);
    // Of the 5 ancient rows, the newest success and newest error per URL
    // must be preserved → only 3 should be removed.
    expect(stats.expiredRemoved).toBe(3);
    expect(stats.overflowRemoved).toBe(0);

    const after = await db.execute(sql`
      SELECT success, status_code, sent_at
        FROM webhook_purger_alert_delivery
       WHERE url = ${url}
       ORDER BY sent_at ASC
    `);
    const rows = (after.rows ?? []) as Array<{ success: boolean; status_code: number }>;
    // 4 rows survive: preserved old success (201), preserved old error (502),
    // recent success (200), recent error (503).
    expect(rows.length).toBe(4);
    const preservedOld = rows.find(r => r.status_code === 201);
    const preservedOldErr = rows.find(r => r.status_code === 502);
    expect(preservedOld?.success).toBe(true);
    expect(preservedOldErr?.success).toBe(false);
  });

  it("rejects out-of-range deliveryRetentionDays via updatePurgerAlertSettings", async () => {
    await expect(
      updatePurgerAlertSettings({ deliveryRetentionDays: 0 }),
    ).rejects.toThrow(/deliveryRetentionDays/);
    await expect(
      updatePurgerAlertSettings({ deliveryRetentionDays: 1000 }),
    ).rejects.toThrow(/deliveryRetentionDays/);
  });

  it("round-trips deliveryRetentionDays via getPurgerAlertSettings", async () => {
    await updatePurgerAlertSettings({ deliveryRetentionDays: 7 });
    const s = await getPurgerAlertSettings();
    expect(s.deliveryRetentionDays).toBe(7);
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

  it("fans transitions out to env-configured Slack + generic webhook URLs (Task #693, all channels configured)", async () => {
    const slackUrl = "https://hooks.slack.com/services/T693/B693/secret";
    const genericUrl = "https://oncall.example.com/__patest__/693-generic";
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = slackUrl;
    process.env["PURGER_ALERT_WEBHOOK_URL"] = genericUrl;

    // Make sure email also delivers so we can assert the commit path
    // saw at least one success.
    sentMail.mockImplementation(async () => true);

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input: Parameters<typeof fetch>[0]) => {
        const url = typeof input === "string" ? input : (input as URL).toString();
        if (url === slackUrl || url === genericUrl) {
          return new Response("ok", { status: 200 });
        }
        throw new Error(`unexpected fetch url ${url}`);
      });

    try {
      await seedDeliveryRun(180, true);
      await seedSharedRun(5, true);

      const r = await tickPurgerAlerts();
      expect(["alerts_sent", "alerts_and_recoveries"]).toContain(r.status);
      expect(r.alertWebhooksSent).toBeGreaterThanOrEqual(2);

      const calledUrls = fetchSpy.mock.calls.map((c) =>
        typeof c[0] === "string" ? c[0] : (c[0] as URL).toString(),
      );
      expect(calledUrls).toContain(slackUrl);
      expect(calledUrls).toContain(genericUrl);

      // State must commit because at least one channel succeeded.
      const state = await listPurgerAlertState();
      const dbState = state.find((s) => s.purgerType === "delivery_body");
      expect(dbState?.state).toBe("alerting");
    } finally {
      fetchSpy.mockRestore();
      delete process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"];
      delete process.env["PURGER_ALERT_WEBHOOK_URL"];
    }
  });

  it("dispatches transitions when only the Slack env URL is configured (Task #693, only Slack)", async () => {
    const slackUrl = "https://hooks.slack.com/services/T693B/B693B/secret";
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = slackUrl;
    delete process.env["PURGER_ALERT_WEBHOOK_URL"];

    sentMail.mockImplementation(async () => true);

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input: Parameters<typeof fetch>[0]) => {
        const url = typeof input === "string" ? input : (input as URL).toString();
        if (url === slackUrl) return new Response("ok", { status: 200 });
        throw new Error(`unexpected fetch url ${url}`);
      });

    try {
      await seedDeliveryRun(180, true);
      await seedSharedRun(5, true);

      const r = await tickPurgerAlerts();
      expect(["alerts_sent", "alerts_and_recoveries"]).toContain(r.status);
      expect(r.alertWebhooksSent).toBeGreaterThanOrEqual(1);

      const calledUrls = fetchSpy.mock.calls.map((c) =>
        typeof c[0] === "string" ? c[0] : (c[0] as URL).toString(),
      );
      expect(calledUrls).toContain(slackUrl);
    } finally {
      fetchSpy.mockRestore();
      delete process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"];
    }
  });

  it("does not commit the transition when every channel fails (Task #693)", async () => {
    const slackUrl = "https://hooks.slack.com/services/T693C/B693C/secret";
    const genericUrl = "https://oncall.example.com/__patest__/693-generic-fail";
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = slackUrl;
    process.env["PURGER_ALERT_WEBHOOK_URL"] = genericUrl;

    // Every email send fails too.
    sentMail.mockImplementation(async () => false);

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("boom", { status: 500 }));

    try {
      await seedDeliveryRun(180, true);
      await seedSharedRun(5, true);

      const r = await tickPurgerAlerts();
      expect(r.status).toBe("send_failed");
      expect(r.transitions).toBe(0);
      expect(r.alertsSent).toBe(0);
      expect(r.alertWebhooksSent).toBe(0);

      // Critical: state must remain healthy so the next tick re-detects
      // the transition and retries delivery on all channels.
      const state = await listPurgerAlertState();
      const dbState = state.find((s) => s.purgerType === "delivery_body");
      expect(dbState?.state).toBe("healthy");
      expect(dbState?.lastAlertSentAt).toBeNull();
    } finally {
      fetchSpy.mockRestore();
      delete process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"];
      delete process.env["PURGER_ALERT_WEBHOOK_URL"];
      sentMail.mockImplementation(async () => true);
    }
  });

  it("invokes pruneOldWebhookDeliveries so the delivery audit log gets trimmed (Task #1346)", async () => {
    // Regression for Task #1303 wiring: the scheduler tick must call
    // pruneOldWebhookDeliveries on every run, not just exercise the
    // alert evaluator. A future refactor could silently drop the call;
    // this test catches that by seeding rows the prune *should* delete
    // and asserting they are gone after a single tick.
    await updatePurgerAlertSettings({ deliveryRetentionDays: 30 });
    await db.execute(sql`DELETE FROM webhook_purger_alert_delivery`);

    const url = `https://hooks.example.com/${TAG}/scheduler-prune`;
    const daysAgoIso = (d: number) =>
      new Date(Date.now() - d * 24 * 60 * 60 * 1000).toISOString();

    // Old rows (outside the 30-day retention window) + one recent row.
    // Within the expired set, the prune preserves the latest success AND
    // the latest error per URL, so only the *older* old success and the
    // *older* old error are eligible for deletion. Distinct status codes
    // let us identify each row in the assertion below.
    const seeds: Array<[boolean, number, number]> = [
      [true,  200, 200], // oldest old success → must be pruned
      [true,  201, 100], // newest old success → preserved (latest success per URL)
      [false, 500, 180], // oldest old error   → must be pruned
      [false, 502, 120], // newest old error   → preserved (latest error per URL)
      [true,  202, 1],   // recent             → preserved (inside retention window)
    ];
    for (const [ok, code, days] of seeds) {
      await db.execute(sql`
        INSERT INTO webhook_purger_alert_delivery
          (url, purger, kind, success, status_code, error, sent_at)
        VALUES (${url}, 'delivery_body', 'stall', ${ok}, ${code}, NULL,
                ${daysAgoIso(days)}::timestamptz)
      `);
    }

    await runPurgerSchedulerTick();

    const after = await db.execute(sql`
      SELECT status_code FROM webhook_purger_alert_delivery
       WHERE url = ${url}
       ORDER BY sent_at ASC
    `);
    const codes = (after.rows ?? []).map(
      (r) => Number((r as { status_code: number | string }).status_code),
    );
    // Proof the prune actually ran from inside the tick: the oldest old
    // success (200) and oldest old error (500) are gone, while the
    // latest old success (201), latest old error (502), and the recent
    // row (202) all survive.
    expect(codes).not.toContain(200);
    expect(codes).not.toContain(500);
    expect(codes).toContain(201);
    expect(codes).toContain(502);
    expect(codes).toContain(202);
    expect(codes.length).toBe(3);
  });
});

describe("postPurgerAlertWebhook — timeout handling (Task #1398)", () => {
  // Task #1364 added a human-readable "Timed out after Ns" string when a
  // webhook POST is aborted on the WEBHOOK_TIMEOUT_MS deadline, instead of
  // the opaque "The operation was aborted" string AbortController hands
  // back. These tests pin that distinction so a future refactor of
  // postPurgerAlertWebhook cannot silently regress it.
  const payload: PurgerAlertWebhookPayload = {
    purger: "delivery_body",
    purgerLabel: "Delivery-body purger",
    kind: "stall",
    status: "alerting",
    message: `${TAG} stalled`,
    since: new Date().toISOString(),
    dashboardUrl: "https://dash.example.com/webhooks",
  };

  it("returns 'Timed out after Ns' when the endpoint never responds before the deadline", async () => {
    const url = `https://slow.example.com/${TAG}/timeout`;
    // A fetch that never resolves on its own — it only rejects when our
    // AbortController deadline fires, mirroring how the real fetch
    // surfaces an aborted request.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        (
          _input: Parameters<typeof fetch>[0],
          init?: Parameters<typeof fetch>[1],
        ) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (signal) {
              signal.addEventListener("abort", () => {
                const err = new Error("The operation was aborted");
                err.name = "AbortError";
                reject(err);
              });
            }
          }),
      );
    // Fake only setTimeout/clearTimeout so we can fast-forward past the
    // 5s deadline without a real wall-clock wait (and without faking the
    // app's setInterval-driven schedulers).
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const resultPromise = postPurgerAlertWebhook(url, payload);
      // Advance past WEBHOOK_TIMEOUT_MS (5s) so the deadline timer fires,
      // aborts the fetch, and the catch block synthesizes the timeout
      // string. advanceTimersByTimeAsync flushes the abort microtask.
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await resultPromise;
      expect(result.ok).toBe(false);
      expect(result.statusCode).toBeNull();
      expect(result.error).toMatch(/^Timed out after \ds$/);
    } finally {
      vi.useRealTimers();
      fetchSpy.mockRestore();
    }
  });

  it("preserves a generic network error verbatim instead of mislabelling it as a timeout", async () => {
    const url = `https://broken.example.com/${TAG}/dnsfail`;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => {
        throw new Error("getaddrinfo ENOTFOUND broken.example.com");
      });
    try {
      const result = await postPurgerAlertWebhook(url, payload);
      expect(result.ok).toBe(false);
      expect(result.statusCode).toBeNull();
      expect(result.error).toBe("getaddrinfo ENOTFOUND broken.example.com");
      // The generic network failure must NOT be dressed up as a timeout.
      expect(result.error).not.toMatch(/^Timed out after/);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
