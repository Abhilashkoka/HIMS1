/**
 * Physio Reports & Analytics — landing page (Phase 12).
 *
 * Pulls all six aggregate endpoints in parallel and renders KPI cards
 * + simple data tables. The endpoints are best-effort; per-card error
 * states keep one slow report from blanking the screen. The AI weekly
 * recap reuses the existing `/api/physio/ai/*` proxy under the hood,
 * so the same fallback behaviour applies — the panel always shows
 * *something*, badged with the model that produced it.
 */
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, BarChart3, AlertTriangle, RefreshCw } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend as RechartsLegend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  physioApi,
  type PhysioReportSummary,
  type PhysioReportOutcomes,
  type PhysioReportAttendance,
  type PhysioReportHep,
  type PhysioReportPerformance,
  type PhysioReportAiWeekly,
  type PhysioReportIpdRehab,
} from "@/lib/physio-api";
import { PhysioSubNav } from "./components/PhysioSubNav";

interface Loadable<T> { data: T | null; error: string | null; loading: boolean }
const initial = <T,>(): Loadable<T> => ({ data: null, error: null, loading: true });

function defaultPeriod(): { from: string; to: string } {
  const now = new Date();
  const from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  return { from: from.toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) };
}

export default function PhysioReports() {
  const [period, setPeriod] = useState(defaultPeriod());
  const [summary, setSummary] = useState<Loadable<PhysioReportSummary>>(initial);
  const [outcomes, setOutcomes] = useState<Loadable<PhysioReportOutcomes>>(initial);
  const [attendance, setAttendance] = useState<Loadable<PhysioReportAttendance>>(initial);
  const [hep, setHep] = useState<Loadable<PhysioReportHep>>(initial);
  const [perf, setPerf] = useState<Loadable<PhysioReportPerformance>>(initial);
  const [ipd, setIpd] = useState<Loadable<PhysioReportIpdRehab>>(initial);
  const [weekly, setWeekly] = useState<Loadable<PhysioReportAiWeekly>>(initial);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    // Effect cleanup: when the user changes the date range or unmounts
    // mid-fetch, we must NOT let stale responses overwrite fresh state.
    // The 6 endpoints fan out in parallel; each setter is gated on the
    // local `cancelled` flag so the dropped run is a no-op.
    let cancelled = false;
    const p = { from: `${period.from}T00:00:00.000Z`, to: `${period.to}T23:59:59.999Z` };
    setSummary({ data: null, error: null, loading: true });
    setOutcomes({ data: null, error: null, loading: true });
    setAttendance({ data: null, error: null, loading: true });
    setHep({ data: null, error: null, loading: true });
    setPerf({ data: null, error: null, loading: true });
    setIpd({ data: null, error: null, loading: true });
    setWeekly({ data: null, error: null, loading: true });
    const guard = <T,>(setter: React.Dispatch<React.SetStateAction<Loadable<T>>>) => ({
      ok: (d: T) => { if (!cancelled) setter({ data: d, error: null, loading: false }); },
      err: (e: unknown) => { if (!cancelled) setter({ data: null, error: (e as Error).message, loading: false }); },
    });
    const s = guard(setSummary); physioApi.reportSummary(p).then(s.ok, s.err);
    const o = guard(setOutcomes); physioApi.reportOutcomes(p).then(o.ok, o.err);
    const a = guard(setAttendance); physioApi.reportAttendance(p).then(a.ok, a.err);
    const h = guard(setHep); physioApi.reportHepCompliance(p).then(h.ok, h.err);
    const pf = guard(setPerf); physioApi.reportPhysioPerformance(p).then(pf.ok, pf.err);
    const i = guard(setIpd); physioApi.reportIpdRehab().then(i.ok, i.err);
    const w = guard(setWeekly); physioApi.reportAiWeekly().then(w.ok, w.err);
    return () => {
      cancelled = true;
    };
  }, [period.from, period.to, refreshKey]);

  const s = summary.data;
  return (
    <div className="p-6 max-w-6xl mx-auto" data-testid="page-physio-reports">
      <PhysioSubNav />
      <div className="flex items-center gap-3 mb-1">
        <Link href="/physio">
          <a className="text-sm text-muted-foreground hover:underline flex items-center gap-1" data-testid="link-physio-reports-back">
            <ArrowLeft className="h-4 w-4" /> Physio
          </a>
        </Link>
      </div>
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <BarChart3 className="h-6 w-6 text-emerald-600" />
          <h1 className="text-2xl font-semibold" data-testid="text-physio-reports-title">
            Reports &amp; Analytics
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="date"
            value={period.from}
            onChange={(e) => setPeriod({ ...period, from: e.target.value })}
            className="rounded border bg-background px-2 py-1 text-sm"
            data-testid="input-physio-reports-from"
          />
          <span className="text-muted-foreground text-xs">to</span>
          <input
            type="date"
            value={period.to}
            onChange={(e) => setPeriod({ ...period, to: e.target.value })}
            className="rounded border bg-background px-2 py-1 text-sm"
            data-testid="input-physio-reports-to"
          />
          <button
            type="button"
            onClick={() => setRefreshKey((k) => k + 1)}
            className="rounded-md border bg-card px-3 py-1.5 text-sm hover:bg-accent flex items-center gap-1"
            data-testid="button-physio-reports-refresh"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 mb-6" data-testid="row-physio-kpis">
        <Kpi label="Active episodes" value={s?.episodes.active} testid="kpi-physio-episodes-active" />
        <Kpi label="Pending referrals" value={s?.referrals.pending} testid="kpi-physio-referrals-pending" />
        <Kpi
          label="Attendance rate"
          value={s?.sessions.attendanceRate}
          suffix="%"
          testid="kpi-physio-attendance"
        />
        <Kpi
          label="Avg pain (0-10)"
          value={s?.sessions.avgPainScore}
          testid="kpi-physio-avg-pain"
        />
      </div>

      <Section title="Outcome scores" loadable={outcomes} testid="section-outcomes">
        {outcomes.data && outcomes.data.byScore.length > 0 ? (
          <div className="space-y-4">
            <div className="h-64 w-full" data-testid="chart-physio-outcomes">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={outcomes.data.byScore.map((r) => ({
                    scoreName: r.scoreName,
                    avgChange: Number(r.avgChange) || 0,
                    mcidAchievementRate: Number(r.mcidAchievementRate) || 0,
                  }))}
                  margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="scoreName" tick={{ fontSize: 11 }} />
                  <YAxis yAxisId="delta" tick={{ fontSize: 11 }} />
                  <YAxis
                    yAxisId="mcid"
                    orientation="right"
                    domain={[0, 100]}
                    tick={{ fontSize: 11 }}
                    unit="%"
                  />
                  <Tooltip />
                  <RechartsLegend wrapperStyle={{ fontSize: 12 }} />
                  <Bar
                    yAxisId="delta"
                    dataKey="avgChange"
                    name="Avg Δ vs baseline"
                    fill="#10b981"
                    radius={[4, 4, 0, 0]}
                  />
                  <Bar
                    yAxisId="mcid"
                    dataKey="mcidAchievementRate"
                    name="MCID achievement %"
                    fill="#6366f1"
                    radius={[4, 4, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-muted-foreground">
                <th className="px-3 py-2">Score</th>
                <th className="px-3 py-2">Samples</th>
                <th className="px-3 py-2">Avg</th>
                <th className="px-3 py-2">Avg Δ vs baseline</th>
                <th className="px-3 py-2">MCID achievement</th>
              </tr></thead>
              <tbody className="divide-y">
                {outcomes.data.byScore.map((r) => (
                  <tr key={r.scoreName} data-testid={`row-physio-outcome-${r.scoreName}`}>
                    <td className="px-3 py-2 font-medium">{r.scoreName}</td>
                    <td className="px-3 py-2">{r.samples}</td>
                    <td className="px-3 py-2">{r.avgScore}</td>
                    <td className="px-3 py-2">{r.avgChange}</td>
                    <td className="px-3 py-2">{r.mcidAchievementRate}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty text="No outcome scores recorded in this period." />
        )}
      </Section>

      <Section title="Attendance trend" loadable={attendance} testid="section-attendance">
        {attendance.data && attendance.data.byDay.length > 0 ? (
          <div className="space-y-4">
            <div className="h-64 w-full" data-testid="chart-physio-attendance">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={attendance.data.byDay.slice(-30)}
                  margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="date" tick={{ fontSize: 10 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <RechartsLegend wrapperStyle={{ fontSize: 12 }} />
                  <Bar
                    dataKey="attended"
                    stackId="a"
                    name="Attended"
                    fill="#10b981"
                  />
                  <Bar
                    dataKey="cancelled"
                    stackId="a"
                    name="Cancelled"
                    fill="#f59e0b"
                  />
                  <Bar
                    dataKey="lateCancels"
                    stackId="a"
                    name="Late cancels"
                    fill="#fb923c"
                  />
                  <Bar dataKey="noShows" stackId="a" name="No-shows" fill="#ef4444" />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <SimpleAttendanceChart data={attendance.data.byDay} />
          </div>
        ) : (
          <Empty text="No sessions in this period." />
        )}
      </Section>

      <Section title="HEP compliance" loadable={hep} testid="section-hep">
        {hep.data ? (
          <div className="space-y-4">
            <div className="text-sm">
              Overall compliance rate:{" "}
              <span className="font-semibold" data-testid="text-physio-hep-rate">{hep.data.complianceRate}%</span>
            </div>
            {hep.data.distribution.length > 0 ? (
              <div className="grid md:grid-cols-2 gap-4 items-center">
                <div className="h-56 w-full" data-testid="chart-physio-hep">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={hep.data.distribution.map((d) => ({
                          name: d.compliance.replace(/_/g, " "),
                          value: d.sessions,
                          key: d.compliance,
                        }))}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        outerRadius={80}
                        label={({ name, percent }) =>
                          `${name} ${Math.round((percent ?? 0) * 100)}%`
                        }
                      >
                        {hep.data.distribution.map((d) => (
                          <Cell
                            key={d.compliance}
                            fill={
                              d.compliance === "done" || d.compliance === "full"
                                ? "#10b981"
                                : d.compliance === "partial"
                                  ? "#f59e0b"
                                  : d.compliance === "not_done" ||
                                      d.compliance === "missed"
                                    ? "#ef4444"
                                    : d.compliance === "no_hep"
                                      ? "#94a3b8"
                                      : "#cbd5e1"
                            }
                          />
                        ))}
                      </Pie>
                      <Tooltip />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <ul className="text-sm space-y-1">
                  {hep.data.distribution.map((d) => (
                    <li
                      key={d.compliance}
                      className="flex justify-between"
                      data-testid={`row-physio-hep-${d.compliance}`}
                    >
                      <span className="capitalize">{d.compliance.replace("_", " ")}</span>
                      <span className="text-muted-foreground">{d.sessions} sessions</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <Empty text="No HEP compliance data in this period." />
            )}
          </div>
        ) : null}
      </Section>

      <Section title="IPD rehab episodes" loadable={ipd} testid="section-ipd-rehab">
        {ipd.data && ipd.data.byType.length > 0 ? (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-muted-foreground">
              <th className="px-3 py-2">Episode type</th>
              <th className="px-3 py-2">Episodes</th>
              <th className="px-3 py-2">Avg sessions</th>
            </tr></thead>
            <tbody className="divide-y">
              {ipd.data.byType.map((r) => (
                <tr key={r.episodeType} data-testid={`row-physio-ipd-${r.episodeType}`}>
                  <td className="px-3 py-2 font-medium capitalize">{r.episodeType.replace(/_/g, " ")}</td>
                  <td className="px-3 py-2">{r.episodes}</td>
                  <td className="px-3 py-2">{r.avgSessions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty text="No IPD rehab episodes recorded." />
        )}
      </Section>

      <Section title="Per-physio performance" loadable={perf} testid="section-physio-performance">
        {perf.data && perf.data.byPhysio.length > 0 ? (
          <div className="space-y-4">
            <div className="h-64 w-full" data-testid="chart-physio-performance">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={perf.data.byPhysio.map((r) => ({
                    physio: `#${r.physioId}`,
                    sessions: r.sessionsTotal,
                    attended: r.sessionsAttended,
                    attendanceRate: Number(r.attendanceRate) || 0,
                  }))}
                  margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="physio" tick={{ fontSize: 11 }} />
                  <YAxis yAxisId="count" tick={{ fontSize: 11 }} />
                  <YAxis
                    yAxisId="rate"
                    orientation="right"
                    domain={[0, 100]}
                    tick={{ fontSize: 11 }}
                    unit="%"
                  />
                  <Tooltip />
                  <RechartsLegend wrapperStyle={{ fontSize: 12 }} />
                  <Bar yAxisId="count" dataKey="sessions" name="Sessions" fill="#94a3b8" />
                  <Bar yAxisId="count" dataKey="attended" name="Attended" fill="#10b981" />
                  <Line
                    yAxisId="rate"
                    type="monotone"
                    dataKey="attendanceRate"
                    name="Attendance %"
                    stroke="#6366f1"
                    strokeWidth={2}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-muted-foreground">
              <th className="px-3 py-2">Physio ID</th>
              <th className="px-3 py-2">Sessions</th>
              <th className="px-3 py-2">Attended</th>
              <th className="px-3 py-2">Episodes</th>
              <th className="px-3 py-2">Attendance</th>
              <th className="px-3 py-2">Avg pain</th>
            </tr></thead>
            <tbody className="divide-y">
              {perf.data.byPhysio.map((r) => (
                <tr key={r.physioId} data-testid={`row-physio-performance-${r.physioId}`}>
                  <td className="px-3 py-2">#{r.physioId}</td>
                  <td className="px-3 py-2">{r.sessionsTotal}</td>
                  <td className="px-3 py-2">{r.sessionsAttended}</td>
                  <td className="px-3 py-2">{r.episodes}</td>
                  <td className="px-3 py-2">{r.attendanceRate}%</td>
                  <td className="px-3 py-2">{r.avgPain}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        ) : (
          <Empty text="No physio activity in this period." />
        )}
      </Section>

      <Section title="AI weekly recap" loadable={weekly} testid="section-ai-weekly">
        {weekly.data ? (
          <div>
            <div className="flex items-center gap-2 mb-3 text-xs text-muted-foreground">
              <span data-testid="text-physio-weekly-model">model: {weekly.data.modelUsed}</span>
              <span>·</span>
              <span data-testid="text-physio-weekly-source">source: {weekly.data.source}</span>
            </div>
            <ul className="space-y-1.5 text-sm" data-testid="list-physio-weekly-insights">
              {weekly.data.insights.map((line, i) => (
                <li key={i} className="leading-snug" data-testid={`item-physio-insight-${i}`}>
                  • {line}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Section>

      {s && s.safety.openAlerts > 0 ? (
        <div
          className="mt-6 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950 p-3 flex items-start gap-3"
          data-testid="alert-physio-safety"
        >
          <AlertTriangle className="h-5 w-5 text-amber-600 mt-0.5" />
          <div className="text-sm">
            <div className="font-medium">{s.safety.openAlerts} adverse-reaction flag(s) in window.</div>
            <div className="text-xs text-muted-foreground">
              Review session notes flagged with adverse reactions before proceeding with discharge.
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Kpi({ label, value, suffix, testid }: { label: string; value: number | undefined; suffix?: string; testid: string }) {
  return (
    <div className="rounded-md border bg-card p-4" data-testid={testid}>
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold">
        {value === undefined ? "—" : value}
        {suffix && value !== undefined ? <span className="text-sm font-normal ml-1">{suffix}</span> : null}
      </div>
    </div>
  );
}

function Section<T>({
  title, loadable, children, testid,
}: { title: string; loadable: Loadable<T>; children: React.ReactNode; testid: string }) {
  return (
    <div className="rounded-md border bg-card mb-6" data-testid={testid}>
      <div className="px-4 py-3 border-b text-sm font-medium">{title}</div>
      <div className="p-4">
        {loadable.loading ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : loadable.error ? (
          <div className="text-sm text-red-600" data-testid={`${testid}-error`}>{loadable.error}</div>
        ) : (
          children
        )}
      </div>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="text-sm text-muted-foreground">{text}</div>;
}

function SimpleAttendanceChart({ data }: { data: { date: string; attended: number; noShows: number; cancelled: number; lateCancels: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.attended + d.noShows + d.cancelled + d.lateCancels));
  return (
    <div className="space-y-1.5">
      {data.slice(-14).map((d) => {
        const total = d.attended + d.noShows + d.cancelled + d.lateCancels;
        const pct = (n: number) => (total === 0 ? 0 : Math.round((n / total) * 100));
        return (
          <div key={d.date} className="flex items-center gap-2 text-xs" data-testid={`row-physio-attendance-${d.date}`}>
            <span className="w-24 text-muted-foreground">{d.date}</span>
            <div className="flex-1 h-3 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden flex">
              <div className="bg-emerald-500" style={{ width: `${pct(d.attended)}%` }} title={`Attended: ${d.attended}`} />
              <div className="bg-amber-400" style={{ width: `${pct(d.cancelled + d.lateCancels)}%` }} title={`Cancelled: ${d.cancelled + d.lateCancels}`} />
              <div className="bg-red-400" style={{ width: `${pct(d.noShows)}%` }} title={`No-show: ${d.noShows}`} />
            </div>
            <span className="w-10 text-right tabular-nums">{total}</span>
            <span className="w-10 text-right text-muted-foreground tabular-nums">{Math.round((max ? total / max : 0) * 100)}%</span>
          </div>
        );
      })}
      <div className="flex items-center gap-3 pt-2 text-xs text-muted-foreground">
        <Legend swatch="bg-emerald-500" label="attended" />
        <Legend swatch="bg-amber-400" label="cancelled" />
        <Legend swatch="bg-red-400" label="no-show" />
      </div>
    </div>
  );
}

function Legend({ swatch, label }: { swatch: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className={`h-2 w-2 rounded-sm ${swatch}`} />
      {label}
    </span>
  );
}
