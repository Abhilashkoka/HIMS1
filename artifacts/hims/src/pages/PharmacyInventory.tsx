import { authFetch } from "@/lib/authFetch";
import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  Package, Search, AlertTriangle, Clock, Thermometer, BarChart3,
  TrendingUp, ShoppingCart, Eye, Plus, CheckCircle, XCircle,
  ArrowRight, FileText, ChevronRight, RefreshCw
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error(await r.text()); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };

type InvTab = "stock" | "expiry" | "indents" | "consumption" | "dsoh" | "coldchain";

function ErrorPanel({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div className="border border-red-200 bg-red-50 rounded-lg p-6 text-center">
      <AlertTriangle className="h-6 w-6 text-red-500 mx-auto mb-2" />
      <p className="text-sm text-red-700 font-medium">{message || "Failed to load data"}</p>
      {onRetry && <Button variant="outline" size="sm" className="mt-3" onClick={onRetry}><RefreshCw className="h-3 w-3 mr-1" />Retry</Button>}
    </div>
  );
}

const EXPIRY_COLORS: Record<string, string> = {
  expired: "bg-gray-800 text-white",
  critical: "bg-red-100 text-red-700",
  warning: "bg-orange-100 text-orange-700",
  watch: "bg-yellow-100 text-yellow-700",
  ok: "bg-green-100 text-green-700",
};

const RISK_COLORS: Record<string, string> = {
  critical: "bg-red-100 text-red-700",
  low: "bg-orange-100 text-orange-700",
  ok: "bg-green-100 text-green-700",
  overstocked: "bg-blue-100 text-blue-700",
  no_data: "bg-gray-100 text-gray-500",
};

export default function PharmacyInventory() {
  const [tab, setTab] = useState<InvTab>("stock");

  const { data: stats } = useQuery({
    queryKey: ["pharm-inv-stats"],
    queryFn: () => apiFetch("/pharmacy/inventory/stats"),
  });

  const TABS: { id: InvTab; label: string; icon: any }[] = [
    { id: "stock", label: "Stock Ledger", icon: Package },
    { id: "expiry", label: "Near-Expiry", icon: AlertTriangle },
    { id: "indents", label: "Indents", icon: ShoppingCart },
    { id: "consumption", label: "Consumption", icon: TrendingUp },
    { id: "dsoh", label: "DSoH Risk", icon: BarChart3 },
    { id: "coldchain", label: "Cold Chain", icon: Thermometer },
  ];

  return (
    <div className="space-y-4">
      {stats && (
        <div className="grid grid-cols-4 gap-3">
          <div className="border rounded-lg p-3 bg-background">
            <div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">Unique Drugs</p><Package className="h-4 w-4 text-muted-foreground" /></div>
            <p className="text-lg font-bold mt-1">{stats.unique_drugs}</p>
            <p className="text-[11px] text-muted-foreground">{parseInt(stats.total_units).toLocaleString()} total units</p>
          </div>
          <div className="border rounded-lg p-3 bg-background">
            <div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">Stock Value</p><FileText className="h-4 w-4 text-muted-foreground" /></div>
            <p className="text-lg font-bold mt-1">Rs. {parseFloat(stats.total_stock_value || 0).toLocaleString('en-IN')}</p>
          </div>
          <div className="border rounded-lg p-3 bg-background">
            <div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">Near-Expiry</p><AlertTriangle className="h-4 w-4 text-red-500" /></div>
            <p className="text-lg font-bold mt-1 text-red-600">{stats.near_expiry_critical}</p>
            <p className="text-[11px] text-muted-foreground">{stats.expired_batches} expired</p>
          </div>
          <div className="border rounded-lg p-3 bg-background">
            <div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">Cold Chain</p><Thermometer className="h-4 w-4 text-blue-500" /></div>
            <p className="text-lg font-bold mt-1">{stats.cold_chain_items}</p>
            <p className="text-[11px] text-muted-foreground">{stats.pending_indents} pending indents</p>
          </div>
        </div>
      )}

      <div className="flex gap-1 border-b overflow-x-auto">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-sm font-medium border-b-2 transition-all flex items-center gap-1.5 whitespace-nowrap ${tab === t.id ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>

      {tab === "stock" && <StockLedger />}
      {tab === "expiry" && <NearExpiryDashboard />}
      {tab === "indents" && <IndentsTab />}
      {tab === "consumption" && <ConsumptionTab />}
      {tab === "dsoh" && <DsohRiskMatrix />}
      {tab === "coldchain" && <ColdChainDashboard />}
    </div>
  );
}

// ===================== STOCK LEDGER =====================

function StockLedger() {
  const [search, setSearch] = useState("");
  const [expiryFilter, setExpiryFilter] = useState("");
  const [viewMode, setViewMode] = useState<"batch" | "summary">("summary");

  const { data: batchStock, isLoading: loadingBatch, isError: batchError, refetch: refetchBatch } = useQuery({
    queryKey: ["pharm-stock", search, expiryFilter],
    queryFn: () => apiFetch(`/pharmacy/inventory/stock?q=${encodeURIComponent(search)}&expiry=${expiryFilter}`),
    enabled: viewMode === "batch",
  });

  const { data: summaryStock, isLoading: loadingSummary, isError: summaryError, refetch: refetchSummary } = useQuery({
    queryKey: ["pharm-stock-summary"],
    queryFn: () => apiFetch("/pharmacy/inventory/stock/summary"),
    enabled: viewMode === "summary",
  });

  const filteredSummary = useMemo(() => {
    if (!summaryStock || !search) return summaryStock || [];
    return summaryStock.filter((s: any) =>
      s.brand_name?.toLowerCase().includes(search.toLowerCase()) ||
      s.generic_name?.toLowerCase().includes(search.toLowerCase())
    );
  }, [summaryStock, search]);

  const isLoading = viewMode === "batch" ? loadingBatch : loadingSummary;
  const isError = viewMode === "batch" ? batchError : summaryError;
  const refetch = viewMode === "batch" ? refetchBatch : refetchSummary;
  const data = viewMode === "batch" ? batchStock : filteredSummary;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8 h-8 text-sm" placeholder="Search drugs..." value={search} onChange={e => setSearch(e.target.value)} data-testid="stock-search" />
        </div>
        {viewMode === "batch" && (
          <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={expiryFilter} onChange={e => setExpiryFilter(e.target.value)}>
            <option value="">All Expiry</option>
            <option value="critical">Critical (0-30d)</option>
            <option value="warning">Warning (31-60d)</option>
            <option value="watch">Watch (61-90d)</option>
          </select>
        )}
        <div className="flex border rounded-md overflow-hidden">
          <button className={`px-3 py-1.5 text-xs ${viewMode === 'summary' ? 'bg-primary text-primary-foreground' : 'bg-background'}`} onClick={() => setViewMode('summary')}>Summary</button>
          <button className={`px-3 py-1.5 text-xs ${viewMode === 'batch' ? 'bg-primary text-primary-foreground' : 'bg-background'}`} onClick={() => setViewMode('batch')}>By Batch</button>
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2.5 font-medium">Drug</th>
              {viewMode === "batch" && <th className="text-left p-2.5 font-medium">Batch</th>}
              {viewMode === "batch" && <th className="text-center p-2.5 font-medium">Expiry</th>}
              {viewMode === "summary" && <th className="text-center p-2.5 font-medium">Batches</th>}
              {viewMode === "summary" && <th className="text-center p-2.5 font-medium">Nearest Expiry</th>}
              <th className="text-right p-2.5 font-medium">Available</th>
              {viewMode === "batch" && <th className="text-right p-2.5 font-medium">Reserved</th>}
              {viewMode === "summary" && <th className="text-right p-2.5 font-medium">Reserved</th>}
              <th className="text-right p-2.5 font-medium">MRP</th>
              <th className="text-right p-2.5 font-medium">Value</th>
              <th className="text-center p-2.5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isError ? (
              <tr><td colSpan={8} className="p-4"><ErrorPanel message="Failed to load stock data" onRetry={() => refetch()} /></td></tr>
            ) : isLoading ? (
              <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : !data || data.length === 0 ? (
              <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">No stock found</td></tr>
            ) : (
              data.map((item: any, idx: number) => (
                <tr key={idx} className="hover:bg-muted/30">
                  <td className="p-2.5">
                    <p className="font-medium text-sm">{item.brand_name}</p>
                    <p className="text-xs text-muted-foreground">{item.generic_name} {item.strength && `| ${item.strength}`}</p>
                  </td>
                  {viewMode === "batch" && <td className="p-2.5 font-mono text-xs">{item.batch_no}</td>}
                  {viewMode === "batch" && (
                    <td className="p-2.5 text-center">
                      <span className={`text-xs px-1.5 py-0.5 rounded ${EXPIRY_COLORS[item.expiry_status]}`}>
                        {item.days_to_expiry <= 0 ? 'Expired' : `${item.days_to_expiry}d`}
                      </span>
                    </td>
                  )}
                  {viewMode === "summary" && <td className="p-2.5 text-center">{item.batch_count}</td>}
                  {viewMode === "summary" && (
                    <td className="p-2.5 text-center">
                      <span className={`text-xs px-1.5 py-0.5 rounded ${EXPIRY_COLORS[item.expiry_status]}`}>
                        {item.nearest_expiry ? new Date(item.nearest_expiry).toLocaleDateString() : '-'}
                      </span>
                    </td>
                  )}
                  <td className="p-2.5 text-right font-semibold">{viewMode === 'summary' ? item.total_available : item.qty_available}</td>
                  <td className="p-2.5 text-right text-muted-foreground">{viewMode === 'summary' ? item.total_reserved : item.qty_reserved}</td>
                  <td className="p-2.5 text-right">Rs. {parseFloat(item.mrp).toFixed(2)}</td>
                  <td className="p-2.5 text-right text-xs">Rs. {parseFloat(item.stock_value || (item.qty_available || item.total_available) * (item.unit_cost || item.avg_unit_cost || 0)).toFixed(0)}</td>
                  <td className="p-2.5 text-center">
                    <StockBar available={parseInt(viewMode === 'summary' ? item.total_available : item.qty_available)} max={200} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StockBar({ available, max }: { available: number; max: number }) {
  const pct = Math.min(100, (available / max) * 100);
  const color = pct < 15 ? 'bg-red-500' : pct < 40 ? 'bg-amber-500' : 'bg-green-500';
  return (
    <div className="w-16 mx-auto">
      <div className="bg-muted rounded-full h-1.5"><div className={`h-1.5 rounded-full ${color}`} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

// ===================== NEAR-EXPIRY DASHBOARD =====================

function NearExpiryDashboard() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["near-expiry"],
    queryFn: () => apiFetch("/pharmacy/inventory/near-expiry"),
  });

  if (isLoading) return <p className="text-center text-muted-foreground py-8">Loading...</p>;
  if (isError) return <ErrorPanel message="Failed to load near-expiry data" onRetry={() => refetch()} />;
  const summary = data?.summary || {};
  const items = data?.items || [];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-5 gap-3">
        <div className="border-2 border-gray-800 rounded-lg p-3 text-center">
          <p className="text-3xl font-bold">{summary.expired || 0}</p>
          <p className="text-xs font-medium text-gray-600">Expired</p>
        </div>
        <div className="border-2 border-red-400 rounded-lg p-3 text-center">
          <p className="text-3xl font-bold text-red-600">{summary.critical || 0}</p>
          <p className="text-xs font-medium text-red-600">Critical (0-30d)</p>
        </div>
        <div className="border-2 border-orange-400 rounded-lg p-3 text-center">
          <p className="text-3xl font-bold text-orange-600">{summary.warning || 0}</p>
          <p className="text-xs font-medium text-orange-600">Warning (31-60d)</p>
        </div>
        <div className="border-2 border-yellow-400 rounded-lg p-3 text-center">
          <p className="text-3xl font-bold text-yellow-600">{summary.watch || 0}</p>
          <p className="text-xs font-medium text-yellow-600">Watch (61-90d)</p>
        </div>
        <div className="border rounded-lg p-3 text-center">
          <p className="text-lg font-bold">Rs. {parseFloat(summary.total_value || 0).toLocaleString('en-IN')}</p>
          <p className="text-xs font-medium text-muted-foreground">At-Risk Value</p>
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-center p-2.5 font-medium w-24">Urgency</th>
              <th className="text-left p-2.5 font-medium">Drug</th>
              <th className="text-left p-2.5 font-medium">Batch</th>
              <th className="text-center p-2.5 font-medium">Expiry</th>
              <th className="text-center p-2.5 font-medium">Days Left</th>
              <th className="text-right p-2.5 font-medium">Qty</th>
              <th className="text-right p-2.5 font-medium">Value</th>
              <th className="text-left p-2.5 font-medium">Location</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {items.length === 0 ? (
              <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">No near-expiry items</td></tr>
            ) : (
              items.map((item: any) => (
                <tr key={item.id} className="hover:bg-muted/30">
                  <td className="p-2.5 text-center"><span className={`text-xs px-2 py-0.5 rounded font-medium ${EXPIRY_COLORS[item.urgency]}`}>{item.urgency}</span></td>
                  <td className="p-2.5"><p className="font-medium">{item.brand_name}</p><p className="text-xs text-muted-foreground">{item.generic_name}</p></td>
                  <td className="p-2.5 font-mono text-xs">{item.batch_no}</td>
                  <td className="p-2.5 text-center text-xs">{new Date(item.expiry_date).toLocaleDateString()}</td>
                  <td className="p-2.5 text-center font-bold">{parseInt(item.days_to_expiry) <= 0 ? <span className="text-red-600">EXPIRED</span> : item.days_to_expiry}</td>
                  <td className="p-2.5 text-right">{item.qty_available}</td>
                  <td className="p-2.5 text-right text-xs">Rs. {parseFloat(item.stock_value).toFixed(0)}</td>
                  <td className="p-2.5 text-xs">{item.rack_code ? `${item.rack_code}-${item.shelf}-${item.bin}` : '-'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ===================== INDENTS TAB =====================

function IndentsTab() {
  const [statusFilter, setStatusFilter] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [showCandidates, setShowCandidates] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: indents, isLoading } = useQuery({
    queryKey: ["pharm-indents", statusFilter],
    queryFn: () => apiFetch(`/pharmacy/inventory/indents?${statusFilter ? `status=${statusFilter}` : ''}`),
  });

  const { data: candidates } = useQuery({
    queryKey: ["indent-candidates"],
    queryFn: () => apiFetch("/pharmacy/inventory/auto-indent-candidates"),
    enabled: showCandidates,
  });

  const updateStatus = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/inventory/indents/${id}/status`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharm-indents"] }); toast({ title: "Indent updated" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const createIndent = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/inventory/indents", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharm-indents"] }); setShowCreate(false); setShowCandidates(false); toast({ title: "Indent created" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
            <option value="">All Status</option>
            <option value="draft">Draft</option>
            <option value="submitted">Submitted</option>
            <option value="approved">Approved</option>
            <option value="converted_to_po">Converted to PO</option>
          </select>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowCandidates(true)} data-testid="btn-auto-indent">
            <AlertTriangle className="h-4 w-4 mr-1" />Auto-Indent Candidates
          </Button>
          <Button size="sm" onClick={() => setShowCreate(true)} data-testid="btn-new-indent"><Plus className="h-4 w-4 mr-1" />New Indent</Button>
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2.5 font-medium">Indent #</th>
              <th className="text-left p-2.5 font-medium">Requested By</th>
              <th className="text-center p-2.5 font-medium">Items</th>
              <th className="text-left p-2.5 font-medium">Date</th>
              <th className="text-center p-2.5 font-medium">Status</th>
              <th className="text-center p-2.5 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isLoading ? (
              <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : !indents || indents.length === 0 ? (
              <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">No indents found</td></tr>
            ) : (
              indents.map((ind: any) => {
                const items = typeof ind.items === 'string' ? JSON.parse(ind.items) : ind.items || [];
                return (
                  <tr key={ind.id} className="hover:bg-muted/30">
                    <td className="p-2.5 font-mono text-xs">{ind.indent_number}</td>
                    <td className="p-2.5">{ind.requested_by}</td>
                    <td className="p-2.5 text-center">{items.length}</td>
                    <td className="p-2.5 text-xs">{new Date(ind.indent_date || ind.created_at).toLocaleDateString()}</td>
                    <td className="p-2.5 text-center">
                      <span className={`text-xs px-2 py-0.5 rounded ${ind.status === 'approved' ? 'bg-green-100 text-green-700' : ind.status === 'submitted' ? 'bg-blue-100 text-blue-700' : ind.status === 'draft' ? 'bg-gray-100 text-gray-700' : 'bg-amber-100 text-amber-700'}`}>{ind.status}</span>
                    </td>
                    <td className="p-2.5 text-center">
                      <div className="flex items-center justify-center gap-1">
                        {ind.status === 'draft' && <Button variant="outline" size="sm" className="h-6 text-xs" onClick={() => updateStatus.mutate({ id: ind.id, data: { status: 'submitted' } })}>Submit</Button>}
                        {ind.status === 'submitted' && <Button variant="outline" size="sm" className="h-6 text-xs" onClick={() => updateStatus.mutate({ id: ind.id, data: { status: 'approved', approved_by: 'Admin' } })}>Approve</Button>}
                        {ind.status === 'approved' && <Button variant="outline" size="sm" className="h-6 text-xs" onClick={() => updateStatus.mutate({ id: ind.id, data: { status: 'converted_to_po' } })}>Convert to PO</Button>}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={showCandidates} onOpenChange={setShowCandidates}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Auto-Indent Candidates (Low Stock)</DialogTitle></DialogHeader>
          <div className="space-y-3 pt-2">
            <p className="text-xs text-muted-foreground">Drugs below reorder level based on consumption patterns. Select to create indent.</p>
            {candidates && candidates.length > 0 ? (
              <>
                <div className="border rounded-lg overflow-hidden">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/50">
                      <tr>
                        <th className="text-left p-2">Drug</th>
                        <th className="text-right p-2">Current Stock</th>
                        <th className="text-right p-2">Avg Daily</th>
                        <th className="text-right p-2">DSoH</th>
                        <th className="text-right p-2">Suggested Qty</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {candidates.map((c: any) => (
                        <tr key={c.drug_id} className="hover:bg-muted/30">
                          <td className="p-2"><p className="font-medium">{c.brand_name}</p><p className="text-muted-foreground">{c.generic_name}</p></td>
                          <td className="p-2 text-right font-semibold">{c.current_stock}</td>
                          <td className="p-2 text-right">{c.avg_daily}</td>
                          <td className="p-2 text-right"><span className={`px-1.5 py-0.5 rounded ${parseFloat(c.dsoh) < 7 ? 'bg-red-100 text-red-700 font-bold' : parseFloat(c.dsoh) < 14 ? 'bg-orange-100 text-orange-700' : ''}`}>{c.dsoh}d</span></td>
                          <td className="p-2 text-right">{c.suggested_qty}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Button className="w-full" onClick={() => {
                  createIndent.mutate({
                    requested_by: 'Auto-Indent System',
                    items: candidates.map((c: any) => ({
                      drug_id: c.drug_id, drug_name: c.brand_name, generic_name: c.generic_name,
                      current_stock: parseInt(c.current_stock), reorder_level: Math.round(parseFloat(c.avg_daily) * 14),
                      requested_qty: parseInt(c.suggested_qty) || 30,
                    })),
                    status: 'draft',
                    notes: 'Auto-generated indent based on consumption analysis',
                  });
                }} disabled={createIndent.isPending} data-testid="btn-create-auto-indent">
                  {createIndent.isPending ? "Creating..." : `Create Draft Indent (${candidates.length} items)`}
                </Button>
              </>
            ) : <p className="text-center text-muted-foreground py-4">All drugs are adequately stocked</p>}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>New Pharmacy Indent</DialogTitle></DialogHeader>
          <ManualIndentForm onDone={() => { setShowCreate(false); qc.invalidateQueries({ queryKey: ["pharm-indents"] }); }} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ManualIndentForm({ onDone }: { onDone: () => void }) {
  const [requestedBy, setRequestedBy] = useState("");
  const [notes, setNotes] = useState("");
  const [searchQ, setSearchQ] = useState("");
  const [items, setItems] = useState<any[]>([]);
  const { toast } = useToast();

  const { data: drugResults } = useQuery({
    queryKey: ["indent-drug-search", searchQ],
    queryFn: () => apiFetch(`/pharmacy/pos/drug-search?q=${encodeURIComponent(searchQ)}`),
    enabled: searchQ.length >= 2,
  });

  const addDrug = (drug: any) => {
    if (items.some(it => it.drug_id === drug.id)) return;
    setItems([...items, { drug_id: drug.id, drug_name: drug.brand_name, generic_name: drug.generic_name, current_stock: 0, reorder_level: 0, requested_qty: 30 }]);
    setSearchQ("");
  };

  const createIndent = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/inventory/indents", data),
    onSuccess: () => { toast({ title: "Indent created" }); onDone(); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3 pt-2">
      <div className="space-y-1.5">
        <Label className="text-xs">Requested By</Label>
        <Input className="h-8 text-sm" value={requestedBy} onChange={e => setRequestedBy(e.target.value)} data-testid="input-indent-by" />
      </div>
      <div className="relative">
        <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
        <Input className="pl-8 h-8 text-sm" placeholder="Search drugs to add..." value={searchQ} onChange={e => setSearchQ(e.target.value)} />
      </div>
      {searchQ.length >= 2 && drugResults && drugResults.length > 0 && (
        <div className="border rounded-lg bg-background shadow max-h-32 overflow-y-auto">
          {drugResults.map((d: any) => (
            <button key={d.id} className="w-full text-left px-3 py-1.5 hover:bg-muted/50 border-b last:border-0 text-xs" onClick={() => addDrug(d)}>
              {d.brand_name} ({d.generic_name})
            </button>
          ))}
        </div>
      )}
      {items.length > 0 && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-muted/50"><tr><th className="text-left p-2">Drug</th><th className="text-center p-2 w-20">Qty</th><th className="w-8"></th></tr></thead>
            <tbody className="divide-y">
              {items.map((it, idx) => (
                <tr key={idx}><td className="p-2">{it.drug_name}</td>
                  <td className="p-2 text-center"><Input className="w-16 h-6 text-xs text-center mx-auto" type="number" min={1} value={it.requested_qty} onChange={e => { const u = [...items]; u[idx].requested_qty = parseInt(e.target.value) || 1; setItems(u); }} /></td>
                  <td className="p-2"><button className="text-red-400" onClick={() => setItems(items.filter((_, i) => i !== idx))}><XCircle className="h-3.5 w-3.5" /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="space-y-1.5"><Label className="text-xs">Notes</Label><Input className="h-8 text-sm" value={notes} onChange={e => setNotes(e.target.value)} /></div>
      <Button className="w-full" disabled={!requestedBy || items.length === 0 || createIndent.isPending} data-testid="btn-submit-indent"
        onClick={() => createIndent.mutate({ requested_by: requestedBy, items, status: 'submitted', notes: notes || undefined })}>
        {createIndent.isPending ? "Creating..." : `Submit Indent (${items.length} items)`}
      </Button>
    </div>
  );
}

// ===================== CONSUMPTION ANALYTICS =====================

function ConsumptionTab() {
  const [selectedDrug, setSelectedDrug] = useState<number | null>(null);
  const [searchQ, setSearchQ] = useState("");

  const { data: consumption } = useQuery({
    queryKey: ["consumption-all"],
    queryFn: () => apiFetch("/pharmacy/inventory/consumption?months=6"),
  });

  const { data: drugResults } = useQuery({
    queryKey: ["consumption-drug-search", searchQ],
    queryFn: () => apiFetch(`/pharmacy/pos/drug-search?q=${encodeURIComponent(searchQ)}`),
    enabled: searchQ.length >= 2,
  });

  const drugConsumption = useMemo(() => {
    if (!consumption || !selectedDrug) return [];
    return consumption.filter((c: any) => c.drug_master_id === selectedDrug)
      .sort((a: any, b: any) => a.period_year === b.period_year ? a.period_month - b.period_month : a.period_year - b.period_year);
  }, [consumption, selectedDrug]);

  const topDrugs = useMemo(() => {
    if (!consumption) return [];
    const grouped: Record<number, { name: string; total: number; avg_daily: number }> = {};
    consumption.forEach((c: any) => {
      if (!grouped[c.drug_master_id]) grouped[c.drug_master_id] = { name: c.brand_name, total: 0, avg_daily: 0 };
      grouped[c.drug_master_id].total += parseInt(c.net_consumption);
      grouped[c.drug_master_id].avg_daily = parseFloat(c.avg_daily_consumption);
    });
    return Object.entries(grouped).map(([id, data]) => ({ drug_id: parseInt(id), ...data })).sort((a, b) => b.total - a.total).slice(0, 20);
  }, [consumption]);

  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-3">
          <p className="text-sm font-semibold">Top 20 Drugs by Consumption (6 months)</p>
          <div className="border rounded-lg overflow-hidden max-h-[400px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-muted/50 sticky top-0">
                <tr><th className="text-left p-2">Drug</th><th className="text-right p-2">Total</th><th className="text-right p-2">Avg/Day</th><th className="w-24"></th></tr>
              </thead>
              <tbody className="divide-y">
                {topDrugs.map((d, idx) => (
                  <tr key={d.drug_id} className={`hover:bg-muted/30 cursor-pointer ${selectedDrug === d.drug_id ? 'bg-blue-50' : ''}`} onClick={() => setSelectedDrug(d.drug_id)}>
                    <td className="p-2"><span className="text-muted-foreground mr-1">#{idx + 1}</span>{d.name}</td>
                    <td className="p-2 text-right font-semibold">{d.total}</td>
                    <td className="p-2 text-right">{d.avg_daily.toFixed(1)}</td>
                    <td className="p-2"><div className="bg-muted rounded-full h-1.5"><div className="h-1.5 rounded-full bg-blue-500" style={{ width: `${(d.total / (topDrugs[0]?.total || 1)) * 100}%` }} /></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold flex-1">Monthly Trend</p>
            <div className="relative">
              <Input className="h-7 text-xs w-48" placeholder="Search drug..." value={searchQ} onChange={e => setSearchQ(e.target.value)} />
              {searchQ.length >= 2 && drugResults && (
                <div className="absolute top-8 left-0 right-0 border rounded bg-background shadow-lg z-10 max-h-32 overflow-y-auto">
                  {drugResults.map((d: any) => (
                    <button key={d.id} className="w-full text-left px-2 py-1 hover:bg-muted text-xs" onClick={() => { setSelectedDrug(d.id); setSearchQ(""); }}>{d.brand_name}</button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {selectedDrug && drugConsumption.length > 0 ? (
            <div className="border rounded-lg p-4">
              <p className="text-xs font-medium mb-3">{drugConsumption[0]?.brand_name} - Monthly Consumption</p>
              <div className="flex items-end gap-1 h-40">
                {drugConsumption.map((c: any, i: number) => {
                  const maxVal = Math.max(...drugConsumption.map((x: any) => parseInt(x.net_consumption)));
                  const height = maxVal > 0 ? (parseInt(c.net_consumption) / maxVal) * 100 : 0;
                  return (
                    <div key={i} className="flex-1 flex flex-col items-center gap-1">
                      <span className="text-[9px] font-medium">{c.net_consumption}</span>
                      <div className="w-full bg-blue-500 rounded-t" style={{ height: `${height}%`, minHeight: '2px' }} />
                      <span className="text-[9px] text-muted-foreground">{MONTHS[c.period_month - 1]}</span>
                    </div>
                  );
                })}
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                <div className="bg-muted/30 rounded p-2"><p className="text-muted-foreground">Avg Dispensed</p><p className="font-semibold">{(drugConsumption.reduce((s: number, c: any) => s + parseInt(c.qty_dispensed), 0) / drugConsumption.length).toFixed(0)}/mo</p></div>
                <div className="bg-muted/30 rounded p-2"><p className="text-muted-foreground">Avg Returned</p><p className="font-semibold">{(drugConsumption.reduce((s: number, c: any) => s + parseInt(c.qty_returned), 0) / drugConsumption.length).toFixed(0)}/mo</p></div>
                <div className="bg-muted/30 rounded p-2"><p className="text-muted-foreground">Avg Daily</p><p className="font-semibold">{drugConsumption[drugConsumption.length - 1]?.avg_daily_consumption}/day</p></div>
              </div>
            </div>
          ) : (
            <div className="border rounded-lg p-8 text-center text-muted-foreground">
              <TrendingUp className="h-8 w-8 mx-auto mb-2 opacity-30" />
              <p className="text-sm">Select a drug to view consumption trend</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ===================== DSOH RISK MATRIX =====================

function DsohRiskMatrix() {
  const { data: riskData, isLoading, isError, refetch } = useQuery({
    queryKey: ["dsoh-risk"],
    queryFn: () => apiFetch("/pharmacy/inventory/dsoh-risk"),
  });

  if (isError) return <ErrorPanel message="Failed to load DSoH risk data" onRetry={() => refetch()} />;

  const riskCounts = useMemo(() => {
    if (!riskData) return { critical: 0, low: 0, ok: 0, overstocked: 0 };
    return {
      critical: riskData.filter((r: any) => r.risk_level === 'critical').length,
      low: riskData.filter((r: any) => r.risk_level === 'low').length,
      ok: riskData.filter((r: any) => r.risk_level === 'ok').length,
      overstocked: riskData.filter((r: any) => r.risk_level === 'overstocked').length,
    };
  }, [riskData]);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-4 gap-3">
        <div className="border-2 border-red-400 rounded-lg p-3 text-center">
          <p className="text-2xl font-bold text-red-600">{riskCounts.critical}</p>
          <p className="text-xs text-red-600 font-medium">Critical (&lt;7 days)</p>
        </div>
        <div className="border-2 border-orange-400 rounded-lg p-3 text-center">
          <p className="text-2xl font-bold text-orange-600">{riskCounts.low}</p>
          <p className="text-xs text-orange-600 font-medium">Low (7-14 days)</p>
        </div>
        <div className="border-2 border-green-400 rounded-lg p-3 text-center">
          <p className="text-2xl font-bold text-green-600">{riskCounts.ok}</p>
          <p className="text-xs text-green-600 font-medium">Adequate</p>
        </div>
        <div className="border-2 border-blue-400 rounded-lg p-3 text-center">
          <p className="text-2xl font-bold text-blue-600">{riskCounts.overstocked}</p>
          <p className="text-xs text-blue-600 font-medium">Overstocked (&gt;180d)</p>
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-center p-2.5 font-medium w-20">Risk</th>
              <th className="text-left p-2.5 font-medium">Drug</th>
              <th className="text-right p-2.5 font-medium">Stock</th>
              <th className="text-right p-2.5 font-medium">Avg/Day</th>
              <th className="text-right p-2.5 font-medium">DSoH</th>
              <th className="text-right p-2.5 font-medium">Value</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isLoading ? (
              <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : !riskData || riskData.length === 0 ? (
              <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">No data</td></tr>
            ) : (
              riskData.filter((r: any) => r.risk_level !== 'no_data').slice(0, 50).map((item: any) => (
                <tr key={item.drug_id} className="hover:bg-muted/30">
                  <td className="p-2.5 text-center"><span className={`text-xs px-2 py-0.5 rounded font-medium ${RISK_COLORS[item.risk_level]}`}>{item.risk_level}</span></td>
                  <td className="p-2.5"><p className="font-medium">{item.brand_name}</p><p className="text-xs text-muted-foreground">{item.generic_name} {item.strength}</p></td>
                  <td className="p-2.5 text-right font-semibold">{item.current_stock}</td>
                  <td className="p-2.5 text-right">{parseFloat(item.avg_daily).toFixed(1)}</td>
                  <td className="p-2.5 text-right"><span className={`font-bold ${item.risk_level === 'critical' ? 'text-red-600' : item.risk_level === 'overstocked' ? 'text-blue-600' : ''}`}>{item.dsoh}d</span></td>
                  <td className="p-2.5 text-right text-xs">Rs. {parseFloat(item.stock_value).toLocaleString('en-IN')}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ===================== COLD CHAIN DASHBOARD =====================

function ColdChainDashboard() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["cold-chain"],
    queryFn: () => apiFetch("/pharmacy/inventory/cold-chain"),
  });

  if (isError) return <ErrorPanel message="Failed to load cold chain data" onRetry={() => refetch()} />;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Thermometer className="h-5 w-5 text-blue-600" />
        <p className="text-sm font-semibold">Cold Chain Inventory</p>
        <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded">{data?.length || 0} items</span>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-blue-50">
            <tr>
              <th className="text-left p-2.5 font-medium">Drug</th>
              <th className="text-left p-2.5 font-medium">Batch</th>
              <th className="text-center p-2.5 font-medium">Expiry</th>
              <th className="text-right p-2.5 font-medium">Qty</th>
              <th className="text-left p-2.5 font-medium">Location</th>
              <th className="text-center p-2.5 font-medium">Zone</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isLoading ? (
              <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : !data || data.length === 0 ? (
              <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">No cold chain items</td></tr>
            ) : (
              data.map((item: any) => (
                <tr key={item.id} className="hover:bg-blue-50/50">
                  <td className="p-2.5"><p className="font-medium">{item.brand_name}</p><p className="text-xs text-muted-foreground">{item.generic_name} | {item.dosage_form}</p></td>
                  <td className="p-2.5 font-mono text-xs">{item.batch_no}</td>
                  <td className="p-2.5 text-center">
                    <span className={`text-xs px-1.5 py-0.5 rounded ${parseInt(item.days_to_expiry) <= 30 ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                      {new Date(item.expiry_date).toLocaleDateString()} ({item.days_to_expiry}d)
                    </span>
                  </td>
                  <td className="p-2.5 text-right font-semibold">{item.qty_available}</td>
                  <td className="p-2.5 text-xs">{item.rack_code ? `${item.rack_code}-${item.shelf}-${item.bin}` : '-'}</td>
                  <td className="p-2.5 text-center">
                    {item.zone_type && <span className={`text-xs px-2 py-0.5 rounded ${item.zone_type === 'refrigerated' ? 'bg-blue-100 text-blue-700' : item.zone_type === 'frozen' ? 'bg-indigo-100 text-indigo-700' : 'bg-green-100 text-green-700'}`}>{item.zone_type}</span>}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
