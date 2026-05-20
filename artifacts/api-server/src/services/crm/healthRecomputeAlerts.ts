/**
 * CRM Health-Score Recompute Alerts (Task #618)
 *
 * Background:
 *   The nightly scheduler (`crmSchedulers.ts`) calls
 *   `healthScoreService.recomputeAll()` once a day. Every per-org pass of
 *   that recompute appends a row to `crm_health_recompute_runs` with the
 *   `(ok, failed, total)` tally and `started_at`/`completed_at` window.
 *
 *   Until now, an admin only noticed a broken nightly job by happening to
 *   open `/crm/reports` and reading the "Last bulk recompute" card. A
 *   crash, an AI-provider outage, or a silently-skipped night could go
 *   unnoticed for days. This module wires a notification into the
 *   existing admin-alert plumbing so each org's admins find out
 *   automatically.
 *
 * Two failure modes are surfaced:
 *
 *   1. STALE
 *        The latest *scheduled* run for the org completed more than
 *        ~26 hours ago. That covers both "scheduler died entirely" and
 *        "run started but errored before recording the row" (because the
 *        successful-write path is what bumps `completed_at`).
 *
 *   2. HIGH_FAILURE_RATE
 *        The latest scheduled run had `failed / total` greater than the
 *        configured threshold (default 25%). Catches a partial outage of
 *        the AI provider, the HMIS adapter, etc. — total is fine, but
 *        most accounts in the org failed to refresh.
 *
 * The alert is upserted via `upsertAdminAlert(orgId=...)` so it surfaces:
 *   - in the admin alerts inbox (`/notifications/admin-alerts`),
 *   - on the SSE stream the bell uses,
 *   - in the daily admin-alert digest email,
 * exactly the same way every other org-scoped infra alert (finance
 * overrides, webhook purger failures, ABDM bundle failures, …) does.
 *
 * The alert auto-resolves on the next sweep that finds the org healthy
 * again, so admins don't have to manually clear it after the next good
 * nightly run.
 *
 * The module exports a pure `evaluateHealthRecomputeAlert` decision
 * function so the test suite can pin both branches without spinning up
 * the database.
 */
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { upsertAdminAlert, resolveAdminAlert } from "../admin-alerts";
import { isEmailConfigured, sendMail } from "../email";
import {
  getAdminEmailsForOrg,
  getDigestExcludedRecipients,
  getDigestExtraRecipients,
} from "../admin-alert-digest";

/**
 * Default thresholds. Both can be overridden via env so on-call can dial
 * the sensitivity per environment without redeploying:
 *
 *   CRM_HEALTH_ALERT_STALE_HOURS    (default 26)
 *   CRM_HEALTH_ALERT_FAILURE_RATIO  (default 0.25)
 *
 * 26h on the staleness threshold deliberately gives the nightly job a
 * 2-hour grace window over its 24h cadence so the alert doesn't flap
 * just because the scheduler tick fired a few minutes later than the
 * last one. 25% on the failure ratio is the spec's example value;
 * anything higher than that almost always indicates a systemic problem
 * (one-off per-account failures stay well below it).
 */
export const DEFAULT_STALE_HOURS = 26;
export const DEFAULT_FAILURE_RATIO = 0.25;

function readPositiveNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

export function getStaleHours(): number {
  return readPositiveNumber("CRM_HEALTH_ALERT_STALE_HOURS", DEFAULT_STALE_HOURS);
}

export function getFailureRatioThreshold(): number {
  const v = readPositiveNumber(
    "CRM_HEALTH_ALERT_FAILURE_RATIO",
    DEFAULT_FAILURE_RATIO,
  );
  // Clamp to (0, 1] so a misconfigured env var (e.g. "25" rather than
  // "0.25") doesn't silently disable the alert by demanding a >2500%
  // failure rate that can never be satisfied.
  if (v > 1) return Math.min(1, v / 100);
  return v;
}

/**
 * Task #640 — Per-org override for the staleness threshold. Falls back
 * to the env-derived value (`getStaleHours()`) when the org has not
 * configured one. `null` from the override means "no override stored".
 */
export function resolveStaleHoursForOrg(override: number | null): number {
  if (override !== null && Number.isFinite(override) && override > 0) {
    return override;
  }
  return getStaleHours();
}

/**
 * Task #640 — Per-org override for the failure-ratio threshold, stored
 * as integer percent 1..100 on `crm_health_alert_settings`. The same
 * (0, 1] clamp is applied so a row written through SQL with `200`
 * doesn't disable the alert.
 */
export function resolveFailureRatioForOrg(overridePct: number | null): number {
  if (overridePct !== null && Number.isFinite(overridePct) && overridePct > 0) {
    const ratio = overridePct / 100;
    return ratio > 1 ? 1 : ratio;
  }
  return getFailureRatioThreshold();
}

/**
 * Task #640 — Per-org alert threshold overrides loaded from
 * `crm_health_alert_settings`. NULLs in either column mean "fall
 * through to env/default" for that one threshold.
 */
export interface OrgAlertOverride {
  staleHours: number | null;
  failureRatioPct: number | null;
}

interface OrgAlertOverrideRow {
  org_id: number | string;
  stale_hours: number | string | null;
  failure_ratio_pct: number | string | null;
}

/** Ensure the per-org overrides table exists. Lazy DDL keeps the
 *  service drop-in (matches the `admin-alerts` table pattern). */
let overridesTableReady: Promise<void> | null = null;
function ensureOverridesTable(): Promise<void> {
  if (!overridesTableReady) {
    overridesTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS crm_health_alert_settings (
          org_id              INTEGER PRIMARY KEY,
          stale_hours         INTEGER,
          failure_ratio_pct   INTEGER,
          updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_by          INTEGER
        )
      `);
    })();
  }
  return overridesTableReady;
}

/** Bulk-load every org's overrides into a map keyed by org id. The
 *  sweep calls this once per tick so a 50-tenant deployment still does
 *  exactly one round-trip regardless of how many orgs have rows. */
export async function loadAllOrgAlertOverrides(): Promise<Map<number, OrgAlertOverride>> {
  await ensureOverridesTable();
  const r = await db.execute(sql`
    SELECT org_id, stale_hours, failure_ratio_pct
      FROM crm_health_alert_settings
  `);
  const rows = (r as unknown as { rows: OrgAlertOverrideRow[] }).rows ?? [];
  const out = new Map<number, OrgAlertOverride>();
  for (const row of rows) {
    out.set(Number(row.org_id), {
      staleHours:
        row.stale_hours === null || row.stale_hours === undefined
          ? null
          : Number(row.stale_hours),
      failureRatioPct:
        row.failure_ratio_pct === null || row.failure_ratio_pct === undefined
          ? null
          : Number(row.failure_ratio_pct),
    });
  }
  return out;
}

/** Read one org's overrides (used by the GET endpoint). Returns null
 *  for either column when no override is configured. */
export async function getOrgAlertSettings(orgId: number): Promise<OrgAlertOverride> {
  await ensureOverridesTable();
  const r = await db.execute(sql`
    SELECT stale_hours, failure_ratio_pct
      FROM crm_health_alert_settings
     WHERE org_id = ${orgId}
     LIMIT 1
  `);
  const rows = (r as unknown as { rows: Array<{ stale_hours: number | string | null; failure_ratio_pct: number | string | null }> }).rows ?? [];
  if (rows.length === 0) return { staleHours: null, failureRatioPct: null };
  const row = rows[0];
  return {
    staleHours:
      row.stale_hours === null || row.stale_hours === undefined
        ? null
        : Number(row.stale_hours),
    failureRatioPct:
      row.failure_ratio_pct === null || row.failure_ratio_pct === undefined
        ? null
        : Number(row.failure_ratio_pct),
  };
}

export interface SetOrgAlertSettingsInput {
  /** Positive integer hours; null clears the override. */
  staleHours: number | null;
  /** Integer percent 1..100; null clears the override. */
  failureRatioPct: number | null;
  /** Auth user id for the audit column; may be null for system writers. */
  updatedBy: number | null;
}

/** Upsert one org's overrides. Caller is responsible for admin gating
 *  and validation; this function only persists the row. */
export async function setOrgAlertSettings(
  orgId: number,
  input: SetOrgAlertSettingsInput,
): Promise<OrgAlertOverride> {
  await ensureOverridesTable();
  await db.execute(sql`
    INSERT INTO crm_health_alert_settings
      (org_id, stale_hours, failure_ratio_pct, updated_at, updated_by)
    VALUES
      (${orgId}, ${input.staleHours}, ${input.failureRatioPct}, NOW(), ${input.updatedBy})
    ON CONFLICT (org_id) DO UPDATE SET
      stale_hours        = EXCLUDED.stale_hours,
      failure_ratio_pct  = EXCLUDED.failure_ratio_pct,
      updated_at         = NOW(),
      updated_by         = EXCLUDED.updated_by
  `);
  return {
    staleHours: input.staleHours,
    failureRatioPct: input.failureRatioPct,
  };
}

/** Stable per-org alert code so repeat upserts hit the same row and the
 *  resolve path can target it without a separate id lookup. */
export function alertCodeForOrg(orgId: number): string {
  return `crm.health_recompute.scheduler_failing.org:${orgId}`;
}

export interface HealthRecomputeRunSnapshot {
  orgId: number;
  /** Wall-clock end of the latest *scheduled* run, ISO-8601. */
  completedAt: string;
  okCount: number;
  failedCount: number;
  totalCount: number;
}

export interface EvaluateInput {
  orgId: number;
  /** Most recent scheduled run for the org, or null if none on record. */
  lastRun: HealthRecomputeRunSnapshot | null;
  /** Evaluation timestamp — injected for deterministic tests. */
  now: Date;
  staleHours: number;
  failureRatio: number;
}

export type AlertReason = "stale" | "high_failure_rate";

export interface EvaluationResult {
  orgId: number;
  status: "healthy" | "alerting";
  reason: AlertReason | null;
  message: string;
  /** Hours between `lastRun.completedAt` and `now`, or null when no run. */
  hoursSinceLastRun: number | null;
  /** failed / total of the latest run, or null when no run. */
  failureRatio: number | null;
}

/**
 * Pure decision function — given the latest scheduled run for an org and
 * the configured thresholds, decide whether the nightly job is currently
 * "alerting" and (if so) why.
 *
 * Notes on edge cases:
 *   - `lastRun === null`: the org has never had a scheduled run on
 *     record. We do NOT alert in that case — a tenant that just enabled
 *     the customer-success module would otherwise get a spurious
 *     "scheduler stale" alert before the first nightly tick. The first
 *     successful run lays down a row, and the *second* sweep catches a
 *     real stall against it.
 *   - `totalCount === 0`: a healthy run with nothing to do (no customer
 *     accounts in the tenant). Failure ratio is treated as 0 — never
 *     alert on emptiness.
 *   - When BOTH conditions are true we report `stale` because "the job
 *     stopped running at all" is the more severe / informative signal.
 */
export function evaluateHealthRecomputeAlert(
  input: EvaluateInput,
): EvaluationResult {
  if (input.lastRun === null) {
    return {
      orgId: input.orgId,
      status: "healthy",
      reason: null,
      message: "No scheduled health-score recompute on record yet.",
      hoursSinceLastRun: null,
      failureRatio: null,
    };
  }

  const lastMs = new Date(input.lastRun.completedAt).getTime();
  if (!Number.isFinite(lastMs)) {
    // Bad timestamp on the row — surface as healthy rather than firing a
    // misleading alert. The next valid run will reset the picture.
    return {
      orgId: input.orgId,
      status: "healthy",
      reason: null,
      message: "Latest run has an unparseable timestamp; ignoring for alerting.",
      hoursSinceLastRun: null,
      failureRatio: null,
    };
  }

  const hoursSinceLastRun = (input.now.getTime() - lastMs) / (60 * 60 * 1000);
  const failureRatio =
    input.lastRun.totalCount > 0
      ? input.lastRun.failedCount / input.lastRun.totalCount
      : 0;

  const stale = hoursSinceLastRun > input.staleHours;
  const highFailure = failureRatio > input.failureRatio;

  if (!stale && !highFailure) {
    return {
      orgId: input.orgId,
      status: "healthy",
      reason: null,
      message: "Nightly health-score recompute is healthy.",
      hoursSinceLastRun,
      failureRatio,
    };
  }

  if (stale) {
    return {
      orgId: input.orgId,
      status: "alerting",
      reason: "stale",
      message:
        `Nightly health-score recompute has not completed in ` +
        `${hoursSinceLastRun.toFixed(1)}h (threshold ${input.staleHours}h).`,
      hoursSinceLastRun,
      failureRatio,
    };
  }

  // high_failure_rate
  return {
    orgId: input.orgId,
    status: "alerting",
    reason: "high_failure_rate",
    message:
      `Last nightly recompute had ${input.lastRun.failedCount}/` +
      `${input.lastRun.totalCount} failures ` +
      `(${(failureRatio * 100).toFixed(1)}% > ` +
      `${(input.failureRatio * 100).toFixed(1)}% threshold).`,
    hoursSinceLastRun,
    failureRatio,
  };
}

export interface SweepResult {
  evaluations: EvaluationResult[];
  alertsRaised: number;
  alertsResolved: number;
  /** Transition emails dispatched (healthy → alerting). */
  emailsSent: number;
  /** Recovery emails dispatched (alerting → healthy). */
  recoveryEmailsSent: number;
}

/**
 * Per-org email transition state for the health-recompute alert.
 *
 * Used purely to suppress repeat emails while an org's alert is
 * sustained — the in-app admin alert (`admin_alerts` row) already
 * tracks first-raised vs last-seen and is fine to keep upserting on
 * every sweep, but firing an email to every org admin on every
 * 60-second sweep tick would page on-call into the ground.
 *
 * One row per org, lazily created. Transitions detected by comparing
 * the persisted `state` against the latest evaluation.
 */
let emailStateTableReady: Promise<void> | null = null;

function ensureEmailStateTable(): Promise<void> {
  if (!emailStateTableReady) {
    emailStateTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS crm_health_recompute_alert_email_state (
          org_id                 INTEGER PRIMARY KEY,
          state                  TEXT NOT NULL DEFAULT 'healthy',
          state_since            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_reason            TEXT,
          last_alert_sent_at     TIMESTAMPTZ,
          last_recovery_sent_at  TIMESTAMPTZ,
          updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
    })().catch((err) => {
      emailStateTableReady = null;
      throw err;
    });
  }
  return emailStateTableReady;
}

export interface HealthAlertEmailState {
  orgId: number;
  state: "healthy" | "alerting";
  lastReason: AlertReason | null;
  lastAlertSentAt: string | null;
  lastRecoverySentAt: string | null;
}

interface EmailStateRowDb {
  org_id: number | string;
  state: string;
  last_reason: string | null;
  last_alert_sent_at: string | Date | null;
  last_recovery_sent_at: string | Date | null;
}

async function loadEmailState(
  orgId: number,
): Promise<HealthAlertEmailState | null> {
  await ensureEmailStateTable();
  const r = await db.execute(sql`
    SELECT org_id, state, last_reason, last_alert_sent_at, last_recovery_sent_at
      FROM crm_health_recompute_alert_email_state
     WHERE org_id = ${orgId}
  `);
  const rows = (r as unknown as { rows: EmailStateRowDb[] }).rows ?? [];
  const row = rows[0];
  if (!row) return null;
  const iso = (v: string | Date | null): string | null =>
    v === null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  const state = row.state === "alerting" ? "alerting" : "healthy";
  const lastReason: AlertReason | null =
    row.last_reason === "stale" || row.last_reason === "high_failure_rate"
      ? row.last_reason
      : null;
  return {
    orgId: Number(row.org_id),
    state,
    lastReason,
    lastAlertSentAt: iso(row.last_alert_sent_at),
    lastRecoverySentAt: iso(row.last_recovery_sent_at),
  };
}

async function persistEmailState(input: {
  orgId: number;
  state: "healthy" | "alerting";
  reason: AlertReason | null;
  alertSentAt: Date | null;
  recoverySentAt: Date | null;
  now: Date;
}): Promise<void> {
  await ensureEmailStateTable();
  await db.execute(sql`
    INSERT INTO crm_health_recompute_alert_email_state
      (org_id, state, state_since, last_reason,
       last_alert_sent_at, last_recovery_sent_at, updated_at)
    VALUES
      (${input.orgId}, ${input.state}, ${input.now.toISOString()}::timestamptz,
       ${input.reason},
       ${input.alertSentAt ? input.alertSentAt.toISOString() : null}::timestamptz,
       ${input.recoverySentAt ? input.recoverySentAt.toISOString() : null}::timestamptz,
       ${input.now.toISOString()}::timestamptz)
    ON CONFLICT (org_id) DO UPDATE SET
      state                 = EXCLUDED.state,
      last_reason           = EXCLUDED.last_reason,
      state_since           = CASE
        WHEN crm_health_recompute_alert_email_state.state = EXCLUDED.state
          THEN crm_health_recompute_alert_email_state.state_since
        ELSE EXCLUDED.state_since
      END,
      last_alert_sent_at    = COALESCE(EXCLUDED.last_alert_sent_at,
                                       crm_health_recompute_alert_email_state.last_alert_sent_at),
      last_recovery_sent_at = COALESCE(EXCLUDED.last_recovery_sent_at,
                                       crm_health_recompute_alert_email_state.last_recovery_sent_at),
      updated_at            = EXCLUDED.updated_at
  `);
}

export type EmailAction = "send_alert" | "send_recovery" | "noop";

/**
 * Pure decision function for the email transition gate. Exposed for
 * unit tests so we can pin every branch of the state machine without
 * touching the database / SMTP layer:
 *
 *   prior=healthy  + eval=alerting  → send_alert
 *   prior=alerting + eval=healthy   → send_recovery
 *   prior=alerting + eval=alerting  → noop (cooldown — already paged)
 *   prior=healthy  + eval=healthy   → noop (nothing to say)
 *   prior=null     + eval=healthy   → noop (no first-run spam)
 *   prior=null     + eval=alerting  → send_alert (genuine first incident)
 *
 * `prior=null` means we have never tracked this org before. We must
 * still page on an alerting first observation — that's exactly the
 * "scheduler died on day one" case the task is trying to surface.
 */
export function decideEmailAction(input: {
  prior: HealthAlertEmailState | null;
  evaluation: EvaluationResult;
}): EmailAction {
  const prior = input.prior?.state ?? "healthy";
  const next = input.evaluation.status;
  if (prior === "healthy" && next === "alerting") return "send_alert";
  if (prior === "alerting" && next === "healthy") return "send_recovery";
  return "noop";
}

export interface HealthAlertEmailRender {
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderHealthAlertEmail(
  evaluation: EvaluationResult,
  thresholds: { staleHours: number; failureRatio: number },
): HealthAlertEmailRender {
  const reasonLabel =
    evaluation.reason === "stale"
      ? "Nightly recompute has stalled"
      : "Nightly recompute has elevated failures";
  const subject = `[HIMS] CRM health-score recompute alert — ${reasonLabel} (org ${evaluation.orgId})`;
  const hours =
    evaluation.hoursSinceLastRun === null
      ? "(unknown)"
      : `${evaluation.hoursSinceLastRun.toFixed(1)}h`;
  const ratio =
    evaluation.failureRatio === null
      ? "(unknown)"
      : `${(evaluation.failureRatio * 100).toFixed(1)}%`;
  const text = [
    `CRM health-score nightly recompute alert for org ${evaluation.orgId}.`,
    ``,
    evaluation.message,
    ``,
    `Hours since last scheduled run: ${hours}`,
    `Latest run failure ratio:       ${ratio}`,
    `Thresholds: stale > ${thresholds.staleHours}h, failure ratio > ${(thresholds.failureRatio * 100).toFixed(1)}%`,
    ``,
    `Open the CRM reports page to investigate: /crm/reports`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px;color:#B91C1C">CRM health-score recompute alert</h2>
    <p style="margin:0 0 12px 0">${escapeHtml(evaluation.message)}</p>
    <table style="border-collapse:collapse;width:100%;max-width:520px">
      <tr><td style="padding:4px 8px;color:#6B7280">Org</td><td style="padding:4px 8px;font-weight:600">${evaluation.orgId}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Alert reason</td><td style="padding:4px 8px;font-weight:600">${escapeHtml(reasonLabel)}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Hours since last run</td><td style="padding:4px 8px">${escapeHtml(hours)}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Latest failure ratio</td><td style="padding:4px 8px">${escapeHtml(ratio)}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Stale threshold</td><td style="padding:4px 8px">&gt; ${thresholds.staleHours}h</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Failure-ratio threshold</td><td style="padding:4px 8px">&gt; ${(thresholds.failureRatio * 100).toFixed(1)}%</td></tr>
    </table>
    <p style="margin-top:16px"><a href="/crm/reports" style="color:#2563EB">Open the CRM reports page &rarr;</a></p>
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">
      You are receiving this because you are an org admin for this tenant. Configure additional recipients in Administration &rsaquo; Admin alert digest settings.
    </p>
  </div>`;
  return { subject, text, html };
}

export function renderHealthRecoveryEmail(
  evaluation: EvaluationResult,
  recoveredAt: Date,
): HealthAlertEmailRender {
  const subject = `[HIMS] CRM health-score recompute recovered (org ${evaluation.orgId})`;
  const ts = recoveredAt.toISOString();
  const text = [
    `CRM health-score nightly recompute for org ${evaluation.orgId} has recovered.`,
    ``,
    `A healthy run was observed at ${ts} after a previous alert.`,
    ``,
    `Open the CRM reports page: /crm/reports`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px;color:#047857">CRM health-score recompute recovered</h2>
    <p style="margin:0 0 12px 0">Org ${evaluation.orgId} just observed a healthy nightly recompute at ${escapeHtml(ts)} after a previous alert.</p>
    <p style="margin-top:16px"><a href="/crm/reports" style="color:#2563EB">Open the CRM reports page &rarr;</a></p>
  </div>`;
  return { subject, text, html };
}

export interface DispatchEmailResult {
  action: EmailAction;
  /** Reason we did not send when action=noop. */
  reason?:
    | "email_not_configured"
    | "no_recipients"
    | "cooldown_active_alert"
    | "no_prior_to_recover"
    | "no_change"
    | "send_failed";
  recipients?: string[];
}

/**
 * Drive the per-org email side of the sweep. Loads the persisted email
 * state, decides what (if any) email to send, sends it, and persists
 * the new state. Always safe to call — fail-closes when SMTP is not
 * configured and never throws into the calling sweep.
 *
 * The cooldown is naturally provided by the persisted state: once a
 * transition has been recorded, every subsequent call with the same
 * status is a `noop`. The alert state only resets when a healthy run
 * is observed, which itself produces a recovery email.
 */
export async function dispatchHealthAlertTransitionEmail(
  evaluation: EvaluationResult,
  thresholds: { staleHours: number; failureRatio: number },
  now: Date = new Date(),
): Promise<DispatchEmailResult> {
  // Fail-closed when no SMTP is configured. We deliberately skip even
  // the state lookup in this case so dev / test environments don't
  // accumulate phantom transitions that would suddenly trigger a fat
  // backlog of "recovered" emails the day SMTP is enabled.
  if (!isEmailConfigured()) {
    return { action: "noop", reason: "email_not_configured" };
  }

  let prior: HealthAlertEmailState | null = null;
  try {
    prior = await loadEmailState(evaluation.orgId);
  } catch (err) {
    console.error(
      `[CRM HealthAlerts] failed to load email state for org ${evaluation.orgId}:`,
      err instanceof Error ? err.message : String(err),
    );
    return { action: "noop", reason: "send_failed" };
  }

  const action = decideEmailAction({ prior, evaluation });
  if (action === "noop") {
    return {
      action,
      reason:
        prior?.state === "alerting" && evaluation.status === "alerting"
          ? "cooldown_active_alert"
          : prior === null && evaluation.status === "healthy"
            ? "no_prior_to_recover"
            : "no_change",
    };
  }

  let recipients: string[] = [];
  try {
    const [admins, extras, excluded] = await Promise.all([
      getAdminEmailsForOrg(evaluation.orgId),
      getDigestExtraRecipients(),
      getDigestExcludedRecipients(),
    ]);
    // Honor the platform-wide opt-out list: addresses on the exclusion
    // list have asked not to receive digest-style operational mail, and
    // the finance-override / webhook-rescue paging both already filter
    // through the same list, so we do too.
    const excludedLower = new Set(excluded.map((e) => e.toLowerCase()));
    recipients = [...new Set([...admins, ...extras])]
      .filter((r) => !excludedLower.has(r.toLowerCase()))
      .sort();
  } catch (err) {
    console.error(
      `[CRM HealthAlerts] failed to resolve recipients for org ${evaluation.orgId}:`,
      err instanceof Error ? err.message : String(err),
    );
    return { action, reason: "send_failed" };
  }

  if (recipients.length === 0) {
    // Still persist the state — otherwise the recovery email would
    // never fire either (we'd be stuck reporting "no_prior_to_recover").
    try {
      await persistEmailState({
        orgId: evaluation.orgId,
        state: evaluation.status,
        reason: evaluation.reason,
        alertSentAt: null,
        recoverySentAt: null,
        now,
      });
    } catch {
      // Best-effort.
    }
    return { action, reason: "no_recipients", recipients: [] };
  }

  const { subject, text, html } =
    action === "send_alert"
      ? renderHealthAlertEmail(evaluation, thresholds)
      : renderHealthRecoveryEmail(evaluation, now);

  let ok = false;
  try {
    ok = await sendMail({ to: recipients, subject, text, html });
  } catch (err) {
    console.error(
      `[CRM HealthAlerts] sendMail threw for org ${evaluation.orgId}:`,
      err instanceof Error ? err.message : String(err),
    );
    ok = false;
  }

  if (!ok) {
    // Do NOT persist a new state on a send failure — we want the next
    // sweep to retry the same transition rather than silently swallow
    // a missed page.
    return { action, reason: "send_failed", recipients };
  }

  try {
    await persistEmailState({
      orgId: evaluation.orgId,
      state: evaluation.status,
      reason: evaluation.reason,
      alertSentAt: action === "send_alert" ? now : null,
      recoverySentAt: action === "send_recovery" ? now : null,
      now,
    });
  } catch (err) {
    console.error(
      `[CRM HealthAlerts] failed to persist email state for org ${evaluation.orgId}:`,
      err instanceof Error ? err.message : String(err),
    );
  }

  return { action, recipients };
}

interface LatestRunRow {
  org_id: number | string;
  completed_at: string | Date;
  ok_count: number | string;
  failed_count: number | string;
  total_count: number | string;
}

/**
 * Read the most recent *scheduled* run per org. We only consider
 * `trigger_source = 'scheduled'` so a manually-clicked refresh can't
 * silently cover up that the nightly automation has stopped firing.
 *
 * Implemented with raw SQL + a window function so the join-free read
 * runs in a single round-trip even when an org has years of history.
 */
async function loadLatestScheduledRunsPerOrg(): Promise<HealthRecomputeRunSnapshot[]> {
  const r = await db.execute(sql`
    SELECT org_id, completed_at, ok_count, failed_count, total_count
      FROM (
        SELECT org_id, completed_at, ok_count, failed_count, total_count,
               ROW_NUMBER() OVER (
                 PARTITION BY org_id ORDER BY completed_at DESC
               ) AS rn
          FROM crm_health_recompute_runs
         WHERE trigger_source = 'scheduled'
      ) t
     WHERE rn = 1
  `);
  const rows = (r as unknown as { rows: LatestRunRow[] }).rows ?? [];
  return rows.map((row) => ({
    orgId: Number(row.org_id),
    completedAt:
      row.completed_at instanceof Date
        ? row.completed_at.toISOString()
        : new Date(row.completed_at).toISOString(),
    okCount: Number(row.ok_count),
    failedCount: Number(row.failed_count),
    totalCount: Number(row.total_count),
  }));
}

function buildAlertPayload(
  result: EvaluationResult,
  thresholds: { staleHours: number; failureRatio: number },
): Record<string, unknown> {
  return {
    reason: result.reason,
    message: result.message,
    hoursSinceLastRun: result.hoursSinceLastRun,
    failureRatio: result.failureRatio,
    thresholds: {
      staleHours: thresholds.staleHours,
      failureRatioPct: Math.round(thresholds.failureRatio * 100),
    },
    /** UI hint — admins can jump straight to the page that shows the
     *  per-tenant tally. */
    actionUrl: "/crm/reports",
  };
}

/**
 * Walk every org with scheduler history, evaluate each, and reconcile
 * the in-app admin alert state. Safe to call multiple times — alert
 * upserts are keyed on the per-org code.
 *
 * Designed to be called from:
 *   - the nightly scheduler tick, immediately after `runHealthRecompute`
 *     so a high-failure-rate run is escalated within minutes, AND
 *   - a separate daily check tick a few hours later so a *missed* night
 *     (scheduler crashed, host rebooted into a half-broken state, …)
 *     still produces an alert without depending on the broken job to
 *     run itself.
 */
export interface SweepDeps {
  /** Override loader — defaults to the real per-org table read. Test
   *  hooks supply a synchronous map so they don't have to mock a
   *  second `db.execute` call. */
  loadOverrides?: () => Promise<Map<number, OrgAlertOverride>>;
}

export async function sweepHealthRecomputeAlerts(
  now: Date = new Date(),
  deps: SweepDeps = {},
): Promise<SweepResult> {
  // Task #640 — per-org overrides win over env which wins over the
  // built-in defaults. Load every override row up-front so a 50-tenant
  // deployment still does exactly one round-trip regardless of how
  // many orgs have customised thresholds.
  const loader = deps.loadOverrides ?? loadAllOrgAlertOverrides;
  const overrides = await loader();

  const latestPerOrg = await loadLatestScheduledRunsPerOrg();
  const evaluations: EvaluationResult[] = [];
  let alertsRaised = 0;
  let alertsResolved = 0;
  let emailsSent = 0;
  let recoveryEmailsSent = 0;

  for (const run of latestPerOrg) {
    const override = overrides.get(run.orgId) ?? {
      staleHours: null,
      failureRatioPct: null,
    };
    const staleHours = resolveStaleHoursForOrg(override.staleHours);
    const failureRatio = resolveFailureRatioForOrg(override.failureRatioPct);

    const result = evaluateHealthRecomputeAlert({
      orgId: run.orgId,
      lastRun: run,
      now,
      staleHours,
      failureRatio,
    });
    evaluations.push(result);

    // Dispatch the per-incident email (transition-gated; cooldown is
    // provided by the persisted state). This runs BEFORE the admin-alert
    // upsert/resolve so an email send-failure path can be retried on
    // the next sweep without having to also re-flip the in-app alert.
    try {
      const dispatch = await dispatchHealthAlertTransitionEmail(
        result,
        { staleHours, failureRatio },
        now,
      );
      if (dispatch.action === "send_alert" && dispatch.reason === undefined) {
        emailsSent += 1;
      } else if (
        dispatch.action === "send_recovery" &&
        dispatch.reason === undefined
      ) {
        recoveryEmailsSent += 1;
      }
    } catch (err) {
      // Defence in depth — dispatchHealthAlertTransitionEmail already
      // catches its own errors, but a stray throw must never crash the
      // sweep.
      console.error(
        `[CRM HealthAlerts] email dispatch threw for org ${run.orgId}:`,
        err instanceof Error ? err.message : String(err),
      );
    }

    const code = alertCodeForOrg(run.orgId);
    if (result.status === "alerting") {
      try {
        await upsertAdminAlert({
          code,
          title:
            result.reason === "stale"
              ? "Nightly CRM health-score recompute has stalled"
              : "Nightly CRM health-score recompute has elevated failures",
          severity: "critical",
          orgId: run.orgId,
          payload: buildAlertPayload(result, { staleHours, failureRatio }),
        });
        alertsRaised += 1;
      } catch (err) {
        // Alerting on a failure must never itself crash the sweep —
        // continue evaluating the other orgs and let the next tick
        // retry this one.
        // eslint-disable-next-line no-console
        console.error(
          `[CRM HealthAlerts] failed to upsert alert for org ${run.orgId}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    } else {
      try {
        // Only count resolutions where there was actually an active
        // alert to flip — `resolveAdminAlert` is idempotent so a
        // healthy org with no prior alert returns false. Counting
        // those would inflate the "X alerts resolved" log line on
        // every sweep regardless of whether anything actually changed.
        const flipped = await resolveAdminAlert(code);
        if (flipped) alertsResolved += 1;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(
          `[CRM HealthAlerts] failed to resolve alert for org ${run.orgId}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  return {
    evaluations,
    alertsRaised,
    alertsResolved,
    emailsSent,
    recoveryEmailsSent,
  };
}
