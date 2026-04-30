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
import { logger } from "./logger";

export const CRM_HEALTH_AUDIT_MODULE = "crm_health";
export const CRM_HEALTH_AUDIT_ACTION = "recompute_all";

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
