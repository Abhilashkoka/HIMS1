/**
 * React Query hooks wrapping `api.ts`.  One query/mutation hook per
 * route keeps pages declarative — they should never reach for the raw
 * fetch wrappers.  Cache keys are namespaced under `["crm", ...]` so
 * other modules' caches don't collide.
 */
import {
  useQuery,
  useMutation,
  useQueryClient,
  type UseQueryOptions,
  type UseMutationOptions,
} from "@tanstack/react-query";
import {
  ApiError,
  accountsApi,
  campaignsApi,
  contactsApi,
  customerHealthApi,
  customerHealthSavedViewsApi,
  dealsApi,
  leadsApi,
  onboardingApi,
  partnersApi,
  pipelinesApi,
  proposalsApi,
  reportsApi,
  tasksApi,
  type CrmAccount,
  type CrmAccountHealth,
  type BulkRecomputeRun,
  type BulkRecomputeRunAccountOutcome,
  type HealthAlertSettings,
  healthAlertSettingsApi,
  type LastBulkRecompute,
  type LastHealthRecomputeCleanup,
  type CrmActivity,
  type CrmCampaign,
  type CrmCampaignRecipient,
  type CrmContact,
  type CrmCustomerHealthRow,
  type CrmCustomerHealthSavedView,
  type CrmCustomerHealthSavedViewLimits,
  type CrmDeal,
  type CrmFollowupTask,
  type CrmLead,
  type CrmListParams,
  type CrmOnboarding,
  type CrmOnboardingTask,
  type CrmPartner,
  type CrmPartnerReferral,
  type CrmPipeline,
  type CrmPipelineStage,
  type CrmProposal,
  type CrmReportSummary,
  type CrmForecast,
  type CrmAccountHealthHistoryEntry,
  type Paginated,
} from "./api";

export { ApiError } from "./api";

const k = {
  leads: (params?: CrmListParams) => ["crm", "leads", params ?? {}] as const,
  lead: (id: number) => ["crm", "lead", id] as const,
  leadActivities: (id: number) => ["crm", "lead", id, "activities"] as const,
  accounts: (params?: CrmListParams) => ["crm", "accounts", params ?? {}] as const,
  account: (id: number) => ["crm", "account", id] as const,
  accountContacts: (id: number) => ["crm", "account", id, "contacts"] as const,
  accountDeals: (id: number) => ["crm", "account", id, "deals"] as const,
  accountActivities: (id: number) => ["crm", "account", id, "activities"] as const,
  accountHealth: (id: number) => ["crm", "account", id, "health"] as const,
  accountHealthHistory: (id: number, limit: number) =>
    ["crm", "account", id, "health", "history", limit] as const,
  contacts: (params?: CrmListParams) => ["crm", "contacts", params ?? {}] as const,
  deals: (params?: CrmListParams) => ["crm", "deals", params ?? {}] as const,
  deal: (id: number) => ["crm", "deal", id] as const,
  pipelines: () => ["crm", "pipelines"] as const,
  pipeline: (id: number) => ["crm", "pipeline", id] as const,
  pipelineKanban: (id: number) => ["crm", "pipeline", id, "kanban"] as const,
  campaigns: (params?: CrmListParams) => ["crm", "campaigns", params ?? {}] as const,
  campaign: (id: number) => ["crm", "campaign", id] as const,
  campaignRecipients: (id: number) => ["crm", "campaign", id, "recipients"] as const,
  proposals: (params?: CrmListParams) => ["crm", "proposals", params ?? {}] as const,
  proposal: (id: number) => ["crm", "proposal", id] as const,
  onboardings: (params?: CrmListParams) => ["crm", "onboardings", params ?? {}] as const,
  onboarding: (id: number) => ["crm", "onboarding", id] as const,
  onboardingTasks: (id: number) => ["crm", "onboarding", id, "tasks"] as const,
  partners: (params?: CrmListParams) => ["crm", "partners", params ?? {}] as const,
  partner: (id: number) => ["crm", "partner", id] as const,
  partnerReferrals: (id: number) => ["crm", "partner", id, "referrals"] as const,
  reports: () => ["crm", "reports"] as const,
  customerHealth: (params?: Record<string, unknown>) =>
    ["crm", "customer-health", params ?? {}] as const,
  lastBulkRecompute: () => ["crm", "health", "last-bulk-recompute"] as const,
  lastHealthRecomputeCleanup: () =>
    ["crm", "health", "last-recompute-cleanup"] as const,
  recentBulkRecomputes: (params: {
    limit: number;
    offset: number;
    from: string | null;
    to: string | null;
    failedOnly: boolean;
    scheduledOnly: boolean;
  }) => ["crm", "health", "recent-bulk-recomputes", params] as const,
  bulkRecomputeRunOutcomes: (runId: number, failedOnly: boolean) =>
    [
      "crm",
      "health",
      "recent-bulk-recomputes",
      "outcomes",
      runId,
      failedOnly,
    ] as const,
  healthAlertSettings: () => ["crm", "health", "alert-settings"] as const,
  myFollowups: (params?: Record<string, unknown>) =>
    ["crm", "tasks", "my-followups", params ?? {}] as const,
  customerHealthSavedViews: () =>
    ["crm", "customer-health", "saved-views"] as const,
};

/**
 * Helper to invalidate every key under the CRM namespace, used after
 * cross-cutting mutations (eg. lead conversion creates an account + deal,
 * which would otherwise need surgical invalidation across three keys).
 */
function invalidateAllCrm(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ["crm"] });
}

// ---------------------------------------------------------------------------
// Leads
// ---------------------------------------------------------------------------

export function useLeads(params?: CrmListParams, opts?: Partial<UseQueryOptions<Paginated<CrmLead>>>) {
  return useQuery<Paginated<CrmLead>>({
    queryKey: k.leads(params),
    queryFn: () => leadsApi.list(params),
    ...opts,
  });
}

export function useLead(id: number | null | undefined, opts?: Partial<UseQueryOptions<CrmLead>>) {
  return useQuery<CrmLead>({
    queryKey: k.lead(id ?? -1),
    queryFn: () => leadsApi.get(id!),
    enabled: !!id && id > 0,
    ...opts,
  });
}

export function useLeadActivities(id: number | null | undefined) {
  return useQuery<Paginated<CrmActivity>>({
    queryKey: k.leadActivities(id ?? -1),
    queryFn: () => leadsApi.activities(id!),
    enabled: !!id && id > 0,
  });
}

export function useCreateLead(opts?: UseMutationOptions<CrmLead, ApiError, Partial<CrmLead>>) {
  const qc = useQueryClient();
  return useMutation<CrmLead, ApiError, Partial<CrmLead>>({
    mutationFn: leadsApi.create,
    ...opts,
    onSuccess: (data, vars, onMutateResult, ctx) => {
      qc.invalidateQueries({ queryKey: ["crm", "leads"] });
      opts?.onSuccess?.(data, vars, onMutateResult, ctx);
    },
  });
}

export function useUpdateLead(opts?: UseMutationOptions<CrmLead, ApiError, { id: number; body: Partial<CrmLead> }>) {
  const qc = useQueryClient();
  return useMutation<CrmLead, ApiError, { id: number; body: Partial<CrmLead> }>({
    mutationFn: ({ id, body }) => leadsApi.update(id, body),
    ...opts,
    onSuccess: (data, vars, onMutateResult, ctx) => {
      qc.invalidateQueries({ queryKey: ["crm", "leads"] });
      qc.invalidateQueries({ queryKey: k.lead(vars.id) });
      opts?.onSuccess?.(data, vars, onMutateResult, ctx);
    },
  });
}

export function useDeleteLead(opts?: UseMutationOptions<{ ok: true }, ApiError, number>) {
  const qc = useQueryClient();
  return useMutation<{ ok: true }, ApiError, number>({
    mutationFn: leadsApi.remove,
    ...opts,
    onSuccess: (data, vars, onMutateResult, ctx) => {
      qc.invalidateQueries({ queryKey: ["crm", "leads"] });
      opts?.onSuccess?.(data, vars, onMutateResult, ctx);
    },
  });
}

export function useConvertLead(
  opts?: UseMutationOptions<{ accountId: number; dealId: number }, ApiError, { id: number; body?: Parameters<typeof leadsApi.convert>[1] }>,
) {
  const qc = useQueryClient();
  return useMutation<{ accountId: number; dealId: number }, ApiError, { id: number; body?: Parameters<typeof leadsApi.convert>[1] }>({
    mutationFn: ({ id, body }) => leadsApi.convert(id, body),
    ...opts,
    onSuccess: (data, vars, onMutateResult, ctx) => {
      invalidateAllCrm(qc);
      opts?.onSuccess?.(data, vars, onMutateResult, ctx);
    },
  });
}

export function useAssignLead(opts?: UseMutationOptions<CrmLead, ApiError, { id: number; userId: number }>) {
  const qc = useQueryClient();
  return useMutation<CrmLead, ApiError, { id: number; userId: number }>({
    mutationFn: ({ id, userId }) => leadsApi.assign(id, { userId }),
    ...opts,
    onSuccess: (data, vars, onMutateResult, ctx) => {
      qc.invalidateQueries({ queryKey: ["crm", "leads"] });
      qc.invalidateQueries({ queryKey: k.lead(vars.id) });
      opts?.onSuccess?.(data, vars, onMutateResult, ctx);
    },
  });
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export function useAccounts(params?: CrmListParams) {
  return useQuery<Paginated<CrmAccount>>({
    queryKey: k.accounts(params),
    queryFn: () => accountsApi.list(params),
  });
}

export function useAccount(id: number | null | undefined) {
  return useQuery<CrmAccount>({
    queryKey: k.account(id ?? -1),
    queryFn: () => accountsApi.get(id!),
    enabled: !!id && id > 0,
  });
}

export function useAccountContacts(id: number | null | undefined) {
  return useQuery<Paginated<CrmContact>>({
    queryKey: k.accountContacts(id ?? -1),
    queryFn: () => accountsApi.contacts(id!),
    enabled: !!id && id > 0,
  });
}

export function useAccountDeals(id: number | null | undefined) {
  return useQuery<Paginated<CrmDeal>>({
    queryKey: k.accountDeals(id ?? -1),
    queryFn: () => accountsApi.deals(id!),
    enabled: !!id && id > 0,
  });
}

export function useAccountActivities(id: number | null | undefined) {
  return useQuery<Paginated<CrmActivity>>({
    queryKey: k.accountActivities(id ?? -1),
    queryFn: () => accountsApi.activities(id!),
    enabled: !!id && id > 0,
  });
}

export function useAccountHealth(id: number | null | undefined) {
  return useQuery<CrmAccountHealth | null>({
    queryKey: k.accountHealth(id ?? -1),
    queryFn: () => accountsApi.health(id!),
    enabled: !!id && id > 0,
    /** Health endpoint may not yet be wired — never raise a toast. */
    retry: false,
  });
}

/**
 * On-demand health-score recompute. Triggers the AI scoring pipeline for
 * a single account and, on success, invalidates the cached snapshot so the
 * Account 360 health card re-renders with the fresh number. The endpoint
 * itself is gated to owners / org admins and rate-limited server-side.
 */
export type RecomputeAccountHealthResult = Awaited<
  ReturnType<typeof accountsApi.recomputeHealth>
>;

export function useRecomputeAccountHealth(
  opts?: UseMutationOptions<RecomputeAccountHealthResult, ApiError, number>,
) {
  const qc = useQueryClient();
  return useMutation<RecomputeAccountHealthResult, ApiError, number>({
    mutationFn: (id) => accountsApi.recomputeHealth(id),
    ...opts,
    onSuccess: (data, id, m, c) => {
      qc.invalidateQueries({ queryKey: k.accountHealth(id) });
      qc.invalidateQueries({ queryKey: ["crm", "account", id, "health", "history"] });
      qc.invalidateQueries({ queryKey: k.account(id) });
      opts?.onSuccess?.(data, id, m, c);
    },
  });
}

/**
 * Mute / unmute the owner-targeted renewal-slip alert for one account
 * (Task #1441). On success we invalidate the account-health snapshot so the
 * Account 360 card immediately reflects the new mute state (the card reads
 * `renewalAlertMuted` from that snapshot). Server restricts the toggle to the
 * account owner / org admin and returns 403 otherwise, surfaced as ApiError.
 */
export type MuteRenewalAlertResult = Awaited<
  ReturnType<typeof accountsApi.muteRenewalAlert>
>;

export function useSetRenewalAlertMute(
  opts?: UseMutationOptions<
    MuteRenewalAlertResult,
    ApiError,
    { id: number; muted: boolean }
  >,
) {
  const qc = useQueryClient();
  return useMutation<
    MuteRenewalAlertResult,
    ApiError,
    { id: number; muted: boolean }
  >({
    mutationFn: ({ id, muted }) =>
      muted ? accountsApi.muteRenewalAlert(id) : accountsApi.unmuteRenewalAlert(id),
    ...opts,
    onSuccess: (data, vars, m, c) => {
      qc.invalidateQueries({ queryKey: k.accountHealth(vars.id) });
      opts?.onSuccess?.(data, vars, m, c);
    },
  });
}

/**
 * Chronological "Recent recomputes" audit log for one account (newest
 * first). Drives the collapsible history panel under the Account 360
 * health card so customer-success leads can spot click-storms, AI
 * failures, or suspicious activity without dropping to the DB (Task #580).
 *
 * The mutation hook (`useRecomputeAccountHealth`) invalidates the
 * `accountHealth` key on success; we invalidate the history key from the
 * same mutation so a fresh manual recompute shows up on its own.
 */
export function useAccountHealthHistory(
  id: number | null | undefined,
  limit = 10,
  opts?: Partial<UseQueryOptions<{ entries: CrmAccountHealthHistoryEntry[] } | null, ApiError>>,
) {
  return useQuery<{ entries: CrmAccountHealthHistoryEntry[] } | null, ApiError>({
    queryKey: k.accountHealthHistory(id ?? -1, limit),
    queryFn: () => accountsApi.healthHistory(id!, limit),
    enabled: !!id && id > 0,
    // History endpoint may not yet be wired (older API server) - never raise a toast.
    retry: false,
    ...opts,
  });
}

/**
 * Admin-triggered bulk health-score recompute. Runs the same job as the
 * nightly scheduler but for the caller's org only, returning a tally of how
 * many accounts succeeded vs. failed. The endpoint is gated to org admins
 * and rate-limited to one run per 30 minutes per org server-side; the hook
 * just surfaces the result and invalidates every cached account/health
 * query so the rest of the CRM picks up fresh numbers.
 */
export type RecomputeAllAccountHealthResult = Awaited<
  ReturnType<typeof accountsApi.recomputeAllHealth>
>;

export function useRecomputeAllAccountHealth(
  opts?: UseMutationOptions<RecomputeAllAccountHealthResult, ApiError, void>,
) {
  const qc = useQueryClient();
  return useMutation<RecomputeAllAccountHealthResult, ApiError, void>({
    mutationFn: () => accountsApi.recomputeAllHealth(),
    ...opts,
    onSuccess: (data, vars, m, c) => {
      // Every account's health snapshot may have changed — invalidate the
      // whole CRM namespace rather than enumerate per-account keys we don't
      // know about on the client. The "last bulk recompute" summary is in
      // the same namespace so it picks up the fresh row automatically.
      invalidateAllCrm(qc);
      opts?.onSuccess?.(data, vars, m, c);
    },
  });
}

/**
 * Latest bulk health-score recompute summary for the caller's org. Drives
 * the "Last bulk recompute: <timestamp>, <ok>/<total> succeeded" line and
 * the disabled-until-next-window tooltip on the customer-success admin
 * card on /crm/reports (Task #586).
 *
 * Refetched once a minute while mounted so the lockout countdown stays
 * roughly accurate without the page needing to manage its own timer.
 */
export function useLastBulkAccountHealth(
  opts?: Partial<UseQueryOptions<LastBulkRecompute, ApiError>>,
) {
  return useQuery<LastBulkRecompute, ApiError>({
    queryKey: k.lastBulkRecompute(),
    queryFn: () => accountsApi.lastBulkRecompute(),
    refetchInterval: 60_000,
    ...opts,
  });
}

/**
 * Trailing window of bulk health-score recomputes for the caller's org,
 * newest first. Drives the "Recent recomputes" history list under the
 * customer-success admin card on /crm/reports — admins use it to spot
 * patterns the single "last run" line can't surface, e.g. "the nightly
 * job has been failing for three nights" (Task #617).
 *
 * The mutation hook (`useRecomputeAllAccountHealth`) invalidates the
 * whole `["crm"]` namespace on success, so a fresh manual recompute
 * automatically refreshes this list without a manual refetch wire-up.
 * We also poll once a minute so a nightly run that lands while the
 * page is open shows up on its own.
 */
/**
 * Task #698 — Most recent nightly `crm_health_recompute_runs` cleanup
 * audit row for the system. Drives the "Last cleanup" line on the
 * customer-success admin card on /crm/reports so operators can see at
 * a glance that the maintenance job is ticking and how much work it
 * did last time. Polled once a minute so a fresh nightly tick lands
 * without a manual refresh.
 */
export function useLastHealthRecomputeCleanup(
  opts?: Partial<
    UseQueryOptions<LastHealthRecomputeCleanup | null, ApiError>
  >,
) {
  return useQuery<LastHealthRecomputeCleanup | null, ApiError>({
    queryKey: k.lastHealthRecomputeCleanup(),
    queryFn: () => accountsApi.lastHealthRecomputeCleanup(),
    refetchInterval: 60_000,
    ...opts,
  });
}

export function useRecentBulkAccountHealthRuns(
  params: {
    limit?: number;
    offset?: number;
    from?: string | null;
    to?: string | null;
    failedOnly?: boolean;
    /**
     * Task #671 — restrict to nightly scheduler rows. Used by the
     * "Recent scheduled runs" sub-section on /crm/reports so admins
     * can see at a glance whether the nightly job has been ticking.
     */
    scheduledOnly?: boolean;
  } = {},
  opts?: Partial<
    UseQueryOptions<{ runs: BulkRecomputeRun[]; total: number }, ApiError>
  >,
) {
  const limit = params.limit ?? 10;
  const offset = params.offset ?? 0;
  const from = params.from ?? null;
  const to = params.to ?? null;
  const failedOnly = params.failedOnly ?? false;
  const scheduledOnly = params.scheduledOnly ?? false;
  return useQuery<{ runs: BulkRecomputeRun[]; total: number }, ApiError>({
    queryKey: k.recentBulkRecomputes({
      limit,
      offset,
      from,
      to,
      failedOnly,
      scheduledOnly,
    }),
    queryFn: () =>
      accountsApi.recentBulkRecomputes({
        limit,
        offset,
        from: from ?? undefined,
        to: to ?? undefined,
        failedOnly,
        scheduledOnly,
      }),
    refetchInterval: 60_000,
    ...opts,
  });
}

/**
 * Task #650 — per-account outcomes for one bulk recompute run. Drives
 * the drill-down panel under the /crm/reports "Recent recomputes"
 * list so admins can see *which* accounts failed in a given run
 * without dropping to application logs.
 *
 * Gated on `enabled` so the request doesn't fire until the admin
 * actually expands a row — most clicks never need this data. We pass
 * `failedOnly: true` by default because the drill-down panel is
 * failure-focused; a successful row with thousands of accounts would
 * otherwise ship the whole tally back just to be discarded.
 */
export function useBulkRecomputeRunOutcomes(
  runId: number,
  opts: {
    enabled?: boolean;
    failedOnly?: boolean;
  } = {},
) {
  const failedOnly = opts.failedOnly ?? true;
  return useQuery<
    { outcomes: BulkRecomputeRunAccountOutcome[] },
    ApiError
  >({
    queryKey: k.bulkRecomputeRunOutcomes(runId, failedOnly),
    queryFn: () => accountsApi.bulkRecomputeRunOutcomes(runId, failedOnly),
    enabled: opts.enabled ?? true,
  });
}

/**
 * Task #640 — read the nightly health-score alert thresholds for the
 * caller's org (per-org overrides + resolved effective values + defaults).
 * Powers the "Alert thresholds" settings card on /crm/reports.
 */
export function useHealthAlertSettings(
  opts?: Partial<UseQueryOptions<HealthAlertSettings, ApiError>>,
) {
  return useQuery<HealthAlertSettings, ApiError>({
    queryKey: k.healthAlertSettings(),
    queryFn: () => healthAlertSettingsApi.get(),
    ...opts,
  });
}

/**
 * Task #640 — save per-org alert threshold overrides. Either field may
 * be `null` to clear the override and fall back to env/default. The
 * mutation invalidates the settings query so the card re-renders with
 * the fresh effective + override values.
 */
export function useSaveHealthAlertSettings(
  opts?: UseMutationOptions<
    HealthAlertSettings,
    ApiError,
    { staleHours: number | null; failureRatioPct: number | null }
  >,
) {
  const qc = useQueryClient();
  return useMutation<
    HealthAlertSettings,
    ApiError,
    { staleHours: number | null; failureRatioPct: number | null }
  >({
    mutationFn: (body) => healthAlertSettingsApi.save(body),
    ...opts,
    onSuccess: (data, vars, m, c) => {
      qc.invalidateQueries({ queryKey: k.healthAlertSettings() });
      opts?.onSuccess?.(data, vars, m, c);
    },
  });
}

export function useCreateAccount(opts?: UseMutationOptions<CrmAccount, ApiError, Partial<CrmAccount>>) {
  const qc = useQueryClient();
  return useMutation<CrmAccount, ApiError, Partial<CrmAccount>>({
    mutationFn: accountsApi.create,
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "accounts"] });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useUpdateAccount(opts?: UseMutationOptions<CrmAccount, ApiError, { id: number; body: Partial<CrmAccount> }>) {
  const qc = useQueryClient();
  return useMutation<CrmAccount, ApiError, { id: number; body: Partial<CrmAccount> }>({
    mutationFn: ({ id, body }) => accountsApi.update(id, body),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "accounts"] });
      qc.invalidateQueries({ queryKey: k.account(v.id) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

export function useContacts(params?: CrmListParams) {
  return useQuery<Paginated<CrmContact>>({
    queryKey: k.contacts(params),
    queryFn: () => contactsApi.list(params),
  });
}

export function useCreateContact(opts?: UseMutationOptions<CrmContact, ApiError, Partial<CrmContact>>) {
  const qc = useQueryClient();
  return useMutation<CrmContact, ApiError, Partial<CrmContact>>({
    mutationFn: contactsApi.create,
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "contacts"] });
      if (v.accountId) qc.invalidateQueries({ queryKey: k.accountContacts(v.accountId) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

// ---------------------------------------------------------------------------
// Deals
// ---------------------------------------------------------------------------

export function useDeals(
  params?: CrmListParams,
  opts?: Partial<UseQueryOptions<Paginated<CrmDeal>>>,
) {
  return useQuery<Paginated<CrmDeal>>({
    queryKey: k.deals(params),
    queryFn: () => dealsApi.list(params),
    ...opts,
  });
}

export function useDeal(id: number | null | undefined) {
  return useQuery<CrmDeal>({
    queryKey: k.deal(id ?? -1),
    queryFn: () => dealsApi.get(id!),
    enabled: !!id && id > 0,
  });
}

export function useCreateDeal(opts?: UseMutationOptions<CrmDeal, ApiError, Partial<CrmDeal>>) {
  const qc = useQueryClient();
  return useMutation<CrmDeal, ApiError, Partial<CrmDeal>>({
    mutationFn: dealsApi.create,
    ...opts,
    onSuccess: (d, v, m, c) => {
      invalidateAllCrm(qc);
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useUpdateDeal(opts?: UseMutationOptions<CrmDeal, ApiError, { id: number; body: Partial<CrmDeal> }>) {
  const qc = useQueryClient();
  return useMutation<CrmDeal, ApiError, { id: number; body: Partial<CrmDeal> }>({
    mutationFn: ({ id, body }) => dealsApi.update(id, body),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "deals"] });
      qc.invalidateQueries({ queryKey: k.deal(v.id) });
      qc.invalidateQueries({ queryKey: ["crm", "pipeline"] });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

/**
 * Drag-and-drop on the kanban calls THIS hook, never `useUpdateDeal`.
 * The dedicated stage-change endpoint owns the history insert,
 * weighted-value recompute, and optional auto-task creation.
 */
export function useChangeDealStage(
  opts?: UseMutationOptions<CrmDeal, ApiError, { id: number; stageId: number; reason?: string }>,
) {
  const qc = useQueryClient();
  return useMutation<CrmDeal, ApiError, { id: number; stageId: number; reason?: string }>({
    mutationFn: ({ id, stageId, reason }) => dealsApi.changeStage(id, { stageId, reason }),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "deals"] });
      qc.invalidateQueries({ queryKey: k.deal(v.id) });
      qc.invalidateQueries({ queryKey: ["crm", "pipeline"] });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useMarkDealWon(
  opts?: UseMutationOptions<CrmDeal, ApiError, { id: number; closeDate?: string; note?: string }>,
) {
  const qc = useQueryClient();
  return useMutation<CrmDeal, ApiError, { id: number; closeDate?: string; note?: string }>({
    mutationFn: ({ id, ...body }) => dealsApi.markWon(id, body),
    ...opts,
    onSuccess: (d, v, m, c) => {
      invalidateAllCrm(qc);
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useMarkDealLost(
  opts?: UseMutationOptions<CrmDeal, ApiError, { id: number; reason?: string; note?: string }>,
) {
  const qc = useQueryClient();
  return useMutation<CrmDeal, ApiError, { id: number; reason?: string; note?: string }>({
    mutationFn: ({ id, ...body }) => dealsApi.markLost(id, body),
    ...opts,
    onSuccess: (d, v, m, c) => {
      invalidateAllCrm(qc);
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

// ---------------------------------------------------------------------------
// Pipelines
// ---------------------------------------------------------------------------

export function usePipelines() {
  return useQuery<{ rows: CrmPipeline[] }>({
    queryKey: k.pipelines(),
    queryFn: () => pipelinesApi.list(),
  });
}

export function usePipeline(id: number | null | undefined) {
  return useQuery<CrmPipeline>({
    queryKey: k.pipeline(id ?? -1),
    queryFn: () => pipelinesApi.get(id!),
    enabled: !!id && id > 0,
  });
}

export function usePipelineKanban(
  id: number | null | undefined,
  opts?: { enabled?: boolean },
) {
  return useQuery<{ pipeline: CrmPipeline; stages: (CrmPipelineStage & { deals: CrmDeal[] })[] }>({
    queryKey: k.pipelineKanban(id ?? -1),
    queryFn: () => pipelinesApi.kanban(id!),
    enabled: !!id && id > 0 && (opts?.enabled ?? true),
  });
}

/**
 * Convenience alias used by `/crm/deals` so the page can opt the kanban
 * query in/out of fetching when the user is on the list view.
 */
export const useDealKanban = usePipelineKanban;

export function useCreatePipeline(opts?: UseMutationOptions<CrmPipeline, ApiError, Partial<CrmPipeline>>) {
  const qc = useQueryClient();
  return useMutation<CrmPipeline, ApiError, Partial<CrmPipeline>>({
    mutationFn: pipelinesApi.create,
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "pipelines"] });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useCreatePipelineStage(
  opts?: UseMutationOptions<CrmPipelineStage, ApiError, { pipelineId: number; body: Partial<CrmPipelineStage> }>,
) {
  const qc = useQueryClient();
  return useMutation<CrmPipelineStage, ApiError, { pipelineId: number; body: Partial<CrmPipelineStage> }>({
    mutationFn: ({ pipelineId, body }) => pipelinesApi.createStage(pipelineId, body),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "pipeline"] });
      qc.invalidateQueries({ queryKey: ["crm", "pipelines"] });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

// ---------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------

export function useCampaigns(params?: CrmListParams) {
  return useQuery<Paginated<CrmCampaign>>({
    queryKey: k.campaigns(params),
    queryFn: () => campaignsApi.list(params),
  });
}

export function useCampaign(id: number | null | undefined) {
  return useQuery<CrmCampaign>({
    queryKey: k.campaign(id ?? -1),
    queryFn: () => campaignsApi.get(id!),
    enabled: !!id && id > 0,
  });
}

export function useCampaignRecipients(id: number | null | undefined) {
  return useQuery<Paginated<CrmCampaignRecipient>>({
    queryKey: k.campaignRecipients(id ?? -1),
    queryFn: () => campaignsApi.recipients(id!),
    enabled: !!id && id > 0,
  });
}

export function useCreateCampaign(opts?: UseMutationOptions<CrmCampaign, ApiError, Partial<CrmCampaign>>) {
  const qc = useQueryClient();
  return useMutation<CrmCampaign, ApiError, Partial<CrmCampaign>>({
    mutationFn: campaignsApi.create,
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "campaigns"] });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useUpdateCampaign(opts?: UseMutationOptions<CrmCampaign, ApiError, { id: number; body: Partial<CrmCampaign> }>) {
  const qc = useQueryClient();
  return useMutation<CrmCampaign, ApiError, { id: number; body: Partial<CrmCampaign> }>({
    mutationFn: ({ id, body }) => campaignsApi.update(id, body),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "campaigns"] });
      qc.invalidateQueries({ queryKey: k.campaign(v.id) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useLaunchCampaign(opts?: UseMutationOptions<CrmCampaign, ApiError, number>) {
  const qc = useQueryClient();
  return useMutation<CrmCampaign, ApiError, number>({
    mutationFn: campaignsApi.launch,
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "campaigns"] });
      qc.invalidateQueries({ queryKey: k.campaign(v) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function usePauseCampaign(opts?: UseMutationOptions<CrmCampaign, ApiError, number>) {
  const qc = useQueryClient();
  return useMutation<CrmCampaign, ApiError, number>({
    mutationFn: campaignsApi.pause,
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "campaigns"] });
      qc.invalidateQueries({ queryKey: k.campaign(v) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

// ---------------------------------------------------------------------------
// Proposals
// ---------------------------------------------------------------------------

export function useProposals(params?: CrmListParams) {
  return useQuery<Paginated<CrmProposal>>({
    queryKey: k.proposals(params),
    queryFn: () => proposalsApi.list(params),
  });
}

export function useProposal(id: number | null | undefined) {
  return useQuery<CrmProposal>({
    queryKey: k.proposal(id ?? -1),
    queryFn: () => proposalsApi.get(id!),
    enabled: !!id && id > 0,
  });
}

export function useCreateProposal(opts?: UseMutationOptions<CrmProposal, ApiError, Partial<CrmProposal>>) {
  const qc = useQueryClient();
  return useMutation<CrmProposal, ApiError, Partial<CrmProposal>>({
    mutationFn: proposalsApi.create,
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "proposals"] });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useUpdateProposal(opts?: UseMutationOptions<CrmProposal, ApiError, { id: number; body: Partial<CrmProposal> }>) {
  const qc = useQueryClient();
  return useMutation<CrmProposal, ApiError, { id: number; body: Partial<CrmProposal> }>({
    mutationFn: ({ id, body }) => proposalsApi.update(id, body),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "proposals"] });
      qc.invalidateQueries({ queryKey: k.proposal(v.id) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useSendProposal(opts?: UseMutationOptions<CrmProposal, ApiError, { id: number; email?: string; message?: string }>) {
  const qc = useQueryClient();
  return useMutation<CrmProposal, ApiError, { id: number; email?: string; message?: string }>({
    mutationFn: ({ id, email, message }) => proposalsApi.send(id, { email, message }),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "proposals"] });
      qc.invalidateQueries({ queryKey: k.proposal(v.id) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useAcceptProposal(opts?: UseMutationOptions<CrmProposal, ApiError, number>) {
  const qc = useQueryClient();
  return useMutation<CrmProposal, ApiError, number>({
    mutationFn: (id) => proposalsApi.accept(id),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "proposals"] });
      qc.invalidateQueries({ queryKey: k.proposal(v) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useRejectProposal(opts?: UseMutationOptions<CrmProposal, ApiError, { id: number; reason?: string }>) {
  const qc = useQueryClient();
  return useMutation<CrmProposal, ApiError, { id: number; reason?: string }>({
    mutationFn: ({ id, reason }) => proposalsApi.reject(id, { reason }),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "proposals"] });
      qc.invalidateQueries({ queryKey: k.proposal(v.id) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

export function useOnboardings(params?: CrmListParams) {
  return useQuery<Paginated<CrmOnboarding>>({
    queryKey: k.onboardings(params),
    queryFn: () => onboardingApi.list(params),
  });
}

export function useCreateOnboarding(opts?: UseMutationOptions<CrmOnboarding, ApiError, Partial<CrmOnboarding>>) {
  const qc = useQueryClient();
  return useMutation<CrmOnboarding, ApiError, Partial<CrmOnboarding>>({
    mutationFn: onboardingApi.create,
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "onboardings"] });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useUpdateOnboarding(opts?: UseMutationOptions<CrmOnboarding, ApiError, { id: number; body: Partial<CrmOnboarding> }>) {
  const qc = useQueryClient();
  return useMutation<CrmOnboarding, ApiError, { id: number; body: Partial<CrmOnboarding> }>({
    mutationFn: ({ id, body }) => onboardingApi.update(id, body),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "onboardings"] });
      qc.invalidateQueries({ queryKey: k.onboarding(v.id) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useOnboarding(id: number | null | undefined) {
  return useQuery<CrmOnboarding>({
    queryKey: k.onboarding(id ?? -1),
    queryFn: () => onboardingApi.get(id!),
    enabled: !!id && id > 0,
  });
}

export function useOnboardingTasks(id: number | null | undefined) {
  return useQuery<{ rows: CrmOnboardingTask[] }>({
    queryKey: k.onboardingTasks(id ?? -1),
    queryFn: () => onboardingApi.tasks(id!),
    enabled: !!id && id > 0,
  });
}

export function useUpdateOnboardingTask(
  opts?: UseMutationOptions<CrmOnboardingTask, ApiError, { onboardingId: number; taskId: number; body: Partial<CrmOnboardingTask> }>,
) {
  const qc = useQueryClient();
  return useMutation<CrmOnboardingTask, ApiError, { onboardingId: number; taskId: number; body: Partial<CrmOnboardingTask> }>({
    mutationFn: ({ onboardingId, taskId, body }) => onboardingApi.updateTask(onboardingId, taskId, body),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: k.onboardingTasks(v.onboardingId) });
      qc.invalidateQueries({ queryKey: k.onboarding(v.onboardingId) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

// ---------------------------------------------------------------------------
// Partners
// ---------------------------------------------------------------------------

export function usePartners(params?: CrmListParams) {
  return useQuery<Paginated<CrmPartner>>({
    queryKey: k.partners(params),
    queryFn: () => partnersApi.list(params),
  });
}

export function useCreatePartner(opts?: UseMutationOptions<CrmPartner, ApiError, Partial<CrmPartner>>) {
  const qc = useQueryClient();
  return useMutation<CrmPartner, ApiError, Partial<CrmPartner>>({
    mutationFn: partnersApi.create,
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "partners"] });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function useUpdatePartner(opts?: UseMutationOptions<CrmPartner, ApiError, { id: number; body: Partial<CrmPartner> }>) {
  const qc = useQueryClient();
  return useMutation<CrmPartner, ApiError, { id: number; body: Partial<CrmPartner> }>({
    mutationFn: ({ id, body }) => partnersApi.update(id, body),
    ...opts,
    onSuccess: (d, v, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "partners"] });
      qc.invalidateQueries({ queryKey: k.partner(v.id) });
      opts?.onSuccess?.(d, v, m, c);
    },
  });
}

export function usePartner(id: number | null | undefined) {
  return useQuery<CrmPartner>({
    queryKey: k.partner(id ?? -1),
    queryFn: () => partnersApi.get(id!),
    enabled: !!id && id > 0,
  });
}

export function usePartnerReferrals(id: number | null | undefined) {
  return useQuery<Paginated<CrmPartnerReferral>>({
    queryKey: k.partnerReferrals(id ?? -1),
    queryFn: () => partnersApi.referrals(id!),
    enabled: !!id && id > 0,
  });
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export function useReports() {
  return useQuery<{ rows: CrmReportSummary[] }>({
    queryKey: k.reports(),
    queryFn: () => reportsApi.list(),
  });
}

export function useForecast(params?: { period?: string }) {
  return useQuery<CrmForecast>({
    queryKey: ["crm", "reports", "forecast", params ?? {}] as const,
    queryFn: () => reportsApi.forecast(params),
    /** Forecast endpoint may not yet be wired — never raise a toast. */
    retry: false,
  });
}

// ---------------------------------------------------------------------------
// Customer health & follow-ups (Task #557)
// ---------------------------------------------------------------------------

/**
 * Paginated feed of accounts with their latest health snapshot and a
 * trailing history series for the inline sparkline. The server applies
 * branch scoping, so the same hook is safe for HQ admins and branch
 * users alike.
 */
export function useCustomerHealth(
  params?: {
    search?: string;
    risk?: string;
    grade?: string;
    limit?: number;
    offset?: number;
    historyLimit?: number;
    /**
     * Trailing per-dimension snapshots returned for each row's
     * `subScoreHistory` arrays (the inline mini-trend sparklines on
     * the expanded row, Task #620). Capped server-side at 26 so a
     * CSM-picked window of 4 / 8 / 12 weeks (Task #672) is always
     * honored while a hand-crafted URL can't force an unbounded scan.
     */
    subScoreHistoryLimit?: number;
    /**
     * Optional server-side sort key. Currently the only non-default value
     * is `"biggestDrop"`, which orders accounts by the size of their
     * largest week-over-week sub-score drop so the table's
     * "Biggest weekly change" column can act as a triage view.
     */
    sort?: "biggestDrop";
    /** Direction for `sort` (default `"desc"` — biggest drops first). */
    order?: "asc" | "desc";
    /**
     * Restrict the result to accounts whose biggest weekly sub-score drop
     * is at least this many points. Used by the "Drops of ≥ N pts" chip.
     */
    minDrop?: number;
  },
) {
  return useQuery<Paginated<CrmCustomerHealthRow>>({
    queryKey: k.customerHealth(params),
    queryFn: () => customerHealthApi.list(params),
    /** Snapshots may not yet exist on a fresh org — fail soft. */
    retry: false,
  });
}

/**
 * Per-user named filter views for the Customer Health page (Task #718).
 * Returns the user's saved views plus the server-enforced limits so the
 * UI can disable the "Save" button at the cap. The list is sorted by
 * name; pages can render it verbatim.
 */
export function useCustomerHealthSavedViews() {
  return useQuery<{
    rows: CrmCustomerHealthSavedView[];
    limits: CrmCustomerHealthSavedViewLimits;
  }>({
    queryKey: k.customerHealthSavedViews(),
    queryFn: () => customerHealthSavedViewsApi.list(),
    /** Fresh users have no rows — never raise a toast. */
    retry: false,
  });
}

export function useCreateCustomerHealthSavedView(
  opts?: UseMutationOptions<
    { view: CrmCustomerHealthSavedView },
    ApiError,
    { name: string; filterQuery: string }
  >,
) {
  const qc = useQueryClient();
  return useMutation<
    { view: CrmCustomerHealthSavedView },
    ApiError,
    { name: string; filterQuery: string }
  >({
    mutationFn: (body) => customerHealthSavedViewsApi.create(body),
    ...opts,
    onSuccess: (data, vars, m, c) => {
      qc.invalidateQueries({ queryKey: k.customerHealthSavedViews() });
      opts?.onSuccess?.(data, vars, m, c);
    },
  });
}

export function useUpdateCustomerHealthSavedView(
  opts?: UseMutationOptions<
    { view: CrmCustomerHealthSavedView },
    ApiError,
    { id: number; name?: string; filterQuery?: string }
  >,
) {
  const qc = useQueryClient();
  return useMutation<
    { view: CrmCustomerHealthSavedView },
    ApiError,
    { id: number; name?: string; filterQuery?: string }
  >({
    mutationFn: ({ id, ...body }) =>
      customerHealthSavedViewsApi.update(id, body),
    ...opts,
    onSuccess: (data, vars, m, c) => {
      qc.invalidateQueries({ queryKey: k.customerHealthSavedViews() });
      opts?.onSuccess?.(data, vars, m, c);
    },
  });
}

export function useDeleteCustomerHealthSavedView(
  opts?: UseMutationOptions<{ ok: true }, ApiError, { id: number }>,
) {
  const qc = useQueryClient();
  return useMutation<{ ok: true }, ApiError, { id: number }>({
    mutationFn: ({ id }) => customerHealthSavedViewsApi.remove(id),
    ...opts,
    onSuccess: (data, vars, m, c) => {
      qc.invalidateQueries({ queryKey: k.customerHealthSavedViews() });
      opts?.onSuccess?.(data, vars, m, c);
    },
  });
}

/**
 * Surfaces the current user's overdue follow-ups (and optionally
 * upcoming pending tasks) for the dashboard widget. Refetches on focus
 * so the badge stays fresh after the daily scheduler runs.
 */
export function useMyFollowups(params?: {
  include?: "overdue" | "upcoming" | "all";
  lookaheadDays?: number;
  limit?: number;
  offset?: number;
}) {
  return useQuery<Paginated<CrmFollowupTask>>({
    queryKey: k.myFollowups(params),
    queryFn: () => tasksApi.myFollowups(params),
    refetchOnWindowFocus: true,
    /** Tasks endpoint may be empty for fresh orgs — never raise a toast. */
    retry: false,
  });
}

/**
 * Mark a follow-up complete from the widget. Invalidates every cached
 * variant of the follow-ups list so the row disappears immediately, and
 * any open Account 360 / pipeline views that show the task refresh on
 * their next render.
 */
export function useCompleteTask(
  opts?: UseMutationOptions<
    { ok: true; id: number; status: string },
    ApiError,
    { id: number; notes?: string }
  >,
) {
  const qc = useQueryClient();
  return useMutation<
    { ok: true; id: number; status: string },
    ApiError,
    { id: number; notes?: string }
  >({
    mutationFn: ({ id, notes }) => tasksApi.complete(id, notes ? { notes } : undefined),
    ...opts,
    onSuccess: (data, vars, m, c) => {
      qc.invalidateQueries({ queryKey: ["crm", "tasks"] });
      qc.invalidateQueries({ queryKey: ["crm", "account"] });
      qc.invalidateQueries({ queryKey: ["crm", "deal"] });
      opts?.onSuccess?.(data, vars, m, c);
    },
  });
}
