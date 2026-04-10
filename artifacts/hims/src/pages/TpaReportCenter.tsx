import { useState, useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  RefreshCw, TrendingUp, TrendingDown, IndianRupee, FileText, Clock,
  AlertTriangle, Shield, BarChart3, ArrowRight, Calendar
} from "lucide-react";
import { format } from "date-fns";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip,
  ResponsiveContainer, LineChart, Line, PieChart, Pie, Cell, Legend
} from "recharts";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
async function apiFetch(url: string) {
  const r = await fetch(`${API}${url}`, { headers: headers() });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

const REFRESH_INTERVAL = 15 * 60 * 1000;

const PAYER_COLORS: Record<string, string> = {
  tpa: "#6366f1",
  cghs: "#f59e0b",
  pmjay: "#10b981",
  corporate: "#3b82f6",
  "self-pay": "#8b5cf6",
  insurance: "#ec4899",
};

const AGING_COLORS = ["#10b981", "#3b82f6", "#f59e0b", "#f97316", "#ef4444"];
const AGING_LABELS = ["0-30 days", "31-60 days", "61-90 days", "91-180 days", ">180 days"];

function fmtCurrency(v: number) {
  if (v >= 10000000) return `₹${(v / 10000000).toFixed(2)} Cr`;
  if (v >= 100000) return `₹${(v / 100000).toFixed(2)} L`;
  if (v >= 1000) return `₹${(v / 1000).toFixed(1)} K`;
  return `₹${v.toLocaleString("en-IN")}`;
}

function fmtNumber(v: number) {
  return v.toLocaleString("en-IN");
}

type SubTab = "management";

export default function TpaReportCenter() {
  const [sub] = useState<SubTab>("management");

  return (
    <div className="p-6 space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">TPA Report Center</h1>
      <div className="flex gap-1 border-b overflow-x-auto">
        <button
          className="px-3 py-2 text-sm whitespace-nowrap border-b-2 border-primary text-primary font-medium"
        >
          Management Dashboard
        </button>
      </div>
      {sub === "management" && <ManagementDashboard />}
    </div>
  );
}

const DRILLDOWN_ROUTES: Record<string, string> = {
  "outstanding-aging": "/accounts-receivable",
  "settlement-stats": "/claim-submission",
  "claim-tat": "/claim-submission",
  "denial-rate": "/claim-submission",
  "preauth-pending": "/pre-auth",
  "scheme-revenue": "/accounts-receivable",
};

function ManagementDashboard() {
  const [, navigate] = useLocation();
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [tpaId, setTpaId] = useState<string>("");
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());

  const effectiveTpaId = tpaId && tpaId !== "all" ? tpaId : "";

  const queryParams = useMemo(() => {
    const params = new URLSearchParams();
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    if (effectiveTpaId) params.set("tpaId", effectiveTpaId);
    return params.toString();
  }, [dateFrom, dateTo, effectiveTpaId]);

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["tpa-report-dashboard", queryParams],
    queryFn: async () => {
      const result = await apiFetch(`/tpa-reports/dashboard${queryParams ? `?${queryParams}` : ""}`);
      setLastUpdated(new Date());
      return result;
    },
    refetchInterval: REFRESH_INTERVAL,
  });

  const { data: tpaList } = useQuery({
    queryKey: ["tpa-master-list"],
    queryFn: () => apiFetch("/tpa/master"),
  });

  const handleManualRefresh = useCallback(() => { refetch(); }, [refetch]);

  const kpis = data?.kpis;
  const charts = data?.charts;

  const handleDrillDown = useCallback((target: string, filters?: Record<string, string>) => {
    const route = DRILLDOWN_ROUTES[target];
    if (!route) return;
    const params = new URLSearchParams();
    if (filters) {
      Object.entries(filters).forEach(([k, v]) => params.set(k, v));
    }
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    if (effectiveTpaId) params.set("tpaId", effectiveTpaId);
    params.set("tab", target);
    const qs = params.toString();
    navigate(`${route}${qs ? `?${qs}` : ""}`);
  }, [dateFrom, dateTo, effectiveTpaId, navigate]);

  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <AlertTriangle className="h-10 w-10 text-red-500 mb-3" />
        <p className="text-sm text-muted-foreground mb-4">Failed to load management dashboard</p>
        <Button onClick={handleManualRefresh} variant="outline" size="sm">
          <RefreshCw className="h-4 w-4 mr-2" /> Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-1.5">
            <Calendar className="h-4 w-4 text-muted-foreground" />
            <Input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="h-8 w-36 text-xs"
              placeholder="From"
            />
            <span className="text-xs text-muted-foreground">to</span>
            <Input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="h-8 w-36 text-xs"
              placeholder="To"
            />
          </div>
          <Select value={tpaId} onValueChange={setTpaId}>
            <SelectTrigger className="h-8 w-48 text-xs">
              <SelectValue placeholder="All TPAs" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All TPAs</SelectItem>
              {(tpaList?.data || tpaList || []).map((t: any) => (
                <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {(dateFrom || dateTo || tpaId) && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              onClick={() => { setDateFrom(""); setDateTo(""); setTpaId(""); }}
            >
              Clear Filters
            </Button>
          )}
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">
            Last updated: {format(lastUpdated, "h:mm a")}
          </span>
          <Button variant="outline" size="sm" className="h-8" onClick={handleManualRefresh} disabled={isFetching}>
            <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${isFetching ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-5">
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
            {Array.from({ length: 7 }).map((_, i) => <Skeleton key={i} className="h-28" />)}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-80" />)}
          </div>
        </div>
      ) : (
        <>
          <KpiCards kpis={kpis} onDrillDown={handleDrillDown} />
          <ChartGrid charts={charts} onDrillDown={handleDrillDown} />
        </>
      )}
    </div>
  );
}

function KpiCards({ kpis, onDrillDown }: { kpis: any; onDrillDown: (t: string, f?: Record<string, string>) => void }) {
  if (!kpis) return null;
  const momPercent = kpis.outstandingMomPercent || 0;
  const momUp = momPercent > 0;
  const overdue90 = kpis.overdue90Days || 0;
  const denialRate = kpis.denialRate || 0;

  return (
    <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
      <KpiCard
        title="Total TPA Outstanding"
        value={fmtCurrency(kpis.totalOutstanding || 0)}
        sub={
          <span className={`flex items-center text-[10px] font-medium ${momUp ? "text-red-600" : "text-green-600"}`}>
            {momUp ? <TrendingUp className="h-3 w-3 mr-0.5" /> : <TrendingDown className="h-3 w-3 mr-0.5" />}
            {Math.abs(momPercent)}% MoM
          </span>
        }
        icon={<IndianRupee className="h-4 w-4" />}
        onClick={() => onDrillDown("outstanding-aging")}
      />
      <KpiCard
        title="Claims Submitted (Month)"
        value={fmtCurrency(kpis.monthClaimsAmount || 0)}
        sub={<span className="text-[10px] text-muted-foreground">{fmtNumber(kpis.monthClaimsSubmitted)} claims</span>}
        icon={<FileText className="h-4 w-4" />}
        onClick={() => onDrillDown("settlement-stats")}
      />
      <KpiCard
        title="Settlements Received (Month)"
        value={fmtCurrency(kpis.monthSettlementAmount || 0)}
        sub={<span className="text-[10px] text-muted-foreground">{fmtNumber(kpis.monthSettlements)} settled</span>}
        icon={<IndianRupee className="h-4 w-4" />}
        onClick={() => onDrillDown("settlement-stats")}
      />
      <KpiCard
        title="Overdue >90 Days"
        value={fmtCurrency(kpis.overdue90Amount || 0)}
        sub={<span className="text-[10px] text-muted-foreground">{fmtNumber(overdue90)} claims</span>}
        icon={<AlertTriangle className="h-4 w-4" />}
        highlight={overdue90 > 0 ? "red" : undefined}
        onClick={() => onDrillDown("outstanding-aging", { bucket: "91-180" })}
      />
      <KpiCard
        title="Avg Settlement TAT"
        value={`${kpis.avgSettlementTatDays || 0} days`}
        icon={<Clock className="h-4 w-4" />}
        onClick={() => onDrillDown("claim-tat")}
      />
      <KpiCard
        title="Denial Rate"
        value={`${denialRate}%`}
        icon={<BarChart3 className="h-4 w-4" />}
        highlight={denialRate > 5 ? "red" : undefined}
        onClick={() => onDrillDown("denial-rate")}
      />
      <KpiCard
        title="Open Pre-Auths"
        value={fmtNumber(kpis.openPreauths || 0)}
        sub={<span className="text-[10px] text-muted-foreground">pending response</span>}
        icon={<Shield className="h-4 w-4" />}
        onClick={() => onDrillDown("preauth-pending")}
      />
    </div>
  );
}

function KpiCard({
  title, value, sub, icon, highlight, onClick
}: {
  title: string; value: string; sub?: React.ReactNode; icon: React.ReactNode;
  highlight?: "red"; onClick?: () => void;
}) {
  return (
    <Card
      className={`cursor-pointer transition-shadow hover:shadow-md group ${
        highlight === "red" ? "border-red-300 bg-red-50/50" : ""
      }`}
      onClick={onClick}
    >
      <CardContent className="p-3">
        <div className="flex items-center justify-between mb-2">
          <span className={`${highlight === "red" ? "text-red-600" : "text-muted-foreground"}`}>
            {icon}
          </span>
          <ArrowRight className="h-3 w-3 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
        </div>
        <p className={`text-lg font-bold leading-tight ${highlight === "red" ? "text-red-700" : ""}`}>{value}</p>
        <p className="text-[10px] text-muted-foreground mt-0.5 leading-tight truncate">{title}</p>
        {sub && <div className="mt-1">{sub}</div>}
      </CardContent>
    </Card>
  );
}

function ChartGrid({ charts, onDrillDown }: { charts: any; onDrillDown: (t: string, f?: Record<string, string>) => void }) {
  if (!charts) return null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <RevenueByPayerChart data={charts.monthlyRevenueByPayer} onDrillDown={onDrillDown} />
      <TpaOutstandingChart data={charts.tpaOutstandingTop10} onDrillDown={onDrillDown} />
      <SettlementTrendChart data={charts.claimSettlementTrend} onDrillDown={onDrillDown} />
      <AgingDonutChart data={charts.agingDonut} onDrillDown={onDrillDown} />
      <DenialByTpaChart data={charts.denialRateByTpa} onDrillDown={onDrillDown} />
    </div>
  );
}

const tooltipStyle = {
  backgroundColor: "hsl(var(--card))",
  borderColor: "hsl(var(--border))",
  borderRadius: "8px",
  fontSize: "11px",
};

function RevenueByPayerChart({ data, onDrillDown }: { data: any[]; onDrillDown: (t: string, f?: Record<string, string>) => void }) {
  const chartData = useMemo(() => {
    if (!data?.length) return [];
    const grouped: Record<string, { month: string; _ts: number; [key: string]: any }> = {};
    data.forEach((row: any) => {
      const ts = new Date(row.month).getTime();
      const label = format(new Date(row.month), "MMM yy");
      if (!grouped[label]) grouped[label] = { month: label, _ts: ts };
      grouped[label][row.payer_type || "other"] = Number(row.revenue || 0);
    });
    return Object.values(grouped).sort((a, b) => a._ts - b._ts);
  }, [data]);

  const payerTypes = useMemo(() => {
    if (!data?.length) return [];
    return [...new Set(data.map((r: any) => r.payer_type || "other"))];
  }, [data]);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold">Monthly Revenue by Payer Type</CardTitle>
      </CardHeader>
      <CardContent>
        {chartData.length === 0 ? (
          <EmptyChart />
        ) : (
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 5, right: 5, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                <XAxis dataKey="month" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v) => fmtCurrency(v)} />
                <RechartsTooltip contentStyle={tooltipStyle} formatter={(v: number) => fmtCurrency(v)} />
                <Legend wrapperStyle={{ fontSize: "10px" }} />
                {payerTypes.map((pt) => (
                  <Bar
                    key={pt}
                    dataKey={pt}
                    stackId="a"
                    fill={PAYER_COLORS[pt] || "#94a3b8"}
                    name={pt.toUpperCase()}
                    cursor="pointer"
                    onClick={(barData: any) => onDrillDown("scheme-revenue", { scheme: pt })}
                  />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TpaOutstandingChart({ data, onDrillDown }: { data: any[]; onDrillDown: (t: string, f?: Record<string, string>) => void }) {
  const chartData = useMemo(() => {
    if (!data?.length) return [];
    return data.map((r: any) => ({
      name: r.tpa_name || "Unknown",
      outstanding: Number(r.outstanding || 0),
    }));
  }, [data]);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold">TPA-wise Outstanding (Top 10)</CardTitle>
      </CardHeader>
      <CardContent>
        {chartData.length === 0 ? (
          <EmptyChart />
        ) : (
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} layout="vertical" margin={{ top: 5, right: 15, left: 5, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="hsl(var(--border))" />
                <XAxis type="number" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v) => fmtCurrency(v)} />
                <YAxis
                  dataKey="name"
                  type="category"
                  tick={{ fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                  width={120}
                />
                <RechartsTooltip contentStyle={tooltipStyle} formatter={(v: number) => fmtCurrency(v)} />
                <Bar
                  dataKey="outstanding"
                  fill="#6366f1"
                  radius={[0, 4, 4, 0]}
                  cursor="pointer"
                  name="Outstanding"
                  onClick={(barData: any) => onDrillDown("outstanding-aging", { tpaName: barData.name })}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SettlementTrendChart({ data, onDrillDown }: { data: any[]; onDrillDown: (t: string, f?: Record<string, string>) => void }) {
  const chartData = useMemo(() => {
    if (!data?.length) return [];
    return [...data]
      .sort((a: any, b: any) => new Date(a.month).getTime() - new Date(b.month).getTime())
      .map((r: any) => ({
        month: format(new Date(r.month), "MMM yy"),
        submitted: Number(r.claimed || 0),
        settled: Number(r.settled || 0),
      }));
  }, [data]);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold">Claim Settlement Trend (12 months)</CardTitle>
      </CardHeader>
      <CardContent>
        {chartData.length === 0 ? (
          <EmptyChart />
        ) : (
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 5, right: 15, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                <XAxis dataKey="month" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v) => fmtCurrency(v)} />
                <RechartsTooltip contentStyle={tooltipStyle} formatter={(v: number) => fmtCurrency(v)} />
                <Legend wrapperStyle={{ fontSize: "10px" }} />
                <Line
                  type="monotone"
                  dataKey="submitted"
                  name="Submitted"
                  stroke="#3b82f6"
                  strokeWidth={2}
                  dot={{ r: 3, cursor: "pointer" }}
                  activeDot={{
                    r: 5,
                    onClick: (_: any, payload: any) => onDrillDown("settlement-stats", { month: payload?.payload?.month }),
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="settled"
                  name="Settled"
                  stroke="#10b981"
                  strokeWidth={2}
                  dot={{ r: 3, cursor: "pointer" }}
                  activeDot={{
                    r: 5,
                    onClick: (_: any, payload: any) => onDrillDown("settlement-stats", { month: payload?.payload?.month }),
                  }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AgingDonutChart({ data, onDrillDown }: { data: any; onDrillDown: (t: string, f?: Record<string, string>) => void }) {
  const chartData = useMemo(() => {
    if (!data) return [];
    return [
      { name: "0-30 days", value: Number(data.bucket_0_30 || 0), bucket: "0-30" },
      { name: "31-60 days", value: Number(data.bucket_31_60 || 0), bucket: "31-60" },
      { name: "61-90 days", value: Number(data.bucket_61_90 || 0), bucket: "61-90" },
      { name: "91-180 days", value: Number(data.bucket_91_180 || 0), bucket: "91-180" },
      { name: ">180 days", value: Number(data.bucket_above_180 || 0), bucket: "above-180" },
    ].filter((d) => d.value > 0);
  }, [data]);

  const totalValue = useMemo(() => chartData.reduce((s, d) => s + d.value, 0), [chartData]);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold">Outstanding Aging Distribution</CardTitle>
      </CardHeader>
      <CardContent>
        {chartData.length === 0 ? (
          <EmptyChart />
        ) : (
          <div className="h-72 flex items-center">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={chartData}
                  cx="50%"
                  cy="50%"
                  innerRadius={60}
                  outerRadius={95}
                  paddingAngle={2}
                  dataKey="value"
                  cursor="pointer"
                  onClick={(entry: any) => onDrillDown("outstanding-aging", { bucket: entry.bucket })}
                >
                  {chartData.map((_, index) => (
                    <Cell key={index} fill={AGING_COLORS[index % AGING_COLORS.length]} />
                  ))}
                </Pie>
                <RechartsTooltip
                  contentStyle={tooltipStyle}
                  formatter={(v: number, name: string) => [
                    `${fmtCurrency(v)} (${totalValue > 0 ? ((v / totalValue) * 100).toFixed(1) : 0}%)`,
                    name,
                  ]}
                />
                <Legend
                  wrapperStyle={{ fontSize: "10px" }}
                  formatter={(value: string, entry: any) => {
                    const item = chartData.find((d) => d.name === value);
                    return `${value}: ${item ? fmtCurrency(item.value) : ""}`;
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function DenialByTpaChart({ data, onDrillDown }: { data: any[]; onDrillDown: (t: string, f?: Record<string, string>) => void }) {
  const chartData = useMemo(() => {
    if (!data?.length) return [];
    return data.map((r: any) => ({
      name: r.tpa_name || "Unknown",
      denialRate: Number(r.denial_rate || 0),
      denied: Number(r.denied || 0),
      totalDecided: Number(r.total_decided || 0),
    }));
  }, [data]);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold">Denial Rate by TPA</CardTitle>
      </CardHeader>
      <CardContent>
        {chartData.length === 0 ? (
          <EmptyChart />
        ) : (
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 5, right: 15, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                <XAxis dataKey="name" tick={{ fontSize: 9 }} axisLine={false} tickLine={false} angle={-30} textAnchor="end" height={60} />
                <YAxis tick={{ fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v) => `${v}%`} />
                <RechartsTooltip
                  contentStyle={tooltipStyle}
                  formatter={(v: number, name: string, props: any) => [
                    `${v}% (${props.payload.denied}/${props.payload.totalDecided})`,
                    "Denial Rate",
                  ]}
                />
                <Bar
                  dataKey="denialRate"
                  name="Denial Rate %"
                  cursor="pointer"
                  radius={[4, 4, 0, 0]}
                  onClick={(barData: any) => onDrillDown("denial-rate", { tpaName: barData.name })}
                >
                  {chartData.map((entry, index) => (
                    <Cell
                      key={index}
                      fill={entry.denialRate > 10 ? "#ef4444" : entry.denialRate > 5 ? "#f97316" : "#10b981"}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function EmptyChart() {
  return (
    <div className="h-72 flex items-center justify-center">
      <p className="text-xs text-muted-foreground">No data available for this period</p>
    </div>
  );
}
