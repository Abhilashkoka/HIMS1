import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { promises as dnsPromises } from "dns";
import { isIP, isIPv4 } from "net";
import { upsertAdminAlert, resolveAdminAlert } from "../admin-alerts";
import { isEmailConfigured, sendMail } from "../email";
import { getDigestExtraRecipients } from "../admin-alert-digest";

// Out-of-band escalation when a webhook background purger keeps failing
// (Task #500). Task #428 already surfaces failed ticks in the admin
// Webhooks dashboard (red bars + escalated banner) so admins who *open*
// the page see the failure straight away — but for prod safety on-call
// needs to be paged WITHOUT having to be looking at the page.
//
// This module:
//   - reads the per-purger rolling tick history (the same tables the
//     dashboard reads from)
//   - computes the trailing failure streak (length and how long ago the
//     streak started)
//   - if the streak exceeds either of two configurable thresholds
//     (consecutive failures, or hours of failure), dispatches an
//     out-of-band notification on every configured channel — email,
//     Slack incoming-webhook, and a generic JSON webhook
//   - records `last_alert_at` in a singleton state row per purger so
//     repeat ticks don't spam the same alert (cooldown is configurable)
//   - honours an admin-set snooze on the WebhookSubscriptions page so
//     ops can mute a known-failing purger while they investigate
//   - upserts/resolves the existing in-app `admin_alerts` row so the
//     bell + email digest get the same signal even if every external
//     channel is unconfigured
//
// Every dispatch path is best-effort — alerting on a failure must never
// itself cause the purge tick to abort, otherwise we'd lose the rolling
// history that a future tick needs to recover.

export type PurgerKey =
  | "shared_view_events"
  | "delivery_body"
  | "filter_rescue"
  | "undo_staging";

const PURGER_KEYS: readonly PurgerKey[] = [
  "shared_view_events",
  "delivery_body",
  // Task #604 — the filter-rescue events purger (Task #538) joins the
  // alerting pipeline. Unlike the other two purgers it doesn't carry a
  // per-tick history table; we synthesize the streak from the singleton
  // state row in `loadFilterRescueStreak` below.
  "filter_rescue",
  // Task #635 — the default-view undo-staging sweeper joins the same
  // on-call alert pipeline. Like filter_rescue it has no per-tick
  // history table; we synthesize the streak from the singleton
  // `webhook_default_view_undo_sweep_state` row in
  // `loadUndoStagingStreak` below so a stall or repeated-failure
  // pages on-call alongside the existing two retention purgers and
  // honours the same snooze/mute control in the admin Webhooks UI.
  "undo_staging",
];

export function isPurgerKey(v: unknown): v is PurgerKey {
  return typeof v === "string" && (PURGER_KEYS as readonly string[]).includes(v);
}

// Human-readable labels used in the admin alert title, email subject, and
// Slack/webhook payload. Matches the wording on the WebhookSubscriptions
// retention card so admins can correlate the alert with the dashboard.
const PURGER_LABELS: Record<PurgerKey, string> = {
  shared_view_events: "Shared-view events purger",
  delivery_body: "Webhook delivery body purger",
  filter_rescue: "Filter-rescue events purger",
  undo_staging: "Default-view undo-staging sweeper",
};

// Stable admin-alert codes so repeat upserts hit the same row (and so the
// "dismiss" endpoint can target the right alert). Distinct per purger so
// resolving one doesn't silently clear the other.
const ADMIN_ALERT_CODES: Record<PurgerKey, string> = {
  shared_view_events: "webhooks.shared_view_events_purger.repeated_failures",
  delivery_body: "webhooks.delivery_body_purger.repeated_failures",
  filter_rescue: "webhooks.filter_rescue_purger.repeated_failures",
  undo_staging: "webhooks.undo_staging_sweeper.repeated_failures",
};

// Task #513 — separate, more-sensitive admin alert that flips active on
// the FIRST failed tick of a streak (rather than waiting for the streak
// to cross the consec-failures threshold the repeated-failures alert
// requires). The two alerts are intentionally distinct codes:
//   - `repeated_failures` (above) escalates to on-call email/Slack only
//     after the streak crosses the configured threshold and is gated
//     by the cooldown — that's the right shape for a pager.
//   - `tick_failed` (below) fires immediately so an admin who opens the
//     alert bell sees the first failure without having to wait for the
//     threshold, and clears as soon as the very next tick succeeds.
// Both purgers wire into the same helper so the notifier coverage is
// symmetrical (delivery-body + shared-view-events).
export const TICK_FAILED_ALERT_CODES: Record<PurgerKey, string> = {
  shared_view_events: "webhooks.shared_view_events_purger.tick_failed",
  delivery_body: "webhooks.delivery_body_purger.tick_failed",
  filter_rescue: "webhooks.filter_rescue_purger.tick_failed",
  undo_staging: "webhooks.undo_staging_sweeper.tick_failed",
};

/**
 * Task #513 — raise (or clear) the per-purger `tick_failed` admin alert
 * based on the outcome of the tick that just ran.
 *
 * Behaviour:
 *   - `success === false` → upsert the alert. Because the alert is
 *     keyed on the stable code, the first failure of a streak creates
 *     the row and every subsequent failed tick within the same streak
 *     just refreshes `last_seen_at` via the `ON CONFLICT (code) DO UPDATE`
 *     path inside `upsertAdminAlert`. That's the "fires once per
 *     streak, never spams" semantic the task spec calls out.
 *   - `success === true`  → resolve the alert. Idempotent: if no row
 *     was active, `resolveAdminAlert` returns `false` and we stay
 *     silent. The very next successful tick after a failure flips the
 *     row to resolved so admins see the bell clear immediately.
 *
 * Wired into both `purgeOldDeliveryBodies` and `pruneOldSharedViewEvents`
 * (and the filter-rescue pruner) so the notifier covers every purger
 * symmetrically. Best-effort: callers must wrap in their own try/catch
 * so a slow admin_alerts INSERT cannot shadow the tick's real outcome.
 *
 * Distinct from `evaluatePurgerFailureAlert` above: that helper drives
 * the threshold-gated, cooldown-respecting on-call page; this helper
 * drives the in-app alert bell. The two run side-by-side from each
 * purger so admins see the failure immediately AND on-call gets paged
 * only when the failure has hung around long enough to matter.
 */
export async function notifyPurgerTickOutcome(opts: {
  purgerKey: PurgerKey;
  success: boolean;
  error?: string | null;
}): Promise<{ action: "raised" | "resolved" | "noop"; code: string }> {
  const code = TICK_FAILED_ALERT_CODES[opts.purgerKey];
  if (!opts.success) {
    const errorSuffix = opts.error ? `: ${opts.error}` : "";
    await upsertAdminAlert({
      code,
      title: `${PURGER_LABELS[opts.purgerKey]} just failed a tick${errorSuffix}`,
      severity: "warning",
      payload: {
        purgerKey: opts.purgerKey,
        error: opts.error ?? null,
      },
    });
    return { action: "raised", code };
  }
  const resolved = await resolveAdminAlert(code);
  return { action: resolved ? "resolved" : "noop", code };
}

// Defaults match the wording in the task spec ("e.g. 3 consecutive failures
// or 6h of failures"). Cooldown stops a 24h-interval purger from
// re-paging on every subsequent failed tick — admins can lower it when
// debugging by setting the env var.
export const DEFAULT_CONSEC_FAILURES = 3;
export const DEFAULT_FAILURE_HOURS = 6;
export const DEFAULT_COOLDOWN_HOURS = 6;
// Task #1291 — re-page on-call once an open incident has been
// outstanding for this many hours without a recovery. Defaults to 12h
// (matches the "12+ hours without recovering" example in the spec).
// Configurable via env so installs with different on-call SLAs can
// tune up or down.
export const DEFAULT_ESCALATE_HOURS = 12;
// How often the escalator scheduler ticks. Default 1h — short enough
// that a freshly-crossed escalation threshold doesn't sit unnoticed
// for long, but long enough that we never beat on the DB. Configurable
// via env for the same reason as above.
export const DEFAULT_ESCALATOR_INTERVAL_MS = 60 * 60 * 1000;

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function readConsecFailures(): number {
  return readPositiveInt("PURGER_ALERT_CONSEC_FAILURES", DEFAULT_CONSEC_FAILURES);
}
function readFailureHours(): number {
  return readPositiveInt("PURGER_ALERT_FAILURE_HOURS", DEFAULT_FAILURE_HOURS);
}
function readCooldownMs(): number {
  const hours = readPositiveInt("PURGER_ALERT_COOLDOWN_HOURS", DEFAULT_COOLDOWN_HOURS);
  return hours * 60 * 60 * 1000;
}
function readEscalateHours(): number {
  return readPositiveInt("PURGER_ALERT_ESCALATE_HOURS", DEFAULT_ESCALATE_HOURS);
}
function readEscalatorIntervalMs(): number {
  return readPositiveInt(
    "PURGER_ALERT_ESCALATOR_INTERVAL_MS",
    DEFAULT_ESCALATOR_INTERVAL_MS,
  );
}

let stateTableReady: Promise<void> | null = null;

function ensureStateTable(): Promise<void> {
  if (!stateTableReady) {
    stateTableReady = (async () => {
      // Singleton-per-purger state row: tracks the last out-of-band
      // alert we sent (so we can enforce the cooldown), the streak we
      // last paged on (for diagnostics), and the optional admin
      // snooze. `purger_key` is the natural primary key; we store one
      // row per purger so the state never collides across purgers.
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS purger_failure_alert_state (
          purger_key             TEXT PRIMARY KEY,
          last_alert_at          TIMESTAMPTZ,
          last_alert_streak      INTEGER NOT NULL DEFAULT 0,
          snoozed_until          TIMESTAMPTZ,
          snoozed_by_user_id     INTEGER,
          snoozed_at             TIMESTAMPTZ,
          updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      // Task #508 — track whether there's currently an "open" incident
      // (i.e. an alert dispatched without a recovery yet) so the
      // history table only records one recovery row per streak,
      // rather than one per successful tick after a failure.
      await db.execute(sql`
        ALTER TABLE purger_failure_alert_state
          ADD COLUMN IF NOT EXISTS open_incident_at TIMESTAMPTZ
      `);
      // Task #1291 — record whether the open incident has already been
      // escalated to on-call (re-paged after running too long without
      // recovery) so the escalator only re-pages once per incident.
      // `escalation_count` is bumped each time so future tweaks can
      // escalate multiple times if needed; the current implementation
      // gates on `escalated_at IS NULL` so we re-page exactly once.
      await db.execute(sql`
        ALTER TABLE purger_failure_alert_state
          ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ
      `);
      await db.execute(sql`
        ALTER TABLE purger_failure_alert_state
          ADD COLUMN IF NOT EXISTS escalation_count INTEGER NOT NULL DEFAULT 0
      `);
      // Task #1300 — explicit "I'm working on it" acknowledgement that
      // suppresses further on-call escalation cycles for this incident
      // without muting the original alert (which `snoozed_until` would
      // do). `acknowledged_at IS NOT NULL` makes the open-incident
      // escalator skip the row exactly the way `escalated_at` already
      // does, but the two are tracked separately so the history panel
      // can attribute who acknowledged the incident and at what time.
      // Cleared by the recovery path alongside `escalated_at` so a
      // future incident on the same purger isn't silently suppressed.
      await db.execute(sql`
        ALTER TABLE purger_failure_alert_state
          ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ
      `);
      await db.execute(sql`
        ALTER TABLE purger_failure_alert_state
          ADD COLUMN IF NOT EXISTS acknowledged_by_user_id INTEGER
      `);
    })().catch(err => {
      stateTableReady = null;
      throw err;
    });
  }
  return stateTableReady;
}

// Task #508 — append-only history of dispatched alerts and recoveries.
// The state row above tracks only the *current* failure streak; this
// table preserves the full incident timeline so admins can spot
// patterns like "the purger failed every Tuesday morning for the last
// three weeks". Pruned by `pruneOldAlertHistory` (default 30d) on every
// insert so the table can't grow unbounded.
let historyTableReady: Promise<void> | null = null;

function ensureHistoryTable(): Promise<void> {
  if (!historyTableReady) {
    historyTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS purger_failure_alert_history (
          id                       BIGSERIAL PRIMARY KEY,
          purger_key               TEXT NOT NULL,
          event_type               TEXT NOT NULL,
          severity                 TEXT,
          streak_count             INTEGER NOT NULL DEFAULT 0,
          streak_started_at        TIMESTAMPTZ,
          failure_hours_elapsed    DOUBLE PRECISION,
          latest_error             TEXT,
          email_attempted          BOOLEAN NOT NULL DEFAULT false,
          email_sent               BOOLEAN NOT NULL DEFAULT false,
          email_recipient_count    INTEGER NOT NULL DEFAULT 0,
          slack_attempted          BOOLEAN NOT NULL DEFAULT false,
          slack_sent               BOOLEAN NOT NULL DEFAULT false,
          webhook_attempted        BOOLEAN NOT NULL DEFAULT false,
          webhook_sent             BOOLEAN NOT NULL DEFAULT false,
          occurred_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      // Task #1291 — flag history rows that were dispatched by the
      // open-incident escalator (re-page after a long-running outage)
      // so the "Past purger alerts" panel can render an "Escalated"
      // badge on those rows.
      await db.execute(sql`
        ALTER TABLE purger_failure_alert_history
          ADD COLUMN IF NOT EXISTS escalated BOOLEAN NOT NULL DEFAULT false
      `);
      // Task #1300 — capture *who* acknowledged an open incident on the
      // matching `event_type='acknowledged'` audit row. Nullable on
      // alert/recovery rows (only set on acknowledgement). Added via
      // ADD COLUMN IF NOT EXISTS so existing installs migrate in place
      // on next boot without needing a separate migration step.
      await db.execute(sql`
        ALTER TABLE purger_failure_alert_history
          ADD COLUMN IF NOT EXISTS acknowledged_by_user_id INTEGER
      `);
      // Task #1403 — per-channel failure reason captured at dispatch time
      // so the active alert + audit panel can show admins *why* a page
      // didn't reach a channel (not just that it didn't). Nullable on
      // success / not-attempted; added via ADD COLUMN IF NOT EXISTS so
      // existing installs migrate in place on next boot.
      await db.execute(sql`
        ALTER TABLE purger_failure_alert_history
          ADD COLUMN IF NOT EXISTS email_error TEXT
      `);
      await db.execute(sql`
        ALTER TABLE purger_failure_alert_history
          ADD COLUMN IF NOT EXISTS slack_error TEXT
      `);
      await db.execute(sql`
        ALTER TABLE purger_failure_alert_history
          ADD COLUMN IF NOT EXISTS webhook_error TEXT
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS purger_failure_alert_history_key_at_idx
          ON purger_failure_alert_history (purger_key, occurred_at DESC)
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS purger_failure_alert_history_at_idx
          ON purger_failure_alert_history (occurred_at DESC)
      `);
    })().catch(err => {
      historyTableReady = null;
      throw err;
    });
  }
  return historyTableReady;
}

// Default 30-day retention to match the wording in the task spec
// ("the last ~30 days"). Configurable via env so the same code can
// host longer retention windows on installs that retain incident
// history for compliance reasons.
export const DEFAULT_HISTORY_RETENTION_DAYS = 30;

function readHistoryRetentionDays(): number {
  return readPositiveInt(
    "PURGER_ALERT_HISTORY_RETENTION_DAYS",
    DEFAULT_HISTORY_RETENTION_DAYS,
  );
}

export async function pruneOldAlertHistory(now: Date = new Date()): Promise<void> {
  await ensureHistoryTable();
  const days = readHistoryRetentionDays();
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  try {
    await db.execute(sql`
      DELETE FROM purger_failure_alert_history
       WHERE occurred_at < ${cutoff.toISOString()}::timestamptz
    `);
  } catch (e) {
    // Best-effort — pruning is a housekeeping nicety; never let a
    // delete failure abort the alerter (which calls this from inside
    // the dispatch path).
    console.error("[PurgerAlerts] failed to prune alert history:", e);
  }
}

export interface PurgerAlertHistoryEntry {
  id: number;
  purgerKey: PurgerKey;
  label: string;
  // Task #1300 — `acknowledged` is recorded when an admin presses
  // "Acknowledge incident" on the Webhooks page; the row is preserved
  // in the same audit history so post-incident reviews can see who
  // signalled "I'm working on it" without scraping the snooze trail.
  eventType: "alerted" | "recovered" | "acknowledged";
  acknowledgedByUserId?: number | null;
  // Task #1407 — display name (full_name, falling back to username) for
  // the admin who acknowledged the incident, resolved via auth_users so
  // the history panel can attribute the row without a second lookup.
  acknowledgedByName?: string | null;
  severity: "warning" | "critical" | null;
  streakCount: number;
  streakStartedAt: string | null;
  failureHoursElapsed: number | null;
  latestError: string | null;
  emailAttempted: boolean;
  emailSent: boolean;
  emailRecipientCount: number;
  // Task #1403 — per-channel failure reason captured at dispatch time;
  // null when the channel succeeded or was never attempted.
  emailError: string | null;
  slackAttempted: boolean;
  slackSent: boolean;
  slackError: string | null;
  webhookAttempted: boolean;
  webhookSent: boolean;
  webhookError: string | null;
  // Task #1291 — true when this row was emitted by the open-incident
  // escalator (re-page after a long-running outage) rather than the
  // first-cross dispatch. The "Past purger alerts" UI uses this to
  // render an "Escalated" badge on the row.
  escalated: boolean;
  occurredAt: string;
}

interface HistoryDbRow {
  id: number | string;
  purger_key: string;
  event_type: string;
  severity: string | null;
  streak_count: number | string | null;
  streak_started_at: string | Date | null;
  failure_hours_elapsed: number | string | null;
  latest_error: string | null;
  email_attempted: boolean | null;
  email_sent: boolean | null;
  email_recipient_count: number | string | null;
  email_error?: string | null;
  slack_attempted: boolean | null;
  slack_sent: boolean | null;
  slack_error?: string | null;
  webhook_attempted: boolean | null;
  webhook_sent: boolean | null;
  webhook_error?: string | null;
  escalated: boolean | null;
  acknowledged_by_user_id?: number | string | null;
  acknowledged_by_name?: string | null;
  occurred_at: string | Date;
}

function rowToHistoryEntry(row: HistoryDbRow): PurgerAlertHistoryEntry | null {
  if (!isPurgerKey(row.purger_key)) return null;
  if (
    row.event_type !== "alerted" &&
    row.event_type !== "recovered" &&
    row.event_type !== "acknowledged"
  ) {
    return null;
  }
  const toIso = (v: string | Date): string =>
    v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  const toIsoOrNull = (v: string | Date | null): string | null =>
    v == null ? null : toIso(v);
  const severity =
    row.severity === "warning" || row.severity === "critical"
      ? row.severity
      : null;
  const failureHoursElapsed =
    row.failure_hours_elapsed == null
      ? null
      : Number(row.failure_hours_elapsed);
  return {
    id: Number(row.id),
    purgerKey: row.purger_key,
    label: PURGER_LABELS[row.purger_key],
    eventType: row.event_type,
    severity,
    streakCount: Number(row.streak_count ?? 0),
    streakStartedAt: toIsoOrNull(row.streak_started_at),
    failureHoursElapsed,
    latestError: row.latest_error ?? null,
    emailAttempted: row.email_attempted === true,
    emailSent: row.email_sent === true,
    emailRecipientCount: Number(row.email_recipient_count ?? 0),
    emailError: row.email_error ?? null,
    slackAttempted: row.slack_attempted === true,
    slackSent: row.slack_sent === true,
    slackError: row.slack_error ?? null,
    webhookAttempted: row.webhook_attempted === true,
    webhookSent: row.webhook_sent === true,
    webhookError: row.webhook_error ?? null,
    escalated: row.escalated === true,
    acknowledgedByUserId:
      row.acknowledged_by_user_id == null
        ? null
        : Number(row.acknowledged_by_user_id),
    acknowledgedByName: row.acknowledged_by_name?.trim() || null,
    occurredAt: toIso(row.occurred_at),
  };
}

const HISTORY_DEFAULT_LIMIT = 200;
const HISTORY_MAX_LIMIT = 1000;

// Task #1336 — exported so the CSV export route can both pin its own
// hard cap to the same value the JSON list uses AND surface a clear
// "truncated to N rows" indicator to the admin who downloaded it.
// The previous behaviour was to silently clip at HISTORY_MAX_LIMIT,
// which let a noisy purger that had filled the retention window hide
// older rows from a post-incident review without any signal.
export const PURGER_ALERT_HISTORY_MAX_LIMIT = HISTORY_MAX_LIMIT;

// Task #1336 — overflow-detecting variant of `listPurgerAlertHistory`.
// Asks the database for one extra row beyond `limit` so the caller can
// distinguish "we returned exactly `limit` rows because that's all
// there were" from "we returned `limit` rows but more were clipped".
// The CSV export route uses this to set a `X-Purger-Alert-History-*`
// response header AND append a sentinel notice row, so the admin who
// downloads the file is told their export was capped instead of
// quietly drawing conclusions from a clipped window. The standard
// `listPurgerAlertHistory` above keeps its existing contract for the
// JSON list endpoint, where the panel already paginates implicitly.
export async function listPurgerAlertHistoryWithOverflow(opts?: {
  purgerKey?: PurgerKey;
  limit?: number;
  sinceDays?: number;
  // Task #1298 — forward the same explicit window bounds the JSON
  // route accepts, so the CSV export can scope to a tight incident
  // window AND still surface the truncation signal when even the
  // narrowed window overflows the cap.
  fromIso?: string | null;
  toIso?: string | null;
}): Promise<{
  events: PurgerAlertHistoryEntry[];
  truncated: boolean;
  limit: number;
}> {
  const rawLimit = opts?.limit ?? HISTORY_DEFAULT_LIMIT;
  const limit = Math.min(
    Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : HISTORY_DEFAULT_LIMIT),
    HISTORY_MAX_LIMIT,
  );
  // Reuse the bounded query path but ask for one extra row. If we get
  // back `limit + 1` rows we know at least one row would have been
  // clipped under the previous (silent) behaviour.
  const probe = await listPurgerAlertHistory({
    ...(opts?.purgerKey ? { purgerKey: opts.purgerKey } : {}),
    ...(opts?.sinceDays !== undefined ? { sinceDays: opts.sinceDays } : {}),
    ...(opts?.fromIso !== undefined ? { fromIso: opts.fromIso } : {}),
    ...(opts?.toIso !== undefined ? { toIso: opts.toIso } : {}),
    limit: limit + 1,
  });
  if (probe.length > limit) {
    return { events: probe.slice(0, limit), truncated: true, limit };
  }
  return { events: probe, truncated: false, limit };
}

export async function listPurgerAlertHistory(opts?: {
  purgerKey?: PurgerKey;
  limit?: number;
  sinceDays?: number;
  // Task #1298 — explicit window bounds, populated by the
  // `/purger-alert-history` and `/purger-alert-history.csv` routes from
  // user-supplied ?from/?to query params. When `fromIso` is provided
  // it overrides the rolling sinceDays cutoff so an admin can pull a
  // tight incident window (e.g. "Apr 12 14:00 → 18:00") that would
  // otherwise fall partly outside the default ~30-day envelope.
  // `toIso` is purely additive (open-ended on the right when omitted).
  fromIso?: string | null;
  toIso?: string | null;
}): Promise<PurgerAlertHistoryEntry[]> {
  await ensureHistoryTable();
  const rawLimit = opts?.limit ?? HISTORY_DEFAULT_LIMIT;
  const limit = Math.min(
    Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : HISTORY_DEFAULT_LIMIT),
    HISTORY_MAX_LIMIT,
  );
  // When the caller pinned an explicit `fromIso` we honour it as-is so
  // a window that reaches further back than the default retention still
  // returns whatever rows survived the prune. Otherwise fall back to
  // the rolling sinceDays envelope used by the panel's "last ~30 days"
  // default.
  const effectiveFromIso =
    opts?.fromIso != null
      ? opts.fromIso
      : new Date(
          Date.now() -
            (opts?.sinceDays ?? readHistoryRetentionDays()) *
              24 * 60 * 60 * 1000,
        ).toISOString();
  const toIso = opts?.toIso ?? null;
  const r = opts?.purgerKey
    ? toIso
      ? await db.execute(sql`
          SELECT h.id, h.purger_key, h.event_type, h.severity, h.streak_count,
                 h.streak_started_at, h.failure_hours_elapsed, h.latest_error,
                 h.email_attempted, h.email_sent, h.email_recipient_count, h.email_error,
                 h.slack_attempted, h.slack_sent, h.slack_error,
                 h.webhook_attempted, h.webhook_sent, h.webhook_error, h.escalated,
                 h.acknowledged_by_user_id,
                 COALESCE(u.full_name, u.username) AS acknowledged_by_name,
                 h.occurred_at
            FROM purger_failure_alert_history h
            LEFT JOIN auth_users u ON u.id = h.acknowledged_by_user_id
           WHERE h.purger_key = ${opts.purgerKey}
             AND h.occurred_at >= ${effectiveFromIso}::timestamptz
             AND h.occurred_at <= ${toIso}::timestamptz
           ORDER BY h.id DESC
           LIMIT ${limit}
        `)
      : await db.execute(sql`
          SELECT h.id, h.purger_key, h.event_type, h.severity, h.streak_count,
                 h.streak_started_at, h.failure_hours_elapsed, h.latest_error,
                 h.email_attempted, h.email_sent, h.email_recipient_count, h.email_error,
                 h.slack_attempted, h.slack_sent, h.slack_error,
                 h.webhook_attempted, h.webhook_sent, h.webhook_error, h.escalated,
                 h.acknowledged_by_user_id,
                 COALESCE(u.full_name, u.username) AS acknowledged_by_name,
                 h.occurred_at
            FROM purger_failure_alert_history h
            LEFT JOIN auth_users u ON u.id = h.acknowledged_by_user_id
           WHERE h.purger_key = ${opts.purgerKey}
             AND h.occurred_at >= ${effectiveFromIso}::timestamptz
           ORDER BY h.id DESC
           LIMIT ${limit}
        `)
    : toIso
      ? await db.execute(sql`
          SELECT h.id, h.purger_key, h.event_type, h.severity, h.streak_count,
                 h.streak_started_at, h.failure_hours_elapsed, h.latest_error,
                 h.email_attempted, h.email_sent, h.email_recipient_count, h.email_error,
                 h.slack_attempted, h.slack_sent, h.slack_error,
                 h.webhook_attempted, h.webhook_sent, h.webhook_error, h.escalated,
                 h.acknowledged_by_user_id,
                 COALESCE(u.full_name, u.username) AS acknowledged_by_name,
                 h.occurred_at
            FROM purger_failure_alert_history h
            LEFT JOIN auth_users u ON u.id = h.acknowledged_by_user_id
           WHERE h.occurred_at >= ${effectiveFromIso}::timestamptz
             AND h.occurred_at <= ${toIso}::timestamptz
           ORDER BY h.id DESC
           LIMIT ${limit}
        `)
      : await db.execute(sql`
          SELECT h.id, h.purger_key, h.event_type, h.severity, h.streak_count,
                 h.streak_started_at, h.failure_hours_elapsed, h.latest_error,
                 h.email_attempted, h.email_sent, h.email_recipient_count, h.email_error,
                 h.slack_attempted, h.slack_sent, h.slack_error,
                 h.webhook_attempted, h.webhook_sent, h.webhook_error, h.escalated,
                 h.acknowledged_by_user_id,
                 COALESCE(u.full_name, u.username) AS acknowledged_by_name,
                 h.occurred_at
            FROM purger_failure_alert_history h
            LEFT JOIN auth_users u ON u.id = h.acknowledged_by_user_id
           WHERE h.occurred_at >= ${effectiveFromIso}::timestamptz
           ORDER BY h.id DESC
           LIMIT ${limit}
        `);
  const rows = (r as unknown as { rows: HistoryDbRow[] }).rows;
  const out: PurgerAlertHistoryEntry[] = [];
  for (const row of rows) {
    const entry = rowToHistoryEntry(row);
    if (entry) out.push(entry);
  }
  return out;
}

interface RecordHistoryInput {
  purgerKey: PurgerKey;
  eventType: "alerted" | "recovered" | "acknowledged";
  severity?: "warning" | "critical" | null;
  streakCount?: number;
  streakStartedAt?: Date | null;
  failureHoursElapsed?: number | null;
  latestError?: string | null;
  dispatch?: DispatchResult | null;
  // Task #1291 — set true when this row was emitted by the
  // open-incident escalator (re-page after a long-running outage).
  // Defaults to false so existing call sites keep their behaviour.
  escalated?: boolean;
  // Task #1300 — for acknowledgement rows, the admin who pressed the
  // "Acknowledge incident" button. Stored on the history row so the
  // audit trail attributes the action even after the state row is
  // cleared on recovery.
  acknowledgedByUserId?: number | null;
  occurredAt?: Date;
}

async function recordAlertHistory(input: RecordHistoryInput): Promise<void> {
  await ensureHistoryTable();
  const now = input.occurredAt ?? new Date();
  const d = input.dispatch ?? null;
  try {
    await db.execute(sql`
      INSERT INTO purger_failure_alert_history
        (purger_key, event_type, severity, streak_count, streak_started_at,
         failure_hours_elapsed, latest_error,
         email_attempted, email_sent, email_recipient_count, email_error,
         slack_attempted, slack_sent, slack_error,
         webhook_attempted, webhook_sent, webhook_error, escalated,
         acknowledged_by_user_id, occurred_at)
      VALUES
        (${input.purgerKey}, ${input.eventType}, ${input.severity ?? null},
         ${input.streakCount ?? 0},
         ${input.streakStartedAt ? input.streakStartedAt.toISOString() : null}::timestamptz,
         ${input.failureHoursElapsed ?? null},
         ${input.latestError ?? null},
         ${d?.email.attempted ?? false}, ${d?.email.sent ?? false},
         ${d?.email.recipientCount ?? 0}, ${d?.email.error ?? null},
         ${d?.slack.attempted ?? false}, ${d?.slack.sent ?? false},
         ${d?.slack.error ?? null},
         ${d?.webhook.attempted ?? false}, ${d?.webhook.sent ?? false},
         ${d?.webhook.error ?? null},
         ${input.escalated === true},
         ${input.acknowledgedByUserId ?? null},
         ${now.toISOString()}::timestamptz)
    `);
  } catch (e) {
    console.error("[PurgerAlerts] failed to record alert history:", e);
  }
  // Prune in the same code path so the table stays bounded without
  // needing a separate scheduler. Best-effort.
  await pruneOldAlertHistory(now);
}

// Task #509 — per-org override of the alert dispatch destinations.
// Multi-tenant orgs need to point pages at their *own* on-call mailbox
// / Slack channel / generic webhook without waiting for an operator to
// flip an env var on the API server. We store one row per org keyed
// on `org_id`; missing rows just fall back to the env-driven defaults
// (`PURGER_ALERT_SLACK_WEBHOOK_URL`, `PURGER_ALERT_WEBHOOK_URL`, the
// admin-digest extra-recipients list, etc).
//
// `emails` is a JSONB array of trimmed, lowercased addresses (max 50,
// each ≤254 chars — same caps as the digest extra-recipients list so
// admins don't have to learn two contracts). `slack_webhook_url` /
// `generic_webhook_url` are nullable so an org can wire one channel
// without committing to all three.
let destinationsTableReady: Promise<void> | null = null;

function ensureDestinationsTable(): Promise<void> {
  if (!destinationsTableReady) {
    destinationsTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS purger_alert_destinations (
          org_id                INTEGER PRIMARY KEY,
          emails                JSONB NOT NULL DEFAULT '[]'::jsonb,
          slack_webhook_url     TEXT,
          generic_webhook_url   TEXT,
          updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_by_user_id    INTEGER
        )
      `);
    })().catch(err => {
      destinationsTableReady = null;
      throw err;
    });
  }
  return destinationsTableReady;
}

export interface OrgAlertDestinations {
  orgId: number;
  emails: string[];
  slackWebhookUrl: string | null;
  genericWebhookUrl: string | null;
  updatedAt: string | null;
  updatedByUserId: number | null;
}

interface DestRow {
  org_id: number | string;
  emails: unknown;
  slack_webhook_url: string | null;
  generic_webhook_url: string | null;
  updated_at?: string | Date | null;
  updated_by_user_id?: number | string | null;
}

function parseEmails(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((v): v is string => typeof v === "string" && v.trim() !== "")
      .map(v => v.trim().toLowerCase());
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    try {
      const parsed = JSON.parse(raw);
      return parseEmails(parsed);
    } catch {
      return [];
    }
  }
  return [];
}

function rowToDest(row: DestRow | undefined, orgId: number): OrgAlertDestinations {
  const toIso = (v: string | Date | null | undefined): string | null => {
    if (!v) return null;
    return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  };
  return {
    orgId,
    emails: parseEmails(row?.emails),
    slackWebhookUrl: row?.slack_webhook_url ?? null,
    genericWebhookUrl: row?.generic_webhook_url ?? null,
    updatedAt: toIso(row?.updated_at ?? null),
    updatedByUserId:
      row?.updated_by_user_id == null ? null : Number(row.updated_by_user_id),
  };
}

export async function getOrgAlertDestinations(
  orgId: number,
): Promise<OrgAlertDestinations> {
  await ensureDestinationsTable();
  const r = await db.execute(sql`
    SELECT org_id, emails, slack_webhook_url, generic_webhook_url,
           updated_at, updated_by_user_id
      FROM purger_alert_destinations
     WHERE org_id = ${orgId}
  `);
  const row = (r as unknown as { rows: DestRow[] }).rows[0];
  return rowToDest(row, orgId);
}

export async function listAllOrgAlertDestinations(): Promise<OrgAlertDestinations[]> {
  await ensureDestinationsTable();
  const r = await db.execute(sql`
    SELECT org_id, emails, slack_webhook_url, generic_webhook_url,
           updated_at, updated_by_user_id
      FROM purger_alert_destinations
  `);
  const rows = (r as unknown as { rows: DestRow[] }).rows;
  return rows.map(row => rowToDest(row, Number(row.org_id)));
}

const MAX_EMAIL_RECIPIENTS = 50;
const MAX_EMAIL_LEN = 254;
// Modest cap so a typo in a giant payload doesn't blow up the DB row.
// Realistic Slack incoming-webhook URLs are ~80 chars; 2KB is generous.
const MAX_URL_LEN = 2048;

function isValidEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= MAX_EMAIL_LEN;
}

// SSRF guard for admin-supplied webhook URLs. Blocks loopback,
// link-local, ULA, multicast, RFC1918, CGNAT, IPv4-mapped-IPv6, and
// obvious local hostnames. Resolves DNS at validation time and again
// before each fetch (to keep DNS-rebinding windows short, even if not
// fully closed). Requires HTTPS — admin-supplied alert URLs leaving
// the server should always be encrypted in transit.
function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some(p => !Number.isFinite(p))) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIPv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
  if (lower.startsWith("fe80:")) return true;
  if (lower.startsWith("ff")) return true;
  if (lower.startsWith("::ffff:")) {
    const v4 = lower.slice(7);
    if (isIPv4(v4)) return isPrivateIPv4(v4);
  }
  return false;
}

const LOCAL_HOSTNAME_RE = /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home\.arpa)$/i;

async function assertPublicHostname(host: string): Promise<void> {
  if (isIP(host)) {
    const priv = isIPv4(host) ? isPrivateIPv4(host) : isPrivateIPv6(host);
    if (priv) throw new Error("URL points at a private/reserved address");
    return;
  }
  if (LOCAL_HOSTNAME_RE.test(host)) {
    throw new Error("URL points at a local/internal hostname");
  }
  let records: { address: string; family: number }[];
  try {
    records = await dnsPromises.lookup(host, { all: true });
  } catch {
    throw new Error("Unable to resolve URL hostname");
  }
  if (records.length === 0) throw new Error("URL hostname has no DNS records");
  for (const r of records) {
    const priv = r.family === 4 ? isPrivateIPv4(r.address) : isPrivateIPv6(r.address);
    if (priv) throw new Error("URL resolves to a private/reserved address");
  }
}

async function validateExternalWebhookUrl(s: string, label: string): Promise<void> {
  if (s.length > MAX_URL_LEN) throw new Error(`Invalid ${label}: URL too long`);
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error(`Invalid ${label}`);
  }
  if (u.protocol !== "https:") {
    throw new Error(`Invalid ${label}: must use https://`);
  }
  await assertPublicHostname(u.hostname);
}

export async function upsertOrgAlertDestinations(opts: {
  orgId: number;
  emails: string[];
  slackWebhookUrl: string | null;
  genericWebhookUrl: string | null;
  userId: number | null;
}): Promise<OrgAlertDestinations> {
  await ensureDestinationsTable();
  // Normalise: trim, lowercase, dedupe, validate. Any invalid email
  // surfaces as a 400 to the admin so a typo doesn't silently mute the
  // address; we'd rather they fix it than discover at outage time.
  const normalisedEmails: string[] = [];
  const seen = new Set<string>();
  for (const raw of opts.emails ?? []) {
    if (typeof raw !== "string") continue;
    const e = raw.trim().toLowerCase();
    if (e === "") continue;
    if (!isValidEmail(e)) {
      throw new Error(`Invalid email address: ${raw}`);
    }
    if (!seen.has(e)) {
      seen.add(e);
      normalisedEmails.push(e);
    }
  }
  if (normalisedEmails.length > MAX_EMAIL_RECIPIENTS) {
    throw new Error(`Too many email recipients (max ${MAX_EMAIL_RECIPIENTS})`);
  }
  const slack = opts.slackWebhookUrl?.trim() || null;
  if (slack !== null) {
    await validateExternalWebhookUrl(slack, "Slack webhook URL");
  }
  const generic = opts.genericWebhookUrl?.trim() || null;
  if (generic !== null) {
    await validateExternalWebhookUrl(generic, "webhook URL");
  }
  const emailsJson = JSON.stringify(normalisedEmails);
  await db.execute(sql`
    INSERT INTO purger_alert_destinations
      (org_id, emails, slack_webhook_url, generic_webhook_url,
       updated_at, updated_by_user_id)
    VALUES (${opts.orgId}, ${emailsJson}::jsonb,
            ${slack}, ${generic}, NOW(), ${opts.userId})
    ON CONFLICT (org_id) DO UPDATE SET
      emails              = EXCLUDED.emails,
      slack_webhook_url   = EXCLUDED.slack_webhook_url,
      generic_webhook_url = EXCLUDED.generic_webhook_url,
      updated_at          = NOW(),
      updated_by_user_id  = EXCLUDED.updated_by_user_id
  `);
  return getOrgAlertDestinations(opts.orgId);
}

// Task #1403 — per-channel delivery outcome of the most recent page on
// the *currently open* incident. Sourced from the latest `alerted`
// history row while `openIncidentAt` is set; null once recovered (or if
// no alert has been dispatched yet). Lets the active-alert UI tell
// admins exactly which channels the page reached and why any failed.
export interface PurgerAlertLastDispatch {
  occurredAt: string;
  escalated: boolean;
  email: { attempted: boolean; sent: boolean; recipientCount: number; error: string | null };
  slack: { attempted: boolean; sent: boolean; error: string | null };
  webhook: { attempted: boolean; sent: boolean; error: string | null };
}

export interface PurgerAlertState {
  purgerKey: PurgerKey;
  label: string;
  lastAlertAt: string | null;
  lastAlertStreak: number;
  snoozedUntil: string | null;
  snoozedByUserId: number | null;
  snoozedAt: string | null;
  // Resolved thresholds the evaluator currently uses so the UI can
  // display them without duplicating env-parsing logic.
  consecFailuresThreshold: number;
  failureHoursThreshold: number;
  cooldownHours: number;
  // Whether each out-of-band channel is currently configured. Lets the
  // UI show a compact "email ✓ · slack ✗ · webhook ✗" summary so
  // admins can spot when an alert wouldn't actually reach them.
  emailConfigured: boolean;
  slackConfigured: boolean;
  webhookConfigured: boolean;
  // Task #1300 — incident state for the open-incident escalator + the
  // new "Acknowledge incident" admin control. `openIncidentAt` mirrors
  // the `open_incident_at` state column (set on first alert dispatch,
  // cleared on recovery); `acknowledgedAt` / `acknowledgedByUserId` are
  // populated when an admin presses the new Acknowledge button (also
  // cleared on recovery so a future incident isn't silently muted).
  openIncidentAt: string | null;
  acknowledgedAt: string | null;
  acknowledgedByUserId: number | null;
  // Task #1407 — resolved display name (full_name, falling back to
  // username) for the acknowledging admin so the snooze panel can show
  // "Acknowledged by <name>" to other admins. Null when not acknowledged
  // or when the user row can't be resolved.
  acknowledgedByName: string | null;
  // Task #1403 — per-channel delivery outcome of the most recent page on
  // the open incident (null when no incident is open / no page sent).
  lastDispatch: PurgerAlertLastDispatch | null;
}

interface StateRow {
  purger_key: string;
  last_alert_at: string | Date | null;
  last_alert_streak: number | string | null;
  snoozed_until: string | Date | null;
  snoozed_by_user_id: number | string | null;
  snoozed_at: string | Date | null;
  open_incident_at?: string | Date | null;
  acknowledged_at?: string | Date | null;
  acknowledged_by_user_id?: number | string | null;
  acknowledged_by_name?: string | null;
}

interface ChannelConfigSnapshot {
  email: boolean;
  slack: boolean;
  webhook: boolean;
}

// Task #509 — channel-availability snapshot now considers BOTH the env
// defaults AND any per-org override row. The UI uses this to render the
// "email ✓ · slack ✗ · webhook ✗" chip; an org-set Slack URL should make
// that chip green even when the server-wide env var is unset.
async function snapshotChannelConfig(): Promise<ChannelConfigSnapshot> {
  let orgEmail = false;
  let orgSlack = false;
  let orgWebhook = false;
  try {
    const dests = await listAllOrgAlertDestinations();
    for (const d of dests) {
      if (d.emails.length > 0) orgEmail = true;
      if (d.slackWebhookUrl) orgSlack = true;
      if (d.genericWebhookUrl) orgWebhook = true;
    }
  } catch (e) {
    // Best-effort — a destinations-table read failure shouldn't break
    // the snooze/state UI; fall back to env-only flags.
    console.error("[PurgerAlerts] failed to load org destinations:", e);
  }
  return {
    email: isEmailConfigured() || orgEmail,
    slack: !!process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] || orgSlack,
    webhook: !!process.env["PURGER_ALERT_WEBHOOK_URL"] || orgWebhook,
  };
}

function rowToState(
  row: StateRow | undefined,
  key: PurgerKey,
  channels: ChannelConfigSnapshot,
): PurgerAlertState {
  const toIso = (v: string | Date | null | undefined): string | null => {
    if (!v) return null;
    return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  };
  return {
    purgerKey: key,
    label: PURGER_LABELS[key],
    lastAlertAt: toIso(row?.last_alert_at),
    lastAlertStreak: Number(row?.last_alert_streak ?? 0),
    snoozedUntil: toIso(row?.snoozed_until),
    snoozedByUserId:
      row?.snoozed_by_user_id == null ? null : Number(row.snoozed_by_user_id),
    snoozedAt: toIso(row?.snoozed_at),
    consecFailuresThreshold: readConsecFailures(),
    failureHoursThreshold: readFailureHours(),
    cooldownHours: Math.round(readCooldownMs() / (60 * 60 * 1000)),
    emailConfigured: channels.email,
    slackConfigured: channels.slack,
    webhookConfigured: channels.webhook,
    openIncidentAt: toIso(row?.open_incident_at),
    acknowledgedAt: toIso(row?.acknowledged_at),
    acknowledgedByUserId:
      row?.acknowledged_by_user_id == null
        ? null
        : Number(row.acknowledged_by_user_id),
    acknowledgedByName: row?.acknowledged_by_name?.trim() || null,
    // Populated asynchronously by the callers (loadLastDispatch); the
    // synchronous row mapper can't reach the history table.
    lastDispatch: null,
  };
}

// Task #1403 — resolve the most recent dispatch outcome for the open
// incident so the active-alert UI can show per-channel delivery status.
// Returns null when no incident is open or no `alerted` row exists yet.
async function loadLastDispatch(
  key: PurgerKey,
  openIncidentAt: string | null,
): Promise<PurgerAlertLastDispatch | null> {
  if (!openIncidentAt) return null;
  let history: PurgerAlertHistoryEntry[] = [];
  try {
    history = await listPurgerAlertHistory({ purgerKey: key, limit: 25 });
  } catch (e) {
    console.error("[PurgerAlerts] failed to load last-dispatch history:", e);
    return null;
  }
  const latest = history.find(h => h.eventType === "alerted");
  if (!latest) return null;
  return {
    occurredAt: latest.occurredAt,
    escalated: latest.escalated,
    email: {
      attempted: latest.emailAttempted,
      sent: latest.emailSent,
      recipientCount: latest.emailRecipientCount,
      error: latest.emailError,
    },
    slack: {
      attempted: latest.slackAttempted,
      sent: latest.slackSent,
      error: latest.slackError,
    },
    webhook: {
      attempted: latest.webhookAttempted,
      sent: latest.webhookSent,
      error: latest.webhookError,
    },
  };
}

export async function getPurgerAlertState(key: PurgerKey): Promise<PurgerAlertState> {
  await ensureStateTable();
  const [r, channels] = await Promise.all([
    db.execute(sql`
      SELECT s.purger_key, s.last_alert_at, s.last_alert_streak,
             s.snoozed_until, s.snoozed_by_user_id, s.snoozed_at,
             s.open_incident_at, s.acknowledged_at, s.acknowledged_by_user_id,
             COALESCE(u.full_name, u.username) AS acknowledged_by_name
        FROM purger_failure_alert_state s
        LEFT JOIN auth_users u ON u.id = s.acknowledged_by_user_id
       WHERE s.purger_key = ${key}
    `),
    snapshotChannelConfig(),
  ]);
  const row = (r as unknown as { rows: StateRow[] }).rows[0];
  const state = rowToState(row, key, channels);
  state.lastDispatch = await loadLastDispatch(key, state.openIncidentAt);
  return state;
}

export async function listPurgerAlertStates(): Promise<PurgerAlertState[]> {
  await ensureStateTable();
  const [r, channels] = await Promise.all([
    db.execute(sql`
      SELECT s.purger_key, s.last_alert_at, s.last_alert_streak,
             s.snoozed_until, s.snoozed_by_user_id, s.snoozed_at,
             s.open_incident_at, s.acknowledged_at, s.acknowledged_by_user_id,
             COALESCE(u.full_name, u.username) AS acknowledged_by_name
        FROM purger_failure_alert_state s
        LEFT JOIN auth_users u ON u.id = s.acknowledged_by_user_id
    `),
    snapshotChannelConfig(),
  ]);
  const rows = (r as unknown as { rows: StateRow[] }).rows;
  const byKey = new Map<string, StateRow>();
  for (const row of rows) byKey.set(row.purger_key, row);
  // Always return one entry per known purger so the UI can render both
  // cards even when a purger has never failed (and so has no row).
  const states = PURGER_KEYS.map(k => rowToState(byKey.get(k), k, channels));
  // Task #1403 — fan out the per-incident last-dispatch lookups in
  // parallel so the open-incident UI can show delivery status per card.
  await Promise.all(
    states.map(async s => {
      s.lastDispatch = await loadLastDispatch(s.purgerKey, s.openIncidentAt);
    }),
  );
  return states;
}

// Maximum snooze window — a tiny guard so a misclick can't accidentally
// disable on-call paging for years. Admins who genuinely want to silence
// the alert for longer can re-snooze.
const MAX_SNOOZE_HOURS = 24 * 30;

export async function snoozePurgerAlert(opts: {
  purgerKey: PurgerKey;
  hours: number;
  userId: number;
}): Promise<PurgerAlertState> {
  await ensureStateTable();
  const hours = Number(opts.hours);
  if (!Number.isFinite(hours) || hours <= 0) {
    throw new Error("hours must be a positive number");
  }
  const clamped = Math.min(hours, MAX_SNOOZE_HOURS);
  const until = new Date(Date.now() + clamped * 60 * 60 * 1000);
  await db.execute(sql`
    INSERT INTO purger_failure_alert_state
      (purger_key, snoozed_until, snoozed_by_user_id, snoozed_at, updated_at)
    VALUES (${opts.purgerKey}, ${until.toISOString()}::timestamptz,
            ${opts.userId}, NOW(), NOW())
    ON CONFLICT (purger_key) DO UPDATE SET
      snoozed_until      = EXCLUDED.snoozed_until,
      snoozed_by_user_id = EXCLUDED.snoozed_by_user_id,
      snoozed_at         = EXCLUDED.snoozed_at,
      updated_at         = NOW()
  `);
  return getPurgerAlertState(opts.purgerKey);
}

export async function unsnoozePurgerAlert(opts: {
  purgerKey: PurgerKey;
}): Promise<PurgerAlertState> {
  await ensureStateTable();
  // The row may not exist yet (e.g. an admin unmutes a purger that has
  // never been snoozed); the UPSERT keeps the call idempotent so the
  // UI can always wire the button up to the same endpoint.
  await db.execute(sql`
    INSERT INTO purger_failure_alert_state
      (purger_key, snoozed_until, snoozed_by_user_id, snoozed_at, updated_at)
    VALUES (${opts.purgerKey}, NULL, NULL, NULL, NOW())
    ON CONFLICT (purger_key) DO UPDATE SET
      snoozed_until      = NULL,
      snoozed_by_user_id = NULL,
      snoozed_at         = NULL,
      updated_at         = NOW()
  `);
  return getPurgerAlertState(opts.purgerKey);
}

/**
 * Task #694 — lightweight helper consumed by the stall watcher
 * (`webhook-purger-alert.ts`) so it can honour the same per-purger
 * `snoozed_until` mute that the failure-alert pipeline already exposes.
 * Returns one entry per purger key whose mute is still in the future;
 * expired snoozes are filtered out so callers don't have to repeat the
 * `> now` check at every site. Best-effort: if the state table hasn't
 * been bootstrapped yet (fresh install, replica that has never invoked
 * the failure-alert path) we return an empty map rather than throw, so
 * the watcher's own dispatch tick can never be aborted by a missing
 * mute row.
 */
export async function getPurgerSnoozeMap(
  now: Date = new Date(),
): Promise<Map<PurgerKey, Date>> {
  const out = new Map<PurgerKey, Date>();
  try {
    await ensureStateTable();
    const r = await db.execute(sql`
      SELECT purger_key, snoozed_until
        FROM purger_failure_alert_state
       WHERE snoozed_until IS NOT NULL
    `);
    const rows =
      (r as unknown as {
        rows: Array<{ purger_key: string; snoozed_until: string | Date | null }>;
      }).rows ?? [];
    for (const row of rows) {
      if (!isPurgerKey(row.purger_key)) continue;
      if (!row.snoozed_until) continue;
      const d =
        row.snoozed_until instanceof Date
          ? row.snoozed_until
          : new Date(row.snoozed_until);
      if (Number.isNaN(d.getTime())) continue;
      if (d.getTime() <= now.getTime()) continue;
      out.set(row.purger_key, d);
    }
  } catch (e) {
    console.error("[PurgerAlerts] failed to load snooze map:", e);
  }
  return out;
}

// Task #1300 — explicit "I'm working on it" acknowledgement that
// suppresses further on-call escalation cycles for the currently-open
// incident without muting the original alert (which `snoozePurgerAlert`
// would do — snoozing also blocks the *next* incident's first page,
// which an admin actively investigating doesn't want).
//
// Contract:
//   - requires an open incident (`open_incident_at IS NOT NULL`); if
//     none is open we return the unchanged state without writing so the
//     UI can render a deterministic "no incident to acknowledge" hint
//   - idempotent: re-acknowledging an already-acknowledged incident is
//     a no-op (we don't overwrite the original `acknowledged_at` /
//     `acknowledged_by_user_id` so the audit trail keeps the first
//     acknowledger's identity)
//   - records a history row with event_type='acknowledged' so the
//     existing audit panel / CSV export attribute the action
//   - cleared automatically on recovery (the no_failure recovery path
//     nulls `acknowledged_at` alongside `escalated_at`) so a future
//     incident on the same purger isn't silently muted
export interface AcknowledgePurgerAlertResult {
  state: PurgerAlertState;
  decision: "acknowledged" | "already_acknowledged" | "no_open_incident";
}

export async function acknowledgePurgerAlert(opts: {
  purgerKey: PurgerKey;
  userId: number;
  now?: Date;
}): Promise<AcknowledgePurgerAlertResult> {
  await ensureStateTable();
  const now = opts.now ?? new Date();
  // Read the row *before* the update so we can distinguish "no open
  // incident" (button shouldn't have been clickable) from "already
  // acknowledged" (idempotent re-press) without an extra round trip.
  const before = await getPurgerAlertState(opts.purgerKey);
  if (!before.openIncidentAt) {
    return { state: before, decision: "no_open_incident" };
  }
  if (before.acknowledgedAt) {
    return { state: before, decision: "already_acknowledged" };
  }
  await db.execute(sql`
    UPDATE purger_failure_alert_state
       SET acknowledged_at         = ${now.toISOString()}::timestamptz,
           acknowledged_by_user_id = ${opts.userId},
           updated_at              = NOW()
     WHERE purger_key = ${opts.purgerKey}
       AND open_incident_at IS NOT NULL
       AND acknowledged_at IS NULL
  `);
  // Record an audit-history row so post-incident reviews show who
  // signalled "I'm working on it" without scraping the snooze trail.
  await recordAlertHistory({
    purgerKey: opts.purgerKey,
    eventType: "acknowledged",
    severity: null,
    streakCount: before.lastAlertStreak,
    streakStartedAt: before.openIncidentAt
      ? new Date(before.openIncidentAt)
      : null,
    failureHoursElapsed: null,
    latestError: null,
    dispatch: null,
    acknowledgedByUserId: opts.userId,
    occurredAt: now,
  });
  const state = await getPurgerAlertState(opts.purgerKey);
  return { state, decision: "acknowledged" };
}

interface HistoryRow {
  ranAt: Date;
  success: boolean;
  error: string | null;
}

// Pull the most recent N ticks from the appropriate per-purger history
// table. The shared-view-events + delivery-body purgers store
// structurally-identical (`ran_at`, `success`, `error`) rows so we can
// reuse the same coercion logic; only the table name differs.
//
// The filter-rescue purger (Task #604) deliberately doesn't carry a
// per-tick history table — it only needs the last-tick signal for the
// retention card — so we synthesize its streak directly from the
// singleton state row in `loadFilterRescueStreak` below; this helper
// is not called for that purger.
async function loadRecentHistory(key: PurgerKey, limit: number): Promise<HistoryRow[]> {
  // The two history tables are functionally identical but live in
  // separate per-feature schemas. Switching on `key` is clearer than
  // building a dynamic identifier and keeps Drizzle happy with the
  // tagged-template SQL bindings (which would otherwise reject a raw
  // table-name interpolation).
  const r = key === "shared_view_events"
    ? await db.execute(sql`
        SELECT ran_at, success, error
          FROM webhook_shared_view_events_purge_history
         ORDER BY id DESC
         LIMIT ${limit}
      `)
    : await db.execute(sql`
        SELECT ran_at, success, error
          FROM webhook_purge_runs
         ORDER BY id DESC
         LIMIT ${limit}
      `);
  const rows = (r as unknown as {
    rows: Array<{ ran_at: string | Date; success: boolean | null; error: string | null }>;
  }).rows;
  return rows.map(row => ({
    ranAt: row.ran_at instanceof Date ? row.ran_at : new Date(row.ran_at),
    // Treat unknown success as "ok" — matches the dashboard's coercion
    // of legacy rows recorded before the success column was added.
    success: row.success !== false,
    error: row.error ?? null,
  }));
}

// Task #604: synthesize a `FailureStreak` for the filter-rescue purger
// from its singleton state row. The columns were added by the
// webhooks bootstrap (consecutive_failures, streak_started_at,
// last_error) precisely so the alerter can reuse the same threshold
// logic without needing a per-tick history table for this purger.
//
// Behaviour mirrors `summarizeStreak`:
//   - count           = consecutive_failures (0 ⇒ no active streak)
//   - startedAt       = streak_started_at  (NULL when count == 0)
//   - latestError     = last_error
//   - consideredRows  = 1 if any tick has been recorded, else 0
//
// Defensive: if the row hasn't been written yet (e.g. fresh install,
// purger hasn't ticked once) we return an empty streak so the
// evaluator falls into the "no_failure" recovery branch rather than
// pretending an alert has fired.
// Task #635: synthesize a `FailureStreak` for the default-view
// undo-staging sweeper from its singleton state row
// (`webhook_default_view_undo_sweep_state`). The columns
// `consecutive_failures` / `streak_started_at` are added by
// `bootstrapDefaultView` (see default-view.ts) and maintained by
// `sweepExpiredUndoEntries` on every tick. Behaviour mirrors
// `loadFilterRescueStreak` above so the evaluator can reuse the same
// threshold logic without needing a per-tick history table for this
// sweeper.
//
// Defensive: if the row hasn't been written yet (e.g. fresh install
// where the sweeper hasn't ticked once) we return an empty streak so
// the evaluator falls into the "no_failure" recovery branch rather
// than pretending an alert has fired.
async function loadUndoStagingStreak(): Promise<FailureStreak> {
  const r = await db.execute(sql`
    SELECT consecutive_failures, streak_started_at, last_error, last_ran_at
      FROM webhook_default_view_undo_sweep_state
     WHERE id = 1
  `);
  const row = (r as unknown as {
    rows: Array<{
      consecutive_failures: number | string | null;
      streak_started_at: string | Date | null;
      last_error: string | null;
      last_ran_at: string | Date | null;
    }>;
  }).rows[0];
  if (!row) {
    return { count: 0, startedAt: null, latestError: null, consideredRows: 0 };
  }
  const count = Number(row.consecutive_failures ?? 0);
  let startedAt: Date | null = null;
  if (count > 0 && row.streak_started_at) {
    startedAt = row.streak_started_at instanceof Date
      ? row.streak_started_at
      : new Date(row.streak_started_at);
  }
  return {
    count,
    startedAt,
    latestError: count > 0 ? (row.last_error ?? null) : null,
    consideredRows: row.last_ran_at ? 1 : 0,
  };
}

async function loadFilterRescueStreak(): Promise<FailureStreak> {
  // The state-table-bootstrap path inside webhooks.ts is idempotent;
  // if the row hasn't been written yet the SELECT just returns an
  // empty result and we report "no failure". We don't bootstrap here
  // ourselves because the alerter is called *from* the purger, which
  // already invoked `bootstrapWebhooks()` before the DELETE.
  const r = await db.execute(sql`
    SELECT consecutive_failures, streak_started_at, last_error, last_attempt_at
      FROM webhook_filter_rescue_purge_state
     WHERE id = 1
  `);
  const row = (r as unknown as {
    rows: Array<{
      consecutive_failures: number | string | null;
      streak_started_at: string | Date | null;
      last_error: string | null;
      last_attempt_at: string | Date | null;
    }>;
  }).rows[0];
  if (!row) {
    return { count: 0, startedAt: null, latestError: null, consideredRows: 0 };
  }
  const count = Number(row.consecutive_failures ?? 0);
  let startedAt: Date | null = null;
  if (count > 0 && row.streak_started_at) {
    startedAt = row.streak_started_at instanceof Date
      ? row.streak_started_at
      : new Date(row.streak_started_at);
  }
  return {
    count,
    startedAt,
    latestError: count > 0 ? (row.last_error ?? null) : null,
    consideredRows: row.last_attempt_at ? 1 : 0,
  };
}

export interface FailureStreak {
  // Number of trailing failed ticks (newest-first). 0 means the most
  // recent recorded tick succeeded.
  count: number;
  // Timestamp of the OLDEST failed tick in the trailing streak. null
  // when count === 0. Used to evaluate the "failing for more than X
  // hours" threshold.
  startedAt: Date | null;
  // Most recent error message in the streak, truncated by the purger
  // before insert. Used in the alert body so admins don't have to
  // open the dashboard.
  latestError: string | null;
  // The full set of rows we considered, newest-first. Exposed so the
  // tests can assert what the evaluator saw.
  consideredRows: number;
}

export function summarizeStreak(history: HistoryRow[]): FailureStreak {
  let count = 0;
  let startedAt: Date | null = null;
  let latestError: string | null = null;
  for (const row of history) {
    if (row.success) break;
    count += 1;
    if (latestError === null) latestError = row.error;
    startedAt = row.ranAt;
  }
  return { count, startedAt, latestError, consideredRows: history.length };
}

// Render the alert message variants. Kept tiny + side-effect-free so
// the channel dispatchers and the admin-alert title share one source.
function renderAlertContent(opts: {
  purgerKey: PurgerKey;
  streak: FailureStreak;
  consecThreshold: number;
  failureHoursThreshold: number;
  failureHoursElapsed: number;
}): { title: string; subject: string; text: string; slackText: string } {
  const label = PURGER_LABELS[opts.purgerKey];
  const since = opts.streak.startedAt
    ? opts.streak.startedAt.toISOString().slice(0, 19).replace("T", " ")
    : null;
  const reason = opts.streak.count >= opts.consecThreshold
    ? `${opts.streak.count} consecutive failed ticks (threshold ${opts.consecThreshold})`
    : `failing for ${opts.failureHoursElapsed.toFixed(1)}h (threshold ${opts.failureHoursThreshold}h)`;
  const errSuffix = opts.streak.latestError
    ? ` Latest error: ${opts.streak.latestError}`
    : "";
  const title = `${label} has been failing repeatedly`;
  const subject = `[HIMS] ${title} (${reason})`;
  const sinceLine = since ? ` Streak started at ${since} UTC.` : "";
  const text = [
    `${label} has been failing repeatedly: ${reason}.${sinceLine}${errSuffix}`,
    ``,
    `Open the admin Webhooks page to inspect the recent tick history and resolve the underlying issue.`,
  ].join("\n");
  const slackText = `:rotating_light: *${title}* — ${reason}.${errSuffix}`;
  return { title, subject, text, slackText };
}

// Resolve recipients for the email channel. Combines:
//   - operator-configured "extra recipients" on the admin-alert digest
//     settings (already used by the digest itself, so admins who set this
//     up don't have to repeat themselves)
//   - all platform admins (org_admin / super_admin) — used for the
//     cross-tenant alert digest, mirrored here because the purger is a
//     process-wide background job and any platform admin should hear
//     about it.
async function resolvePlatformAdminEmails(): Promise<string[]> {
  const emails = new Set<string>();
  try {
    const usersTbl = await db.execute(sql`
      SELECT 1 FROM information_schema.tables WHERE table_name='auth_users'
    `);
    if ((usersTbl as unknown as { rows: unknown[] }).rows.length === 0) {
      return [];
    }
    const emailCol = await db.execute(sql`
      SELECT 1 FROM information_schema.columns
       WHERE table_name='auth_users' AND column_name='email'
    `);
    if ((emailCol as unknown as { rows: unknown[] }).rows.length === 0) {
      return [];
    }
    // Legacy `auth_users.role` admins.
    const roleCol = await db.execute(sql`
      SELECT 1 FROM information_schema.columns
       WHERE table_name='auth_users' AND column_name='role'
    `);
    if ((roleCol as unknown as { rows: unknown[] }).rows.length > 0) {
      const r = await db.execute(sql`
        SELECT DISTINCT email FROM auth_users
         WHERE is_active = true
           AND email IS NOT NULL AND email <> ''
           AND role IN ('super_admin','hospital_admin','org_admin','admin')
      `);
      for (const row of (r as unknown as { rows: Array<{ email: string }> }).rows) {
        if (row.email) emails.add(row.email.trim().toLowerCase());
      }
    }
    // RBAC admins.
    const rolesTbl = await db.execute(sql`
      SELECT 1 FROM information_schema.tables WHERE table_name='roles'
    `);
    const userRolesTbl = await db.execute(sql`
      SELECT 1 FROM information_schema.tables WHERE table_name='user_roles'
    `);
    if (
      (rolesTbl as unknown as { rows: unknown[] }).rows.length > 0 &&
      (userRolesTbl as unknown as { rows: unknown[] }).rows.length > 0
    ) {
      const r = await db.execute(sql`
        SELECT DISTINCT u.email
          FROM auth_users u
          JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = true
          JOIN roles r ON r.id = ur.role_id
         WHERE u.is_active = true
           AND u.email IS NOT NULL AND u.email <> ''
           AND r.role_key IN ('super_admin','hospital_admin','org_admin','admin')
      `);
      for (const row of (r as unknown as { rows: Array<{ email: string }> }).rows) {
        if (row.email) emails.add(row.email.trim().toLowerCase());
      }
    }
  } catch (e) {
    console.error("[PurgerAlerts] failed to resolve platform admin emails:", e);
  }
  return [...emails].sort();
}

export interface DispatchResult {
  // Task #1403 — each channel now carries an optional `error` reason so
  // the active alert (and the audit history) can show admins *why* a
  // page didn't reach a channel, not just that it didn't. `error` is
  // null/absent when the channel succeeded or was never attempted.
  email: {
    attempted: boolean;
    sent: boolean;
    recipientCount: number;
    error?: string | null;
  };
  slack: { attempted: boolean; sent: boolean; error?: string | null };
  webhook: { attempted: boolean; sent: boolean; error?: string | null };
}

// Per-channel routing: if any org has configured a destination for a
// channel, dispatch goes to those org destinations and the env default
// is suppressed for that channel. Otherwise the env default fires.
// Each org email list is delivered as a separate sendMail so addresses
// don't leak across tenants.
async function dispatchEmail(opts: {
  subject: string;
  text: string;
}): Promise<DispatchResult["email"]> {
  const recipientLists: string[][] = [];

  let orgLists: string[][] = [];
  try {
    const dests = await listAllOrgAlertDestinations();
    orgLists = dests.filter(d => d.emails.length > 0).map(d => [...d.emails]);
  } catch (e) {
    console.error("[PurgerAlerts] failed to load org email destinations:", e);
  }

  if (orgLists.length > 0) {
    recipientLists.push(...orgLists);
  } else if (isEmailConfigured()) {
    const [adminEmails, extras] = await Promise.all([
      resolvePlatformAdminEmails(),
      getDigestExtraRecipients().catch(() => [] as string[]),
    ]);
    const envList = [...new Set([...adminEmails, ...extras])].sort();
    if (envList.length > 0) recipientLists.push(envList);
  }

  if (recipientLists.length === 0) {
    return { attempted: false, sent: false, recipientCount: 0, error: null };
  }
  const totalRecipients = recipientLists.reduce((n, l) => n + l.length, 0);
  if (!isEmailConfigured()) {
    return {
      attempted: false,
      sent: false,
      recipientCount: totalRecipients,
      error: "SMTP is not configured on the server",
    };
  }
  const results = await Promise.all(
    recipientLists.map(async to => {
      try {
        return { ok: await sendMail({ to, subject: opts.subject, text: opts.text }), error: null as string | null };
      } catch (e) {
        console.error("[PurgerAlerts] email dispatch failed:", e);
        return { ok: false, error: e instanceof Error ? e.message : "send failed" };
      }
    }),
  );
  const sent = results.every(r => r.ok);
  return {
    attempted: true,
    sent,
    recipientCount: totalRecipients,
    error: sent ? null : (results.find(r => !r.ok)?.error ?? "delivery failed"),
  };
}

function buildSlackBody(slackText: string, payload: Record<string, unknown>): string {
  return JSON.stringify({
    text: slackText,
    attachments: [
      {
        color: "danger",
        fields: Object.entries(payload).map(([k, v]) => ({
          title: k,
          value: typeof v === "string" ? v : JSON.stringify(v),
          short: true,
        })),
      },
    ],
  });
}

// For admin-supplied URLs we revalidate the hostname immediately
// before fetch and disable redirect-following so a public URL cannot
// 3xx-bounce to an internal address.
// Task #1403 — postJson now returns a `{ ok, error }` pair (instead of a
// bare boolean) so the dispatch helpers can surface a concise per-channel
// failure reason on the active alert / audit history. `error` is null on
// success.
async function postJson(
  url: string,
  body: string,
  adminSupplied: boolean,
): Promise<{ ok: boolean; error: string | null }> {
  try {
    if (adminSupplied) {
      try {
        const u = new URL(url);
        if (u.protocol !== "https:") {
          return { ok: false, error: "URL must use https" };
        }
        await assertPublicHostname(u.hostname);
      } catch (e) {
        console.error("[PurgerAlerts] webhook URL failed pre-fetch validation:", e);
        return {
          ok: false,
          error: e instanceof Error ? e.message : "URL failed validation",
        };
      }
    }
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      redirect: adminSupplied ? "manual" : "follow",
    });
    if (adminSupplied && resp.status >= 300 && resp.status < 400) {
      console.error(
        `[PurgerAlerts] refusing to follow redirect from admin-supplied URL: status=${resp.status}`,
      );
      return {
        ok: false,
        error: `refused to follow redirect (HTTP ${resp.status})`,
      };
    }
    return {
      ok: resp.ok,
      error: resp.ok ? null : `HTTP ${resp.status}`,
    };
  } catch (e) {
    console.error("[PurgerAlerts] webhook POST failed:", e);
    return { ok: false, error: e instanceof Error ? e.message : "request failed" };
  }
}

// Task #507 — single-org variant of the email/slack/webhook dispatch
// fan-out used by the per-subscription delivery-failure alerter. The
// purger-failure path above pages every configured org because the
// purger is process-wide background infra; a delivery failure belongs
// to exactly one subscription, so we want to page only the owning
// org's destinations (with the same env-fallback semantics so a fresh
// install is still covered by `PURGER_ALERT_*` env vars).
export async function dispatchAlertToOrg(opts: {
  orgId: number;
  subject: string;
  text: string;
  slackText: string;
  payload: Record<string, unknown>;
}): Promise<DispatchResult> {
  let dest: OrgAlertDestinations | null = null;
  try {
    dest = await getOrgAlertDestinations(opts.orgId);
  } catch (e) {
    console.error("[DeliveryAlerts] failed to load org destinations:", e);
  }

  // Email --------------------------------------------------------------
  let email: DispatchResult["email"] = {
    attempted: false,
    sent: false,
    recipientCount: 0,
    error: null,
  };
  let recipients: string[] = dest?.emails ?? [];
  if (recipients.length === 0) {
    // Org didn't configure its own list — fall back to the same
    // platform-admin + digest-extras pool the purger uses.
    const [adminEmails, extras] = await Promise.all([
      resolvePlatformAdminEmails(),
      getDigestExtraRecipients().catch(() => [] as string[]),
    ]);
    recipients = [...new Set([...adminEmails, ...extras])].sort();
  }
  if (recipients.length > 0) {
    if (!isEmailConfigured()) {
      email = {
        attempted: false,
        sent: false,
        recipientCount: recipients.length,
        error: "SMTP is not configured on the server",
      };
    } else {
      try {
        const sent = await sendMail({
          to: recipients,
          subject: opts.subject,
          text: opts.text,
        });
        email = {
          attempted: true,
          sent,
          recipientCount: recipients.length,
          error: sent ? null : "delivery failed",
        };
      } catch (e) {
        console.error("[DeliveryAlerts] email dispatch failed:", e);
        email = {
          attempted: true,
          sent: false,
          recipientCount: recipients.length,
          error: e instanceof Error ? e.message : "send failed",
        };
      }
    }
  }

  // Slack --------------------------------------------------------------
  let slack: DispatchResult["slack"] = { attempted: false, sent: false, error: null };
  const slackUrl = dest?.slackWebhookUrl
    ?? process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"]
    ?? null;
  if (slackUrl) {
    const body = buildSlackBody(opts.slackText, opts.payload);
    const r = await postJson(slackUrl, body, !!dest?.slackWebhookUrl);
    slack = { attempted: true, sent: r.ok, error: r.error };
  }

  // Generic webhook ----------------------------------------------------
  let webhook: DispatchResult["webhook"] = { attempted: false, sent: false, error: null };
  const webhookUrl = dest?.genericWebhookUrl
    ?? process.env["PURGER_ALERT_WEBHOOK_URL"]
    ?? null;
  if (webhookUrl) {
    const body = JSON.stringify(opts.payload);
    const r = await postJson(webhookUrl, body, !!dest?.genericWebhookUrl);
    webhook = { attempted: true, sent: r.ok, error: r.error };
  }

  return { email, slack, webhook };
}

// Task #507 — channel-availability snapshot for one org. Combines the
// org's own destinations (if any) with the env defaults so the
// per-subscription snooze chip can show "email ✓ · slack ✗ · webhook ✗"
// without duplicating env-parsing logic.
export async function snapshotOrgChannelConfig(orgId: number): Promise<{
  emailConfigured: boolean;
  slackConfigured: boolean;
  webhookConfigured: boolean;
}> {
  let dest: OrgAlertDestinations | null = null;
  try {
    dest = await getOrgAlertDestinations(orgId);
  } catch (e) {
    console.error("[DeliveryAlerts] failed to load org destinations:", e);
  }
  return {
    // SMTP being wired is enough — even when the org didn't configure
    // its own list, the dispatch path falls back to platform admins +
    // the digest extras pool so the alert still has a recipient.
    emailConfigured: isEmailConfigured(),
    slackConfigured:
      !!dest?.slackWebhookUrl || !!process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"],
    webhookConfigured:
      !!dest?.genericWebhookUrl || !!process.env["PURGER_ALERT_WEBHOOK_URL"],
  };
}

async function dispatchSlack(opts: {
  slackText: string;
  payload: Record<string, unknown>;
}): Promise<DispatchResult["slack"]> {
  const targets: { url: string; adminSupplied: boolean }[] = [];
  try {
    const dests = await listAllOrgAlertDestinations();
    const seen = new Set<string>();
    for (const d of dests) {
      if (d.slackWebhookUrl && !seen.has(d.slackWebhookUrl)) {
        seen.add(d.slackWebhookUrl);
        targets.push({ url: d.slackWebhookUrl, adminSupplied: true });
      }
    }
  } catch (e) {
    console.error("[PurgerAlerts] failed to load org Slack destinations:", e);
  }
  if (targets.length === 0) {
    const envUrl = process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"];
    if (envUrl) targets.push({ url: envUrl, adminSupplied: false });
  }
  if (targets.length === 0) return { attempted: false, sent: false, error: null };
  const body = buildSlackBody(opts.slackText, opts.payload);
  const results = await Promise.all(
    targets.map(t => postJson(t.url, body, t.adminSupplied)),
  );
  const sent = results.every(r => r.ok);
  return {
    attempted: true,
    sent,
    error: sent ? null : (results.find(r => !r.ok)?.error ?? "delivery failed"),
  };
}

async function dispatchGenericWebhook(opts: {
  payload: Record<string, unknown>;
}): Promise<DispatchResult["webhook"]> {
  const targets: { url: string; adminSupplied: boolean }[] = [];
  try {
    const dests = await listAllOrgAlertDestinations();
    const seen = new Set<string>();
    for (const d of dests) {
      if (d.genericWebhookUrl && !seen.has(d.genericWebhookUrl)) {
        seen.add(d.genericWebhookUrl);
        targets.push({ url: d.genericWebhookUrl, adminSupplied: true });
      }
    }
  } catch (e) {
    console.error("[PurgerAlerts] failed to load org webhook destinations:", e);
  }
  if (targets.length === 0) {
    const envUrl = process.env["PURGER_ALERT_WEBHOOK_URL"];
    if (envUrl) targets.push({ url: envUrl, adminSupplied: false });
  }
  if (targets.length === 0) return { attempted: false, sent: false, error: null };
  const body = JSON.stringify(opts.payload);
  const results = await Promise.all(
    targets.map(t => postJson(t.url, body, t.adminSupplied)),
  );
  const sent = results.every(r => r.ok);
  return {
    attempted: true,
    sent,
    error: sent ? null : (results.find(r => !r.ok)?.error ?? "delivery failed"),
  };
}

// Admin-driven delivery probe so an admin can confirm a freshly-pasted
// destination is wired without waiting for a real failure streak.
// Targets only the requested org's destination and never touches
// last_alert_at / cooldown state.
export type AlertChannel = "email" | "slack" | "webhook";

export interface TestSendResult {
  channel: AlertChannel;
  configured: boolean;
  attempted: boolean;
  sent: boolean;
  recipientCount?: number;
  error?: string;
}

export async function sendPurgerAlertTest(opts: {
  orgId: number;
  channel: AlertChannel;
}): Promise<TestSendResult> {
  const dest = await getOrgAlertDestinations(opts.orgId);
  const subject = "[HIMS] Purger alert test";
  const text =
    "This is a test of the purger failure alert pipeline. " +
    "If you received this, your alert destination is wired correctly.";
  const slackText = ":white_check_mark: *HIMS purger alert test* — destination wired correctly.";
  const payload: Record<string, unknown> = {
    test: true,
    label: "HIMS purger alert test",
    sentAt: new Date().toISOString(),
  };

  if (opts.channel === "email") {
    if (dest.emails.length === 0) {
      return { channel: "email", configured: false, attempted: false, sent: false };
    }
    if (!isEmailConfigured()) {
      return {
        channel: "email",
        configured: true,
        attempted: false,
        sent: false,
        recipientCount: dest.emails.length,
        error: "SMTP is not configured on the server",
      };
    }
    try {
      const ok = await sendMail({ to: dest.emails, subject, text });
      return {
        channel: "email",
        configured: true,
        attempted: true,
        sent: ok,
        recipientCount: dest.emails.length,
      };
    } catch (e) {
      return {
        channel: "email",
        configured: true,
        attempted: true,
        sent: false,
        recipientCount: dest.emails.length,
        error: e instanceof Error ? e.message : "send failed",
      };
    }
  }
  if (opts.channel === "slack") {
    if (!dest.slackWebhookUrl) {
      return { channel: "slack", configured: false, attempted: false, sent: false };
    }
    const r = await postJson(dest.slackWebhookUrl, buildSlackBody(slackText, payload), true);
    return {
      channel: "slack",
      configured: true,
      attempted: true,
      sent: r.ok,
      ...(r.ok ? {} : { error: r.error ?? "delivery failed" }),
    };
  }
  if (!dest.genericWebhookUrl) {
    return { channel: "webhook", configured: false, attempted: false, sent: false };
  }
  const r = await postJson(dest.genericWebhookUrl, JSON.stringify(payload), true);
  return {
    channel: "webhook",
    configured: true,
    attempted: true,
    sent: r.ok,
    ...(r.ok ? {} : { error: r.error ?? "delivery failed" }),
  };
}

export interface EvaluationResult {
  // What the evaluator decided. "no_failure" means the latest tick
  // succeeded (or there are no failed ticks); we resolve the in-app
  // alert and return without dispatching. "below_threshold" means
  // there is a streak but it hasn't crossed either threshold yet.
  // "snoozed" means the threshold was crossed but the admin has
  // muted alerts. "cooldown" means the threshold was crossed but
  // we paged recently. "alerted" means we dispatched on at least
  // one channel (or attempted to).
  decision:
    | "no_failure"
    | "below_threshold"
    | "snoozed"
    | "cooldown"
    | "alerted";
  streak: FailureStreak;
  thresholds: {
    consecFailures: number;
    failureHours: number;
    cooldownMs: number;
  };
  dispatch: DispatchResult | null;
}

/**
 * Evaluate the recent tick history for `purgerKey` and, if the
 * configured failure thresholds have been crossed, dispatch an
 * out-of-band alert on every configured channel. Always returns a
 * structured result so the caller (and the tests) can inspect the
 * decision without having to scrape logs.
 *
 * Side effects:
 *   - upserts an `admin_alerts` row whenever a streak is active so
 *     the admin notification bell + the email digest pick it up
 *     even if no out-of-band channel is configured
 *   - resolves the same alert when the latest tick succeeds (the
 *     purger has recovered)
 *   - records `last_alert_at` + `last_alert_streak` in
 *     `purger_failure_alert_state` to enforce the cooldown
 *
 * Wrapped end-to-end in a try/catch by callers so an alerting
 * failure (DB hiccup, slow Slack endpoint) never propagates back to
 * the purge tick — the tick is the authoritative outcome.
 */
export async function evaluatePurgerFailureAlert(opts: {
  purgerKey: PurgerKey;
  now?: Date;
}): Promise<EvaluationResult> {
  const now = opts.now ?? new Date();
  const consecThreshold = readConsecFailures();
  const failureHours = readFailureHours();
  const cooldownMs = readCooldownMs();
  const thresholds = {
    consecFailures: consecThreshold,
    failureHours,
    cooldownMs,
  };

  await ensureStateTable();
  // Pull enough history to evaluate either threshold. The longer of
  // (consecThreshold, ticks-needed-to-span-failureHours-at-1-tick-per-minute)
  // is a safe upper bound — at the default 24h purger interval we'll
  // really only ever see a handful of rows, but cap at 200 (the table's
  // own retention cap) so a misconfigured short-interval purger can't
  // make the SELECT pathological.
  //
  // Task #604: the filter-rescue purger doesn't carry a per-tick history
  // table — it only needs the last-tick signal for the retention card —
  // so we synthesize the streak directly from its singleton state row
  // instead of going through the history-aggregation path.
  const streak = opts.purgerKey === "filter_rescue"
    ? await loadFilterRescueStreak()
    : opts.purgerKey === "undo_staging"
      ? await loadUndoStagingStreak()
      : summarizeStreak(
          await loadRecentHistory(
            opts.purgerKey,
            Math.min(Math.max(consecThreshold + 1, 50), 200),
          ),
        );

  // Recovery / no failures: clear the in-app alert (if any) and bail.
  if (streak.count === 0) {
    try {
      await resolveAdminAlert(ADMIN_ALERT_CODES[opts.purgerKey]);
    } catch (e) {
      console.error("[PurgerAlerts] failed to resolve admin alert:", e);
    }
    // Task #508 — close out the open incident in the audit history if
    // we have one. Read the state row directly so we only record one
    // recovery row per streak (rather than one per successful tick
    // after a failure). The same UPSERT clears `open_incident_at` so
    // a subsequent recovery tick is a no-op for the history.
    try {
      const stateRes = await db.execute(sql`
        SELECT open_incident_at FROM purger_failure_alert_state
         WHERE purger_key = ${opts.purgerKey}
      `);
      const stateRow = (stateRes as unknown as {
        rows: Array<{ open_incident_at: string | Date | null }>;
      }).rows[0];
      if (stateRow?.open_incident_at) {
        await recordAlertHistory({
          purgerKey: opts.purgerKey,
          eventType: "recovered",
          severity: null,
          streakCount: 0,
          streakStartedAt: null,
          failureHoursElapsed: null,
          latestError: null,
          dispatch: null,
          occurredAt: now,
        });
        // Task #1291 — also clear `escalated_at` so a future incident
        // on the same purger can re-page on-call without being silently
        // suppressed by the prior incident's escalation marker.
        // Task #1300 — same rationale for the new `acknowledged_at` /
        // `acknowledged_by_user_id` columns: a fresh incident must not
        // inherit the previous incident's "I'm working on it" mute.
        await db.execute(sql`
          UPDATE purger_failure_alert_state
             SET open_incident_at = NULL,
                 escalated_at = NULL,
                 acknowledged_at = NULL,
                 acknowledged_by_user_id = NULL,
                 updated_at = NOW()
           WHERE purger_key = ${opts.purgerKey}
        `);
      }
    } catch (e) {
      console.error("[PurgerAlerts] failed to record recovery history:", e);
    }
    return { decision: "no_failure", streak, thresholds, dispatch: null };
  }

  const elapsedMs = streak.startedAt
    ? now.getTime() - streak.startedAt.getTime()
    : 0;
  const failureHoursElapsed = elapsedMs / (60 * 60 * 1000);
  const crossedConsec = streak.count >= consecThreshold;
  const crossedHours = failureHoursElapsed >= failureHours;

  if (!crossedConsec && !crossedHours) {
    return { decision: "below_threshold", streak, thresholds, dispatch: null };
  }

  // Always raise/refresh the in-app alert so the admin bell + the
  // email digest pick it up even if every external channel is
  // disabled or every dispatch attempt below fails. Severity escalates
  // to "critical" once the failure has been going for the full
  // failure_hours window (signals the streak is no longer transient).
  const severity: "warning" | "critical" = crossedHours ? "critical" : "warning";
  try {
    await upsertAdminAlert({
      code: ADMIN_ALERT_CODES[opts.purgerKey],
      title: `${PURGER_LABELS[opts.purgerKey]} has been failing repeatedly (${streak.count} consecutive ticks${
        streak.latestError ? `; latest: ${streak.latestError}` : ""
      })`,
      severity,
      payload: {
        purgerKey: opts.purgerKey,
        streakCount: streak.count,
        streakStartedAt: streak.startedAt?.toISOString() ?? null,
        failureHoursElapsed: Number(failureHoursElapsed.toFixed(2)),
        latestError: streak.latestError,
      },
    });
  } catch (e) {
    console.error("[PurgerAlerts] failed to upsert admin alert:", e);
  }

  // Read the per-purger state so we can honour the snooze + cooldown.
  const state = await getPurgerAlertState(opts.purgerKey);

  // Snooze: skip out-of-band dispatch until the snooze window expires.
  // The in-app alert is still raised above so admins can see the
  // active failure when they log in (snoozing is about not paging on-
  // call, not about hiding the issue).
  if (state.snoozedUntil && new Date(state.snoozedUntil).getTime() > now.getTime()) {
    return { decision: "snoozed", streak, thresholds, dispatch: null };
  }

  // Cooldown: don't re-page if we sent an alert recently. Cleared
  // automatically when the purger recovers (resolveAdminAlert path
  // above) — at the next failure streak the lastAlertAt is still
  // populated, but a successful tick in between has the same effect
  // as the cooldown elapsing because we re-evaluate the streak from
  // scratch on every tick.
  if (state.lastAlertAt) {
    const sinceLast = now.getTime() - new Date(state.lastAlertAt).getTime();
    if (sinceLast < cooldownMs) {
      return { decision: "cooldown", streak, thresholds, dispatch: null };
    }
  }

  // Dispatch on every configured channel. Each helper is best-effort
  // and never throws — failures are logged so we still record the
  // attempt in `last_alert_at` and don't immediately retry on the
  // next tick.
  const content = renderAlertContent({
    purgerKey: opts.purgerKey,
    streak,
    consecThreshold,
    failureHoursThreshold: failureHours,
    failureHoursElapsed,
  });
  const payload: Record<string, unknown> = {
    purgerKey: opts.purgerKey,
    label: PURGER_LABELS[opts.purgerKey],
    streakCount: streak.count,
    streakStartedAt: streak.startedAt?.toISOString() ?? null,
    failureHoursElapsed: Number(failureHoursElapsed.toFixed(2)),
    consecThreshold,
    failureHoursThreshold: failureHours,
    latestError: streak.latestError,
  };

  const [email, slack, webhook] = await Promise.all([
    dispatchEmail({ subject: content.subject, text: content.text }),
    dispatchSlack({ slackText: content.slackText, payload }),
    dispatchGenericWebhook({ payload }),
  ]);
  const dispatch: DispatchResult = { email, slack, webhook };

  // Record the page even if every channel was unconfigured / failed:
  // the alert decision is what we want to gate the cooldown on, not
  // delivery success. (If every channel is unconfigured we'd
  // otherwise re-evaluate every tick and rebuild the same payload
  // for nothing.)
  try {
    // Task #508 — also stamp `open_incident_at` on first dispatch
    // for this streak so the no_failure recovery path knows there is
    // an unresolved incident to close out in the audit history. We
    // use COALESCE on update so a re-page within the same streak
    // doesn't overwrite the original incident-start timestamp.
    await db.execute(sql`
      INSERT INTO purger_failure_alert_state
        (purger_key, last_alert_at, last_alert_streak,
         open_incident_at, updated_at)
      VALUES (${opts.purgerKey}, ${now.toISOString()}::timestamptz,
              ${streak.count}, ${now.toISOString()}::timestamptz, NOW())
      ON CONFLICT (purger_key) DO UPDATE SET
        last_alert_at      = EXCLUDED.last_alert_at,
        last_alert_streak  = EXCLUDED.last_alert_streak,
        open_incident_at   = COALESCE(purger_failure_alert_state.open_incident_at,
                                      EXCLUDED.open_incident_at),
        updated_at         = NOW()
    `);
  } catch (e) {
    console.error("[PurgerAlerts] failed to record last_alert_at:", e);
  }

  // Task #508 — append the dispatched alert to the audit history.
  // Best-effort; never throws because `recordAlertHistory` swallows
  // its own errors and the dispatch path must remain robust.
  await recordAlertHistory({
    purgerKey: opts.purgerKey,
    eventType: "alerted",
    severity,
    streakCount: streak.count,
    streakStartedAt: streak.startedAt,
    failureHoursElapsed: Number(failureHoursElapsed.toFixed(2)),
    latestError: streak.latestError,
    dispatch,
    occurredAt: now,
  });

  return { decision: "alerted", streak, thresholds, dispatch };
}

// =====================================================================
// Task #1403 — admin-driven re-dispatch.
//
// An admin looking at an active `repeated_failures` alert may see that a
// channel didn't actually deliver the page (e.g. Slack webhook rotated,
// SMTP briefly down). Rather than wait for the next purger tick (which
// is suppressed by the cooldown anyway), this lets them re-fire the page
// for the *currently open* incident on demand.
//
// Guards: there must be an open incident AND a still-active failure
// streak — re-paging a recovered/quiet purger would be misleading. It
// intentionally bypasses the cooldown and snooze gates (the admin is
// explicitly asking to send now), refreshes `last_alert_at`, and appends
// an `alerted` history row so the audit trail + the active-alert
// last-dispatch panel reflect the manual send.
// =====================================================================
export interface RedispatchResult {
  decision: "redispatched" | "no_open_incident" | "no_active_streak";
  streak: FailureStreak;
  state: PurgerAlertState;
  dispatch: DispatchResult | null;
}

export async function redispatchPurgerAlert(opts: {
  purgerKey: PurgerKey;
  now?: Date;
}): Promise<RedispatchResult> {
  const now = opts.now ?? new Date();
  const consecThreshold = readConsecFailures();
  const failureHours = readFailureHours();

  await ensureStateTable();
  await ensureHistoryTable();

  // Must have an open incident to re-page against.
  const state = await getPurgerAlertState(opts.purgerKey);
  if (!state.openIncidentAt) {
    const streak = await computeCurrentStreak(opts.purgerKey, consecThreshold);
    return { decision: "no_open_incident", streak, state, dispatch: null };
  }

  // Must still be actively failing — never re-page a recovered purger.
  const streak = await computeCurrentStreak(opts.purgerKey, consecThreshold);
  if (streak.count === 0) {
    return { decision: "no_active_streak", streak, state, dispatch: null };
  }

  const elapsedMs = streak.startedAt
    ? now.getTime() - streak.startedAt.getTime()
    : 0;
  const failureHoursElapsed = elapsedMs / (60 * 60 * 1000);
  const crossedHours = failureHoursElapsed >= failureHours;
  const severity: "warning" | "critical" = crossedHours ? "critical" : "warning";

  // Refresh the in-app admin alert so the bell + digest stay in sync
  // with the manual re-page.
  try {
    await upsertAdminAlert({
      code: ADMIN_ALERT_CODES[opts.purgerKey],
      title: `${PURGER_LABELS[opts.purgerKey]} has been failing repeatedly (${streak.count} consecutive ticks${
        streak.latestError ? `; latest: ${streak.latestError}` : ""
      })`,
      severity,
      payload: {
        purgerKey: opts.purgerKey,
        streakCount: streak.count,
        streakStartedAt: streak.startedAt?.toISOString() ?? null,
        failureHoursElapsed: Number(failureHoursElapsed.toFixed(2)),
        latestError: streak.latestError,
      },
    });
  } catch (e) {
    console.error("[PurgerAlerts] failed to upsert admin alert (redispatch):", e);
  }

  const content = renderAlertContent({
    purgerKey: opts.purgerKey,
    streak,
    consecThreshold,
    failureHoursThreshold: failureHours,
    failureHoursElapsed,
  });
  const payload: Record<string, unknown> = {
    purgerKey: opts.purgerKey,
    label: PURGER_LABELS[opts.purgerKey],
    streakCount: streak.count,
    streakStartedAt: streak.startedAt?.toISOString() ?? null,
    failureHoursElapsed: Number(failureHoursElapsed.toFixed(2)),
    consecThreshold,
    failureHoursThreshold: failureHours,
    latestError: streak.latestError,
    manualRedispatch: true,
  };

  const [email, slack, webhook] = await Promise.all([
    dispatchEmail({ subject: content.subject, text: content.text }),
    dispatchSlack({ slackText: content.slackText, payload }),
    dispatchGenericWebhook({ payload }),
  ]);
  const dispatch: DispatchResult = { email, slack, webhook };

  // Refresh last_alert_at (preserve the original open_incident_at via
  // COALESCE so the incident-age clock isn't reset by a manual re-send).
  try {
    await db.execute(sql`
      INSERT INTO purger_failure_alert_state
        (purger_key, last_alert_at, last_alert_streak,
         open_incident_at, updated_at)
      VALUES (${opts.purgerKey}, ${now.toISOString()}::timestamptz,
              ${streak.count}, ${now.toISOString()}::timestamptz, NOW())
      ON CONFLICT (purger_key) DO UPDATE SET
        last_alert_at      = EXCLUDED.last_alert_at,
        last_alert_streak  = EXCLUDED.last_alert_streak,
        open_incident_at   = COALESCE(purger_failure_alert_state.open_incident_at,
                                      EXCLUDED.open_incident_at),
        updated_at         = NOW()
    `);
  } catch (e) {
    console.error("[PurgerAlerts] failed to refresh last_alert_at (redispatch):", e);
  }

  await recordAlertHistory({
    purgerKey: opts.purgerKey,
    eventType: "alerted",
    severity,
    streakCount: streak.count,
    streakStartedAt: streak.startedAt,
    failureHoursElapsed: Number(failureHoursElapsed.toFixed(2)),
    latestError: streak.latestError,
    dispatch,
    occurredAt: now,
  });

  // Re-read so the returned state carries the fresh lastDispatch panel.
  const refreshed = await getPurgerAlertState(opts.purgerKey);
  return { decision: "redispatched", streak, state: refreshed, dispatch };
}

// Small wrapper around the per-purger streak loaders used by both the
// evaluator and the manual re-dispatch path so they stay in lock-step.
async function computeCurrentStreak(
  purgerKey: PurgerKey,
  consecThreshold: number,
): Promise<FailureStreak> {
  return purgerKey === "filter_rescue"
    ? await loadFilterRescueStreak()
    : purgerKey === "undo_staging"
      ? await loadUndoStagingStreak()
      : summarizeStreak(
          await loadRecentHistory(
            purgerKey,
            Math.min(Math.max(consecThreshold + 1, 50), 200),
          ),
        );
}

// =====================================================================
// Task #1291 — open-incident escalation.
//
// `evaluatePurgerFailureAlert` (above) records `open_incident_at` on
// the singleton state row when it dispatches the first alert of a
// streak, and clears it on recovery. The cooldown logic intentionally
// suppresses re-pages within that window so on-call doesn't get spammed
// every time the purger ticks — but that means an incident that quietly
// stays open for 12+ hours without recovering goes unnoticed unless an
// admin happens to open the Webhooks page.
//
// `evaluateOpenIncidentEscalations` closes that gap. On every tick it:
//   - SELECTs every state row with `open_incident_at` set
//   - for each, checks whether the open incident has been outstanding
//     for more than the configured threshold (default 12h, env-overridable)
//   - skips rows that are still snoozed (admin has muted on-call paging
//     while they investigate) or already escalated (the once-per-incident
//     gate)
//   - dispatches on every configured channel with a clearly-marked
//     "ESCALATED" subject/payload, refreshes the in-app admin alert at
//     `critical` severity, stamps `escalated_at`, and appends a history
//     row with `escalated=true`.
//
// All side effects are best-effort: the scheduler must never throw out
// of the timer callback, otherwise a single transient DB hiccup could
// deactivate paging for the rest of the process lifetime.
// =====================================================================

export interface OpenIncidentEscalationResult {
  purgerKey: PurgerKey;
  decision:
    | "no_open_incident"
    | "below_threshold"
    | "snoozed"
    | "acknowledged"
    | "already_escalated"
    | "escalated";
  openIncidentAt: string | null;
  hoursElapsed: number;
  thresholdHours: number;
  dispatch: DispatchResult | null;
}

interface OpenIncidentRow {
  purger_key: string;
  open_incident_at: string | Date | null;
  snoozed_until: string | Date | null;
  escalated_at: string | Date | null;
  // Task #1300 — admins can flag a long-running incident as "I'm
  // working on it" without snoozing future incidents; the escalator
  // treats this exactly the way it treats `escalated_at` (skip).
  acknowledged_at: string | Date | null;
  last_alert_streak: number | string | null;
}

function renderEscalationContent(opts: {
  purgerKey: PurgerKey;
  openedAt: Date;
  hoursElapsed: number;
  thresholdHours: number;
  streak: number;
}): { subject: string; text: string; slackText: string } {
  const label = PURGER_LABELS[opts.purgerKey];
  const opened = opts.openedAt.toISOString().slice(0, 19).replace("T", " ");
  const hrs = opts.hoursElapsed.toFixed(1);
  const subject = `[HIMS] ESCALATED: ${label} incident still open after ${hrs}h`;
  const text = [
    `${label} has had an open failure incident for ${hrs}h ` +
      `(threshold ${opts.thresholdHours}h) without recovering.`,
    `Incident opened at ${opened} UTC. Streak when last paged: ${opts.streak}.`,
    ``,
    `Open the admin Webhooks page to inspect the recent tick history ` +
      `and resolve the underlying issue.`,
  ].join("\n");
  const slackText =
    `:rotating_light: *ESCALATED — ${label}* — incident open for ${hrs}h ` +
    `(threshold ${opts.thresholdHours}h) without recovery.`;
  return { subject, text, slackText };
}

export async function evaluateOpenIncidentEscalations(opts?: {
  now?: Date;
}): Promise<OpenIncidentEscalationResult[]> {
  await ensureStateTable();
  await ensureHistoryTable();
  const now = opts?.now ?? new Date();
  const thresholdHours = readEscalateHours();
  const thresholdMs = thresholdHours * 60 * 60 * 1000;

  // Task #1300 — `acknowledged_at IS NULL` lets the SELECT skip
  // already-acknowledged incidents at the row-source level (no
  // unnecessary per-row work below). The Postgres planner happily
  // applies the predicate even though we still re-check it below for
  // the per-row `decision: "acknowledged"` shortcut.
  const r = await db.execute(sql`
    SELECT purger_key, open_incident_at, snoozed_until, escalated_at,
           acknowledged_at, last_alert_streak
      FROM purger_failure_alert_state
     WHERE open_incident_at IS NOT NULL
  `);
  const rows = (r as unknown as { rows: OpenIncidentRow[] }).rows;

  const results: OpenIncidentEscalationResult[] = [];
  for (const row of rows) {
    if (!isPurgerKey(row.purger_key)) continue;
    const openedAt = row.open_incident_at
      ? row.open_incident_at instanceof Date
        ? row.open_incident_at
        : new Date(row.open_incident_at)
      : null;
    if (!openedAt) {
      results.push({
        purgerKey: row.purger_key,
        decision: "no_open_incident",
        openIncidentAt: null,
        hoursElapsed: 0,
        thresholdHours,
        dispatch: null,
      });
      continue;
    }
    const elapsedMs = now.getTime() - openedAt.getTime();
    const hoursElapsed = elapsedMs / (60 * 60 * 1000);
    if (elapsedMs < thresholdMs) {
      results.push({
        purgerKey: row.purger_key,
        decision: "below_threshold",
        openIncidentAt: openedAt.toISOString(),
        hoursElapsed,
        thresholdHours,
        dispatch: null,
      });
      continue;
    }
    if (row.escalated_at) {
      results.push({
        purgerKey: row.purger_key,
        decision: "already_escalated",
        openIncidentAt: openedAt.toISOString(),
        hoursElapsed,
        thresholdHours,
        dispatch: null,
      });
      continue;
    }
    // Task #1300 — admin has acknowledged the incident ("I'm working
    // on it"); skip the re-page exactly the way `escalated_at` already
    // does. The in-app alert and history row are left intact so the
    // bell + email digest still surface the underlying failure.
    if (row.acknowledged_at) {
      results.push({
        purgerKey: row.purger_key,
        decision: "acknowledged",
        openIncidentAt: openedAt.toISOString(),
        hoursElapsed,
        thresholdHours,
        dispatch: null,
      });
      continue;
    }
    const snoozedUntil = row.snoozed_until
      ? row.snoozed_until instanceof Date
        ? row.snoozed_until
        : new Date(row.snoozed_until)
      : null;
    if (snoozedUntil && snoozedUntil.getTime() > now.getTime()) {
      // Same policy as the first-cross dispatch: snooze mutes on-call
      // paging but the in-app alert is left alone (admins can still see
      // the incident in the bell + the existing critical admin alert).
      results.push({
        purgerKey: row.purger_key,
        decision: "snoozed",
        openIncidentAt: openedAt.toISOString(),
        hoursElapsed,
        thresholdHours,
        dispatch: null,
      });
      continue;
    }

    const streak = Number(row.last_alert_streak ?? 0);
    const content = renderEscalationContent({
      purgerKey: row.purger_key,
      openedAt,
      hoursElapsed,
      thresholdHours,
      streak,
    });
    const payload: Record<string, unknown> = {
      purgerKey: row.purger_key,
      label: PURGER_LABELS[row.purger_key],
      escalation: true,
      openIncidentAt: openedAt.toISOString(),
      hoursElapsed: Number(hoursElapsed.toFixed(2)),
      thresholdHours,
      streakCount: streak,
    };

    const [email, slack, webhook] = await Promise.all([
      dispatchEmail({ subject: content.subject, text: content.text }),
      dispatchSlack({ slackText: content.slackText, payload }),
      dispatchGenericWebhook({ payload }),
    ]);
    const dispatch: DispatchResult = { email, slack, webhook };

    // Refresh the in-app admin alert at critical severity so the bell +
    // the email digest carry the escalation signal even if every
    // out-of-band channel is unconfigured.
    try {
      await upsertAdminAlert({
        code: ADMIN_ALERT_CODES[row.purger_key],
        title:
          `${PURGER_LABELS[row.purger_key]} incident still open after ` +
          `${hoursElapsed.toFixed(1)}h — escalated to on-call`,
        severity: "critical",
        payload,
      });
    } catch (e) {
      console.error("[PurgerAlerts] failed to upsert escalation admin alert:", e);
    }

    // Stamp the once-per-incident escalation marker so a subsequent
    // tick doesn't re-page on-call again until the incident has
    // recovered (which clears `escalated_at` in the recovery path).
    try {
      await db.execute(sql`
        UPDATE purger_failure_alert_state
           SET escalated_at = ${now.toISOString()}::timestamptz,
               escalation_count = COALESCE(escalation_count, 0) + 1,
               updated_at = NOW()
         WHERE purger_key = ${row.purger_key}
      `);
    } catch (e) {
      console.error("[PurgerAlerts] failed to mark escalation:", e);
    }

    await recordAlertHistory({
      purgerKey: row.purger_key,
      eventType: "alerted",
      severity: "critical",
      streakCount: streak,
      streakStartedAt: openedAt,
      failureHoursElapsed: Number(hoursElapsed.toFixed(2)),
      latestError: null,
      dispatch,
      escalated: true,
      occurredAt: now,
    });

    results.push({
      purgerKey: row.purger_key,
      decision: "escalated",
      openIncidentAt: openedAt.toISOString(),
      hoursElapsed,
      thresholdHours,
      dispatch,
    });
  }
  return results;
}

let escalatorTimer: NodeJS.Timeout | null = null;

/**
 * Periodic scheduler that calls `evaluateOpenIncidentEscalations` so
 * long-running open incidents re-page on-call once. Idempotent (a
 * second start is a no-op so duplicate boot calls don't double up).
 * Errors inside the tick are swallowed — alerting must never crash
 * the API process.
 */
export function startPurgerIncidentEscalator(intervalMs?: number): void {
  if (escalatorTimer) return;
  const iv = intervalMs ?? readEscalatorIntervalMs();
  escalatorTimer = setInterval(() => {
    void evaluateOpenIncidentEscalations().catch(e =>
      console.error("[PurgerAlerts] escalator tick error:", e),
    );
  }, iv);
  if (typeof escalatorTimer.unref === "function") escalatorTimer.unref();
  console.log(
    `[PurgerAlerts] open-incident escalator armed ` +
      `(every ${iv}ms, threshold ${readEscalateHours()}h)`,
  );
}

export function stopPurgerIncidentEscalator(): void {
  if (escalatorTimer) {
    clearInterval(escalatorTimer);
    escalatorTimer = null;
  }
}
