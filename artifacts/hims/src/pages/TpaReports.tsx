import { authFetch } from "@/lib/authFetch";
import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BarChart3, TrendingUp, FileText, AlertTriangle, Clock,
  Download, RefreshCw, DollarSign, Activity, ChevronRight,
  Shield, Percent, CheckCircle, XCircle, Timer,
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error(await r.text()); return r.json(); };

type ReportTab = "operational" | "financial" | "performance" | "management";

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

export default function TpaReports() {
  const [tab, setTab] = useState<ReportTab>("operational");

  const TABS: { id: ReportTab; label: string; icon: any }[] = [
    { id: "operational", label: "Operational", icon: Activity },
    { id: "financial", label: "Financial", icon: DollarSign },
    { id: "performance", label: "Performance", icon: TrendingUp },
    { id: "management", label: "Management", icon: BarChart3 },
  ];

  return (
    <div className="p-6 space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">TPA Report Center</h1>
        <p className="text-sm text-muted-foreground mt-1">Operational, financial, and performance reports for TPA/Insurance management</p>
      </div>
      <div className="flex gap-1 border-b overflow-x-auto">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-sm font-medium border-b-2 transition-all flex items-center gap-1.5 whitespace-nowrap ${tab === t.id ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>

      {tab === "operational" && <OperationalReports />}
      {tab === "financial" && <FinancialReports />}
      {tab === "performance" && <PerformanceReports />}
      {tab === "management" && <ManagementTab />}
    </div>
  );
}

function FilterBar({ dateFrom, setDateFrom, dateTo, setDateTo, tpaId, setTpaId, schemeId, setSchemeId, branch, setBranch }: {
  dateFrom: string; setDateFrom: (v: string) => void;
  dateTo: string; setDateTo: (v: string) => void;
  tpaId: string; setTpaId: (v: string) => void;
  schemeId: string; setSchemeId: (v: string) => void;
  branch: string; setBranch: (v: string) => void;
}) {
  const { data: tpas = [] } = useQuery({
    queryKey: ["tpa-master-filter"],
    queryFn: () => apiFetch("/tpa/master?status=active"),
  });
  const { data: lookupOptions } = useQuery({
    queryKey: ["tpa-reports-lookup-options"],
    queryFn: () => apiFetch("/tpa-reports/lookup-options"),
  });
  const branches: { id: number; branch_code: string; branch_name: string }[] = lookupOptions?.branches || [];

  return (
    <div className="flex items-center gap-2 flex-wrap bg-muted/30 p-3 rounded-lg">
      <Label className="text-xs">From</Label>
      <Input className="h-8 w-36 text-sm" type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
      <Label className="text-xs">To</Label>
      <Input className="h-8 w-36 text-sm" type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} />
      <select className="border rounded-md px-2 py-1.5 text-sm bg-background h-8" value={tpaId} onChange={e => setTpaId(e.target.value)}>
        <option value="">All TPAs</option>
        {tpas.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
      <Input className="h-8 w-32 text-sm" placeholder="Scheme/Payer" value={schemeId} onChange={e => setSchemeId(e.target.value)} />
      <select className="border rounded-md px-2 py-1.5 text-sm bg-background h-8" value={branch} onChange={e => setBranch(e.target.value)}>
        <option value="">All Branches</option>
        {branches.map(b => <option key={b.id} value={String(b.id)}>{b.branch_name}</option>)}
      </select>
    </div>
  );
}

function useFilters() {
  const [dateFrom, setDateFrom] = useState(daysAgo(30));
  const [dateTo, setDateTo] = useState(today());
  const [tpaId, setTpaId] = useState("");
  const [schemeId, setSchemeId] = useState("");
  const [branch, setBranch] = useState("");
  return { dateFrom, setDateFrom, dateTo, setDateTo, tpaId, setTpaId, schemeId, setSchemeId, branch, setBranch };
}

function buildQuery(filters: ReturnType<typeof useFilters>) {
  const params = new URLSearchParams();
  if (filters.dateFrom) params.set("from", filters.dateFrom);
  if (filters.dateTo) params.set("to", filters.dateTo);
  if (filters.tpaId) params.set("tpa_id", filters.tpaId);
  if (filters.schemeId) params.set("scheme", filters.schemeId);
  if (filters.branch) params.set("branch", filters.branch);
  return params.toString();
}

type ColDef = { key: string; label: string; align?: string; fmt?: (v: any, row?: any) => string; sub?: string; className?: (v: any, row?: any) => string };

function ReportTable({ data, columns, loading, emptyText, onRowClick }: { data: any[]; columns: ColDef[]; loading?: boolean; emptyText?: string; onRowClick?: (row: any) => void }) {
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(0);
  const pageSize = 25;

  const sorted = useMemo(() => {
    if (!sortKey) return data;
    return [...data].sort((a, b) => {
      const av = a[sortKey], bv = b[sortKey];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      const cmp = typeof av === 'number' ? av - bv : String(av).localeCompare(String(bv));
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [data, sortKey, sortDir]);

  const paged = sorted.slice(page * pageSize, (page + 1) * pageSize);
  const totalPages = Math.ceil(data.length / pageSize);

  const handleSort = (key: string) => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('asc'); }
  };

  return (
    <div className="space-y-2">
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>{columns.map(c => (
              <th key={c.key}
                className={`${c.align === 'right' ? 'text-right' : 'text-left'} p-2.5 font-medium cursor-pointer hover:bg-muted/80 select-none`}
                onClick={() => handleSort(c.key)}>
                {c.label}
                {sortKey === c.key && <span className="ml-1 text-xs">{sortDir === 'asc' ? '▲' : '▼'}</span>}
              </th>
            ))}</tr>
          </thead>
          <tbody className="divide-y">
            {loading ? (
              <tr><td colSpan={columns.length} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : paged.length === 0 ? (
              <tr><td colSpan={columns.length} className="p-8 text-center text-muted-foreground">{emptyText || 'No data'}</td></tr>
            ) : (
              paged.map((row, i) => (
                <tr key={i} className={`hover:bg-muted/30 ${onRowClick ? 'cursor-pointer' : ''}`} onClick={() => onRowClick?.(row)}>
                  {columns.map(c => (
                    <td key={c.key} className={`p-2.5 ${c.align === 'right' ? 'text-right' : ''} ${c.className ? c.className(row[c.key], row) : ''}`}>
                      {c.sub ? (
                        <><p className="font-medium">{c.fmt ? c.fmt(row[c.key], row) : (row[c.key] ?? '-')}</p><p className="text-xs text-muted-foreground">{row[c.sub]}</p></>
                      ) : (
                        c.fmt ? c.fmt(row[c.key], row) : (row[c.key] ?? '-')
                      )}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>Showing {page * pageSize + 1}-{Math.min((page + 1) * pageSize, data.length)} of {data.length}</span>
          <div className="flex gap-1">
            <Button variant="outline" size="sm" className="h-7 text-xs" disabled={page === 0} onClick={() => setPage(p => p - 1)}>Prev</Button>
            <Button variant="outline" size="sm" className="h-7 text-xs" disabled={page >= totalPages - 1} onClick={() => setPage(p => p + 1)}>Next</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function TatBadge({ hours, thresholdHours }: { hours: number | null; thresholdHours: number }) {
  if (hours == null) return <span className="text-xs text-muted-foreground">-</span>;
  const overdue = hours > thresholdHours;
  const warning = hours > thresholdHours * 0.75;
  return (
    <span className={`text-xs px-2 py-0.5 rounded font-medium ${overdue ? 'bg-red-100 text-red-700' : warning ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'}`}>
      {hours.toFixed(1)}h
    </span>
  );
}

function OperationalReports() {
  const [report, setReport] = useState("preauth-pending");
  const filters = useFilters();

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)}>
          <option value="preauth-pending">Pre-auth Pending</option>
          <option value="preauth-tat">Pre-auth TAT Compliance</option>
          <option value="query-pending">Query Pending</option>
          <option value="active-admissions">Active Insurance Admissions</option>
          <option value="discharge-pending">Discharge Pending (TPA Clearance)</option>
        </select>
      </div>
      <FilterBar {...filters} />
      {report === 'preauth-pending' && <PreauthPendingReport filters={filters} />}
      {report === 'preauth-tat' && <PreauthTatReport filters={filters} />}
      {report === 'query-pending' && <QueryPendingReport filters={filters} />}
      {report === 'active-admissions' && <ActiveInsuranceAdmissions filters={filters} />}
      {report === 'discharge-pending' && <DischargePendingReport filters={filters} />}
    </div>
  );
}

function PreauthPendingReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-preauth-pending", qs],
    queryFn: () => apiFetch(`/tpa/reports/preauth-pending?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Pre-auth Pending report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const summary = data?.summary || {};

  return (
    <div className="space-y-3">
      {summary.total !== undefined && (
        <div className="grid grid-cols-4 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.total}</p><p className="text-xs text-muted-foreground">Total Pending</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-red-600">{summary.overdue || 0}</p><p className="text-xs text-muted-foreground">TAT Breached</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-amber-600">{summary.warning || 0}</p><p className="text-xs text-muted-foreground">Nearing Deadline</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(summary.total_amount || 0)}</p><p className="text-xs text-muted-foreground">Pending Amount</p></div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'preauth_pending')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'preauth_number', label: 'PA Number' },
        { key: 'patient_name', label: 'Patient' },
        { key: 'tpa_name', label: 'TPA' },
        { key: 'admission_type', label: 'Type' },
        { key: 'estimated_cost', label: 'Amount', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'status', label: 'Status', fmt: (v: string) => v?.replace(/_/g, ' ') || '-' },
        { key: 'hours_pending', label: 'TAT (hrs)', align: 'right',
          className: (v: any) => {
            const h = parseFloat(v || 0);
            return h > 24 ? 'text-red-600 font-medium' : h > 18 ? 'text-amber-600 font-medium' : '';
          },
          fmt: (v: any) => v != null ? parseFloat(v).toFixed(1) : '-' },
        { key: 'created_at', label: 'Submitted', fmt: (v: string) => v ? fmtDate(v) : '-' },
      ]} loading={isLoading} emptyText="No pending pre-authorizations" />
    </div>
  );
}

function PreauthTatReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-preauth-tat", qs],
    queryFn: () => apiFetch(`/tpa/reports/preauth-tat?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load TAT Compliance report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const summary = data?.summary || {};

  return (
    <div className="space-y-3">
      {summary.total_processed !== undefined && (
        <div className="grid grid-cols-4 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.total_processed}</p><p className="text-xs text-muted-foreground">Total Processed</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-green-600">{summary.within_tat || 0}</p><p className="text-xs text-muted-foreground">Within TAT</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-red-600">{summary.breached || 0}</p><p className="text-xs text-muted-foreground">TAT Breached</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.compliance_pct || 0}%</p><p className="text-xs text-muted-foreground">Compliance Rate</p></div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'preauth_tat_compliance')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'preauth_number', label: 'PA Number' },
        { key: 'patient_name', label: 'Patient' },
        { key: 'tpa_name', label: 'TPA' },
        { key: 'admission_type', label: 'Type' },
        { key: 'submitted_at', label: 'Submitted', fmt: (v: string) => v ? fmtDate(v) : '-' },
        { key: 'responded_at', label: 'Responded', fmt: (v: string) => v ? fmtDate(v) : '-' },
        { key: 'tat_hours', label: 'TAT (hrs)', align: 'right', fmt: (v: any) => v != null ? parseFloat(v).toFixed(1) : '-' },
        { key: 'tat_threshold_hours', label: 'Threshold', align: 'right', fmt: (v: any) => v != null ? `${v}h` : '-' },
        { key: 'tat_status', label: 'Status',
          className: (v: string) => v === 'breached' ? 'text-red-600 font-medium' : v === 'warning' ? 'text-amber-600 font-medium' : 'text-green-600',
          fmt: (v: string) => v === 'breached' ? 'Breached' : v === 'warning' ? 'Warning' : 'Within TAT' },
      ]} loading={isLoading} emptyText="No TAT data available" />
    </div>
  );
}

function QueryPendingReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-query-pending", qs],
    queryFn: () => apiFetch(`/tpa/reports/query-pending?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Query Pending report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const summary = data?.summary || {};

  return (
    <div className="space-y-3">
      {summary.total !== undefined && (
        <div className="grid grid-cols-4 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.total}</p><p className="text-xs text-muted-foreground">Total Open Queries</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-red-600">{summary.overdue || 0}</p><p className="text-xs text-muted-foreground">Past Deadline</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-amber-600">{summary.due_today || 0}</p><p className="text-xs text-muted-foreground">Due Today</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.avg_response_hours || '-'}</p><p className="text-xs text-muted-foreground">Avg Response (hrs)</p></div>
        </div>
      )}
      {summary.workload && (
        <div className="border rounded-lg p-3 space-y-2">
          <p className="text-xs font-semibold text-muted-foreground">Workload by Handler</p>
          <div className="space-y-1">
            {(summary.workload || []).map((w: any, i: number) => {
              const maxCount = Math.max(1, ...summary.workload.map((x: any) => x.count));
              return (
                <div key={i} className="flex items-center gap-2 text-xs">
                  <span className="w-28 truncate">{w.handler || 'Unassigned'}</span>
                  <div className="flex-1 bg-muted rounded-full h-2"><div className="h-2 rounded-full bg-blue-500" style={{ width: `${(w.count / maxCount) * 100}%` }} /></div>
                  <span className="w-8 text-right font-medium">{w.count}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'query_pending')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'claim_number', label: 'Claim/PA #' },
        { key: 'patient_name', label: 'Patient' },
        { key: 'tpa_name', label: 'TPA' },
        { key: 'query_type', label: 'Query Type' },
        { key: 'query_source', label: 'Source' },
        { key: 'received_at', label: 'Received', fmt: (v: string) => v ? fmtDate(v) : '-' },
        { key: 'deadline', label: 'Deadline', fmt: (v: string) => v ? fmtDate(v) : '-',
          className: (v: string) => {
            if (!v) return '';
            return new Date(v) < new Date() ? 'text-red-600 font-medium' : '';
          }},
        { key: 'hours_remaining', label: 'Countdown', align: 'right',
          className: (v: any) => {
            const h = parseFloat(v || 0);
            return h < 0 ? 'text-red-600 font-bold' : h < 8 ? 'text-amber-600 font-medium' : '';
          },
          fmt: (v: any) => {
            if (v == null) return '-';
            const h = parseFloat(v);
            if (h < 0) return `OVERDUE ${Math.abs(h).toFixed(0)}h`;
            return `${h.toFixed(0)}h left`;
          }},
        { key: 'handler', label: 'Assigned To' },
      ]} loading={isLoading} emptyText="No pending queries" />
    </div>
  );
}

function ActiveInsuranceAdmissions({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-active-admissions", qs],
    queryFn: () => apiFetch(`/tpa/reports/active-admissions?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Active Admissions report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const summary = data?.summary || {};

  return (
    <div className="space-y-3">
      {summary.total !== undefined && (
        <div className="grid grid-cols-4 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.total}</p><p className="text-xs text-muted-foreground">Active Admissions</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(summary.total_billed || 0)}</p><p className="text-xs text-muted-foreground">Total Billed</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(summary.total_approved || 0)}</p><p className="text-xs text-muted-foreground">Total Approved</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-red-600">{summary.over_limit || 0}</p><p className="text-xs text-muted-foreground">Exceeding Limit</p></div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'active_insurance_admissions')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'admission_number', label: 'Admission #' },
        { key: 'patient_name', label: 'Patient' },
        { key: 'tpa_name', label: 'TPA' },
        { key: 'scheme_name', label: 'Scheme' },
        { key: 'admission_date', label: 'Admitted', fmt: (v: string) => v ? fmtDate(v) : '-' },
        { key: 'los_days', label: 'LOS (days)', align: 'right' },
        { key: 'current_bill', label: 'Current Bill', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'approved_amount', label: 'Approved', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'utilization_pct', label: 'Utilized %', align: 'right',
          className: (v: any) => {
            const pct = parseFloat(v || 0);
            return pct > 100 ? 'text-red-600 font-bold' : pct > 80 ? 'text-amber-600 font-medium' : '';
          },
          fmt: (v: any) => v != null ? `${parseFloat(v).toFixed(0)}%` : '-' },
        { key: 'preauth_status', label: 'PA Status' },
      ]} loading={isLoading} emptyText="No active insurance admissions" />
    </div>
  );
}

function DischargePendingReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-discharge-pending", qs],
    queryFn: () => apiFetch(`/tpa/reports/discharge-pending?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Discharge Pending report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];

  return (
    <div className="space-y-3">
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'discharge_pending')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'admission_number', label: 'Admission #' },
        { key: 'patient_name', label: 'Patient' },
        { key: 'tpa_name', label: 'TPA' },
        { key: 'discharge_ready_at', label: 'Discharge Ready', fmt: (v: string) => v ? new Date(v).toLocaleString() : '-' },
        { key: 'wait_hours', label: 'Wait Duration', align: 'right',
          className: (v: any) => {
            const h = parseFloat(v || 0);
            return h > 12 ? 'text-red-600 font-bold' : h > 6 ? 'text-amber-600 font-medium' : '';
          },
          fmt: (v: any) => {
            if (v == null) return '-';
            const h = parseFloat(v);
            if (h >= 24) return `${(h / 24).toFixed(1)}d`;
            return `${h.toFixed(1)}h`;
          }},
        { key: 'clearance_status', label: 'TPA Clearance',
          className: (v: string) => v === 'pending' ? 'text-amber-600' : v === 'cleared' ? 'text-green-600' : 'text-red-600',
        },
        { key: 'final_bill', label: 'Final Bill', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'approved_amount', label: 'Approved', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'co_pay_amount', label: 'Co-pay Due', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
      ]} loading={isLoading} emptyText="No patients pending discharge clearance" />
    </div>
  );
}

function FinancialReports() {
  const [report, setReport] = useState("outstanding-aging");
  const filters = useFilters();

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)}>
          <option value="outstanding-aging">TPA-wise Outstanding Aging</option>
          <option value="claim-settlement">Claim Settlement</option>
          <option value="deduction-analysis">Deduction Analysis</option>
          <option value="copay-collection">Co-pay Collection</option>
          <option value="scheme-revenue">Scheme-wise Revenue</option>
          <option value="corporate-outstanding">Corporate Outstanding</option>
          <option value="reconciliation">Monthly TPA Reconciliation</option>
        </select>
      </div>
      <FilterBar {...filters} />
      {report === 'outstanding-aging' && <OutstandingAgingReport filters={filters} />}
      {report === 'claim-settlement' && <ClaimSettlementReport filters={filters} />}
      {report === 'deduction-analysis' && <DeductionAnalysisReport filters={filters} />}
      {report === 'copay-collection' && <CopayCollectionReport filters={filters} />}
      {report === 'scheme-revenue' && <SchemeRevenueReport filters={filters} />}
      {report === 'corporate-outstanding' && <CorporateOutstandingReport filters={filters} />}
      {report === 'reconciliation' && <ReconciliationReport filters={filters} />}
    </div>
  );
}

function OutstandingAgingReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const [drillBucket, setDrillBucket] = useState<string | null>(null);
  const [drillTpa, setDrillTpa] = useState<string | null>(null);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-outstanding-aging", qs],
    queryFn: () => apiFetch(`/tpa/reports/outstanding-aging?${qs}`),
  });

  const { data: drillData } = useQuery({
    queryKey: ["tpa-rpt-aging-drill", drillTpa, drillBucket],
    queryFn: () => apiFetch(`/tpa/reports/outstanding-aging/drill?tpa_id=${drillTpa}&bucket=${drillBucket}`),
    enabled: !!drillBucket && !!drillTpa,
  });

  if (isError) return <ErrorPanel message="Failed to load Outstanding Aging report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];

  const bucketClick = (tpaId: string, bucket: string) => {
    setDrillTpa(tpaId);
    setDrillBucket(bucket);
  };

  return (
    <div className="space-y-3">
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'outstanding_aging')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2.5 font-medium">TPA / Insurer</th>
              <th className="text-right p-2.5 font-medium cursor-pointer hover:bg-blue-50" title="Click amounts to drill down">0-30d</th>
              <th className="text-right p-2.5 font-medium">31-60d</th>
              <th className="text-right p-2.5 font-medium">61-90d</th>
              <th className="text-right p-2.5 font-medium">91-180d</th>
              <th className="text-right p-2.5 font-medium">180d+</th>
              <th className="text-right p-2.5 font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isLoading ? (
              <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">No outstanding data</td></tr>
            ) : rows.map((row: any, i: number) => (
              <tr key={i} className="hover:bg-muted/30">
                <td className="p-2.5 font-medium">{row.tpa_name}</td>
                {['bucket_0_30', 'bucket_31_60', 'bucket_61_90', 'bucket_91_180', 'bucket_above_180'].map(bucket => (
                  <td key={bucket} className="p-2.5 text-right">
                    <button
                      className="text-blue-600 hover:underline cursor-pointer"
                      onClick={() => bucketClick(row.tpa_id, bucket)}
                    >
                      {fmtCurrency(parseFloat(row[bucket] || 0))}
                    </button>
                  </td>
                ))}
                <td className="p-2.5 text-right font-bold">{fmtCurrency(parseFloat(row.total_outstanding || 0))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {drillBucket && drillData && (
        <div className="border-2 border-blue-200 rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold">Claim Details - {drillBucket.replace(/_/g, ' ')}</p>
            <Button variant="ghost" size="sm" onClick={() => { setDrillBucket(null); setDrillTpa(null); }}>Close</Button>
          </div>
          <ReportTable data={drillData?.claims || []} columns={[
            { key: 'claim_number', label: 'Claim #' },
            { key: 'patient_name', label: 'Patient' },
            { key: 'claim_amount', label: 'Amount', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
            { key: 'outstanding_amount', label: 'Outstanding', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
            { key: 'submission_date', label: 'Submitted', fmt: (v: string) => v ? fmtDate(v) : '-' },
            { key: 'aging_days', label: 'Days', align: 'right' },
            { key: 'status', label: 'Status' },
          ]} emptyText="No claims in this bucket" />
        </div>
      )}
    </div>
  );
}

function ClaimSettlementReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-claim-settlement", qs],
    queryFn: () => apiFetch(`/tpa/reports/claim-settlement?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Claim Settlement report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const summary = data?.summary || {};

  return (
    <div className="space-y-3">
      {summary.total_claims !== undefined && (
        <div className="grid grid-cols-5 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.total_claims}</p><p className="text-xs text-muted-foreground">Total Claims</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-green-600">{summary.settled}</p><p className="text-xs text-muted-foreground">Settled</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(summary.total_claimed || 0)}</p><p className="text-xs text-muted-foreground">Total Claimed</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(summary.total_settled || 0)}</p><p className="text-xs text-muted-foreground">Total Settled</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.settlement_rate || 0}%</p><p className="text-xs text-muted-foreground">Settlement Rate</p></div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'claim_settlement')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'tpa_name', label: 'TPA' },
        { key: 'month', label: 'Month' },
        { key: 'claims_submitted', label: 'Submitted', align: 'right' },
        { key: 'claims_settled', label: 'Settled', align: 'right' },
        { key: 'amount_claimed', label: 'Claimed', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'amount_settled', label: 'Settled Amt', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'settlement_rate', label: 'Rate %', align: 'right',
          className: (v: any) => {
            const pct = parseFloat(v || 0);
            return pct < 70 ? 'text-red-600 font-medium' : pct < 85 ? 'text-amber-600' : 'text-green-600';
          },
          fmt: (v: any) => `${parseFloat(v || 0).toFixed(1)}%` },
        { key: 'avg_tat_days', label: 'Avg TAT (d)', align: 'right' },
      ]} loading={isLoading} emptyText="No settlement data" />
    </div>
  );
}

function DeductionAnalysisReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-deduction-analysis", qs],
    queryFn: () => apiFetch(`/tpa/reports/deduction-analysis?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Deduction Analysis report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const byReason = data?.by_reason || [];
  const summary = data?.summary || {};

  return (
    <div className="space-y-3">
      {summary.total_deductions !== undefined && (
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.total_deductions}</p><p className="text-xs text-muted-foreground">Total Deductions</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(summary.total_deducted || 0)}</p><p className="text-xs text-muted-foreground">Total Deducted</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.avg_deduction_pct || 0}%</p><p className="text-xs text-muted-foreground">Avg Deduction %</p></div>
        </div>
      )}
      {byReason.length > 0 && (
        <div className="border rounded-lg p-3 space-y-2">
          <p className="text-xs font-semibold text-muted-foreground">Deduction Breakdown by Reason</p>
          <div className="space-y-1">
            {byReason.map((r: any, i: number) => {
              const maxAmt = Math.max(1, ...byReason.map((x: any) => parseFloat(x.amount || 0)));
              return (
                <div key={i} className="flex items-center gap-2 text-xs">
                  <span className="w-40 truncate">{r.reason}</span>
                  <div className="flex-1 bg-muted rounded-full h-2"><div className="h-2 rounded-full bg-red-400" style={{ width: `${(parseFloat(r.amount || 0) / maxAmt) * 100}%` }} /></div>
                  <span className="w-24 text-right font-medium">{fmtCurrency(parseFloat(r.amount || 0))}</span>
                  <span className="w-12 text-right text-muted-foreground">{r.count}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'deduction_analysis')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'claim_number', label: 'Claim #' },
        { key: 'patient_name', label: 'Patient' },
        { key: 'tpa_name', label: 'TPA' },
        { key: 'claim_amount', label: 'Claimed', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'approved_amount', label: 'Approved', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'deduction_amount', label: 'Deducted', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)),
          className: () => 'text-red-600 font-medium' },
        { key: 'deduction_reason', label: 'Reason' },
        { key: 'deduction_pct', label: 'Ded %', align: 'right', fmt: (v: any) => `${parseFloat(v || 0).toFixed(1)}%` },
      ]} loading={isLoading} emptyText="No deduction data" />
    </div>
  );
}

function CopayCollectionReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-copay-collection", qs],
    queryFn: () => apiFetch(`/tpa/reports/copay-collection?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Co-pay Collection report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const summary = data?.summary || {};

  return (
    <div className="space-y-3">
      {summary.total_copay !== undefined && (
        <div className="grid grid-cols-4 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{fmtCurrency(summary.total_copay || 0)}</p><p className="text-xs text-muted-foreground">Total Co-pay Due</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-green-600">{fmtCurrency(summary.collected || 0)}</p><p className="text-xs text-muted-foreground">Collected</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold text-red-600">{fmtCurrency(summary.pending || 0)}</p><p className="text-xs text-muted-foreground">Pending</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.collection_rate || 0}%</p><p className="text-xs text-muted-foreground">Collection Rate</p></div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'copay_collection')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'patient_name', label: 'Patient' },
        { key: 'admission_number', label: 'Admission #' },
        { key: 'tpa_name', label: 'TPA' },
        { key: 'scheme_name', label: 'Scheme' },
        { key: 'total_bill', label: 'Total Bill', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'tpa_share', label: 'TPA Share', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'copay_amount', label: 'Co-pay', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'collected', label: 'Collected', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'collection_status', label: 'Status',
          className: (v: string) => v === 'collected' ? 'text-green-600' : v === 'partial' ? 'text-amber-600' : 'text-red-600' },
      ]} loading={isLoading} emptyText="No co-pay data" />
    </div>
  );
}

function SchemeRevenueReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-scheme-revenue", qs],
    queryFn: () => apiFetch(`/tpa/reports/scheme-revenue?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Scheme Revenue report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const monthlyData = data?.monthly || [];

  const maxMonthlyRev = Math.max(1, ...monthlyData.map((d: any) => parseFloat(d.revenue || 0)));

  return (
    <div className="space-y-3">
      {monthlyData.length > 0 && (
        <div className="border rounded-lg p-4">
          <p className="text-sm font-semibold mb-3">Monthly Revenue by Scheme</p>
          <div className="flex items-end gap-1 h-40">
            {monthlyData.map((d: any, i: number) => {
              const h = (parseFloat(d.revenue || 0) / maxMonthlyRev) * 100;
              return (
                <div key={i} className="flex-1 group relative flex flex-col items-center">
                  <div className="w-full bg-blue-500 rounded-t hover:bg-blue-600 transition-colors" style={{ height: `${Math.max(1, h)}%` }} />
                  <span className="text-[8px] text-muted-foreground mt-1">{d.month}</span>
                  <div className="hidden group-hover:block absolute bottom-full left-1/2 -translate-x-1/2 bg-foreground text-background text-[9px] px-1.5 py-0.5 rounded whitespace-nowrap z-10 mb-1">
                    {d.month}: {fmtCurrency(parseFloat(d.revenue || 0))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'scheme_revenue')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'scheme_name', label: 'Scheme / Plan' },
        { key: 'tpa_name', label: 'TPA' },
        { key: 'patient_count', label: 'Patients', align: 'right' },
        { key: 'total_billed', label: 'Billed', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'total_approved', label: 'Approved', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'total_settled', label: 'Settled', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'outstanding', label: 'Outstanding', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'avg_settlement_days', label: 'Avg TAT (d)', align: 'right' },
      ]} loading={isLoading} emptyText="No scheme revenue data" />
    </div>
  );
}

function CorporateOutstandingReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-corporate-outstanding", qs],
    queryFn: () => apiFetch(`/tpa/reports/corporate-outstanding?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Corporate Outstanding report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];

  return (
    <div className="space-y-3">
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'corporate_outstanding')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'corporate_name', label: 'Corporate / Employer' },
        { key: 'tpa_name', label: 'TPA' },
        { key: 'total_employees', label: 'Employees', align: 'right' },
        { key: 'total_claims', label: 'Claims', align: 'right' },
        { key: 'total_billed', label: 'Billed', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'bucket_0_30', label: '0-30d', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'bucket_31_60', label: '31-60d', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'bucket_61_90', label: '61-90d', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)),
          className: (v: any) => parseFloat(v || 0) > 0 ? 'text-amber-600' : '' },
        { key: 'bucket_above_90', label: '90d+', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)),
          className: (v: any) => parseFloat(v || 0) > 0 ? 'text-red-600 font-medium' : '' },
        { key: 'total_outstanding', label: 'Total', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
      ]} loading={isLoading} emptyText="No corporate outstanding data" />
    </div>
  );
}

function ReconciliationReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-reconciliation", qs],
    queryFn: () => apiFetch(`/tpa/reports/reconciliation?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Reconciliation report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const summary = data?.summary || {};

  return (
    <div className="space-y-3">
      {summary.total_billed !== undefined && (
        <div className="border rounded-lg p-4 space-y-2">
          <p className="text-sm font-semibold">TPA Reconciliation Statement</p>
          <div className="grid grid-cols-2 gap-4 max-w-lg text-sm">
            <div className="flex justify-between"><span>Total Billed</span><span className="font-bold">{fmtCurrency(summary.total_billed || 0)}</span></div>
            <div className="flex justify-between"><span>Total Received</span><span className="font-bold text-green-600">{fmtCurrency(summary.total_received || 0)}</span></div>
            <div className="flex justify-between"><span>Deductions</span><span className="font-bold text-red-600">{fmtCurrency(summary.total_deductions || 0)}</span></div>
            <div className="flex justify-between"><span>Pending</span><span className="font-bold text-amber-600">{fmtCurrency(summary.total_pending || 0)}</span></div>
            <div className="flex justify-between border-t pt-1"><span className="font-medium">Net Difference</span><span className="font-bold">{fmtCurrency(summary.net_difference || 0)}</span></div>
            <div className="flex justify-between border-t pt-1"><span className="font-medium">Recovery Rate</span><span className="font-bold">{summary.recovery_rate || 0}%</span></div>
          </div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'tpa_reconciliation')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'tpa_name', label: 'TPA' },
        { key: 'month', label: 'Month' },
        { key: 'claims_count', label: 'Claims', align: 'right' },
        { key: 'billed_amount', label: 'Billed', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'received_amount', label: 'Received', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'deduction_amount', label: 'Deductions', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)),
          className: (v: any) => parseFloat(v || 0) > 0 ? 'text-red-600' : '' },
        { key: 'pending_amount', label: 'Pending', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'recovery_rate', label: 'Recovery %', align: 'right',
          className: (v: any) => {
            const pct = parseFloat(v || 0);
            return pct < 70 ? 'text-red-600 font-medium' : pct < 85 ? 'text-amber-600' : 'text-green-600';
          },
          fmt: (v: any) => `${parseFloat(v || 0).toFixed(1)}%` },
      ]} loading={isLoading} emptyText="No reconciliation data" />
    </div>
  );
}

function PerformanceReports() {
  const [report, setReport] = useState("denial-rate");
  const filters = useFilters();

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={report} onChange={e => setReport(e.target.value)}>
          <option value="denial-rate">Denial Rate</option>
          <option value="query-rate">Query Rate</option>
          <option value="approval-rate">Pre-auth Approval Rate</option>
          <option value="claim-tat">Claim TAT</option>
        </select>
      </div>
      <FilterBar {...filters} />
      {report === 'denial-rate' && <DenialRateReport filters={filters} />}
      {report === 'query-rate' && <QueryRateReport filters={filters} />}
      {report === 'approval-rate' && <ApprovalRateReport filters={filters} />}
      {report === 'claim-tat' && <ClaimTatReport filters={filters} />}
    </div>
  );
}

function DenialRateReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-denial-rate", qs],
    queryFn: () => apiFetch(`/tpa/reports/denial-rate?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Denial Rate report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const topReasons = data?.top_reasons || [];
  const trend = data?.trend || [];

  const maxTrendVal = Math.max(1, ...trend.map((d: any) => parseFloat(d.denial_rate || 0)));

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-4">
        {topReasons.length > 0 && (
          <div className="border rounded-lg p-4">
            <p className="text-sm font-semibold mb-3">Top 5 Denial Reasons</p>
            <div className="space-y-2">
              {topReasons.slice(0, 5).map((r: any, i: number) => {
                const maxCount = Math.max(1, ...topReasons.slice(0, 5).map((x: any) => x.count));
                return (
                  <div key={i} className="flex items-center gap-2 text-xs">
                    <span className="w-4 text-right text-muted-foreground font-bold">{i + 1}</span>
                    <span className="w-32 truncate" title={r.reason}>{r.reason}</span>
                    <div className="flex-1 bg-muted rounded-full h-2"><div className="h-2 rounded-full bg-red-500" style={{ width: `${(r.count / maxCount) * 100}%` }} /></div>
                    <span className="w-8 text-right font-medium">{r.count}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {trend.length > 0 && (
          <div className="border rounded-lg p-4">
            <p className="text-sm font-semibold mb-3">Denial Rate Trend</p>
            <div className="flex items-end gap-[2px] h-32">
              {trend.map((d: any, i: number) => {
                const h = (parseFloat(d.denial_rate || 0) / maxTrendVal) * 100;
                const rate = parseFloat(d.denial_rate || 0);
                const color = rate > 15 ? 'bg-red-500' : rate > 10 ? 'bg-amber-500' : 'bg-green-500';
                return (
                  <div key={i} className="flex-1 group relative">
                    <div className={`${color} rounded-t hover:opacity-80 transition-opacity`} style={{ height: `${Math.max(1, h)}%` }} />
                    <div className="hidden group-hover:block absolute bottom-full left-1/2 -translate-x-1/2 bg-foreground text-background text-[9px] px-1.5 py-0.5 rounded whitespace-nowrap z-10 mb-1">
                      {d.month}: {rate.toFixed(1)}%
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex justify-between text-[9px] text-muted-foreground mt-1">
              <span>{trend[0]?.month || ''}</span>
              <span>{trend[trend.length - 1]?.month || ''}</span>
            </div>
            <div className="flex gap-3 mt-2 text-[10px]">
              <div className="flex items-center gap-1"><div className="w-2 h-2 bg-green-500 rounded" />Under 10%</div>
              <div className="flex items-center gap-1"><div className="w-2 h-2 bg-amber-500 rounded" />10-15%</div>
              <div className="flex items-center gap-1"><div className="w-2 h-2 bg-red-500 rounded" />Over 15%</div>
            </div>
          </div>
        )}
      </div>
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'denial_rate')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'tpa_name', label: 'TPA' },
        { key: 'total_claims', label: 'Total Claims', align: 'right' },
        { key: 'denied_claims', label: 'Denied', align: 'right' },
        { key: 'denial_rate', label: 'Denial %', align: 'right',
          className: (v: any) => {
            const pct = parseFloat(v || 0);
            return pct > 15 ? 'text-red-600 font-bold' : pct > 10 ? 'text-amber-600 font-medium' : '';
          },
          fmt: (v: any) => `${parseFloat(v || 0).toFixed(1)}%` },
        { key: 'denied_amount', label: 'Denied Amount', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'top_reason', label: 'Top Reason' },
      ]} loading={isLoading} emptyText="No denial data" />
    </div>
  );
}

function QueryRateReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-query-rate", qs],
    queryFn: () => apiFetch(`/tpa/reports/query-rate?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Query Rate report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const frequentReasons = data?.frequent_reasons || [];

  return (
    <div className="space-y-3">
      {frequentReasons.length > 0 && (
        <div className="border rounded-lg p-4">
          <p className="text-sm font-semibold mb-3">Most Frequent Query Reasons</p>
          <div className="space-y-2">
            {frequentReasons.map((r: any, i: number) => {
              const maxCount = Math.max(1, ...frequentReasons.map((x: any) => x.count));
              return (
                <div key={i} className="flex items-center gap-2 text-xs">
                  <span className="w-4 text-right text-muted-foreground font-bold">{i + 1}</span>
                  <span className="w-48 truncate" title={r.reason}>{r.reason}</span>
                  <div className="flex-1 bg-muted rounded-full h-2"><div className="h-2 rounded-full bg-amber-500" style={{ width: `${(r.count / maxCount) * 100}%` }} /></div>
                  <span className="w-8 text-right font-medium">{r.count}</span>
                  <span className="w-12 text-right text-muted-foreground">{r.pct}%</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'query_rate')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'tpa_name', label: 'TPA' },
        { key: 'total_claims', label: 'Total Claims', align: 'right' },
        { key: 'queries_raised', label: 'Queries Raised', align: 'right' },
        { key: 'query_rate', label: 'Query %', align: 'right',
          className: (v: any) => {
            const pct = parseFloat(v || 0);
            return pct > 30 ? 'text-red-600 font-medium' : pct > 20 ? 'text-amber-600' : '';
          },
          fmt: (v: any) => `${parseFloat(v || 0).toFixed(1)}%` },
        { key: 'avg_response_hours', label: 'Avg Response (hrs)', align: 'right' },
        { key: 'top_query_reason', label: 'Top Reason' },
      ]} loading={isLoading} emptyText="No query rate data" />
    </div>
  );
}

function ApprovalRateReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-approval-rate", qs],
    queryFn: () => apiFetch(`/tpa/reports/approval-rate?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Approval Rate report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];
  const summary = data?.summary || {};

  return (
    <div className="space-y-3">
      {summary.total !== undefined && (
        <div className="grid grid-cols-5 gap-3">
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.total}</p><p className="text-xs text-muted-foreground">Total Pre-auths</p></div>
          <div className="bg-green-50 rounded p-2 text-center"><p className="text-lg font-bold text-green-600">{summary.approved || 0}</p><p className="text-xs text-muted-foreground">Approved</p></div>
          <div className="bg-amber-50 rounded p-2 text-center"><p className="text-lg font-bold text-amber-600">{summary.partial || 0}</p><p className="text-xs text-muted-foreground">Partially Approved</p></div>
          <div className="bg-red-50 rounded p-2 text-center"><p className="text-lg font-bold text-red-600">{summary.denied || 0}</p><p className="text-xs text-muted-foreground">Denied</p></div>
          <div className="bg-muted/30 rounded p-2 text-center"><p className="text-lg font-bold">{summary.approval_rate || 0}%</p><p className="text-xs text-muted-foreground">Approval Rate</p></div>
        </div>
      )}
      {summary.total > 0 && (
        <div className="border rounded-lg p-4">
          <p className="text-sm font-semibold mb-3">Approval Breakdown</p>
          <div className="flex h-6 rounded-full overflow-hidden">
            {[
              { pct: ((summary.approved || 0) / summary.total) * 100, color: 'bg-green-500', label: 'Approved' },
              { pct: ((summary.partial || 0) / summary.total) * 100, color: 'bg-amber-500', label: 'Partial' },
              { pct: ((summary.denied || 0) / summary.total) * 100, color: 'bg-red-500', label: 'Denied' },
              { pct: ((summary.pending || 0) / summary.total) * 100, color: 'bg-gray-300', label: 'Pending' },
            ].filter(s => s.pct > 0).map((s, i) => (
              <div key={i} className={`${s.color} relative group`} style={{ width: `${s.pct}%` }} title={`${s.label}: ${s.pct.toFixed(1)}%`}>
                <div className="hidden group-hover:block absolute bottom-full left-1/2 -translate-x-1/2 bg-foreground text-background text-[9px] px-1.5 py-0.5 rounded whitespace-nowrap z-10 mb-1">
                  {s.label}: {s.pct.toFixed(1)}%
                </div>
              </div>
            ))}
          </div>
          <div className="flex gap-4 mt-2 text-[10px]">
            <div className="flex items-center gap-1"><div className="w-2 h-2 bg-green-500 rounded" />Approved</div>
            <div className="flex items-center gap-1"><div className="w-2 h-2 bg-amber-500 rounded" />Partial</div>
            <div className="flex items-center gap-1"><div className="w-2 h-2 bg-red-500 rounded" />Denied</div>
            <div className="flex items-center gap-1"><div className="w-2 h-2 bg-gray-300 rounded" />Pending</div>
          </div>
        </div>
      )}
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'approval_rate')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'tpa_name', label: 'TPA' },
        { key: 'total_preauths', label: 'Total', align: 'right' },
        { key: 'approved', label: 'Approved', align: 'right' },
        { key: 'partially_approved', label: 'Partial', align: 'right' },
        { key: 'denied', label: 'Denied', align: 'right' },
        { key: 'approval_rate', label: 'Approval %', align: 'right',
          className: (v: any) => {
            const pct = parseFloat(v || 0);
            return pct < 60 ? 'text-red-600 font-bold' : pct < 75 ? 'text-amber-600 font-medium' : 'text-green-600';
          },
          fmt: (v: any) => `${parseFloat(v || 0).toFixed(1)}%` },
        { key: 'avg_approved_amount', label: 'Avg Approved', align: 'right', fmt: (v: any) => fmtCurrency(parseFloat(v || 0)) },
        { key: 'avg_tat_hours', label: 'Avg TAT (hrs)', align: 'right' },
      ]} loading={isLoading} emptyText="No approval rate data" />
    </div>
  );
}

function ClaimTatReport({ filters }: { filters: ReturnType<typeof useFilters> }) {
  const qs = buildQuery(filters);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tpa-rpt-claim-tat", qs],
    queryFn: () => apiFetch(`/tpa/reports/claim-tat?${qs}`),
  });
  if (isError) return <ErrorPanel message="Failed to load Claim TAT report" onRetry={() => refetch()} />;
  const rows = data?.rows || [];

  const BENCHMARKS: Record<string, number> = {
    submission_to_ack: 3,
    ack_to_processing: 7,
    processing_to_settlement: 30,
    total: 45,
  };

  return (
    <div className="space-y-3">
      <div className="bg-blue-50 border border-blue-200 rounded p-3 text-sm">
        <p className="font-medium text-blue-700">Claim TAT Benchmarks</p>
        <div className="flex gap-6 mt-1 text-xs text-blue-600">
          <span>Submission to Ack: {BENCHMARKS.submission_to_ack}d</span>
          <span>Ack to Processing: {BENCHMARKS.ack_to_processing}d</span>
          <span>Processing to Settlement: {BENCHMARKS.processing_to_settlement}d</span>
          <span>Total: {BENCHMARKS.total}d</span>
        </div>
      </div>
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => exportCSV(rows, 'claim_tat')} disabled={rows.length === 0}><Download className="h-3 w-3 mr-1" />Export CSV</Button></div>
      <ReportTable data={rows} columns={[
        { key: 'tpa_name', label: 'TPA' },
        { key: 'total_claims', label: 'Claims', align: 'right' },
        { key: 'avg_sub_to_ack', label: 'Sub→Ack (d)', align: 'right',
          className: (v: any) => parseFloat(v || 0) > BENCHMARKS.submission_to_ack ? 'text-red-600 font-medium' : 'text-green-600',
          fmt: (v: any) => v != null ? parseFloat(v).toFixed(1) : '-' },
        { key: 'avg_ack_to_proc', label: 'Ack→Proc (d)', align: 'right',
          className: (v: any) => parseFloat(v || 0) > BENCHMARKS.ack_to_processing ? 'text-red-600 font-medium' : 'text-green-600',
          fmt: (v: any) => v != null ? parseFloat(v).toFixed(1) : '-' },
        { key: 'avg_proc_to_settle', label: 'Proc→Settle (d)', align: 'right',
          className: (v: any) => parseFloat(v || 0) > BENCHMARKS.processing_to_settlement ? 'text-red-600 font-medium' : 'text-green-600',
          fmt: (v: any) => v != null ? parseFloat(v).toFixed(1) : '-' },
        { key: 'avg_total_tat', label: 'Total TAT (d)', align: 'right',
          className: (v: any) => parseFloat(v || 0) > BENCHMARKS.total ? 'text-red-600 font-bold' : 'text-green-600',
          fmt: (v: any) => v != null ? parseFloat(v).toFixed(1) : '-' },
        { key: 'within_benchmark', label: 'Within Benchmark', align: 'right',
          fmt: (v: any, row: any) => {
            if (v == null || row?.total_claims == null) return '-';
            return `${v}/${row.total_claims}`;
          }},
        { key: 'benchmark_compliance', label: 'Compliance %', align: 'right',
          className: (v: any) => {
            const pct = parseFloat(v || 0);
            return pct < 70 ? 'text-red-600 font-bold' : pct < 85 ? 'text-amber-600 font-medium' : 'text-green-600';
          },
          fmt: (v: any) => `${parseFloat(v || 0).toFixed(1)}%` },
      ]} loading={isLoading} emptyText="No Claim TAT data" />
    </div>
  );
}

function ManagementTab() {
  return (
    <div className="border rounded-lg p-8 text-center space-y-3">
      <BarChart3 className="h-12 w-12 text-muted-foreground mx-auto" />
      <h3 className="text-lg font-semibold">Management Dashboard</h3>
      <p className="text-sm text-muted-foreground max-w-md mx-auto">
        The Management Dashboard with KPI cards, trend charts, and executive summary is available as a separate module.
      </p>
      <a href="/tpa-insurance" className="text-sm text-blue-600 hover:underline inline-flex items-center gap-1">
        Go to TPA / Insurance Dashboard <ChevronRight className="h-4 w-4" />
      </a>
    </div>
  );
}
