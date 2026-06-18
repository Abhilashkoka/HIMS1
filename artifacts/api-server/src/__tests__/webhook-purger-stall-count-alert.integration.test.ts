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
  getStallCountAlertState,
  tickStallCountAlert,
  updateStallCountAlertSettings,
} from "../services/webhook-purger-stall-count-alert";
import { listActiveAdminAlerts } from "../services/admin-alerts";

// Must match `ADMIN_ALERT_CODE` in webhook-purger-stall-count-alert.ts —
// the stable code the stall-count alerter upserts/resolves against.
const ADMIN_ALERT_CODE = "webhook.delivery_body.stall_count_24h";

const TAG = `__scatest__${process.pid}`;
const adminEmail = `${TAG.toLowerCase()}-admin@example.com`;
let orgId = 0;
let adminUserId = 0;

// Stash the configured purge interval so gap-based stalls never fire:
// with a huge interval, 2× the interval is never exceeded by our
// minute-spaced seed rows, so the evaluator's stall count equals the
// number of errored ticks exactly — keeping every assertion below
// deterministic regardless of how the seed rows are spaced.
const PURGE_INTERVAL_ENV = "WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS";
let prevPurgeIntervalEnv: string | undefined;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

/** Insert one errored delivery-body purge tick `minAgo` minutes ago. */
async function seedErroredRun(minAgo: number) {
  await pool.query(
    `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - ($1 || ' minutes')::interval, 0, 5, false, $2)`,
    [minAgo, `${TAG}-boom`],
  );
}

/** Insert one successful delivery-body purge tick `minAgo` minutes ago.
 *  Tagged in the `error` column so cleanup only removes this suite's
 *  rows; `getDeliveryBodyPurgeHistory` derives status from `success`, so
 *  a non-NULL error on a successful tick still reads as "ok". */
async function seedOkRun(minAgo: number) {
  await pool.query(
    `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - ($1 || ' minutes')::interval, 1, 5, true, $2)`,
    [minAgo, `${TAG}-ok`],
  );
}

async function clearPurgeRuns() {
  // Drop only rows this suite seeded — both errored (`-boom`) and the
  // tagged success rows (`-ok`) — so we never touch fixtures owned by
  // other suites.
  await pool.query(`DELETE FROM webhook_purge_runs WHERE error = ANY($1::text[])`, [
    [`${TAG}-boom`, `${TAG}-ok`],
  ]);
}

async function resetStallCountState() {
  // getStallCountAlertState() lazily ensures the singleton state table
  // exists, so this is safe even before any tick has run.
  await getStallCountAlertState();
  await db.execute(sql`
    UPDATE webhook_body_purger_stall_count_alert_state
       SET state = 'healthy',
           state_since = NOW(),
           last_count = 0,
           last_threshold = 0,
           last_window_hours = 0,
           last_alert_sent_at = NULL,
           last_recovery_sent_at = NULL,
           updated_at = NOW()
     WHERE id = 1
  `);
}

async function clearStallCountAdminAlert() {
  await db.execute(sql`DELETE FROM admin_alerts WHERE code = ${ADMIN_ALERT_CODE}`);
}

/** Count of alert emails dispatched to this suite's lone recipient. */
function callsToAdmin(): number {
  return sentMail.mock.calls.filter(
    (c) => (c[0] as { to: unknown }).to === adminEmail,
  ).length;
}

function lastSubjects(): string[] {
  return sentMail.mock.calls.map((c) => (c[0] as { subject: string }).subject);
}

async function activeStallAlert() {
  const rows = await listActiveAdminAlerts();
  return rows.find((r) => r.code === ADMIN_ALERT_CODE);
}

beforeAll(async () => {
  // Importing the app triggers webhook bootstrap (creates webhook_purge_runs).
  await import("../app");

  for (let i = 0; i < 30; i++) {
    const r = await db.execute(sql`
      SELECT 1 AS d FROM information_schema.tables WHERE table_name='webhook_purge_runs'
    `);
    if ((r.rows[0] as { d?: number } | undefined)?.d) break;
    await new Promise((res) => setTimeout(res, 100));
  }

  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`.slice(0, 12)}, true) RETURNING id
  `);
  orgId = Number((oa.rows[0] as any).id);

  // Single org_admin with an email so getPurgerDigestRecipients() returns
  // exactly one recipient that this suite owns — lets us assert "exactly
  // one alert email" by counting sends addressed to this address.
  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, is_active)
    VALUES (${orgId}, ${`${TAG}-admin`}, 'x', 'Admin', ${adminEmail}, 'org_admin', true)
    RETURNING id
  `);
  adminUserId = Number((ua.rows[0] as any).id);

  prevPurgeIntervalEnv = process.env[PURGE_INTERVAL_ENV];
  process.env[PURGE_INTERVAL_ENV] = String(1000 * 24 * 60 * 60 * 1000); // 1000 days
});

afterAll(async () => {
  if (prevPurgeIntervalEnv === undefined) {
    delete process.env[PURGE_INTERVAL_ENV];
  } else {
    process.env[PURGE_INTERVAL_ENV] = prevPurgeIntervalEnv;
  }
  await clearPurgeRuns();
  await clearStallCountAdminAlert();
  await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserId}`);
  await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgId}`);
});

beforeEach(async () => {
  sentMail.mockClear();
  await clearPurgeRuns();
  await resetStallCountState();
  await clearStallCountAdminAlert();
  // Deterministic baseline: alerting on >=3 stalls in a 24h window.
  await updateStallCountAlertSettings({
    alertEnabled: true,
    threshold: 3,
    windowHours: 24,
  });
});

describe("tickStallCountAlert — rising edge", () => {
  it("sends exactly one alert and raises one active admin_alerts row on first crossing", async () => {
    // 3 errored ticks within the 24h window == threshold -> alerting.
    await seedErroredRun(30);
    await seedErroredRun(20);
    await seedErroredRun(10);

    const r = await tickStallCountAlert();
    expect(r.status).toBe("alert_sent");
    expect(r.alertSent).toBe(true);
    expect(r.transitioned).toBe(true);
    expect(r.evaluation?.status).toBe("alerting");
    expect(r.evaluation?.stallCount).toBe(3);

    // Exactly one alert email to this suite's lone recipient.
    expect(callsToAdmin()).toBe(1);
    expect(lastSubjects().every((s) => /purger stalled/i.test(s))).toBe(true);

    // Exactly one active admin alert with the stable code + payload.
    const alert = await activeStallAlert();
    expect(alert).toBeDefined();
    expect(alert?.status).toBe("active");
    expect(alert?.payload?.kind).toBe("webhook_purger_stall_count");
    expect(alert?.payload?.stallCount).toBe(3);

    const state = await getStallCountAlertState();
    expect(state.state).toBe("alerting");
    expect(state.lastAlertSentAt).not.toBeNull();
  });
});

describe("tickStallCountAlert — dedup while alerting", () => {
  it("does not re-send on subsequent ticks but refreshes the alert payload", async () => {
    await seedErroredRun(30);
    await seedErroredRun(20);
    await seedErroredRun(10);

    const first = await tickStallCountAlert();
    expect(first.status).toBe("alert_sent");
    expect(callsToAdmin()).toBe(1);
    sentMail.mockClear();

    // A fourth stall lands before the next tick: still over threshold, so
    // no new email — but the in-app alert payload must reflect the new count.
    await seedErroredRun(5);

    const second = await tickStallCountAlert();
    expect(second.status).toBe("no_change");
    expect(second.alertSent).toBe(false);
    expect(second.transitioned).toBe(false);
    expect(second.evaluation?.stallCount).toBe(4);
    expect(sentMail).not.toHaveBeenCalled();

    // Alert row stays active and its payload is refreshed to the new count.
    const alert = await activeStallAlert();
    expect(alert).toBeDefined();
    expect(alert?.status).toBe("active");
    expect(alert?.payload?.stallCount).toBe(4);

    const state = await getStallCountAlertState();
    expect(state.state).toBe("alerting");
    expect(state.lastCount).toBe(4);
  });
});

describe("tickStallCountAlert — falling edge", () => {
  it("sends a recovery email and resolves the admin alert when the count drops below threshold", async () => {
    // 1) Cross the threshold.
    await seedErroredRun(30);
    await seedErroredRun(20);
    await seedErroredRun(10);
    const up = await tickStallCountAlert();
    expect(up.status).toBe("alert_sent");
    expect(await activeStallAlert()).toBeDefined();
    sentMail.mockClear();

    // 2) Drop back below threshold (clear stalls, leave a healthy tick).
    await clearPurgeRuns();
    await seedOkRun(1);

    const down = await tickStallCountAlert();
    expect(down.status).toBe("recovery_sent");
    expect(down.recoverySent).toBe(true);
    expect(down.transitioned).toBe(true);
    expect(down.evaluation?.status).toBe("healthy");

    expect(callsToAdmin()).toBe(1);
    expect(lastSubjects().every((s) => /recovered/i.test(s))).toBe(true);

    // The in-app alert is resolved (no longer active).
    expect(await activeStallAlert()).toBeUndefined();

    const state = await getStallCountAlertState();
    expect(state.state).toBe("healthy");
    expect(state.lastRecoverySentAt).not.toBeNull();
  });
});

describe("tickStallCountAlert — disabled", () => {
  it("sends nothing and creates no admin alert when alerting is turned off", async () => {
    await updateStallCountAlertSettings({ alertEnabled: false });

    await seedErroredRun(30);
    await seedErroredRun(20);
    await seedErroredRun(10);

    const r = await tickStallCountAlert();
    expect(r.status).toBe("disabled");
    expect(r.alertSent).toBe(false);
    expect(r.recoverySent).toBe(false);
    expect(sentMail).not.toHaveBeenCalled();

    // No admin alert row at all.
    expect(await activeStallAlert()).toBeUndefined();
    const row = await db.execute(sql`
      SELECT 1 AS d FROM admin_alerts WHERE code = ${ADMIN_ALERT_CODE}
    `);
    expect(row.rows.length).toBe(0);
  });
});
