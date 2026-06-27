import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "./email";
import {
  buildAdminPurgerDigestUrl,
  getPurgerDigestRecipients,
  getPurgerDigestSettings,
} from "./webhook-purger-digest";
import { resolveAdminAlert, upsertAdminAlert } from "./admin-alerts";

/**
 * Task #1327 — passive email alert when the webhook purger daily
 * digest hasn't been sent within its cadence + grace window.
 *
 * Why this exists: the Webhooks page already shows an amber "Digest
 * overdue" chip (see `purgerDigestOverdueInfo` in
 * WebhookSubscriptions.tsx) that triggers when the most recent
 * `webhook_purger_digest_log` entry is older than 24h + 2h grace.
 * That only helps admins who happen to open the page. A passive
 * email mirrors the same signal into admins' inboxes so a stalled
 * digest is noticed even when nobody is looking at the Webhooks
 * page.
 *
 * Cadence + grace match the chip: 24h cadence + 2h grace, so this
 * fires when the most recent successful (or even skipped) digest log
 * row is older than ~26 hours.
 *
 * Rate limiting: we keep a singleton state row that records the last
 * alert email's timestamp. While the digest stays overdue we re-send
 * the alert at most once every `repeatHours` (default 24h) so admins
 * are reminded daily without being spammed every minute. On recovery
 * (a fresh digest log row inside the cadence window) a single
 * "recovered" email is sent and the state flips back to healthy.
 */

const ADMIN_ALERT_CODE = "webhook.purger_digest.overdue";

const CADENCE_HOURS = 24;
const DEFAULT_GRACE_HOURS = 2;
const DEFAULT_REPEAT_HOURS = 24;

let stateTableReady: Promise<void> | null = null;

function ensureStateTable(): Promise<void> {
  if (!stateTableReady) {
    stateTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_purger_digest_overdue_alert_state (
          id                     INTEGER PRIMARY KEY DEFAULT 1,
          state                  TEXT NOT NULL DEFAULT 'healthy',
          state_since            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_overdue_hours     INTEGER NOT NULL DEFAULT 0,
          last_alert_sent_at     TIMESTAMPTZ,
          last_recovery_sent_at  TIMESTAMPTZ,
          updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT webhook_purger_digest_overdue_alert_state_singleton CHECK (id = 1)
        )
      `);
      await db.execute(sql`
        INSERT INTO webhook_purger_digest_overdue_alert_state (id)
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

export interface DigestOverdueAlertState {
  state: "healthy" | "alerting";
  stateSince: string;
  lastOverdueHours: number;
  lastAlertSentAt: string | null;
  lastRecoverySentAt: string | null;
  updatedAt: string;
}

interface DbStateRow {
  state: string;
  state_since: string | Date;
  last_overdue_hours: number | string;
  last_alert_sent_at: string | Date | null;
  last_recovery_sent_at: string | Date | null;
  updated_at: string | Date;
}

function iso(v: string | Date | null): string | null {
  if (v === null) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function rowToState(r: DbStateRow): DigestOverdueAlertState {
  return {
    state: r.state === "alerting" ? "alerting" : "healthy",
    stateSince: iso(r.state_since) ?? new Date(0).toISOString(),
    lastOverdueHours: Number(r.last_overdue_hours ?? 0),
    lastAlertSentAt: iso(r.last_alert_sent_at),
    lastRecoverySentAt: iso(r.last_recovery_sent_at),
    updatedAt: iso(r.updated_at) ?? new Date(0).toISOString(),
  };
}

export async function getDigestOverdueAlertState(): Promise<DigestOverdueAlertState> {
  await ensureStateTable();
  const r = await db.execute(sql`
    SELECT state, state_since, last_overdue_hours,
           last_alert_sent_at, last_recovery_sent_at, updated_at
      FROM webhook_purger_digest_overdue_alert_state
     WHERE id = 1
  `);
  const row = r.rows[0] as unknown as DbStateRow | undefined;
  if (!row) {
    const z = new Date(0).toISOString();
    return {
      state: "healthy",
      stateSince: z,
      lastOverdueHours: 0,
      lastAlertSentAt: null,
      lastRecoverySentAt: null,
      updatedAt: z,
    };
  }
  return rowToState(row);
}

function readGraceHours(): number {
  const n = Number(process.env["WEBHOOK_PURGER_DIGEST_OVERDUE_GRACE_HOURS"]);
  return Number.isFinite(n) && n >= 0 && n <= 168
    ? Math.floor(n)
    : DEFAULT_GRACE_HOURS;
}

function readRepeatHours(): number {
  const n = Number(process.env["WEBHOOK_PURGER_DIGEST_OVERDUE_REPEAT_HOURS"]);
  return Number.isFinite(n) && n >= 1 && n <= 7 * 24
    ? Math.floor(n)
    : DEFAULT_REPEAT_HOURS;
}

/**
 * Public accessor for the rate-limit (repeat) window in hours so the
 * Webhooks admin page can surface "reminders throttled to once every
 * Nh" in the overdue-alert tooltip without duplicating the env-var
 * parsing rules.
 */
export function getDigestOverdueRepeatHours(): number {
  return readRepeatHours();
}

export interface DigestOverdueEvaluationInput {
  /** Sent-at timestamp of the most recent digest log row, or null
   *  when no digest has ever been logged (fresh install / table just
   *  bootstrapped). */
  lastSentAt: string | null;
  /** Cadence in hours. Always 24 for the daily digest today. */
  cadenceHours: number;
  /** Grace period in hours before flagging overdue. */
  graceHours: number;
  now: Date;
}

export interface DigestOverdueEvaluationResult {
  status: "healthy" | "overdue" | "unknown";
  /** Whole hours since the last digest log row, 0 when unknown. */
  ageHours: number;
  /** Hours past the cadence + grace deadline; 0 when not overdue. */
  overdueHours: number;
  cadenceHours: number;
  graceHours: number;
  lastSentAt: string | null;
}

/**
 * Pure evaluator — given the most recent digest log timestamp and
 * the configured cadence + grace, decide whether the digest is
 * currently overdue. Returns `unknown` when no digest has ever been
 * logged: we deliberately do not alert in that case because a brand
 * new install / first-ever boot would otherwise alert immediately
 * before the scheduler has had a chance to send its first digest.
 */
export function evaluateDigestOverdue(
  input: DigestOverdueEvaluationInput,
): DigestOverdueEvaluationResult {
  const cadenceHours = Math.max(1, input.cadenceHours);
  const graceHours = Math.max(0, input.graceHours);
  if (!input.lastSentAt) {
    return {
      status: "unknown",
      ageHours: 0,
      overdueHours: 0,
      cadenceHours,
      graceHours,
      lastSentAt: null,
    };
  }
  const lastMs = new Date(input.lastSentAt).getTime();
  if (!Number.isFinite(lastMs)) {
    return {
      status: "unknown",
      ageHours: 0,
      overdueHours: 0,
      cadenceHours,
      graceHours,
      lastSentAt: input.lastSentAt,
    };
  }
  const ageMs = input.now.getTime() - lastMs;
  const ageHours = Math.max(0, Math.floor(ageMs / (60 * 60 * 1000)));
  const deadlineMs = (cadenceHours + graceHours) * 60 * 60 * 1000;
  if (ageMs <= deadlineMs) {
    return {
      status: "healthy",
      ageHours,
      overdueHours: 0,
      cadenceHours,
      graceHours,
      lastSentAt: input.lastSentAt,
    };
  }
  const overdueHours = Math.max(
    1,
    Math.floor((ageMs - deadlineMs) / (60 * 60 * 1000)) + 1,
  );
  return {
    status: "overdue",
    ageHours,
    overdueHours,
    cadenceHours,
    graceHours,
    lastSentAt: input.lastSentAt,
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

export interface DigestOverdueRender {
  subject: string;
  text: string;
  html: string;
}

export function renderDigestOverdueAlertEmail(
  result: DigestOverdueEvaluationResult,
  link: string,
): DigestOverdueRender {
  const last = result.lastSentAt ?? "(never)";
  const subject =
    `[HIMS] Webhook purger daily digest is overdue ` +
    `(${result.ageHours}h since last send)`;
  const text = [
    `Webhook purger daily digest is overdue`,
    ``,
    `The most recent webhook purger digest was sent ${result.ageHours} hour(s) ago,`,
    `which is past the configured cadence of ${result.cadenceHours}h plus a`,
    `${result.graceHours}h grace window. The scheduler may have stopped, the`,
    `digest job may be failing, or the API server may have been offline.`,
    ``,
    `Last digest sent at: ${last}`,
    ``,
    `Open the Purger Digest admin panel to review the most recent log`,
    `entries and resend a test digest: ${link}`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px;color:#B45309">Webhook purger daily digest is overdue</h2>
    <p style="margin:0 0 12px 0">The most recent webhook purger digest was sent <strong>${result.ageHours} hour${result.ageHours === 1 ? "" : "s"}</strong> ago, which is past the configured cadence of <strong>${result.cadenceHours}h</strong> plus a <strong>${result.graceHours}h</strong> grace window.</p>
    <p style="margin:0 0 12px 0;color:#374151">The scheduler may have stopped, the digest job may be failing, or the API server may have been offline. Open the Purger Digest admin panel to review the most recent log entries and resend a test digest.</p>
    <table style="border-collapse:collapse;width:100%;max-width:520px">
      <tr><td style="padding:4px 8px;color:#6B7280">Last digest sent</td><td style="padding:4px 8px;font-weight:600">${escapeHtml(last)}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Hours since last send</td><td style="padding:4px 8px;font-weight:600">${result.ageHours}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Cadence + grace</td><td style="padding:4px 8px">${result.cadenceHours}h + ${result.graceHours}h</td></tr>
    </table>
    <p style="margin-top:16px"><a href="${escapeHtml(link)}" style="color:#2563EB">Open the Purger Digest &rarr;</a></p>
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">
      You are receiving this because you are listed as an org admin, finance lead, or configured recipient for HIMS webhook purger digests. Reminder emails are throttled to at most once every 24h while the digest remains overdue.
    </p>
  </div>`;
  return { subject, text, html };
}

export function renderDigestOverdueRecoveryEmail(
  result: DigestOverdueEvaluationResult,
  link: string,
  recoveredAt: Date,
): DigestOverdueRender {
  const ts = recoveredAt.toISOString();
  const last = result.lastSentAt ?? "(unknown)";
  const subject = `[HIMS] Webhook purger digest recovered — back on schedule`;
  const text = [
    `Webhook purger daily digest — recovered`,
    ``,
    `A fresh digest log entry has been recorded as of ${ts}.`,
    `Last digest sent at: ${last} (${result.ageHours}h ago).`,
    ``,
    `Open the Purger Digest: ${link}`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px;color:#047857">Webhook purger digest recovered</h2>
    <p style="margin:0 0 12px 0">A fresh digest log entry has been recorded as of <strong>${escapeHtml(ts)}</strong>.</p>
    <p style="margin:0 0 12px 0;color:#374151">Last digest sent at <strong>${escapeHtml(last)}</strong> (${result.ageHours}h ago).</p>
    <p style="margin-top:16px"><a href="${escapeHtml(link)}" style="color:#2563EB">Open the Purger Digest &rarr;</a></p>
  </div>`;
  return { subject, text, html };
}

async function sendToRecipients(
  recipients: string[],
  msg: DigestOverdueRender,
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  // Per-recipient send — same isolation pattern as the digest itself
  // and the stall-count alert, so addresses from different orgs never
  // appear in each other's To headers.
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

async function recordState(
  state: "healthy" | "alerting",
  overdueHours: number,
  whenAlerted: Date | null,
  whenRecovered: Date | null,
  stateSince: Date,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO webhook_purger_digest_overdue_alert_state
      (id, state, state_since, last_overdue_hours,
       last_alert_sent_at, last_recovery_sent_at, updated_at)
    VALUES
      (1, ${state}, ${stateSince.toISOString()}::timestamptz, ${overdueHours},
       ${whenAlerted ? whenAlerted.toISOString() : null}::timestamptz,
       ${whenRecovered ? whenRecovered.toISOString() : null}::timestamptz,
       NOW())
    ON CONFLICT (id) DO UPDATE
      SET state = EXCLUDED.state,
          state_since = EXCLUDED.state_since,
          last_overdue_hours = EXCLUDED.last_overdue_hours,
          last_alert_sent_at = COALESCE(EXCLUDED.last_alert_sent_at, webhook_purger_digest_overdue_alert_state.last_alert_sent_at),
          last_recovery_sent_at = COALESCE(EXCLUDED.last_recovery_sent_at, webhook_purger_digest_overdue_alert_state.last_recovery_sent_at),
          updated_at = NOW()
  `);
}

export type DigestOverdueTickStatus =
  | "no_change"
  | "unknown"
  | "alert_sent"
  | "alert_repeated"
  | "recovery_sent"
  | "skipped_no_recipients"
  | "skipped_email_disabled"
  | "skipped_rate_limited"
  | "send_failed";

export interface DigestOverdueTickResult {
  status: DigestOverdueTickStatus;
  evaluation: DigestOverdueEvaluationResult | null;
  alertSent: boolean;
  recoverySent: boolean;
  transitioned: boolean;
}

/**
 * Look up the most recent `webhook_purger_digest_log` row's
 * `sent_at`. Reads the table directly (rather than going through
 * `listPurgerDigestLog`) because we only need the single newest
 * timestamp and want to avoid loading rows we don't use.
 *
 * If the table doesn't exist yet (cold start before the digest
 * service has run its bootstrap) we return null and the evaluator
 * stays in `unknown`.
 */
async function readLatestDigestSentAt(): Promise<string | null> {
  try {
    const r = await db.execute(sql`
      SELECT sent_at FROM webhook_purger_digest_log
       ORDER BY sent_at DESC
       LIMIT 1
    `);
    const row = r.rows[0] as { sent_at?: string | Date } | undefined;
    if (!row?.sent_at) return null;
    return row.sent_at instanceof Date
      ? row.sent_at.toISOString()
      : new Date(row.sent_at).toISOString();
  } catch {
    return null;
  }
}

/**
 * Single tick of the overdue-digest alerter — checks whether the
 * most recent digest log row is older than the cadence + grace, then
 * transitions the persisted state machine and emails admins. Runs
 * inside the same per-minute scheduler tick as the digest itself,
 * the realtime stall alerter and the rolling stall-count alerter.
 */
export async function tickDigestOverdueAlert(
  now: Date = new Date(),
): Promise<DigestOverdueTickResult> {
  await ensureStateTable();

  // Respect the master toggle on the digest itself. If the operator
  // has disabled the digest entirely, there's nothing meaningful to
  // alert about — flip any active alert back to healthy and exit.
  const digestSettings = await getPurgerDigestSettings();
  if (!digestSettings.enabled) {
    const cur = await getDigestOverdueAlertState();
    if (cur.state === "alerting") {
      await resolveAdminAlert(ADMIN_ALERT_CODE);
      await recordState("healthy", 0, null, null, now);
    }
    return {
      status: "no_change",
      evaluation: null,
      alertSent: false,
      recoverySent: false,
      transitioned: cur.state === "alerting",
    };
  }

  const lastSentAt = await readLatestDigestSentAt();
  const graceHours = readGraceHours();
  const evaluation = evaluateDigestOverdue({
    lastSentAt,
    cadenceHours: CADENCE_HOURS,
    graceHours,
    now,
  });

  const cur = await getDigestOverdueAlertState();
  const wasAlerting = cur.state === "alerting";

  if (evaluation.status === "unknown") {
    // Fresh install / no digest log rows yet. Leave any prior alert
    // state alone (extremely unlikely to be alerting in that case)
    // and do not raise a new alert — we wait until the scheduler has
    // had a chance to send its first digest.
    return {
      status: "unknown",
      evaluation,
      alertSent: false,
      recoverySent: false,
      transitioned: false,
    };
  }

  const isOverdue = evaluation.status === "overdue";

  // ---------- Falling edge: recovered ----------
  if (wasAlerting && !isOverdue) {
    // Resolve the bell entry first; email is best-effort.
    await resolveAdminAlert(ADMIN_ALERT_CODE);
    const recipients = await getPurgerDigestRecipients(
      digestSettings.extraRecipients,
    );
    if (recipients.length === 0) {
      await recordState("healthy", 0, null, now, now);
      return {
        status: "skipped_no_recipients",
        evaluation,
        alertSent: false,
        recoverySent: false,
        transitioned: true,
      };
    }
    if (!isEmailConfigured()) {
      await recordState("healthy", 0, null, now, now);
      return {
        status: "skipped_email_disabled",
        evaluation,
        alertSent: false,
        recoverySent: false,
        transitioned: true,
      };
    }
    const link = buildAdminPurgerDigestUrl();
    const msg = renderDigestOverdueRecoveryEmail(evaluation, link, now);
    const r = await sendToRecipients(recipients, msg);
    if (r.sent === 0) {
      // Flip state regardless — the underlying condition is gone, so
      // the next tick should NOT keep re-resolving. The bell already
      // reflects the recovery.
      await recordState("healthy", 0, null, null, now);
      return {
        status: "send_failed",
        evaluation,
        alertSent: false,
        recoverySent: false,
        transitioned: true,
      };
    }
    await recordState("healthy", 0, null, now, now);
    return {
      status: "recovery_sent",
      evaluation,
      alertSent: false,
      recoverySent: true,
      transitioned: true,
    };
  }

  // ---------- Steady-state healthy ----------
  if (!isOverdue) {
    return {
      status: "no_change",
      evaluation,
      alertSent: false,
      recoverySent: false,
      transitioned: false,
    };
  }

  // ---------- Overdue: either rising edge or rate-limited repeat ----------
  // Raise the in-app alert idempotently up front so admins see the
  // signal in the bell even when SMTP is misconfigured. upsertAdminAlert
  // is idempotent on `code` so calling every tick is safe.
  await upsertAdminAlert({
    code: ADMIN_ALERT_CODE,
    title: `Webhook purger digest overdue — ${evaluation.ageHours}h since last send`,
    severity: "warning",
    payload: {
      kind: "webhook_purger_digest_overdue",
      ageHours: evaluation.ageHours,
      overdueHours: evaluation.overdueHours,
      cadenceHours: evaluation.cadenceHours,
      graceHours: evaluation.graceHours,
      lastSentAt: evaluation.lastSentAt,
    },
    orgId: null,
  });

  // Rate-limit repeat emails while the digest stays overdue.
  const repeatHours = readRepeatHours();
  const lastAlertMs = cur.lastAlertSentAt
    ? new Date(cur.lastAlertSentAt).getTime()
    : 0;
  const repeatDueMs = lastAlertMs + repeatHours * 60 * 60 * 1000;
  const isRepeatDue = !wasAlerting || now.getTime() >= repeatDueMs;

  if (!isRepeatDue) {
    // Refresh the persisted snapshot (overdueHours grows over time)
    // without sending an email.
    await recordState(
      "alerting",
      evaluation.overdueHours,
      null,
      null,
      new Date(cur.stateSince),
    );
    return {
      status: "skipped_rate_limited",
      evaluation,
      alertSent: false,
      recoverySent: false,
      transitioned: false,
    };
  }

  const recipients = await getPurgerDigestRecipients(
    digestSettings.extraRecipients,
  );
  if (recipients.length === 0) {
    // Persist alerting state so the rising edge isn't repeatedly
    // re-detected once recipients ARE configured.
    await recordState(
      "alerting",
      evaluation.overdueHours,
      null,
      null,
      wasAlerting ? new Date(cur.stateSince) : now,
    );
    return {
      status: "skipped_no_recipients",
      evaluation,
      alertSent: false,
      recoverySent: false,
      transitioned: !wasAlerting,
    };
  }
  if (!isEmailConfigured()) {
    await recordState(
      "alerting",
      evaluation.overdueHours,
      null,
      null,
      wasAlerting ? new Date(cur.stateSince) : now,
    );
    return {
      status: "skipped_email_disabled",
      evaluation,
      alertSent: false,
      recoverySent: false,
      transitioned: !wasAlerting,
    };
  }

  const link = buildAdminPurgerDigestUrl();
  const msg = renderDigestOverdueAlertEmail(evaluation, link);
  const r = await sendToRecipients(recipients, msg);
  if (r.sent === 0) {
    // Don't advance lastAlertSentAt so the next tick retries. Still
    // flip the state to alerting so we don't keep treating this as a
    // rising edge.
    await recordState(
      "alerting",
      evaluation.overdueHours,
      null,
      null,
      wasAlerting ? new Date(cur.stateSince) : now,
    );
    return {
      status: "send_failed",
      evaluation,
      alertSent: false,
      recoverySent: false,
      transitioned: !wasAlerting,
    };
  }

  await recordState(
    "alerting",
    evaluation.overdueHours,
    now,
    null,
    wasAlerting ? new Date(cur.stateSince) : now,
  );
  return {
    status: wasAlerting ? "alert_repeated" : "alert_sent",
    evaluation,
    alertSent: true,
    recoverySent: false,
    transitioned: !wasAlerting,
  };
}
