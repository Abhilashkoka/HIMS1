import { authFetch } from "@/lib/authFetch";
import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatBillPurpose } from "@workspace/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BarChart3, TrendingUp, FileText, Shield, AlertTriangle, Clock,
  Download, Search, RefreshCw, DollarSign, Package, Users,
  Star, Activity, ChevronRight
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error(await r.text()); return r.json(); };

type ReportTab = "dashboard" | "operational" | "inventory" | "financial" | "compliance";

function ErrorPanel({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div className="border border-red-200 bg-red-50 rounded-lg p-6 text-center">
      <AlertTriangle className="h-6 w-6 text-red-500 mx-auto mb-2" />
      <p className="text-sm text-red-700 font-medium">{message || "Failed to load data"}</p>
      {onRetry && <Button variant="outline" size="sm" className="mt-3" onClick={onRetry}><RefreshCw className="h-3 w-3 mr-1" />Retry</Button>}
    </div>
  );
}

const fmtCurrency = (v: number) => `Rs. ${v.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const fmtDate = (d: string) => new Date(d).toLocaleDateString();
const today = () => new Date().toISOString().split('T')[0];
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().split('T')[0];

function exportCSV(data: any[], filename: string) {
  if (!data || data.length === 0) return;
  const keys = Object.keys(data[0]);
  const csv = [keys.join(','), ...data.map(row => keys.map(k => {
    const v = row[k];
    if (v === null || v === undefined) return '';
    const s = String(v);
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `${filename}_${today()}.csv`; a.click();
  URL.revokeObjectURL(url);
}

export default function PharmacyReports() {
  const [tab, setTab] = useState<ReportTab>("dashboard");

  const TABS: { id: ReportTab; label: string; icon: any }[] = [
    { id: "dashboard", label: "Dashboard", icon: BarChart3 },
    { id: "operational", label: "Operational", icon: Activity },
    { id: "inventory", label: "Inventory", icon: Package },
    { id: "financial", label: "Financial", icon: DollarSign },
    { id: "compliance", label: "Compliance", icon: Shield },
  ];

  return (
    <div className="space-y-4">
      <div className="flex gap-1 border-b overflow-x-auto">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-sm font-medium border-b-2 transition-all flex items-center gap-1.5 whitespace-nowrap ${tab === t.id ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>

      {tab === "dashboard" && <DashboardTab />}
      {tab === "operational" && <OperationalReports />}
      {tab === "inventory" && <InventoryReports />}
      {tab === "financial" && <FinancialReports />}
      {tab === "compliance" && <ComplianceReports />}
    </div>
  );
}

// ===================== MANAGEMENT DASHBOARD =====================

function DashboardTab() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["pharm-dashboard"],
    queryFn: () => apiFetch("/pharmacy/reports/dashboard"),
    refetchInterval: 60000,
  });

  if (isLoading) return <p className="text-center text-muted-foreground py-8">Loading dashboard...</p>;
  if (isError) return <ErrorPanel message="Failed to load dashboard" onRetry={() => refetch()} />;
  const kpis = data?.kpis || {};
  const revTrend = data?.revenue_trend || [];
  const topDrugs = data?.top_drugs || [];
  const tatTrend = data?.dispensing_tat || [];
  const satTrend = data?.satisfaction_trend || [];

  const maxRev = Math.max(1, ...revTrend.map((r: any) => parseFloat(r.revenue)));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-6 gap-3">
        <KpiCard label="Today's Revenue" value={fmtCurrency(parseFloat(kpis.today_revenue || 0))} icon={DollarSign} />
        <KpiCard label="Prescriptions Today" value={kpis.prescriptions_today || '0'} icon={FileText} />
        <KpiCard label="Overdue Rx" value={kpis.overdue_prescriptions || '0'} icon={Clock} color={parseInt(kpis.overdue_prescriptions) > 0 ? 'text-red-600' : undefined} />
        <KpiCard label="Near-Expiry" value={kpis.near_expiry_items || '0'} icon={AlertTriangle} color="text-amber-600" />
        <KpiCard label="Stockout Risk" value={kpis.stockout_risk || '0'} icon={Package} color={parseInt(kpis.stockout_risk) > 0 ? 'text-red-600' : undefined} />
        <KpiCard label="Pending Claims" value={kpis.pending_claims || '0'} icon={Shield} />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="border rounded-lg p-4">
          <p className="text-sm font-semibold mb-3">Revenue Trend (30 days)</p>
          <div className="flex items-end gap-[2px] h-32">
            {revTrend.map((d: any, i: number) => {
              const h = (parseFloat(d.revenue) / maxRev) * 100;
              return (
                <div key={i} className="flex-1 group relative">
                  <div className="bg-blue-500 rounded-t hover:bg-blue-600 transition-colors" style={{ height: `${Math.max(1, h)}%` }} />
                  <div className="hidden group-hover:block absolute bottom-full left-1/2 -translate-x-1/2 bg-foreground text-background text-[9px] px-1.5 py-0.5 rounded whitespace-nowrap z-10 mb-1">
                    {fmtDate(d.date)}: {fmtCurrency(parseFloat(d.revenue))}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex justify-between text-[9px] text-muted-foreground mt-1">
            <span>{revTrend.length > 0 ? fmtDate(revTrend[0].date) : ''}</span>
            <span>{revTrend.length > 0 ? fmtDate(revTrend[revTrend.length - 1].date) : ''}</span>
          </div>
        </div>

        <div className="border rounded-lg p-4">
          <p className="text-sm font-semibold mb-3">Top 20 Drugs by Sales Value (30 days)</p>
          <div className="space-y-1 max-h-[160px] overflow-y-auto pr-1">
            {topDrugs.length === 0 ? <p className="text-xs text-muted-foreground">No sales data</p> : null}
            {topDrugs.slice(0, 20).map((d: any, i: number) => {
              const maxVal = parseFloat(topDrugs[0]?.sales_value || 1);
              const pct = (parseFloat(d.sales_value) / maxVal) * 100;
              return (
                <div key={i} className="flex items-center gap-2 text-xs">
                  <span className="w-4 text-right text-muted-foreground">{i + 1}</span>
                  <span className="w-28 truncate" title={d.brand_name}>{d.brand_name}</span>
                  <div className="flex-1 bg-muted rounded-full h-1.5"><div className="h-1.5 rounded-full bg-green-500" style={{ width: `${pct}%` }} /></div>
                  <span className="w-20 text-right font-medium">{fmtCurrency(parseFloat(d.sales_value))}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="border rounded-lg p-4">
          <p className="text-sm font-semibold mb-3">Dispensing TAT (14 days, minutes)</p>
          <div className="flex items-end gap-1 h-24">
            {tatTrend.map((d: any, i: number) => {
              const val = parseFloat(d.avg_tat_minutes);
              const maxTat = Math.max(1, ...tatTrend.map((t: any) => parseFloat(t.avg_tat_minutes)));
              const h = (val / maxTat) * 100;
              const color = val > 30 ? 'bg-red-500' : val > 15 ? 'bg-amber-500' : 'bg-green-500';
              return (
                <div key={i} className="flex-1 flex flex-col items-center gap-0.5">
                  <span className="text-[8px] text-muted-foreground">{val > 0 ? val.toFixed(0) : ''}</span>
                  <div className={`w-full ${color} rounded-t`} style={{ height: `${Math.max(1, h)}%` }} />
                  <span className="text-[8px] text-muted-foreground">{fmtDate(d.date).split('/').slice(0, 2).join('/')}</span>
                </div>
              );
            })}
          </div>
          <div className="flex gap-3 mt-2 text-[10px]">
            <div className="flex items-center gap-1"><div className="w-2 h-2 bg-green-500 rounded" />Under 15 min</div>
            <div className="flex items-center gap-1"><div className="w-2 h-2 bg-amber-500 rounded" />15-30 min</div>
            <div className="flex items-center gap-1"><div className="w-2 h-2 bg-red-500 rounded" />Over 30 min</div>
          </div>
        </div>

        <div className="border rounded-lg p-4">
          <p className="text-sm font-semibold mb-3">Patient Satisfaction (30 days)</p>
          <div className="flex items-center gap-3 mb-3">
            <p className="text-3xl font-bold">{kpis.satisfaction_score || '-'}</p>
            <div className="flex gap-0.5">
              {[1,2,3,4,5].map(s => <Star key={s} className={`h-4 w-4 ${s <= Math.round(parseFloat(kpis.satisfaction_score || 0)) ? 'fill-yellow-400 text-yellow-400' : 'text-gray-200'}`} />)}
            </div>
          </div>
          <div className="flex items-end gap-[2px] h-16">
            {satTrend.map((d: any, i: number) => {
              const val = parseFloat(d.avg_rating);
              const h = val > 0 ? (val / 5) * 100 : 0;
              return (
                <div key={i} className="flex-1 group relative">
                  <div className={`rounded-t ${val >= 4 ? 'bg-green-400' : val >= 3 ? 'bg-amber-400' : val > 0 ? 'bg-red-400' : 'bg-muted'}`} style={{ height: `${Math.max(1, h)}%` }} />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function KpiCard({ label, value, icon: Icon, color }: { label: string; value: string; icon: any; color?: string }) {
  return (
    <div className="border rounded-lg p-3 bg-background">
      <div className="flex items-center justify-between"><p className="text-[11px] text-muted-foreground">{label}</p><Icon className="h-4 w-4 text-muted-foreground" /></div>
      <p className={`text-lg font-bold mt-1 ${color || ''}`}>{value}</p>
    </div>
  );
}

// ===================== OPERATIONAL REPORTS =====================

function OperationalReports() {
  const [report, setReport] = useState("daily-dispensing");
  const [dateFrom, setDateFrom] = useState(today());
  const [dateTo, setDateTo] = useState(today());

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)} data-testid="select-op-report">
          <option value="daily-dispensing">Daily Dispensing Report</option>
          <option value="counter-sales">Counter-wise Sales</option>
          <option value="pending-prescriptions">Pending Prescriptions</option>
        </select>
        {report !== 'pending-prescriptions' && (
          <>
            <Label className="text-xs">From</Label>
            <Input className="h-8 w-36 text-sm" type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
            <Label className="text-xs">To</Label>
            <Input className="h-8 w-36 text-sm" type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} />
          </>
        )}
      </div>
      {report === 'daily-dispensing' && <DailyDispensingReport from={dateFrom} to={dateTo} />}
      {report === 'counter-sales' && <CounterSalesReport from={dateFrom} to={dateTo} />}
      {report === 'pending-prescriptions' && <PendingPrescriptionsReport />}
    </div>
  );
}

function DailyDispensingReport({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-daily-disp", from, to],
    queryFn: () => apiFetch(`/pharmacy/reports/daily-dispensing?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const summary = data?.summary || {};

  return (
    <div className="space-y-3">
      {summary.total_prescriptions !== undefined && (
        <div className="grid grid-cols-4 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.total_prescriptions}</p><p className="text-xs text-muted-foreground">Prescriptions</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.total_items}</p><p className="text-xs text-muted-foreground">Items</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.total_qty}</p><p className="text-xs text-muted-foreground">Qty Dispensed</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(summary.total_value || 0)}</p><p className="text-xs text-muted-foreground">Value</p></div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'daily_dispensing')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'date', label: 'Date', fmt: (v: string) => fmtDate(v) },
        { key: 'dispense_number', label: 'Dispense #' },
        { key: 'patient_name', label: 'Patient' },
        { key: 'brand_name', label: 'Drug' },
        { key: 'strength', label: 'Strength' },
        { key: 'quantity', label: 'Qty', align: 'right' },
        { key: 'unit_price', label: 'Price', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'line_total', label: 'Total', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
      ]} loading={isLoading} />
    </div>
  );
}

function CounterSalesReport({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-counter-sales", from, to],
    queryFn: () => apiFetch(`/pharmacy/reports/counter-sales?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(data || [], 'counter_sales')} disabled={!data || data.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={data || []} columns={[
        { key: 'counter_name', label: 'Counter' },
        { key: 'cashier_name', label: 'Cashier' },
        { key: 'opened_at', label: 'Opened', fmt: (v: string) => v ? new Date(v).toLocaleString() : '-' },
        { key: 'txn_count', label: 'Txns', align: 'right' },
        { key: 'total_sales', label: 'Sales', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'total_returns', label: 'Returns', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'cash_sales', label: 'Cash', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'upi_sales', label: 'UPI', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'card_sales', label: 'Card', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
      ]} loading={isLoading} />
    </div>
  );
}

function PendingPrescriptionsReport() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-pending-rx"],
    queryFn: () => apiFetch("/pharmacy/reports/pending-prescriptions"),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;

  return (
    <ReportTable data={data || []} columns={[
      { key: 'dispense_number', label: 'Dispense #' },
      { key: 'patient_name', label: 'Patient' },
      { key: 'status', label: 'Status' },
      { key: 'item_count', label: 'Items', align: 'right' },
      { key: 'hours_pending', label: 'Hours Pending', align: 'right', fmt: (v: any) => parseFloat(v).toFixed(1) },
      { key: 'created_at', label: 'Created', fmt: (v: string) => new Date(v).toLocaleString() },
    ]} loading={isLoading} emptyText="No pending prescriptions" />
  );
}

// ===================== INVENTORY REPORTS =====================

function InventoryReports() {
  const [report, setReport] = useState("stock-statement");
  const [search, setSearch] = useState("");
  const [deadDays, setDeadDays] = useState(90);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)} data-testid="select-inv-report">
          <option value="stock-statement">Stock Statement</option>
          <option value="dead-stock">Dead Stock</option>
          <option value="abc-analysis">ABC Analysis</option>
          <option value="stock-valuation">Stock Valuation</option>
        </select>
        {report === 'stock-statement' && (
          <div className="relative flex-1 max-w-xs">
            <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8 h-8 text-sm" placeholder="Search drugs..." value={search} onChange={e => setSearch(e.target.value)} />
          </div>
        )}
        {report === 'dead-stock' && (
          <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={deadDays} onChange={e => setDeadDays(parseInt(e.target.value))}>
            <option value={60}>60+ days no movement</option>
            <option value={90}>90+ days no movement</option>
            <option value={120}>120+ days no movement</option>
          </select>
        )}
      </div>
      {report === 'stock-statement' && <StockStatementReport search={search} />}
      {report === 'dead-stock' && <DeadStockReport days={deadDays} />}
      {report === 'abc-analysis' && <AbcAnalysisReport />}
      {report === 'stock-valuation' && <StockValuationReport />}
    </div>
  );
}

function StockStatementReport({ search }: { search: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-stock-stmt", search],
    queryFn: () => apiFetch(`/pharmacy/reports/stock-statement?q=${encodeURIComponent(search)}`),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const totals = data?.totals || {};

  return (
    <div className="space-y-3">
      {totals.total_items !== undefined && (
        <div className="grid grid-cols-4 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{totals.total_items}</p><p className="text-xs text-muted-foreground">Line Items</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{totals.total_qty?.toLocaleString()}</p><p className="text-xs text-muted-foreground">Total Qty</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(totals.cost_value || 0)}</p><p className="text-xs text-muted-foreground">Cost Value</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(totals.mrp_value || 0)}</p><p className="text-xs text-muted-foreground">MRP Value</p></div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'stock_statement')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'brand_name', label: 'Drug', sub: 'generic_name' },
        { key: 'strength', label: 'Strength' },
        { key: 'batch_no', label: 'Batch' },
        { key: 'expiry_date', label: 'Expiry', fmt: (v: string) => fmtDate(v) },
        { key: 'qty_available', label: 'Avail', align: 'right' },
        { key: 'rack_code', label: 'Rack' },
        { key: 'unit_cost', label: 'Cost', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'mrp', label: 'MRP', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'cost_value', label: 'Value', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
      ]} loading={isLoading} />
    </div>
  );
}

function DeadStockReport({ days }: { days: number }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-dead-stock", days],
    queryFn: () => apiFetch(`/pharmacy/reports/dead-stock?days=${days}`),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];

  return (
    <div className="space-y-3">
      {data && <div className="bg-amber-50 border border-amber-200 rounded p-3 text-sm">Stuck Value: <strong>{fmtCurrency(data.total_stuck_value || 0)}</strong> across {rows.length} items with no movement in {days}+ days</div>}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'dead_stock')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'brand_name', label: 'Drug', sub: 'generic_name' },
        { key: 'batch_no', label: 'Batch' },
        { key: 'qty_available', label: 'Qty', align: 'right' },
        { key: 'days_no_movement', label: 'Days Idle', align: 'right' },
        { key: 'last_movement_date', label: 'Last Movement', fmt: (v: string) => v ? fmtDate(v) : '-' },
        { key: 'stuck_value', label: 'Stuck Value', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
      ]} loading={isLoading} emptyText="No dead stock found" />
    </div>
  );
}

function AbcAnalysisReport() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-abc"],
    queryFn: () => apiFetch("/pharmacy/reports/abc-analysis"),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const counts = data?.class_counts || {};

  const CLASS_COLORS: Record<string, string> = { A: 'bg-red-100 text-red-700', B: 'bg-amber-100 text-amber-700', C: 'bg-green-100 text-green-700' };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-3">
        <div className="border-2 border-red-300 rounded-lg p-3 text-center"><p className="text-2xl font-bold text-red-600">{counts.A || 0}</p><p className="text-xs text-red-600 font-medium">Class A (Top 70% value)</p><p className="text-[10px] text-muted-foreground">Tight control required</p></div>
        <div className="border-2 border-amber-300 rounded-lg p-3 text-center"><p className="text-2xl font-bold text-amber-600">{counts.B || 0}</p><p className="text-xs text-amber-600 font-medium">Class B (Next 20% value)</p><p className="text-[10px] text-muted-foreground">Moderate control</p></div>
        <div className="border-2 border-green-300 rounded-lg p-3 text-center"><p className="text-2xl font-bold text-green-600">{counts.C || 0}</p><p className="text-xs text-green-600 font-medium">Class C (Bottom 10%)</p><p className="text-[10px] text-muted-foreground">Basic control</p></div>
      </div>
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'abc_analysis')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr>
            <th className="text-center p-2.5 font-medium w-16">Class</th>
            <th className="text-left p-2.5 font-medium">Drug</th>
            <th className="text-right p-2.5 font-medium">Consumption Qty</th>
            <th className="text-right p-2.5 font-medium">Consumption Value</th>
            <th className="text-right p-2.5 font-medium">Cumulative %</th>
          </tr></thead>
          <tbody className="divide-y">
            {isLoading ? <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">Loading...</td></tr> :
             rows.length === 0 ? <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">No data</td></tr> :
             rows.map((r: any, i: number) => (
              <tr key={i} className="hover:bg-muted/30">
                <td className="p-2.5 text-center"><span className={`text-xs px-2 py-0.5 rounded font-bold ${CLASS_COLORS[r.abc_class]}`}>{r.abc_class}</span></td>
                <td className="p-2.5"><p className="font-medium">{r.brand_name}</p><p className="text-xs text-muted-foreground">{r.generic_name} {r.strength}</p></td>
                <td className="p-2.5 text-right">{parseInt(r.total_consumption).toLocaleString()}</td>
                <td className="p-2.5 text-right font-medium">{fmtCurrency(parseFloat(r.consumption_value))}</td>
                <td className="p-2.5 text-right">{r.cumulative_pct}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StockValuationReport() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-stock-val"],
    queryFn: () => apiFetch("/pharmacy/reports/stock-valuation"),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const totals = data?.totals || {};

  return (
    <div className="space-y-3">
      {totals.cost_value !== undefined && (
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-lg font-bold">{fmtCurrency(totals.cost_value)}</p><p className="text-xs text-muted-foreground">Total Cost Value</p></div>
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-lg font-bold">{fmtCurrency(totals.mrp_value)}</p><p className="text-xs text-muted-foreground">Total MRP Value</p></div>
          <div className="bg-muted/30 rounded p-3 text-center"><p className="text-lg font-bold">{fmtCurrency(totals.margin)}</p><p className="text-xs text-muted-foreground">Total Margin</p></div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'stock_valuation')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'category', label: 'Category' },
        { key: 'drug_count', label: 'Drugs', align: 'right' },
        { key: 'total_qty', label: 'Qty', align: 'right' },
        { key: 'cost_value', label: 'Cost Value', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'mrp_value', label: 'MRP Value', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'margin', label: 'Margin', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
      ]} loading={isLoading} />
    </div>
  );
}

// ===================== FINANCIAL REPORTS =====================

function FinancialReports() {
  const [report, setReport] = useState("daily-sales");
  const [dateFrom, setDateFrom] = useState(today());
  const [dateTo, setDateTo] = useState(today());
  const [gstMonth, setGstMonth] = useState(new Date().getMonth() + 1);
  const [gstYear, setGstYear] = useState(new Date().getFullYear());

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)} data-testid="select-fin-report">
          <option value="daily-sales">Daily Sales Register</option>
          <option value="gst-register">GST Sales Register</option>
          <option value="revenue">Revenue Report</option>
          <option value="insurance-claims">Insurance Claims</option>
        </select>
        {(report === 'daily-sales' || report === 'revenue') && (
          <>
            <Label className="text-xs">From</Label>
            <Input className="h-8 w-36 text-sm" type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
            <Label className="text-xs">To</Label>
            <Input className="h-8 w-36 text-sm" type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} />
          </>
        )}
        {report === 'gst-register' && (
          <>
            <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={gstMonth} onChange={e => setGstMonth(parseInt(e.target.value))}>
              {['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].map((m, i) => <option key={i} value={i + 1}>{m}</option>)}
            </select>
            <Input className="h-8 w-20 text-sm" type="number" value={gstYear} onChange={e => setGstYear(parseInt(e.target.value))} />
          </>
        )}
      </div>
      {report === 'daily-sales' && <DailySalesRegister from={dateFrom} to={dateTo} />}
      {report === 'gst-register' && <GstRegister month={gstMonth} year={gstYear} />}
      {report === 'revenue' && <RevenueReport from={dateFrom} to={dateTo} />}
      {report === 'insurance-claims' && <InsuranceClaimsReport />}
    </div>
  );
}

function DailySalesRegister({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-daily-sales", from, to],
    queryFn: () => apiFetch(`/pharmacy/reports/daily-sales-register?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const totals = data?.totals || {};

  return (
    <div className="space-y-3">
      {totals.count !== undefined && (
        <div className="grid grid-cols-4 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{totals.count}</p><p className="text-xs text-muted-foreground">Bills</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(totals.gross)}</p><p className="text-xs text-muted-foreground">Gross Sales</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(totals.tax)}</p><p className="text-xs text-muted-foreground">Tax</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(totals.discount)}</p><p className="text-xs text-muted-foreground">Discount</p></div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'daily_sales_register')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'bill_number', label: 'Bill #' },
        { key: 'bill_date', label: 'Date', fmt: (v: string) => v ? new Date(v).toLocaleString() : '-' },
        { key: 'bill_type', label: 'Purpose', fmt: (v: any) => formatBillPurpose(v) },
        { key: 'patient_name', label: 'Patient' },
        { key: 'total_amount', label: 'Amount', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'tax_amount', label: 'Tax', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'discount_amount', label: 'Discount', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'payment_mode', label: 'Payment' },
      ]} loading={isLoading} />
    </div>
  );
}

function GstRegister({ month, year }: { month: number; year: number }) {
  const MONTHS = ['','Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-gst", month, year],
    queryFn: () => apiFetch(`/pharmacy/reports/gst-register?month=${month}&year=${year}`),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">GSTR-1 compatible data for {MONTHS[month]} {year}</p>
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, `gst_register_${MONTHS[month]}_${year}`)} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'hsn_code', label: 'HSN Code' },
        { key: 'gst_rate', label: 'GST %', align: 'right' },
        { key: 'total_qty', label: 'Qty', align: 'right' },
        { key: 'taxable_value', label: 'Taxable Value', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'cgst', label: 'CGST', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'sgst', label: 'SGST', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
        { key: 'total_value', label: 'Total', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v)) },
      ]} loading={isLoading} />
    </div>
  );
}

function RevenueReport({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-revenue", from, to],
    queryFn: () => apiFetch(`/pharmacy/reports/revenue?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;
  if (isLoading) return <p className="text-center text-muted-foreground py-8">Loading...</p>;
  if (!data) return null;

  return (
    <div className="max-w-md mx-auto border rounded-lg p-6 space-y-3">
      <p className="text-sm font-semibold text-center mb-4">Revenue Summary ({fmtDate(data.period.from)} to {fmtDate(data.period.to)})</p>
      <div className="space-y-2 text-sm">
        <div className="flex justify-between"><span>Gross Sales</span><span className="font-bold">{fmtCurrency(data.gross_sales)}</span></div>
        <div className="flex justify-between text-red-600"><span>(-) Returns</span><span>{fmtCurrency(data.returns)}</span></div>
        <div className="border-t pt-1 flex justify-between font-medium"><span>Net Revenue</span><span>{fmtCurrency(data.net_revenue)}</span></div>
        <div className="flex justify-between text-muted-foreground"><span>(-) Discount</span><span>{fmtCurrency(data.discount)}</span></div>
        <div className="flex justify-between text-muted-foreground"><span>Tax Collected</span><span>{fmtCurrency(data.tax)}</span></div>
        <div className="border-t pt-1 flex justify-between font-bold text-lg"><span>Net Collections</span><span>{fmtCurrency(data.net_collections)}</span></div>
      </div>
    </div>
  );
}

function InsuranceClaimsReport() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-ins-claims"],
    queryFn: () => apiFetch("/pharmacy/reports/insurance-claims"),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const summary = data?.summary || {};

  const STATUS_COLORS: Record<string, string> = { submitted: 'bg-blue-100 text-blue-700', under_review: 'bg-amber-100 text-amber-700', approved: 'bg-green-100 text-green-700', rejected: 'bg-red-100 text-red-700', settled: 'bg-gray-100 text-gray-700' };

  return (
    <div className="space-y-3">
      {summary.total !== undefined && (
        <div className="grid grid-cols-5 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.total}</p><p className="text-xs text-muted-foreground">Total Claims</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-blue-600">{summary.submitted}</p><p className="text-xs text-muted-foreground">Submitted</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-green-600">{summary.approved}</p><p className="text-xs text-muted-foreground">Approved</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(summary.total_claimed)}</p><p className="text-xs text-muted-foreground">Total Claimed</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(summary.total_approved)}</p><p className="text-xs text-muted-foreground">Total Approved</p></div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'insurance_claims')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr>
            <th className="text-left p-2.5 font-medium">Claim #</th>
            <th className="text-left p-2.5 font-medium">Patient</th>
            <th className="text-left p-2.5 font-medium">TPA</th>
            <th className="text-center p-2.5 font-medium">Status</th>
            <th className="text-right p-2.5 font-medium">Claimed</th>
            <th className="text-right p-2.5 font-medium">Approved</th>
            <th className="text-right p-2.5 font-medium">Aging</th>
          </tr></thead>
          <tbody className="divide-y">
            {isLoading ? <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">Loading...</td></tr> :
             rows.length === 0 ? <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">No claims</td></tr> :
             rows.map((r: any, i: number) => (
              <tr key={i} className="hover:bg-muted/30">
                <td className="p-2.5 font-mono text-xs">{r.claim_number}</td>
                <td className="p-2.5">{r.patient_name || '-'}</td>
                <td className="p-2.5 text-xs">{r.tpa_name || '-'}</td>
                <td className="p-2.5 text-center"><span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[r.status] || 'bg-gray-100'}`}>{r.status}</span></td>
                <td className="p-2.5 text-right">{fmtCurrency(parseFloat(r.claim_amount || 0))}</td>
                <td className="p-2.5 text-right">{r.approved_amount ? fmtCurrency(parseFloat(r.approved_amount)) : '-'}</td>
                <td className="p-2.5 text-right text-xs">{r.aging_days}d</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ===================== COMPLIANCE REPORTS =====================

function ComplianceReports() {
  const [report, setReport] = useState("schedule-h");
  const [dateFrom, setDateFrom] = useState(daysAgo(30));
  const [dateTo, setDateTo] = useState(today());

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)} data-testid="select-comp-report">
          <option value="schedule-h">Schedule H/H1 Log</option>
          <option value="narcotic">Narcotic Register</option>
          <option value="nabh-audit">NABH Audit</option>
        </select>
        {report !== 'nabh-audit' && (
          <>
            <Label className="text-xs">From</Label>
            <Input className="h-8 w-36 text-sm" type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
            <Label className="text-xs">To</Label>
            <Input className="h-8 w-36 text-sm" type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} />
          </>
        )}
      </div>
      {report === 'schedule-h' && <ScheduleHLog from={dateFrom} to={dateTo} />}
      {report === 'narcotic' && <NarcoticRegister from={dateFrom} to={dateTo} />}
      {report === 'nabh-audit' && <NabhAudit />}
    </div>
  );
}

function ScheduleHLog({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-sch-h", from, to],
    queryFn: () => apiFetch(`/pharmacy/reports/schedule-h-log?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">Schedule H/H1 dispensing audit trail with prescription linkage</p>
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(data || [], 'schedule_h_log')} disabled={!data || data.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={data || []} columns={[
        { key: 'created_at', label: 'Date', fmt: (v: string) => new Date(v).toLocaleString() },
        { key: 'dispense_number', label: 'Dispense #' },
        { key: 'patient_name', label: 'Patient' },
        { key: 'brand_name', label: 'Drug' },
        { key: 'schedule_type', label: 'Schedule' },
        { key: 'quantity', label: 'Qty', align: 'right' },
        { key: 'batch_number', label: 'Batch' },
        { key: 'prescription_id', label: 'Rx #' },
      ]} loading={isLoading} emptyText="No Schedule H/H1 dispensing records" />
    </div>
  );
}

function NarcoticRegister({ from, to }: { from: string; to: string }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-narcotic", from, to],
    queryFn: () => apiFetch(`/pharmacy/reports/narcotic-register?from=${from}&to=${to}`),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      <div className="bg-red-50 border border-red-200 rounded p-3 text-sm">
        <p className="font-medium text-red-700">Narcotic & Controlled Substance Register (NDPS Act - Form 6)</p>
        <p className="text-xs text-red-600 mt-1">This is a mandatory compliance document. Ensure all entries are accurate and verifiable.</p>
      </div>
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(data || [], 'narcotic_register')} disabled={!data || data.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={data || []} columns={[
        { key: 'dispense_date', label: 'Date', fmt: (v: string) => new Date(v).toLocaleString() },
        { key: 'dispense_number', label: 'Dispense #' },
        { key: 'patient_name', label: 'Patient' },
        { key: 'brand_name', label: 'Drug' },
        { key: 'generic_name', label: 'Generic' },
        { key: 'strength', label: 'Strength' },
        { key: 'quantity', label: 'Qty', align: 'right' },
        { key: 'batch_number', label: 'Batch' },
        { key: 'prescription_id', label: 'Rx #' },
      ]} loading={isLoading} emptyText="No narcotic dispensing records" />
    </div>
  );
}

function NabhAudit() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rpt-nabh"],
    queryFn: () => apiFetch("/pharmacy/reports/nabh-audit"),
  });
  if (isError) return <ErrorPanel message="Failed to load report" onRetry={() => refetch()} />;
  if (isLoading) return <p className="text-center text-muted-foreground py-8">Loading...</p>;
  if (!data) return null;

  const metrics = [
    { label: 'Total Prescriptions (30d)', value: data.total_dispensed_30d, target: null },
    { label: 'Completed Dispensing', value: data.completed_30d, target: null },
    { label: 'Dispensing Accuracy', value: `${data.dispensing_accuracy}%`, target: '>95%', ok: parseFloat(data.dispensing_accuracy) >= 95 },
    { label: 'Counselling Sessions (30d)', value: data.counselling_sessions_30d, target: null },
    { label: 'Counselling Compliance Rate', value: `${data.counselling_compliance_rate}%`, target: '>80%', ok: parseFloat(data.counselling_compliance_rate) >= 80 },
    { label: 'Poor Understanding Cases', value: data.poor_understanding_30d, target: '<5%', ok: parseInt(data.poor_understanding_30d) < parseInt(data.counselling_sessions_30d) * 0.05 },
    { label: 'Patient Satisfaction (avg)', value: data.avg_satisfaction_30d || 'N/A', target: '>4.0', ok: parseFloat(data.avg_satisfaction_30d || 0) >= 4 },
    { label: 'Negative Feedback', value: data.negative_feedback_30d, target: '<5%', ok: true },
    { label: 'Expired Stock Items', value: data.expired_stock_count, target: '0', ok: parseInt(data.expired_stock_count) === 0 },
    { label: 'Returns (30d)', value: data.returns_30d, target: null },
  ];

  return (
    <div className="space-y-3">
      <div className="bg-blue-50 border border-blue-200 rounded p-3 text-sm">
        <p className="font-medium text-blue-700">NABH Pharmacy Quality Indicators (Last 30 Days)</p>
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr>
            <th className="text-left p-2.5 font-medium">Indicator</th>
            <th className="text-right p-2.5 font-medium">Value</th>
            <th className="text-center p-2.5 font-medium">Target</th>
            <th className="text-center p-2.5 font-medium">Status</th>
          </tr></thead>
          <tbody className="divide-y">
            {metrics.map((m, i) => (
              <tr key={i} className="hover:bg-muted/30">
                <td className="p-2.5 font-medium">{m.label}</td>
                <td className="p-2.5 text-right font-bold">{m.value}</td>
                <td className="p-2.5 text-center text-xs text-muted-foreground">{m.target || '-'}</td>
                <td className="p-2.5 text-center">
                  {m.target ? (
                    m.ok ? <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded">Met</span>
                         : <span className="text-xs bg-red-100 text-red-700 px-2 py-0.5 rounded">Below Target</span>
                  ) : <span className="text-xs text-muted-foreground">-</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ===================== REUSABLE REPORT TABLE =====================

type ColDef = { key: string; label: string; align?: string; fmt?: (v: any) => string; sub?: string };

function ReportTable({ data, columns, loading, emptyText }: { data: any[]; columns: ColDef[]; loading?: boolean; emptyText?: string }) {
  return (
    <div className="border rounded-lg overflow-hidden">
      <table className="w-full text-sm">
        <thead className="bg-muted/50">
          <tr>{columns.map(c => <th key={c.key} className={`${c.align === 'right' ? 'text-right' : 'text-left'} p-2.5 font-medium`}>{c.label}</th>)}</tr>
        </thead>
        <tbody className="divide-y">
          {loading ? (
            <tr><td colSpan={columns.length} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
          ) : data.length === 0 ? (
            <tr><td colSpan={columns.length} className="p-8 text-center text-muted-foreground">{emptyText || 'No data'}</td></tr>
          ) : (
            data.map((row, i) => (
              <tr key={i} className="hover:bg-muted/30">
                {columns.map(c => (
                  <td key={c.key} className={`p-2.5 ${c.align === 'right' ? 'text-right' : ''}`}>
                    {c.sub ? (
                      <><p className="font-medium">{c.fmt ? c.fmt(row[c.key]) : (row[c.key] ?? '-')}</p><p className="text-xs text-muted-foreground">{row[c.sub]}</p></>
                    ) : (
                      c.fmt ? c.fmt(row[c.key]) : (row[c.key] ?? '-')
                    )}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
