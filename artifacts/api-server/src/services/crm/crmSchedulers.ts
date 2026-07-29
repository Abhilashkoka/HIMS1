/**
 * CRM Schedulers (Spec Part 4.7)
 *
 * Three timer-driven jobs (no cron — same setInterval pattern as
 * admin-alert-digest so the deploy environment doesn't need a cron daemon):
 *
 *   1. Nightly health-score recompute (default: 02:00 UTC, daily)
 *      → for every customer account with hmis_org_id, calls
 *        healthScoreService.recomputeAccountHealthScore.
 *
 *   2. Weekly churn scan (default: Mondays 03:00 UTC)
 *      → finds accounts whose latest health score grade is D/F or churn
 *        risk is high/critical and notifies the account owner.
 *
 *   3. Daily follow-up reminders (default: 08:00 UTC)
 *      → marks tasks past due as "overdue" and notifies the assignee.
 *
 * Implementation notes:
 *   - One ticker fires every minute and decides whether each job is "due"
 *     based on a yyyy-mm-dd / yyyy-Www period id, persisted in-memory only.
 *     If the process restarts, the next due window will run again on the
 *     same day — that's acceptable for these jobs (the work is idempotent
 *     against the destination tables: re-inserting a health score row for
 *     the same account on the same day is fine, etc).
 *   - schedulerStarted guard prevents double-init in dev hot-reload.
 *   - The interval is .unref()'d so the process can exit cleanly during
 *     test teardown.
 */
import {
  cleanupHealthRecomputeRuns,
  getHealthRecomputeRunsRetentionDays,
  getHealthRecomputeStalePlaceholderHours,
  recomputeAll as recomputeAllHealthScores,
} from "./healthScoreService";
import { runChurnScan as runAccountChurnScan } from "./accountService";
import { sendDailyReminders } from "./taskService";
import { runFollowupDigest } from "./followupDigestService";
import { runHealthDropDigest } from "./healthDropDigestService";
import { createNotification } from "./crmUtils";
import {
  findContractsDueForRenewal,
  markContractRenewalDue,
} from "./contractService";
import { runRenewalAlertScan } from "./renewalAlertService";
import {
  recordBulkRecomputeAudit,
  recordHealthRecomputeRunsCleanupAudit,
  SCHEDULER_ACTOR,
  schedulerActorForOrg,
} from "../../lib/crm-health-audit";
import {
  sweepHealthRecomputeAlerts,
  notifyHealthRecomputeCleanupResult,
  getCleanupReconcileThreshold,
} from "./healthRecomputeAlerts";

const TICK_INTERVAL_MS = 60 * 1000; // every minute
const HEALTH_HOUR_UTC = Number(process.env.CRM_HEALTH_HOUR_UTC ?? "2");
const CHURN_HOUR_UTC = Number(process.env.CRM_CHURN_HOUR_UTC ?? "3");
const FOLLOWUP_HOUR_UTC = Number(process.env.CRM_FOLLOWUP_HOUR_UTC ?? "8");
// The alert sweep runs a couple of hours after the nightly recompute so
// every well-behaved org has had a chance to write its run row before
// we evaluate "stale". Configurable so on-call can move it.
const HEALTH_ALERT_HOUR_UTC = Number(
  process.env.CRM_HEALTH_ALERT_HOUR_UTC ?? "4",
);
// Daily cleanup of `crm_health_recompute_runs` (Task #655). Runs after
// the alert sweep so a stale-placeholder reconcile (which bumps
// `completedAt = now()`) cannot perturb the alert sweep's freshness
// view of the latest scheduled run on the same tick.
const HEALTH_CLEANUP_HOUR_UTC = Number(
  process.env.CRM_HEALTH_CLEANUP_HOUR_UTC ?? "5",
);
// Weekly health-drop digest (Task #678). Runs Monday morning UTC, a
// few hours after the nightly recompute + alert sweep so the latest
// snapshots driving "biggest weekly drop" calculations are already in
// place. Configurable via CRM_HEALTH_DROP_DIGEST_HOUR_UTC.
const HEALTH_DROP_DIGEST_HOUR_UTC = Number(
  process.env.CRM_HEALTH_DROP_DIGEST_HOUR_UTC ?? "7",
);
// Daily renewal-slip scan (Task #1441). Notifies account owners when an
// account they own crosses into due_soon / overdue. Runs daily so an
// overdue renewal is surfaced within a day rather than waiting for the
// weekly churn scan. Configurable via CRM_RENEWAL_ALERT_HOUR_UTC.
const RENEWAL_ALERT_HOUR_UTC = Number(
  process.env.CRM_RENEWAL_ALERT_HOUR_UTC ?? "6",
);

let schedulerStarted = false;
let lastHealthPeriod: string | null = null;
let lastChurnPeriod: string | null = null;
let lastFollowupPeriod: string | null = null;
let lastHealthAlertPeriod: string | null = null;
let lastHealthCleanupPeriod: string | null = null;
let lastHealthDropDigestPeriod: string | null = null;
let lastRenewalAlertPeriod: string | null = null;

function dayId(d: Date): string {
  return d.toISOString().slice(0, 10); // YYYY-MM-DD
}

function weekId(d: Date): string {
  // ISO week of year, year-week-NN
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = (target.getUTCDay() + 6) % 7;
  target.setUTCDate(target.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const week =
    1 +
    Math.round(
      ((target.getTime() - firstThursday.getTime()) / 86_400_000 -
        3 +
        ((firstThursday.getUTCDay() + 6) % 7)) /
        7,
    );
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

async function runHealthRecompute(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log("[CRM Scheduler] Health recompute: starting");
  try {
    const r = await recomputeAllHealthScores();
    // eslint-disable-next-line no-console
    console.log(
      `[CRM Scheduler] Health recompute: done (ok=${r.ok} failed=${r.failed} total=${r.total} orgs=${r.perOrg.length})`,
    );
    // Fan out one audit row per tenant the run actually touched so org
    // admins see the scheduled activity in their own org-scoped audit
    // feed (rows with `orgId = null` are filtered out of the per-org
    // view). Without per-tenant rows, the only audit evidence of the
    // nightly job would be a single global aggregate row that no org
    // admin can ever see — exactly the gap Task #613 closes.
    if (r.perOrg.length === 0) {
      // No tenants had eligible customer accounts. We still want a
      // breadcrumb that the scheduler ran so the global admin audit
      // feed shows the job ticked — record a single null-org row with
      // a zero tally rather than silently skipping the audit step.
      await recordBulkRecomputeAudit({
        source: "scheduler",
        outcome: "ok",
        actor: SCHEDULER_ACTOR,
        tally: { ok: 0, failed: 0, total: 0 },
      });
    } else {
      for (const slice of r.perOrg) {
        await recordBulkRecomputeAudit({
          source: "scheduler",
          outcome: "ok",
          actor: schedulerActorForOrg(slice.orgId),
          tally: {
            ok: slice.ok,
            failed: slice.failed,
            total: slice.total,
          },
        });
      }
    }
    // Post-run hook: re-evaluate every org's freshness/failure-rate
    // against the rows this run just wrote. Running here (instead of
    // only on the dedicated daily check tick) means a high-failure-rate
    // night is escalated within minutes rather than waiting up to 24h.
    // Stale alerts are still primarily detected by the daily check
    // because a fully-stalled scheduler never reaches this code path.
    await runHealthRecomputeAlertSweep();
  } catch (err) {
    await recordBulkRecomputeAudit({
      source: "scheduler",
      outcome: "error",
      actor: SCHEDULER_ACTOR,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

async function runHealthRecomputeRunsCleanup(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log("[CRM Scheduler] Health-recompute-runs cleanup: starting");
  try {
    const r = await cleanupHealthRecomputeRuns();
    // eslint-disable-next-line no-console
    console.log(
      `[CRM Scheduler] Health-recompute-runs cleanup: done (reconciled=${r.reconciledStale} pruned=${r.prunedOld} retentionDays=${r.retentionDays} stalePlaceholderHours=${r.stalePlaceholderHours})`,
    );
    await recordHealthRecomputeRunsCleanupAudit({
      reconciledStale: r.reconciledStale,
      prunedOld: r.prunedOld,
      retentionDays: r.retentionDays,
      stalePlaceholderHours: r.stalePlaceholderHours,
    });

    // Task #699 — page admins when the cleanup keeps reconciling lots
    // of stuck runs night after night. A small trickle is normal; a
    // sustained spike means the bulk recompute itself is failing
    // silently. The notify call is wrapped in its own try/catch so an
    // alerting subsystem hiccup never masks the cleanup audit row.
    try {
      const threshold = getCleanupReconcileThreshold();
      const n = await notifyHealthRecomputeCleanupResult({
        reconciledStale: r.reconciledStale,
        prunedOld: r.prunedOld,
        retentionDays: r.retentionDays,
        stalePlaceholderHours: r.stalePlaceholderHours,
        threshold,
      });
      // eslint-disable-next-line no-console
      console.log(
        `[CRM Scheduler] Health-recompute-runs cleanup alert: status=${n.evaluation.status} reconciled=${n.evaluation.reconciledStale} threshold=${n.evaluation.threshold} raised=${n.alertRaised} resolved=${n.alertResolved} email=${n.emailSent} recovery=${n.recoveryEmailSent}`,
      );
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(
        "[CRM Scheduler] Health-recompute-runs cleanup alert error:",
        err instanceof Error ? err.message : String(err),
      );
    }
  } catch (err) {
    // Never crash the scheduler tick — log, write a "denied" audit
    // row so operators can grep for the failure, and let the next
    // daily run retry. The two cleanup passes are individually safe
    // to repeat (UPDATEs and DELETEs are idempotent against the same
    // candidate set).
    // eslint-disable-next-line no-console
    console.error(
      "[CRM Scheduler] Health-recompute-runs cleanup error:",
      err instanceof Error ? err.message : String(err),
    );
    await recordHealthRecomputeRunsCleanupAudit({
      reconciledStale: 0,
      prunedOld: 0,
      retentionDays: getHealthRecomputeRunsRetentionDays(),
      stalePlaceholderHours: getHealthRecomputeStalePlaceholderHours(),
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }
}

async function runHealthRecomputeAlertSweep(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log("[CRM Scheduler] Health-alert sweep: starting");
  try {
    const r = await sweepHealthRecomputeAlerts();
    // eslint-disable-next-line no-console
    console.log(
      `[CRM Scheduler] Health-alert sweep: done (orgs=${r.evaluations.length} raised=${r.alertsRaised} resolved=${r.alertsResolved})`,
    );
  } catch (err) {
    // Never let the alert sweep crash the scheduler tick — the next
    // daily run will retry it. Log and move on.
    // eslint-disable-next-line no-console
    console.error(
      "[CRM Scheduler] Health-alert sweep error:",
      err instanceof Error ? err.message : String(err),
    );
  }
}

async function runChurnScan(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log("[CRM Scheduler] Weekly churn scan: starting");
  const accountResult = await runAccountChurnScan();
  const renewalCutoff = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
  const contracts = await findContractsDueForRenewal(renewalCutoff);
  for (const c of contracts) {
    await markContractRenewalDue(c.id);
    if (c.createdBy) {
      await createNotification({
        userId: c.createdBy,
        orgId: c.orgId,
        branchId: c.branchId,
        notificationType: "renewal_due",
        title: "Contract renewal due",
        message: `Contract ${c.contractNumber} renews on ${c.endDate}.`,
        entityType: "contract",
        entityId: c.id,
        actionUrl: `/crm/contracts/${c.id}`,
        priority: "high",
        aiGenerated: false,
      });
    }
  }
  // eslint-disable-next-line no-console
  console.log(
    `[CRM Scheduler] Weekly churn scan: done (accounts=${accountResult.notified} contracts=${contracts.length})`,
  );
}

async function runWeeklyHealthDropDigest(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log("[CRM Scheduler] Weekly health-drop digest: starting");
  try {
    const r = await runHealthDropDigest();
    // eslint-disable-next-line no-console
    console.log(
      `[CRM Scheduler] Weekly health-drop digest: done (sent=${r.sent} skipped=${r.skipped} failed=${r.failed} attempted=${r.attempted})`,
    );
  } catch (err) {
    // Never crash the scheduler tick — log and let next Monday's tick
    // try again. Idempotency is by ISO week, so a manual replay the
    // same week would short-circuit until force=true is passed.
    // eslint-disable-next-line no-console
    console.error("[CRM Scheduler] Weekly health-drop digest error:", err);
  }
}

async function runRenewalAlerts(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log("[CRM Scheduler] Daily renewal-slip scan: starting");
  try {
    const r = await runRenewalAlertScan();
    // eslint-disable-next-line no-console
    console.log(
      `[CRM Scheduler] Daily renewal-slip scan: done (scanned=${r.scannedAccounts} notified=${r.notified} dueSoon=${r.dueSoon} overdue=${r.overdue} muted=${r.mutedSuppressed} dedup=${r.dedupSuppressed} reset=${r.reset})`,
    );
  } catch (err) {
    // Never crash the scheduler tick — log and let tomorrow's tick retry.
    // The scan is idempotent (dedup tracker), so a replay is safe.
    // eslint-disable-next-line no-console
    console.error("[CRM Scheduler] Renewal-slip scan error:", err);
  }
}

async function runFollowupReminders(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log("[CRM Scheduler] Daily follow-up reminders: starting");
  const r = await sendDailyReminders();
  // eslint-disable-next-line no-console
  console.log(
    `[CRM Scheduler] Daily follow-up reminders: done (overdue=${r.processed} failed=${r.failed})`,
  );
  // After flipping the overdue flags, fan out a single email per
  // assignee summarising their overdue + upcoming follow-ups so reps
  // who don't open HIMS that morning still close the loop. Wrapped
  // separately so a digest failure doesn't mask the reminder counts
  // in the log line above.
  try {
    const d = await runFollowupDigest();
    // eslint-disable-next-line no-console
    console.log(
      `[CRM Scheduler] Daily follow-up digest: done (sent=${d.sent} skipped=${d.skipped} failed=${d.failed} attempted=${d.attempted})`,
    );
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[CRM Scheduler] Follow-up digest error:", err);
  }
}

async function tick(): Promise<void> {
  const now = new Date();
  const hour = now.getUTCHours();
  const today = dayId(now);
  const week = weekId(now);

  if (hour === HEALTH_HOUR_UTC && lastHealthPeriod !== today) {
    lastHealthPeriod = today;
    await runHealthRecompute().catch((err) => {
      // eslint-disable-next-line no-console
      console.error("[CRM Scheduler] Health job error:", err);
    });
  }

  // Weekly: only on Mondays (UTC) at the configured hour.
  if (
    now.getUTCDay() === 1 &&
    hour === CHURN_HOUR_UTC &&
    lastChurnPeriod !== week
  ) {
    lastChurnPeriod = week;
    await runChurnScan().catch((err) => {
      // eslint-disable-next-line no-console
      console.error("[CRM Scheduler] Churn job error:", err);
    });
  }

  if (hour === FOLLOWUP_HOUR_UTC && lastFollowupPeriod !== today) {
    lastFollowupPeriod = today;
    await runFollowupReminders().catch((err) => {
      // eslint-disable-next-line no-console
      console.error("[CRM Scheduler] Follow-up job error:", err);
    });
  }

  // Daily renewal-slip scan (Task #1441). Owner-targeted; deep-links to the
  // Account 360 customer-health card. Runs daily so an account tipping into
  // overdue is surfaced promptly instead of waiting for the weekly churn scan.
  if (hour === RENEWAL_ALERT_HOUR_UTC && lastRenewalAlertPeriod !== today) {
    lastRenewalAlertPeriod = today;
    await runRenewalAlerts().catch((err) => {
      // eslint-disable-next-line no-console
      console.error("[CRM Scheduler] Renewal-slip job error:", err);
    });
  }

  // Daily independent check for nightly health-recompute health. The
  // post-run hook in `runHealthRecompute` already covers the
  // high-failure-rate case immediately; this tick exists so that a
  // scheduler that is up but skipping the recompute (or whose recompute
  // crashed before recording any rows) still raises a stale alert
  // without depending on the broken job to run itself.
  if (hour === HEALTH_ALERT_HOUR_UTC && lastHealthAlertPeriod !== today) {
    lastHealthAlertPeriod = today;
    await runHealthRecomputeAlertSweep();
  }

  // Daily cleanup of `crm_health_recompute_runs` (Task #655). Runs as
  // its own tick rather than piggybacking on the recompute job so a
  // night where the recompute itself is broken still gets stale
  // placeholders reconciled and historical rows pruned — exactly the
  // breakage we'd want to recover from automatically.
  if (hour === HEALTH_CLEANUP_HOUR_UTC && lastHealthCleanupPeriod !== today) {
    lastHealthCleanupPeriod = today;
    await runHealthRecomputeRunsCleanup();
  }

  // Weekly: Mondays (UTC) at the configured hour. Mirrors the
  // weekly churn-scan gate above. Owner-keyed digest of accounts
  // whose biggest sub-score drop crossed each owner's configured
  // threshold since the previous snapshot (Task #678).
  if (
    now.getUTCDay() === 1 &&
    hour === HEALTH_DROP_DIGEST_HOUR_UTC &&
    lastHealthDropDigestPeriod !== week
  ) {
    lastHealthDropDigestPeriod = week;
    await runWeeklyHealthDropDigest();
  }
}

export function startCrmSchedulers(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  // Run a "wake-up" tick on a small delay so we don't block the initial
  // event loop boot, and then every TICK_INTERVAL_MS afterwards.
  const initial = setTimeout(() => {
    void tick();
  }, 5_000);
  initial.unref?.();

  const interval = setInterval(() => {
    void tick();
  }, TICK_INTERVAL_MS);
  interval.unref?.();

  // eslint-disable-next-line no-console
  console.log(
    `[CRM Scheduler] Armed (health=${HEALTH_HOUR_UTC}:00Z daily, churn=Mon ${CHURN_HOUR_UTC}:00Z, follow-ups=${FOLLOWUP_HOUR_UTC}:00Z daily, renewal-alert=${RENEWAL_ALERT_HOUR_UTC}:00Z daily, health-alert=${HEALTH_ALERT_HOUR_UTC}:00Z daily, health-cleanup=${HEALTH_CLEANUP_HOUR_UTC}:00Z daily, health-drop-digest=Mon ${HEALTH_DROP_DIGEST_HOUR_UTC}:00Z, tick=${TICK_INTERVAL_MS}ms)`,
  );
}

/** Test hook — exposed so unit tests can invoke jobs without waiting. */
export const __testing = {
  runHealthRecompute,
  runChurnScan,
  runFollowupReminders,
  runRenewalAlerts,
  runHealthRecomputeAlertSweep,
  runHealthRecomputeRunsCleanup,
  runWeeklyHealthDropDigest,
  tick,
};
