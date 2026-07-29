/**
 * CRM API client — typed fetch wrappers for the CRM REST surface
 * (Spec Part 6).  These are consumed by `hooks.ts` which adds the
 * react-query layer; pages should import from `hooks.ts` rather than
 * touching these helpers directly.
 *
 * The routes themselves are owned by the CRM routes task — this module
 * only ASSUMES the shape documented in the spec.  When a new endpoint
 * is needed by the UI, file a follow-up task against the routes task
 * rather than reaching into the API server from here.
 */
import { authFetch } from "@/lib/authFetch";

export interface CrmContractSummary {
  id: number;
  endDate: string | null;
  renewalStatus: string | null;
  contractValue: string | null;
}

const API = (import.meta.env.VITE_API_URL as string | undefined) || "/api";
const BASE = `${API}/crm`;

/** Standard server error envelope (matches `lib/api-spec` conventions). */
export interface ApiErrorBody {
  error: string;
  code?: string;
  /** Field-level validation errors keyed by form field name. */
  fields?: Record<string, string>;
  details?: unknown;
  /**
   * Optional ISO-string deadline returned by rate-limited endpoints.
   * Currently set by `POST /api/crm/health/recompute-all` on a 429 so
   * the /crm/reports admin card can surface the live cooldown countdown
   * in the toast even when the cached last-run summary is stale
   * (Task #656).
   */
  nextAvailableAt?: string;
}

export class ApiError extends Error {
  status: number;
  body: ApiErrorBody;
  constructor(status: number, body: ApiErrorBody) {
    super(body.error || `Request failed (${status})`);
    this.status = status;
    this.body = body;
  }
}

async function parse<T>(res: Response): Promise<T> {
  const ct = res.headers.get("content-type") || "";
  const isJson = ct.includes("application/json");
  const data: any = isJson ? await res.json().catch(() => ({})) : await res.text().catch(() => "");
  if (!res.ok) {
    const body: ApiErrorBody = isJson && data && typeof data === "object"
      ? data
      : { error: typeof data === "string" && data ? data : `Request failed (${res.status})` };
    throw new ApiError(res.status, body);
  }
  return data as T;
}

function qs(params?: Record<string, unknown>): string {
  if (!params) return "";
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) {
      for (const x of v) usp.append(k, String(x));
    } else {
      usp.append(k, String(v));
    }
  }
  const s = usp.toString();
  return s ? `?${s}` : "";
}

async function get<T>(path: string, params?: Record<string, unknown>): Promise<T> {
  return parse<T>(await authFetch(`${BASE}${path}${qs(params)}`));
}
async function post<T>(path: string, body?: unknown): Promise<T> {
  return parse<T>(await authFetch(`${BASE}${path}`, {
    method: "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
}
async function put<T>(path: string, body?: unknown): Promise<T> {
  return parse<T>(await authFetch(`${BASE}${path}`, {
    method: "PUT",
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
}
async function del<T>(path: string): Promise<T> {
  return parse<T>(await authFetch(`${BASE}${path}`, { method: "DELETE" }));
}

// ---------------------------------------------------------------------------
// Resource shapes — kept intentionally lightweight (Pick of common columns).
// The schema in `lib/db/src/schema/crm/*` is the source of truth; pages only
// touch the columns surfaced here.
// ---------------------------------------------------------------------------

export interface Paginated<T> {
  rows: T[];
  total: number;
  limit?: number;
  offset?: number;
}

export interface CrmLead {
  id: number;
  leadNumber?: string | null;
  leadName: string;
  companyName?: string | null;
  designation?: string | null;
  phone?: string | null;
  email?: string | null;
  city?: string | null;
  state?: string | null;
  leadSource?: string | null;
  leadStatus?: string | null;
  leadRating?: string | null;
  productInterest?: string | null;
  estimatedValue?: number | string | null;
  assignedTo?: number | null;
  assignedToName?: string | null;
  isQualified?: boolean | null;
  convertedAt?: string | null;
  convertedAccountId?: number | null;
  convertedDealId?: number | null;
  aiScore?: number | null;
  aiScoreGrade?: string | null;
  aiScoreReason?: string | null;
  aiNextAction?: string | null;
  description?: string | null;
  campaignId?: number | null;
  visibility?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface CrmAccount {
  id: number;
  accountNumber?: string | null;
  accountName: string;
  accountType?: string | null;
  industry?: string | null;
  website?: string | null;
  phone?: string | null;
  email?: string | null;
  billingCity?: string | null;
  billingState?: string | null;
  annualRevenue?: number | string | null;
  employeeCount?: number | null;
  ownerId?: number | null;
  ownerName?: string | null;
  status?: string | null;
  visibility?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface CrmContact {
  id: number;
  accountId?: number | null;
  firstName: string;
  lastName?: string | null;
  fullName?: string | null;
  designation?: string | null;
  email?: string | null;
  phone?: string | null;
  mobile?: string | null;
  isPrimary?: boolean | null;
  doNotContact?: boolean | null;
  createdAt?: string | null;
}

export interface CrmDeal {
  id: number;
  dealNumber?: string | null;
  dealName: string;
  accountId?: number | null;
  accountName?: string | null;
  pipelineId: number;
  stageId: number;
  stageName?: string | null;
  stageColor?: string | null;
  /** Stage probability (0-100) — server may emit `stageProbability` (joined) or `probabilityPct` (raw column). */
  stageProbability?: number | null;
  probabilityPct?: number | null;
  primaryContactId?: number | null;
  /** Deal value — schema column is `dealValue`; we accept the legacy alias `estimatedValue` too. */
  dealValue?: number | string | null;
  estimatedValue?: number | string | null;
  weightedValue?: number | string | null;
  recurringValue?: number | string | null;
  oneTimeValue?: number | string | null;
  currency?: string | null;
  expectedCloseDate?: string | null;
  actualCloseDate?: string | null;
  /** Deal status — schema column is `dealStatus`; we accept the legacy alias `status` too. */
  dealStatus?: string | null;
  status?: string | null;
  forecastCategory?: string | null;
  ownerId?: number | null;
  ownerName?: string | null;
  aiWinProbability?: number | null;
  aiNextBestAction?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface CrmPipeline {
  id: number;
  pipelineName: string;
  isDefault?: boolean | null;
  isActive?: boolean | null;
  pipelineType?: string | null;
  stages?: CrmPipelineStage[];
}

export interface CrmPipelineStage {
  id: number;
  pipelineId: number;
  stageName: string;
  stageKey?: string | null;
  /** "open" / "won" / "lost" — see `crmPipelineStagesTable.stageType`. */
  stageType?: string | null;
  /** Schema column is `displayOrder`; we accept legacy alias `stageOrder`. */
  displayOrder?: number | null;
  stageOrder?: number | null;
  /** Schema column is `probabilityPct`; we accept legacy alias `probability`. */
  probabilityPct?: number | null;
  probability?: number | null;
  color?: string | null;
  expectedDurationDays?: number | null;
  autoCreateTask?: boolean | null;
  isActive?: boolean | null;
  /** Legacy convenience flags — derived from `stageType` in the API where available. */
  isWon?: boolean | null;
  isLost?: boolean | null;
}

export interface CrmActivity {
  id: number;
  activityType?: string | null;
  subject?: string | null;
  description?: string | null;
  accountId?: number | null;
  contactId?: number | null;
  dealId?: number | null;
  leadId?: number | null;
  performedBy?: number | null;
  performedByName?: string | null;
  performedAt?: string | null;
  createdAt?: string | null;
}

export interface CrmCampaign {
  id: number;
  campaignName: string;
  campaignType?: string | null;
  status?: string | null;
  /** Server may project the channel from `campaignType`, or pass it through directly. */
  channel?: string | null;
  targetAudience?: string | null;
  targetSegmentId?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  scheduledAt?: string | null;
  budget?: number | string | null;
  actualSpend?: number | string | null;
  /** Schema column is `subjectLine`; legacy `subject` accepted too. */
  subjectLine?: string | null;
  subject?: string | null;
  description?: string | null;
  bodyTemplate?: string | null;
  /** Schema columns. */
  totalSent?: number | null;
  totalDelivered?: number | null;
  totalOpened?: number | null;
  totalClicked?: number | null;
  totalReplied?: number | null;
  totalUnsubscribed?: number | null;
  totalBounced?: number | null;
  leadsGenerated?: number | null;
  dealsGenerated?: number | null;
  revenueAttributed?: number | string | null;
  /** Legacy server-side aliases retained for back-compat. */
  totalRecipients?: number | null;
  sentCount?: number | null;
  openCount?: number | null;
  clickCount?: number | null;
  bounceCount?: number | null;
  /** Optional spec-augmented field (AI summary). */
  aiInsight?: string | null;
  createdAt?: string | null;
}

export interface CrmCampaignRecipient {
  id: number;
  campaignId: number;
  leadId?: number | null;
  contactId?: number | null;
  /** Display label — server may project from contact/lead joins. */
  recipientName?: string | null;
  email?: string | null;
  phone?: string | null;
  /** Schema column is `deliveryStatus`; legacy alias `status` retained. */
  deliveryStatus?: string | null;
  status?: string | null;
  sentAt?: string | null;
  openedAt?: string | null;
  clickedAt?: string | null;
  bouncedAt?: string | null;
  errorMessage?: string | null;
}

export interface CrmProposalLineItem {
  id?: number;
  itemName: string;
  description?: string | null;
  quantity: number;
  unitPrice: number | string;
  discountPercent?: number | string | null;
  taxPercent?: number | string | null;
  total?: number | string | null;
}

export interface CrmProposal {
  id: number;
  proposalNumber?: string | null;
  /** Schema column is `proposalTitle`; legacy alias `title` retained for back-compat. */
  proposalTitle?: string | null;
  title?: string | null;
  accountId?: number | null;
  accountName?: string | null;
  dealId?: number | null;
  dealName?: string | null;
  /** Schema column is `proposalStatus`; legacy alias `status` retained. */
  proposalStatus?: string | null;
  status?: string | null;
  proposalType?: string | null;
  versionNumber?: number | null;
  validUntil?: string | null;
  subtotal?: number | string | null;
  taxAmount?: number | string | null;
  discountAmount?: number | string | null;
  discountPct?: number | string | null;
  totalAmount?: number | string | null;
  monthlyRecurring?: number | string | null;
  annualRecurring?: number | string | null;
  setupFee?: number | string | null;
  currency?: string | null;
  publicToken?: string | null;
  publicLink?: string | null;
  pdfUrl?: string | null;
  sentAt?: string | null;
  viewedAt?: string | null;
  acceptedAt?: string | null;
  rejectedAt?: string | null;
  createdAt?: string | null;
  lineItems?: CrmProposalLineItem[];
}

export interface CrmOnboarding {
  id: number;
  onboardingNumber?: string | null;
  dealId?: number | null;
  accountId?: number | null;
  accountName?: string | null;
  primaryContactId?: number | null;
  /** Schema column is `onboardingStatus`; legacy alias `status` retained. */
  onboardingStatus?: string | null;
  status?: string | null;
  currentPhase?: string | null;
  /** Schema column is `overallProgressPct`; legacy alias `progressPercent` retained. */
  overallProgressPct?: number | null;
  progressPercent?: number | null;
  kickoffDate?: string | null;
  /** Schema column is `targetGoliveDate`; legacy alias `targetGoLive` retained. */
  targetGoliveDate?: string | null;
  targetGoLive?: string | null;
  actualGoliveDate?: string | null;
  actualGoLive?: string | null;
  handoverDate?: string | null;
  assignedTo?: number | null;
  assignedToName?: string | null;
  ownerId?: number | null;
  ownerName?: string | null;
  slaDays?: number | null;
  isDelayed?: boolean | null;
  delayReason?: string | null;
  startDate?: string | null;
  notes?: string | null;
  createdAt?: string | null;
}

export interface CrmOnboardingTask {
  id: number;
  onboardingId: number;
  /** Schema column is `taskTitle`; legacy alias `taskName` retained. */
  taskTitle?: string | null;
  taskName?: string | null;
  description?: string | null;
  phase?: string | null;
  /** Schema column is `displayOrder`; legacy alias `taskOrder` retained. */
  displayOrder?: number | null;
  taskOrder?: number | null;
  isMandatory?: boolean | null;
  clientActionRequired?: boolean | null;
  status?: string | null;
  assignedTo?: number | null;
  assignedToName?: string | null;
  dueDate?: string | null;
  completedAt?: string | null;
}

export interface CrmPartner {
  id: number;
  partnerNumber?: string | null;
  partnerName: string;
  partnerType?: string | null;
  /** Schema column is `partnerStatus`; legacy alias `status` retained. */
  partnerStatus?: string | null;
  status?: string | null;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  city?: string | null;
  state?: string | null;
  commissionType?: string | null;
  /** Schema column is `commissionPct`; legacy alias `commissionPercent` retained. */
  commissionPct?: number | string | null;
  commissionPercent?: number | string | null;
  commissionFixed?: number | string | null;
  commissionOn?: string | null;
  totalReferrals?: number | null;
  totalConversions?: number | null;
  /** Schema column is `totalCommissionEarned`; legacy aliases retained. */
  totalCommissionEarned?: number | string | null;
  totalCommission?: number | string | null;
  totalCommissionPaid?: number | string | null;
}

export interface CrmPartnerReferral {
  id: number;
  partnerId: number;
  leadId?: number | null;
  leadName?: string | null;
  accountId?: number | null;
  accountName?: string | null;
  dealId?: number | null;
  dealName?: string | null;
  /** Display label for the referred contact (server-projected). */
  referralName?: string | null;
  contactName?: string | null;
  /** Display label for the referred company. */
  companyName?: string | null;
  referralDate?: string | null;
  /** Schema column is `referralStatus`; `status` retained as legacy alias. */
  referralStatus?: string | null;
  status?: string | null;
  notes?: string | null;
  commissionAmount?: number | string | null;
  commissionPaid?: boolean | null;
  createdAt?: string | null;
}

/**
 * Snapshot returned by `GET /api/crm/accounts/:id/health`.  Mirrors the
 * `crm_account_health_scores` row produced by `healthScoreService` plus
 * the rolling fields stamped on `crm_accounts`.  All numeric fields are
 * 0-100.  Legacy aliases (`healthScore`, `healthGrade`, `riskLevel`,
 * `churnProbability`) are kept so older callers don't break.
 */
export interface CrmAccountHealth {
  id?: number;
  accountId: number;
  /** Composite 0-100 score from the health module. */
  compositeScore?: number | null;
  /** Letter grade (A, B, C, D, F). */
  scoreGrade?: string | null;
  /** "low" | "medium" | "high" | "critical". */
  churnRisk?: string | null;
  /** "improving" | "stable" | "declining" (or AI free-form). */
  trend?: string | null;
  /** Sub-scores feeding the composite — used as the "key drivers" list. */
  usageScore?: number | null;
  paymentScore?: number | null;
  supportScore?: number | null;
  engagementScore?: number | null;
  npsScore?: number | null;
  /** Renewal info surfaced from the contract module when available. */
  renewalDate?: string | null;
  renewalStatus?: string | null;
  /**
   * Owner-targeted renewal-slip alert state (Task #1441). `renewalAlertMuted`
   * reflects whether the owner has silenced the due_soon/overdue notification
   * for this account; `renewalAlertCanMute` is true only when the current
   * caller (account owner or org admin) may toggle it — the health card shows
   * the mute toggle exactly when this is true.
   */
  renewalAlertMuted?: boolean;
  renewalAlertCanMute?: boolean;
  secondaryContracts?: CrmContractSummary[];
  /** Upsell hints from the AI service. */
  upsellOpportunity?: boolean | null;
  upsellModules?: string[] | null;
  /** Short natural-language summary from the AI service. */
  aiSummary?: string | null;
  computedAt?: string | null;
  /**
   * Provenance of the most recent *manual* recompute (Task #569). Lets the
   * Account 360 health card show "Refreshed 2 min ago by Priya" so two
   * reps sharing an account don't click Refresh on top of each other.
   * Null when no manual refresh has ever happened (only the nightly
   * scheduler has run).
   */
  lastManualRefreshAt?: string | null;
  lastManualRefreshByUserId?: number | null;
  lastManualRefreshByName?: string | null;
  /** Legacy aliases retained for back-compat with the original placeholder. */
  healthScore?: number | null;
  healthGrade?: string | null;
  riskLevel?: string | null;
  churnProbability?: number | null;
}

/**
 * One row in the "Recent recomputes" audit log surfaced under the Account
 * 360 health card (Task #580). Mirrors `AccountHealthHistoryEntry` from
 * `healthScoreService.ts` on the server. `triggerSource` is `null` only
 * for legacy snapshots written before Task #569 added the column.
 */
export interface CrmAccountHealthHistoryEntry {
  id: number;
  computedAt: string | null;
  triggerSource: "manual" | "scheduled" | null;
  triggeredBy: number | null;
  triggeredByName: string | null;
  compositeScore: number | null;
  scoreGrade: string | null;
  churnRisk: string | null;
}

// ---------------------------------------------------------------------------
// Endpoint wrappers
// ---------------------------------------------------------------------------

export const leadsApi = {
  list: (params?: Record<string, unknown>) => get<Paginated<CrmLead>>("/leads", params),
  get: (id: number) => get<CrmLead>(`/leads/${id}`),
  create: (body: Partial<CrmLead>) => post<CrmLead>("/leads", body),
  update: (id: number, body: Partial<CrmLead>) => put<CrmLead>(`/leads/${id}`, body),
  remove: (id: number) => del<{ ok: true }>(`/leads/${id}`),
  convert: (id: number, body?: { accountName?: string; dealName?: string; estimatedValue?: number | string }) =>
    post<{ accountId: number; dealId: number }>(`/leads/${id}/convert`, body),
  assign: (id: number, body: { userId: number }) => post<CrmLead>(`/leads/${id}/assign`, body),
  activities: (id: number) => get<Paginated<CrmActivity>>(`/leads/${id}/activities`),
};

export const accountsApi = {
  list: (params?: Record<string, unknown>) => get<Paginated<CrmAccount>>("/accounts", params),
  get: (id: number) => get<CrmAccount>(`/accounts/${id}`),
  create: (body: Partial<CrmAccount>) => post<CrmAccount>("/accounts", body),
  update: (id: number, body: Partial<CrmAccount>) => put<CrmAccount>(`/accounts/${id}`, body),
  remove: (id: number) => del<{ ok: true }>(`/accounts/${id}`),
  contacts: (id: number) => get<Paginated<CrmContact>>(`/accounts/${id}/contacts`),
  deals: (id: number) => get<Paginated<CrmDeal>>(`/accounts/${id}/deals`),
  activities: (id: number) => get<Paginated<CrmActivity>>(`/accounts/${id}/activities`),
  health: (id: number) => get<CrmAccountHealth | null>(`/accounts/${id}/health`),
  recomputeHealth: (id: number) =>
    post<{
      ok: true;
      accountId: number;
      hmisOrgId: number | null;
      compositeScore: number | null;
      scoreGrade: string | null;
      churnRisk: string | null;
      source: "ai_service" | "fallback" | "skipped";
    }>(`/accounts/${id}/health/recompute`),
  /**
   * Admin-only bulk health-score recompute. Walks every customer account in
   * the caller's org, exactly like the nightly scheduler. Server enforces
   * org_admin / super_admin role and a 30-minute-per-org rate limit; the UI
   * surfaces the resulting tally as a toast.
   */
  recomputeAllHealth: () =>
    post<{
      ok: number;
      failed: number;
      total: number;
    }>(`/health/recompute-all`),
  /**
   * Last bulk recompute for the caller's org — the customer-success admin
   * card on /crm/reports renders the timestamp + tally and uses
   * `nextAvailableAt` to disable the Recompute button while the rate-limit
   * window is still in effect.
   */
  lastBulkRecompute: () =>
    get<LastBulkRecompute>(`/health/recompute-all/last-run`),
  /**
   * Task #698 — Most recent `crm_health_recompute_runs` cleanup audit
   * row. Powers the "Last cleanup" line on the customer-success admin
   * card so operators can see at a glance that the nightly maintenance
   * job is actually ticking and how much work it did last time. Returns
   * `null` body when the cleanup has never run (fresh install).
   */
  lastHealthRecomputeCleanup: () =>
    get<LastHealthRecomputeCleanup | null>(
      `/health/recompute-all/cleanup/last-run`,
    ),
  /**
   * Trailing window of bulk-recompute runs (newest first) for the
   * caller's org. Powers the "Recent recomputes" history list under the
   * customer-success admin card on /crm/reports — admins use it to
   * spot patterns the single "last run" line can't surface (Task #617).
   * Server clamps the limit to a max of 50 and defaults missing/invalid
   * limits to 10.
   */
  /**
   * Task #649 — extended with optional `from` / `to` (ISO timestamps,
   * inclusive bounds on `completedAt`), `failedOnly`, and `offset` so the
   * /crm/reports UI can scope the history list past the default 10-row
   * window when an admin is investigating an incident. The unfiltered
   * default still returns the newest 10, matching pre-Task-#649 callers.
   * Response now carries an unpaged `total` so the UI footer can size
   * its pager.
   */
  recentBulkRecomputes: (
    params: {
      limit?: number;
      offset?: number;
      from?: string;
      to?: string;
      failedOnly?: boolean;
      /**
       * Task #671 — restrict to nightly scheduler rows. Powers the
       * "Recent scheduled runs" sub-section on /crm/reports.
       */
      scheduledOnly?: boolean;
    } = {},
  ) => {
    const query: Record<string, unknown> = { limit: params.limit ?? 10 };
    if (params.offset && params.offset > 0) query.offset = params.offset;
    if (params.from) query.from = params.from;
    if (params.to) query.to = params.to;
    if (params.failedOnly) query.failedOnly = 1;
    if (params.scheduledOnly) query.scheduledOnly = 1;
    return get<{ runs: BulkRecomputeRun[]; total: number }>(
      `/health/recompute-all/runs`,
      query,
    );
  },
  /**
   * Per-account outcomes for one bulk recompute run (Task #650). Used by
   * the drill-down panel under the /crm/reports "Recent recomputes" list
   * so admins can see *which* accounts failed in a given run without
   * digging through application logs. Pass `failedOnly: true` (the
   * default for the UI) so a clean run with thousands of accounts
   * doesn't ship the whole tally back just to render an empty list.
   */
  bulkRecomputeRunOutcomes: (runId: number, failedOnly = true) =>
    get<{ outcomes: BulkRecomputeRunAccountOutcome[] }>(
      `/health/recompute-all/runs/${runId}/accounts`,
      failedOnly ? { failedOnly: 1 } : undefined,
    ),
  /**
   * Chronological audit log of recent health-score recomputes for one
   * account, newest first. Returns `null` body when the account is out of
   * scope (mirrors the snapshot endpoint) so the UI can hide the panel
   * silently (Task #580). Server clamps `limit` to max 50 and defaults
   * missing/invalid values to 10.
   */
  healthHistory: (id: number, limit = 10) =>
    get<{ entries: CrmAccountHealthHistoryEntry[] } | null>(
      `/accounts/${id}/health/history`,
      { limit },
    ),
  assign: (id: number, body: { userId: number }) => post<CrmAccount>(`/accounts/${id}/assign`, body),
  /**
   * Mute / unmute the owner-targeted renewal-slip alert for one account
   * (Task #1441). Server restricts these to the account owner or an org
   * admin. Muting records the highest severity so both the due_soon and
   * overdue alerts are suppressed until the owner unmutes.
   */
  muteRenewalAlert: (id: number) =>
    post<{ ok: true; accountId: number; muted: boolean }>(
      `/accounts/${id}/renewal-alert/mute`,
    ),
  unmuteRenewalAlert: (id: number) =>
    post<{ ok: true; accountId: number; muted: boolean }>(
      `/accounts/${id}/renewal-alert/unmute`,
    ),
};

/**
 * Task #640 — nightly health-score alert threshold settings for the
 * caller's org. `override` carries the persisted per-org row (NULL on
 * a field means "fall through to env/default"); `effective` is the
 * resolved value the sweep will actually use; `defaults` is the
 * built-in baseline shown as helper text under each input.
 */
export interface HealthAlertSettings {
  override: { staleHours: number | null; failureRatioPct: number | null };
  effective: { staleHours: number; failureRatioPct: number };
  defaults: { staleHours: number; failureRatioPct: number };
}

export const healthAlertSettingsApi = {
  get: () => get<HealthAlertSettings>(`/health/alert-settings`),
  save: (body: {
    staleHours: number | null;
    failureRatioPct: number | null;
  }) => put<HealthAlertSettings>(`/health/alert-settings`, body),
};

/**
 * Server-side shape returned by `GET /api/crm/health/recompute-all/last-run`.
 *
 * `lastRun` is null when the org has never had a bulk recompute. The UI
 * shows a "never run" placeholder in that case.
 *
 * `nextAvailableAt` is non-null only when the most recent *manual* run is
 * still inside the rate-limit cooldown — the button is disabled until then.
 */
export interface LastBulkRecompute {
  lastRun: {
    id: number;
    completedAt: string;
    startedAt: string;
    triggerSource: "manual" | "scheduled";
    triggeredBy: number | null;
    triggeredByName: string | null;
    ok: number;
    failed: number;
    total: number;
  } | null;
  nextAvailableAt: string | null;
  cooldownMs: number;
}

/**
 * Server-side shape of a single row returned by
 * `GET /api/crm/health/recompute-all/runs`. Same fields as
 * `LastBulkRecompute["lastRun"]` so the "Recent recomputes" history list
 * on /crm/reports can reuse the same row renderer (Task #617).
 */
/**
 * Task #698 — Server-side shape returned by
 * `GET /api/crm/health/recompute-all/cleanup/last-run`. Represents the
 * most recent nightly `crm_health_recompute_runs` cleanup audit row,
 * parsed back into structured fields so the /crm/reports admin card
 * can render a "Last cleanup" line without re-parsing the compact
 * summary string on the client.
 *
 * `reconciled` / `pruned` / `retentionDays` / `stalePlaceholderHours`
 * are null on error rows (or for an older summary format that doesn't
 * parse) — the UI falls back to a timestamp-only display in that case.
 */
export interface LastHealthRecomputeCleanup {
  checkedAt: string;
  ok: boolean;
  reconciled: number | null;
  pruned: number | null;
  retentionDays: number | null;
  stalePlaceholderHours: number | null;
  errorMessage: string | null;
}

export interface BulkRecomputeRun {
  id: number;
  completedAt: string;
  startedAt: string;
  triggerSource: "manual" | "scheduled";
  triggeredBy: number | null;
  triggeredByName: string | null;
  ok: number;
  failed: number;
  total: number;
}

/**
 * Task #650 — Per-account outcome for one bulk recompute run. Returned
 * by `GET /api/crm/health/recompute-all/runs/:runId/accounts` and
 * rendered by the drill-down panel under the "Recent recomputes" list
 * on /crm/reports so admins can name *which* accounts failed in a run
 * without leaving the page. `errorMessage` is server-truncated to 500
 * chars and is null for `status: "ok"` rows.
 */
export interface BulkRecomputeRunAccountOutcome {
  accountId: number;
  accountName: string | null;
  accountNumber: string | null;
  status: "ok" | "failed";
  errorMessage: string | null;
  recordedAt: string;
}

export const contactsApi = {
  list: (params?: Record<string, unknown>) => get<Paginated<CrmContact>>("/contacts", params),
  create: (body: Partial<CrmContact>) => post<CrmContact>("/contacts", body),
  update: (id: number, body: Partial<CrmContact>) => put<CrmContact>(`/contacts/${id}`, body),
  remove: (id: number) => del<{ ok: true }>(`/contacts/${id}`),
};

export const dealsApi = {
  list: (params?: Record<string, unknown>) => get<Paginated<CrmDeal>>("/deals", params),
  get: (id: number) => get<CrmDeal>(`/deals/${id}`),
  create: (body: Partial<CrmDeal>) => post<CrmDeal>("/deals", body),
  update: (id: number, body: Partial<CrmDeal>) => put<CrmDeal>(`/deals/${id}`, body),
  remove: (id: number) => del<{ ok: true }>(`/deals/${id}`),
  /**
   * IMPORTANT — the kanban drag-and-drop MUST call this dedicated endpoint
   * (not `update`) because the server owns the side effects: stage history
   * insert, weighted-value recompute, and optional auto-task creation.
   */
  changeStage: (id: number, body: { stageId: number; reason?: string }) =>
    put<CrmDeal>(`/deals/${id}/stage`, body),
  markWon: (id: number, body?: { closeDate?: string; note?: string }) =>
    post<CrmDeal>(`/deals/${id}/won`, body),
  markLost: (id: number, body?: { reason?: string; note?: string }) =>
    post<CrmDeal>(`/deals/${id}/lost`, body),
  activities: (id: number) => get<Paginated<CrmActivity>>(`/deals/${id}/activities`),
  proposals: (id: number) => get<Paginated<CrmProposal>>(`/deals/${id}/proposals`),
};

export const pipelinesApi = {
  list: () => get<{ rows: CrmPipeline[] }>("/pipelines"),
  get: (id: number) => get<CrmPipeline>(`/pipelines/${id}`),
  create: (body: Partial<CrmPipeline>) => post<CrmPipeline>("/pipelines", body),
  update: (id: number, body: Partial<CrmPipeline>) => put<CrmPipeline>(`/pipelines/${id}`, body),
  kanban: (id: number) =>
    get<{ pipeline: CrmPipeline; stages: (CrmPipelineStage & { deals: CrmDeal[] })[] }>(`/pipelines/${id}/kanban`),
  stages: (id: number) => get<{ rows: CrmPipelineStage[] }>(`/pipelines/${id}/stages`),
  createStage: (id: number, body: Partial<CrmPipelineStage>) =>
    post<CrmPipelineStage>(`/pipelines/${id}/stages`, body),
};

export const campaignsApi = {
  list: (params?: Record<string, unknown>) => get<Paginated<CrmCampaign>>("/campaigns", params),
  get: (id: number) => get<CrmCampaign>(`/campaigns/${id}`),
  create: (body: Partial<CrmCampaign>) => post<CrmCampaign>("/campaigns", body),
  update: (id: number, body: Partial<CrmCampaign>) => put<CrmCampaign>(`/campaigns/${id}`, body),
  launch: (id: number) => post<CrmCampaign>(`/campaigns/${id}/launch`),
  pause: (id: number) => post<CrmCampaign>(`/campaigns/${id}/pause`),
  stats: (id: number) => get<CrmCampaign>(`/campaigns/${id}/stats`),
  recipients: (id: number) => get<Paginated<CrmCampaignRecipient>>(`/campaigns/${id}/recipients`),
};

export const proposalsApi = {
  list: (params?: Record<string, unknown>) => get<Paginated<CrmProposal>>("/proposals", params),
  get: (id: number) => get<CrmProposal>(`/proposals/${id}`),
  create: (body: Partial<CrmProposal>) => post<CrmProposal>("/proposals", body),
  update: (id: number, body: Partial<CrmProposal>) => put<CrmProposal>(`/proposals/${id}`, body),
  send: (id: number, body?: { email?: string; message?: string }) =>
    post<CrmProposal>(`/proposals/${id}/send`, body),
  accept: (id: number) => post<CrmProposal>(`/proposals/${id}/accept`),
  reject: (id: number, body?: { reason?: string }) => post<CrmProposal>(`/proposals/${id}/reject`, body),
};

export const onboardingApi = {
  list: (params?: Record<string, unknown>) => get<Paginated<CrmOnboarding>>("/onboardings", params),
  get: (id: number) => get<CrmOnboarding>(`/onboardings/${id}`),
  create: (body: Partial<CrmOnboarding>) => post<CrmOnboarding>("/onboardings", body),
  update: (id: number, body: Partial<CrmOnboarding>) => put<CrmOnboarding>(`/onboardings/${id}`, body),
  tasks: (id: number) => get<{ rows: CrmOnboardingTask[] }>(`/onboardings/${id}/tasks`),
  updateTask: (id: number, taskId: number, body: Partial<CrmOnboardingTask>) =>
    put<CrmOnboardingTask>(`/onboardings/${id}/tasks/${taskId}`, body),
};

/**
 * Customer-success dashboard row returned by `GET /api/crm/customer-health`.
 * Combines the account header with the latest snapshot from
 * `crm_account_health_scores` plus a trailing history series for the
 * inline sparkline.
 */
export interface CrmCustomerHealthRow {
  accountId: number;
  accountName: string;
  accountNumber?: string | null;
  industry?: string | null;
  branchId?: number | null;
  ownerId?: number | null;
  ownerName?: string | null;
  snapshotId?: number | null;
  compositeScore?: number | null;
  scoreGrade?: string | null;
  churnRisk?: string | null;
  trend?: string | null;
  upsellOpportunity?: boolean | null;
  computedAt?: string | null;
  /**
   * Sub-scores from the latest snapshot. Each is 0-100 (or null when the
   * AI service couldn't score that dimension). Used by the inline expander
   * on the Customer Health page so CSMs can see *why* a composite moved
   * without leaving the dashboard.
   */
  usageScore?: number | null;
  paymentScore?: number | null;
  supportScore?: number | null;
  engagementScore?: number | null;
  npsScore?: number | null;
  /** Short natural-language summary from the AI service. */
  aiSummary?: string | null;
  /**
   * Provenance of the latest snapshot (Task #578). `triggerSource` is
   * "manual" when a rep clicked Refresh on the Account 360 health card
   * and "scheduled" when the nightly job wrote the row. `triggeredBy`
   * is the rep's auth_users.id on manual rows (null for scheduled),
   * and `triggeredByName` is their display name resolved server-side
   * (null when no manual refresh has happened or the rep no longer
   * has a record in the org).
   *
   * The list endpoint also accepts `triggerSource` and `triggeredBy`
   * as query params so customer-success reports can slice "what did
   * the nightly run vs Priya's morning sweep produce".
   */
  triggerSource?: "manual" | "scheduled" | null;
  triggeredBy?: number | null;
  triggeredByName?: string | null;
  /**
   * Second-most-recent snapshot — used to compute and highlight the
   * biggest sub-score delta in the inline expander. Null when the
   * account only has a single snapshot (nothing to compare against).
   */
  previousSnapshot?: {
    computedAt: string;
    compositeScore: number | null;
    usageScore: number | null;
    paymentScore: number | null;
    supportScore: number | null;
    engagementScore: number | null;
    npsScore: number | null;
  } | null;
  /** Oldest → newest. Empty when the account has no snapshots yet. */
  history: Array<{ score: number; computedAt: string }>;
  /**
   * Trailing per-dimension series (oldest → newest) for the inline
   * mini-trend sparklines drawn next to each sub-score card on the
   * expanded row (Task #620). Capped server-side (default 4 points)
   * and skips snapshots whose value for the dimension was null so
   * the chart never has to interpolate over gaps. The whole object
   * is optional for backwards compatibility with older API responses
   * — when absent, the dashboard renders the cards without sparklines.
   */
  subScoreHistory?: {
    usage: Array<{ value: number; computedAt: string }>;
    payment: Array<{ value: number; computedAt: string }>;
    support: Array<{ value: number; computedAt: string }>;
    engagement: Array<{ value: number; computedAt: string }>;
    nps: Array<{ value: number; computedAt: string }>;
  };
}

/**
 * A single follow-up task surfaced by `GET /api/crm/tasks/my-followups`.
 * Includes the related lead/account/deal name (server-projected) so the
 * widget can deep-link without an extra fetch.
 */
export interface CrmFollowupTask {
  id: number;
  taskTitle: string;
  taskDescription?: string | null;
  taskType?: string | null;
  priority?: string | null;
  status?: string | null;
  dueDate?: string | null;
  reminderMinutes?: number | null;
  branchId?: number | null;
  leadId?: number | null;
  accountId?: number | null;
  dealId?: number | null;
  contactId?: number | null;
  accountName?: string | null;
  leadName?: string | null;
  dealName?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export const customerHealthApi = {
  list: (params?: Record<string, unknown>) =>
    get<Paginated<CrmCustomerHealthRow>>("/customer-health", params),
};

/**
 * Per-user named filter view for the Customer Health page (Task #718).
 * `filterQuery` is the raw URL query-string body (no leading `?`)
 * captured from the page's filter URL state.
 */
export interface CrmCustomerHealthSavedView {
  id: number;
  name: string;
  filterQuery: string;
  createdAt: string;
  updatedAt: string;
}

export interface CrmCustomerHealthSavedViewLimits {
  maxNameLen: number;
  maxQueryLen: number;
  maxPerUser: number;
}

export const customerHealthSavedViewsApi = {
  list: () =>
    get<{
      rows: CrmCustomerHealthSavedView[];
      limits: CrmCustomerHealthSavedViewLimits;
    }>("/customer-health/saved-views"),
  create: (body: { name: string; filterQuery: string }) =>
    post<{ view: CrmCustomerHealthSavedView }>(
      "/customer-health/saved-views",
      body,
    ),
  update: async (
    id: number,
    body: { name?: string; filterQuery?: string },
  ) =>
    parse<{ view: CrmCustomerHealthSavedView }>(
      await authFetch(`${BASE}/customer-health/saved-views/${id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    ),
  remove: (id: number) =>
    del<{ ok: true }>(`/customer-health/saved-views/${id}`),
};

export const tasksApi = {
  myFollowups: (params?: Record<string, unknown>) =>
    get<Paginated<CrmFollowupTask>>("/tasks/my-followups", params),
  complete: (id: number, body?: { notes?: string }) =>
    post<{ ok: true; id: number; status: string }>(`/tasks/${id}/complete`, body),
};

export const partnersApi = {
  list: (params?: Record<string, unknown>) => get<Paginated<CrmPartner>>("/partners", params),
  get: (id: number) => get<CrmPartner>(`/partners/${id}`),
  create: (body: Partial<CrmPartner>) => post<CrmPartner>("/partners", body),
  update: (id: number, body: Partial<CrmPartner>) => put<CrmPartner>(`/partners/${id}`, body),
  referrals: (id: number) => get<Paginated<CrmPartnerReferral>>(`/partners/${id}/referrals`),
};

/**
 * Reports landing — returns the catalog of available report endpoints
 * (each entry carries a `path` we can fetch on demand from the report
 * pages).  When the routes task hasn't shipped this catalog yet we
 * surface a hard-coded list so the landing page always renders.
 */
export interface CrmReportSummary {
  key: string;
  label: string;
  description: string;
  path: string;
  metric?: number | string | null;
}

/** Forecast payload returned by `GET /reports/forecast`. */
export interface CrmForecast {
  period: string;
  pipelineValue?: number | string | null;
  weightedForecast?: number | string | null;
  /** Optional AI-augmented number; falls back to weighted when missing. */
  aiForecast?: number | string | null;
  commitForecast?: number | string | null;
  bestCaseForecast?: number | string | null;
  /** Short natural-language summary from the AI service. */
  aiInsight?: string | null;
}

export const reportsApi = {
  list: () => get<{ rows: CrmReportSummary[] }>("/reports").catch(() => ({ rows: STATIC_REPORT_CATALOG })),
  forecast: (params?: { period?: string }) => get<CrmForecast>("/reports/forecast", params),
};

export const STATIC_REPORT_CATALOG: CrmReportSummary[] = [
  { key: "pipeline", label: "Pipeline value", path: "/reports/pipeline", description: "Open deals weighted by stage probability." },
  { key: "win-loss", label: "Win/loss analysis", path: "/reports/win-loss", description: "Closed-won vs closed-lost over the last 90 days." },
  { key: "sales-velocity", label: "Sales velocity", path: "/reports/sales-velocity", description: "Average days from creation to close per stage." },
  { key: "campaign-roi", label: "Campaign ROI", path: "/reports/campaign-roi", description: "Revenue attributed to each campaign." },
  { key: "lead-source", label: "Lead source performance", path: "/reports/lead-source", description: "Conversion rate by lead source." },
  { key: "owner-leaderboard", label: "Owner leaderboard", path: "/reports/owner-leaderboard", description: "Top closers by weighted value won." },
  { key: "onboarding", label: "Onboarding throughput", path: "/reports/onboarding", description: "Avg time-to-go-live across active onboardings." },
  { key: "partner", label: "Partner contribution", path: "/reports/partner", description: "Referrals and commission by partner." },
];

export type CrmListParams = Record<string, unknown>;
