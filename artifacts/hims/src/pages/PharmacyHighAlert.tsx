import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  AlertTriangle, Shield, Search, Plus, CheckCircle, XCircle,
  ClipboardCheck, Eye, Package, FileText, BarChart3, ChevronRight
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPut = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PUT", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); };

type SubTab = "list" | "double-check" | "storage" | "dispense-log" | "compliance";

const CATEGORIES = [
  { value: "concentrated_electrolyte", label: "Concentrated Electrolyte", color: "bg-purple-100 text-purple-800 border-purple-300" },
  { value: "anticoagulant", label: "Anticoagulant", color: "bg-orange-100 text-orange-800 border-orange-300" },
  { value: "insulin", label: "Insulin", color: "bg-blue-100 text-blue-800 border-blue-300" },
  { value: "chemotherapy", label: "Chemotherapy", color: "bg-pink-100 text-pink-800 border-pink-300" },
  { value: "neuromuscular_blocker", label: "Neuromuscular Blocker", color: "bg-red-100 text-red-800 border-red-300" },
  { value: "opioid", label: "Opioid", color: "bg-amber-100 text-amber-800 border-amber-300" },
  { value: "sedative", label: "Sedative", color: "bg-indigo-100 text-indigo-800 border-indigo-300" },
  { value: "thrombolytic", label: "Thrombolytic", color: "bg-cyan-100 text-cyan-800 border-cyan-300" },
  { value: "custom", label: "Custom", color: "bg-gray-100 text-gray-800 border-gray-300" },
];

const getCategoryStyle = (cat: string) => CATEGORIES.find(c => c.value === cat)?.color || "bg-gray-100 text-gray-800";
const getCategoryLabel = (cat: string) => CATEGORIES.find(c => c.value === cat)?.label || cat;

function HighAlertBadge({ category, small }: { category?: string; small?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 font-bold border rounded px-2 py-0.5 ${small ? "text-[10px]" : "text-xs"} bg-red-600 text-white border-red-700 animate-pulse`}>
      <AlertTriangle className={small ? "w-3 h-3" : "w-3.5 h-3.5"} />
      HIGH ALERT
      {category && <span className="font-normal opacity-80 ml-1">-- {getCategoryLabel(category)}</span>}
    </span>
  );
}

export default function PharmacyHighAlert() {
  const [subTab, setSubTab] = useState<SubTab>("list");

  const SUB_TABS: { id: SubTab; label: string; icon: any }[] = [
    { id: "list", label: "Drug List", icon: Shield },
    { id: "double-check", label: "Double-Check Queue", icon: ClipboardCheck },
    { id: "storage", label: "Storage Compliance", icon: Package },
    { id: "dispense-log", label: "Dispense Log", icon: FileText },
    { id: "compliance", label: "Compliance Report", icon: BarChart3 },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 pb-3 border-b">
        <div className="bg-red-600 text-white p-2 rounded">
          <AlertTriangle className="w-5 h-5" />
        </div>
        <div>
          <h2 className="text-lg font-bold">High-Alert Drug Management</h2>
          <p className="text-xs text-muted-foreground">ISMP / NABH high-alert drug safety program</p>
        </div>
      </div>

      <div className="flex gap-1 border-b pb-1">
        {SUB_TABS.map(t => (
          <button key={t.id} onClick={() => setSubTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-t transition-colors ${subTab === t.id ? "bg-red-50 text-red-800 border-b-2 border-red-600" : "text-muted-foreground hover:text-foreground hover:bg-muted/50"}`}>
            <t.icon className="w-3.5 h-3.5" />
            {t.label}
          </button>
        ))}
      </div>

      {subTab === "list" && <DrugListTab />}
      {subTab === "double-check" && <DoubleCheckTab />}
      {subTab === "storage" && <StorageTab />}
      {subTab === "dispense-log" && <DispenseLogTab />}
      {subTab === "compliance" && <ComplianceTab />}
    </div>
  );
}

function DrugListTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [catFilter, setCatFilter] = useState("all");
  const [showAdd, setShowAdd] = useState(false);
  const [editDrug, setEditDrug] = useState<any>(null);
  const [form, setForm] = useState({
    drug_master_id: "", alert_category: "custom", risk_rationale: "",
    double_check_required: true, special_storage_required: false,
    special_storage_notes: "", warning_label_text: "", reference_source: "internal",
  });

  const { data: drugs = [], isLoading } = useQuery({ queryKey: ["ha-drugs"], queryFn: () => apiFetch("/pharmacy/high-alert/drugs?active=all") });
  const { data: allDrugs = [] } = useQuery({ queryKey: ["drug-master-list"], queryFn: () => apiFetch("/pharmacy/drugs") });

  const addMut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/high-alert/drugs", d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ha-drugs"] }); setShowAdd(false); toast({ title: "Drug added to high-alert list" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const updateMut = useMutation({
    mutationFn: (d: any) => apiPut(`/pharmacy/high-alert/drugs/${d.id}`, d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ha-drugs"] }); setEditDrug(null); toast({ title: "Updated" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const toggleMut = useMutation({
    mutationFn: (d: any) => apiPatch(`/pharmacy/high-alert/drugs/${d.id}/${d.is_active ? "deactivate" : "activate"}`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ha-drugs"] }); toast({ title: "Status updated" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const seedMut = useMutation({
    mutationFn: () => apiPost("/pharmacy/high-alert/seed-ismp", {}),
    onSuccess: (d: any) => { qc.invalidateQueries({ queryKey: ["ha-drugs"] }); toast({ title: `ISMP list seeded: ${d.seeded} drugs added, ${d.skipped} skipped` }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const filtered = drugs.filter((d: any) => {
    if (catFilter !== "all" && d.alert_category !== catFilter) return false;
    if (search && !d.brand_name?.toLowerCase().includes(search.toLowerCase()) && !d.generic_name?.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const grouped = CATEGORIES.reduce((acc: any, cat) => {
    const items = filtered.filter((d: any) => d.alert_category === cat.value);
    if (items.length > 0) acc[cat.value] = items;
    return acc;
  }, {});

  const resetForm = () => setForm({ drug_master_id: "", alert_category: "custom", risk_rationale: "", double_check_required: true, special_storage_required: false, special_storage_notes: "", warning_label_text: "", reference_source: "internal" });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-muted-foreground" />
          <Input placeholder="Search high-alert drugs..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8 h-9 text-sm" />
        </div>
        <Select value={catFilter} onValueChange={setCatFilter}>
          <SelectTrigger className="w-[200px] h-9 text-sm"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Categories</SelectItem>
            {CATEGORIES.map(c => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" onClick={() => seedMut.mutate()}>Seed ISMP List</Button>
        <Button size="sm" onClick={() => { resetForm(); setShowAdd(true); }} className="bg-red-600 hover:bg-red-700">
          <Plus className="w-3.5 h-3.5 mr-1" /> Add High-Alert Drug
        </Button>
      </div>

      <div className="bg-red-50 border border-red-200 rounded p-3 flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 text-red-600 mt-0.5 flex-shrink-0" />
        <div className="text-xs text-red-800">
          <span className="font-bold">High-Alert Medications</span> bear a heightened risk of causing significant patient harm when used in error.
          All drugs on this list require mandatory double-check verification before dispensing. Reference: ISMP (Institute for Safe Medication Practices).
        </div>
      </div>

      {isLoading ? <div className="text-center py-8 text-sm text-muted-foreground">Loading...</div> : (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <div className="border rounded p-3 bg-red-50">
              <div className="text-2xl font-bold text-red-700">{drugs.filter((d: any) => d.is_active).length}</div>
              <div className="text-xs text-muted-foreground">Active High-Alert Drugs</div>
            </div>
            <div className="border rounded p-3">
              <div className="text-2xl font-bold">{drugs.filter((d: any) => d.special_storage_required).length}</div>
              <div className="text-xs text-muted-foreground">Require Special Storage</div>
            </div>
            <div className="border rounded p-3">
              <div className="text-2xl font-bold">{Object.keys(grouped).length}</div>
              <div className="text-xs text-muted-foreground">Active Categories</div>
            </div>
          </div>

          {Object.entries(grouped).map(([cat, items]: [string, any]) => (
            <div key={cat} className="border rounded overflow-hidden">
              <div className={`px-3 py-2 flex items-center gap-2 ${getCategoryStyle(cat)} border-b`}>
                <AlertTriangle className="w-4 h-4" />
                <span className="font-bold text-sm">{getCategoryLabel(cat)}</span>
                <span className="text-xs opacity-70">({items.length} drugs)</span>
              </div>
              <div className="divide-y">
                {items.map((d: any) => (
                  <div key={d.id} className={`px-3 py-2.5 flex items-center gap-3 hover:bg-muted/30 ${!d.is_active ? "opacity-50" : ""}`}>
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-sm">{d.brand_name || d.generic_name}</span>
                        <HighAlertBadge small />
                        {d.special_storage_required && <span className="text-[10px] bg-amber-100 text-amber-700 border border-amber-300 rounded px-1.5 py-0.5">Special Storage</span>}
                        {!d.is_active && <span className="text-[10px] bg-gray-200 text-gray-600 rounded px-1.5 py-0.5">Inactive</span>}
                        <span className="text-[10px] bg-white border rounded px-1.5 py-0.5">{d.reference_source}</span>
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5">{d.risk_rationale}</div>
                      {d.warning_label_text && (
                        <div className="text-[10px] mt-1 bg-yellow-50 border border-yellow-200 text-yellow-800 rounded px-2 py-1 inline-block">
                          {d.warning_label_text}
                        </div>
                      )}
                    </div>
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => {
                        setEditDrug(d);
                        setForm({
                          drug_master_id: String(d.drug_master_id), alert_category: d.alert_category,
                          risk_rationale: d.risk_rationale || "", double_check_required: d.double_check_required,
                          special_storage_required: d.special_storage_required, special_storage_notes: d.special_storage_notes || "",
                          warning_label_text: d.warning_label_text || "", reference_source: d.reference_source || "internal",
                        });
                      }}>Edit</Button>
                      <Button size="sm" variant={d.is_active ? "outline" : "default"}
                        className={`h-7 text-xs ${d.is_active ? "text-red-600 border-red-300" : ""}`}
                        onClick={() => toggleMut.mutate(d)}>
                        {d.is_active ? "Deactivate" : "Activate"}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}

          {Object.keys(grouped).length === 0 && (
            <div className="text-center py-12 text-sm text-muted-foreground border rounded">
              No high-alert drugs found. Use "Seed ISMP List" to populate the standard list.
            </div>
          )}
        </div>
      )}

      <Dialog open={showAdd || !!editDrug} onOpenChange={v => { if (!v) { setShowAdd(false); setEditDrug(null); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-red-600" />
              {editDrug ? "Edit High-Alert Drug" : "Add High-Alert Drug"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {!editDrug && (
              <div>
                <Label className="text-xs font-medium">Drug *</Label>
                <Select value={form.drug_master_id} onValueChange={v => setForm(p => ({ ...p, drug_master_id: v }))}>
                  <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select drug..." /></SelectTrigger>
                  <SelectContent>
                    {allDrugs.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.brand_name} ({d.generic_name})</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div>
              <Label className="text-xs font-medium">Alert Category *</Label>
              <Select value={form.alert_category} onValueChange={v => setForm(p => ({ ...p, alert_category: v }))}>
                <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map(c => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs font-medium">Risk Rationale</Label>
              <textarea className="w-full border rounded px-3 py-2 text-sm h-16 resize-none" value={form.risk_rationale} onChange={e => setForm(p => ({ ...p, risk_rationale: e.target.value }))} />
            </div>
            <div>
              <Label className="text-xs font-medium">Warning Label Text</Label>
              <Input className="h-9 text-sm" value={form.warning_label_text} onChange={e => setForm(p => ({ ...p, warning_label_text: e.target.value }))} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.double_check_required} onChange={e => setForm(p => ({ ...p, double_check_required: e.target.checked }))} className="rounded" />
                Mandatory double-check
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.special_storage_required} onChange={e => setForm(p => ({ ...p, special_storage_required: e.target.checked }))} className="rounded" />
                Special storage required
              </label>
            </div>
            {form.special_storage_required && (
              <div>
                <Label className="text-xs font-medium">Storage Notes</Label>
                <textarea className="w-full border rounded px-3 py-2 text-sm h-12 resize-none" value={form.special_storage_notes} onChange={e => setForm(p => ({ ...p, special_storage_notes: e.target.value }))} />
              </div>
            )}
            <div>
              <Label className="text-xs font-medium">Reference Source</Label>
              <Select value={form.reference_source} onValueChange={v => setForm(p => ({ ...p, reference_source: v }))}>
                <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ISMP">ISMP</SelectItem>
                  <SelectItem value="NABH">NABH</SelectItem>
                  <SelectItem value="internal">Internal</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setShowAdd(false); setEditDrug(null); }}>Cancel</Button>
            <Button className="bg-red-600 hover:bg-red-700" onClick={() => {
              if (editDrug) {
                updateMut.mutate({ id: editDrug.id, ...form });
              } else {
                if (!form.drug_master_id) return;
                addMut.mutate({ ...form, drug_master_id: parseInt(form.drug_master_id) });
              }
            }}>
              {editDrug ? "Update" : "Add to High-Alert List"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DoubleCheckTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showFirst, setShowFirst] = useState(false);
  const [showSecond, setShowSecond] = useState<any>(null);
  const [showOverride, setShowOverride] = useState<any>(null);
  const [firstForm, setFirstForm] = useState({ drug_master_id: "", first_check_by: "", patient_id: "", prescription_id: "", first_check_notes: "" });
  const [secondForm, setSecondForm] = useState({ second_check_by: "", second_check_notes: "" });
  const [overrideForm, setOverrideForm] = useState({ override_reason: "", override_approved_by: "" });

  const { data: pendingChecks = [] } = useQuery({ queryKey: ["ha-pending-checks"], queryFn: () => apiFetch("/pharmacy/high-alert/double-checks?pending=true"), refetchInterval: 10000 });
  const { data: recentChecks = [] } = useQuery({ queryKey: ["ha-recent-checks"], queryFn: () => apiFetch("/pharmacy/high-alert/double-checks?limit=20") });
  const { data: haDrugs = [] } = useQuery({ queryKey: ["ha-drugs"], queryFn: () => apiFetch("/pharmacy/high-alert/drugs") });

  const firstMut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/high-alert/double-check/first", d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ha-pending-checks"] }); qc.invalidateQueries({ queryKey: ["ha-recent-checks"] }); setShowFirst(false); toast({ title: "First check recorded. Awaiting second pharmacist." }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const secondMut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/high-alert/double-check/second", d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ha-pending-checks"] }); qc.invalidateQueries({ queryKey: ["ha-recent-checks"] }); setShowSecond(null); toast({ title: "Double-check complete. Dispensing authorized." }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const overrideMut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/high-alert/double-check/override", d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ha-pending-checks"] }); qc.invalidateQueries({ queryKey: ["ha-recent-checks"] }); setShowOverride(null); toast({ title: "Override approved with audit record." }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold">Double-Check Verification Queue</h3>
        <Button size="sm" onClick={() => { setFirstForm({ drug_master_id: "", first_check_by: "", patient_id: "", prescription_id: "", first_check_notes: "" }); setShowFirst(true); }} className="bg-red-600 hover:bg-red-700">
          <Plus className="w-3.5 h-3.5 mr-1" /> Initiate First Check
        </Button>
      </div>

      {pendingChecks.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
            <span className="text-xs font-bold text-red-700">AWAITING SECOND CHECK ({pendingChecks.length})</span>
          </div>
          <div className="border-2 border-red-300 rounded bg-red-50 divide-y divide-red-200">
            {pendingChecks.map((c: any) => (
              <div key={c.id} className="px-3 py-3 flex items-center gap-3">
                <div className="bg-red-600 text-white p-2 rounded">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm">{c.brand_name} {c.strength}</span>
                    <HighAlertBadge small />
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    Patient: {c.patient_name || "N/A"} | First check: {c.first_check_by} at {new Date(c.first_check_at).toLocaleTimeString()}
                  </div>
                  {c.first_check_notes && <div className="text-xs text-muted-foreground">Notes: {c.first_check_notes}</div>}
                </div>
                <div className="flex gap-1.5">
                  <Button size="sm" className="bg-green-600 hover:bg-green-700 text-white h-8" onClick={() => { setShowSecond(c); setSecondForm({ second_check_by: "", second_check_notes: "" }); }}>
                    <CheckCircle className="w-3.5 h-3.5 mr-1" /> Verify (2nd Check)
                  </Button>
                  <Button size="sm" variant="outline" className="h-8 text-xs text-amber-700 border-amber-300" onClick={() => { setShowOverride(c); setOverrideForm({ override_reason: "", override_approved_by: "" }); }}>
                    Override
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div>
        <h4 className="text-xs font-bold mb-2 text-muted-foreground uppercase tracking-wider">Recent Double-Check Activity</h4>
        <div className="border rounded divide-y">
          {recentChecks.length === 0 && <div className="px-3 py-8 text-center text-sm text-muted-foreground">No double-check records yet</div>}
          {recentChecks.map((c: any) => (
            <div key={c.id} className="px-3 py-2 flex items-center gap-3 text-sm">
              <div className={`p-1 rounded ${c.both_checks_passed ? (c.override_reason ? "bg-amber-100" : "bg-green-100") : "bg-red-100"}`}>
                {c.both_checks_passed ? (c.override_reason ? <AlertTriangle className="w-4 h-4 text-amber-600" /> : <CheckCircle className="w-4 h-4 text-green-600" />) : <XCircle className="w-4 h-4 text-red-600" />}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{c.brand_name} {c.strength}</span>
                  {c.override_reason && <span className="text-[10px] bg-amber-100 text-amber-700 rounded px-1.5 py-0.5 border border-amber-200">OVERRIDE</span>}
                </div>
                <div className="text-xs text-muted-foreground">
                  1st: {c.first_check_by} | 2nd: {c.second_check_by || "Pending"} | Patient: {c.patient_name || "N/A"}
                </div>
                {c.override_reason && <div className="text-[10px] text-amber-700">Override: {c.override_reason} (by {c.override_approved_by})</div>}
              </div>
              <span className="text-xs text-muted-foreground">{new Date(c.created_at).toLocaleDateString()}</span>
            </div>
          ))}
        </div>
      </div>

      <Dialog open={showFirst} onOpenChange={v => { if (!v) setShowFirst(false); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-red-600" />
              First Check -- High-Alert Drug Verification
            </DialogTitle>
          </DialogHeader>
          <div className="bg-red-50 border border-red-200 rounded p-3 text-xs text-red-800">
            <span className="font-bold">Step 1 of 2:</span> Prepare the medication, verify drug name, strength, dose, and patient identity. Then sign off below. A second pharmacist must independently verify before dispensing is authorized.
          </div>
          <div className="space-y-3">
            <div>
              <Label className="text-xs font-medium">High-Alert Drug *</Label>
              <Select value={firstForm.drug_master_id} onValueChange={v => setFirstForm(p => ({ ...p, drug_master_id: v }))}>
                <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select drug..." /></SelectTrigger>
                <SelectContent>
                  {haDrugs.map((d: any) => <SelectItem key={d.drug_master_id} value={String(d.drug_master_id)}>{d.brand_name} ({d.alert_category})</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs font-medium">Your Name / ID *</Label>
              <Input className="h-9 text-sm" value={firstForm.first_check_by} onChange={e => setFirstForm(p => ({ ...p, first_check_by: e.target.value }))} placeholder="Enter your pharmacist ID or name" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs font-medium">Patient ID</Label>
                <Input className="h-9 text-sm" value={firstForm.patient_id} onChange={e => setFirstForm(p => ({ ...p, patient_id: e.target.value }))} />
              </div>
              <div>
                <Label className="text-xs font-medium">Prescription ID</Label>
                <Input className="h-9 text-sm" value={firstForm.prescription_id} onChange={e => setFirstForm(p => ({ ...p, prescription_id: e.target.value }))} />
              </div>
            </div>
            <div>
              <Label className="text-xs font-medium">Verification Notes</Label>
              <textarea className="w-full border rounded px-3 py-2 text-sm h-16 resize-none" value={firstForm.first_check_notes} onChange={e => setFirstForm(p => ({ ...p, first_check_notes: e.target.value }))} placeholder="Drug, strength, dose, patient verified..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowFirst(false)}>Cancel</Button>
            <Button className="bg-red-600 hover:bg-red-700" disabled={!firstForm.drug_master_id || !firstForm.first_check_by}
              onClick={() => firstMut.mutate({
                drug_master_id: parseInt(firstForm.drug_master_id),
                first_check_by: firstForm.first_check_by,
                patient_id: firstForm.patient_id ? parseInt(firstForm.patient_id) : undefined,
                prescription_id: firstForm.prescription_id ? parseInt(firstForm.prescription_id) : undefined,
                first_check_notes: firstForm.first_check_notes || undefined,
              })}>
              Confirm First Check
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!showSecond} onOpenChange={v => { if (!v) setShowSecond(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CheckCircle className="w-5 h-5 text-green-600" />
              Second Check -- Independent Verification
            </DialogTitle>
          </DialogHeader>
          {showSecond && (
            <>
              <div className="bg-red-50 border border-red-200 rounded p-3 space-y-1">
                <div className="flex items-center gap-2">
                  <HighAlertBadge />
                  <span className="font-bold text-sm">{showSecond.brand_name} {showSecond.strength}</span>
                </div>
                <div className="text-xs text-red-800">
                  <span className="font-bold">Step 2 of 2:</span> Independently verify: drug name, strength, dose calculation, patient identity, and route of administration.
                  You must be a DIFFERENT pharmacist from the first checker ({showSecond.first_check_by}).
                </div>
              </div>
              <div className="space-y-3">
                <div>
                  <Label className="text-xs font-medium">Second Pharmacist Name / ID *</Label>
                  <Input className="h-9 text-sm" value={secondForm.second_check_by} onChange={e => setSecondForm(p => ({ ...p, second_check_by: e.target.value }))} placeholder="Enter your pharmacist ID (must differ from first checker)" />
                </div>
                <div>
                  <Label className="text-xs font-medium">Verification Notes</Label>
                  <textarea className="w-full border rounded px-3 py-2 text-sm h-16 resize-none" value={secondForm.second_check_notes} onChange={e => setSecondForm(p => ({ ...p, second_check_notes: e.target.value }))} placeholder="Independent verification confirmed..." />
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setShowSecond(null)}>Cancel</Button>
                <Button className="bg-green-600 hover:bg-green-700" disabled={!secondForm.second_check_by}
                  onClick={() => secondMut.mutate({ double_check_id: showSecond.id, ...secondForm })}>
                  Confirm Second Check -- Authorize Dispensing
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!showOverride} onOpenChange={v => { if (!v) setShowOverride(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-600" />
              Manager Override -- Double-Check Bypass
            </DialogTitle>
          </DialogHeader>
          {showOverride && (
            <>
              <div className="bg-amber-50 border border-amber-200 rounded p-3 text-xs text-amber-800">
                <span className="font-bold">Warning:</span> Overriding the double-check requirement bypasses a critical safety measure.
                This action is restricted to pharmacy managers and will create a permanent audit record.
                Drug: <span className="font-bold">{showOverride.brand_name} {showOverride.strength}</span>
              </div>
              <div className="space-y-3">
                <div>
                  <Label className="text-xs font-medium">Pharmacy Manager Name / ID *</Label>
                  <Input className="h-9 text-sm" value={overrideForm.override_approved_by} onChange={e => setOverrideForm(p => ({ ...p, override_approved_by: e.target.value }))} />
                </div>
                <div>
                  <Label className="text-xs font-medium">Override Reason (minimum 5 characters) *</Label>
                  <textarea className="w-full border rounded px-3 py-2 text-sm h-20 resize-none" value={overrideForm.override_reason} onChange={e => setOverrideForm(p => ({ ...p, override_reason: e.target.value }))} placeholder="Explain why double-check is being bypassed..." />
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setShowOverride(null)}>Cancel</Button>
                <Button className="bg-amber-600 hover:bg-amber-700" disabled={overrideForm.override_reason.length < 5 || !overrideForm.override_approved_by}
                  onClick={() => overrideMut.mutate({ double_check_id: showOverride.id, ...overrideForm })}>
                  Approve Override
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StorageTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ drug_master_id: "", verified_by: "", is_separately_stored: false, is_labeled: false, remarks: "" });

  const { data: haDrugs = [] } = useQuery({ queryKey: ["ha-drugs"], queryFn: () => apiFetch("/pharmacy/high-alert/drugs") });
  const storageDrugs = haDrugs.filter((d: any) => d.special_storage_required && d.is_active);

  const today = new Date().toISOString().split("T")[0];
  const { data: todayLogs = [] } = useQuery({ queryKey: ["ha-storage-today", today], queryFn: () => apiFetch(`/pharmacy/high-alert/storage-logs?date=${today}`) });

  const logMut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/high-alert/storage-log", d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ha-storage-today"] }); setShowAdd(false); toast({ title: "Storage compliance recorded" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const checkedDrugIds = new Set(todayLogs.map((l: any) => l.drug_master_id));
  const compliantCount = todayLogs.filter((l: any) => l.is_separately_stored && l.is_labeled).length;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold">Daily Storage Compliance Checklist</h3>
        <Button size="sm" onClick={() => { setForm({ drug_master_id: "", verified_by: "", is_separately_stored: false, is_labeled: false, remarks: "" }); setShowAdd(true); }} className="bg-red-600 hover:bg-red-700">
          <Plus className="w-3.5 h-3.5 mr-1" /> Log Storage Check
        </Button>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div className="border rounded p-3">
          <div className="text-2xl font-bold">{storageDrugs.length}</div>
          <div className="text-xs text-muted-foreground">Require Special Storage</div>
        </div>
        <div className={`border rounded p-3 ${checkedDrugIds.size === storageDrugs.length && storageDrugs.length > 0 ? "bg-green-50 border-green-200" : "bg-amber-50 border-amber-200"}`}>
          <div className="text-2xl font-bold">{checkedDrugIds.size} / {storageDrugs.length}</div>
          <div className="text-xs text-muted-foreground">Checked Today</div>
        </div>
        <div className={`border rounded p-3 ${compliantCount === todayLogs.length && todayLogs.length > 0 ? "bg-green-50 border-green-200" : ""}`}>
          <div className="text-2xl font-bold">{todayLogs.length > 0 ? Math.round((compliantCount / todayLogs.length) * 100) : 0}%</div>
          <div className="text-xs text-muted-foreground">Compliance Rate</div>
        </div>
      </div>

      <div className="border rounded">
        <div className="px-3 py-2 bg-muted/50 border-b text-xs font-bold uppercase tracking-wider">Drugs Requiring Special Storage</div>
        <div className="divide-y">
          {storageDrugs.map((d: any) => {
            const log = todayLogs.find((l: any) => l.drug_master_id === d.drug_master_id);
            const compliant = log?.is_separately_stored && log?.is_labeled;
            return (
              <div key={d.id} className="px-3 py-2.5 flex items-center gap-3">
                <div className={`p-1 rounded ${log ? (compliant ? "bg-green-100" : "bg-amber-100") : "bg-gray-100"}`}>
                  {log ? (compliant ? <CheckCircle className="w-4 h-4 text-green-600" /> : <AlertTriangle className="w-4 h-4 text-amber-600" />) : <XCircle className="w-4 h-4 text-gray-400" />}
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-sm">{d.brand_name}</span>
                    <HighAlertBadge small />
                    <span className={`text-[10px] rounded px-1.5 py-0.5 border ${getCategoryStyle(d.alert_category)}`}>{getCategoryLabel(d.alert_category)}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">{d.special_storage_notes}</div>
                  {log && (
                    <div className="text-[10px] mt-0.5 text-muted-foreground">
                      Checked by {log.verified_by} at {new Date(log.verified_at).toLocaleTimeString()}
                      {!log.is_separately_stored && <span className="text-red-600 ml-1">[Not separately stored]</span>}
                      {!log.is_labeled && <span className="text-red-600 ml-1">[Not labeled]</span>}
                    </div>
                  )}
                </div>
                {!log && (
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => {
                    setForm({ drug_master_id: String(d.drug_master_id), verified_by: "", is_separately_stored: false, is_labeled: false, remarks: "" });
                    setShowAdd(true);
                  }}>Check Now</Button>
                )}
              </div>
            );
          })}
          {storageDrugs.length === 0 && <div className="px-3 py-8 text-center text-sm text-muted-foreground">No drugs require special storage verification</div>}
        </div>
      </div>

      <Dialog open={showAdd} onOpenChange={v => { if (!v) setShowAdd(false); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Storage Compliance Check</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs font-medium">Drug *</Label>
              <Select value={form.drug_master_id} onValueChange={v => setForm(p => ({ ...p, drug_master_id: v }))}>
                <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select drug..." /></SelectTrigger>
                <SelectContent>
                  {storageDrugs.map((d: any) => <SelectItem key={d.drug_master_id} value={String(d.drug_master_id)}>{d.brand_name} - {getCategoryLabel(d.alert_category)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs font-medium">Verified By *</Label>
              <Input className="h-9 text-sm" value={form.verified_by} onChange={e => setForm(p => ({ ...p, verified_by: e.target.value }))} placeholder="Your name or ID" />
            </div>
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm p-2 border rounded hover:bg-muted/30">
                <input type="checkbox" checked={form.is_separately_stored} onChange={e => setForm(p => ({ ...p, is_separately_stored: e.target.checked }))} className="rounded" />
                Drug is stored in designated high-alert area (red-lidded bins / locked cabinet)
              </label>
              <label className="flex items-center gap-2 text-sm p-2 border rounded hover:bg-muted/30">
                <input type="checkbox" checked={form.is_labeled} onChange={e => setForm(p => ({ ...p, is_labeled: e.target.checked }))} className="rounded" />
                Warning label is visible and intact on storage container
              </label>
            </div>
            <div>
              <Label className="text-xs font-medium">Remarks</Label>
              <textarea className="w-full border rounded px-3 py-2 text-sm h-12 resize-none" value={form.remarks} onChange={e => setForm(p => ({ ...p, remarks: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
            <Button disabled={!form.drug_master_id || !form.verified_by} onClick={() => logMut.mutate({ ...form, drug_master_id: parseInt(form.drug_master_id) })}>
              Record Compliance Check
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DispenseLogTab() {
  const [filters, setFilters] = useState({ from_date: "", to_date: "", pharmacist: "" });
  const params = new URLSearchParams();
  if (filters.from_date) params.set("from_date", filters.from_date);
  if (filters.to_date) params.set("to_date", filters.to_date);
  if (filters.pharmacist) params.set("pharmacist", filters.pharmacist);

  const { data: logs = [] } = useQuery({ queryKey: ["ha-dispense-log", filters], queryFn: () => apiFetch(`/pharmacy/high-alert/dispense-log?${params}`) });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h3 className="text-sm font-bold">High-Alert Dispense Log</h3>
        <div className="flex-1" />
        <Input type="date" className="h-9 text-sm w-[140px]" value={filters.from_date} onChange={e => setFilters(p => ({ ...p, from_date: e.target.value }))} />
        <span className="text-xs text-muted-foreground">to</span>
        <Input type="date" className="h-9 text-sm w-[140px]" value={filters.to_date} onChange={e => setFilters(p => ({ ...p, to_date: e.target.value }))} />
        <Input className="h-9 text-sm w-[160px]" placeholder="Pharmacist..." value={filters.pharmacist} onChange={e => setFilters(p => ({ ...p, pharmacist: e.target.value }))} />
      </div>

      <div className="border rounded overflow-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-xs uppercase tracking-wider">
            <tr>
              <th className="px-3 py-2 text-left">Date</th>
              <th className="px-3 py-2 text-left">Drug</th>
              <th className="px-3 py-2 text-left">Category</th>
              <th className="px-3 py-2 text-left">Patient</th>
              <th className="px-3 py-2 text-left">1st Check</th>
              <th className="px-3 py-2 text-left">2nd Check</th>
              <th className="px-3 py-2 text-left">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {logs.map((l: any) => (
              <tr key={l.id} className="hover:bg-muted/30">
                <td className="px-3 py-2 text-xs">{new Date(l.created_at).toLocaleDateString()}</td>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-1.5">
                    <span className="font-medium">{l.brand_name}</span>
                    <HighAlertBadge small />
                  </div>
                  <div className="text-xs text-muted-foreground">{l.strength} {l.dosage_form}</div>
                </td>
                <td className="px-3 py-2">
                  <span className={`text-[10px] rounded px-1.5 py-0.5 border ${getCategoryStyle(l.alert_category)}`}>{getCategoryLabel(l.alert_category)}</span>
                </td>
                <td className="px-3 py-2 text-xs">{l.patient_name || "N/A"}{l.mrn ? ` (${l.mrn})` : ""}</td>
                <td className="px-3 py-2 text-xs">{l.first_check_by}<br /><span className="text-muted-foreground">{l.first_check_at ? new Date(l.first_check_at).toLocaleTimeString() : ""}</span></td>
                <td className="px-3 py-2 text-xs">{l.second_check_by || "-"}<br /><span className="text-muted-foreground">{l.second_check_at ? new Date(l.second_check_at).toLocaleTimeString() : ""}</span></td>
                <td className="px-3 py-2">
                  {l.override_reason
                    ? <span className="text-[10px] bg-amber-100 text-amber-700 border border-amber-200 rounded px-1.5 py-0.5">OVERRIDE</span>
                    : <span className="text-[10px] bg-green-100 text-green-700 border border-green-200 rounded px-1.5 py-0.5">VERIFIED</span>
                  }
                </td>
              </tr>
            ))}
            {logs.length === 0 && (
              <tr><td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">No dispense log entries found</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ComplianceTab() {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const { data: report } = useQuery({ queryKey: ["ha-compliance", month], queryFn: () => apiFetch(`/pharmacy/high-alert/compliance-report?month=${month}`) });

  if (!report) return <div className="text-center py-8 text-sm text-muted-foreground">Loading...</div>;

  const dc = report.double_check;
  const st = report.storage;
  const cats = report.by_category || [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold">Monthly High-Alert Compliance Report</h3>
        <Input type="month" className="h-9 text-sm w-[180px]" value={month} onChange={e => setMonth(e.target.value)} />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="border rounded p-4 space-y-3">
          <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Double-Check Compliance</h4>
          <div className="text-center">
            <div className={`text-4xl font-bold ${dc.compliance_rate >= 95 ? "text-green-600" : dc.compliance_rate >= 80 ? "text-amber-600" : "text-red-600"}`}>
              {dc.compliance_rate}%
            </div>
            <div className="text-xs text-muted-foreground mt-1">Compliance Rate</div>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="p-2 bg-muted/30 rounded">
              <div className="text-lg font-bold">{dc.total}</div>
              <div className="text-[10px] text-muted-foreground">Total Checks</div>
            </div>
            <div className="p-2 bg-green-50 rounded">
              <div className="text-lg font-bold text-green-700">{dc.proper_checks}</div>
              <div className="text-[10px] text-muted-foreground">Proper Checks</div>
            </div>
            <div className="p-2 bg-amber-50 rounded">
              <div className="text-lg font-bold text-amber-700">{dc.overrides}</div>
              <div className="text-[10px] text-muted-foreground">Overrides</div>
            </div>
          </div>
        </div>

        <div className="border rounded p-4 space-y-3">
          <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Storage Compliance</h4>
          <div className="text-center">
            <div className={`text-4xl font-bold ${st.compliance_rate >= 95 ? "text-green-600" : st.compliance_rate >= 80 ? "text-amber-600" : "text-red-600"}`}>
              {st.compliance_rate}%
            </div>
            <div className="text-xs text-muted-foreground mt-1">Compliance Rate</div>
          </div>
          <div className="grid grid-cols-2 gap-2 text-center">
            <div className="p-2 bg-muted/30 rounded">
              <div className="text-lg font-bold">{st.total_checks}</div>
              <div className="text-[10px] text-muted-foreground">Total Inspections</div>
            </div>
            <div className="p-2 bg-green-50 rounded">
              <div className="text-lg font-bold text-green-700">{st.compliant}</div>
              <div className="text-[10px] text-muted-foreground">Fully Compliant</div>
            </div>
          </div>
        </div>
      </div>

      {cats.length > 0 && (
        <div className="border rounded">
          <div className="px-3 py-2 bg-muted/50 border-b text-xs font-bold uppercase tracking-wider">Breakdown by Category</div>
          <div className="divide-y">
            {cats.map((c: any) => {
              const rate = Number(c.total) > 0 ? Math.round((Number(c.proper_checks) / Number(c.total)) * 100) : 100;
              return (
                <div key={c.alert_category} className="px-3 py-2 flex items-center gap-3">
                  <span className={`text-xs rounded px-2 py-0.5 border font-medium ${getCategoryStyle(c.alert_category)}`}>
                    {getCategoryLabel(c.alert_category)}
                  </span>
                  <div className="flex-1">
                    <div className="w-full bg-gray-100 rounded h-2">
                      <div className={`h-2 rounded ${rate >= 95 ? "bg-green-500" : rate >= 80 ? "bg-amber-500" : "bg-red-500"}`} style={{ width: `${rate}%` }} />
                    </div>
                  </div>
                  <span className="text-xs font-bold w-12 text-right">{rate}%</span>
                  <span className="text-xs text-muted-foreground w-20">{c.total} checks</span>
                  {Number(c.overrides) > 0 && <span className="text-[10px] text-amber-600">{c.overrides} overrides</span>}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export { HighAlertBadge };
