/**
 * Physio Reports & Analytics — landing page (Phase 12).
 *
 * Pulls all six aggregate endpoints in parallel and renders KPI cards
 * + Recharts visualisations. The endpoints are best-effort; per-card
 * error states keep one slow report from blanking the screen. The AI
 * weekly recap reuses the existing `/api/physio/ai/*` proxy under the
 * hood, so the same fallback behaviour applies — the panel always
 * shows *something*, badged with the model that produced it.
 *
 * Charts are built on top of the shared `@/components/ui/chart`
 * wrapper (ChartContainer / ChartTooltip / ChartLegend) so they pick
 * up the design-system colour tokens and stay consistent with the
 * other reporting dashboards in the app. Each section keeps its raw
 * table available behind a "Show details" disclosure for users who
 * still want the underlying numbers.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import {
  ArrowLeft,
  BarChart3,
  AlertTriangle,
  RefreshCw,
  ChevronRight,
  Download,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Label,
  Line,
  LineChart,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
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

// ── Chart configs ──────────────────────────────────────────────
// Each config drives the wrapper's CSS variables (`--color-<key>`)
// AND the tooltip / legend label rendering. Keep dataKeys aligned
// with the keys here or the colour swatches won't match.
const outcomeConfig: ChartConfig = {
  avgChange: { label: "Avg Δ vs baseline", color: "#10b981" },
  mcidAchievementRate: { label: "MCID achievement %", color: "#6366f1" },
};

// Palette used by the over-time trend chart so each score gets a stable
// colour across both the avg-score and MCID-rate views. Recharts will
// cycle through these in order; the first 6 cover almost every realistic
// outcome panel.
const trendPalette = [
  "#10b981",
  "#6366f1",
  "#f59e0b",
  "#ef4444",
  "#0ea5e9",
  "#a855f7",
  "#14b8a6",
  "#f43f5e",
];

function bucketAxisLabel(bucket: "day" | "week" | "month"): string {
  if (bucket === "day") return "Day";
  if (bucket === "week") return "Week starting";
  return "Month";
}

const attendanceConfig: ChartConfig = {
  attended: { label: "Attended", color: "#10b981" },
  cancelled: { label: "Cancelled", color: "#f59e0b" },
  lateCancels: { label: "Late cancels", color: "#fb923c" },
  noShows: { label: "No-shows", color: "#ef4444" },
  attendanceRate: { label: "Attendance %", color: "#6366f1" },
};

const hepConfig: ChartConfig = {
  done: { label: "Done", color: "#10b981" },
  full: { label: "Full", color: "#10b981" },
  partial: { label: "Partial", color: "#f59e0b" },
  not_done: { label: "Not done", color: "#ef4444" },
  missed: { label: "Missed", color: "#ef4444" },
  no_hep: { label: "No HEP", color: "#94a3b8" },
};

const ipdConfig: ChartConfig = {
  episodes: { label: "Episodes", color: "#0ea5e9" },
  avgSessions: { label: "Avg sessions", color: "#6366f1" },
};

const perfConfig: ChartConfig = {
  sessions: { label: "Sessions", color: "#94a3b8" },
  attended: { label: "Attended", color: "#10b981" },
  attendanceRate: { label: "Attendance %", color: "#6366f1" },
};

function hepColor(compliance: string): string {
  if (compliance === "done" || compliance === "full") return "#10b981";
  if (compliance === "partial") return "#f59e0b";
  if (compliance === "not_done" || compliance === "missed") return "#ef4444";
  if (compliance === "no_hep") return "#94a3b8";
  return "#cbd5e1";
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
  // Which metric the over-time outcome trend chart is showing. Avg
  // score is the default because that's what physios already eyeball
  // on individual patients; MCID rate is the population view that
  // tells them whether they're hitting the clinically-meaningful
  // threshold across the cohort.
  const [outcomeTrendMetric, setOutcomeTrendMetric] = useState<
    "avgScore" | "mcidAchievementRate"
  >("avgScore");

  // Generation counter used to ignore stale responses. Every time the
  // loader effect tears down (date-range change, refresh, or unmount)
  // it bumps the ref; any fetch that was started under an older
  // generation no-ops when it finally resolves so it can't overwrite
  // fresh state. A single per-section retry reuses the *current*
  // generation, so a date change mid-retry still invalidates it.
  const genRef = useRef(0);

  // Fire a single endpoint into its own slot. Reused by both the
  // fan-out effect (load everything) and the per-section "Try again"
  // button (re-fire just one card without disturbing the others).
  const runOne = useCallback(
    <T,>(
      setter: React.Dispatch<React.SetStateAction<Loadable<T>>>,
      fetcher: (p: { from: string; to: string }) => Promise<T>,
    ) => {
      const gen = genRef.current;
      const p = { from: `${period.from}T00:00:00.000Z`, to: `${period.to}T23:59:59.999Z` };
      setter({ data: null, error: null, loading: true });
      fetcher(p).then(
        (d) => { if (genRef.current === gen) setter({ data: d, error: null, loading: false }); },
        (e) => { if (genRef.current === gen) setter({ data: null, error: (e as Error).message, loading: false }); },
      );
    },
    [period.from, period.to],
  );

  // Stable per-section reloaders. Each closes over its own setter +
  // endpoint so a section can re-fire in isolation; the JSX hands the
  // matching one to `<Section onRetry>`.
  const reloadSummary = useCallback(() => runOne(setSummary, (p) => physioApi.reportSummary(p)), [runOne]);
  const reloadOutcomes = useCallback(() => runOne(setOutcomes, (p) => physioApi.reportOutcomes(p)), [runOne]);
  const reloadAttendance = useCallback(() => runOne(setAttendance, (p) => physioApi.reportAttendance(p)), [runOne]);
  const reloadHep = useCallback(() => runOne(setHep, (p) => physioApi.reportHepCompliance(p)), [runOne]);
  const reloadPerf = useCallback(() => runOne(setPerf, (p) => physioApi.reportPhysioPerformance(p)), [runOne]);
  const reloadIpd = useCallback(() => runOne(setIpd, (p) => physioApi.reportIpdRehab(p)), [runOne]);
  const reloadWeekly = useCallback(() => runOne(setWeekly, (p) => physioApi.reportAiWeekly(p)), [runOne]);

  useEffect(() => {
    // Fan all seven endpoints out in parallel through `runOne`. The
    // cleanup bumps the generation so any response still in flight when
    // the date range changes (or the component unmounts) is dropped
    // instead of clobbering the next window's state.
    reloadSummary();
    reloadOutcomes();
    reloadAttendance();
    reloadHep();
    reloadPerf();
    reloadIpd();
    reloadWeekly();
    return () => {
      genRef.current += 1;
    };
  }, [
    refreshKey,
    reloadSummary,
    reloadOutcomes,
    reloadAttendance,
    reloadHep,
    reloadPerf,
    reloadIpd,
    reloadWeekly,
  ]);

  const s = summary.data;
  // Fallback period derived from the picker's current state, in the
  // same `T00:00:00.000Z` / `T23:59:59.999Z` envelope the loader sends
  // to each endpoint. We use this as a fallback for the section
  // subtitles and the KPI row caption so the user can still see which
  // window the failed card was *trying* to plot — task #1185.
  const pickerPeriod = {
    from: `${period.from}T00:00:00.000Z`,
    to: `${period.to}T23:59:59.999Z`,
  };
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

      {formatPeriodLabel(summary.data?.period ?? pickerPeriod) ? (
        <div
          className="text-xs text-muted-foreground mb-2"
          data-testid="row-physio-kpis-period"
        >
          {formatPeriodLabel(summary.data?.period ?? pickerPeriod)}
        </div>
      ) : null}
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

      <Section
        title="Outcome scores"
        subtitle={formatPeriodLabel(outcomes.data?.period ?? pickerPeriod)}
        loadable={outcomes}
        testid="section-outcomes"
        errorNoun="outcome scores"
        onRetry={reloadOutcomes}
        onDownload={
          outcomes.data && outcomes.data.byScore.length > 0
            ? () => {
                const period = outcomes.data!.period ?? pickerPeriod;
                downloadCsv(
                  csvFileName("physio-outcomes", period),
                  buildCsv(
                    formatPeriodLabel(period),
                    ["Score", "Samples", "Avg", "Avg change vs baseline", "MCID achievement %"],
                    outcomes.data!.byScore.map((r) => [
                      r.scoreName,
                      r.samples,
                      r.avgScore,
                      r.avgChange,
                      r.mcidAchievementRate,
                    ]),
                  ),
                );
              }
            : undefined
        }
      >
        {outcomes.data && outcomes.data.byScore.length > 0 ? (
          <div className="space-y-4">
            <OutcomeTrendChart
              data={outcomes.data}
              metric={outcomeTrendMetric}
              onMetricChange={setOutcomeTrendMetric}
            />
            <ChartContainer
              config={outcomeConfig}
              className="aspect-auto h-64 w-full"
              data-testid="chart-physio-outcomes"
            >
              <ComposedChart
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
                <ChartTooltip content={<ChartTooltipContent indicator="dot" />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Bar
                  yAxisId="delta"
                  dataKey="avgChange"
                  name="Avg Δ vs baseline"
                  fill="var(--color-avgChange)"
                  radius={[4, 4, 0, 0]}
                />
                <Line
                  yAxisId="mcid"
                  type="monotone"
                  dataKey="mcidAchievementRate"
                  name="MCID achievement %"
                  stroke="var(--color-mcidAchievementRate)"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                />
              </ComposedChart>
            </ChartContainer>
            <DetailsToggle label="Show details" testid="details-physio-outcomes">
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
            </DetailsToggle>
          </div>
        ) : (
          <Empty text="No outcome scores recorded in this period." />
        )}
      </Section>

      <Section
        title="Attendance trend"
        subtitle={formatPeriodLabel(attendance.data?.period ?? pickerPeriod)}
        loadable={attendance}
        testid="section-attendance"
        errorNoun="attendance trend"
        onRetry={reloadAttendance}
        onDownload={
          attendance.data && attendance.data.byDay.length > 0
            ? () => {
                const period = attendance.data!.period ?? pickerPeriod;
                downloadCsv(
                  csvFileName("physio-attendance", period),
                  buildCsv(
                    formatPeriodLabel(period),
                    ["Date", "Attended", "Cancelled", "Late cancels", "No-shows", "Total", "Attendance %"],
                    attendance.data!.byDay.map((d) => {
                      const total = d.attended + d.noShows + d.cancelled + d.lateCancels;
                      return [
                        d.date,
                        d.attended,
                        d.cancelled,
                        d.lateCancels,
                        d.noShows,
                        total,
                        total === 0 ? 0 : Math.round((d.attended / total) * 100),
                      ];
                    }),
                  ),
                );
              }
            : undefined
        }
      >
        {attendance.data && attendance.data.byDay.length > 0 ? (
          <div className="space-y-4">
            <ChartContainer
              config={attendanceConfig}
              className="aspect-auto h-64 w-full"
              data-testid="chart-physio-attendance"
            >
              <ComposedChart
                data={attendance.data.byDay.slice(-30).map((d) => {
                  const total = d.attended + d.noShows + d.cancelled + d.lateCancels;
                  return {
                    ...d,
                    attendanceRate: total === 0 ? 0 : Math.round((d.attended / total) * 100),
                  };
                })}
                margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tick={{ fontSize: 10 }} />
                <YAxis yAxisId="count" tick={{ fontSize: 11 }} />
                <YAxis
                  yAxisId="rate"
                  orientation="right"
                  domain={[0, 100]}
                  tick={{ fontSize: 11 }}
                  unit="%"
                />
                <ChartTooltip content={<ChartTooltipContent indicator="dot" />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Bar
                  yAxisId="count"
                  dataKey="attended"
                  stackId="a"
                  name="Attended"
                  fill="var(--color-attended)"
                />
                <Bar
                  yAxisId="count"
                  dataKey="cancelled"
                  stackId="a"
                  name="Cancelled"
                  fill="var(--color-cancelled)"
                />
                <Bar
                  yAxisId="count"
                  dataKey="lateCancels"
                  stackId="a"
                  name="Late cancels"
                  fill="var(--color-lateCancels)"
                />
                <Bar
                  yAxisId="count"
                  dataKey="noShows"
                  stackId="a"
                  name="No-shows"
                  fill="var(--color-noShows)"
                />
                <Line
                  yAxisId="rate"
                  type="monotone"
                  dataKey="attendanceRate"
                  name="Attendance %"
                  stroke="var(--color-attendanceRate)"
                  strokeWidth={2}
                  dot={false}
                />
              </ComposedChart>
            </ChartContainer>
            <ChartContainer
              config={attendanceConfig}
              className="aspect-auto h-40 w-full"
              data-testid="chart-physio-attendance-rate"
            >
              <AreaChart
                data={attendance.data.byDay.map((d) => {
                  const total = d.attended + d.noShows + d.cancelled + d.lateCancels;
                  return {
                    date: d.date,
                    attendanceRate: total === 0 ? 0 : Math.round((d.attended / total) * 100),
                  };
                })}
                margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
              >
                <defs>
                  <linearGradient id="physioAttendanceRateFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--color-attendanceRate)" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="var(--color-attendanceRate)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tick={{ fontSize: 10 }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
                <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
                <Area
                  type="monotone"
                  dataKey="attendanceRate"
                  name="Attendance %"
                  stroke="var(--color-attendanceRate)"
                  strokeWidth={2}
                  fill="url(#physioAttendanceRateFill)"
                />
              </AreaChart>
            </ChartContainer>
            <DetailsToggle label="Show details" testid="details-physio-attendance">
              <SimpleAttendanceChart data={attendance.data.byDay} />
            </DetailsToggle>
          </div>
        ) : (
          <Empty text="No sessions in this period." />
        )}
      </Section>

      <Section
        title="HEP compliance"
        subtitle={formatPeriodLabel(hep.data?.period ?? pickerPeriod)}
        loadable={hep}
        testid="section-hep"
        errorNoun="HEP compliance data"
        onRetry={reloadHep}
        onDownload={
          hep.data && hep.data.distribution.length > 0
            ? () => {
                const period = hep.data!.period ?? pickerPeriod;
                const total = hep.data!.distribution.reduce((sum, d) => sum + d.sessions, 0);
                downloadCsv(
                  csvFileName("physio-hep", period),
                  buildCsv(
                    formatPeriodLabel(period),
                    ["Compliance", "Sessions", "Share %"],
                    hep.data!.distribution.map((d) => [
                      d.compliance.replace(/_/g, " "),
                      d.sessions,
                      total === 0 ? 0 : Math.round((d.sessions / total) * 100),
                    ]),
                  ),
                );
              }
            : undefined
        }
      >
        {hep.data ? (
          <div className="space-y-4">
            <div className="text-sm">
              Overall compliance rate:{" "}
              <span className="font-semibold" data-testid="text-physio-hep-rate">{hep.data.complianceRate}%</span>
            </div>
            {hep.data.distribution.length > 0 ? (
              <div className="grid md:grid-cols-2 gap-4 items-center">
                <ChartContainer
                  config={hepConfig}
                  className="aspect-auto h-56 w-full"
                  data-testid="chart-physio-hep"
                >
                  <PieChart>
                    <ChartTooltip content={<ChartTooltipContent hideLabel indicator="dot" />} />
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
                      innerRadius={50}
                      outerRadius={80}
                      paddingAngle={2}
                      label={({ name, percent }) =>
                        `${name} ${Math.round((percent ?? 0) * 100)}%`
                      }
                    >
                      {hep.data.distribution.map((d) => (
                        <Cell key={d.compliance} fill={hepColor(d.compliance)} />
                      ))}
                      <Label
                        position="center"
                        content={({ viewBox }) => {
                          if (!viewBox || !("cx" in viewBox)) return null;
                          const { cx, cy } = viewBox as { cx: number; cy: number };
                          return (
                            <g>
                              <text
                                x={cx}
                                y={cy - 6}
                                textAnchor="middle"
                                className="fill-foreground text-xl font-semibold"
                              >
                                {hep.data!.complianceRate}%
                              </text>
                              <text
                                x={cx}
                                y={cy + 12}
                                textAnchor="middle"
                                className="fill-muted-foreground text-[10px] uppercase tracking-wide"
                              >
                                Compliance
                              </text>
                            </g>
                          );
                        }}
                      />
                    </Pie>
                  </PieChart>
                </ChartContainer>
                <ul className="text-sm space-y-1">
                  {hep.data.distribution.map((d) => (
                    <li
                      key={d.compliance}
                      className="flex items-center gap-2"
                      data-testid={`row-physio-hep-${d.compliance}`}
                    >
                      <span
                        className="h-2.5 w-2.5 rounded-sm shrink-0"
                        style={{ backgroundColor: hepColor(d.compliance) }}
                      />
                      <span className="capitalize flex-1">{d.compliance.replace("_", " ")}</span>
                      <span className="text-muted-foreground tabular-nums">{d.sessions} sessions</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <Empty text="No HEP compliance data in this period." />
            )}
            {hep.data.distribution.length > 0 ? (
              <DetailsToggle label="Show details" testid="details-physio-hep">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-muted-foreground">
                    <th className="px-3 py-2">Compliance</th>
                    <th className="px-3 py-2">Sessions</th>
                    <th className="px-3 py-2">Share</th>
                  </tr></thead>
                  <tbody className="divide-y">
                    {(() => {
                      const total = hep.data.distribution.reduce((sum, d) => sum + d.sessions, 0);
                      return hep.data.distribution.map((d) => (
                        <tr key={d.compliance} data-testid={`row-physio-hep-detail-${d.compliance}`}>
                          <td className="px-3 py-2 font-medium capitalize">{d.compliance.replace(/_/g, " ")}</td>
                          <td className="px-3 py-2">{d.sessions}</td>
                          <td className="px-3 py-2">
                            {total === 0 ? "—" : `${Math.round((d.sessions / total) * 100)}%`}
                          </td>
                        </tr>
                      ));
                    })()}
                  </tbody>
                </table>
              </DetailsToggle>
            ) : null}
          </div>
        ) : null}
      </Section>

      <Section
        title="IPD rehab episodes"
        subtitle={formatPeriodLabel(ipd.data?.period ?? pickerPeriod)}
        loadable={ipd}
        testid="section-ipd-rehab"
        errorNoun="IPD rehab episodes"
        onRetry={reloadIpd}
        onDownload={
          ipd.data && ipd.data.byType.length > 0
            ? () => {
                const period = ipd.data!.period ?? pickerPeriod;
                downloadCsv(
                  csvFileName("physio-ipd-rehab", period),
                  buildCsv(
                    formatPeriodLabel(period),
                    ["Episode type", "Episodes", "Avg sessions"],
                    ipd.data!.byType.map((r) => [
                      r.episodeType.replace(/_/g, " "),
                      r.episodes,
                      r.avgSessions,
                    ]),
                  ),
                );
              }
            : undefined
        }
      >
        {ipd.data && ipd.data.byType.length > 0 ? (
          <div className="space-y-4">
            <ChartContainer
              config={ipdConfig}
              className="aspect-auto h-56 w-full"
              data-testid="chart-physio-ipd"
            >
              <ComposedChart
                data={ipd.data.byType.map((r) => ({
                  episodeType: r.episodeType.replace(/_/g, " "),
                  episodes: Number(r.episodes) || 0,
                  avgSessions: Number(r.avgSessions) || 0,
                }))}
                margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="episodeType" tick={{ fontSize: 11 }} />
                <YAxis yAxisId="count" tick={{ fontSize: 11 }} />
                <YAxis
                  yAxisId="avg"
                  orientation="right"
                  tick={{ fontSize: 11 }}
                />
                <ChartTooltip content={<ChartTooltipContent indicator="dot" />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Bar
                  yAxisId="count"
                  dataKey="episodes"
                  name="Episodes"
                  fill="var(--color-episodes)"
                  radius={[4, 4, 0, 0]}
                />
                <Line
                  yAxisId="avg"
                  type="monotone"
                  dataKey="avgSessions"
                  name="Avg sessions"
                  stroke="var(--color-avgSessions)"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                />
              </ComposedChart>
            </ChartContainer>
            <DetailsToggle label="Show details" testid="details-physio-ipd">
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
            </DetailsToggle>
          </div>
        ) : (
          <Empty text="No IPD rehab episodes recorded." />
        )}
      </Section>

      <Section
        title="Per-physio performance"
        subtitle={formatPeriodLabel(perf.data?.period ?? pickerPeriod)}
        loadable={perf}
        testid="section-physio-performance"
        errorNoun="per-physio performance data"
        onRetry={reloadPerf}
        onDownload={
          perf.data && perf.data.byPhysio.length > 0
            ? () => {
                const period = perf.data!.period ?? pickerPeriod;
                downloadCsv(
                  csvFileName("physio-performance", period),
                  buildCsv(
                    formatPeriodLabel(period),
                    ["Physio ID", "Physio", "Sessions", "Attended", "Episodes", "Attendance %", "Avg pain"],
                    perf.data!.byPhysio.map((r) => [
                      r.physioId,
                      r.physioName ?? `#${r.physioId}`,
                      r.sessionsTotal,
                      r.sessionsAttended,
                      r.episodes,
                      r.attendanceRate,
                      r.avgPain,
                    ]),
                  ),
                );
              }
            : undefined
        }
      >
        {perf.data && perf.data.byPhysio.length > 0 ? (
          <div className="space-y-4">
            <ChartContainer
              config={perfConfig}
              className="aspect-auto h-64 w-full"
              data-testid="chart-physio-performance"
            >
              <ComposedChart
                data={perf.data.byPhysio.map((r) => ({
                  physio: r.physioName ?? `#${r.physioId}`,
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
                <ChartTooltip content={<ChartTooltipContent indicator="dot" />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Bar
                  yAxisId="count"
                  dataKey="sessions"
                  name="Sessions"
                  fill="var(--color-sessions)"
                />
                <Bar
                  yAxisId="count"
                  dataKey="attended"
                  name="Attended"
                  fill="var(--color-attended)"
                />
                <Line
                  yAxisId="rate"
                  type="monotone"
                  dataKey="attendanceRate"
                  name="Attendance %"
                  stroke="var(--color-attendanceRate)"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                />
              </ComposedChart>
            </ChartContainer>
            <DetailsToggle label="Show details" testid="details-physio-performance">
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
                      <td className="px-3 py-2">
                        {r.physioName ? (
                          <>
                            <div>{r.physioName}</div>
                            <div className="text-xs text-muted-foreground">#{r.physioId}</div>
                          </>
                        ) : (
                          `#${r.physioId}`
                        )}
                      </td>
                      <td className="px-3 py-2">{r.sessionsTotal}</td>
                      <td className="px-3 py-2">{r.sessionsAttended}</td>
                      <td className="px-3 py-2">{r.episodes}</td>
                      <td className="px-3 py-2">{r.attendanceRate}%</td>
                      <td className="px-3 py-2">{r.avgPain}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DetailsToggle>
          </div>
        ) : (
          <Empty text="No physio activity in this period." />
        )}
      </Section>

      <Section
        title="AI weekly recap"
        subtitle={formatPeriodLabel(weekly.data?.period ?? pickerPeriod)}
        loadable={weekly}
        testid="section-ai-weekly"
        errorNoun="AI weekly recap"
        onRetry={reloadWeekly}
      >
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

/**
 * Avg score / MCID rate over time, one line per outcome score.
 *
 * The server returns `byBucket` rows keyed on (bucket, scoreName) — we
 * pivot them into a single array of `{ bucket, [scoreName]: value }`
 * objects so Recharts can plot one `<Line>` per score against a shared
 * x-axis. Score names with no sample in a bucket are left undefined,
 * which Recharts will draw as a gap (instead of an artificial zero).
 *
 * The metric toggle lets physios flip between two clinically distinct
 * views without re-fetching:
 *   • avgScore — raw instrument value, useful for "are we getting
 *     better numbers across the cohort?"
 *   • mcidAchievementRate — % of measurements that hit the
 *     minimum-clinically-important difference, the population-level
 *     answer to "are improvements actually meaningful?"
 */
function OutcomeTrendChart({
  data,
  metric,
  onMetricChange,
}: {
  data: PhysioReportOutcomes;
  metric: "avgScore" | "mcidAchievementRate";
  onMetricChange: (m: "avgScore" | "mcidAchievementRate") => void;
}) {
  // `byBucket` was added alongside the existing `byScore` shape; guard
  // against older mocks / cached responses that pre-date the field so
  // an undefined value can't crash the whole reports page.
  const byBucket = data.byBucket ?? [];
  const scoreNames = Array.from(new Set(byBucket.map((r) => r.scoreName)));
  const buckets = Array.from(new Set(byBucket.map((r) => r.bucket))).sort();
  const series = buckets.map((bucket) => {
    const row: Record<string, string | number> = { bucket };
    for (const name of scoreNames) {
      const hit = byBucket.find(
        (r) => r.bucket === bucket && r.scoreName === name,
      );
      if (hit) row[name] = hit[metric];
    }
    return row;
  });

  const config: ChartConfig = Object.fromEntries(
    scoreNames.map((name, i) => [
      name,
      { label: name, color: trendPalette[i % trendPalette.length] },
    ]),
  );

  const yUnit = metric === "mcidAchievementRate" ? "%" : undefined;
  const yDomain: [number, number] | undefined =
    metric === "mcidAchievementRate" ? [0, 100] : undefined;
  const metricLabel =
    metric === "avgScore" ? "Avg score" : "MCID achievement %";

  return (
    <div className="space-y-2" data-testid="block-physio-outcome-trend">
      <div className="flex items-center justify-between">
        <div className="text-xs uppercase tracking-wide text-muted-foreground">
          {metricLabel} over time
          <span className="ml-2 normal-case text-[10px] text-muted-foreground/70">
            ({bucketAxisLabel(data.bucket).toLowerCase()} buckets)
          </span>
        </div>
        <div
          className="inline-flex rounded-md border bg-card p-0.5 text-xs"
          role="tablist"
          aria-label="Outcome trend metric"
          data-testid="toggle-physio-outcome-trend"
        >
          <button
            type="button"
            role="tab"
            aria-selected={metric === "avgScore"}
            onClick={() => onMetricChange("avgScore")}
            className={`px-2 py-1 rounded ${
              metric === "avgScore"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
            data-testid="button-physio-outcome-trend-avg"
          >
            Avg score
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={metric === "mcidAchievementRate"}
            onClick={() => onMetricChange("mcidAchievementRate")}
            className={`px-2 py-1 rounded ${
              metric === "mcidAchievementRate"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
            data-testid="button-physio-outcome-trend-mcid"
          >
            MCID rate
          </button>
        </div>
      </div>
      {series.length > 0 ? (
        <ChartContainer
          config={config}
          className="aspect-auto h-64 w-full"
          data-testid="chart-physio-outcome-trend"
        >
          <LineChart
            data={series}
            margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="bucket" tick={{ fontSize: 10 }} />
            <YAxis
              tick={{ fontSize: 11 }}
              domain={yDomain}
              unit={yUnit}
              allowDecimals
            />
            <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
            <ChartLegend content={<ChartLegendContent />} />
            {scoreNames.map((name) => (
              <Line
                key={name}
                type="monotone"
                dataKey={name}
                name={name}
                stroke={`var(--color-${name})`}
                strokeWidth={2}
                dot={{ r: 3 }}
                connectNulls
              />
            ))}
          </LineChart>
        </ChartContainer>
      ) : (
        <Empty text="No measurements available to plot a trend yet." />
      )}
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
  title, subtitle, loadable, children, testid, errorNoun, onRetry, onDownload,
}: {
  title: string;
  subtitle?: string;
  loadable: Loadable<T>;
  children: React.ReactNode;
  testid: string;
  errorNoun: string;
  onRetry: () => void;
  onDownload?: () => void;
}) {
  return (
    <div className="rounded-md border bg-card mb-6" data-testid={testid}>
      <div className="px-4 py-3 border-b flex items-center justify-between gap-3">
        <div className="text-sm font-medium">{title}</div>
        <div className="flex items-center gap-3">
          {subtitle ? (
            <div className="text-xs text-muted-foreground" data-testid={`${testid}-period`}>{subtitle}</div>
          ) : null}
          {onDownload ? (
            <button
              type="button"
              onClick={onDownload}
              className="inline-flex items-center gap-1 rounded-md border bg-card px-2 py-1 text-xs hover:bg-accent"
              data-testid={`${testid}-download`}
              title="Download this section as CSV"
            >
              <Download className="h-3 w-3" /> CSV
            </button>
          ) : null}
        </div>
      </div>
      <div className="p-4">
        {loadable.loading ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : loadable.error ? (
          <SectionError
            testid={testid}
            noun={errorNoun}
            period={subtitle}
            rawError={loadable.error}
            onRetry={onRetry}
          />
        ) : (
          children
        )}
      </div>
    </div>
  );
}

/**
 * Friendly, action-oriented error state for a single report card.
 *
 * Non-technical users get a plain-language sentence (which report
 * failed, and for which window) plus a "Try again" button that
 * re-fires *only* this endpoint. The raw `Error.message` from the
 * rejected fetch is kept one click away behind a "Show details"
 * disclosure so support can still see the developer-speak when a user
 * escalates — but it never leads with it.
 */
function SectionError({
  testid, noun, period, rawError, onRetry,
}: {
  testid: string;
  noun: string;
  period?: string;
  rawError: string;
  onRetry: () => void;
}) {
  return (
    <div className="text-sm" data-testid={`${testid}-error`}>
      <div className="flex items-start gap-2">
        <AlertTriangle className="h-4 w-4 text-red-600 mt-0.5 shrink-0" />
        <div className="flex-1 space-y-2">
          <p className="text-foreground">
            We couldn&apos;t load the {noun}
            {period ? (
              <>
                {" "}for <span className="font-medium">{period}</span>
              </>
            ) : null}
            . Try again, or refresh the page if the problem continues.
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1 rounded-md border bg-card px-2.5 py-1 text-xs hover:bg-accent"
            data-testid={`${testid}-retry`}
          >
            <RefreshCw className="h-3 w-3" /> Try again
          </button>
          <details className="group" data-testid={`${testid}-error-details`}>
            <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
              <ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" />
              Show details
            </summary>
            <pre
              className="mt-1 overflow-x-auto whitespace-pre-wrap rounded bg-muted px-2 py-1.5 text-xs text-muted-foreground"
              data-testid={`${testid}-error-raw`}
            >
              {rawError}
            </pre>
          </details>
        </div>
      </div>
    </div>
  );
}

/**
 * Format a {from, to} window from any of the report endpoints into the
 * compact "Apr 1 – May 1, 2026" label used in section headers, so the
 * user can tell at a glance what the chart underneath actually covers.
 * Years are collapsed when both endpoints fall in the same calendar
 * year to keep the label short.
 *
 * Dates are formatted in UTC because the picker wraps `YYYY-MM-DD`
 * inputs to `T00:00:00.000Z` / `T23:59:59.999Z` envelopes — rendering
 * them in the browser's local zone would shift the label by a day for
 * users west of UTC and confuse the very thing this label is meant to
 * clarify.
 */
function formatPeriodLabel(period: { from: string; to: string } | undefined | null): string {
  if (!period) return "";
  const from = new Date(period.from);
  const to = new Date(period.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return "";
  const sameYear = from.getUTCFullYear() === to.getUTCFullYear();
  const fromStr = from.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  const toStr = to.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${fromStr} – ${toStr}`;
}

function Empty({ text }: { text: string }) {
  return <div className="text-sm text-muted-foreground">{text}</div>;
}

// ── Task #1268 — CSV export helpers ─────────────────────────────
// Each report section can dump its underlying table to a self-describing
// CSV: the active from/to are baked into the filename and a leading
// "Period" row repeats the same human-readable label shown in the
// section header (formatPeriodLabel), so the saved copy stands on its
// own once it leaves the app.
type CsvCell = string | number | null | undefined;

function csvEscape(value: CsvCell): string {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildCsv(
  periodLabel: string,
  headers: string[],
  rows: CsvCell[][],
): string {
  const lines: string[] = [];
  lines.push(`Period,${csvEscape(periodLabel)}`);
  lines.push("");
  lines.push(headers.map(csvEscape).join(","));
  for (const row of rows) lines.push(row.map(csvEscape).join(","));
  return lines.join("\r\n");
}

function csvFileName(
  slug: string,
  period: { from: string; to: string },
): string {
  return `${slug}_${period.from.slice(0, 10)}_${period.to.slice(0, 10)}.csv`;
}

function downloadCsv(filename: string, content: string): void {
  // Prepend a UTF-8 BOM so Excel opens the file with the right encoding.
  const blob = new Blob([`\uFEFF${content}`], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Native <details> disclosure for the per-section "Show details" tables.
 * Uses the browser primitive so keyboard / a11y is free, and so the
 * raw numbers stay one click away from the chart for power users.
 */
function DetailsToggle({
  label, testid, children,
}: { label: string; testid: string; children: React.ReactNode }) {
  return (
    <details className="group rounded-md border border-dashed" data-testid={testid}>
      <summary
        className="flex cursor-pointer list-none items-center gap-1 px-3 py-2 text-xs text-muted-foreground hover:text-foreground"
        data-testid={`${testid}-toggle`}
      >
        <ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" />
        {label}
      </summary>
      <div className="overflow-x-auto border-t p-3">{children}</div>
    </details>
  );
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
