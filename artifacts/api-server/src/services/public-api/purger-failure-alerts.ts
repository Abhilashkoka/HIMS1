import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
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

export type PurgerKey = "shared_view_events" | "delivery_body" | "filter_rescue";

const PURGER_KEYS: readonly PurgerKey[] = [
  "shared_view_events",
  "delivery_body",
  // Task #604 — the filter-rescue events purger (Task #538) joins the
  // alerting pipeline. Unlike the other two purgers it doesn't carry a
  // per-tick history table; we synthesize the streak from the singleton
  // state row in `loadFilterRescueStreak` below.
  "filter_rescue",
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
};

// Stable admin-alert codes so repeat upserts hit the same row (and so the
// "dismiss" endpoint can target the right alert). Distinct per purger so
// resolving one doesn't silently clear the other.
const ADMIN_ALERT_CODES: Record<PurgerKey, string> = {
  shared_view_events: "webhooks.shared_view_events_purger.repeated_failures",
  delivery_body: "webhooks.delivery_body_purger.repeated_failures",
  filter_rescue: "webhooks.filter_rescue_purger.repeated_failures",
};

// Defaults match the wording in the task spec ("e.g. 3 consecutive failures
// or 6h of failures"). Cooldown stops a 24h-interval purger from
// re-paging on every subsequent failed tick — admins can lower it when
// debugging by setting the env var.
export const DEFAULT_CONSEC_FAILURES = 3;
export const DEFAULT_FAILURE_HOURS = 6;
export const DEFAULT_COOLDOWN_HOURS = 6;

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
    })().catch(err => {
      stateTableReady = null;
      throw err;
    });
  }
  return stateTableReady;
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
}

interface StateRow {
  purger_key: string;
  last_alert_at: string | Date | null;
  last_alert_streak: number | string | null;
  snoozed_until: string | Date | null;
  snoozed_by_user_id: number | string | null;
  snoozed_at: string | Date | null;
}

function rowToState(row: StateRow | undefined, key: PurgerKey): PurgerAlertState {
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
    emailConfigured: isEmailConfigured(),
    slackConfigured: !!process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"],
    webhookConfigured: !!process.env["PURGER_ALERT_WEBHOOK_URL"],
  };
}

export async function getPurgerAlertState(key: PurgerKey): Promise<PurgerAlertState> {
  await ensureStateTable();
  const r = await db.execute(sql`
    SELECT purger_key, last_alert_at, last_alert_streak,
           snoozed_until, snoozed_by_user_id, snoozed_at
      FROM purger_failure_alert_state
     WHERE purger_key = ${key}
  `);
  const row = (r as unknown as { rows: StateRow[] }).rows[0];
  return rowToState(row, key);
}

export async function listPurgerAlertStates(): Promise<PurgerAlertState[]> {
  await ensureStateTable();
  const r = await db.execute(sql`
    SELECT purger_key, last_alert_at, last_alert_streak,
           snoozed_until, snoozed_by_user_id, snoozed_at
      FROM purger_failure_alert_state
  `);
  const rows = (r as unknown as { rows: StateRow[] }).rows;
  const byKey = new Map<string, StateRow>();
  for (const row of rows) byKey.set(row.purger_key, row);
  // Always return one entry per known purger so the UI can render both
  // cards even when a purger has never failed (and so has no row).
  return PURGER_KEYS.map(k => rowToState(byKey.get(k), k));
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

interface DispatchResult {
  email: { attempted: boolean; sent: boolean; recipientCount: number };
  slack: { attempted: boolean; sent: boolean };
  webhook: { attempted: boolean; sent: boolean };
}

async function dispatchEmail(opts: {
  subject: string;
  text: string;
}): Promise<DispatchResult["email"]> {
  if (!isEmailConfigured()) {
    return { attempted: false, sent: false, recipientCount: 0 };
  }
  const [adminEmails, extras] = await Promise.all([
    resolvePlatformAdminEmails(),
    getDigestExtraRecipients().catch(() => [] as string[]),
  ]);
  const recipients = [...new Set([...adminEmails, ...extras])].sort();
  if (recipients.length === 0) {
    return { attempted: false, sent: false, recipientCount: 0 };
  }
  try {
    const ok = await sendMail({
      to: recipients,
      subject: opts.subject,
      text: opts.text,
    });
    return { attempted: true, sent: ok, recipientCount: recipients.length };
  } catch (e) {
    console.error("[PurgerAlerts] email dispatch failed:", e);
    return { attempted: true, sent: false, recipientCount: recipients.length };
  }
}

async function dispatchSlack(opts: {
  slackText: string;
  payload: Record<string, unknown>;
}): Promise<DispatchResult["slack"]> {
  const url = process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"];
  if (!url) return { attempted: false, sent: false };
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Slack's incoming-webhook contract only requires `text`; the
      // structured payload tags along under `attachments[0].fields`
      // for users who want to grep the message in their channel
      // history (most admins won't see it but it's free to include).
      body: JSON.stringify({
        text: opts.slackText,
        attachments: [
          {
            color: "danger",
            fields: Object.entries(opts.payload).map(([k, v]) => ({
              title: k,
              value: typeof v === "string" ? v : JSON.stringify(v),
              short: true,
            })),
          },
        ],
      }),
    });
    return { attempted: true, sent: resp.ok };
  } catch (e) {
    console.error("[PurgerAlerts] Slack dispatch failed:", e);
    return { attempted: true, sent: false };
  }
}

async function dispatchGenericWebhook(opts: {
  payload: Record<string, unknown>;
}): Promise<DispatchResult["webhook"]> {
  const url = process.env["PURGER_ALERT_WEBHOOK_URL"];
  if (!url) return { attempted: false, sent: false };
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts.payload),
    });
    return { attempted: true, sent: resp.ok };
  } catch (e) {
    console.error("[PurgerAlerts] generic webhook dispatch failed:", e);
    return { attempted: true, sent: false };
  }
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
    await db.execute(sql`
      INSERT INTO purger_failure_alert_state
        (purger_key, last_alert_at, last_alert_streak, updated_at)
      VALUES (${opts.purgerKey}, ${now.toISOString()}::timestamptz,
              ${streak.count}, NOW())
      ON CONFLICT (purger_key) DO UPDATE SET
        last_alert_at      = EXCLUDED.last_alert_at,
        last_alert_streak  = EXCLUDED.last_alert_streak,
        updated_at         = NOW()
    `);
  } catch (e) {
    console.error("[PurgerAlerts] failed to record last_alert_at:", e);
  }

  return { decision: "alerted", streak, thresholds, dispatch };
}
