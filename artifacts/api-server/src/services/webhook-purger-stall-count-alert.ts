import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "./email";
import {
  getDeliveryBodyPurgeHistory,
  readPurgeIntervalMs,
} from "./public-api/webhooks";
import {
  buildAdminPurgerDigestUrl,
  getPurgerDigestRecipients,
} from "./webhook-purger-digest";
import { resolveAdminAlert, upsertAdminAlert } from "./admin-alerts";

/**
 * Rolling-window stall-count alerting for the delivery-body purger.
 *
 * The existing `webhook-purger-alert` module fires when the purger
 * stops succeeding *right now* (no successful tick within a stall
 * threshold, or N consecutive failed ticks). That catches a fully
 * stuck or crashing purger but it stays quiet for the much more
 * common slow-burn pattern: the purger keeps ticking, most ticks
 * succeed, but a handful of ticks within a 24h window stall —
 * either errored, or a gap > 2× the configured interval — and the
 * unprocessed bodies start to pile up. The Webhooks admin page
 * already surfaces this `stalls24h` count, but admins only see it
 * when they happen to look. This module evaluates the same rolling
 * count every minute (driven from the same scheduler tick as the
 * digest + real-time alerter) and pushes a single email + admin
 * alert when the count crosses a configurable threshold.
 *
 * Dedup: state is persisted in a singleton row in
 * `webhook_body_purger_stall_count_alert_state`. We send exactly one
 * alert email per incident (rising edge from healthy → alerting) and
 * one recovery email when the count drops back below threshold; the
 * matching `admin_alerts` row is upserted (idempotent on `code`)
 * while alerting and resolved on recovery so the bell + email digest
 * share the same signal.
 *
 * Settings live as additional columns on the existing
 * `webhook_purger_digest_settings` singleton row so admins manage
 * all webhook purger observability config from one place.
 */

const DEFAULT_STALL_COUNT_THRESHOLD = 3;
const DEFAULT_STALL_COUNT_WINDOW_HOURS = 24;
const ADMIN_ALERT_CODE = "webhook.delivery_body.stall_count_24h";

let settingsColumnsReady: Promise<void> | null = null;
let stateTableReady: Promise<void> | null = null;

function ensureSettingsColumns(): Promise<void> {
  if (!settingsColumnsReady) {
    settingsColumnsReady = (async () => {
      // The base table exists thanks to webhook-purger-digest's
      // bootstrap, but in tests / migrations our module may run
      // first — create it lazily here too with the same shape so
      // import order between the digest, alert, and stall-count
      // modules doesn't matter.
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_purger_digest_settings (
          id              INTEGER PRIMARY KEY DEFAULT 1,
          enabled         BOOLEAN NOT NULL DEFAULT TRUE,
          hour_of_day     INTEGER NOT NULL DEFAULT 7,
          minute_of_hour  INTEGER NOT NULL DEFAULT 0,
          timezone        TEXT NOT NULL DEFAULT 'UTC',
          last_sent_at    TIMESTAMPTZ,
          last_period_id  TEXT,
          extra_recipients TEXT[] NOT NULL DEFAULT '{}',
          updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT webhook_purger_digest_settings_singleton CHECK (id = 1)
        )
      `);
      await db.execute(sql`
        INSERT INTO webhook_purger_digest_settings (id) VALUES (1)
        ON CONFLICT (id) DO NOTHING
      `);
      // Additive stall-count columns — IF NOT EXISTS lets us re-run.
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS stall_count_alert_enabled BOOLEAN NOT NULL DEFAULT TRUE
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS stall_count_threshold INTEGER NOT NULL DEFAULT ${sql.raw(
            String(DEFAULT_STALL_COUNT_THRESHOLD),
          )}
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS stall_count_window_hours INTEGER NOT NULL DEFAULT ${sql.raw(
            String(DEFAULT_STALL_COUNT_WINDOW_HOURS),
          )}
      `);
    })().catch((err) => {
      settingsColumnsReady = null;
      throw err;
    });
  }
  return settingsColumnsReady;
}

function ensureStateTable(): Promise<void> {
  if (!stateTableReady) {
    stateTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_body_purger_stall_count_alert_state (
          id                     INTEGER PRIMARY KEY DEFAULT 1,
          state                  TEXT NOT NULL DEFAULT 'healthy',
          state_since            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_count             INTEGER NOT NULL DEFAULT 0,
          last_threshold         INTEGER NOT NULL DEFAULT 0,
          last_window_hours      INTEGER NOT NULL DEFAULT 0,
          last_alert_sent_at     TIMESTAMPTZ,
          last_recovery_sent_at  TIMESTAMPTZ,
          updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT webhook_body_purger_stall_count_alert_state_singleton CHECK (id = 1)
        )
      `);
      await db.execute(sql`
        INSERT INTO webhook_body_purger_stall_count_alert_state (id)
        VALUES (1)
        ON CONFLICT (id) DO NOTHING
      `);
    })().catch((err) => {
      stateTableReady = null;
      throw err;
    });
  }
  return stateTableReady;
}

export interface StallCountAlertSettings {
  alertEnabled: boolean;
  threshold: number;
  windowHours: number;
}

interface SettingsRow {
  stall_count_alert_enabled: boolean;
  stall_count_threshold: number | string;
  stall_count_window_hours: number | string;
}

export async function getStallCountAlertSettings(): Promise<StallCountAlertSettings> {
  await ensureSettingsColumns();
  const r = await db.execute(sql`
    SELECT stall_count_alert_enabled,
           stall_count_threshold,
           stall_count_window_hours
      FROM webhook_purger_digest_settings WHERE id = 1
  `);
  const row = r.rows[0] as unknown as SettingsRow | undefined;
  if (!row) {
    return {
      alertEnabled: true,
      threshold: DEFAULT_STALL_COUNT_THRESHOLD,
      windowHours: DEFAULT_STALL_COUNT_WINDOW_HOURS,
    };
  }
  return {
    alertEnabled: !!row.stall_count_alert_enabled,
    threshold: Math.max(
      1,
      Number(row.stall_count_threshold) || DEFAULT_STALL_COUNT_THRESHOLD,
    ),
    windowHours: Math.max(
      1,
      Number(row.stall_count_window_hours) || DEFAULT_STALL_COUNT_WINDOW_HOURS,
    ),
  };
}

export interface StallCountAlertSettingsUpdate {
  alertEnabled?: boolean;
  threshold?: number;
  windowHours?: number;
}

export async function updateStallCountAlertSettings(
  patch: StallCountAlertSettingsUpdate,
): Promise<StallCountAlertSettings> {
  await ensureSettingsColumns();
  const cur = await getStallCountAlertSettings();
  const next: StallCountAlertSettings = {
    alertEnabled:
      patch.alertEnabled !== undefined ? !!patch.alertEnabled : cur.alertEnabled,
    threshold:
      patch.threshold !== undefined ? Number(patch.threshold) : cur.threshold,
    windowHours:
      patch.windowHours !== undefined
        ? Number(patch.windowHours)
        : cur.windowHours,
  };

  if (
    !Number.isInteger(next.threshold) ||
    next.threshold < 1 ||
    next.threshold > 1000
  ) {
    throw new Error("threshold must be an integer between 1 and 1000");
  }
  if (
    !Number.isInteger(next.windowHours) ||
    next.windowHours < 1 ||
    next.windowHours > 7 * 24
  ) {
    throw new Error("windowHours must be an integer between 1 and 168 (7 days)");
  }

  await pool.query(
    `UPDATE webhook_purger_digest_settings
        SET stall_count_alert_enabled = $1,
            stall_count_threshold = $2,
            stall_count_window_hours = $3,
            updated_at = NOW()
      WHERE id = 1`,
    [next.alertEnabled, next.threshold, next.windowHours],
  );
  return await getStallCountAlertSettings();
}

export interface StallCountAlertState {
  state: "healthy" | "alerting";
  stateSince: string;
  lastCount: number;
  lastThreshold: number;
  lastWindowHours: number;
  lastAlertSentAt: string | null;
  lastRecoverySentAt: string | null;
  updatedAt: string;
}

interface DbStateRow {
  state: string;
  state_since: string | Date;
  last_count: number | string;
  last_threshold: number | string;
  last_window_hours: number | string;
  last_alert_sent_at: string | Date | null;
  last_recovery_sent_at: string | Date | null;
  updated_at: string | Date;
}

function rowToState(r: DbStateRow): StallCountAlertState {
  const iso = (v: string | Date | null): string | null =>
    v === null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  return {
    state: r.state === "alerting" ? "alerting" : "healthy",
    stateSince: iso(r.state_since) ?? new Date(0).toISOString(),
    lastCount: Number(r.last_count ?? 0),
    lastThreshold: Number(r.last_threshold ?? 0),
    lastWindowHours: Number(r.last_window_hours ?? 0),
    lastAlertSentAt: iso(r.last_alert_sent_at),
    lastRecoverySentAt: iso(r.last_recovery_sent_at),
    updatedAt: iso(r.updated_at) ?? new Date(0).toISOString(),
  };
}

export async function getStallCountAlertState(): Promise<StallCountAlertState> {
  await ensureStateTable();
  const r = await db.execute(sql`
    SELECT state, state_since, last_count, last_threshold, last_window_hours,
           last_alert_sent_at, last_recovery_sent_at, updated_at
      FROM webhook_body_purger_stall_count_alert_state
     WHERE id = 1
  `);
  const row = r.rows[0] as unknown as DbStateRow | undefined;
  if (!row) {
    const nowIso = new Date(0).toISOString();
    return {
      state: "healthy",
      stateSince: nowIso,
      lastCount: 0,
      lastThreshold: 0,
      lastWindowHours: 0,
      lastAlertSentAt: null,
      lastRecoverySentAt: null,
      updatedAt: nowIso,
    };
  }
  return rowToState(row);
}

/** Tick history shape evaluated against — minimal so the pure
 *  evaluator is decoupled from the storage layer used by the live
 *  scheduler. Mirrors the per-tick rows surfaced by
 *  `getDeliveryBodyPurgeHistory` and `getDeliveryBodyRetentionStats`. */
export interface BodyPurgeTickRecord {
  ranAt: string;
  status: "ok" | "error";
}

export interface StallCountEvaluationInput {
  runs: BodyPurgeTickRecord[];
  /** Configured purger interval; used to detect "gap" stalls
   *  identically to `getDeliveryBodyRetentionStats`. Pass 0 to
   *  disable gap detection (only errored ticks count). */
  purgeIntervalMs: number;
  windowHours: number;
  threshold: number;
  now: Date;
}

export interface StallCountEvaluationResult {
  status: "healthy" | "alerting";
  stallCount: number;
  threshold: number;
  windowHours: number;
  windowFrom: string;
  windowTo: string;
}

/**
 * Pure decision function — given the recent tick history, the
 * resolved purge interval, the rolling window and threshold, returns
 * the stall count and whether the body purger is currently breaching
 * the threshold. A "stall" matches `getDeliveryBodyRetentionStats`'s
 * definition: an errored tick whose `ranAt` falls in the window, OR a
 * gap > 2× the configured interval between successive ticks where the
 * newer tick falls in the window. Sorted internally; callers do not
 * need to pre-sort the input.
 */
export function evaluateStallCount(
  input: StallCountEvaluationInput,
): StallCountEvaluationResult {
  const sortedDesc = [...input.runs]
    .filter((r) => !!r.ranAt && !Number.isNaN(new Date(r.ranAt).getTime()))
    .sort(
      (a, b) => new Date(b.ranAt).getTime() - new Date(a.ranAt).getTime(),
    );

  const windowMs = Math.max(1, input.windowHours) * 60 * 60 * 1000;
  const windowToMs = input.now.getTime();
  const cutoffMs = windowToMs - windowMs;
  const stallGapThreshold = Math.max(input.purgeIntervalMs, 0) * 2;

  let stallCount = 0;
  for (let i = 0; i < sortedDesc.length; i++) {
    const t = sortedDesc[i]!;
    const tMs = new Date(t.ranAt).getTime();
    if (tMs < cutoffMs) break;
    if (t.status === "error") stallCount++;
    const next = sortedDesc[i + 1];
    if (next && stallGapThreshold > 0) {
      const gap = tMs - new Date(next.ranAt).getTime();
      if (gap > stallGapThreshold) stallCount++;
    }
  }

  const threshold = Math.max(1, input.threshold);
  return {
    status: stallCount >= threshold ? "alerting" : "healthy",
    stallCount,
    threshold,
    windowHours: input.windowHours,
    windowFrom: new Date(cutoffMs).toISOString(),
    windowTo: new Date(windowToMs).toISOString(),
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface StallCountAlertRender {
  subject: string;
  text: string;
  html: string;
}

export function renderStallCountAlertEmail(
  result: StallCountEvaluationResult,
  link: string,
): StallCountAlertRender {
  const subject =
    `[HIMS] Webhook delivery-body purger stalled ${result.stallCount} time` +
    `${result.stallCount === 1 ? "" : "s"} in the last ${result.windowHours}h`;
  const text = [
    `Webhook delivery-body purger — repeated stalls detected`,
    ``,
    `The purger has stalled ${result.stallCount} time(s) in the last ${result.windowHours} hours,`,
    `which exceeds the configured alert threshold of ${result.threshold}.`,
    ``,
    `A "stall" is either an errored tick or a gap longer than 2× the configured`,
    `purge interval between successive ticks. Bodies that should have been purged`,
    `may be piling up in the deliveries table — open the Purger Digest to inspect`,
    `the recent tick history and any captured error messages.`,
    ``,
    `Window: ${result.windowFrom} → ${result.windowTo}`,
    ``,
    `Open the Purger Digest: ${link}`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px;color:#B91C1C">Webhook delivery-body purger — repeated stalls</h2>
    <p style="margin:0 0 12px 0">The delivery-body purger has stalled <strong>${result.stallCount}</strong> time${result.stallCount === 1 ? "" : "s"} in the last <strong>${result.windowHours}h</strong>, which exceeds the configured alert threshold of <strong>${result.threshold}</strong>.</p>
    <p style="margin:0 0 12px 0;color:#374151">A &ldquo;stall&rdquo; is either an errored tick or a gap longer than 2&times; the configured purge interval between successive ticks. Bodies that should have been purged may be piling up in the deliveries table. Open the Purger Digest to review recent tick history.</p>
    <table style="border-collapse:collapse;width:100%;max-width:520px">
      <tr><td style="padding:4px 8px;color:#6B7280">Stalls in window</td><td style="padding:4px 8px;font-weight:600">${result.stallCount}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Threshold</td><td style="padding:4px 8px">${result.threshold}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Window</td><td style="padding:4px 8px">${result.windowHours}h</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Window from</td><td style="padding:4px 8px">${escapeHtml(result.windowFrom)}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Window to</td><td style="padding:4px 8px">${escapeHtml(result.windowTo)}</td></tr>
    </table>
    <p style="margin-top:16px"><a href="${escapeHtml(link)}" style="color:#2563EB">Open the Purger Digest &rarr;</a></p>
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">
      You are receiving this because you are listed as an org admin, finance lead, or alert recipient for HIMS webhook purger alerts. Configure thresholds in Administration &rsaquo; Purger Digest.
    </p>
  </div>`;
  return { subject, text, html };
}

export function renderStallCountRecoveryEmail(
  result: StallCountEvaluationResult,
  link: string,
  recoveredAt: Date,
): StallCountAlertRender {
  const ts = recoveredAt.toISOString();
  const subject = `[HIMS] Webhook delivery-body purger recovered — stall count back below threshold`;
  const text = [
    `Webhook delivery-body purger — recovered`,
    ``,
    `The rolling stall count has dropped to ${result.stallCount} (threshold ${result.threshold})`,
    `for the last ${result.windowHours} hours as of ${ts}.`,
    ``,
    `Open the Purger Digest: ${link}`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px;color:#047857">Webhook delivery-body purger recovered</h2>
    <p style="margin:0 0 12px 0">The rolling stall count has dropped to <strong>${result.stallCount}</strong> (threshold <strong>${result.threshold}</strong>) for the last <strong>${result.windowHours}h</strong> as of ${escapeHtml(ts)}.</p>
    <p style="margin-top:16px"><a href="${escapeHtml(link)}" style="color:#2563EB">Open the Purger Digest &rarr;</a></p>
  </div>`;
  return { subject, text, html };
}

async function sendToRecipients(
  recipients: string[],
  msg: StallCountAlertRender,
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  // Per-recipient send so an alert addressed to ops never leaks every
  // other admin's email in the To header — matches the existing
  // per-recipient send pattern in webhook-purger-alert.ts.
  for (const r of recipients) {
    const ok = await sendMail({
      to: r,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
    });
    if (ok) sent += 1;
    else failed += 1;
  }
  return { sent, failed };
}

async function recordTransition(
  state: "healthy" | "alerting",
  stallCount: number,
  threshold: number,
  windowHours: number,
  whenAlerted: Date | null,
  whenRecovered: Date | null,
  stateSince: Date,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO webhook_body_purger_stall_count_alert_state
      (id, state, state_since, last_count, last_threshold, last_window_hours,
       last_alert_sent_at, last_recovery_sent_at, updated_at)
    VALUES
      (1, ${state}, ${stateSince.toISOString()}::timestamptz,
       ${stallCount}, ${threshold}, ${windowHours},
       ${whenAlerted ? whenAlerted.toISOString() : null}::timestamptz,
       ${whenRecovered ? whenRecovered.toISOString() : null}::timestamptz,
       NOW())
    ON CONFLICT (id) DO UPDATE
      SET state = EXCLUDED.state,
          state_since = EXCLUDED.state_since,
          last_count = EXCLUDED.last_count,
          last_threshold = EXCLUDED.last_threshold,
          last_window_hours = EXCLUDED.last_window_hours,
          last_alert_sent_at = COALESCE(EXCLUDED.last_alert_sent_at, webhook_body_purger_stall_count_alert_state.last_alert_sent_at),
          last_recovery_sent_at = COALESCE(EXCLUDED.last_recovery_sent_at, webhook_body_purger_stall_count_alert_state.last_recovery_sent_at),
          updated_at = NOW()
  `);
}

export type StallCountTickStatus =
  | "disabled"
  | "no_change"
  | "alert_sent"
  | "recovery_sent"
  | "skipped_no_recipients"
  | "skipped_email_disabled"
  | "send_failed";

export interface StallCountTickResult {
  status: StallCountTickStatus;
  evaluation: StallCountEvaluationResult | null;
  alertSent: boolean;
  recoverySent: boolean;
  transitioned: boolean;
}

/**
 * Single tick of the stall-count alerter — evaluates the rolling
 * window against the configured threshold, transitions the persisted
 * state machine, and sends exactly one alert (rising edge) or
 * recovery (falling edge) email per incident. Designed to run from
 * the same per-minute scheduler tick as the digest + real-time
 * alerter.
 */
export async function tickStallCountAlert(
  now: Date = new Date(),
): Promise<StallCountTickResult> {
  await ensureSettingsColumns();
  await ensureStateTable();

  const settings = await getStallCountAlertSettings();
  if (!settings.alertEnabled) {
    return {
      status: "disabled",
      evaluation: null,
      alertSent: false,
      recoverySent: false,
      transitioned: false,
    };
  }

  // Pull enough history to cover the full window with a safety
  // margin. Bodies that need to be in the count must have a tick row
  // in this slice, so we conservatively assume one tick per minute
  // (the production cadence) plus headroom; the public history API
  // already caps the result so this only ever asks for what the
  // table actually holds.
  const limit = Math.min(
    1000,
    Math.max(50, Math.ceil(settings.windowHours * 60 * 1.5)),
  );
  const history = await getDeliveryBodyPurgeHistory({ limit });
  const purgeIntervalMs = readPurgeIntervalMs();
  const evaluation = evaluateStallCount({
    runs: history.runs.map((r) => ({ ranAt: r.ranAt, status: r.status })),
    purgeIntervalMs,
    windowHours: settings.windowHours,
    threshold: settings.threshold,
    now,
  });

  const cur = await getStallCountAlertState();
  const wasAlerting = cur.state === "alerting";
  const isAlerting = evaluation.status === "alerting";

  // No transition: just refresh the persisted snapshot so the UI /
  // diagnostics endpoint shows the latest count without stale data.
  if (wasAlerting === isAlerting) {
    await recordTransition(
      cur.state,
      evaluation.stallCount,
      evaluation.threshold,
      evaluation.windowHours,
      null,
      null,
      cur.state === evaluation.status
        ? new Date(cur.stateSince)
        : now,
    );
    // While alerting, keep the admin_alerts row's `last_seen_at`
    // fresh and its payload up to date. `upsertAdminAlert` is
    // idempotent on `code`, so this does NOT trigger a duplicate
    // email or notification — it only refreshes the bell entry.
    if (isAlerting) {
      await upsertAdminAlert({
        code: ADMIN_ALERT_CODE,
        title: `Webhook delivery-body purger stalled ${evaluation.stallCount}× in the last ${evaluation.windowHours}h`,
        severity: "warning",
        payload: {
          kind: "webhook_purger_stall_count",
          purger: "delivery_body",
          stallCount: evaluation.stallCount,
          threshold: evaluation.threshold,
          windowHours: evaluation.windowHours,
          windowFrom: evaluation.windowFrom,
          windowTo: evaluation.windowTo,
        },
        orgId: null,
      });
    }
    return {
      status: "no_change",
      evaluation,
      alertSent: false,
      recoverySent: false,
      transitioned: false,
    };
  }

  // Transition path — rising or falling edge.
  //
  // The in-app signal (admin_alerts upsert / resolve) is intentionally
  // raised BEFORE we check SMTP / recipient configuration. Email is a
  // best-effort secondary channel; the bell + admin-alert digest
  // should still surface the incident even when SMTP is misconfigured
  // or no recipients are listed. Both calls are idempotent on the
  // alert `code`, so retrying them on every tick costs nothing.
  if (isAlerting) {
    await upsertAdminAlert({
      code: ADMIN_ALERT_CODE,
      title: `Webhook delivery-body purger stalled ${evaluation.stallCount}× in the last ${evaluation.windowHours}h`,
      severity: "warning",
      payload: {
        kind: "webhook_purger_stall_count",
        purger: "delivery_body",
        stallCount: evaluation.stallCount,
        threshold: evaluation.threshold,
        windowHours: evaluation.windowHours,
        windowFrom: evaluation.windowFrom,
        windowTo: evaluation.windowTo,
      },
      orgId: null,
    });
  } else {
    await resolveAdminAlert(ADMIN_ALERT_CODE);
  }

  const recipients = await getPurgerDigestRecipients();
  if (recipients.length === 0) {
    // Email is skipped, but the in-app alert above already fired so
    // admins can still see the incident in the bell / next admin-alert
    // digest. Persisted email-channel state is left alone so the next
    // tick retries email delivery once recipients are configured —
    // mirrors the retry-on-config-fix semantics of
    // webhook-purger-alert.tickPurgerAlerts.
    return {
      status: "skipped_no_recipients",
      evaluation,
      alertSent: false,
      recoverySent: false,
      transitioned: false,
    };
  }
  if (!isEmailConfigured()) {
    return {
      status: "skipped_email_disabled",
      evaluation,
      alertSent: false,
      recoverySent: false,
      transitioned: false,
    };
  }

  const link = buildAdminPurgerDigestUrl();

  if (isAlerting) {
    const msg = renderStallCountAlertEmail(evaluation, link);
    const r = await sendToRecipients(recipients, msg);
    if (r.sent === 0) {
      // Leave persisted email state alone so the next tick retries
      // delivery. The in-app alert is already raised regardless.
      return {
        status: "send_failed",
        evaluation,
        alertSent: false,
        recoverySent: false,
        transitioned: false,
      };
    }
    await recordTransition(
      "alerting",
      evaluation.stallCount,
      evaluation.threshold,
      evaluation.windowHours,
      now,
      null,
      now,
    );
    return {
      status: "alert_sent",
      evaluation,
      alertSent: true,
      recoverySent: false,
      transitioned: true,
    };
  }

  // Falling edge — recover. The in-app alert was already resolved
  // above; we only need to send the recovery email and flip persisted
  // state once that succeeds.
  const msg = renderStallCountRecoveryEmail(evaluation, link, now);
  const r = await sendToRecipients(recipients, msg);
  if (r.sent === 0) {
    return {
      status: "send_failed",
      evaluation,
      alertSent: false,
      recoverySent: false,
      transitioned: false,
    };
  }
  await recordTransition(
    "healthy",
    evaluation.stallCount,
    evaluation.threshold,
    evaluation.windowHours,
    null,
    now,
    now,
  );
  return {
    status: "recovery_sent",
    evaluation,
    alertSent: false,
    recoverySent: true,
    transitioned: true,
  };
}
