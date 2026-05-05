import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { Activity, ClipboardList, Folder, ArrowRight, BarChart3, Clock, CalendarClock } from "lucide-react";
import {
  physioApi,
  type PhysioAppointment,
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showLate, setShowLate] = useState(false);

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
        const [r, sRes, aRes, rvRes] = await Promise.allSettled([
          physioApi.queueReferrals(),
          physioApi.reportSummary(),
          physioApi.listAppointments({ from: today, to: today, limit: 500 }),
          physioApi.upcomingReviews(10),
        ]);
        if (cancelled) return;
        if (r.status === "fulfilled") setQueue(r.value.referrals);
        else setError((r.reason as Error).message);
        if (sRes.status === "fulfilled") setSummary(sRes.value);
        if (aRes.status === "fulfilled") setTodaysAppts(aRes.value.appointments);
        if (rvRes.status === "fulfilled") setUpcomingReviews(rvRes.value.reviews);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [today]);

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
                      <td className="px-4 py-2">#{a.patientId}</td>
                      <td className="px-4 py-2">{a.physioId ? `#${a.physioId}` : "—"}</td>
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

      <UpcomingReviewsCard reviews={upcomingReviews} today={today} loading={loading} />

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
