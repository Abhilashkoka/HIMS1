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
export async function sweepHealthRecomputeAlerts(
  now: Date = new Date(),
): Promise<SweepResult> {
  const staleHours = getStaleHours();
  const failureRatio = getFailureRatioThreshold();

  const latestPerOrg = await loadLatestScheduledRunsPerOrg();
  const evaluations: EvaluationResult[] = [];
  let alertsRaised = 0;
  let alertsResolved = 0;

  for (const run of latestPerOrg) {
    const result = evaluateHealthRecomputeAlert({
      orgId: run.orgId,
      lastRun: run,
      now,
      staleHours,
      failureRatio,
    });
    evaluations.push(result);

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

  return { evaluations, alertsRaised, alertsResolved };
}
