/**
 * Account 360 customer-health slot.
 *
 * Wires the placeholder slot reserved by Task #555 to the real customer
 * success / health module:
 *   - Pulls the latest snapshot from `GET /api/crm/accounts/:id/health`
 *     via `useAccountHealth`.
 *   - Renders composite score + grade, churn-risk badge, trend indicator,
 *     the four sub-score "drivers" (usage / payment / support / engagement)
 *     plus NPS and the AI summary when present.
 *
 * Permission gating
 * -----------------
 * - The slot is hidden entirely when the caller lacks the
 *   `crm:crm_accounts:health:view` permission.
 * - The slot is hidden when the health endpoint is missing or returns no
 *   snapshot — that's how an org without the customer-success module
 *   deployed sees the page.  We never raise a toast (the underlying hook
 *   already opts out of retries), so a disabled module simply renders as
 *   if the slot were never there.
 *
 * Parents that need to know whether the slot will render (so they can
 * widen the surrounding grid column) should call `useAccountHealthSlot`
 * — the React-Query cache dedupes the second subscription.
 */
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
  HeartPulse,
  TrendingUp,
  TrendingDown,
  Minus,
  AlertTriangle,
  Sparkles,
  CalendarClock,
  RefreshCw,
  ChevronDown,
  History,
  User as UserIcon,
  Clock,
  Bell,
  BellOff,
} from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { usePermission } from "@/hooks/usePermission";
import { useToast } from "@/hooks/use-toast";
import {
  useAccountHealth,
  useAccountHealthHistory,
  useRecomputeAccountHealth,
  useSetRenewalAlertMute,
} from "@/lib/crm/hooks";
import type {
  CrmAccountHealth,
  CrmAccountHealthHistoryEntry,
  CrmContractSummary,
} from "@/lib/crm/api";
import { formatDate, formatRelativeDays, formatMoney } from "./shared";
import { formatDistanceToNowStrict } from "date-fns";
import { useEffect, useMemo, useState } from "react";
import {
  formatCountdownClock,
  formatRetryAfterCopy,
} from "../cooldownClock";

/**
 * Cross-user cooldown window (seconds) between manual health-score
 * recomputes for the same account. Mirrors the server default in
 * `getManualRefreshCooldownSeconds()` — if ops tightens or loosens the
 * server-side env var, the UI guard will still err on the safe side
 * (the server will return a 429 with the real remaining window, which we
 * surface in the toast).
 */
export const HEALTH_REFRESH_COOLDOWN_SECONDS = 60;

// ---------------------------------------------------------------------------
// Visibility gate (shared by the slot itself and Account 360's grid).
// ---------------------------------------------------------------------------

export interface AccountHealthSlot {
  /** True only when permission allows AND the API returned a snapshot. */
  visible: boolean;
  /** True while we're still resolving permission/data — keep layout stable. */
  isLoading: boolean;
  /** True when the user has permission to see customer-success data. */
  hasPermission: boolean;
  /**
   * True when the user has the write permission required to manually
   * recompute the snapshot (the in-card "Refresh" button). View-only
   * users see the snapshot but not the button.
   */
  canRecompute: boolean;
  /** The snapshot, when one is available. */
  data: CrmAccountHealth | null | undefined;
}

/**
 * Resolves whether the customer-health slot should appear for the current
 * user + account.  React-Query dedupes calls under the same key, so it's
 * safe for both the parent layout and the slot itself to subscribe.
 *
 * The slot exposes `canRecompute` separately so the in-card "Refresh"
 * button can be hidden from view-only users without affecting visibility
 * of the snapshot itself. The recompute endpoint additionally enforces
 * owner / org-admin gating server-side, so this is a pure UX hint — the
 * server is still the authority.
 */
export function useAccountHealthSlot(accountId: number): AccountHealthSlot {
  const { can } = usePermission();
  const hasPermission = can("crm", "view", "crm_accounts", "health");
  const canRecompute = can("crm", "edit", "crm_accounts", "health");
  const query = useAccountHealth(hasPermission ? accountId : null);

  const data = query.data ?? null;
  // Hide the slot if the module is disabled (404 / 403 / null payload).
  // We never surface the error to the user — the slot just disappears.
  const visible = hasPermission && !query.isError && data !== null;
  return {
    visible,
    isLoading: hasPermission && query.isLoading,
    hasPermission,
    canRecompute,
    data,
  };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function HealthSlot({ accountId }: { accountId: number }) {
  const slot = useAccountHealthSlot(accountId);
  const { toast } = useToast();
  // 429 responses include the cooldown deadline; stash it locally so
  // this button updates immediately rather than waiting for the cached
  // `lastManualRefreshAt` to round-trip back. Cleared on success
  // (Task #705 — same pattern as the bulk recompute admin card on
  // /crm/reports from Task #656).
  const [serverNextAvailableAt, setServerNextAvailableAt] = useState<
    string | null
  >(null);
  // Reset the server-driven cooldown whenever the slot is rendered for a
  // different account — a 429 captured for account #42 should not bleed
  // into account #43 if the parent reuses this component instance
  // (defensive; today's parents always remount).
  useEffect(() => {
    setServerNextAvailableAt(null);
  }, [accountId]);
  // The recompute mutation lives at the slot level so the disabled state
  // travels with the button. The endpoint itself enforces owner / admin
  // gating + per-(user, account) rate limiting + the cross-user cooldown
  // (Task #581); we just surface the result.
  const recompute = useRecomputeAccountHealth({
    onSuccess: (data) => {
      setServerNextAvailableAt(null);
      const score = data.compositeScore;
      toast({
        title: "Health score refreshed",
        description:
          data.source === "skipped"
            ? "Account is not linked to an HMIS org, so there's nothing to score."
            : score === null
            ? "Recompute finished."
            : `Latest score: ${score}${data.scoreGrade ? ` (${data.scoreGrade})` : ""}.`,
      });
    },
    onError: (err) => {
      const nextAt =
        err.status === 429 ? err.body?.nextAvailableAt ?? null : null;
      if (nextAt) setServerNextAvailableAt(nextAt);
      const baseMessage = err.body?.error ?? err.message;
      const description = nextAt
        ? `${baseMessage} ${formatRetryAfterCopy(nextAt)}`
        : baseMessage;
      toast({
        variant: "destructive",
        title: "Couldn't refresh health score",
        description,
      });
    },
  });

  // Per-account mute toggle for the owner-targeted renewal-slip alert
  // (Task #1441). Lives at the slot level so the pill's toggle reflects the
  // pending state. The server restricts the toggle to the account owner /
  // org admin; we only render it when `renewalAlertCanMute` is true, so a
  // read-only viewer never sees a button that would 403.
  const renewalMute = useSetRenewalAlertMute({
    onSuccess: (data) => {
      toast({
        title: data.muted
          ? "Renewal alerts muted"
          : "Renewal alerts unmuted",
        description: data.muted
          ? "You won't be notified again about this account's renewal slipping."
          : "You'll be notified again when this account's renewal slips.",
      });
    },
    onError: (err) => {
      toast({
        variant: "destructive",
        title: "Couldn't update renewal alerts",
        description: err.body?.error ?? err.message,
      });
    },
  });

  // Cross-user refresh cooldown (Task #581). When *anyone* on the org
  // clicked Refresh in the last `HEALTH_REFRESH_COOLDOWN_SECONDS`, disable
  // this button and show a tooltip explaining why. The server enforces the
  // same cooldown as a 429, so this is purely a UX hint that re-enables
  // automatically the moment the window elapses.
  const cooldown = useRefreshCooldown(
    slot.data?.lastManualRefreshAt ?? null,
    HEALTH_REFRESH_COOLDOWN_SECONDS,
  );
  // Server-driven cooldown from a 429 body. Takes precedence whenever it
  // outlasts the cached cross-user cooldown — e.g. a sibling tab fired
  // the recompute and the snapshot hasn't refetched yet, so the cached
  // `lastManualRefreshAt` is still stale (Task #705).
  const serverCooldown = useDeadlineCountdown(serverNextAvailableAt);
  // Use whichever window outlasts the other so the button stays disabled
  // until *both* server and client guards have elapsed.
  const remainingSeconds = Math.max(
    cooldown.remainingSeconds,
    serverCooldown.remainingSeconds,
  );
  const cooldownActive = remainingSeconds > 0;
  const cooldownClock = cooldownActive
    ? formatCountdownClock(remainingSeconds * 1000)
    : null;

  // Permission denied — render nothing so the parent grid collapses.
  if (!slot.hasPermission) return null;

  // Loading — keep layout stable with a skeleton card.
  if (slot.isLoading) {
    return (
      <Card data-testid="account-health-slot">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <HeartPulse className="h-4 w-4 text-rose-500" />
            Customer health
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2.5" data-testid="health-slot-loading">
          <Skeleton className="h-8 w-24" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-2/3" />
        </CardContent>
      </Card>
    );
  }

  // No data / module disabled — hide entirely.
  if (!slot.visible || !slot.data) return null;

  const h = slot.data;
  const score = pickScore(h);
  const grade = h.scoreGrade ?? h.healthGrade ?? null;
  const risk = h.churnRisk ?? h.riskLevel ?? null;
  const trend = h.trend ?? null;
  const drivers = buildDrivers(h);

  return (
    <Card data-testid="account-health-slot">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2">
            <HeartPulse className="h-4 w-4 text-rose-500" />
            Customer health
          </span>
          <span className="flex items-center gap-2">
            {risk && <RiskBadge risk={risk} />}
            {slot.canRecompute && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-xs font-medium"
                onClick={() => recompute.mutate(accountId)}
                disabled={recompute.isPending || cooldownActive}
                data-testid="health-slot-refresh"
                data-cooldown-remaining={
                  cooldownActive ? remainingSeconds : undefined
                }
                title={
                  cooldownActive && cooldownClock !== null
                    ? buildCooldownTooltip(
                        h.lastManualRefreshByName ?? null,
                        cooldown.elapsedSeconds,
                        remainingSeconds,
                        cooldownClock,
                      )
                    : "Recompute the health score for this account"
                }
                aria-label={
                  cooldownActive && cooldownClock !== null
                    ? `Refresh health score (available in ${cooldownClock})`
                    : "Refresh health score"
                }
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${recompute.isPending ? "animate-spin" : ""}`}
                />
                {recompute.isPending
                  ? "Refreshing…"
                  : cooldownActive && cooldownClock !== null
                  ? `Available in ${cooldownClock}`
                  : "Refresh"}
              </Button>
            )}
          </span>
        </CardTitle>
        {h.computedAt && (
          <CardDescription className="text-xs" data-testid="health-slot-computed-at">
            Updated {formatDate(h.computedAt)}
          </CardDescription>
        )}
        {/*
          Manual-refresh attribution (Task #569) — when one rep on a
          shared account just clicked Refresh, this lets the next rep see
          who did it and how long ago, so they don't redundantly burn
          another AI recompute on top.
        */}
        {h.lastManualRefreshAt && (
          <CardDescription
            className="text-xs"
            data-testid="health-slot-last-manual-refresh"
            title={new Date(h.lastManualRefreshAt).toLocaleString()}
          >
            Refreshed {formatRelativeAgo(h.lastManualRefreshAt)}
            {h.lastManualRefreshByName ? ` by ${h.lastManualRefreshByName}` : ""}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-end justify-between gap-3">
          <div>
            <div className="flex items-baseline gap-2">
              <span
                className={`text-3xl font-semibold leading-none ${scoreColor(score)}`}
                data-testid="health-slot-score"
              >
                {score === null ? "—" : score}
              </span>
              {grade && (
                <span
                  className="text-sm font-medium text-muted-foreground"
                  data-testid="health-slot-grade"
                >
                  {grade}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">Composite score</p>
          </div>
          {trend && <TrendBadge trend={trend} />}
        </div>

        {drivers.length > 0 && (
          <div className="space-y-2" data-testid="health-slot-drivers">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Key drivers
            </p>
            <ul className="space-y-1.5">
              {drivers.map((d) => (
                <li
                  key={d.key}
                  className="flex items-center gap-2 text-xs"
                  data-testid={`health-driver-${d.key}`}
                >
                  <span className="w-20 shrink-0 text-muted-foreground">{d.label}</span>
                  <Progress
                    value={d.value ?? 0}
                    className="h-1.5 flex-1"
                    aria-label={`${d.label} score`}
                  />
                  <span className="w-8 text-right tabular-nums">
                    {d.value === null ? "—" : d.value}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {(h.renewalDate || h.renewalStatus || (h.secondaryContracts?.length ?? 0) > 0) && (
          <RenewalBlock
            renewalDate={h.renewalDate ?? null}
            renewalStatus={h.renewalStatus ?? null}
            renewalAlertMuted={h.renewalAlertMuted ?? false}
            renewalAlertCanMute={h.renewalAlertCanMute ?? false}
            onToggleMute={() =>
              renewalMute.mutate({ id: accountId, muted: !h.renewalAlertMuted })
            }
            mutePending={renewalMute.isPending}
            secondaryContracts={h.secondaryContracts ?? []}
          />
        )}

        {h.upsellOpportunity && h.upsellModules && h.upsellModules.length > 0 && (
          <div
            className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-900 dark:border-emerald-900/40 dark:bg-emerald-950/30 dark:text-emerald-200"
            data-testid="health-slot-upsell"
          >
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              Upsell opportunity: {h.upsellModules.slice(0, 3).join(", ")}
            </span>
          </div>
        )}

        {h.aiSummary && (
          <p
            className="text-xs leading-relaxed text-muted-foreground"
            data-testid="health-slot-summary"
          >
            {h.aiSummary}
          </p>
        )}

        <RecentRecomputesPanel accountId={accountId} />
      </CardContent>
    </Card>
  );
}

function RenewalBlock({
  renewalDate,
  renewalStatus,
  renewalAlertMuted,
  renewalAlertCanMute,
  onToggleMute,
  mutePending,
  secondaryContracts,
}: {
  renewalDate: string | null;
  renewalStatus: string | null;
  renewalAlertMuted: boolean;
  renewalAlertCanMute: boolean;
  onToggleMute: () => void;
  mutePending: boolean;
  secondaryContracts: CrmContractSummary[];
}) {
  const [open, setOpen] = useState(false);
  const moreCount = secondaryContracts.length;
  return (
    <div className="space-y-1.5 rounded-md border border-border bg-muted/40 px-2 py-1.5 text-xs" data-testid="health-slot-renewal">
      <div className="flex items-center gap-2">
        <CalendarClock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="text-muted-foreground">Renewal</span>
        {renewalDate ? (
          <span className="font-medium" data-testid="health-slot-renewal-date">
            {formatDate(renewalDate)}
            {formatRelativeDays(renewalDate) && <>{" · "}<span data-testid="health-slot-renewal-countdown" className={new Date(renewalDate) < new Date() ? "text-destructive" : "text-muted-foreground"}>{formatRelativeDays(renewalDate)}</span></>}
          </span>
        ) : <span className="font-medium">—</span>}
        {renewalStatus && <Badge variant="outline" className={`text-[10px] uppercase tracking-wide ${renewalAlertCanMute ? "" : "ml-auto"}`} data-testid="health-slot-renewal-status">{renewalStatus}</Badge>}
        {renewalAlertCanMute && <Button type="button" variant="ghost" size="sm" className="ml-auto h-6 gap-1 px-1.5 text-[11px] font-medium text-muted-foreground" onClick={onToggleMute} disabled={mutePending} data-testid="health-slot-renewal-mute-toggle">{renewalAlertMuted ? "Muted" : "Mute"}</Button>}
      </div>
      {moreCount > 0 && (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-[11px]" data-testid="health-slot-renewal-more-toggle">
              <ChevronDown className={`mr-1 h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
              +{moreCount} more active contract{moreCount === 1 ? "" : "s"}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-1 space-y-1 border-t pt-1" data-testid="health-slot-renewal-more-list">
              {secondaryContracts.map((contract) => (
                <li key={contract.id} className="flex items-center gap-2" data-testid={`health-slot-renewal-more-row-${contract.id}`}>
                  <span className="flex-1">{contract.endDate ? formatDate(contract.endDate) : "No end date"}</span>
                  <Badge variant="outline" className="text-[10px] uppercase" data-testid="health-slot-renewal-more-status">{contract.renewalStatus ?? "—"}</Badge>
                  <span className="tabular-nums">{formatMoney(contract.contractValue)}</span>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

/**
 * Collapsible "Recent recomputes" audit panel under the health card
 * (Task #580). Customer-success leads use this to spot click-storms, AI
 * failures, or suspicious activity when a score keeps flipping - without
 * having to drop to the DB.
 *
 * The list is fetched lazily when the panel is opened so closed cards
 * never pay the round-trip. Hidden entirely when the endpoint returns
 * null (account out of scope) or an empty list - same silent-fail posture
 * as the rest of the slot.
 */
function RecentRecomputesPanel({ accountId }: { accountId: number }) {
  const [open, setOpen] = useState(false);
  const query = useAccountHealthHistory(open ? accountId : null, 10);

  const entries: CrmAccountHealthHistoryEntry[] = query.data?.entries ?? [];
  // When closed we render the trigger only; we cannot know whether there
  // are any rows yet (we have not fetched). When open and we know the
  // list is empty / null, collapse the trigger so the card does not show
  // a stale-looking "Recent recomputes" header with nothing under it.
  if (open && !query.isLoading && (query.isError || entries.length === 0)) {
    return null;
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="border-t border-border pt-2"
      data-testid="health-slot-history"
    >
      <CollapsibleTrigger
        className="flex w-full items-center justify-between gap-2 rounded-sm py-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        data-testid="health-slot-history-toggle"
        aria-label="Toggle recent recomputes"
      >
        <span className="flex items-center gap-1.5">
          <History className="h-3.5 w-3.5" />
          Recent recomputes
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">
        {query.isLoading ? (
          <p
            className="text-xs text-muted-foreground"
            data-testid="health-slot-history-loading"
          >
            Loading...
          </p>
        ) : (
          <ul
            className="space-y-1.5"
            data-testid="health-slot-history-list"
          >
            {entries.map((e) => (
              <RecentRecomputeRow key={e.id} entry={e} />
            ))}
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

function RecentRecomputeRow({ entry }: { entry: CrmAccountHealthHistoryEntry }) {
  const when = entry.computedAt
    ? formatRelativeAgo(entry.computedAt)
    : "unknown time";
  const fullWhen = entry.computedAt
    ? new Date(entry.computedAt).toLocaleString()
    : "";
  const source = entry.triggerSource;
  return (
    <li
      className="flex items-start gap-2 rounded-sm border border-border/60 bg-muted/30 px-2 py-1.5 text-xs"
      data-testid={`health-slot-history-row-${entry.id}`}
    >
      <Clock
        className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <div
          className="flex flex-wrap items-center gap-x-2 gap-y-0.5"
        >
          <span
            className="font-medium tabular-nums"
            title={fullWhen}
            data-testid={`health-slot-history-when-${entry.id}`}
          >
            {when}
          </span>
          <SourceBadge
            source={source}
            triggeredByName={entry.triggeredByName}
            triggeredBy={entry.triggeredBy}
          />
          {entry.compositeScore !== null && (
            <span
              className="text-muted-foreground"
              data-testid={`health-slot-history-score-${entry.id}`}
            >
              score {entry.compositeScore}
              {entry.scoreGrade ? ` (${entry.scoreGrade})` : ""}
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

function SourceBadge({
  source,
  triggeredByName,
  triggeredBy,
}: {
  source: "manual" | "scheduled" | null;
  triggeredByName: string | null;
  triggeredBy: number | null;
}) {
  if (source === "manual") {
    const who = triggeredByName ?? (triggeredBy ? `user #${triggeredBy}` : "someone");
    return (
      <span
        className="inline-flex items-center gap-1 rounded-sm border border-blue-200 bg-blue-50 px-1.5 text-[10px] font-medium uppercase tracking-wide text-blue-900 dark:border-blue-900/40 dark:bg-blue-950/30 dark:text-blue-200"
        data-testid="health-slot-history-source-manual"
      >
        <UserIcon className="h-2.5 w-2.5" aria-hidden />
        Manual / {who}
      </span>
    );
  }
  if (source === "scheduled") {
    return (
      <span
        className="inline-flex items-center rounded-sm border border-slate-200 bg-slate-50 px-1.5 text-[10px] font-medium uppercase tracking-wide text-slate-700 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-200"
        data-testid="health-slot-history-source-scheduled"
      >
        Scheduled
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center rounded-sm border border-border bg-muted px-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground"
      data-testid="health-slot-history-source-unknown"
    >
      Unknown
    </span>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function pickScore(h: CrmAccountHealth): number | null {
  const v = h.compositeScore ?? h.healthScore;
  return typeof v === "number" ? v : null;
}

function scoreColor(score: number | null): string {
  if (score === null) return "text-foreground";
  if (score >= 80) return "text-emerald-600 dark:text-emerald-400";
  if (score >= 60) return "text-amber-600 dark:text-amber-400";
  return "text-rose-600 dark:text-rose-400";
}

interface Driver {
  key: string;
  label: string;
  value: number | null;
}

function buildDrivers(h: CrmAccountHealth): Driver[] {
  const drivers: Driver[] = [
    { key: "usage", label: "Usage", value: numOrNull(h.usageScore) },
    { key: "payment", label: "Payments", value: numOrNull(h.paymentScore) },
    { key: "support", label: "Support", value: numOrNull(h.supportScore) },
    { key: "engagement", label: "Engagement", value: numOrNull(h.engagementScore) },
  ];
  if (h.npsScore !== undefined && h.npsScore !== null) {
    drivers.push({ key: "nps", label: "NPS", value: numOrNull(h.npsScore) });
  }
  // Drop drivers whose sub-score wasn't reported by the API.
  return drivers.filter((d) => d.value !== null);
}

function numOrNull(v: number | null | undefined): number | null {
  return typeof v === "number" ? v : null;
}

function RiskBadge({ risk }: { risk: string }) {
  const norm = risk.toLowerCase();
  // Tailwind-only colour — kept inline so the placeholder card matches the
  // rest of the CRM's compact badge styling.
  const cls =
    norm === "critical"
      ? "border-rose-300 bg-rose-100 text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-200"
      : norm === "high"
      ? "border-orange-300 bg-orange-100 text-orange-900 dark:border-orange-900/50 dark:bg-orange-950/40 dark:text-orange-200"
      : norm === "medium"
      ? "border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200"
      : "border-emerald-300 bg-emerald-100 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200";
  return (
    <Badge
      variant="outline"
      className={`gap-1 text-[10px] font-medium uppercase tracking-wide ${cls}`}
      data-testid="health-slot-risk"
    >
      {(norm === "high" || norm === "critical") && (
        <AlertTriangle className="h-3 w-3" />
      )}
      {norm} risk
    </Badge>
  );
}

function TrendBadge({ trend }: { trend: string }) {
  const norm = trend.toLowerCase();
  const isUp = norm === "up" || norm === "improving" || norm === "rising";
  const isDown = norm === "down" || norm === "declining" || norm === "falling";
  const Icon = isUp ? TrendingUp : isDown ? TrendingDown : Minus;
  const cls = isUp
    ? "text-emerald-600 dark:text-emerald-400"
    : isDown
    ? "text-rose-600 dark:text-rose-400"
    : "text-muted-foreground";
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs font-medium ${cls}`}
      data-testid="health-slot-trend"
      title={`Trend: ${trend}`}
    >
      <Icon className="h-3.5 w-3.5" />
      {capitalize(trend)}
    </span>
  );
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/**
 * Tracks the cross-user manual-refresh cooldown for the Refresh button.
 *
 * Given the most recent manual-refresh timestamp surfaced by the API (any
 * user on the org), returns whether the cooldown is still active and how
 * many seconds remain. Re-evaluates once per second while the cooldown
 * window is open so the button (and its tooltip) update live, and stops
 * the timer the instant it expires — no leaked intervals when the slot
 * unmounts or the timestamp changes.
 */
export interface RefreshCooldownState {
  active: boolean;
  elapsedSeconds: number;
  remainingSeconds: number;
}

export function useRefreshCooldown(
  lastManualRefreshAt: string | null | undefined,
  windowSeconds: number,
): RefreshCooldownState {
  const startMs = useMemo(() => {
    if (!lastManualRefreshAt) return null;
    const t = new Date(lastManualRefreshAt).getTime();
    return Number.isNaN(t) ? null : t;
  }, [lastManualRefreshAt]);

  const compute = (): RefreshCooldownState => {
    if (startMs === null || windowSeconds <= 0) {
      return { active: false, elapsedSeconds: 0, remainingSeconds: 0 };
    }
    const elapsedSeconds = Math.max(
      0,
      Math.floor((Date.now() - startMs) / 1000),
    );
    const remainingSeconds = windowSeconds - elapsedSeconds;
    return {
      active: remainingSeconds > 0,
      elapsedSeconds,
      remainingSeconds: Math.max(0, remainingSeconds),
    };
  };

  const [state, setState] = useState<RefreshCooldownState>(compute);

  useEffect(() => {
    setState(compute());
    if (startMs === null || windowSeconds <= 0) return;
    const initial = compute();
    if (!initial.active) return;
    const id = window.setInterval(() => {
      const next = compute();
      setState(next);
      if (!next.active) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
    // `compute` closes over startMs + windowSeconds; rebind on either change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startMs, windowSeconds]);

  return state;
}

/**
 * Tooltip copy for the cooldown'd Refresh button — matches the task spec
 * ("Priya refreshed this 12 s ago — wait 48 s before refreshing again").
 * Falls back to "A teammate" when we don't know who last clicked Refresh.
 *
 * When the caller passes a pre-formatted MM:SS clock the wait segment
 * uses it verbatim so the tooltip mirrors the button label (Task #705);
 * otherwise we fall back to the bare seconds value used since Task #581.
 */
export function buildCooldownTooltip(
  who: string | null,
  elapsedSeconds: number,
  remainingSeconds: number,
  remainingClock?: string | null,
): string {
  const name = who && who.trim().length > 0 ? who : "A teammate";
  const waitCopy =
    remainingClock && remainingClock.length > 0
      ? `available in ${remainingClock}`
      : `wait ${remainingSeconds} s before refreshing again`;
  return `${name} refreshed this ${elapsedSeconds} s ago — ${waitCopy}.`;
}

/**
 * Counts down to a server-issued ISO deadline (e.g. the `nextAvailableAt`
 * field on a 429 body). Returns the remaining whole seconds and re-ticks
 * once a second while the window is open. Returns 0 / inactive when the
 * deadline is null, malformed, or already past — and stops the interval
 * the instant it expires so unmounted slots don't leak timers.
 *
 * Distinct from `useRefreshCooldown` (which derives its window from a
 * "last refresh" anchor + a fixed length); this one drives directly off
 * the server's deadline so a 429 can lock the button out for longer
 * than the local window when the server cooldown changes.
 */
export function useDeadlineCountdown(
  deadlineIso: string | null | undefined,
): { active: boolean; remainingSeconds: number } {
  const deadlineMs = useMemo(() => {
    if (!deadlineIso) return null;
    const t = new Date(deadlineIso).getTime();
    return Number.isFinite(t) ? t : null;
  }, [deadlineIso]);

  const compute = () => {
    if (deadlineMs === null) return { active: false, remainingSeconds: 0 };
    const remainingSeconds = Math.max(
      0,
      Math.ceil((deadlineMs - Date.now()) / 1000),
    );
    return { active: remainingSeconds > 0, remainingSeconds };
  };

  const [state, setState] = useState(compute);

  useEffect(() => {
    setState(compute());
    if (deadlineMs === null) return;
    const initial = compute();
    if (!initial.active) return;
    const id = window.setInterval(() => {
      const next = compute();
      setState(next);
      if (!next.active) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deadlineMs]);

  return state;
}

/**
 * "2 min ago" / "12 hr ago" — strict (single-unit) so the line stays
 * compact in the card header. Falls back to a localised date string when
 * the timestamp can't be parsed, and to "just now" for ages under five
 * seconds (where date-fns would otherwise return "0 seconds").
 */
function formatRelativeAgo(value: string | null | undefined): string {
  if (!value) return "—";
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return value;
    const ageMs = Date.now() - d.getTime();
    if (ageMs < 5_000) return "just now";
    return `${formatDistanceToNowStrict(d)} ago`;
  } catch {
    return value;
  }
}
