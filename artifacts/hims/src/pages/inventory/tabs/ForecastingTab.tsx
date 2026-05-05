import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { FileText, Trash2, Plus, Search, AlertTriangle, TrendingUp, IndianRupee, CheckCircle, Eye, FileCheck, Activity, X, ShieldAlert } from 'lucide-react';

import { XAxis, YAxis, Tooltip, ResponsiveContainer, Line, Area, AreaChart } from 'recharts';
import { API, useFetch, fmtCurrency, StatCard } from '../_shared';
function ForecastingTab() {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<"dashboard" | "par" | "deadstock" | "autoindents">("dashboard");
  const [projDays, setProjDays] = useState(30);
  const [parSearch, setParSearch] = useState("");
  const [deadDays, setDeadDays] = useState(90);
  const [selectedItem, setSelectedItem] = useState<any>(null);
  const [editingPar, setEditingPar] = useState<any>(null);
  const [parForm, setParForm] = useState({ minLevel: "", maxLevel: "", reorderLevel: "", reorderQty: "", leadTimeDays: "7" });
  const [seasonalForm, setSeasonalForm] = useState<Record<string, string>>({});

  const { data: stats } = useFetch<any>(["forecast-stats"], "/inventory/forecasting/dashboard-stats");
  const { data: projections } = useFetch<any[]>(["forecast-proj", projDays], `/inventory/forecasting/projections?days=${projDays}`);
  const { data: parLevels, refetch: refetchPar } = useFetch<any[]>(["par-levels", parSearch], `/inventory/par-levels?search=${parSearch}`);
  const { data: parRecs } = useFetch<any[]>(["par-recs"], "/inventory/par-levels/recommendations");
  const { data: deadStock, refetch: refetchDead } = useFetch<any[]>(["dead-stock", deadDays], `/inventory/dead-stock?status=active&minDays=${deadDays}`);
  const { data: autoIndents, refetch: refetchIndents } = useFetch<any[]>(["auto-indents"], "/inventory/auto-indents?status=all");

  const loadTrends = async (itemId: number) => {
    const r = await authFetch(`${API}/inventory/forecasting/trends/${itemId}`);
    if (r.ok) {
      const data = await r.json();
      setSelectedItem({ itemId, trends: data });
    }
  };

  const computeConsumption = async () => {
    const r = await authFetch(`${API}/inventory/consumption-history/compute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
    if (!r.ok) { alert("Error computing"); return; }
    const d = await r.json();
    alert(`Computed ${d.recordsComputed} records for ${d.period}`);
    qc.invalidateQueries({ queryKey: ["forecast-stats"] });
    qc.invalidateQueries({ queryKey: ["forecast-proj"] });
    qc.invalidateQueries({ queryKey: ["par-recs"] });
    qc.invalidateQueries({ queryKey: ["par-levels"] });
  };

  const autoRevisePar = async () => {
    const r = await authFetch(`${API}/inventory/par-levels/auto-revise`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
    if (!r.ok) { alert("Error"); return; }
    const d = await r.json();
    alert(`Revised PAR levels for ${d.itemsRevised} items`);
    refetchPar();
    qc.invalidateQueries({ queryKey: ["par-recs"] });
  };

  const savePar = async () => {
    if (!editingPar) return;
    const seasonals: Record<string, number> = {};
    for (const [k, v] of Object.entries(seasonalForm)) {
      if (v && parseFloat(v) !== 1) seasonals[k] = parseFloat(v);
    }
    const r = await authFetch(`${API}/inventory/par-levels/${editingPar.item_id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        branchId: editingPar.branch_id || null,
        minLevel: parseFloat(parForm.minLevel) || 0,
        maxLevel: parseFloat(parForm.maxLevel) || 0,
        reorderLevel: parseFloat(parForm.reorderLevel) || 0,
        reorderQty: parseFloat(parForm.reorderQty) || 0,
        leadTimeDays: parseInt(parForm.leadTimeDays) || 7,
        seasonalMultipliers: Object.keys(seasonals).length > 0 ? seasonals : undefined,
      }),
    });
    if (!r.ok) { alert("Error saving"); return; }
    setEditingPar(null);
    refetchPar();
  };

  const generateIndents = async () => {
    const r = await authFetch(`${API}/inventory/auto-indents/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
    if (!r.ok) { alert("Error"); return; }
    const d = await r.json();
    alert(`Generated ${d.indentsCreated} indent(s) with ${d.totalItems} items`);
    refetchIndents();
    qc.invalidateQueries({ queryKey: ["forecast-stats"] });
  };

  const detectDeadStock = async () => {
    const r = await authFetch(`${API}/inventory/dead-stock/detect`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ threshold: deadDays }) });
    if (!r.ok) { alert("Error"); return; }
    const d = await r.json();
    alert(`Flagged ${d.itemsFlagged} items with ${d.threshold}+ days no movement`);
    refetchDead();
    qc.invalidateQueries({ queryKey: ["forecast-stats"] });
  };

  const submitIndent = async (id: number) => {
    const r = await authFetch(`${API}/inventory/auto-indents/${id}/submit`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ submittedBy: "admin" }) });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    refetchIndents();
  };

  const approveIndent = async (id: number) => {
    const r = await authFetch(`${API}/inventory/auto-indents/${id}/approve`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy: "admin" }) });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    refetchIndents();
  };

  const deleteIndent = async (id: number) => {
    if (!confirm("Delete this draft indent?")) return;
    const r = await authFetch(`${API}/inventory/auto-indents/${id}`, { method: "DELETE" });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    refetchIndents();
  };

  const resolveDeadStock = async (id: number) => {
    const r = await authFetch(`${API}/inventory/dead-stock/${id}/resolve`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resolvedBy: "admin" }) });
    if (!r.ok) { alert("Error"); return; }
    refetchDead();
    qc.invalidateQueries({ queryKey: ["forecast-stats"] });
  };

  const openParEdit = (item: any) => {
    setEditingPar(item);
    setParForm({
      minLevel: String(parseFloat(item.min_level || "0")),
      maxLevel: String(parseFloat(item.max_level || "0")),
      reorderLevel: String(parseFloat(item.reorder_level || "0")),
      reorderQty: String(parseFloat(item.reorder_qty || "0")),
      leadTimeDays: String(parseInt(item.lead_time_days || "7")),
    });
    const sm = item.seasonal_multipliers || {};
    const sf: Record<string, string> = {};
    for (let i = 1; i <= 12; i++) sf[String(i)] = String(sm[String(i)] || "1");
    setSeasonalForm(sf);
  };

  const monthNames = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const stockStatusColor: Record<string, string> = { critical: "bg-red-100 text-red-700", low: "bg-amber-100 text-amber-700", adequate: "bg-green-100 text-green-700", surplus: "bg-blue-100 text-blue-700" };
  const indentStatusColor: Record<string, string> = { draft: "bg-gray-100 text-gray-600", submitted: "bg-blue-100 text-blue-700", approved: "bg-green-100 text-green-700", converted_to_po: "bg-violet-100 text-violet-700" };

  const subTabs = [
    { value: "dashboard", label: "Forecast Dashboard", icon: <Activity className="h-3.5 w-3.5 mr-1" /> },
    { value: "par", label: "PAR Levels", icon: <TrendingUp className="h-3.5 w-3.5 mr-1" /> },
    { value: "deadstock", label: "Dead Stock", icon: <AlertTriangle className="h-3.5 w-3.5 mr-1" /> },
    { value: "autoindents", label: "Auto-Indents", icon: <FileCheck className="h-3.5 w-3.5 mr-1" /> },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Demand Forecasting & Auto-Indent</h2>
          <p className="text-xs text-muted-foreground">Consumption analysis, PAR level management, dead stock detection, and automated reordering</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={computeConsumption}><Activity className="h-3.5 w-3.5 mr-1" />Compute Consumption</Button>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-4 gap-3">
          <StatCard label="Below Reorder" value={stats.belowReorderCount} icon={<AlertTriangle className="h-4 w-4 text-amber-500" />} variant={stats.belowReorderCount > 0 ? "warning" : ""} />
          <StatCard label="Draft Indents" value={stats.draftIndentCount} icon={<FileText className="h-4 w-4 text-blue-500" />} />
          <StatCard label="Dead Stock Items" value={stats.deadStockCount} icon={<ShieldAlert className="h-4 w-4 text-red-500" />} variant={stats.deadStockCount > 0 ? "danger" : ""} />
          <StatCard label="Dead Stock Value" value={fmtCurrency(stats.deadStockValue || 0)} icon={<IndianRupee className="h-4 w-4 text-red-500" />} variant={stats.deadStockValue > 0 ? "danger" : ""} />
        </div>
      )}

      <div className="flex gap-1 border-b">
        {subTabs.map(t => (
          <button key={t.value} onClick={() => setSubTab(t.value as any)}
            className={`flex items-center px-3 py-2 text-xs font-medium border-b-2 transition-colors ${subTab === t.value ? "border-black text-black" : "border-transparent text-muted-foreground hover:text-black"}`}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>

      {subTab === "dashboard" && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium">Projection Period:</span>
            {[30, 60, 90].map(d => (
              <Button key={d} size="sm" variant={projDays === d ? "default" : "outline"} onClick={() => setProjDays(d)}>{d} Days</Button>
            ))}
          </div>

          {selectedItem && (
            <div className="border rounded-lg p-4 bg-gray-50">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold">Consumption Trend - Item #{selectedItem.itemId}</h3>
                <Button size="sm" variant="ghost" onClick={() => setSelectedItem(null)}><X className="h-3.5 w-3.5" /></Button>
              </div>
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={selectedItem.trends.map((t: any) => ({ name: `${monthNames[(t.period_month || 1) - 1]} ${t.period_year}`, qty: parseFloat(t.total_issued_qty), adc: parseFloat(t.avg_daily_consumption) }))}>
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Area type="monotone" dataKey="qty" stroke="#2563eb" fill="#2563eb" fillOpacity={0.1} name="Issued Qty" />
                    <Line type="monotone" dataKey="adc" stroke="#dc2626" name="Avg Daily" yAxisId={0} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          <div className="border rounded-lg overflow-hidden">
            <div className="bg-gray-50 px-4 py-2 border-b flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide">Projected Consumption ({projDays} Days)</span>
              <span className="text-xs text-muted-foreground">{projections?.length || 0} items with consumption data</span>
            </div>
            <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 sticky top-0">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Code</th>
                    <th className="text-left px-3 py-2 font-medium">Item</th>
                    <th className="text-right px-3 py-2 font-medium">ADC</th>
                    <th className="text-right px-3 py-2 font-medium">Current Stock</th>
                    <th className="text-right px-3 py-2 font-medium">Days of Stock</th>
                    <th className="text-right px-3 py-2 font-medium">Proj. Consumption</th>
                    <th className="text-right px-3 py-2 font-medium">Reorder Lvl</th>
                    <th className="text-right px-3 py-2 font-medium">Rec. Purchase</th>
                    <th className="text-right px-3 py-2 font-medium">Est. Value</th>
                    <th className="text-center px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(projections || []).map((p: any) => (
                    <tr key={p.item_id} className={`hover:bg-gray-50 ${p.stock_status === "critical" ? "bg-red-50/50" : ""}`}>
                      <td className="px-3 py-2 font-mono">{p.item_code}</td>
                      <td className="px-3 py-2">{p.item_name}</td>
                      <td className="px-3 py-2 text-right">{parseFloat(p.adjusted_daily_consumption).toFixed(2)}</td>
                      <td className="px-3 py-2 text-right">{parseFloat(p.current_stock).toFixed(0)}</td>
                      <td className="px-3 py-2 text-right font-medium">{p.days_of_stock}</td>
                      <td className="px-3 py-2 text-right">{parseFloat(p.projected_consumption).toFixed(0)}</td>
                      <td className="px-3 py-2 text-right">{parseFloat(p.reorder_level || 0).toFixed(0)}</td>
                      <td className="px-3 py-2 text-right font-medium">{parseFloat(p.recommended_purchase_qty).toFixed(0)}</td>
                      <td className="px-3 py-2 text-right">{fmtCurrency(p.estimated_purchase_value)}</td>
                      <td className="px-3 py-2 text-center">
                        <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${stockStatusColor[p.stock_status] || ""}`}>{p.stock_status}</span>
                      </td>
                      <td className="px-3 py-2">
                        <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => loadTrends(p.item_id)}>
                          <Eye className="h-3 w-3 mr-0.5" />Trend
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === "par" && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <div className="flex-1 relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input placeholder="Search items..." className="pl-8 h-9 text-xs" value={parSearch} onChange={e => setParSearch(e.target.value)} />
            </div>
            <Button size="sm" variant="outline" onClick={autoRevisePar}>
              <Activity className="h-3.5 w-3.5 mr-1" />Auto-Revise PAR
            </Button>
          </div>

          {parRecs && parRecs.length > 0 && (
            <div className="border border-amber-300 rounded-lg p-3 bg-amber-50">
              <div className="flex items-center gap-2 mb-2">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                <span className="text-xs font-semibold text-amber-800">PAR Level Review Needed ({parRecs.length} items differ by &gt;20%)</span>
              </div>
              <div className="grid grid-cols-1 gap-1 max-h-40 overflow-y-auto">
                {parRecs.slice(0, 10).map((r: any) => (
                  <div key={r.id} className="flex items-center justify-between text-xs bg-white rounded px-2 py-1">
                    <span><span className="font-mono">{r.item_code}</span> {r.item_name}</span>
                    <span>Current: <span className="font-semibold">{parseFloat(r.reorder_level).toFixed(0)}</span> | Recommended: <span className="font-semibold text-green-700">{r.recommended_reorder}</span> ({r.diff_pct}% diff)</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {editingPar && (
            <div className="border rounded-lg p-4 bg-gray-50 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">Edit PAR Levels: {editingPar.item_code} - {editingPar.item_name}</h3>
                <Button size="sm" variant="ghost" onClick={() => setEditingPar(null)}><X className="h-3.5 w-3.5" /></Button>
              </div>
              <div className="grid grid-cols-5 gap-3">
                <div><Label className="text-[10px]">Min Level</Label><Input className="h-8 text-xs" value={parForm.minLevel} onChange={e => setParForm(f => ({ ...f, minLevel: e.target.value }))} /></div>
                <div><Label className="text-[10px]">Max Level</Label><Input className="h-8 text-xs" value={parForm.maxLevel} onChange={e => setParForm(f => ({ ...f, maxLevel: e.target.value }))} /></div>
                <div><Label className="text-[10px]">Reorder Level</Label><Input className="h-8 text-xs" value={parForm.reorderLevel} onChange={e => setParForm(f => ({ ...f, reorderLevel: e.target.value }))} /></div>
                <div><Label className="text-[10px]">Reorder Qty</Label><Input className="h-8 text-xs" value={parForm.reorderQty} onChange={e => setParForm(f => ({ ...f, reorderQty: e.target.value }))} /></div>
                <div><Label className="text-[10px]">Lead Time (days)</Label><Input className="h-8 text-xs" value={parForm.leadTimeDays} onChange={e => setParForm(f => ({ ...f, leadTimeDays: e.target.value }))} /></div>
              </div>
              <div>
                <Label className="text-[10px] mb-1 block">Seasonal Multipliers (per month, 1.0 = normal)</Label>
                <div className="grid grid-cols-12 gap-1">
                  {monthNames.map((m, i) => (
                    <div key={i} className="text-center">
                      <span className="text-[9px] text-muted-foreground block">{m}</span>
                      <Input className="h-6 text-[10px] text-center px-0.5" value={seasonalForm[String(i + 1)] || "1"} onChange={e => setSeasonalForm(f => ({ ...f, [String(i + 1)]: e.target.value }))} />
                    </div>
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={() => setEditingPar(null)}>Cancel</Button>
                <Button size="sm" onClick={savePar}>Save PAR Levels</Button>
              </div>
            </div>
          )}

          <div className="border rounded-lg overflow-hidden">
            <div className="overflow-x-auto max-h-[450px] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 sticky top-0">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Code</th>
                    <th className="text-left px-3 py-2 font-medium">Item</th>
                    <th className="text-right px-3 py-2 font-medium">Current Stock</th>
                    <th className="text-right px-3 py-2 font-medium">Min</th>
                    <th className="text-right px-3 py-2 font-medium">Reorder</th>
                    <th className="text-right px-3 py-2 font-medium">Max</th>
                    <th className="text-right px-3 py-2 font-medium">Reorder Qty</th>
                    <th className="text-right px-3 py-2 font-medium">Lead Time</th>
                    <th className="text-center px-3 py-2 font-medium">Basis</th>
                    <th className="px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(parLevels || []).map((p: any) => {
                    const stock = parseFloat(p.current_stock);
                    const reorder = parseFloat(p.reorder_level);
                    const min = parseFloat(p.min_level);
                    const belowReorder = reorder > 0 && stock < reorder;
                    const belowMin = min > 0 && stock < min;
                    return (
                      <tr key={p.id} className={`hover:bg-gray-50 ${belowMin ? "bg-red-50/50" : belowReorder ? "bg-amber-50/50" : ""}`}>
                        <td className="px-3 py-2 font-mono">{p.item_code}</td>
                        <td className="px-3 py-2">{p.item_name}</td>
                        <td className={`px-3 py-2 text-right font-medium ${belowMin ? "text-red-600" : belowReorder ? "text-amber-600" : ""}`}>{stock.toFixed(0)}</td>
                        <td className="px-3 py-2 text-right">{parseFloat(p.min_level).toFixed(0)}</td>
                        <td className="px-3 py-2 text-right">{reorder.toFixed(0)}</td>
                        <td className="px-3 py-2 text-right">{parseFloat(p.max_level).toFixed(0)}</td>
                        <td className="px-3 py-2 text-right">{parseFloat(p.reorder_qty).toFixed(0)}</td>
                        <td className="px-3 py-2 text-right">{p.lead_time_days}d</td>
                        <td className="px-3 py-2 text-center">
                          <span className={`inline-block px-2 py-0.5 rounded text-[10px] ${p.revision_basis === "system" ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-600"}`}>{p.revision_basis}</span>
                        </td>
                        <td className="px-3 py-2">
                          <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => openParEdit(p)}>Edit</Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === "deadstock" && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium">Threshold:</span>
            {[60, 90, 120].map(d => (
              <Button key={d} size="sm" variant={deadDays === d ? "default" : "outline"} onClick={() => setDeadDays(d)}>{d} Days</Button>
            ))}
            <Button size="sm" variant="outline" onClick={detectDeadStock}>
              <Search className="h-3.5 w-3.5 mr-1" />Detect Dead Stock
            </Button>
          </div>

          {deadStock && deadStock.length > 0 ? (
            <div className="border rounded-lg overflow-hidden">
              <div className="bg-red-50 px-4 py-2 border-b flex items-center justify-between">
                <span className="text-xs font-semibold text-red-800">{deadStock.length} Dead Stock Items</span>
                <span className="text-xs text-red-600">Total Value at Risk: {fmtCurrency(deadStock.reduce((s: number, d: any) => s + parseFloat(d.current_value || "0"), 0))}</span>
              </div>
              <div className="overflow-x-auto max-h-[450px] overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50 sticky top-0">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">Code</th>
                      <th className="text-left px-3 py-2 font-medium">Item</th>
                      <th className="text-left px-3 py-2 font-medium">Type</th>
                      <th className="text-right px-3 py-2 font-medium">Qty</th>
                      <th className="text-right px-3 py-2 font-medium">Value</th>
                      <th className="text-right px-3 py-2 font-medium">Days Idle</th>
                      <th className="text-left px-3 py-2 font-medium">Last Movement</th>
                      <th className="px-3 py-2"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {deadStock.map((d: any) => (
                      <tr key={d.id} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-mono">{d.item_code}</td>
                        <td className="px-3 py-2">{d.item_name}</td>
                        <td className="px-3 py-2">{d.item_type}</td>
                        <td className="px-3 py-2 text-right">{parseFloat(d.current_qty).toFixed(0)}</td>
                        <td className="px-3 py-2 text-right font-medium text-red-600">{fmtCurrency(d.current_value)}</td>
                        <td className="px-3 py-2 text-right">
                          <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${d.days_no_movement >= 120 ? "bg-red-100 text-red-700" : d.days_no_movement >= 90 ? "bg-amber-100 text-amber-700" : "bg-yellow-100 text-yellow-700"}`}>
                            {d.days_no_movement}d
                          </span>
                        </td>
                        <td className="px-3 py-2">{d.last_movement_date ? new Date(d.last_movement_date).toLocaleDateString() : "--"}</td>
                        <td className="px-3 py-2">
                          <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => resolveDeadStock(d.id)}>
                            <CheckCircle className="h-3 w-3 mr-0.5" />Resolve
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="text-center py-12 text-muted-foreground border rounded-lg">
              <ShieldAlert className="h-8 w-8 mx-auto mb-2 opacity-30" />
              <p className="text-sm">No dead stock items found at {deadDays}-day threshold</p>
              <p className="text-xs mt-1">Click "Detect Dead Stock" to scan for items with no movement</p>
            </div>
          )}
        </div>
      )}

      {subTab === "autoindents" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">Auto-Generated Indents</span>
            <Button size="sm" onClick={generateIndents}><Plus className="h-3.5 w-3.5 mr-1" />Generate Indents</Button>
          </div>

          {(autoIndents || []).length === 0 ? (
            <div className="text-center py-12 text-muted-foreground border rounded-lg">
              <FileCheck className="h-8 w-8 mx-auto mb-2 opacity-30" />
              <p className="text-sm">No auto-indents generated yet</p>
              <p className="text-xs mt-1">Click "Generate Indents" to create draft indents for items below reorder level</p>
            </div>
          ) : (
            <div className="space-y-3">
              {(autoIndents || []).map((ai: any) => {
                const items = typeof ai.items === "string" ? JSON.parse(ai.items) : (ai.items || []);
                const totalValue = items.reduce((s: number, it: any) => s + (it.estimatedValue || 0), 0);
                return (
                  <div key={ai.id} className="border rounded-lg overflow-hidden">
                    <div className="bg-gray-50 px-4 py-3 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <span className="text-sm font-semibold">Auto-Indent #{ai.id}</span>
                        <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${indentStatusColor[ai.status] || ""}`}>{ai.status.replace(/_/g, " ")}</span>
                        {ai.branch_name && <span className="text-xs text-muted-foreground">{ai.branch_name}</span>}
                        <span className="text-xs text-muted-foreground">{new Date(ai.generated_at).toLocaleDateString()}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium">{items.length} items | {fmtCurrency(totalValue)}</span>
                        {ai.status === "draft" && (
                          <>
                            <Button size="sm" variant="outline" className="h-7 text-[10px]" onClick={() => submitIndent(ai.id)}>Submit</Button>
                            <Button size="sm" variant="ghost" className="h-7 text-[10px] text-red-600" onClick={() => deleteIndent(ai.id)}>
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </>
                        )}
                        {ai.status === "submitted" && (
                          <Button size="sm" className="h-7 text-[10px]" onClick={() => approveIndent(ai.id)}>Approve</Button>
                        )}
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="bg-gray-50/50">
                          <tr>
                            <th className="text-left px-3 py-1.5 font-medium">Code</th>
                            <th className="text-left px-3 py-1.5 font-medium">Item</th>
                            <th className="text-right px-3 py-1.5 font-medium">Current Stock</th>
                            <th className="text-right px-3 py-1.5 font-medium">Reorder Level</th>
                            <th className="text-right px-3 py-1.5 font-medium">Max Level</th>
                            <th className="text-right px-3 py-1.5 font-medium">Order Qty</th>
                            <th className="text-right px-3 py-1.5 font-medium">Unit Cost</th>
                            <th className="text-right px-3 py-1.5 font-medium">Est. Value</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {items.map((it: any, idx: number) => (
                            <tr key={idx} className="hover:bg-gray-50">
                              <td className="px-3 py-1.5 font-mono">{it.itemCode}</td>
                              <td className="px-3 py-1.5">{it.itemName}</td>
                              <td className="px-3 py-1.5 text-right text-red-600 font-medium">{it.currentStock?.toFixed(0)}</td>
                              <td className="px-3 py-1.5 text-right">{it.reorderLevel?.toFixed(0)}</td>
                              <td className="px-3 py-1.5 text-right">{it.maxLevel?.toFixed(0)}</td>
                              <td className="px-3 py-1.5 text-right font-medium">{it.orderQty?.toFixed(0)}</td>
                              <td className="px-3 py-1.5 text-right">{fmtCurrency(it.unitCost || 0)}</td>
                              <td className="px-3 py-1.5 text-right">{fmtCurrency(it.estimatedValue || 0)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}



export default ForecastingTab;
