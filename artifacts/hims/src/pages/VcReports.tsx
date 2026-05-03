import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  TrendingUp, Download, FileText, RefreshCw, AlertTriangle,
  DollarSign, Activity, Stethoscope, Smile, Sparkles, CreditCard,
  Building2, Calendar, GitBranch
} from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip,
  ResponsiveContainer, LineChart, Line, Legend
} from "recharts";
import { VcSubNav } from "@/pages/vc/components/VcSubNav";

const API = import.meta.env.VITE_API_URL || "/api";
const headers = () => ({
  "Content-Type": "application/json",
  Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}`,
});
const apiGet = async (url: string) => {
  const r = await authFetch(`${API}${url}`, { headers: headers() });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};

const CHART_COLORS = ["#6366f1", "#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6"];

interface ReportDef {
  key: string;
  label: string;
  icon: any;
  description: string;
  xKey?: string;
  series: { dataKey: string; label: string; type?: "bar" | "line" }[];
  tableColumns: { key: string; label: string }[];
}

const REPORTS: ReportDef[] = [
  {
    key: "revenue", label: "Revenue", icon: DollarSign,
    description: "Daily VC revenue, completed sessions, subscription-covered share.",
    xKey: "day",
    series: [{ dataKey: "revenue", label: "Revenue", type: "bar" }, { dataKey: "completed", label: "Completed", type: "line" }],
    tableColumns: [{ key: "day", label: "Day" }, { key: "revenue", label: "Revenue" }, { key: "completed", label: "Completed" }, { key: "subscription_covered", label: "Subscription" }],
  },
  {
    key: "session_volume", label: "Session Volume", icon: Activity,
    description: "Daily session count, average duration, drops.",
    xKey: "day",
    series: [{ dataKey: "sessions", label: "Sessions", type: "bar" }, { dataKey: "avg_duration_min", label: "Avg Duration (min)", type: "line" }],
    tableColumns: [{ key: "day", label: "Day" }, { key: "sessions", label: "Sessions" }, { key: "avg_duration_min", label: "Avg Min" }, { key: "dropped", label: "Dropped" }],
  },
  {
    key: "doctor_performance", label: "Doctor Performance", icon: Stethoscope,
    description: "Per-doctor completed, no-shows, avg duration, rating.",
    xKey: "doctor_name",
    series: [{ dataKey: "completed", label: "Completed", type: "bar" }, { dataKey: "no_shows", label: "No-Shows", type: "bar" }],
    tableColumns: [{ key: "doctor_name", label: "Doctor" }, { key: "completed", label: "Completed" }, { key: "no_shows", label: "No-Shows" }, { key: "avg_duration_min", label: "Avg Min" }, { key: "avg_rating", label: "Rating" }],
  },
  {
    key: "patient_satisfaction", label: "Patient Satisfaction", icon: Smile,
    description: "Weekly average doctor / platform rating + NPS.",
    xKey: "week",
    series: [{ dataKey: "avg_doctor_rating", label: "Doctor", type: "line" }, { dataKey: "avg_platform_rating", label: "Platform", type: "line" }, { dataKey: "avg_nps", label: "NPS", type: "line" }],
    tableColumns: [{ key: "week", label: "Week" }, { key: "avg_doctor_rating", label: "Doctor" }, { key: "avg_platform_rating", label: "Platform" }, { key: "avg_nps", label: "NPS" }, { key: "responses", label: "Responses" }],
  },
  {
    key: "ai_performance", label: "AI Performance", icon: Sparkles,
    description: "Per-function call volume, success/failure, latency, cost.",
    xKey: "function_key",
    series: [{ dataKey: "calls", label: "Calls", type: "bar" }, { dataKey: "failures", label: "Failures", type: "bar" }],
    tableColumns: [{ key: "function_key", label: "Function" }, { key: "calls", label: "Calls" }, { key: "successes", label: "OK" }, { key: "failures", label: "Fail" }, { key: "avg_latency_ms", label: "Avg ms" }, { key: "total_cost_usd", label: "$" }],
  },
  {
    key: "subscription", label: "Subscription", icon: CreditCard,
    description: "Monthly new subs, active vs expired, revenue.",
    xKey: "month",
    series: [{ dataKey: "new_subs", label: "New Subs", type: "bar" }, { dataKey: "revenue", label: "Revenue", type: "line" }],
    tableColumns: [{ key: "month", label: "Month" }, { key: "new_subs", label: "New" }, { key: "active", label: "Active" }, { key: "expired", label: "Expired" }, { key: "revenue", label: "Revenue" }],
  },
  {
    key: "corporate", label: "Corporate", icon: Building2,
    description: "Per-plan seat utilisation and appointments in window.",
    xKey: "plan_name",
    series: [{ dataKey: "active_employees", label: "Employees", type: "bar" }, { dataKey: "appointments_in_window", label: "Appointments", type: "bar" }],
    tableColumns: [{ key: "plan_name", label: "Plan" }, { key: "contracted_seats", label: "Seats" }, { key: "active_employees", label: "Active" }, { key: "appointments_in_window", label: "Appts" }],
  },
  {
    key: "slot_optimisation", label: "Slot Optimisation", icon: Calendar,
    description: "AI slot recommendations per doctor and expected load change.",
    tableColumns: [{ key: "week_starts_on", label: "Week" }, { key: "doctor_name", label: "Doctor" }, { key: "suggestion_count", label: "Suggestions" }, { key: "expected_load_change_pct", label: "Δ Load %" }, { key: "summary", label: "Summary" }, { key: "status", label: "Status" }],
    series: [],
  },
  {
    key: "cross_branch", label: "Cross-Branch", icon: GitBranch,
    description: "Per-branch appointments, completion, revenue.",
    xKey: "branch_name",
    series: [{ dataKey: "appointments", label: "Appointments", type: "bar" }, { dataKey: "revenue", label: "Revenue", type: "bar" }],
    tableColumns: [{ key: "branch_name", label: "Branch" }, { key: "appointments", label: "Appts" }, { key: "completed", label: "Completed" }, { key: "no_shows", label: "No-Shows" }, { key: "revenue", label: "Revenue" }],
  },
];

function exportCSV(rows: any[], filename: string) {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const csv = [keys.join(","), ...rows.map((r) => keys.map((k) => {
    const v = r[k]; if (v == null) return ""; const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = `${filename}.csv`; a.click();
  URL.revokeObjectURL(url);
}

function escapeHtml(v: unknown): string {
  if (v == null) return "";
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function exportPDF(title: string, rows: any[]) {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const html = `<html><head><title>${escapeHtml(title)}</title><style>body{font-family:Arial;margin:20px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:6px 8px;font-size:11px;text-align:left}th{background:#f5f5f5}h1{font-size:16px}</style></head><body><h1>${escapeHtml(title)}</h1><p>Generated: ${escapeHtml(new Date().toLocaleString())}</p><table><tr>${keys.map((k) => `<th>${escapeHtml(k)}</th>`).join("")}</tr>${rows.map((r) => `<tr>${keys.map((k) => `<td>${escapeHtml(r[k])}</td>`).join("")}</tr>`).join("")}</table></body></html>`;
  const blob = new Blob([html], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const w = window.open(url);
  setTimeout(() => { w?.print(); URL.revokeObjectURL(url); }, 600);
}

function fmt(v: any) {
  if (v == null) return "—";
  if (typeof v === "number") return Number.isInteger(v) ? v.toLocaleString() : v.toFixed(2);
  return String(v);
}

export default function VcReports() {
  const today = new Date();
  const monthAgo = new Date(today.getTime() - 30 * 86400000);
  const [activeKey, setActiveKey] = useState<string>(REPORTS[0].key);
  const [fromDate, setFromDate] = useState<string>(monthAgo.toISOString().slice(0, 10));
  const [toDate, setToDate] = useState<string>(today.toISOString().slice(0, 10));

  const def = REPORTS.find((r) => r.key === activeKey) || REPORTS[0];
  const params = new URLSearchParams({ fromDate, toDate });

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["vc-report", activeKey, fromDate, toDate],
    queryFn: () => apiGet(`/vc/reports/${activeKey}?${params.toString()}`),
  });
  const rows: any[] = data?.rows ?? [];

  return (
    <div className="p-6 space-y-6" data-testid="vc-reports">
      <VcSubNav />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <TrendingUp className="h-7 w-7 text-indigo-600" />
            VC Reports
          </h1>
          <p className="text-sm text-muted-foreground mt-1">Revenue, sessions, AI, subscriptions, corporate, slot optimisation, and cross-branch performance.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching} data-testid="btn-refresh"><RefreshCw className={`h-4 w-4 mr-1 ${isFetching ? "animate-spin" : ""}`} />Refresh</Button>
          <Button variant="outline" size="sm" onClick={() => exportCSV(rows, `vc_${activeKey}`)} disabled={!rows.length} data-testid="btn-csv"><Download className="h-4 w-4 mr-1" />CSV</Button>
          <Button variant="outline" size="sm" onClick={() => exportPDF(`VC ${def.label}`, rows)} disabled={!rows.length} data-testid="btn-pdf"><FileText className="h-4 w-4 mr-1" />PDF</Button>
        </div>
      </div>

      <Card>
        <CardContent className="p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <Label className="text-xs">From</Label>
            <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} data-testid="filter-from" />
          </div>
          <div>
            <Label className="text-xs">To</Label>
            <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} data-testid="filter-to" />
          </div>
        </CardContent>
      </Card>

      <Tabs value={activeKey} onValueChange={setActiveKey}>
        <TabsList className="flex flex-wrap h-auto">
          {REPORTS.map((r) => {
            const Icon = r.icon;
            return (
              <TabsTrigger key={r.key} value={r.key} className="text-xs" data-testid={`tab-${r.key}`}>
                <Icon className="h-3 w-3 mr-1" />{r.label}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2"><def.icon className="h-4 w-4" />{def.label}</CardTitle>
          <p className="text-xs text-muted-foreground">{def.description}</p>
        </CardHeader>
        <CardContent>
          {isLoading && <Skeleton className="h-64 w-full" />}
          {isError && <div className="border border-red-200 bg-red-50 rounded p-4 flex items-center gap-2 text-red-700"><AlertTriangle className="h-4 w-4" />Failed to load report.</div>}
          {!isLoading && !isError && rows.length === 0 && <p className="text-sm text-muted-foreground text-center py-10">No data for this period.</p>}
          {!isLoading && rows.length > 0 && def.series.length > 0 && def.xKey && (
            <div className="h-72 mb-4">
              <ResponsiveContainer width="100%" height="100%">
                {def.series.some((s) => s.type === "line") ? (
                  <LineChart data={rows}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey={def.xKey} fontSize={11} />
                    <YAxis fontSize={11} />
                    <RechartsTooltip />
                    <Legend />
                    {def.series.map((s, i) => (
                      <Line key={s.dataKey} type="monotone" dataKey={s.dataKey} name={s.label} stroke={CHART_COLORS[i % CHART_COLORS.length]} />
                    ))}
                  </LineChart>
                ) : (
                  <BarChart data={rows}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey={def.xKey} fontSize={11} />
                    <YAxis fontSize={11} />
                    <RechartsTooltip />
                    <Legend />
                    {def.series.map((s, i) => (
                      <Bar key={s.dataKey} dataKey={s.dataKey} name={s.label} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                    ))}
                  </BarChart>
                )}
              </ResponsiveContainer>
            </div>
          )}
          {!isLoading && rows.length > 0 && (
            <div className="border rounded-lg overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-muted-foreground">
                  <tr>{def.tableColumns.map((c) => <th key={c.key} className="text-left p-2">{c.label}</th>)}</tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} className="border-t" data-testid={`report-row-${i}`}>
                      {def.tableColumns.map((c) => <td key={c.key} className="p-2">{fmt(r[c.key])}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
