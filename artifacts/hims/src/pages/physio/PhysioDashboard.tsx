import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  Activity,
  ClipboardList,
  Folder,
  ArrowRight,
  BarChart3,
  Bell,
  Clock,
  CalendarClock,
} from "lucide-react";
import {
  physioApi,
  physioNotificationsApi,
  type PhysioAppointment,
  type PhysioInboxRow,
  type PhysioLateCheckinSummary,
  type PhysioLateCheckinTherapistRow,
  type PhysioOverdueReview,
  type PhysioReferral,
  type PhysioReportSummary,
  type PhysioUpcomingReview,
} from "@/lib/physio-api";
import { PhysioSubNav } from "./components/PhysioSubNav";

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
  const [upcomingReviews, setUpcomingReviews] = useState<PhysioUpcomingReview[]>([]);
  const [overdueReviews, setOverdueReviews] = useState<PhysioOverdueReview[]>([]);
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
  const [inbox, setInbox] = useState<PhysioInboxRow[]>([]);
  const [inboxUnread, setInboxUnread] = useState(0);
  const [inboxError, setInboxError] = useState<string | null>(null);

  const loadInbox = useCallback(async () => {
    setInboxError(null);
    try {
      const r = await physioNotificationsApi.listInbox({ limit: 20 });
      setInbox(r.rows);
      setInboxUnread(r.unreadCount);
    } catch (e) {
      setInboxError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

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
        const [r, sRes, aRes, rvRes, oRes] = await Promise.allSettled([
          physioApi.queueReferrals(),
          physioApi.reportSummary(),
          physioApi.listAppointments({ from: today, to: today, limit: 500 }),
          physioApi.upcomingReviews(10),
          physioApi.listOverdueReviews("me"),
        ]);
        if (cancelled) return;
        if (r.status === "fulfilled") setQueue(r.value.referrals);
        else setError((r.reason as Error).message);
        if (sRes.status === "fulfilled") setSummary(sRes.value);
        if (aRes.status === "fulfilled") setTodaysAppts(aRes.value.appointments);
        if (rvRes.status === "fulfilled") setUpcomingReviews(rvRes.value.reviews);
        if (oRes.status === "fulfilled") setOverdueReviews(oRes.value.reviews);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [today]);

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
  const lateAppointments = useMemo(
    () =>
      todaysAppts
        .filter((a) => a.lateByMinutes != null && a.lateByMinutes > 0)
        .sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [todaysAppts],
  );
  const lateCount = lateAppointments.length;
  const totalLateMinutes = useMemo(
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
          <div className="px-4 py-3 border-b flex items-center gap-2">
            <Clock className="h-4 w-4 text-amber-600" />
            <h2 className="text-sm font-medium">Late check-ins today</h2>
            <span className="text-xs text-muted-foreground">
              {lateCount === 0
                ? "No late arrivals"
                : `${lateCount} patient${lateCount === 1 ? "" : "s"} · ${totalLateMinutes} min total`}
            </span>
            <Link href="/physio/schedule">
              <a
                className="ml-auto text-xs text-emerald-700 hover:underline"
                data-testid="link-physio-dashboard-late-schedule"
              >
                Open schedule
              </a>
            </Link>
          </div>
          {/* Task #1139 — 14-day sparkline + by-therapist rollup. The
              sparkline is always shown so a lead can spot recurring
              pattern weeks even when today happens to be quiet, and
              the rollup has its own range toggle (Today / Last 7 days)
              so the lead can pivot between "what happened today" and
              "who's been late repeatedly". */}
          <LateTrendSparkline summary={lateSummary} status={lateSummaryStatus} />
          <LateByTherapistSection
            summary={lateSummary}
            status={lateSummaryStatus}
            range={lateRange}
            onRangeChange={setLateRange}
          />
          {lateCount === 0 ? (
            <div
              className="p-6 text-sm text-muted-foreground"
              data-testid="text-physio-dashboard-late-empty"
            >
              No late check-ins recorded for {today}.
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

      <div className="grid sm:grid-cols-3 gap-3 mb-6">
        <Link href="/physio/referrals">
          <a className="rounded-md border bg-card p-4 hover:bg-accent flex items-center gap-3" data-testid="link-physio-referrals">
            <ClipboardList className="h-5 w-5 text-emerald-600" />
            <div className="flex-1">
              <div className="text-sm font-medium">Referrals</div>
              <div className="text-xs text-muted-foreground">Inbox &amp; create new referrals</div>
            </div>
            <ArrowRight className="h-4 w-4 text-muted-foreground" />
          </a>
        </Link>
        <Link href="/physio/episodes">
          <a className="rounded-md border bg-card p-4 hover:bg-accent flex items-center gap-3" data-testid="link-physio-episodes">
            <Folder className="h-5 w-5 text-emerald-600" />
            <div className="flex-1">
              <div className="text-sm font-medium">Care Episodes</div>
              <div className="text-xs text-muted-foreground">Active &amp; discharged episodes</div>
            </div>
            <ArrowRight className="h-4 w-4 text-muted-foreground" />
          </a>
        </Link>
        <Link href="/physio/reports">
          <a className="rounded-md border bg-card p-4 hover:bg-accent flex items-center gap-3" data-testid="link-physio-reports">
            <BarChart3 className="h-5 w-5 text-emerald-600" />
            <div className="flex-1">
              <div className="text-sm font-medium">Reports &amp; analytics</div>
              <div className="text-xs text-muted-foreground">Outcomes, attendance, AI recap</div>
            </div>
            <ArrowRight className="h-4 w-4 text-muted-foreground" />
          </a>
        </Link>
      </div>

      <InboxCard
        rows={inbox}
        unreadCount={inboxUnread}
        error={inboxError}
        onMarkRead={async (id) => {
          // Optimistic flip — the bell badge should drop immediately
          // when a clinician acknowledges a row, even before the
          // server round-trip completes. We re-fetch on success to
          // converge with whatever the server actually wrote (in
          // case a second tab also clicked the same row).
          setInbox((prev) =>
            prev.map((r) =>
              r.id === id ? { ...r, readAt: new Date().toISOString() } : r,
            ),
          );
          setInboxUnread((n) => Math.max(0, n - 1));
          try {
            await physioNotificationsApi.markInboxRead(id);
          } finally {
            void loadInbox();
          }
        }}
        onMarkAllRead={async () => {
          setInbox((prev) =>
            prev.map((r) => (r.readAt ? r : { ...r, readAt: new Date().toISOString() })),
          );
          setInboxUnread(0);
          try {
            await physioNotificationsApi.markAllInboxRead();
          } finally {
            void loadInbox();
          }
        }}
      />

      <UpcomingReviewsCard reviews={upcomingReviews} today={today} loading={loading} />

      <OverdueReviewsCard reviews={overdueReviews} loading={loading} />

      <div className="rounded-md border bg-card">
        <div className="px-4 py-3 border-b flex items-center justify-between">
          <h2 className="text-sm font-medium">Referral queue</h2>
          <Link href="/physio/referrals">
            <a className="text-xs text-muted-foreground hover:underline" data-testid="link-physio-referrals-all">
              View all
            </a>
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
                <Link href={`/physio/referrals/${r.id}`}>
                  <a className="text-xs text-emerald-700 hover:underline">Open</a>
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
}: {
  reviews: PhysioUpcomingReview[];
  today: string;
  loading: boolean;
}) {
  const overdueCount = useMemo(
    () => reviews.filter((r) => bucketReview(r.scheduledDate, today) === "overdue").length,
    [reviews, today],
  );
  const todayCount = useMemo(
    () => reviews.filter((r) => bucketReview(r.scheduledDate, today) === "today").length,
    [reviews, today],
  );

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
            return (
              <li
                key={r.id}
                className={`px-4 py-2 flex items-center gap-3 ${rowClass}`}
                data-testid={`row-physio-dashboard-upcoming-review-${r.id}`}
                data-bucket={bucket}
              >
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
                <Link href={`/physio/episodes/${r.episodeId}`}>
                  <a
                    className="text-xs text-emerald-700 hover:underline"
                    data-testid={`link-physio-dashboard-upcoming-review-${r.id}`}
                  >
                    Open
                  </a>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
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
}: {
  reviews: PhysioOverdueReview[];
  loading: boolean;
}) {
  const count = reviews.length;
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
            : `${count} overdue review${count === 1 ? "" : "s"} on your caseload`}
        </span>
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
            return (
              <li
                key={r.id}
                className="px-4 py-2 flex items-center gap-3"
                data-testid={`row-physio-dashboard-overdue-review-${r.id}`}
              >
                <span className="font-mono text-xs">{episode}</span>
                <span className="text-sm">{name}</span>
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
                <Link href={`/physio/episodes/${r.episodeId}?tab=reviews`}>
                  <a
                    className="text-xs text-emerald-700 hover:underline"
                    data-testid={`link-physio-dashboard-overdue-review-${r.id}`}
                  >
                    Open
                  </a>
                </Link>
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
            <InboxRow key={r.id} row={r} onMarkRead={onMarkRead} />
          ))}
        </ul>
      )}
    </div>
  );
}

function inboxRowLabel(type: string): string {
  switch (type) {
    case "physio_late_arrival":
      return "Patient running late";
    case "physio_hep_alert":
      return "HEP non-compliance alert";
    case "physio_review_due":
      return "Progress review due";
    case "physio_ai_soap_ready":
      return "AI SOAP draft ready";
    default:
      return type.replace(/^physio_/, "").replace(/_/g, " ");
  }
}

function inboxRowLink(row: PhysioInboxRow): string {
  // `physio_late_arrival` rows always carry an `appointmentId` and
  // refer to today's schedule slot — so the schedule view (with the
  // appointment id in the query string) is the most useful landing
  // place. Non-late types fall back to the episode page when we know
  // it, otherwise to the schedule. The schedule page treats unknown
  // ?appointmentId values as a no-op highlight, so a stale link is
  // safe to follow.
  if (row.notificationType === "physio_late_arrival") {
    if (row.appointmentId != null) {
      return `/physio/schedule?appointmentId=${row.appointmentId}`;
    }
    return "/physio/schedule";
  }
  if (row.episodeId != null) return `/physio/episodes/${row.episodeId}`;
  if (row.appointmentId != null) {
    return `/physio/schedule?appointmentId=${row.appointmentId}`;
  }
  return "/physio/schedule";
}

function inboxRowDetail(row: PhysioInboxRow): string {
  // The dispatcher renders `payload.detail` into the SMS/email body
  // (see notifications-dispatcher.ts), so reuse the same string in
  // the bell row when present. Falls back to the raw `message`.
  const p = row.payload ?? null;
  if (p && typeof p === "object" && typeof (p as Record<string, unknown>)["detail"] === "string") {
    return (p as Record<string, string>)["detail"]!;
  }
  return row.message ?? "";
}

function fmtRelativeTime(iso: string | null): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const deltaSec = Math.round((Date.now() - t) / 1000);
  if (deltaSec < 60) return "just now";
  if (deltaSec < 3600) return `${Math.floor(deltaSec / 60)}m ago`;
  if (deltaSec < 86400) return `${Math.floor(deltaSec / 3600)}h ago`;
  return `${Math.floor(deltaSec / 86400)}d ago`;
}

function InboxRow({
  row,
  onMarkRead,
}: {
  row: PhysioInboxRow;
  onMarkRead: (id: number) => void | Promise<void>;
}) {
  const label = inboxRowLabel(row.notificationType);
  const detail = inboxRowDetail(row);
  const href = inboxRowLink(row);
  const unread = row.readAt == null;
  return (
    <li
      className={
        "px-4 py-3 flex items-start gap-3 " + (unread ? "bg-amber-50/40" : "")
      }
      data-testid={`row-physio-dashboard-inbox-${row.id}`}
      data-unread={unread ? "true" : "false"}
    >
      <span
        className={
          "mt-1.5 h-2 w-2 rounded-full shrink-0 " +
          (unread ? "bg-amber-500" : "bg-slate-300")
        }
        aria-label={unread ? "unread" : "read"}
      />
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2">
          <span className="text-sm font-medium">{label}</span>
          <span
            className="text-xs text-muted-foreground"
            data-testid={`text-physio-dashboard-inbox-time-${row.id}`}
          >
            {fmtRelativeTime(row.sentAt ?? row.createdAt)}
          </span>
        </div>
        {detail && (
          <div className="text-sm text-muted-foreground truncate">{detail}</div>
        )}
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <Link href={href}>
          <a
            className="text-xs text-emerald-700 hover:underline"
            data-testid={`link-physio-dashboard-inbox-${row.id}`}
            onClick={() => {
              // Auto-acknowledge on click — the user has clearly seen
              // the alert if they followed the link, so don't leave
              // it unread on the bell.
              if (unread) void onMarkRead(row.id);
            }}
          >
            Open
          </a>
        </Link>
        {unread && (
          <button
            type="button"
            className="text-xs text-muted-foreground hover:text-foreground"
            onClick={() => void onMarkRead(row.id)}
            data-testid={`btn-physio-dashboard-inbox-read-${row.id}`}
          >
            Mark read
          </button>
        )}
      </div>
    </li>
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
}: {
  summary: PhysioLateCheckinSummary | null;
  status: "loading" | "ready" | "error";
}) {
  const days = useMemo(() => {
    if (!summary) return [] as { date: string; lateCount: number; totalMinutes: number }[];
    const byDate = new Map(summary.trend.byDay.map((r) => [r.date, r]));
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
  }, [summary]);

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

  return (
    <div
      className="px-4 py-3 border-b flex items-center gap-3"
      data-testid="panel-physio-dashboard-late-trend"
    >
      <span className="text-xs uppercase tracking-wide text-muted-foreground">
        Last {days.length} days
      </span>
      <svg
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Late check-ins per day for the last ${days.length} days`}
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
}: {
  summary: PhysioLateCheckinSummary | null;
  status: "loading" | "ready" | "error";
  range: "today" | "7d";
  onRangeChange: (r: "today" | "7d") => void;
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
                return (
                  <tr
                    key={key}
                    className="border-t"
                    data-testid={`row-physio-dashboard-late-by-therapist-${key}`}
                  >
                    <td className="px-3 py-1.5">
                      {r.physioId == null ? "Unassigned" : `#${r.physioId}`}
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
                  Total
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
