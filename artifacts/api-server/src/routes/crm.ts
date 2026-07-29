import { Router, type IRouter, type Request, type Response } from "express";
import {
  db,
  authBranchesTable,
  authUsersTable,
  crmLeadsTable,
  crmAccountsTable,
  crmContactsTable,
  crmDealsTable,
  crmDealStageHistoryTable,
  crmPipelinesTable,
  crmPipelineStagesTable,
  crmActivitiesTable,
  crmTasksTable,
  crmCampaignsTable,
  crmCampaignRecipientsTable,
  crmProposalsTable,
  crmProposalLineItemsTable,
  crmOnboardingsTable,
  crmOnboardingTasksTable,
  crmPartnersTable,
  crmPartnerReferralsTable,
  crmContractsTable,
  crmAccountHealthScoresTable,
} from "@workspace/db";
import {
  aliasedTable,
  and,
  eq,
  gte,
  or,
  sql,
  desc,
  asc,
  inArray,
  count,
  isNull,
  type SQL,
} from "drizzle-orm";
import { requireAuth, requirePermission } from "../middleware/auth";
import { crmAutoSeed } from "../middleware/crm-auto-seed";
import {
  crmHealthRecomputeLimiter,
  crmFollowupDigestResendLimiter,
} from "../middleware/rate-limit";
import { seedCrmForOrg, _resetCrmSeedCache } from "../services/crm-seed";
import {
  listFollowupDigestLog,
  listFollowupDigestLogByUser,
  listFollowupDigestOptOutsForOrg,
  runFollowupDigest,
} from "../services/crm/followupDigestService";
import {
  DEFAULT_DROP_THRESHOLD,
  ensureHealthDropPrefsColumns,
  isoWeekId,
  loadHealthDropOptOuts,
  loadHealthDropPayloads,
  loadHealthDropThresholds,
  renderHealthDropDigest,
} from "../services/crm/healthDropDigestService";
import { isEmailConfigured } from "../services/email";
import {
  getOrgAlertSettings,
  setOrgAlertSettings,
  resolveStaleHoursForOrg,
  resolveFailureRatioForOrg,
  DEFAULT_STALE_HOURS,
  DEFAULT_FAILURE_RATIO,
} from "../services/crm/healthRecomputeAlerts";
import {
  BULK_RECOMPUTE_BLOCKED_MESSAGE,
  biggestSubScoreMover,
  buildPreviousSnapshotMap,
  buildSubScoreHistoryMap,
  claimManualBulkRecompute,
  getAccountHealthHistory,
  getAccountHealthSnapshot,
  getLastBulkRecompute,
  getManualRefreshCooldownSeconds,
  getRecentBulkRecomputes,
  getRecomputeRunAccountOutcomes,
  getSecondsSinceLastManualRefresh,
  recomputeAccountHealthScore,
  recomputeAll as recomputeAllAccountHealthScores,
} from "../services/crm/healthScoreService";
import {
  muteAccountRenewalAlert,
  unmuteAccountRenewalAlert,
} from "../services/crm/renewalAlertService";
import * as activityService from "../services/crm/activityService";
import * as taskService from "../services/crm/taskService";
import * as contractService from "../services/crm/contractService";
import { branchVisibilityClause } from "../services/crm/crmUtils";
import type { CrmActor } from "../services/crm/types";
import { requireUserOrgId } from "../lib/tenant-scope";
import { logger } from "../lib/logger";
import {
  recordBulkRecomputeAudit,
  actorFromRequest,
  getLastHealthRecomputeRunsCleanup,
} from "../lib/crm-health-audit";
import {
  listSavedViews as listCustomerHealthSavedViews,
  createSavedView as createCustomerHealthSavedView,
  updateSavedView as updateCustomerHealthSavedView,
  deleteSavedView as deleteCustomerHealthSavedView,
  SavedViewValidationError,
  SavedViewLimitError,
  SavedViewNameConflictError,
  SavedViewNotFoundError,
  SAVED_VIEW_LIMITS,
} from "../services/crm/customerHealthSavedViews";

const router: IRouter = Router();

router.use("/crm", requireAuth, crmAutoSeed);

// ---------------------------------------------------------------------------
// Drizzle insert/update payload aliases. Using $inferInsert keeps the
// `.set()` calls type-checked against each table's exact column shape so we
// don't fall back to `any`-typed payloads.
// ---------------------------------------------------------------------------
type LeadInsert         = typeof crmLeadsTable.$inferInsert;
type AccountInsert      = typeof crmAccountsTable.$inferInsert;
type ContactInsert      = typeof crmContactsTable.$inferInsert;
type DealInsert         = typeof crmDealsTable.$inferInsert;
type PipelineInsert     = typeof crmPipelinesTable.$inferInsert;
type StageInsert        = typeof crmPipelineStagesTable.$inferInsert;
type CampaignInsert     = typeof crmCampaignsTable.$inferInsert;
type ProposalInsert     = typeof crmProposalsTable.$inferInsert;
type ProposalLineInsert = typeof crmProposalLineItemsTable.$inferInsert;
type OnboardingInsert   = typeof crmOnboardingsTable.$inferInsert;
type OnboardingTaskInsert = typeof crmOnboardingTasksTable.$inferInsert;
type PartnerInsert      = typeof crmPartnersTable.$inferInsert;

type ProposalLineItemInput = {
  itemName?: unknown;
  description?: unknown;
  quantity?: unknown;
  unitPrice?: unknown;
  discountPercent?: unknown;
  total?: unknown;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

function parseLimitOffset(req: Request): { limit: number; offset: number } {
  const rawLimit = Number(req.query.limit);
  const rawOffset = Number(req.query.offset);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), MAX_LIMIT) : DEFAULT_LIMIT;
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
  return { limit, offset };
}

function parseId(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function badId(res: Response, label = "id"): void {
  res.status(400).json({ error: `Invalid ${label}` });
}

function notFound(res: Response, label = "Resource"): void {
  res.status(404).json({ error: `${label} not found` });
}

function generateNumber(prefix: string): string {
  const t = Date.now().toString(36).toUpperCase();
  const r = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${t}-${r}`;
}

function nowIso(): Date {
  return new Date();
}

function num(v: unknown): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function decimal(v: unknown): string | null | undefined {
  const n = num(v);
  if (n === undefined) return undefined;
  if (n === null) return null;
  return String(n);
}

function str(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const s = String(v).trim();
  return s.length === 0 ? null : s;
}

function bool(v: unknown): boolean | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v === "boolean") return v;
  if (v === "true" || v === 1 || v === "1") return true;
  if (v === "false" || v === 0 || v === "0") return false;
  return undefined;
}

function dateStr(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString().slice(0, 10);
}

function tsValue(v: unknown): Date | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function searchClause(q: string, cols: SQL[]): SQL | undefined {
  const term = `%${q.replace(/[%_]/g, m => `\\${m}`)}%`;
  const parts = cols.map(c => sql`${c} ILIKE ${term}`);
  if (parts.length === 0) return undefined;
  return parts.length === 1 ? parts[0] : (or(...parts) as SQL);
}

// ---------------------------------------------------------------------------
// Foreign-key validators. Every CRM resource is org-scoped; FKs that come
// from the request body must be confirmed to belong to the caller's org
// before being persisted. Otherwise a malicious or buggy client could link
// records across organisations and either leak metadata via subsequent
// joins or stash data behind another tenant's permissions.
// ---------------------------------------------------------------------------

async function isAccountInOrg(orgId: number, id: number): Promise<boolean> {
  const [r] = await db.select({ id: crmAccountsTable.id }).from(crmAccountsTable)
    .where(and(eq(crmAccountsTable.id, id), eq(crmAccountsTable.orgId, orgId), isNull(crmAccountsTable.deletedAt)))
    .limit(1);
  return !!r;
}
async function isContactInOrg(orgId: number, id: number): Promise<boolean> {
  const [r] = await db.select({ id: crmContactsTable.id }).from(crmContactsTable)
    .where(and(eq(crmContactsTable.id, id), eq(crmContactsTable.orgId, orgId), isNull(crmContactsTable.deletedAt)))
    .limit(1);
  return !!r;
}
async function isDealInOrg(orgId: number, id: number): Promise<boolean> {
  const [r] = await db.select({ id: crmDealsTable.id }).from(crmDealsTable)
    .where(and(eq(crmDealsTable.id, id), eq(crmDealsTable.orgId, orgId), isNull(crmDealsTable.deletedAt)))
    .limit(1);
  return !!r;
}
async function isPipelineInOrg(orgId: number, id: number): Promise<boolean> {
  const [r] = await db.select({ id: crmPipelinesTable.id }).from(crmPipelinesTable)
    .where(and(eq(crmPipelinesTable.id, id), eq(crmPipelinesTable.orgId, orgId)))
    .limit(1);
  return !!r;
}
async function isCampaignInOrg(orgId: number, id: number): Promise<boolean> {
  const [r] = await db.select({ id: crmCampaignsTable.id }).from(crmCampaignsTable)
    .where(and(eq(crmCampaignsTable.id, id), eq(crmCampaignsTable.orgId, orgId)))
    .limit(1);
  return !!r;
}
async function isLeadInOrg(orgId: number, id: number): Promise<boolean> {
  const [r] = await db.select({ id: crmLeadsTable.id }).from(crmLeadsTable)
    .where(and(eq(crmLeadsTable.id, id), eq(crmLeadsTable.orgId, orgId), isNull(crmLeadsTable.deletedAt)))
    .limit(1);
  return !!r;
}
async function isProposalInOrg(orgId: number, id: number): Promise<boolean> {
  const [r] = await db.select({ id: crmProposalsTable.id }).from(crmProposalsTable)
    .where(and(eq(crmProposalsTable.id, id), eq(crmProposalsTable.orgId, orgId)))
    .limit(1);
  return !!r;
}
async function isActivityInOrg(orgId: number, id: number): Promise<boolean> {
  const [r] = await db.select({ id: crmActivitiesTable.id }).from(crmActivitiesTable)
    .where(and(eq(crmActivitiesTable.id, id), eq(crmActivitiesTable.orgId, orgId)))
    .limit(1);
  return !!r;
}
/**
 * A "user is in org" check that also accepts users with no orgId (super
 * admins). The caller's user already passed `requireAuth`; here we're only
 * gating FK assignments to *other* users.
 */
async function isUserInOrg(orgId: number, id: number): Promise<boolean> {
  const [r] = await db.select({ id: authUsersTable.id, orgId: authUsersTable.orgId })
    .from(authUsersTable).where(eq(authUsersTable.id, id)).limit(1);
  if (!r) return false;
  return r.orgId === null || r.orgId === orgId;
}

/** Helper to validate an optional FK and short-circuit with 400 if invalid. */
async function validateOptionalFk(
  res: Response,
  field: string,
  value: number | null | undefined,
  check: (id: number) => Promise<boolean>,
): Promise<boolean> {
  if (value == null) return true;
  if (await check(value)) return true;
  res.status(400).json({ error: `Invalid ${field}: not found in this organisation`, fields: { [field]: "Invalid" } });
  return false;
}

// ===========================================================================
// POST /api/crm/bootstrap (existing manual reseed)
// ===========================================================================

router.post(
  "/crm/bootstrap",
  requirePermission("crm"),
  async (req: Request, res: Response) => {
    const callerOrgId = requireUserOrgId(req, res);
    if (callerOrgId === null) return;

    const role = req.user?.role;
    const isOrgWideAdmin = role === "org_admin" || role === "super_admin";

    let targetOrgId = callerOrgId;
    const rawTarget = req.query.orgId ?? req.body?.orgId;
    if (rawTarget !== undefined && rawTarget !== null && rawTarget !== "") {
      const parsed = Number(rawTarget);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        res.status(400).json({ error: "Invalid orgId" });
        return;
      }
      if (parsed !== callerOrgId && !isOrgWideAdmin) {
        res.status(403).json({ error: "Cannot bootstrap CRM for another organisation" });
        return;
      }
      targetOrgId = parsed;
    }

    let branchId: number | null = null;
    const rawBranch = req.body?.branchId;
    if (rawBranch !== undefined && rawBranch !== null && rawBranch !== "") {
      const parsed = Number(rawBranch);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        res.status(400).json({ error: "Invalid branchId" });
        return;
      }
      const [branch] = await db
        .select({ id: authBranchesTable.id, orgId: authBranchesTable.orgId })
        .from(authBranchesTable)
        .where(and(
          eq(authBranchesTable.id, parsed),
          eq(authBranchesTable.orgId, targetOrgId),
        ))
        .limit(1);
      if (!branch) {
        res.status(400).json({ error: "branchId does not belong to the target organisation" });
        return;
      }
      branchId = parsed;
    }

    try {
      _resetCrmSeedCache();
      const result = await seedCrmForOrg(
        targetOrgId,
        branchId,
        req.user?.userId ?? null,
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      logger.error({ err, targetOrgId }, "[CRM Seed] Manual bootstrap failed");
      res.status(500).json({ error: "CRM bootstrap failed" });
    }
  },
);

// ---------------------------------------------------------------------------
// All other CRM routes share the same auth/permission posture.
// ---------------------------------------------------------------------------

router.use("/crm", requirePermission("crm"));

/**
 * GET /api/crm/accounts/:id/health
 *
 * Latest customer-health snapshot for a single account, scoped to the
 * caller's org and branch visibility. Powers the Account 360 customer-
 * health card (see `artifacts/hims/src/pages/crm/components/HealthSlot.tsx`).
 *
 * Response contract:
 *   - 200 with the snapshot object when one exists.
 *   - 200 with `null` body when the account is in scope but has no snapshot
 *     yet (customer-success module not deployed / never run). The UI hides
 *     the card silently in this case — never raises a toast.
 *   - 200 with `null` body when the account does not exist or is outside
 *     the actor's scope. We deliberately conflate "not found" with "no
 *     snapshot" so the endpoint cannot be used to probe for which account
 *     ids exist in another org.
 *   - 400 when the id parameter is not a positive integer.
 *   - 401 / 403 when auth or RBAC fails (handled by upstream middleware).
 *
 * NOTE: This handler must remain registered ahead of the generic CRM CRUD
 * routes added in Task #559 so it wins the route-matching race over the
 * fallback `/crm/accounts/:id/health` endpoint that reads from the
 * `crmAccountHealthScores` table directly. The Account 360 card depends
 * on the richer snapshot shape this service returns.
 */
router.get(
  "/crm/accounts/:id/health",
  async (req: Request, res: Response) => {
    const callerOrgId = requireUserOrgId(req, res);
    if (callerOrgId === null) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid account id" });
      return;
    }

    const actor: CrmActor = {
      userId: req.user!.userId,
      orgId: callerOrgId,
      branchId: req.user!.branchId ?? null,
      role: req.user!.role ?? null,
    };

    try {
      const snapshot = await getAccountHealthSnapshot(actor, id);
      res.json(snapshot);
    } catch (err) {
      logger.error(
        { err, accountId: id, orgId: callerOrgId },
        "[CRM] account health fetch failed",
      );
      res.status(500).json({ error: "Failed to load account health" });
    }
  },
);

/**
 * POST /api/crm/accounts/:id/health/recompute
 *
 * On-demand health-score refresh for a single account. Health scores are
 * normally recomputed nightly by the scheduler, but reps viewing the
 * Account 360 page often want a fresh number after a save / escalation.
 *
 * Authorization
 * -------------
 * Restricted to the account's owner (`assigned_to`) or org-wide admins
 * (`org_admin` / `super_admin`). Branch admins do NOT get blanket access:
 * the visibility model already lets them view the account, but recomputes
 * cost AI calls so we keep the trigger surface narrow.
 *
 * Rate limiting
 * -------------
 * Per (user, account) via `crmHealthRecomputeLimiter` — five refreshes per
 * five-minute window. The nightly scheduler still owns the bulk recompute,
 * so this is purely a manual-refresh affordance.
 */
router.post(
  "/crm/accounts/:id/health/recompute",
  crmHealthRecomputeLimiter,
  async (req: Request, res: Response) => {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;

    const accountId = Number(req.params.id);
    if (!Number.isInteger(accountId) || accountId <= 0) {
      res.status(400).json({ error: "Invalid account id" });
      return;
    }

    // Fetch the account scoped to the caller's org. The orgId filter is the
    // tenancy guard — even an org_admin from another org cannot recompute.
    const [account] = await db
      .select()
      .from(crmAccountsTable)
      .where(
        and(
          eq(crmAccountsTable.id, accountId),
          eq(crmAccountsTable.orgId, orgId),
          isNull(crmAccountsTable.deletedAt),
        ),
      )
      .limit(1);

    if (!account) {
      res.status(404).json({ error: "Account not found" });
      return;
    }

    const role = req.user?.role;
    const userId = req.user?.userId;
    const isOrgAdmin = role === "org_admin" || role === "super_admin";
    const isOwner = !!userId && account.assignedTo === userId;
    if (!isOrgAdmin && !isOwner) {
      res.status(403).json({
        error: "Only the account owner or an org admin can recompute the health score",
      });
      return;
    }

    // Cross-user cooldown (Task #581). The per-(user, account) limiter
    // upstream only stops a single rep from spamming; two reps sharing the
    // account can still each fire an AI recompute seconds apart. Enforce a
    // single shared cooldown window per account so the most-recent manual
    // refresh (regardless of who clicked) suppresses follow-ups.
    const cooldownSeconds = getManualRefreshCooldownSeconds();
    if (cooldownSeconds > 0) {
      const last = await getSecondsSinceLastManualRefresh(accountId, orgId);
      if (
        last.secondsSince !== null &&
        last.secondsSince < cooldownSeconds
      ) {
        const remaining = cooldownSeconds - last.secondsSince;
        const who = last.triggeredByName ?? "Someone";
        const isSelf = last.triggeredBy !== null && last.triggeredBy === userId;
        const whoLabel = isSelf ? "You" : who;
        const nextAvailableAt = new Date(
          Date.now() + remaining * 1000,
        ).toISOString();
        res
          .status(429)
          .setHeader("Retry-After", String(remaining))
          .json({
            error: `${whoLabel} refreshed this ${last.secondsSince} s ago — wait ${remaining} s before refreshing again.`,
            code: "HEALTH_RECOMPUTE_COOLDOWN",
            cooldownSecondsRemaining: remaining,
            cooldownTotalSeconds: cooldownSeconds,
            lastManualRefreshAt: last.computedAt,
            lastManualRefreshByUserId: last.triggeredBy,
            lastManualRefreshByName: last.triggeredByName,
            nextAvailableAt,
          });
        return;
      }
    }

    try {
      // Tag the recompute with the rep's user id so the Account 360
      // health card can show "Refreshed 2 min ago by Priya" — preventing
      // two reps from clicking Refresh in quick succession (Task #569).
      const result = await recomputeAccountHealthScore(account, {
        source: "manual",
        triggeredBy: userId ?? null,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      logger.error(
        { err, accountId, orgId },
        "[CRM HealthScore] Manual recompute failed",
      );
      res.status(500).json({ error: "Health score recompute failed" });
    }
  },
);

/**
 * POST /api/crm/accounts/:id/renewal-alert/mute
 * POST /api/crm/accounts/:id/renewal-alert/unmute
 *
 * Per-account mute for the owner-targeted renewal-slip notification
 * (Task #1441). Once a rep has acted on a slipping renewal they can silence
 * the alert for that account so the daily scan stops nagging them. Muting
 * records the highest severity ("overdue") so it suppresses both the
 * due_soon and overdue alerts.
 *
 * Authorization mirrors the recompute route: restricted to the account
 * owner (`assigned_to`) or an org-wide admin. The org filter on the account
 * fetch is the tenancy guard — an admin from another org gets a 404.
 */
async function muteRenewalAlertHandler(
  req: Request,
  res: Response,
  action: "mute" | "unmute",
): Promise<void> {
  const orgId = requireUserOrgId(req, res);
  if (orgId === null) return;

  const accountId = Number(req.params.id);
  if (!Number.isInteger(accountId) || accountId <= 0) {
    res.status(400).json({ error: "Invalid account id" });
    return;
  }

  const [account] = await db
    .select({ id: crmAccountsTable.id, assignedTo: crmAccountsTable.assignedTo })
    .from(crmAccountsTable)
    .where(
      and(
        eq(crmAccountsTable.id, accountId),
        eq(crmAccountsTable.orgId, orgId),
        isNull(crmAccountsTable.deletedAt),
      ),
    )
    .limit(1);

  if (!account) {
    res.status(404).json({ error: "Account not found" });
    return;
  }

  const role = req.user?.role;
  const userId = req.user?.userId;
  const isOrgAdmin = role === "org_admin" || role === "super_admin";
  const isOwner = !!userId && account.assignedTo === userId;
  if (!isOrgAdmin && !isOwner) {
    res.status(403).json({
      error:
        "Only the account owner or an org admin can change renewal alert mute state",
    });
    return;
  }

  try {
    if (action === "mute") {
      await muteAccountRenewalAlert(orgId, accountId, userId!);
    } else {
      await unmuteAccountRenewalAlert(orgId, accountId);
    }
    res.json({ ok: true, accountId, muted: action === "mute" });
  } catch (err) {
    logger.error(
      { err, accountId, orgId, action },
      "[CRM] renewal alert mute toggle failed",
    );
    res.status(500).json({ error: "Failed to update renewal alert mute state" });
  }
}

router.post(
  "/crm/accounts/:id/renewal-alert/mute",
  (req: Request, res: Response) => muteRenewalAlertHandler(req, res, "mute"),
);
router.post(
  "/crm/accounts/:id/renewal-alert/unmute",
  (req: Request, res: Response) => muteRenewalAlertHandler(req, res, "unmute"),
);

/**
 * GET /api/crm/accounts/:id/health/history?limit=10
 *
 * Chronological "Recent recomputes" audit log for a single account, newest
 * first. Powers the collapsible history panel under the Account 360 health
 * card so customer-success leads can spot click-storms, AI failures, or
 * suspicious activity without dropping to the DB (Task #580).
 *
 * Response contract (mirrors the snapshot endpoint above so the UI can
 * silently hide the panel when the account is out of scope):
 *   - 200 with `{ entries: [...] }` when the account exists in scope.
 *   - 200 with `null` body when the account does not exist or is outside
 *     the actor scope. We deliberately conflate "not found" with "no
 *     access" so the endpoint cannot be used to probe account IDs across
 *     orgs - same posture as `GET /accounts/:id/health`.
 *   - 400 when the id parameter is not a positive integer.
 *
 * `limit` is server-clamped (default 10, max 50). Each entry includes the
 * trigger source / actor and the resolved rep name when manual.
 */
router.get(
  "/crm/accounts/:id/health/history",
  async (req: Request, res: Response) => {
    const callerOrgId = requireUserOrgId(req, res);
    if (callerOrgId === null) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid account id" });
      return;
    }

    const rawLimit = req.query.limit;
    const parsedLimit =
      typeof rawLimit === "string" || typeof rawLimit === "number"
        ? Number(rawLimit)
        : NaN;
    const limit = Number.isFinite(parsedLimit) ? parsedLimit : 10;

    const actor: CrmActor = {
      userId: req.user!.userId,
      orgId: callerOrgId,
      branchId: req.user!.branchId ?? null,
      role: req.user!.role ?? null,
    };

    try {
      const entries = await getAccountHealthHistory(actor, id, limit);
      // Mirror the snapshot endpoint null contract so the UI hides the
      // panel silently when the account is out of scope (or missing) -
      // never raises a toast.
      if (entries === null) {
        res.json(null);
        return;
      }
      res.json({ entries });
    } catch (err) {
      logger.error(
        { err, accountId: id, orgId: callerOrgId },
        "[CRM] account health history fetch failed",
      );
      res.status(500).json({ error: "Failed to load account health history" });
    }
  },
);

/**
 * Gate `POST /crm/health/recompute-all` to org-wide admins. Runs *before*
 * `claimManualBulkRecompute` so a non-admin in the same org cannot
 * exhaust the 30-minute-per-org quota and lock real admins out —
 * earlier we ran the role check inside the handler, which let any
 * authenticated user consume the cooldown slot on their way to the
 * 403, effectively a denial-of-service on the admin control plane.
 */
function requireOrgAdminForBulkRecompute(
  req: Request,
  res: Response,
  next: () => void,
): void {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const role = req.user.role;
  if (role !== "org_admin" && role !== "super_admin") {
    res.status(403).json({
      error: "Only org admins can recompute every account's health score",
    });
    return;
  }
  next();
}

/**
 * POST /api/crm/health/recompute-all
 *
 * Admin-triggered bulk health-score refresh. Walks every customer account in
 * the caller's org that has an `hmis_org_id` and recomputes the AI score for
 * each one, exactly like the nightly scheduler — but on demand.
 *
 * Why this exists
 * ---------------
 * The per-account "Refresh" affordance on Account 360 covers the rep
 * workflow. Ops / customer-success leaders occasionally need to force a
 * fresh recompute across the whole book (e.g. after the AI service was
 * down all night and the scheduler skipped a window, or after a pricing
 * change that invalidates the engagement signals). Without this, the only
 * options were waiting for the 02:00 UTC tick or shelling in to call
 * `recomputeAll` directly.
 *
 * Middleware order matters
 * ------------------------
 * `requireAuth` (router-level) → `requireOrgAdminForBulkRecompute` →
 * handler. The admin gate has to run before the cooldown claim so a
 * non-admin's rejected request never inserts a placeholder row that
 * would burn the org's slot. The cooldown check itself happens inside
 * the handler now (see "Rate limiting" below).
 *
 * Authorization
 * -------------
 * Restricted to `org_admin` / `super_admin` and scoped to the caller's
 * `orgId`. An admin from one tenant cannot trigger work in another. We do
 * NOT honour any body-level org override — the caller's JWT is the only
 * source of truth for which org gets recomputed.
 *
 * Rate limiting (Task #619)
 * -------------------------
 * One run per 30 minutes per org, enforced by `claimManualBulkRecompute`
 * against the `crm_health_recompute_runs` table inside a per-org
 * Postgres advisory lock. The previous in-memory `express-rate-limit`
 * bucket would reset on every api-server restart and would not be
 * shared across replicas; the durable check fixes both. The 429 body
 * (`BULK_RECOMPUTE_BLOCKED_MESSAGE`) and `Retry-After` semantics are
 * preserved verbatim so existing clients see no change.
 */
router.post(
  "/crm/health/recompute-all",
  requireOrgAdminForBulkRecompute,
  async (req: Request, res: Response) => {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;

    // Atomically check the cooldown and reserve the slot in
    // `crm_health_recompute_runs`. On `ok: true` we own the placeholder
    // row and `recomputeAll` will UPDATE it on completion. On `ok: false`
    // the org is still inside its 30-min window — return 429 with the
    // same body shape the in-memory limiter used to send so the UI's
    // existing error handling continues to work.
    let claim: Awaited<ReturnType<typeof claimManualBulkRecompute>>;
    try {
      claim = await claimManualBulkRecompute(orgId, req.user?.userId ?? null);
    } catch (err) {
      logger.error(
        { err, orgId },
        "[CRM HealthScore] Failed to claim bulk recompute slot",
      );
      // We never reached the recompute, so this is operationally the
      // same as a service-side error from the admin's perspective —
      // record it as such so the inspector reflects the failed attempt.
      await recordBulkRecomputeAudit({
        source: "manual",
        outcome: "error",
        actor: actorFromRequest(req),
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: "Bulk health score recompute failed" });
      return;
    }

    if (!claim.ok) {
      // Audit the blocked click before responding so admins reviewing
      // a usage spike see *blocked* attempts as well as successful
      // ones (Task #587 invariant). The previous in-memory limiter
      // wrote this from its `handler`; we now own the write here.
      await recordBulkRecomputeAudit({
        source: "manual",
        outcome: "rate_limited",
        actor: actorFromRequest(req),
      });
      const retryAfterSec = Math.max(
        1,
        Math.ceil((claim.nextAvailableAt.getTime() - Date.now()) / 1000),
      );
      res.setHeader("Retry-After", retryAfterSec.toString());
      // Echo the deadline in the body so the UI's 429 toast can render
      // the live countdown without doing seconds → wall-clock math on
      // the `Retry-After` header.
      res.status(429).json({
        error: BULK_RECOMPUTE_BLOCKED_MESSAGE,
        nextAvailableAt: claim.nextAvailableAt.toISOString(),
      });
      return;
    }

    try {
      // Tag the run with the admin who clicked so /crm/reports can show
      // "Manually triggered by Priya 5 min ago" — and pass the
      // pre-claimed runId so `recomputeAll` updates that row instead of
      // inserting a duplicate (the placeholder row is what holds the
      // cooldown slot for the next 30 minutes).
      const tally = await recomputeAllAccountHealthScores(
        orgId,
        {
          source: "manual",
          triggeredBy: req.user?.userId ?? null,
        },
        { existingRunId: claim.runId, startedAt: claim.startedAt },
      );
      logger.info(
        { orgId, ...tally, userId: req.user?.userId },
        "[CRM HealthScore] Bulk recompute completed",
      );
      // Audit on success: who fired it, from where, and what the AI
      // service produced. Awaited so a failed insert is at least visible
      // in the response timing, but the writer itself never throws — it
      // logs and swallows so the recompute result still reaches the admin.
      await recordBulkRecomputeAudit({
        source: "manual",
        outcome: "ok",
        actor: actorFromRequest(req),
        tally: { ok: tally.ok, failed: tally.failed, total: tally.total },
      });
      // Only the aggregate tally is part of this endpoint's contract —
      // the perOrg breakdown on the service result is an internal hook
      // for the nightly scheduler's per-tenant audit fan-out and would
      // be meaningless (always one entry, the caller's own org) for a
      // manual click.
      res.json({ ok: tally.ok, failed: tally.failed, total: tally.total });
    } catch (err) {
      logger.error(
        { err, orgId },
        "[CRM HealthScore] Bulk recompute failed",
      );
      // Failures from the service still consume admin attention and are
      // worth recording — without this, an admin who repeatedly clicks
      // the button during an AI outage would see no trail of their
      // attempts in the inspector. The placeholder row stays in the
      // table and continues to enforce the cooldown — that's
      // intentional: a failed run still hit the AI provider and we
      // don't want admins to immediately retry into the same outage.
      await recordBulkRecomputeAudit({
        source: "manual",
        outcome: "error",
        actor: actorFromRequest(req),
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: "Bulk health score recompute failed" });
    }
  },
);


/**
 * GET /api/crm/health/recompute-all/last-run
 *
 * Powers the "Last bulk recompute: <timestamp>, <ok>/<total> succeeded"
 * line and the disabled-until-next-window tooltip on the customer-success
 * admin card on /crm/reports (Task #586).
 *
 * Same admin gate as the POST route — non-admins never see the card on
 * the page so we don't need to surface this datapoint to them, and
 * keeping the gate aligned avoids leaking who clicked Recompute most
 * recently to non-admins in the same org.
 *
 * Response:
 *   {
 *     lastRun: { ... } | null,
 *     nextAvailableAt: ISO-string | null,
 *     cooldownMs: number,
 *   }
 */
router.get(
  "/crm/health/recompute-all/last-run",
  requireOrgAdminForBulkRecompute,
  async (req: Request, res: Response) => {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    try {
      const summary = await getLastBulkRecompute(orgId);
      res.json(summary);
    } catch (err) {
      logger.error(
        { err, orgId },
        "[CRM HealthScore] last bulk recompute fetch failed",
      );
      res
        .status(500)
        .json({ error: "Failed to load last bulk recompute summary" });
    }
  },
);

/**
 * GET /api/crm/health/recompute-all/cleanup/last-run (Task #698)
 *
 * Powers the "Last cleanup" line on the customer-success admin card on
 * /crm/reports. The nightly cleanup job (Task #655) writes one
 * `rbac_audit_logs` row per tick describing how many stale placeholders
 * it reconciled and how many retention-aged rows it pruned. Surfacing
 * the most recent row here gives org admins immediate confidence that
 * the maintenance job is actually ticking without having to drop into
 * the rbac audit inspector and filter by `cleanup_runs`.
 *
 * Same admin gate as `/last-run` so we don't leak system-scheduler
 * activity to non-admins. The underlying row is org-less
 * (`orgId = null`, written by the system actor), so the service does
 * not filter by org — gating is purely role-based.
 *
 * Response: `LastHealthRecomputeRunsCleanup | null` — `null` when no
 * cleanup row has ever been written.
 */
router.get(
  "/crm/health/recompute-all/cleanup/last-run",
  requireOrgAdminForBulkRecompute,
  async (_req: Request, res: Response) => {
    try {
      const last = await getLastHealthRecomputeRunsCleanup();
      res.json(last);
    } catch (err) {
      logger.error(
        { err },
        "[CRM HealthScore] last cleanup audit fetch failed",
      );
      res
        .status(500)
        .json({ error: "Failed to load last cleanup audit row" });
    }
  },
);

/**
 * GET /api/crm/admin/health-drop-digest/preview
 *
 * Dry-run preview of the weekly health-drop digest. Returns the same
 * per-CSM payloads `runHealthDropDigest` would build right now, without
 * sending any email and without writing the per-week idempotency row in
 * `crm_health_drop_digest_log`. Lets ops/CSM leads sanity-check the
 * upcoming Monday digest mid-week and catch threshold misconfigurations
 * or schema drift before recipients see them.
 *
 * Gated to the same `org_admin` / `super_admin` roles as the other
 * customer-success admin endpoints. Tenant-scoped: payloads from other
 * orgs are filtered out so an admin in tenant A cannot probe tenant B's
 * roster from this route. The org-level email-disabled toggle and
 * per-user opt-out are surfaced as `wouldSkip` flags on each payload
 * rather than dropping the entry — that way the preview shows the
 * *real* reason a CSM will or won't receive the digest this week.
 */
router.get(
  "/crm/admin/health-drop-digest/preview",
  requireOrgAdminForBulkRecompute,
  async (req: Request, res: Response) => {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    try {
      await ensureHealthDropPrefsColumns();

      // Mirror runHealthDropDigest's owner discovery so the preview
      // operates on the exact same candidate set as Monday's run.
      const ownerRows = await db.execute(sql`
        SELECT DISTINCT assigned_to AS owner_id
          FROM crm_accounts
         WHERE deleted_at IS NULL
           AND assigned_to IS NOT NULL
      `);
      const ownerIds = (ownerRows.rows as Array<{ owner_id: number }>).map(
        (r) => Number(r.owner_id),
      );
      const thresholds = await loadHealthDropThresholds(ownerIds);
      const optedOut = await loadHealthDropOptOuts(ownerIds);

      const now = new Date();
      const allPayloads = await loadHealthDropPayloads(
        thresholds,
        DEFAULT_DROP_THRESHOLD,
        { now },
      );

      // Tenant filter: payloads carry orgId from the underlying account
      // row; restrict to the caller's org so admins never see other
      // tenants' rosters here.
      const scoped = allPayloads.filter((p) => p.orgId === orgId);

      const emailConfigured = isEmailConfigured();
      const previewPayloads = scoped.map((p) => {
        const rendered = renderHealthDropDigest(p);
        const reasons: string[] = [];
        if (!emailConfigured) reasons.push("email_not_configured");
        if (optedOut.has(p.userId)) reasons.push("user_opted_out");
        if (!p.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) {
          reasons.push("no_email");
        }
        return {
          userId: p.userId,
          email: p.email,
          fullName: p.fullName,
          orgId: p.orgId,
          thresholdPts: p.thresholdPts,
          accountCount: p.accounts.length,
          accounts: p.accounts,
          subject: rendered.subject,
          wouldSend: reasons.length === 0,
          wouldSkipReasons: reasons,
        };
      });

      res.json({
        digestWeek: isoWeekId(now),
        generatedAt: now.toISOString(),
        defaultThresholdPts: DEFAULT_DROP_THRESHOLD,
        emailConfigured,
        eligibleOwnerCount: scoped.length,
        payloads: previewPayloads,
      });
    } catch (err) {
      logger.error(
        { err, orgId },
        "[CRM Health-Drop Digest] preview failed",
      );
      res
        .status(500)
        .json({ error: "Failed to build health-drop digest preview" });
    }
  },
);

/**
 * GET /api/crm/health/recompute-all/runs?limit=10&offset=0&from=…&to=…&failedOnly=1
 *
 * Powers the "Recent recomputes" history list under the customer-success
 * admin card on /crm/reports (Task #617). The single "last run" line
 * from `/last-run` only shows the most recent tally; admins triaging a
 * pattern like "the nightly job has been failing for three nights" or
 * "we hit a spike of failures last Tuesday afternoon" need the trailing
 * run history. Defaults to 10 rows, clamped server-side to a max of 50.
 *
 * Task #649 added three optional filter knobs so customer-success leads
 * investigating an incident can scope past the default 10-row window:
 *   - `from` / `to` — ISO timestamps; both inclusive bounds on
 *     `completedAt`. Invalid dates are ignored rather than 400'd so a
 *     half-typed filter field can't break the polling list.
 *   - `failedOnly=1|true` — restrict to runs whose `failed > 0`.
 *   - `offset` — page through filtered results. The response carries
 *     the unpaged `total` so the UI footer can size its pager.
 *
 * Same admin gate as `/last-run` so the two endpoints stay aligned —
 * non-admins never see the card so we don't leak any history of
 * admin-triggered runs to them either.
 *
 * Response: `{ runs: BulkRecomputeRunEntry[]; total: number }` —
 * newest first; `total` is the unpaged match count for the active
 * filter set.
 */
router.get(
  "/crm/health/recompute-all/runs",
  requireOrgAdminForBulkRecompute,
  async (req: Request, res: Response) => {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const rawLimit = Number(req.query.limit);
    // The service clamps too, but we default here so a missing query
    // string lands on the same "10" the UI expects.
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 10;
    const rawOffset = Number(req.query.offset);
    const offset =
      Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
    // Parse ISO timestamps; silently drop anything we can't interpret so
    // a partially-typed date input can't bounce the request mid-edit.
    const parseDate = (v: unknown): Date | null => {
      if (typeof v !== "string" || v.length === 0) return null;
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : d;
    };
    const from = parseDate(req.query.from);
    const to = parseDate(req.query.to);
    const failedOnlyRaw = req.query.failedOnly;
    const failedOnly =
      failedOnlyRaw === "1" ||
      failedOnlyRaw === "true";
    // Task #671 — `scheduledOnly=1|true` restricts the list to nightly
    // scheduler rows so the /crm/reports "Recent scheduled runs"
    // sub-section can show only nightly tallies without manual runs
    // muddying the view.
    const scheduledOnlyRaw = req.query.scheduledOnly;
    const scheduledOnly =
      scheduledOnlyRaw === "1" ||
      scheduledOnlyRaw === "true";
    try {
      const result = await getRecentBulkRecomputes(orgId, limit, {
        from,
        to,
        failedOnly,
        scheduledOnly,
        offset,
      });
      res.json({ runs: result.rows, total: result.total });
    } catch (err) {
      logger.error(
        { err, orgId },
        "[CRM HealthScore] recent bulk recompute fetch failed",
      );
      res
        .status(500)
        .json({ error: "Failed to load recent bulk recomputes" });
    }
  },
);

/**
 * GET /api/crm/health/recompute-all/runs/:runId/accounts (Task #650)
 *
 * Per-account outcomes for a single bulk recompute run. The "Recent
 * recomputes" list under the customer-success admin card on
 * /crm/reports shows `ok/total · N failed` per run; clicking a row
 * opens a drill-down panel that calls this endpoint to list which
 * accounts failed in that run and the truncated error excerpt for
 * each one — so admins can tell "same three accounts every night"
 * (tenant misconfig) apart from "broad outage" without dropping to
 * application logs.
 *
 * Same admin gate as the other recompute-all endpoints so we don't
 * leak who failed (or who triggered the run) to non-admins in the
 * same org. The service re-checks the run's `orgId` against the
 * caller's so an admin in tenant A can't probe run ids from tenant B.
 *
 * Query params:
 *   - failedOnly: "1" | "true" → only return rows where status='failed'.
 *     The drill-down panel uses this so a run with thousands of OK
 *     accounts doesn't ship the whole tally back just to render
 *     a short failure list.
 *
 * Response:
 *   - 200 `{ outcomes: BulkRecomputeRunAccountOutcome[] }` when the
 *     run id belongs to the caller's org (`outcomes` may be empty
 *     when nothing matches the filter — e.g. a clean run with
 *     `failedOnly=1`).
 *   - 404 when the run id doesn't exist or belongs to another org.
 *     We conflate the two on purpose so the endpoint cannot be used
 *     to probe run ids across tenants.
 *   - 400 when `runId` is not a positive integer.
 */
router.get(
  "/crm/health/recompute-all/runs/:runId/accounts",
  requireOrgAdminForBulkRecompute,
  async (req: Request, res: Response) => {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const runId = Number(req.params.runId);
    if (!Number.isInteger(runId) || runId <= 0) {
      res.status(400).json({ error: "Invalid run id" });
      return;
    }
    const failedOnly =
      req.query.failedOnly === "1" || req.query.failedOnly === "true";
    try {
      const outcomes = await getRecomputeRunAccountOutcomes(orgId, runId, {
        failedOnly,
      });
      if (outcomes === null) {
        res.status(404).json({ error: "Recompute run not found" });
        return;
      }
      res.json({ outcomes });
    } catch (err) {
      logger.error(
        { err, orgId, runId },
        "[CRM HealthScore] recompute run account outcomes fetch failed",
      );
      res
        .status(500)
        .json({ error: "Failed to load recompute run account outcomes" });
    }
  },
);

/**
 * GET /api/crm/health/alert-settings  (Task #640)
 *
 * Returns the caller-org's overrides for the nightly health-score
 * alert thresholds (staleness window, failure-ratio ceiling) alongside
 * the resolved effective values and the built-in defaults so the
 * settings card on /crm/reports can render a "currently 26 h (default)"
 * helper next to each input.
 *
 * Same admin gate as the bulk recompute endpoints — non-admins never
 * see the settings card so we don't surface env-derived thresholds to
 * them either.
 */
router.get(
  "/crm/health/alert-settings",
  requireOrgAdminForBulkRecompute,
  async (req: Request, res: Response) => {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    try {
      const override = await getOrgAlertSettings(orgId);
      res.json({
        override,
        effective: {
          staleHours: resolveStaleHoursForOrg(override.staleHours),
          failureRatioPct: Math.round(
            resolveFailureRatioForOrg(override.failureRatioPct) * 100,
          ),
        },
        defaults: {
          staleHours: DEFAULT_STALE_HOURS,
          failureRatioPct: Math.round(DEFAULT_FAILURE_RATIO * 100),
        },
      });
    } catch (err) {
      logger.error(
        { err, orgId },
        "[CRM HealthAlerts] failed to load alert settings",
      );
      res.status(500).json({ error: "Failed to load alert settings" });
    }
  },
);

/**
 * PUT /api/crm/health/alert-settings  (Task #640)
 *
 * Upserts the caller-org's overrides. Either field may be `null` to
 * clear the override and fall back to env/default. Tenant-scoped via
 * `requireUserOrgId` — no body-level org override is honoured.
 *
 * Validation rules:
 *   - staleHours:       integer 1..168 (1h .. 7 days) or null
 *   - failureRatioPct:  integer 1..100               or null
 * Anything else returns a 400 so a fat-fingered value can't silently
 * disable the alert.
 */
router.put(
  "/crm/health/alert-settings",
  requireOrgAdminForBulkRecompute,
  async (req: Request, res: Response) => {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;

    const body = (req.body ?? {}) as {
      staleHours?: unknown;
      failureRatioPct?: unknown;
    };

    const staleHours = parseOptionalInt(body.staleHours, 1, 168);
    if (staleHours === "invalid") {
      res.status(400).json({
        error: "staleHours must be an integer between 1 and 168, or null",
        fields: { staleHours: "Must be 1..168 hours, or null to clear" },
      });
      return;
    }
    const failureRatioPct = parseOptionalInt(body.failureRatioPct, 1, 100);
    if (failureRatioPct === "invalid") {
      res.status(400).json({
        error: "failureRatioPct must be an integer between 1 and 100, or null",
        fields: { failureRatioPct: "Must be 1..100, or null to clear" },
      });
      return;
    }

    try {
      const saved = await setOrgAlertSettings(orgId, {
        staleHours,
        failureRatioPct,
        updatedBy: req.user?.userId ?? null,
      });
      res.json({
        override: saved,
        effective: {
          staleHours: resolveStaleHoursForOrg(saved.staleHours),
          failureRatioPct: Math.round(
            resolveFailureRatioForOrg(saved.failureRatioPct) * 100,
          ),
        },
        defaults: {
          staleHours: DEFAULT_STALE_HOURS,
          failureRatioPct: Math.round(DEFAULT_FAILURE_RATIO * 100),
        },
      });
    } catch (err) {
      logger.error(
        { err, orgId },
        "[CRM HealthAlerts] failed to save alert settings",
      );
      res.status(500).json({ error: "Failed to save alert settings" });
    }
  },
);

/**
 * Parse a `number | null | undefined` body field into a clamped int or
 * `null`. Returns "invalid" for anything else so the caller can surface
 * a 400.
 */
function parseOptionalInt(
  raw: unknown,
  min: number,
  max: number,
): number | null | "invalid" {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return "invalid";
  if (!Number.isInteger(raw)) return "invalid";
  if (raw < min || raw > max) return "invalid";
  return raw;
}

/**
 * GET /api/crm/customer-health
 *
 * Customer-success dashboard feed: every account that has at least one
 * row in `crm_account_health_scores`, with the latest snapshot stitched
 * onto the account header. Powers the "Customer Health" page added in
 * Task #557.
 *
 * Query params (all optional):
 *   - search: ILIKE on accountName / accountCode
 *   - risk:   exact match on the latest snapshot's churnRisk
 *   - grade:  exact match on the latest snapshot's scoreGrade
 *   - limit / offset (paginated)
 *   - historyLimit: number of trailing snapshots to surface (default 12,
 *     max 60). Used by the inline sparkline in the table.
 *   - sort:   "biggestDrop" — order accounts by the size of the largest
 *     week-over-week sub-score drop between the latest two snapshots.
 *   - order:  "asc" | "desc" — direction for `sort=biggestDrop` (default
 *     "desc"). Ignored otherwise.
 *   - minDrop: integer ≥ 1 — restrict to accounts whose *biggest weekly
 *     movement* is a drop of at least N points (i.e. the largest drop
 *     dominates the largest rise across the five sub-scores).
 *
 * Branch scoping mirrors the rest of CRM: HQ roles see every account in
 * the org; branch users see rows where the account belongs to their
 * branch, is org-visible, or is assigned to them. (See
 * `branchVisibilityClause` for the canonical predicate.)
 *
 * Response shape:
 *   {
 *     rows: Array<{
 *       accountId, accountName, accountNumber, industry,
 *       branchId, ownerId, ownerName,
 *       compositeScore, scoreGrade, churnRisk, trend,
 *       upsellOpportunity, computedAt,
 *       // Sub-scores from the latest snapshot — feed the inline
 *       // "what drove this change?" expander on the dashboard. Each
 *       // is 0-100 (or null when the AI service couldn't score that
 *       // dimension for the account).
 *       usageScore, paymentScore, supportScore, engagementScore, npsScore,
 *       aiSummary,
 *       // Second-most-recent snapshot for delta highlighting. Null
 *       // when the account only has a single snapshot.
 *       previousSnapshot: null | {
 *         computedAt, compositeScore,
 *         usageScore, paymentScore, supportScore, engagementScore, npsScore,
 *       },
 *       history: Array<{ score: number; computedAt: string }>,
 *       // Trailing N (default 4) snapshots per sub-score dimension
 *       // for the inline mini-trend sparklines on the expanded row
 *       // (Task #620). Each list is oldest → newest. Empty list when
 *       // the dimension was never scored for this account.
 *       subScoreHistory: {
 *         usage:      Array<{ value: number; computedAt: string }>,
 *         payment:    Array<{ value: number; computedAt: string }>,
 *         support:    Array<{ value: number; computedAt: string }>,
 *         engagement: Array<{ value: number; computedAt: string }>,
 *         nps:        Array<{ value: number; computedAt: string }>,
 *       },
 *     }>,
 *     total, limit, offset,
 *   }
 */
// Trailing snapshots per sub-score on the inline expand-row sparklines
// (Task #620). The default is 4 because the product calls for a
// "4-week mini-trend" and most orgs run the recompute weekly — pulling
// more just to clip them on the client wastes payload size for every
// row on the page. CSMs can opt into a longer window (8 / 12) via the
// `subScoreHistoryLimit` query param (Task #672); we cap server-side
// so a hand-crafted URL can't force an unbounded scan.
const SUBSCORE_HISTORY_LIMIT_DEFAULT = 4;
const SUBSCORE_HISTORY_LIMIT_MAX = 26;

router.get("/crm/customer-health", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const search = String(req.query.search ?? "").trim();
  const risk = String(req.query.risk ?? "").trim();
  const grade = String(req.query.grade ?? "").trim();
  // Task #578 — provenance filters. `triggerSource` lets CSMs slice
  // "show me only accounts whose latest score came from the nightly
  // scheduler" vs "…from a manual click", and `triggeredBy` lets them
  // see which accounts a specific rep refreshed today. Both are exact
  // matches on the latest snapshot row already in scope; we don't
  // emit a filter when the param is blank/invalid so the default list
  // stays unchanged.
  const triggerSourceFilter = (() => {
    const v = String(req.query.triggerSource ?? "").trim();
    return v === "manual" || v === "scheduled" ? v : null;
  })();
  const rawTriggeredBy = Number(req.query.triggeredBy);
  const triggeredByFilter =
    Number.isFinite(rawTriggeredBy) && rawTriggeredBy > 0
      ? Math.floor(rawTriggeredBy)
      : null;
  const rawHistory = Number(req.query.historyLimit);
  const historyLimit = Number.isFinite(rawHistory) && rawHistory > 0
    ? Math.min(Math.floor(rawHistory), 60)
    : 12;
  // Task #672 — CSMs can switch the per-dimension mini-trend window
  // (4 / 8 / 12 weeks) from the expanded row. Default stays at 4 to
  // preserve the existing payload size for callers that don't ask.
  const rawSubHistory = Number(req.query.subScoreHistoryLimit);
  const subScoreHistoryLimit =
    Number.isFinite(rawSubHistory) && rawSubHistory > 0
      ? Math.min(Math.floor(rawSubHistory), SUBSCORE_HISTORY_LIMIT_MAX)
      : SUBSCORE_HISTORY_LIMIT_DEFAULT;

  const sortMode = String(req.query.sort ?? "").trim();
  const orderParam = String(req.query.order ?? "").trim().toLowerCase();
  const sortByBiggestDrop = sortMode === "biggestDrop";
  const dropOrder: "asc" | "desc" = orderParam === "asc" ? "asc" : "desc";
  const rawMinDrop = Number(req.query.minDrop);
  const minDrop = Number.isFinite(rawMinDrop) && rawMinDrop > 0
    ? Math.min(Math.floor(rawMinDrop), 100)
    : 0;
  const wantsBiggestDrop = sortByBiggestDrop || minDrop > 0;
  // Optional `accountId` filter: used by the weekly health-drop
  // digest deep links (`/crm/customer-health?accountId=N`) so that
  // the target row is guaranteed to be in the response regardless of
  // the user's current pagination / filter state. Coerced to an int
  // and silently ignored if invalid so a malformed deep link still
  // renders the regular list rather than an error.
  const rawAccountId = Number(req.query.accountId);
  const filterAccountId =
    Number.isFinite(rawAccountId) && rawAccountId > 0
      ? Math.floor(rawAccountId)
      : null;

  const actor: CrmActor = {
    userId: req.user!.userId,
    orgId,
    branchId: req.user?.branchId ?? null,
    role: req.user?.role ?? null,
  };
  const visibility = branchVisibilityClause(actor, {
    branchId: crmAccountsTable.branchId,
    visibility: crmAccountsTable.visibility,
    assignedTo: crmAccountsTable.assignedTo,
  });

  // Latest snapshot per account: select rows whose computedAt equals the
  // MAX(computedAt) for that account_id within the same org. Done as a
  // correlated subquery to keep the query plan friendly even on large
  // history tables.
  // Correlated subquery: for each row in the outer crm_account_health_scores
  // join, return the max(computed_at) for the SAME (account_id, org_id).
  // The inner FROM aliases the table as `h2`, which shadows the original
  // name inside this scope; we must therefore qualify the inner aggregate
  // and inner equality columns with `h2` and reference the outer columns
  // through the original `crm_account_health_scores` qualifier (those
  // resolve to the outer query as a correlated reference).
  const latestSubq = sql`(
    select max(h2.computed_at)
    from ${crmAccountHealthScoresTable} h2
    where h2.account_id = ${crmAccountHealthScoresTable.accountId}
      and h2.org_id = ${crmAccountHealthScoresTable.orgId}
  )`;

  // Self-join onto each account's second-most-recent snapshot. Only
  // joined when the request needs drop-based sort or filter.
  const prevSnap = aliasedTable(crmAccountHealthScoresTable, "prev_snap");
  const prevJoinCond = and(
    eq(prevSnap.accountId, crmAccountHealthScoresTable.accountId),
    eq(prevSnap.orgId, crmAccountHealthScoresTable.orgId),
    sql`${prevSnap.computedAt} = (
      select max(p2.computed_at) from ${crmAccountHealthScoresTable} p2
      where p2.account_id = ${crmAccountHealthScoresTable.accountId}
        and p2.org_id = ${crmAccountHealthScoresTable.orgId}
        and p2.computed_at < ${crmAccountHealthScoresTable.computedAt}
    )`,
  );
  // Largest sub-score drop (positive pts) and largest sub-score rise
  // (positive pts) between the previous and latest snapshots. Both
  // collapse to 0 when no comparable previous snapshot exists.
  const biggestDropPts = sql<number>`GREATEST(
    0,
    COALESCE(${prevSnap.usageScore} - ${crmAccountHealthScoresTable.usageScore}, 0),
    COALESCE(${prevSnap.paymentScore} - ${crmAccountHealthScoresTable.paymentScore}, 0),
    COALESCE(${prevSnap.supportScore} - ${crmAccountHealthScoresTable.supportScore}, 0),
    COALESCE(${prevSnap.engagementScore} - ${crmAccountHealthScoresTable.engagementScore}, 0),
    COALESCE(${prevSnap.npsScore} - ${crmAccountHealthScoresTable.npsScore}, 0)
  )`;
  const biggestRisePts = sql<number>`GREATEST(
    0,
    COALESCE(${crmAccountHealthScoresTable.usageScore} - ${prevSnap.usageScore}, 0),
    COALESCE(${crmAccountHealthScoresTable.paymentScore} - ${prevSnap.paymentScore}, 0),
    COALESCE(${crmAccountHealthScoresTable.supportScore} - ${prevSnap.supportScore}, 0),
    COALESCE(${crmAccountHealthScoresTable.engagementScore} - ${prevSnap.engagementScore}, 0),
    COALESCE(${crmAccountHealthScoresTable.npsScore} - ${prevSnap.npsScore}, 0)
  )`;

  const filters: SQL[] = [
    eq(crmAccountsTable.orgId, orgId),
    isNull(crmAccountsTable.deletedAt),
    eq(crmAccountHealthScoresTable.orgId, orgId),
    sql`${crmAccountHealthScoresTable.computedAt} = ${latestSubq}`,
  ];
  if (visibility) filters.push(visibility);
  if (risk) filters.push(eq(crmAccountHealthScoresTable.churnRisk, risk));
  if (grade) filters.push(eq(crmAccountHealthScoresTable.scoreGrade, grade));
  if (triggerSourceFilter) {
    filters.push(eq(crmAccountHealthScoresTable.triggerSource, triggerSourceFilter));
  }
  if (triggeredByFilter !== null) {
    filters.push(eq(crmAccountHealthScoresTable.triggeredBy, triggeredByFilter));
  }
  if (search) {
    const cl = searchClause(search, [
      sql`${crmAccountsTable.accountName}`,
      sql`${crmAccountsTable.accountCode}`,
    ]);
    if (cl) filters.push(cl);
  }
  if (minDrop > 0) {
    // "Biggest movement is a drop of N+ pts" = the largest drop is at
    // least N AND it is greater than or equal to the largest rise.
    filters.push(gte(biggestDropPts, minDrop));
    filters.push(gte(biggestDropPts, biggestRisePts));
  }
  if (filterAccountId !== null) {
    filters.push(eq(crmAccountsTable.id, filterAccountId));
  }
  const where = and(...filters);

  // Default order: highest churnRisk first, then lowest composite, then
  // most recent. When sortByBiggestDrop is on, prepend biggestDropPts.
  const riskOrder = sql`case ${crmAccountHealthScoresTable.churnRisk}
    when 'critical' then 0
    when 'high' then 1
    when 'medium' then 2
    when 'low' then 3
    else 4 end`;

  // Aliased join to resolve the "refreshed by" rep's display name without
  // colliding with the owner-name join. Org-scoped so a cross-tenant ID
  // collision can't leak a name into this report.
  const triggeredByUser = aliasedTable(authUsersTable, "triggered_by_user");

  const rowsQueryBase = db
    .select({
      accountId: crmAccountsTable.id,
      accountName: crmAccountsTable.accountName,
      accountNumber: crmAccountsTable.accountCode,
      industry: crmAccountsTable.industry,
      branchId: crmAccountsTable.branchId,
      ownerId: crmAccountsTable.assignedTo,
      ownerName: authUsersTable.fullName,
      snapshotId: crmAccountHealthScoresTable.id,
      compositeScore: crmAccountHealthScoresTable.compositeScore,
      scoreGrade: crmAccountHealthScoresTable.scoreGrade,
      churnRisk: crmAccountHealthScoresTable.churnRisk,
      trend: crmAccountHealthScoresTable.trend,
      upsellOpportunity: crmAccountHealthScoresTable.upsellOpportunity,
      computedAt: crmAccountHealthScoresTable.computedAt,
      // Sub-scores + AI summary feed the inline "why is this changing?"
      // expander on the dashboard so CSMs don't have to open Account 360.
      usageScore: crmAccountHealthScoresTable.usageScore,
      paymentScore: crmAccountHealthScoresTable.paymentScore,
      supportScore: crmAccountHealthScoresTable.supportScore,
      engagementScore: crmAccountHealthScoresTable.engagementScore,
      npsScore: crmAccountHealthScoresTable.npsScore,
      aiSummary: crmAccountHealthScoresTable.aiSummary,
      // Task #578 — provenance of the latest snapshot so customer-success
      // reports can show "refreshed by Priya · manual" alongside each row
      // and filter on `triggerSource` / `triggeredBy`.
      triggerSource: crmAccountHealthScoresTable.triggerSource,
      triggeredBy: crmAccountHealthScoresTable.triggeredBy,
      triggeredByName: triggeredByUser.fullName,
    })
    .from(crmAccountsTable)
    .innerJoin(
      crmAccountHealthScoresTable,
      eq(crmAccountHealthScoresTable.accountId, crmAccountsTable.id),
    )
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmAccountsTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .leftJoin(triggeredByUser, and(
      eq(triggeredByUser.id, crmAccountHealthScoresTable.triggeredBy),
      eq(triggeredByUser.orgId, orgId),
    ))
    .$dynamic();

  const rowsQuery = wantsBiggestDrop
    ? rowsQueryBase.leftJoin(prevSnap, prevJoinCond)
    : rowsQueryBase;

  const orderClauses: SQL[] = sortByBiggestDrop
    ? [
        dropOrder === "asc" ? asc(biggestDropPts) : desc(biggestDropPts),
        asc(riskOrder),
        asc(crmAccountHealthScoresTable.compositeScore),
        desc(crmAccountHealthScoresTable.computedAt),
      ]
    : [
        asc(riskOrder),
        asc(crmAccountHealthScoresTable.compositeScore),
        desc(crmAccountHealthScoresTable.computedAt),
      ];

  const rows = await rowsQuery
    .where(where)
    .orderBy(...orderClauses)
    .limit(limit)
    .offset(offset);

  const countQueryBase = db
    .select({ value: count() })
    .from(crmAccountsTable)
    .innerJoin(
      crmAccountHealthScoresTable,
      eq(crmAccountHealthScoresTable.accountId, crmAccountsTable.id),
    )
    .$dynamic();
  const countQuery = wantsBiggestDrop
    ? countQueryBase.leftJoin(prevSnap, prevJoinCond)
    : countQueryBase;
  const [{ value: total }] = await countQuery.where(where);

  // History sparklines + previous-snapshot delta — one extra round-trip
  // to fetch the trailing snapshots for each account on the page. Also
  // pulls sub-scores so the dashboard can highlight which dimension
  // moved the most since the prior snapshot without a second query, AND
  // so the inline expand-row can render a tiny per-dimension trend
  // sparkline next to each sub-score (Task #620).
  // Loaded only when the page actually returned rows (so the empty
  // state stays cheap).
  let history: Map<number, Array<{ score: number; computedAt: string }>> = new Map();
  let previousByAccount: ReturnType<typeof buildPreviousSnapshotMap> = new Map();
  let subScoreHistoryByAccount: ReturnType<typeof buildSubScoreHistoryMap> = new Map();
  if (rows.length > 0) {
    const accountIds = rows.map(r => r.accountId);
    const allSnapshots = await db
      .select({
        accountId: crmAccountHealthScoresTable.accountId,
        score: crmAccountHealthScoresTable.compositeScore,
        computedAt: crmAccountHealthScoresTable.computedAt,
        usageScore: crmAccountHealthScoresTable.usageScore,
        paymentScore: crmAccountHealthScoresTable.paymentScore,
        supportScore: crmAccountHealthScoresTable.supportScore,
        engagementScore: crmAccountHealthScoresTable.engagementScore,
        npsScore: crmAccountHealthScoresTable.npsScore,
      })
      .from(crmAccountHealthScoresTable)
      .where(and(
        eq(crmAccountHealthScoresTable.orgId, orgId),
        inArray(crmAccountHealthScoresTable.accountId, accountIds),
      ))
      .orderBy(desc(crmAccountHealthScoresTable.computedAt));

    // Group snapshots into per-account sparklines in newest→oldest order,
    // then reverse for left-to-right plotting. We cap to historyLimit and
    // skip null composite scores so the chart never has to render gaps.
    const sparklineByAccount = new Map<number, Array<{ score: number; computedAt: string }>>();
    for (const snap of allSnapshots) {
      if (snap.score === null || snap.score === undefined) continue;
      const list = sparklineByAccount.get(snap.accountId) ?? [];
      if (list.length >= historyLimit) continue;
      const computedAt = snap.computedAt instanceof Date
        ? snap.computedAt.toISOString()
        : (snap.computedAt as string | null) ?? "";
      list.push({ score: snap.score, computedAt });
      sparklineByAccount.set(snap.accountId, list);
    }
    for (const [accId, list] of sparklineByAccount) {
      sparklineByAccount.set(accId, list.slice().reverse());
    }
    history = sparklineByAccount;

    // Second-most-recent snapshot per account = the delta callout's
    // baseline. Extracted to a pure helper so the contract is unit-tested
    // independently of the route plumbing.
    previousByAccount = buildPreviousSnapshotMap(allSnapshots);

    // Trailing 4 points per dimension for the inline mini-trend
    // sparklines on each sub-score card (Task #620). Reuses the same
    // bulk-fetched snapshot list — no extra round-trip.
    subScoreHistoryByAccount = buildSubScoreHistoryMap(allSnapshots, subScoreHistoryLimit);
  }

  res.json({
    rows: rows.map(r => ({
      ...r,
      computedAt: r.computedAt instanceof Date
        ? r.computedAt.toISOString()
        : (r.computedAt as string | null),
      previousSnapshot: previousByAccount.get(r.accountId) ?? null,
      history: history.get(r.accountId) ?? [],
      // Per-dimension trailing series (oldest → newest). Each list may
      // be empty when the account has never been scored on that
      // dimension; the dashboard renders a "Not enough history"
      // placeholder in that case.
      subScoreHistory: subScoreHistoryByAccount.get(r.accountId) ?? {
        usage: [],
        payment: [],
        support: [],
        engagement: [],
        nps: [],
      },
    })),
    total: Number(total ?? 0),
    limit,
    offset,
  });
});

/**
 * GET /api/crm/customer-health.csv
 *
 * Sibling export endpoint for the Customer Health dashboard. Streams the
 * *currently filtered/sorted* result set (every matching row, not just
 * the visible page) as a CSV so CSMs can paste it into a spreadsheet or
 * share it on Slack instead of copy-pasting rows out of the table by
 * hand (Task #679).
 *
 * Honours the same query params as the JSON list route — `search`,
 * `risk`, `grade`, `sort=biggestDrop`, `order=asc|desc`, `minDrop` — so
 * the dashboard can re-pass its existing URL state verbatim. The
 * `limit` / `offset` / `historyLimit` params are ignored; this route is
 * a snapshot of the whole filter result, not a page of it. To keep a
 * runaway query from crashing the server we cap the export at
 * MAX_CSV_ROWS rows; in practice no org gets close to that ceiling.
 *
 * Branch scoping (`branchVisibilityClause`) and the WHERE clauses are
 * identical to the JSON route — sharing them via the same SQL keeps
 * "what the table shows" and "what the CSV holds" perfectly consistent.
 *
 * Columns (per task spec):
 *   account, account_number, owner, current_score, grade, churn_risk,
 *   biggest_mover_subscore, biggest_mover_delta, last_computed_at
 */
// Safety-net ceiling on a single export. The route streams rows straight
// to the response so peak memory no longer scales with row count, but we
// still cap the total so a pathological filter (or a future "all
// branches" toggle) can't hold a DB cursor open indefinitely. In
// practice no real org gets anywhere near this.
const CUSTOMER_HEALTH_CSV_MAX_ROWS = 50000;
// Rows pulled per DB round-trip while streaming. Small enough that only
// one batch is ever resident in memory at a time, large enough that the
// per-batch query overhead stays negligible.
const CUSTOMER_HEALTH_CSV_BATCH_SIZE = 500;

// Per-user single-flight guard. A CSV export is the heaviest read this
// service does; letting one user fire several in parallel (e.g. a CSM
// double-clicking Download in frustration) can pin the API server. We
// allow at most one in-flight export per user and 429 the rest. Keyed by
// auth user id — distinct users can still export concurrently. This is
// per-process; with multiple replicas a user could in theory get one
// export per replica, which is an acceptable bound for this guard.
const customerHealthCsvInFlight = new Set<number>();

router.get("/crm/customer-health.csv", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const userId = req.user!.userId;

  if (customerHealthCsvInFlight.has(userId)) {
    res.status(429).json({
      error:
        "An export is already running. Please wait for it to finish before starting another.",
      code: "export_in_progress",
    });
    return;
  }
  customerHealthCsvInFlight.add(userId);

  try {
    await streamCustomerHealthCsv(req, res, orgId);
  } catch (err) {
    logger.error(
      { err, orgId, userId },
      "[CRM CustomerHealth] CSV export failed",
    );
    // If we've already started streaming we can't change the status code
    // or send a JSON error body — the client has a partial file. Tear the
    // socket down so the download is registered as failed (truncated)
    // rather than silently completing with missing rows.
    if (res.headersSent) {
      res.destroy(err instanceof Error ? err : new Error(String(err)));
    } else {
      res.status(500).json({ error: "Failed to export customer health CSV" });
    }
  } finally {
    customerHealthCsvInFlight.delete(userId);
  }
});

/**
 * Streams the customer-health CSV row-by-row. Rows are fetched from the DB
 * in fixed-size batches and written straight to the response, so peak
 * memory stays flat regardless of how many accounts match the filter.
 *
 * The "biggest mover" column needs each account's *previous* snapshot
 * (second-most-recent). Rather than a second pass that loads every
 * historical snapshot for every matched account into memory (the old
 * fan-out), we join the previous snapshot inline via `prevSnap` and select
 * its sub-scores alongside the latest ones — one row carries everything
 * the mover calc needs.
 */
async function streamCustomerHealthCsv(
  req: Request,
  res: Response,
  orgId: number,
): Promise<void> {
  const search = String(req.query.search ?? "").trim();
  const risk = String(req.query.risk ?? "").trim();
  const grade = String(req.query.grade ?? "").trim();

  // `asOf=YYYY-MM-DD` pins the export to a historical snapshot: each
  // account's *latest snapshot on or before that date* is used instead
  // of the absolute latest. This makes a weekly export reproducible —
  // re-pulling with the same `asOf` returns the same numbers even after
  // the nightly recompute job has written newer snapshots. Defaults to
  // "now" (no upper bound) when omitted, so the unpinned export still
  // tracks the latest snapshot. The date is interpreted inclusively in
  // UTC: every snapshot strictly before the *next* UTC day counts, which
  // matches how the filename stamp (`toISOString().slice(0, 10)`) is
  // derived on both ends.
  const asOfRaw = String(req.query.asOf ?? "").trim();
  let asOfUpperBound: Date | null = null;
  let asOfStamp: string | null = null;
  if (asOfRaw) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfRaw)) {
      res
        .status(400)
        .json({ error: "asOf must be a date in YYYY-MM-DD format" });
      return;
    }
    const parsed = new Date(`${asOfRaw}T00:00:00.000Z`);
    // Reject impossible dates (e.g. 2026-02-31) that pass the regex but
    // roll over when parsed.
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== asOfRaw
    ) {
      res
        .status(400)
        .json({ error: "asOf must be a valid date in YYYY-MM-DD format" });
      return;
    }
    asOfStamp = asOfRaw;
    asOfUpperBound = new Date(parsed);
    asOfUpperBound.setUTCDate(asOfUpperBound.getUTCDate() + 1);
  }

  const sortMode = String(req.query.sort ?? "").trim();
  const orderParam = String(req.query.order ?? "").trim().toLowerCase();
  const sortByBiggestDrop = sortMode === "biggestDrop";
  const dropOrder: "asc" | "desc" = orderParam === "asc" ? "asc" : "desc";
  const rawMinDrop = Number(req.query.minDrop);
  const minDrop = Number.isFinite(rawMinDrop) && rawMinDrop > 0
    ? Math.min(Math.floor(rawMinDrop), 100)
    : 0;

  const actor: CrmActor = {
    userId: req.user!.userId,
    orgId,
    branchId: req.user?.branchId ?? null,
    role: req.user?.role ?? null,
  };
  const visibility = branchVisibilityClause(actor, {
    branchId: crmAccountsTable.branchId,
    visibility: crmAccountsTable.visibility,
    assignedTo: crmAccountsTable.assignedTo,
  });

  // Latest snapshot per account: same correlated subquery as the JSON
  // route. Pulling it out into a helper would obscure the cross-route
  // contract — keeping the SQL inline mirrors the JSON handler so a
  // change to "what counts as the latest snapshot" can be made in lock-
  // step in both places.
  // Optional `asOf` upper bound: when pinning the export to a past date
  // we only consider snapshots written on or before that date so the
  // "latest" snapshot per account is the one the CSM would have seen
  // back then, not whatever the nightly recompute has written since.
  const asOfBoundSql = asOfUpperBound
    ? sql` and h2.computed_at < ${asOfUpperBound}`
    : sql``;
  const latestSubq = sql`(
    select max(h2.computed_at)
    from ${crmAccountHealthScoresTable} h2
    where h2.account_id = ${crmAccountHealthScoresTable.accountId}
      and h2.org_id = ${crmAccountHealthScoresTable.orgId}${asOfBoundSql}
  )`;

  const prevSnap = aliasedTable(crmAccountHealthScoresTable, "prev_snap");
  const prevJoinCond = and(
    eq(prevSnap.accountId, crmAccountHealthScoresTable.accountId),
    eq(prevSnap.orgId, crmAccountHealthScoresTable.orgId),
    sql`${prevSnap.computedAt} = (
      select max(p2.computed_at) from ${crmAccountHealthScoresTable} p2
      where p2.account_id = ${crmAccountHealthScoresTable.accountId}
        and p2.org_id = ${crmAccountHealthScoresTable.orgId}
        and p2.computed_at < ${crmAccountHealthScoresTable.computedAt}
    )`,
  );
  const biggestDropPts = sql<number>`GREATEST(
    0,
    COALESCE(${prevSnap.usageScore} - ${crmAccountHealthScoresTable.usageScore}, 0),
    COALESCE(${prevSnap.paymentScore} - ${crmAccountHealthScoresTable.paymentScore}, 0),
    COALESCE(${prevSnap.supportScore} - ${crmAccountHealthScoresTable.supportScore}, 0),
    COALESCE(${prevSnap.engagementScore} - ${crmAccountHealthScoresTable.engagementScore}, 0),
    COALESCE(${prevSnap.npsScore} - ${crmAccountHealthScoresTable.npsScore}, 0)
  )`;
  const biggestRisePts = sql<number>`GREATEST(
    0,
    COALESCE(${crmAccountHealthScoresTable.usageScore} - ${prevSnap.usageScore}, 0),
    COALESCE(${crmAccountHealthScoresTable.paymentScore} - ${prevSnap.paymentScore}, 0),
    COALESCE(${crmAccountHealthScoresTable.supportScore} - ${prevSnap.supportScore}, 0),
    COALESCE(${crmAccountHealthScoresTable.engagementScore} - ${prevSnap.engagementScore}, 0),
    COALESCE(${crmAccountHealthScoresTable.npsScore} - ${prevSnap.npsScore}, 0)
  )`;

  const filters: SQL[] = [
    eq(crmAccountsTable.orgId, orgId),
    isNull(crmAccountsTable.deletedAt),
    eq(crmAccountHealthScoresTable.orgId, orgId),
    sql`${crmAccountHealthScoresTable.computedAt} = ${latestSubq}`,
  ];
  if (visibility) filters.push(visibility);
  if (risk) filters.push(eq(crmAccountHealthScoresTable.churnRisk, risk));
  if (grade) filters.push(eq(crmAccountHealthScoresTable.scoreGrade, grade));
  if (search) {
    const cl = searchClause(search, [
      sql`${crmAccountsTable.accountName}`,
      sql`${crmAccountsTable.accountCode}`,
    ]);
    if (cl) filters.push(cl);
  }
  if (minDrop > 0) {
    filters.push(gte(biggestDropPts, minDrop));
    filters.push(gte(biggestDropPts, biggestRisePts));
  }
  const where = and(...filters);

  const riskOrder = sql`case ${crmAccountHealthScoresTable.churnRisk}
    when 'critical' then 0
    when 'high' then 1
    when 'medium' then 2
    when 'low' then 3
    else 4 end`;

  // Stable, fully-deterministic ordering. The account id tiebreaker is
  // required for correct keyset-free OFFSET batching: without a unique
  // final sort key, rows that tie on the earlier keys could shuffle
  // between batches and be skipped or duplicated across page boundaries.
  const orderClauses: SQL[] = sortByBiggestDrop
    ? [
        dropOrder === "asc" ? asc(biggestDropPts) : desc(biggestDropPts),
        asc(riskOrder),
        asc(crmAccountHealthScoresTable.compositeScore),
        desc(crmAccountHealthScoresTable.computedAt),
        asc(crmAccountsTable.id),
      ]
    : [
        asc(riskOrder),
        asc(crmAccountHealthScoresTable.compositeScore),
        desc(crmAccountHealthScoresTable.computedAt),
        asc(crmAccountsTable.id),
      ];

  // The previous snapshot is now always joined (the mover column needs
  // it for every row), and its sub-scores are selected inline so we never
  // have to re-load history in a second pass.
  const buildBatch = (limit: number, offset: number) =>
    db
      .select({
        accountId: crmAccountsTable.id,
        accountName: crmAccountsTable.accountName,
        accountNumber: crmAccountsTable.accountCode,
        ownerId: crmAccountsTable.assignedTo,
        ownerName: authUsersTable.fullName,
        compositeScore: crmAccountHealthScoresTable.compositeScore,
        scoreGrade: crmAccountHealthScoresTable.scoreGrade,
        churnRisk: crmAccountHealthScoresTable.churnRisk,
        computedAt: crmAccountHealthScoresTable.computedAt,
        usageScore: crmAccountHealthScoresTable.usageScore,
        paymentScore: crmAccountHealthScoresTable.paymentScore,
        supportScore: crmAccountHealthScoresTable.supportScore,
        engagementScore: crmAccountHealthScoresTable.engagementScore,
        npsScore: crmAccountHealthScoresTable.npsScore,
        prevUsageScore: prevSnap.usageScore,
        prevPaymentScore: prevSnap.paymentScore,
        prevSupportScore: prevSnap.supportScore,
        prevEngagementScore: prevSnap.engagementScore,
        prevNpsScore: prevSnap.npsScore,
      })
      .from(crmAccountsTable)
      .innerJoin(
        crmAccountHealthScoresTable,
        eq(crmAccountHealthScoresTable.accountId, crmAccountsTable.id),
      )
      .leftJoin(authUsersTable, and(
        eq(authUsersTable.id, crmAccountsTable.assignedTo),
        or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
      ))
      .leftJoin(prevSnap, prevJoinCond)
      .where(where)
      .orderBy(...orderClauses)
      .limit(limit)
      .offset(offset);

  // RFC 4180 escaping + formula-injection neutralisation for *untrusted*
  // string fields (account names, owner names, account numbers — any
  // value an end user can edit). Mirrors the helper used by other CSV
  // exports so all our files parse identically in Excel / Sheets and
  // don't pop confirmation dialogs when an account name happens to
  // start with "=" or "+".
  const csvEscape = (val: unknown): string => {
    if (val === null || val === undefined) return "";
    let s = String(val);
    if (s.length > 0 && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };

  // RFC 4180 escaping for *server-controlled* values (numbers, ISO
  // dates, internal enum labels). Skips the formula-injection prefix
  // because:
  //   1. Signed deltas legitimately start with "-" and Excel would
  //      otherwise import them as text and refuse to sort them
  //      numerically.
  //   2. The values are not user-editable, so there's no XSS-via-Excel
  //      vector to defend against.
  const csvEscapeSafe = (val: unknown): string => {
    if (val === null || val === undefined) return "";
    const s = String(val);
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };

  const headers = [
    "Account",
    "Account Number",
    "Owner",
    "Current Score",
    "Grade",
    "Churn Risk",
    "Biggest Mover Sub-score",
    "Biggest Mover Delta",
    "Last Computed At",
  ];

  // Filename carries the as-of date when the export is pinned (so a
  // Monday pull and a Tuesday re-pull of the same snapshot land on the
  // same filename), otherwise it stamps the current date as before.
  const stamp = asOfStamp ?? new Date().toISOString().slice(0, 10);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="customer-health-${stamp}.csv"`,
  );

  // Helper that respects backpressure: when the OS socket buffer fills up,
  // res.write returns false and we wait for "drain" before queuing more.
  // This is what keeps a slow client from forcing us to buffer the whole
  // file in the Node send queue (which would defeat the streaming).
  const writeChunk = (chunk: string): Promise<void> =>
    new Promise((resolve, reject) => {
      const onError = (e: Error) => {
        res.off("error", onError);
        reject(e);
      };
      res.once("error", onError);
      const ok = res.write(chunk, (err) => {
        if (err) return; // surfaced via the "error" listener
      });
      if (ok) {
        res.off("error", onError);
        resolve();
      } else {
        res.once("drain", () => {
          res.off("error", onError);
          resolve();
        });
      }
    });

  const formatRow = (r: {
    accountName: string | null;
    accountNumber: string | null;
    ownerName: string | null;
    ownerId: number | null;
    compositeScore: number | null;
    scoreGrade: string | null;
    churnRisk: string | null;
    computedAt: Date | string | null;
    usageScore: number | null;
    paymentScore: number | null;
    supportScore: number | null;
    engagementScore: number | null;
    npsScore: number | null;
    prevUsageScore: number | null;
    prevPaymentScore: number | null;
    prevSupportScore: number | null;
    prevEngagementScore: number | null;
    prevNpsScore: number | null;
  }): string => {
    // Treat an all-null previous row (no second snapshot) as "no prev" so
    // the mover calc yields an empty cell rather than a bogus delta.
    const hasPrev =
      r.prevUsageScore !== null ||
      r.prevPaymentScore !== null ||
      r.prevSupportScore !== null ||
      r.prevEngagementScore !== null ||
      r.prevNpsScore !== null;
    const mover = biggestSubScoreMover(
      {
        usageScore: r.usageScore ?? null,
        paymentScore: r.paymentScore ?? null,
        supportScore: r.supportScore ?? null,
        engagementScore: r.engagementScore ?? null,
        npsScore: r.npsScore ?? null,
      },
      hasPrev
        ? {
            usageScore: r.prevUsageScore,
            paymentScore: r.prevPaymentScore,
            supportScore: r.prevSupportScore,
            engagementScore: r.prevEngagementScore,
            npsScore: r.prevNpsScore,
          }
        : null,
    );
    const computedIso =
      r.computedAt instanceof Date
        ? r.computedAt.toISOString()
        : (r.computedAt as string | null) ?? "";
    // Signed delta — keep the sign so a CSM can sort the spreadsheet
    // by this column and see drops vs rises at a glance. Empty when
    // there's no previous snapshot to compare against (first snapshot
    // or every dimension is null on one side).
    const signedDelta = mover
      ? mover.delta > 0
        ? `+${mover.delta}`
        : String(mover.delta)
      : "";
    return [
      // User-controlled strings → formula-injection guard.
      csvEscape(r.accountName),
      csvEscape(r.accountNumber ?? ""),
      csvEscape(r.ownerName ?? (r.ownerId ? `User #${r.ownerId}` : "")),
      // Server-controlled values → no formula prefix so spreadsheets
      // parse the score as a number and the signed delta keeps its
      // leading "-".
      csvEscapeSafe(r.compositeScore ?? ""),
      csvEscapeSafe(r.scoreGrade ?? ""),
      csvEscapeSafe(r.churnRisk ?? ""),
      csvEscapeSafe(mover ? mover.label : ""),
      csvEscapeSafe(signedDelta),
      csvEscapeSafe(computedIso),
    ].join(",");
  };

  // UTF-8 BOM so Excel on Windows auto-detects the encoding when an admin
  // double-clicks the file, plus the header row. CRLF line endings are the
  // RFC 4180 default and what every spreadsheet expects.
  await writeChunk("\uFEFF" + headers.join(",") + "\r\n");

  let written = 0;
  let offset = 0;
  for (;;) {
    const remaining = CUSTOMER_HEALTH_CSV_MAX_ROWS - written;
    if (remaining <= 0) break;
    const batchLimit = Math.min(CUSTOMER_HEALTH_CSV_BATCH_SIZE, remaining);
    const batch = await buildBatch(batchLimit, offset);
    if (batch.length === 0) break;

    let chunk = "";
    for (const r of batch) {
      chunk += formatRow(r) + "\r\n";
    }
    await writeChunk(chunk);

    written += batch.length;
    offset += batch.length;
    if (batch.length < batchLimit) break;
  }

  res.end();
}

// ---------------------------------------------------------------------------
// Customer Health saved views (Task #718)
//
// Per-user named filter views for the Customer Health page. The "Saved
// views" dropdown next to Refresh / Download CSV uses these to turn a
// 4-click weekly QBR export into a 1-click reapply. Each view stores
// the raw filter query-string (search + risk + grade + sort + minDrop)
// captured by `buildHealthCsvQuery` on the client, so applying a view
// is just "push this `?…` into the URL" and the existing Download CSV
// button aims at the same filtered set automatically.
// ---------------------------------------------------------------------------

function handleSavedViewError(err: unknown, res: Response): boolean {
  if (err instanceof SavedViewValidationError) {
    res.status(400).json({
      error: err.reason,
      fields: { [err.field]: err.reason },
    });
    return true;
  }
  if (err instanceof SavedViewLimitError) {
    res.status(400).json({
      error: err.message,
      code: "saved_view_limit",
    });
    return true;
  }
  if (err instanceof SavedViewNameConflictError) {
    res.status(409).json({
      error: err.message,
      code: "saved_view_name_conflict",
      fields: { name: err.message },
    });
    return true;
  }
  if (err instanceof SavedViewNotFoundError) {
    res.status(404).json({ error: err.message });
    return true;
  }
  return false;
}

router.get("/crm/customer-health/saved-views", async (req, res) => {
  const orgId = requireUserOrgId(req, res);
  if (orgId === null) return;
  const userId = req.user?.userId;
  if (!userId) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  try {
    const rows = await listCustomerHealthSavedViews(orgId, userId);
    res.json({ rows, limits: SAVED_VIEW_LIMITS });
  } catch (err) {
    logger.error({ err, orgId, userId }, "[CRM SavedViews] list failed");
    res.status(500).json({ error: "Failed to load saved views" });
  }
});

router.post("/crm/customer-health/saved-views", async (req, res) => {
  const orgId = requireUserOrgId(req, res);
  if (orgId === null) return;
  const userId = req.user?.userId;
  if (!userId) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const body = (req.body ?? {}) as { name?: unknown; filterQuery?: unknown };
  try {
    const view = await createCustomerHealthSavedView({
      orgId,
      userId,
      name: body.name,
      filterQuery: body.filterQuery,
    });
    res.status(201).json({ view });
  } catch (err) {
    if (handleSavedViewError(err, res)) return;
    logger.error({ err, orgId, userId }, "[CRM SavedViews] create failed");
    res.status(500).json({ error: "Failed to save view" });
  }
});

router.patch("/crm/customer-health/saved-views/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res);
  if (orgId === null) return;
  const userId = req.user?.userId;
  if (!userId) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ error: "Invalid view id" });
    return;
  }
  const body = (req.body ?? {}) as { name?: unknown; filterQuery?: unknown };
  try {
    const view = await updateCustomerHealthSavedView({
      orgId,
      userId,
      id: Math.floor(id),
      name: body.name,
      filterQuery: body.filterQuery,
    });
    res.json({ view });
  } catch (err) {
    if (handleSavedViewError(err, res)) return;
    logger.error(
      { err, orgId, userId, id },
      "[CRM SavedViews] update failed",
    );
    res.status(500).json({ error: "Failed to update saved view" });
  }
});

router.delete("/crm/customer-health/saved-views/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res);
  if (orgId === null) return;
  const userId = req.user?.userId;
  if (!userId) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ error: "Invalid view id" });
    return;
  }
  try {
    const removed = await deleteCustomerHealthSavedView({
      orgId,
      userId,
      id: Math.floor(id),
    });
    if (!removed) {
      res.status(404).json({ error: "Saved view not found." });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    logger.error(
      { err, orgId, userId, id },
      "[CRM SavedViews] delete failed",
    );
    res.status(500).json({ error: "Failed to delete saved view" });
  }
});

/**
 * GET /api/crm/tasks/my-followups
 *
 * Lists the current user's pending follow-ups. By default returns tasks
 * the daily scheduler has already flipped to `overdue`; pass
 * `include=upcoming` to also include `pending` / `in_progress` tasks
 * with a due date in the next `lookaheadDays` (default 7) so the widget
 * can also surface "due soon" rows.
 *
 * Each row is enriched with the related lead/account/deal name when
 * present so the widget can deep-link without an extra fetch. Branch
 * scoping is applied to the underlying task row (HQ roles see all,
 * branch users see their own assignments + their branch's tasks).
 */
router.get("/crm/tasks/my-followups", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const userId = req.user?.userId;
  if (!userId) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const { limit, offset } = parseLimitOffset(req);
  const include = String(req.query.include ?? "overdue").trim().toLowerCase();
  const includeUpcoming = include === "upcoming" || include === "all";
  const rawLookahead = Number(req.query.lookaheadDays);
  const lookaheadDays = Number.isFinite(rawLookahead) && rawLookahead > 0
    ? Math.min(Math.floor(rawLookahead), 60)
    : 7;

  const actor: CrmActor = {
    userId,
    orgId,
    branchId: req.user?.branchId ?? null,
    role: req.user?.role ?? null,
  };
  const visibility = branchVisibilityClause(actor, {
    branchId: crmTasksTable.branchId,
    assignedTo: crmTasksTable.assignedTo,
  });

  // We always restrict to the caller's own assignments. The branch
  // visibility clause above is a defence-in-depth — even an HQ user
  // viewing this widget should only see their own follow-ups.
  const baseFilters: SQL[] = [
    eq(crmTasksTable.orgId, orgId),
    eq(crmTasksTable.assignedTo, userId),
  ];
  if (visibility) baseFilters.push(visibility);

  // Status / due-date predicate. Always include explicit `overdue`
  // rows; optionally also include pending/in-progress rows whose due
  // date falls within the lookahead window.
  const statusClauses: SQL[] = [eq(crmTasksTable.status, "overdue")];
  if (includeUpcoming) {
    const lookahead = new Date(Date.now() + lookaheadDays * 24 * 60 * 60 * 1000);
    statusClauses.push(
      and(
        inArray(crmTasksTable.status, ["pending", "in_progress"]),
        sql`${crmTasksTable.dueDate} is not null`,
        sql`${crmTasksTable.dueDate} <= ${lookahead.toISOString()}`,
      ) as SQL,
    );
  }
  baseFilters.push(or(...statusClauses) as SQL);

  const where = and(...baseFilters);

  const rows = await db
    .select({
      id: crmTasksTable.id,
      taskTitle: crmTasksTable.taskTitle,
      taskDescription: crmTasksTable.taskDescription,
      taskType: crmTasksTable.taskType,
      priority: crmTasksTable.priority,
      status: crmTasksTable.status,
      dueDate: crmTasksTable.dueDate,
      reminderMinutes: crmTasksTable.reminderMinutes,
      branchId: crmTasksTable.branchId,
      leadId: crmTasksTable.leadId,
      accountId: crmTasksTable.accountId,
      dealId: crmTasksTable.dealId,
      contactId: crmTasksTable.contactId,
      accountName: crmAccountsTable.accountName,
      leadName: crmLeadsTable.leadName,
      dealName: crmDealsTable.dealName,
      createdAt: crmTasksTable.createdAt,
      updatedAt: crmTasksTable.updatedAt,
    })
    .from(crmTasksTable)
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmTasksTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .leftJoin(crmLeadsTable, and(
      eq(crmLeadsTable.id, crmTasksTable.leadId),
      eq(crmLeadsTable.orgId, orgId),
    ))
    .leftJoin(crmDealsTable, and(
      eq(crmDealsTable.id, crmTasksTable.dealId),
      eq(crmDealsTable.orgId, orgId),
    ))
    .where(where)
    .orderBy(
      // Overdue first (status='overdue' sorts ahead of pending/in_progress
      // by treating it as priority 0).
      sql`case when ${crmTasksTable.status} = 'overdue' then 0 else 1 end`,
      asc(crmTasksTable.dueDate),
    )
    .limit(limit)
    .offset(offset);

  const [{ value: total }] = await db
    .select({ value: count() })
    .from(crmTasksTable)
    .where(where);

  res.json({
    rows: rows.map(r => ({
      ...r,
      dueDate: r.dueDate instanceof Date
        ? r.dueDate.toISOString()
        : (r.dueDate as string | null),
      createdAt: r.createdAt instanceof Date
        ? r.createdAt.toISOString()
        : (r.createdAt as string | null),
      updatedAt: r.updatedAt instanceof Date
        ? r.updatedAt.toISOString()
        : (r.updatedAt as string | null),
    })),
    total: Number(total ?? 0),
    limit,
    offset,
  });
});

/**
 * GET /api/crm/tasks/followup-digest/log
 *
 * Admin readout of the daily CRM follow-up digest log. Returns a per-day
 * rollup (most recent first) of how many recipients each run targeted,
 * how many were actually emailed, how many failed, and how many were
 * skipped (and for what reason). Powers the "Follow-up Digest" panel on
 * the admin page so admins debugging "why didn't I get the email this
 * morning?" don't have to query the database directly.
 *
 * Query params:
 *   - `days` (1..90, default 14): inclusive lookback window.
 *
 * Response shape:
 *   {
 *     smtpConfigured: boolean,
 *     entries: [{ digestDate, totalRecipients, sentCount, failedCount,
 *                 skippedCount, statusBreakdown, overdueTotal,
 *                 upcomingTotal, lastSentAt }]
 *   }
 *
 * Authorization: org_admin / super_admin only. Tenant-scoped to the
 * caller's `orgId` — an admin from one tenant cannot see another
 * tenant's digest history. Mirrors the pattern of the admin alert
 * digest log endpoint.
 */
router.get("/crm/tasks/followup-digest/log", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const role = req.user?.role;
  if (role !== "org_admin" && role !== "super_admin") {
    res.status(403).json({
      error: "Only org admins can view the follow-up digest log",
    });
    return;
  }
  const rawDays = Number(req.query.days);
  const days = Number.isFinite(rawDays) && rawDays > 0
    ? Math.min(Math.floor(rawDays), 90)
    : 14;

  try {
    // Task #712: pair the aggregated per-day log with the current
    // per-user opt-out roster. Opted-out users are skipped before the
    // send loop and therefore never land in `crm_followup_digest_log`,
    // so without this surface admins can't tell "we tried and were told
    // no" apart from "we never tried at all". Two independent reads so
    // we don't block one on the other; both are tenant-scoped to orgId.
    const [entries, optedOutUsers] = await Promise.all([
      listFollowupDigestLog(orgId, days),
      listFollowupDigestOptOutsForOrg(orgId),
    ]);
    res.json({
      smtpConfigured: isEmailConfigured(),
      entries,
      optedOutUsers,
    });
  } catch (e: unknown) {
    const err = e as Error;
    res.status(500).json({ error: err.message });
  }
});

/**
 *
 * Re-runs the daily CRM follow-up digest scoped to the caller's org
 * (and optionally a single user) without waiting for tomorrow's
 * scheduler tick. Surfaced from the admin "Follow-up Digest" panel
 * as a per-row "Resend" affordance plus a top-level "Send digest now"
 * button (Task #642).
 *
 * Request body (all optional):
 *   - `userId` (number): restrict the re-run to a single assignee.
 *     Useful for the per-row resend action.
 *
 * Behaviour:
 *   - Calls `runFollowupDigest({ force: true, orgId, userId? })`.
 *     `force: true` bypasses the per-day idempotency short-circuit so
 *     a user already marked `sent` today can still receive a
 *     replacement (e.g. when the first attempt landed in the wrong
 *     inbox). The log row is UPSERTed in place so the readout still
 *     shows the latest outcome.
 *   - The scoping is enforced in `loadDigestPayloads`, which applies
 *     `org_id = $orgId` (and optionally `assigned_to = $userId`) to
 *     both the outer pull and the overdue-membership sub-select.
 *     Cross-tenant resends are therefore impossible regardless of
 *     what the caller puts in the body.
 *
 * Authorization: org_admin / super_admin only. Rate-limited per org
 * via `crmFollowupDigestResendLimiter` (10 attempts / 5 minutes) so
 * a click-storm can't spam every rep.
 *
 * Response shape mirrors `runFollowupDigest`'s `FollowupDigestRunSummary`
 * so the UI can show "Sent 3, skipped 1, failed 0" inline.
 */
router.post(
  "/crm/tasks/followup-digest/resend",
  crmFollowupDigestResendLimiter,
  async (req, res) => {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const role = req.user?.role;
    if (role !== "org_admin" && role !== "super_admin") {
      res.status(403).json({
        error: "Only org admins can resend the follow-up digest",
      });
      return;
    }

    const rawUserId = req.body?.userId;
    let userId: number | undefined;
    if (rawUserId != null && rawUserId !== "") {
      const n = Number(rawUserId);
      if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) {
        res.status(400).json({ error: "Invalid userId" });
        return;
      }
      userId = n;
    }

    if (!isEmailConfigured()) {
      res.status(409).json({
        error:
          "SMTP is not configured on the server, so no digest emails can be sent.",
      });
      return;
    }

    try {
      const summary = await runFollowupDigest({
        force: true,
        orgId,
        ...(userId != null ? { userId } : {}),
      });
      res.json(summary);
    } catch (e: unknown) {
      const err = e as Error;
      req.log?.error({ err }, "Failed to resend follow-up digest");
      res.status(500).json({ error: err.message });
    }
  },
);

/**
 * GET /api/crm/tasks/followup-digest/log/by-user
 *
 * Per-recipient drill-down for the daily follow-up digest log. Where
 * `…/log` aggregates to one row per UTC date, this endpoint returns the
 * underlying `crm_followup_digest_log` rows joined to `auth_users` so an
 * admin investigating "why didn't Asha get her digest today?" can see
 * Asha's name, email, and the recorded status (`sent`, `send_failed`,
 * `skipped_no_email`, etc.) directly in the UI.
 *
 * Query params:
 *   - `date` (optional, ISO `YYYY-MM-DD`): filter to a single UTC day.
 *     The common case when expanding one row of the daily rollup.
 *   - `days` (1..90, default 14): inclusive lookback window when no
 *     `date` is supplied.
 *
 * Response shape:
 *   {
 *     entries: [{ digestDate, userId, fullName, email, status,
 *                 overdueCount, upcomingCount, sentAt }]
 *   }
 *
 * Authorization: org_admin / super_admin only. Tenant-scoped to the
 * caller's `orgId` (matches `…/log`).
 */
router.get("/crm/tasks/followup-digest/log/by-user", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const role = req.user?.role;
  if (role !== "org_admin" && role !== "super_admin") {
    res.status(403).json({
      error: "Only org admins can view the follow-up digest log",
    });
    return;
  }

  const dateRaw = typeof req.query.date === "string" ? req.query.date : null;
  if (dateRaw && !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) {
    res.status(400).json({ error: "date must be ISO YYYY-MM-DD" });
    return;
  }
  const rawDays = Number(req.query.days);
  const days = Number.isFinite(rawDays) && rawDays > 0
    ? Math.min(Math.floor(rawDays), 90)
    : 14;

  try {
    const entries = await listFollowupDigestLogByUser(orgId, {
      digestDate: dateRaw ?? undefined,
      days,
    });
    res.json({ entries });
  } catch (e: unknown) {
    const err = e as Error;
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/crm/tasks/:id/complete
 *
 * Mark a follow-up task complete from the "My Follow-ups" widget.
 *
 * Authorization
 * -------------
 * This endpoint is intentionally **assignee-only**: the WHERE clause
 * matches on `assignedTo == currentUser`, so even an HQ admin or a
 * teammate inside the same branch cannot complete somebody else's
 * follow-up here. Branch / role-based completion is out of scope for
 * the dashboard widget — admins who need to forcibly close a task
 * should go through the normal task-management surfaces. (The previous
 * draft of this route delegated to `branchVisibilityClause`, which
 * silently allowed any branch peer to complete each other's tasks
 * because the predicate is a `branchId == actor.branchId OR
 * assignedTo == actor.userId` disjunction. That was a broken-access
 * regression — keep this endpoint strictly self-scoped.)
 *
 * The org-id filter is still applied as a defence-in-depth so a stolen
 * task id from a different tenant can't be acted on.
 */
router.post("/crm/tasks/:id/complete", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const userId = req.user?.userId;
  if (!userId) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const id = parseId(req.params.id); if (!id) return badId(res);

  const notes = str(req.body?.notes) ?? null;

  const [updated] = await db
    .update(crmTasksTable)
    .set({
      status: "completed",
      completedAt: nowIso(),
      completedNotes: notes,
      updatedAt: nowIso(),
    })
    .where(and(
      eq(crmTasksTable.id, id),
      eq(crmTasksTable.orgId, orgId),
      eq(crmTasksTable.assignedTo, userId),
    ))
    .returning({ id: crmTasksTable.id, status: crmTasksTable.status });

  if (!updated) return notFound(res, "Task");
  res.json({ ok: true, id: updated.id, status: updated.status });
});

// ===========================================================================
// LEADS
// ===========================================================================

router.get("/crm/leads", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const search = String(req.query.search ?? "").trim();
  const status = String(req.query.status ?? "").trim();
  const source = String(req.query.source ?? "").trim();

  const filters: SQL[] = [eq(crmLeadsTable.orgId, orgId), isNull(crmLeadsTable.deletedAt)];
  if (status) filters.push(eq(crmLeadsTable.leadStatus, status));
  if (source) filters.push(eq(crmLeadsTable.leadSource, source));
  if (search) {
    const cl = searchClause(search, [
      sql`${crmLeadsTable.leadName}`,
      sql`${crmLeadsTable.companyName}`,
      sql`${crmLeadsTable.email}`,
      sql`${crmLeadsTable.phone}`,
    ]);
    if (cl) filters.push(cl);
  }
  const where = and(...filters);

  const rows = await db
    .select({
      id: crmLeadsTable.id,
      leadNumber: crmLeadsTable.leadNumber,
      leadName: crmLeadsTable.leadName,
      companyName: crmLeadsTable.companyName,
      designation: crmLeadsTable.designation,
      phone: crmLeadsTable.phone,
      email: crmLeadsTable.email,
      city: crmLeadsTable.city,
      state: crmLeadsTable.state,
      leadSource: crmLeadsTable.leadSource,
      leadStatus: crmLeadsTable.leadStatus,
      leadRating: crmLeadsTable.leadRating,
      productInterest: crmLeadsTable.productInterest,
      estimatedValue: crmLeadsTable.estimatedValue,
      assignedTo: crmLeadsTable.assignedTo,
      assignedToName: authUsersTable.fullName,
      isQualified: crmLeadsTable.isQualified,
      convertedAt: crmLeadsTable.convertedAt,
      convertedAccountId: crmLeadsTable.convertedAccountId,
      convertedDealId: crmLeadsTable.convertedDealId,
      aiScore: crmLeadsTable.aiScore,
      aiScoreGrade: crmLeadsTable.aiScoreGrade,
      aiScoreReason: crmLeadsTable.aiScoreReason,
      aiNextAction: crmLeadsTable.aiNextAction,
      description: crmLeadsTable.description,
      campaignId: crmLeadsTable.campaignId,
      visibility: crmLeadsTable.visibility,
      createdAt: crmLeadsTable.createdAt,
      updatedAt: crmLeadsTable.updatedAt,
    })
    .from(crmLeadsTable)
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmLeadsTable.assignedTo),
      // Belt-and-braces — the assignedTo FK was validated on write, but the
      // join is also constrained so a stale cross-org id cannot leak names.
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(where)
    .orderBy(desc(crmLeadsTable.createdAt))
    .limit(limit)
    .offset(offset);

  const [{ value: total }] = await db
    .select({ value: count() })
    .from(crmLeadsTable)
    .where(where);

  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/leads/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [row] = await db
    .select({
      id: crmLeadsTable.id,
      leadNumber: crmLeadsTable.leadNumber,
      leadName: crmLeadsTable.leadName,
      companyName: crmLeadsTable.companyName,
      designation: crmLeadsTable.designation,
      phone: crmLeadsTable.phone,
      email: crmLeadsTable.email,
      city: crmLeadsTable.city,
      state: crmLeadsTable.state,
      leadSource: crmLeadsTable.leadSource,
      leadStatus: crmLeadsTable.leadStatus,
      leadRating: crmLeadsTable.leadRating,
      productInterest: crmLeadsTable.productInterest,
      estimatedValue: crmLeadsTable.estimatedValue,
      assignedTo: crmLeadsTable.assignedTo,
      assignedToName: authUsersTable.fullName,
      isQualified: crmLeadsTable.isQualified,
      convertedAt: crmLeadsTable.convertedAt,
      convertedAccountId: crmLeadsTable.convertedAccountId,
      convertedDealId: crmLeadsTable.convertedDealId,
      aiScore: crmLeadsTable.aiScore,
      aiScoreGrade: crmLeadsTable.aiScoreGrade,
      aiScoreReason: crmLeadsTable.aiScoreReason,
      aiNextAction: crmLeadsTable.aiNextAction,
      description: crmLeadsTable.description,
      campaignId: crmLeadsTable.campaignId,
      visibility: crmLeadsTable.visibility,
      createdAt: crmLeadsTable.createdAt,
      updatedAt: crmLeadsTable.updatedAt,
    })
    .from(crmLeadsTable)
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmLeadsTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(and(eq(crmLeadsTable.id, id), eq(crmLeadsTable.orgId, orgId), isNull(crmLeadsTable.deletedAt)))
    .limit(1);
  if (!row) return notFound(res, "Lead");
  res.json(row);
});

router.post("/crm/leads", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const leadName = str(body.leadName);
  if (!leadName) {
    res.status(400).json({ error: "leadName is required", fields: { leadName: "Required" } });
    return;
  }
  const assignedTo = num(body.assignedTo) ?? null;
  const campaignId = num(body.campaignId) ?? null;
  if (!(await validateOptionalFk(res, "assignedTo", assignedTo, id => isUserInOrg(orgId, id)))) return;
  if (!(await validateOptionalFk(res, "campaignId", campaignId, id => isCampaignInOrg(orgId, id)))) return;

  const userId = req.user?.userId ?? null;
  const branchId = req.user?.branchId ?? null;
  const insert: LeadInsert = {
    orgId,
    branchId,
    visibility: str(body.visibility) ?? "branch",
    leadNumber: str(body.leadNumber) ?? generateNumber("LD"),
    leadName,
    companyName: str(body.companyName) ?? null,
    designation: str(body.designation) ?? null,
    phone: str(body.phone) ?? null,
    email: str(body.email) ?? null,
    city: str(body.city) ?? null,
    state: str(body.state) ?? null,
    leadSource: str(body.leadSource) ?? null,
    leadStatus: str(body.leadStatus) ?? "new",
    leadRating: str(body.leadRating) ?? null,
    productInterest: str(body.productInterest) ?? null,
    estimatedValue: decimal(body.estimatedValue) ?? null,
    assignedTo,
    description: str(body.description) ?? null,
    campaignId,
    createdBy: userId,
    updatedBy: userId,
  };
  const [inserted] = await db.insert(crmLeadsTable).values(insert).returning();
  res.status(201).json(inserted);
});

router.put("/crm/leads/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};
  const userId = req.user?.userId ?? null;

  const assignedTo = num(body.assignedTo);
  if (assignedTo !== undefined && assignedTo !== null) {
    if (!(await isUserInOrg(orgId, assignedTo))) {
      res.status(400).json({ error: "Invalid assignedTo: user not in this organisation", fields: { assignedTo: "Invalid" } });
      return;
    }
  }

  const updates: Partial<LeadInsert> = { updatedBy: userId, updatedAt: nowIso() };
  const ln = str(body.leadName); if (ln) updates.leadName = ln;
  const cn = str(body.companyName); if (cn !== undefined) updates.companyName = cn;
  const ds = str(body.designation); if (ds !== undefined) updates.designation = ds;
  const ph = str(body.phone); if (ph !== undefined) updates.phone = ph;
  const em = str(body.email); if (em !== undefined) updates.email = em;
  const ct = str(body.city); if (ct !== undefined) updates.city = ct;
  const st = str(body.state); if (st !== undefined) updates.state = st;
  const ls = str(body.leadSource); if (ls !== undefined) updates.leadSource = ls;
  const lst = str(body.leadStatus); if (lst) updates.leadStatus = lst;
  const lr = str(body.leadRating); if (lr !== undefined) updates.leadRating = lr;
  const pi = str(body.productInterest); if (pi !== undefined) updates.productInterest = pi;
  const ev = decimal(body.estimatedValue); if (ev !== undefined) updates.estimatedValue = ev;
  if (assignedTo !== undefined) updates.assignedTo = assignedTo;
  const desc_ = str(body.description); if (desc_ !== undefined) updates.description = desc_;
  const iq = bool(body.isQualified); if (iq !== undefined && iq !== null) updates.isQualified = iq;
  const vis = str(body.visibility); if (vis) updates.visibility = vis;

  const [updated] = await db.update(crmLeadsTable).set(updates)
    .where(and(eq(crmLeadsTable.id, id), eq(crmLeadsTable.orgId, orgId), isNull(crmLeadsTable.deletedAt)))
    .returning();
  if (!updated) return notFound(res, "Lead");
  res.json(updated);
});

router.delete("/crm/leads/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [deleted] = await db.update(crmLeadsTable)
    .set({ deletedAt: nowIso() })
    .where(and(eq(crmLeadsTable.id, id), eq(crmLeadsTable.orgId, orgId), isNull(crmLeadsTable.deletedAt)))
    .returning({ id: crmLeadsTable.id });
  if (!deleted) return notFound(res, "Lead");
  res.json({ ok: true });
});

router.post("/crm/leads/:id/assign", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const userId = parseId(req.body?.userId);
  if (!userId) {
    res.status(400).json({ error: "userId is required", fields: { userId: "Required" } });
    return;
  }
  if (!(await isUserInOrg(orgId, userId))) {
    res.status(400).json({ error: "userId does not belong to this organisation", fields: { userId: "Invalid" } });
    return;
  }
  const [updated] = await db.update(crmLeadsTable)
    .set({ assignedTo: userId, assignedAt: nowIso(), updatedBy: req.user?.userId ?? null, updatedAt: nowIso() })
    .where(and(eq(crmLeadsTable.id, id), eq(crmLeadsTable.orgId, orgId), isNull(crmLeadsTable.deletedAt)))
    .returning();
  if (!updated) return notFound(res, "Lead");
  res.json(updated);
});

router.get("/crm/leads/:id/activities", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const { limit, offset } = parseLimitOffset(req);
  const where = and(eq(crmActivitiesTable.orgId, orgId), eq(crmActivitiesTable.leadId, id));
  const rows = await db
    .select({
      id: crmActivitiesTable.id,
      activityType: crmActivitiesTable.activityType,
      subject: crmActivitiesTable.subject,
      description: crmActivitiesTable.description,
      accountId: crmActivitiesTable.accountId,
      contactId: crmActivitiesTable.contactId,
      dealId: crmActivitiesTable.dealId,
      leadId: crmActivitiesTable.leadId,
      performedBy: crmActivitiesTable.assignedTo,
      performedByName: authUsersTable.fullName,
      performedAt: crmActivitiesTable.completedAt,
      createdAt: crmActivitiesTable.createdAt,
    })
    .from(crmActivitiesTable)
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmActivitiesTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(where)
    .orderBy(desc(crmActivitiesTable.createdAt))
    .limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() }).from(crmActivitiesTable).where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.post("/crm/leads/:id/convert", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};
  const userId = req.user?.userId ?? null;
  const branchId = req.user?.branchId ?? null;

  const [lead] = await db.select().from(crmLeadsTable)
    .where(and(eq(crmLeadsTable.id, id), eq(crmLeadsTable.orgId, orgId), isNull(crmLeadsTable.deletedAt)))
    .limit(1);
  if (!lead) return notFound(res, "Lead");
  if (lead.convertedAt && lead.convertedAccountId && lead.convertedDealId) {
    res.json({ accountId: lead.convertedAccountId, dealId: lead.convertedDealId });
    return;
  }

  const [pipeline] = await db.select().from(crmPipelinesTable)
    .where(and(eq(crmPipelinesTable.orgId, orgId), eq(crmPipelinesTable.isActive, true)))
    .orderBy(desc(crmPipelinesTable.isDefault), asc(crmPipelinesTable.id))
    .limit(1);
  if (!pipeline) {
    res.status(400).json({ error: "No active CRM pipeline configured" });
    return;
  }
  const [firstStage] = await db.select().from(crmPipelineStagesTable)
    .where(and(
      eq(crmPipelineStagesTable.pipelineId, pipeline.id),
      eq(crmPipelineStagesTable.isActive, true),
    ))
    .orderBy(asc(crmPipelineStagesTable.displayOrder))
    .limit(1);
  if (!firstStage) {
    res.status(400).json({ error: "Pipeline has no stages configured" });
    return;
  }

  const accountName = str(body.accountName) ?? lead.companyName ?? lead.leadName;
  const accountInsert: AccountInsert = {
    orgId,
    branchId,
    accountName,
    industry: null,
    primaryPhone: lead.phone,
    primaryEmail: lead.email,
    city: lead.city,
    state: lead.state,
    accountStatus: "active",
    leadSource: lead.leadSource,
    assignedTo: lead.assignedTo,
    createdBy: userId,
    updatedBy: userId,
  };
  const [account] = await db.insert(crmAccountsTable).values(accountInsert).returning();

  const dealValue = decimal(body.estimatedValue) ?? (lead.estimatedValue ? String(lead.estimatedValue) : null);
  const dealName = str(body.dealName) ?? `${accountName} – ${lead.productInterest ?? "Opportunity"}`;
  const probabilityPct = firstStage.probabilityPct ?? 0;
  const weighted = dealValue ? String((Number(dealValue) * probabilityPct) / 100) : null;
  const ownerId = lead.assignedTo ?? userId ?? 0;
  const dealInsert: DealInsert = {
    orgId,
    branchId,
    dealNumber: generateNumber("DL"),
    accountId: account.id,
    pipelineId: pipeline.id,
    stageId: firstStage.id,
    convertedFromLead: lead.id,
    dealName,
    productInterest: lead.productInterest ?? null,
    dealValue: dealValue ?? null,
    probabilityPct,
    weightedValue: weighted,
    dealStatus: "open",
    assignedTo: ownerId,
    createdBy: userId,
    updatedBy: userId,
  };
  const [deal] = await db.insert(crmDealsTable).values(dealInsert).returning();

  await db.update(crmLeadsTable).set({
    convertedAt: nowIso(),
    convertedAccountId: account.id,
    convertedDealId: deal.id,
    convertedBy: userId,
    leadStatus: "converted",
    isQualified: true,
    updatedBy: userId,
    updatedAt: nowIso(),
  }).where(eq(crmLeadsTable.id, lead.id));

  res.status(201).json({ accountId: account.id, dealId: deal.id });
});

// ===========================================================================
// ACCOUNTS
// ===========================================================================

const accountSelect = {
  id: crmAccountsTable.id,
  accountNumber: crmAccountsTable.accountCode,
  accountName: crmAccountsTable.accountName,
  accountType: crmAccountsTable.accountType,
  industry: crmAccountsTable.industry,
  website: crmAccountsTable.website,
  phone: crmAccountsTable.primaryPhone,
  email: crmAccountsTable.primaryEmail,
  billingCity: crmAccountsTable.city,
  billingState: crmAccountsTable.state,
  annualRevenue: crmAccountsTable.annualRevenue,
  employeeCount: crmAccountsTable.noOfEmployees,
  ownerId: crmAccountsTable.assignedTo,
  ownerName: authUsersTable.fullName,
  status: crmAccountsTable.accountStatus,
  visibility: crmAccountsTable.visibility,
  createdAt: crmAccountsTable.createdAt,
  updatedAt: crmAccountsTable.updatedAt,
} as const;

router.get("/crm/accounts", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const search = String(req.query.search ?? "").trim();
  const status = String(req.query.status ?? "").trim();

  const filters: SQL[] = [eq(crmAccountsTable.orgId, orgId), isNull(crmAccountsTable.deletedAt)];
  if (status) filters.push(eq(crmAccountsTable.accountStatus, status));
  if (search) {
    const cl = searchClause(search, [
      sql`${crmAccountsTable.accountName}`,
      sql`${crmAccountsTable.primaryEmail}`,
      sql`${crmAccountsTable.primaryPhone}`,
      sql`${crmAccountsTable.city}`,
    ]);
    if (cl) filters.push(cl);
  }
  const where = and(...filters);

  const rows = await db.select(accountSelect)
    .from(crmAccountsTable)
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmAccountsTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(where)
    .orderBy(desc(crmAccountsTable.createdAt))
    .limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() }).from(crmAccountsTable).where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/accounts/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [row] = await db.select(accountSelect)
    .from(crmAccountsTable)
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmAccountsTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(and(eq(crmAccountsTable.id, id), eq(crmAccountsTable.orgId, orgId), isNull(crmAccountsTable.deletedAt)))
    .limit(1);
  if (!row) return notFound(res, "Account");
  res.json(row);
});

router.post("/crm/accounts", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const accountName = str(body.accountName);
  if (!accountName) {
    res.status(400).json({ error: "accountName is required", fields: { accountName: "Required" } });
    return;
  }
  const ownerId = num(body.ownerId) ?? null;
  if (!(await validateOptionalFk(res, "ownerId", ownerId, id => isUserInOrg(orgId, id)))) return;

  const userId = req.user?.userId ?? null;
  const branchId = req.user?.branchId ?? null;
  const insert: AccountInsert = {
    orgId,
    branchId,
    accountName,
    accountCode: str(body.accountNumber) ?? generateNumber("AC"),
    accountType: str(body.accountType) ?? null,
    industry: str(body.industry) ?? null,
    website: str(body.website) ?? null,
    primaryPhone: str(body.phone) ?? null,
    primaryEmail: str(body.email) ?? null,
    city: str(body.billingCity) ?? null,
    state: str(body.billingState) ?? null,
    annualRevenue: decimal(body.annualRevenue) ?? null,
    noOfEmployees: num(body.employeeCount) ?? null,
    assignedTo: ownerId,
    accountStatus: str(body.status) ?? "active",
    visibility: str(body.visibility) ?? "branch",
    createdBy: userId,
    updatedBy: userId,
  };
  const [inserted] = await db.insert(crmAccountsTable).values(insert).returning();
  res.status(201).json(inserted);
});

router.put("/crm/accounts/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};
  const userId = req.user?.userId ?? null;

  const ownerId = num(body.ownerId);
  if (ownerId !== undefined && ownerId !== null) {
    if (!(await isUserInOrg(orgId, ownerId))) {
      res.status(400).json({ error: "Invalid ownerId: user not in this organisation", fields: { ownerId: "Invalid" } });
      return;
    }
  }

  const updates: Partial<AccountInsert> = { updatedBy: userId, updatedAt: nowIso() };
  const an = str(body.accountName); if (an) updates.accountName = an;
  const at = str(body.accountType); if (at !== undefined) updates.accountType = at;
  const ind = str(body.industry); if (ind !== undefined) updates.industry = ind;
  const wb = str(body.website); if (wb !== undefined) updates.website = wb;
  const ph = str(body.phone); if (ph !== undefined) updates.primaryPhone = ph;
  const em = str(body.email); if (em !== undefined) updates.primaryEmail = em;
  const ct = str(body.billingCity); if (ct !== undefined) updates.city = ct;
  const st = str(body.billingState); if (st !== undefined) updates.state = st;
  const ar = decimal(body.annualRevenue); if (ar !== undefined) updates.annualRevenue = ar;
  const ec = num(body.employeeCount); if (ec !== undefined) updates.noOfEmployees = ec;
  if (ownerId !== undefined) updates.assignedTo = ownerId;
  const stt = str(body.status); if (stt) updates.accountStatus = stt;
  const vis = str(body.visibility); if (vis) updates.visibility = vis;

  const [updated] = await db.update(crmAccountsTable).set(updates)
    .where(and(eq(crmAccountsTable.id, id), eq(crmAccountsTable.orgId, orgId), isNull(crmAccountsTable.deletedAt)))
    .returning();
  if (!updated) return notFound(res, "Account");
  res.json(updated);
});

router.delete("/crm/accounts/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [deleted] = await db.update(crmAccountsTable)
    .set({ deletedAt: nowIso() })
    .where(and(eq(crmAccountsTable.id, id), eq(crmAccountsTable.orgId, orgId), isNull(crmAccountsTable.deletedAt)))
    .returning({ id: crmAccountsTable.id });
  if (!deleted) return notFound(res, "Account");
  res.json({ ok: true });
});

router.post("/crm/accounts/:id/assign", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const userId = parseId(req.body?.userId);
  if (!userId) {
    res.status(400).json({ error: "userId is required", fields: { userId: "Required" } });
    return;
  }
  if (!(await isUserInOrg(orgId, userId))) {
    res.status(400).json({ error: "userId does not belong to this organisation", fields: { userId: "Invalid" } });
    return;
  }
  const [updated] = await db.update(crmAccountsTable)
    .set({ assignedTo: userId, updatedBy: req.user?.userId ?? null, updatedAt: nowIso() })
    .where(and(eq(crmAccountsTable.id, id), eq(crmAccountsTable.orgId, orgId), isNull(crmAccountsTable.deletedAt)))
    .returning();
  if (!updated) return notFound(res, "Account");
  res.json(updated);
});

router.get("/crm/accounts/:id/contacts", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const where = and(
    eq(crmContactsTable.orgId, orgId),
    eq(crmContactsTable.accountId, id),
    isNull(crmContactsTable.deletedAt),
  );
  const rows = await db.select({
    id: crmContactsTable.id,
    accountId: crmContactsTable.accountId,
    firstName: crmContactsTable.firstName,
    lastName: crmContactsTable.lastName,
    fullName: crmContactsTable.fullName,
    designation: crmContactsTable.designation,
    email: crmContactsTable.primaryEmail,
    phone: crmContactsTable.primaryPhone,
    mobile: crmContactsTable.secondaryPhone,
    isPrimary: crmContactsTable.isPrimaryContact,
    doNotContact: crmContactsTable.doNotContact,
    createdAt: crmContactsTable.createdAt,
  }).from(crmContactsTable).where(where).orderBy(desc(crmContactsTable.createdAt));
  res.json({ rows, total: rows.length });
});

router.get("/crm/accounts/:id/deals", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const where = and(
    eq(crmDealsTable.orgId, orgId),
    eq(crmDealsTable.accountId, id),
    isNull(crmDealsTable.deletedAt),
  );
  const rows = await db.select({
    id: crmDealsTable.id,
    dealNumber: crmDealsTable.dealNumber,
    dealName: crmDealsTable.dealName,
    accountId: crmDealsTable.accountId,
    pipelineId: crmDealsTable.pipelineId,
    stageId: crmDealsTable.stageId,
    stageName: crmPipelineStagesTable.stageName,
    stageColor: crmPipelineStagesTable.color,
    stageProbability: crmPipelineStagesTable.probabilityPct,
    probabilityPct: crmDealsTable.probabilityPct,
    primaryContactId: crmDealsTable.primaryContactId,
    dealValue: crmDealsTable.dealValue,
    weightedValue: crmDealsTable.weightedValue,
    recurringValue: crmDealsTable.recurringValue,
    oneTimeValue: crmDealsTable.oneTimeValue,
    currency: crmDealsTable.currency,
    expectedCloseDate: crmDealsTable.expectedCloseDate,
    actualCloseDate: crmDealsTable.actualCloseDate,
    dealStatus: crmDealsTable.dealStatus,
    forecastCategory: crmDealsTable.forecastCategory,
    ownerId: crmDealsTable.assignedTo,
    aiWinProbability: crmDealsTable.aiWinProbability,
    aiNextBestAction: crmDealsTable.aiNextAction,
    createdAt: crmDealsTable.createdAt,
    updatedAt: crmDealsTable.updatedAt,
  })
    .from(crmDealsTable)
    .leftJoin(crmPipelineStagesTable, and(
      eq(crmPipelineStagesTable.id, crmDealsTable.stageId),
      eq(crmPipelineStagesTable.orgId, orgId),
    ))
    .where(where).orderBy(desc(crmDealsTable.createdAt));
  res.json({ rows, total: rows.length });
});

router.get("/crm/accounts/:id/activities", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const { limit, offset } = parseLimitOffset(req);
  const where = and(eq(crmActivitiesTable.orgId, orgId), eq(crmActivitiesTable.accountId, id));
  const rows = await db.select({
    id: crmActivitiesTable.id,
    activityType: crmActivitiesTable.activityType,
    subject: crmActivitiesTable.subject,
    description: crmActivitiesTable.description,
    accountId: crmActivitiesTable.accountId,
    contactId: crmActivitiesTable.contactId,
    dealId: crmActivitiesTable.dealId,
    leadId: crmActivitiesTable.leadId,
    performedBy: crmActivitiesTable.assignedTo,
    performedByName: authUsersTable.fullName,
    performedAt: crmActivitiesTable.completedAt,
    createdAt: crmActivitiesTable.createdAt,
  })
    .from(crmActivitiesTable)
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmActivitiesTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(where).orderBy(desc(crmActivitiesTable.createdAt))
    .limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() }).from(crmActivitiesTable).where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

// NOTE: GET /crm/accounts/:id/health is registered earlier in this file (above
// the LEADS section) using the richer `getAccountHealthSnapshot` service from
// Task #560. The duplicate fallback handler that previously lived here has
// been removed during the rebase to avoid two competing routes on the same
// path.

// ===========================================================================
// CONTACTS
// ===========================================================================

const contactSelect = {
  id: crmContactsTable.id,
  accountId: crmContactsTable.accountId,
  firstName: crmContactsTable.firstName,
  lastName: crmContactsTable.lastName,
  fullName: crmContactsTable.fullName,
  designation: crmContactsTable.designation,
  email: crmContactsTable.primaryEmail,
  phone: crmContactsTable.primaryPhone,
  mobile: crmContactsTable.secondaryPhone,
  isPrimary: crmContactsTable.isPrimaryContact,
  doNotContact: crmContactsTable.doNotContact,
  createdAt: crmContactsTable.createdAt,
} as const;

router.get("/crm/contacts", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const search = String(req.query.search ?? "").trim();
  const accountId = parseId(req.query.accountId);

  const filters: SQL[] = [eq(crmContactsTable.orgId, orgId), isNull(crmContactsTable.deletedAt)];
  if (accountId) filters.push(eq(crmContactsTable.accountId, accountId));
  if (search) {
    const cl = searchClause(search, [
      sql`${crmContactsTable.firstName}`,
      sql`${crmContactsTable.lastName}`,
      sql`${crmContactsTable.fullName}`,
      sql`${crmContactsTable.primaryEmail}`,
      sql`${crmContactsTable.primaryPhone}`,
    ]);
    if (cl) filters.push(cl);
  }
  const where = and(...filters);
  const rows = await db.select(contactSelect).from(crmContactsTable)
    .where(where).orderBy(desc(crmContactsTable.createdAt))
    .limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() }).from(crmContactsTable).where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/contacts/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [row] = await db.select(contactSelect).from(crmContactsTable)
    .where(and(
      eq(crmContactsTable.id, id),
      eq(crmContactsTable.orgId, orgId),
      isNull(crmContactsTable.deletedAt),
    )).limit(1);
  if (!row) return notFound(res, "Contact");
  res.json(row);
});

router.post("/crm/contacts", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const firstName = str(body.firstName);
  if (!firstName) {
    res.status(400).json({ error: "firstName is required", fields: { firstName: "Required" } });
    return;
  }
  const accountId = num(body.accountId) ?? null;
  if (!(await validateOptionalFk(res, "accountId", accountId, id => isAccountInOrg(orgId, id)))) return;

  const lastName = str(body.lastName) ?? null;
  const fullName = str(body.fullName) ?? `${firstName}${lastName ? " " + lastName : ""}`;
  const userId = req.user?.userId ?? null;
  const branchId = req.user?.branchId ?? null;
  const insert: ContactInsert = {
    orgId, branchId,
    accountId,
    firstName,
    lastName,
    fullName,
    designation: str(body.designation) ?? null,
    primaryEmail: str(body.email) ?? null,
    primaryPhone: str(body.phone) ?? null,
    secondaryPhone: str(body.mobile) ?? null,
    isPrimaryContact: bool(body.isPrimary) ?? false,
    doNotContact: bool(body.doNotContact) ?? false,
    createdBy: userId,
    updatedBy: userId,
  };
  const [inserted] = await db.insert(crmContactsTable).values(insert).returning();
  res.status(201).json(inserted);
});

router.put("/crm/contacts/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};
  const userId = req.user?.userId ?? null;

  const accountId = num(body.accountId);
  if (accountId !== undefined && accountId !== null) {
    if (!(await isAccountInOrg(orgId, accountId))) {
      res.status(400).json({ error: "Invalid accountId: account not in this organisation", fields: { accountId: "Invalid" } });
      return;
    }
  }

  const updates: Partial<ContactInsert> = { updatedBy: userId, updatedAt: nowIso() };
  if (accountId !== undefined) updates.accountId = accountId;
  const fn = str(body.firstName); if (fn) updates.firstName = fn;
  const ln = str(body.lastName); if (ln !== undefined) updates.lastName = ln;
  const fln = str(body.fullName); if (fln) updates.fullName = fln;
  const ds = str(body.designation); if (ds !== undefined) updates.designation = ds;
  const em = str(body.email); if (em !== undefined) updates.primaryEmail = em;
  const ph = str(body.phone); if (ph !== undefined) updates.primaryPhone = ph;
  const mb = str(body.mobile); if (mb !== undefined) updates.secondaryPhone = mb;
  const ip = bool(body.isPrimary); if (ip !== undefined && ip !== null) updates.isPrimaryContact = ip;
  const dnc = bool(body.doNotContact); if (dnc !== undefined && dnc !== null) updates.doNotContact = dnc;

  const [updated] = await db.update(crmContactsTable).set(updates)
    .where(and(eq(crmContactsTable.id, id), eq(crmContactsTable.orgId, orgId), isNull(crmContactsTable.deletedAt)))
    .returning();
  if (!updated) return notFound(res, "Contact");
  res.json(updated);
});

router.delete("/crm/contacts/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [deleted] = await db.update(crmContactsTable)
    .set({ deletedAt: nowIso() })
    .where(and(eq(crmContactsTable.id, id), eq(crmContactsTable.orgId, orgId), isNull(crmContactsTable.deletedAt)))
    .returning({ id: crmContactsTable.id });
  if (!deleted) return notFound(res, "Contact");
  res.json({ ok: true });
});

// ===========================================================================
// DEALS
// ===========================================================================

const dealSelect = {
  id: crmDealsTable.id,
  dealNumber: crmDealsTable.dealNumber,
  dealName: crmDealsTable.dealName,
  accountId: crmDealsTable.accountId,
  accountName: crmAccountsTable.accountName,
  pipelineId: crmDealsTable.pipelineId,
  stageId: crmDealsTable.stageId,
  stageName: crmPipelineStagesTable.stageName,
  stageColor: crmPipelineStagesTable.color,
  stageProbability: crmPipelineStagesTable.probabilityPct,
  probabilityPct: crmDealsTable.probabilityPct,
  primaryContactId: crmDealsTable.primaryContactId,
  dealValue: crmDealsTable.dealValue,
  weightedValue: crmDealsTable.weightedValue,
  recurringValue: crmDealsTable.recurringValue,
  oneTimeValue: crmDealsTable.oneTimeValue,
  currency: crmDealsTable.currency,
  expectedCloseDate: crmDealsTable.expectedCloseDate,
  actualCloseDate: crmDealsTable.actualCloseDate,
  dealStatus: crmDealsTable.dealStatus,
  forecastCategory: crmDealsTable.forecastCategory,
  ownerId: crmDealsTable.assignedTo,
  ownerName: authUsersTable.fullName,
  aiWinProbability: crmDealsTable.aiWinProbability,
  aiNextBestAction: crmDealsTable.aiNextAction,
  createdAt: crmDealsTable.createdAt,
  updatedAt: crmDealsTable.updatedAt,
} as const;

router.get("/crm/deals", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const search = String(req.query.search ?? "").trim();
  const status = String(req.query.status ?? "").trim();
  const pipelineId = parseId(req.query.pipelineId);
  const stageId = parseId(req.query.stageId);
  const ownerId = parseId(req.query.ownerId);

  const filters: SQL[] = [eq(crmDealsTable.orgId, orgId), isNull(crmDealsTable.deletedAt)];
  if (status) filters.push(eq(crmDealsTable.dealStatus, status));
  if (pipelineId) filters.push(eq(crmDealsTable.pipelineId, pipelineId));
  if (stageId) filters.push(eq(crmDealsTable.stageId, stageId));
  if (ownerId) filters.push(eq(crmDealsTable.assignedTo, ownerId));
  if (search) {
    const cl = searchClause(search, [
      sql`${crmDealsTable.dealName}`,
      sql`${crmDealsTable.dealNumber}`,
      sql`${crmAccountsTable.accountName}`,
    ]);
    if (cl) filters.push(cl);
  }
  const where = and(...filters);

  const rows = await db.select(dealSelect)
    .from(crmDealsTable)
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmDealsTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .leftJoin(crmPipelineStagesTable, and(
      eq(crmPipelineStagesTable.id, crmDealsTable.stageId),
      eq(crmPipelineStagesTable.orgId, orgId),
    ))
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmDealsTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(where).orderBy(desc(crmDealsTable.createdAt))
    .limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() })
    .from(crmDealsTable)
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmDealsTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/deals/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [row] = await db.select(dealSelect)
    .from(crmDealsTable)
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmDealsTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .leftJoin(crmPipelineStagesTable, and(
      eq(crmPipelineStagesTable.id, crmDealsTable.stageId),
      eq(crmPipelineStagesTable.orgId, orgId),
    ))
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmDealsTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(and(eq(crmDealsTable.id, id), eq(crmDealsTable.orgId, orgId), isNull(crmDealsTable.deletedAt)))
    .limit(1);
  if (!row) return notFound(res, "Deal");
  res.json(row);
});

router.post("/crm/deals", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const dealName = str(body.dealName);
  const accountId = parseId(body.accountId);
  let pipelineId = parseId(body.pipelineId);
  let stageId = parseId(body.stageId);
  if (!dealName) { res.status(400).json({ error: "dealName is required", fields: { dealName: "Required" } }); return; }
  if (!accountId) { res.status(400).json({ error: "accountId is required", fields: { accountId: "Required" } }); return; }

  if (!(await isAccountInOrg(orgId, accountId))) {
    res.status(400).json({ error: "Invalid accountId: account not in this organisation", fields: { accountId: "Invalid" } });
    return;
  }
  const primaryContactId = num(body.primaryContactId) ?? null;
  if (!(await validateOptionalFk(res, "primaryContactId", primaryContactId, id => isContactInOrg(orgId, id)))) return;

  const ownerId = num(body.ownerId) ?? num(body.assignedTo) ?? null;
  if (!(await validateOptionalFk(res, "ownerId", ownerId, id => isUserInOrg(orgId, id)))) return;

  if (!pipelineId) {
    const [p] = await db.select({ id: crmPipelinesTable.id }).from(crmPipelinesTable)
      .where(and(eq(crmPipelinesTable.orgId, orgId), eq(crmPipelinesTable.isActive, true)))
      .orderBy(desc(crmPipelinesTable.isDefault), asc(crmPipelinesTable.id)).limit(1);
    if (!p) { res.status(400).json({ error: "No active pipeline configured" }); return; }
    pipelineId = p.id;
  } else if (!(await isPipelineInOrg(orgId, pipelineId))) {
    res.status(400).json({ error: "Invalid pipelineId: pipeline not in this organisation", fields: { pipelineId: "Invalid" } });
    return;
  }
  if (!stageId) {
    const [s] = await db.select({ id: crmPipelineStagesTable.id }).from(crmPipelineStagesTable)
      .where(and(
        eq(crmPipelineStagesTable.pipelineId, pipelineId),
        eq(crmPipelineStagesTable.orgId, orgId),
        eq(crmPipelineStagesTable.isActive, true),
      ))
      .orderBy(asc(crmPipelineStagesTable.displayOrder)).limit(1);
    if (!s) { res.status(400).json({ error: "Pipeline has no stages configured" }); return; }
    stageId = s.id;
  }

  const [stage] = await db.select().from(crmPipelineStagesTable)
    .where(and(
      eq(crmPipelineStagesTable.id, stageId),
      eq(crmPipelineStagesTable.pipelineId, pipelineId),
      eq(crmPipelineStagesTable.orgId, orgId),
    )).limit(1);
  if (!stage) { res.status(400).json({ error: "stageId does not belong to the given pipeline" }); return; }

  const userId = req.user?.userId ?? null;
  const branchId = req.user?.branchId ?? null;
  const dv = decimal(body.dealValue) ?? decimal(body.estimatedValue) ?? null;
  const probabilityPct = num(body.probabilityPct) ?? stage.probabilityPct ?? 0;
  const weighted = dv ? String((Number(dv) * (probabilityPct ?? 0)) / 100) : null;

  const insert: DealInsert = {
    orgId, branchId,
    dealNumber: str(body.dealNumber) ?? generateNumber("DL"),
    accountId,
    pipelineId,
    stageId,
    primaryContactId,
    dealName,
    dealValue: dv,
    recurringValue: decimal(body.recurringValue) ?? null,
    oneTimeValue: decimal(body.oneTimeValue) ?? null,
    currency: str(body.currency) ?? "INR",
    probabilityPct: probabilityPct ?? null,
    weightedValue: weighted,
    expectedCloseDate: dateStr(body.expectedCloseDate) ?? null,
    dealStatus: str(body.dealStatus) ?? str(body.status) ?? "open",
    forecastCategory: str(body.forecastCategory) ?? null,
    assignedTo: ownerId ?? userId ?? 0,
    createdBy: userId,
    updatedBy: userId,
  };
  const [inserted] = await db.insert(crmDealsTable).values(insert).returning();
  res.status(201).json(inserted);
});

router.put("/crm/deals/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};
  const userId = req.user?.userId ?? null;

  const accountId = num(body.accountId);
  if (accountId !== undefined && accountId !== null) {
    if (!(await isAccountInOrg(orgId, accountId))) {
      res.status(400).json({ error: "Invalid accountId: account not in this organisation", fields: { accountId: "Invalid" } });
      return;
    }
  }
  const primaryContactId = num(body.primaryContactId);
  if (primaryContactId !== undefined && primaryContactId !== null) {
    if (!(await isContactInOrg(orgId, primaryContactId))) {
      res.status(400).json({ error: "Invalid primaryContactId", fields: { primaryContactId: "Invalid" } });
      return;
    }
  }
  const ownerId = num(body.ownerId) ?? num(body.assignedTo);
  if (ownerId !== undefined && ownerId !== null) {
    if (!(await isUserInOrg(orgId, ownerId))) {
      res.status(400).json({ error: "Invalid ownerId: user not in this organisation", fields: { ownerId: "Invalid" } });
      return;
    }
  }

  const updates: Partial<DealInsert> = { updatedBy: userId, updatedAt: nowIso() };
  const dn = str(body.dealName); if (dn) updates.dealName = dn;
  if (accountId !== undefined && accountId !== null) updates.accountId = accountId;
  if (primaryContactId !== undefined) updates.primaryContactId = primaryContactId;
  const dv = decimal(body.dealValue) ?? decimal(body.estimatedValue);
  if (dv !== undefined) updates.dealValue = dv;
  const rv = decimal(body.recurringValue); if (rv !== undefined) updates.recurringValue = rv;
  const ov = decimal(body.oneTimeValue); if (ov !== undefined) updates.oneTimeValue = ov;
  const cur = str(body.currency); if (cur) updates.currency = cur;
  const pp = num(body.probabilityPct); if (pp !== undefined) updates.probabilityPct = pp;
  const ec = dateStr(body.expectedCloseDate); if (ec !== undefined) updates.expectedCloseDate = ec;
  const ds = str(body.dealStatus) ?? str(body.status); if (ds) updates.dealStatus = ds;
  const fc = str(body.forecastCategory); if (fc !== undefined) updates.forecastCategory = fc;
  if (ownerId !== undefined && ownerId !== null) updates.assignedTo = ownerId;

  if (dv !== undefined || pp !== undefined) {
    const [existing] = await db.select({
      dealValue: crmDealsTable.dealValue,
      probabilityPct: crmDealsTable.probabilityPct,
    }).from(crmDealsTable)
      .where(and(eq(crmDealsTable.id, id), eq(crmDealsTable.orgId, orgId)))
      .limit(1);
    if (existing) {
      const v = (dv === undefined || dv === null) ? existing.dealValue : dv;
      const p = pp ?? existing.probabilityPct ?? 0;
      const numericV = v == null ? null : Number(v);
      updates.weightedValue = numericV == null ? null : String((numericV * (p ?? 0)) / 100);
    }
  }

  const [updated] = await db.update(crmDealsTable).set(updates)
    .where(and(eq(crmDealsTable.id, id), eq(crmDealsTable.orgId, orgId), isNull(crmDealsTable.deletedAt)))
    .returning();
  if (!updated) return notFound(res, "Deal");
  res.json(updated);
});

router.delete("/crm/deals/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [deleted] = await db.update(crmDealsTable)
    .set({ deletedAt: nowIso() })
    .where(and(eq(crmDealsTable.id, id), eq(crmDealsTable.orgId, orgId), isNull(crmDealsTable.deletedAt)))
    .returning({ id: crmDealsTable.id });
  if (!deleted) return notFound(res, "Deal");
  res.json({ ok: true });
});

router.put("/crm/deals/:id/stage", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const stageId = parseId(req.body?.stageId);
  if (!stageId) { res.status(400).json({ error: "stageId is required", fields: { stageId: "Required" } }); return; }
  const reason = str(req.body?.reason);

  const [deal] = await db.select().from(crmDealsTable)
    .where(and(eq(crmDealsTable.id, id), eq(crmDealsTable.orgId, orgId), isNull(crmDealsTable.deletedAt)))
    .limit(1);
  if (!deal) return notFound(res, "Deal");

  const [stage] = await db.select().from(crmPipelineStagesTable)
    .where(and(
      eq(crmPipelineStagesTable.id, stageId),
      eq(crmPipelineStagesTable.pipelineId, deal.pipelineId),
      eq(crmPipelineStagesTable.orgId, orgId),
    )).limit(1);
  if (!stage) { res.status(400).json({ error: "stageId does not belong to this deal's pipeline" }); return; }

  const userId = req.user?.userId ?? null;
  const probabilityPct = stage.probabilityPct ?? 0;
  const dvNum = deal.dealValue == null ? null : Number(deal.dealValue);
  const weighted = dvNum == null ? null : String((dvNum * probabilityPct) / 100);

  const newStatus =
    stage.stageType === "won"  ? "won" :
    stage.stageType === "lost" ? "lost" :
    deal.dealStatus ?? "open";

  const updateSet: Partial<DealInsert> = {
    stageId: stage.id,
    probabilityPct,
    weightedValue: weighted,
    dealStatus: newStatus,
    updatedBy: userId,
    updatedAt: nowIso(),
    lastActivityDate: nowIso(),
  };
  if (stage.stageType === "won" || stage.stageType === "lost") {
    updateSet.actualCloseDate = new Date().toISOString().slice(0, 10);
  }

  const [updated] = await db.update(crmDealsTable).set(updateSet)
    .where(eq(crmDealsTable.id, deal.id)).returning();

  try {
    let daysInPrev: number | null = null;
    if (deal.lastActivityDate) {
      const ms = Date.now() - new Date(deal.lastActivityDate).getTime();
      daysInPrev = Math.max(0, Math.round(ms / (1000 * 60 * 60 * 24)));
    }
    await db.insert(crmDealStageHistoryTable).values({
      dealId: deal.id,
      orgId,
      fromStageId: deal.stageId,
      toStageId: stage.id,
      changedBy: userId,
      daysInPrevStage: daysInPrev,
      reason: reason ?? null,
    });
  } catch (err) {
    logger.warn({ err, dealId: deal.id }, "[CRM] Stage history insert failed");
  }

  if (stage.autoCreateTask && stage.autoTaskTitle) {
    try {
      const due = new Date();
      due.setDate(due.getDate() + (stage.autoTaskDueDays ?? 1));
      await db.insert(crmTasksTable).values({
        orgId,
        branchId: deal.branchId,
        dealId: deal.id,
        accountId: deal.accountId,
        taskTitle: stage.autoTaskTitle,
        taskType: "auto",
        priority: "medium",
        status: "pending",
        dueDate: due,
        assignedTo: deal.assignedTo,
        createdBy: userId,
      });
    } catch (err) {
      logger.warn({ err, dealId: deal.id }, "[CRM] Auto-task insert failed");
    }
  }

  res.json(updated);
});

async function markDealWon(req: Request, res: Response): Promise<void> {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) { badId(res); return; }
  const body = req.body ?? {};
  const userId = req.user?.userId ?? null;

  const [deal] = await db.select().from(crmDealsTable)
    .where(and(eq(crmDealsTable.id, id), eq(crmDealsTable.orgId, orgId), isNull(crmDealsTable.deletedAt)))
    .limit(1);
  if (!deal) return notFound(res, "Deal");

  const [wonStage] = await db.select().from(crmPipelineStagesTable)
    .where(and(
      eq(crmPipelineStagesTable.pipelineId, deal.pipelineId),
      eq(crmPipelineStagesTable.stageType, "won"),
      eq(crmPipelineStagesTable.orgId, orgId),
    ))
    .orderBy(asc(crmPipelineStagesTable.displayOrder)).limit(1);

  const closeDate = dateStr(body.closeDate) ?? new Date().toISOString().slice(0, 10);
  const dvNum = deal.dealValue == null ? null : Number(deal.dealValue);
  const updateSet: Partial<DealInsert> = {
    dealStatus: "won",
    actualCloseDate: closeDate,
    probabilityPct: 100,
    weightedValue: dvNum == null ? null : String(dvNum),
    wonReason: str(body.note) ?? null,
    updatedBy: userId,
    updatedAt: nowIso(),
  };
  if (wonStage) updateSet.stageId = wonStage.id;
  const [updated] = await db.update(crmDealsTable).set(updateSet)
    .where(eq(crmDealsTable.id, deal.id)).returning();

  if (wonStage && wonStage.id !== deal.stageId) {
    try {
      await db.insert(crmDealStageHistoryTable).values({
        dealId: deal.id, orgId,
        fromStageId: deal.stageId, toStageId: wonStage.id,
        changedBy: userId, reason: str(body.note) ?? "Marked won",
      });
    } catch (err) {
      logger.warn({ err, dealId: deal.id }, "[CRM] Won stage history insert failed");
    }
  }
  res.json(updated);
}

// Both `/won` (used by the hims client) and `/mark-won` (canonical
// REST verb) route to the same handler.
router.post("/crm/deals/:id/won", markDealWon);
router.post("/crm/deals/:id/mark-won", markDealWon);

async function markDealLost(req: Request, res: Response): Promise<void> {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) { badId(res); return; }
  const body = req.body ?? {};
  const userId = req.user?.userId ?? null;

  const [deal] = await db.select().from(crmDealsTable)
    .where(and(eq(crmDealsTable.id, id), eq(crmDealsTable.orgId, orgId), isNull(crmDealsTable.deletedAt)))
    .limit(1);
  if (!deal) return notFound(res, "Deal");

  const [lostStage] = await db.select().from(crmPipelineStagesTable)
    .where(and(
      eq(crmPipelineStagesTable.pipelineId, deal.pipelineId),
      eq(crmPipelineStagesTable.stageType, "lost"),
      eq(crmPipelineStagesTable.orgId, orgId),
    ))
    .orderBy(asc(crmPipelineStagesTable.displayOrder)).limit(1);

  const updateSet: Partial<DealInsert> = {
    dealStatus: "lost",
    actualCloseDate: new Date().toISOString().slice(0, 10),
    probabilityPct: 0,
    weightedValue: "0",
    lostReason: str(body.reason) ?? null,
    updatedBy: userId,
    updatedAt: nowIso(),
  };
  if (lostStage) updateSet.stageId = lostStage.id;
  const [updated] = await db.update(crmDealsTable).set(updateSet)
    .where(eq(crmDealsTable.id, deal.id)).returning();

  if (lostStage && lostStage.id !== deal.stageId) {
    try {
      await db.insert(crmDealStageHistoryTable).values({
        dealId: deal.id, orgId,
        fromStageId: deal.stageId, toStageId: lostStage.id,
        changedBy: userId, reason: str(body.reason) ?? "Marked lost",
      });
    } catch (err) {
      logger.warn({ err, dealId: deal.id }, "[CRM] Lost stage history insert failed");
    }
  }
  res.json(updated);
}

router.post("/crm/deals/:id/lost", markDealLost);
router.post("/crm/deals/:id/mark-lost", markDealLost);

router.get("/crm/deals/:id/activities", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const { limit, offset } = parseLimitOffset(req);
  const where = and(eq(crmActivitiesTable.orgId, orgId), eq(crmActivitiesTable.dealId, id));
  const rows = await db.select({
    id: crmActivitiesTable.id,
    activityType: crmActivitiesTable.activityType,
    subject: crmActivitiesTable.subject,
    description: crmActivitiesTable.description,
    accountId: crmActivitiesTable.accountId,
    contactId: crmActivitiesTable.contactId,
    dealId: crmActivitiesTable.dealId,
    leadId: crmActivitiesTable.leadId,
    performedBy: crmActivitiesTable.assignedTo,
    performedByName: authUsersTable.fullName,
    performedAt: crmActivitiesTable.completedAt,
    createdAt: crmActivitiesTable.createdAt,
  })
    .from(crmActivitiesTable)
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmActivitiesTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(where).orderBy(desc(crmActivitiesTable.createdAt))
    .limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() }).from(crmActivitiesTable).where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/deals/:id/proposals", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const where = and(eq(crmProposalsTable.orgId, orgId), eq(crmProposalsTable.dealId, id));
  const rows = await db.select({
    id: crmProposalsTable.id,
    proposalNumber: crmProposalsTable.proposalNumber,
    proposalTitle: crmProposalsTable.proposalTitle,
    accountId: crmProposalsTable.accountId,
    dealId: crmProposalsTable.dealId,
    proposalStatus: crmProposalsTable.proposalStatus,
    versionNumber: crmProposalsTable.versionNumber,
    validUntil: crmProposalsTable.validUntil,
    subtotal: crmProposalsTable.subtotal,
    taxAmount: crmProposalsTable.taxAmount,
    discountAmount: crmProposalsTable.discountAmount,
    discountPct: crmProposalsTable.discountPct,
    totalAmount: crmProposalsTable.totalAmount,
    monthlyRecurring: crmProposalsTable.monthlyRecurring,
    annualRecurring: crmProposalsTable.annualRecurring,
    setupFee: crmProposalsTable.setupFee,
    publicToken: crmProposalsTable.publicLinkToken,
    publicLink: crmProposalsTable.publicLink,
    pdfUrl: crmProposalsTable.pdfUrl,
    sentAt: crmProposalsTable.sentAt,
    viewedAt: crmProposalsTable.viewedAt,
    acceptedAt: crmProposalsTable.acceptedAt,
    rejectedAt: crmProposalsTable.rejectedAt,
    createdAt: crmProposalsTable.createdAt,
  }).from(crmProposalsTable).where(where).orderBy(desc(crmProposalsTable.createdAt));
  res.json({ rows, total: rows.length });
});

// ===========================================================================
// PIPELINES
// ===========================================================================

router.get("/crm/pipelines", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const pipelines = await db.select().from(crmPipelinesTable)
    .where(eq(crmPipelinesTable.orgId, orgId))
    .orderBy(desc(crmPipelinesTable.isDefault), asc(crmPipelinesTable.id));
  if (pipelines.length === 0) { res.json({ rows: [] }); return; }
  const ids = pipelines.map(p => p.id);
  const stages = await db.select().from(crmPipelineStagesTable)
    .where(and(eq(crmPipelineStagesTable.orgId, orgId), inArray(crmPipelineStagesTable.pipelineId, ids)))
    .orderBy(asc(crmPipelineStagesTable.displayOrder));
  const stagesByPipeline = new Map<number, typeof stages>();
  for (const s of stages) {
    const arr = stagesByPipeline.get(s.pipelineId) ?? [];
    arr.push(s);
    stagesByPipeline.set(s.pipelineId, arr);
  }
  const rows = pipelines.map(p => ({
    ...p,
    stages: (stagesByPipeline.get(p.id) ?? []).map(s => ({
      ...s,
      isWon: s.stageType === "won",
      isLost: s.stageType === "lost",
    })),
  }));
  res.json({ rows });
});

router.get("/crm/pipelines/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [pipeline] = await db.select().from(crmPipelinesTable)
    .where(and(eq(crmPipelinesTable.id, id), eq(crmPipelinesTable.orgId, orgId)))
    .limit(1);
  if (!pipeline) return notFound(res, "Pipeline");
  const stages = await db.select().from(crmPipelineStagesTable)
    .where(and(eq(crmPipelineStagesTable.pipelineId, id), eq(crmPipelineStagesTable.orgId, orgId)))
    .orderBy(asc(crmPipelineStagesTable.displayOrder));
  res.json({
    ...pipeline,
    stages: stages.map(s => ({ ...s, isWon: s.stageType === "won", isLost: s.stageType === "lost" })),
  });
});

router.post("/crm/pipelines", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const pipelineName = str(body.pipelineName);
  if (!pipelineName) { res.status(400).json({ error: "pipelineName is required", fields: { pipelineName: "Required" } }); return; }
  const userId = req.user?.userId ?? null;
  const branchId = req.user?.branchId ?? null;
  const insert: PipelineInsert = {
    orgId, branchId,
    pipelineName,
    pipelineType: str(body.pipelineType) ?? null,
    isDefault: bool(body.isDefault) ?? false,
    isActive: bool(body.isActive) ?? true,
    createdBy: userId,
  };
  const [inserted] = await db.insert(crmPipelinesTable).values(insert).returning();
  res.status(201).json(inserted);
});

router.put("/crm/pipelines/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};
  const updates: Partial<PipelineInsert> = { updatedAt: nowIso() };
  const pn = str(body.pipelineName); if (pn) updates.pipelineName = pn;
  const pt = str(body.pipelineType); if (pt !== undefined) updates.pipelineType = pt;
  const isd = bool(body.isDefault); if (isd !== undefined && isd !== null) updates.isDefault = isd;
  const isa = bool(body.isActive); if (isa !== undefined && isa !== null) updates.isActive = isa;
  const [updated] = await db.update(crmPipelinesTable).set(updates)
    .where(and(eq(crmPipelinesTable.id, id), eq(crmPipelinesTable.orgId, orgId)))
    .returning();
  if (!updated) return notFound(res, "Pipeline");
  res.json(updated);
});

router.delete("/crm/pipelines/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  // Pipelines have referencing deals/stages, so we deactivate rather than
  // hard-delete. Same shape as a soft-delete from the client's perspective.
  const [updated] = await db.update(crmPipelinesTable)
    .set({ isActive: false, updatedAt: nowIso() })
    .where(and(eq(crmPipelinesTable.id, id), eq(crmPipelinesTable.orgId, orgId)))
    .returning({ id: crmPipelinesTable.id });
  if (!updated) return notFound(res, "Pipeline");
  res.json({ ok: true });
});

router.get("/crm/pipelines/:id/kanban", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [pipeline] = await db.select().from(crmPipelinesTable)
    .where(and(eq(crmPipelinesTable.id, id), eq(crmPipelinesTable.orgId, orgId))).limit(1);
  if (!pipeline) return notFound(res, "Pipeline");

  const stages = await db.select().from(crmPipelineStagesTable)
    .where(and(eq(crmPipelineStagesTable.pipelineId, id), eq(crmPipelineStagesTable.orgId, orgId)))
    .orderBy(asc(crmPipelineStagesTable.displayOrder));

  const deals = await db.select(dealSelect)
    .from(crmDealsTable)
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmDealsTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .leftJoin(crmPipelineStagesTable, and(
      eq(crmPipelineStagesTable.id, crmDealsTable.stageId),
      eq(crmPipelineStagesTable.orgId, orgId),
    ))
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmDealsTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(and(
      eq(crmDealsTable.orgId, orgId),
      eq(crmDealsTable.pipelineId, id),
      isNull(crmDealsTable.deletedAt),
    ))
    .orderBy(desc(crmDealsTable.updatedAt));

  const dealsByStage = new Map<number, typeof deals>();
  for (const d of deals) {
    const arr = dealsByStage.get(d.stageId) ?? [];
    arr.push(d);
    dealsByStage.set(d.stageId, arr);
  }

  res.json({
    pipeline,
    stages: stages.map(s => ({
      ...s,
      isWon: s.stageType === "won",
      isLost: s.stageType === "lost",
      deals: dealsByStage.get(s.id) ?? [],
    })),
  });
});

router.get("/crm/pipelines/:id/stages", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const rows = await db.select().from(crmPipelineStagesTable)
    .where(and(eq(crmPipelineStagesTable.pipelineId, id), eq(crmPipelineStagesTable.orgId, orgId)))
    .orderBy(asc(crmPipelineStagesTable.displayOrder));
  res.json({
    rows: rows.map(s => ({ ...s, isWon: s.stageType === "won", isLost: s.stageType === "lost" })),
  });
});

router.post("/crm/pipelines/:id/stages", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};
  const stageName = str(body.stageName);
  if (!stageName) { res.status(400).json({ error: "stageName is required", fields: { stageName: "Required" } }); return; }
  if (!(await isPipelineInOrg(orgId, id))) return notFound(res, "Pipeline");

  const stageKey = str(body.stageKey) ?? stageName.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 50);
  const displayOrder = num(body.displayOrder) ?? num(body.stageOrder) ?? 99;
  const insert: StageInsert = {
    pipelineId: id,
    orgId,
    stageName,
    stageKey,
    stageType: str(body.stageType) ?? "open",
    probabilityPct: num(body.probabilityPct) ?? num(body.probability) ?? 0,
    displayOrder: displayOrder ?? 99,
    color: str(body.color) ?? "#6B7280",
    expectedDurationDays: num(body.expectedDurationDays) ?? null,
    isActive: bool(body.isActive) ?? true,
    autoCreateTask: bool(body.autoCreateTask) ?? false,
  };
  const [inserted] = await db.insert(crmPipelineStagesTable).values(insert).returning();
  res.status(201).json({
    ...inserted,
    isWon: inserted.stageType === "won",
    isLost: inserted.stageType === "lost",
  });
});

// ===========================================================================
// CAMPAIGNS
// ===========================================================================

router.get("/crm/campaigns", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const search = String(req.query.search ?? "").trim();
  const status = String(req.query.status ?? "").trim();
  const filters: SQL[] = [eq(crmCampaignsTable.orgId, orgId)];
  if (status) filters.push(eq(crmCampaignsTable.status, status));
  if (search) {
    const cl = searchClause(search, [sql`${crmCampaignsTable.campaignName}`]);
    if (cl) filters.push(cl);
  }
  const where = and(...filters);
  const rows = await db.select().from(crmCampaignsTable).where(where)
    .orderBy(desc(crmCampaignsTable.createdAt)).limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() }).from(crmCampaignsTable).where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/campaigns/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [row] = await db.select().from(crmCampaignsTable)
    .where(and(eq(crmCampaignsTable.id, id), eq(crmCampaignsTable.orgId, orgId))).limit(1);
  if (!row) return notFound(res, "Campaign");
  res.json(row);
});

router.post("/crm/campaigns", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const campaignName = str(body.campaignName);
  if (!campaignName) { res.status(400).json({ error: "campaignName is required", fields: { campaignName: "Required" } }); return; }
  const userId = req.user?.userId ?? null;
  const branchId = req.user?.branchId ?? null;
  const insert: CampaignInsert = {
    orgId, branchId,
    campaignName,
    campaignType: str(body.campaignType) ?? str(body.channel) ?? null,
    status: str(body.status) ?? "draft",
    targetAudience: str(body.targetAudience) ?? null,
    targetSegmentId: num(body.targetSegmentId) ?? null,
    startDate: tsValue(body.startDate) ?? null,
    endDate: tsValue(body.endDate) ?? null,
    scheduledAt: tsValue(body.scheduledAt) ?? null,
    budget: decimal(body.budget) ?? null,
    actualSpend: decimal(body.actualSpend) ?? null,
    subjectLine: str(body.subjectLine) ?? str(body.subject) ?? null,
    createdBy: userId,
  };
  const [inserted] = await db.insert(crmCampaignsTable).values(insert).returning();
  res.status(201).json(inserted);
});

router.put("/crm/campaigns/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};
  const updates: Partial<CampaignInsert> = { updatedAt: nowIso() };
  const cn = str(body.campaignName); if (cn) updates.campaignName = cn;
  const ct = str(body.campaignType) ?? str(body.channel); if (ct !== undefined) updates.campaignType = ct;
  const st = str(body.status); if (st) updates.status = st;
  const ta = str(body.targetAudience); if (ta !== undefined) updates.targetAudience = ta;
  const tsId = num(body.targetSegmentId); if (tsId !== undefined) updates.targetSegmentId = tsId;
  const sd = tsValue(body.startDate); if (sd !== undefined) updates.startDate = sd;
  const ed = tsValue(body.endDate); if (ed !== undefined) updates.endDate = ed;
  const sa = tsValue(body.scheduledAt); if (sa !== undefined) updates.scheduledAt = sa;
  const bg = decimal(body.budget); if (bg !== undefined) updates.budget = bg;
  const ac = decimal(body.actualSpend); if (ac !== undefined) updates.actualSpend = ac;
  const sub = str(body.subjectLine) ?? str(body.subject); if (sub !== undefined) updates.subjectLine = sub;
  const [updated] = await db.update(crmCampaignsTable).set(updates)
    .where(and(eq(crmCampaignsTable.id, id), eq(crmCampaignsTable.orgId, orgId))).returning();
  if (!updated) return notFound(res, "Campaign");
  res.json(updated);
});

router.delete("/crm/campaigns/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  // Campaigns may have already-sent recipient rows referencing them, so we
  // soft-delete via status change rather than hard-deleting history.
  const [updated] = await db.update(crmCampaignsTable)
    .set({ status: "cancelled", updatedAt: nowIso() })
    .where(and(eq(crmCampaignsTable.id, id), eq(crmCampaignsTable.orgId, orgId)))
    .returning({ id: crmCampaignsTable.id });
  if (!updated) return notFound(res, "Campaign");
  res.json({ ok: true });
});

router.post("/crm/campaigns/:id/launch", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [updated] = await db.update(crmCampaignsTable)
    .set({ status: "active", scheduledAt: nowIso(), updatedAt: nowIso() })
    .where(and(eq(crmCampaignsTable.id, id), eq(crmCampaignsTable.orgId, orgId))).returning();
  if (!updated) return notFound(res, "Campaign");
  res.json(updated);
});

router.post("/crm/campaigns/:id/pause", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [updated] = await db.update(crmCampaignsTable)
    .set({ status: "paused", updatedAt: nowIso() })
    .where(and(eq(crmCampaignsTable.id, id), eq(crmCampaignsTable.orgId, orgId))).returning();
  if (!updated) return notFound(res, "Campaign");
  res.json(updated);
});

router.get("/crm/campaigns/:id/stats", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [row] = await db.select().from(crmCampaignsTable)
    .where(and(eq(crmCampaignsTable.id, id), eq(crmCampaignsTable.orgId, orgId))).limit(1);
  if (!row) return notFound(res, "Campaign");
  res.json(row);
});

router.get("/crm/campaigns/:id/recipients", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const { limit, offset } = parseLimitOffset(req);
  const where = and(eq(crmCampaignRecipientsTable.orgId, orgId), eq(crmCampaignRecipientsTable.campaignId, id));
  const rows = await db.select({
    id: crmCampaignRecipientsTable.id,
    campaignId: crmCampaignRecipientsTable.campaignId,
    leadId: crmCampaignRecipientsTable.leadId,
    contactId: crmCampaignRecipientsTable.contactId,
    recipientName: sql<string | null>`COALESCE(${crmContactsTable.fullName}, ${crmLeadsTable.leadName})`,
    email: crmCampaignRecipientsTable.email,
    phone: crmCampaignRecipientsTable.phone,
    deliveryStatus: crmCampaignRecipientsTable.status,
    sentAt: crmCampaignRecipientsTable.sentAt,
    openedAt: crmCampaignRecipientsTable.openedAt,
    clickedAt: crmCampaignRecipientsTable.clickedAt,
    bouncedAt: sql<Date | null>`NULL`,
    errorMessage: crmCampaignRecipientsTable.bounceReason,
  })
    .from(crmCampaignRecipientsTable)
    .leftJoin(crmContactsTable, and(
      eq(crmContactsTable.id, crmCampaignRecipientsTable.contactId),
      eq(crmContactsTable.orgId, orgId),
    ))
    .leftJoin(crmLeadsTable, and(
      eq(crmLeadsTable.id, crmCampaignRecipientsTable.leadId),
      eq(crmLeadsTable.orgId, orgId),
    ))
    .where(where).orderBy(desc(crmCampaignRecipientsTable.createdAt))
    .limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() })
    .from(crmCampaignRecipientsTable).where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

// ===========================================================================
// PROPOSALS
// ===========================================================================

const proposalSelect = {
  id: crmProposalsTable.id,
  proposalNumber: crmProposalsTable.proposalNumber,
  proposalTitle: crmProposalsTable.proposalTitle,
  accountId: crmProposalsTable.accountId,
  accountName: crmAccountsTable.accountName,
  dealId: crmProposalsTable.dealId,
  dealName: crmDealsTable.dealName,
  proposalStatus: crmProposalsTable.proposalStatus,
  versionNumber: crmProposalsTable.versionNumber,
  validUntil: crmProposalsTable.validUntil,
  subtotal: crmProposalsTable.subtotal,
  taxAmount: crmProposalsTable.taxAmount,
  discountAmount: crmProposalsTable.discountAmount,
  discountPct: crmProposalsTable.discountPct,
  totalAmount: crmProposalsTable.totalAmount,
  monthlyRecurring: crmProposalsTable.monthlyRecurring,
  annualRecurring: crmProposalsTable.annualRecurring,
  setupFee: crmProposalsTable.setupFee,
  publicToken: crmProposalsTable.publicLinkToken,
  publicLink: crmProposalsTable.publicLink,
  pdfUrl: crmProposalsTable.pdfUrl,
  sentAt: crmProposalsTable.sentAt,
  viewedAt: crmProposalsTable.viewedAt,
  acceptedAt: crmProposalsTable.acceptedAt,
  rejectedAt: crmProposalsTable.rejectedAt,
  createdAt: crmProposalsTable.createdAt,
} as const;

router.get("/crm/proposals", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const search = String(req.query.search ?? "").trim();
  const status = String(req.query.status ?? "").trim();
  const filters: SQL[] = [eq(crmProposalsTable.orgId, orgId)];
  if (status) filters.push(eq(crmProposalsTable.proposalStatus, status));
  if (search) {
    const cl = searchClause(search, [
      sql`${crmProposalsTable.proposalTitle}`,
      sql`${crmProposalsTable.proposalNumber}`,
      sql`${crmAccountsTable.accountName}`,
    ]);
    if (cl) filters.push(cl);
  }
  const where = and(...filters);
  const rows = await db.select(proposalSelect)
    .from(crmProposalsTable)
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmProposalsTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .leftJoin(crmDealsTable, and(
      eq(crmDealsTable.id, crmProposalsTable.dealId),
      eq(crmDealsTable.orgId, orgId),
    ))
    .where(where).orderBy(desc(crmProposalsTable.createdAt))
    .limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() })
    .from(crmProposalsTable)
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmProposalsTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/proposals/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [row] = await db.select(proposalSelect)
    .from(crmProposalsTable)
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmProposalsTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .leftJoin(crmDealsTable, and(
      eq(crmDealsTable.id, crmProposalsTable.dealId),
      eq(crmDealsTable.orgId, orgId),
    ))
    .where(and(eq(crmProposalsTable.id, id), eq(crmProposalsTable.orgId, orgId)))
    .limit(1);
  if (!row) return notFound(res, "Proposal");
  const lineItems = await db.select({
    id: crmProposalLineItemsTable.id,
    itemName: crmProposalLineItemsTable.itemName,
    description: crmProposalLineItemsTable.description,
    quantity: crmProposalLineItemsTable.quantity,
    unitPrice: crmProposalLineItemsTable.unitPrice,
    discountPercent: crmProposalLineItemsTable.discountPct,
    total: crmProposalLineItemsTable.totalPrice,
  })
    .from(crmProposalLineItemsTable)
    .where(and(eq(crmProposalLineItemsTable.proposalId, id), eq(crmProposalLineItemsTable.orgId, orgId)))
    .orderBy(asc(crmProposalLineItemsTable.displayOrder), asc(crmProposalLineItemsTable.id));
  res.json({ ...row, lineItems });
});

function buildLineItemRow(
  proposalId: number,
  orgId: number,
  li: ProposalLineItemInput,
  idx: number,
): ProposalLineInsert {
  return {
    proposalId,
    orgId,
    itemName: String(li.itemName ?? `Item ${idx + 1}`),
    description: str(li.description) ?? null,
    quantity: decimal(li.quantity) ?? "1",
    unitPrice: decimal(li.unitPrice) ?? null,
    discountPct: decimal(li.discountPercent) ?? "0",
    totalPrice: decimal(li.total) ?? null,
    displayOrder: idx + 1,
  };
}

router.post("/crm/proposals", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const accountId = parseId(body.accountId);
  if (!accountId) { res.status(400).json({ error: "accountId is required", fields: { accountId: "Required" } }); return; }
  if (!(await isAccountInOrg(orgId, accountId))) {
    res.status(400).json({ error: "Invalid accountId: account not in this organisation", fields: { accountId: "Invalid" } });
    return;
  }
  const dealId = num(body.dealId) ?? null;
  if (!(await validateOptionalFk(res, "dealId", dealId, id => isDealInOrg(orgId, id)))) return;

  const userId = req.user?.userId ?? null;
  const branchId = req.user?.branchId ?? null;

  const insert: ProposalInsert = {
    orgId, branchId,
    proposalNumber: str(body.proposalNumber) ?? generateNumber("PR"),
    accountId,
    dealId,
    proposalTitle: str(body.proposalTitle) ?? str(body.title) ?? null,
    proposalStatus: str(body.proposalStatus) ?? str(body.status) ?? "draft",
    versionNumber: num(body.versionNumber) ?? 1,
    validUntil: dateStr(body.validUntil) ?? null,
    subtotal: decimal(body.subtotal) ?? null,
    discountPct: decimal(body.discountPct) ?? null,
    discountAmount: decimal(body.discountAmount) ?? null,
    taxAmount: decimal(body.taxAmount) ?? null,
    totalAmount: decimal(body.totalAmount) ?? null,
    monthlyRecurring: decimal(body.monthlyRecurring) ?? null,
    annualRecurring: decimal(body.annualRecurring) ?? null,
    setupFee: decimal(body.setupFee) ?? null,
    createdBy: userId,
    updatedBy: userId,
  };
  const [inserted] = await db.insert(crmProposalsTable).values(insert).returning();

  if (Array.isArray(body.lineItems) && body.lineItems.length > 0) {
    await db.insert(crmProposalLineItemsTable).values(
      (body.lineItems as ProposalLineItemInput[]).map((li, idx) =>
        buildLineItemRow(inserted.id, orgId, li, idx),
      ),
    );
  }
  res.status(201).json(inserted);
});

router.put("/crm/proposals/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};
  const userId = req.user?.userId ?? null;

  const dealId = num(body.dealId);
  if (dealId !== undefined && dealId !== null) {
    if (!(await isDealInOrg(orgId, dealId))) {
      res.status(400).json({ error: "Invalid dealId: deal not in this organisation", fields: { dealId: "Invalid" } });
      return;
    }
  }

  const updates: Partial<ProposalInsert> = { updatedBy: userId, updatedAt: nowIso() };
  const pt = str(body.proposalTitle) ?? str(body.title); if (pt !== undefined) updates.proposalTitle = pt;
  const ps = str(body.proposalStatus) ?? str(body.status); if (ps) updates.proposalStatus = ps;
  if (dealId !== undefined) updates.dealId = dealId;
  const vu = dateStr(body.validUntil); if (vu !== undefined) updates.validUntil = vu;
  const sub = decimal(body.subtotal); if (sub !== undefined) updates.subtotal = sub;
  const dpc = decimal(body.discountPct); if (dpc !== undefined) updates.discountPct = dpc;
  const da = decimal(body.discountAmount); if (da !== undefined) updates.discountAmount = da;
  const ta = decimal(body.taxAmount); if (ta !== undefined) updates.taxAmount = ta;
  const tot = decimal(body.totalAmount); if (tot !== undefined) updates.totalAmount = tot;
  const mr = decimal(body.monthlyRecurring); if (mr !== undefined) updates.monthlyRecurring = mr;
  const ar = decimal(body.annualRecurring); if (ar !== undefined) updates.annualRecurring = ar;
  const sf = decimal(body.setupFee); if (sf !== undefined) updates.setupFee = sf;
  const [updated] = await db.update(crmProposalsTable).set(updates)
    .where(and(eq(crmProposalsTable.id, id), eq(crmProposalsTable.orgId, orgId))).returning();
  if (!updated) return notFound(res, "Proposal");

  if (Array.isArray(body.lineItems)) {
    await db.delete(crmProposalLineItemsTable)
      .where(and(eq(crmProposalLineItemsTable.proposalId, id), eq(crmProposalLineItemsTable.orgId, orgId)));
    if (body.lineItems.length > 0) {
      await db.insert(crmProposalLineItemsTable).values(
        (body.lineItems as ProposalLineItemInput[]).map((li, idx) =>
          buildLineItemRow(id, orgId, li, idx),
        ),
      );
    }
  }
  res.json(updated);
});

router.delete("/crm/proposals/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [updated] = await db.update(crmProposalsTable)
    .set({ proposalStatus: "cancelled", updatedAt: nowIso() })
    .where(and(eq(crmProposalsTable.id, id), eq(crmProposalsTable.orgId, orgId)))
    .returning({ id: crmProposalsTable.id });
  if (!updated) return notFound(res, "Proposal");
  res.json({ ok: true });
});

router.post("/crm/proposals/:id/send", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [updated] = await db.update(crmProposalsTable)
    .set({ proposalStatus: "sent", sentAt: nowIso(), updatedAt: nowIso() })
    .where(and(eq(crmProposalsTable.id, id), eq(crmProposalsTable.orgId, orgId))).returning();
  if (!updated) return notFound(res, "Proposal");
  res.json(updated);
});

router.post("/crm/proposals/:id/accept", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [updated] = await db.update(crmProposalsTable)
    .set({ proposalStatus: "accepted", acceptedAt: nowIso(), updatedAt: nowIso() })
    .where(and(eq(crmProposalsTable.id, id), eq(crmProposalsTable.orgId, orgId))).returning();
  if (!updated) return notFound(res, "Proposal");
  res.json(updated);
});

router.post("/crm/proposals/:id/reject", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [updated] = await db.update(crmProposalsTable)
    .set({ proposalStatus: "rejected", rejectedAt: nowIso(), updatedAt: nowIso() })
    .where(and(eq(crmProposalsTable.id, id), eq(crmProposalsTable.orgId, orgId))).returning();
  if (!updated) return notFound(res, "Proposal");
  res.json(updated);
});

// ===========================================================================
// ONBOARDINGS
// ===========================================================================

router.get("/crm/onboardings", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const search = String(req.query.search ?? "").trim();
  const status = String(req.query.status ?? "").trim();
  const filters: SQL[] = [eq(crmOnboardingsTable.orgId, orgId)];
  if (status) filters.push(eq(crmOnboardingsTable.onboardingStatus, status));
  if (search) {
    const cl = searchClause(search, [
      sql`${crmOnboardingsTable.onboardingNumber}`,
      sql`${crmAccountsTable.accountName}`,
    ]);
    if (cl) filters.push(cl);
  }
  const where = and(...filters);
  const rows = await db.select({
    id: crmOnboardingsTable.id,
    onboardingNumber: crmOnboardingsTable.onboardingNumber,
    dealId: crmOnboardingsTable.dealId,
    accountId: crmOnboardingsTable.accountId,
    accountName: crmAccountsTable.accountName,
    primaryContactId: crmOnboardingsTable.primaryContactId,
    onboardingStatus: crmOnboardingsTable.onboardingStatus,
    currentPhase: crmOnboardingsTable.currentPhase,
    overallProgressPct: crmOnboardingsTable.overallProgressPct,
    kickoffDate: crmOnboardingsTable.kickoffDate,
    targetGoliveDate: crmOnboardingsTable.targetGoliveDate,
    actualGoliveDate: crmOnboardingsTable.actualGoliveDate,
    handoverDate: crmOnboardingsTable.handoverDate,
    assignedTo: crmOnboardingsTable.assignedTo,
    assignedToName: authUsersTable.fullName,
    slaDays: crmOnboardingsTable.slaDays,
    isDelayed: crmOnboardingsTable.isDelayed,
    delayReason: crmOnboardingsTable.delayReason,
    notes: crmOnboardingsTable.notes,
    createdAt: crmOnboardingsTable.createdAt,
  })
    .from(crmOnboardingsTable)
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmOnboardingsTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmOnboardingsTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(where).orderBy(desc(crmOnboardingsTable.createdAt))
    .limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() })
    .from(crmOnboardingsTable)
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmOnboardingsTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/onboardings/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [row] = await db.select({
    id: crmOnboardingsTable.id,
    onboardingNumber: crmOnboardingsTable.onboardingNumber,
    dealId: crmOnboardingsTable.dealId,
    accountId: crmOnboardingsTable.accountId,
    accountName: crmAccountsTable.accountName,
    primaryContactId: crmOnboardingsTable.primaryContactId,
    onboardingStatus: crmOnboardingsTable.onboardingStatus,
    currentPhase: crmOnboardingsTable.currentPhase,
    overallProgressPct: crmOnboardingsTable.overallProgressPct,
    kickoffDate: crmOnboardingsTable.kickoffDate,
    targetGoliveDate: crmOnboardingsTable.targetGoliveDate,
    actualGoliveDate: crmOnboardingsTable.actualGoliveDate,
    handoverDate: crmOnboardingsTable.handoverDate,
    assignedTo: crmOnboardingsTable.assignedTo,
    assignedToName: authUsersTable.fullName,
    slaDays: crmOnboardingsTable.slaDays,
    isDelayed: crmOnboardingsTable.isDelayed,
    delayReason: crmOnboardingsTable.delayReason,
    notes: crmOnboardingsTable.notes,
    createdAt: crmOnboardingsTable.createdAt,
  })
    .from(crmOnboardingsTable)
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmOnboardingsTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmOnboardingsTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(and(eq(crmOnboardingsTable.id, id), eq(crmOnboardingsTable.orgId, orgId))).limit(1);
  if (!row) return notFound(res, "Onboarding");
  res.json(row);
});

router.post("/crm/onboardings", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const accountId = parseId(body.accountId);
  if (!accountId) { res.status(400).json({ error: "accountId is required", fields: { accountId: "Required" } }); return; }
  if (!(await isAccountInOrg(orgId, accountId))) {
    res.status(400).json({ error: "Invalid accountId: account not in this organisation", fields: { accountId: "Invalid" } });
    return;
  }
  const dealId = num(body.dealId) ?? null;
  if (!(await validateOptionalFk(res, "dealId", dealId, id => isDealInOrg(orgId, id)))) return;
  const primaryContactId = num(body.primaryContactId) ?? null;
  if (!(await validateOptionalFk(res, "primaryContactId", primaryContactId, id => isContactInOrg(orgId, id)))) return;
  const assignedTo = num(body.assignedTo) ?? num(body.ownerId) ?? null;
  if (!(await validateOptionalFk(res, "assignedTo", assignedTo, id => isUserInOrg(orgId, id)))) return;

  const userId = req.user?.userId ?? null;
  const branchId = req.user?.branchId ?? null;
  const insert: OnboardingInsert = {
    orgId, branchId,
    onboardingNumber: str(body.onboardingNumber) ?? generateNumber("OB"),
    dealId,
    accountId,
    primaryContactId,
    onboardingStatus: str(body.onboardingStatus) ?? str(body.status) ?? "not_started",
    currentPhase: str(body.currentPhase) ?? null,
    overallProgressPct: num(body.overallProgressPct) ?? num(body.progressPercent) ?? 0,
    kickoffDate: dateStr(body.kickoffDate) ?? null,
    targetGoliveDate: dateStr(body.targetGoliveDate) ?? dateStr(body.targetGoLive) ?? null,
    assignedTo,
    slaDays: num(body.slaDays) ?? 30,
    notes: str(body.notes) ?? null,
    createdBy: userId,
  };
  const [inserted] = await db.insert(crmOnboardingsTable).values(insert).returning();
  res.status(201).json(inserted);
});

router.put("/crm/onboardings/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};

  const assignedTo = num(body.assignedTo) ?? num(body.ownerId);
  if (assignedTo !== undefined && assignedTo !== null) {
    if (!(await isUserInOrg(orgId, assignedTo))) {
      res.status(400).json({ error: "Invalid assignedTo: user not in this organisation", fields: { assignedTo: "Invalid" } });
      return;
    }
  }
  const primaryContactId = num(body.primaryContactId);
  if (primaryContactId !== undefined && primaryContactId !== null) {
    if (!(await isContactInOrg(orgId, primaryContactId))) {
      res.status(400).json({ error: "Invalid primaryContactId", fields: { primaryContactId: "Invalid" } });
      return;
    }
  }

  const updates: Partial<OnboardingInsert> = { updatedAt: nowIso() };
  const ost = str(body.onboardingStatus) ?? str(body.status); if (ost) updates.onboardingStatus = ost;
  const cp = str(body.currentPhase); if (cp !== undefined) updates.currentPhase = cp;
  const op = num(body.overallProgressPct) ?? num(body.progressPercent); if (op !== undefined) updates.overallProgressPct = op;
  const kd = dateStr(body.kickoffDate); if (kd !== undefined) updates.kickoffDate = kd;
  const tg = dateStr(body.targetGoliveDate) ?? dateStr(body.targetGoLive); if (tg !== undefined) updates.targetGoliveDate = tg;
  const ag = dateStr(body.actualGoliveDate) ?? dateStr(body.actualGoLive); if (ag !== undefined) updates.actualGoliveDate = ag;
  const hd = dateStr(body.handoverDate); if (hd !== undefined) updates.handoverDate = hd;
  if (assignedTo !== undefined) updates.assignedTo = assignedTo;
  const sl = num(body.slaDays); if (sl !== undefined) updates.slaDays = sl;
  const isd = bool(body.isDelayed); if (isd !== undefined && isd !== null) updates.isDelayed = isd;
  const dr = str(body.delayReason); if (dr !== undefined) updates.delayReason = dr;
  const nt = str(body.notes); if (nt !== undefined) updates.notes = nt;
  if (primaryContactId !== undefined) updates.primaryContactId = primaryContactId;

  const [updated] = await db.update(crmOnboardingsTable).set(updates)
    .where(and(eq(crmOnboardingsTable.id, id), eq(crmOnboardingsTable.orgId, orgId))).returning();
  if (!updated) return notFound(res, "Onboarding");
  res.json(updated);
});

router.delete("/crm/onboardings/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [updated] = await db.update(crmOnboardingsTable)
    .set({ onboardingStatus: "cancelled", updatedAt: nowIso() })
    .where(and(eq(crmOnboardingsTable.id, id), eq(crmOnboardingsTable.orgId, orgId)))
    .returning({ id: crmOnboardingsTable.id });
  if (!updated) return notFound(res, "Onboarding");
  res.json({ ok: true });
});

router.get("/crm/onboardings/:id/tasks", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const rows = await db.select({
    id: crmOnboardingTasksTable.id,
    onboardingId: crmOnboardingTasksTable.onboardingId,
    taskTitle: crmOnboardingTasksTable.taskTitle,
    description: crmOnboardingTasksTable.taskDescription,
    phase: crmOnboardingTasksTable.phase,
    displayOrder: crmOnboardingTasksTable.displayOrder,
    isMandatory: crmOnboardingTasksTable.isMandatory,
    clientActionRequired: crmOnboardingTasksTable.clientActionRequired,
    status: crmOnboardingTasksTable.status,
    assignedTo: crmOnboardingTasksTable.assignedTo,
    assignedToName: authUsersTable.fullName,
    dueDate: crmOnboardingTasksTable.dueDate,
    completedAt: crmOnboardingTasksTable.completedAt,
  })
    .from(crmOnboardingTasksTable)
    .leftJoin(authUsersTable, and(
      eq(authUsersTable.id, crmOnboardingTasksTable.assignedTo),
      or(eq(authUsersTable.orgId, orgId), isNull(authUsersTable.orgId)),
    ))
    .where(and(eq(crmOnboardingTasksTable.orgId, orgId), eq(crmOnboardingTasksTable.onboardingId, id)))
    .orderBy(asc(crmOnboardingTasksTable.displayOrder), asc(crmOnboardingTasksTable.id));
  res.json({ rows });
});

router.post("/crm/onboardings/:id/tasks", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};
  const taskTitle = str(body.taskTitle) ?? str(body.taskName);
  if (!taskTitle) {
    res.status(400).json({ error: "taskTitle is required", fields: { taskTitle: "Required" } });
    return;
  }
  const [parent] = await db.select({ id: crmOnboardingsTable.id })
    .from(crmOnboardingsTable)
    .where(and(eq(crmOnboardingsTable.id, id), eq(crmOnboardingsTable.orgId, orgId)))
    .limit(1);
  if (!parent) return notFound(res, "Onboarding");

  const assignedTo = num(body.assignedTo) ?? null;
  if (!(await validateOptionalFk(res, "assignedTo", assignedTo, uid => isUserInOrg(orgId, uid)))) return;

  const insert: OnboardingTaskInsert = {
    orgId,
    onboardingId: id,
    taskTitle,
    taskDescription: str(body.description) ?? null,
    phase: str(body.phase) ?? null,
    isMandatory: bool(body.isMandatory) ?? true,
    displayOrder: num(body.displayOrder) ?? num(body.taskOrder) ?? 99,
    status: str(body.status) ?? "pending",
    assignedTo,
    dueDate: dateStr(body.dueDate) ?? null,
    clientActionRequired: bool(body.clientActionRequired) ?? false,
    notes: str(body.notes) ?? null,
  };
  const [inserted] = await db.insert(crmOnboardingTasksTable).values(insert).returning();
  res.status(201).json(inserted);
});

router.delete("/crm/onboardings/:id/tasks/:taskId", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const taskId = parseId(req.params.taskId); if (!taskId) return badId(res, "taskId");
  const [deleted] = await db.delete(crmOnboardingTasksTable)
    .where(and(
      eq(crmOnboardingTasksTable.id, taskId),
      eq(crmOnboardingTasksTable.onboardingId, id),
      eq(crmOnboardingTasksTable.orgId, orgId),
    ))
    .returning({ id: crmOnboardingTasksTable.id });
  if (!deleted) return notFound(res, "Task");
  // Recompute progress after deletion so the parent onboarding stays in sync.
  try {
    const tasks = await db.select({
      total: count(),
      done: sql<number>`SUM(CASE WHEN ${crmOnboardingTasksTable.status} = 'completed' THEN 1 ELSE 0 END)::int`,
    })
      .from(crmOnboardingTasksTable)
      .where(and(eq(crmOnboardingTasksTable.onboardingId, id), eq(crmOnboardingTasksTable.orgId, orgId)));
    const totalT = Number(tasks[0]?.total ?? 0);
    const doneT = Number(tasks[0]?.done ?? 0);
    const pct = totalT === 0 ? 0 : Math.round((doneT / totalT) * 100);
    const newStatus = totalT === 0 ? "not_started" : (pct === 100 ? "completed" : (pct > 0 ? "in_progress" : "not_started"));
    await db.update(crmOnboardingsTable)
      .set({ overallProgressPct: pct, onboardingStatus: newStatus, updatedAt: nowIso() })
      .where(and(eq(crmOnboardingsTable.id, id), eq(crmOnboardingsTable.orgId, orgId)));
  } catch (err) {
    logger.warn({ err, onboardingId: id }, "[CRM] Onboarding progress recompute failed after task delete");
  }
  res.json({ ok: true });
});

router.put("/crm/onboardings/:id/tasks/:taskId", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const taskId = parseId(req.params.taskId); if (!taskId) return badId(res, "taskId");
  const body = req.body ?? {};
  const userId = req.user?.userId ?? null;

  const assignedTo = num(body.assignedTo);
  if (assignedTo !== undefined && assignedTo !== null) {
    if (!(await isUserInOrg(orgId, assignedTo))) {
      res.status(400).json({ error: "Invalid assignedTo: user not in this organisation", fields: { assignedTo: "Invalid" } });
      return;
    }
  }

  const updates: Partial<OnboardingTaskInsert> = {};
  const tt = str(body.taskTitle) ?? str(body.taskName); if (tt) updates.taskTitle = tt;
  const td = str(body.description); if (td !== undefined) updates.taskDescription = td;
  const ph = str(body.phase); if (ph !== undefined) updates.phase = ph;
  const ord = num(body.displayOrder) ?? num(body.taskOrder); if (ord !== undefined && ord !== null) updates.displayOrder = ord;
  const im = bool(body.isMandatory); if (im !== undefined && im !== null) updates.isMandatory = im;
  const ca = bool(body.clientActionRequired); if (ca !== undefined && ca !== null) updates.clientActionRequired = ca;
  const stt = str(body.status); if (stt) updates.status = stt;
  if (assignedTo !== undefined) updates.assignedTo = assignedTo;
  const dd = dateStr(body.dueDate); if (dd !== undefined) updates.dueDate = dd;
  if (str(body.status) === "completed") {
    updates.completedAt = nowIso();
    updates.completedBy = userId;
  }

  const [updated] = await db.update(crmOnboardingTasksTable).set(updates)
    .where(and(
      eq(crmOnboardingTasksTable.id, taskId),
      eq(crmOnboardingTasksTable.onboardingId, id),
      eq(crmOnboardingTasksTable.orgId, orgId),
    )).returning();
  if (!updated) return notFound(res, "Task");

  try {
    const tasks = await db.select({
      total: count(),
      done: sql<number>`SUM(CASE WHEN ${crmOnboardingTasksTable.status} = 'completed' THEN 1 ELSE 0 END)::int`,
    })
      .from(crmOnboardingTasksTable)
      .where(and(eq(crmOnboardingTasksTable.onboardingId, id), eq(crmOnboardingTasksTable.orgId, orgId)));
    const totalT = Number(tasks[0]?.total ?? 0);
    const doneT = Number(tasks[0]?.done ?? 0);
    if (totalT > 0) {
      const pct = Math.round((doneT / totalT) * 100);
      const newStatus = pct === 100 ? "completed" : (pct > 0 ? "in_progress" : "not_started");
      await db.update(crmOnboardingsTable)
        .set({ overallProgressPct: pct, onboardingStatus: newStatus, updatedAt: nowIso() })
        .where(and(eq(crmOnboardingsTable.id, id), eq(crmOnboardingsTable.orgId, orgId)));
    }
  } catch (err) {
    logger.warn({ err, onboardingId: id }, "[CRM] Onboarding progress recompute failed");
  }
  res.json(updated);
});

// ===========================================================================
// PARTNERS
// ===========================================================================

router.get("/crm/partners", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const search = String(req.query.search ?? "").trim();
  const status = String(req.query.status ?? "").trim();
  const filters: SQL[] = [eq(crmPartnersTable.orgId, orgId)];
  if (status) filters.push(eq(crmPartnersTable.partnerStatus, status));
  if (search) {
    const cl = searchClause(search, [
      sql`${crmPartnersTable.partnerName}`,
      sql`${crmPartnersTable.contactName}`,
      sql`${crmPartnersTable.email}`,
    ]);
    if (cl) filters.push(cl);
  }
  const where = and(...filters);
  const rows = await db.select().from(crmPartnersTable)
    .where(where).orderBy(desc(crmPartnersTable.createdAt))
    .limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() }).from(crmPartnersTable).where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/partners/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [row] = await db.select().from(crmPartnersTable)
    .where(and(eq(crmPartnersTable.id, id), eq(crmPartnersTable.orgId, orgId))).limit(1);
  if (!row) return notFound(res, "Partner");
  res.json(row);
});

router.post("/crm/partners", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const partnerName = str(body.partnerName);
  if (!partnerName) { res.status(400).json({ error: "partnerName is required", fields: { partnerName: "Required" } }); return; }
  const userId = req.user?.userId ?? null;
  const branchId = req.user?.branchId ?? null;
  const insert: PartnerInsert = {
    orgId, branchId,
    partnerNumber: str(body.partnerNumber) ?? generateNumber("PT"),
    partnerName,
    partnerType: str(body.partnerType) ?? null,
    partnerStatus: str(body.partnerStatus) ?? str(body.status) ?? "active",
    contactName: str(body.contactName) ?? null,
    email: str(body.email) ?? null,
    phone: str(body.phone) ?? null,
    whatsapp: str(body.whatsapp) ?? null,
    city: str(body.city) ?? null,
    state: str(body.state) ?? null,
    commissionType: str(body.commissionType) ?? null,
    commissionPct: decimal(body.commissionPct) ?? decimal(body.commissionPercent) ?? null,
    commissionFixed: decimal(body.commissionFixed) ?? null,
    commissionOn: str(body.commissionOn) ?? null,
    createdBy: userId,
  };
  const [inserted] = await db.insert(crmPartnersTable).values(insert).returning();
  res.status(201).json(inserted);
});

router.put("/crm/partners/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};
  const updates: Partial<PartnerInsert> = { updatedAt: nowIso() };
  const pn = str(body.partnerName); if (pn) updates.partnerName = pn;
  const pt = str(body.partnerType); if (pt !== undefined) updates.partnerType = pt;
  const ps = str(body.partnerStatus) ?? str(body.status); if (ps) updates.partnerStatus = ps;
  const cn = str(body.contactName); if (cn !== undefined) updates.contactName = cn;
  const em = str(body.email); if (em !== undefined) updates.email = em;
  const ph = str(body.phone); if (ph !== undefined) updates.phone = ph;
  const wa = str(body.whatsapp); if (wa !== undefined) updates.whatsapp = wa;
  const ct = str(body.city); if (ct !== undefined) updates.city = ct;
  const st = str(body.state); if (st !== undefined) updates.state = st;
  const cmt = str(body.commissionType); if (cmt !== undefined) updates.commissionType = cmt;
  const cp = decimal(body.commissionPct) ?? decimal(body.commissionPercent); if (cp !== undefined) updates.commissionPct = cp;
  const cf = decimal(body.commissionFixed); if (cf !== undefined) updates.commissionFixed = cf;
  const co = str(body.commissionOn); if (co !== undefined) updates.commissionOn = co;
  const [updated] = await db.update(crmPartnersTable).set(updates)
    .where(and(eq(crmPartnersTable.id, id), eq(crmPartnersTable.orgId, orgId))).returning();
  if (!updated) return notFound(res, "Partner");
  res.json(updated);
});

router.delete("/crm/partners/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const [updated] = await db.update(crmPartnersTable)
    .set({ partnerStatus: "inactive", updatedAt: nowIso() })
    .where(and(eq(crmPartnersTable.id, id), eq(crmPartnersTable.orgId, orgId)))
    .returning({ id: crmPartnersTable.id });
  if (!updated) return notFound(res, "Partner");
  res.json({ ok: true });
});

router.get("/crm/partners/:id/referrals", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const { limit, offset } = parseLimitOffset(req);
  const where = and(eq(crmPartnerReferralsTable.orgId, orgId), eq(crmPartnerReferralsTable.partnerId, id));
  const rows = await db.select({
    id: crmPartnerReferralsTable.id,
    partnerId: crmPartnerReferralsTable.partnerId,
    leadId: crmPartnerReferralsTable.leadId,
    leadName: crmLeadsTable.leadName,
    accountId: crmPartnerReferralsTable.accountId,
    accountName: crmAccountsTable.accountName,
    dealId: crmPartnerReferralsTable.dealId,
    dealName: crmDealsTable.dealName,
    referralName: sql<string | null>`COALESCE(${crmLeadsTable.leadName}, ${crmAccountsTable.accountName})`,
    contactName: crmLeadsTable.leadName,
    companyName: sql<string | null>`COALESCE(${crmLeadsTable.companyName}, ${crmAccountsTable.accountName})`,
    referralDate: crmPartnerReferralsTable.referralDate,
    referralStatus: crmPartnerReferralsTable.referralStatus,
    notes: crmPartnerReferralsTable.notes,
    commissionAmount: crmPartnerReferralsTable.commissionAmount,
    commissionPaid: sql<boolean>`(${crmPartnerReferralsTable.commissionStatus} = 'paid')`,
    createdAt: crmPartnerReferralsTable.createdAt,
  })
    .from(crmPartnerReferralsTable)
    .leftJoin(crmLeadsTable, and(
      eq(crmLeadsTable.id, crmPartnerReferralsTable.leadId),
      eq(crmLeadsTable.orgId, orgId),
    ))
    .leftJoin(crmAccountsTable, and(
      eq(crmAccountsTable.id, crmPartnerReferralsTable.accountId),
      eq(crmAccountsTable.orgId, orgId),
    ))
    .leftJoin(crmDealsTable, and(
      eq(crmDealsTable.id, crmPartnerReferralsTable.dealId),
      eq(crmDealsTable.orgId, orgId),
    ))
    .where(where).orderBy(desc(crmPartnerReferralsTable.createdAt))
    .limit(limit).offset(offset);
  const [{ value: total }] = await db.select({ value: count() })
    .from(crmPartnerReferralsTable).where(where);
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.post("/crm/partners/:id/referrals", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const body = req.body ?? {};

  const [partner] = await db.select({ id: crmPartnersTable.id })
    .from(crmPartnersTable)
    .where(and(eq(crmPartnersTable.id, id), eq(crmPartnersTable.orgId, orgId)))
    .limit(1);
  if (!partner) return notFound(res, "Partner");

  const leadId = num(body.leadId) ?? null;
  const accountId = num(body.accountId) ?? null;
  const dealId = num(body.dealId) ?? null;
  if (!(await validateOptionalFk(res, "leadId", leadId, lid => isLeadInOrg(orgId, lid)))) return;
  if (!(await validateOptionalFk(res, "accountId", accountId, aid => isAccountInOrg(orgId, aid)))) return;
  if (!(await validateOptionalFk(res, "dealId", dealId, did => isDealInOrg(orgId, did)))) return;

  const userId = req.user?.userId ?? null;
  const branchId = req.user?.branchId ?? null;
  const insert: typeof crmPartnerReferralsTable.$inferInsert = {
    orgId,
    branchId,
    partnerId: id,
    leadId,
    accountId,
    dealId,
    referralDate: dateStr(body.referralDate) ?? new Date().toISOString().slice(0, 10),
    referralStatus: str(body.referralStatus) ?? str(body.status) ?? "pending",
    dealValue: decimal(body.dealValue) ?? null,
    commissionAmount: decimal(body.commissionAmount) ?? null,
    commissionStatus: str(body.commissionStatus) ?? "pending",
    notes: str(body.notes) ?? null,
  };
  const [inserted] = await db.insert(crmPartnerReferralsTable).values(insert).returning();
  res.status(201).json(inserted);
});

router.delete("/crm/partners/:id/referrals/:refId", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const refId = parseId(req.params.refId); if (!refId) return badId(res, "refId");
  const [deleted] = await db.delete(crmPartnerReferralsTable)
    .where(and(
      eq(crmPartnerReferralsTable.id, refId),
      eq(crmPartnerReferralsTable.partnerId, id),
      eq(crmPartnerReferralsTable.orgId, orgId),
    ))
    .returning({ id: crmPartnerReferralsTable.id });
  if (!deleted) return notFound(res, "Referral");
  res.json({ ok: true });
});

// ===========================================================================
// ACTIVITIES (calls, meetings, emails, notes)
//
// Wraps `services/crm/activityService` so callers get the same branch-scope
// rules used by the schedulers and other services. Soft-delete here is a
// hard delete because `crm_activities` does not carry a `deleted_at`
// column — the service intentionally keeps the cleanup permanent so the
// stale-deal scheduler does not keep counting removed touches.
// ===========================================================================

function buildActor(req: Request, orgId: number): CrmActor {
  return {
    userId: req.user!.userId,
    orgId,
    branchId: req.user?.branchId ?? null,
    role: req.user?.role ?? null,
  };
}

router.get("/crm/activities", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const dealId = num(req.query.dealId) ?? undefined;
  const accountId = num(req.query.accountId) ?? undefined;
  const leadId = num(req.query.leadId) ?? undefined;
  const { limit, offset } = parseLimitOffset(req);
  const actor = buildActor(req, orgId);
  const rows = await activityService.listActivities(actor, {
    dealId: dealId ?? undefined,
    accountId: accountId ?? undefined,
    leadId: leadId ?? undefined,
    limit,
    offset,
  });
  // Mirror the same predicate set the service applies so the total count
  // reflects the visibility-filtered result set, not the raw table.
  const visibility = branchVisibilityClause(actor, {
    branchId: crmActivitiesTable.branchId,
    assignedTo: crmActivitiesTable.assignedTo,
  });
  const countConds = [eq(crmActivitiesTable.orgId, orgId)];
  if (dealId) countConds.push(eq(crmActivitiesTable.dealId, dealId));
  if (accountId) countConds.push(eq(crmActivitiesTable.accountId, accountId));
  if (leadId) countConds.push(eq(crmActivitiesTable.leadId, leadId));
  if (visibility) countConds.push(visibility);
  const [{ value: total }] = await db.select({ value: count() })
    .from(crmActivitiesTable).where(and(...countConds));
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/activities/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const row = await activityService.getActivity(buildActor(req, orgId), id);
  if (!row) return notFound(res, "Activity");
  res.json(row);
});

router.post("/crm/activities", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const activityType = str(body.activityType);
  if (!activityType) {
    res.status(400).json({ error: "activityType is required", fields: { activityType: "Required" } });
    return;
  }

  // Validate FKs against the caller's org. The service trusts its caller,
  // so all cross-tenant checks live here at the route boundary.
  const leadId = num(body.leadId) ?? null;
  const accountId = num(body.accountId) ?? null;
  const contactId = num(body.contactId) ?? null;
  const dealId = num(body.dealId) ?? null;
  const assignedTo = num(body.assignedTo) ?? null;
  if (!(await validateOptionalFk(res, "leadId", leadId, id => isLeadInOrg(orgId, id)))) return;
  if (!(await validateOptionalFk(res, "accountId", accountId, id => isAccountInOrg(orgId, id)))) return;
  if (!(await validateOptionalFk(res, "contactId", contactId, id => isContactInOrg(orgId, id)))) return;
  if (!(await validateOptionalFk(res, "dealId", dealId, id => isDealInOrg(orgId, id)))) return;
  if (!(await validateOptionalFk(res, "assignedTo", assignedTo, id => isUserInOrg(orgId, id)))) return;

  try {
    const result = await activityService.createActivity(buildActor(req, orgId), {
      activityType,
      subject: str(body.subject) ?? null,
      description: str(body.description) ?? null,
      outcome: str(body.outcome) ?? null,
      nextStep: str(body.nextStep) ?? null,
      leadId,
      accountId,
      contactId,
      dealId,
      dueDate: tsValue(body.dueDate) ?? null,
      isTask: bool(body.isTask) ?? false,
      taskPriority: str(body.taskPriority) ?? null,
      callDurationMins: num(body.callDurationMins) ?? null,
      callDirection: str(body.callDirection) ?? null,
      meetingNotes: str(body.meetingNotes) ?? null,
      emailSubject: str(body.emailSubject) ?? null,
      assignedTo,
    });
    res.status(201).json(result);
  } catch (err) {
    logger.error({ err, orgId }, "[CRM] activity create failed");
    res.status(500).json({ error: "Failed to create activity" });
  }
});

router.put("/crm/activities/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const existing = await activityService.getActivity(buildActor(req, orgId), id);
  if (!existing) return notFound(res, "Activity");

  // The service layer does not expose update — activities are normally
  // append-only. Allow narrow field updates (subject/description/outcome/
  // nextStep/meetingNotes/dueDate/completedAt) here for the UI's edit-note
  // affordance, scoped by the same tenant filters.
  const body = req.body ?? {};
  const updates: Partial<typeof crmActivitiesTable.$inferInsert> = {
    updatedAt: nowIso(),
  };
  const sub = str(body.subject); if (sub !== undefined) updates.subject = sub;
  const desc = str(body.description); if (desc !== undefined) updates.description = desc;
  const out = str(body.outcome); if (out !== undefined) updates.outcome = out;
  const ns = str(body.nextStep); if (ns !== undefined) updates.nextStep = ns;
  const mn = str(body.meetingNotes); if (mn !== undefined) updates.meetingNotes = mn;
  const dd = tsValue(body.dueDate); if (dd !== undefined) updates.dueDate = dd;
  const ca = tsValue(body.completedAt); if (ca !== undefined) updates.completedAt = ca;
  const status = str(body.activityStatus); if (status) updates.activityStatus = status;

  const [updated] = await db.update(crmActivitiesTable).set(updates)
    .where(and(
      eq(crmActivitiesTable.id, id),
      eq(crmActivitiesTable.orgId, orgId),
    ))
    .returning();
  if (!updated) return notFound(res, "Activity");
  res.json(updated);
});

router.delete("/crm/activities/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const result = await activityService.softDeleteActivity(buildActor(req, orgId), id);
  if (!result.updated) return notFound(res, "Activity");
  res.json({ ok: true });
});

// ===========================================================================
// TASKS
//
// Wraps `services/crm/taskService`. The `crm_tasks` row has a `status`
// column rather than `deleted_at`, so DELETE flips the status to
// "cancelled" — the closest soft-delete the schema supports without a
// migration.
// ===========================================================================

router.get("/crm/tasks", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const statusRaw = String(req.query.status ?? "").trim();
  const status = statusRaw ? statusRaw.split(",").map(s => s.trim()).filter(Boolean) : undefined;
  const dealId = num(req.query.dealId) ?? undefined;
  const accountId = num(req.query.accountId) ?? undefined;
  const actor = buildActor(req, orgId);

  // ?mine=1 narrows to the caller's own tasks. listMyTasks already pins
  // assignedTo = actor.userId, so it bypasses the branch visibility join.
  if (bool(req.query.mine)) {
    const rows = await taskService.listMyTasks(actor, { status, limit, offset });
    const mineConds = [eq(crmTasksTable.orgId, orgId), eq(crmTasksTable.assignedTo, actor.userId)];
    if (status?.length) mineConds.push(inArray(crmTasksTable.status, status));
    const [{ value: total }] = await db.select({ value: count() })
      .from(crmTasksTable).where(and(...mineConds));
    res.json({ rows, total: Number(total ?? 0), limit, offset });
    return;
  }
  const rows = await taskService.listTasks(actor, {
    status,
    dealId: dealId ?? undefined,
    accountId: accountId ?? undefined,
    limit,
    offset,
  });
  // Mirror taskService.listTasks predicates for an accurate total.
  const visibility = branchVisibilityClause(actor, {
    branchId: crmTasksTable.branchId,
    assignedTo: crmTasksTable.assignedTo,
  });
  const countConds = [eq(crmTasksTable.orgId, orgId)];
  if (status?.length) countConds.push(inArray(crmTasksTable.status, status));
  if (dealId) countConds.push(eq(crmTasksTable.dealId, dealId));
  if (accountId) countConds.push(eq(crmTasksTable.accountId, accountId));
  if (visibility) countConds.push(visibility);
  const [{ value: total }] = await db.select({ value: count() })
    .from(crmTasksTable).where(and(...countConds));
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/tasks/mine", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const statusRaw = String(req.query.status ?? "").trim();
  const status = statusRaw ? statusRaw.split(",").map(s => s.trim()).filter(Boolean) : undefined;
  const actor = buildActor(req, orgId);
  const rows = await taskService.listMyTasks(actor, { status, limit, offset });
  const mineConds = [eq(crmTasksTable.orgId, orgId), eq(crmTasksTable.assignedTo, actor.userId)];
  if (status?.length) mineConds.push(inArray(crmTasksTable.status, status));
  const [{ value: total }] = await db.select({ value: count() })
    .from(crmTasksTable).where(and(...mineConds));
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/tasks/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const row = await taskService.getTask(buildActor(req, orgId), id);
  if (!row) return notFound(res, "Task");
  res.json(row);
});

router.post("/crm/tasks", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const taskTitle = str(body.taskTitle);
  if (!taskTitle) {
    res.status(400).json({ error: "taskTitle is required", fields: { taskTitle: "Required" } });
    return;
  }
  const leadId = num(body.leadId) ?? null;
  const accountId = num(body.accountId) ?? null;
  const dealId = num(body.dealId) ?? null;
  const contactId = num(body.contactId) ?? null;
  const assignedTo = num(body.assignedTo) ?? null;
  const activityId = num(body.activityId) ?? null;
  if (!(await validateOptionalFk(res, "leadId", leadId, id => isLeadInOrg(orgId, id)))) return;
  if (!(await validateOptionalFk(res, "accountId", accountId, id => isAccountInOrg(orgId, id)))) return;
  if (!(await validateOptionalFk(res, "dealId", dealId, id => isDealInOrg(orgId, id)))) return;
  if (!(await validateOptionalFk(res, "contactId", contactId, id => isContactInOrg(orgId, id)))) return;
  if (!(await validateOptionalFk(res, "assignedTo", assignedTo, id => isUserInOrg(orgId, id)))) return;
  // activityId is an optional cross-link; the DB FK guarantees existence
  // but not tenant. isActivityInOrg closes that gap.
  if (!(await validateOptionalFk(res, "activityId", activityId, id => isActivityInOrg(orgId, id)))) return;

  const priorityRaw = str(body.priority);
  const priority = priorityRaw && ["low", "medium", "high", "urgent"].includes(priorityRaw)
    ? (priorityRaw as "low" | "medium" | "high" | "urgent")
    : undefined;

  try {
    const result = await taskService.createTask(buildActor(req, orgId), {
      taskTitle,
      taskDescription: str(body.taskDescription) ?? null,
      taskType: str(body.taskType) ?? null,
      priority,
      dueDate: tsValue(body.dueDate) ?? null,
      reminderMinutes: num(body.reminderMinutes) ?? null,
      assignedTo,
      leadId,
      accountId,
      dealId,
      contactId,
      activityId,
    });
    res.status(201).json(result);
  } catch (err) {
    logger.error({ err, orgId }, "[CRM] task create failed");
    res.status(500).json({ error: "Failed to create task" });
  }
});

router.put("/crm/tasks/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const existing = await taskService.getTask(buildActor(req, orgId), id);
  if (!existing) return notFound(res, "Task");

  const body = req.body ?? {};
  const updates: Partial<typeof crmTasksTable.$inferInsert> = {
    updatedAt: nowIso(),
  };
  const tt = str(body.taskTitle); if (tt) updates.taskTitle = tt;
  const td = str(body.taskDescription); if (td !== undefined) updates.taskDescription = td;
  const ty = str(body.taskType); if (ty !== undefined) updates.taskType = ty;
  const pr = str(body.priority); if (pr) updates.priority = pr;
  const st = str(body.status); if (st) updates.status = st;
  const dd = tsValue(body.dueDate); if (dd !== undefined) updates.dueDate = dd;
  const rm = num(body.reminderMinutes); if (rm !== undefined) updates.reminderMinutes = rm;
  const at = num(body.assignedTo);
  if (at !== undefined && at !== null) {
    if (!(await isUserInOrg(orgId, at))) {
      res.status(400).json({ error: "Invalid assignedTo: user not in this organisation", fields: { assignedTo: "Invalid" } });
      return;
    }
    updates.assignedTo = at;
  }

  const [updated] = await db.update(crmTasksTable).set(updates)
    .where(and(
      eq(crmTasksTable.id, id),
      eq(crmTasksTable.orgId, orgId),
    ))
    .returning();
  if (!updated) return notFound(res, "Task");
  res.json(updated);
});

router.post("/crm/tasks/:id/complete", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const notes = str(req.body?.notes) ?? undefined;
  const result = await taskService.completeTask(buildActor(req, orgId), id, notes ?? undefined);
  if (!result.updated) return notFound(res, "Task");
  res.json({ ok: true });
});

router.delete("/crm/tasks/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  // No `deleted_at` column on crm_tasks — flip status to "cancelled" as a
  // soft-delete equivalent. Scoped by orgId; branch visibility is enforced
  // by the prior getTask call.
  const existing = await taskService.getTask(buildActor(req, orgId), id);
  if (!existing) return notFound(res, "Task");
  await db.update(crmTasksTable)
    .set({ status: "cancelled", updatedAt: nowIso() })
    .where(and(eq(crmTasksTable.id, id), eq(crmTasksTable.orgId, orgId)));
  res.json({ ok: true });
});

// ===========================================================================
// CONTRACTS
//
// Wraps `services/crm/contractService`. Most contracts are spawned by
// `acceptProposal`; this exposes the standalone CRUD plus the renewal
// helpers used by the daily scheduler. Soft-delete here flips the
// contract status to "cancelled" via the service.
// ===========================================================================

router.get("/crm/contracts", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const accountId = num(req.query.accountId) ?? undefined;
  const actor = buildActor(req, orgId);
  const rows = await contractService.listContracts(actor, {
    accountId: accountId ?? undefined,
    limit,
    offset,
  });
  // Mirror contractService.listContracts predicates so total reflects the
  // visibility-filtered set rather than just this page.
  const visibility = branchVisibilityClause(actor, {
    branchId: crmContractsTable.branchId,
  });
  const countConds = [eq(crmContractsTable.orgId, orgId)];
  if (accountId) countConds.push(eq(crmContractsTable.accountId, accountId));
  if (visibility) countConds.push(visibility);
  const [{ value: total }] = await db.select({ value: count() })
    .from(crmContractsTable).where(and(...countConds));
  res.json({ rows, total: Number(total ?? 0), limit, offset });
});

router.get("/crm/contracts/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const row = await contractService.getContract(buildActor(req, orgId), id);
  if (!row) return notFound(res, "Contract");
  res.json(row);
});

router.post("/crm/contracts", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const body = req.body ?? {};
  const accountId = parseId(body.accountId);
  if (!accountId) {
    res.status(400).json({ error: "accountId is required", fields: { accountId: "Required" } });
    return;
  }
  if (!(await isAccountInOrg(orgId, accountId))) {
    res.status(400).json({ error: "Invalid accountId: account not in this organisation", fields: { accountId: "Invalid" } });
    return;
  }
  const dealId = num(body.dealId) ?? null;
  const proposalId = num(body.proposalId) ?? null;
  if (!(await validateOptionalFk(res, "dealId", dealId, id => isDealInOrg(orgId, id)))) return;
  // Tenant-isolation: never trust an externally supplied proposalId.
  // The DB FK guarantees the row exists but not that it belongs to the
  // caller's org; isProposalInOrg closes that gap.
  if (!(await validateOptionalFk(res, "proposalId", proposalId, id => isProposalInOrg(orgId, id)))) return;

  try {
    const result = await contractService.createContract(buildActor(req, orgId), {
      accountId,
      dealId: dealId ?? null,
      proposalId,
      contractName: str(body.contractName) ?? null,
      contractType: str(body.contractType) ?? null,
      contractValue: num(body.contractValue) ?? null,
      monthlyValue: num(body.monthlyValue) ?? null,
      paymentTerms: str(body.paymentTerms) ?? null,
      startDate: dateStr(body.startDate) ?? null,
      endDate: dateStr(body.endDate) ?? null,
      renewalReminderDays: num(body.renewalReminderDays) ?? undefined,
      autoRenew: bool(body.autoRenew) ?? undefined,
    });
    res.status(201).json(result);
  } catch (err) {
    logger.error({ err, orgId }, "[CRM] contract create failed");
    res.status(500).json({ error: "Failed to create contract" });
  }
});

router.put("/crm/contracts/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  const existing = await contractService.getContract(buildActor(req, orgId), id);
  if (!existing) return notFound(res, "Contract");

  const body = req.body ?? {};
  const status = str(body.contractStatus) ?? str(body.status);
  if (status) {
    const r = await contractService.updateContractStatus(buildActor(req, orgId), id, status);
    if (!r.updated) return notFound(res, "Contract");
  }

  // Service only exposes status updates; allow narrow field edits here for
  // the renewals UI. Anything not in this allowlist is ignored.
  const updates: Partial<typeof crmContractsTable.$inferInsert> = {
    updatedAt: nowIso(),
  };
  const cn = str(body.contractName); if (cn !== undefined) updates.contractName = cn;
  const ct = str(body.contractType); if (ct !== undefined) updates.contractType = ct;
  const pt = str(body.paymentTerms); if (pt !== undefined) updates.paymentTerms = pt;
  const cv = decimal(body.contractValue); if (cv !== undefined) updates.contractValue = cv;
  const mv = decimal(body.monthlyValue); if (mv !== undefined) updates.monthlyValue = mv;
  const sd = dateStr(body.startDate); if (sd !== undefined) updates.startDate = sd;
  const ed = dateStr(body.endDate); if (ed !== undefined) updates.endDate = ed;
  const rrd = num(body.renewalReminderDays); if (rrd !== undefined) updates.renewalReminderDays = rrd;
  const ar = bool(body.autoRenew); if (ar !== undefined) updates.autoRenew = ar;

  await db.update(crmContractsTable).set(updates)
    .where(and(eq(crmContractsTable.id, id), eq(crmContractsTable.orgId, orgId)));
  const fresh = await contractService.getContract(buildActor(req, orgId), id);
  res.json(fresh);
});

router.delete("/crm/contracts/:id", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const id = parseId(req.params.id); if (!id) return badId(res);
  // No `deleted_at` column on crm_contracts — soft-delete is "cancelled"
  // via the service so the renewal scheduler stops surfacing it.
  const existing = await contractService.getContract(buildActor(req, orgId), id);
  if (!existing) return notFound(res, "Contract");
  const r = await contractService.updateContractStatus(buildActor(req, orgId), id, "cancelled");
  if (!r.updated) return notFound(res, "Contract");
  res.json({ ok: true });
});

// ===========================================================================
// HEALTH SCORES (account-level)
//
// Per-account snapshot/recompute already live near the top of this router
// (see `/crm/accounts/:id/health` and `/crm/accounts/:id/health/recompute`).
// This list endpoint surfaces the latest scores across all in-scope
// accounts so the customer-success dashboard can render its leaderboard
// without N+1 round-trips.
// ===========================================================================

router.get("/crm/health", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const { limit, offset } = parseLimitOffset(req);
  const grade = str(req.query.grade);
  const churnRisk = str(req.query.churnRisk);
  const actor = buildActor(req, orgId);

  // Apply the same branch visibility rules every CRM list honours. The
  // helper returns `undefined` for HQ-roles (full org visibility) and a
  // branch-or-shared OR clause otherwise.
  const visibility = branchVisibilityClause(actor, {
    branchId: crmAccountsTable.branchId,
    visibility: crmAccountsTable.visibility,
  });

  // `crm_account_health_scores` is append-only — every recompute inserts a
  // new row. `DISTINCT ON (account_id)` collapses the table to the most
  // recent snapshot per account before we paginate, so callers see one row
  // per account instead of every historical sample.
  //
  // The query intentionally does NOT alias the tables: the `visibility`
  // SQL produced by `branchVisibilityClause` references the underlying
  // `crm_accounts` columns directly, so an alias would surface as an
  // "invalid reference to FROM-clause entry" at runtime for branch-scoped
  // users. All filters use parameter binding to stay injection-safe.
  const conds: SQL[] = [
    sql`crm_account_health_scores.org_id = ${orgId}`,
    sql`crm_accounts.org_id = ${orgId}`,
    sql`crm_accounts.deleted_at is null`,
  ];
  if (visibility) conds.push(sql`(${visibility})`);
  if (grade) conds.push(sql`crm_account_health_scores.score_grade = ${grade}`);
  if (churnRisk) conds.push(sql`crm_account_health_scores.churn_risk = ${churnRisk}`);
  const whereSql = sql.join(conds, sql` and `);

  // Real total = number of distinct visible accounts that have at least
  // one health snapshot matching the filters. Counting on the same join
  // and predicate set keeps it consistent with the page query.
  const [pageResult, totalResult] = await Promise.all([
    db.execute(sql`
      select latest.* from (
        select distinct on (crm_account_health_scores.account_id)
          crm_account_health_scores.id,
          crm_account_health_scores.account_id        as "accountId",
          crm_accounts.account_name                   as "accountName",
          crm_account_health_scores.composite_score   as "compositeScore",
          crm_account_health_scores.score_grade       as "scoreGrade",
          crm_account_health_scores.churn_risk        as "churnRisk",
          crm_account_health_scores.upsell_opportunity as "upsellOpportunity",
          crm_account_health_scores.trend,
          crm_account_health_scores.computed_at       as "computedAt"
        from crm_account_health_scores
        inner join crm_accounts
          on crm_accounts.id = crm_account_health_scores.account_id
        where ${whereSql}
        order by crm_account_health_scores.account_id,
                 crm_account_health_scores.computed_at desc
      ) as latest
      order by latest."computedAt" desc
      limit ${limit} offset ${offset}
    `),
    db.execute(sql`
      select count(distinct crm_account_health_scores.account_id)::int as "total"
      from crm_account_health_scores
      inner join crm_accounts
        on crm_accounts.id = crm_account_health_scores.account_id
      where ${whereSql}
    `),
  ]);
  const rows = (pageResult as unknown as { rows: Array<Record<string, unknown>> }).rows ?? [];
  const totalRows = (totalResult as unknown as { rows: Array<{ total: number }> }).rows ?? [];
  const total = Number(totalRows[0]?.total ?? 0);
  res.json({ rows, total, limit, offset });
});

// ===========================================================================
// REPORTS
// ===========================================================================

const STATIC_REPORT_CATALOG = [
  { key: "pipeline", label: "Pipeline value", path: "/reports/pipeline", description: "Open deals weighted by stage probability." },
  { key: "win-loss", label: "Win/loss analysis", path: "/reports/win-loss", description: "Closed-won vs closed-lost over the last 90 days." },
  { key: "sales-velocity", label: "Sales velocity", path: "/reports/sales-velocity", description: "Average days from creation to close per stage." },
  { key: "campaign-roi", label: "Campaign ROI", path: "/reports/campaign-roi", description: "Revenue attributed to each campaign." },
  { key: "lead-source", label: "Lead source performance", path: "/reports/lead-source", description: "Conversion rate by lead source." },
  { key: "owner-leaderboard", label: "Owner leaderboard", path: "/reports/owner-leaderboard", description: "Top closers by weighted value won." },
  { key: "onboarding", label: "Onboarding throughput", path: "/reports/onboarding", description: "Avg time-to-go-live across active onboardings." },
  { key: "partner", label: "Partner contribution", path: "/reports/partner", description: "Referrals and commission by partner." },
];

router.get("/crm/reports", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;

  const [pipelineAgg] = await db.select({
    sum: sql<string>`COALESCE(SUM(${crmDealsTable.weightedValue}),0)::text`,
  }).from(crmDealsTable)
    .where(and(
      eq(crmDealsTable.orgId, orgId),
      eq(crmDealsTable.dealStatus, "open"),
      isNull(crmDealsTable.deletedAt),
    ));

  const [winLossAgg] = await db.select({
    won: sql<number>`SUM(CASE WHEN ${crmDealsTable.dealStatus} = 'won' THEN 1 ELSE 0 END)::int`,
    lost: sql<number>`SUM(CASE WHEN ${crmDealsTable.dealStatus} = 'lost' THEN 1 ELSE 0 END)::int`,
  }).from(crmDealsTable)
    .where(and(eq(crmDealsTable.orgId, orgId), isNull(crmDealsTable.deletedAt)));

  const [campaignAgg] = await db.select({
    revenue: sql<string>`COALESCE(SUM(${crmCampaignsTable.revenueAttributed}),0)::text`,
  }).from(crmCampaignsTable).where(eq(crmCampaignsTable.orgId, orgId));

  const [partnerAgg] = await db.select({
    referrals: sql<number>`COALESCE(SUM(${crmPartnersTable.totalReferrals}),0)::int`,
  }).from(crmPartnersTable).where(eq(crmPartnersTable.orgId, orgId));

  const [onboardingAgg] = await db.select({
    active: sql<number>`SUM(CASE WHEN ${crmOnboardingsTable.onboardingStatus} <> 'completed' THEN 1 ELSE 0 END)::int`,
  }).from(crmOnboardingsTable).where(eq(crmOnboardingsTable.orgId, orgId));

  const metrics: Record<string, number | string | null> = {
    pipeline: Number(pipelineAgg?.sum ?? 0),
    "win-loss": (winLossAgg?.won ?? 0) + (winLossAgg?.lost ?? 0) > 0
      ? `${winLossAgg?.won ?? 0}W / ${winLossAgg?.lost ?? 0}L`
      : null,
    "campaign-roi": Number(campaignAgg?.revenue ?? 0),
    "owner-leaderboard": null,
    "lead-source": null,
    "sales-velocity": null,
    onboarding: onboardingAgg?.active ?? 0,
    partner: partnerAgg?.referrals ?? 0,
  };

  res.json({
    rows: STATIC_REPORT_CATALOG.map(r => ({ ...r, metric: metrics[r.key] ?? null })),
  });
});

router.get("/crm/reports/forecast", async (req, res) => {
  const orgId = requireUserOrgId(req, res); if (orgId === null) return;
  const period = String(req.query.period ?? "this_quarter");

  const [agg] = await db.select({
    pipeline: sql<string>`COALESCE(SUM(${crmDealsTable.dealValue}),0)::text`,
    weighted: sql<string>`COALESCE(SUM(${crmDealsTable.weightedValue}),0)::text`,
    commit:   sql<string>`COALESCE(SUM(CASE WHEN ${crmDealsTable.forecastCategory} = 'commit' THEN ${crmDealsTable.dealValue} ELSE 0 END),0)::text`,
    bestCase: sql<string>`COALESCE(SUM(CASE WHEN ${crmDealsTable.forecastCategory} IN ('commit','best_case') THEN ${crmDealsTable.dealValue} ELSE 0 END),0)::text`,
  }).from(crmDealsTable)
    .where(and(
      eq(crmDealsTable.orgId, orgId),
      eq(crmDealsTable.dealStatus, "open"),
      isNull(crmDealsTable.deletedAt),
    ));

  const pipelineValue = Number(agg?.pipeline ?? 0);
  const weighted = Number(agg?.weighted ?? 0);
  res.json({
    period,
    pipelineValue,
    weightedForecast: weighted,
    aiForecast: weighted,
    commitForecast: Number(agg?.commit ?? 0),
    bestCaseForecast: Number(agg?.bestCase ?? 0),
    aiInsight: pipelineValue > 0
      ? `Pipeline of ₹${pipelineValue.toLocaleString("en-IN")} with weighted forecast of ₹${weighted.toLocaleString("en-IN")} for ${period.replace(/_/g, " ")}.`
      : `No open deals for ${period.replace(/_/g, " ")}.`,
  });
});

export default router;
