/**
 * Audit-trail writer for the CRM bulk health-score recompute.
 *
 * Why this lives in its own module
 * --------------------------------
 * Three call sites need to write the same audit row:
 *   1. The admin route handler (`POST /api/crm/health/recompute-all`)
 *      — writes on success and on service failure.
 *   2. The route's rate-limiter handler — writes when an admin's request
 *      is bounced because the org already burned its 30-minute budget.
 *      Without this, an admin reviewing usage spikes would see *only*
 *      the runs that happened, never the ones that were blocked, which
 *      is exactly what they need to spot a click-storm.
 *   3. The nightly scheduler (`crmSchedulers.runHealthRecompute`) —
 *      records that the system, not a human, kicked off the run.
 *
 * Co-locating the writer keeps the column shape and `moduleKey` /
 * `actionKey` constants identical across all three, which is what makes
 * the entries searchable as a single stream from the existing admin
 * audit-log inspector (`/api/admin/rbac/audit-logs`, surfaced in the
 * `RbacAudit` page). Other admin-grade actions in this codebase
 * (RBAC mutations, finance overrides, webhook config) already write to
 * `rbac_audit_logs` — we are following that established pattern rather
 * than inventing a parallel CRM-only audit table.
 *
 * Failure mode
 * ------------
 * The writer never throws. The recompute itself is the user-visible
 * action; if the audit insert fails we log and move on rather than
 * convert a successful recompute into a 500 — that would be worse for
 * the admin than a missing audit row.
 */
import type { Request } from "express";
import { db, rbacAuditLogsTable } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { logger } from "./logger";

export const CRM_HEALTH_AUDIT_MODULE = "crm_health";
export const CRM_HEALTH_AUDIT_ACTION = "recompute_all";
/**
 * actionKey for the daily `crm_health_recompute_runs` cleanup tick
 * (Task #655). Distinct from `recompute_all` so admins can grep audit
 * history for hygiene activity separately from bulk recomputes — the
 * two share the same module key so they sit next to each other in the
 * audit-log inspector's CRM-health filter.
 */
export const CRM_HEALTH_CLEANUP_ACTION = "cleanup_runs";

/**
 * Canonical source labels — kept in sync with the task spec ("manual vs.
 * scheduler") so the audit table is greppable on these exact tokens. Do
 * not rename without updating the inspector page and any downstream
 * filters keyed off `denyReason`.
 */
export type BulkRecomputeSource = "manual" | "scheduler";

export type BulkRecomputeOutcome = "ok" | "rate_limited" | "error";

export interface BulkRecomputeAuditActor {
  userId: number | null;
  userName: string | null;
  orgId: number | null;
  branchId: number | null;
  ipAddress: string | null;
  apiEndpoint: string | null;
  httpMethod: string | null;
}

export interface BulkRecomputeAuditInput {
  source: BulkRecomputeSource;
  outcome: BulkRecomputeOutcome;
  actor: BulkRecomputeAuditActor;
  /** `{ ok, failed, total }` tally — required when outcome === "ok". */
  tally?: { ok: number; failed: number; total: number };
  /** Free-form error string — used when outcome === "error". */
  errorMessage?: string;
}

/** Build the per-call actor envelope from the live Express request. */
export function actorFromRequest(req: Request): BulkRecomputeAuditActor {
  const u = req.user;
  return {
    userId: u?.userId ?? null,
    userName: u?.username ?? null,
    orgId: typeof u?.orgId === "number" ? u.orgId : null,
    branchId: u?.branchId ?? null,
    ipAddress: req.ip ?? null,
    apiEndpoint: (req.originalUrl ?? req.url ?? "").slice(0, 200) || null,
    httpMethod: req.method,
  };
}

/**
 * The system actor used for scheduler-driven runs that are *not* scoped
 * to a single tenant — kicking the run off, recording an outright
 * failure of the whole pass, or noting that the scheduler ran but had
 * no orgs to process. Per-tenant audit rows (one per org touched) use
 * {@link schedulerActorForOrg} so they show up in each org admin's
 * org-scoped audit feed.
 */
export const SCHEDULER_ACTOR: BulkRecomputeAuditActor = {
  userId: null,
  userName: "system:crm-scheduler",
  orgId: null,
  branchId: null,
  ipAddress: null,
  apiEndpoint: null,
  httpMethod: null,
};

/**
 * Build a scheduler actor envelope tagged with a specific tenant's
 * `orgId` so the resulting audit row is visible to that org admin's
 * audit page (rows with `orgId = null` are filtered out by the
 * org-scoped audit endpoint). Used by the nightly recompute fan-out so
 * each tenant sees its own per-org tally alongside any manual triggers.
 */
export function schedulerActorForOrg(
  orgId: number,
): BulkRecomputeAuditActor {
  return {
    ...SCHEDULER_ACTOR,
    orgId,
  };
}

/**
 * Compose the human-readable summary stored in `deny_reason`. The
 * column caps at 200 chars, so we hard-truncate. The format is
 * deliberately compact and consistent so the admin audit page renders
 * it on a single line and admins can grep it with the source tag.
 */
function buildSummary(input: BulkRecomputeAuditInput): string {
  const tag = `[${input.source}]`;
  if (input.outcome === "ok" && input.tally) {
    const { ok, failed, total } = input.tally;
    return `${tag} ok=${ok} failed=${failed} total=${total}`.slice(0, 200);
  }
  if (input.outcome === "rate_limited") {
    return `${tag} rate_limited`.slice(0, 200);
  }
  const msg = (input.errorMessage ?? "unknown").replace(/\s+/g, " ").trim();
  return `${tag} error=${msg}`.slice(0, 200);
}

/**
 * Write one row to `rbac_audit_logs` describing a bulk-recompute event.
 *
 * `result` semantics:
 *   - "allowed" — the recompute actually ran (outcome === "ok").
 *   - "denied"  — either the rate limiter blocked the call or the
 *                 service threw. Both are operationally equivalent
 *                 from the admin's perspective: nothing was recomputed.
 */
export async function recordBulkRecomputeAudit(
  input: BulkRecomputeAuditInput,
): Promise<void> {
  try {
    await db.insert(rbacAuditLogsTable).values({
      orgId: input.actor.orgId,
      userId: input.actor.userId,
      userName: input.actor.userName,
      moduleKey: CRM_HEALTH_AUDIT_MODULE,
      actionKey: CRM_HEALTH_AUDIT_ACTION,
      result: input.outcome === "ok" ? "allowed" : "denied",
      denyReason: buildSummary(input),
      ipAddress: input.actor.ipAddress,
      apiEndpoint: input.actor.apiEndpoint,
      httpMethod: input.actor.httpMethod,
      branchId: input.actor.branchId,
    });
  } catch (err) {
    logger.error(
      { err, source: input.source, outcome: input.outcome },
      "[CRM HealthScore] Audit log insert failed",
    );
  }
}

/**
 * Audit-row payload for the daily `crm_health_recompute_runs` cleanup
 * tick (Task #655). The cleanup is fully scheduler-driven so the
 * caller never needs to thread a per-org actor — we always write the
 * row with `orgId = null` (the system actor envelope) so it surfaces
 * in the global admin-audit feed alongside the existing
 * scheduler-aggregate rows.
 */
export interface HealthRecomputeRunsCleanupAuditInput {
  reconciledStale: number;
  prunedOld: number;
  retentionDays: number;
  stalePlaceholderHours: number;
  /** Set when the cleanup itself threw — the writer flips the row to "denied". */
  errorMessage?: string;
}

function buildCleanupSummary(
  input: HealthRecomputeRunsCleanupAuditInput,
): string {
  if (input.errorMessage !== undefined) {
    const msg = input.errorMessage.replace(/\s+/g, " ").trim();
    return `[scheduler] cleanup error=${msg}`.slice(0, 200);
  }
  return (
    `[scheduler] cleanup reconciled=${input.reconciledStale}` +
    ` pruned=${input.prunedOld}` +
    ` retentionDays=${input.retentionDays}` +
    ` stalePlaceholderHours=${input.stalePlaceholderHours}`
  ).slice(0, 200);
}

/**
 * Write one row to `rbac_audit_logs` describing the daily cleanup of
 * stale placeholder + retention-aged `crm_health_recompute_runs` rows.
 * Mirrors {@link recordBulkRecomputeAudit}'s never-throws contract:
 * the cleanup is the user-visible work, so an audit insert failure
 * must never propagate back to the scheduler tick — log and move on.
 */
export async function recordHealthRecomputeRunsCleanupAudit(
  input: HealthRecomputeRunsCleanupAuditInput,
): Promise<void> {
  const ok = input.errorMessage === undefined;
  try {
    await db.insert(rbacAuditLogsTable).values({
      orgId: SCHEDULER_ACTOR.orgId,
      userId: SCHEDULER_ACTOR.userId,
      userName: SCHEDULER_ACTOR.userName,
      moduleKey: CRM_HEALTH_AUDIT_MODULE,
      actionKey: CRM_HEALTH_CLEANUP_ACTION,
      result: ok ? "allowed" : "denied",
      denyReason: buildCleanupSummary(input),
      ipAddress: SCHEDULER_ACTOR.ipAddress,
      apiEndpoint: SCHEDULER_ACTOR.apiEndpoint,
      httpMethod: SCHEDULER_ACTOR.httpMethod,
      branchId: SCHEDULER_ACTOR.branchId,
    });
  } catch (err) {
    logger.error(
      {
        err,
        reconciledStale: input.reconciledStale,
        prunedOld: input.prunedOld,
        retentionDays: input.retentionDays,
        stalePlaceholderHours: input.stalePlaceholderHours,
      },
      "[CRM HealthScore] Cleanup audit log insert failed",
    );
  }
}

/**
 * Shape returned by {@link getLastHealthRecomputeRunsCleanup} — the
 * most recent nightly `crm_health_recompute_runs` cleanup tick, parsed
 * back into structured fields so the /crm/reports admin card can render
 * the timestamp + counts + retention window without re-parsing the
 * compact summary string on the client.
 *
 * Both error rows (`ok: false`) and success rows (`ok: true`) are
 * returned; the UI shows the timestamp either way so admins can spot a
 * job that's been failing every night. `null` fields on a success row
 * indicate the summary string did not match the canonical writer format
 * (e.g. an older row from before the schema was stable) — the UI
 * handles that by falling back to the timestamp-only display.
 */
export interface LastHealthRecomputeRunsCleanup {
  /** ISO timestamp of when the audit row was written (cleanup completion). */
  checkedAt: string;
  /** `true` when the cleanup finished without throwing. */
  ok: boolean;
  /** Number of stale placeholder rows reconciled — null on error or unparseable. */
  reconciled: number | null;
  /** Number of retention-aged rows pruned — null on error or unparseable. */
  pruned: number | null;
  /** Retention window in days used by the cleanup — null on error or unparseable. */
  retentionDays: number | null;
  /** Stale placeholder threshold in hours used by the cleanup — null on error or unparseable. */
  stalePlaceholderHours: number | null;
  /** Free-form error excerpt when ok=false; null on success. */
  errorMessage: string | null;
}

/**
 * Parse the compact summary written by {@link buildCleanupSummary} back
 * into structured numbers. Kept tolerant — an unrecognized format
 * returns `null`s rather than throwing so a stale row from before a
 * format change can never crash the admin card.
 *
 * The success format is:
 *   `[scheduler] cleanup reconciled=N pruned=N retentionDays=N stalePlaceholderHours=N`
 * The error format is:
 *   `[scheduler] cleanup error=<message>`
 */
function parseCleanupSummary(summary: string | null): {
  reconciled: number | null;
  pruned: number | null;
  retentionDays: number | null;
  stalePlaceholderHours: number | null;
  errorMessage: string | null;
} {
  const empty = {
    reconciled: null,
    pruned: null,
    retentionDays: null,
    stalePlaceholderHours: null,
    errorMessage: null,
  };
  if (!summary) return empty;
  const errorMatch = summary.match(/\bcleanup error=(.*)$/);
  if (errorMatch) {
    return { ...empty, errorMessage: errorMatch[1].trim() || "unknown" };
  }
  const num = (key: string): number | null => {
    const m = summary.match(new RegExp(`\\b${key}=(-?\\d+)\\b`));
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) ? n : null;
  };
  return {
    reconciled: num("reconciled"),
    pruned: num("pruned"),
    retentionDays: num("retentionDays"),
    stalePlaceholderHours: num("stalePlaceholderHours"),
    errorMessage: null,
  };
}

/**
 * Read the most recent `crm_health_recompute_runs` cleanup audit row.
 *
 * Returns `null` when no cleanup row has ever been written (fresh install
 * or first day the scheduler is enabled) so the /crm/reports admin card
 * can show a "never run" placeholder rather than blanking the line.
 *
 * The cleanup writer always uses the system actor (`orgId = null`), so
 * the read does NOT scope by org — the row is global. Route-level admin
 * gating is what keeps this off the wire for non-admins.
 */
export async function getLastHealthRecomputeRunsCleanup(): Promise<LastHealthRecomputeRunsCleanup | null> {
  const rows = await db
    .select({
      checkedAt: rbacAuditLogsTable.checkedAt,
      result: rbacAuditLogsTable.result,
      denyReason: rbacAuditLogsTable.denyReason,
    })
    .from(rbacAuditLogsTable)
    .where(
      and(
        eq(rbacAuditLogsTable.moduleKey, CRM_HEALTH_AUDIT_MODULE),
        eq(rbacAuditLogsTable.actionKey, CRM_HEALTH_CLEANUP_ACTION),
      ),
    )
    .orderBy(desc(rbacAuditLogsTable.checkedAt))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const parsed = parseCleanupSummary(row.denyReason ?? null);
  const checkedAt =
    row.checkedAt instanceof Date
      ? row.checkedAt.toISOString()
      : new Date(row.checkedAt as unknown as string).toISOString();
  return {
    checkedAt,
    ok: row.result === "allowed",
    reconciled: parsed.reconciled,
    pruned: parsed.pruned,
    retentionDays: parsed.retentionDays,
    stalePlaceholderHours: parsed.stalePlaceholderHours,
    errorMessage: parsed.errorMessage,
  };
}
