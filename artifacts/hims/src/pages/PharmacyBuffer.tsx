import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  Shield, Plus, AlertTriangle, FileText, CheckCircle,
  XCircle, Clock, ChevronRight, BarChart3, Bell,
  Package, Activity, Eye, Gauge
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });

async function apiFetch(url: string) {
  const r = await authFetch(`${API}${url}`, { headers: headers() });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}
async function apiPost(url: string, data: any) {
  const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}
async function apiPatch(url: string, data: any) {
  const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}
async function apiDelete(url: string) {
  const r = await authFetch(`${API}${url}`, { method: "DELETE", headers: headers() });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}

const getUsername = () => {
  try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
};

const CRITICALITY_REASONS: Record<string, string> = {
  life_saving: "Life-Saving",
  no_local_substitute: "No Local Substitute",
  sole_supplier: "Sole Supplier",
  long_lead_time: "Long Lead Time",
  regulatory_mandate: "Regulatory Mandate",
};

const BUFFER_STATUS_COLORS: Record<string, { bg: string; text: string; label: string }> = {
  compliant: { bg: "bg-green-500", text: "text-green-700", label: "Compliant" },
  warning_60: { bg: "bg-yellow-500", text: "text-yellow-700", label: "Warning (60d)" },
  warning_30: { bg: "bg-orange-500", text: "text-orange-700", label: "Warning (30d)" },
  critical: { bg: "bg-red-500", text: "text-red-700", label: "Critical (<30d)" },
  stockout: { bg: "bg-gray-900", text: "text-gray-900", label: "STOCKOUT" },
};

const ALERT_TYPE_LABELS: Record<string, string> = {
  stockout: "STOCKOUT",
  below_30_days: "Below 30 Days",
  below_60_days: "Below 60 Days",
  below_90_days: "Below 90 Days",
};

type SubTab = "dashboard" | "critical-drugs" | "compliance" | "alerts" | "assessments" | "reports";

export default function PharmacyBuffer() {
  const [subTab, setSubTab] = useState<SubTab>("dashboard");

  const SUB_TABS: { id: SubTab; label: string; icon: any }[] = [
    { id: "dashboard", label: "Dashboard", icon: BarChart3 },
    { id: "critical-drugs", label: "Critical Drug List", icon: Shield },
    { id: "compliance", label: "Buffer Compliance", icon: Gauge },
    { id: "alerts", label: "Alert Center", icon: Bell },
    { id: "assessments", label: "Assessments", icon: FileText },
    { id: "reports", label: "Reports", icon: Eye },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 border-b pb-3">
        {SUB_TABS.map(t => (
          <button key={t.id} onClick={() => setSubTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md transition-colors ${
              subTab === t.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'
            }`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>
      {subTab === "dashboard" && <DashboardTab />}
      {subTab === "critical-drugs" && <CriticalDrugListTab />}
      {subTab === "compliance" && <ComplianceTab />}
      {subTab === "alerts" && <AlertCenterTab />}
      {subTab === "assessments" && <AssessmentsTab />}
      {subTab === "reports" && <ReportsTab />}
    </div>
  );
}

function DashboardTab() {
  const { data: dash } = useQuery({
    queryKey: ["buffer-dashboard"],
    queryFn: () => apiFetch("/pharmacy/buffer/dashboard"),
  });

  const { data: compliance = [] } = useQuery({
    queryKey: ["buffer-compliance"],
    queryFn: () => apiFetch("/pharmacy/buffer/compliance"),
  });

  if (!dash) return <div className="text-center py-8 text-muted-foreground">Loading...</div>;

  const openAlertCount = dash.alert_counts.filter((a: any) => a.status === 'open' || a.status === 'escalated')
    .reduce((s: number, a: any) => s + Number(a.count), 0);

  const stockouts = compliance.filter((c: any) => c.buffer_status === 'stockout');
  const criticalItems = compliance.filter((c: any) => c.buffer_status === 'critical');

  const assessmentCompliance = dash.recent_assessment
    ? Math.round(Number(dash.recent_assessment.compliant_items || 0) * 100 / Math.max(Number(dash.recent_assessment.total_items || 1), 1))
    : null;

  return (
    <div className="space-y-4">
      {stockouts.length > 0 && (
        <div className="bg-gray-900 text-white rounded-lg p-3 flex items-center gap-3 animate-pulse">
          <AlertTriangle className="h-5 w-5 text-red-400 flex-shrink-0" />
          <div className="flex-1 overflow-hidden">
            <div className="text-sm font-bold">STOCKOUT ALERT</div>
            <div className="text-xs truncate">
              {stockouts.map((s: any) => s.drug_name).join(", ")}
            </div>
          </div>
          <span className="bg-red-600 text-white text-xs px-2 py-1 rounded font-bold">{stockouts.length} drugs</span>
        </div>
      )}

      <div className="grid md:grid-cols-4 gap-3">
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">Critical Drugs Monitored</div>
          <div className="text-2xl font-bold mt-1">{dash.total_critical_drugs}</div>
          <div className="flex gap-1 mt-2 flex-wrap">
            {dash.by_reason.map((r: any) => (
              <span key={r.criticality_reason} className="text-[10px] px-1.5 py-0.5 rounded bg-muted">
                {CRITICALITY_REASONS[r.criticality_reason] || r.criticality_reason}: {r.count}
              </span>
            ))}
          </div>
        </div>
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">NLEM Drugs Tracked</div>
          <div className="text-2xl font-bold mt-1">{dash.nlem_count}</div>
          <div className="text-xs text-muted-foreground mt-1">National List of Essential Medicines</div>
        </div>
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">Open Alerts</div>
          <div className={`text-2xl font-bold mt-1 ${openAlertCount > 0 ? 'text-red-600' : 'text-green-600'}`}>{openAlertCount}</div>
          <div className="flex gap-1 mt-2 flex-wrap">
            {dash.alert_counts.map((a: any) => (
              <span key={a.status} className={`text-[10px] px-1.5 py-0.5 rounded ${
                a.status === 'open' ? 'bg-red-100 text-red-700' : a.status === 'escalated' ? 'bg-orange-100 text-orange-700' : 'bg-gray-100'
              }`}>{a.status}: {a.count}</span>
            ))}
          </div>
        </div>
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">Last Assessment</div>
          {assessmentCompliance !== null ? (
            <>
              <div className="text-2xl font-bold mt-1">{assessmentCompliance}%</div>
              <div className="text-xs text-muted-foreground mt-1">
                {dash.recent_assessment.compliant_items}/{dash.recent_assessment.total_items} drugs compliant
              </div>
            </>
          ) : (
            <div className="text-sm text-muted-foreground mt-2">No assessments yet</div>
          )}
        </div>
      </div>

      {compliance.length > 0 && (
        <div className="border rounded-lg p-4">
          <h4 className="font-medium text-sm mb-3">Buffer Compliance Grid</h4>
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2">
            {compliance.slice(0, 24).map((c: any) => {
              const status = BUFFER_STATUS_COLORS[c.buffer_status] || BUFFER_STATUS_COLORS.compliant;
              const doh = Number(c.days_on_hand);
              return (
                <div key={c.id} className="border rounded-lg p-2 text-center">
                  <div className="text-[10px] font-medium truncate" title={c.drug_name}>{c.drug_name}</div>
                  <div className={`mt-1 mx-auto h-8 w-8 rounded-full flex items-center justify-center text-white text-[10px] font-bold ${status.bg}`}>
                    {c.buffer_status === 'stockout' ? '0' : doh > 999 ? 'N/A' : Math.round(doh)}
                  </div>
                  <div className={`text-[9px] mt-0.5 ${status.text}`}>{status.label}</div>
                </div>
              );
            })}
          </div>
          {compliance.length > 24 && (
            <div className="text-xs text-muted-foreground mt-2 text-center">
              +{compliance.length - 24} more drugs
            </div>
          )}
        </div>
      )}

      {dash.open_alerts.length > 0 && (
        <div className="border-2 border-red-200 bg-red-50 rounded-lg p-4">
          <h4 className="font-medium text-sm text-red-700 flex items-center gap-1 mb-2">
            <Bell className="h-4 w-4" />Active Critical Drug Alerts
          </h4>
          <div className="space-y-1">
            {dash.open_alerts.map((a: any) => (
              <div key={a.id} className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                    a.alert_type === 'stockout' ? 'bg-gray-900 text-white' : 'bg-red-100 text-red-700'
                  }`}>{ALERT_TYPE_LABELS[a.alert_type] || a.alert_type}</span>
                  <span className="font-medium">{a.drug_name || `Drug #${a.drug_master_id}`}</span>
                </div>
                <div className="flex items-center gap-2 text-muted-foreground">
                  <span>DoH: {a.current_doh}d</span>
                  <span className={`px-1 py-0.5 rounded ${a.status === 'escalated' ? 'bg-orange-100 text-orange-700' : 'bg-red-100 text-red-700'}`}>
                    {a.status}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CriticalDrugListTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showNew, setShowNew] = useState(false);

  const { data: drugs = [] } = useQuery({
    queryKey: ["buffer-critical-drugs"],
    queryFn: () => apiFetch("/pharmacy/buffer/critical-drugs"),
  });

  const deactivate = useMutation({
    mutationFn: (id: number) => apiDelete(`/pharmacy/buffer/critical-drugs/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["buffer-critical-drugs"] });
      toast({ title: "Drug deactivated from critical list" });
    },
  });

  const toggleNlem = useMutation({
    mutationFn: ({ id, is_nlem }: { id: number; is_nlem: boolean }) =>
      apiPatch(`/pharmacy/buffer/critical-drugs/${id}`, { is_nlem }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["buffer-critical-drugs"] }),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="font-medium">Critical Drug List</h4>
          <p className="text-xs text-muted-foreground">Drugs requiring buffer stock compliance monitoring</p>
        </div>
        <Button size="sm" onClick={() => setShowNew(true)}>
          <Plus className="h-4 w-4 mr-1" />Add Critical Drug
        </Button>
      </div>

      {drugs.length === 0 ? (
        <div className="border rounded-lg p-8 text-center">
          <Shield className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
          <p className="text-muted-foreground">No critical drugs defined yet</p>
          <p className="text-xs text-muted-foreground mt-1">Add drugs that require buffer stock monitoring</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2 font-medium">Drug ID</th>
                <th className="text-left p-2 font-medium">Criticality Reason</th>
                <th className="text-left p-2 font-medium">Buffer Days</th>
                <th className="text-left p-2 font-medium">NLEM</th>
                <th className="text-left p-2 font-medium">Approved By</th>
                <th className="text-left p-2 font-medium">Valid From</th>
                <th className="p-2"></th>
              </tr>
            </thead>
            <tbody>
              {drugs.map((d: any) => (
                <tr key={d.id} className="border-t hover:bg-muted/20">
                  <td className="p-2 font-mono text-xs">#{d.drug_master_id || '-'}</td>
                  <td className="p-2">
                    <span className="text-xs px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
                      {CRITICALITY_REASONS[d.criticality_reason] || d.criticality_reason}
                    </span>
                  </td>
                  <td className="p-2 font-bold">{d.minimum_buffer_days}d</td>
                  <td className="p-2">
                    <button onClick={() => toggleNlem.mutate({ id: d.id, is_nlem: !d.is_nlem })}
                      className={`text-[10px] px-1.5 py-0.5 rounded ${d.is_nlem ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
                      {d.is_nlem ? "NLEM" : "No"}
                    </button>
                  </td>
                  <td className="p-2 text-xs">{d.approved_by || '-'}</td>
                  <td className="p-2 text-xs">{d.valid_from || '-'}</td>
                  <td className="p-2">
                    <Button size="sm" variant="ghost" className="h-6 text-xs text-red-600" onClick={() => deactivate.mutate(d.id)}>
                      <XCircle className="h-3 w-3" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showNew && <NewCriticalDrugDialog onClose={() => setShowNew(false)} onDone={() => {
        setShowNew(false);
        qc.invalidateQueries({ queryKey: ["buffer-critical-drugs"] });
        qc.invalidateQueries({ queryKey: ["buffer-dashboard"] });
      }} />}
    </div>
  );
}

function NewCriticalDrugDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    drug_master_id: "",
    criticality_reason: "life_saving",
    minimum_buffer_days: "90",
    approved_by: getUsername(),
    is_nlem: false,
    notes: "",
  });

  const mut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/buffer/critical-drugs", d),
    onSuccess: (data) => { toast({ title: data.message }); onDone(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <Shield className="h-5 w-5 text-blue-600" />Add Critical Drug
        </DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Drug Master ID *</Label>
            <Input type="number" value={form.drug_master_id} onChange={e => setForm(f => ({ ...f, drug_master_id: e.target.value }))}
              placeholder="Drug ID from Drug Master" /></div>
          <div><Label>Criticality Reason *</Label>
            <Select value={form.criticality_reason} onValueChange={v => setForm(f => ({ ...f, criticality_reason: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(CRITICALITY_REASONS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Minimum Buffer Days</Label>
            <Input type="number" value={form.minimum_buffer_days} onChange={e => setForm(f => ({ ...f, minimum_buffer_days: e.target.value }))} /></div>
          <div className="flex items-center gap-2">
            <input type="checkbox" checked={form.is_nlem} onChange={e => setForm(f => ({ ...f, is_nlem: e.target.checked }))} className="h-4 w-4" />
            <Label>NLEM (National List of Essential Medicines) Drug</Label>
          </div>
          <div><Label>Notes</Label>
            <Textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} rows={2} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => {
            if (!form.drug_master_id || !form.criticality_reason) {
              toast({ title: "Drug ID and criticality reason are required", variant: "destructive" });
              return;
            }
            mut.mutate({
              ...form,
              drug_master_id: Number(form.drug_master_id),
              minimum_buffer_days: Number(form.minimum_buffer_days) || 90,
            });
          }}>Add Drug</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ComplianceTab() {
  const { data: compliance = [] } = useQuery({
    queryKey: ["buffer-compliance"],
    queryFn: () => apiFetch("/pharmacy/buffer/compliance"),
  });

  const statusCounts: Record<string, number> = {};
  compliance.forEach((c: any) => { statusCounts[c.buffer_status] = (statusCounts[c.buffer_status] || 0) + 1; });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="font-medium">Real-Time Buffer Compliance</h4>
          <p className="text-xs text-muted-foreground">Current stock / average daily consumption = Days on Hand</p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          {Object.entries(BUFFER_STATUS_COLORS).map(([k, v]) => (
            <div key={k} className="flex items-center gap-1">
              <div className={`h-3 w-3 rounded-full ${v.bg}`} />
              <span>{v.label}: {statusCounts[k] || 0}</span>
            </div>
          ))}
        </div>
      </div>

      {compliance.length === 0 ? (
        <div className="border rounded-lg p-8 text-center">
          <Gauge className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
          <p className="text-muted-foreground">No critical drugs to monitor</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2 font-medium">Status</th>
                <th className="text-left p-2 font-medium">Drug</th>
                <th className="text-left p-2 font-medium">Reason</th>
                <th className="text-right p-2 font-medium">Stock</th>
                <th className="text-right p-2 font-medium">Avg Daily Use</th>
                <th className="text-right p-2 font-medium">Days on Hand</th>
                <th className="text-right p-2 font-medium">Buffer Target</th>
                <th className="text-left p-2 font-medium">NLEM</th>
              </tr>
            </thead>
            <tbody>
              {compliance.map((c: any) => {
                const status = BUFFER_STATUS_COLORS[c.buffer_status] || BUFFER_STATUS_COLORS.compliant;
                const doh = Number(c.days_on_hand);
                return (
                  <tr key={c.id} className={`border-t hover:bg-muted/20 ${c.buffer_status === 'stockout' ? 'bg-red-50' : c.buffer_status === 'critical' ? 'bg-orange-50' : ''}`}>
                    <td className="p-2">
                      <div className="flex items-center gap-1.5">
                        <div className={`h-3 w-3 rounded-full ${status.bg}`} />
                        <span className={`text-[10px] font-bold ${status.text}`}>{status.label}</span>
                      </div>
                    </td>
                    <td className="p-2 font-medium">{c.drug_name}</td>
                    <td className="p-2 text-xs">
                      <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700">
                        {CRITICALITY_REASONS[c.criticality_reason] || c.criticality_reason}
                      </span>
                    </td>
                    <td className="p-2 text-right font-mono">{Number(c.current_stock).toLocaleString()}</td>
                    <td className="p-2 text-right font-mono">{Number(c.avg_daily_consumption).toFixed(1)}</td>
                    <td className="p-2 text-right">
                      <span className={`font-bold font-mono ${status.text}`}>
                        {doh > 9000 ? 'N/A' : Math.round(doh) + 'd'}
                      </span>
                    </td>
                    <td className="p-2 text-right font-mono">{c.minimum_buffer_days}d</td>
                    <td className="p-2">
                      {c.is_nlem && <span className="text-[10px] px-1 py-0.5 rounded bg-green-100 text-green-700">NLEM</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function AlertCenterTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("all");
  const [showNew, setShowNew] = useState(false);

  const { data: alerts = [] } = useQuery({
    queryKey: ["buffer-alerts", statusFilter],
    queryFn: () => apiFetch(`/pharmacy/buffer/alerts?status=${statusFilter}`),
  });

  const updateAlert = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/buffer/alerts/${id}`, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["buffer-alerts"] });
      qc.invalidateQueries({ queryKey: ["buffer-dashboard"] });
      toast({ title: "Alert updated" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Critical Drug Alert Center</h4>
        <div className="flex items-center gap-2">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[140px] h-8"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="open">Open</SelectItem>
              <SelectItem value="acknowledged">Acknowledged</SelectItem>
              <SelectItem value="escalated">Escalated</SelectItem>
              <SelectItem value="resolved">Resolved</SelectItem>
            </SelectContent>
          </Select>
          <Button size="sm" onClick={() => setShowNew(true)}>
            <Plus className="h-4 w-4 mr-1" />New Alert
          </Button>
        </div>
      </div>

      <div className="bg-muted/30 border rounded-lg p-3 text-xs space-y-1">
        <div className="font-medium text-sm">Escalation Protocol</div>
        <div className="flex items-center gap-2"><span className="bg-yellow-200 px-1 rounded">DoH {"<"} 60d</span> Alert to Pharmacy Manager</div>
        <div className="flex items-center gap-2"><span className="bg-orange-200 px-1 rounded">DoH {"<"} 30d</span> Escalate to Org Admin + CMO</div>
        <div className="flex items-center gap-2"><span className="bg-red-200 px-1 rounded">Stockout</span> Immediate alert + EMERGENCY PROCUREMENT flag</div>
      </div>

      {alerts.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground">No alerts found</p>
      ) : (
        <div className="space-y-2">
          {alerts.map((a: any) => (
            <div key={a.id} className={`border rounded-lg p-3 ${
              a.alert_type === 'stockout' ? 'border-gray-900 bg-gray-50' :
              a.alert_type === 'below_30_days' ? 'border-red-200 bg-red-50' :
              a.alert_type === 'below_60_days' ? 'border-orange-200 bg-orange-50' : 'border-yellow-200 bg-yellow-50'
            }`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className={`text-[10px] px-2 py-0.5 rounded font-bold ${
                    a.alert_type === 'stockout' ? 'bg-gray-900 text-white' :
                    a.alert_type === 'below_30_days' ? 'bg-red-600 text-white' :
                    a.alert_type === 'below_60_days' ? 'bg-orange-500 text-white' : 'bg-yellow-500 text-white'
                  }`}>{ALERT_TYPE_LABELS[a.alert_type] || a.alert_type}</span>
                  <span className="font-medium text-sm">{a.drug_name || `Drug #${a.drug_master_id}`}</span>
                  <span className="text-xs text-muted-foreground">DoH: {a.current_doh}d</span>
                  {a.alert_type === 'stockout' && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-600 text-white font-bold animate-pulse">EMERGENCY PROCUREMENT</span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <span className={`text-[10px] px-1.5 py-0.5 rounded ${
                    a.status === 'open' ? 'bg-red-100 text-red-700' :
                    a.status === 'acknowledged' ? 'bg-blue-100 text-blue-700' :
                    a.status === 'escalated' ? 'bg-orange-100 text-orange-700' : 'bg-green-100 text-green-700'
                  }`}>{a.status}</span>
                </div>
              </div>
              <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                <span>Triggered: {new Date(a.triggered_at).toLocaleString()}</span>
                {a.acknowledged_by && <span>Ack: {a.acknowledged_by} at {a.acknowledged_at ? new Date(a.acknowledged_at).toLocaleString() : ''}</span>}
                {a.escalated_to && <span>Escalated to: {a.escalated_to}</span>}
                {a.resolved_at && <span>Resolved: {new Date(a.resolved_at).toLocaleString()}</span>}
              </div>
              {a.status !== 'resolved' && (
                <div className="mt-2 flex gap-1">
                  {a.status === 'open' && (
                    <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() =>
                      updateAlert.mutate({ id: a.id, data: { status: 'acknowledged', acknowledged_by: getUsername() } })
                    }>Acknowledge</Button>
                  )}
                  {(a.status === 'open' || a.status === 'acknowledged') && (
                    <Button size="sm" variant="outline" className="h-6 text-xs text-orange-700" onClick={() =>
                      updateAlert.mutate({ id: a.id, data: { status: 'escalated', escalated_to: 'org_admin' } })
                    }>Escalate</Button>
                  )}
                  <Button size="sm" variant="outline" className="h-6 text-xs text-green-700" onClick={() =>
                    updateAlert.mutate({ id: a.id, data: { status: 'resolved' } })
                  }>Resolve</Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {showNew && <NewAlertDialog onClose={() => setShowNew(false)} onDone={() => {
        setShowNew(false);
        qc.invalidateQueries({ queryKey: ["buffer-alerts"] });
        qc.invalidateQueries({ queryKey: ["buffer-dashboard"] });
      }} />}
    </div>
  );
}

function NewAlertDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    drug_name: "", drug_master_id: "",
    alert_type: "below_60_days", current_doh: "", notes: "",
  });

  const mut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/buffer/alerts", d),
    onSuccess: (data) => { toast({ title: data.message }); onDone(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-red-600" />Create Critical Drug Alert
        </DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Drug Name *</Label>
            <Input value={form.drug_name} onChange={e => setForm(f => ({ ...f, drug_name: e.target.value }))} /></div>
          <div><Label>Drug ID</Label>
            <Input type="number" value={form.drug_master_id} onChange={e => setForm(f => ({ ...f, drug_master_id: e.target.value }))} /></div>
          <div><Label>Alert Type *</Label>
            <Select value={form.alert_type} onValueChange={v => setForm(f => ({ ...f, alert_type: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(ALERT_TYPE_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Current Days on Hand</Label>
            <Input type="number" value={form.current_doh} onChange={e => setForm(f => ({ ...f, current_doh: e.target.value }))} /></div>
          <div><Label>Notes</Label>
            <Textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} rows={2} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" onClick={() => {
            if (!form.drug_name || !form.alert_type) return;
            mut.mutate({
              ...form,
              drug_master_id: form.drug_master_id ? Number(form.drug_master_id) : null,
              current_doh: Number(form.current_doh) || 0,
            });
          }}>Create Alert</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AssessmentsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const { data: assessments = [] } = useQuery({
    queryKey: ["buffer-assessments"],
    queryFn: () => apiFetch("/pharmacy/buffer/assessments"),
  });

  const genMut = useMutation({
    mutationFn: () => apiPost("/pharmacy/buffer/assessments", { assessed_by: getUsername() }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["buffer-assessments"] });
      qc.invalidateQueries({ queryKey: ["buffer-dashboard"] });
      toast({ title: data.message });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="font-medium">Buffer Stock Assessments</h4>
          <p className="text-xs text-muted-foreground">Monthly formal assessment for NABH audit compliance</p>
        </div>
        <Button size="sm" onClick={() => genMut.mutate()} disabled={genMut.isPending}>
          <Plus className="h-4 w-4 mr-1" />{genMut.isPending ? "Generating..." : "Generate Assessment"}
        </Button>
      </div>

      {assessments.length === 0 ? (
        <div className="border rounded-lg p-8 text-center">
          <FileText className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
          <p className="text-muted-foreground">No assessments yet</p>
          <p className="text-xs text-muted-foreground mt-1">Generate a new assessment to evaluate buffer stock compliance</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2 font-medium">ID</th>
                <th className="text-left p-2 font-medium">Date</th>
                <th className="text-left p-2 font-medium">Assessed By</th>
                <th className="text-left p-2 font-medium">Drugs</th>
                <th className="text-left p-2 font-medium">Compliant</th>
                <th className="text-left p-2 font-medium">Non-Compliant</th>
                <th className="text-left p-2 font-medium">Compliance %</th>
                <th className="text-left p-2 font-medium">Status</th>
                <th className="p-2"></th>
              </tr>
            </thead>
            <tbody>
              {assessments.map((a: any) => {
                const total = Number(a.item_count) || 1;
                const compliant = Number(a.compliant_count) || 0;
                const pct = Math.round(compliant * 100 / total);
                return (
                  <tr key={a.id} className="border-t hover:bg-muted/20">
                    <td className="p-2 font-mono text-xs">#{a.id}</td>
                    <td className="p-2">{a.assessment_date}</td>
                    <td className="p-2 text-xs">{a.assessed_by || '-'}</td>
                    <td className="p-2 text-center">{a.item_count}</td>
                    <td className="p-2 text-center text-green-600 font-bold">{a.compliant_count}</td>
                    <td className="p-2 text-center text-red-600 font-bold">{a.non_compliant_count}</td>
                    <td className="p-2">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 bg-muted rounded-full h-2 max-w-[80px]">
                          <div className={`h-2 rounded-full ${pct >= 80 ? 'bg-green-500' : pct >= 50 ? 'bg-yellow-500' : 'bg-red-500'}`}
                            style={{ width: `${pct}%` }} />
                        </div>
                        <span className="text-xs font-bold">{pct}%</span>
                      </div>
                    </td>
                    <td className="p-2">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded ${
                        a.status === 'draft' ? 'bg-gray-100 text-gray-700' :
                        a.status === 'submitted' ? 'bg-blue-100 text-blue-700' : 'bg-green-100 text-green-700'
                      }`}>{a.status}</span>
                    </td>
                    <td className="p-2">
                      <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setSelectedId(a.id)}>
                        <ChevronRight className="h-3 w-3" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {selectedId && <AssessmentDetailDialog id={selectedId} onClose={() => setSelectedId(null)} />}
    </div>
  );
}

function AssessmentDetailDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: assessment } = useQuery({
    queryKey: ["buffer-assessment", id],
    queryFn: () => apiFetch(`/pharmacy/buffer/assessments/${id}`),
  });

  const updateMut = useMutation({
    mutationFn: (data: any) => apiPatch(`/pharmacy/buffer/assessments/${id}`, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["buffer-assessment", id] });
      qc.invalidateQueries({ queryKey: ["buffer-assessments"] });
      toast({ title: "Assessment updated" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  if (!assessment) return null;

  const items = assessment.items || [];
  const compliant = items.filter((i: any) => i.compliance_status === 'compliant').length;
  const warning = items.filter((i: any) => i.compliance_status === 'warning').length;
  const nonCompliant = items.filter((i: any) => i.compliance_status === 'non_compliant').length;
  const pct = items.length > 0 ? Math.round(compliant * 100 / items.length) : 0;

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <FileText className="h-5 w-5" />Buffer Stock Assessment #{assessment.id}
        </DialogTitle></DialogHeader>

        <div className="grid grid-cols-4 gap-3 text-center">
          <div className="border rounded-lg p-2">
            <div className="text-xs text-muted-foreground">Total Drugs</div>
            <div className="text-xl font-bold">{items.length}</div>
          </div>
          <div className="border rounded-lg p-2">
            <div className="text-xs text-green-600">Compliant</div>
            <div className="text-xl font-bold text-green-600">{compliant}</div>
          </div>
          <div className="border rounded-lg p-2">
            <div className="text-xs text-yellow-600">Warning</div>
            <div className="text-xl font-bold text-yellow-600">{warning}</div>
          </div>
          <div className="border rounded-lg p-2">
            <div className="text-xs text-red-600">Non-Compliant</div>
            <div className="text-xl font-bold text-red-600">{nonCompliant}</div>
          </div>
        </div>

        <div className="flex items-center gap-2 text-sm">
          <strong>Compliance Rate:</strong>
          <div className="flex-1 bg-muted rounded-full h-3 max-w-[200px]">
            <div className={`h-3 rounded-full ${pct >= 80 ? 'bg-green-500' : pct >= 50 ? 'bg-yellow-500' : 'bg-red-500'}`}
              style={{ width: `${pct}%` }} />
          </div>
          <span className="font-bold">{pct}%</span>
          <span className="text-xs text-muted-foreground">| Assessed: {assessment.assessment_date} | By: {assessment.assessed_by || '-'}</span>
        </div>

        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2">Drug</th>
                <th className="text-right p-2">Stock</th>
                <th className="text-right p-2">Avg/Day</th>
                <th className="text-right p-2">DoH</th>
                <th className="text-right p-2">Target</th>
                <th className="text-right p-2">Required</th>
                <th className="text-right p-2">Shortfall</th>
                <th className="text-left p-2">Status</th>
                <th className="text-left p-2">Action</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i: any) => (
                <tr key={i.id} className={`border-t ${i.compliance_status === 'non_compliant' ? 'bg-red-50' : i.compliance_status === 'warning' ? 'bg-yellow-50' : ''}`}>
                  <td className="p-2 font-medium">{i.drug_name}</td>
                  <td className="p-2 text-right font-mono">{Number(i.current_stock_qty).toLocaleString()}</td>
                  <td className="p-2 text-right font-mono">{Number(i.avg_daily_consumption).toFixed(1)}</td>
                  <td className="p-2 text-right font-mono font-bold">{Number(i.days_stock_on_hand) > 9000 ? 'N/A' : Math.round(Number(i.days_stock_on_hand)) + 'd'}</td>
                  <td className="p-2 text-right font-mono">{i.buffer_target_days}d</td>
                  <td className="p-2 text-right font-mono">{Number(i.buffer_qty_required).toLocaleString()}</td>
                  <td className="p-2 text-right font-mono text-red-600">{Number(i.buffer_qty_shortfall) > 0 ? Number(i.buffer_qty_shortfall).toLocaleString() : '-'}</td>
                  <td className="p-2">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] ${
                      i.compliance_status === 'compliant' ? 'bg-green-100 text-green-700' :
                      i.compliance_status === 'warning' ? 'bg-yellow-100 text-yellow-700' : 'bg-red-100 text-red-700'
                    }`}>{i.compliance_status}</span>
                  </td>
                  <td className="p-2 text-[10px] max-w-[150px] truncate">{i.action_required || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <DialogFooter className="flex-wrap gap-2">
          {assessment.status === 'draft' && (
            <Button size="sm" onClick={() => updateMut.mutate({ status: 'submitted' })}>
              <CheckCircle className="h-4 w-4 mr-1" />Submit for Approval
            </Button>
          )}
          {assessment.status === 'submitted' && (
            <Button size="sm" onClick={() => updateMut.mutate({ status: 'approved', approved_by: getUsername() })}>
              <CheckCircle className="h-4 w-4 mr-1" />Approve Assessment
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReportsTab() {
  const [reportType, setReportType] = useState("compliance");

  const { data: complianceReport = [] } = useQuery({
    queryKey: ["buffer-report-compliance"],
    queryFn: () => apiFetch("/pharmacy/buffer/reports/compliance-summary"),
    enabled: reportType === "compliance",
  });

  const { data: nlemReport } = useQuery({
    queryKey: ["buffer-report-nlem"],
    queryFn: () => apiFetch("/pharmacy/buffer/reports/nlem-availability"),
    enabled: reportType === "nlem",
  });

  const { data: stockoutHistory = [] } = useQuery({
    queryKey: ["buffer-report-stockout"],
    queryFn: () => apiFetch("/pharmacy/buffer/reports/stockout-history"),
    enabled: reportType === "stockout",
  });

  const { data: emergencyLog = [] } = useQuery({
    queryKey: ["buffer-report-emergency"],
    queryFn: () => apiFetch("/pharmacy/buffer/reports/emergency-procurement"),
    enabled: reportType === "emergency",
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        {[
          { id: "compliance", label: "Compliance Summary" },
          { id: "nlem", label: "NLEM Availability" },
          { id: "stockout", label: "Stockout History" },
          { id: "emergency", label: "Emergency Procurement" },
        ].map(r => (
          <button key={r.id} onClick={() => setReportType(r.id)}
            className={`text-xs px-3 py-1.5 rounded-md ${reportType === r.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
            {r.label}
          </button>
        ))}
      </div>

      {reportType === "compliance" && (
        <div className="border rounded-lg overflow-hidden">
          <div className="bg-muted/30 p-2 text-xs font-medium">Critical Drug Buffer Compliance Report (NABH Submission Format)</div>
          <table className="w-full text-xs">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2">Assessment</th>
                <th className="text-left p-2">Date</th>
                <th className="text-left p-2">Assessed By</th>
                <th className="text-right p-2">Total</th>
                <th className="text-right p-2">Compliant</th>
                <th className="text-right p-2">Warning</th>
                <th className="text-right p-2">Non-Compliant</th>
                <th className="text-right p-2">Compliance %</th>
                <th className="text-left p-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {complianceReport.map((r: any) => (
                <tr key={r.id} className="border-t">
                  <td className="p-2 font-mono">#{r.id}</td>
                  <td className="p-2">{r.assessment_date}</td>
                  <td className="p-2">{r.assessed_by || '-'}</td>
                  <td className="p-2 text-right">{r.total_drugs}</td>
                  <td className="p-2 text-right text-green-600 font-bold">{r.compliant}</td>
                  <td className="p-2 text-right text-yellow-600">{r.warning}</td>
                  <td className="p-2 text-right text-red-600 font-bold">{r.non_compliant}</td>
                  <td className="p-2 text-right font-bold">{r.compliance_pct}%</td>
                  <td className="p-2"><span className={`px-1.5 py-0.5 rounded ${
                    r.status === 'approved' ? 'bg-green-100 text-green-700' : r.status === 'submitted' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100'
                  }`}>{r.status}</span></td>
                </tr>
              ))}
              {complianceReport.length === 0 && <tr><td colSpan={9} className="p-4 text-center text-muted-foreground">No assessments</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {reportType === "nlem" && nlemReport && (
        <div className="space-y-3">
          <div className="grid md:grid-cols-4 gap-3">
            <div className="border rounded-lg p-3 text-center">
              <div className="text-xs text-muted-foreground">Total NLEM Drugs</div>
              <div className="text-2xl font-bold">{nlemReport.total}</div>
            </div>
            <div className="border rounded-lg p-3 text-center">
              <div className="text-xs text-green-600">Available</div>
              <div className="text-2xl font-bold text-green-600">{nlemReport.available}</div>
            </div>
            <div className="border rounded-lg p-3 text-center">
              <div className="text-xs text-red-600">Out of Stock</div>
              <div className="text-2xl font-bold text-red-600">{nlemReport.out_of_stock}</div>
            </div>
            <div className="border rounded-lg p-3 text-center">
              <div className="text-xs text-muted-foreground">Availability %</div>
              <div className={`text-2xl font-bold ${nlemReport.pct >= 90 ? 'text-green-600' : nlemReport.pct >= 70 ? 'text-yellow-600' : 'text-red-600'}`}>
                {nlemReport.pct}%
              </div>
            </div>
          </div>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-muted/50">
                <tr>
                  <th className="text-left p-2">Drug</th>
                  <th className="text-right p-2">Stock</th>
                  <th className="text-left p-2">Availability</th>
                </tr>
              </thead>
              <tbody>
                {nlemReport.drugs.map((d: any) => (
                  <tr key={d.id} className={`border-t ${d.availability === 'out_of_stock' ? 'bg-red-50' : ''}`}>
                    <td className="p-2 font-medium">{d.drug_name}</td>
                    <td className="p-2 text-right font-mono">{Number(d.current_stock).toLocaleString()}</td>
                    <td className="p-2">
                      <span className={`px-1.5 py-0.5 rounded ${d.availability === 'available' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                        {d.availability === 'available' ? 'In Stock' : 'OUT OF STOCK'}
                      </span>
                    </td>
                  </tr>
                ))}
                {nlemReport.drugs.length === 0 && <tr><td colSpan={3} className="p-4 text-center text-muted-foreground">No NLEM drugs tracked</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {reportType === "stockout" && (
        <div className="border rounded-lg overflow-hidden">
          <div className="bg-muted/30 p-2 text-xs font-medium">Stockout History Report</div>
          <table className="w-full text-xs">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2">Drug</th>
                <th className="text-left p-2">Triggered</th>
                <th className="text-left p-2">Resolved</th>
                <th className="text-right p-2">Duration (days)</th>
                <th className="text-left p-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {stockoutHistory.map((s: any, i: number) => (
                <tr key={i} className="border-t">
                  <td className="p-2 font-medium">{s.drug_name || '-'}</td>
                  <td className="p-2">{new Date(s.triggered_at).toLocaleDateString()}</td>
                  <td className="p-2">{s.resolved_at ? new Date(s.resolved_at).toLocaleDateString() : '-'}</td>
                  <td className="p-2 text-right font-mono">{s.duration_days ? Number(s.duration_days).toFixed(1) : '-'}</td>
                  <td className="p-2"><span className={`px-1.5 py-0.5 rounded ${s.status === 'resolved' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>{s.status}</span></td>
                </tr>
              ))}
              {stockoutHistory.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-muted-foreground">No stockout events recorded</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {reportType === "emergency" && (
        <div className="border rounded-lg overflow-hidden">
          <div className="bg-muted/30 p-2 text-xs font-medium">Emergency Procurement Log</div>
          <table className="w-full text-xs">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2">Drug</th>
                <th className="text-left p-2">Alert Type</th>
                <th className="text-right p-2">DoH</th>
                <th className="text-left p-2">Triggered</th>
                <th className="text-left p-2">Acknowledged By</th>
                <th className="text-left p-2">Escalated To</th>
                <th className="text-right p-2">Resolution (hrs)</th>
                <th className="text-left p-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {emergencyLog.map((e: any) => (
                <tr key={e.id} className="border-t">
                  <td className="p-2 font-medium">{e.drug_name || '-'}</td>
                  <td className="p-2"><span className={`px-1.5 py-0.5 rounded ${
                    e.alert_type === 'stockout' ? 'bg-gray-900 text-white' : 'bg-red-100 text-red-700'
                  }`}>{ALERT_TYPE_LABELS[e.alert_type] || e.alert_type}</span></td>
                  <td className="p-2 text-right font-mono">{e.current_doh}d</td>
                  <td className="p-2">{new Date(e.triggered_at).toLocaleString()}</td>
                  <td className="p-2">{e.acknowledged_by || '-'}</td>
                  <td className="p-2">{e.escalated_to || '-'}</td>
                  <td className="p-2 text-right font-mono">{e.resolution_hours || '-'}</td>
                  <td className="p-2"><span className={`px-1.5 py-0.5 rounded ${e.status === 'resolved' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>{e.status}</span></td>
                </tr>
              ))}
              {emergencyLog.length === 0 && <tr><td colSpan={8} className="p-4 text-center text-muted-foreground">No emergency procurement events</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
