// /crm/reports — lists the canonical CRM report endpoints and runs a
// /forecast query in a side panel for the selected period. Org admins
// also see a small "Customer success admin" panel that can force a
// fresh AI health-score recompute across every account in the org.
import { useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, Bell, BellRing, Brain, ChevronDown, ChevronRight, ExternalLink, HeartPulse, RefreshCw } from "lucide-react";
import {
  notificationPermission,
  notificationsSupported,
  requestNotificationPermission,
  showNotification,
} from "@/lib/notifications";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  useForecast,
  useHealthAlertSettings,
  useLastBulkAccountHealth,
  useLastHealthRecomputeCleanup,
  useRecentBulkAccountHealthRuns,
  useRecomputeAllAccountHealth,
  useSaveHealthAlertSettings,
  useBulkRecomputeRunOutcomes,
} from "@/lib/crm/hooks";
import type { BulkRecomputeRun } from "@/lib/crm/api";
import { STATIC_REPORT_CATALOG } from "@/lib/crm/api";
import { usePermission } from "@/hooks/usePermission";
import { useToast } from "@/hooks/use-toast";
import { Loading, PageBody, PageHeader, formatMoney, apiErrorMessage } from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";

const PERIODS = ["this_quarter", "next_quarter", "this_year"];

export default function CrmReports() {
  const [period, setPeriod] = useState("this_quarter");
  const forecast = useForecast({ period });
  const { isAdmin } = usePermission();
  const { toast } = useToast();
  // 429 responses include the cooldown deadline; stash it locally so
  // this tab's button updates immediately rather than waiting for the
  // next poll of the last-run summary.
  const [serverNextAvailableAt, setServerNextAvailableAt] = useState<string | null>(
    null,
  );

  // Server enforces role + a 30-min-per-org rate limit; we surface the
  // tally / error and let invalidations refresh the rest of the app.
  const recomputeAll = useRecomputeAllAccountHealth({
    onSuccess: (data) => {
      setServerNextAvailableAt(null);
      toast({
        title: "Health scores refreshed",
        description:
          data.total === 0
            ? "No customer accounts are linked to an HMIS org yet — nothing to recompute."
            : data.failed === 0
            ? `Recomputed ${data.ok} of ${data.total} account${data.total === 1 ? "" : "s"}.`
            : `Recomputed ${data.ok} of ${data.total} account${data.total === 1 ? "" : "s"} — ${data.failed} failed.`,
      });
    },
    onError: (err) => {
      const nextAt = err.status === 429 ? err.body?.nextAvailableAt ?? null : null;
      if (nextAt) setServerNextAvailableAt(nextAt);
      const baseMessage = err.body?.error ?? err.message;
      const description = nextAt
        ? `${baseMessage} ${formatRetryAfterCopy(nextAt)}`
        : baseMessage;
      toast({
        variant: "destructive",
        title: "Couldn't recompute health scores",
        description,
      });
    },
  });

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Reports"
        description="Sales analytics and AI-powered revenue forecasting."
      />
      <CrmSubNav />
      <PageBody>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
            {STATIC_REPORT_CATALOG.map(report => {
              const apiHref = `/api/crm${report.path}`;
              return (
                <Card key={report.key} data-testid={`card-report-${report.key}`}>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base flex items-center gap-2">
                      <BarChart3 className="h-4 w-4 text-muted-foreground" />
                      {report.label}
                    </CardTitle>
                    <CardDescription className="text-xs">{report.description}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    <code
                      className="block text-[11px] text-muted-foreground bg-muted/40 rounded px-2 py-1"
                      data-testid={`endpoint-${report.key}`}
                    >
                      GET {apiHref}
                    </code>
                    <a
                      href={apiHref}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center text-xs text-primary hover:underline"
                      data-testid={`link-report-${report.key}`}
                    >
                      Open endpoint <ExternalLink className="h-3 w-3 ml-1" />
                    </a>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Brain className="h-4 w-4 text-violet-500" />
                Revenue forecast
              </CardTitle>
              <CardDescription>AI-augmented projection for the selected period.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex items-center gap-2 mb-3">
                <Select value={period} onValueChange={setPeriod}>
                  <SelectTrigger className="flex-1" data-testid="select-forecast-period">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PERIODS.map(p => (
                      <SelectItem key={p} value={p}>{p.replace(/_/g, " ")}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button size="sm" variant="ghost" onClick={() => forecast.refetch()} data-testid="button-refresh-forecast">
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>
              {forecast.isLoading ? <Loading /> : (() => {
                // Spec rule 5: when AI is disabled or the forecast endpoint
                // is unavailable, surface the rule-based fallback (zero
                // values + a note) instead of an error state — operators
                // still need to see the layout so they know it's wired up.
                const data = forecast.data;
                const aiOff = forecast.isError || !data;
                return (
                  <div className="space-y-3">
                    <Stat label="Pipeline value" value={formatMoney(data?.pipelineValue ?? 0)} />
                    <Stat label="Weighted forecast" value={formatMoney(data?.weightedForecast ?? 0)} />
                    <Stat label="AI forecast" value={formatMoney(data?.aiForecast ?? 0)} />
                    <Stat label="Commit" value={formatMoney(data?.commitForecast ?? 0)} />
                    <Stat label="Best case" value={formatMoney(data?.bestCaseForecast ?? 0)} />
                    {data?.aiInsight && !aiOff && (
                      <p className="text-xs text-muted-foreground border-t border-border pt-2 mt-2">
                        {data.aiInsight}
                      </p>
                    )}
                    {aiOff && (
                      <p className="text-xs text-muted-foreground border-t border-border pt-2 mt-2" data-testid="forecast-fallback-note">
                        AI forecast unavailable — showing zero baseline. {forecast.isError ? apiErrorMessage(forecast.error, "") : ""}
                      </p>
                    )}
                  </div>
                );
              })()}
            </CardContent>
          </Card>

          {isAdmin && (
            <HealthRecomputeAdminCard
              recomputeAll={recomputeAll}
              serverNextAvailableAt={serverNextAvailableAt}
            />
          )}
          {isAdmin && <HealthAlertThresholdsCard />}
          </div>
        </div>
      </PageBody>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-semibold tabular-nums">{value}</span>
    </div>
  );
}

interface RecomputeMutation {
  mutate: () => void;
  isPending: boolean;
}

/**
 * Customer-success admin card. Renders the bulk-recompute trigger plus a
 * small "last run" line so admins can see freshness without clicking
 * (Task #586).
 *
 * Three pieces of state to surface:
 *   - The most recent run (manual OR scheduled) — drives the timestamp +
 *     ok/total tally underneath the button.
 *   - `nextAvailableAt` — when the rate-limit window will permit another
 *     manual run. While in cooldown the button is disabled and the
 *     tooltip explains when it'll come back.
 *   - The "in progress" pending state from the mutation, which wins over
 *     the cooldown copy so the user sees their click reflected.
 */
export function HealthRecomputeAdminCard({
  recomputeAll,
  serverNextAvailableAt,
}: {
  recomputeAll: RecomputeMutation;
  /** ISO deadline from a 429; overrides the cached last-run summary. */
  serverNextAvailableAt: string | null;
}) {
  const lastRun = useLastBulkAccountHealth();
  // Task #649 — filter state for the "Recent recomputes" history list.
  // Customer-success leads triaging an incident often want to scope to
  // a date range ("show me last week's nightly runs only") or only
  // see runs with failures > 0. When any filter is active we switch
  // the list into paged mode (PAGE_SIZE rows + footer with a pager)
  // so admins can scroll past the default 10-row window. Empty fields
  // are kept as "" in state and converted to undefined when hitting
  // the API so a half-typed date never bounces the request.
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [failedOnly, setFailedOnly] = useState(false);
  const filtersActive =
    fromDate !== "" || toDate !== "" || failedOnly;
  const PAGE_SIZE = 25;
  const [page, setPage] = useState(0);
  // Reset paging whenever a filter changes so the user always lands on
  // page 1 of the new result set rather than the empty tail of the
  // previous one.
  useEffect(() => {
    setPage(0);
  }, [fromDate, toDate, failedOnly]);
  // Trailing recompute runs powering the history list (Task #617). The
  // mutation invalidates the CRM namespace on success so this picks up
  // a new row automatically. With filters off we keep the original
  // 10-row compact list; with filters on we page through a larger
  // window so admins can spot patterns spanning weeks (Task #649).
  const recentRuns = useRecentBulkAccountHealthRuns({
    limit: filtersActive ? PAGE_SIZE : 10,
    offset: filtersActive ? page * PAGE_SIZE : 0,
    from: fromDate ? toIsoDayStart(fromDate) : null,
    to: toDate ? toIsoDayEnd(toDate) : null,
    failedOnly,
  });
  // 1-second tick so the "Available in MM:SS" countdown updates live
  // and the button re-enables the moment the window elapses.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(interval);
  }, []);

  // Use whichever deadline is later: the cached summary or the freshly
  // returned 429 body (the 429 path matters when a sibling tab fired
  // the run; the cached path matters between mounts).
  const nextAvailableAt = useMemo(() => {
    const cached = lastRun.data?.nextAvailableAt
      ? new Date(lastRun.data.nextAvailableAt).getTime()
      : null;
    const fromError = serverNextAvailableAt
      ? new Date(serverNextAvailableAt).getTime()
      : null;
    if (cached !== null && fromError !== null) return Math.max(cached, fromError);
    return cached ?? fromError;
  }, [lastRun.data?.nextAvailableAt, serverNextAvailableAt]);

  const remainingMs = nextAvailableAt !== null ? nextAvailableAt - now : 0;
  const isLockedOut = nextAvailableAt !== null && remainingMs > 0;
  const countdown = isLockedOut ? formatCountdownClock(remainingMs) : null;
  const lockoutCopy =
    isLockedOut && nextAvailableAt !== null && countdown !== null
      ? `Available in ${countdown} (${new Date(nextAvailableAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`
      : null;
  const buttonDisabled = recomputeAll.isPending || isLockedOut;
  const buttonTitle = recomputeAll.isPending
    ? "Recomputing…"
    : isLockedOut && lockoutCopy
    ? lockoutCopy
    : "Trigger the same job the nightly scheduler runs";

  return (
    <Card data-testid="card-health-recompute-all">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <HeartPulse className="h-4 w-4 text-rose-500" />
          Customer success admin
        </CardTitle>
        <CardDescription>
          Force a fresh AI health-score recompute for every customer
          account in your org. Limited to once every 30 minutes.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => recomputeAll.mutate()}
          disabled={buttonDisabled}
          data-testid="button-recompute-all-health"
          title={buttonTitle}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 mr-2 ${recomputeAll.isPending ? "animate-spin" : ""}`}
          />
          {recomputeAll.isPending
            ? "Recomputing…"
            : isLockedOut && countdown !== null
            ? `Available in ${countdown}`
            : "Recompute all health scores"}
        </Button>
        <LastRunLine
          loading={lastRun.isLoading}
          data={lastRun.data}
          lockoutCopy={lockoutCopy}
        />
        <CooldownNotifyToggle nextAvailableAt={nextAvailableAt} />
        <LastCleanupLine />

        <p className="text-xs text-muted-foreground">
          Use after an AI service outage or a pricing change that
          invalidates engagement signals.
        </p>
        <RecentRecomputesList
          loading={recentRuns.isLoading}
          isError={recentRuns.isError}
          runs={recentRuns.data?.runs ?? []}
          total={recentRuns.data?.total ?? 0}
          fromDate={fromDate}
          toDate={toDate}
          failedOnly={failedOnly}
          onFromDateChange={setFromDate}
          onToDateChange={setToDate}
          onFailedOnlyChange={setFailedOnly}
          filtersActive={filtersActive}
          page={page}
          pageSize={PAGE_SIZE}
          onPageChange={setPage}
        />
        <RecentScheduledRunsList />
      </CardContent>
    </Card>
  );
}

/**
 * Task #704 — opt-in toggle that fires a desktop notification when the
 * bulk-recompute cooldown elapses. Customer-success leads asked for
 * this so they can leave the tab open in the background after an AI
 * outage and get pinged the moment the rate-limit window reopens
 * instead of polling the page.
 *
 * Behaviour rules from the task spec:
 *   - Opt-in: a checkbox the admin must enable. Enabling triggers the
 *     browser permission prompt if permission is still "default".
 *   - Background-safe: uses a plain in-tab `setTimeout` against the
 *     deadline, which fires in background tabs without needing a
 *     Service Worker. (Background-throttling can delay the timeout by
 *     a second or two — acceptable for a 30-min cooldown.)
 *   - Suppressed if the user triggers another recompute in the
 *     meantime: when `nextAvailableAt` changes (e.g. a fresh run
 *     pushed the deadline 30 min later), we cancel the old timer and
 *     re-arm against the new deadline rather than firing on the
 *     stale one.
 *   - Suppressed if the cooldown ended while the page was unloaded:
 *     we only arm when the deadline is still in the future, so a
 *     page mount that finds the window already open silently does
 *     nothing.
 *
 * Preference (toggle on/off) and the last-armed deadline are kept in
 * localStorage so the toggle persists across navigations and the
 * "armed for an old deadline" check survives a soft reload. We don't
 * persist permission state — the browser owns that.
 */
const COOLDOWN_NOTIFY_PREF_KEY = "crm.reports.cooldownNotify.enabled";
const COOLDOWN_NOTIFY_ARMED_KEY = "crm.reports.cooldownNotify.armedFor";

function readNotifyPref(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(COOLDOWN_NOTIFY_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

function writeNotifyPref(enabled: boolean) {
  if (typeof window === "undefined") return;
  try {
    if (enabled) {
      window.localStorage.setItem(COOLDOWN_NOTIFY_PREF_KEY, "1");
    } else {
      window.localStorage.removeItem(COOLDOWN_NOTIFY_PREF_KEY);
    }
  } catch {
    // Storage can be disabled (private mode) — degrade to in-memory.
  }
}

function readArmedFor(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(COOLDOWN_NOTIFY_ARMED_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function writeArmedFor(deadline: number | null) {
  if (typeof window === "undefined") return;
  try {
    if (deadline === null) {
      window.localStorage.removeItem(COOLDOWN_NOTIFY_ARMED_KEY);
    } else {
      window.localStorage.setItem(COOLDOWN_NOTIFY_ARMED_KEY, String(deadline));
    }
  } catch {
    // ignore
  }
}

function CooldownNotifyToggle({
  nextAvailableAt,
}: {
  /** Cooldown deadline (ms epoch) the button is waiting on, or null. */
  nextAvailableAt: number | null;
}) {
  const { toast } = useToast();
  const supported = notificationsSupported();
  const [enabled, setEnabled] = useState<boolean>(() => readNotifyPref());
  const [permission, setPermission] = useState(() => notificationPermission());
  // Tracks the deadline the live timer is currently armed against so
  // we can cancel/rearm when the cooldown shifts mid-flight.
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armedDeadlineRef = useRef<number | null>(null);

  // Clear any "armed for an old deadline" pin on mount when that
  // deadline has already elapsed — that's the "cooldown ended while
  // the page was unloaded" case, and we must suppress firing.
  useEffect(() => {
    const armed = readArmedFor();
    if (armed !== null && armed <= Date.now()) {
      writeArmedFor(null);
    }
  }, []);

  useEffect(() => {
    function clearTimer() {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      armedDeadlineRef.current = null;
    }

    if (!enabled || permission !== "granted" || nextAvailableAt === null) {
      clearTimer();
      writeArmedFor(null);
      return;
    }

    const delay = nextAvailableAt - Date.now();
    if (delay <= 0) {
      // Window is already open — nothing to wait for. Don't fire,
      // since the admin opening the page after the cooldown elapsed
      // shouldn't be retroactively notified.
      clearTimer();
      writeArmedFor(null);
      return;
    }

    // If the deadline shifted (e.g. a fresh recompute pushed it 30
    // min later) cancel the prior timer before arming the new one so
    // we never fire for a stale window.
    if (armedDeadlineRef.current !== nextAvailableAt) {
      clearTimer();
    }
    if (timerRef.current !== null) return;

    armedDeadlineRef.current = nextAvailableAt;
    writeArmedFor(nextAvailableAt);
    const targetDeadline = nextAvailableAt;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      // Re-check at fire time: if the page armed against this exact
      // deadline and no newer cooldown has been started since, fire.
      // (A newer cooldown would have triggered the effect again and
      // overwritten `armedDeadlineRef`.)
      if (armedDeadlineRef.current !== targetDeadline) return;
      armedDeadlineRef.current = null;
      writeArmedFor(null);
      showNotification("Health-score recompute is ready", {
        body: "The 30-minute cooldown has elapsed. You can recompute customer health scores again.",
        tag: "crm-recompute-cooldown",
        onClick: () => {
          // Bring the Reports tab back to the foreground so the user
          // lands on the button they were waiting for.
          window.focus();
        },
      });
    }, delay);

    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [enabled, permission, nextAvailableAt]);

  async function handleToggle(next: boolean) {
    if (!next) {
      setEnabled(false);
      writeNotifyPref(false);
      writeArmedFor(null);
      return;
    }
    if (!supported) {
      toast({
        variant: "destructive",
        title: "Notifications not supported",
        description:
          "This browser doesn't support desktop notifications — try Chrome, Firefox, Edge, or Safari.",
      });
      return;
    }
    const current = notificationPermission();
    if (current === "granted") {
      setPermission("granted");
      setEnabled(true);
      writeNotifyPref(true);
      return;
    }
    if (current === "denied") {
      toast({
        variant: "destructive",
        title: "Notifications blocked",
        description:
          "Re-enable notifications for this site in your browser settings, then try again.",
      });
      return;
    }
    const result = await requestNotificationPermission();
    setPermission(result);
    if (result === "granted") {
      setEnabled(true);
      writeNotifyPref(true);
    } else if (result === "denied") {
      toast({
        variant: "destructive",
        title: "Notifications blocked",
        description:
          "You won't get a ping when the cooldown ends. You can re-enable notifications in your browser settings.",
      });
    }
    // For "default" / "unsupported" we silently leave the toggle off
    // — the user dismissed the prompt without deciding.
  }

  return (
    <div
      className="flex items-start gap-2 pt-1"
      data-testid="cooldown-notify-toggle"
    >
      <Checkbox
        id="cooldown-notify-enabled"
        checked={enabled && permission === "granted"}
        disabled={!supported}
        onCheckedChange={(v) => handleToggle(v === true)}
        data-testid="checkbox-cooldown-notify"
      />
      <div className="space-y-0.5">
        <label
          htmlFor="cooldown-notify-enabled"
          className="flex items-center gap-1 text-xs text-foreground cursor-pointer"
        >
          <BellRing className="h-3 w-3 text-muted-foreground" />
          Notify me when the cooldown ends
        </label>
        <p
          className="text-[11px] text-muted-foreground"
          data-testid="text-cooldown-notify-status"
        >
          {!supported
            ? "This browser doesn't support desktop notifications."
            : permission === "denied"
            ? "Notifications are blocked for this site — re-enable them in your browser settings."
            : enabled && permission === "granted"
            ? nextAvailableAt !== null && nextAvailableAt > Date.now()
              ? "You'll get a desktop ping the moment the rate-limit window reopens."
              : "Armed — you'll be notified next time a cooldown elapses."
            : "Off — enable to be pinged when the next cooldown elapses."}
        </p>
      </div>
    </div>
  );
}

/**
 * Task #671 — small "Recent scheduled runs" sub-section showing the
 * last few nightly tallies for the caller's org. The main "Recent
 * recomputes" list mixes manual and scheduled runs; admins triaging
 * "did the nightly job actually run last night?" need a manual-free
 * view at a glance instead of cracking open the rbac audit inspector
 * or twiddling filters. Org-scoping is enforced server-side on
 * `/health/recompute-all/runs`, same as the rest of the card.
 *
 * Stays compact (5 rows) on purpose — anything bigger overlaps with
 * the filtered history list above it. Empty orgs get a placeholder
 * line so the section never appears as a blank header.
 */
function RecentScheduledRunsList() {
  const scheduledRuns = useRecentBulkAccountHealthRuns({
    limit: 5,
    scheduledOnly: true,
  });
  const runs = scheduledRuns.data?.runs ?? [];
  return (
    <div
      className="border-t border-border pt-2 mt-2 space-y-2"
      data-testid="section-recent-scheduled-runs"
    >
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        Recent scheduled runs
      </p>
      {scheduledRuns.isLoading ? (
        <p
          className="text-xs text-muted-foreground"
          data-testid="text-recent-scheduled-runs-loading"
        >
          Loading scheduled runs…
        </p>
      ) : scheduledRuns.isError ? (
        <p
          className="text-xs text-muted-foreground"
          data-testid="text-recent-scheduled-runs-error"
        >
          Couldn't load scheduled runs.
        </p>
      ) : runs.length === 0 ? (
        <p
          className="text-xs text-muted-foreground"
          data-testid="text-recent-scheduled-runs-empty"
        >
          No nightly runs yet for your org.
        </p>
      ) : (
        <ul
          className="space-y-1"
          data-testid="list-recent-scheduled-runs"
        >
          {runs.map((run) => (
            <ScheduledRunRow key={run.id} run={run} />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * One row in the "Recent scheduled runs" sub-section — timestamp
 * (relative) plus the ok/total · failed tally. Kept deliberately
 * smaller than the main `RecentRecomputeRow` because the section is
 * a glance-only summary, not an interactive drill-down — admins who
 * need failure details should use the filtered list above.
 */
function ScheduledRunRow({ run }: { run: BulkRecomputeRun }) {
  const completed = new Date(run.completedAt);
  const relative = formatRelativeAgo(completed.getTime());
  return (
    <li
      className="flex items-center justify-between text-xs text-muted-foreground"
      data-testid={`row-recent-scheduled-run-${run.id}`}
    >
      <span
        title={completed.toLocaleString()}
        data-testid={`text-recent-scheduled-run-when-${run.id}`}
      >
        {relative}
      </span>
      <span
        className="tabular-nums"
        data-testid={`tally-recent-scheduled-run-${run.id}`}
      >
        {run.ok}/{run.total}
        {run.failed > 0 ? ` · ${run.failed} failed` : ""}
      </span>
    </li>
  );
}

/**
 * Renders the trailing "Recent recomputes" history under the admin
 * card. Customer-success leads asked for this so they can spot
 * patterns like "the nightly job has been failing for three nights" or
 * "we hit a spike of failures last Tuesday afternoon" that the single
 * "last run" line can't surface (Task #617).
 *
 * The mutation hook invalidates the whole CRM cache namespace on a
 * successful manual recompute, so the list refreshes itself when the
 * admin clicks the button — no extra wiring needed here.
 */
function RecentRecomputesList({
  loading,
  isError,
  runs,
  total,
  fromDate,
  toDate,
  failedOnly,
  onFromDateChange,
  onToDateChange,
  onFailedOnlyChange,
  filtersActive,
  page,
  pageSize,
  onPageChange,
}: {
  loading: boolean;
  isError: boolean;
  runs: BulkRecomputeRun[];
  total: number;
  fromDate: string;
  toDate: string;
  failedOnly: boolean;
  onFromDateChange: (v: string) => void;
  onToDateChange: (v: string) => void;
  onFailedOnlyChange: (v: boolean) => void;
  filtersActive: boolean;
  page: number;
  pageSize: number;
  onPageChange: (next: number) => void;
}) {
  // Footer summary: when filters are active we want "Showing 11–20 of 47"
  // so admins know whether there's more to page through. With filters
  // off the list still tops out at the default 10 rows — no footer
  // needed because the original Task #617 list never had one.
  const startIdx = runs.length === 0 ? 0 : page * pageSize + 1;
  const endIdx = page * pageSize + runs.length;
  const hasPrev = page > 0;
  const hasNext = endIdx < total;
  const empty =
    !loading && !isError && runs.length === 0;
  // The "No matches" copy is distinct from the original "No bulk
  // recomputes yet." so admins can tell apart "your filter is too
  // narrow" from "this org has never run one".
  const emptyCopy = filtersActive
    ? "No runs match the active filters."
    : "No bulk recomputes yet.";

  return (
    <div
      className="border-t border-border pt-2 mt-2 space-y-2"
      data-testid="section-recent-bulk-recomputes"
    >
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        Recent recomputes
      </p>
      <div
        className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2 items-end"
        data-testid="filters-recent-bulk-recomputes"
      >
        <div className="space-y-1">
          <Label htmlFor="recent-recomputes-from" className="text-[11px] text-muted-foreground">
            From
          </Label>
          <Input
            id="recent-recomputes-from"
            type="date"
            value={fromDate}
            onChange={(e) => onFromDateChange(e.target.value)}
            className="h-8 text-xs"
            data-testid="input-recent-bulk-recomputes-from"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="recent-recomputes-to" className="text-[11px] text-muted-foreground">
            To
          </Label>
          <Input
            id="recent-recomputes-to"
            type="date"
            value={toDate}
            onChange={(e) => onToDateChange(e.target.value)}
            className="h-8 text-xs"
            data-testid="input-recent-bulk-recomputes-to"
          />
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground pb-1 cursor-pointer">
          <Checkbox
            checked={failedOnly}
            onCheckedChange={(v) => onFailedOnlyChange(v === true)}
            data-testid="checkbox-recent-bulk-recomputes-failed-only"
          />
          Failed only
        </label>
      </div>
      {loading ? (
        <p
          className="text-xs text-muted-foreground"
          data-testid="text-recent-bulk-recomputes-loading"
        >
          Loading recent runs…
        </p>
      ) : isError ? (
        <p
          className="text-xs text-muted-foreground"
          data-testid="text-recent-bulk-recomputes-error"
        >
          Couldn't load recent runs.
        </p>
      ) : empty ? (
        <p
          className="text-xs text-muted-foreground"
          data-testid="text-recent-bulk-recomputes-empty"
        >
          {emptyCopy}
        </p>
      ) : (
        <ul className="space-y-1" data-testid="list-recent-bulk-recomputes">
          {runs.map((run) => (
            <RecentRecomputeRow key={run.id} run={run} />
          ))}
        </ul>
      )}
      {filtersActive && !loading && !isError && (
        <div
          className="flex items-center justify-between text-[11px] text-muted-foreground pt-1"
          data-testid="footer-recent-bulk-recomputes"
        >
          <span data-testid="text-recent-bulk-recomputes-range">
            {total === 0
              ? "0 matches"
              : `Showing ${startIdx}–${endIdx} of ${total}`}
          </span>
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              disabled={!hasPrev}
              onClick={() => onPageChange(Math.max(0, page - 1))}
              data-testid="button-recent-bulk-recomputes-prev"
            >
              Prev
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              disabled={!hasNext}
              onClick={() => onPageChange(page + 1)}
              data-testid="button-recent-bulk-recomputes-next"
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Convert a `<input type="date">` value (`YYYY-MM-DD`) to an ISO
 * timestamp at the start of that calendar day in the user's local
 * timezone. Used for the `from` filter so "2026-04-20" means
 * "anything on or after midnight local time on that day", matching
 * the admin's intuition rather than UTC's.
 */
function toIsoDayStart(yyyyMmDd: string): string {
  const [y, m, d] = yyyyMmDd.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0).toISOString();
}

/** Same as `toIsoDayStart` but locked to 23:59:59.999 so the `to`
 * bound is inclusive of the entire selected day. */
function toIsoDayEnd(yyyyMmDd: string): string {
  const [y, m, d] = yyyyMmDd.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 23, 59, 59, 999).toISOString();
}

function RecentRecomputeRow({ run }: { run: BulkRecomputeRun }) {
  const completed = new Date(run.completedAt);
  const relative = formatRelativeAgo(completed.getTime());
  const sourceLabel =
    run.triggerSource === "manual"
      ? run.triggeredByName
        ? `manual · ${run.triggeredByName}`
        : "manual"
      : "scheduled";
  // Task #650 — clicking a row toggles a drill-down panel listing the
  // failed accounts in this run (with their error excerpt) so admins
  // can tell "same three accounts every night" (tenant misconfig)
  // apart from "broad outage" without leaving the page. We only fire
  // the underlying request once the row is expanded so a 50-row list
  // doesn't trigger 50 parallel fetches on mount.
  const [expanded, setExpanded] = useState(false);
  // Disable expand for clean runs — there's nothing to drill into,
  // and surfacing the chevron would invite a wasted click.
  const canExpand = run.failed > 0;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  // Always surface ok / failed / total so the list reads consistently
  // when admins are scanning for a spike — collapsing "0 failed" to
  // nothing forces them to compare ok and total in their heads to
  // know whether a row was clean or not.
  return (
    <li
      className="text-xs text-muted-foreground"
      data-testid={`row-recent-bulk-recompute-${run.id}`}
      title={completed.toLocaleString()}
    >
      <button
        type="button"
        onClick={() => canExpand && setExpanded((v) => !v)}
        disabled={!canExpand}
        aria-expanded={canExpand ? expanded : undefined}
        className={`flex w-full items-center justify-between gap-2 text-left ${
          canExpand
            ? "hover:text-foreground cursor-pointer"
            : "cursor-default"
        }`}
        data-testid={`button-expand-bulk-recompute-${run.id}`}
      >
        <span className="flex items-center gap-1 truncate">
          <Chevron
            className={`h-3 w-3 shrink-0 ${canExpand ? "" : "opacity-0"}`}
            aria-hidden="true"
          />
          <span className="tabular-nums">{relative}</span>
          <span className="mx-1">·</span>
          <span>{sourceLabel}</span>
        </span>
        <span
          className="tabular-nums whitespace-nowrap"
          data-testid={`tally-recent-bulk-recompute-${run.id}`}
        >
          {run.ok} ok · {run.failed} failed · {run.total} total
        </span>
      </button>
      {expanded && canExpand && (
        <RecomputeFailedAccountsPanel runId={run.id} />
      )}
    </li>
  );
}

/**
 * Task #650 — Drill-down panel rendered under an expanded "Recent
 * recomputes" row. Lists the accounts that failed in this run with
 * their truncated error excerpt so customer-success admins can spot
 * whether the same handful of accounts is failing every night (likely
 * a tenant misconfig) or whether it's a broad outage — without
 * dropping to application logs.
 *
 * The query is gated on the parent's `expanded` state, so it doesn't
 * fire until the row is opened. We request `failedOnly` because this
 * panel never renders successful rows; the server-side filter keeps
 * the payload tiny for runs that touched thousands of accounts.
 */
function RecomputeFailedAccountsPanel({ runId }: { runId: number }) {
  const outcomes = useBulkRecomputeRunOutcomes(runId, { failedOnly: true });
  return (
    <div
      className="mt-1 ml-4 border-l border-border pl-2 space-y-1"
      data-testid={`panel-bulk-recompute-failures-${runId}`}
    >
      {outcomes.isLoading ? (
        <p
          className="text-[11px] text-muted-foreground"
          data-testid={`text-bulk-recompute-failures-loading-${runId}`}
        >
          Loading failed accounts…
        </p>
      ) : outcomes.isError ? (
        <p
          className="text-[11px] text-muted-foreground"
          data-testid={`text-bulk-recompute-failures-error-${runId}`}
        >
          Couldn't load failed accounts for this run.
        </p>
      ) : (outcomes.data?.outcomes.length ?? 0) === 0 ? (
        <p
          className="text-[11px] text-muted-foreground"
          data-testid={`text-bulk-recompute-failures-empty-${runId}`}
        >
          No per-account failure detail recorded for this run.
        </p>
      ) : (
        <ul
          className="space-y-1"
          data-testid={`list-bulk-recompute-failures-${runId}`}
        >
          {outcomes.data!.outcomes.map((o) => (
            <li
              key={o.accountId}
              className="text-[11px]"
              data-testid={`row-bulk-recompute-failure-${runId}-${o.accountId}`}
            >
              <span className="font-medium text-foreground">
                {o.accountName ?? `Account #${o.accountId}`}
                {o.accountNumber ? ` (${o.accountNumber})` : ""}
              </span>
              {o.errorMessage ? (
                <span
                  className="text-muted-foreground"
                  title={o.errorMessage}
                  data-testid={`text-bulk-recompute-failure-reason-${runId}-${o.accountId}`}
                >
                  {" — "}
                  {o.errorMessage}
                </span>
              ) : (
                <span className="text-muted-foreground"> — failed</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Renders the "Last bulk recompute: <when>, <ok>/<total> succeeded" line
 * (plus the lockout countdown when applicable). Kept as its own
 * component so the admin card stays a flat grid of widgets.
 */
function LastRunLine({
  loading,
  data,
  lockoutCopy,
}: {
  loading: boolean;
  data: { lastRun: NonNullable<ReturnType<typeof useLastBulkAccountHealth>["data"]>["lastRun"] } | undefined;
  lockoutCopy: string | null;
}) {
  if (loading) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="text-last-bulk-recompute-loading">
        Loading last run…
      </p>
    );
  }
  const lastRun = data?.lastRun ?? null;
  // Own <span> so screen readers announce live updates and tests can
  // address the countdown without grabbing the whole paragraph.
  const lockoutNode = lockoutCopy ? (
    <>
      {" "}
      <span data-testid="text-recompute-cooldown" aria-live="polite">
        {lockoutCopy}.
      </span>
    </>
  ) : null;
  if (!lastRun) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="text-last-bulk-recompute-never">
        Last bulk recompute: never run yet.
        {lockoutNode}
      </p>
    );
  }
  const completed = new Date(lastRun.completedAt);
  const relative = formatRelativeAgo(completed.getTime());
  const sourceLabel =
    lastRun.triggerSource === "manual"
      ? lastRun.triggeredByName
        ? `manually by ${lastRun.triggeredByName}`
        : "manually"
      : "by the nightly scheduler";
  const failedFragment = lastRun.failed > 0 ? `, ${lastRun.failed} failed` : "";
  return (
    <p className="text-xs text-muted-foreground" data-testid="text-last-bulk-recompute">
      Last bulk recompute: {relative} ({sourceLabel}) — {lastRun.ok}/{lastRun.total} succeeded
      {failedFragment}.
      {lockoutNode}
    </p>
  );
}

/**
 * Task #698 — "Last cleanup: …" line on the customer-success admin card.
 * Surfaces the most recent nightly `crm_health_recompute_runs` cleanup
 * audit row so admins can see at a glance that the maintenance job is
 * actually ticking and how much work it did last time, without dropping
 * into the rbac audit inspector to filter by `cleanup_runs`.
 *
 * Three display states:
 *   - never run → placeholder line (`text-last-recompute-cleanup-never`)
 *   - error row → red-tinted line with truncated error excerpt
 *   - success → reconciled / pruned counts + retention window
 */
function LastCleanupLine() {
  const q = useLastHealthRecomputeCleanup();
  if (q.isLoading) {
    return (
      <p
        className="text-xs text-muted-foreground"
        data-testid="text-last-recompute-cleanup-loading"
      >
        Loading last cleanup…
      </p>
    );
  }
  if (q.isError) {
    return (
      <p
        className="text-xs text-muted-foreground"
        data-testid="text-last-recompute-cleanup-error"
      >
        Couldn't load last cleanup status.
      </p>
    );
  }
  const cleanup = q.data ?? null;
  if (!cleanup) {
    return (
      <p
        className="text-xs text-muted-foreground"
        data-testid="text-last-recompute-cleanup-never"
      >
        Last cleanup: never run yet.
      </p>
    );
  }
  const when = formatRelativeAgo(new Date(cleanup.checkedAt).getTime());
  if (!cleanup.ok) {
    const excerpt = cleanup.errorMessage
      ? cleanup.errorMessage.length > 120
        ? `${cleanup.errorMessage.slice(0, 120)}…`
        : cleanup.errorMessage
      : "unknown error";
    return (
      <p
        className="text-xs text-rose-600"
        data-testid="text-last-recompute-cleanup-failed"
      >
        Last cleanup: {when} — failed ({excerpt}).
      </p>
    );
  }
  const reconciled = cleanup.reconciled ?? 0;
  const pruned = cleanup.pruned ?? 0;
  const retentionFragment =
    cleanup.retentionDays !== null
      ? `, retention ${cleanup.retentionDays}d`
      : "";
  return (
    <p
      className="text-xs text-muted-foreground"
      data-testid="text-last-recompute-cleanup"
    >
      Last cleanup: {when} — {reconciled} reconciled, {pruned} pruned
      {retentionFragment}.
    </p>
  );
}

/** Compact "5 min", "1 h 20 min", "2 d" relative-past renderer. */
function formatRelativeAgo(timestampMs: number): string {
  const diffMs = Date.now() - timestampMs;
  if (diffMs < 0) return "just now";
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const remMins = minutes % 60;
    return remMins > 0 ? `${hours} h ${remMins} min ago` : `${hours} h ago`;
  }
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/**
 * MM:SS (or H:MM:SS for >= 1h) live countdown clock used by the
 * "Available in 12:34" recompute lockout copy. Two-digit padding keeps
 * the layout from reflowing as the clock ticks.
 */
export function formatCountdownClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Toast-friendly retry copy for the 429 path: combines the live
 * countdown with the wall-clock retry time. Returns "" for malformed
 * input so the caller can drop the segment cleanly.
 */
export function formatRetryAfterCopy(nextAvailableAtIso: string): string {
  const target = new Date(nextAvailableAtIso);
  const targetMs = target.getTime();
  if (!Number.isFinite(targetMs)) return "";
  const wallClock = target.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  const remainingMs = targetMs - Date.now();
  if (remainingMs <= 0) {
    return `You can try again now (cooldown ended at ${wallClock}).`;
  }
  return `Try again in ${formatCountdownClock(remainingMs)} (at ${wallClock}).`;
}

/**
 * Task #640 — Settings card that lets org admins tune the nightly
 * health-score alert thresholds without involving engineering. Two
 * inputs:
 *
 *   - "Alert when stale (hours)" — fires the per-org admin alert when
 *     the last *scheduled* recompute is older than this many hours.
 *     Stored in `crm_health_alert_settings.stale_hours`.
 *   - "Alert above failure %" — fires when failed/total of the latest
 *     scheduled run exceeds this percentage. Stored as an integer
 *     percent so the input round-trips losslessly.
 *
 * Blank inputs clear the override and fall back to the env/default.
 * The card always shows the current *effective* value alongside the
 * built-in default, so admins know what the sweep will use right now
 * even before they touch anything.
 *
 * The PUT endpoint is admin-gated and tenant-scoped server-side; this
 * card is only rendered for admins so non-admins never see it.
 */
function HealthAlertThresholdsCard() {
  const settings = useHealthAlertSettings();
  const save = useSaveHealthAlertSettings();
  const { toast } = useToast();
  const [staleHoursInput, setStaleHoursInput] = useState<string>("");
  const [failureRatioInput, setFailureRatioInput] = useState<string>("");
  const [hydrated, setHydrated] = useState(false);

  // Hydrate the inputs from the server the first time the query lands.
  // Blank string when no override is configured so the placeholder
  // ("e.g. 26") is visible and a save-with-blank clears the override.
  useEffect(() => {
    if (!settings.data || hydrated) return;
    const o = settings.data.override;
    setStaleHoursInput(o.staleHours !== null ? String(o.staleHours) : "");
    setFailureRatioInput(
      o.failureRatioPct !== null ? String(o.failureRatioPct) : "",
    );
    setHydrated(true);
  }, [settings.data, hydrated]);

  function parseInput(raw: string, min: number, max: number): number | null | "invalid" {
    const trimmed = raw.trim();
    if (trimmed === "") return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || !Number.isInteger(n)) return "invalid";
    if (n < min || n > max) return "invalid";
    return n;
  }

  function handleSave() {
    const stale = parseInput(staleHoursInput, 1, 168);
    if (stale === "invalid") {
      toast({
        variant: "destructive",
        title: "Invalid staleness threshold",
        description: "Enter a whole number of hours between 1 and 168, or leave blank.",
      });
      return;
    }
    const ratio = parseInput(failureRatioInput, 1, 100);
    if (ratio === "invalid") {
      toast({
        variant: "destructive",
        title: "Invalid failure threshold",
        description: "Enter a whole number between 1 and 100, or leave blank.",
      });
      return;
    }
    save.mutate(
      { staleHours: stale, failureRatioPct: ratio },
      {
        onSuccess: () => {
          toast({
            title: "Alert thresholds saved",
            description:
              "The next nightly sweep will use the new values for your org.",
          });
        },
        onError: (err) => {
          toast({
            variant: "destructive",
            title: "Couldn't save alert thresholds",
            description: err.body?.error ?? err.message,
          });
        },
      },
    );
  }

  const data = settings.data;

  return (
    <Card data-testid="card-health-alert-thresholds">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Bell className="h-4 w-4 text-amber-500" />
          Alert thresholds
        </CardTitle>
        <CardDescription>
          Tune when the nightly health-score job pages your admins.
          Blank = use the default.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {settings.isLoading ? (
          <p
            className="text-xs text-muted-foreground"
            data-testid="text-alert-thresholds-loading"
          >
            Loading thresholds…
          </p>
        ) : settings.isError || !data ? (
          <p
            className="text-xs text-muted-foreground"
            data-testid="text-alert-thresholds-error"
          >
            Couldn't load alert thresholds.
          </p>
        ) : (
          <>
            <div className="space-y-1">
              <Label htmlFor="alert-stale-hours" className="text-xs">
                Alert when stale (hours)
              </Label>
              <Input
                id="alert-stale-hours"
                type="number"
                inputMode="numeric"
                min={1}
                max={168}
                placeholder={`e.g. ${data.defaults.staleHours}`}
                value={staleHoursInput}
                onChange={(e) => setStaleHoursInput(e.target.value)}
                data-testid="input-alert-stale-hours"
              />
              <p className="text-[11px] text-muted-foreground">
                Currently {data.effective.staleHours} h
                {data.override.staleHours === null
                  ? ` (default ${data.defaults.staleHours} h)`
                  : " (org override)"}
                .
              </p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="alert-failure-pct" className="text-xs">
                Alert above failure %
              </Label>
              <Input
                id="alert-failure-pct"
                type="number"
                inputMode="numeric"
                min={1}
                max={100}
                placeholder={`e.g. ${data.defaults.failureRatioPct}`}
                value={failureRatioInput}
                onChange={(e) => setFailureRatioInput(e.target.value)}
                data-testid="input-alert-failure-pct"
              />
              <p className="text-[11px] text-muted-foreground">
                Currently {data.effective.failureRatioPct}%
                {data.override.failureRatioPct === null
                  ? ` (default ${data.defaults.failureRatioPct}%)`
                  : " (org override)"}
                .
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={handleSave}
              disabled={save.isPending}
              data-testid="button-save-alert-thresholds"
            >
              {save.isPending ? "Saving…" : "Save thresholds"}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
