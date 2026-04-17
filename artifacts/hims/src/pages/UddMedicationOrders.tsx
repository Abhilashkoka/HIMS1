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
  Plus, Pill, Pause, Ban, Play, Clock, AlertTriangle, Search, Pencil
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); };

const ORDER_TYPES = ["regular", "PRN", "STAT", "one-time"];
const ROUTES = ["oral", "IV", "IM", "SC", "topical", "inhalation", "sublingual", "rectal", "other"];
const FREQUENCIES = ["OD", "BD", "TDS", "QDS", "QID", "Q4H", "Q6H", "Q8H", "Q12H", "HS", "STAT", "SOS", "PRN", "weekly"];

const STATUS_COLORS: Record<string, string> = {
  active: "bg-green-100 text-green-700",
  on_hold: "bg-yellow-100 text-yellow-700",
  discontinued: "bg-red-100 text-red-700",
  completed: "bg-gray-100 text-gray-600",
};

const FREQUENCY_DESC: Record<string, string> = {
  OD: "Once daily (8 AM)",
  BD: "Twice daily (8 AM, 8 PM)",
  TDS: "Three times daily (8 AM, 2 PM, 8 PM)",
  QDS: "Four times daily (6 AM, 12 PM, 6 PM, 10 PM)",
  QID: "Four times daily (6 AM, 12 PM, 6 PM, 10 PM)",
  Q4H: "Every 4 hours",
  Q6H: "Every 6 hours",
  Q8H: "Every 8 hours",
  Q12H: "Every 12 hours",
  HS: "At bedtime (10 PM)",
  STAT: "Immediately (one-time)",
  PRN: "As needed",
  SOS: "As needed",
  weekly: "Once weekly",
};

interface Props {
  admissionId?: number;
  patientId?: number;
  wardId?: number;
}

export default function UddMedicationOrders({ admissionId, patientId, wardId }: Props) {
  const [showNew, setShowNew] = useState(false);
  const [statusFilter, setStatusFilter] = useState("active");
  const [showAction, setShowAction] = useState<{ order: any; action: string } | null>(null);
  const [actionReason, setActionReason] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedWard, setSelectedWard] = useState(wardId?.toString() || "");
  const [selectedPatient, setSelectedPatient] = useState(admissionId?.toString() || "");
  const [showModify, setShowModify] = useState<any>(null);
  const [modifyForm, setModifyForm] = useState({ dose: "", route: "", frequency: "", instructions: "" });
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: wards } = useQuery({ queryKey: ["udd-wards"], queryFn: () => apiFetch("/pharmacy/udd/wards") });
  const { data: wardPatients } = useQuery({
    queryKey: ["udd-ward-patients", selectedWard],
    queryFn: () => apiFetch(`/pharmacy/udd/ward-patients?wardId=${selectedWard}`),
    enabled: !!selectedWard && !admissionId,
  });

  const queryAdmission = admissionId || (selectedPatient ? parseInt(selectedPatient) : undefined);
  const today = new Date().toISOString().split("T")[0];
  const { data: orders } = useQuery({
    queryKey: ["udd-orders", queryAdmission, statusFilter],
    queryFn: () => apiFetch(`/pharmacy/udd/orders?${queryAdmission ? `admissionId=${queryAdmission}&` : ''}status=${statusFilter}`),
    enabled: !!queryAdmission || !admissionId,
  });
  const { data: schedules } = useQuery({
    queryKey: ["udd-schedules-today", queryAdmission, today],
    queryFn: () => apiFetch(`/pharmacy/udd/schedules?${queryAdmission ? `admissionId=${queryAdmission}&` : ''}date=${today}`),
    enabled: !!queryAdmission || !admissionId,
  });

  const statusMut = useMutation({
    mutationFn: (data: { id: number; status: string; holdReason?: string; discontinueReason?: string }) =>
      apiPatch(`/pharmacy/udd/orders/${data.id}/status`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["udd-orders"] }); toast({ title: "Order updated" }); setShowAction(null); setActionReason(""); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const modifyMut = useMutation({
    mutationFn: (data: { id: number; dose?: string; route?: string; frequency?: string; instructions?: string }) =>
      apiPatch(`/pharmacy/udd/orders/${data.id}`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["udd-orders"] }); toast({ title: "Order modified" }); setShowModify(null); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const schedulesByOrder: Record<number, any[]> = {};
  for (const s of (schedules || []) as any[]) {
    if (!schedulesByOrder[s.order_id]) schedulesByOrder[s.order_id] = [];
    schedulesByOrder[s.order_id].push(s);
  }

  const filteredOrders = (orders || []).filter((o: any) =>
    !searchTerm || o.drug_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    o.patient_name?.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold flex items-center gap-2"><Pill className="h-5 w-5" /> Medication Orders</h3>
        <div className="flex gap-2">
          {!admissionId && (
            <>
              <Select value={selectedWard} onValueChange={v => { setSelectedWard(v); setSelectedPatient(""); }}>
                <SelectTrigger className="w-[180px] h-8 text-sm"><SelectValue placeholder="Select ward" /></SelectTrigger>
                <SelectContent>{(wards || []).map((w: any) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}</SelectContent>
              </Select>
              {wardPatients && (
                <Select value={selectedPatient} onValueChange={setSelectedPatient}>
                  <SelectTrigger className="w-[220px] h-8 text-sm"><SelectValue placeholder="Select patient" /></SelectTrigger>
                  <SelectContent>{wardPatients.map((p: any) => <SelectItem key={p.admission_id} value={String(p.admission_id)}>Bed {p.bed_number} - {p.patient_name}</SelectItem>)}</SelectContent>
                </Select>
              )}
            </>
          )}
          <Button size="sm" onClick={() => setShowNew(true)}><Plus className="h-4 w-4 mr-1" />New Order</Button>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <div className="flex gap-1 bg-muted/50 rounded-lg p-1">
          {["active", "on_hold", "discontinued", "completed"].map(s => (
            <button key={s} onClick={() => setStatusFilter(s)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${statusFilter === s ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
              {s.replace(/_/g, " ").replace(/\b\w/g, l => l.toUpperCase())}
            </button>
          ))}
        </div>
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search orders..." className="pl-9 h-8 text-sm" value={searchTerm} onChange={e => setSearchTerm(e.target.value)} />
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              {!admissionId && <th className="text-left px-3 py-2 font-medium">Patient / Bed</th>}
              <th className="text-left px-3 py-2 font-medium">Drug</th>
              <th className="text-left px-3 py-2 font-medium">Dose</th>
              <th className="text-left px-3 py-2 font-medium">Route</th>
              <th className="text-left px-3 py-2 font-medium">Frequency</th>
              <th className="text-left px-3 py-2 font-medium">Type</th>
              <th className="text-left px-3 py-2 font-medium">Status</th>
              <th className="text-left px-3 py-2 font-medium">Schedule</th>
              <th className="text-left px-3 py-2 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filteredOrders.map((o: any) => (
              <tr key={o.id} className="border-t hover:bg-muted/20">
                {!admissionId && (
                  <td className="px-3 py-2">
                    <div className="font-medium text-xs">{o.patient_name}</div>
                    <div className="text-[11px] text-muted-foreground">Bed {o.bed_number} | {o.ward_name}</div>
                  </td>
                )}
                <td className="px-3 py-2">
                  <div className="font-medium">{o.drug_name}</div>
                  {o.generic_name && <div className="text-[11px] text-muted-foreground">{o.generic_name} {o.strength || ''}</div>}
                </td>
                <td className="px-3 py-2 text-xs">{o.dose}</td>
                <td className="px-3 py-2 text-xs">{o.route}</td>
                <td className="px-3 py-2">
                  <span className="text-xs font-medium">{o.frequency}</span>
                  <div className="text-[10px] text-muted-foreground">{FREQUENCY_DESC[o.frequency] || ''}</div>
                </td>
                <td className="px-3 py-2">
                  <span className={`text-xs px-2 py-0.5 rounded ${o.order_type === 'STAT' ? 'bg-red-100 text-red-700' : o.order_type === 'PRN' ? 'bg-purple-100 text-purple-700' : 'bg-blue-100 text-blue-700'}`}>
                    {o.order_type}
                  </span>
                </td>
                <td className="px-3 py-2">
                  <span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[o.status] || 'bg-muted'}`}>
                    {o.status.replace(/_/g, " ")}
                  </span>
                  {o.hold_reason && <div className="text-[10px] text-yellow-600 mt-0.5">{o.hold_reason}</div>}
                  {o.discontinue_reason && <div className="text-[10px] text-red-600 mt-0.5">{o.discontinue_reason}</div>}
                </td>
                <td className="px-3 py-2">
                  {schedulesByOrder[o.id] ? (
                    <div className="flex flex-wrap gap-0.5">
                      {schedulesByOrder[o.id].map((s: any) => (
                        <span key={s.id} className={`text-[10px] px-1 py-0.5 rounded ${s.status === 'administered' ? 'bg-green-100 text-green-700' : s.status === 'cancelled' ? 'bg-red-100 text-red-500 line-through' : 'bg-gray-100 text-gray-600'}`}>
                          {s.scheduled_time?.slice(0, 5)}
                        </span>
                      ))}
                    </div>
                  ) : o.order_type === 'PRN' ? (
                    <span className="text-[10px] text-purple-600">As needed</span>
                  ) : (
                    <span className="text-[10px] text-muted-foreground">
                      {o.duration_days ? `${o.duration_days}d` : '-'}
                    </span>
                  )}
                  {o.start_date && <div className="text-[9px] text-muted-foreground">{new Date(o.start_date).toLocaleDateString()}</div>}
                </td>
                <td className="px-3 py-2">
                  <div className="flex gap-1">
                    {o.status === "active" && (
                      <>
                        <Button variant="ghost" size="sm" className="h-6 px-1.5" title="Modify"
                          onClick={() => { setShowModify(o); setModifyForm({ dose: o.dose, route: o.route, frequency: o.frequency, instructions: o.instructions || "" }); }}>
                          <Pencil className="h-3.5 w-3.5 text-blue-600" />
                        </Button>
                        <Button variant="ghost" size="sm" className="h-6 px-1.5" title="Hold"
                          onClick={() => setShowAction({ order: o, action: "on_hold" })}>
                          <Pause className="h-3.5 w-3.5 text-yellow-600" />
                        </Button>
                        <Button variant="ghost" size="sm" className="h-6 px-1.5" title="Discontinue"
                          onClick={() => setShowAction({ order: o, action: "discontinued" })}>
                          <Ban className="h-3.5 w-3.5 text-red-600" />
                        </Button>
                      </>
                    )}
                    {o.status === "on_hold" && (
                      <Button variant="ghost" size="sm" className="h-6 px-1.5" title="Reactivate"
                        onClick={() => statusMut.mutate({ id: o.id, status: "active" })}>
                        <Play className="h-3.5 w-3.5 text-green-600" />
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {filteredOrders.length === 0 && (
              <tr><td colSpan={admissionId ? 8 : 9} className="px-4 py-8 text-center text-muted-foreground">No medication orders found</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {showNew && (
        <NewOrderDialog
          admissionId={queryAdmission}
          patientId={patientId}
          wardPatients={admissionId ? undefined : wardPatients}
          onClose={() => { setShowNew(false); qc.invalidateQueries({ queryKey: ["udd-orders"] }); }}
        />
      )}

      {showAction && (
        <Dialog open onOpenChange={() => { setShowAction(null); setActionReason(""); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {showAction.action === "on_hold" ? "Put Order On Hold" : "Discontinue Order"}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div className="bg-muted/50 rounded p-3">
                <div className="font-medium">{showAction.order.drug_name}</div>
                <div className="text-sm text-muted-foreground">{showAction.order.dose} {showAction.order.route} {showAction.order.frequency}</div>
              </div>
              <div className="space-y-1">
                <Label className="text-sm">Reason *</Label>
                <Textarea placeholder={showAction.action === "on_hold" ? "Reason for holding..." : "Reason for discontinuation..."} value={actionReason} onChange={e => setActionReason(e.target.value)} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { setShowAction(null); setActionReason(""); }}>Cancel</Button>
              <Button
                variant={showAction.action === "discontinued" ? "destructive" : "default"}
                disabled={!actionReason.trim() || statusMut.isPending}
                onClick={() => statusMut.mutate({
                  id: showAction.order.id,
                  status: showAction.action,
                  ...(showAction.action === "on_hold" ? { holdReason: actionReason } : { discontinueReason: actionReason })
                })}
              >
                {showAction.action === "on_hold" ? "Hold Order" : "Discontinue Order"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {showModify && (
        <Dialog open onOpenChange={() => setShowModify(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Modify Order</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="bg-muted/50 rounded p-3">
                <div className="font-medium">{showModify.drug_name}</div>
                <div className="text-sm text-muted-foreground">{showModify.patient_name}</div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-sm">Dose</Label>
                  <Input value={modifyForm.dose} onChange={e => setModifyForm(f => ({ ...f, dose: e.target.value }))} />
                </div>
                <div className="space-y-1">
                  <Label className="text-sm">Route</Label>
                  <Select value={modifyForm.route} onValueChange={v => setModifyForm(f => ({ ...f, route: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{ROUTES.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1">
                <Label className="text-sm">Frequency</Label>
                <Select value={modifyForm.frequency} onValueChange={v => setModifyForm(f => ({ ...f, frequency: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{FREQUENCIES.map(f => <SelectItem key={f} value={f}>{f} - {FREQUENCY_DESC[f] || f}</SelectItem>)}</SelectContent>
                </Select>
                {modifyForm.frequency !== showModify.frequency && (
                  <p className="text-[10px] text-amber-600">Changing frequency will regenerate future schedules</p>
                )}
              </div>
              <div className="space-y-1">
                <Label className="text-sm">Instructions</Label>
                <Textarea value={modifyForm.instructions} onChange={e => setModifyForm(f => ({ ...f, instructions: e.target.value }))} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowModify(null)}>Cancel</Button>
              <Button disabled={modifyMut.isPending || (!modifyForm.dose.trim())}
                onClick={() => {
                  const changes: any = { id: showModify.id };
                  if (modifyForm.dose !== showModify.dose) changes.dose = modifyForm.dose;
                  if (modifyForm.route !== showModify.route) changes.route = modifyForm.route;
                  if (modifyForm.frequency !== showModify.frequency) changes.frequency = modifyForm.frequency;
                  if (modifyForm.instructions !== (showModify.instructions || "")) changes.instructions = modifyForm.instructions;
                  if (Object.keys(changes).length <= 1) { setShowModify(null); return; }
                  modifyMut.mutate(changes);
                }}>
                Save Changes
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function NewOrderDialog({ admissionId, patientId, wardPatients, onClose }: {
  admissionId?: number; patientId?: number; wardPatients?: any[]; onClose: () => void;
}) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    admissionId: admissionId || 0,
    patientId: patientId || 0,
    drugName: "", genericName: "", strength: "", dosageForm: "",
    dose: "", route: "oral", frequency: "BD", orderType: "regular",
    durationDays: 7, instructions: "",
    prnMinIntervalMinutes: 240, prnIndication: "",
  });

  const createMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/udd/orders", data),
    onSuccess: () => { toast({ title: "Medication order created" }); onClose(); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const handlePatientSelect = (admId: string) => {
    const p = wardPatients?.find((wp: any) => String(wp.admission_id) === admId);
    if (p) setForm(f => ({ ...f, admissionId: p.admission_id, patientId: p.patient_id }));
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>New Medication Order</DialogTitle></DialogHeader>
        <div className="space-y-4">
          {!admissionId && wardPatients && (
            <div className="space-y-1">
              <Label className="text-sm">Patient *</Label>
              <Select value={String(form.admissionId || "")} onValueChange={handlePatientSelect}>
                <SelectTrigger><SelectValue placeholder="Select patient" /></SelectTrigger>
                <SelectContent>{wardPatients.map((p: any) => <SelectItem key={p.admission_id} value={String(p.admission_id)}>Bed {p.bed_number} - {p.patient_name} ({p.mrn})</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label className="text-sm">Drug Name *</Label>
              <Input placeholder="e.g. Paracetamol 500mg" value={form.drugName} onChange={e => setForm(f => ({ ...f, drugName: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label className="text-sm">Generic Name</Label>
              <Input placeholder="e.g. Acetaminophen" value={form.genericName} onChange={e => setForm(f => ({ ...f, genericName: e.target.value }))} />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1">
              <Label className="text-sm">Strength</Label>
              <Input placeholder="e.g. 500mg" value={form.strength} onChange={e => setForm(f => ({ ...f, strength: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label className="text-sm">Dose *</Label>
              <Input placeholder="e.g. 1 tablet" value={form.dose} onChange={e => setForm(f => ({ ...f, dose: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label className="text-sm">Route</Label>
              <Select value={form.route} onValueChange={v => setForm(f => ({ ...f, route: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{ROUTES.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1">
              <Label className="text-sm">Frequency *</Label>
              <Select value={form.frequency} onValueChange={v => setForm(f => ({ ...f, frequency: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{FREQUENCIES.map(fr => <SelectItem key={fr} value={fr}>{fr} - {FREQUENCY_DESC[fr] || fr}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-sm">Order Type *</Label>
              <Select value={form.orderType} onValueChange={v => setForm(f => ({ ...f, orderType: v, ...(v === 'PRN' ? { frequency: 'PRN' } : v === 'STAT' ? { frequency: 'STAT' } : {}) }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{ORDER_TYPES.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-sm">Duration (days)</Label>
              <Input type="number" min={1} max={365} value={form.durationDays} onChange={e => setForm(f => ({ ...f, durationDays: parseInt(e.target.value) || 7 }))} />
            </div>
          </div>

          {form.orderType === "PRN" && (
            <div className="border rounded-lg p-3 bg-purple-50/50 space-y-3">
              <div className="text-sm font-medium text-purple-700 flex items-center gap-1"><Clock className="h-4 w-4" /> PRN Settings</div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-sm">Min. Interval (minutes)</Label>
                  <Input type="number" min={30} value={form.prnMinIntervalMinutes} onChange={e => setForm(f => ({ ...f, prnMinIntervalMinutes: parseInt(e.target.value) || 240 }))} />
                </div>
                <div className="space-y-1">
                  <Label className="text-sm">Indication</Label>
                  <Input placeholder="e.g. Pain > 5/10" value={form.prnIndication} onChange={e => setForm(f => ({ ...f, prnIndication: e.target.value }))} />
                </div>
              </div>
            </div>
          )}

          {form.frequency && (
            <div className="bg-blue-50 border border-blue-200 rounded p-2 text-xs text-blue-700">
              <Clock className="h-3.5 w-3.5 inline mr-1" />
              Schedule: {FREQUENCY_DESC[form.frequency] || form.frequency}
              {form.durationDays > 0 && ` for ${form.durationDays} day(s)`}
            </div>
          )}

          <div className="space-y-1">
            <Label className="text-sm">Instructions</Label>
            <Textarea placeholder="Special instructions..." value={form.instructions} onChange={e => setForm(f => ({ ...f, instructions: e.target.value }))} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!form.drugName || !form.dose || !form.frequency || (!form.admissionId && !admissionId) || createMut.isPending}
            onClick={() => createMut.mutate({
              ...form,
              admissionId: form.admissionId || admissionId,
              patientId: form.patientId || patientId,
            })}>
            Create Order
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
