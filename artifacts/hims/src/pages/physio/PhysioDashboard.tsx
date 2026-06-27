import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import {
  Activity,
  ClipboardList,
  Folder,
  ArrowRight,
  BarChart3,
  Bell,
  Check,
  Clock,
  CalendarClock,
  CalendarDays,
  Package,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  physioApi,
  type PhysioAppointment,
  type PhysioInboxRow,
  type PhysioLateCheckinSummary,
  type PhysioLateCheckinTherapistRow,
  type PhysioOverdueReview,
  type PhysioPackageStats,
  type PhysioReferral,
  type PhysioReportSummary,
  type PhysioUpcomingReview,
} from "@/lib/physio-api";
import {
  disablePush,
  enablePush,
  getPushStatus,
  type PhysioPushStatus,
} from "@/lib/physio-push";
import { PhysioSubNav } from "./components/PhysioSubNav";
import { ProgressReviewForm } from "./components/ProgressReviewForm";
import { PhysioInboxRowItem, useInbox } from "./components/PhysioInbox";
import { useOptionalAuth } from "@/contexts/AuthContext";

/**
 * Task #1172 — roles permitted to switch the "Reviews due" caseload
 * card off their personal queue and onto another physio's caseload (or
 * the org-wide picture). Aligns with the seed RBAC roles in
 * `services/rbac/seed-data.ts`: org/super admins are unrestricted by
 * design, while branch admins, hospital admins, and the medical
 * superintendent are the operational coordinators who already supervise
 * physiotherapy staffing in HIMS. `physiotherapist` (the rank-and-file
 * clinician) is intentionally omitted so the picker stays hidden for
 * the typical caseload owner — they continue to see only their own
 * queue, matching the pre-1172 behaviour and avoiding any data leakage.
 */
const PHYSIO_REVIEW_MANAGER_ROLES = new Set<string>([
  "super_admin",
  "org_admin",
  "hospital_admin",
  "medical_superintendent",
  "branch_admin",
]);

/** Selection key for the overdue-reviews picker. */
type OverduePhysioSelection = "me" | "all" | number;

/**
 * Physio dashboard — landing page for the Physiotherapy & Rehab module.
 * Shows the triaged referral queue + quick links to the main lists.
 */
function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Task #1139 — UTC-stable +/- N days helper for the late-checkin range toggle. */
function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 24 * 60 * 60 * 1000);
}

function fmtShortTime(t: string | null): string {
  if (!t) return "—";
  const m = t.match(/^(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : t;
}

export default function PhysioDashboard() {
  const today = isoDate(new Date());
  const [queue, setQueue] = useState<PhysioReferral[]>([]);
  const [summary, setSummary] = useState<PhysioReportSummary | null>(null);
  const [todaysAppts, setTodaysAppts] = useState<PhysioAppointment[]>([]);
  // Task #1104 — coordinator "patients waiting to reschedule" queue.
  // Loaded alongside the rest of the dashboard; degrades gracefully
  // (the card hides) if the fetch fails so it can never blank the page.
  const [rescheduleQueue, setRescheduleQueue] = useState<PhysioAppointment[]>([]);
  const [upcomingReviews, setUpcomingReviews] = useState<PhysioUpcomingReview[]>([]);
  const [overdueReviews, setOverdueReviews] = useState<PhysioOverdueReview[]>([]);
  // Package usage + revenue rollup for the manager widget. Loaded
  // alongside the rest of the dashboard and degrades gracefully (the
  // card hides) if the fetch fails so it can never blank the page.
  const [packageStats, setPackageStats] = useState<PhysioPackageStats | null>(null);
  // Task #1172 — managers can pivot the "Reviews due" card off their
  // own caseload onto another physio's queue (or the org-wide picture).
  // Default stays "me" so non-managers and the initial render keep the
  // pre-1172 behaviour. The selection drives both the API call and the
  // copy in the card header.
  const auth = useOptionalAuth();
  const isOverdueManager = !!auth?.user && PHYSIO_REVIEW_MANAGER_ROLES.has(auth.user.role);
  const [overdueSelection, setOverdueSelection] = useState<OverduePhysioSelection>("me");
  const [overdueLoading, setOverdueLoading] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showLate, setShowLate] = useState(false);
  // Task #1139 — therapist-lead view on the Physio dashboard. The
  // by-therapist rollup + 14-day sparkline come from a dedicated
  // aggregate endpoint that hits the same source as the per-row
  // drill-down (`physio_appointments.late_by_minutes IS NOT NULL`
  // and > 0). The range toggle re-fetches just the rollup window;
  // the sparkline payload always covers the trailing 14 days so
  // toggling the range never wipes the trend chart.
  const [lateRange, setLateRange] = useState<"today" | "7d">("today");
  // Task #1193 — clicking a therapist row in the by-therapist rollup
  // pivots the per-row drill-down (and the panel header) to that
  // therapist only. `null` means "show all therapists" (the default,
  // unfiltered view). For unassigned appointments we use the literal
  // string "unassigned" so it matches the rollup row key shape.
  const [selectedTherapistKey, setSelectedTherapistKey] = useState<
    string | null
  >(null);
  const [lateSummary, setLateSummary] = useState<PhysioLateCheckinSummary | null>(null);
  // Tri-state for the by-therapist rollup so the panel can distinguish
  // "haven't loaded yet" (loading…) from "the fetch blew up" (couldn't
  // load) — without this both look identical to a lead and an outage
  // silently masquerades as a slow request.
  const [lateSummaryStatus, setLateSummaryStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  // Task #1147 — therapist's in-app inbox (unread `physio_late_arrival`
  // and other `recipient_type='physio'` alerts targeted at this user).
  // Task #1207 — the polling state machine + mark-read mutations now
  // live in `useInbox` so the dashboard card and the global header
  // bell stay in sync.
  const inbox = useInbox({ limit: 20 });

  // Task #1209 — push opt-in card. Status drives a single UI state
  // string so the user always sees what's happening (loading,
  // unsupported, blocked, ready, enabled, server-not-configured).
  const [pushStatus, setPushStatus] = useState<PhysioPushStatus | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const s = await getPushStatus();
      if (!cancelled) setPushStatus(s);
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const handleEnablePush = useCallback(async () => {
    setPushBusy(true);
    try {
      const s = await enablePush();
      setPushStatus(s);
    } finally {
      setPushBusy(false);
    }
  }, []);
  const handleDisablePush = useCallback(async () => {
    setPushBusy(true);
    try {
      const s = await disablePush();
      setPushStatus(s);
    } finally {
      setPushBusy(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Task #1125 — also fetch today's appointments so we can roll up
        // late check-ins (any row where `lateByMinutes > 0`) into the
        // KPI bar and a drill-down list. The fetch is wrapped in
        // `allSettled` so a failure here cannot blank the queue.
        // Task #1120 — additionally fetch the next pending progress
        // reviews across the clinician's caseload for the "Next reviews
        // due" widget. Same `allSettled` shape so a failure here can
        // never blank the rest of the dashboard.
        // Task #1158 — and pull the caller's overdue progress reviews
        // so a clinician returning from leave can also triage the
        // whole overdue batch from a dedicated card instead of
        // clicking through individual J4 emails.
        // Task #1104 — also pull the coordinator reschedule queue so a
        // dedicated card can list patients waiting for a new slot. Same
        // `allSettled` shape so a failure here can never blank the rest
        // of the dashboard.
        const [r, sRes, aRes, rvRes, oRes, pkgRes, rqRes] = await Promise.allSettled([
          physioApi.queueReferrals(),
          physioApi.reportSummary(),
          physioApi.listAppointments({ from: today, to: today, limit: 500 }),
          physioApi.upcomingReviews(10),
          physioApi.listOverdueReviews("me"),
          physioApi.packageStats(),
          physioApi.rescheduleQueue(),
        ]);
        if (cancelled) return;
        if (r.status === "fulfilled") setQueue(r.value.referrals);
        else setError((r.reason as Error).message);
        if (sRes.status === "fulfilled") setSummary(sRes.value);
        if (aRes.status === "fulfilled") setTodaysAppts(aRes.value.appointments);
        if (rvRes.status === "fulfilled") setUpcomingReviews(rvRes.value.reviews);
        if (oRes.status === "fulfilled") setOverdueReviews(oRes.value.reviews);
        if (pkgRes.status === "fulfilled") setPackageStats(pkgRes.value);
        if (rqRes.status === "fulfilled") setRescheduleQueue(rqRes.value.appointments);
      } finally {
        if (!cancelled) {
          setLoading(false);
          setOverdueLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [today]);

  // Task #1172 — re-fetch the overdue card when a manager flips the
  // selector. Skipped on the very first render so we don't double-fire
  // alongside the bulk dashboard fetch above (which already issues
  // `listOverdueReviews("me")` on mount). The guard is a ref rather
  // than `selection === "me"` so that switching back to "My caseload"
  // after viewing another physio still re-fetches and replaces the
  // stale team-wide rows — otherwise the card would keep showing
  // someone else's caseload under the "My caseload" label.
  const overdueDidMount = useRef(false);
  useEffect(() => {
    if (!overdueDidMount.current) {
      overdueDidMount.current = true;
      return;
    }
    let cancelled = false;
    setOverdueLoading(true);
    (async () => {
      try {
        const res = await physioApi.listOverdueReviews(overdueSelection);
        if (cancelled) return;
        setOverdueReviews(res.reviews);
      } catch {
        if (cancelled) return;
        setOverdueReviews([]);
      } finally {
        if (!cancelled) setOverdueLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [overdueSelection]);

  // Task #1139 — load the by-therapist rollup + 14-day sparkline
  // whenever the range toggle changes. Wrapped in its own effect so
  // a failure here can never blank the rest of the dashboard, and
  // re-fetching when the lead flips Today ↔ Last 7 days does not
  // re-trigger any of the heavier dashboard queries above.
  useEffect(() => {
    let cancelled = false;
    const to = today;
    const from = lateRange === "today" ? today : isoDate(addDays(new Date(today), -6));
    setLateSummaryStatus("loading");
    (async () => {
      try {
        const summary = await physioApi.lateCheckinSummary({
          from,
          to,
          trendDays: 14,
        });
        if (cancelled) return;
        setLateSummary(summary);
        setLateSummaryStatus("ready");
      } catch {
        if (cancelled) return;
        setLateSummary(null);
        setLateSummaryStatus("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [today, lateRange]);

  // Source of truth matches the schedule row badge — the appointments
  // route stamps `lateByMinutes` from `physio_appointments.late_by_minutes`
  // (see `routes/physio/sessions.ts`), so filtering on `> 0` here gives
  // the same set the schedule highlights.
  const allLateAppointments = useMemo(
    () =>
      todaysAppts
        .filter((a) => a.lateByMinutes != null && a.lateByMinutes > 0)
        .sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [todaysAppts],
  );
  // Task #1193 — when a lead clicks a therapist row in the rollup we
  // narrow the per-row drill-down (table-physio-dashboard-late) to
  // that therapist's late check-ins only. The KPI tile + total
  // counters keep showing the unfiltered numbers so the headline
  // figure doesn't shift when the lead is just slicing the data.
  const lateAppointments = useMemo(() => {
    if (selectedTherapistKey == null) return allLateAppointments;
    return allLateAppointments.filter((a) => {
      const key = a.physioId == null ? "unassigned" : String(a.physioId);
      return key === selectedTherapistKey;
    });
  }, [allLateAppointments, selectedTherapistKey]);
  const lateCount = allLateAppointments.length;
  const totalLateMinutes = useMemo(
    () => allLateAppointments.reduce((acc, a) => acc + (a.lateByMinutes ?? 0), 0),
    [allLateAppointments],
  );
  // Pretty label for the active therapist filter so the panel header
  // can say "Showing Dr. Smith" instead of just "#7".
  const selectedTherapistLabel = useMemo(() => {
    if (selectedTherapistKey == null) return null;
    if (selectedTherapistKey === "unassigned") return "Unassigned";
    const match = allLateAppointments.find(
      (a) => a.physioId != null && String(a.physioId) === selectedTherapistKey,
    );
    if (match?.physioName) return match.physioName;
    return `#${selectedTherapistKey}`;
  }, [selectedTherapistKey, allLateAppointments]);
  const filteredLateCount = lateAppointments.length;
  const filteredLateMinutes = useMemo(
    () => lateAppointments.reduce((acc, a) => acc + (a.lateByMinutes ?? 0), 0),
    [lateAppointments],
  );

  return (
    <div className="p-6 max-w-6xl mx-auto" data-testid="page-physio-dashboard">
      <PhysioSubNav />
      <div className="flex items-center gap-3 mb-1">
        <Activity className="h-7 w-7 text-emerald-600" />
        <h1 className="text-2xl font-semibold" data-testid="text-physio-dashboard-title">
          Physiotherapy &amp; Rehabilitation
        </h1>
      </div>
      <p className="text-sm text-muted-foreground mb-6">
        Triaged referral queue, ongoing care episodes, and clinical workflow tools.
      </p>

      {summary ? (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-6" data-testid="row-physio-dashboard-kpis">
          <DashKpi label="Active episodes" value={summary.episodes.active} testid="kpi-physio-dashboard-episodes-active" />
          <DashKpi label="Pending referrals" value={summary.referrals.pending} testid="kpi-physio-dashboard-referrals-pending" />
          <DashKpi label="Attendance" value={`${summary.sessions.attendanceRate}%`} testid="kpi-physio-dashboard-attendance" />
          <DashKpi label="Avg pain" value={summary.sessions.avgPainScore} testid="kpi-physio-dashboard-avg-pain" />
          <LateCheckinsKpi
            count={lateCount}
            totalMinutes={totalLateMinutes}
            expanded={showLate}
            onToggle={() => setShowLate((v) => !v)}
          />
        </div>
      ) : null}

      {showLate && (
        <div
          id="panel-physio-dashboard-late-checkins"
          className="rounded-md border bg-card mb-6"
          data-testid="panel-physio-dashboard-late-checkins"
        >
          <div className="px-4 py-3 border-b flex items-center gap-2 flex-wrap">
            <Clock className="h-4 w-4 text-amber-600" />
            <h2 className="text-sm font-medium">Late check-ins today</h2>
            <span className="text-xs text-muted-foreground">
              {lateCount === 0
                ? "No late arrivals"
                : `${lateCount} patient${lateCount === 1 ? "" : "s"} · ${totalLateMinutes} min total`}
            </span>
            {/* Task #1193 — when a therapist row in the rollup is
                clicked, surface the active filter in the panel header
                with a clearly-visible "Clear" affordance so the lead
                always knows whether they're looking at the full list
                or a single-therapist slice. */}
            {selectedTherapistKey != null && (
              <span
                className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 px-2 py-0.5 text-xs"
                data-testid="chip-physio-dashboard-late-filter"
              >
                <span>
                  Showing {selectedTherapistLabel} ·{" "}
                  {filteredLateCount} late · {filteredLateMinutes}m
                </span>
                <button
                  type="button"
                  className="ml-1 underline decoration-dotted hover:no-underline"
                  onClick={() => setSelectedTherapistKey(null)}
                  data-testid="btn-physio-dashboard-late-filter-clear"
                  aria-label="Show late check-ins for all therapists"
                >
                  All therapists
                </button>
              </span>
            )}
            <Link
              href="/physio/schedule"
              className="ml-auto text-xs text-emerald-700 hover:underline"
              data-testid="link-physio-dashboard-late-schedule"
            >
              Open schedule
            </Link>
          </div>
          {/* Task #1139 — 14-day sparkline + by-therapist rollup. The
              sparkline is always shown so a lead can spot recurring
              pattern weeks even when today happens to be quiet, and
              the rollup has its own range toggle (Today / Last 7 days)
              so the lead can pivot between "what happened today" and
              "who's been late repeatedly". */}
          <LateTrendSparkline
            summary={lateSummary}
            status={lateSummaryStatus}
            selectedKey={selectedTherapistKey}
            selectedLabel={selectedTherapistLabel}
          />
          <LateByTherapistSection
            summary={lateSummary}
            status={lateSummaryStatus}
            range={lateRange}
            onRangeChange={setLateRange}
            selectedKey={selectedTherapistKey}
            onSelect={setSelectedTherapistKey}
          />
          {lateCount === 0 ? (
            <div
              className="p-6 text-sm text-muted-foreground"
              data-testid="text-physio-dashboard-late-empty"
            >
              No late check-ins recorded for {today}.
            </div>
          ) : filteredLateCount === 0 ? (
            <div
              className="p-6 text-sm text-muted-foreground"
              data-testid="text-physio-dashboard-late-filter-empty"
            >
              No late check-ins for {selectedTherapistLabel} today.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="table-physio-dashboard-late">
                <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide">
                  <tr>
                    <th className="px-4 py-2 w-24">Time</th>
                    <th className="px-4 py-2">Patient</th>
                    <th className="px-4 py-2">Therapist</th>
                    <th className="px-4 py-2 text-right w-32">Minutes late</th>
                  </tr>
                </thead>
                <tbody>
                  {lateAppointments.map((a) => (
                    <tr
                      key={a.id}
                      className="border-t"
                      data-testid={`row-physio-dashboard-late-${a.id}`}
                    >
                      <td className="px-4 py-2 font-mono text-xs">{fmtShortTime(a.startTime)}</td>
                      {/* Task #1140 — show the patient/therapist name as
                          the primary label and tuck the raw ID below in
                          muted text so receptionists and therapist leads
                          can act on the row without flipping to the
                          schedule. Falls back to the bare `#id` when the
                          server-side join produced no name (e.g.
                          unassigned therapist or deleted patient). */}
                      <td className="px-4 py-2">
                        {a.patientName ? (
                          <div>
                            <div data-testid={`text-physio-dashboard-late-patient-${a.id}`}>
                              {a.patientName}
                            </div>
                            <div className="text-xs text-muted-foreground">#{a.patientId}</div>
                          </div>
                        ) : (
                          <span data-testid={`text-physio-dashboard-late-patient-${a.id}`}>
                            #{a.patientId}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2">
                        {a.physioId == null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : a.physioName ? (
                          <div>
                            <div data-testid={`text-physio-dashboard-late-therapist-${a.id}`}>
                              {a.physioName}
                            </div>
                            <div className="text-xs text-muted-foreground">#{a.physioId}</div>
                          </div>
                        ) : (
                          <span data-testid={`text-physio-dashboard-late-therapist-${a.id}`}>
                            #{a.physioId}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <span
                          className="px-2 py-0.5 rounded text-xs bg-amber-100 text-amber-800"
                          data-testid={`badge-physio-dashboard-late-${a.id}`}
                        >
                          +{a.lateByMinutes}m
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <RescheduleQueueCard
        rows={rescheduleQueue}
        loading={loading}
        onHandled={(id) =>
          setRescheduleQueue((prev) => prev.filter((a) => a.id !== id))
        }
      />

      <div className="grid sm:grid-cols-3 gap-3 mb-6">
        <Link href="/physio/referrals" className="rounded-md border bg-card p-4 hover:bg-accent flex items-center gap-3" data-testid="link-physio-referrals">
          <ClipboardList className="h-5 w-5 text-emerald-600" />
          <div className="flex-1">
            <div className="text-sm font-medium">Referrals</div>
            <div className="text-xs text-muted-foreground">Inbox &amp; create new referrals</div>
          </div>
          <ArrowRight className="h-4 w-4 text-muted-foreground" />
        </Link>
        <Link href="/physio/episodes" className="rounded-md border bg-card p-4 hover:bg-accent flex items-center gap-3" data-testid="link-physio-episodes">
          <Folder className="h-5 w-5 text-emerald-600" />
          <div className="flex-1">
            <div className="text-sm font-medium">Care Episodes</div>
            <div className="text-xs text-muted-foreground">Active &amp; discharged episodes</div>
          </div>
          <ArrowRight className="h-4 w-4 text-muted-foreground" />
        </Link>
        <Link href="/physio/reports" className="rounded-md border bg-card p-4 hover:bg-accent flex items-center gap-3" data-testid="link-physio-reports">
          <BarChart3 className="h-5 w-5 text-emerald-600" />
          <div className="flex-1">
            <div className="text-sm font-medium">Reports &amp; analytics</div>
            <div className="text-xs text-muted-foreground">Outcomes, attendance, AI recap</div>
          </div>
          <ArrowRight className="h-4 w-4 text-muted-foreground" />
        </Link>
      </div>

      <InboxCard
        rows={inbox.rows}
        unreadCount={inbox.unreadCount}
        error={inbox.error}
        onMarkRead={inbox.markRead}
        onMarkAllRead={inbox.markAllRead}
      />

      <PushOptInCard
        status={pushStatus}
        busy={pushBusy}
        onEnable={handleEnablePush}
        onDisable={handleDisablePush}
      />

      <UpcomingReviewsCard
        reviews={upcomingReviews}
        today={today}
        loading={loading}
        onResolve={(id) =>
          setUpcomingReviews((prev) => prev.filter((r) => r.id !== id))
        }
      />

      <OverdueReviewsCard
        reviews={overdueReviews}
        loading={overdueLoading || loading}
        canManage={isOverdueManager}
        selection={overdueSelection}
        onSelectionChange={setOverdueSelection}
        currentUserId={auth?.user?.id ?? null}
        onResolve={(id) =>
          setOverdueReviews((prev) => prev.filter((r) => r.id !== id))
        }
      />

      <PackageUsageCard stats={packageStats} loading={loading} today={today} />

      <div className="rounded-md border bg-card">
        <div className="px-4 py-3 border-b flex items-center justify-between">
          <h2 className="text-sm font-medium">Referral queue</h2>
          <Link href="/physio/referrals" className="text-xs text-muted-foreground hover:underline" data-testid="link-physio-referrals-all">
            View all
          </Link>
        </div>
        {loading ? (
          <div className="p-6 text-sm text-muted-foreground">Loading…</div>
        ) : error ? (
          <div className="p-6 text-sm text-red-600" data-testid="text-physio-queue-error">
            {error}
          </div>
        ) : queue.length === 0 ? (
          <div className="p-6 text-sm text-muted-foreground" data-testid="text-physio-queue-empty">
            No pending referrals. The queue is clear.
          </div>
        ) : (
          <ul className="divide-y" data-testid="list-physio-queue">
            {queue.slice(0, 10).map((r) => (
              <li key={r.id} className="px-4 py-2 flex items-center gap-3">
                <span
                  className={`h-2 w-2 rounded-full ${
                    r.urgency === "immediate"
                      ? "bg-red-500"
                      : r.urgency === "urgent"
                      ? "bg-amber-500"
                      : "bg-slate-400"
                  }`}
                  aria-label={r.urgency}
                />
                <span className="font-mono text-xs">{r.referralNumber}</span>
                <span className="text-sm">#{r.patientId}</span>
                <span className="text-sm text-muted-foreground truncate max-w-[40ch]">{r.diagnosis ?? r.referralReason ?? "—"}</span>
                <span className="ml-auto text-xs text-muted-foreground capitalize">{r.referralStatus.replace("_", " ")}</span>
                <Link href={`/physio/referrals/${r.id}`} className="text-xs text-emerald-700 hover:underline">
                  Open
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * Task #1104 — format an ISO timestamp into a short, human "requested
 * on" label for the reschedule queue. Falls back to an em-dash when the
 * value is missing so the cell never renders "Invalid Date".
 */
function fmtRequestedOn(ts: string | null | undefined): string {
  if (!ts) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Task #1104 — "Patients waiting to reschedule" coordinator queue.
 *
 * Reschedule requests land in `physio_notifications_log` as in-app
 * notifications, but coordinators previously had to scroll the generic
 * notifications drawer to find them. This card lists every open request
 * (scheduled appointments with a non-null `reschedule_requested_at`)
 * with the patient name, the originally-booked slot, when they asked,
 * the reason they gave, and a "Mark handled" action that clears the
 * request so it drops out of the queue.
 *
 * The header shows a counter badge with the open count. The card hides
 * itself entirely when the queue is empty (and not loading) so it never
 * adds clutter to a clean dashboard.
 */
function RescheduleQueueCard({
  rows,
  loading,
  onHandled,
}: {
  rows: PhysioAppointment[];
  loading: boolean;
  onHandled: (id: number) => void;
}) {
  const { toast } = useToast();
  const [busyId, setBusyId] = useState<number | null>(null);
  const count = rows.length;

  const handleMarkHandled = useCallback(
    async (id: number) => {
      setBusyId(id);
      try {
        await physioApi.clearReschedule(id);
        onHandled(id);
        toast({ title: "Reschedule request marked handled" });
      } catch (err) {
        toast({
          title: "Couldn't mark handled",
          description: (err as Error).message,
          variant: "destructive",
        });
      } finally {
        setBusyId(null);
      }
    },
    [onHandled, toast],
  );

  // Hide the card entirely when there's nothing to show and we're not
  // still loading — keeps the dashboard tidy for orgs/branches with no
  // open reschedule requests.
  if (!loading && count === 0) return null;

  return (
    <div
      className="rounded-md border bg-card mb-6"
      data-testid="card-physio-reschedule-queue"
    >
      <div className="px-4 py-3 border-b flex items-center gap-2">
        <CalendarClock className="h-4 w-4 text-emerald-600" />
        <h2 className="text-sm font-medium">Patients waiting to reschedule</h2>
        {count > 0 && (
          <span
            className="inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full bg-amber-100 text-amber-800 text-xs font-medium"
            data-testid="badge-physio-reschedule-queue-count"
          >
            {count}
          </span>
        )}
      </div>
      {loading ? (
        <div className="p-6 text-sm text-muted-foreground">Loading…</div>
      ) : (
        <ul className="divide-y" data-testid="list-physio-reschedule-queue">
          {rows.map((a) => (
            <li
              key={a.id}
              className="px-4 py-2 flex items-center gap-3 flex-wrap"
              data-testid={`row-physio-reschedule-${a.id}`}
            >
              <div className="min-w-[12ch]">
                {a.patientName ? (
                  <div>
                    <div
                      className="text-sm font-medium"
                      data-testid={`text-physio-reschedule-patient-${a.id}`}
                    >
                      {a.patientName}
                    </div>
                    <div className="text-xs text-muted-foreground">#{a.patientId}</div>
                  </div>
                ) : (
                  <span
                    className="text-sm"
                    data-testid={`text-physio-reschedule-patient-${a.id}`}
                  >
                    #{a.patientId}
                  </span>
                )}
              </div>
              <span className="text-xs text-muted-foreground font-mono">
                {a.appointmentDate} {fmtShortTime(a.startTime)}
              </span>
              <span
                className="text-sm text-muted-foreground truncate max-w-[36ch]"
                data-testid={`text-physio-reschedule-reason-${a.id}`}
              >
                {a.rescheduleRequestReason || "No reason given"}
              </span>
              <span
                className="ml-auto text-xs text-muted-foreground"
                data-testid={`text-physio-reschedule-requested-${a.id}`}
              >
                Asked {fmtRequestedOn(a.rescheduleRequestedAt)}
              </span>
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2"
                disabled={busyId === a.id}
                onClick={() => handleMarkHandled(a.id)}
                data-testid={`btn-physio-reschedule-handled-${a.id}`}
              >
                <Check className="h-3.5 w-3.5 mr-1" />
                {busyId === a.id ? "Saving…" : "Mark handled"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Task #1120 — categorise a pending review row by its `scheduled_date`
 * relative to today. Comparison is purely on the calendar date string
 * (both sides are `YYYY-MM-DD`) so we don't get bitten by timezone
 * drift between the server (which stores a `date` column) and the
 * browser (which would otherwise parse the string as midnight UTC).
 */
type ReviewBucket = "overdue" | "today" | "upcoming" | "unscheduled";
function bucketReview(scheduled: string | null, today: string): ReviewBucket {
  if (!scheduled) return "unscheduled";
  if (scheduled < today) return "overdue";
  if (scheduled === today) return "today";
  return "upcoming";
}

function fmtPatientName(r: PhysioUpcomingReview): string {
  const first = r.patientFirstName?.trim() ?? "";
  const last = r.patientLastName?.trim() ?? "";
  const full = `${first} ${last}`.trim();
  return full.length > 0 ? full : `#${r.patientId}`;
}

function fmtDaysOffset(scheduled: string | null, today: string): string {
  if (!scheduled) return "Unscheduled";
  // Parse as UTC midnight on both sides so the day delta is integer
  // even across DST boundaries.
  const [sy, sm, sd] = scheduled.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  const s = Date.UTC(sy, sm - 1, sd);
  const t = Date.UTC(ty, tm - 1, td);
  const diffDays = Math.round((s - t) / (24 * 60 * 60 * 1000));
  if (diffDays === 0) return "Today";
  if (diffDays === -1) return "1 day overdue";
  if (diffDays < 0) return `${Math.abs(diffDays)} days overdue`;
  if (diffDays === 1) return "Tomorrow";
  return `In ${diffDays} days`;
}

/**
 * Task #1120 — "Next reviews due" widget for the physio dashboard.
 *
 * Renders the next N pending progress reviews scoped to the caller's
 * caseload. Rows are pre-sorted by `scheduled_date` (the API does
 * the ordering), so overdue reviews always show up first. Each row
 * deep-links to the episode page where the clinician completes the
 * review.
 */
function UpcomingReviewsCard({
  reviews,
  today,
  loading,
  onResolve,
}: {
  reviews: PhysioUpcomingReview[];
  today: string;
  loading: boolean;
  // Task #1154 — invoked when an inline Complete or Reschedule action
  // resolves a row so the parent can drop it from the widget and the
  // overdue / today summary updates in place (no full reload).
  onResolve: (id: number) => void;
}) {
  const { toast } = useToast();
  const overdueCount = useMemo(
    () => reviews.filter((r) => bucketReview(r.scheduledDate, today) === "overdue").length,
    [reviews, today],
  );
  const todayCount = useMemo(
    () => reviews.filter((r) => bucketReview(r.scheduledDate, today) === "today").length,
    [reviews, today],
  );

  // Task #1154 — the row whose review form is open in the modal (or
  // `null` when the dialog is closed). The full clinical review form
  // (shared with the episode page) renders inside, pre-filled with the
  // episode this row surfaced.
  const [completing, setCompleting] = useState<PhysioUpcomingReview | null>(null);
  // Inline reschedule state: the row id whose date picker is open, the
  // edited date, and a busy flag so the Save button can show progress
  // and disable the right row.
  const [reschedulingId, setReschedulingId] = useState<number | null>(null);
  const [editingDate, setEditingDate] = useState<string>("");
  const [rescheduleBusy, setRescheduleBusy] = useState<number | null>(null);

  const handleReschedule = async (r: PhysioUpcomingReview) => {
    if (!editingDate || editingDate === r.scheduledDate) return;
    setRescheduleBusy(r.id);
    try {
      await physioApi.rescheduleReview(r.id, editingDate);
      onResolve(r.id);
      setReschedulingId(null);
      setEditingDate("");
      toast({ title: "Review rescheduled" });
    } catch (e) {
      toast({
        title: "Could not reschedule review",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setRescheduleBusy(null);
    }
  };

  return (
    <div
      className="rounded-md border bg-card mb-6"
      data-testid="card-physio-dashboard-upcoming-reviews"
    >
      <div className="px-4 py-3 border-b flex items-center gap-2">
        <CalendarClock className="h-4 w-4 text-emerald-600" />
        <h2 className="text-sm font-medium">Next reviews due</h2>
        {(overdueCount > 0 || todayCount > 0) && (
          <span
            className="text-xs text-muted-foreground"
            data-testid="text-physio-dashboard-upcoming-reviews-summary"
          >
            {overdueCount > 0 && (
              <span className="text-red-700 font-medium">
                {overdueCount} overdue
              </span>
            )}
            {overdueCount > 0 && todayCount > 0 ? " · " : ""}
            {todayCount > 0 && (
              <span className="text-amber-700 font-medium">{todayCount} today</span>
            )}
          </span>
        )}
      </div>
      {loading ? (
        <div className="p-6 text-sm text-muted-foreground">Loading…</div>
      ) : reviews.length === 0 ? (
        <div
          className="p-6 text-sm text-muted-foreground"
          data-testid="text-physio-dashboard-upcoming-reviews-empty"
        >
          No progress reviews are currently due. Your caseload is up to date.
        </div>
      ) : (
        <ul className="divide-y" data-testid="list-physio-dashboard-upcoming-reviews">
          {reviews.map((r) => {
            const bucket = bucketReview(r.scheduledDate, today);
            const dotClass =
              bucket === "overdue"
                ? "bg-red-500"
                : bucket === "today"
                  ? "bg-amber-500"
                  : bucket === "upcoming"
                    ? "bg-emerald-500"
                    : "bg-slate-300";
            const labelClass =
              bucket === "overdue"
                ? "text-red-700"
                : bucket === "today"
                  ? "text-amber-700"
                  : "text-muted-foreground";
            const rowClass =
              bucket === "overdue"
                ? "bg-red-50/60"
                : bucket === "today"
                  ? "bg-amber-50/60"
                  : "";
            const isRescheduling = reschedulingId === r.id;
            const isSavingReschedule = rescheduleBusy === r.id;
            return (
              <li
                key={r.id}
                className={`px-4 py-2 flex flex-col gap-2 ${rowClass}`}
                data-testid={`row-physio-dashboard-upcoming-review-${r.id}`}
                data-bucket={bucket}
              >
                <div className="flex items-center gap-3 flex-wrap">
                  <span
                    className={`h-2 w-2 rounded-full ${dotClass}`}
                    aria-label={bucket}
                    data-testid={`dot-physio-dashboard-upcoming-review-${r.id}`}
                  />
                  <span className="font-mono text-xs">
                    {r.episodeNumber ?? `EP-${r.episodeId}`}
                  </span>
                  <span className="text-sm font-medium">{fmtPatientName(r)}</span>
                  {r.patientMrn && (
                    <span className="text-xs text-muted-foreground">{r.patientMrn}</span>
                  )}
                  <span className="text-sm text-muted-foreground truncate max-w-[32ch]">
                    {r.diagnosis ?? r.bodyRegion ?? "—"}
                  </span>
                  <span
                    className={`ml-auto text-xs font-medium ${labelClass}`}
                    data-testid={`label-physio-dashboard-upcoming-review-${r.id}`}
                  >
                    {fmtDaysOffset(r.scheduledDate, today)}
                  </span>
                  {/*
                    Task #1154 — inline actions. "Complete review" opens
                    the full clinical review form in a modal (pre-filled
                    with this episode); "Reschedule" parks the pending
                    placeholder on a new date inline. Server-side RBAC
                    matches the episode page (createReview →
                    physio_assessments.create; rescheduleReview →
                    physio_assessments.edit), so a clinician without
                    permission gets a 403 toast on submit rather than a
                    hidden button — same pattern as the overdue card.
                  */}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setCompleting(r)}
                    disabled={isRescheduling}
                    data-testid={`button-physio-dashboard-upcoming-review-complete-${r.id}`}
                  >
                    <Check className="h-3 w-3 mr-1" />
                    Complete review
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setReschedulingId(r.id);
                      setEditingDate(r.scheduledDate ?? today);
                    }}
                    disabled={isRescheduling}
                    data-testid={`button-physio-dashboard-upcoming-review-reschedule-${r.id}`}
                  >
                    <CalendarDays className="h-3 w-3 mr-1" />
                    Reschedule
                  </Button>
                  <Link
                    href={`/physio/episodes/${r.episodeId}`}
                    className="text-xs text-emerald-700 hover:underline"
                    data-testid={`link-physio-dashboard-upcoming-review-${r.id}`}
                  >
                    Open
                  </Link>
                </div>
                {isRescheduling && (
                  <div
                    className="flex items-center gap-2 flex-wrap pl-1"
                    data-testid={`row-physio-dashboard-upcoming-review-reschedule-${r.id}`}
                  >
                    <label
                      className="text-xs text-muted-foreground"
                      htmlFor={`upcoming-reschedule-${r.id}`}
                    >
                      New date:
                    </label>
                    <Input
                      id={`upcoming-reschedule-${r.id}`}
                      type="date"
                      className="h-8 w-44 text-xs"
                      value={editingDate}
                      onChange={(e) => setEditingDate(e.target.value)}
                      data-testid={`input-physio-dashboard-upcoming-review-reschedule-${r.id}`}
                    />
                    <Button
                      size="sm"
                      onClick={() => void handleReschedule(r)}
                      disabled={
                        isSavingReschedule ||
                        !editingDate ||
                        editingDate === r.scheduledDate
                      }
                      data-testid={`button-physio-dashboard-upcoming-review-reschedule-save-${r.id}`}
                    >
                      {isSavingReschedule ? "Saving…" : "Save"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setReschedulingId(null);
                        setEditingDate("");
                      }}
                      disabled={isSavingReschedule}
                      data-testid={`button-physio-dashboard-upcoming-review-reschedule-cancel-${r.id}`}
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/*
        Task #1154 — the "Complete review" modal. Renders the same
        clinical review form used on the episode page (layout="modal"),
        pre-filled with the surfaced episode. On a successful create the
        row is dropped from the widget and the dialog closes; the form
        owns its own success/error toasts.
      */}
      <Dialog
        open={completing != null}
        onOpenChange={(open) => {
          if (!open) setCompleting(null);
        }}
      >
        <DialogContent
          className="max-w-3xl max-h-[85vh] overflow-y-auto"
          data-testid="dialog-physio-dashboard-complete-review"
        >
          <DialogHeader>
            <DialogTitle>Complete progress review</DialogTitle>
            {completing && (
              <DialogDescription data-testid="text-physio-dashboard-complete-review-context">
                {(completing.episodeNumber ?? `EP-${completing.episodeId}`)} ·{" "}
                {fmtPatientName(completing)}
              </DialogDescription>
            )}
          </DialogHeader>
          {completing && (
            <ProgressReviewForm
              layout="modal"
              episodeId={completing.episodeId}
              onSaved={(_review, isEdit) => {
                if (!isEdit && completing) onResolve(completing.id);
                setCompleting(null);
              }}
              onCancel={() => setCompleting(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * Task #1158 — "Reviews due" caseload card.
 *
 * Lists every overdue progress review the J4 cron is currently
 * pinging this clinician about. Each row deep-links into the
 * episode's Progress tab (`?tab=reviews`) so a single click takes
 * the physio straight to the place where they can record the review.
 *
 * Sits underneath the Task #1120 "Next reviews due" widget, which
 * looks at a broader horizon (overdue + today + upcoming, capped at
 * N rows). This card is the dedicated batch-triage view for strictly
 * overdue work, with its own deep-link target (the Progress tab).
 *
 * Empty state intentionally celebrates "all clear" — a busy
 * clinician should be able to glance at the dashboard and know
 * whether any catch-up work is waiting without having to read the
 * row count.
 */
function OverdueReviewsCard({
  reviews,
  loading,
  canManage,
  selection,
  onSelectionChange,
  currentUserId,
  onResolve,
}: {
  reviews: PhysioOverdueReview[];
  loading: boolean;
  /** Task #1172 — show the per-physio picker only for manager-class roles. */
  canManage: boolean;
  selection: OverduePhysioSelection;
  onSelectionChange: (next: OverduePhysioSelection) => void;
  currentUserId: number | null;
  // Task #1173 — invoked when an inline Complete or Reschedule action
  // succeeds so the parent can drop the row from the widget without
  // a full page reload. Counts and the empty state then update in
  // place from the parent's state.
  onResolve: (id: number) => void;
}) {
  const { toast } = useToast();
  // `null` = no row in reschedule mode; otherwise the review id whose
  // date picker is currently open. Tracked at the card level so only
  // one row is in edit mode at a time.
  const [reschedulingId, setReschedulingId] = useState<number | null>(null);
  const [editingDate, setEditingDate] = useState<string>("");
  // Per-row busy state so the spinner labels track the action that
  // is actually in flight ("Completing…" vs "Saving…") and the right
  // row is disabled while a request is pending.
  const [busy, setBusy] = useState<{ id: number; kind: "complete" | "reschedule" } | null>(
    null,
  );
  // Task #1254 — inline "Complete review" popover state. `completingId`
  // is the row whose quick-note popover is open; the three fields hold
  // the optional clinical content the clinician can jot down before
  // filing the review. All three are optional — an empty submission
  // still posts `{ episodeId }` so the "just clear the nag" flow keeps
  // working. Tracked at the card level so only one popover is open at a
  // time, and reset whenever the popover closes.
  const [completingId, setCompletingId] = useState<number | null>(null);
  const [painScore, setPainScore] = useState<string>("");
  const [decision, setDecision] = useState<string>("");
  const [note, setNote] = useState<string>("");

  const resetCompleteForm = () => {
    setPainScore("");
    setDecision("");
    setNote("");
  };
  const count = reviews.length;
  // Task #1172 — derive the per-physio dropdown options from the rows
  // currently in scope (the "all" view is the natural source). This
  // avoids a new endpoint just to populate the picker — managers see
  // every physio that has overdue work right now, which is the only
  // set they need to triage. The current user is filtered out because
  // they already have the dedicated "My caseload" entry above.
  const perPhysioIds = useMemo(() => {
    const ids = new Set<number>();
    for (const r of reviews) {
      if (r.primaryPhysioId == null) continue;
      if (currentUserId != null && r.primaryPhysioId === currentUserId) continue;
      ids.add(r.primaryPhysioId);
    }
    return Array.from(ids).sort((a, b) => a - b);
  }, [reviews, currentUserId]);

  // Task #1256 — resolve a physio's display name from the rows in
  // scope so the picker and list show "Dr. Jane Doe" rather than the
  // bare numeric id. Falls back to "Physio #N" when the name can't be
  // resolved (e.g. the physio has no overdue rows in the current view,
  // so we never learned their name).
  const physioNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const r of reviews) {
      if (r.primaryPhysioId == null) continue;
      if (r.primaryPhysioName && !map.has(r.primaryPhysioId)) {
        map.set(r.primaryPhysioId, r.primaryPhysioName);
      }
    }
    return map;
  }, [reviews]);
  const physioLabel = (id: number) => {
    const name = physioNameById.get(id);
    return name ? `${name} (#${id})` : `Physio #${id}`;
  };

  // Task #1172 — header copy mirrors the active selection so it's
  // obvious whose caseload the row count refers to. Keeps the
  // pre-1172 wording for "me" so existing tests / docs still match.
  const scopeLabel =
    selection === "me"
      ? "on your caseload"
      : selection === "all"
        ? "across the team"
        : `for physio #${selection}`;
  const selectValue =
    selection === "me" ? "me" : selection === "all" ? "all" : String(selection);

  const handleComplete = async (r: PhysioOverdueReview) => {
    setBusy({ id: r.id, kind: "complete" });
    try {
      // Same endpoint the Progress tab's "Mark complete" CTA targets;
      // the POST handler DELETEs the pending placeholder and inserts
      // a completed row in the same transaction, so the J4 cron stops
      // nagging on this episode immediately.
      //
      // Task #1254 — fold in any quick clinical content the clinician
      // typed into the inline popover. Every field is optional: a blank
      // popover still posts `{ episodeId }`, preserving the original
      // "just clear the nag" behaviour. A pain score is only sent when
      // it parses to a valid 0–10 integer; the decision and note are
      // only sent when non-empty so we never overwrite the record with
      // empty strings.
      const body: Record<string, unknown> = { episodeId: r.episodeId };
      const pain = Number(painScore);
      if (
        painScore.trim() !== "" &&
        Number.isInteger(pain) &&
        pain >= 0 &&
        pain <= 10
      ) {
        body.painScore = pain;
      }
      if (decision) body.clinicalDecision = decision;
      const trimmedNote = note.trim();
      if (trimmedNote) body.planModificationNotes = trimmedNote;
      await physioApi.createReview(body);
      onResolve(r.id);
      setCompletingId(null);
      resetCompleteForm();
      toast({ title: "Review marked complete" });
    } catch (e) {
      toast({
        title: "Could not complete review",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  const handleReschedule = async (r: PhysioOverdueReview) => {
    if (!editingDate || editingDate === r.scheduledDate) return;
    setBusy({ id: r.id, kind: "reschedule" });
    try {
      await physioApi.rescheduleReview(r.id, editingDate);
      onResolve(r.id);
      setReschedulingId(null);
      setEditingDate("");
      toast({ title: "Review rescheduled" });
    } catch (e) {
      toast({
        title: "Could not reschedule review",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="rounded-md border bg-card mb-6"
      data-testid="card-physio-dashboard-overdue-reviews"
    >
      <div className="px-4 py-3 border-b flex items-center gap-2">
        <CalendarClock className="h-4 w-4 text-emerald-700" />
        <h2 className="text-sm font-medium">Reviews due</h2>
        <span
          className="text-xs text-muted-foreground"
          data-testid="text-physio-dashboard-overdue-reviews-count"
        >
          {loading
            ? "Loading…"
            : count === 0
              ? "All caught up"
              : selection === "me"
                ? `${count} overdue review${count === 1 ? "" : "s"} on your caseload`
                : `${count} overdue review${count === 1 ? "" : "s"} ${scopeLabel}`}
        </span>
        {canManage && (
          <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            <span>Caseload</span>
            <select
              className="h-7 rounded border bg-background px-2 text-xs"
              data-testid="select-physio-dashboard-overdue-reviews-physio"
              value={selectValue}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "me") onSelectionChange("me");
                else if (v === "all") onSelectionChange("all");
                else {
                  const n = Number(v);
                  if (Number.isFinite(n) && n > 0) onSelectionChange(n);
                }
              }}
            >
              <option value="me">My caseload</option>
              <option value="all">Whole team</option>
              {perPhysioIds.map((id) => (
                <option key={id} value={String(id)}>
                  {physioLabel(id)}
                </option>
              ))}
              {/* When viewing a specific physio that's no longer in
                  the result set (e.g. they cleared their queue),
                  keep their id selectable so the dropdown reflects
                  the active value rather than silently snapping to
                  "My caseload". */}
              {typeof selection === "number" &&
                !perPhysioIds.includes(selection) &&
                selection !== currentUserId && (
                  <option value={String(selection)}>{physioLabel(selection)}</option>
                )}
            </select>
          </label>
        )}
      </div>
      {loading ? (
        <div className="p-6 text-sm text-muted-foreground">Loading…</div>
      ) : count === 0 ? (
        <div
          className="p-6 text-sm text-muted-foreground"
          data-testid="text-physio-dashboard-overdue-reviews-empty"
        >
          No progress reviews are overdue on your caseload right now.
        </div>
      ) : (
        <ul
          className="divide-y"
          data-testid="list-physio-dashboard-overdue-reviews"
        >
          {reviews.map((r) => {
            const name =
              [r.patientFirstName, r.patientLastName]
                .filter((s): s is string => !!s && s.length > 0)
                .join(" ") || `Patient #${r.patientId}`;
            const episode = r.episodeNumber ?? `Episode #${r.episodeId}`;
            const overdueLabel =
              r.daysOverdue === 0
                ? "Due today"
                : `${r.daysOverdue} day${r.daysOverdue === 1 ? "" : "s"} overdue`;
            const rowBusy = busy?.id === r.id;
            const isCompleting = rowBusy && busy?.kind === "complete";
            const isSavingReschedule = rowBusy && busy?.kind === "reschedule";
            const isRescheduling = reschedulingId === r.id;
            return (
              <li
                key={r.id}
                className="px-4 py-2 flex flex-col gap-2"
                data-testid={`row-physio-dashboard-overdue-review-${r.id}`}
              >
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="font-mono text-xs">{episode}</span>
                  <span className="text-sm">{name}</span>
                  {/* Task #1256 — surface whose caseload the row belongs
                      to so managers viewing "Whole team" (or a specific
                      physio) can see at a glance who owns each overdue
                      review. Falls back to "Physio #N" when the name
                      can't be resolved. */}
                  {r.primaryPhysioId != null && (
                    <span
                      className="text-xs text-muted-foreground"
                      data-testid={`text-physio-dashboard-overdue-review-physio-${r.id}`}
                    >
                      {physioLabel(r.primaryPhysioId)}
                    </span>
                  )}
                  <span className="ml-auto text-xs text-muted-foreground">
                    Scheduled {r.scheduledDate}
                  </span>
                  <span
                    className={
                      "px-2 py-0.5 rounded text-xs " +
                      (r.daysOverdue === 0
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-amber-100 text-amber-800")
                    }
                    data-testid={`badge-physio-dashboard-overdue-review-${r.id}`}
                  >
                    {overdueLabel}
                  </span>
                  {/*
                    Task #1173 — inline actions. Server-side RBAC
                    matches the Progress tab (createReview →
                    physio_assessments.create; rescheduleReview →
                    physio_assessments.edit), so a clinician without
                    permission gets a 403 toast on submit rather than
                    a hidden button — same pattern the rest of the
                    physio surface uses.
                  */}
                  {/*
                    Task #1254 — the "Complete review" button now opens a
                    small popover where the clinician can optionally jot a
                    pain score, clinical decision, and a one-line note
                    before filing the review. The popover form owns the
                    submit; all fields are optional so an empty submission
                    still files a bare review (the prior behaviour).
                  */}
                  <Popover
                    open={completingId === r.id}
                    onOpenChange={(open) => {
                      if (open) {
                        setCompletingId(r.id);
                        resetCompleteForm();
                      } else {
                        setCompletingId(null);
                        resetCompleteForm();
                      }
                    }}
                  >
                    <PopoverTrigger asChild>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={rowBusy || isRescheduling}
                        data-testid={`button-physio-dashboard-overdue-review-complete-${r.id}`}
                      >
                        <Check className="h-3 w-3 mr-1" />
                        {isCompleting ? "Completing…" : "Complete review"}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="end"
                      sideOffset={8}
                      className="w-80"
                      data-testid={`popover-physio-dashboard-overdue-review-complete-${r.id}`}
                    >
                      <div className="space-y-3">
                        <div>
                          <h3 className="text-sm font-medium">
                            Complete progress review
                          </h3>
                          <p className="text-xs text-muted-foreground">
                            {episode} · {name}. All fields optional.
                          </p>
                        </div>
                        <div className="space-y-1">
                          <Label
                            htmlFor={`overdue-complete-pain-${r.id}`}
                            className="text-xs"
                          >
                            Pain score (0–10)
                          </Label>
                          <Input
                            id={`overdue-complete-pain-${r.id}`}
                            type="number"
                            min={0}
                            max={10}
                            step={1}
                            className="h-8 text-sm"
                            value={painScore}
                            onChange={(e) => setPainScore(e.target.value)}
                            placeholder="—"
                            data-testid={`input-physio-dashboard-overdue-review-pain-${r.id}`}
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">Clinical decision</Label>
                          <Select
                            value={decision || "none"}
                            onValueChange={(v) =>
                              setDecision(v === "none" ? "" : v)
                            }
                          >
                            <SelectTrigger
                              className="h-8 text-sm"
                              data-testid={`select-physio-dashboard-overdue-review-decision-${r.id}`}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">—</SelectItem>
                              <SelectItem value="continue">
                                Continue current plan
                              </SelectItem>
                              <SelectItem value="modify_plan">
                                Modify plan
                              </SelectItem>
                              <SelectItem value="discharge">Discharge</SelectItem>
                              <SelectItem value="refer_back">
                                Refer back to surgeon/MD
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1">
                          <Label
                            htmlFor={`overdue-complete-note-${r.id}`}
                            className="text-xs"
                          >
                            Note
                          </Label>
                          <Textarea
                            id={`overdue-complete-note-${r.id}`}
                            rows={2}
                            className="text-sm"
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            placeholder="e.g. static, continue plan"
                            data-testid={`textarea-physio-dashboard-overdue-review-note-${r.id}`}
                          />
                        </div>
                        <div className="flex items-center justify-end gap-2 pt-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setCompletingId(null);
                              resetCompleteForm();
                            }}
                            disabled={isCompleting}
                            data-testid={`button-physio-dashboard-overdue-review-complete-cancel-${r.id}`}
                          >
                            Cancel
                          </Button>
                          <Button
                            size="sm"
                            onClick={() => void handleComplete(r)}
                            disabled={isCompleting}
                            data-testid={`button-physio-dashboard-overdue-review-complete-submit-${r.id}`}
                          >
                            {isCompleting ? "Completing…" : "Complete review"}
                          </Button>
                        </div>
                      </div>
                    </PopoverContent>
                  </Popover>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setReschedulingId(r.id);
                      setEditingDate(r.scheduledDate);
                    }}
                    disabled={rowBusy || isRescheduling}
                    data-testid={`button-physio-dashboard-overdue-review-reschedule-${r.id}`}
                  >
                    <CalendarDays className="h-3 w-3 mr-1" />
                    Reschedule
                  </Button>
                  <Link
                    href={`/physio/episodes/${r.episodeId}?tab=reviews`}
                    className="text-xs text-emerald-700 hover:underline"
                    data-testid={`link-physio-dashboard-overdue-review-${r.id}`}
                  >
                    Open
                  </Link>
                </div>
                {isRescheduling && (
                  <div
                    className="flex items-center gap-2 flex-wrap pl-1"
                    data-testid={`row-physio-dashboard-overdue-review-reschedule-${r.id}`}
                  >
                    <label
                      className="text-xs text-muted-foreground"
                      htmlFor={`overdue-reschedule-${r.id}`}
                    >
                      New date:
                    </label>
                    <Input
                      id={`overdue-reschedule-${r.id}`}
                      type="date"
                      className="h-8 w-44 text-xs"
                      value={editingDate}
                      onChange={(e) => setEditingDate(e.target.value)}
                      data-testid={`input-physio-dashboard-overdue-review-reschedule-${r.id}`}
                    />
                    <Button
                      size="sm"
                      onClick={() => void handleReschedule(r)}
                      disabled={
                        isSavingReschedule ||
                        !editingDate ||
                        editingDate === r.scheduledDate
                      }
                      data-testid={`button-physio-dashboard-overdue-review-reschedule-save-${r.id}`}
                    >
                      {isSavingReschedule ? "Saving…" : "Save"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setReschedulingId(null);
                        setEditingDate("");
                      }}
                      disabled={isSavingReschedule}
                      data-testid={`button-physio-dashboard-overdue-review-reschedule-cancel-${r.id}`}
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * Task #1147 — In-app notification feed for the assigned therapist.
 *
 * Surfaces unread `recipient_type='physio'` rows from
 * `physio_notifications_log` (Task #1126's `physio_late_arrival`
 * being the first user). Each row deep-links to `/physio/schedule`
 * (highlighting the appointment via `?appointmentId=`) so a single
 * click takes the therapist from "patient is late" to "where on my
 * schedule that patient is" — the same surface already used by the
 * Late check-ins KPI's drill-down.
 *
 * Marking a row read clears it from the badge — the audit row stays
 * in the log so the admin viewer (Task #1080) still sees it. "Mark
 * all as read" clears a backlog when a clinician returns from a
 * stretch off-app and doesn't want to click each row.
 */
/**
 * Task #1209 — push opt-in card. Renders a single state string + a
 * primary action so a therapist can register their browser for
 * Web Push delivery of `physio_late_arrival` (and any future push-
 * channelled physio alerts).
 *
 * State machine (pickState):
 *   - null            → "Checking…" (initial async load)
 *   - !supported      → unsupported browser banner, no action
 *   - !serverConfigured → admin must enable push at the server
 *   - permission='denied' → blocked at the OS / site-settings level
 *   - subscribed      → "Push enabled" + Disable button
 *   - default         → "Enable push" CTA
 */
function PushOptInCard({
  status,
  busy,
  onEnable,
  onDisable,
}: {
  status: PhysioPushStatus | null;
  busy: boolean;
  onEnable: () => void | Promise<void>;
  onDisable: () => void | Promise<void>;
}) {
  let title = "Push notifications";
  let body = "Checking your notification settings…";
  let actionLabel: string | null = null;
  let actionHandler: (() => void | Promise<void>) | null = null;
  let tone: "muted" | "ok" | "warn" | "error" = "muted";
  if (status) {
    if (!status.supported) {
      body =
        "This browser doesn't support push notifications. Use a recent desktop Chrome / Edge / Firefox to receive late-arrival alerts when HIMS isn't open.";
      tone = "warn";
    } else if (!status.serverConfigured) {
      body =
        "Push notifications aren't enabled on this server. Ask your admin to configure the VAPID keys.";
      tone = "warn";
    } else if (status.permission === "denied") {
      body =
        "Notifications are blocked for this site. Open your browser's site settings and allow notifications, then refresh.";
      tone = "error";
    } else if (status.subscribed) {
      body =
        "You'll get a tap-to-open alert on this device when a patient arrives late, even if HIMS isn't the active tab.";
      actionLabel = busy ? "Working…" : "Disable on this device";
      actionHandler = onDisable;
      tone = "ok";
    } else {
      body =
        "Get a tap-to-open alert on this device when a patient arrives late, even if HIMS isn't open. We'll only use it for caseload alerts.";
      actionLabel = busy ? "Enabling…" : "Enable push on this device";
      actionHandler = onEnable;
    }
  }
  const toneClass =
    tone === "ok"
      ? "border-emerald-200"
      : tone === "warn"
      ? "border-amber-200"
      : tone === "error"
      ? "border-red-200"
      : "";
  return (
    <div
      className={`rounded-md border bg-card mb-6 ${toneClass}`}
      data-testid="card-physio-push-optin"
    >
      <div className="px-4 py-3 border-b flex items-center gap-2">
        <Bell className="h-4 w-4 text-emerald-600" />
        <h2 className="text-sm font-medium">{title}</h2>
        {status?.subscribed && (
          <span
            className="ml-auto rounded-full px-2 py-0.5 text-xs font-medium bg-emerald-100 text-emerald-800"
            data-testid="badge-physio-push-status"
          >
            Enabled
          </span>
        )}
      </div>
      <div className="p-4 space-y-3">
        <p
          className="text-sm text-muted-foreground"
          data-testid="text-physio-push-body"
        >
          {body}
        </p>
        {status?.error && (
          <p
            className="text-xs text-red-600"
            data-testid="text-physio-push-error"
          >
            {status.error}
          </p>
        )}
        {actionLabel && actionHandler && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void actionHandler!()}
            className="rounded-md border bg-background px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
            data-testid="btn-physio-push-toggle"
          >
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  );
}

function InboxCard({
  rows,
  unreadCount,
  error,
  onMarkRead,
  onMarkAllRead,
}: {
  rows: PhysioInboxRow[];
  unreadCount: number;
  error: string | null;
  onMarkRead: (id: number) => void | Promise<void>;
  onMarkAllRead: () => void | Promise<void>;
}) {
  return (
    <div
      className="rounded-md border bg-card mb-6"
      data-testid="card-physio-dashboard-inbox"
    >
      <div className="px-4 py-3 border-b flex items-center gap-2">
        <Bell className="h-4 w-4 text-amber-600" />
        <h2 className="text-sm font-medium">Notifications</h2>
        <span
          className={
            "rounded-full px-2 py-0.5 text-xs font-medium " +
            (unreadCount > 0
              ? "bg-amber-100 text-amber-800"
              : "bg-muted text-muted-foreground")
          }
          data-testid="badge-physio-dashboard-inbox-count"
        >
          {unreadCount} unread
        </span>
        {unreadCount > 0 && (
          <button
            type="button"
            className="ml-auto text-xs text-emerald-700 hover:underline"
            onClick={() => void onMarkAllRead()}
            data-testid="btn-physio-dashboard-inbox-mark-all"
          >
            Mark all as read
          </button>
        )}
      </div>
      {error ? (
        <div
          className="p-4 text-sm text-red-600"
          data-testid="text-physio-dashboard-inbox-error"
        >
          Couldn't load notifications: {error}
        </div>
      ) : rows.length === 0 ? (
        <div
          className="p-6 text-sm text-muted-foreground"
          data-testid="text-physio-dashboard-inbox-empty"
        >
          You're all caught up — no new alerts on your caseload.
        </div>
      ) : (
        <ul className="divide-y" data-testid="list-physio-dashboard-inbox">
          {rows.map((r) => (
            <PhysioInboxRowItem
              key={r.id}
              row={r}
              surface="dashboard"
              onMarkRead={onMarkRead}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Format a money amount (currency arrives per-package; we use the
 * first active package's currency, defaulting to INR) using the
 * browser locale. Falls back to a plain number if Intl chokes on an
 * unusual currency code.
 */
function fmtMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${currency} ${Math.round(amount).toLocaleString()}`;
  }
}

/** Days between two YYYY-MM-DD dates (b − a), UTC-stable. */
function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round(
    (Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000,
  );
}

/**
 * Package usage + revenue widget for managers. Surfaces four KPIs
 * (active packages, expiring within 14 days, sessions still owed,
 * revenue this month) and a drill-down list of active packages sorted
 * soonest-expiring first so a manager can spot underused or near-expiry
 * packages at a glance. Hidden entirely when the stats fetch failed
 * (stats === null after loading) so it can never blank the dashboard.
 */
function PackageUsageCard({
  stats,
  loading,
  today,
}: {
  stats: PhysioPackageStats | null;
  loading: boolean;
  today: string;
}) {
  const currency = stats?.packages.find((p) => p.currency)?.currency ?? "INR";

  if (loading) {
    return (
      <div
        className="rounded-md border bg-card mb-6"
        data-testid="card-physio-dashboard-packages"
      >
        <div className="px-4 py-3 border-b flex items-center gap-2">
          <Package className="h-4 w-4 text-emerald-600" />
          <h2 className="text-sm font-medium">Package usage &amp; revenue</h2>
        </div>
        <div className="p-6 text-sm text-muted-foreground">Loading…</div>
      </div>
    );
  }

  // Stats failed to load — degrade gracefully by hiding the card rather
  // than showing a broken/empty widget.
  if (!stats) return null;

  return (
    <div
      className="rounded-md border bg-card mb-6"
      data-testid="card-physio-dashboard-packages"
    >
      <div className="px-4 py-3 border-b flex items-center gap-2">
        <Package className="h-4 w-4 text-emerald-600" />
        <h2 className="text-sm font-medium">Package usage &amp; revenue</h2>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-4">
        <DashKpi
          label="Active packages"
          value={stats.activePackages}
          testid="kpi-physio-dashboard-packages-active"
        />
        <DashKpi
          label="Expiring ≤14 days"
          value={stats.expiringSoon}
          testid="kpi-physio-dashboard-packages-expiring"
        />
        <DashKpi
          label="Sessions owed"
          value={stats.sessionsOwed}
          testid="kpi-physio-dashboard-packages-sessions-owed"
        />
        <DashKpi
          label="Revenue this month"
          value={fmtMoney(stats.revenueThisMonth, currency)}
          testid="kpi-physio-dashboard-packages-revenue"
        />
      </div>
      {stats.packages.length === 0 ? (
        <div
          className="px-4 pb-4 text-sm text-muted-foreground"
          data-testid="text-physio-dashboard-packages-empty"
        >
          No active packages. Sold packages will appear here.
        </div>
      ) : (
        <div className="overflow-x-auto border-t">
          <table
            className="w-full text-sm"
            data-testid="table-physio-dashboard-packages"
          >
            <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide">
              <tr>
                <th className="px-4 py-2">Package</th>
                <th className="px-4 py-2">Patient</th>
                <th className="px-4 py-2 text-right w-28">Sessions</th>
                <th className="px-4 py-2 text-right w-36">Expires</th>
              </tr>
            </thead>
            <tbody>
              {stats.packages.map((p) => {
                const remaining = Math.max(p.totalSessions - p.sessionsUsed, 0);
                const daysLeft =
                  p.validUntil != null ? daysBetween(today, p.validUntil) : null;
                const expiringSoon =
                  daysLeft != null && daysLeft >= 0 && daysLeft <= 14;
                const expired = daysLeft != null && daysLeft < 0;
                return (
                  <tr
                    key={p.id}
                    className="border-t"
                    data-testid={`row-physio-dashboard-package-${p.id}`}
                  >
                    <td className="px-4 py-2">
                      <div className="font-medium">{p.packageName}</div>
                      <div className="text-xs text-muted-foreground capitalize">
                        {p.sessionType.replace(/_/g, " ")}
                      </div>
                    </td>
                    <td className="px-4 py-2">#{p.patientId}</td>
                    <td className="px-4 py-2 text-right">
                      <span data-testid={`text-physio-dashboard-package-sessions-${p.id}`}>
                        {remaining} / {p.totalSessions} left
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right">
                      {p.validUntil == null ? (
                        <span className="text-muted-foreground">No expiry</span>
                      ) : (
                        <span
                          className={
                            "px-2 py-0.5 rounded text-xs " +
                            (expired
                              ? "bg-red-100 text-red-800"
                              : expiringSoon
                                ? "bg-amber-100 text-amber-800"
                                : "text-muted-foreground")
                          }
                          data-testid={`badge-physio-dashboard-package-expiry-${p.id}`}
                        >
                          {p.validUntil}
                          {expired
                            ? " · expired"
                            : daysLeft === 0
                              ? " · today"
                              : expiringSoon
                                ? ` · ${daysLeft}d`
                                : ""}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function DashKpi({ label, value, testid }: { label: string; value: number | string; testid: string }) {
  return (
    <div className="rounded-md border bg-card p-3" data-testid={testid}>
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-xl font-semibold">{value}</div>
    </div>
  );
}

/**
 * Task #1125 — late check-ins KPI tile. Doubles as the toggle for the
 * drill-down list below the KPI row, so a receptionist or therapist
 * lead can see the count at a glance and immediately drill into who
 * was late by how many minutes.
 */
/**
 * Task #1139 — small inline sparkline of late check-ins per day for
 * the trailing 14 days (whatever `summary.trend.byDay` carries). The
 * goal here is "spot-the-pattern at a glance", not detailed
 * analytics, so this is intentionally a single SVG polyline + bars
 * with no axis chrome — the per-day count appears in `<title>` for
 * keyboard / hover inspection. Days with zero late arrivals are
 * filled in so the x-axis still feels evenly spaced.
 */
function LateTrendSparkline({
  summary,
  status,
  selectedKey,
  selectedLabel,
}: {
  summary: PhysioLateCheckinSummary | null;
  status: "loading" | "ready" | "error";
  // Task #1272 — when a therapist row is selected in the rollup the
  // trend follows that therapist (null = all-therapists trend).
  selectedKey: string | null;
  selectedLabel: string | null;
}) {
  const days = useMemo(() => {
    if (!summary) return [] as { date: string; lateCount: number; totalMinutes: number }[];
    // Task #1272 — when a therapist is selected, build the per-day
    // series from the per-therapist buckets so the sparkline tracks
    // that therapist only; otherwise fall back to the all-therapists
    // `byDay` series. Keys match the rollup: "unassigned" for a NULL
    // physio_id, String(physioId) otherwise.
    const byDate = new Map<string, { lateCount: number; totalMinutes: number }>();
    if (selectedKey != null) {
      for (const r of summary.trend.byTherapistDay ?? []) {
        const key = r.physioId == null ? "unassigned" : String(r.physioId);
        if (key !== selectedKey) continue;
        byDate.set(r.date, { lateCount: r.lateCount, totalMinutes: r.totalMinutes });
      }
    } else {
      for (const r of summary.trend.byDay) {
        byDate.set(r.date, { lateCount: r.lateCount, totalMinutes: r.totalMinutes });
      }
    }
    const out: { date: string; lateCount: number; totalMinutes: number }[] = [];
    const start = new Date(`${summary.trend.from}T00:00:00Z`);
    const end = new Date(`${summary.trend.to}T00:00:00Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return out;
    for (let t = start.getTime(); t <= end.getTime(); t += 24 * 60 * 60 * 1000) {
      const iso = new Date(t).toISOString().slice(0, 10);
      const row = byDate.get(iso);
      out.push({
        date: iso,
        lateCount: row?.lateCount ?? 0,
        totalMinutes: row?.totalMinutes ?? 0,
      });
    }
    return out;
  }, [summary, selectedKey]);

  if (!summary || days.length === 0) {
    return (
      <div
        className="px-4 py-3 border-b text-xs text-muted-foreground"
        data-testid="text-physio-dashboard-late-trend-empty"
      >
        Trend chart unavailable.
      </div>
    );
  }

  const max = Math.max(1, ...days.map((d) => d.lateCount));
  const W = 280;
  const H = 36;
  const stepX = days.length > 1 ? W / (days.length - 1) : W;
  const points = days
    .map((d, i) => {
      const x = i * stepX;
      const y = H - (d.lateCount / max) * H;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const totalLate = days.reduce((acc, d) => acc + d.lateCount, 0);

  const scopeLabel =
    selectedKey != null && selectedLabel ? selectedLabel : "all therapists";

  return (
    <div
      className="px-4 py-3 border-b flex items-center gap-3"
      data-testid="panel-physio-dashboard-late-trend"
      data-trend-scope={selectedKey ?? "all"}
    >
      <span className="text-xs uppercase tracking-wide text-muted-foreground">
        Last {days.length} days
      </span>
      {/* Task #1272 — make the active scope explicit so a lead always
          knows whether the trend follows the selected therapist or
          the all-therapists series. */}
      {selectedKey != null && (
        <span
          className="text-xs rounded-full bg-amber-100 text-amber-800 px-2 py-0.5"
          data-testid="chip-physio-dashboard-late-trend-scope"
        >
          {scopeLabel}
        </span>
      )}
      <svg
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Late check-ins per day for the last ${days.length} days (${scopeLabel})`}
        data-testid="svg-physio-dashboard-late-trend"
        className="overflow-visible"
      >
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          className="text-amber-500"
          points={points}
        />
        {days.map((d, i) => {
          const x = i * stepX;
          const y = H - (d.lateCount / max) * H;
          return (
            <circle
              key={d.date}
              cx={x}
              cy={y}
              r={d.lateCount > 0 ? 2 : 1.2}
              className={d.lateCount > 0 ? "fill-amber-600" : "fill-slate-300"}
              data-testid={`dot-physio-dashboard-late-trend-${d.date}`}
              data-late-count={d.lateCount}
            >
              <title>
                {d.date}: {d.lateCount} late ({d.totalMinutes} min)
              </title>
            </circle>
          );
        })}
      </svg>
      <span
        className="text-xs text-muted-foreground ml-auto"
        data-testid="text-physio-dashboard-late-trend-total"
      >
        {totalLate} total
      </span>
    </div>
  );
}

/**
 * Task #1139 — "By therapist" rollup. Lets a therapist lead pivot
 * the existing per-row drill-down into a per-physio aggregate so they
 * can see who's been late most often (and by how many minutes) across
 * either today or the trailing week. Source is the same as the
 * KPI tile — `physio_appointments.late_by_minutes IS NOT NULL` and > 0
 * — just grouped by `physio_id` server-side.
 */
function LateByTherapistSection({
  summary,
  status,
  range,
  onRangeChange,
  selectedKey,
  onSelect,
}: {
  summary: PhysioLateCheckinSummary | null;
  status: "loading" | "ready" | "error";
  range: "today" | "7d";
  onRangeChange: (r: "today" | "7d") => void;
  // Task #1193 — clicking a therapist row pivots the per-row drill-down
  // to that therapist only. `selectedKey === null` means "show all".
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
}) {
  const rows: PhysioLateCheckinTherapistRow[] = summary?.byTherapist ?? [];
  const totalCount = rows.reduce((acc, r) => acc + r.lateCount, 0);
  const totalMinutes = rows.reduce((acc, r) => acc + r.totalMinutes, 0);
  return (
    <div
      className="px-4 py-3 border-b"
      data-testid="panel-physio-dashboard-late-by-therapist"
    >
      <div className="flex items-center gap-2 mb-2">
        <h3 className="text-sm font-medium">By therapist</h3>
        <div
          className="ml-auto inline-flex rounded-md border text-xs overflow-hidden"
          role="tablist"
          aria-label="Late check-ins range"
        >
          <button
            type="button"
            role="tab"
            aria-selected={range === "today"}
            onClick={() => onRangeChange("today")}
            data-testid="btn-physio-dashboard-late-range-today"
            className={
              "px-2 py-0.5 " +
              (range === "today"
                ? "bg-amber-100 text-amber-800"
                : "bg-card hover:bg-accent")
            }
          >
            Today
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={range === "7d"}
            onClick={() => onRangeChange("7d")}
            data-testid="btn-physio-dashboard-late-range-7d"
            className={
              "px-2 py-0.5 border-l " +
              (range === "7d"
                ? "bg-amber-100 text-amber-800"
                : "bg-card hover:bg-accent")
            }
          >
            Last 7 days
          </button>
        </div>
      </div>
      {status === "error" ? (
        <div
          className="text-xs text-destructive"
          data-testid="text-physio-dashboard-late-by-therapist-error"
        >
          Couldn't load by-therapist rollup.
        </div>
      ) : status === "loading" || summary == null ? (
        <div
          className="text-xs text-muted-foreground"
          data-testid="text-physio-dashboard-late-by-therapist-loading"
        >
          Loading…
        </div>
      ) : rows.length === 0 ? (
        <div
          className="text-xs text-muted-foreground"
          data-testid="text-physio-dashboard-late-by-therapist-empty"
        >
          {range === "today"
            ? "No late arrivals today."
            : "No late arrivals in the last 7 days."}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table
            className="w-full text-sm"
            data-testid="table-physio-dashboard-late-by-therapist"
          >
            <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide">
              <tr>
                <th className="px-3 py-1.5">Therapist</th>
                <th className="px-3 py-1.5 text-right w-24">Late arrivals</th>
                <th className="px-3 py-1.5 text-right w-32">Total minutes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const key = r.physioId == null ? "unassigned" : String(r.physioId);
                // Task #1193 — rows act like filter chips: clicking
                // toggles the per-row drill-down between "this
                // therapist only" and the unfiltered view. The active
                // row is highlighted so the lead can see what's
                // filtering the table below.
                const isSelected = selectedKey === key;
                return (
                  <tr
                    key={key}
                    className={
                      "border-t cursor-pointer hover:bg-accent/50 " +
                      (isSelected ? "bg-amber-50" : "")
                    }
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    aria-label={
                      r.physioId == null
                        ? `Filter late check-ins to unassigned appointments`
                        : `Filter late check-ins to therapist ${r.physioId}`
                    }
                    onClick={() => onSelect(isSelected ? null : key)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelect(isSelected ? null : key);
                      }
                    }}
                    data-testid={`row-physio-dashboard-late-by-therapist-${key}`}
                    data-selected={isSelected ? "true" : "false"}
                  >
                    <td className="px-3 py-1.5">
                      {r.physioId == null ? (
                        "Unassigned"
                      ) : r.physioName ? (
                        <div>
                          <div
                            data-testid={`text-physio-dashboard-late-by-therapist-name-${key}`}
                          >
                            {r.physioName}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            #{r.physioId}
                          </div>
                        </div>
                      ) : (
                        <span
                          data-testid={`text-physio-dashboard-late-by-therapist-name-${key}`}
                        >
                          #{r.physioId}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono">
                      {r.lateCount}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono">
                      {r.totalMinutes}m
                    </td>
                  </tr>
                );
              })}
              <tr
                className="border-t bg-muted/30"
                data-testid="row-physio-dashboard-late-by-therapist-total"
              >
                <td className="px-3 py-1.5 text-xs uppercase tracking-wide text-muted-foreground">
                  {selectedKey != null ? (
                    <button
                      type="button"
                      className="underline decoration-dotted hover:no-underline"
                      onClick={() => onSelect(null)}
                      data-testid="btn-physio-dashboard-late-by-therapist-clear"
                    >
                      Clear filter · Total
                    </button>
                  ) : (
                    "Total"
                  )}
                </td>
                <td className="px-3 py-1.5 text-right font-mono">{totalCount}</td>
                <td className="px-3 py-1.5 text-right font-mono">{totalMinutes}m</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function LateCheckinsKpi({
  count,
  totalMinutes,
  expanded,
  onToggle,
}: {
  count: number;
  totalMinutes: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const isLate = count > 0;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-controls="panel-physio-dashboard-late-checkins"
      data-testid="kpi-physio-dashboard-late-checkins"
      className={
        "rounded-md border bg-card p-3 text-left transition-colors hover:bg-accent " +
        (expanded ? "ring-2 ring-amber-300" : "")
      }
    >
      <div className="text-xs uppercase tracking-wide text-muted-foreground flex items-center gap-1">
        <Clock className="h-3 w-3" /> Late check-ins
      </div>
      <div className={"mt-0.5 text-xl font-semibold " + (isLate ? "text-amber-700" : "")}>
        {count}
      </div>
      <div className="text-[10px] text-muted-foreground">
        {isLate ? `${totalMinutes} min total today` : "On time today"}
      </div>
    </button>
  );
}
