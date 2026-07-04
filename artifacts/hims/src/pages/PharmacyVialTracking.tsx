import { authFetch } from "@/lib/authFetch";
import { escapeHtml } from "@/lib/sanitizePrint";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  Plus, Search, Droplets, Package, AlertTriangle, Printer,
  Trash2, Clock, FileSpreadsheet, BarChart3, Eye
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });

async function apiFetch(url: string) {
  const res = await authFetch(`${API}${url}`, { headers: headers() });
  if (!res.ok) throw new Error("Failed to fetch");
  return res.json();
}
async function apiPost(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

type SubView = "registration" | "dashboard" | "usage-log" | "packages" | "reports";

const STORAGE_LOCATIONS = ["Ward Pharmacy", "ICU Fridge", "OT Trolley", "ER Station", "NICU Fridge", "General Store"];
const STORAGE_CONDITIONS = [
  { value: "room_temp", label: "Room Temperature" },
  { value: "refrigerated", label: "Refrigerated (2-8°C)" },
];
const PACKAGE_TYPES = [
  { value: "iv_tubing", label: "IV Tubing" },
  { value: "blood_set", label: "Blood Set" },
  { value: "saline_bag", label: "Saline Bag" },
  { value: "sterile_drape", label: "Sterile Drape" },
  { value: "catheter", label: "Catheter" },
  { value: "other", label: "Other" },
];
const DISCARD_REASONS = [
  { value: "beyond_use_reached", label: "Beyond-Use Date Reached" },
  { value: "contamination_suspected", label: "Contamination Suspected" },
  { value: "patient_discharged", label: "Patient Discharged" },
  { value: "vial_exhausted", label: "Vial Exhausted" },
  { value: "other", label: "Other" },
];

function budColor(daysUntilBud: number | null): string {
  if (daysUntilBud === null) return "bg-gray-100 text-gray-700";
  if (daysUntilBud <= 0) return "bg-red-200 text-red-900 animate-pulse";
  if (daysUntilBud < 1) return "bg-red-100 text-red-700";
  if (daysUntilBud <= 7) return "bg-yellow-100 text-yellow-700";
  return "bg-green-100 text-green-700";
}

function budBadge(daysUntilBud: number | null): string {
  if (daysUntilBud === null) return "Unknown";
  if (daysUntilBud <= 0) return "OVERDUE";
  if (daysUntilBud < 1) return `${Math.round(daysUntilBud * 24)}h left`;
  return `${Math.round(daysUntilBud)}d left`;
}

function trafficDot(daysUntilBud: number | null): string {
  if (daysUntilBud === null) return "bg-gray-400";
  if (daysUntilBud <= 0) return "bg-red-500 animate-pulse";
  if (daysUntilBud < 1) return "bg-red-500";
  if (daysUntilBud <= 7) return "bg-yellow-500";
  return "bg-green-500";
}

export default function PharmacyVialTracking() {
  const [subView, setSubView] = useState<SubView>("dashboard");

  const SUB_VIEWS: { id: SubView; label: string; icon: any }[] = [
    { id: "dashboard", label: "Active Vials", icon: Eye },
    { id: "registration", label: "Register Vial", icon: Plus },
    { id: "usage-log", label: "Usage Log", icon: Droplets },
    { id: "packages", label: "Opened Packages", icon: Package },
    { id: "reports", label: "Reports", icon: BarChart3 },
  ];

  return (
    <div className="space-y-4">
      <div className="flex gap-2 border-b pb-2">
        {SUB_VIEWS.map((sv) => (
          <button key={sv.id} onClick={() => setSubView(sv.id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-all ${
              subView === sv.id ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground hover:bg-muted"}`}>
            <sv.icon className="h-4 w-4" />{sv.label}
          </button>
        ))}
      </div>

      {subView === "dashboard" && <ActiveVialsDashboard />}
      {subView === "registration" && <VialRegistration onRegistered={() => setSubView("dashboard")} />}
      {subView === "usage-log" && <UsageLogView />}
      {subView === "packages" && <OpenedPackagesView />}
      {subView === "reports" && <ReportsView />}
    </div>
  );
}

function ActiveVialsDashboard() {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("active");
  const [selectedVial, setSelectedVial] = useState<any>(null);
  const [showWithdraw, setShowWithdraw] = useState<any>(null);
  const [showDiscard, setShowDiscard] = useState<any>(null);
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: stats } = useQuery({ queryKey: ["vial-dashboard"], queryFn: () => apiFetch("/pharmacy/vial-tracking/dashboard") });
  const { data: vials, isLoading } = useQuery({
    queryKey: ["vials", statusFilter, search],
    queryFn: () => apiFetch(`/pharmacy/vial-tracking/vials?status=${statusFilter}&search=${search}`),
  });

  return (
    <div className="space-y-4">
      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
          <StatBox label="Active Vials" value={stats.active_vials} />
          <StatBox label="Expiring <24h" value={stats.expiring_24h} accent={stats.expiring_24h > 0 ? "text-red-600" : ""} />
          <StatBox label="Overdue BUD" value={stats.overdue_bud} accent={stats.overdue_bud > 0 ? "text-red-600 animate-pulse" : ""} />
          <StatBox label="Total Discarded" value={stats.total_discarded} />
          <StatBox label="Active Packages" value={stats.active_packages} />
          <StatBox label="Pkg Expiring <24h" value={stats.packages_expiring_24h} accent={stats.packages_expiring_24h > 0 ? "text-amber-600" : ""} />
        </div>
      )}

      <div className="flex gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search vials..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="discarded">Discarded</SelectItem>
            <SelectItem value="all">All</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {isLoading ? <p className="text-muted-foreground">Loading...</p> : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {(vials || []).map((v: any) => {
            const dBud = parseFloat(v.days_until_bud);
            const volPct = v.vial_size_ml > 0 ? Math.round((parseFloat(v.remaining_volume_ml) / parseFloat(v.vial_size_ml)) * 100) : 0;
            return (
              <div key={v.id} className={`border rounded-lg p-3 space-y-2 ${dBud <= 0 ? 'border-red-400 bg-red-50' : dBud < 1 ? 'border-red-300' : dBud <= 7 ? 'border-yellow-300' : ''}`}>
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <div className={`w-2.5 h-2.5 rounded-full ${trafficDot(dBud)}`} />
                      <span className="font-semibold text-sm">{v.drug_name}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">{v.vial_number} {v.strength && `· ${v.strength}`}</p>
                  </div>
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${budColor(dBud)}`}>
                    {budBadge(dBud)}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                  <div><span className="text-muted-foreground">Location:</span> {v.storage_location || "—"}</div>
                  <div><span className="text-muted-foreground">Batch:</span> {v.batch_number || "—"}</div>
                  <div><span className="text-muted-foreground">Opened:</span> {new Date(v.opened_at).toLocaleDateString()}</div>
                  <div><span className="text-muted-foreground">BUD:</span> {new Date(v.beyond_use_date).toLocaleDateString()}</div>
                  <div><span className="text-muted-foreground">Withdrawals:</span> {v.withdrawal_count}</div>
                  <div><span className="text-muted-foreground">By:</span> {v.opened_by_name}</div>
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span>Remaining: {parseFloat(v.remaining_volume_ml).toFixed(1)} / {parseFloat(v.vial_size_ml).toFixed(1)} mL</span>
                    <span>{volPct}%</span>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-1.5">
                    <div className={`h-1.5 rounded-full ${volPct < 20 ? 'bg-red-500' : volPct < 50 ? 'bg-yellow-500' : 'bg-green-500'}`} style={{ width: `${volPct}%` }} />
                  </div>
                </div>
                {v.status === "active" && (
                  <div className="flex gap-1.5 pt-1">
                    {dBud > 0 ? (
                      <Button size="sm" variant="outline" className="flex-1 text-xs h-7" onClick={() => setShowWithdraw(v)}>
                        <Droplets className="h-3 w-3 mr-1" />Withdraw
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" className="flex-1 text-xs h-7 opacity-50 cursor-not-allowed" disabled title="Cannot withdraw - BUD expired">
                        <Droplets className="h-3 w-3 mr-1" />Expired
                      </Button>
                    )}
                    {dBud <= 0 ? (
                      <Button size="sm" variant="destructive" className="flex-1 text-xs h-7" onClick={() => setShowDiscard(v)}>
                        <AlertTriangle className="h-3 w-3 mr-1" />Discard Now
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" className="text-xs h-7" onClick={() => setShowDiscard(v)}>
                        <Trash2 className="h-3 w-3 mr-1" />Discard
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" className="text-xs h-7" onClick={() => setSelectedVial(v)}>
                      <Eye className="h-3 w-3" />
                    </Button>
                  </div>
                )}
                {v.status === "discarded" && (
                  <div className="text-xs text-muted-foreground bg-muted p-1.5 rounded">
                    Discarded: {v.discard_reason?.replace(/_/g, " ")} on {v.discarded_at ? new Date(v.discarded_at).toLocaleDateString() : "—"}
                  </div>
                )}
              </div>
            );
          })}
          {(!vials || vials.length === 0) && <p className="text-muted-foreground col-span-full text-center py-8">No vials found</p>}
        </div>
      )}

      {showWithdraw && <WithdrawDialog vial={showWithdraw} onClose={() => setShowWithdraw(null)} onDone={() => { setShowWithdraw(null); qc.invalidateQueries({ queryKey: ["vials"] }); qc.invalidateQueries({ queryKey: ["vial-dashboard"] }); toast({ title: "Withdrawal recorded" }); }} />}
      {showDiscard && <DiscardDialog vial={showDiscard} onClose={() => setShowDiscard(null)} onDone={() => { setShowDiscard(null); qc.invalidateQueries({ queryKey: ["vials"] }); qc.invalidateQueries({ queryKey: ["vial-dashboard"] }); toast({ title: "Vial discarded" }); }} />}
      {selectedVial && <VialDetailDialog vialId={selectedVial.id} onClose={() => setSelectedVial(null)} />}
    </div>
  );
}

function VialRegistration({ onRegistered }: { onRegistered: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [form, setForm] = useState({
    drugId: 0, drugName: "", genericName: "", strength: "", dosageForm: "",
    batchNumber: "", manufacturerExpiry: "", vialSizeMl: "",
    openedByName: "", storageLocation: "", storageCondition: "room_temp",
    linkedPatientName: "",
  });
  const [drugSearch, setDrugSearch] = useState("");
  const [showLabel, setShowLabel] = useState<any>(null);

  const { data: drugs } = useQuery({
    queryKey: ["pharm-drugs-search", drugSearch],
    queryFn: () => apiFetch(`/pharmacy/drugs?search=${drugSearch}`),
    enabled: drugSearch.length > 1,
  });

  const createMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/vial-tracking/vials", data),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["vials"] });
      qc.invalidateQueries({ queryKey: ["vial-dashboard"] });
      toast({ title: "Vial registered successfully" });
      setShowLabel(data);
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const handleSubmit = () => {
    if (!form.drugId || !form.drugName || !form.vialSizeMl || !form.openedByName) {
      toast({ title: "Please fill required fields", variant: "destructive" });
      return;
    }
    createMut.mutate({
      ...form,
      vialSizeMl: parseFloat(form.vialSizeMl),
      manufacturerExpiry: form.manufacturerExpiry || null,
    });
  };

  return (
    <div className="max-w-2xl space-y-4">
      <h3 className="text-lg font-semibold">Register Opened Multidose Vial</h3>

      <div className="space-y-3">
        <div>
          <Label>Drug Search *</Label>
          <Input placeholder="Search drug..." value={drugSearch} onChange={(e) => setDrugSearch(e.target.value)} />
          {drugs && drugs.length > 0 && drugSearch.length > 1 && !form.drugId && (
            <div className="border rounded mt-1 max-h-40 overflow-y-auto">
              {drugs.slice(0, 10).map((d: any) => (
                <button key={d.id} className="w-full text-left px-3 py-1.5 hover:bg-muted text-sm"
                  onClick={() => {
                    setForm({ ...form, drugId: d.id, drugName: d.brand_name, genericName: d.generic_name || "", strength: d.strength || "", dosageForm: d.dosage_form || "" });
                    setDrugSearch(d.brand_name);
                  }}>
                  <span className="font-medium">{d.brand_name}</span>
                  <span className="text-muted-foreground ml-2">{d.generic_name} {d.strength}</span>
                </button>
              ))}
            </div>
          )}
          {form.drugId > 0 && <p className="text-xs text-green-600 mt-1">Selected: {form.drugName} ({form.genericName} {form.strength})</p>}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Batch Number</Label>
            <Input value={form.batchNumber} onChange={(e) => setForm({ ...form, batchNumber: e.target.value })} />
          </div>
          <div>
            <Label>Manufacturer Expiry</Label>
            <Input type="date" value={form.manufacturerExpiry} onChange={(e) => setForm({ ...form, manufacturerExpiry: e.target.value })} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Vial Size (mL) *</Label>
            <Input type="number" step="0.1" value={form.vialSizeMl} onChange={(e) => setForm({ ...form, vialSizeMl: e.target.value })} />
          </div>
          <div>
            <Label>Opened By *</Label>
            <Input value={form.openedByName} onChange={(e) => setForm({ ...form, openedByName: e.target.value })} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Storage Location</Label>
            <Select value={form.storageLocation} onValueChange={(v) => setForm({ ...form, storageLocation: v })}>
              <SelectTrigger><SelectValue placeholder="Select location" /></SelectTrigger>
              <SelectContent>
                {STORAGE_LOCATIONS.map(loc => <SelectItem key={loc} value={loc}>{loc}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Storage Condition</Label>
            <Select value={form.storageCondition} onValueChange={(v) => setForm({ ...form, storageCondition: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {STORAGE_CONDITIONS.map(c => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div>
          <Label>Linked Patient (optional)</Label>
          <Input value={form.linkedPatientName} onChange={(e) => setForm({ ...form, linkedPatientName: e.target.value })} placeholder="Patient name if vial is patient-specific" />
        </div>

        <Button onClick={handleSubmit} disabled={createMut.isPending} className="w-full">
          <Plus className="h-4 w-4 mr-2" />{createMut.isPending ? "Registering..." : "Register Vial & Generate Label"}
        </Button>
      </div>

      {showLabel && (
        <Dialog open={!!showLabel} onOpenChange={() => { setShowLabel(null); onRegistered(); }}>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>BUD Label</DialogTitle></DialogHeader>
            <BudLabel vial={showLabel} />
            <DialogFooter>
              <Button variant="outline" onClick={() => { setShowLabel(null); onRegistered(); }}>Close</Button>
              <Button onClick={() => printLabel(showLabel)}>
                <Printer className="h-4 w-4 mr-2" />Print Label
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function BudLabel({ vial }: { vial: any }) {
  return (
    <div id="bud-label" className="border-2 border-dashed border-black p-4 rounded-lg space-y-2 bg-white text-black font-mono text-sm">
      <div className="text-center font-bold text-base border-b pb-1">MULTIDOSE VIAL — DO NOT USE AFTER BUD</div>
      <div className="grid grid-cols-2 gap-1">
        <div><span className="font-bold">Drug:</span> {vial.drug_name}</div>
        <div><span className="font-bold">Strength:</span> {vial.strength || "—"}</div>
        <div><span className="font-bold">Vial #:</span> {vial.vial_number}</div>
        <div><span className="font-bold">Batch:</span> {vial.batch_number || "—"}</div>
      </div>
      <div className="border-t pt-1 grid grid-cols-1 gap-1">
        <div className="text-center">
          <span className="font-bold">Opened:</span> {new Date(vial.opened_at).toLocaleString()}
        </div>
        <div className="text-center text-lg font-bold bg-yellow-100 p-1 rounded">
          DISCARD BY: {new Date(vial.beyond_use_date).toLocaleString()}
        </div>
        <div className="text-center">
          <span className="font-bold">Opened by:</span> {vial.opened_by_name}
        </div>
      </div>
      <div className="text-center text-xs text-gray-600 border-t pt-1">
        BUD Rule: {vial.bud_rule_days} days ({vial.bud_rule_source}) | Size: {parseFloat(vial.vial_size_ml).toFixed(1)} mL
        {vial.storage_location && ` | Location: ${vial.storage_location}`}
      </div>
    </div>
  );
}

function printLabel(vial: any) {
  const printWin = window.open("", "_blank", "width=400,height=300");
  if (!printWin) return;
  printWin.document.write(`
    <html><head><title>BUD Label - ${escapeHtml(vial.vial_number)}</title>
    <style>
      body { font-family: monospace; font-size: 12px; margin: 10px; }
      .label { border: 2px dashed #000; padding: 10px; }
      .title { text-align: center; font-weight: bold; font-size: 14px; border-bottom: 1px solid #000; padding-bottom: 4px; margin-bottom: 6px; }
      .row { display: flex; justify-content: space-between; margin: 2px 0; }
      .bud { text-align: center; font-size: 16px; font-weight: bold; background: #fef3c7; padding: 6px; border-radius: 4px; margin: 6px 0; }
      .center { text-align: center; }
      .small { font-size: 10px; color: #666; border-top: 1px solid #ccc; padding-top: 4px; margin-top: 6px; text-align: center; }
    </style></head><body>
    <div class="label">
      <div class="title">MULTIDOSE VIAL — DO NOT USE AFTER BUD</div>
      <div class="row"><span><b>Drug:</b> ${escapeHtml(vial.drug_name)}</span><span><b>Strength:</b> ${escapeHtml(vial.strength || "—")}</span></div>
      <div class="row"><span><b>Vial #:</b> ${escapeHtml(vial.vial_number)}</span><span><b>Batch:</b> ${escapeHtml(vial.batch_number || "—")}</span></div>
      <div class="center"><b>Opened:</b> ${escapeHtml(new Date(vial.opened_at).toLocaleString())}</div>
      <div class="bud">DISCARD BY: ${escapeHtml(new Date(vial.beyond_use_date).toLocaleString())}</div>
      <div class="center"><b>Opened by:</b> ${escapeHtml(vial.opened_by_name)}</div>
      <div class="small">BUD Rule: ${escapeHtml(vial.bud_rule_days)} days (${escapeHtml(vial.bud_rule_source)}) | Size: ${parseFloat(vial.vial_size_ml).toFixed(1)} mL${vial.storage_location ? ` | Location: ${escapeHtml(vial.storage_location)}` : ""}</div>
    </div>
    <script>window.onload = function() { window.print(); }</script>
    </body></html>
  `);
  printWin.document.close();
}

function WithdrawDialog({ vial, onClose, onDone }: { vial: any; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ withdrawnQtyMl: "", purpose: "", patientName: "", withdrawnByName: "", notes: "" });
  const mut = useMutation({
    mutationFn: (data: any) => apiPost(`/pharmacy/vial-tracking/vials/${vial.id}/withdraw`, data),
    onSuccess: onDone,
    onError: (e: any) => alert(e.message),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Record Withdrawal — {vial.drug_name} ({vial.vial_number})</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">Remaining: {parseFloat(vial.remaining_volume_ml).toFixed(1)} mL</p>
        <div className="space-y-3">
          <div>
            <Label>Quantity (mL) *</Label>
            <Input type="number" step="0.1" value={form.withdrawnQtyMl} onChange={(e) => setForm({ ...form, withdrawnQtyMl: e.target.value })} />
          </div>
          <div>
            <Label>Purpose</Label>
            <Input value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} placeholder="e.g. Administration, Dose preparation" />
          </div>
          <div>
            <Label>Patient Name</Label>
            <Input value={form.patientName} onChange={(e) => setForm({ ...form, patientName: e.target.value })} />
          </div>
          <div>
            <Label>Withdrawn By *</Label>
            <Input value={form.withdrawnByName} onChange={(e) => setForm({ ...form, withdrawnByName: e.target.value })} />
          </div>
          <div>
            <Label>Notes</Label>
            <Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={mut.isPending || !form.withdrawnQtyMl || !form.withdrawnByName}
            onClick={() => mut.mutate({ ...form, withdrawnQtyMl: parseFloat(form.withdrawnQtyMl) })}>
            {mut.isPending ? "Recording..." : "Record Withdrawal"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DiscardDialog({ vial, onClose, onDone }: { vial: any; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ discardedByName: "", discardReason: "beyond_use_reached" as string, discardNotes: "" });
  const mut = useMutation({
    mutationFn: (data: any) => apiPost(`/pharmacy/vial-tracking/vials/${vial.id}/discard`, data),
    onSuccess: onDone,
    onError: (e: any) => alert(e.message),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Discard Vial — {vial.drug_name} ({vial.vial_number})</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">
          Remaining: {parseFloat(vial.remaining_volume_ml).toFixed(1)} / {parseFloat(vial.vial_size_ml).toFixed(1)} mL
        </p>
        <div className="space-y-3">
          <div>
            <Label>Discarded By *</Label>
            <Input value={form.discardedByName} onChange={(e) => setForm({ ...form, discardedByName: e.target.value })} />
          </div>
          <div>
            <Label>Reason *</Label>
            <Select value={form.discardReason} onValueChange={(v) => setForm({ ...form, discardReason: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {DISCARD_REASONS.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Notes</Label>
            <Input value={form.discardNotes} onChange={(e) => setForm({ ...form, discardNotes: e.target.value })} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={mut.isPending || !form.discardedByName}
            onClick={() => mut.mutate(form)}>
            {mut.isPending ? "Discarding..." : "Confirm Discard"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VialDetailDialog({ vialId, onClose }: { vialId: number; onClose: () => void }) {
  const { data } = useQuery({
    queryKey: ["vial-detail", vialId],
    queryFn: () => apiFetch(`/pharmacy/vial-tracking/vials/${vialId}`),
  });

  if (!data) return null;
  const v = data.vial;

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{v.drug_name} — {v.vial_number}</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2">
            <div><span className="text-muted-foreground">Generic:</span> {v.generic_name || "—"}</div>
            <div><span className="text-muted-foreground">Strength:</span> {v.strength || "—"}</div>
            <div><span className="text-muted-foreground">Batch:</span> {v.batch_number || "—"}</div>
            <div><span className="text-muted-foreground">Form:</span> {v.dosage_form || "—"}</div>
            <div><span className="text-muted-foreground">Size:</span> {parseFloat(v.vial_size_ml).toFixed(1)} mL</div>
            <div><span className="text-muted-foreground">Remaining:</span> {parseFloat(v.remaining_volume_ml).toFixed(1)} mL</div>
            <div><span className="text-muted-foreground">Opened:</span> {new Date(v.opened_at).toLocaleString()}</div>
            <div><span className="text-muted-foreground">BUD:</span> {new Date(v.beyond_use_date).toLocaleString()}</div>
            <div><span className="text-muted-foreground">Location:</span> {v.storage_location || "—"}</div>
            <div><span className="text-muted-foreground">Condition:</span> {v.storage_condition || "—"}</div>
            <div><span className="text-muted-foreground">Opened By:</span> {v.opened_by_name}</div>
            <div><span className="text-muted-foreground">Status:</span> {v.status}</div>
          </div>

          {data.usageLog && data.usageLog.length > 0 && (
            <div>
              <h4 className="font-semibold mb-1">Usage Log ({data.usageLog.length} withdrawals)</h4>
              <div className="max-h-40 overflow-y-auto border rounded">
                <table className="w-full text-xs">
                  <thead className="bg-muted sticky top-0">
                    <tr><th className="p-1 text-left">Date</th><th className="p-1 text-left">Qty</th><th className="p-1 text-left">Patient</th><th className="p-1 text-left">By</th></tr>
                  </thead>
                  <tbody>
                    {data.usageLog.map((u: any) => (
                      <tr key={u.id} className="border-t">
                        <td className="p-1">{new Date(u.withdrawn_at).toLocaleString()}</td>
                        <td className="p-1">{parseFloat(u.withdrawn_qty_ml).toFixed(1)} mL</td>
                        <td className="p-1">{u.patient_name || "—"}</td>
                        <td className="p-1">{u.withdrawn_by_name}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <Button variant="outline" className="w-full" onClick={() => printLabel(v)}>
            <Printer className="h-4 w-4 mr-2" />Re-Print Label
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function UsageLogView() {
  const { data: logs, isLoading } = useQuery({
    queryKey: ["usage-log"],
    queryFn: () => apiFetch("/pharmacy/vial-tracking/usage-log"),
  });

  return (
    <div className="space-y-3">
      <h3 className="text-lg font-semibold flex items-center gap-2"><Clock className="h-5 w-5" />Usage Log</h3>
      {isLoading ? <p>Loading...</p> : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted">
              <tr>
                <th className="p-2 text-left">Date/Time</th>
                <th className="p-2 text-left">Vial</th>
                <th className="p-2 text-left">Drug</th>
                <th className="p-2 text-left">Qty (mL)</th>
                <th className="p-2 text-left">Patient</th>
                <th className="p-2 text-left">Purpose</th>
                <th className="p-2 text-left">By</th>
                <th className="p-2 text-left">Remaining</th>
              </tr>
            </thead>
            <tbody>
              {(logs || []).map((l: any) => (
                <tr key={l.id} className="border-t">
                  <td className="p-2 text-xs">{new Date(l.withdrawn_at).toLocaleString()}</td>
                  <td className="p-2">{l.vial_number}</td>
                  <td className="p-2">{l.drug_name}</td>
                  <td className="p-2">{parseFloat(l.withdrawn_qty_ml).toFixed(1)}</td>
                  <td className="p-2">{l.patient_name || "—"}</td>
                  <td className="p-2">{l.purpose || "—"}</td>
                  <td className="p-2">{l.withdrawn_by_name}</td>
                  <td className="p-2">{l.remaining_after_ml ? parseFloat(l.remaining_after_ml).toFixed(1) : "—"} mL</td>
                </tr>
              ))}
              {(!logs || logs.length === 0) && <tr><td colSpan={8} className="p-4 text-center text-muted-foreground">No usage records</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function OpenedPackagesView() {
  const [showAdd, setShowAdd] = useState(false);
  const [showDiscard, setShowDiscard] = useState<any>(null);
  const [statusFilter, setStatusFilter] = useState("active");
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: packages, isLoading } = useQuery({
    queryKey: ["opened-packages", statusFilter],
    queryFn: () => apiFetch(`/pharmacy/vial-tracking/packages?status=${statusFilter}`),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold flex items-center gap-2"><Package className="h-5 w-5" />Opened Packages</h3>
        <div className="flex gap-2">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="discarded">Discarded</SelectItem>
              <SelectItem value="all">All</SelectItem>
            </SelectContent>
          </Select>
          <Button size="sm" onClick={() => setShowAdd(true)}>
            <Plus className="h-4 w-4 mr-1" />Register Package
          </Button>
        </div>
      </div>

      {isLoading ? <p>Loading...</p> : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted">
              <tr>
                <th className="p-2 text-left">Package #</th>
                <th className="p-2 text-left">Item</th>
                <th className="p-2 text-left">Type</th>
                <th className="p-2 text-left">Opened</th>
                <th className="p-2 text-left">BUD</th>
                <th className="p-2 text-left">Status</th>
                <th className="p-2 text-left">Location</th>
                <th className="p-2 text-left">Patient</th>
                <th className="p-2 text-left">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(packages || []).map((p: any) => {
                const dBud = p.days_until_bud ? parseFloat(p.days_until_bud) : null;
                return (
                  <tr key={p.id} className="border-t">
                    <td className="p-2 font-mono text-xs">{p.package_number}</td>
                    <td className="p-2">{p.item_name}</td>
                    <td className="p-2">{PACKAGE_TYPES.find(t => t.value === p.item_type)?.label || p.item_type}</td>
                    <td className="p-2 text-xs">{new Date(p.opened_at).toLocaleString()}</td>
                    <td className="p-2">
                      {p.beyond_use_date ? (
                        <span className={`text-xs px-1.5 py-0.5 rounded ${budColor(dBud)}`}>
                          {new Date(p.beyond_use_date).toLocaleString()} ({budBadge(dBud)})
                        </span>
                      ) : "—"}
                    </td>
                    <td className="p-2">
                      <span className={`text-xs px-1.5 py-0.5 rounded ${p.status === 'active' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                        {p.status}
                      </span>
                    </td>
                    <td className="p-2 text-xs">{p.storage_location || "—"}</td>
                    <td className="p-2 text-xs">{p.linked_patient_name || "—"}</td>
                    <td className="p-2">
                      {p.status === "active" && (
                        <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setShowDiscard(p)}>
                          <Trash2 className="h-3 w-3 mr-1" />Discard
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {(!packages || packages.length === 0) && <tr><td colSpan={9} className="p-4 text-center text-muted-foreground">No packages found</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {showAdd && <AddPackageDialog onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["opened-packages"] }); qc.invalidateQueries({ queryKey: ["vial-dashboard"] }); toast({ title: "Package registered" }); }} />}
      {showDiscard && <DiscardPackageDialog pkg={showDiscard} onClose={() => setShowDiscard(null)} onDone={() => { setShowDiscard(null); qc.invalidateQueries({ queryKey: ["opened-packages"] }); qc.invalidateQueries({ queryKey: ["vial-dashboard"] }); toast({ title: "Package discarded" }); }} />}
    </div>
  );
}

function AddPackageDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({
    itemName: "", itemType: "iv_tubing", batchNumber: "", manufacturerExpiry: "",
    openedByName: "", budHours: "24", storageLocation: "", linkedPatientName: "", notes: "",
  });
  const mut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/vial-tracking/packages", data),
    onSuccess: onDone,
    onError: (e: any) => alert(e.message),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Register Opened Package</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Item Name *</Label>
            <Input value={form.itemName} onChange={(e) => setForm({ ...form, itemName: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Item Type *</Label>
              <Select value={form.itemType} onValueChange={(v) => setForm({ ...form, itemType: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PACKAGE_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>BUD (hours)</Label>
              <Input type="number" value={form.budHours} onChange={(e) => setForm({ ...form, budHours: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Batch Number</Label>
              <Input value={form.batchNumber} onChange={(e) => setForm({ ...form, batchNumber: e.target.value })} />
            </div>
            <div>
              <Label>Manufacturer Expiry</Label>
              <Input type="date" value={form.manufacturerExpiry} onChange={(e) => setForm({ ...form, manufacturerExpiry: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Opened By *</Label>
              <Input value={form.openedByName} onChange={(e) => setForm({ ...form, openedByName: e.target.value })} />
            </div>
            <div>
              <Label>Storage Location</Label>
              <Select value={form.storageLocation} onValueChange={(v) => setForm({ ...form, storageLocation: v })}>
                <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>
                  {STORAGE_LOCATIONS.map(loc => <SelectItem key={loc} value={loc}>{loc}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label>Linked Patient</Label>
            <Input value={form.linkedPatientName} onChange={(e) => setForm({ ...form, linkedPatientName: e.target.value })} />
          </div>
          <div>
            <Label>Notes</Label>
            <Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={mut.isPending || !form.itemName || !form.openedByName}
            onClick={() => mut.mutate({ ...form, budHours: parseInt(form.budHours), manufacturerExpiry: form.manufacturerExpiry || null })}>
            {mut.isPending ? "Registering..." : "Register Package"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DiscardPackageDialog({ pkg, onClose, onDone }: { pkg: any; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ discardedByName: "", discardReason: "beyond_use_reached" as string });
  const mut = useMutation({
    mutationFn: (data: any) => apiPost(`/pharmacy/vial-tracking/packages/${pkg.id}/discard`, data),
    onSuccess: onDone,
    onError: (e: any) => alert(e.message),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Discard Package — {pkg.item_name} ({pkg.package_number})</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Discarded By *</Label>
            <Input value={form.discardedByName} onChange={(e) => setForm({ ...form, discardedByName: e.target.value })} />
          </div>
          <div>
            <Label>Reason *</Label>
            <Select value={form.discardReason} onValueChange={(v) => setForm({ ...form, discardReason: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="beyond_use_reached">Beyond-Use Date Reached</SelectItem>
                <SelectItem value="contamination_suspected">Contamination Suspected</SelectItem>
                <SelectItem value="patient_discharged">Patient Discharged</SelectItem>
                <SelectItem value="used_up">Used Up</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={mut.isPending || !form.discardedByName}
            onClick={() => mut.mutate(form)}>
            {mut.isPending ? "Discarding..." : "Confirm Discard"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReportsView() {
  const [reportTab, setReportTab] = useState<"wastage" | "compliance" | "utilization">("wastage");

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold flex items-center gap-2"><FileSpreadsheet className="h-5 w-5" />Vial Tracking Reports</h3>
      <div className="flex gap-2">
        {(["wastage", "compliance", "utilization"] as const).map(t => (
          <Button key={t} size="sm" variant={reportTab === t ? "default" : "outline"} onClick={() => setReportTab(t)} className="capitalize">
            {t}
          </Button>
        ))}
      </div>
      {reportTab === "wastage" && <WastageReport />}
      {reportTab === "compliance" && <ComplianceReport />}
      {reportTab === "utilization" && <UtilizationReport />}
    </div>
  );
}

function WastageReport() {
  const { data } = useQuery({ queryKey: ["vial-wastage-report"], queryFn: () => apiFetch("/pharmacy/vial-tracking/reports/wastage") });
  if (!data) return <p>Loading...</p>;
  return (
    <div className="space-y-3">
      <div className="flex gap-4">
        <StatBox label="Vials with Waste" value={data.summary.totalWasted} />
        <StatBox label="Avg Waste %" value={`${data.summary.avgWastePct}%`} accent={data.summary.avgWastePct > 30 ? "text-red-600" : ""} />
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted">
            <tr>
              <th className="p-2 text-left">Vial #</th>
              <th className="p-2 text-left">Drug</th>
              <th className="p-2 text-left">Size</th>
              <th className="p-2 text-left">Remaining</th>
              <th className="p-2 text-left">Waste %</th>
              <th className="p-2 text-left">Withdrawals</th>
              <th className="p-2 text-left">Reason</th>
              <th className="p-2 text-left">Discarded</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((r: any) => (
              <tr key={r.id} className="border-t">
                <td className="p-2 font-mono text-xs">{r.vial_number}</td>
                <td className="p-2">{r.drug_name}</td>
                <td className="p-2">{parseFloat(r.vial_size_ml).toFixed(1)} mL</td>
                <td className="p-2">{parseFloat(r.remaining_volume_ml).toFixed(1)} mL</td>
                <td className="p-2">
                  <span className={`px-1.5 py-0.5 rounded text-xs ${parseFloat(r.waste_pct) > 50 ? 'bg-red-100 text-red-700' : 'bg-yellow-100 text-yellow-700'}`}>
                    {r.waste_pct}%
                  </span>
                </td>
                <td className="p-2">{r.withdrawal_count}</td>
                <td className="p-2 text-xs">{r.discard_reason?.replace(/_/g, " ")}</td>
                <td className="p-2 text-xs">{r.discarded_at ? new Date(r.discarded_at).toLocaleDateString() : "—"}</td>
              </tr>
            ))}
            {data.items.length === 0 && <tr><td colSpan={8} className="p-4 text-center text-muted-foreground">No wastage data</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ComplianceReport() {
  const { data } = useQuery({ queryKey: ["vial-compliance-report"], queryFn: () => apiFetch("/pharmacy/vial-tracking/reports/compliance") });
  if (!data) return <p>Loading...</p>;
  return (
    <div className="space-y-3">
      <div className="flex gap-4">
        <StatBox label="Total Discarded" value={data.total_discarded} />
        <StatBox label="Before BUD" value={data.discarded_before_bud} accent="text-green-600" />
        <StatBox label="After BUD" value={data.discarded_after_bud} accent={data.discarded_after_bud > 0 ? "text-red-600" : ""} />
        <StatBox label="Compliance" value={`${data.compliance_pct || 0}%`} accent={parseFloat(data.compliance_pct || 0) >= 90 ? "text-green-600" : "text-amber-600"} />
      </div>
      <p className="text-sm text-muted-foreground">
        BUD compliance measures the percentage of vials discarded at or before their beyond-use date.
        Target: &ge;95%.
      </p>
    </div>
  );
}

function UtilizationReport() {
  const { data } = useQuery({ queryKey: ["vial-utilization-report"], queryFn: () => apiFetch("/pharmacy/vial-tracking/reports/utilization") });
  if (!data) return <p>Loading...</p>;
  return (
    <div className="space-y-3">
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted">
            <tr>
              <th className="p-2 text-left">Drug</th>
              <th className="p-2 text-left">Strength</th>
              <th className="p-2 text-left">Total Vials</th>
              <th className="p-2 text-left">Avg Withdrawals</th>
              <th className="p-2 text-left">Avg Utilization</th>
            </tr>
          </thead>
          <tbody>
            {data.map((r: any) => (
              <tr key={`${r.drug_name}-${r.strength}`} className="border-t">
                <td className="p-2">{r.drug_name}</td>
                <td className="p-2">{r.strength || "—"}</td>
                <td className="p-2">{r.total_vials}</td>
                <td className="p-2">{r.avg_withdrawals}</td>
                <td className="p-2">
                  <span className={`px-1.5 py-0.5 rounded text-xs ${parseFloat(r.avg_utilization_pct) >= 80 ? 'bg-green-100 text-green-700' : parseFloat(r.avg_utilization_pct) >= 50 ? 'bg-yellow-100 text-yellow-700' : 'bg-red-100 text-red-700'}`}>
                    {r.avg_utilization_pct}%
                  </span>
                </td>
              </tr>
            ))}
            {data.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-muted-foreground">No utilization data yet</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StatBox({ label, value, accent }: { label: string; value: number | string; accent?: string }) {
  return (
    <div className="bg-background border rounded-lg px-4 py-2 text-center min-w-[90px]">
      <div className={`text-lg font-bold ${accent || ""}`}>{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </div>
  );
}
