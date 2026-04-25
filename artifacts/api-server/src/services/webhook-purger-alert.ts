import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "./email";
import { getDeliveryBodyPurgeHistory } from "./public-api/webhooks";
import { getSharedViewEventsPurgeHistory } from "./public-api/saved-views";
import {
  buildWebhooksPageUrl,
  getPurgerDigestRecipients,
} from "./webhook-purger-digest";

/**
 * Real-time alerting for the webhook purgers.
 *
 * The daily purger digest catches slow-burn problems, but a stuck or
 * crashing purger could go unnoticed for nearly 24 hours before that
 * digest fires. This module evaluates the latest purger tick history
 * every minute (driven from the same scheduler tick as the digest) and
 * fires an email alert when either:
 *
 *   - No successful tick has been recorded for one of the purgers within
 *     the configured "stall" threshold (in minutes), OR
 *   - The N most recent ticks for one of the purgers were all failures.
 *
 * State is persisted in `webhook_purger_alert_state` (one row per purger
 * type). Once a purger is "alerting" we do not re-send the same alert
 * every minute — operators get exactly one alert email per stall
 * incident per purger, and exactly one "recovered" email when the
 * purger ticks successfully again. The same incident can flip back to
 * alerting after recovery, which fires a fresh alert.
 *
 * Settings (threshold, consecutive-failure count, extra recipients,
 * enable flag) live as additional columns on the existing
 * `webhook_purger_digest_settings` singleton row so admins manage all
 * purger observability config from one tab.
 */

export type PurgerType = "delivery_body" | "shared_view_events";

const PURGER_TYPES: PurgerType[] = ["delivery_body", "shared_view_events"];

const PURGER_LABELS: Record<PurgerType, string> = {
  delivery_body: "Delivery-body purger",
  shared_view_events: "Shared-view-events purger",
};

const DEFAULT_STALL_MINUTES = 180;
const DEFAULT_CONSECUTIVE_FAILURES = 3;

let alertColumnsReady: Promise<void> | null = null;
let alertStateTableReady: Promise<void> | null = null;

/** Settings table is created by `webhook-purger-digest`; we only add
 *  the alert-specific columns here so both modules can co-evolve safely
 *  even if their bootstrap order swaps. */
function ensureAlertColumns(): Promise<void> {
  if (!alertColumnsReady) {
    alertColumnsReady = (async () => {
      // The base table exists thanks to webhook-purger-digest's bootstrap,
      // but in tests / migrations our module may run first — create it
      // lazily here too with the same shape as the digest module to keep
      // the two safe to import in any order.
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
      // Additive alert columns — IF NOT EXISTS lets us re-run safely.
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_enabled BOOLEAN NOT NULL DEFAULT TRUE
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_stall_minutes INTEGER NOT NULL DEFAULT ${sql.raw(
            String(DEFAULT_STALL_MINUTES),
          )}
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_consecutive_failures INTEGER NOT NULL DEFAULT ${sql.raw(
            String(DEFAULT_CONSECUTIVE_FAILURES),
          )}
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_extra_recipients TEXT[] NOT NULL DEFAULT '{}'
      `);
    })().catch((err) => {
      alertColumnsReady = null;
      throw err;
    });
  }
  return alertColumnsReady;
}

function ensureAlertStateTable(): Promise<void> {
  if (!alertStateTableReady) {
    alertStateTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_purger_alert_state (
          purger_type            TEXT PRIMARY KEY,
          state                  TEXT NOT NULL DEFAULT 'healthy',
          state_since            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_kind              TEXT,
          last_message           TEXT,
          last_alert_sent_at     TIMESTAMPTZ,
          last_recovery_sent_at  TIMESTAMPTZ,
          updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      // Seed a healthy row per purger type so the UI always has
      // something to render even before the first tick.
      for (const t of PURGER_TYPES) {
        await db.execute(sql`
          INSERT INTO webhook_purger_alert_state (purger_type)
          VALUES (${t})
          ON CONFLICT (purger_type) DO NOTHING
        `);
      }
    })().catch((err) => {
      alertStateTableReady = null;
      throw err;
    });
  }
  return alertStateTableReady;
}

export interface PurgerAlertSettings {
  alertEnabled: boolean;
  stallMinutes: number;
  consecutiveFailures: number;
  extraRecipients: string[];
}

interface AlertSettingsRow {
  alert_enabled: boolean;
  alert_stall_minutes: number;
  alert_consecutive_failures: number;
  alert_extra_recipients: string[] | null;
}

function normalizeRecipients(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out = new Set<string>();
  for (const v of input) {
    if (typeof v !== "string") continue;
    const trimmed = v.trim().toLowerCase();
    if (trimmed && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      out.add(trimmed);
    }
  }
  return [...out].sort();
}

export async function getPurgerAlertSettings(): Promise<PurgerAlertSettings> {
  await ensureAlertColumns();
  const r = await db.execute(sql`
    SELECT alert_enabled, alert_stall_minutes, alert_consecutive_failures,
           alert_extra_recipients
      FROM webhook_purger_digest_settings WHERE id = 1
  `);
  const row = r.rows[0] as unknown as AlertSettingsRow | undefined;
  if (!row) {
    return {
      alertEnabled: true,
      stallMinutes: DEFAULT_STALL_MINUTES,
      consecutiveFailures: DEFAULT_CONSECUTIVE_FAILURES,
      extraRecipients: [],
    };
  }
  return {
    alertEnabled: !!row.alert_enabled,
    stallMinutes: Math.max(1, Number(row.alert_stall_minutes) || DEFAULT_STALL_MINUTES),
    consecutiveFailures: Math.max(
      1,
      Number(row.alert_consecutive_failures) || DEFAULT_CONSECUTIVE_FAILURES,
    ),
    extraRecipients: normalizeRecipients(row.alert_extra_recipients),
  };
}

export interface PurgerAlertSettingsUpdate {
  alertEnabled?: boolean;
  stallMinutes?: number;
  consecutiveFailures?: number;
  extraRecipients?: string[];
}

export async function updatePurgerAlertSettings(
  patch: PurgerAlertSettingsUpdate,
): Promise<PurgerAlertSettings> {
  await ensureAlertColumns();
  const cur = await getPurgerAlertSettings();
  const next: PurgerAlertSettings = {
    alertEnabled:
      patch.alertEnabled !== undefined ? !!patch.alertEnabled : cur.alertEnabled,
    stallMinutes:
      patch.stallMinutes !== undefined ? Number(patch.stallMinutes) : cur.stallMinutes,
    consecutiveFailures:
      patch.consecutiveFailures !== undefined
        ? Number(patch.consecutiveFailures)
        : cur.consecutiveFailures,
    extraRecipients:
      patch.extraRecipients !== undefined
        ? normalizeRecipients(patch.extraRecipients)
        : cur.extraRecipients,
  };

  if (
    !Number.isInteger(next.stallMinutes) ||
    next.stallMinutes < 1 ||
    next.stallMinutes > 7 * 24 * 60
  ) {
    throw new Error("stallMinutes must be an integer between 1 and 10080 (7 days)");
  }
  if (
    !Number.isInteger(next.consecutiveFailures) ||
    next.consecutiveFailures < 1 ||
    next.consecutiveFailures > 100
  ) {
    throw new Error("consecutiveFailures must be an integer between 1 and 100");
  }

  await pool.query(
    `UPDATE webhook_purger_digest_settings
        SET alert_enabled = $1,
            alert_stall_minutes = $2,
            alert_consecutive_failures = $3,
            alert_extra_recipients = $4::text[],
            updated_at = NOW()
      WHERE id = 1`,
    [
      next.alertEnabled,
      next.stallMinutes,
      next.consecutiveFailures,
      next.extraRecipients,
    ],
  );
  return await getPurgerAlertSettings();
}

export interface PurgerAlertStateRow {
  purgerType: PurgerType;
  state: "healthy" | "alerting";
  stateSince: string;
  lastKind: "stall" | "consecutive_failures" | null;
  lastMessage: string | null;
  lastAlertSentAt: string | null;
  lastRecoverySentAt: string | null;
  updatedAt: string;
}

interface DbStateRow {
  purger_type: string;
  state: string;
  state_since: string | Date;
  last_kind: string | null;
  last_message: string | null;
  last_alert_sent_at: string | Date | null;
  last_recovery_sent_at: string | Date | null;
  updated_at: string | Date;
}

function rowToState(r: DbStateRow): PurgerAlertStateRow {
  const iso = (v: string | Date | null): string | null =>
    v === null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  return {
    purgerType: r.purger_type as PurgerType,
    state: r.state === "alerting" ? "alerting" : "healthy",
    stateSince: iso(r.state_since) ?? new Date(0).toISOString(),
    lastKind:
      r.last_kind === "stall" || r.last_kind === "consecutive_failures"
        ? r.last_kind
        : null,
    lastMessage: r.last_message,
    lastAlertSentAt: iso(r.last_alert_sent_at),
    lastRecoverySentAt: iso(r.last_recovery_sent_at),
    updatedAt: iso(r.updated_at) ?? new Date(0).toISOString(),
  };
}

export async function listPurgerAlertState(): Promise<PurgerAlertStateRow[]> {
  await ensureAlertStateTable();
  const r = await db.execute(sql`
    SELECT purger_type, state, state_since, last_kind, last_message,
           last_alert_sent_at, last_recovery_sent_at, updated_at
      FROM webhook_purger_alert_state
     ORDER BY purger_type
  `);
  return r.rows.map((row) => rowToState(row as unknown as DbStateRow));
}

/** Tick history shape we evaluate against — minimal so callers can map
 *  rows from either purger's history table without the full payload. */
export interface PurgerTickRecord {
  ranAt: string;
  success: boolean;
}

export interface PurgerEvaluationInput {
  purgerType: PurgerType;
  runs: PurgerTickRecord[];
  stallMinutes: number;
  consecutiveFailures: number;
  now: Date;
}

export interface PurgerEvaluationResult {
  purgerType: PurgerType;
  status: "healthy" | "alerting";
  kind: "stall" | "consecutive_failures" | null;
  message: string;
  /** Most recent successful tick we found in history, or null. */
  lastSuccessAt: string | null;
  /** Most recent tick of any kind, or null if history is empty. */
  lastTickAt: string | null;
  consecutiveFailureCount: number;
}

/**
 * Pure decision function — given a purger's recent tick history, the
 * thresholds, and the current time, decides whether the purger is
 * currently alerting and (if so) why. Sorted internally; callers do not
 * need to pre-sort the input.
 */
export function evaluatePurgerAlerts(
  input: PurgerEvaluationInput,
): PurgerEvaluationResult {
  const sortedDesc = [...input.runs]
    .filter((r) => !!r.ranAt && !Number.isNaN(new Date(r.ranAt).getTime()))
    .sort(
      (a, b) => new Date(b.ranAt).getTime() - new Date(a.ranAt).getTime(),
    );

  const newest = sortedDesc[0];
  const lastSuccess = sortedDesc.find((r) => r.success);
  const stallMs = Math.max(1, input.stallMinutes) * 60_000;
  const nowMs = input.now.getTime();

  let consecutiveFailureCount = 0;
  for (const r of sortedDesc) {
    if (!r.success) consecutiveFailureCount += 1;
    else break;
  }

  // No history at all → treat as healthy (no signal). The scheduler will
  // re-evaluate every minute and fire as soon as the first tick lands.
  if (!newest) {
    return {
      purgerType: input.purgerType,
      status: "healthy",
      kind: null,
      message: "No purger ticks recorded yet.",
      lastSuccessAt: null,
      lastTickAt: null,
      consecutiveFailureCount: 0,
    };
  }

  const newestMs = new Date(newest.ranAt).getTime();
  const lastSuccessAt = lastSuccess ? lastSuccess.ranAt : null;
  const lastSuccessMs = lastSuccess ? new Date(lastSuccess.ranAt).getTime() : null;
  const minutesSinceNewest = Math.floor((nowMs - newestMs) / 60_000);
  const minutesSinceSuccess =
    lastSuccessMs === null
      ? Infinity
      : Math.floor((nowMs - lastSuccessMs) / 60_000);

  // "Stall" = no successful tick within the threshold. We also treat a
  // process whose newest tick (success or failure) is older than the
  // threshold as stalled — that catches a fully crashed scheduler that
  // is no longer ticking at all. If we have ticks but none have ever
  // succeeded, we let the consecutive-failures rule decide rather than
  // firing stall on the very first failed tick after history reset.
  const stalled =
    nowMs - newestMs > stallMs ||
    (lastSuccessMs !== null && nowMs - lastSuccessMs > stallMs);

  const failureBurst =
    consecutiveFailureCount >= Math.max(1, input.consecutiveFailures);

  if (!stalled && !failureBurst) {
    return {
      purgerType: input.purgerType,
      status: "healthy",
      kind: null,
      message: "Purger is ticking successfully.",
      lastSuccessAt,
      lastTickAt: newest.ranAt,
      consecutiveFailureCount,
    };
  }

  // Prefer the more severe / informative signal. "Stall" wins when both
  // are true since it captures "we are not making progress" regardless
  // of why; "consecutive_failures" is reported on its own otherwise.
  const kind: "stall" | "consecutive_failures" = stalled
    ? "stall"
    : "consecutive_failures";

  let message: string;
  if (kind === "stall") {
    if (lastSuccessMs === null) {
      message = `${PURGER_LABELS[input.purgerType]} has not recorded a successful tick in the last ${input.stallMinutes} min (newest tick ${minutesSinceNewest} min ago).`;
    } else {
      message = `${PURGER_LABELS[input.purgerType]} last succeeded ${minutesSinceSuccess} min ago — exceeds the ${input.stallMinutes}-min stall threshold.`;
    }
  } else {
    message = `${PURGER_LABELS[input.purgerType]} has failed ${consecutiveFailureCount} consecutive ticks (threshold ${input.consecutiveFailures}).`;
  }

  return {
    purgerType: input.purgerType,
    status: "alerting",
    kind,
    message,
    lastSuccessAt,
    lastTickAt: newest.ranAt,
    consecutiveFailureCount,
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

export interface PurgerAlertRender {
  subject: string;
  text: string;
  html: string;
}

export function renderPurgerAlertEmail(
  result: PurgerEvaluationResult,
  link: string,
): PurgerAlertRender {
  const label = PURGER_LABELS[result.purgerType];
  const subject = `[HIMS] Purger alert: ${label} ${
    result.kind === "stall" ? "has stalled" : "is failing repeatedly"
  }`;
  const text = [
    `${label} alert`,
    ``,
    result.message,
    ``,
    `Last successful tick: ${result.lastSuccessAt ?? "(none in history)"}`,
    `Most recent tick:     ${result.lastTickAt ?? "(none in history)"}`,
    `Consecutive failures: ${result.consecutiveFailureCount}`,
    ``,
    `Open the Webhooks page for live charts and the failure error column: ${link}`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px;color:#B91C1C">Webhook purger alert</h2>
    <p style="margin:0 0 12px 0">${escapeHtml(result.message)}</p>
    <table style="border-collapse:collapse;width:100%;max-width:520px">
      <tr><td style="padding:4px 8px;color:#6B7280">Purger</td><td style="padding:4px 8px;font-weight:600">${escapeHtml(label)}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Alert reason</td><td style="padding:4px 8px;font-weight:600">${escapeHtml(result.kind === "stall" ? "Stall (no recent successful tick)" : "Consecutive failed ticks")}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Last successful tick</td><td style="padding:4px 8px">${escapeHtml(result.lastSuccessAt ?? "(none in history)")}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Most recent tick</td><td style="padding:4px 8px">${escapeHtml(result.lastTickAt ?? "(none in history)")}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Consecutive failures</td><td style="padding:4px 8px;font-weight:600">${result.consecutiveFailureCount}</td></tr>
    </table>
    <p style="margin-top:16px"><a href="${escapeHtml(link)}" style="color:#2563EB">Open the Webhooks page &rarr;</a></p>
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">
      You are receiving this because you are listed as an org admin, finance lead, or alert recipient for HIMS webhook purger alerts. Configure thresholds in Administration &rsaquo; Purger Digest.
    </p>
  </div>`;
  return { subject, text, html };
}

export function renderPurgerRecoveryEmail(
  purgerType: PurgerType,
  link: string,
  recoveredAt: Date,
): PurgerAlertRender {
  const label = PURGER_LABELS[purgerType];
  const subject = `[HIMS] Purger recovered: ${label} is healthy again`;
  const ts = recoveredAt.toISOString();
  const text = [
    `${label} has recovered.`,
    ``,
    `It just recorded a successful tick at ${ts} after previously breaching the alert threshold.`,
    ``,
    `Open the Webhooks page: ${link}`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px;color:#047857">Webhook purger recovered</h2>
    <p style="margin:0 0 12px 0">${escapeHtml(label)} just recorded a successful tick at ${escapeHtml(ts)} after previously breaching the alert threshold.</p>
    <p style="margin-top:16px"><a href="${escapeHtml(link)}" style="color:#2563EB">Open the Webhooks page &rarr;</a></p>
  </div>`;
  return { subject, text, html };
}

export type PurgerAlertTickStatus =
  | "disabled"
  | "no_changes"
  | "alerts_sent"
  | "recoveries_sent"
  | "alerts_and_recoveries"
  | "skipped_no_recipients"
  | "skipped_email_disabled"
  | "send_failed";

export interface PurgerAlertTickResult {
  status: PurgerAlertTickStatus;
  /** Per-purger evaluation snapshot for diagnostics / tests. */
  evaluations: PurgerEvaluationResult[];
  /** Total alert emails delivered (per-recipient, per-purger). */
  alertsSent: number;
  /** Total recovery emails delivered. */
  recoveriesSent: number;
  /** Number of purgers whose state transitioned this tick. */
  transitions: number;
}

async function loadHistoryFor(
  purgerType: PurgerType,
  consecutiveFailures: number,
): Promise<PurgerTickRecord[]> {
  // We must be able to see at least `consecutiveFailures` rows to evaluate
  // the "N consecutive failures" rule (ceiling 100 per the settings schema),
  // plus a small buffer so we can also locate the most recent successful tick
  // for the stall calculation.
  const limit = Math.max(50, Math.min(200, consecutiveFailures + 20));
  if (purgerType === "delivery_body") {
    const h = await getDeliveryBodyPurgeHistory({ limit });
    return h.runs.map((r) => ({ ranAt: r.ranAt, success: r.success !== false }));
  }
  const h = await getSharedViewEventsPurgeHistory({ limit });
  return h.runs.map((r) => ({ ranAt: r.ranAt, success: r.status !== "error" }));
}

async function recordTransition(
  purgerType: PurgerType,
  state: "healthy" | "alerting",
  kind: "stall" | "consecutive_failures" | null,
  message: string | null,
  whenAlerted: Date | null,
  whenRecovered: Date | null,
  stateSince: Date,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO webhook_purger_alert_state
      (purger_type, state, state_since, last_kind, last_message,
       last_alert_sent_at, last_recovery_sent_at, updated_at)
    VALUES
      (${purgerType}, ${state}, ${stateSince.toISOString()}::timestamptz,
       ${kind}, ${message},
       ${whenAlerted ? whenAlerted.toISOString() : null}::timestamptz,
       ${whenRecovered ? whenRecovered.toISOString() : null}::timestamptz,
       NOW())
    ON CONFLICT (purger_type) DO UPDATE
      SET state = EXCLUDED.state,
          state_since = EXCLUDED.state_since,
          last_kind = EXCLUDED.last_kind,
          last_message = EXCLUDED.last_message,
          last_alert_sent_at = COALESCE(EXCLUDED.last_alert_sent_at, webhook_purger_alert_state.last_alert_sent_at),
          last_recovery_sent_at = COALESCE(EXCLUDED.last_recovery_sent_at, webhook_purger_alert_state.last_recovery_sent_at),
          updated_at = NOW()
  `);
}

async function loadStateMap(): Promise<Map<PurgerType, PurgerAlertStateRow>> {
  const rows = await listPurgerAlertState();
  const m = new Map<PurgerType, PurgerAlertStateRow>();
  for (const r of rows) m.set(r.purgerType, r);
  return m;
}

async function sendToRecipients(
  recipients: string[],
  msg: PurgerAlertRender,
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  // Per-recipient send so an alert addressed to ops never leaks every
  // other admin's email in the To header — the purger is org-wide infra
  // and the recipient list crosses tenants.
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

export async function tickPurgerAlerts(
  now: Date = new Date(),
): Promise<PurgerAlertTickResult> {
  await ensureAlertColumns();
  await ensureAlertStateTable();

  const settings = await getPurgerAlertSettings();
  if (!settings.alertEnabled) {
    return {
      status: "disabled",
      evaluations: [],
      alertsSent: 0,
      recoveriesSent: 0,
      transitions: 0,
    };
  }

  const evaluations: PurgerEvaluationResult[] = [];
  for (const t of PURGER_TYPES) {
    const runs = await loadHistoryFor(t, settings.consecutiveFailures);
    evaluations.push(
      evaluatePurgerAlerts({
        purgerType: t,
        runs,
        stallMinutes: settings.stallMinutes,
        consecutiveFailures: settings.consecutiveFailures,
        now,
      }),
    );
  }

  const stateMap = await loadStateMap();
  const transitionsToAlert: PurgerEvaluationResult[] = [];
  const transitionsToRecovered: PurgerEvaluationResult[] = [];
  for (const ev of evaluations) {
    const cur = stateMap.get(ev.purgerType);
    const wasAlerting = cur?.state === "alerting";
    if (ev.status === "alerting" && !wasAlerting) {
      transitionsToAlert.push(ev);
    } else if (ev.status === "healthy" && wasAlerting) {
      transitionsToRecovered.push(ev);
    }
  }

  if (
    transitionsToAlert.length === 0 &&
    transitionsToRecovered.length === 0
  ) {
    // Even on no transition, refresh state-since / last_message so the
    // UI shows the latest evaluation. Cheap and avoids stale UI.
    for (const ev of evaluations) {
      const cur = stateMap.get(ev.purgerType);
      const stateSince = cur?.state === ev.status
        ? new Date(cur.stateSince)
        : now;
      await recordTransition(
        ev.purgerType,
        ev.status,
        ev.kind,
        ev.message,
        null,
        null,
        stateSince,
      );
    }
    return {
      status: "no_changes",
      evaluations,
      alertsSent: 0,
      recoveriesSent: 0,
      transitions: 0,
    };
  }

  const recipients = await getPurgerDigestRecipients(settings.extraRecipients);
  if (recipients.length === 0) {
    // Do NOT commit the transition — once the admin adds recipients
    // the next minute's tick will re-detect the transition and finally
    // send the alert/recovery. Operationally this means an incident
    // that occurred while no one was on the recipient list still gets
    // notified the moment a recipient is configured.
    return {
      status: "skipped_no_recipients",
      evaluations,
      alertsSent: 0,
      recoveriesSent: 0,
      transitions: 0,
    };
  }

  if (!isEmailConfigured()) {
    // Same retry-on-config-fix semantics as the no_recipients branch:
    // leave the persisted state alone so the alert/recovery is delivered
    // as soon as SMTP is wired up.
    return {
      status: "skipped_email_disabled",
      evaluations,
      alertsSent: 0,
      recoveriesSent: 0,
      transitions: 0,
    };
  }

  const link = buildWebhooksPageUrl();
  let alertsSent = 0;
  let recoveriesSent = 0;
  let anyFailed = false;
  let anySucceeded = false;
  let committedTransitions = 0;

  for (const ev of transitionsToAlert) {
    const msg = renderPurgerAlertEmail(ev, link);
    const r = await sendToRecipients(recipients, msg);
    if (r.failed > 0) anyFailed = true;
    if (r.sent > 0) anySucceeded = true;
    alertsSent += r.sent;
    if (r.sent > 0) {
      // Only commit the state transition once at least one recipient
      // received the alert. If every send failed (e.g. SMTP outage),
      // we deliberately leave the persisted state alone so the next
      // tick re-detects the transition and retries delivery — that
      // way a transient mail outage cannot permanently swallow an
      // incident notification.
      await recordTransition(
        ev.purgerType,
        "alerting",
        ev.kind,
        ev.message,
        now,
        null,
        now,
      );
      committedTransitions += 1;
    }
  }

  for (const ev of transitionsToRecovered) {
    const msg = renderPurgerRecoveryEmail(ev.purgerType, link, now);
    const r = await sendToRecipients(recipients, msg);
    if (r.failed > 0) anyFailed = true;
    if (r.sent > 0) anySucceeded = true;
    recoveriesSent += r.sent;
    if (r.sent > 0) {
      // Same retry-on-total-failure semantics as the alerting branch:
      // only flip back to healthy after at least one recovery email
      // has actually gone out.
      await recordTransition(
        ev.purgerType,
        "healthy",
        null,
        ev.message,
        null,
        now,
        now,
      );
      committedTransitions += 1;
    }
  }

  let status: PurgerAlertTickStatus;
  if (!anySucceeded && anyFailed) status = "send_failed";
  else if (alertsSent > 0 && recoveriesSent > 0) status = "alerts_and_recoveries";
  else if (alertsSent > 0) status = "alerts_sent";
  else status = "recoveries_sent";

  return {
    status,
    evaluations,
    alertsSent,
    recoveriesSent,
    transitions: committedTransitions,
  };
}

export interface PurgerAlertTestResult {
  status: "sent" | "skipped_no_recipients" | "skipped_email_disabled" | "send_failed";
  recipientCount: number;
}

/**
 * Send a synthetic test alert for the given purger type so admins can
 * verify the wiring without waiting for a real stall. Does NOT change
 * the persisted alert state — purely a delivery test.
 */
export async function runPurgerAlertTest(
  purgerType: PurgerType = "delivery_body",
  now: Date = new Date(),
): Promise<PurgerAlertTestResult> {
  await ensureAlertColumns();
  const settings = await getPurgerAlertSettings();
  const recipients = await getPurgerDigestRecipients(settings.extraRecipients);
  if (recipients.length === 0) {
    return { status: "skipped_no_recipients", recipientCount: 0 };
  }
  if (!isEmailConfigured()) {
    return { status: "skipped_email_disabled", recipientCount: recipients.length };
  }
  const fakeEval: PurgerEvaluationResult = {
    purgerType,
    status: "alerting",
    kind: "stall",
    message: `[TEST] ${PURGER_LABELS[purgerType]} alert — this is a synthetic test triggered from Administration > Purger Digest.`,
    lastSuccessAt: new Date(now.getTime() - settings.stallMinutes * 60_000 - 60_000).toISOString(),
    lastTickAt: now.toISOString(),
    consecutiveFailureCount: settings.consecutiveFailures,
  };
  const link = buildWebhooksPageUrl();
  const msg = renderPurgerAlertEmail(fakeEval, link);
  const r = await sendToRecipients(recipients, msg);
  if (r.sent === 0) {
    return { status: "send_failed", recipientCount: recipients.length };
  }
  return { status: "sent", recipientCount: r.sent };
}
