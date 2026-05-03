import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Activity, ClipboardList, Folder, ArrowRight, BarChart3 } from "lucide-react";
import { physioApi, type PhysioReferral, type PhysioReportSummary } from "@/lib/physio-api";
import { PhysioSubNav } from "./components/PhysioSubNav";

/**
 * Physio dashboard — landing page for the Physiotherapy & Rehab module.
 * Shows the triaged referral queue + quick links to the main lists.
 */
export default function PhysioDashboard() {
  const [queue, setQueue] = useState<PhysioReferral[]>([]);
  const [summary, setSummary] = useState<PhysioReportSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Fire both in parallel — KPI bar is a "best effort" addition;
        // a failure there must not blank the queue list.
        const [r, sRes] = await Promise.allSettled([
          physioApi.queueReferrals(),
          physioApi.reportSummary(),
        ]);
        if (cancelled) return;
        if (r.status === "fulfilled") setQueue(r.value.referrals);
        else setError((r.reason as Error).message);
        if (sRes.status === "fulfilled") setSummary(sRes.value);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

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
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6" data-testid="row-physio-dashboard-kpis">
          <DashKpi label="Active episodes" value={summary.episodes.active} testid="kpi-physio-dashboard-episodes-active" />
          <DashKpi label="Pending referrals" value={summary.referrals.pending} testid="kpi-physio-dashboard-referrals-pending" />
          <DashKpi label="Attendance" value={`${summary.sessions.attendanceRate}%`} testid="kpi-physio-dashboard-attendance" />
          <DashKpi label="Avg pain" value={summary.sessions.avgPainScore} testid="kpi-physio-dashboard-avg-pain" />
        </div>
      ) : null}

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

function DashKpi({ label, value, testid }: { label: string; value: number | string; testid: string }) {
  return (
    <div className="rounded-md border bg-card p-3" data-testid={testid}>
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-xl font-semibold">{value}</div>
    </div>
  );
}
