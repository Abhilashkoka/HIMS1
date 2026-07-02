/**
 * Public API + Webhooks (Phase 5)
 *
 * Two surfaces under one router:
 *
 * 1) Admin-facing management routes (require staff JWT):
 *    /api/public-api/keys              POST/GET/DELETE — create/list/revoke
 *    /api/public-api/webhooks          POST/GET/DELETE — subscriptions
 *    /api/public-api/webhooks/deliveries GET           — recent delivery log
 *    /api/public-api/webhooks/flush    POST            — force pending flush
 *
 * 2) Partner-facing v1 API (require X-Api-Key):
 *    /api/v1/me                        introspection
 *    /api/v1/patients                  list (paginated)
 *    /api/v1/patients/:id              read
 *    /api/v1/visits                    list by patientId or doctorId
 *    /api/v1/bills                     list (paginated, filterable by cancelled + category)
 *
 * The partner API is intentionally read-only in this phase. Mutations
 * stay on the staff surface where workflow + audit trail are richer.
 */
import express, { Router, type IRouter, type Request, type Response } from "express";
import { promises as fs } from "fs";
import path from "path";
import { createHash } from "crypto";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requireRole } from "../middleware/auth";
import { isEmailConfigured } from "../services/email";
import { z } from "zod";
import {
  getAuthorDigestPreference,
  setAuthorDigestPreference,
  type AuthorDigestFrequency,
} from "../services/public-api/saved-views-author-digest";
import { requireApiKey, requireScope } from "../middleware/api-key";
import { requireUserBranchId, resolveRequestBranchScope } from "../lib/branch-scope";
import { parseDateRangeQuery, parseDateFieldQuery } from "../lib/iso-date-range";
import {
  createApiKey, revokeApiKey, listApiKeys, bootstrapApiKeys,
} from "../services/public-api/api-keys";
import {
  createSubscription, listSubscriptions, deactivateSubscription,
  hardDeleteSubscription,
  deleteSubscriptionWithUndo,
  undoDeleteSubscription,
  updateSubscription,
  emitEvent, flushPending, bootstrapWebhooks, retryDelivery, retryDeliveriesBulk, getDelivery,
  getSubscription, listDeliveriesForSubscription, countDeliveriesForSubscription, streamDeliveriesForSubscription,
  WEBHOOK_DELIVERY_CSV_HEADER, webhookDeliveryCsvLine,
  redeliverDelivery, replayDelivery,
  redactSensitivePayloadFields, redactSensitiveJsonBody, stripDeliveryListBodyFields,
  getOrgRedactionKeySet,
  ALLOWED_DELIVERY_DATE_FIELDS,
  ALLOWED_DELIVERY_SORTS,
  getDeliveryBodyRetentionStats,
  getSignedAtBackfillStatus,
  getTopBytesHeldSubscriptions,
  getDeliveryBodyPurgeHistory,
  getDeliveryBodyPurgeBatchSetting,
  setDeliveryBodyPurgeBatchOverride,
  InvalidPurgeBatchOverrideError,
  getBytesHeldWarnThresholdSetting,
  setBytesHeldWarnOverride,
  InvalidBytesHeldWarnOverrideError,
  getRetentionDaysSetting,
  setRetentionDaysOverride,
  InvalidRetentionDaysOverrideError,
  countDeliveryBodyPurgeHistory,
  streamDeliveryBodyPurgeHistory,
  listDeliveryAudit,
  listDeliveryAttempts,
  listSubscriptionAudit,
  listSubscriptionAuditActors,
  SUBSCRIPTION_AUDIT_MAX_PAGE,
  SUBSCRIPTION_AUDIT_DEFAULT_PAGE,
  SUBSCRIPTION_AUDIT_CSV_MAX_ROWS,
  recordFilterRescueEvent,
  getTopFilterRescueCombos,
  getFilterRescueComboTimeseries,
  getFilterRescueRetentionStats,
  getFilterRescuePurgeHistory,
  UnknownWebhookEventError,
  RetiredWebhookEventError,
  WEBHOOK_SUBSCRIPTIONS_CHANNEL,
} from "../services/public-api/webhooks";
import {
  createExportJob,
  getExportJob,
  listExportJobsForSubscription,
  updateExportJobDownloadUrl,
  type WebhookExportFilters,
} from "../services/public-api/webhook-export-jobs";
import {
  isWebhookExportStorageConfigured,
  reSignWebhookExport,
} from "../services/webhook-export-storage";
import { enqueueWebhookExportDeliveries } from "../services/jobs";
import {
  WebhookEvents,
  ALL_WEBHOOK_EVENT_NAMES,
  RETIRED_EVENT_NAMES,
  WEBHOOK_EVENT_SCOPE,
} from "../services/public-api/webhook-events";
import {
  bootstrapSavedViews,
  listSavedViews,
  upsertSavedView,
  deleteSavedView,
  deleteSharedSavedView,
  undoDeleteSavedView,
  getSharedViewAuthor,
  setSharedViewPref,
  setSharedViewPrefsBulk,
  undoSharedViewPrefsBulk,
  listSharedViewHiders,
  setSharedViewNotifyOnHide,
  setSharedViewNotifyOnHideBulk,
  getNotifyOnHideDefault,
  setNotifyOnHideDefault,
  reorderPinnedSharedViews,
  replaceSavedViews,
  DuplicateSavedViewNameError,
  DuplicateSharedViewNameError,
  StaleSavedViewError,
  normalizeView,
  recordSharedViewEvent,
  listSharedViewEvents,
  streamSharedViewEvents,
  listSharedViewEventActors,
  getSharedViewEventsRetentionStats,
  getSharedViewEventsPurgeHistory,
  countSharedViewEventsPurgeHistory,
  streamSharedViewEventsPurgeHistory,
  SHARED_VIEW_EVENTS_CHANNEL,
  SHARED_VIEW_PRESENCE_CHANNEL,
  pingSharedViewPresence,
  clearSharedViewPresence,
  clearAllSharedViewPresenceForUser,
  listSharedViewPresenceForOrg,
} from "../services/public-api/saved-views";
import {
  acquireStreamLease,
  refreshStreamLease,
  releaseStreamLease,
} from "../realtime/presenceBus";
import {
  isPurgerKey,
  listPurgerAlertStates,
  snoozePurgerAlert,
  unsnoozePurgerAlert,
  acknowledgePurgerAlert,
  redispatchPurgerAlert,
  getOrgAlertDestinations,
  upsertOrgAlertDestinations,
  sendPurgerAlertTest,
  listPurgerAlertHistory,
  listPurgerAlertHistoryWithOverflow,
  PURGER_ALERT_HISTORY_MAX_LIMIT,
} from "../services/public-api/purger-failure-alerts";
import {
  getDeliveryFailureAlertState,
  listDeliveryFailureAlertStatesForOrg,
  snoozeDeliveryFailureAlert,
  unsnoozeDeliveryFailureAlert,
  getOrgDeliveryAlertThresholds,
  setOrgDeliveryAlertThresholds,
  setSubscriptionDeliveryAlertOverrides,
  listOrgThresholdAudits,
  listSubscriptionThresholdAudits,
  THRESHOLD_LIMITS as DELIVERY_ALERT_THRESHOLD_LIMITS,
} from "../services/public-api/delivery-failure-alerts";
import {
  getApiReplicaUptime,
  getApiSystemInfo,
  checkSystemHealth,
  getRecentErrorCounts,
  getSharedViewPresenceReleaseCounters,
  getFleetSharedViewPresenceReleaseStats,
} from "../services/public-api/system-status";
import { authenticateToken } from "../middleware/auth";
import emitter from "../realtime/realtimeEmitter";
import {
  bootstrapDefaultView,
  getDefaultView,
  setDefaultView,
  clearDefaultView,
  normalizeDefaultView,
  parseDeviceLabel,
  listDefaultViewHistory,
  clearDefaultViewHistory,
  undoClearDefaultViewHistory,
  StaleDefaultViewError,
  getDefaultViewUndoSweepStats,
  getDefaultViewUndoSweepHistory,
} from "../services/public-api/default-view";
import { getUnhideUndoSweepStats } from "../services/public-api/saved-views";
import {
  bootstrapAuditHistoryFilters,
  getAuditHistoryFilters,
  setAuditHistoryFilters,
  clearAuditHistoryFilters,
  normalizeAuditHistoryFilters,
  AUDIT_HISTORY_FILTERS_CHANNEL,
} from "../services/public-api/audit-history-filters";
import {
  bootstrapCancellationCategoryMappings,
  listMappings as listCancellationMappings,
  createMapping as createCancellationMapping,
  updateMapping as updateCancellationMapping,
  deleteMapping as deleteCancellationMapping,
  previewCancellationMatch,
  bulkPreviewCancellationMatches,
  bulkUpsertMappings as bulkUpsertCancellationMappings,
  type BulkRowInput as CancellationBulkRowInput,
  listUnmappedRecentReasons,
  getMappingUsageStats,
  previewPhraseMatches,
  listMatchedBillsForMapping,
  listMatchedBillsForPhrase,
  getCancellationCategoriesVersionInfo,
} from "../services/public-api/cancellation-categories";
import {
  bootstrapWardCareLevelMappings,
  listMappings as listWardCareLevelMappings,
  createMapping as createWardCareLevelMapping,
  updateMapping as updateWardCareLevelMapping,
  deleteMapping as deleteWardCareLevelMapping,
  previewCareLevelMatch,
} from "../services/public-api/ward-care-levels";
import { bootstrapPatientBillsIndexes } from "../services/public-api/bills-indexes";
import { bootstrapVisitsPatientsIndexes } from "../services/public-api/visits-patients-indexes";
import { bootstrapPatientsRegisteredAtIndexes } from "../services/public-api/patients-registered-at-indexes";
import { BUILTIN_CANCELLATION_CATEGORIES, CARE_LEVELS } from "../services/public-api/domain-events";
import {
  bootstrapBillsSlowQueries,
  getSlowQueryConfig,
  setSlowQueryConfig,
  recordSlowBillsQuery,
  summarizeBillsPlan,
  listSlowBillsQueries,
  getSlowQueryRetentionStats,
  getSlowBillsQueryDetail,
} from "../services/public-api/bills-slow-queries";
import {
  bootstrapVisitsSlowQueries,
  getSlowVisitsQueryConfig,
  setSlowVisitsQueryConfig,
  recordSlowVisitsQuery,
  summarizeVisitsPlan,
  listSlowVisitsQueries,
  getSlowVisitsQueryRetentionStats,
  getSlowVisitsQueryDetail,
} from "../services/public-api/visits-slow-queries";
import {
  bootstrapPatientsSlowQueries,
  getSlowPatientsQueryConfig,
  setSlowPatientsQueryConfig,
  recordSlowPatientsQuery,
  summarizePatientsPlan,
  listSlowPatientsQueries,
  getSlowPatientsQueryRetentionStats,
  getSlowPatientsQueryDetail,
} from "../services/public-api/patients-slow-queries";
import { PgDialect } from "drizzle-orm/pg-core";

// Reused to render the `/v1/bills` and `/v1/visits` SELECTs to
// parametrised SQL text for the slow-query audit logs (Task #843).
// Stateless, so a single shared instance is fine.
const billsSlowQueryDialect = new PgDialect();

const router: IRouter = Router();

// Bootstrap tables at first import — best-effort; the per-call
// helpers also bootstrap, so this just primes the boot path.
void Promise.all([
  bootstrapApiKeys(),
  bootstrapWebhooks(),
  bootstrapSavedViews(),
  bootstrapDefaultView(),
  bootstrapAuditHistoryFilters(),
  bootstrapCancellationCategoryMappings(),
  bootstrapPatientBillsIndexes(),
  bootstrapVisitsPatientsIndexes(),
  bootstrapPatientsRegisteredAtIndexes(),
  bootstrapBillsSlowQueries(),
  bootstrapVisitsSlowQueries(),
  bootstrapPatientsSlowQueries(),
]).catch((e) =>
  console.error("[PublicAPI] bootstrap error:", e),
);

// Task #451: server-side cap on the optional "why I hid this shared
// chip" textarea. 200 chars is the same cap subUrlQuery uses on this
// surface — comfortably more than the "one line" the textarea hints
// at, while keeping the column small enough to render inline under
// each name in the hider drill-down popover without wrap-induced
// layout jumps. The route layer truncates oversized input rather
// than 400ing so a slightly long paste from another tab doesn't
// block the hide.
const HIDE_REASON_MAX_LEN = 200;

const orgIdOf = (req: Express.Request): number => {
  const u = (req as { user?: { orgId?: number; org_id?: number } }).user;
  return Number(u?.orgId ?? u?.org_id ?? 0);
};
const userIdOf = (req: Express.Request): number | null => {
  const u = (req as { user?: { id?: number; userId?: number } }).user;
  return Number(u?.id ?? u?.userId ?? null) || null;
};

// Task #504 — shared parsers/escapers for the purger CSV exports.
//
// `parseRangeIso` accepts optional from/to query params (string or
// undefined) and returns:
//   - undefined  when the value was provided but isn't a valid date —
//                the caller treats this as a 400 so the admin notices
//                their typo instead of silently downloading the full
//                window;
//   - null       when the value was omitted (leave that side of the
//                window open);
//   - an ISO     string otherwise.
// Returning the canonical ISO form (rather than the raw query value)
// strips off Express's array-coercion edge cases and gives the SQL
// layer a stable input regardless of what timezone the picker hands
// us.
const parseRangeIso = (raw: unknown): string | null | undefined => {
  if (raw === undefined || raw === null) return null;
  const s = Array.isArray(raw) ? String(raw[0] ?? "") : String(raw);
  if (s.trim().length === 0) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return undefined;
  return new Date(t).toISOString();
};

// RFC-4180 escaping for the optional `error` column on the purger
// CSV exports. The other columns are an ISO timestamp and integers,
// none of which need escaping; only the captured error message can
// contain commas, quotes, or newlines from arbitrary upstream
// failures (timeouts, JSON-stringified PG errors, etc.). Mirrors the
// helper inlined in the shared-view-events events.csv route so the
// two exports parse identically in Excel/Sheets.
const csvEscapePurgeField = (val: unknown): string => {
  const s = val == null ? "" : String(val);
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
};

// Task #486: opaque per-tab tag the client can attach to writes that
// also fan out over a realtime channel, so the writer's own SSE
// connection can drop the echo of its own change rather than
// stomping local edits already on screen. Capped at 64 chars and
// trimmed; any non-string value yields null so the route can pass
// through the sane absence case rather than 400-ing.
const readClientId = (raw: unknown): string | null => {
  if (raw == null) return null;
  if (typeof raw !== "string") {
    if (Array.isArray(raw) && typeof raw[0] === "string") raw = raw[0];
    else return null;
  }
  const s = String(raw).trim();
  if (!s) return null;
  return s.slice(0, 64);
};

// Task #481 — parse an ISO 8601 date string off a query param. Returns
// `undefined` for missing/empty/unparseable values so the route can
// spread `...(date !== undefined ? { afterCreatedAt: date } : {})`
// straight into the service call without a null branch. We only
// accept strings (Express returns `string | string[] | ParsedQs`)
// and require `Date.parse` to land on a finite number — anything
// else degrades to "no date filter on that side" rather than 400ing
// the panel, so a stale browser tab with a malformed cached value
// can't lock the admin out of their own audit history. Distinct from
// `parseRangeIso` above (which the purger CSV uses) because the
// audit service expects a Date object, not an ISO string, and a
// malformed input degrades silently rather than 400ing.
function parseIsoDateParam(raw: unknown): Date | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms);
}

// Parse an `actorUserId` query param off the webhook audit endpoints.
// Returns `undefined` for missing/empty/non-positive-integer values so
// the route can spread `...(actorUserId !== undefined ? {...} : {})`
// into the service options without a null branch — a malformed value
// degrades to "no actor filter" rather than 400ing the History dialog.
function parseActorUserIdParam(raw: unknown): number | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n <= 0) return undefined;
  return n;
}

// ── Partner-facing docs (markdown) ────────────────────────────────────────
//
// Serves the static markdown docs from artifacts/api-server/docs so the
// admin UI can deep-link into the canonical partner reference (e.g. the
// "Response headers HIMS persists" allow-list). No auth required —
// these docs are part of the public partner contract and are already
// shipped in the repo.
// At runtime the bundled output lives in artifacts/api-server/dist/ and
// build.mjs copies docs/*.md into dist/docs/. __dirname is shimmed by
// the esbuild banner so this resolves to dist/docs.
const DOCS_DIR = path.resolve(__dirname, "docs");
const DOCS_ALLOW = new Set(["webhook-events.md", "README.md"]);
router.get("/public-api/docs/:name", async (req, res) => {
  const name = String(req.params.name || "");
  if (!DOCS_ALLOW.has(name)) {
    res.status(404).type("text/plain").send("not_found");
    return;
  }
  try {
    const body = await fs.readFile(path.join(DOCS_DIR, name), "utf8");
    res.type("text/markdown; charset=utf-8").send(body);
  } catch {
    res.status(404).type("text/plain").send("not_found");
  }
});

// ── Webhook event catalogue ───────────────────────────────────────────────
//
// Machine-readable companion to docs/webhook-events.md so the admin UI's
// event picker can source its selectable options from the canonical
// catalogue instead of a hand-maintained (and easily stale) client-side
// enum. `events` lists only the live, subscribable names; `retired` maps
// each removed alias to its canonical replacement so the editor can offer
// a one-click swap when an old subscription still references one. No auth
// required — these names are part of the public partner contract and are
// already published in the markdown docs.
router.get("/public-api/webhooks/event-catalog", (_req, res) => {
  res.json({
    events: ALL_WEBHOOK_EVENT_NAMES.map((name) => ({
      name,
      scope: WEBHOOK_EVENT_SCOPE[name],
    })),
    retired: RETIRED_EVENT_NAMES,
  });
});

// ── Admin: API key management ─────────────────────────────────────────────

router.post(
  "/public-api/keys",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const name = String(req.body?.name ?? "").slice(0, 100);
    const scopesRaw = req.body?.scopes;
    const scopes = Array.isArray(scopesRaw)
      ? scopesRaw.map((s) => String(s)).filter((s) => /^[a-z0-9:_*-]+$/.test(s))
      : [];
    if (!name || scopes.length === 0) {
      res.status(400).json({ error: "name and non-empty scopes[] required" });
      return;
    }
    const created = await createApiKey({
      orgId: orgIdOf(req), name, scopes, createdBy: userIdOf(req),
    });
    // fullKey is shown ONCE — caller must store it.
    res.status(201).json(created);
  }
);

router.get(
  "/public-api/keys",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    res.json({ rows: await listApiKeys(orgIdOf(req)) });
  }
);

router.delete(
  "/public-api/keys/:id",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const ok = await revokeApiKey(Number(req.params.id), orgIdOf(req));
    if (!ok) { res.status(404).json({ error: "not_found" }); return; }
    res.json({ ok: true });
  }
);

// ── Admin: Webhook subscriptions ──────────────────────────────────────────

router.post(
  "/public-api/webhooks",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const url = String(req.body?.url ?? "");
    const events = Array.isArray(req.body?.eventTypes) ? req.body.eventTypes.map(String) : [];
    if (!url || events.length === 0) {
      res.status(400).json({ error: "url and eventTypes[] required" });
      return;
    }
    // Resolve the branch the subscription will be pinned to.
    //   - branch-scoped admins: always pinned to their JWT branch
    //     (any body.branchId is silently ignored — branch-injection guard).
    //   - org/super admins: may pass branchId=null/undefined for an org-wide
    //     subscription, or a specific branchId to scope it to one branch.
    const u = (req as any).user;
    const isAdmin = u?.role === "org_admin" || u?.role === "super_admin";
    let branchId: number | null = null;
    if (isAdmin) {
      const raw = req.body?.branchId;
      if (raw !== undefined && raw !== null && raw !== "") {
        const n = Number(raw);
        if (!Number.isInteger(n) || n <= 0) {
          res.status(400).json({ error: "Invalid branchId" });
          return;
        }
        branchId = n;
      }
    } else {
      const b = requireUserBranchId(req, res);
      if (b === null) return;
      branchId = b;
    }
    try {
      const sub = await createSubscription({
        orgId: orgIdOf(req), branchId, url, eventTypes: events, createdBy: userIdOf(req),
      });
      res.status(201).json(sub);
    } catch (e) {
      if (e instanceof RetiredWebhookEventError) {
        res.status(400).json({
          error: e.message,
          code: e.code,
          retiredEvents: e.retiredEvents,
          docsUrl: e.docsUrl,
        });
        return;
      }
      if (e instanceof UnknownWebhookEventError) {
        res.status(400).json({
          error: e.message,
          code: e.code,
          unknownEvents: e.unknownEvents,
          suggestions: e.suggestions,
          docsUrl: e.docsUrl,
        });
        return;
      }
      res.status(400).json({ error: (e as Error).message });
    }
  }
);

router.get(
  "/public-api/webhooks",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const scope = resolveRequestBranchScope(req);
    // Optional server-side sort/threshold filters. Validation lives in
    // the service (allow-list for sort, finite/positive for thresholds);
    // anything else is treated as "no filter" so a malformed query
    // string just falls back to the default unfiltered listing.
    const sortRaw = typeof req.query.sort === "string" ? req.query.sort : "";
    // Allow-list mirrors ALLOWED_SUB_SORTS in webhooks.ts. The url/branch/
    // events sorts (Task #354) join the existing storage sorts so a "sort
    // by Events" on a paginated org reorders the entire result set, not
    // just the visible page.
    const sort = ([
      "bytes_desc", "bytes_asc", "rows_desc", "rows_asc",
      "url_desc", "url_asc",
      "branch_desc", "branch_asc",
      "events_desc", "events_asc",
    ] as const)
      .find((s) => s === sortRaw) ?? null;
    const minBytesRaw = typeof req.query.minBytes === "string" ? Number(req.query.minBytes) : NaN;
    const minRowsRaw  = typeof req.query.minRows  === "string" ? Number(req.query.minRows)  : NaN;
    // Optional limit/offset pagination. Anything missing/non-finite
    // falls back to the historical "all rows" behaviour so older
    // partner integrations and scripts keep working.
    const limitRaw = typeof req.query.limit === "string" ? Number(req.query.limit) : NaN;
    const offsetRaw = typeof req.query.offset === "string" ? Number(req.query.offset) : NaN;
    // Optional case-insensitive substring filter on the subscription
    // URL — lets admins jump straight to a known partner endpoint
    // when troubleshooting (e.g. ?url=acme.com/hooks).
    const urlQueryRaw = typeof req.query.url === "string" ? req.query.url : "";
    const out = await listSubscriptions(orgIdOf(req), scope, {
      sort,
      minBytes: Number.isFinite(minBytesRaw) ? minBytesRaw : null,
      minRows:  Number.isFinite(minRowsRaw)  ? minRowsRaw  : null,
      urlQuery: urlQueryRaw || null,
      limit:    Number.isFinite(limitRaw)    ? limitRaw    : null,
      offset:   Number.isFinite(offsetRaw)   ? offsetRaw   : null,
    });
    res.json({
      rows: out.rows,
      total: out.total,
      filteredTotal: out.filteredTotal,
      limit: out.limit,
      offset: out.offset,
    });
  }
);

// ── Admin: per-user saved filter views ────────────────────────────────────
//
// Saved views were previously stored only in localStorage on each device,
// which meant an admin who triaged on a laptop and then a tablet had to
// recreate the same chips on each device. Persisting per-user on the
// server makes the share/recurring-monitoring story complete.
//
// Routes are keyed by the authenticated user_id (not org-wide) so each
// admin's list of chips is private. Registered before the `/:id` numeric
// routes for clarity, even though those routes guard non-numeric ids.
router.get(
  "/public-api/webhooks/saved-views",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const callerRole = (req as { user?: { role?: string } }).user?.role ?? "";
    res.json({
      rows: await listSavedViews(orgIdOf(req), userId, { callerRole }),
    });
  }
);

router.post(
  "/public-api/webhooks/saved-views",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    // Three accepted body shapes:
    //   1. A single view object              -> upsert
    //   2. { views: [...] }                  -> upsert each (used by the
    //                                            first-load LS migration)
    //   3. { replace: true, views: [...] }   -> wholesale replacement of
    //                                            this user's list, in the
    //                                            given order. Used by the
    //                                            "Manage views" dialog so a
    //                                            mix of renames + reorders
    //                                            lands atomically.
    // Bad shapes are silently dropped — anything that survives
    // normalizeView is persisted.
    const body = req.body;
    const replace = body?.replace === true;
    const incoming = Array.isArray(body?.views)
      ? body.views
      : Array.isArray(body)
        ? body
        : [body];
    const accepted: NonNullable<ReturnType<typeof normalizeView>>[] = [];
    for (const raw of incoming) {
      const v = normalizeView(raw);
      if (v) accepted.push(v);
    }
    // Optional optimistic-concurrency token for the single-view upsert
    // path (Task #307). Sent by the client as the `updatedAt` it last
    // saw for this view; the server compares it to the current row's
    // `updated_at` and rejects with 409 if a teammate (or another tab
    // for the same admin) has already saved a newer version. Only
    // accepted on the single-view shape — the array/replace shapes
    // are used by the LS migration and the manage-views dialog,
    // neither of which has a per-row token to send.
    const expectedUpdatedAt =
      !replace && !Array.isArray(body) && !Array.isArray(body?.views) &&
      typeof body?.expectedUpdatedAt === "string"
        ? body.expectedUpdatedAt
        : undefined;
    // Role-gate per Task #298:
    //   - PUBLISHING a brand-new shared view requires org-admin
    //     privileges (org_admin or super_admin).
    //   - EDITING an existing shared view is allowed for the original
    //     author OR any org admin, even if the author has since lost
    //     their org-admin role (we don't want to strand someone's
    //     own published views just because their role changed).
    const callerRole = (req as { user?: { role?: string } }).user?.role ?? "";
    const isOrgAdmin = callerRole === "org_admin" || callerRole === "super_admin";
    const orgScopedIncoming = accepted.filter((v) => v.scope === "org");
    if (orgScopedIncoming.length > 0 && !isOrgAdmin) {
      // Allow only if EVERY incoming shared view already exists and
      // is owned by the caller (author-edit path). Mixed batches
      // (some new, some author-owned) still require org-admin so we
      // don't accidentally permit creation under the cover of an edit.
      let allOwnedByCaller = true;
      for (const v of orgScopedIncoming) {
        const author = await getSharedViewAuthor(orgIdOf(req), v.name);
        if (author === null || author !== userId) {
          allOwnedByCaller = false;
          break;
        }
      }
      if (!allOwnedByCaller) {
        res.status(403).json({ error: "shared_view_requires_org_admin" });
        return;
      }
    }
    if (replace) {
      // The replace path is for personal (per-user) chips only. If a
      // caller tries to send shared views through it, demote them
      // back to personal so the manage-views dialog can't accidentally
      // wipe the org-shared list. Shared views must be edited via
      // single-view upsert.
      const personalised = accepted.map((v) => ({ ...v, scope: "user" as const }));
      try {
        const rows = await replaceSavedViews({
          orgId: orgIdOf(req), userId, views: personalised, callerRole,
        });
        res.json({ rows });
      } catch (e) {
        if (e instanceof DuplicateSavedViewNameError) {
          res.status(400).json({ error: "duplicate_name", name: e.name });
          return;
        }
        throw e;
      }
      return;
    }
    if (accepted.length === 0) {
      res.status(400).json({ error: "no_valid_view" });
      return;
    }
    try {
      for (const v of accepted) {
        // For shared views, capture the prior author BEFORE the upsert so
        // we can decide whether this is an "edit by someone else" worth
        // notifying other admins about. Brand-new shared views (author
        // is null) don't fire a notification — they show up naturally
        // in everyone's chip list on next refresh.
        let priorAuthor: number | null = null;
        if (v.scope === "org") {
          priorAuthor = await getSharedViewAuthor(orgIdOf(req), v.name);
        }
        await upsertSavedView({
          orgId: orgIdOf(req),
          userId,
          view: v,
          // OCC token only applies to the single-view upsert. The
          // route only populates `expectedUpdatedAt` when the body
          // shape is a single view object, but belt-and-braces gate
          // here too: if multiple views slipped through (bad client),
          // we'd skip the token rather than mis-apply one expected
          // watermark across multiple rows.
          expectedUpdatedAt:
            accepted.length === 1 ? expectedUpdatedAt : undefined,
        });
        if (v.scope === "org" && priorAuthor !== null && priorAuthor !== userId) {
          // Snapshot the post-edit filter values (Task #359) so the
          // audit panel can render a per-row "what changed" diff and
          // the older Apply button can restore THIS specific edit's
          // state — not the live chip's current state, which made
          // earlier rows feel redundant when the same view was
          // edited multiple times in a row.
          await recordSharedViewEvent({
            orgId: orgIdOf(req),
            actorUserId: userId,
            viewName: v.name,
            action: "updated",
            snapshot: {
              subSort: v.subSort,
              minMb: v.minMb,
              minRows: v.minRows,
              subUrlQuery: v.subUrlQuery,
            },
          });
        }
      }
    } catch (e) {
      if (e instanceof DuplicateSharedViewNameError) {
        res.status(409).json({ error: "shared_name_taken", name: e.name });
        return;
      }
      // Optimistic-concurrency conflict (Task #307). Hand back the
      // current server-side row so the conflicting tab can show
      // "this is what's there now" and let the user re-apply if
      // they want, instead of silently clobbering it.
      if (e instanceof StaleSavedViewError) {
        res.status(409).json({
          error: "stale_view",
          name: e.name,
          current: e.current,
        });
        return;
      }
      throw e;
    }
    res.json({
      rows: await listSavedViews(orgIdOf(req), userId, { callerRole }),
    });
  }
);

// Per-user prefs for org-shared chips (Task #312). Lets each admin pin
// a shared chip to the front of their personal chip row, or hide one
// they don't care about. Both flags are scoped to the caller; the
// underlying shared row (and every other admin's view of it) is
// untouched. PUT (rather than POST) because the (org_id, user_id, name)
// triple is idempotent — the body fully describes the new pref state
// for that chip.
router.put(
  "/public-api/webhooks/saved-views/shared-prefs/:name",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const name = String(req.params.name || "").trim();
    if (!name) { res.status(400).json({ error: "name_required" }); return; }
    const body = req.body ?? {};
    // `pinned` and `hidden` are independent — admins can hide a chip
    // and still keep its (now-irrelevant) pinned state, or pin without
    // touching hidden. We treat anything other than a boolean as
    // "leave unchanged" rather than fail loudly so the client can send
    // partial updates without ceremony.
    const pinned = typeof body.pinned === "boolean" ? body.pinned : undefined;
    const hidden = typeof body.hidden === "boolean" ? body.hidden : undefined;
    // Task #451: optional one-line "why" the hider supplied. Only
    // meaningful on the hide=true path; we still parse it on every
    // request so a stray field on a pin-only PUT silently no-ops
    // rather than 400ing (the upsert helper preserves the existing
    // reason when hidden is undefined). Trim + length-cap here so
    // the service layer + DB never see oversized input — 200 chars
    // matches the cap on subUrlQuery elsewhere on this surface and
    // is comfortably more than the "one line" the textarea hints at,
    // while keeping the column small enough to stay inline in the
    // popover without wrap-induced layout jumps. An empty trimmed
    // string collapses to null so the upsert writes NULL (not "")
    // — the popover's "render only when present" check stays a
    // single truthy guard.
    //
    // Task #972: a reason-only PUT (no `pinned`, no `hidden`) is now
    // a first-class shape. The service treats it as "update the
    // rationale on the caller's existing hidden=true prefs row,
    // leave hidden / hidden_at alone" so admins can tweak the
    // explanation later without unhiding and re-hiding (which would
    // clobber the original hidden_at and make the drill-down's
    // "Hidden N days ago" clock lie).
    let hideReason: string | null | undefined;
    if (typeof body.hideReason === "string") {
      const trimmed = body.hideReason.trim().slice(0, HIDE_REASON_MAX_LEN);
      hideReason = trimmed.length > 0 ? trimmed : null;
    } else if (body.hideReason === null) {
      hideReason = null;
    } else {
      hideReason = undefined;
    }
    if (
      pinned === undefined
      && hidden === undefined
      && hideReason === undefined
    ) {
      res.status(400).json({ error: "no_changes" });
      return;
    }
    const ok = await setSharedViewPref({
      orgId: orgIdOf(req), userId, name, pinned, hidden, hideReason,
    });
    if (!ok) { res.status(404).json({ error: "not_found" }); return; }
    const callerRole = (req as { user?: { role?: string } }).user?.role ?? "";
    res.json({
      rows: await listSavedViews(orgIdOf(req), userId, { callerRole }),
    });
  }
);

// Bulk variant of the shared-prefs PUT above (Task #408). The chip-row
// "Unhide all" affordance previously fanned out one PUT per chip via
// Promise.all; each round-trip carried its own DB write, query
// invalidation, and saved-views re-list. This single endpoint applies
// the toggle to every named chip in one transaction and returns the
// refreshed saved-views list once, so the UI can disable the button
// against a single in-flight mutation instead of juggling N
// per-chip pending states. Body: `{ names: string[], hidden: boolean }`.
// `names` may be empty (no-op), and individual names that don't
// resolve to an org-shared row in the caller's org are silently
// skipped (the most common cause is a teammate unsharing the chip
// between dialog-open and click).
router.put(
  "/public-api/webhooks/saved-views/shared-prefs-bulk",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const body = req.body ?? {};
    if (!Array.isArray(body.names)) {
      res.status(400).json({ error: "names_required" });
      return;
    }
    if (typeof body.hidden !== "boolean") {
      res.status(400).json({ error: "hidden_required" });
      return;
    }
    // De-dup and trim defensively, matching the shared-prefs-order
    // route's input-cleansing pattern. An empty resulting list is a
    // valid no-op so the client doesn't have to special-case "nothing
    // to change" before firing.
    const names: string[] = [];
    const seen = new Set<string>();
    for (const raw of body.names) {
      if (typeof raw !== "string") continue;
      const t = raw.trim();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      names.push(t);
    }
    const result = await setSharedViewPrefsBulk({
      orgId: orgIdOf(req), userId, names, hidden: body.hidden,
    });
    const callerRole = (req as { user?: { role?: string } }).user?.role ?? "";
    res.json({
      rows: await listSavedViews(orgIdOf(req), userId, { callerRole }),
      updated: result.updated,
      skipped: result.skipped,
      // Task #615: companion to the chip-row "Unhide all" toast. The
      // service stages a one-shot recovery token + the prior hidden
      // snapshot whenever the bulk action actually unhid at least one
      // chip; both are null on the hide path AND on a no-op unhide
      // (every requested name was already visible). The client uses
      // `undoToken` to fire the POST below and `prior` mainly as a
      // diagnostics surface — the staging row carries the same payload
      // server-side so the undo POST doesn't require it.
      undoToken: result.undoToken,
      prior: result.prior,
    });
  }
);

// Task #615 — companion to the bulk PUT above. Re-hides every chip in
// the staged snapshot (with their original `hidden_at` clocks) for
// the matching (orgId, userId, token) triple, so a stray click on
// chip-row "Unhide all" can be reversed within the toast's recovery
// window. Mirrors the default-view `history/undo` route's three-way
// failure shape (Task #540) so the toast can render copy that matches
// what actually happened — `undo_expired` for an honest-but-late
// click, `undo_consumed` for a token that's already been used (or
// is bogus), and `undo_not_yours` for a cross-user replay (where the
// staging row is preserved so the rightful owner can still claim it).
router.post(
  "/public-api/webhooks/saved-views/shared-prefs-bulk/undo",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const token = String(req.body?.token ?? "").trim();
    if (!token) {
      res.status(400).json({ error: "token_required" });
      return;
    }
    const result = await undoSharedViewPrefsBulk(
      orgIdOf(req), userId, token,
    );
    if (!result.ok) {
      const errorCode =
        result.reason === "expired" ? "undo_expired"
        : result.reason === "not_yours" ? "undo_not_yours"
        : "undo_consumed";
      res.status(410).json({ error: errorCode });
      return;
    }
    // Echo the refreshed saved-views list so the chip row reconciles
    // in a single round-trip — same shape as the bulk PUT above so
    // the client uses the same `mergeSavedViews` reducer.
    const callerRole = (req as { user?: { role?: string } }).user?.role ?? "";
    res.json({
      ok: true,
      restored: result.restored,
      rows: await listSavedViews(orgIdOf(req), userId, { callerRole }),
    });
  }
);

// Drill-down for the "N admins have hidden this" tooltip (Task #403).
// The aggregate `hiddenByCount` returned by the saved-views read tells
// the author "three teammates have hidden this chip" but doesn't say
// WHO — three people from one team is a very different signal than
// three random admins. This endpoint returns the names + per-user
// "hidden at" timestamps so the chip's tooltip/popover can render the
// list. Org-scoped via `orgIdOf(req)`; the service layer additionally
// gates on (author || org admin) so a peer branch admin who can SEE
// the count can't drill into the names. The caller themselves is
// excluded from the list so it mirrors the aggregate exactly.
router.get(
  "/public-api/webhooks/saved-views/:name/hiders",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const name = String(req.params.name || "").trim();
    if (!name) { res.status(400).json({ error: "name_required" }); return; }
    const callerRole = (req as { user?: { role?: string } }).user?.role ?? "";
    const result = await listSharedViewHiders({
      orgId: orgIdOf(req),
      viewName: name,
      callerUserId: userId,
      callerRole,
    });
    if (!result.ok) {
      if (result.reason === "not_found") {
        res.status(404).json({ error: "not_found" });
        return;
      }
      res.status(403).json({ error: "forbidden" });
      return;
    }
    res.json({ hiders: result.hiders });
  }
);

// Per-chip "notify me when admins hide this" toggle (Task #404).
// Restricted to the chip's original author so a peer admin can't
// flip another author's notification settings on their behalf — the
// author check mirrors the DELETE endpoint's "only the author or an
// org admin may remove a shared view" pattern, but tightened: even
// an org admin cannot opt the author out, since it's a personal
// preference (the org admin can still remove the chip outright if
// they want it gone). Returns the refreshed saved-views payload so
// the caller can render the new state without an extra round-trip.
router.put(
  "/public-api/webhooks/saved-views/notify-on-hide/:name",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const name = String(req.params.name || "").trim();
    if (!name) { res.status(400).json({ error: "name_required" }); return; }
    const body = req.body ?? {};
    if (typeof body.notifyOnHide !== "boolean") {
      res.status(400).json({ error: "notifyOnHide_required" });
      return;
    }
    // Author-only gate. We check ahead of the UPDATE so we can return
    // a clean 403 rather than relying on the UPDATE's WHERE clause to
    // silently no-op (which would surface as a confusing 200-with-
    // unchanged-state from the client's point of view).
    const author = await getSharedViewAuthor(orgIdOf(req), name);
    if (author === null) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (author !== userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    const ok = await setSharedViewNotifyOnHide({
      orgId: orgIdOf(req),
      userId,
      name,
      notifyOnHide: body.notifyOnHide,
    });
    if (!ok) { res.status(404).json({ error: "not_found" }); return; }
    const callerRole = (req as { user?: { role?: string } }).user?.role ?? "";
    res.json({
      rows: await listSavedViews(orgIdOf(req), userId, { callerRole }),
    });
  }
);

// Task #461 — bulk variant of the per-chip notify-on-hide PUT above.
// Lets an admin who publishes lots of shared chips toggle the heads-up
// preference on many chips in one round-trip from the new bulk pane on
// this page, without bypassing the author-only gate: the service-layer
// UPDATE is scoped to `user_id = ${userId}` so even chips named in the
// body that the caller doesn't own are silently skipped at the SQL
// layer (and reported back in `skipped` so the UI can warn). Returns
// the refreshed saved-views payload so the chip controls render the
// new state without an extra round-trip — same shape as the per-chip
// route above so the client uses the same `mergeSavedViews` reducer.
router.put(
  "/public-api/webhooks/saved-views/notify-on-hide-bulk",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const body = req.body ?? {};
    if (!Array.isArray(body.names)) {
      res.status(400).json({ error: "names_required" });
      return;
    }
    if (typeof body.notifyOnHide !== "boolean") {
      res.status(400).json({ error: "notifyOnHide_required" });
      return;
    }
    // De-dup and trim defensively — same input-cleansing pattern as
    // shared-prefs-bulk above. An empty resulting list is a valid
    // no-op so the client doesn't have to special-case it.
    const names: string[] = [];
    const seen = new Set<string>();
    for (const raw of body.names) {
      if (typeof raw !== "string") continue;
      const t = raw.trim();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      names.push(t);
    }
    const result = await setSharedViewNotifyOnHideBulk({
      orgId: orgIdOf(req), userId, names, notifyOnHide: body.notifyOnHide,
    });
    const callerRole = (req as { user?: { role?: string } }).user?.role ?? "";
    res.json({
      rows: await listSavedViews(orgIdOf(req), userId, { callerRole }),
      updated: result.updated,
      skipped: result.skipped,
    });
  }
);

// Task #461 — read/write the caller's user-level "notify on hide"
// default. Brand-new shared chips the caller publishes inherit this
// at insert time so an author can opt new chips out without having
// to remember to flip the per-chip toggle each time. The default is
// keyed per (org, user); reading without a stored row returns TRUE
// so existing behaviour is unchanged for admins who never visit the
// new pane. Author bookkeeping is implicit — there is no "author"
// concept on the default itself, the caller IS the author of any
// chip whose default this applies to.
router.get(
  "/public-api/webhooks/saved-views/notify-on-hide-default",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const notifyOnHide = await getNotifyOnHideDefault(orgIdOf(req), userId);
    res.json({ notifyOnHide });
  }
);
router.put(
  "/public-api/webhooks/saved-views/notify-on-hide-default",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const body = req.body ?? {};
    if (typeof body.notifyOnHide !== "boolean") {
      res.status(400).json({ error: "notifyOnHide_required" });
      return;
    }
    await setNotifyOnHideDefault({
      orgId: orgIdOf(req), userId, notifyOnHide: body.notifyOnHide,
    });
    res.json({ notifyOnHide: body.notifyOnHide });
  }
);

// Per-author opt-in for the daily/weekly hide-notification digest
// (Task #462). Returns the caller's current preference plus the
// derived `lastSentAt` / `lastPeriodId` so the UI can show "last
// digest sent X ago, next one in Y". User-scoped — there is no
// admin override here because the digest is the author's personal
// inbox preference, parallel to the per-chip notify_on_hide
// toggle but rolled up across every chip they own.
router.get(
  "/public-api/webhooks/saved-views/hide-digest-preference",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const pref = await getAuthorDigestPreference(userId);
    res.json({ preference: pref });
  },
);

router.put(
  "/public-api/webhooks/saved-views/hide-digest-preference",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const body = req.body ?? {};
    const patch: { enabled?: boolean; frequency?: AuthorDigestFrequency } = {};
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") {
        res.status(400).json({ error: "enabled_must_be_boolean" });
        return;
      }
      patch.enabled = body.enabled;
    }
    if (body.frequency !== undefined) {
      if (body.frequency !== "daily" && body.frequency !== "weekly") {
        res.status(400).json({ error: "frequency_invalid" });
        return;
      }
      patch.frequency = body.frequency;
    }
    const pref = await setAuthorDigestPreference(userId, patch);
    res.json({ preference: pref });
  },
);

// Bulk reorder for the caller's pinned shared chips (Task #319). The
// body is the desired final order (`{ names: [...] }`); the server
// renumbers `pin_sort_order` accordingly. Only currently-pinned shared
// rows for the caller are touched, so a stale name in the list (e.g.
// the chip was unpinned in another tab between dialog-open and Save)
// is silently ignored rather than 404. PUT because the result is
// idempotent — sending the same body twice produces the same state.
router.put(
  "/public-api/webhooks/saved-views/shared-prefs-order",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const body = req.body ?? {};
    if (!Array.isArray(body.names)) {
      res.status(400).json({ error: "names_required" });
      return;
    }
    // De-dup and trim defensively. Empty/non-string entries are
    // dropped; an empty resulting list is still accepted (no-op) so
    // the client doesn't have to special-case "nothing to reorder".
    const names: string[] = [];
    const seen = new Set<string>();
    for (const raw of body.names) {
      if (typeof raw !== "string") continue;
      const t = raw.trim();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      names.push(t);
    }
    await reorderPinnedSharedViews({
      orgId: orgIdOf(req), userId, names,
    });
    const callerRole = (req as { user?: { role?: string } }).user?.role ?? "";
    res.json({
      rows: await listSavedViews(orgIdOf(req), userId, { callerRole }),
    });
  }
);

// ── Admin: shared-view presence ping/clear/list (Task #324) ──────────────
//
// Lightweight "this admin currently has the Save dialog open for view X"
// state. POST is the heartbeat (Save dialog opens, then once every few
// seconds while it stays open). DELETE is the explicit release on
// dialog close — the in-memory TTL also reaps abandoned pings within
// ~12s if a tab gets closed without the chance to send the DELETE.
// GET seeds the chip-row indicator on first load / SSE reconnect so a
// late-arriving admin sees existing editors immediately.
//
// Restricted to admin roles, like the rest of the saved-views surface.
//
// IMPORTANT (Task #471): these handlers MUST be registered BEFORE the
// generic `DELETE /public-api/webhooks/saved-views/:name` handler
// below. Express matches routes in declaration order, so if `/:name`
// is registered first it greedily swallows `DELETE /presence` (with
// `:name === "presence"`) and the explicit "I closed the Save dialog"
// release silently 404s — leaving the badge on every other admin's
// screen until the ~12s TTL + 5s sweep tick clears it (~17s of
// staleness). Keep the presence block here, above the `/:name` routes.
router.post(
  "/public-api/webhooks/saved-views/presence",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const viewName = String(req.body?.viewName ?? "").trim();
    if (!viewName) { res.status(400).json({ error: "viewName_required" }); return; }
    if (viewName.length > 200) {
      // Defensive bound — shared view names cap at 60 chars in the UI,
      // but the presence map is keyed by name string and we don't want
      // a malformed client running unbounded keys through the map.
      res.status(400).json({ error: "viewName_too_long" });
      return;
    }
    const orgId = orgIdOf(req);
    // Server-side scope guard (Task #324). The client only pings while
    // the "Share with my org" toggle is on, but we re-verify on the
    // server so a tampered or buggy client can't seed the org-wide
    // presence map with arbitrary names — which would surface a
    // misleading "X is editing this shared view" indicator on names
    // that have nothing to do with the org-wide chip row.
    //
    // We allow either:
    //   (a) an existing org-scoped row with this name in the caller's
    //       org — the normal "edit an existing shared view" path, or
    //   (b) no row at all in the caller's org for this name — the
    //       well-known "Save as new shared view" path where the admin
    //       is typing a brand-new name that hasn't been persisted yet.
    //
    // A personal-scope row with the same name from any user in the org
    // is rejected: the chip row in the UI scopes presence to *shared*
    // chips, so pinging a personal name would only surface in the
    // wrong place (or nowhere) and is the spoof shape worth blocking.
    // We probe explicitly for an org row first so the "shared row
    // exists alongside a personal row of the same name" case (allowed
    // by the table's partial unique index) still resolves to allow.
    const orgRow = await db.execute(sql`
      SELECT 1 AS hit FROM webhook_saved_views
       WHERE org_id = ${orgId} AND name = ${viewName} AND scope = 'org'
       LIMIT 1
    `);
    const hasOrgRow = ((orgRow as unknown as { rows: unknown[] }).rows.length) > 0;
    if (!hasOrgRow) {
      const userRow = await db.execute(sql`
        SELECT 1 AS hit FROM webhook_saved_views
         WHERE org_id = ${orgId} AND name = ${viewName} AND scope = 'user'
         LIMIT 1
      `);
      const hasUserRow = ((userRow as unknown as { rows: unknown[] }).rows.length) > 0;
      if (hasUserRow) {
        res.status(403).json({ error: "view_not_shared" });
        return;
      }
    }
    // Optional activity hint (Task #400). The client tracks the last
    // moment the editor actually did something in the Save dialog
    // (typed in the name field, toggled the share checkbox, etc.) and
    // forwards it here as epoch ms so the server can render an "idle"
    // state on chip-row avatars *while* the heartbeat keeps the
    // presence row alive. Missing/non-finite values pass through as
    // undefined and the service preserves whatever was previously
    // recorded — a pure heartbeat never silently bumps activity.
    const rawActivity = req.body?.activityAt;
    const activityAt =
      typeof rawActivity === "number" && Number.isFinite(rawActivity)
        ? rawActivity
        : undefined;
    await pingSharedViewPresence({ orgId, userId, viewName, activityAt });
    res.json({ ok: true });
  },
);

router.delete(
  "/public-api/webhooks/saved-views/presence",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    // Accept the view name on either the body (browsers happily send
    // a DELETE body) or the query string (sendBeacon path on tab
    // close, which can only emit POST/PING-shaped requests).
    const fromBody = String(req.body?.viewName ?? "").trim();
    const fromQuery = typeof req.query.viewName === "string"
      ? req.query.viewName.trim()
      : "";
    const viewName = fromBody || fromQuery;
    if (!viewName) { res.status(400).json({ error: "viewName_required" }); return; }
    clearSharedViewPresence({ orgId: orgIdOf(req), userId, viewName });
    res.json({ ok: true });
  },
);

router.get(
  "/public-api/webhooks/saved-views/presence",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    res.json({ rows: listSharedViewPresenceForOrg(orgIdOf(req)) });
  },
);

router.delete(
  "/public-api/webhooks/saved-views/:name",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const name = String(req.params.name || "").trim();
    if (!name) { res.status(400).json({ error: "name_required" }); return; }
    // ?scope=org targets an org-shared view; otherwise we delete the
    // caller's personal view of the same name. Per Task #298, removing
    // a shared view is restricted to the original author or any org
    // admin (so a teammate can clean up after an admin who left).
    const scopeRaw = typeof req.query.scope === "string" ? req.query.scope : "";
    if (scopeRaw === "org") {
      const callerRole = (req as { user?: { role?: string } }).user?.role ?? "";
      const isOrgAdmin = callerRole === "org_admin" || callerRole === "super_admin";
      const author = await getSharedViewAuthor(orgIdOf(req), name);
      if (author === null) { res.status(404).json({ error: "not_found" }); return; }
      if (!isOrgAdmin && author !== userId) {
        res.status(403).json({ error: "forbidden" });
        return;
      }
      const removed = await deleteSharedSavedView(orgIdOf(req), name, userId);
      if (removed === null) { res.status(404).json({ error: "not_found" }); return; }
      // Only notify other admins when the deleter is NOT the original
      // author — an admin removing their own published view doesn't
      // need to surprise themselves with a toast.
      if (removed.userId !== userId) {
        // Carry the row's pre-delete filter snapshot (Task #359) into
        // the event so the audit panel can still render a compact
        // filter summary AND let admins click Apply on the event to
        // restore those exact filters into their live chip — even
        // though the underlying shared-view row no longer exists.
        await recordSharedViewEvent({
          orgId: orgIdOf(req),
          actorUserId: userId,
          viewName: name,
          action: "deleted",
          snapshot: removed.snapshot,
        });
      }
      // Task #614: hand back the one-shot `undoToken` so the chip-row
      // toast can render an "Undo (Ns) → Expired" affordance just
      // like the Default-view history clear flow already does. The
      // token is scoped to the caller (org_id + user_id) and one-
      // shot — see `undoDeleteSavedView` for the per-failure-mode
      // copy the toast picks up.
      res.json({ ok: true, undoToken: removed.undoToken });
      return;
    }
    const result = await deleteSavedView(orgIdOf(req), userId, name);
    if (!result.ok) { res.status(404).json({ error: "not_found" }); return; }
    // Task #614: same `undoToken` contract as the shared-view branch
    // above so the frontend doesn't have to branch on scope.
    res.json({ ok: true, undoToken: result.undoToken });
  }
);

// Task #614 — companion to the chip-row DELETE above. Re-inserts the
// row that was just deleted, keyed by the one-shot `token` the
// DELETE handed back. Per-user gate is enforced server-side
// (token + JWT must agree on orgId+userId) so a leaked token can't
// be replayed under another admin's session.
//
// Three distinct "this won't work" cases collapse to HTTP 410, plus
// one 409 case for a name conflict, mirroring the Default-view
// history undo route's discriminated error contract:
//   - undo_expired   → row existed for this admin but past expires_at
//                      (the only failure an honest admin will hit)
//   - undo_consumed  → no row matches the token at all (already used,
//                      or bogus / stale from a second tab)
//   - undo_not_yours → row exists but belongs to a different admin
//                      (cross-user replay; the row stays in place so
//                      the rightful owner can still claim it)
//   - undo_name_taken → staging row was valid but a chip with the
//                       same name has been re-created in the
//                       meantime, so the re-INSERT would PK-conflict.
//                       Returned as 409 to distinguish "the window
//                       hasn't moved" from the 410 expiry codes.
router.post(
  "/public-api/webhooks/saved-views/undo",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const token = String(req.body?.token ?? "").trim();
    if (!token) {
      res.status(400).json({ error: "token_required" });
      return;
    }
    const result = await undoDeleteSavedView(orgIdOf(req), userId, token);
    if (!result.ok) {
      if (result.reason === "name_taken") {
        res.status(409).json({ error: "undo_name_taken" });
        return;
      }
      const errorCode =
        result.reason === "expired" ? "undo_expired"
        : result.reason === "not_yours" ? "undo_not_yours"
        : "undo_consumed";
      res.status(410).json({ error: errorCode });
      return;
    }
    res.json({ ok: true, scope: result.scope, name: result.name });
  }
);

// ── Admin: shared-view change feed (realtime SSE) ─────────────────────────
//
// Push channel for shared-view edits/deletes (Task #316). The poll
// endpoint below stays in place as a safety net; this stream lets the
// WebhookSubscriptions page toast within seconds of the editor clicking
// Save instead of waiting up to 60s for the next poll.
//
// Auth comes via query token because EventSource cannot send headers,
// mirroring the existing `/notifications/admin-alerts/stream` pattern.
// We filter the channel by the caller's `orgId` so events from other
// tenants never reach this connection, and skip events authored by
// the caller so they don't toast their own click — same rules the
// REST poll already enforces in `listSharedViewEvents`.

router.get(
  "/public-api/webhooks/saved-views/events/stream",
  async (req, res) => {
    const token =
      (req.query.token as string) ||
      req.headers.authorization?.replace("Bearer ", "");
    if (!token) {
      res.status(401).json({ error: "Auth required" });
      return;
    }
    const auth = await authenticateToken(token);
    if (!auth.ok) {
      const body: { error: string; code?: string } = { error: auth.error };
      if (auth.code) body.code = auth.code;
      res.status(auth.status).json(body);
      return;
    }
    const role = auth.payload.role;
    if (
      role !== "org_admin" &&
      role !== "super_admin" &&
      role !== "branch_admin"
    ) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    const callerOrgId = Number(
      (auth.payload as { orgId?: number; org_id?: number }).orgId ??
        (auth.payload as { orgId?: number; org_id?: number }).org_id ??
        0,
    );
    const callerUserId = Number(
      (auth.payload as { userId?: number; id?: number }).userId ??
        (auth.payload as { userId?: number; id?: number }).id ??
        0,
    );
    if (!callerOrgId || !callerUserId) {
      res.status(401).json({ error: "Token missing organization assignment" });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const send = (eventName: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const handler = (payload: Record<string, unknown>) => {
      const evtOrgId = Number(payload.orgId ?? 0);
      const evtActorId = Number(payload.actorUserId ?? 0);
      // Filter to this admin's tenant and skip the actor's own events
      // — matches the REST poll's filtering exactly so the SSE and
      // poll paths agree on which events a given client should see.
      if (evtOrgId !== callerOrgId) return;
      if (evtActorId === callerUserId) return;
      // Targeted-event scoping (Task #404). Events with a non-null
      // `targetUserId` are private notifications addressed to one
      // specific user — currently only the chip-author "your shared
      // chip was hidden by <admin>" heads-up. Drop the event for
      // every subscriber whose user id doesn't match the addressee
      // so the heads-up only reaches the chip's author. Broadcast
      // events (targetUserId == null) keep going to every subscriber
      // in the org so the existing edit/delete toast behaviour is
      // preserved exactly.
      const evtTargetRaw = payload.targetUserId;
      const evtTarget =
        typeof evtTargetRaw === "number" && Number.isFinite(evtTargetRaw)
          ? evtTargetRaw
          : null;
      if (evtTarget !== null && evtTarget !== callerUserId) return;
      send("shared_view_event", payload);
    };
    emitter.on(SHARED_VIEW_EVENTS_CHANNEL, handler);

    // Presence pushes (Task #324). Same SSE connection serves both
    // edit-events and "Bailey is editing this shared view…" indicators
    // so every open WebhookSubscriptions tab gets one socket. We forward
    // all in-org presence updates verbatim — the editor list already
    // contains everyone present (including the caller themselves), so
    // the client can render a self-aware indicator without needing the
    // actor-id filter we apply to edit events.
    const presenceHandler = (payload: Record<string, unknown>) => {
      const evtOrgId = Number(payload.orgId ?? 0);
      if (evtOrgId !== callerOrgId) return;
      send("shared_view_presence", payload);
    };
    emitter.on(SHARED_VIEW_PRESENCE_CHANNEL, presenceHandler);

    // Cross-replica live-stream lease for the tab-crash fast clear
    // (Task #623). Acquire BEFORE sending `ready` so a tab that
    // dies the instant after stream establishment is still covered
    // by the fast path. If acquire fails, end the stream — keeping
    // an unleased SSE alive would create an "untracked" live
    // stream that another counted close could falsely claim was
    // last, evicting presence rows belonging to this very tab.
    let leaseStreamId: string | null = null;
    let closed = false;
    let heartbeat: NodeJS.Timeout | null = null;

    const teardownListeners = (): void => {
      if (heartbeat) clearInterval(heartbeat);
      emitter.off(SHARED_VIEW_EVENTS_CHANNEL, handler);
      emitter.off(SHARED_VIEW_PRESENCE_CHANNEL, presenceHandler);
    };

    const fireFastClearIfLast = (wasLast: boolean): void => {
      if (wasLast) {
        clearAllSharedViewPresenceForUser({
          orgId: callerOrgId,
          userId: callerUserId,
        });
      }
    };

    const releaseAndMaybeClear = (id: string, label: string): void => {
      releaseStreamLease({
        orgId: callerOrgId,
        userId: callerUserId,
        streamId: id,
      })
        .then(fireFastClearIfLast)
        .catch((err) => {
          req.log?.error(
            { err },
            `[PublicAPI] saved-views stream lease release failed (${label}); TTL sweeper still applies`,
          );
        });
    };

    req.on("close", () => {
      closed = true;
      teardownListeners();
      if (!res.writableEnded) res.end();
      const id = leaseStreamId;
      if (id !== null) releaseAndMaybeClear(id, "close");
    });

    try {
      const acquired = await acquireStreamLease({
        orgId: callerOrgId,
        userId: callerUserId,
      });
      if (closed) {
        // Client dropped while we were awaiting Redis; the close
        // handler already ran with leaseStreamId === null and did
        // not release. Release now so we don't leak the lease.
        releaseAndMaybeClear(acquired, "release-after-close");
        return;
      }
      leaseStreamId = acquired;
    } catch (err) {
      req.log?.error(
        { err },
        "[PublicAPI] saved-views stream lease acquire failed; closing SSE so an untracked stream cannot trigger false fast-clear (TTL sweeper still applies)",
      );
      // Tear down listeners and end the stream. The client's
      // EventSource will auto-reconnect; the next attempt either
      // acquires successfully (Redis recovered) or hits this same
      // path again. Both keep the fail-closed invariant intact:
      // there is never a live SSE for this user that isn't counted
      // in the global lease hash.
      teardownListeners();
      if (!res.writableEnded) res.end();
      return;
    }

    // Send `ready` only after the lease is held. The client treats
    // `ready` as the signal that the SSE socket is fully wired up;
    // that contract is unchanged — only its timing shifts by one
    // Redis round trip.
    send("ready", { ts: Date.now() });

    heartbeat = setInterval(() => {
      if (res.writableEnded) {
        if (heartbeat) clearInterval(heartbeat);
        return;
      }
      res.write(`: heartbeat ${Date.now()}\n\n`);
      const id = leaseStreamId;
      if (id !== null) {
        // Bump the Redis hash TTL so a long-lived SSE never expires
        // its lease under the user. Errors are logged and swallowed:
        // a missed refresh can at worst expire the lease early, and
        // the next heartbeat will recreate it.
        refreshStreamLease({
          orgId: callerOrgId,
          userId: callerUserId,
          streamId: id,
        }).catch((err) => {
          req.log?.warn(
            { err },
            "[PublicAPI] saved-views stream lease refresh failed",
          );
        });
      }
    }, 30000);
  },
);

// ── Admin: shared-view change feed ────────────────────────────────────────
//
// Surfaces "another admin in your org just edited/deleted this shared
// view" events so the WebhookSubscriptions page can pop a toast on
// the next poll instead of letting the change appear silently next
// reload. Per Task #311 the actor's own events are filtered out so
// nobody gets a toast for their own click.
router.get(
  "/public-api/webhooks/saved-views/events",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    // Cursor is the last event id the client has already toasted (a
    // SERIAL primary key — monotonic and snapshot-consistent, unlike a
    // wall-clock timestamp which can race with in-flight inserts).
    // Missing/0 cursor means "first poll for this admin" — we return
    // the most recent batch (capped) so an admin who was offline when
    // a teammate edited a shared view still sees it on their next
    // page load instead of having the change appear silently.
    const sinceRaw = Number(req.query.sinceId);
    const sinceId = Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : 0;
    // Task #315 — the WebhookSubscriptions history panel reuses this
    // endpoint with `?includeSelf=1` (so admins see their own audit
    // trail), `?beforeId=` (page older), and an explicit `?limit=` up
    // to 100. The toast pipeline omits all three so the existing
    // exclude-actor + sinceId-only behaviour is preserved.
    const includeSelfRaw = String(req.query.includeSelf ?? "").toLowerCase();
    const includeSelf = includeSelfRaw === "1" || includeSelfRaw === "true";
    const beforeRaw = Number(req.query.beforeId);
    const beforeId = Number.isFinite(beforeRaw) && beforeRaw > 0 ? beforeRaw : undefined;
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0
      ? Math.min(Math.floor(limitRaw), 100)
      : undefined;
    // Task #358 — optional history-panel filters. Only applied to the
    // `includeSelf=1` audit panel use case in practice; the toast
    // pipeline never sends them so the existing per-actor exclude
    // path is unaffected. We parse defensively here so the service
    // layer always receives sanitised values: `actorUserId` must be a
    // positive integer, `viewName` is a substring (caller-bounded
    // length to keep ILIKE patterns from going unbounded), and
    // `action` must be one of the two known values — anything else
    // is dropped silently so a malformed query string degrades to
    // "no extra filter" rather than 400ing the panel.
    const actorRaw = Number(req.query.actorUserId);
    const actorUserId = Number.isFinite(actorRaw) && actorRaw > 0
      ? Math.floor(actorRaw)
      : undefined;
    const viewNameRaw = req.query.viewName;
    const viewName = typeof viewNameRaw === "string" && viewNameRaw.trim().length > 0
      ? viewNameRaw.slice(0, 200)
      : undefined;
    const actionRaw = String(req.query.action ?? "").toLowerCase();
    const action =
      actionRaw === "updated"
      || actionRaw === "deleted"
      || actionRaw === "hidden_by"
        ? (actionRaw as "updated" | "deleted" | "hidden_by")
        : undefined;
    // Task #481 — `from` / `to` date-range bounds for the audit
    // history panel. Accepts any ISO 8601 string the client cares
    // to send (the panel sends start-of-day / end-of-day in UTC,
    // but a downstream automated consumer could send a finer
    // boundary). Anything that doesn't parse cleanly degrades to
    // "no date filter on that side" rather than 400ing the panel.
    const afterCreatedAt = parseIsoDateParam(req.query.afterCreatedAt);
    const beforeCreatedAt = parseIsoDateParam(req.query.beforeCreatedAt);
    const { events, nextCursor, oldestId } = await listSharedViewEvents({
      orgId: orgIdOf(req),
      ...(includeSelf ? {} : { excludeUserId: userId }),
      sinceId,
      ...(beforeId !== undefined ? { beforeId } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(actorUserId !== undefined ? { actorUserId } : {}),
      ...(viewName !== undefined ? { viewName } : {}),
      ...(action !== undefined ? { action } : {}),
      ...(afterCreatedAt !== undefined ? { afterCreatedAt } : {}),
      ...(beforeCreatedAt !== undefined ? { beforeCreatedAt } : {}),
      // Task #404 — the toast pipeline (includeSelf=false) ALSO
      // surfaces targeted "hidden_by" heads-ups addressed to the
      // caller. The audit history panel (includeSelf=true) leaves
      // this off so the org-wide log keeps returning broadcast
      // edit/delete events only — per-author hide notifications
      // would otherwise show up as "Updated" rows in the panel
      // and confuse the unrelated org-wide change log.
      ...(includeSelf ? {} : { targetedFor: userId }),
    });
    // Echo the post-sanitise filter values so the panel can detect a
    // silently-dropped filter and surface an inline hint next to it.
    const appliedFilters = {
      actorUserId: actorUserId ?? null,
      viewName: viewName ?? null,
      action: action ?? null,
      afterCreatedAt: afterCreatedAt ? afterCreatedAt.toISOString() : null,
      beforeCreatedAt: beforeCreatedAt ? beforeCreatedAt.toISOString() : null,
    };
    res.json({ events, nextCursor, oldestId, appliedFilters });
  }
);

// Task #358 — distinct actors who have appeared in the org's
// shared-view event log, used to populate the editor dropdown in the
// audit panel. Separate endpoint (rather than embedding in the events
// payload) so the dropdown stays stable across paginated/filtered
// queries — otherwise narrowing by actor would also narrow the
// dropdown to that one actor and lock the admin in.
router.get(
  "/public-api/webhooks/saved-views/events/actors",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const actors = await listSharedViewEventActors({ orgId: orgIdOf(req) });
    res.json({ actors });
  }
);

// Task #416 — CSV export of the shared-view audit history. Mirrors
// the JSON `/saved-views/events` endpoint above so the panel's
// active filters (editor / view-name / action — Task #358) translate
// directly to the file an admin downloads. Streams the matching
// events out as the response is being written so a large export
// doesn't have to materialise every row in memory; the underlying
// `streamSharedViewEvents` paginates the table newest-first via
// `id < beforeId` so concurrent inserts during the export simply
// stay out of the snapshot.
//
// An empty filter result still writes the header row (no body
// rows) — admins should get a downloadable file rather than a 404
// or a JSON error when their filters happen to match nothing.
router.get(
  "/public-api/webhooks/saved-views/events.csv",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    // Same param-parsing shape as the JSON list route so the audit
    // panel's existing filter state can be re-passed verbatim. We
    // intentionally drop the `sinceId` / `beforeId` / `limit`
    // params: the export is a snapshot of EVERY matching row, not a
    // page of the panel feed, so honouring those would silently cap
    // the file and miss the point of a "download everything" button.
    const includeSelfRaw = String(req.query.includeSelf ?? "").toLowerCase();
    const includeSelf = includeSelfRaw === "1" || includeSelfRaw === "true";
    const actorRaw = Number(req.query.actorUserId);
    const actorUserId = Number.isFinite(actorRaw) && actorRaw > 0
      ? Math.floor(actorRaw)
      : undefined;
    const viewNameRaw = req.query.viewName;
    const viewName = typeof viewNameRaw === "string" && viewNameRaw.trim().length > 0
      ? viewNameRaw.slice(0, 200)
      : undefined;
    const actionRaw = String(req.query.action ?? "").toLowerCase();
    const action =
      actionRaw === "updated"
      || actionRaw === "deleted"
      || actionRaw === "hidden_by"
        ? (actionRaw as "updated" | "deleted" | "hidden_by")
        : undefined;
    // Task #481 — date-range bounds. Same parse contract as the JSON
    // list route so the panel's "From / To" pickers translate
    // directly to the file an admin downloads. An out-of-range pair
    // (or a window that simply matches nothing) yields zero
    // streamed batches and the route still writes the header row
    // below — admins get a downloadable file rather than a 404.
    const afterCreatedAt = parseIsoDateParam(req.query.afterCreatedAt);
    const beforeCreatedAt = parseIsoDateParam(req.query.beforeCreatedAt);

    // RFC 4180 escaping: any field containing comma / quote / CR / LF
    // is wrapped in double-quotes, with embedded quotes doubled.
    // Mirrors the helper used by the delivery-audit CSV route so the
    // two exports parse identically in Excel / Sheets.
    const csvEscape = (val: unknown): string => {
      const s = val == null ? "" : String(val);
      if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
        return '"' + s.replace(/"/g, '""') + '"';
      }
      return s;
    };

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    // Date-stamp the filename so an admin who exports daily ends up
    // with a chronological pile of files rather than ten copies of
    // `shared-view-events.csv` overwriting each other in Downloads.
    const stamp = new Date().toISOString().slice(0, 10);
    // Task #1438 — when the admin filtered to a date window, encode it
    // in the filename so the downloaded compliance CSV self-documents
    // the range it covers (e.g. `…-window-20240101-20240331.csv`).
    // Each bound is rendered as a compact `YYYYMMDD` (UTC, matching the
    // ISO parse contract above); an open-ended window collapses to the
    // single bound that is present. The no-filter case keeps the plain
    // `shared-view-events-${stamp}.csv` shape — no regression.
    const compactDay = (d: Date): string => d.toISOString().slice(0, 10).replace(/-/g, "");
    let windowSuffix = "";
    if (afterCreatedAt && beforeCreatedAt) {
      windowSuffix = `-window-${compactDay(afterCreatedAt)}-${compactDay(beforeCreatedAt)}`;
    } else if (afterCreatedAt) {
      windowSuffix = `-window-from-${compactDay(afterCreatedAt)}`;
    } else if (beforeCreatedAt) {
      windowSuffix = `-window-to-${compactDay(beforeCreatedAt)}`;
    }
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="shared-view-events-${stamp}${windowSuffix}.csv"`,
    );

    // Header row — task spec calls out the exact columns. Written
    // up-front (before iterating) so an empty filter match still
    // produces a well-formed file rather than a 0-byte download.
    //
    // Task #482 — prepend a UTF-8 BOM (`\uFEFF`) before the header so
    // Microsoft Excel on Windows auto-detects UTF-8 when the .csv is
    // double-clicked. Without it Excel falls back to ANSI/CP-1252 and
    // garbles non-Latin view names (Hindi / Tamil / Chinese / etc.)
    // unless the admin uses the Data > Import wizard. Sheets / Numbers
    // / LibreOffice tolerate the BOM and parse the file unchanged.
    const headers = [
      "id", "timestamp", "editor_id", "editor_name", "view_name", "action",
    ];
    res.write("\uFEFF" + headers.join(",") + "\n");

    for await (const batch of streamSharedViewEvents({
      orgId: orgIdOf(req),
      // Mirror the JSON route's includeSelf semantics: the audit
      // panel always passes includeSelf=1 (admins want to see their
      // own edits in the export); omitting it falls back to the
      // toast-pipeline behaviour of excluding the caller and
      // OR-in-ing addressed-to-them events so a downstream automated
      // consumer would get the same scope as their toast feed.
      ...(includeSelf ? {} : { excludeUserId: userId }),
      ...(actorUserId !== undefined ? { actorUserId } : {}),
      ...(viewName !== undefined ? { viewName } : {}),
      ...(action !== undefined ? { action } : {}),
      ...(afterCreatedAt !== undefined ? { afterCreatedAt } : {}),
      ...(beforeCreatedAt !== undefined ? { beforeCreatedAt } : {}),
      ...(includeSelf ? {} : { targetedFor: userId }),
    })) {
      for (const ev of batch) {
        res.write([
          ev.id,
          ev.createdAt,
          ev.actorUserId,
          ev.actorName ?? "",
          ev.viewName,
          ev.action,
        ].map(csvEscape).join(",") + "\n");
      }
    }

    res.end();
  }
);

// ── Admin: per-user "Default view" baseline ───────────────────────────────
//
// Promoted from device-local localStorage to per-user server storage in
// Task #306 so an admin who sets a Default view on their laptop also
// sees it on their tablet — same per-user keying as the named saved
// views above. Single bundle per user (not a list), so the API surface
// is GET / PUT / DELETE rather than the saved-views list/upsert/replace.
router.get(
  "/public-api/webhooks/default-view",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const data = await getDefaultView(orgIdOf(req), userId);
    res.json(data);
  }
);

router.put(
  "/public-api/webhooks/default-view",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const v = normalizeDefaultView(req.body);
    if (!v) { res.status(400).json({ error: "invalid_view" }); return; }
    // Task #310: capture which device wrote this default so the chip
    // tooltip can read "Set N hours ago from <device>" on every other
    // device the same admin uses. Best-effort — when the UA header
    // is missing or unparseable, we store NULL and skip the suffix.
    const uaHeader = req.headers["user-agent"];
    const ua = typeof uaHeader === "string"
      ? uaHeader
      : Array.isArray(uaHeader) ? uaHeader[0] : null;
    const deviceLabel = parseDeviceLabel(ua);
    // Optional optimistic-concurrency token (Task #346). Sent by the
    // client as the `updatedAt` it last saw for this admin's default;
    // the server compares against the current row and rejects with 409
    // if a newer write has landed in between. The legacy back-compat
    // path (no token) preserves last-write-wins for the very-first save
    // and the localStorage→server migration PUT, neither of which has a
    // prior server-known watermark.
    const expectedUpdatedAt =
      typeof req.body?.expectedUpdatedAt === "string"
        ? req.body.expectedUpdatedAt
        : undefined;
    try {
      const data = await setDefaultView({
        orgId: orgIdOf(req), userId, view: v, deviceLabel,
        expectedUpdatedAt,
      });
      res.json(data);
    } catch (e) {
      // Task #346: hand back the current server-side row so the
      // conflicting tab can render the same compare-and-pick modal
      // the saved-view chip uses, without an extra round-trip.
      if (e instanceof StaleDefaultViewError) {
        res.status(409).json({
          error: "stale_default_view",
          current: e.current,
        });
        return;
      }
      throw e;
    }
  }
);

router.delete(
  "/public-api/webhooks/default-view",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    await clearDefaultView(orgIdOf(req), userId);
    res.json({ ok: true });
  }
);

// Task #328: recent history of overwrites + clears for the calling
// admin's Default view. Each entry is the previous baseline (NOT the
// current one), so the dialog can render "you had this on Tuesday"
// alongside a one-click restore. Per-user keying mirrors the GET
// above — admins never see another user's history, even within the
// same org. The optional `limit` query param tops out at 50 inside
// the service (the dialog only renders ~5).
//
// Task #421: also returns the unfiltered `total` so the dialog can
// surface a "+N more" hint and the "Clear history" confirm can spell
// out the real blast radius — the table can hold up to 10 rows or
// anything newer than 30 days, so a busy admin may have archived
// defaults the cap hides.
router.get(
  "/public-api/webhooks/default-view/history",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 5;
    const result = await listDefaultViewHistory(orgIdOf(req), userId, limit);
    res.json(result);
  }
);

// Task #369 — admins can manually wipe their Default-view history from
// the Manage views dialog when they've cycled through several drafts
// and want to dismiss the breadcrumb trail rather than wait for the
// 30-day prune. Per-user keying mirrors the GET above (one admin's
// clear never touches another admin's rows, even within the same
// org), and the underlying service is idempotent so a misclick →
// confirm → confirm-again can't error. Same role gate as the GET so
// the read/write surface stays symmetric.
router.delete(
  "/public-api/webhooks/default-view/history",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    // Task #422: a successful wipe also returns a short-lived undo
    // token so the client can render a "Clear → Undo" toast and
    // rescue admins who confirmed reflexively. The token is null
    // when there was nothing to wipe — the UI suppresses the Undo
    // button in that case so admins don't see a button that no-ops.
    const result = await clearDefaultViewHistory(orgIdOf(req), userId);
    res.json({
      ok: true,
      cleared: result.cleared,
      undoToken: result.undoToken,
    });
  }
);

// Task #422 — companion to the DELETE above. Re-inserts the archive
// rows that were just cleared, keyed by the one-shot `token` the
// DELETE handed back. Per-user gate is enforced server-side
// (token + JWT must agree on orgId+userId) so a leaked token can't
// be replayed under another admin's session.
//
// Task #540 — three distinct "this won't work" cases collapse to
// HTTP 410, but each carries a different `error` code so the toast
// can render copy that matches what actually happened:
//   - undo_expired  → row existed for this admin but past expires_at
//                     (the only failure an honest admin will hit)
//   - undo_consumed → no row matches the token at all (already used,
//                     or bogus / stale from a second tab)
//   - undo_not_yours → row exists but belongs to a different admin
//                     (cross-user replay; the row stays in place so
//                     the rightful owner can still claim it)
router.post(
  "/public-api/webhooks/default-view/history/undo",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const token = String(req.body?.token ?? "").trim();
    if (!token) {
      res.status(400).json({ error: "token_required" });
      return;
    }
    const result = await undoClearDefaultViewHistory(
      orgIdOf(req), userId, token,
    );
    if (!result.ok) {
      const errorCode =
        result.reason === "expired" ? "undo_expired"
        : result.reason === "not_yours" ? "undo_not_yours"
        : "undo_consumed";
      res.status(410).json({ error: errorCode });
      return;
    }
    res.json({ ok: true, restored: result.restored });
  }
);

// ── Admin: per-user audit-history filter set ──────────────────────────────
//
// Promoted from device-local localStorage to per-user server storage in
// Task #417 — same per-user keying as the named saved views and the
// Default-view chip above. The audit panel's editor / view-name /
// action filter bundle now follows the admin across devices instead of
// resetting to blank when they switch from laptop to tablet. Single
// bundle per user (not a list, no history, no OCC) — overlaps with the
// localStorage path on the client, which is kept as a same-device
// fallback for offline / API-unreachable use.
router.get(
  "/public-api/webhooks/audit-history/filters",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const filters = await getAuditHistoryFilters(orgIdOf(req), userId);
    res.json({ filters });
  }
);

router.put(
  "/public-api/webhooks/audit-history/filters",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const f = normalizeAuditHistoryFilters(req.body);
    if (!f) { res.status(400).json({ error: "invalid_filters" }); return; }
    // Task #486: optional opaque client tag rides through to the SSE
    // echo so the writer's own EventSource can drop the push and avoid
    // stomping local edits the admin is mid-typing. Capped at 64 chars
    // so a malformed/oversized value can't bloat the in-memory event.
    const clientId = readClientId(req.body?.clientId);
    // Task #532: capture the writing device so the receiving tab can
    // toast "Filters synced from your <device>". Same best-effort UA
    // → label parse the Default-view chip uses (Task #310); missing or
    // unparseable UAs store NULL and the toast falls back to a
    // generic "another device" hint.
    const uaHeader = req.headers["user-agent"];
    const ua = typeof uaHeader === "string"
      ? uaHeader
      : Array.isArray(uaHeader) ? uaHeader[0] : null;
    const deviceLabel = parseDeviceLabel(ua);
    const filters = await setAuditHistoryFilters(
      orgIdOf(req), userId, f, { clientId, deviceLabel },
    );
    res.json({ filters });
  }
);

router.delete(
  "/public-api/webhooks/audit-history/filters",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    // DELETE uses query string for the clientId since browsers / fetch
    // wrappers can't reliably attach a body to DELETE — same trick the
    // saved-views routes use elsewhere.
    const clientId = readClientId(req.query.clientId);
    // Task #532: as with the PUT path, capture the writing device so
    // peer tabs can toast "Filters cleared from your <device>". The
    // DELETE removes the row outright so the label isn't persisted —
    // it only rides on the realtime echo (which is fine: the only
    // thing that ever cares about the label is the peer toast).
    const uaHeader = req.headers["user-agent"];
    const ua = typeof uaHeader === "string"
      ? uaHeader
      : Array.isArray(uaHeader) ? uaHeader[0] : null;
    const deviceLabel = parseDeviceLabel(ua);
    await clearAuditHistoryFilters(orgIdOf(req), userId, {
      clientId, deviceLabel,
    });
    res.json({ ok: true });
  }
);

// ── Admin: per-user audit-history filter set realtime stream (Task #486) ──
//
// SSE channel that pushes the filter bundle to every other open tab
// for the same admin so a change made on their tablet appears in the
// open laptop tab within seconds — same admin only, never another
// admin in the same org (their bundle is unrelated). Mirrors the
// /webhooks/subscriptions/stream pattern (token query auth + tenant
// scope) with one extra filter: payload.userId must equal the
// caller's user id, since the filter bundle is per-account, not
// org-wide.
//
// Auth comes via `?token=` because EventSource cannot send headers,
// matching the other admin SSE endpoints in this file.
router.get(
  "/public-api/webhooks/audit-history/filters/stream",
  async (req, res) => {
    const token =
      (req.query.token as string) ||
      req.headers.authorization?.replace("Bearer ", "");
    if (!token) {
      res.status(401).json({ error: "Auth required" });
      return;
    }
    const auth = await authenticateToken(token);
    if (!auth.ok) {
      const body: { error: string; code?: string } = { error: auth.error };
      if (auth.code) body.code = auth.code;
      res.status(auth.status).json(body);
      return;
    }
    const role = auth.payload.role;
    if (
      role !== "org_admin" &&
      role !== "super_admin" &&
      role !== "branch_admin"
    ) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    const callerOrgId = Number(
      (auth.payload as { orgId?: number; org_id?: number }).orgId ??
        (auth.payload as { orgId?: number; org_id?: number }).org_id ??
        0,
    );
    const callerUserId = Number(
      (auth.payload as { userId?: number; id?: number }).userId ??
        (auth.payload as { userId?: number; id?: number }).id ??
        0,
    );
    if (!callerOrgId || !callerUserId) {
      res.status(401).json({ error: "Token missing organization assignment" });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const send = (eventName: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    send("ready", { ts: Date.now() });

    const handler = (payload: Record<string, unknown>) => {
      const evtOrgId = Number(payload.orgId ?? 0);
      const evtUserId = Number(payload.userId ?? 0);
      // Two-level scope: tenant + same admin. Cross-tenant rows are
      // filtered for the obvious leak; cross-admin rows are filtered
      // because the audit-history filter bundle is per-account, so a
      // peer admin's change has no business landing on this tab.
      if (evtOrgId !== callerOrgId) return;
      if (evtUserId !== callerUserId) return;
      send("audit_history_filters_changed", payload);
    };
    emitter.on(AUDIT_HISTORY_FILTERS_CHANNEL, handler);

    const heartbeat = setInterval(() => {
      if (res.writableEnded) {
        clearInterval(heartbeat);
        return;
      }
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }, 30000);

    req.on("close", () => {
      clearInterval(heartbeat);
      emitter.off(AUDIT_HISTORY_FILTERS_CHANNEL, handler);
      if (!res.writableEnded) res.end();
    });
  },
);

// PATCH /webhooks/:id — edit URL, event types, or active flag of an
// existing subscription. Mirrors the role/branch gating used by the
// POST and DELETE routes (branch admins can only touch subscriptions
// in their own branch; org/super admins can touch any in the org).
// On success the service emits a realtime "updated" event on the
// WEBHOOK_SUBSCRIPTIONS_CHANNEL so peer admins on the Webhook
// Subscriptions page see the row update + a toast within seconds
// instead of waiting for the next REST poll (Task #374).
router.patch(
  "/public-api/webhooks/:id",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const scope = resolveRequestBranchScope(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const fields: { url?: string; eventTypes?: string[]; active?: boolean } = {};
    if (body.url !== undefined) {
      if (typeof body.url !== "string") {
        res.status(400).json({ error: "url must be a string" }); return;
      }
      fields.url = body.url;
    }
    if (body.eventTypes !== undefined) {
      if (!Array.isArray(body.eventTypes)) {
        res.status(400).json({ error: "eventTypes must be an array" }); return;
      }
      fields.eventTypes = body.eventTypes.map((e) => String(e));
    }
    if (body.active !== undefined) {
      if (typeof body.active !== "boolean") {
        res.status(400).json({ error: "active must be a boolean" }); return;
      }
      fields.active = body.active;
    }
    try {
      const row = await updateSubscription(
        orgIdOf(req), Number(req.params.id), scope, fields, userIdOf(req),
      );
      if (!row) { res.status(404).json({ error: "not_found" }); return; }
      res.json(row);
    } catch (e) {
      if (e instanceof RetiredWebhookEventError) {
        res.status(400).json({
          error: e.message,
          code: e.code,
          retiredEvents: e.retiredEvents,
          docsUrl: e.docsUrl,
        });
        return;
      }
      if (e instanceof UnknownWebhookEventError) {
        res.status(400).json({
          error: e.message,
          code: e.code,
          unknownEvents: e.unknownEvents,
          suggestions: e.suggestions,
          docsUrl: e.docsUrl,
        });
        return;
      }
      res.status(400).json({ error: (e as Error).message });
    }
  }
);

// Task #681 — row-delete with one-shot Undo affordance for the Active
// Subscriptions table. Mirrors the saved-views chip-delete undo
// route (Task #614): the DELETE stages a JSONB snapshot of the row
// (url, secret, event_types, branch, original id, timestamps) under
// a per-caller one-shot token and returns `undoToken`; the
// companion POST replays the snapshot back into webhook_subscriptions
// with the original id + secret intact so partners using the same
// endpoint don't suddenly see a different signing secret.
//
// Registered BEFORE `/public-api/webhooks/:id` even though that
// handler's `/^\d+$/` numeric guard would defer "subscriptions" /
// "undo" to next() anyway — the explicit ordering is for clarity
// and to keep the express route table robust against future
// refactors that drop the numeric guard.
router.delete(
  "/public-api/webhooks/subscriptions/:id",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    if (!/^\d+$/.test(String(req.params.id))) {
      res.status(400).json({ error: "id_required" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const result = await deleteSubscriptionWithUndo(
      orgIdOf(req), Number(req.params.id), scope, userId,
    );
    if (!result.ok) { res.status(404).json({ error: "not_found" }); return; }
    res.json({
      ok: true,
      undoToken: result.undoToken,
      url: result.url,
      pendingDeliveries: result.pendingDeliveries,
    });
  }
);

// Task #681 — companion to the DELETE above. Re-inserts the staged
// subscription row (with its original id + secret) keyed by the
// one-shot `token` the DELETE handed back. Per-user gate is
// enforced server-side (token + JWT must agree on orgId+userId).
// Failure-mode contract mirrors POST /saved-views/undo:
//   - 410 undo_expired   → row existed for this admin but past expires_at
//   - 410 undo_consumed  → no row matches the token at all
//   - 410 undo_not_yours → row belongs to a different admin
//   - 409 undo_url_taken → a fresh subscription with the same id was
//                          minted in the gap (PK conflict on restore)
//   - 409 undo_name_taken → reserved for future unique constraints on
//                           the subscriptions table; never emitted
//                           today but kept in the discriminated
//                           contract so clients can handle it.
router.post(
  "/public-api/webhooks/subscriptions/undo",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const userId = userIdOf(req);
    if (userId == null) { res.status(401).json({ error: "no_user" }); return; }
    const token = String((req.body as { token?: unknown })?.token ?? "").trim();
    if (!token) {
      res.status(400).json({ error: "token_required" });
      return;
    }
    const result = await undoDeleteSubscription(orgIdOf(req), userId, token);
    if (!result.ok) {
      if (result.reason === "url_taken") {
        res.status(409).json({ error: "undo_url_taken" });
        return;
      }
      if (result.reason === "name_taken") {
        res.status(409).json({ error: "undo_name_taken" });
        return;
      }
      const errorCode =
        result.reason === "expired" ? "undo_expired"
        : result.reason === "not_yours" ? "undo_not_yours"
        : "undo_consumed";
      res.status(410).json({ error: errorCode });
      return;
    }
    res.json({ ok: true, id: result.id, url: result.url });
  }
);

router.delete(
  "/public-api/webhooks/:id",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    // Numeric guard so /webhooks/saved-views/:name doesn't get swallowed
    // by this handler if a future refactor reorders the registrations.
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const scope = resolveRequestBranchScope(req);
    // `?purge=true` switches this from soft-delete (active=false, the
    // default since Task #323) to a hard-delete that also removes the
    // delivery history. The service layer refuses to purge an active
    // row — admins must disable first — so the partner can't vanish
    // without warning. Realtime push uses a `purged` action so peers
    // see the row drop from the table (Task #475).
    const purgeRaw = req.query.purge;
    const isPurge =
      purgeRaw === "true" || purgeRaw === "1" || purgeRaw === "yes";
    // Pass the actor through so the realtime push (Task #323) can carry
    // the deleter's user id — peer admins' SSE handlers filter the
    // actor out so the deleter doesn't toast their own click.
    const ok = isPurge
      ? await hardDeleteSubscription(
          orgIdOf(req), Number(req.params.id), scope, userIdOf(req),
        )
      : await deactivateSubscription(
          orgIdOf(req), Number(req.params.id), scope, userIdOf(req),
        );
    if (!ok) { res.status(404).json({ error: "not_found" }); return; }
    res.json({ ok: true });
  }
);

// ── Admin: webhook subscriptions change feed (realtime SSE) ───────────────
//
// Push channel for create/disable on the Active subscriptions table
// (Task #323). Re-uses the saved-views SSE pattern (token query auth +
// org filter + skip-self) so all admin tabs on the Webhook Subscriptions
// page learn about peer changes within seconds instead of waiting for
// the next REST poll.
//
// Registered before the `/webhooks/:id` routes — those routes do guard
// against non-numeric ids (`/^\d+$/`), so order is for clarity rather
// than correctness. Auth comes via `?token=` since EventSource cannot
// send headers, mirroring `/saved-views/events/stream`.
router.get(
  "/public-api/webhooks/subscriptions/stream",
  async (req, res) => {
    const token =
      (req.query.token as string) ||
      req.headers.authorization?.replace("Bearer ", "");
    if (!token) {
      res.status(401).json({ error: "Auth required" });
      return;
    }
    const auth = await authenticateToken(token);
    if (!auth.ok) {
      const body: { error: string; code?: string } = { error: auth.error };
      if (auth.code) body.code = auth.code;
      res.status(auth.status).json(body);
      return;
    }
    const role = auth.payload.role;
    if (
      role !== "org_admin" &&
      role !== "super_admin" &&
      role !== "branch_admin"
    ) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    const callerOrgId = Number(
      (auth.payload as { orgId?: number; org_id?: number }).orgId ??
        (auth.payload as { orgId?: number; org_id?: number }).org_id ??
        0,
    );
    const callerUserId = Number(
      (auth.payload as { userId?: number; id?: number }).userId ??
        (auth.payload as { userId?: number; id?: number }).id ??
        0,
    );
    if (!callerOrgId || !callerUserId) {
      res.status(401).json({ error: "Token missing organization assignment" });
      return;
    }
    // Branch-scope filter so a branch_admin only ever sees events for
    // subscriptions in their branch — matches `listSubscriptions`'
    // behaviour where org-wide (NULL branch_id) subscriptions are
    // hidden from branch admins. org_admin / super_admin see all rows
    // in the org. Without this filter the SSE stream would leak
    // peer-branch URLs and actor names to a branch admin (cross-branch
    // information disclosure).
    const callerBranchId = Number(
      (auth.payload as { branchId?: number; branch_id?: number }).branchId ??
        (auth.payload as { branchId?: number; branch_id?: number }).branch_id ??
        0,
    );
    const callerBranchScope: number[] | null =
      role === "org_admin" || role === "super_admin"
        ? null
        : callerBranchId > 0
        ? [callerBranchId]
        : [];

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const send = (eventName: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    send("ready", { ts: Date.now() });

    const handler = (payload: Record<string, unknown>) => {
      const evtOrgId = Number(payload.orgId ?? 0);
      const evtActorId = Number(payload.actorUserId ?? 0);
      // Tenant + skip-self filtering so an admin doesn't toast their
      // own click and other tenants' activity never leaks across.
      if (evtOrgId !== callerOrgId) return;
      if (evtActorId === callerUserId) return;
      // Branch-scope filter (see callerBranchScope above). For
      // branch admins:
      //   - Org-wide subscriptions (branchId === null) are hidden
      //     because they're hidden from the REST list too.
      //   - Other-branch subscriptions are hidden because the admin
      //     has no permission to see them.
      if (callerBranchScope !== null) {
        const evtBranchId = payload.branchId;
        if (evtBranchId == null) return;
        if (!callerBranchScope.includes(Number(evtBranchId))) return;
      }
      send("webhook_subscription_changed", payload);
    };
    emitter.on(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);

    const heartbeat = setInterval(() => {
      if (res.writableEnded) {
        clearInterval(heartbeat);
        return;
      }
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }, 30000);

    req.on("close", () => {
      clearInterval(heartbeat);
      emitter.off(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
      if (!res.writableEnded) res.end();
    });
  },
);

router.get(
  "/public-api/webhooks/:id",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    // Numeric guard — non-numeric :id values fall through to other
    // routes (e.g. /webhooks/deliveries, /webhooks/flush, /webhooks/test).
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const scope = resolveRequestBranchScope(req);
    const sub = await getSubscription(orgIdOf(req), Number(req.params.id), scope);
    if (!sub) { res.status(404).json({ error: "not_found" }); return; }
    res.json(sub);
  }
);

router.get(
  "/public-api/webhooks/:id/deliveries",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const scope = resolveRequestBranchScope(req);
    const subId = Number(req.params.id);
    // Verify scope first to avoid leaking deliveries belonging to a
    // subscription the caller can't see.
    const sub = await getSubscription(orgIdOf(req), subId, scope);
    if (!sub) { res.status(404).json({ error: "not_found" }); return; }
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const eventType = typeof req.query.eventType === "string" ? req.query.eventType : undefined;
    // Task #248: optional `since=`/`until=` ISO bounds, with an
    // optional `dateField=` toggle that mirrors the GET /v1/bills
    // vocabulary so partners reconciling "every bill that landed in
    // the system this week" can use the same word on both surfaces.
    //
    //   - `dateField=created_at` (default) — bound by the delivery
    //     row's own `created_at`. Existing behaviour, preserved for
    //     older callers that don't pass this.
    //   - `dateField=effective`           — bound by
    //     `COALESCE(delivered_at, created_at)` so a delivery that was
    //     queued on Monday but actually landed at the partner on
    //     Friday is bucketed against Friday. Matches the
    //     "effective"-style bucketing the bills endpoint uses for
    //     cancellations.
    //
    // Anything outside the allow-list 400s with the exact vocabulary
    // so partners get a clear error rather than a silently-wrong
    // window.
    const since = typeof req.query.since === "string" ? req.query.since : undefined;
    const until = typeof req.query.until === "string" ? req.query.until : undefined;
    const dateFieldRaw = typeof req.query.dateField === "string"
      ? req.query.dateField.trim().toLowerCase()
      : "";
    if (dateFieldRaw !== "" &&
        !ALLOWED_DELIVERY_DATE_FIELDS.includes(
          dateFieldRaw as typeof ALLOWED_DELIVERY_DATE_FIELDS[number],
        )) {
      res.status(400).json({
        error: `invalid 'dateField'; expected one of: ${ALLOWED_DELIVERY_DATE_FIELDS.join(", ")}`,
        allowed: ALLOWED_DELIVERY_DATE_FIELDS,
      });
      return;
    }
    const dateField = dateFieldRaw === "" ? undefined : dateFieldRaw;
    const cursor = typeof req.query.cursor === "string" ? Number(req.query.cursor) : undefined;
    const sortRaw = typeof req.query.sort === "string" ? req.query.sort.trim().toLowerCase() : "";
    const sort = ALLOWED_DELIVERY_SORTS.find((s) => s === sortRaw) ?? undefined;
    const offset = typeof req.query.offset === "string" ? Number(req.query.offset) : undefined;
    // Task #824: only rows where HIMS dropped one or more response
    // headers. Same truthy vocabulary as the flat deliveries route.
    const droppedRaw = typeof req.query.droppedOnly === "string"
      ? req.query.droppedOnly.trim().toLowerCase()
      : "";
    const droppedOnly = droppedRaw === "true" || droppedRaw === "1" || droppedRaw === "yes";
    const { rows, nextCursor } = await listDeliveriesForSubscription(
      orgIdOf(req), subId,
      { limit, status, eventType, since, until, cursor, dateField, sort, offset, droppedOnly },
    );
    const safeRows = stripDeliveryListBodyFields(rows as Array<Record<string, unknown>>);
    res.json({ subscription: sub, rows: safeRows, nextCursor, limit });
  }
);

// Cheap COUNT(*) of the deliveries matching the current
// status / eventType / since / until (with the `dateField` toggle)
// filter — same RBAC, same filter shape, same branch scoping as the
// JSON / CSV deliveries routes. Powers the "(~N matching rows)" hint
// next to the Download CSV button so admins know whether their filter
// will export 12 rows or 120,000 before kicking off the download.
router.get(
  "/public-api/webhooks/:id/deliveries/count",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const scope = resolveRequestBranchScope(req);
    const subId = Number(req.params.id);
    // Verify scope first so an out-of-scope subscription gets the same
    // 404 as the JSON / CSV endpoints rather than leaking a count.
    const sub = await getSubscription(orgIdOf(req), subId, scope);
    if (!sub) { res.status(404).json({ error: "not_found" }); return; }

    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const eventType = typeof req.query.eventType === "string" ? req.query.eventType : undefined;
    const since = typeof req.query.since === "string" ? req.query.since : undefined;
    const until = typeof req.query.until === "string" ? req.query.until : undefined;
    // Same `dateField=created_at|effective` toggle / validation as the
    // JSON list + CSV endpoints so the count reflects exactly the same
    // window the export will stream.
    const dateFieldRaw = typeof req.query.dateField === "string"
      ? req.query.dateField.trim().toLowerCase()
      : "";
    if (dateFieldRaw !== "" &&
        !ALLOWED_DELIVERY_DATE_FIELDS.includes(
          dateFieldRaw as typeof ALLOWED_DELIVERY_DATE_FIELDS[number],
        )) {
      res.status(400).json({
        error: `invalid 'dateField'; expected one of: ${ALLOWED_DELIVERY_DATE_FIELDS.join(", ")}`,
        allowed: ALLOWED_DELIVERY_DATE_FIELDS,
      });
      return;
    }
    const dateField = dateFieldRaw === "" ? undefined : dateFieldRaw;

    const count = await countDeliveriesForSubscription(
      orgIdOf(req), subId,
      {
        ...(status !== undefined ? { status } : {}),
        ...(eventType !== undefined ? { eventType } : {}),
        ...(since !== undefined ? { since } : {}),
        ...(until !== undefined ? { until } : {}),
        ...(dateField !== undefined ? { dateField } : {}),
      },
    );
    res.json({ count });
  }
);

// Streaming CSV export of the filtered delivery feed. Same RBAC and
// filter shape as GET /public-api/webhooks/:id/deliveries; rows are
// pulled in batches and flushed straight to the response so a
// multi-thousand-row export never materialises in API memory.
router.get(
  "/public-api/webhooks/:id/deliveries.csv",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const scope = resolveRequestBranchScope(req);
    const subId = Number(req.params.id);
    const sub = await getSubscription(orgIdOf(req), subId, scope);
    if (!sub) { res.status(404).json({ error: "not_found" }); return; }

    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const eventType = typeof req.query.eventType === "string" ? req.query.eventType : undefined;
    const since = typeof req.query.since === "string" ? req.query.since : undefined;
    const until = typeof req.query.until === "string" ? req.query.until : undefined;
    // Task #248: same `dateField=created_at|effective` toggle as the
    // JSON list endpoint above, so a CSV export bounded by `since`/
    // `until` matches the on-screen rows for the same window.
    // Validation happens BEFORE we set the CSV headers — once we've
    // started streaming we can't 400 cleanly anymore.
    const dateFieldRaw = typeof req.query.dateField === "string"
      ? req.query.dateField.trim().toLowerCase()
      : "";
    if (dateFieldRaw !== "" &&
        !ALLOWED_DELIVERY_DATE_FIELDS.includes(
          dateFieldRaw as typeof ALLOWED_DELIVERY_DATE_FIELDS[number],
        )) {
      res.status(400).json({
        error: `invalid 'dateField'; expected one of: ${ALLOWED_DELIVERY_DATE_FIELDS.join(", ")}`,
        allowed: ALLOWED_DELIVERY_DATE_FIELDS,
      });
      return;
    }
    const dateField = dateFieldRaw === "" ? undefined : dateFieldRaw;

    // Short-circuit the cursor loop the moment the client disconnects
    // (res.writableEnded only flips after end()).
    let clientGone = false;
    req.on("close", () => { clientGone = true; });

    // Respect Node writable-stream backpressure — a slow client
    // shouldn't grow the API process heap.
    function writeChunk(chunk: string): Promise<void> {
      return new Promise((resolve) => {
        if (res.write(chunk)) resolve();
        else res.once("drain", () => resolve());
      });
    }

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="webhook-${subId}-deliveries-${stamp}.csv"`,
    );
    // UTF-8 BOM so Excel auto-detects encoding for non-Latin error strings.
    // Header + per-row formatting are shared with the background export
    // job (WEBHOOK_DELIVERY_CSV_HEADER / webhookDeliveryCsvLine) so both
    // paths produce byte-identical files. The shared column order keeps
    // `request_body_bytes` (Task #833) then `dropped_response_headers_count`
    // (Task #238) last so existing consumers reading by leading column
    // index don't break.
    await writeChunk("\uFEFF" + WEBHOOK_DELIVERY_CSV_HEADER + "\n");

    for await (const batch of streamDeliveriesForSubscription(
      orgIdOf(req), subId,
      {
        ...(status !== undefined ? { status } : {}),
        ...(eventType !== undefined ? { eventType } : {}),
        ...(since !== undefined ? { since } : {}),
        ...(until !== undefined ? { until } : {}),
        ...(dateField !== undefined ? { dateField } : {}),
      },
    )) {
      if (clientGone || res.writableEnded) return;
      const lines = batch.map((row) => webhookDeliveryCsvLine(row));
      await writeChunk(lines.join("\n") + "\n");
    }
    res.end();
  }
);

// Task #796 — promote a heavy deliveries CSV export to a background job.
// The synchronous .csv route above stays for small / fast exports; very
// large or slow tenants POST here instead. The job renders the full CSV
// to App Storage and emails the requesting admin a signed download link.
// Same RBAC + filter shape as the streaming route. Returns the queued
// job summary so the UI can show it in "Recent exports" immediately.
router.post(
  "/public-api/webhooks/:id/exports",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const scope = resolveRequestBranchScope(req);
    const subId = Number(req.params.id);
    const sub = await getSubscription(orgIdOf(req), subId, scope);
    if (!sub) { res.status(404).json({ error: "not_found" }); return; }

    if (!isWebhookExportStorageConfigured()) {
      res.status(503).json({
        error: "export_storage_unavailable",
        message:
          "Background exports require App Storage, which is not configured. "
          + "Use the direct CSV download instead.",
      });
      return;
    }

    // Validate dateField the same way the streaming route does — reject
    // a bad value up-front rather than failing inside the worker.
    const dateFieldRaw = typeof req.query.dateField === "string"
      ? req.query.dateField.trim().toLowerCase()
      : "";
    if (dateFieldRaw !== "" &&
        !ALLOWED_DELIVERY_DATE_FIELDS.includes(
          dateFieldRaw as typeof ALLOWED_DELIVERY_DATE_FIELDS[number],
        )) {
      res.status(400).json({
        error: `invalid 'dateField'; expected one of: ${ALLOWED_DELIVERY_DATE_FIELDS.join(", ")}`,
        allowed: ALLOWED_DELIVERY_DATE_FIELDS,
      });
      return;
    }

    const filters: WebhookExportFilters = {
      ...(typeof req.query.status === "string" && req.query.status ? { status: req.query.status } : {}),
      ...(typeof req.query.eventType === "string" && req.query.eventType ? { eventType: req.query.eventType } : {}),
      ...(typeof req.query.since === "string" && req.query.since ? { since: req.query.since } : {}),
      ...(typeof req.query.until === "string" && req.query.until ? { until: req.query.until } : {}),
      ...(dateFieldRaw !== "" ? { dateField: dateFieldRaw } : {}),
    };

    // Resolve the requesting admin's email for the "ready" notification.
    const userId = userIdOf(req);
    let requestedByEmail: string | null = null;
    if (userId != null) {
      try {
        const r = await db.execute(sql`
          SELECT email FROM auth_users WHERE id = ${userId} LIMIT 1
        `);
        requestedByEmail =
          (r as unknown as { rows: Array<{ email: string | null }> }).rows[0]?.email
          ?? null;
      } catch {
        requestedByEmail = null;
      }
    }

    const job = await createExportJob({
      orgId: orgIdOf(req),
      branchId: sub.branch_id ?? null,
      subscriptionId: subId,
      requestedByUserId: userId,
      requestedByEmail,
      filters,
    });
    await enqueueWebhookExportDeliveries({ jobId: job.id });
    res.status(202).json({ job });
  },
);

// List the requesting admin's recent background CSV export jobs for one
// subscription — powers the "Recent exports" panel on the detail page.
// Lazily flips ready-but-expired jobs to `expired` so the panel never
// surfaces a dead download link.
router.get(
  "/public-api/webhooks/:id/exports",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const scope = resolveRequestBranchScope(req);
    const subId = Number(req.params.id);
    const sub = await getSubscription(orgIdOf(req), subId, scope);
    if (!sub) { res.status(404).json({ error: "not_found" }); return; }
    const jobs = await listExportJobsForSubscription({
      orgId: orgIdOf(req),
      subscriptionId: subId,
      requestedByUserId: userIdOf(req),
      limit: 10,
    });
    // Never leak the stored signed URL through the list — the panel
    // fetches a freshly-signed one on demand from the /download route.
    // `error` is surfaced as `errorMessage` to match the UI contract.
    const safe = jobs.map(({ downloadUrl, objectKey, error, ...rest }) => ({
      ...rest,
      errorMessage: error,
      hasFile: rest.status === "ready" && objectKey != null,
    }));
    res.json({ jobs: safe });
  },
);

// Mint a fresh signed download URL for a ready export job. Re-signing on
// demand (rather than handing back the URL stored at render time) means
// the panel's "Download" button works for the full retention window even
// if the original signed URL is close to expiry. Returns 410 when the
// underlying object has aged out.
router.get(
  "/public-api/webhooks/:id/exports/:jobId/download",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id)) || !/^\d+$/.test(String(req.params.jobId))) {
      next(); return;
    }
    const scope = resolveRequestBranchScope(req);
    const subId = Number(req.params.id);
    const sub = await getSubscription(orgIdOf(req), subId, scope);
    if (!sub) { res.status(404).json({ error: "not_found" }); return; }
    const job = await getExportJob(orgIdOf(req), Number(req.params.jobId), subId);
    if (!job) { res.status(404).json({ error: "not_found" }); return; }
    // Only the admin who requested the export may download it.
    if (job.requestedByUserId != null && job.requestedByUserId !== userIdOf(req)) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    // The retention purger flips aged-out jobs to `expired` and clears
    // their object pointer — that's a permanent Gone, not a retry-later.
    if (job.status === "expired" || (job.status === "ready" && !job.objectKey)) {
      res.status(410).json({ error: "expired", status: job.status });
      return;
    }
    if (job.status !== "ready" || !job.objectKey) {
      res.status(409).json({ error: "not_ready", status: job.status });
      return;
    }
    const signed = await reSignWebhookExport(job.objectKey);
    if (!signed) {
      res.status(503).json({ error: "export_storage_unavailable" });
      return;
    }
    await updateExportJobDownloadUrl({
      jobId: job.id,
      downloadUrl: signed.url,
      expiresAt: signed.expiresAt,
    });
    res.json({ url: signed.url, expiresAt: signed.expiresAt });
  },
);

// Distinct actors who have edited one subscription — populates the
// actor dropdown in the History dialog's filter bar. RBAC matches the
// audit endpoint below. Registered before `/:id/audit` so the more
// specific `/:id/audit/actors` path is matched first.
router.get(
  "/public-api/webhooks/:id/audit/actors",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const scope = resolveRequestBranchScope(req);
    const actors = await listSubscriptionAuditActors(
      orgIdOf(req), Number(req.params.id), scope,
    );
    if (actors === null) { res.status(404).json({ error: "not_found" }); return; }
    res.json({ actors });
  },
);

// CSV export of a subscription's edit history, honouring the same
// actor/date filters as the on-screen list. Reuses listSubscriptionAudit
// (and therefore the same RBAC) with a generous row cap so a noisy
// webhook can't stream an unbounded download. Registered before
// `/:id/audit` for the same most-specific-first reason as the actors
// route above (the literal `.csv` suffix keeps it distinct anyway).
router.get(
  "/public-api/webhooks/:id/audit.csv",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const id = Number(req.params.id);
    const scope = resolveRequestBranchScope(req);
    const actorUserId = parseActorUserIdParam(req.query.actorUserId);
    const afterCreatedAt = parseIsoDateParam(req.query.afterCreatedAt);
    const beforeCreatedAt = parseIsoDateParam(req.query.beforeCreatedAt);
    const rows = await listSubscriptionAudit(orgIdOf(req), id, scope, {
      ...(actorUserId !== undefined ? { actorUserId } : {}),
      ...(afterCreatedAt !== undefined ? { afterCreatedAt } : {}),
      ...(beforeCreatedAt !== undefined ? { beforeCreatedAt } : {}),
      limit: SUBSCRIPTION_AUDIT_CSV_MAX_ROWS,
    });
    if (rows === null) { res.status(404).json({ error: "not_found" }); return; }
    const csvEscape = (val: unknown) => {
      const s = String(val ?? "");
      if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
        return '"' + s.replace(/"/g, '""') + '"';
      }
      return s;
    };
    const headers = [
      "id", "action", "actor", "timestamp",
      "previous_url", "new_url",
      "previous_event_types", "new_event_types",
      "previous_active", "new_active",
    ];
    const lines = [headers.join(",")];
    for (const a of rows) {
      const actor = a.actor_name
        ?? (a.actor_user_id != null ? `User #${a.actor_user_id}` : "system");
      lines.push([
        a.id, a.action, actor, a.created_at,
        a.previous_url ?? "",
        a.new_url ?? "",
        (a.previous_event_types ?? []).join(" "),
        (a.new_event_types ?? []).join(" "),
        a.previous_active == null ? "" : a.previous_active ? "true" : "false",
        a.new_active == null ? "" : a.new_active ? "true" : "false",
      ].map(csvEscape).join(","));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="subscription-${id}-history.csv"`,
    );
    // Prepend a UTF-8 BOM so Excel on Windows auto-detects UTF-8 and
    // doesn't garble non-Latin actor names (mirrors the delivery
    // audit.csv export).
    res.send("\uFEFF" + lines.join("\n"));
  },
);

// Per-edit audit trail for a single subscription. RBAC matches GET
// /webhooks/:id; the service returns null when out of scope so we
// 404 without leaking existence. Supports actor/date filtering and
// cursor pagination ("load older" via `beforeId`) so admins can page
// through a noisy webhook's full edit history instead of a flat cap.
router.get(
  "/public-api/webhooks/:id/audit",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const scope = resolveRequestBranchScope(req);
    const actorUserId = parseActorUserIdParam(req.query.actorUserId);
    const afterCreatedAt = parseIsoDateParam(req.query.afterCreatedAt);
    const beforeCreatedAt = parseIsoDateParam(req.query.beforeCreatedAt);
    const beforeIdRaw = typeof req.query.beforeId === "string" ? Number(req.query.beforeId) : NaN;
    const beforeId = Number.isInteger(beforeIdRaw) && beforeIdRaw > 0 ? beforeIdRaw : undefined;
    const limitRaw = typeof req.query.limit === "string" ? Number(req.query.limit) : NaN;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0
      ? Math.min(Math.floor(limitRaw), SUBSCRIPTION_AUDIT_MAX_PAGE)
      : SUBSCRIPTION_AUDIT_DEFAULT_PAGE;
    const rows = await listSubscriptionAudit(orgIdOf(req), Number(req.params.id), scope, {
      ...(actorUserId !== undefined ? { actorUserId } : {}),
      ...(afterCreatedAt !== undefined ? { afterCreatedAt } : {}),
      ...(beforeCreatedAt !== undefined ? { beforeCreatedAt } : {}),
      ...(beforeId !== undefined ? { beforeId } : {}),
      limit,
    });
    if (rows === null) { res.status(404).json({ error: "not_found" }); return; }
    // `oldestId` is the cursor the client passes back as `beforeId` to
    // fetch the next older page; `hasMore` is true when the page came
    // back full (so there may be older rows). Echo the applied filters
    // so the dialog can flag any the server dropped.
    const oldestId = rows.length > 0 ? rows[rows.length - 1]!.id : null;
    res.json({
      rows,
      oldestId,
      hasMore: rows.length === limit,
      pageSize: limit,
      appliedFilters: {
        actorUserId: actorUserId ?? null,
        afterCreatedAt: afterCreatedAt ? afterCreatedAt.toISOString() : null,
        beforeCreatedAt: beforeCreatedAt ? beforeCreatedAt.toISOString() : null,
      },
    });
  },
);

router.post(
  "/public-api/webhooks/deliveries/:id/redeliver",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const scope = resolveRequestBranchScope(req);
    const ok = await redeliverDelivery(orgIdOf(req), Number(req.params.id), scope);
    if (!ok) { res.status(404).json({ error: "not_found" }); return; }
    res.json({ ok: true });
  }
);

router.get(
  "/public-api/webhooks/deliveries",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 500);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const orgId = orgIdOf(req);
    const scope = resolveRequestBranchScope(req);

    // Branch-scope clause (RBAC: branch admins only see their own branch's
    // deliveries). This is independent of the optional user-supplied
    // branchId filter below, which further narrows within the allowed scope.
    const branchScopeClause = scope === null
      ? sql``
      : scope.length === 0
        ? sql`AND FALSE`
        : sql`AND s.branch_id = ANY(${`{${scope.map(Number).filter(n => Number.isInteger(n) && n > 0).join(",")}}`}::int[])`;

    // Optional status filter: delivered | failed | pending
    const statusRaw = typeof req.query.status === "string" ? req.query.status.trim().toLowerCase() : "";
    const statusClause = ["delivered", "failed", "pending"].includes(statusRaw)
      ? sql`AND d.status = ${statusRaw}`
      : sql``;

    // Optional event-type substring search (case-insensitive)
    const eventQ = typeof req.query.eventType === "string" ? req.query.eventType.trim() : "";
    const eventClause = eventQ
      ? sql`AND d.event_type ILIKE ${"%" + eventQ + "%"}`
      : sql``;

    // Optional explicit branchId filter ("__all__" = org-wide / NULL only,
    // numeric = that branch). Empty = no filter.
    const branchRaw = typeof req.query.branchId === "string" ? req.query.branchId.trim() : "";
    let branchFilterClause = sql``;
    if (branchRaw === "__all__") {
      branchFilterClause = sql`AND s.branch_id IS NULL`;
    } else if (branchRaw !== "") {
      const n = Number(branchRaw);
      if (Number.isInteger(n) && n > 0) {
        branchFilterClause = sql`AND s.branch_id = ${n}`;
      }
    }

    // Optional subscription-URL substring search
    const urlQ = typeof req.query.url === "string" ? req.query.url.trim() : "";
    const urlClause = urlQ
      ? sql`AND s.url ILIKE ${"%" + urlQ + "%"}`
      : sql``;

    // Task #824: optional "only rows where HIMS dropped response
    // headers" toggle. Pairs with the "N dropped headers" badge so
    // admins can narrow the table to just the misconfigured-endpoint
    // rows. Accepts the same truthy vocabulary as the ?purge= flag.
    const droppedRaw = typeof req.query.droppedOnly === "string"
      ? req.query.droppedOnly.trim().toLowerCase()
      : "";
    const droppedOnly = droppedRaw === "true" || droppedRaw === "1" || droppedRaw === "yes";
    const droppedClause = droppedOnly
      ? sql`AND d.dropped_response_headers IS NOT NULL AND array_length(d.dropped_response_headers, 1) > 0`
      : sql``;

    const countRows = await db.execute(sql`
      SELECT COUNT(*)::int AS total
      FROM webhook_deliveries d
      JOIN webhook_subscriptions s ON s.id = d.subscription_id
      WHERE s.org_id = ${orgId}
      ${branchScopeClause}
      ${statusClause}
      ${eventClause}
      ${branchFilterClause}
      ${urlClause}
      ${droppedClause}
    `);
    const total = Number(((countRows as unknown as { rows: { total: number }[] }).rows[0]?.total) ?? 0);

    // Pre-filter total within the caller's RBAC scope (org + branch
    // restriction), ignoring the user-supplied status/event/url/branch
    // filters above. Lets the UI distinguish "your filter is hiding
    // every row" (unfilteredTotal > 0, total === 0) from "you have no
    // deliveries on record yet" (unfilteredTotal === 0) so we can
    // surface the same "filter is hiding rows" rescue banner the
    // Active subscriptions table already shows (Task #356/#414).
    // Skipped when no filters are active — total IS the unfiltered
    // count in that case, so the extra COUNT(*) round-trip is wasted.
    let unfilteredTotal = total;
    const hasFilter =
      statusRaw !== "" ||
      eventQ !== "" ||
      urlQ !== "" ||
      branchRaw !== "" ||
      droppedOnly;
    if (hasFilter) {
      const unfilteredRows = await db.execute(sql`
        SELECT COUNT(*)::int AS total
        FROM webhook_deliveries d
        JOIN webhook_subscriptions s ON s.id = d.subscription_id
        WHERE s.org_id = ${orgId}
        ${branchScopeClause}
      `);
      unfilteredTotal = Number(
        ((unfilteredRows as unknown as { rows: { total: number }[] }).rows[0]
          ?.total) ?? 0,
      );
    }

    const rows = await db.execute(sql`
      SELECT d.id, d.subscription_id, d.event_id, d.event_type, d.status,
             d.attempts, d.response_code, d.last_error,
             d.next_attempt_at, d.delivered_at, d.created_at,
             COALESCE(array_length(d.dropped_response_headers, 1), 0)
               AS dropped_response_headers_count,
             s.url, s.branch_id
      FROM webhook_deliveries d
      JOIN webhook_subscriptions s ON s.id = d.subscription_id
      WHERE s.org_id = ${orgId}
      ${branchScopeClause}
      ${statusClause}
      ${eventClause}
      ${branchFilterClause}
      ${urlClause}
      ${droppedClause}
      ORDER BY d.id DESC
      LIMIT ${limit} OFFSET ${offset}
    `);
    res.json({
      rows: (rows as unknown as { rows: unknown[] }).rows,
      total,
      unfilteredTotal,
      limit,
      offset,
    });
  }
);

// Fetch a single delivery row including the full JSONB payload and a
// snapshot of the request headers (signature, event id, checksum,
// content-type, user-agent) as they would be sent right now. RBAC
// mirrors the list endpoint above: branch admins only see deliveries
// for subscriptions pinned to one of their branches.
router.get(
  "/public-api/webhooks/deliveries/:id",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const result = await getDelivery(orgIdOf(req), id, scope);
    if (!result.ok) {
      res.status(404).json({ error: result.reason });
      return;
    }
    // Redact sensitive field names from the user-facing payload + the
    // outbound request body before sending to the admin drawer. The
    // underlying row in PostgreSQL is unchanged, so replayDelivery
    // (which calls getDelivery internally without the route in the
    // middle) still re-signs the original bytes byte-for-byte. See
    // `redactSensitivePayloadFields` in services/public-api/webhooks.ts
    // for the field allow-list and rationale. The field-name list is
    // configurable per org (Task #794) — resolve it once and pass the
    // same set into every redaction call for this response.
    const redactionKeys = await getOrgRedactionKeySet(orgIdOf(req));
    const safePayload = redactSensitivePayloadFields(result.row.payload, redactionKeys);
    const safeRequestBody = redactSensitiveJsonBody(result.requestBody, redactionKeys);
    const safeStoredRequestBody = result.row.request_body == null
      ? result.row.request_body
      : redactSensitiveJsonBody(result.row.request_body, redactionKeys);
    // Headers HIMS sends are normally non-sensitive (signature, event
    // ids, checksum) but the per-attempt audit row stores the literal
    // header map that hit the wire — a future event/header could carry
    // an auth/cookie value. Run the displayed header maps through the
    // same allow-list so a header NAMED e.g. `authorization` has its
    // value masked. Only the value is replaced; non-sensitive headers
    // (content-type, x-hims-signature, …) pass through untouched. The
    // stored row is never mutated, so replayDelivery still re-signs the
    // original bytes. The allow-list is the per-org configurable key set
    // (Task #794), so all of these calls share the same `redactionKeys`.
    const safeRequestHeaders = redactSensitivePayloadFields(
      result.requestHeaders,
      redactionKeys,
    ) as Record<string, string>;
    const safeLatestAttempt = result.latestAttempt == null
      ? result.latestAttempt
      : {
          ...result.latestAttempt,
          request_headers: redactSensitivePayloadFields(
            result.latestAttempt.request_headers,
            redactionKeys,
          ) as Record<string, string>,
          request_body: result.latestAttempt.request_body == null
            ? result.latestAttempt.request_body
            : redactSensitiveJsonBody(result.latestAttempt.request_body, redactionKeys),
        };
    res.json({
      row: { ...result.row, payload: safePayload, request_body: safeStoredRequestBody },
      requestHeaders: safeRequestHeaders,
      requestBody: safeRequestBody,
      replayable: result.replayable,
      requestBodyTooLarge: result.requestBodyTooLarge,
      // Captured-at-write-time byte size of the outbound JSON
      // envelope. Lets the drawer surface "Body too large to replay
      // (87 KB, cap 64 KB)" even when the body itself was dropped
      // because it exceeded the configured cap. Null for legacy
      // rows that pre-date the request_body_bytes column.
      requestBodyBytes: result.requestBodyBytes,
      signedAtTs: result.signedAtTs,
      // True when the served `signedAtTs` was reconstructed by the
      // one-off backfill rather than recorded by the flusher at
      // original send time. The body bytes are still the original
      // ones, but the `t=` component of the signature is best-effort
      // (taken from delivered_at / created_at). The drawer flags the
      // signature as "reconstructed, not original" when this is true.
      signedAtTsBackfilled: result.signedAtTsBackfilled,
      // Most recent per-attempt audit row, when one exists. The
      // drawer reads response headers / body and "as sent" request
      // headers from this directly; null for legacy rows. Its request
      // headers / body are redacted with the same allow-list as the
      // top-level fields so the drawer never renders a secret.
      latestAttempt: safeLatestAttempt,
    });
  }
);

// Audit trail for a single delivery — every manual_retry / manual_replay
// row recorded against it, so admins can see who triggered what and how
// the partner responded. RBAC mirrors the single-delivery GET.
router.get(
  "/public-api/webhooks/deliveries/:id/audit",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const rows = await listDeliveryAudit(orgIdOf(req), id, scope);
    if (rows === null) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json({ rows });
  }
);

// Full retry timeline for a single delivery — every recorded attempt
// (request headers + body sent, response code / headers / body, or
// error), newest first. Lets admins expand a delivery and see every
// previous try, not just the latest one rendered by GET
// /deliveries/:id. RBAC mirrors the single-delivery GET: branch admins
// only see deliveries for subscriptions pinned to one of their
// branches. Each attempt's request_body is redacted with the same
// allow-list as the single-delivery preview so sensitive field names
// stay hidden across the whole timeline.
router.get(
  "/public-api/webhooks/deliveries/:id/attempts",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const rows = await listDeliveryAttempts(orgIdOf(req), id, scope);
    if (rows === null) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const redactionKeys = await getOrgRedactionKeySet(orgIdOf(req));
    const safeRows = rows.map((a) => ({
      ...a,
      request_body:
        a.request_body == null
          ? a.request_body
          : redactSensitiveJsonBody(a.request_body, redactionKeys),
    }));
    res.json({ rows: safeRows });
  }
);

// CSV export of the delivery's full replay/retry audit history. Reuses
// the same listDeliveryAudit query (and therefore the same RBAC) so a
// branch admin sees only the audit rows for deliveries within their
// branch scope. Useful for attaching a debugging timeline to a partner
// support ticket — the drawer's "Export history" button hits this.
router.get(
  "/public-api/webhooks/deliveries/:id/audit.csv",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const rows = await listDeliveryAudit(orgIdOf(req), id, scope);
    if (rows === null) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const csvEscape = (val: unknown) => {
      const s = String(val ?? "");
      if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
        return '"' + s.replace(/"/g, '""') + '"';
      }
      return s;
    };
    const headers = [
      "id", "action", "actor", "timestamp",
      "previous_status", "previous_attempts",
      "response_code", "error",
    ];
    const lines = [headers.join(",")];
    for (const a of rows) {
      const actor = a.actor_name
        ?? (a.actor_user_id != null ? `User #${a.actor_user_id}` : "system");
      lines.push([
        a.id, a.action, actor, a.created_at,
        a.previous_status ?? "",
        a.previous_attempts ?? "",
        a.response_code ?? "",
        a.error ?? "",
      ].map(csvEscape).join(","));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="delivery-${id}-audit.csv"`,
    );
    // Task #482 — prepend a UTF-8 BOM (`\uFEFF`) so Microsoft Excel on
    // Windows auto-detects UTF-8 when the .csv is double-clicked.
    // Without it Excel falls back to ANSI/CP-1252 and garbles any
    // non-Latin actor names / error messages in the audit timeline.
    // Sheets / Numbers / LibreOffice tolerate the BOM unchanged.
    res.send("\uFEFF" + lines.join("\n"));
  }
);

// Replay a past delivery byte-for-byte against its original URL using
// the exact bytes captured on the last attempt and the deterministic
// signature derived from the stored signing timestamp. Does NOT mutate
// the original delivery row (use the /retry endpoint for that). RBAC
// mirrors the single-delivery GET / retry endpoints.
router.post(
  "/public-api/webhooks/deliveries/:id/replay",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const result = await replayDelivery(orgIdOf(req), id, scope, userIdOf(req));
    if (!result.ok) {
      const status = result.reason === "not_found" ? 404
        : result.reason === "not_replayable" ? 409
        : 502;
      res.status(status).json({ error: result.reason, ...(result.error ? { detail: result.error } : {}) });
      return;
    }
    res.json({ ok: true, status: result.status, responseBody: result.responseBody });
  }
);

// Re-queue a single delivery for an immediate retry. RBAC mirrors the
// list endpoint: branch admins can only retry deliveries whose
// subscription is pinned to one of their branches; org/super admins
// can retry any delivery in their org (org-wide subs included).
router.post(
  "/public-api/webhooks/deliveries/:id/retry",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const result = await retryDelivery(orgIdOf(req), id, scope, userIdOf(req));
    if (!result.ok) {
      const status = result.reason === "not_retryable" ? 409 : 404;
      res.status(status).json({ error: result.reason ?? "not_found" });
      return;
    }
    res.json({ ok: true, row: result.row });
  }
);

// Bulk re-queue deliveries. Accepts EITHER `ids: number[]` (an explicit
// row selection from the UI) OR a filter object matching the GET
// deliveries query (status, eventType, url, branchId). RBAC mirrors the
// single-row retry endpoint. To prevent accidental fan-out, when the
// matching set is larger than ~25 rows the caller must pass
// `confirm: true`; without it the endpoint returns 409 with the row
// count so the UI can prompt the operator.
router.post(
  "/public-api/webhooks/deliveries/retry",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    const scope = resolveRequestBranchScope(req);
    const body = (req.body ?? {}) as {
      ids?: unknown;
      filters?: { status?: unknown; eventType?: unknown; url?: unknown; branchId?: unknown };
      confirm?: unknown;
    };

    let ids: number[] | null = null;
    if (Array.isArray(body.ids)) {
      ids = body.ids
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n > 0);
      if (ids.length === 0) {
        res.status(400).json({ error: "ids[] must contain at least one positive integer" });
        return;
      }
      if (ids.length > 1000) {
        res.status(400).json({ error: "ids[] capped at 1000 per request" });
        return;
      }
    }

    const filters = ids
      ? null
      : {
          status: typeof body.filters?.status === "string" ? body.filters.status : "",
          eventType: typeof body.filters?.eventType === "string" ? body.filters.eventType : "",
          url: typeof body.filters?.url === "string" ? body.filters.url : "",
          branchId: typeof body.filters?.branchId === "string" ? body.filters.branchId : "",
        };

    const CONFIRM_THRESHOLD = 25;
    const confirm = body.confirm === true;

    // Always do a dry-run count first so we can gate on the threshold.
    const preview = await retryDeliveriesBulk({
      orgId, branchScope: scope, ids, filters, dryRun: true,
    });
    if (preview.matched === 0) {
      res.json({ ok: true, matched: 0, requeued: 0, ids: [] });
      return;
    }
    if (preview.matched > CONFIRM_THRESHOLD && !confirm) {
      res.status(409).json({
        error: "confirmation_required",
        matched: preview.matched,
        threshold: CONFIRM_THRESHOLD,
      });
      return;
    }

    const result = await retryDeliveriesBulk({
      orgId, branchScope: scope, ids, filters,
    });
    res.json({ ok: true, ...result });
  }
);

// Tiny "how long has this API replica been up?" payload (Task #493).
// Split off from /webhooks/retention-stats so admin chrome (the layout
// header indicator, a future /admin/system page) can show the same
// uptime badge on EVERY admin screen without taking a dependency on
// the much heavier retention-stats payload (which fans out into a
// COUNT(*)/SUM(octet_length(...)) over webhook_deliveries plus the
// last-50 tick history). The Webhooks page still surfaces the same
// signal via its retention payload's `processUptimeMs`; both sources
// derive from `process.uptime()` so the two indicators agree to
// within sub-second clock skew. Read-only and safe for any admin
// role — it deliberately exposes only the API process's own uptime
// + an optional opt-in replica id, no tenant data.
router.get(
  "/public-api/system/uptime",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (_req, res) => {
    res.json(getApiReplicaUptime());
  }
);

// Task #541 — build/version metadata for the dedicated /admin/system
// page. Sibling to /uptime above; intentionally tiny and DB-free so
// admins can hit the system page on every triage call without paying
// the cost of a full health probe. Values come from env vars
// (NODE_ENV, GIT_SHA / REPLIT_DEPLOYMENT_ID / VERCEL_GIT_COMMIT_SHA,
// BUILD_TIME, API_REPLICA_ID) plus the Node `process` global, and
// the API server's own package.json version (cached after first
// read). Admin-only since the response leaks process details
// (pid, node version, platform) that aren't relevant to staff.
router.get(
  "/public-api/system/info",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (_req, res) => {
    res.json(await getApiSystemInfo());
  }
);

// Task #541 — "is this thing on?" probes for the /admin/system page.
// Runs DB, cache (always — the round-trip exercises Redis when
// REDIS_URL is set), and AI service (only when AI_SERVICE_URL is
// set so we don't false-alarm in deployments that don't run the
// Python service) in parallel with their own short timeouts.
// Aggregate `ok` is true when every applicable check passed; the
// response also exposes per-dependency latency so the page can show
// "alive but slow" cases. Always returns 200 so a downed dep never
// looks like the system status page itself is down — the body is
// the source of truth.
router.get(
  "/public-api/system/health",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (_req, res) => {
    res.json(await checkSystemHealth());
  }
);

// Recent 5xx counts on this replica over rolling 5/15 minute windows,
// derived from an in-memory tracker (see middleware/request-log.ts).
router.get(
  "/public-api/system/recent-errors",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (_req, res) => {
    res.json(getRecentErrorCounts());
  }
);

// Task #684 — surfaces lifetime per-replica counts of shared-view
// editor-presence releases, split by which path actually fired:
//   - fastPath: SSE-close hook (Task #623) released the row within
//     ~1s of the editor's tab dying. This is the path that makes the
//     "X is editing" badge feel instant for peer admins.
//   - ttlSweep: the 12s TTL safety-net sweeper had to evict the row
//     because the fast path didn't get to it in time.
// `sweeperShare` is `ttlSweep / total` (0 when `total === 0` so a
// brand-new replica doesn't render as 100% sweeper). In healthy
// operation the sweeper share should be a small minority — see
// services/public-api/saved-views.ts for the >5% canary rule.
// Counters reset on process restart and are per-replica, so an
// admin dashboard polling this endpoint should query each replica
// it knows about (or accept that the snapshot it sees is for
// whichever replica the load balancer picked). DB-free and tiny so
// it's safe to poll on a short interval. Admin-only — same role
// gate as the rest of /public-api/system/*.
router.get(
  "/public-api/system/presence-release-stats",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    // Task #707 — opt-in fleet-wide aggregation. Without `?fleet=1`
    // we return the historical per-replica wire shape verbatim so
    // existing single-replica deployments (and the route-level test)
    // are unchanged and pay zero extra cost. With `?fleet=1` we fan a
    // stats request out over the presence bus, collect responses
    // from every replica for a short window, and return both the
    // rolled-up aggregate AND a per-replica breakdown so admins can
    // still spot a single replica whose fast path has regressed.
    // On single-replica deployments the underlying helper skips the
    // Redis round trip entirely, so `?fleet=1` is also cheap there.
    const wantFleet = req.query.fleet === "1" || req.query.fleet === "true";
    if (wantFleet) {
      res.json(await getFleetSharedViewPresenceReleaseStats());
      return;
    }
    res.json(getSharedViewPresenceReleaseCounters());
  }
);

// Surfaces retention/purge stats for the admin Webhooks UI: configured
// retention window, last purge tick (timestamp + rows cleared), and
// how many old rows have already had their bodies reclaimed vs. total
// deliveries in this org. Read-only; safe for branch_admin too since
// the underlying query is org-scoped.
router.get(
  "/public-api/webhooks/retention-stats",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    res.json(await getDeliveryBodyRetentionStats(orgIdOf(req)));
  }
);

// Task #827 — surface the last signed_at_ts backfill run (rows
// reconstructed + when it last ran) so admins can answer a partner's
// "are old deliveries replayable now?" without grepping the server
// logs. The backfill stamps legacy webhook_deliveries rows with a
// reconstructed t= signing component on every API boot; this read
// exposes the persisted singleton summary. Read-only and global (the
// backfill is process-wide, not org-scoped), so safe for branch_admin
// too — same gate as the retention card it sits beside.
router.get(
  "/public-api/webhooks/admin/signed-at-backfill-status",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (_req, res) => {
    res.json(await getSignedAtBackfillStatus());
  }
);

// Task #827 — let admins re-trigger the backfill on demand (e.g. after
// importing legacy delivery rows since the server last booted) instead
// of waiting for the next restart. Mutating + process-wide, so gated to
// org/super admin only. Returns the refreshed status so the card can
// update without a second round-trip.
router.post(
  "/public-api/webhooks/admin/signed-at-backfill-run",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (_req, res) => {
    const { backfillWebhookSignedAtTs } = await import(
      "../services/webhook-signed-at-backfill"
    );
    const result = await backfillWebhookSignedAtTs();
    res.json({ ...result, status: await getSignedAtBackfillStatus() });
  }
);

// Task #271 — top N subscriptions by un-purged delivery storage. Lets
// the retention card surface a "noisiest subscriptions" panel when
// the org-wide bytesHeld figure trips the warning threshold, so the
// admin can target the offending integration directly instead of
// lowering the global retention window. Org-scoped via the underlying
// service query, so safe for branch_admin to read — they'll see the
// same scope they already see on the rest of the page.
router.get(
  "/public-api/webhooks/top-bytes-held",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const limitRaw = Number(req.query["limit"]);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : undefined;
    res.json(await getTopBytesHeldSubscriptions(orgIdOf(req), { limit }));
  }
);

// Task #484 — ingest endpoint for the deliveries-log + active-
// subscriptions "filter is hiding rows" rescue banners. The page
// fires one event when the banner is shown for a given filter shape
// and one event when the admin clicks Show all, with the filter
// pieces sanitised to categorical flags only (no PII like the literal
// URL substring). Branch admins can hit this since both banners
// surface in their UI too. Bad payloads return 400; we never throw
// because the instrumentation must not break the rescue itself.
router.post(
  "/public-api/webhooks/filter-rescue-events",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const surface = String(req.body?.surface ?? "");
    const action = String(req.body?.action ?? "");
    const filterShape = req.body?.filterShape;
    const filterSignature = String(req.body?.filterSignature ?? "");
    if (surface !== "deliveries" && surface !== "subscriptions") {
      return res.status(400).json({ error: "surface must be deliveries or subscriptions" });
    }
    if (action !== "shown" && action !== "reset") {
      return res.status(400).json({ error: "action must be shown or reset" });
    }
    if (!filterShape || typeof filterShape !== "object" || Array.isArray(filterShape)) {
      return res.status(400).json({ error: "filterShape must be an object" });
    }
    if (!filterSignature) {
      return res.status(400).json({ error: "filterSignature required" });
    }
    try {
      await recordFilterRescueEvent({
        orgId: orgIdOf(req),
        surface,
        action,
        filterShape: filterShape as Record<string, unknown>,
        filterSignature,
        actorUserId: userIdOf(req),
      });
      return res.status(204).end();
    } catch (e) {
      // The instrumentation is best-effort; never let a write blip
      // bubble up to the admin's banner click. Log + 204 so the
      // client doesn't toast an error on top of the rescue UX.
      console.error("[Webhooks] filter rescue ingest error:", e);
      return res.status(204).end();
    }
  }
);

// Top filter combos that triggered the rescue banner over the last
// `days` days (default 30, max 365). Org-admin only — branch admins
// don't see the summary panel, only the banner. Sourced from the same
// instrumentation table as the ingest endpoint above so the panel
// reflects exactly what admins are running into.
router.get(
  "/public-api/webhooks/filter-rescue-events/top",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const daysRaw = Number(req.query["days"]);
    const limitRaw = Number(req.query["limit"]);
    const surfaceRaw = req.query["surface"];
    const surface =
      surfaceRaw === "deliveries" || surfaceRaw === "subscriptions"
        ? surfaceRaw
        : undefined;
    const stats = await getTopFilterRescueCombos(orgIdOf(req), {
      days: Number.isFinite(daysRaw) && daysRaw > 0 ? daysRaw : undefined,
      limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : undefined,
      surface,
    });
    res.json(stats);
  }
);

// Task #596 — drill-down for a single (surface, filter_signature)
// combo. Returns daily counts across the window, distinct-actor
// count, and the most recent N timestamps so the panel row's
// detail dialog can answer "is this trend rising or cooling off",
// "is one admin tripping it 50 times or 50 admins tripping it
// once", and "what just happened". Same role gate as the Top-N
// endpoint above (org-admin) — branch admins don't see the panel
// at all. 404s when no events match the (surface, signature) pair
// so the drawer can render a clean empty state instead of a chart
// with all zeros.
router.get(
  "/public-api/webhooks/filter-rescue-events/combo",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const surfaceRaw = req.query["surface"];
    if (surfaceRaw !== "deliveries" && surfaceRaw !== "subscriptions") {
      return res.status(400).json({ error: "surface must be deliveries or subscriptions" });
    }
    const filterSignature = String(req.query["filterSignature"] ?? "");
    if (!filterSignature) {
      return res.status(400).json({ error: "filterSignature required" });
    }
    const daysRaw = Number(req.query["days"]);
    const recentLimitRaw = Number(req.query["recentLimit"]);
    const stats = await getFilterRescueComboTimeseries(orgIdOf(req), {
      surface: surfaceRaw,
      filterSignature,
      days: Number.isFinite(daysRaw) && daysRaw > 0 ? daysRaw : undefined,
      recentLimit: Number.isFinite(recentLimitRaw) && recentLimitRaw > 0
        ? recentLimitRaw
        : undefined,
    });
    if (stats == null) {
      return res.status(404).json({ error: "combo_not_found" });
    }
    return res.json(stats);
  }
);

// Retention stats for the shared-view events table (Task #320). Mirrors
// /webhooks/retention-stats but for the smaller, separate purger that
// trims `webhook_shared_view_events` (the "another admin edited this
// chip" toast feed). Surfaces the configured retention window, the
// last prune tick, and the org's current row count so admins can spot
// when the purger has stalled or the table has grown unexpectedly
// large. Read-only and org-scoped on the row count, so safe for
// branch_admin.
router.get(
  "/public-api/webhooks/shared-view-events/retention-stats",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    res.json(await getSharedViewEventsRetentionStats(orgIdOf(req)));
  }
);

// Task #538 — retention stats for the filter-rescue events table.
// Mirrors /webhooks/shared-view-events/retention-stats but for the
// background purger that trims `webhook_filter_rescue_events` (the
// instrumentation table behind the "filter is hiding rows" rescue
// banners). Surfaces the configured retention window, the last
// prune tick, and the org's current row count so admins can
// confirm the job is healthy. Read-only and org-scoped on the
// row count, so safe for branch_admin.
router.get(
  "/public-api/webhooks/filter-rescue-events/retention-stats",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    res.json(await getFilterRescueRetentionStats(orgIdOf(req)));
  }
);

// Task #593: stats for the undo-staging sweeper added in Task #539.
// Mirrors the shared-view-events / filter-rescue retention-stats
// endpoints above so the admin Webhooks UI can render a unified
// "last ran X ago" + stall warning card alongside the existing two.
// Org-scoped on the staging-row count (a branch-admin tenant sees
// its own slice); cadence + last-tick fields are server-wide because
// the sweeper is a process-global background job.
router.get(
  "/public-api/webhooks/default-view-undo/sweep-stats",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    res.json(await getDefaultViewUndoSweepStats(orgIdOf(req)));
  }
);

// Task #634: rolling per-tick history for the undo-staging sweeper.
// Mirrors `/public-api/webhooks/shared-view-events/purge-history` so
// the admin Webhooks page can render the same multi-tick trend chart
// on the undo-staging sub-card. Same role gate (org/super only —
// branch admins don't see the chart) and same `?limit=` query
// handling. Global, not org-scoped: the sweeper itself is a
// process-wide background job so every replica's ticks appear in
// the same history table.
router.get(
  "/public-api/webhooks/default-view-undo/sweep-history",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const limit = Number(req.query["limit"]);
    res.json(await getDefaultViewUndoSweepHistory(
      Number.isFinite(limit) && limit > 0 ? { limit } : {},
    ));
  }
);

// Task #702: stats for the bulk-unhide undo-staging sweeper that the
// shared janitor (`undo-staging-janitor.ts`) drives alongside the
// default-view sweep. Mirrors the default-view sweep-stats endpoint
// above so the admin Webhooks page can render a matching "last ran X
// ago" + stall warning sub-card. Org-scoped on the staging-row count
// (a branch-admin tenant sees its own slice); cadence + last-tick
// fields are server-wide because the janitor is process-global.
router.get(
  "/public-api/webhooks/unhide-undo/sweep-stats",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    res.json(await getUnhideUndoSweepStats(orgIdOf(req)));
  }
);

// Recent purger ticks (timestamp + rows cleared + duration). Lets
// admins eyeball trends — e.g. a sudden spike in rows cleared, or
// runs consistently hitting the batch cap. Global, not org-scoped:
// the purger is a process-wide background job, so the history
// reflects platform behaviour, not tenant behaviour. Locked to
// org/super admin (branch admins don't need it).
router.get(
  "/public-api/webhooks/purge-history",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const limit = Number(req.query["limit"]);
    res.json(await getDeliveryBodyPurgeHistory(
      Number.isFinite(limit) && limit > 0 ? { limit } : {},
    ));
  }
);

// Task #255 — admin-editable per-tick batch cap for the delivery-body
// purger. Previously the only knob was the
// WEBHOOK_DELIVERY_BODY_PURGE_BATCH env var, which required a redeploy
// to change. The trend chart on this page highlights ticks that hit
// the cap; admins who notice a sustained run of those should be able
// to bump the cap from the same screen instead of filing an ops
// ticket. GET surfaces the resolved value plus the override / env /
// default precedence so the editor can show what the cap will revert
// to when the override is cleared. Org/super admin only — same gate
// as the trend chart it lives next to.
router.get(
  "/public-api/webhooks/purge-batch-setting",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (_req, res) => {
    res.json(await getDeliveryBodyPurgeBatchSetting());
  }
);

// PUT body shape: `{ override: number | null }`. `null` clears the
// override and lets the env var / compiled default take over again.
// Numeric values are validated against [MIN, MAX] server-side so a
// hand-crafted request can't park the purger at 0 or raise the cap
// past the existing env-var hard ceiling.
router.put(
  "/public-api/webhooks/purge-batch-setting",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const raw = (req.body ?? {}) as { override?: unknown };
    let override: number | null;
    if (raw.override === null || raw.override === undefined) {
      override = null;
    } else if (typeof raw.override === "number" || typeof raw.override === "string") {
      // Don't silently floor decimals here — the service-side
      // validator enforces integers, so a "1234.5" PUT should bounce
      // back as a 400 rather than be accepted as 1234. We coerce
      // strings to numbers but otherwise leave the value as-is and
      // let setDeliveryBodyPurgeBatchOverride do the bounds + integer
      // check (so rejection messaging stays in one place).
      const n = Number(raw.override);
      if (!Number.isFinite(n)) {
        return res.status(400).json({ error: "override must be an integer or null" });
      }
      override = n;
    } else {
      return res.status(400).json({ error: "override must be an integer or null" });
    }
    try {
      const next = await setDeliveryBodyPurgeBatchOverride({
        override,
        actorUserId: userIdOf(req),
      });
      return res.json(next);
    } catch (e) {
      if (e instanceof InvalidPurgeBatchOverrideError) {
        return res.status(400).json({ error: e.message });
      }
      throw e;
    }
  }
);

// Task #270 — admin-editable soft-warning threshold (in bytes) for
// the un-purged response body + header storage held by the
// webhook_deliveries table. Previously the only knob was the
// WEBHOOK_DELIVERY_BODY_BYTES_WARN env var, which required a redeploy
// to change. The retention card on the Webhooks page surfaces a
// warning badge + a global admin alert when bytesHeld crosses this
// value; admins should be able to tune it from the same screen
// without filing an ops ticket. GET surfaces the resolved value plus
// the override / env / 0 (disabled) precedence so the editor can
// show what the threshold reverts to when the override is cleared.
// Org/super admin only — same gate as the rest of the page.
router.get(
  "/public-api/webhooks/bytes-warn-threshold-setting",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (_req, res) => {
    res.json(await getBytesHeldWarnThresholdSetting());
  }
);

// PATCH body shape: `{ override: number | null }`. `null` clears the
// override so the env var (or 0 / disabled) takes over again.
// Numeric values are validated against [MIN, MAX] server-side so a
// hand-crafted request can't park the warning at 0 (silently
// disabling the feature) or set it to an absurd value that would
// overflow the arithmetic in the alert reconcile path. We accept
// both PATCH (RESTful "partial update") and PUT (matches the
// purge-batch-setting endpoint above) so the frontend can use
// whichever feels more natural.
const handleBytesWarnThresholdWrite = async (
  req: Request,
  res: Response,
): Promise<Response> => {
  const raw = (req.body ?? {}) as { override?: unknown };
  let override: number | null;
  if (raw.override === null || raw.override === undefined) {
    override = null;
  } else if (typeof raw.override === "number" || typeof raw.override === "string") {
    // Don't silently floor decimals — the service-side validator
    // enforces integers, so a "1234.5" PATCH should bounce back as
    // a 400 rather than be accepted as 1234. Coerce strings to
    // numbers but otherwise leave the value as-is and let the
    // service-side validator do the bounds + integer check (so
    // rejection messaging stays in one place).
    const n = Number(raw.override);
    if (!Number.isFinite(n)) {
      return res.status(400).json({ error: "override must be an integer (bytes) or null" });
    }
    override = n;
  } else {
    return res.status(400).json({ error: "override must be an integer (bytes) or null" });
  }
  try {
    const next = await setBytesHeldWarnOverride({
      override,
      actorUserId: userIdOf(req),
    });
    return res.json(next);
  } catch (e) {
    if (e instanceof InvalidBytesHeldWarnOverrideError) {
      return res.status(400).json({ error: e.message });
    }
    throw e;
  }
};
router.patch(
  "/public-api/webhooks/bytes-warn-threshold-setting",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  handleBytesWarnThresholdWrite,
);
router.put(
  "/public-api/webhooks/bytes-warn-threshold-setting",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  handleBytesWarnThresholdWrite,
);

// Task #889 — admin-editable retention window (in days) for the
// delivery-body purger. Previously the only knob was the
// WEBHOOK_DELIVERY_BODY_RETENTION_DAYS env var, which required a
// redeploy to tweak. The retention card on the Webhooks page shows
// the effective window and an inline editor; admins should be able to
// tighten/loosen it from the same screen without an ops ticket. GET
// surfaces the resolved value plus the override / env / 30-day default
// precedence so the editor can show what the window reverts to when
// the override is cleared. Org/super admin only — same gate as the
// rest of the page.
router.get(
  "/public-api/webhooks/retention-days-setting",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (_req, res) => {
    res.json(await getRetentionDaysSetting());
  }
);

// PATCH/PUT body shape: `{ override: number | null }`. `null` clears
// the override so the env var (or 30-day default) takes over again.
// Numeric values are validated against [MIN, MAX] days server-side so
// a hand-crafted request can't park the purger at 0 days (which would
// immediately purge everything) or push the window absurdly far out.
// We accept both PATCH (RESTful "partial update") and PUT (matches the
// purge-batch-setting endpoint) so the frontend can use whichever
// feels more natural.
const handleRetentionDaysWrite = async (
  req: Request,
  res: Response,
): Promise<Response> => {
  const raw = (req.body ?? {}) as { override?: unknown };
  let override: number | null;
  if (raw.override === null || raw.override === undefined) {
    override = null;
  } else if (typeof raw.override === "number" || typeof raw.override === "string") {
    // Don't silently floor decimals — the service-side validator
    // enforces integers, so a "45.5" PATCH should bounce back as a
    // 400 rather than be accepted as 45. Coerce strings to numbers
    // but otherwise leave the value as-is and let the service-side
    // validator do the bounds + integer check (so rejection
    // messaging stays in one place).
    const n = Number(raw.override);
    if (!Number.isFinite(n)) {
      return res.status(400).json({ error: "override must be an integer (days) or null" });
    }
    override = n;
  } else {
    return res.status(400).json({ error: "override must be an integer (days) or null" });
  }
  try {
    const next = await setRetentionDaysOverride({
      override,
      actorUserId: userIdOf(req),
    });
    return res.json(next);
  } catch (e) {
    if (e instanceof InvalidRetentionDaysOverrideError) {
      return res.status(400).json({ error: e.message });
    }
    throw e;
  }
};
router.patch(
  "/public-api/webhooks/retention-days-setting",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  handleRetentionDaysWrite,
);
router.put(
  "/public-api/webhooks/retention-days-setting",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  handleRetentionDaysWrite,
);

// Shared-view-events prune tick history (Task #365). Mirrors the
// delivery-body `/purge-history` route above so the admin Webhooks
// page can render the same multi-tick trend chart on the shared-view
// sub-card. Same role gate (org/super only — branch admins don't see
// the chart) and same `?limit=` query handling. Global, not
// org-scoped: the prune itself is a process-wide background job so
// every replica's ticks appear in the same history table.
router.get(
  "/public-api/webhooks/shared-view-events/purge-history",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const limit = Number(req.query["limit"]);
    res.json(await getSharedViewEventsPurgeHistory(
      Number.isFinite(limit) && limit > 0 ? { limit } : {},
    ));
  }
);

// Task #912 / Task #688 — sibling endpoint for the filter dead-end
// events purger's trend chart and "View full history" diagnostics
// dialog. Returns the same payload shape as the two purge-history
// routes above (`{ runs, cap, batchCap }`) so the admin Webhooks
// page can reuse the existing chart + `PurgeTickDiagnosticsDialog`
// components verbatim. Same role gate (org/super only — branch
// admins don't see the retention card this hangs off). Task #688
// added `webhook_filter_rescue_purge_history` so `runs` now lists
// every recent tick (success and failure) up to the cap, replacing
// the earlier single-synthesized-run behaviour. The `?limit=` query
// param is honoured here just like the other two history endpoints
// so a caller can request a shorter trend window (clamped to the
// 200-row cap inside `getFilterRescuePurgeHistory`).
router.get(
  "/public-api/webhooks/filter-rescue/purge-history",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const rawLimit = Number((req.query as { limit?: unknown }).limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
    res.json(await getFilterRescuePurgeHistory(limit ? { limit } : {}));
  }
);

// Task #500 — out-of-band failure-alert state for the two webhook
// purgers (delivery-body + shared-view events). Surfaces the current
// snooze (if any), the last out-of-band page we sent, the configured
// thresholds, and which channels are wired up so the WebhookSubscriptions
// page can render the snooze/mute control plus a tiny "would page on:
// email ✓ · slack ✗ · webhook ✗" hint. Read-only and gated to org/super
// admin (branch admins don't see the retention card these alerts live
// next to).
router.get(
  "/public-api/webhooks/purger-alerts",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (_req, res) => {
    res.json({ states: await listPurgerAlertStates() });
  }
);

// Task #508 — read-only audit history of dispatched purger alerts and
// recoveries. The state row above tracks only the *current* failure
// streak; this endpoint backs a "Past purger alerts" panel on the
// admin Webhooks page so on-call can spot patterns ("the purger
// failed every Tuesday morning for three weeks") without scraping
// emails. Optional `purgerKey` narrows to one purger; `limit` and
// `sinceDays` cap the response. Same role gate as the state read
// (org/super admin only).
router.get(
  "/public-api/webhooks/purger-alert-history",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const rawKey = req.query["purgerKey"];
    let purgerKey:
      | "shared_view_events"
      | "delivery_body"
      | "filter_rescue"
      | undefined = undefined;
    if (typeof rawKey === "string" && rawKey !== "") {
      if (!isPurgerKey(rawKey)) {
        return res.status(400).json({ error: "unknown purger key" });
      }
      purgerKey = rawKey as "shared_view_events" | "delivery_body" | "filter_rescue";
    }
    const rawLimit = req.query["limit"];
    const limit =
      typeof rawLimit === "string" && rawLimit !== ""
        ? Number(rawLimit)
        : undefined;
    const rawSince = req.query["sinceDays"];
    const sinceDays =
      typeof rawSince === "string" && rawSince !== ""
        ? Number(rawSince)
        : undefined;
    // Task #1298 — optional [from, to] window so admins can pull a tight
    // incident slice instead of the rolling ~30-day default. `parseRangeIso`
    // returns `undefined` only for *malformed* input (an empty/missing
    // value yields `null`), which we surface as a 400 so a typo in the
    // date picker doesn't silently fall through to the default window.
    const fromIso = parseRangeIso(req.query["from"]);
    const toIso = parseRangeIso(req.query["to"]);
    if (fromIso === undefined || toIso === undefined) {
      return res.status(400).json({ error: "invalid_date_range" });
    }
    const events = await listPurgerAlertHistory({
      ...(purgerKey ? { purgerKey } : {}),
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
      ...(sinceDays !== undefined && Number.isFinite(sinceDays)
        ? { sinceDays }
        : {}),
      ...(fromIso !== null ? { fromIso } : {}),
      ...(toIso !== null ? { toIso } : {}),
    });
    return res.json({ events });
  }
);

// Task #1292 — CSV companion to the purger-alert-history JSON route
// above. On-call leads use this for post-incident reviews and monthly
// reliability reports; rendering server-side (rather than building the
// CSV client-side from the JSON) means the spreadsheet sees the same
// rows the panel does even if the browser-side filter is mid-edit, and
// it stays consistent with the other purger CSV exports above. Same
// query params (`purgerKey`, `sinceDays`) and same role gate as the
// JSON route. An empty result still writes the header row so the
// download is always a well-formed file.
router.get(
  "/public-api/webhooks/purger-alert-history.csv",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const rawKey = req.query["purgerKey"];
    let purgerKey:
      | "shared_view_events"
      | "delivery_body"
      | "filter_rescue"
      | undefined = undefined;
    if (typeof rawKey === "string" && rawKey !== "") {
      if (!isPurgerKey(rawKey)) {
        res.status(400).json({ error: "unknown purger key" });
        return;
      }
      purgerKey = rawKey as "shared_view_events" | "delivery_body" | "filter_rescue";
    }
    const rawSince = req.query["sinceDays"];
    const sinceDays =
      typeof rawSince === "string" && rawSince !== ""
        ? Number(rawSince)
        : undefined;
    const rawLimit = req.query["limit"];
    const limit =
      typeof rawLimit === "string" && rawLimit !== ""
        ? Number(rawLimit)
        : undefined;
    // Task #1298 — same [from, to] semantics as the JSON route above so
    // the spreadsheet matches what's on screen byte-for-byte.
    const fromIso = parseRangeIso(req.query["from"]);
    const toIso = parseRangeIso(req.query["to"]);
    if (fromIso === undefined || toIso === undefined) {
      res.status(400).json({ error: "invalid_date_range" });
      return;
    }
    // Task #1336 — use the overflow-detecting helper so we can warn
    // the admin when the export was clipped at HISTORY_MAX_LIMIT.
    // Previously the route silently used the same 1000-row cap as the
    // JSON list, so an admin downloading "all" during a noisy purger
    // outage could draw conclusions from a truncated file with no
    // signal whatsoever. We surface the cap on TWO channels: a pair
    // of `X-Purger-Alert-History-*` response headers (machine-readable
    // for the panel's toast) and an in-band sentinel CSV row at the
    // end of the data (visible to anyone opening the file directly in
    // Excel without inspecting the response headers). The from/to
    // bounds from Task #1298 are forwarded so a tight incident window
    // can still trigger truncation if the purger was that noisy.
    const { events, truncated, limit: appliedLimit } =
      await listPurgerAlertHistoryWithOverflow({
        ...(purgerKey ? { purgerKey } : {}),
        ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
        ...(sinceDays !== undefined && Number.isFinite(sinceDays)
          ? { sinceDays }
          : {}),
        ...(fromIso !== null ? { fromIso } : {}),
        ...(toIso !== null ? { toIso } : {}),
      });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="purger-alert-history-${stamp}.csv"`,
    );
    // Task #1336 — machine-readable truncation signal so the panel's
    // Download CSV handler can show a "older rows were clipped" toast
    // even though the body itself is just opaque CSV bytes.
    res.setHeader(
      "X-Purger-Alert-History-Truncated",
      truncated ? "true" : "false",
    );
    res.setHeader(
      "X-Purger-Alert-History-Limit",
      String(appliedLimit),
    );
    res.setHeader(
      "X-Purger-Alert-History-Max",
      String(PURGER_ALERT_HISTORY_MAX_LIMIT),
    );
    // Make the custom headers visible to the browser-side `fetch`
    // caller — without this CORS strips them in the panel runtime.
    res.setHeader(
      "Access-Control-Expose-Headers",
      "X-Purger-Alert-History-Truncated, X-Purger-Alert-History-Limit, X-Purger-Alert-History-Max",
    );
    // UTF-8 BOM mirrors the shared-view-events.csv route so Excel on
    // Windows opens the file with non-Latin error messages intact.
    const headers = [
      "timestamp",
      "purger",
      "event_type",
      "severity",
      "streak_count",
      "failure_hours_elapsed",
      "email_attempted",
      "email_sent",
      "email_recipient_count",
      "slack_attempted",
      "slack_sent",
      "webhook_attempted",
      "webhook_sent",
      "latest_error",
    ];
    res.write("\uFEFF" + headers.join(",") + "\n");
    for (const ev of events) {
      res.write(
        [
          ev.occurredAt,
          ev.purgerKey,
          ev.eventType,
          ev.severity ?? "",
          ev.streakCount,
          ev.failureHoursElapsed != null ? ev.failureHoursElapsed : "",
          ev.emailAttempted ? "true" : "false",
          ev.emailSent ? "true" : "false",
          ev.emailRecipientCount,
          ev.slackAttempted ? "true" : "false",
          ev.slackSent ? "true" : "false",
          ev.webhookAttempted ? "true" : "false",
          ev.webhookSent ? "true" : "false",
          csvEscapePurgeField(ev.latestError),
        ].join(",") + "\n",
      );
    }
    if (truncated) {
      // In-band sentinel row — preserves column order so the CSV is
      // still well-formed, leaves the timestamp / numeric / boolean
      // columns blank so it's obviously not a real alert event, and
      // puts the human-readable warning in the `latest_error` column
      // (the only free-form text field). An on-call lead sorting by
      // timestamp will see this row float to the top with an empty
      // date and the warning text immediately to its right.
      res.write(
        [
          "",
          "TRUNCATED",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          csvEscapePurgeField(
            `Export truncated to the most recent ${appliedLimit} rows ` +
              `(server cap is ${PURGER_ALERT_HISTORY_MAX_LIMIT}). ` +
              `Older rows were clipped — narrow the filter (purgerKey ` +
              `or sinceDays) to download the rest.`,
          ),
        ].join(",") + "\n",
      );
    }
    res.end();
  }
);

// Snooze a purger's out-of-band alerts for `hours` hours. The in-app
// admin alert (bell + digest) keeps surfacing the failure — snoozing
// only mutes the page on email/Slack/webhook so on-call isn't paged
// while the operator investigates a known-failing purger. Idempotent
// (re-snooze just resets the window). `hours` is clamped server-side
// so a misclick can't disable paging for years.
router.post(
  "/public-api/webhooks/purger-alerts/:key/snooze",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const key = req.params["key"];
    if (!isPurgerKey(key)) {
      return res.status(400).json({ error: "unknown purger key" });
    }
    const hours = Number(req.body?.hours);
    if (!Number.isFinite(hours) || hours <= 0) {
      return res.status(400).json({ error: "hours must be a positive number" });
    }
    // Auth middleware in this codebase populates either `req.user.id` (legacy
    // shape) or `req.user.userId` (typed AuthPayload shape). Use the existing
    // `userIdOf` helper so we accept either — otherwise valid admins would
    // get 401 here even though `requireAuth` already let them through.
    const userId = userIdOf(req);
    if (userId == null) {
      return res.status(401).json({ error: "user not identified" });
    }
    try {
      const state = await snoozePurgerAlert({ purgerKey: key, hours, userId });
      return res.json({ state });
    } catch (e) {
      return res.status(400).json({
        error: e instanceof Error ? e.message : "snooze failed",
      });
    }
  }
);

// Task #1300 — admin "I'm working on it" acknowledgement that
// suppresses further on-call escalation cycles for a currently-open
// purger incident *without* muting the original alert (snooze does
// both, which is the wrong shape when an admin is actively
// investigating and wants the next incident to still page on-call).
//
// Distinct from `/snooze`:
//   - requires an existing open incident (returns 409 otherwise so the
//     UI can show "no open incident to acknowledge" instead of a silent
//     no-op)
//   - does NOT touch `snoozed_until` — incoming alerts continue to fire
//     and the bell + email digest keep surfacing the failure
//   - cleared automatically by the recovery path so a future incident
//     on the same purger pages on-call normally
//   - audited via the existing `purger_failure_alert_history` table
//     (event_type='acknowledged', acknowledged_by_user_id captured) so
//     post-incident reviews show who claimed the page
router.post(
  "/public-api/webhooks/purger-alerts/:key/acknowledge",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const key = req.params["key"];
    if (!isPurgerKey(key)) {
      return res.status(400).json({ error: "unknown purger key" });
    }
    const userId = userIdOf(req);
    if (userId == null) {
      return res.status(401).json({ error: "user not identified" });
    }
    try {
      const result = await acknowledgePurgerAlert({
        purgerKey: key,
        userId,
      });
      if (result.decision === "no_open_incident") {
        return res.status(409).json({
          error: "no open incident to acknowledge",
          state: result.state,
        });
      }
      return res.json({ state: result.state, decision: result.decision });
    } catch (e) {
      return res.status(400).json({
        error: e instanceof Error ? e.message : "acknowledge failed",
      });
    }
  }
);

// Task #1403 — re-fire the page for a still-open incident on demand so
// an admin who sees a channel didn't deliver (Slack rotated, SMTP blip)
// doesn't have to wait for the next purger tick (which the cooldown
// would suppress anyway). Bypasses cooldown + snooze; 409s when there's
// no open incident or the purger has already recovered.
router.post(
  "/public-api/webhooks/purger-alerts/:key/redispatch",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const key = req.params["key"];
    if (!isPurgerKey(key)) {
      return res.status(400).json({ error: "unknown purger key" });
    }
    try {
      const result = await redispatchPurgerAlert({ purgerKey: key });
      if (result.decision === "no_open_incident") {
        return res.status(409).json({
          error: "no open incident to re-dispatch",
          decision: result.decision,
          state: result.state,
        });
      }
      if (result.decision === "no_active_streak") {
        return res.status(409).json({
          error: "purger is no longer failing; nothing to re-dispatch",
          decision: result.decision,
          state: result.state,
        });
      }
      return res.json({
        state: result.state,
        decision: result.decision,
        dispatch: result.dispatch,
      });
    } catch (e) {
      return res.status(400).json({
        error: e instanceof Error ? e.message : "re-dispatch failed",
      });
    }
  }
);

// Clear an existing snooze. Idempotent — calling it on a never-snoozed
// purger just upserts a row with NULL snooze fields so the UI can wire
// the same endpoint without first checking whether a row exists.
router.post(
  "/public-api/webhooks/purger-alerts/:key/unsnooze",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const key = req.params["key"];
    if (!isPurgerKey(key)) {
      return res.status(400).json({ error: "unknown purger key" });
    }
    const state = await unsnoozePurgerAlert({ purgerKey: key });
    return res.json({ state });
  }
);

// ---------------------------------------------------------------------
// Task #507 — per-subscription delivery-failure alert state. Mirrors
// the purger-alert routes above but keyed by webhook subscription so
// each row on the WebhookSubscriptions page can show its own snooze
// chip and configured-channel hint. Branch admins are allowed because
// a branch admin can already see the subscription rows their scope
// covers; the helpers below scope by org_id + subscription ownership
// so a branch admin can't snooze a subscription they can't see.
// ---------------------------------------------------------------------

router.get(
  "/public-api/webhooks/delivery-alerts",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const scope = resolveRequestBranchScope(req);
    // Pull every subscription id the caller can see directly from
    // webhook_subscriptions — `listSubscriptions` would clamp at 200
    // rows and silently miss state hydration for orgs with more than
    // that many subs (each row on the WebhookSubscriptions page needs
    // its snooze chip, regardless of which page of the table they're
    // looking at).
    const branchClause = scope === null || scope === undefined
      ? sql``
      : scope.length === 0
        ? sql` AND FALSE`
        : sql` AND branch_id = ANY(${scope}::int[])`;
    const idRowsRes = await db.execute(sql`
      SELECT id FROM webhook_subscriptions
       WHERE org_id = ${orgId}${branchClause}
    `);
    const idRows = (idRowsRes as unknown as {
      rows: Array<{ id: number | string }>;
    }).rows;
    const ids = idRows
      .map(r => Number(r.id))
      .filter(n => Number.isFinite(n));
    const states = await listDeliveryFailureAlertStatesForOrg(orgId, ids);
    return res.json({ states });
  }
);

router.get(
  "/public-api/webhooks/:id/delivery-alert",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const scope = resolveRequestBranchScope(req);
    const subId = Number(req.params.id);
    const sub = await getSubscription(orgId, subId, scope);
    if (!sub) return res.status(404).json({ error: "not_found" });
    const state = await getDeliveryFailureAlertState(subId, orgId);
    return res.json({ state });
  }
);

router.post(
  "/public-api/webhooks/:id/delivery-alert/snooze",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const scope = resolveRequestBranchScope(req);
    const subId = Number(req.params.id);
    const sub = await getSubscription(orgId, subId, scope);
    if (!sub) return res.status(404).json({ error: "not_found" });
    const userId = userIdOf(req);
    if (userId == null) return res.status(401).json({ error: "user not identified" });
    const hours = Number(req.body?.hours);
    if (!Number.isFinite(hours) || hours <= 0) {
      return res.status(400).json({ error: "hours must be a positive number" });
    }
    try {
      await snoozeDeliveryFailureAlert({ subscriptionId: subId, hours, userId });
      const state = await getDeliveryFailureAlertState(subId, orgId);
      return res.json({ state });
    } catch (e) {
      return res.status(400).json({
        error: e instanceof Error ? e.message : "snooze failed",
      });
    }
  }
);

router.post(
  "/public-api/webhooks/:id/delivery-alert/unsnooze",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const scope = resolveRequestBranchScope(req);
    const subId = Number(req.params.id);
    const sub = await getSubscription(orgId, subId, scope);
    if (!sub) return res.status(404).json({ error: "not_found" });
    await unsnoozeDeliveryFailureAlert({ subscriptionId: subId });
    const state = await getDeliveryFailureAlertState(subId, orgId);
    return res.json({ state });
  }
);

// ---------------------------------------------------------------------
// Task #1289 — admin-tunable delivery-alert thresholds. Two surfaces:
//   - org-level overrides (settings card on the Webhooks page)
//   - per-subscription overrides (editor on each row's snooze popover)
// Resolution chain in the evaluator is "most specific wins":
//   sub override > org override > env default. NULL values fall through.
// ---------------------------------------------------------------------

const deliveryAlertThresholdsSchema = z.object({
  consecFailures: z
    .number()
    .int()
    .min(DELIVERY_ALERT_THRESHOLD_LIMITS.consecFailures.min)
    .max(DELIVERY_ALERT_THRESHOLD_LIMITS.consecFailures.max)
    .nullable()
    .optional(),
  failureHours: z
    .number()
    .int()
    .min(DELIVERY_ALERT_THRESHOLD_LIMITS.failureHours.min)
    .max(DELIVERY_ALERT_THRESHOLD_LIMITS.failureHours.max)
    .nullable()
    .optional(),
  cooldownHours: z
    .number()
    .int()
    .min(DELIVERY_ALERT_THRESHOLD_LIMITS.cooldownHours.min)
    .max(DELIVERY_ALERT_THRESHOLD_LIMITS.cooldownHours.max)
    .nullable()
    .optional(),
}).strict();

router.get(
  "/public-api/webhooks/delivery-alert-thresholds",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const thresholds = await getOrgDeliveryAlertThresholds(orgId);
    return res.json({ thresholds, limits: DELIVERY_ALERT_THRESHOLD_LIMITS });
  }
);

// Task #1324 — paginated history of org-level threshold changes
// scoped to the caller's org. Cursored by `beforeId` (the
// `nextBeforeId` from the previous page) so admins can scroll back
// without skipped/duplicated rows even while new edits land.
router.get(
  "/public-api/webhooks/delivery-alert-thresholds/audits",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const page = await listOrgThresholdAudits(orgId, {
      limit: req.query["limit"],
      beforeId: req.query["beforeId"],
    });
    return res.json(page);
  }
);

router.put(
  "/public-api/webhooks/delivery-alert-thresholds",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const userId = userIdOf(req);
    const parsed = deliveryAlertThresholdsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: "invalid_thresholds",
        details: parsed.error.flatten(),
      });
    }
    try {
      const thresholds = await setOrgDeliveryAlertThresholds({
        orgId,
        overrides: parsed.data,
        userId: userId ?? null,
      });
      return res.json({ thresholds, limits: DELIVERY_ALERT_THRESHOLD_LIMITS });
    } catch (e) {
      return res.status(400).json({
        error: e instanceof Error ? e.message : "failed to save thresholds",
      });
    }
  }
);

router.put(
  "/public-api/webhooks/:id/delivery-alert/thresholds",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const scope = resolveRequestBranchScope(req);
    const subId = Number(req.params.id);
    const sub = await getSubscription(orgId, subId, scope);
    if (!sub) return res.status(404).json({ error: "not_found" });
    const parsed = deliveryAlertThresholdsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: "invalid_thresholds",
        details: parsed.error.flatten(),
      });
    }
    try {
      await setSubscriptionDeliveryAlertOverrides({
        subscriptionId: subId,
        overrides: parsed.data,
        orgId,
        userId: userIdOf(req),
      });
      const state = await getDeliveryFailureAlertState(subId, orgId);
      return res.json({ state });
    } catch (e) {
      return res.status(400).json({
        error: e instanceof Error ? e.message : "failed to save overrides",
      });
    }
  }
);

// Task #1324 — per-subscription threshold change history. Scoped to
// the subscription AND the caller's org so a leaked subscription id
// from another tenant returns 404 instead of leaking history.
router.get(
  "/public-api/webhooks/:id/delivery-alert/thresholds/audits",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res, next) => {
    if (!/^\d+$/.test(String(req.params.id))) { next(); return; }
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const scope = resolveRequestBranchScope(req);
    const subId = Number(req.params.id);
    const sub = await getSubscription(orgId, subId, scope);
    if (!sub) return res.status(404).json({ error: "not_found" });
    const page = await listSubscriptionThresholdAudits(orgId, subId, {
      limit: req.query["limit"],
      beforeId: req.query["beforeId"],
    });
    return res.json(page);
  }
);

// Per-org alert destinations. Destinations are additive on top of the
// env-configured platform defaults: the platform on-call is always
// paged via env channels, and any org that configures its own
// destination is paged in addition. The read response surfaces which
// env channels are wired so the UI can show that the platform default
// is still in effect alongside the org's own settings.
const purgerAlertDestinationsSchema = z.object({
  emails: z.array(z.string().email().max(254)).max(50).optional(),
  slackWebhookUrl: z.string().max(2048).nullish(),
  genericWebhookUrl: z.string().max(2048).nullish(),
}).strict();

router.get(
  "/public-api/webhooks/purger-alert-destinations",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const destinations = await getOrgAlertDestinations(orgId);
    return res.json({
      destinations,
      envFallbacks: {
        emailConfigured: isEmailConfigured(),
        slackConfigured: !!process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"],
        webhookConfigured: !!process.env["PURGER_ALERT_WEBHOOK_URL"],
      },
    });
  }
);

router.put(
  "/public-api/webhooks/purger-alert-destinations",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const userId = userIdOf(req);
    const parsed = purgerAlertDestinationsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.message });
    }
    try {
      const destinations = await upsertOrgAlertDestinations({
        orgId,
        emails: parsed.data.emails ?? [],
        slackWebhookUrl: parsed.data.slackWebhookUrl ?? null,
        genericWebhookUrl: parsed.data.genericWebhookUrl ?? null,
        userId,
      });
      return res.json({ destinations });
    } catch (e) {
      return res.status(400).json({
        error: e instanceof Error ? e.message : "update failed",
      });
    }
  }
);

// Test-send: dispatches a synthetic alert to one chosen channel of
// the calling org's configured destination. Pure delivery probe — does
// not touch cooldown / last_alert_at state.
const purgerAlertTestSendSchema = z.object({
  channel: z.enum(["email", "slack", "webhook"]),
}).strict();

router.post(
  "/public-api/webhooks/purger-alert-destinations/test",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!orgId) return res.status(400).json({ error: "org not identified" });
    const parsed = purgerAlertTestSendSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.message });
    }
    try {
      const result = await sendPurgerAlertTest({
        orgId,
        channel: parsed.data.channel,
      });
      return res.json({ result });
    } catch (e) {
      return res.status(500).json({
        error: e instanceof Error ? e.message : "test send failed",
      });
    }
  }
);

// Task #504 — CSV export of the delivery-body purger tick history with
// an admin-picked date range. The chart sub-card was previously locked
// to the rolling 60-tick window already loaded into React state, which
// is too narrow for quarterly capacity-planning ("last 90 days"). This
// route honours the picked [from, to) window directly against the
// `webhook_purge_runs` table and streams matching rows out as CSV so a
// large window doesn't have to materialise in memory. Same role gate as
// the JSON history route above (org/super only).
//
// `from`/`to` are optional ISO timestamps; either side can be omitted
// to leave that side of the window open. Invalid timestamps are
// rejected with 400 so an admin notices a typo rather than silently
// downloading "everything" when they meant a tight window.
//
// An empty result still writes the header row so an admin who picks a
// range with no ticks gets a well-formed file rather than a 0-byte
// download — matches the shared-view-events events.csv route's
// behaviour.
router.get(
  "/public-api/webhooks/purge-history.csv",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const fromIso = parseRangeIso(req.query["from"]);
    const toIso = parseRangeIso(req.query["to"]);
    if (fromIso === undefined || toIso === undefined) {
      res.status(400).json({ error: "invalid_date_range" });
      return;
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="delivery-body-purge-history-${stamp}.csv"`,
    );
    // Task #1334 — emit a UTF-8 BOM and CRLF line endings so the file
    // opens cleanly in Excel on Windows (otherwise the whole CSV
    // collapses onto a single row and any non-ASCII in the `error`
    // column mojibakes).
    res.write("\uFEFF");
    res.write("timestamp,cleared,duration_ms,success,error\r\n");
    for await (const batch of streamDeliveryBodyPurgeHistory({
      ...(fromIso !== null ? { fromIso } : {}),
      ...(toIso !== null ? { toIso } : {}),
    })) {
      // Reverse each batch so the file reads oldest-first within the
      // batch, matching the chart's left-to-right time axis. Because
      // batches themselves come newest-first, callers consuming the
      // file in order still see newest batches before older batches —
      // but each batch internally flows chronologically, which is what
      // a spreadsheet user expects when they sort by timestamp.
      for (const r of [...batch].reverse()) {
        res.write(
          [
            r.ranAt,
            r.cleared,
            r.durationMs,
            r.success ? "true" : "false",
            csvEscapePurgeField(r.error),
          ].join(",") + "\r\n",
        );
      }
    }
    res.end();
  }
);

// Task #504 — companion CSV export for the shared-view-events purger.
// Same shape and role gate as the delivery-body export above so admins
// see one consistent UX across the two sub-cards. Mirrors the JSON
// route's columns plus a per-tick `status` column (ok|error) so the
// CSV is self-explanatory in a spreadsheet without having to look up
// what `success=false` means.
router.get(
  "/public-api/webhooks/shared-view-events/purge-history.csv",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const fromIso = parseRangeIso(req.query["from"]);
    const toIso = parseRangeIso(req.query["to"]);
    if (fromIso === undefined || toIso === undefined) {
      res.status(400).json({ error: "invalid_date_range" });
      return;
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="shared-view-events-purge-history-${stamp}.csv"`,
    );
    // Task #1334 — UTF-8 BOM + CRLF line endings so Excel on Windows
    // parses rows and the `error` column correctly. Mirrors the
    // delivery-body export above.
    res.write("\uFEFF");
    res.write("timestamp,cleared,duration_ms,status,error\r\n");
    for await (const batch of streamSharedViewEventsPurgeHistory({
      ...(fromIso !== null ? { fromIso } : {}),
      ...(toIso !== null ? { toIso } : {}),
    })) {
      for (const r of [...batch].reverse()) {
        res.write(
          [
            r.ranAt,
            r.cleared,
            r.durationMs,
            r.status,
            csvEscapePurgeField(r.error),
          ].join(",") + "\r\n",
        );
      }
    }
    res.end();
  }
);

// Task #510 — count companion to the two CSV export routes above so
// the admin "Export CSV" popover can render an "≈ N ticks" preview
// next to the confirm button before they download. Same role gate
// (org/super only) and same `from`/`to` parsing as the .csv routes
// so a date window the count agrees with is guaranteed to match
// what the download will produce. Returns the configured table cap
// alongside the count so the UI can show "≈ 200 ticks (table
// capped)" when an admin picks "All" without hard-coding the value.
router.get(
  "/public-api/webhooks/purge-history.count",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const fromIso = parseRangeIso(req.query["from"]);
    const toIso = parseRangeIso(req.query["to"]);
    if (fromIso === undefined || toIso === undefined) {
      res.status(400).json({ error: "invalid_date_range" });
      return;
    }
    const out = await countDeliveryBodyPurgeHistory({
      ...(fromIso !== null ? { fromIso } : {}),
      ...(toIso !== null ? { toIso } : {}),
    });
    res.json(out);
  }
);

router.get(
  "/public-api/webhooks/shared-view-events/purge-history.count",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const fromIso = parseRangeIso(req.query["from"]);
    const toIso = parseRangeIso(req.query["to"]);
    if (fromIso === undefined || toIso === undefined) {
      res.status(400).json({ error: "invalid_date_range" });
      return;
    }
    const out = await countSharedViewEventsPurgeHistory({
      ...(fromIso !== null ? { fromIso } : {}),
      ...(toIso !== null ? { toIso } : {}),
    });
    res.json(out);
  }
);

router.post(
  "/public-api/webhooks/flush",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (_req, res) => {
    res.json(await flushPending());
  }
);

// Operator helper: emit a synthetic test event (admin-only). Useful for
// validating endpoint reachability + signature handling before going live.
router.post(
  "/public-api/webhooks/test",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const eventType = String(req.body?.eventType ?? WebhookEvents.PING_TEST);
    const payload = (req.body?.payload as Record<string, unknown>) ?? { hello: "world" };
    // Branch-scoped admins always test against their own branch. Org/super
    // admins may target a specific branch via body.branchId, otherwise the
    // test event is emitted as org-wide (only NULL subscribers receive it).
    const u = (req as any).user;
    const isAdmin = u?.role === "org_admin" || u?.role === "super_admin";
    let sourceBranchId: number | null = null;
    if (isAdmin) {
      const raw = req.body?.branchId;
      if (raw !== undefined && raw !== null && raw !== "") {
        const n = Number(raw);
        if (!Number.isInteger(n) || n <= 0) {
          res.status(400).json({ error: "Invalid branchId" });
          return;
        }
        sourceBranchId = n;
      }
    } else {
      const b = requireUserBranchId(req, res);
      if (b === null) return;
      sourceBranchId = b;
    }
    const out = await emitEvent({
      orgId: orgIdOf(req), eventType, payload, sourceBranchId,
    });
    res.json(out);
  }
);

// ── Admin: Cancellation phrase → category mappings ───────────────────────
//
// The `cancellationCategory` on the `billing.cancelled` webhook payload is
// derived from a small built-in keyword list. Hospitals routinely use their
// own operator vocabulary ("re-billed", "PT walked out", "wrong dept") so
// most real reasons fall into the catch-all `other` bucket. These routes let
// org admins maintain a per-org phrase → category mapping (and invent new
// categories beyond the built-ins). Mappings are consulted before the
// built-in keyword fallback and changes take effect on the next emit
// without a deploy. Branch-scoped admins are intentionally excluded —
// cancellation taxonomy is org-wide configuration.

router.get(
  "/public-api/cancellation-mappings",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const rows = await listCancellationMappings(orgIdOf(req));
    res.json({
      rows,
      builtinCategories: BUILTIN_CANCELLATION_CATEGORIES,
    });
  }
);

// Admin "test a reason" preview: given a free-text cancel reason, run the
// exact same lookup as production and report which org mapping wins (or
// that the built-in keyword categoriser would be used as a fallback). Lets
// admins validate new/edited mappings without waiting for a real
// cancellation. Read-only so it sits before the create route.
router.post(
  "/public-api/cancellation-mappings/preview",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const reason = String(req.body?.reason ?? "");
    if (!reason.trim()) {
      res.status(400).json({ error: "reason required" });
      return;
    }
    const result = await previewCancellationMatch(orgIdOf(req), reason);
    res.json(result);
  }
);

// Task #257 — admin "test a list" preview: same matcher as the
// single-row preview above, but for an arbitrary list of reasons in a
// single round-trip. Lets admins paste yesterday's actual cancel
// reasons (or upload a CSV — the route just sees the parsed list)
// and spot which rows still bucket into the catch-all `other`. Hard
// caps the input list so a runaway upload can't sit on the event
// loop. Same role gate as the rest of the mapping routes.
const BULK_PREVIEW_MAX_ROWS = 1000;
router.post(
  "/public-api/cancellation-mappings/preview-bulk",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const raw = req.body?.reasons;
    if (!Array.isArray(raw)) {
      res.status(400).json({ error: "reasons[] required" });
      return;
    }
    if (raw.length === 0) {
      res.status(400).json({ error: "reasons[] is empty" });
      return;
    }
    if (raw.length > BULK_PREVIEW_MAX_ROWS) {
      res.status(413).json({
        error: `too many rows (max ${BULK_PREVIEW_MAX_ROWS})`,
        max: BULK_PREVIEW_MAX_ROWS,
        received: raw.length,
      });
      return;
    }
    const reasons = raw.map((r: unknown) => (r == null ? "" : String(r)));
    const result = await bulkPreviewCancellationMatches({
      orgId: orgIdOf(req),
      reasons,
    });
    res.json(result);
  }
);

// Admin "what's still unmapped?" discovery: surface the most-frequent
// recent (last 30 days by default) cancellation reasons that *neither*
// the org's own phrase mappings nor the built-in keyword categoriser
// catch — i.e. the noisy operator phrases currently falling into the
// catch-all `other` bucket. The UI uses this to power one-click "Map
// this" actions so admins can grow their mapping table from real data
// instead of guessing. Read-only and bounded — see
// `listUnmappedRecentReasons` for the candidate-pool / limit caps.
router.get(
  "/public-api/cancellation-mappings/unmapped",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const daysRaw = req.query.days;
    const limitRaw = req.query.limit;
    const days = daysRaw === undefined ? undefined : Number(daysRaw);
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (daysRaw !== undefined && !Number.isFinite(days)) {
      res.status(400).json({ error: "invalid days" });
      return;
    }
    if (limitRaw !== undefined && !Number.isFinite(limit)) {
      res.status(400).json({ error: "invalid limit" });
      return;
    }
    const result = await listUnmappedRecentReasons({
      orgId: orgIdOf(req),
      days,
      limit,
    });
    res.json(result);
  }
);

// Admin "which mappings are actually firing?" usage stats: per-mapping
// match counts over the trailing window (default 30 days), recomputed
// from the *current* mapping table so a freshly-renamed or retargeted
// mapping shows accurate numbers without waiting for new cancellations.
// The frontend merges this into the existing mappings table by id and
// treats absent ids as zero, so admins can spot dead mappings to prune.
// See `getMappingUsageStats` for the candidate-pool cap and longest-
// wins attribution semantics.
router.get(
  "/public-api/cancellation-mappings/usage",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const daysRaw = req.query.days;
    const days = daysRaw === undefined ? undefined : Number(daysRaw);
    if (daysRaw !== undefined && !Number.isFinite(days)) {
      res.status(400).json({ error: "invalid days" });
      return;
    }
    const result = await getMappingUsageStats({
      orgId: orgIdOf(req),
      days,
    });
    res.json(result);
  }
);

// Task #878 — drill-down behind the "Usage (Nd)" badge in the Active
// mappings table. Returns the cancelled bills attributed to a single
// mapping in the trailing window using the same longest-wins
// attribution as `/usage`, so the row count here matches the badge the
// admin clicked. 404 when the mapping does not exist (or belongs to
// another org); empty `rows[]` when nothing matched in the window.
router.get(
  "/public-api/cancellation-mappings/:id/matched-bills",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid id" });
      return;
    }
    const daysRaw = req.query.days;
    const limitRaw = req.query.limit;
    const cursorRaw = req.query.cursor;
    const days = daysRaw === undefined ? undefined : Number(daysRaw);
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (daysRaw !== undefined && !Number.isFinite(days)) {
      res.status(400).json({ error: "invalid days" });
      return;
    }
    if (limitRaw !== undefined && !Number.isFinite(limit)) {
      res.status(400).json({ error: "invalid limit" });
      return;
    }
    // Task #928 — `cursor` is opaque to the route layer; the service
    // parses + validates it and falls back to "first page" on a
    // malformed value so a stale URL doesn't 4xx the admin.
    const cursor =
      typeof cursorRaw === "string" && cursorRaw.length > 0
        ? cursorRaw
        : undefined;
    const result = await listMatchedBillsForMapping({
      orgId: orgIdOf(req),
      mappingId: id,
      days,
      limit,
      cursor,
    });
    if (!result) {
      res.status(404).json({ error: "mapping not found" });
      return;
    }
    res.json(result);
  }
);

// Task #884 — drill-down behind the "Preview matches" panel. Given a
// candidate phrase (not yet saved as a mapping), return the actual
// cancelled bills whose reason contains it, scoped to the same trailing
// window as the preview (default 30 days). Read-only; org-scoped;
// cursor-paginated. Lets admins spot-check which real bills a proposed
// mapping would have caught before committing it. A GET (phrase passed
// as a query param) so the list view is deep-linkable / shareable.
router.get(
  "/public-api/cancellation-mappings/phrase-matched-bills",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const phrase = String(req.query.phrase ?? "");
    if (!phrase.trim()) {
      res.status(400).json({ error: "phrase required" });
      return;
    }
    const daysRaw = req.query.days;
    const limitRaw = req.query.limit;
    const cursorRaw = req.query.cursor;
    const days = daysRaw === undefined ? undefined : Number(daysRaw);
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (daysRaw !== undefined && !Number.isFinite(days)) {
      res.status(400).json({ error: "invalid days" });
      return;
    }
    if (limitRaw !== undefined && !Number.isFinite(limit)) {
      res.status(400).json({ error: "invalid limit" });
      return;
    }
    const cursor =
      typeof cursorRaw === "string" && cursorRaw.length > 0
        ? cursorRaw
        : undefined;
    try {
      const result = await listMatchedBillsForPhrase({
        orgId: orgIdOf(req),
        phrase,
        days,
        limit,
        cursor,
      });
      res.json(result);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message || "invalid phrase" });
    }
  }
);

// Admin "preview matches" affordance on the Add mapping form: given a
// candidate phrase, replay it against the org's recent cancel reasons
// and report how many would have matched (with a small sample). Lets
// admins iterate on phrasing — catch a too-broad phrase that would
// accidentally bucket dozens of unrelated reasons — *before* committing
// the mapping. Read-only; never writes a mapping. Uses the exact same
// case-insensitive substring rule as the live categoriser so the
// preview is faithful.
router.post(
  "/public-api/cancellation-mappings/preview-matches",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const phrase = String(req.body?.phrase ?? "");
    if (!phrase.trim()) {
      res.status(400).json({ error: "phrase required" });
      return;
    }
    const daysRaw = req.body?.days;
    const sampleRaw = req.body?.sampleLimit;
    const days =
      daysRaw === undefined || daysRaw === null ? undefined : Number(daysRaw);
    const sampleLimit =
      sampleRaw === undefined || sampleRaw === null
        ? undefined
        : Number(sampleRaw);
    if (
      daysRaw !== undefined &&
      daysRaw !== null &&
      !Number.isFinite(days)
    ) {
      res.status(400).json({ error: "invalid days" });
      return;
    }
    if (
      sampleRaw !== undefined &&
      sampleRaw !== null &&
      !Number.isFinite(sampleLimit)
    ) {
      res.status(400).json({ error: "invalid sampleLimit" });
      return;
    }
    try {
      const result = await previewPhraseMatches({
        orgId: orgIdOf(req),
        phrase,
        days,
        sampleLimit,
      });
      res.json(result);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message || "invalid phrase" });
    }
  }
);

router.post(
  "/public-api/cancellation-mappings",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const phrase = String(req.body?.phrase ?? "");
    const category = String(req.body?.category ?? "");
    try {
      const row = await createCancellationMapping({
        orgId: orgIdOf(req),
        phrase,
        category,
        createdBy: userIdOf(req),
      });
      res.status(201).json(row);
    } catch (e) {
      const msg = (e as Error).message ?? "";
      // Translate the unique-index violation into a friendlier 409 so the
      // UI can surface it as "this phrase is already mapped".
      if (/duplicate key|unique/i.test(msg)) {
        res.status(409).json({ error: "phrase already mapped" });
        return;
      }
      res.status(400).json({ error: msg || "invalid input" });
    }
  }
);

router.put(
  "/public-api/cancellation-mappings/:id",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    try {
      const row = await updateCancellationMapping({
        orgId: orgIdOf(req),
        id,
        phrase: req.body?.phrase !== undefined ? String(req.body.phrase) : undefined,
        category:
          req.body?.category !== undefined ? String(req.body.category) : undefined,
      });
      if (!row) {
        res.status(404).json({ error: "not_found" });
        return;
      }
      res.json(row);
    } catch (e) {
      const msg = (e as Error).message ?? "";
      if (/duplicate key|unique/i.test(msg)) {
        res.status(409).json({ error: "phrase already mapped" });
        return;
      }
      res.status(400).json({ error: msg || "invalid input" });
    }
  }
);

router.delete(
  "/public-api/cancellation-mappings/:id",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    const ok = await deleteCancellationMapping(orgIdOf(req), id);
    if (!ok) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json({ ok: true });
  }
);

// ── Admin: Ward name → care-level mappings ───────────────────────────────
//
// The `oldCareLevel` / `newCareLevel` fields on the `admission.transferred`
// webhook payload are derived from the bed's ward name with a small built-in
// keyword list (`icu`, `hdu`, `recovery`, `emergency`, `general`). Every
// hospital names its wards differently though — a ward called "Critical
// Care" or "Step-Down Unit" silently falls through to `general`. These
// routes let org admins maintain a per-org ward-name → care-level mapping
// (and invent new care levels beyond the built-ins). Mappings are consulted
// before the built-in keyword fallback and changes take effect on the next
// emit without a deploy. Branch-scoped admins are intentionally excluded —
// care-level taxonomy is org-wide configuration. Mirrors the
// cancellation-mappings routes above.

router.get(
  "/public-api/ward-care-level-mappings",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const rows = await listWardCareLevelMappings(orgIdOf(req));
    res.json({
      rows,
      builtinCareLevels: CARE_LEVELS,
    });
  }
);

// Admin "test a ward name" preview: given a free-text ward name, run the
// exact same lookup as production and report which org mapping wins (or that
// the built-in keyword categoriser would be used as a fallback). Lets admins
// validate new/edited mappings without waiting for a real transfer.
// Read-only so it sits before the create route.
router.post(
  "/public-api/ward-care-level-mappings/preview",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const wardName = String(req.body?.wardName ?? "");
    if (!wardName.trim()) {
      res.status(400).json({ error: "wardName required" });
      return;
    }
    const result = await previewCareLevelMatch(orgIdOf(req), wardName);
    res.json(result);
  }
);

router.post(
  "/public-api/ward-care-level-mappings",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const pattern = String(req.body?.pattern ?? "");
    const careLevel = String(req.body?.careLevel ?? "");
    try {
      const row = await createWardCareLevelMapping({
        orgId: orgIdOf(req),
        pattern,
        careLevel,
        createdBy: userIdOf(req),
      });
      res.status(201).json(row);
    } catch (e) {
      const msg = (e as Error).message ?? "";
      // Translate the unique-index violation into a friendlier 409 so the
      // UI can surface it as "this pattern is already mapped".
      if (/duplicate key|unique/i.test(msg)) {
        res.status(409).json({ error: "pattern already mapped" });
        return;
      }
      res.status(400).json({ error: msg || "invalid input" });
    }
  }
);

router.put(
  "/public-api/ward-care-level-mappings/:id",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    try {
      const row = await updateWardCareLevelMapping({
        orgId: orgIdOf(req),
        id,
        pattern:
          req.body?.pattern !== undefined ? String(req.body.pattern) : undefined,
        careLevel:
          req.body?.careLevel !== undefined
            ? String(req.body.careLevel)
            : undefined,
      });
      if (!row) {
        res.status(404).json({ error: "not_found" });
        return;
      }
      res.json(row);
    } catch (e) {
      const msg = (e as Error).message ?? "";
      if (/duplicate key|unique/i.test(msg)) {
        res.status(409).json({ error: "pattern already mapped" });
        return;
      }
      res.status(400).json({ error: msg || "invalid input" });
    }
  }
);

router.delete(
  "/public-api/ward-care-level-mappings/:id",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    const ok = await deleteWardCareLevelMapping(orgIdOf(req), id);
    if (!ok) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json({ ok: true });
  }
);

// Task #210 — CSV import/export for the per-org cancellation phrase
// mappings. Hospitals migrating from another vocabulary (or rolling out
// a shared one across multiple orgs) want to bulk-edit mappings in a
// spreadsheet rather than typing them one row at a time. Round-trip
// design: download CSV, edit in Excel/Sheets, upload back. The import
// validates each row with the same helpers as the single-row API and
// returns a per-row outcome so admins can fix a few bad lines without
// losing the rest. Same role gate as the rest of the mapping routes —
// org-wide configuration, not a per-branch concern.

// Minimal RFC-4180 CSV escape/parse. We deliberately don't pull in a
// dependency: the file has two columns, admins won't be uploading
// huge files, and the cells we write (admin-supplied phrases /
// category slugs) can contain commas or quotes but are bounded to
// ~200 chars.
function csvEscapeMappingField(val: unknown): string {
  const s = val == null ? "" : String(val);
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

// Returns rows as arrays of cell strings. Tolerant of trailing
// newlines, CRLF or LF, and quoted cells. Skips entirely-blank lines
// silently so admins copy-pasting from Excel don't see spurious "row 47:
// phrase required" errors for the trailing newline.
function parseCsvBody(text: string): string[][] {
  // Strip a UTF-8 BOM (\uFEFF) if present. Excel/Sheets save CSVs
  // with a BOM by default, and without this the first header cell
  // would read as "\uFEFFphrase" and fail the case-insensitive
  // `phrase` match — admins would then see their first column treated
  // as data with confusing errors. Task #526 made the export route
  // prepend a BOM too (so Excel on Windows renders non-Latin phrases
  // correctly), so this also keeps the export → re-import round-trip
  // working without forcing admins to strip it by hand.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows: string[][] = [];
  let cur: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ",") {
      cur.push(cell);
      cell = "";
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      // Treat \r\n as one separator.
      if (ch === "\r" && text[i + 1] === "\n") i++;
      cur.push(cell);
      cell = "";
      // Skip entirely-blank rows (single empty cell from a trailing
      // newline, or a bare newline between rows).
      if (!(cur.length === 1 && cur[0] === "")) rows.push(cur);
      cur = [];
      continue;
    }
    cell += ch;
  }
  // Flush any trailing cell/row that wasn't terminated by a newline.
  if (cell.length > 0 || cur.length > 0) {
    cur.push(cell);
    if (!(cur.length === 1 && cur[0] === "")) rows.push(cur);
  }
  return rows;
}

router.get(
  "/public-api/cancellation-mappings.csv",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const rows = await listCancellationMappings(orgIdOf(req));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="cancellation-mappings-${stamp}.csv"`,
    );
    // Header row matches the importer's expected column names so a
    // round-trip (export → edit → re-import) just works. Prepend a UTF-8
    // BOM (\uFEFF) so Microsoft Excel on Windows auto-detects UTF-8 and
    // renders non-Latin phrases correctly; the importer already strips a
    // leading BOM (see csvParse below).
    res.write("\uFEFFphrase,category\n");
    for (const r of rows) {
      res.write(
        `${csvEscapeMappingField(r.phrase)},${csvEscapeMappingField(r.category)}\n`,
      );
    }
    res.end();
  },
);

// Route-local text/csv parser so an ops user can also `curl --data-binary
// @file.csv -H 'Content-Type: text/csv' …`. JSON `{csv: "..."}` uploads
// from the admin UI go through the global express.json() parser; this
// middleware no-ops for those because the type filter doesn't match.
const importBodyParser = express.text({
  type: "text/csv",
  limit: "2mb",
});

router.post(
  "/public-api/cancellation-mappings/import",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  importBodyParser,
  async (req, res) => {
    // Accept either `{csv: "..."}` JSON (what the admin UI sends after
    // FileReader.readAsText) or a raw `text/csv` body for ops curl
    // uploads. Normalising here keeps both clients on the same code
    // path.
    let csvText: string | null = null;
    if (typeof req.body === "string") {
      csvText = req.body;
    } else if (
      req.body &&
      typeof req.body === "object" &&
      typeof (req.body as { csv?: unknown }).csv === "string"
    ) {
      csvText = (req.body as { csv: string }).csv;
    }
    if (!csvText || !csvText.trim()) {
      res.status(400).json({ error: "csv body required" });
      return;
    }
    // Cap input size to prevent a runaway upload from holding the
    // event loop. ~200 chars/phrase × 10k rows is well under 4 MB; pick
    // 2 MB as a friendly ceiling.
    if (csvText.length > 2 * 1024 * 1024) {
      res.status(413).json({ error: "csv too large (max 2MB)" });
      return;
    }
    const rows = parseCsvBody(csvText);
    if (rows.length === 0) {
      res.status(400).json({ error: "csv has no rows" });
      return;
    }
    // Sniff the header. We accept "phrase,category" (the format we
    // export) in either order so admins who reorganise their
    // spreadsheet still get a useful import. If the first row doesn't
    // look like a header we treat it as data instead.
    const header = rows[0]!.map((c) => c.trim().toLowerCase());
    let phraseIdx = -1;
    let categoryIdx = -1;
    let dataStart = 0;
    if (header.includes("phrase") && header.includes("category")) {
      phraseIdx = header.indexOf("phrase");
      categoryIdx = header.indexOf("category");
      dataStart = 1;
    } else {
      // Headerless: assume the conventional `phrase,category` order.
      phraseIdx = 0;
      categoryIdx = 1;
    }
    const inputs: CancellationBulkRowInput[] = [];
    for (let i = dataStart; i < rows.length; i++) {
      const r = rows[i]!;
      const phrase = r[phraseIdx] ?? "";
      // Skip comment rows (phrase starts with `#`). The downloadable
      // template ships its example rows commented out so admins can
      // import it unedited without creating junk mappings, and it lets
      // anyone annotate their spreadsheet without breaking the import.
      if (phrase.trimStart().startsWith("#")) continue;
      inputs.push({
        phrase,
        category: r[categoryIdx] ?? "",
      });
    }
    if (inputs.length === 0) {
      res.status(400).json({ error: "csv has no data rows" });
      return;
    }
    // Task #880 — `?dryRun=1` (or `?dryRun=true`) runs the same
    // validation / dedup / insert-vs-update classification as the live
    // import without writing anything. Lets admins paste a 200-row
    // spreadsheet, see exactly which rows would insert / update / error,
    // fix typos, and only then commit. The response shape is identical
    // so the UI can render preview and live results with the same
    // table.
    const dryRunRaw = String(
      (req.query as { dryRun?: unknown }).dryRun ?? "",
    ).toLowerCase();
    const dryRun = dryRunRaw === "1" || dryRunRaw === "true";
    const out = await bulkUpsertCancellationMappings({
      orgId: orgIdOf(req),
      rows: inputs,
      createdBy: userIdOf(req),
      dryRun,
    });
    res.json(out);
  },
);

// ── Admin: bills query plan introspection ─────────────────────────────────
//
// Task #232. We added an expression index on
// `patient_bills (org_id, COALESCE(cancelled_at, bill_date))` to keep
// `/v1/bills?from=&to=` fast for partners. There's no built-in way for
// operators to confirm a real org's data shape actually benefits — a
// large enough partner could push the planner back to a seq scan and we
// wouldn't notice until they complained. This admin-only route runs
// `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` on the canonical bounded
// `/v1/bills` query for the caller's org and returns the chosen plan
// plus a small extracted summary (planning + execution time, top-level
// node type, indexes the planner picked, and total rows). Branch-scoped
// admins are pinned to their own branch via `resolveRequestBranchScope`,
// matching the API key behaviour. The query itself is read-only so
// running ANALYZE here cannot mutate state, and we cap LIMIT at 200 to
// match the partner endpoint's hard cap.
function parseExplainISODate(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})([T\s][\d:.+\-Z]+)?$/.exec(raw);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() !== mo - 1 ||
    probe.getUTCDate() !== d
  ) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

type PlanNode = {
  "Node Type"?: string;
  "Index Name"?: string;
  "Actual Total Time"?: number;
  "Actual Rows"?: number;
  "Plans"?: PlanNode[];
};

function summarizePlan(root: PlanNode): {
  topNodeType: string | null;
  indexesUsed: string[];
  totalRows: number | null;
} {
  const indexes = new Set<string>();
  let topRows: number | null = null;
  const walk = (n: PlanNode) => {
    if (typeof n["Index Name"] === "string" && n["Index Name"]) {
      indexes.add(n["Index Name"]);
    }
    if (Array.isArray(n.Plans)) for (const c of n.Plans) walk(c);
  };
  walk(root);
  if (typeof root["Actual Rows"] === "number") topRows = root["Actual Rows"];
  return {
    topNodeType: typeof root["Node Type"] === "string" ? root["Node Type"] : null,
    indexesUsed: Array.from(indexes).sort(),
    totalRows: topRows,
  };
}

router.get(
  "/public-api/bills/explain",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }

    // Branch scope mirrors the partner key behaviour: branch-scoped
    // admins are pinned to their own branch; org/super admins may
    // optionally pass branchId=<n> to simulate a branch-scoped key.
    const scope = resolveRequestBranchScope(req);
    let branchId: number | null = null;
    if (scope === null) {
      const raw = typeof req.query.branchId === "string" ? req.query.branchId.trim() : "";
      if (raw !== "") {
        const n = Number(raw);
        if (!Number.isInteger(n) || n <= 0) {
          res.status(400).json({ error: "invalid branchId" });
          return;
        }
        branchId = n;
      }
    } else if (scope.length === 1) {
      branchId = scope[0]!;
    } else if (scope.length === 0) {
      // Branch admin with no resolvable branch — match the partner-key
      // contract by returning an empty plan rather than leaking org-wide.
      res.status(403).json({ error: "no branch in scope" });
      return;
    } else {
      // Branch admin with multiple branches: pick the first if no
      // explicit branchId was supplied, otherwise honour the request
      // when it falls inside the allowed set.
      const raw = typeof req.query.branchId === "string" ? req.query.branchId.trim() : "";
      if (raw === "") {
        branchId = scope[0]!;
      } else {
        const n = Number(raw);
        if (!Number.isInteger(n) || n <= 0 || !scope.includes(n)) {
          res.status(403).json({ error: "branchId not in scope" });
          return;
        }
        branchId = n;
      }
    }

    const fromRaw = typeof req.query.from === "string" ? req.query.from.trim() : "";
    const toRaw = typeof req.query.to === "string" ? req.query.to.trim() : "";
    let fromDate: Date | null = null;
    let toDate: Date | null = null;
    if (fromRaw !== "") {
      fromDate = parseExplainISODate(fromRaw);
      if (!fromDate) {
        res.status(400).json({ error: "invalid 'from' date; expected ISO 8601" });
        return;
      }
    }
    if (toRaw !== "") {
      toDate = parseExplainISODate(toRaw);
      if (!toDate) {
        res.status(400).json({ error: "invalid 'to' date; expected ISO 8601" });
        return;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(toRaw)) {
        toDate = new Date(toDate.getTime() + 24 * 60 * 60 * 1000 - 1);
      }
    }
    if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
      res.status(400).json({ error: "'from' must be on or before 'to'" });
      return;
    }

    const categoryRaw = typeof req.query.category === "string"
      ? req.query.category.trim().toLowerCase()
      : "";
    let categoryFilter = sql``;
    let cancelledFilter = sql``;
    let cancelledOnly = false;
    if (categoryRaw !== "") {
      const customRows = (await db.execute(sql`
        SELECT DISTINCT category FROM cancellation_category_mappings
        WHERE org_id = ${orgId}
      `)) as unknown as { rows: { category: string }[] };
      const allowed = Array.from(new Set([
        ...BUILTIN_CANCELLATION_CATEGORIES,
        ...customRows.rows.map((r) => r.category),
      ]));
      if (!allowed.includes(categoryRaw)) {
        res.status(400).json({ error: "invalid category", allowed });
        return;
      }
      categoryFilter = sql`AND b.cancellation_category = ${categoryRaw}`;
      cancelledFilter = sql`AND b.is_cancelled = true`;
      cancelledOnly = true;
    } else if (String(req.query.cancelled ?? "") === "true") {
      cancelledFilter = sql`AND b.is_cancelled = true`;
      cancelledOnly = true;
    }

    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const branchClause = branchId != null
      ? sql`AND b.org_id = ${orgId} AND b.branch_id = ${branchId}`
      : sql`AND b.org_id = ${orgId}`;
    const effectiveDate = sql`COALESCE(b.cancelled_at, b.bill_date)`;
    const fromFilter = fromDate
      ? sql`AND ${effectiveDate} >= ${fromDate.toISOString()}`
      : sql``;
    const toFilter = toDate
      ? sql`AND ${effectiveDate} <= ${toDate.toISOString()}`
      : sql``;

    let planRows: { rows: Array<{ "QUERY PLAN": unknown }> };
    try {
      planRows = (await db.execute(sql`
        EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
        SELECT b.id, b.bill_number, b.patient_id, b.bill_type, b.branch_id,
               b.bill_date, b.net_amount, b.amount_paid, b.balance_due,
               b.payment_status, b.is_cancelled, b.cancellation_reason,
               b.cancellation_category, b.cancelled_by, b.cancelled_at,
               b.created_at
        FROM patient_bills b
        WHERE b.id > 0
          ${cancelledFilter}
          ${categoryFilter}
          ${fromFilter}
          ${toFilter}
          ${branchClause}
        ORDER BY b.id ASC
        LIMIT ${limit}
      `)) as unknown as { rows: Array<{ "QUERY PLAN": unknown }> };
    } catch (e) {
      res.status(500).json({ error: "explain_failed", detail: (e as Error).message });
      return;
    }

    const raw = planRows.rows[0]?.["QUERY PLAN"];
    // Postgres returns the JSON plan either as a parsed array or a
    // JSON-encoded string depending on the driver — handle both.
    let parsed: any = raw;
    if (typeof raw === "string") {
      try { parsed = JSON.parse(raw); } catch { parsed = null; }
    }
    const top = Array.isArray(parsed) && parsed[0] ? parsed[0] : null;
    const planNode: PlanNode | null = top?.Plan ?? null;
    const summary = planNode ? summarizePlan(planNode) : {
      topNodeType: null, indexesUsed: [], totalRows: null,
    };

    res.json({
      orgId,
      branchId,
      filters: {
        from: fromDate ? fromDate.toISOString() : null,
        to: toDate ? toDate.toISOString() : null,
        category: categoryRaw || null,
        cancelled: cancelledOnly,
        limit,
      },
      summary: {
        topNodeType: summary.topNodeType,
        indexesUsed: summary.indexesUsed,
        totalRows: summary.totalRows,
        planningTimeMs: typeof top?.["Planning Time"] === "number" ? top["Planning Time"] : null,
        executionTimeMs: typeof top?.["Execution Time"] === "number" ? top["Execution Time"] : null,
        usesBillsDateRangeIndex: summary.indexesUsed.includes("patient_bills_org_effective_date_idx"),
      },
      plan: parsed,
    });
  }
);

// ── Admin: patients query plan introspection ──────────────────────────────
//
// Task #1061. Task #914 added composite indexes that back the partner
// `/v1/patients?dateField=registered_at` (and `created_at`) date-window
// queries:
//
//   patients (org_id, registered_at)                       org-scoped registered_at
//   patients (org_id, registration_branch_id, registered_at) branch-scoped registered_at
//   patients (org_id, created_at)                           org-scoped created_at (Task #253)
//   patients (org_id, registration_branch_id, created_at)   branch-scoped created_at
//
// We verified via integration-test EXPLAIN that the planner *can* pick
// them, but on a real production org with different table size / stats
// the planner could legitimately fall back to a sequential scan. This
// admin-only route mirrors the bills introspection endpoint above: it
// runs `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` on the canonical bounded
// `/v1/patients` query for the caller's org (org-scoped and branch-scoped
// variants, plus the `dateField` toggle) and returns the chosen plan plus
// a small extracted summary so operators can confirm a real partner's
// pull is using the new index instead of waiting for a complaint. The
// query is read-only so ANALYZE cannot mutate state, and we cap LIMIT at
// 200 to match the partner endpoint's hard cap.
const PATIENTS_DATE_RANGE_INDEXES = {
  // [scoped][dateField] → expected index name
  org: {
    registered_at: "patients_org_registered_at_idx",
    created_at: "patients_org_created_at_idx",
  },
  branch: {
    registered_at: "patients_org_branch_registered_at_idx",
    created_at: "patients_org_branch_created_at_idx",
  },
} as const;

router.get(
  "/public-api/patients/explain",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }

    // Branch scope mirrors the partner key behaviour: branch-scoped
    // admins are pinned to their own branch; org/super admins may
    // optionally pass branchId=<n> to simulate a branch-scoped key.
    const scope = resolveRequestBranchScope(req);
    let branchId: number | null = null;
    if (scope === null) {
      const raw = typeof req.query.branchId === "string" ? req.query.branchId.trim() : "";
      if (raw !== "") {
        const n = Number(raw);
        if (!Number.isInteger(n) || n <= 0) {
          res.status(400).json({ error: "invalid branchId" });
          return;
        }
        branchId = n;
      }
    } else if (scope.length === 1) {
      branchId = scope[0]!;
    } else if (scope.length === 0) {
      // Branch admin with no resolvable branch — match the partner-key
      // contract by refusing rather than leaking org-wide.
      res.status(403).json({ error: "no branch in scope" });
      return;
    } else {
      const raw = typeof req.query.branchId === "string" ? req.query.branchId.trim() : "";
      if (raw === "") {
        branchId = scope[0]!;
      } else {
        const n = Number(raw);
        if (!Number.isInteger(n) || n <= 0 || !scope.includes(n)) {
          res.status(403).json({ error: "branchId not in scope" });
          return;
        }
        branchId = n;
      }
    }

    // `dateField` toggle mirrors the partner `/v1/patients` vocabulary:
    // `registered_at` (default) or `created_at`.
    const dateFieldRaw = typeof req.query.dateField === "string"
      ? req.query.dateField.trim()
      : "";
    let dateField: "registered_at" | "created_at" = "registered_at";
    if (dateFieldRaw !== "") {
      if (dateFieldRaw !== "registered_at" && dateFieldRaw !== "created_at") {
        res.status(400).json({
          error: "invalid dateField",
          allowed: ["registered_at", "created_at"],
        });
        return;
      }
      dateField = dateFieldRaw;
    }

    const fromRaw = typeof req.query.from === "string" ? req.query.from.trim() : "";
    const toRaw = typeof req.query.to === "string" ? req.query.to.trim() : "";
    let fromDate: Date | null = null;
    let toDate: Date | null = null;
    if (fromRaw !== "") {
      fromDate = parseExplainISODate(fromRaw);
      if (!fromDate) {
        res.status(400).json({ error: "invalid 'from' date; expected ISO 8601" });
        return;
      }
    }
    if (toRaw !== "") {
      toDate = parseExplainISODate(toRaw);
      if (!toDate) {
        res.status(400).json({ error: "invalid 'to' date; expected ISO 8601" });
        return;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(toRaw)) {
        toDate = new Date(toDate.getTime() + 24 * 60 * 60 * 1000 - 1);
      }
    }
    if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
      res.status(400).json({ error: "'from' must be on or before 'to'" });
      return;
    }

    // Clamp to [1, 200]: 200 matches the partner endpoint's hard cap and
    // the lower bound stops a negative/zero `limit` reaching SQL (Postgres
    // rejects a negative LIMIT, which would otherwise surface as a 500).
    const limit = Math.min(Math.max(Math.trunc(Number(req.query.limit) || 50), 1), 200);
    const dateColumn = dateField === "created_at"
      ? sql`p.created_at`
      : sql`p.registered_at`;
    const branchClause = branchId != null
      ? sql`AND p.org_id = ${orgId} AND p.registration_branch_id = ${branchId}`
      : sql`AND p.org_id = ${orgId}`;
    const fromFilter = fromDate
      ? sql`AND ${dateColumn} >= ${fromDate.toISOString()}`
      : sql``;
    const toFilter = toDate
      ? sql`AND ${dateColumn} <= ${toDate.toISOString()}`
      : sql``;

    let planRows: { rows: Array<{ "QUERY PLAN": unknown }> };
    try {
      planRows = (await db.execute(sql`
        EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
        SELECT p.id, p.mrn, p.first_name, p.last_name, p.date_of_birth, p.gender,
               p.phone, p.email, p.blood_group, p.abha_id, p.status,
               p.registered_at, p.created_at
        FROM patients p
        WHERE p.id > 0
          ${branchClause}
          ${fromFilter}
          ${toFilter}
        ORDER BY p.id ASC
        LIMIT ${limit}
      `)) as unknown as { rows: Array<{ "QUERY PLAN": unknown }> };
    } catch (e) {
      res.status(500).json({ error: "explain_failed", detail: (e as Error).message });
      return;
    }

    const raw = planRows.rows[0]?.["QUERY PLAN"];
    // Postgres returns the JSON plan either as a parsed array or a
    // JSON-encoded string depending on the driver — handle both.
    let parsed: any = raw;
    if (typeof raw === "string") {
      try { parsed = JSON.parse(raw); } catch { parsed = null; }
    }
    const top = Array.isArray(parsed) && parsed[0] ? parsed[0] : null;
    const planNode: PlanNode | null = top?.Plan ?? null;
    const summary = planNode ? summarizePlan(planNode) : {
      topNodeType: null, indexesUsed: [], totalRows: null,
    };

    // The index we'd hope the planner picks for this scope + dateField
    // combination. `usesPatientsDateRangeIndex` is true when the chosen
    // plan actually references it — the single signal an operator checks
    // to confirm a real partner's pull is index-backed.
    const expectedIndex =
      PATIENTS_DATE_RANGE_INDEXES[branchId != null ? "branch" : "org"][dateField];

    res.json({
      orgId,
      branchId,
      filters: {
        from: fromDate ? fromDate.toISOString() : null,
        to: toDate ? toDate.toISOString() : null,
        dateField,
        limit,
      },
      summary: {
        topNodeType: summary.topNodeType,
        indexesUsed: summary.indexesUsed,
        totalRows: summary.totalRows,
        planningTimeMs: typeof top?.["Planning Time"] === "number" ? top["Planning Time"] : null,
        executionTimeMs: typeof top?.["Execution Time"] === "number" ? top["Execution Time"] : null,
        expectedIndex,
        usesPatientsDateRangeIndex: summary.indexesUsed.includes(expectedIndex),
      },
      plan: parsed,
    });
  }
);

// ── Partner v1 (API key auth) ─────────────────────────────────────────────

router.get("/v1/me", requireApiKey, (req, res) => {
  res.json({
    keyId: req.apiKey!.id,
    orgId: req.apiKey!.orgId,
    branchId: req.apiKey!.branchId,
    scopes: req.apiKey!.scopes,
  });
});

/**
 * GET /api/v1/patients?limit=&cursor=
 * Cursor is the last seen id (ascending). Returns up to `limit` rows
 * + nextCursor when there's more. Aadhaar is NEVER returned.
 *
 * Tenant scoping: filtered by `patients.org_id = key.orgId`, and
 * additionally by `registration_branch_id = key.branchId` when the
 * key is branch-scoped. The org_id column is indexed (idx_patients_org_id).
 */
const orgScopeClause = (req: Express.Request) => {
  const k = req.apiKey!;
  return k.branchId != null
    ? sql`AND p.org_id = ${k.orgId} AND p.registration_branch_id = ${k.branchId}`
    : sql`AND p.org_id = ${k.orgId}`;
};

router.get(
  "/v1/patients",
  requireApiKey,
  requireScope("patients:read"),
  async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const cursor = Number(req.query.cursor) || 0;
    const scope = orgScopeClause(req);
    // Optional `from=` / `to=` ISO date bounds on the patient's
    // registration date (`registered_at`, see the `dateField=` toggle
    // below). Same validation rules as the bills route — see
    // ../lib/iso-date-range.
    const range = parseDateRangeQuery(req.query.from, req.query.to);
    if (!range.ok) {
      res.status(range.status).json({ error: range.error });
      return;
    }
    // Optional `dateField=` toggle, mirroring the `/v1/bills` vocabulary
    // pattern. `registered_at` (default) is the patient's registration
    // moment — distinct from `created_at` (the row's system insert time)
    // for patients backfilled from a legacy EMR with their original
    // registration date preserved. `created_at` is the explicit "system
    // landed-on" semantic partners use for reconciliation jobs.
    //
    // Task #868: these used to share the `patients.created_at` column,
    // making the toggle a no-op for orgs that had imported historical
    // patients. They now bind to the real `patients.registered_at`
    // column (added + backfilled by
    // `services/patients-registered-at-bootstrap.ts`).
    const dateFieldRes = parseDateFieldQuery(
      req.query.dateField,
      ["registered_at", "created_at"] as const,
      "registered_at",
    );
    if (!dateFieldRes.ok) {
      res.status(dateFieldRes.status).json({
        error: dateFieldRes.error,
        allowed: dateFieldRes.allowed,
      });
      return;
    }
    const dateColumn = dateFieldRes.value === "created_at"
      ? sql`p.created_at`
      : sql`p.registered_at`;
    const fromFilter = range.from
      ? sql`AND ${dateColumn} >= ${range.from.toISOString()}`
      : sql``;
    const toFilter = range.to
      ? sql`AND ${dateColumn} <= ${range.to.toISOString()}`
      : sql``;
    // Build the SELECT once so we can re-issue it through EXPLAIN if the
    // call ends up being slow. Using the same Drizzle SQL fragment keeps
    // the planner-visible query text byte-identical between the SELECT
    // below and the EXPLAIN we run only on the slow path — which is what
    // makes "the plan we capture matches the plan that ran" hold without
    // paying for ANALYZE on every request.
    const patientsSelect = sql`
      SELECT p.id, p.mrn, p.first_name, p.last_name, p.date_of_birth, p.gender,
             p.phone, p.email, p.blood_group, p.abha_id, p.status,
             p.registered_at, p.created_at
      FROM patients p
      WHERE p.id > ${cursor} ${scope}
        ${fromFilter}
        ${toFilter}
      ORDER BY p.id ASC
      LIMIT ${limit}
    `;
    const k = req.apiKey!;
    const t0 = Date.now();
    const rows = await db.execute(patientsSelect);
    const dbTimeMs = Date.now() - t0;
    const data = (rows as unknown as { rows: Array<{ id: number }> }).rows;
    const nextCursor = data.length === limit ? data[data.length - 1].id : null;
    res.json({ data, nextCursor });

    // Slow-call audit — happens AFTER res.json so the partner's TTFB is
    // unaffected by the EXPLAIN + INSERT we may run here. Errors are
    // swallowed: we never want a slow-log write to surface as a
    // partner-facing failure. Mirrors the `/v1/bills` + `/v1/visits`
    // slow-query audit.
    try {
      const cfg = await getSlowPatientsQueryConfig(k.orgId);
      if (dbTimeMs >= cfg.thresholdMs && Math.random() < cfg.sampleRate) {
        const planRows = (await db.execute(sql`
          EXPLAIN (FORMAT JSON) ${patientsSelect}
        `)) as unknown as { rows: Array<{ "QUERY PLAN": unknown }> };
        const rawPlan = planRows.rows[0]?.["QUERY PLAN"];
        const plan = summarizePatientsPlan(rawPlan);
        if (plan) {
          // Render the exact SELECT to parametrised SQL so the admin
          // drill-in drawer can show the query an engineer needs to
          // reproduce the plan. Rendering is best-effort — never let it
          // sink the audit write.
          let sqlText: string | null = null;
          let sqlParams: unknown[] | null = null;
          try {
            const rendered = billsSlowQueryDialect.sqlToQuery(patientsSelect);
            sqlText = rendered.sql;
            sqlParams = rendered.params as unknown[];
          } catch {
            sqlText = null;
            sqlParams = null;
          }
          await recordSlowPatientsQuery({
            orgId: k.orgId,
            branchId: k.branchId ?? null,
            apiKeyId: k.id,
            filters: {
              limit,
              cursor,
              from: range.from ? range.from.toISOString() : null,
              to: range.to ? range.to.toISOString() : null,
              dateField: dateFieldRes.value,
            },
            dbTimeMs,
            rowCount: data.length,
            plan,
            planJson: rawPlan ?? null,
            sqlText,
            sqlParams,
          });
        }
      }
    } catch (e) {
      console.error("[PublicAPI] slow-patients audit write failed:", (e as Error).message);
    }
  }
);

router.get(
  "/v1/patients/:id",
  requireApiKey,
  requireScope("patients:read"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid id" }); return;
    }
    const scope = orgScopeClause(req);
    const rows = await db.execute(sql`
      SELECT p.id, p.mrn, p.first_name, p.last_name, p.date_of_birth, p.gender,
             p.phone, p.email, p.address, p.blood_group, p.abha_id, p.status,
             p.allergies, p.medical_history,
             p.registered_at, p.created_at, p.updated_at
      FROM patients p WHERE p.id = ${id} ${scope} LIMIT 1
    `);
    const row = (rows as unknown as { rows: unknown[] }).rows[0];
    if (!row) { res.status(404).json({ error: "not_found" }); return; }
    res.json(row);
  }
);

router.get(
  "/v1/visits",
  requireApiKey,
  requireScope("visits:read"),
  async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const cursor = Number(req.query.cursor) || 0;
    const patientId = req.query.patientId ? Number(req.query.patientId) : null;
    const doctorId  = req.query.doctorId  ? Number(req.query.doctorId)  : null;
    const k = req.apiKey!;
    // Visits inherit scope from their patient. We join + filter so a
    // valid key can never see another tenant's data even if they
    // brute-force IDs.
    const branchFilter = k.branchId != null
      ? sql`AND p.org_id = ${k.orgId} AND p.registration_branch_id = ${k.branchId}`
      : sql`AND p.org_id = ${k.orgId}`;
    // Task #266: redundant `v.branch_id = $1` predicate for branch-scoped
    // partner keys. `opd_visits.branch_id` is denormalised on insert so
    // it agrees with the patient's `registration_branch_id`; adding the
    // direct predicate lets the planner use the composite
    // `opd_visits (branch_id, visit_date)` index (created by
    // `bootstrapVisitsPatientsIndexes`) and do a tight index range scan
    // keyed on (this branch, this date window) before the join to
    // `patients`. Without this, large multi-tenant installs touch every
    // visit in the date window across every tenant before the join
    // filters them down. Org-scoped keys (no branchId) keep using the
    // plain `opd_visits (visit_date)` index — there is no per-branch
    // narrowing to do.
    const visitBranchFilter = k.branchId != null
      ? sql`AND v.branch_id = ${k.branchId}`
      : sql``;
    // Optional `from=` / `to=` ISO date bounds on the visit date
    // (`opd_visits.visit_date`). Same validation rules as the bills
    // route — see ../lib/iso-date-range.
    const range = parseDateRangeQuery(req.query.from, req.query.to);
    if (!range.ok) {
      res.status(range.status).json({ error: range.error });
      return;
    }
    // Optional `dateField=` toggle, mirroring the `/v1/bills` vocabulary
    // pattern. Default `visit_date` (the business date — when the visit
    // happened) preserves prior behaviour. `created_at` switches to
    // `opd_visits.created_at` (the system landed-on date), which lets
    // partners running reconciliation jobs ask "which visits landed in
    // our system in this window" regardless of any late data entry on
    // the visit_date itself. Any other value returns 400 with the
    // allowed vocabulary.
    const dateFieldRes = parseDateFieldQuery(
      req.query.dateField,
      ["visit_date", "created_at"] as const,
      "visit_date",
    );
    if (!dateFieldRes.ok) {
      res.status(dateFieldRes.status).json({
        error: dateFieldRes.error,
        allowed: dateFieldRes.allowed,
      });
      return;
    }
    const dateColumn = dateFieldRes.value === "created_at"
      ? sql`v.created_at`
      : sql`v.visit_date`;
    const fromFilter = range.from
      ? sql`AND ${dateColumn} >= ${range.from.toISOString()}`
      : sql``;
    const toFilter = range.to
      ? sql`AND ${dateColumn} <= ${range.to.toISOString()}`
      : sql``;
    // Build the SELECT once so we can re-issue it through EXPLAIN if the
    // call ends up being slow. Using the same Drizzle SQL fragment keeps
    // the planner-visible query text byte-identical between the SELECT
    // below and the EXPLAIN we run only on the slow path — which is what
    // makes "the plan we capture matches the plan that ran" hold without
    // paying for ANALYZE on every request.
    const visitsSelect = sql`
      SELECT v.id, v.patient_id, v.doctor_id, v.case_id, v.visit_date,
             v.chief_complaint, v.diagnosis, v.status, v.created_at
      FROM opd_visits v
      JOIN patients p ON p.id = v.patient_id
      WHERE v.id > ${cursor}
        ${patientId ? sql`AND v.patient_id = ${patientId}` : sql``}
        ${doctorId  ? sql`AND v.doctor_id  = ${doctorId}`  : sql``}
        ${fromFilter}
        ${toFilter}
        ${visitBranchFilter}
        ${branchFilter}
      ORDER BY v.id ASC
      LIMIT ${limit}
    `;
    const t0 = Date.now();
    const rows = await db.execute(visitsSelect);
    const dbTimeMs = Date.now() - t0;
    const data = (rows as unknown as { rows: Array<{ id: number }> }).rows;
    const nextCursor = data.length === limit ? data[data.length - 1].id : null;
    res.json({ data, nextCursor });

    // Slow-call audit — happens AFTER res.json so the partner's TTFB is
    // unaffected by the EXPLAIN + INSERT we may run here. Errors are
    // swallowed: we never want a slow-log write to surface as a
    // partner-facing failure. Mirrors the `/v1/bills` slow-query audit.
    try {
      const cfg = await getSlowVisitsQueryConfig(k.orgId);
      if (dbTimeMs >= cfg.thresholdMs && Math.random() < cfg.sampleRate) {
        const planRows = (await db.execute(sql`
          EXPLAIN (FORMAT JSON) ${visitsSelect}
        `)) as unknown as { rows: Array<{ "QUERY PLAN": unknown }> };
        const rawPlan = planRows.rows[0]?.["QUERY PLAN"];
        const plan = summarizeVisitsPlan(rawPlan);
        if (plan) {
          // Render the exact SELECT to parametrised SQL so the admin
          // drill-in drawer can show the query an engineer needs to
          // reproduce the plan. Rendering is best-effort — never let it
          // sink the audit write.
          let sqlText: string | null = null;
          let sqlParams: unknown[] | null = null;
          try {
            const rendered = billsSlowQueryDialect.sqlToQuery(visitsSelect);
            sqlText = rendered.sql;
            sqlParams = rendered.params as unknown[];
          } catch {
            sqlText = null;
            sqlParams = null;
          }
          await recordSlowVisitsQuery({
            orgId: k.orgId,
            branchId: k.branchId ?? null,
            apiKeyId: k.id,
            filters: {
              limit,
              cursor,
              patientId,
              doctorId,
              from: range.from ? range.from.toISOString() : null,
              to: range.to ? range.to.toISOString() : null,
              dateField: dateFieldRes.value,
            },
            dbTimeMs,
            rowCount: data.length,
            plan,
            planJson: rawPlan ?? null,
            sqlText,
            sqlParams,
          });
        }
      }
    } catch (e) {
      console.error("[PublicAPI] slow-visits audit write failed:", (e as Error).message);
    }
  }
);

/**
 * GET /api/v1/bills/cancellation-categories
 *
 * Returns the full vocabulary of cancellation categories the caller's org
 * accepts on the `category=` filter of `GET /api/v1/bills` — i.e. the
 * built-in categories plus any admin-defined custom categories from
 * `cancellation_category_mappings`. This is the same list the bills route
 * surfaces in its 400 `allowed` array, but exposed as a first-class read
 * so partner integrations can render dropdowns / validate input upfront
 * instead of having to deliberately fail a request to discover it.
 *
 * Task #820 — the list changes whenever an org admin adds/edits/deletes a
 * row in the cancellation-mappings admin UI, so the response advertises a
 * cheap freshness signal. We emit a strong `ETag` (plus an equivalent
 * `version` field in the body) derived from the org's mappings
 * (`MAX(updated_at)` + row count) and a built-in vocabulary version (so a
 * deploy that changes `BUILTIN_CANCELLATION_CATEGORIES` also rotates it).
 * Partners that cache the vocabulary can revalidate cheaply by sending
 * `If-None-Match`; an unchanged list returns `304 Not Modified` with no
 * body. `Cache-Control: no-cache` tells well-behaved caches to always
 * revalidate against the origin rather than serve a stale copy blind.
 *
 * API-key-scoped (`bills:read`) and tenant-scoped to the caller's org.
 */
// Bump when the *shape* of the version string changes so old cached
// ETags can never collide with new ones. The built-in slice of the
// version is a hash of BUILTIN_CANCELLATION_CATEGORIES, so editing that
// list automatically rotates every org's ETag on the next request.
const CANCELLATION_CATEGORIES_VERSION_PREFIX = "v1";
const BUILTIN_CANCELLATION_CATEGORIES_VERSION = createHash("sha256")
  .update(BUILTIN_CANCELLATION_CATEGORIES.join("\u0000"))
  .digest("hex")
  .slice(0, 8);
router.get(
  "/v1/bills/cancellation-categories",
  requireApiKey,
  requireScope("bills:read"),
  async (req, res) => {
    const k = req.apiKey!;

    // Compute the freshness signal first so we can answer a conditional
    // request (If-None-Match) with a 304 before doing the heavier
    // DISTINCT-category read below.
    const { maxUpdatedAt, count } =
      await getCancellationCategoriesVersionInfo(k.orgId);
    const version =
      `${CANCELLATION_CATEGORIES_VERSION_PREFIX}` +
      `-${BUILTIN_CANCELLATION_CATEGORIES_VERSION}` +
      `-${maxUpdatedAt ?? 0}-${count}`;
    const etag = `"${version}"`;
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "no-cache");

    // Honour If-None-Match. A client may send a comma-separated list or
    // the wildcard "*"; match if any token equals our current ETag (we
    // only ever issue strong tags, so a verbatim comparison is correct).
    const inm = req.headers["if-none-match"];
    if (inm) {
      const tokens = (Array.isArray(inm) ? inm.join(",") : inm)
        .split(",")
        .map((t) => t.trim());
      if (tokens.includes("*") || tokens.includes(etag)) {
        res.status(304).end();
        return;
      }
    }

    const customRows = (await db.execute(sql`
      SELECT DISTINCT category
      FROM cancellation_category_mappings
      WHERE org_id = ${k.orgId}
      ORDER BY category ASC
    `)) as unknown as { rows: { category: string }[] };
    const builtin = [...BUILTIN_CANCELLATION_CATEGORIES];
    const custom = customRows.rows.map((r) => r.category);
    // Dedupe in case an admin re-defined a built-in name; preserve a
    // stable order: built-ins first (in their canonical order), then
    // custom categories alphabetically.
    const seen = new Set<string>(builtin);
    const customOnly: string[] = [];
    for (const c of custom) {
      if (!seen.has(c)) { seen.add(c); customOnly.push(c); }
    }
    res.json({
      categories: [...builtin, ...customOnly],
      builtin,
      custom: customOnly,
      version,
    });
  }
);

/**
 * GET /api/v1/bills?limit=&cursor=&cancelled=&category=&from=&to=
 *
 * Lists `patient_bills` for the API key's tenant. When `cancelled=true`
 * is supplied, only cancelled rows are returned and the response always
 * carries `cancellationReason` + `cancellationCategory` so partner
 * reports that bucket cancellations by reason can render historical
 * rows with the same controlled vocabulary
 * (`duplicate` / `appointment_cancelled` / `patient_request` / `other`)
 * as live `billing.cancelled` webhook events. Historical rows that
 * pre-date the column are backfilled at boot via
 * `backfillBillCancellationCategories`.
 *
 * Each row carries `cancelled_by` (auth_users.id of the operator who
 * cancelled the bill) AND `cancelled_at` (the timestamp of the
 * cancellation). Both are NULL on rows that have never been cancelled.
 * Together they let partner exports show a meaningful "cancelled by /
 * cancelled on" pair instead of misleadingly reusing `bill_date`, which
 * is when the bill was originally raised. Task #231 made every cancel
 * path stamp `cancelled_at`, so this column is reliably populated for
 * every cancelled row going forward.
 *
 * Because the raw `cancelled_by` id is opaque to partners (who can't see
 * our `auth_users` table), each row also carries `cancelled_by_name` and
 * `cancelled_by_role`, resolved via a tenant-scoped LEFT JOIN on
 * `auth_users` (matched on both id AND org_id so the join can never
 * surface a name from another org's users). Both are NULL on rows that
 * have never been cancelled. This mirrors the `cancelledByName` /
 * `cancelledByRole` fields already exposed by the internal billing-engine
 * detail endpoint and the `billing.cancelled` webhook payload.
 *
 * The optional `category=` filter narrows the result set to a single
 * cancellation category so partner reports can fetch e.g. "all duplicate
 * cancellations last month" in one call. Invalid values return 400 with
 * the allowed vocabulary (built-in categories plus any per-org admin-
 * defined categories from `cancellation_category_mappings`). Supplying
 * `category` implicitly restricts the query to cancelled rows since
 * non-cancelled bills have NULL `cancellation_category`.
 *
 * The optional `from=` / `to=` ISO 8601 date (or datetime) params bound
 * the result set on the row's effective date — `cancelled_at` when the
 * bill was cancelled, otherwise `bill_date`. Both bounds are inclusive.
 * Invalid dates, or `from > to`, return 400 with a clear error. This
 * lets partner reports like "all duplicate cancellations last month"
 * be a single bounded call instead of paginating from the dawn of time.
 *
 * Important: when combined with `cancelled=true` (or any `category=`,
 * which implies cancelled-only), the cancelled bucket is filtered by
 * `cancelled_at`, NOT `bill_date`. A bill raised on 2026-01-15 and
 * cancelled on 2026-03-15 lands in a March window, not a January one.
 * Open (non-cancelled) bills continue to bucket by `bill_date` because
 * `cancelled_at` is NULL for them. This matches the
 * `patient_bills_org_effective_date_idx` expression index.
 *
 * The optional `dateField=` param chooses which timestamp the `from`/`to`
 * bounds apply to. Allowed values are `effective` (default — preserves
 * existing behaviour: `COALESCE(cancelled_at, bill_date)`) and
 * `created_at` (the row's `created_at` system timestamp, useful for
 * "which bills landed in our system in this window" reports that don't
 * care about the business/cancellation date). Any other value returns
 * 400 with the allowed vocabulary.
 */
router.get(
  "/v1/bills",
  requireApiKey,
  requireScope("bills:read"),
  async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const cursor = Number(req.query.cursor) || 0;
    const cancelledOnly = String(req.query.cancelled ?? "") === "true";
    const k = req.apiKey!;

    const categoryRaw = typeof req.query.category === "string"
      ? req.query.category.trim().toLowerCase()
      : "";
    let categoryFilter = sql``;
    if (categoryRaw !== "") {
      // Build the allowed vocabulary: built-ins + any custom categories
      // the org admins have defined via the cancellation-mappings table.
      const customRows = (await db.execute(sql`
        SELECT DISTINCT category
        FROM cancellation_category_mappings
        WHERE org_id = ${k.orgId}
      `)) as unknown as { rows: { category: string }[] };
      const allowed = Array.from(new Set([
        ...BUILTIN_CANCELLATION_CATEGORIES,
        ...customRows.rows.map((r) => r.category),
      ]));
      if (!allowed.includes(categoryRaw)) {
        res.status(400).json({
          error: "invalid category",
          allowed,
        });
        return;
      }
      categoryFilter = sql`AND b.cancellation_category = ${categoryRaw}`;
    }

    const branchFilter = k.branchId != null
      ? sql`AND b.org_id = ${k.orgId} AND b.branch_id = ${k.branchId}`
      : sql`AND b.org_id = ${k.orgId}`;
    const cancelledFilter = cancelledOnly || categoryRaw !== ""
      ? sql`AND b.is_cancelled = true`
      : sql``;

    // Optional `from=` / `to=` ISO date bounds. We filter on the row's
    // effective date — `cancelled_at` when set, otherwise `bill_date` —
    // so that "all duplicate cancellations last month" buckets by when
    // the cancellation actually happened rather than when the original
    // bill was raised. Both bounds are inclusive. See
    // ../lib/iso-date-range for the exact validation rules.
    const range = parseDateRangeQuery(req.query.from, req.query.to);
    if (!range.ok) {
      res.status(range.status).json({ error: range.error });
      return;
    }
    // Pick which timestamp the from/to bounds apply to. Default
    // `effective` preserves prior behaviour (COALESCE(cancelled_at,
    // bill_date)); `created_at` lets partners ask "which bills landed
    // in our system in this window" regardless of bill/cancellation date.
    const dateFieldRaw = typeof req.query.dateField === "string"
      ? req.query.dateField.trim().toLowerCase()
      : "";
    const allowedDateFields = ["effective", "created_at"] as const;
    const dateField = dateFieldRaw === "" ? "effective" : dateFieldRaw;
    if (!allowedDateFields.includes(dateField as typeof allowedDateFields[number])) {
      res.status(400).json({
        error: "invalid 'dateField'; expected one of: effective, created_at",
        allowed: allowedDateFields,
      });
      return;
    }
    const dateColumn = dateField === "created_at"
      ? sql`b.created_at`
      : sql`COALESCE(b.cancelled_at, b.bill_date)`;
    const fromFilter = range.from
      ? sql`AND ${dateColumn} >= ${range.from.toISOString()}`
      : sql``;
    const toFilter = range.to
      ? sql`AND ${dateColumn} <= ${range.to.toISOString()}`
      : sql``;

    // Build the SELECT once so we can re-issue it through EXPLAIN if
    // the call ends up being slow. Using the same Drizzle SQL fragment
    // keeps the planner-visible query text byte-identical between the
    // SELECT below and the EXPLAIN we run only on the slow path — which
    // is what makes "the plan we capture matches the plan that ran"
    // hold without paying for ANALYZE on every request.
    const billsSelect = sql`
      SELECT b.id, b.bill_number, b.patient_id, b.bill_type, b.branch_id,
             b.bill_date, b.net_amount, b.amount_paid, b.balance_due,
             b.payment_status, b.is_cancelled, b.cancellation_reason,
             b.cancellation_category, b.cancelled_by, b.cancelled_at,
             cu.full_name AS cancelled_by_name,
             cu.role      AS cancelled_by_role,
             b.created_at
      FROM patient_bills b
      LEFT JOIN auth_users cu
        ON cu.id = b.cancelled_by
       AND cu.org_id = b.org_id
      WHERE b.id > ${cursor}
        ${cancelledFilter}
        ${categoryFilter}
        ${fromFilter}
        ${toFilter}
        ${branchFilter}
      ORDER BY b.id ASC
      LIMIT ${limit}
    `;
    const t0 = Date.now();
    const rows = await db.execute(billsSelect);
    const dbTimeMs = Date.now() - t0;
    const data = (rows as unknown as { rows: Array<{ id: number }> }).rows;
    const nextCursor = data.length === limit ? data[data.length - 1].id : null;
    res.json({ data, nextCursor });

    // Slow-call audit (Task #250) — happens AFTER res.json so the
    // partner's TTFB is unaffected by the EXPLAIN + INSERT we may run
    // here. Errors are swallowed: we never want a slow-log write to
    // surface as a partner-facing failure.
    try {
      const cfg = await getSlowQueryConfig(k.orgId);
      if (dbTimeMs >= cfg.thresholdMs && Math.random() < cfg.sampleRate) {
        const planRows = (await db.execute(sql`
          EXPLAIN (FORMAT JSON) ${billsSelect}
        `)) as unknown as { rows: Array<{ "QUERY PLAN": unknown }> };
        const rawPlan = planRows.rows[0]?.["QUERY PLAN"];
        const plan = summarizeBillsPlan(rawPlan);
        if (plan) {
          // Render the exact SELECT to parametrised SQL so the admin
          // drill-in drawer can show the query an engineer needs to
          // reproduce the plan. Rendering is best-effort — never let it
          // sink the audit write.
          let sqlText: string | null = null;
          let sqlParams: unknown[] | null = null;
          try {
            const rendered = billsSlowQueryDialect.sqlToQuery(billsSelect);
            sqlText = rendered.sql;
            sqlParams = rendered.params as unknown[];
          } catch {
            sqlText = null;
            sqlParams = null;
          }
          await recordSlowBillsQuery({
            orgId: k.orgId,
            branchId: k.branchId ?? null,
            apiKeyId: k.id,
            filters: {
              limit,
              cursor,
              cancelled: cancelledOnly,
              category: categoryRaw || null,
              from: range.from ? range.from.toISOString() : null,
              to: range.to ? range.to.toISOString() : null,
              dateField,
            },
            dbTimeMs,
            rowCount: data.length,
            plan,
            planJson: rawPlan ?? null,
            sqlText,
            sqlParams,
          });
        }
      }
    } catch (e) {
      console.error("[PublicAPI] slow-bills audit write failed:", (e as Error).message);
    }
  }
);

// ── Admin: slow `/v1/bills` audit log (Task #250) ────────────────────────
//
// Reads the per-org slow-query log captured by the `/v1/bills` route
// above. Mirrors the existing webhook-deliveries listing semantics so
// the admin Webhooks page can render both surfaces side by side:
//
//   - org-admin / super-admin see every row in their org
//   - branch-scoped admins see rows for their branch_id PLUS rows from
//     org-wide (NULL branch) API keys, since a regression on a root key
//     would otherwise be invisible to the only admin watching the page
//
// Pagination matches `/public-api/webhooks/deliveries`: limit (1-500)
// + offset, response carries { rows, total, limit, offset }.
router.get(
  "/public-api/bills/slow-queries",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const limit = Number(req.query.limit) || 50;
    const offset = Number(req.query.offset) || 0;
    const out = await listSlowBillsQueries(orgId, scope, { limit, offset });
    res.json(out);
  }
);

// ── Admin: drill into one slow `/v1/bills` row (Task #843) ────────────────
//
// Returns the full record for a single slow-query id, including the raw
// `EXPLAIN (FORMAT JSON)` tree and the rendered SQL + bound params that
// the list endpoint deliberately omits (too heavy to ship per row). Same
// RBAC + branch-scope rules as the listing: branch admins only see their
// branches' rows plus org-wide-key rows, and anything outside their
// scope (or a missing id) returns 404 so ids can't be probed.
//
// IMPORTANT: this `:id` route is registered AFTER the literal
// `/slow-queries/config` routes (further below) so Express matches
// `config` to its own handler rather than treating it as an id.

// Read the per-org slow-query threshold + sampling rate. Defaults are
// returned when no row exists yet so the admin UI always renders a
// well-formed config form.
router.get(
  "/public-api/bills/slow-queries/config",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const cfg = await getSlowQueryConfig(orgId);
    res.json(cfg);
  }
);

// Update the per-org slow-query threshold + sampling rate. Branch
// admins are intentionally NOT allowed to mutate this — it's a tenant-
// wide knob that affects every API key in the org, so we restrict
// writes to org/super admins.
router.put(
  "/public-api/bills/slow-queries/config",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const body = (req.body ?? {}) as {
      thresholdMs?: unknown;
      sampleRate?: unknown;
      retentionDays?: unknown;
    };
    const thresholdMs = Number(body.thresholdMs);
    const sampleRate = Number(body.sampleRate);
    // retentionDays is optional — omit to preserve the current value.
    const retentionDays =
      body.retentionDays === undefined || body.retentionDays === null
        ? undefined
        : Number(body.retentionDays);
    try {
      const cfg = await setSlowQueryConfig(orgId, {
        thresholdMs,
        sampleRate,
        retentionDays,
        updatedBy: userIdOf(req),
      });
      res.json(cfg);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  }
);

// Task #842 — retention stats for the slow-query log. Surfaces the
// configured window, the last background purge tick, and the org's
// current row count + approximate bytes held, so the admin Webhooks
// page can render a retention card the same way the deliveries log
// does. Branch admins see org-wide + their-branch rows only (matching
// the listing).
router.get(
  "/public-api/bills/slow-queries/retention-stats",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const stats = await getSlowQueryRetentionStats(orgId, scope);
    res.json(stats);
  }
);

// Drill into one slow-query row (Task #843). Registered LAST among the
// `/slow-queries*` routes so the literal `/config` and `/retention-stats`
// paths above win — a `:id` param route declared earlier would otherwise
// swallow those literal segments.
router.get(
  "/public-api/bills/slow-queries/:id",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid id" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const detail = await getSlowBillsQueryDetail(orgId, scope, id);
    if (!detail) {
      res.status(404).json({ error: "not found" });
      return;
    }
    res.json(detail);
  }
);

// ── Admin: slow `/v1/visits` audit log ───────────────────────────────────
//
// Reads the per-org slow-query log captured by the `/v1/visits` route.
// Mirrors the `/public-api/bills/slow-queries` listing exactly so the
// admin Webhooks page can render both surfaces with the same component:
//
//   - org-admin / super-admin see every row in their org
//   - branch-scoped admins see rows for their branch_id PLUS rows from
//     org-wide (NULL branch) API keys, since a regression on a root key
//     would otherwise be invisible to the only admin watching the page
//
// Pagination matches the bills listing: limit (1-500) + offset, response
// carries { rows, total, limit, offset }.
router.get(
  "/public-api/visits/slow-queries",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const limit = Number(req.query.limit) || 50;
    const offset = Number(req.query.offset) || 0;
    const out = await listSlowVisitsQueries(orgId, scope, { limit, offset });
    res.json(out);
  }
);

// Read the per-org slow-query threshold + sampling rate + retention.
// Defaults are returned when no row exists yet so the admin UI always
// renders a well-formed config form. Registered BEFORE the `:id` route
// below so Express matches `config` to its own handler.
router.get(
  "/public-api/visits/slow-queries/config",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const cfg = await getSlowVisitsQueryConfig(orgId);
    res.json(cfg);
  }
);

// Update the per-org slow-query config. Branch admins are intentionally
// NOT allowed to mutate this — it's a tenant-wide knob that affects
// every API key in the org, so writes are restricted to org/super
// admins (matching the bills config route).
router.put(
  "/public-api/visits/slow-queries/config",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const body = (req.body ?? {}) as {
      thresholdMs?: unknown;
      sampleRate?: unknown;
      retentionDays?: unknown;
    };
    const thresholdMs = Number(body.thresholdMs);
    const sampleRate = Number(body.sampleRate);
    // retentionDays is optional — omit to preserve the current value.
    const retentionDays =
      body.retentionDays === undefined || body.retentionDays === null
        ? undefined
        : Number(body.retentionDays);
    try {
      const cfg = await setSlowVisitsQueryConfig(orgId, {
        thresholdMs,
        sampleRate,
        retentionDays,
        updatedBy: userIdOf(req),
      });
      res.json(cfg);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  }
);

// Retention stats for the slow-query log. Surfaces the configured
// window, the last background purge tick, and the org's current row
// count + approximate bytes held. Branch admins see org-wide +
// their-branch rows only (matching the listing).
router.get(
  "/public-api/visits/slow-queries/retention-stats",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const stats = await getSlowVisitsQueryRetentionStats(orgId, scope);
    res.json(stats);
  }
);

// Drill into one slow-query row. Registered LAST among the
// `/visits/slow-queries*` routes so the literal `/config` and
// `/retention-stats` paths above win — a `:id` param route declared
// earlier would otherwise swallow those literal segments. Returns the
// full record including the raw EXPLAIN tree + rendered SQL the list
// omits. Same RBAC + branch-scope rules: anything outside scope (or a
// missing id) returns 404 so ids can't be probed.
router.get(
  "/public-api/visits/slow-queries/:id",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid id" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const detail = await getSlowVisitsQueryDetail(orgId, scope, id);
    if (!detail) {
      res.status(404).json({ error: "not found" });
      return;
    }
    res.json(detail);
  }
);

// ── Admin: slow `/v1/patients` audit log ─────────────────────────────────
//
// Reads the per-org slow-query log captured by the `/v1/patients` route
// above. Same semantics as the bills + visits listings so the admin
// Webhooks page can render all three surfaces side by side:
//
//   - org-admin / super-admin see every row in their org
//   - branch-scoped admins see rows for their branch_id PLUS rows from
//     org-wide (NULL branch) API keys, since a regression on a root key
//     would otherwise be invisible to the only admin watching the page
//
// Pagination matches the bills listing: limit (1-500) + offset, response
// carries { rows, total, limit, offset }.
router.get(
  "/public-api/patients/slow-queries",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const limit = Number(req.query.limit) || 50;
    const offset = Number(req.query.offset) || 0;
    const out = await listSlowPatientsQueries(orgId, scope, { limit, offset });
    res.json(out);
  }
);

// Read the per-org slow-query threshold + sampling rate + retention.
// Defaults are returned when no row exists yet so the admin UI always
// renders a well-formed config form. Registered BEFORE the `:id` route
// below so Express matches `config` to its own handler.
router.get(
  "/public-api/patients/slow-queries/config",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const cfg = await getSlowPatientsQueryConfig(orgId);
    res.json(cfg);
  }
);

// Update the per-org slow-query config. Branch admins are intentionally
// NOT allowed to mutate this — it's a tenant-wide knob that affects
// every API key in the org, so writes are restricted to org/super
// admins (matching the bills + visits config routes).
router.put(
  "/public-api/patients/slow-queries/config",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const body = (req.body ?? {}) as {
      thresholdMs?: unknown;
      sampleRate?: unknown;
      retentionDays?: unknown;
    };
    const thresholdMs = Number(body.thresholdMs);
    const sampleRate = Number(body.sampleRate);
    // retentionDays is optional — omit to preserve the current value.
    const retentionDays =
      body.retentionDays === undefined || body.retentionDays === null
        ? undefined
        : Number(body.retentionDays);
    try {
      const cfg = await setSlowPatientsQueryConfig(orgId, {
        thresholdMs,
        sampleRate,
        retentionDays,
        updatedBy: userIdOf(req),
      });
      res.json(cfg);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  }
);

// Retention stats for the slow-query log. Surfaces the configured
// window, the last background purge tick, and the org's current row
// count + approximate bytes held. Branch admins see org-wide +
// their-branch rows only (matching the listing).
router.get(
  "/public-api/patients/slow-queries/retention-stats",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const stats = await getSlowPatientsQueryRetentionStats(orgId, scope);
    res.json(stats);
  }
);

// Drill into one slow-query row. Registered LAST among the
// `/patients/slow-queries*` routes so the literal `/config` and
// `/retention-stats` paths above win — a `:id` param route declared
// earlier would otherwise swallow those literal segments. Returns the
// full record including the raw EXPLAIN tree + rendered SQL the list
// omits. Same RBAC + branch-scope rules: anything outside scope (or a
// missing id) returns 404 so ids can't be probed.
router.get(
  "/public-api/patients/slow-queries/:id",
  requireAuth,
  requireRole("org_admin", "super_admin", "branch_admin"),
  async (req, res) => {
    const orgId = orgIdOf(req);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(400).json({ error: "missing org context" });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid id" });
      return;
    }
    const scope = resolveRequestBranchScope(req);
    const detail = await getSlowPatientsQueryDetail(orgId, scope, id);
    if (!detail) {
      res.status(404).json({ error: "not found" });
      return;
    }
    res.json(detail);
  }
);

export default router;
