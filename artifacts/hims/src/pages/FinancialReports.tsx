import { authFetch } from "@/lib/authFetch";
import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { formatBillPurpose } from "@workspace/shared";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  BarChart3, TrendingUp, TrendingDown, FileText, Download, RefreshCw,
  DollarSign, AlertTriangle, Calendar, Clock, Users, Bed,
  Stethoscope, FlaskConical, ScanLine, PieChart as PieChartIcon,
  ArrowRight, Plus, Trash2, Mail, ChevronDown, ChevronRight
} from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip,
  ResponsiveContainer, LineChart, Line, PieChart, Pie, Cell, Legend
} from "recharts";
import { format } from "date-fns";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => {
  const r = await authFetch(`${API}${url}`, { headers: headers() });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};
const apiPost = async (url: string, body: any) => {
  const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(body) });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};
const apiPut = async (url: string, body: any) => {
  const r = await authFetch(`${API}${url}`, { method: "PUT", headers: headers(), body: JSON.stringify(body) });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};
const apiDelete = async (url: string) => {
  const r = await authFetch(`${API}${url}`, { method: "DELETE", headers: headers() });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};

type MainTab = "dashboard" | "daily" | "ipd" | "opd" | "lab-rad" | "summary" | "scheduling";

const fmtCurrency = (v: number) => {
  if (v >= 10000000) return `Rs. ${(v / 10000000).toFixed(2)} Cr`;
  if (v >= 100000) return `Rs. ${(v / 100000).toFixed(2)} L`;
  return `Rs. ${v.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
};
const fmtDate = (d: string) => d ? new Date(d).toLocaleDateString() : "-";
const today = () => new Date().toISOString().split("T")[0];
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().split("T")[0];

function exportCSV(data: any[], filename: string) {
  if (!data?.length) return;
  const keys = Object.keys(data[0]);
  const csv = [keys.join(","), ...data.map(row => keys.map(k => {
    const v = row[k];
    if (v === null || v === undefined) return "";
    const s = String(v);
    return s.includes(",") || s.includes('"') || s.includes("\n") ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `${filename}_${today()}.csv`; a.click();
  URL.revokeObjectURL(url);
}

function exportPDF(title: string, data: any[]) {
  if (!data?.length) return;
  const keys = Object.keys(data[0]);
  let html = `<html><head><title>${title}</title><style>body{font-family:Arial;margin:20px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:6px 8px;font-size:11px;text-align:left}th{background:#f5f5f5;font-weight:600}h1{font-size:16px}</style></head><body><h1>${title}</h1><p>Generated: ${new Date().toLocaleString()}</p><table><tr>${keys.map(k => `<th>${k}</th>`).join("")}</tr>${data.map(row => `<tr>${keys.map(k => `<td>${row[k] ?? ""}</td>`).join("")}</tr>`).join("")}</table></body></html>`;
  const blob = new Blob([html], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const w = window.open(url);
  setTimeout(() => { w?.print(); URL.revokeObjectURL(url); }, 500);
}

function ErrorPanel({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div className="border border-red-200 bg-red-50 rounded-lg p-6 text-center">
      <AlertTriangle className="h-6 w-6 text-red-500 mx-auto mb-2" />
      <p className="text-sm text-red-700 font-medium">{message || "Failed to load data"}</p>
      {onRetry && <Button variant="outline" size="sm" className="mt-3" onClick={onRetry}><RefreshCw className="h-3 w-3 mr-1" />Retry</Button>}
    </div>
  );
}

function LoadingState() {
  return <div className="space-y-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)}</div>;
}

function ReportTable({ data, columns, loading, emptyText }: { data: any[]; columns: { key: string; label: string; fmt?: (v: any) => string; align?: string; sub?: string }[]; loading?: boolean; emptyText?: string }) {
  if (loading) return <LoadingState />;
  if (!data?.length) return <p className="text-center text-sm text-muted-foreground py-8">{emptyText || "No data available"}</p>;
  return (
    <div className="border rounded-lg overflow-x-auto">
      <table className="w-full text-xs">
        <thead><tr className="bg-muted/50">{columns.map(c => <th key={c.key} className={`px-3 py-2 font-medium text-left ${c.align === "right" ? "text-right" : ""}`}>{c.label}</th>)}</tr></thead>
        <tbody>{data.map((row, i) => (
          <tr key={i} className="border-t hover:bg-muted/30">
            {columns.map(c => (
              <td key={c.key} className={`px-3 py-2 ${c.align === "right" ? "text-right" : ""}`}>
                {c.fmt ? c.fmt(row[c.key]) : (row[c.key] ?? "-")}
                {c.sub && row[c.sub] && <div className="text-[10px] text-muted-foreground">{row[c.sub]}</div>}
              </td>
            ))}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function ExportButtons({ data, filename, title }: { data: any[]; filename: string; title: string }) {
  return (
    <div className="flex gap-2">
      <Button variant="outline" size="sm" onClick={() => exportCSV(data, filename)} disabled={!data?.length}><Download className="h-3 w-3 mr-1" />CSV</Button>
      <Button variant="outline" size="sm" onClick={() => exportPDF(title, data)} disabled={!data?.length}><FileText className="h-3 w-3 mr-1" />PDF</Button>
    </div>
  );
}

function DateRangeFilter({ from, to, onFromChange, onToChange }: { from: string; to: string; onFromChange: (v: string) => void; onToChange: (v: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <Label className="text-xs">From</Label>
      <Input className="h-8 w-36 text-sm" type="date" value={from} onChange={e => onFromChange(e.target.value)} />
      <Label className="text-xs">To</Label>
      <Input className="h-8 w-36 text-sm" type="date" value={to} onChange={e => onToChange(e.target.value)} />
    </div>
  );
}

const CHART_COLORS = ["#6366f1", "#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6", "#f97316", "#06b6d4"];

const tooltipStyle = { backgroundColor: "hsl(var(--card))", borderColor: "hsl(var(--border))", borderRadius: "8px", fontSize: "11px" };

export default function FinancialReports() {
  const [tab, setTab] = useState<MainTab>("dashboard");

  const TABS: { id: MainTab; label: string; icon: any }[] = [
    { id: "dashboard", label: "Management Dashboard", icon: BarChart3 },
    { id: "daily", label: "Daily Operations", icon: Calendar },
    { id: "ipd", label: "IPD Financial", icon: Bed },
    { id: "opd", label: "OPD Reports", icon: Stethoscope },
    { id: "lab-rad", label: "Lab / Radiology", icon: FlaskConical },
    { id: "summary", label: "Financial Summary", icon: DollarSign },
    { id: "scheduling", label: "Report Scheduling", icon: Mail },
  ];

  return (
    <div className="flex-1 p-6 space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">Financial Reports & Analytics</h1>
      <div className="flex gap-1 border-b overflow-x-auto">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-sm font-medium border-b-2 transition-all flex items-center gap-1.5 whitespace-nowrap ${tab === t.id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>

      {tab === "dashboard" && <ManagementDashboard />}
      {tab === "daily" && <DailyOpsReports />}
      {tab === "ipd" && <IpdFinancialReports />}
      {tab === "opd" && <OpdReports />}
      {tab === "lab-rad" && <LabRadReports />}
      {tab === "summary" && <FinancialSummaryReports />}
      {tab === "scheduling" && <ReportScheduling />}
    </div>
  );
}

function KpiCard({ label, value, sub, icon: Icon, color, highlight }: { label: string; value: string | number; sub?: string; icon: any; color?: string; highlight?: boolean }) {
  return (
    <Card className={highlight ? "border-red-300 bg-red-50/50" : ""}>
      <CardContent className="p-4">
        <div className="flex items-center justify-between mb-1">
          <span className={`text-muted-foreground ${highlight ? "text-red-600" : ""}`}><Icon className="h-4 w-4" /></span>
        </div>
        <p className={`text-xl font-bold ${color || ""} ${highlight ? "text-red-700" : ""}`}>{value}</p>
        <p className="text-[10px] text-muted-foreground mt-0.5 leading-tight">{label}</p>
        {sub && <p className="text-[10px] text-muted-foreground mt-0.5">{sub}</p>}
      </CardContent>
    </Card>
  );
}

function ManagementDashboard() {
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["fin-dashboard-kpis"],
    queryFn: () => apiFetch("/financial-reports/dashboard-kpis"),
    refetchInterval: 60000,
  });

  if (isLoading) return <div className="space-y-4"><div className="grid grid-cols-2 md:grid-cols-4 gap-3">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div></div>;
  if (isError) return <ErrorPanel message="Failed to load dashboard" onRetry={() => refetch()} />;
  if (!data) return null;

  const mtdChange = data.lastMonthRevenue > 0
    ? Math.round(((data.mtdRevenue - data.lastMonthRevenue) / data.lastMonthRevenue) * 100)
    : 0;

  const deptData = (data.departmentRevenue || []).map((d: any, i: number) => ({
    name: d.department,
    value: Number(d.revenue),
    fill: CHART_COLORS[i % CHART_COLORS.length],
  }));

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Real-time financial overview</p>
        <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
          <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${isFetching ? "animate-spin" : ""}`} />Refresh
        </Button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-3">
        <KpiCard label="Today's Collections" value={fmtCurrency(data.todayCollections)} icon={DollarSign} />
        <KpiCard label="Today's IPD Advances" value={fmtCurrency(data.todayAdvances)} icon={Bed} />
        <KpiCard label="Active Admissions" value={data.activeAdmissions} sub={`Advance: ${fmtCurrency(data.totalAdvance)}`} icon={Users} />
        <KpiCard label="Total Running Bill" value={fmtCurrency(data.totalRunningBill)} icon={FileText} />
        <KpiCard label="Net Exposure" value={fmtCurrency(Math.max(0, data.netExposure))} icon={AlertTriangle} highlight={data.netExposure > 0} />
        <KpiCard label="Deposit Exhaustion Alerts" value={data.depositAlerts} icon={AlertTriangle} highlight={data.depositAlerts > 0} />
        <KpiCard label="Pending Exceptions (7d)" value={data.pendingExceptions} icon={Clock} />
        <KpiCard label="Pending Refunds" value={`${data.pendingRefundsCount} (${fmtCurrency(data.pendingRefundsAmount)})`} icon={ArrowRight} highlight={data.pendingRefundsCount > 0} />
        <KpiCard label="MTD Revenue" value={fmtCurrency(data.mtdRevenue)} icon={TrendingUp} color={mtdChange >= 0 ? "text-green-600" : "text-red-600"} sub={`${mtdChange >= 0 ? "+" : ""}${mtdChange}% vs last month`} />
        <KpiCard label="Last Month Revenue" value={fmtCurrency(data.lastMonthRevenue)} icon={BarChart3} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm font-semibold">Revenue by Department (MTD)</CardTitle></CardHeader>
          <CardContent>
            {deptData.length === 0 ? (
              <p className="text-center text-sm text-muted-foreground py-12">No revenue data</p>
            ) : (
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={deptData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={60} outerRadius={100} paddingAngle={2}>
                      {deptData.map((d: any, i: number) => <Cell key={i} fill={d.fill} />)}
                    </Pie>
                    <RechartsTooltip contentStyle={tooltipStyle} formatter={(v: number) => fmtCurrency(v)} />
                    <Legend wrapperStyle={{ fontSize: "10px" }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm font-semibold">Department Revenue Breakdown</CardTitle></CardHeader>
          <CardContent>
            {deptData.length === 0 ? (
              <p className="text-center text-sm text-muted-foreground py-12">No data</p>
            ) : (
              <div className="space-y-2 max-h-[280px] overflow-y-auto">
                {deptData.map((d: any, i: number) => {
                  const maxVal = Math.max(...deptData.map((x: any) => x.value));
                  const pct = maxVal > 0 ? (d.value / maxVal) * 100 : 0;
                  return (
                    <div key={i} className="flex items-center gap-2 text-xs">
                      <div className="w-2 h-2 rounded-full" style={{ backgroundColor: d.fill }} />
                      <span className="w-32 truncate">{d.name}</span>
                      <div className="flex-1 bg-muted rounded-full h-2"><div className="h-2 rounded-full" style={{ width: `${pct}%`, backgroundColor: d.fill }} /></div>
                      <span className="w-24 text-right font-medium">{fmtCurrency(d.value)}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function DailyOpsReports() {
  const [report, setReport] = useState("daily-collection");
  const [dateFrom, setDateFrom] = useState(today());
  const [dateTo, setDateTo] = useState(today());

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)}>
          <option value="daily-collection">Daily Collection Report</option>
          <option value="daily-cash-register">Daily Cash Register</option>
          <option value="ipd-advance-register">IPD Advance Register</option>
          <option value="discharge-settlement">Discharge Settlement</option>
          <option value="pending-payments">Pending Payment Report</option>
        </select>
        <DateRangeFilter from={dateFrom} to={dateTo} onFromChange={setDateFrom} onToChange={setDateTo} />
      </div>
      {report === "daily-collection" && <DailyCollectionReport from={dateFrom} to={dateTo} />}
      {report === "daily-cash-register" && <DailyCashRegister date={dateFrom} />}
      {report === "ipd-advance-register" && <IpdAdvanceRegister date={dateFrom} />}
      {report === "discharge-settlement" && <DischargeSettlementReport from={dateFrom} to={dateTo} />}
      {report === "pending-payments" && <PendingPaymentReport />}
    </div>
  );
}

function DailyCollectionReport({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-daily-collection", from, to],
    queryFn: () => apiFetch(`/financial-reports/daily-collection?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;

  const summary = data?.summary || {};
  return (
    <div className="space-y-4">
      {!isLoading && (
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-xl font-bold">{fmtCurrency(Number(summary.total_collected || 0))}</p><p className="text-xs text-muted-foreground">Total Collected</p></div>
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-xl font-bold">{summary.total_transactions || 0}</p><p className="text-xs text-muted-foreground">Transactions</p></div>
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div>
          <h3 className="text-sm font-semibold mb-2">By Payment Mode</h3>
          <ExportButtons data={data?.byPaymentMode || []} filename="collection_by_mode" title="Collection by Payment Mode" />
          <ReportTable data={data?.byPaymentMode || []} columns={[
            { key: "payment_mode", label: "Mode" },
            { key: "txn_count", label: "Txns", align: "right" },
            { key: "total_amount", label: "Amount", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
          ]} loading={isLoading} />
        </div>
        <div>
          <h3 className="text-sm font-semibold mb-2">By Department</h3>
          <ExportButtons data={data?.byDepartment || []} filename="collection_by_dept" title="Collection by Department" />
          <ReportTable data={data?.byDepartment || []} columns={[
            { key: "department", label: "Department" },
            { key: "txn_count", label: "Txns", align: "right" },
            { key: "total_amount", label: "Amount", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
          ]} loading={isLoading} />
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div>
          <h3 className="text-sm font-semibold mb-2">By Counter</h3>
          <ReportTable data={data?.byCounter || []} columns={[
            { key: "counter_name", label: "Counter" },
            { key: "payment_mode", label: "Mode" },
            { key: "txn_count", label: "Txns", align: "right" },
            { key: "total_amount", label: "Amount", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
          ]} loading={isLoading} />
        </div>
        <div>
          <h3 className="text-sm font-semibold mb-2">By Shift</h3>
          <ReportTable data={data?.byShift || []} columns={[
            { key: "shift_id", label: "Shift" },
            { key: "txn_count", label: "Txns", align: "right" },
            { key: "total_amount", label: "Amount", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
          ]} loading={isLoading} />
        </div>
      </div>
    </div>
  );
}

function DailyCashRegister({ date }: { date: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-cash-register", date],
    queryFn: () => apiFetch(`/financial-reports/daily-cash-register?date=${date}`),
  });
  const [actualClosing, setActualClosing] = useState("");

  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;
  if (isLoading) return <LoadingState />;

  const expected = data?.expectedClosing || 0;
  const actual = actualClosing ? Number(actualClosing) : null;
  const variance = actual !== null ? actual - expected : null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="bg-muted/30 rounded p-3 text-center"><p className="text-lg font-bold">{fmtCurrency(data?.openingBalance || 0)}</p><p className="text-xs text-muted-foreground">Opening Balance</p></div>
        <div className="bg-green-50 rounded p-3 text-center"><p className="text-lg font-bold text-green-700">{fmtCurrency(data?.totalCollections || 0)}</p><p className="text-xs text-muted-foreground">+ Collections</p></div>
        <div className="bg-red-50 rounded p-3 text-center"><p className="text-lg font-bold text-red-600">{fmtCurrency(data?.totalRefunds || 0)}</p><p className="text-xs text-muted-foreground">- Refunds</p></div>
        <div className="bg-blue-50 rounded p-3 text-center"><p className="text-lg font-bold text-blue-700">{fmtCurrency(expected)}</p><p className="text-xs text-muted-foreground">= Expected Closing</p></div>
        <div className={`rounded p-3 text-center ${variance !== null && variance !== 0 ? (variance > 0 ? "bg-green-50" : "bg-red-50") : "bg-muted/30"}`}>
          {variance !== null ? (
            <>
              <p className={`text-lg font-bold ${variance === 0 ? "" : variance > 0 ? "text-green-700" : "text-red-600"}`}>{fmtCurrency(variance)}</p>
              <p className="text-xs text-muted-foreground">{variance === 0 ? "No Variance" : variance > 0 ? "Excess" : "Short"}</p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground pt-2">Enter actual closing</p>
          )}
        </div>
      </div>
      <div className="flex items-center gap-3 border rounded-lg p-4">
        <Label className="text-sm font-medium">Actual Closing Amount:</Label>
        <Input type="number" className="h-8 w-40 text-sm" placeholder="Enter amount" value={actualClosing} onChange={e => setActualClosing(e.target.value)} />
        {variance !== null && variance !== 0 && (
          <span className={`text-sm font-semibold ${variance > 0 ? "text-green-600" : "text-red-600"}`}>
            {variance > 0 ? "+" : ""}{fmtCurrency(variance)} variance
          </span>
        )}
      </div>
      <ReportTable data={data?.collections || []} columns={[
        { key: "payment_mode", label: "Payment Mode" },
        { key: "total", label: "Amount", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
      ]} />
    </div>
  );
}

function IpdAdvanceRegister({ date }: { date: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-ipd-advance-reg", date],
    queryFn: () => apiFetch(`/financial-reports/ipd-advance-register?date=${date}`),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      {!isLoading && (
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-xl font-bold">{fmtCurrency(data?.totalAmount || 0)}</p><p className="text-xs text-muted-foreground">Total Advances</p></div>
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-xl font-bold">{data?.count || 0}</p><p className="text-xs text-muted-foreground">Deposits</p></div>
        </div>
      )}
      <ExportButtons data={data?.deposits || []} filename="ipd_advance_register" title="IPD Advance Register" />
      <ReportTable data={data?.deposits || []} columns={[
        { key: "deposit_number", label: "Deposit #" },
        { key: "patient_name", label: "Patient", sub: "mrn" },
        { key: "amount", label: "Amount", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "payment_mode", label: "Mode" },
        { key: "deposit_type", label: "Type" },
        { key: "created_at", label: "Time", fmt: (v: string) => v ? format(new Date(v), "h:mm a") : "-" },
      ]} loading={isLoading} emptyText="No advances recorded today" />
    </div>
  );
}

function DischargeSettlementReport({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-discharge-settlement", from, to],
    queryFn: () => apiFetch(`/financial-reports/discharge-settlement?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      <ExportButtons data={data?.settlements || []} filename="discharge_settlements" title="Discharge Settlement Report" />
      <ReportTable data={data?.settlements || []} columns={[
        { key: "patient_name", label: "Patient", sub: "mrn" },
        { key: "admission_date", label: "Admitted", fmt: fmtDate },
        { key: "discharge_date", label: "Discharged", fmt: fmtDate },
        { key: "final_bill", label: "Final Bill", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "total_advance", label: "Advance", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "advanceAdjusted", label: "Adjusted", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "balanceCollected", label: "Balance Paid", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "refund_issued", label: "Refund", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
      ]} loading={isLoading} emptyText="No discharges in this period" />
    </div>
  );
}

function PendingPaymentReport() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-pending-payments"],
    queryFn: () => apiFetch("/financial-reports/pending-payments"),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      <ExportButtons data={data?.exceptions || []} filename="pending_payments" title="Pending Payment Report" />
      <ReportTable data={data?.exceptions || []} columns={[
        { key: "type", label: "Type" },
        { key: "patient_name", label: "Patient", sub: "mrn" },
        { key: "service_type", label: "Service" },
        { key: "reason", label: "Reason" },
        { key: "amount_pending", label: "Amount", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "created_at", label: "Date", fmt: fmtDate },
      ]} loading={isLoading} emptyText="No pending payments" />
    </div>
  );
}

function IpdFinancialReports() {
  const [report, setReport] = useState("deposit-status");
  const [admissionId, setAdmissionId] = useState("");

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)}>
          <option value="deposit-status">Active Admission Deposit Status</option>
          <option value="deposit-ledger">Advance Deposit Ledger</option>
          <option value="running-bill">Running Bill Summary</option>
          <option value="discharge-pending">Discharge Pending (Financial Hold)</option>
        </select>
        {report === "deposit-ledger" && (
          <div className="flex items-center gap-2">
            <Label className="text-xs">Admission ID</Label>
            <Input className="h-8 w-28 text-sm" type="number" placeholder="ID" value={admissionId} onChange={e => setAdmissionId(e.target.value)} />
          </div>
        )}
      </div>
      {report === "deposit-status" && <ActiveDepositStatus />}
      {report === "deposit-ledger" && <AdvanceDepositLedger admissionId={admissionId} />}
      {report === "running-bill" && <RunningBillSummary />}
      {report === "discharge-pending" && <DischargePending />}
    </div>
  );
}

function ActiveDepositStatus() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-deposit-status"],
    queryFn: () => apiFetch("/financial-reports/active-deposit-status"),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      {!isLoading && (
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-xl font-bold">{data?.totalActive || 0}</p><p className="text-xs text-muted-foreground">Active Admissions</p></div>
          <div className={`rounded p-3 text-center ${data?.atRiskCount > 0 ? "bg-red-50" : "bg-green-50"}`}><p className={`text-xl font-bold ${data?.atRiskCount > 0 ? "text-red-600" : "text-green-600"}`}>{data?.atRiskCount || 0}</p><p className="text-xs text-muted-foreground">At Risk ({">"}80% utilization)</p></div>
        </div>
      )}
      <ExportButtons data={data?.admissions || []} filename="deposit_status" title="Active Admission Deposit Status" />
      <ReportTable data={data?.admissions || []} columns={[
        { key: "patient_name", label: "Patient", sub: "mrn" },
        { key: "admission_date", label: "Admitted", fmt: fmtDate },
        { key: "total_deposit", label: "Total Deposit", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "running_bill", label: "Running Bill", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "deposit_balance", label: "Balance", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "utilizationPercent", label: "Utilization", align: "right", fmt: (v: any) => `${v}%` },
        { key: "isAtRisk", label: "Risk", fmt: (v: any) => v ? "AT RISK" : "OK" },
      ]} loading={isLoading} emptyText="No active admissions" />
    </div>
  );
}

function AdvanceDepositLedger({ admissionId }: { admissionId: string }) {
  const id = parseInt(admissionId) || 0;
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-deposit-ledger", id],
    queryFn: () => apiFetch(`/financial-reports/advance-deposit-ledger/${id}`),
    enabled: id > 0,
  });
  if (!id) return <p className="text-center text-sm text-muted-foreground py-8">Enter an Admission ID to view the deposit ledger</p>;
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      {data?.admission && (
        <div className="bg-muted/30 rounded p-3 text-sm">
          <strong>{data.admission.patient_name}</strong> (MRN: {data.admission.mrn}) - Admission #{data.admission.id}
        </div>
      )}
      <ExportButtons data={data?.transactions || []} filename={`deposit_ledger_${id}`} title={`Advance Deposit Ledger - Admission ${id}`} />
      <ReportTable data={data?.transactions || []} columns={[
        { key: "created_at", label: "Date", fmt: (v: string) => v ? format(new Date(v), "MMM d, h:mm a") : "-" },
        { key: "entry_type", label: "Type" },
        { key: "description", label: "Description" },
        { key: "amount", label: "Amount", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "running_balance", label: "Balance", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
      ]} loading={isLoading} emptyText="No transactions found" />
    </div>
  );
}

function RunningBillSummary() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-running-bill"],
    queryFn: () => apiFetch("/financial-reports/running-bill-summary"),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;
  if (isLoading) return <LoadingState />;

  const admissions = data?.admissions || [];
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{admissions.length} admitted patients with running bills</p>
      {admissions.map((adm: any) => (
        <Card key={adm.admissionId}>
          <CardHeader className="py-3 px-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold">{adm.patientName} <span className="text-muted-foreground font-normal">({adm.mrn})</span></p>
                <p className="text-xs text-muted-foreground">Admitted: {fmtDate(adm.admissionDate)}</p>
              </div>
              <p className="text-lg font-bold">{fmtCurrency(adm.grandTotal)}</p>
            </div>
          </CardHeader>
          <CardContent className="px-4 pb-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              {adm.categories.map((cat: any, i: number) => (
                <div key={i} className="bg-muted/30 rounded p-2 text-center">
                  <p className="text-sm font-bold">{fmtCurrency(cat.total)}</p>
                  <p className="text-[10px] text-muted-foreground">{cat.chargeCategory} ({cat.itemCount})</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ))}
      {admissions.length === 0 && <p className="text-center text-sm text-muted-foreground py-8">No running bills</p>}
    </div>
  );
}

function DischargePending() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-discharge-pending"],
    queryFn: () => apiFetch("/financial-reports/discharge-pending"),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      <ExportButtons data={data?.patients || []} filename="discharge_pending" title="Discharge Pending (Financial Hold)" />
      <ReportTable data={data?.patients || []} columns={[
        { key: "patient_name", label: "Patient", sub: "mrn" },
        { key: "doctor_name", label: "Doctor" },
        { key: "admission_date", label: "Admitted", fmt: fmtDate },
        { key: "total_bill", label: "Total Bill", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "deposit_balance", label: "Deposit Balance", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "shortfall", label: "Shortfall", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
      ]} loading={isLoading} emptyText="No patients pending financial clearance" />
    </div>
  );
}

function OpdReports() {
  const [report, setReport] = useState("appointment-payment");
  const [dateFrom, setDateFrom] = useState(today());
  const [dateTo, setDateTo] = useState(today());

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)}>
          <option value="appointment-payment">Appointment Payment Status</option>
          <option value="opd-revenue">OPD Revenue Report</option>
        </select>
        <DateRangeFilter from={dateFrom} to={dateTo} onFromChange={setDateFrom} onToChange={setDateTo} />
      </div>
      {report === "appointment-payment" && <AppointmentPaymentStatus from={dateFrom} to={dateTo} />}
      {report === "opd-revenue" && <OpdRevenueReport from={dateFrom} to={dateTo} />}
    </div>
  );
}

function AppointmentPaymentStatus({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-apt-payment", from, to],
    queryFn: () => apiFetch(`/financial-reports/appointment-payment-status?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  const summary = data?.summary || {};
  return (
    <div className="space-y-4">
      {!isLoading && (
        <div className="grid grid-cols-4 gap-3">
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-xl font-bold">{summary.total_appointments || 0}</p><p className="text-xs text-muted-foreground">Total Appointments</p></div>
          <div className="bg-green-50 rounded p-3 text-center"><p className="text-xl font-bold text-green-700">{summary.confirmed_paid || 0}</p><p className="text-xs text-muted-foreground">Confirmed (Paid)</p></div>
          <div className="bg-amber-50 rounded p-3 text-center"><p className="text-xl font-bold text-amber-600">{summary.payment_pending || 0}</p><p className="text-xs text-muted-foreground">Payment Pending</p></div>
          <div className="bg-red-50 rounded p-3 text-center"><p className="text-xl font-bold text-red-600">{summary.overdue || 0}</p><p className="text-xs text-muted-foreground">Overdue ({">"}24h)</p></div>
        </div>
      )}
      <ExportButtons data={data?.appointments || []} filename="appointment_payment_status" title="Appointment Payment Status" />
      <ReportTable data={data?.appointments || []} columns={[
        { key: "patient_name", label: "Patient", sub: "mrn" },
        { key: "doctor_name", label: "Doctor" },
        { key: "appointment_date", label: "Date", fmt: fmtDate },
        { key: "apt_status", label: "Apt Status" },
        { key: "payment_status", label: "Payment Status" },
        { key: "bill_amount", label: "Bill", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "amount_paid", label: "Paid", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "balance_due", label: "Due", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
      ]} loading={isLoading} />
    </div>
  );
}

function OpdRevenueReport({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-opd-revenue", from, to],
    queryFn: () => apiFetch(`/financial-reports/opd-revenue?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div>
          <h3 className="text-sm font-semibold mb-2">By Doctor</h3>
          <ExportButtons data={data?.byDoctor || []} filename="opd_revenue_doctor" title="OPD Revenue by Doctor" />
          <ReportTable data={data?.byDoctor || []} columns={[
            { key: "doctor_name", label: "Doctor" },
            { key: "department_name", label: "Department" },
            { key: "bill_count", label: "Bills", align: "right" },
            { key: "total_revenue", label: "Revenue", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
            { key: "total_collected", label: "Collected", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
          ]} loading={isLoading} />
        </div>
        <div>
          <h3 className="text-sm font-semibold mb-2">By Department</h3>
          <ExportButtons data={data?.byDepartment || []} filename="opd_revenue_dept" title="OPD Revenue by Department" />
          <ReportTable data={data?.byDepartment || []} columns={[
            { key: "department_name", label: "Department" },
            { key: "bill_count", label: "Bills", align: "right" },
            { key: "total_revenue", label: "Revenue", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
            { key: "total_collected", label: "Collected", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
          ]} loading={isLoading} />
        </div>
      </div>
    </div>
  );
}

function LabRadReports() {
  const [report, setReport] = useState("lab-payment");
  const [dateFrom, setDateFrom] = useState(daysAgo(30));
  const [dateTo, setDateTo] = useState(today());

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)}>
          <option value="lab-payment">Lab Order Payment Status</option>
          <option value="radiology-payment">Radiology Order Payment Status</option>
        </select>
        <DateRangeFilter from={dateFrom} to={dateTo} onFromChange={setDateFrom} onToChange={setDateTo} />
      </div>
      {report === "lab-payment" && <LabPaymentStatus from={dateFrom} to={dateTo} />}
      {report === "radiology-payment" && <RadiologyPaymentStatus from={dateFrom} to={dateTo} />}
    </div>
  );
}

function PipelineChart({ data, stages }: { data: Record<string, number>; stages: { key: string; label: string; color: string }[] }) {
  const maxVal = Math.max(1, ...stages.map(s => data[s.key] || 0));
  return (
    <div className="flex items-end gap-4 h-40 py-4">
      {stages.map((s) => {
        const val = data[s.key] || 0;
        const h = (val / maxVal) * 100;
        return (
          <div key={s.key} className="flex-1 flex flex-col items-center gap-1">
            <span className="text-sm font-bold">{val}</span>
            <div className="w-full rounded-t" style={{ height: `${Math.max(4, h)}%`, backgroundColor: s.color }} />
            <span className="text-[10px] text-muted-foreground text-center">{s.label}</span>
          </div>
        );
      })}
    </div>
  );
}

function LabPaymentStatus({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-lab-payment", from, to],
    queryFn: () => apiFetch(`/financial-reports/lab-order-payment-status?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;
  if (isLoading) return <LoadingState />;

  const summary = data?.summary || {};
  return (
    <div className="space-y-4">
      <PipelineChart data={summary} stages={[
        { key: "prescribed", label: "Prescribed", color: "#94a3b8" },
        { key: "paid", label: "Paid", color: "#3b82f6" },
        { key: "sample_collected", label: "Sample Collected", color: "#f59e0b" },
        { key: "reported", label: "Reported", color: "#10b981" },
      ]} />
      <ExportButtons data={data?.orders || []} filename="lab_order_payment" title="Lab Order Payment Status" />
      <ReportTable data={data?.orders || []} columns={[
        { key: "order_number", label: "Order #" },
        { key: "patient_name", label: "Patient", sub: "mrn" },
        { key: "pipeline_stage", label: "Stage" },
        { key: "payment_status", label: "Payment" },
        { key: "bill_amount", label: "Bill", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "amount_paid", label: "Paid", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "created_at", label: "Date", fmt: fmtDate },
      ]} emptyText="No lab orders in this period" />
    </div>
  );
}

function RadiologyPaymentStatus({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-rad-payment", from, to],
    queryFn: () => apiFetch(`/financial-reports/radiology-order-payment-status?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;
  if (isLoading) return <LoadingState />;

  const summary = data?.summary || {};
  return (
    <div className="space-y-4">
      <PipelineChart data={summary} stages={[
        { key: "prescribed", label: "Prescribed", color: "#94a3b8" },
        { key: "paid", label: "Paid", color: "#3b82f6" },
        { key: "performed", label: "Performed", color: "#f59e0b" },
        { key: "reported", label: "Reported", color: "#10b981" },
      ]} />
      <ExportButtons data={data?.orders || []} filename="radiology_order_payment" title="Radiology Order Payment Status" />
      <ReportTable data={data?.orders || []} columns={[
        { key: "order_number", label: "Order #" },
        { key: "patient_name", label: "Patient", sub: "mrn" },
        { key: "investigations", label: "Investigations", fmt: (v: any) => Array.isArray(v) ? v.map((i: any) => i.name || i).join(", ").substring(0, 60) : (v || "-") },
        { key: "pipeline_stage", label: "Stage" },
        { key: "payment_status", label: "Payment" },
        { key: "bill_amount", label: "Bill", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "amount_paid", label: "Paid", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "created_at", label: "Date", fmt: fmtDate },
      ]} emptyText="No radiology orders in this period" />
    </div>
  );
}

function FinancialSummaryReports() {
  const [report, setReport] = useState("revenue-department");
  const [dateFrom, setDateFrom] = useState(daysAgo(30));
  const [dateTo, setDateTo] = useState(today());

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)}>
          <option value="revenue-department">Revenue by Department</option>
          <option value="revenue-payment-mode">Revenue by Payment Mode</option>
          <option value="monthly-trend">Monthly Revenue Trend</option>
          <option value="concession-waiver">Concession & Waiver Report</option>
          <option value="refund-report">Refund Report</option>
          <option value="outstanding-dues">Outstanding Dues</option>
          <option value="gst-collection">GST Collection Report</option>
        </select>
        {report !== "monthly-trend" && (
          <DateRangeFilter from={dateFrom} to={dateTo} onFromChange={setDateFrom} onToChange={setDateTo} />
        )}
      </div>
      {report === "revenue-department" && <RevenueDepartment from={dateFrom} to={dateTo} />}
      {report === "revenue-payment-mode" && <RevenuePaymentMode from={dateFrom} to={dateTo} />}
      {report === "monthly-trend" && <MonthlyRevenueTrend />}
      {report === "concession-waiver" && <ConcessionWaiverReport from={dateFrom} to={dateTo} />}
      {report === "refund-report" && <RefundReport from={dateFrom} to={dateTo} />}
      {report === "outstanding-dues" && <OutstandingDuesReport />}
      {report === "gst-collection" && <GstCollectionReport from={dateFrom} to={dateTo} />}
    </div>
  );
}

function RevenueDepartment({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-rev-dept", from, to],
    queryFn: () => apiFetch(`/financial-reports/revenue-by-department?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;
  if (isLoading) return <LoadingState />;

  const depts = (data?.departments || []).map((d: any, i: number) => ({
    name: d.department,
    revenue: Number(d.revenue),
    collected: Number(d.collected),
    fill: CHART_COLORS[i % CHART_COLORS.length],
  }));

  return (
    <div className="space-y-4">
      {depts.length > 0 && (
        <Card>
          <CardContent className="pt-4">
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={depts} margin={{ top: 5, right: 15, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="name" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v) => fmtCurrency(v)} />
                  <RechartsTooltip contentStyle={tooltipStyle} formatter={(v: number) => fmtCurrency(v)} />
                  <Legend wrapperStyle={{ fontSize: "10px" }} />
                  <Bar dataKey="revenue" name="Revenue" fill="#6366f1" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="collected" name="Collected" fill="#10b981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      )}
      <ExportButtons data={data?.departments || []} filename="revenue_by_department" title="Revenue by Department" />
      <ReportTable data={data?.departments || []} columns={[
        { key: "department", label: "Department" },
        { key: "bill_count", label: "Bills", align: "right" },
        { key: "revenue", label: "Revenue", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "collected", label: "Collected", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
      ]} />
    </div>
  );
}

function RevenuePaymentMode({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-rev-mode", from, to],
    queryFn: () => apiFetch(`/financial-reports/revenue-by-payment-mode?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;
  if (isLoading) return <LoadingState />;

  const modes = (data?.modes || []).map((m: any, i: number) => ({
    name: m.payment_mode,
    value: Number(m.total_amount),
    fill: CHART_COLORS[i % CHART_COLORS.length],
  }));

  return (
    <div className="space-y-4">
      {modes.length > 0 && (
        <Card>
          <CardContent className="pt-4">
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={modes} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={100} label={({ name, percent }: any) => `${name} (${(percent * 100).toFixed(0)}%)`}>
                    {modes.map((m: any, i: number) => <Cell key={i} fill={m.fill} />)}
                  </Pie>
                  <RechartsTooltip contentStyle={tooltipStyle} formatter={(v: number) => fmtCurrency(v)} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      )}
      <ExportButtons data={data?.modes || []} filename="revenue_by_payment_mode" title="Revenue by Payment Mode" />
      <ReportTable data={data?.modes || []} columns={[
        { key: "payment_mode", label: "Payment Mode" },
        { key: "txn_count", label: "Transactions", align: "right" },
        { key: "total_amount", label: "Amount", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
      ]} />
    </div>
  );
}

function MonthlyRevenueTrend() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-monthly-trend"],
    queryFn: () => apiFetch("/financial-reports/monthly-revenue-trend?months=12"),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;
  if (isLoading) return <LoadingState />;

  const trend = (data?.trend || []).map((t: any) => ({
    month: t.month ? format(new Date(t.month), "MMM yy") : "",
    revenue: Number(t.revenue),
    collected: Number(t.collected),
  }));

  return (
    <div className="space-y-4">
      {trend.length > 0 && (
        <Card>
          <CardContent className="pt-4">
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trend} margin={{ top: 5, right: 15, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="month" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v) => fmtCurrency(v)} />
                  <RechartsTooltip contentStyle={tooltipStyle} formatter={(v: number) => fmtCurrency(v)} />
                  <Legend wrapperStyle={{ fontSize: "10px" }} />
                  <Line type="monotone" dataKey="revenue" name="Revenue" stroke="#6366f1" strokeWidth={2} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="collected" name="Collected" stroke="#10b981" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      )}
      <ExportButtons data={trend} filename="monthly_revenue_trend" title="Monthly Revenue Trend" />
      <ReportTable data={trend} columns={[
        { key: "month", label: "Month" },
        { key: "revenue", label: "Revenue", align: "right", fmt: (v: any) => fmtCurrency(v) },
        { key: "collected", label: "Collected", align: "right", fmt: (v: any) => fmtCurrency(v) },
      ]} />
    </div>
  );
}

function ConcessionWaiverReport({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-concession", from, to],
    queryFn: () => apiFetch(`/financial-reports/concession-waiver?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      {!isLoading && (
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-amber-50 rounded p-3 text-center"><p className="text-xl font-bold text-amber-600">{fmtCurrency(data?.totalConcession || 0)}</p><p className="text-xs text-muted-foreground">Total Concessions</p></div>
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-xl font-bold">{data?.count || 0}</p><p className="text-xs text-muted-foreground">Bills with Concessions</p></div>
        </div>
      )}
      <ExportButtons data={data?.concessions || []} filename="concession_waiver" title="Concession & Waiver Report" />
      <ReportTable data={data?.concessions || []} columns={[
        { key: "bill_number", label: "Bill #" },
        { key: "bill_date", label: "Date", fmt: fmtDate },
        { key: "patient_name", label: "Patient", sub: "mrn" },
        { key: "department", label: "Department" },
        { key: "concession_amount", label: "Amount", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "concession_reason", label: "Reason" },
        { key: "concession_status", label: "Status" },
        { key: "approved_by", label: "Approved By" },
      ]} loading={isLoading} />
    </div>
  );
}

function RefundReport({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-refund", from, to],
    queryFn: () => apiFetch(`/financial-reports/refund-report?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  const byStatus = data?.byStatus || {};
  return (
    <div className="space-y-3">
      {!isLoading && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-xl font-bold">{fmtCurrency(data?.totalRefunds || 0)}</p><p className="text-xs text-muted-foreground">Total Refunds</p></div>
          {Object.entries(byStatus).map(([status, amount]: any) => (
            <div key={status} className="bg-muted/30 rounded p-3 text-center"><p className="text-lg font-bold">{fmtCurrency(amount)}</p><p className="text-xs text-muted-foreground capitalize">{status}</p></div>
          ))}
        </div>
      )}
      <ExportButtons data={data?.refunds || []} filename="refund_report" title="Refund Report" />
      <ReportTable data={data?.refunds || []} columns={[
        { key: "patient_name", label: "Patient", sub: "mrn" },
        { key: "refund_amount", label: "Amount", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "refund_mode", label: "Mode" },
        { key: "status", label: "Status" },
        { key: "reason", label: "Reason" },
        { key: "created_at", label: "Requested", fmt: fmtDate },
        { key: "processed_at", label: "Processed", fmt: fmtDate },
      ]} loading={isLoading} emptyText="No refunds in this period" />
    </div>
  );
}

function OutstandingDuesReport() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-outstanding"],
    queryFn: () => apiFetch("/financial-reports/outstanding-dues"),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      {!isLoading && (
        <div className="bg-red-50 border border-red-200 rounded p-3 text-center">
          <p className="text-xl font-bold text-red-600">{fmtCurrency(data?.totalOutstanding || 0)}</p>
          <p className="text-xs text-muted-foreground">{data?.count || 0} bills with outstanding dues</p>
        </div>
      )}
      <ExportButtons data={data?.outstanding || []} filename="outstanding_dues" title="Outstanding Dues Report" />
      <ReportTable data={data?.outstanding || []} columns={[
        { key: "bill_number", label: "Bill #" },
        { key: "bill_date", label: "Date", fmt: fmtDate },
        { key: "patient_name", label: "Patient", sub: "mrn" },
        { key: "bill_type", label: "Purpose", fmt: (v: any) => formatBillPurpose(v) },
        { key: "patient_category", label: "Category" },
        { key: "net_amount", label: "Net", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "amount_paid", label: "Paid", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "balance_due", label: "Due", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "payment_status", label: "Status" },
      ]} loading={isLoading} emptyText="No outstanding dues" />
    </div>
  );
}

function GstCollectionReport({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-gst", from, to],
    queryFn: () => apiFetch(`/financial-reports/gst-collection?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      {!isLoading && (
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-xl font-bold">{fmtCurrency(data?.totalTaxable || 0)}</p><p className="text-xs text-muted-foreground">Total Taxable</p></div>
          <div className="bg-blue-50 rounded p-3 text-center"><p className="text-xl font-bold text-blue-700">{fmtCurrency(data?.totalGst || 0)}</p><p className="text-xs text-muted-foreground">Total GST Collected</p></div>
        </div>
      )}
      <ExportButtons data={data?.bills || []} filename="gst_collection" title="GST Collection Report" />
      <ReportTable data={data?.bills || []} columns={[
        { key: "bill_number", label: "Bill #" },
        { key: "bill_date", label: "Date", fmt: fmtDate },
        { key: "patient_name", label: "Patient" },
        { key: "bill_type", label: "Purpose", fmt: (v: any) => formatBillPurpose(v) },
        { key: "taxable_amount", label: "Taxable", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "gst_amount", label: "GST", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
        { key: "net_amount", label: "Net", align: "right", fmt: (v: any) => fmtCurrency(Number(v)) },
      ]} loading={isLoading} emptyText="No GST collections in this period" />
    </div>
  );
}

function ReportScheduling() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState({ reportType: "", reportName: "", frequency: "daily", recipientEmails: "" });

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["fin-schedules"],
    queryFn: () => apiFetch("/financial-reports/schedules"),
  });

  const createMut = useMutation({
    mutationFn: (body: any) => apiPost("/financial-reports/schedules", body),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["fin-schedules"] }); setShowForm(false); setFormData({ reportType: "", reportName: "", frequency: "daily", recipientEmails: "" }); },
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) => apiDelete(`/financial-reports/schedules/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["fin-schedules"] }),
  });

  const toggleMut = useMutation({
    mutationFn: ({ id, isActive }: { id: number; isActive: boolean }) => apiPut(`/financial-reports/schedules/${id}`, { isActive }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["fin-schedules"] }),
  });

  const REPORT_OPTIONS = [
    { value: "daily-collection", label: "Daily Collection Report" },
    { value: "daily-cash-register", label: "Daily Cash Register" },
    { value: "ipd-advance-register", label: "IPD Advance Register" },
    { value: "discharge-settlement", label: "Discharge Settlement Report" },
    { value: "pending-payments", label: "Pending Payment Report" },
    { value: "active-deposit-status", label: "Active Deposit Status" },
    { value: "running-bill-summary", label: "Running Bill Summary" },
    { value: "discharge-pending", label: "Discharge Pending" },
    { value: "appointment-payment-status", label: "Appointment Payment Status" },
    { value: "opd-revenue", label: "OPD Revenue Report" },
    { value: "lab-order-payment-status", label: "Lab Order Payment Status" },
    { value: "radiology-order-payment-status", label: "Radiology Order Payment Status" },
    { value: "revenue-by-department", label: "Revenue by Department" },
    { value: "revenue-by-payment-mode", label: "Revenue by Payment Mode" },
    { value: "monthly-revenue-trend", label: "Monthly Revenue Trend" },
    { value: "concession-waiver", label: "Concession & Waiver Report" },
    { value: "refund-report", label: "Refund Report" },
    { value: "outstanding-dues", label: "Outstanding Dues" },
    { value: "gst-collection", label: "GST Collection Report" },
    { value: "dashboard-kpis", label: "Management Dashboard KPIs" },
  ];

  if (isError) return <ErrorPanel message="Failed to load schedules" onRetry={() => refetch()} />;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Schedule reports to be auto-emailed to billing managers and CFO</p>
        <Button size="sm" onClick={() => setShowForm(!showForm)}><Plus className="h-3 w-3 mr-1" />New Schedule</Button>
      </div>

      {showForm && (
        <Card>
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Report</Label>
                <select className="border rounded-md px-2 py-1.5 text-sm bg-background w-full mt-1"
                  value={formData.reportType}
                  onChange={e => {
                    const opt = REPORT_OPTIONS.find(o => o.value === e.target.value);
                    setFormData({ ...formData, reportType: e.target.value, reportName: opt?.label || "" });
                  }}>
                  <option value="">Select report...</option>
                  {REPORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
              <div>
                <Label className="text-xs">Frequency</Label>
                <select className="border rounded-md px-2 py-1.5 text-sm bg-background w-full mt-1"
                  value={formData.frequency}
                  onChange={e => setFormData({ ...formData, frequency: e.target.value })}>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </div>
            </div>
            <div>
              <Label className="text-xs">Recipient Emails (comma-separated)</Label>
              <Input className="mt-1 text-sm" placeholder="billing@hospital.com, cfo@hospital.com"
                value={formData.recipientEmails}
                onChange={e => setFormData({ ...formData, recipientEmails: e.target.value })} />
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={!formData.reportType || !formData.recipientEmails || createMut.isPending}
                onClick={() => createMut.mutate({
                  reportType: formData.reportType,
                  reportName: formData.reportName,
                  frequency: formData.frequency,
                  recipientEmails: formData.recipientEmails.split(",").map(e => e.trim()).filter(Boolean),
                })}>
                {createMut.isPending ? "Creating..." : "Create Schedule"}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {isLoading ? <LoadingState /> : (
        <div className="space-y-2">
          {(data?.schedules || []).length === 0 && !showForm && (
            <p className="text-center text-sm text-muted-foreground py-8">No report schedules configured. Click "New Schedule" to create one.</p>
          )}
          {(data?.schedules || []).map((s: any) => (
            <Card key={s.id}>
              <CardContent className="py-3 px-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Mail className={`h-4 w-4 ${s.is_active ? "text-primary" : "text-muted-foreground"}`} />
                    <div>
                      <p className="text-sm font-medium">{s.report_name}</p>
                      <p className="text-xs text-muted-foreground">
                        {s.frequency} | {(s.recipient_emails || []).join(", ")}
                        {s.next_due_at && ` | Next: ${new Date(s.next_due_at).toLocaleDateString()}`}
                        {s.next_due_at && new Date(s.next_due_at) <= new Date() && <span className="text-amber-600 font-medium ml-1">(Due)</span>}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button variant="ghost" size="sm"
                      onClick={() => toggleMut.mutate({ id: s.id, isActive: !s.is_active })}>
                      {s.is_active ? "Disable" : "Enable"}
                    </Button>
                    <Button variant="ghost" size="sm" className="text-red-600 hover:text-red-700"
                      onClick={() => deleteMut.mutate(s.id)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
