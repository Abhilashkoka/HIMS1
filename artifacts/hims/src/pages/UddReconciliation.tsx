import { authFetch } from "@/lib/authFetch";
import { escapeHtml } from "@/lib/sanitizePrint";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import {
  FileSpreadsheet, Plus, ArrowLeft, AlertTriangle, CheckCircle, Clock,
  Pill, Printer, ChevronRight, Search, BarChart3, XCircle, Eye,
  RefreshCw, Send, Globe
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); };
const apiDelete = async (url: string) => { const r = await authFetch(`${API}${url}`, { method: "DELETE", headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); };

type View = "worklist" | "detail" | "discharge" | "metrics";

const STATUS_COLORS: Record<string, string> = {
  pending: "bg-gray-100 text-gray-700",
  in_progress: "bg-blue-100 text-blue-700",
  pharmacist_reviewed: "bg-amber-100 text-amber-700",
  doctor_signed_off: "bg-green-100 text-green-700",
  completed: "bg-green-200 text-green-800",
};

const SEVERITY_COLORS: Record<string, string> = {
  red: "bg-red-100 text-red-700 border-red-200",
  orange: "bg-orange-100 text-orange-700 border-orange-200",
  yellow: "bg-yellow-100 text-yellow-700 border-yellow-200",
};

const SEVERITY_DOT: Record<string, string> = {
  red: "bg-red-500",
  orange: "bg-orange-500",
  yellow: "bg-yellow-500",
};

const TYPE_LABELS: Record<string, string> = {
  admission: "Admission",
  transfer: "Transfer",
  discharge: "Discharge",
};

const DISC_TYPE_LABELS: Record<string, string> = {
  omission: "Omission",
  duplication: "Duplication",
  interaction: "Interaction",
  dose_change: "Dose Change",
  frequency_change: "Frequency Change",
  new_drug: "New Drug (No Indication)",
  therapeutic_substitution: "Therapeutic Substitution",
};

const SOURCE_LABELS: Record<string, string> = {
  patient_interview: "Patient Interview",
  caregiver: "Caregiver",
  pharmacy_records: "Pharmacy Records",
  prescription_bottle: "Prescription Bottle",
  medication_list: "Medication List",
  referral_letter: "Referral Letter",
  other: "Other",
};

export default function UddReconciliation() {
  const [view, setView] = useState<View>("worklist");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const { toast } = useToast();
  const qc = useQueryClient();

  const openDetail = (id: number) => { setSelectedId(id); setView("detail"); };
  const openDischarge = (id: number) => { setSelectedId(id); setView("discharge"); };
  const goBack = () => { setView("worklist"); setSelectedId(null); };

  return (
    <div className="space-y-4">
      {view === "worklist" && (
        <WorklistView
          statusFilter={statusFilter} setStatusFilter={setStatusFilter}
          typeFilter={typeFilter} setTypeFilter={setTypeFilter}
          searchQuery={searchQuery} setSearchQuery={setSearchQuery}
          onOpenDetail={openDetail} onOpenDischarge={openDischarge}
          onShowCreate={() => setShowCreate(true)} onShowMetrics={() => setView("metrics")}
        />
      )}
      {view === "detail" && selectedId && (
        <ReconciliationDetail id={selectedId} onBack={goBack} onOpenDischarge={openDischarge} />
      )}
      {view === "discharge" && selectedId && (
        <DischargeReconciliation id={selectedId} onBack={() => { setView("detail"); }} />
      )}
      {view === "metrics" && <QualityMetrics onBack={goBack} />}
      {showCreate && <CreateReconciliationDialog onClose={() => setShowCreate(false)} onCreated={(id) => { setShowCreate(false); openDetail(id); }} />}
    </div>
  );
}

function WorklistView({ statusFilter, setStatusFilter, typeFilter, setTypeFilter, searchQuery, setSearchQuery, onOpenDetail, onOpenDischarge, onShowCreate, onShowMetrics }: any) {
  const statusParam = statusFilter === "all" ? "" : `&status=${statusFilter}`;
  const typeParam = typeFilter === "all" ? "" : `&type=${typeFilter}`;
  const { data: reconciliations, isLoading } = useQuery({
    queryKey: ["med-recon-list", statusFilter, typeFilter],
    queryFn: () => apiFetch(`/pharmacy/med-reconciliation?${statusParam}${typeParam}`),
  });

  const filtered = (reconciliations || []).filter((r: any) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (r.patient_name || "").toLowerCase().includes(q) || (r.mrn || "").toLowerCase().includes(q);
  });

  return (
    <>
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold flex items-center gap-2">
          <FileSpreadsheet className="h-5 w-5" /> Medication Reconciliation
        </h3>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={onShowMetrics}>
            <BarChart3 className="h-4 w-4 mr-1" /> Quality Metrics
          </Button>
          <Button size="sm" onClick={onShowCreate}>
            <Plus className="h-4 w-4 mr-1" /> New Reconciliation
          </Button>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search patient name or MRN..." className="pl-8 h-8 text-sm" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-[160px] h-8 text-sm"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="in_progress">In Progress</SelectItem>
            <SelectItem value="pharmacist_reviewed">Pharmacist Reviewed</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
          </SelectContent>
        </Select>
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="w-[150px] h-8 text-sm"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Types</SelectItem>
            <SelectItem value="admission">Admission</SelectItem>
            <SelectItem value="transfer">Transfer</SelectItem>
            <SelectItem value="discharge">Discharge</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left px-3 py-2 font-medium">Patient</th>
              <th className="text-left px-3 py-2 font-medium">MRN</th>
              <th className="text-left px-3 py-2 font-medium">Ward / Bed</th>
              <th className="text-center px-3 py-2 font-medium">Type</th>
              <th className="text-center px-3 py-2 font-medium">Home Meds</th>
              <th className="text-center px-3 py-2 font-medium">Discrepancies</th>
              <th className="text-center px-3 py-2 font-medium">Unresolved</th>
              <th className="text-center px-3 py-2 font-medium">Status</th>
              <th className="text-center px-3 py-2 font-medium">Created</th>
              <th className="text-center px-3 py-2 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r: any) => (
              <tr key={r.id} className="border-t hover:bg-muted/20 cursor-pointer" onClick={() => onOpenDetail(r.id)}>
                <td className="px-3 py-2 text-xs font-medium">{r.patient_name}</td>
                <td className="px-3 py-2 text-xs text-muted-foreground">{r.mrn}</td>
                <td className="px-3 py-2 text-xs">{r.ward_name || "N/A"} / {r.bed_number || "N/A"}</td>
                <td className="px-3 py-2 text-center">
                  <Badge variant="outline" className="text-[10px]">{TYPE_LABELS[r.reconciliation_type] || r.reconciliation_type}</Badge>
                </td>
                <td className="px-3 py-2 text-center text-xs">{r.home_med_count || 0}</td>
                <td className="px-3 py-2 text-center text-xs">{r.discrepancy_count || 0}</td>
                <td className="px-3 py-2 text-center">
                  {parseInt(r.unresolved_count || "0") > 0 ? (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-medium">{r.unresolved_count}</span>
                  ) : (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-700">0</span>
                  )}
                </td>
                <td className="px-3 py-2 text-center">
                  <span className={`text-[10px] px-1.5 py-0.5 rounded ${STATUS_COLORS[r.status] || "bg-gray-100"}`}>
                    {(r.status || "").replace(/_/g, " ")}
                  </span>
                </td>
                <td className="px-3 py-2 text-center text-[10px] text-muted-foreground">
                  {new Date(r.created_at).toLocaleDateString()}
                </td>
                <td className="px-3 py-2 text-center" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center justify-center gap-1">
                    <Button size="sm" variant="ghost" className="h-6 w-6 p-0" onClick={() => onOpenDetail(r.id)}>
                      <Eye className="h-3.5 w-3.5" />
                    </Button>
                    {r.reconciliation_type === "discharge" && (
                      <Button size="sm" variant="ghost" className="h-6 w-6 p-0" onClick={() => onOpenDischarge(r.id)}>
                        <Printer className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr><td colSpan={10} className="px-4 py-8 text-center text-muted-foreground text-sm">
                {isLoading ? "Loading..." : "No reconciliations found"}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

function CreateReconciliationDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const [admissionId, setAdmissionId] = useState("");
  const [reconType, setReconType] = useState("admission");
  const [pharmacistName, setPharmacistName] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const { data: activeAdmissions } = useQuery<Array<{ id: number; patient_name: string; ward_name: string; bed_number: string; admission_date: string }>>({
    queryKey: ["ipd-active-admissions-for-recon"],
    queryFn: () => apiFetch("/ipd/admissions?status=admitted"),
  });

  const handleSubmit = async () => {
    if (!admissionId) { toast({ title: "Select an admission", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      const admData = await apiFetch(`/ipd/admissions/${admissionId}`);
      const patientId = admData.patientId || admData.patient_id;
      if (!patientId) throw new Error("Could not determine patient for this admission");
      const result = await apiPost("/pharmacy/med-reconciliation", {
        admissionId: parseInt(admissionId),
        patientId,
        reconciliationType: reconType,
        pharmacistName: pharmacistName || undefined,
        notes: notes || undefined,
      });
      toast({ title: "Reconciliation created" });
      onCreated(result.id);
    } catch (err: unknown) {
      toast({ title: err instanceof Error ? err.message : "Failed to create", variant: "destructive" });
    }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>New Medication Reconciliation</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Admission *</Label>
            {activeAdmissions && activeAdmissions.length > 0 ? (
              <Select value={admissionId} onValueChange={setAdmissionId}>
                <SelectTrigger><SelectValue placeholder="Select admission" /></SelectTrigger>
                <SelectContent>
                  {activeAdmissions.map((a) => (
                    <SelectItem key={a.id} value={String(a.id)}>
                      {a.patient_name} - {a.ward_name || "No Ward"} / Bed {a.bed_number || "N/A"} (#{a.id})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input value={admissionId} onChange={e => setAdmissionId(e.target.value)} placeholder="Enter admission ID" />
            )}
          </div>
          <div>
            <Label>Type</Label>
            <Select value={reconType} onValueChange={setReconType}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="admission">Admission</SelectItem>
                <SelectItem value="transfer">Transfer</SelectItem>
                <SelectItem value="discharge">Discharge</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Pharmacist Name</Label>
            <Input value={pharmacistName} onChange={e => setPharmacistName(e.target.value)} placeholder="Pharmacist name" />
          </div>
          <div>
            <Label>Notes</Label>
            <Textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional notes" className="min-h-[60px]" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Creating..." : "Create"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReconciliationDetail({ id, onBack, onOpenDischarge }: { id: number; onBack: () => void; onOpenDischarge: (id: number) => void }) {
  const [showAddMed, setShowAddMed] = useState(false);
  const [showResolve, setShowResolve] = useState<any>(null);
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: detail, isLoading } = useQuery({
    queryKey: ["med-recon-detail", id],
    queryFn: () => apiFetch(`/pharmacy/med-reconciliation/${id}`),
  });

  const detectMutation = useMutation({
    mutationFn: () => apiPost(`/pharmacy/med-reconciliation/${id}/detect-discrepancies`, {}),
    onSuccess: (data) => {
      toast({ title: `Detected ${data.detected} discrepancies` });
      qc.invalidateQueries({ queryKey: ["med-recon-detail", id] });
      qc.invalidateQueries({ queryKey: ["med-recon-list"] });
    },
    onError: (err: Error) => toast({ title: err.message || "Operation failed", variant: "destructive" }),
  });

  const statusMutation = useMutation({
    mutationFn: (data: any) => apiPatch(`/pharmacy/med-reconciliation/${id}`, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["med-recon-detail", id] });
      qc.invalidateQueries({ queryKey: ["med-recon-list"] });
      toast({ title: "Status updated" });
    },
    onError: (err: Error) => toast({ title: err.message || "Operation failed", variant: "destructive" }),
  });

  const deleteHomeMedMutation = useMutation({
    mutationFn: (medId: number) => apiDelete(`/pharmacy/med-reconciliation/home-medications/${medId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["med-recon-detail", id] });
      toast({ title: "Home medication removed" });
    },
    onError: (err: Error) => toast({ title: err.message || "Failed to remove medication", variant: "destructive" }),
  });

  const generateDischargeMutation = useMutation({
    mutationFn: () => apiPost(`/pharmacy/med-reconciliation/${id}/generate-discharge-list`, {}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["med-recon-detail", id] });
      toast({ title: "Discharge medication list generated" });
    },
    onError: (err: Error) => toast({ title: err.message || "Operation failed", variant: "destructive" }),
  });

  if (isLoading) return <div className="text-center py-16 text-muted-foreground">Loading...</div>;
  if (!detail) return <div className="text-center py-16 text-muted-foreground">Not found</div>;

  const homeMeds = detail.homeMedications || [];
  const discrepancies = detail.discrepancies || [];
  const hospitalOrders = detail.hospitalOrders || [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" /> Back</Button>
          <div>
            <h3 className="text-lg font-semibold">{detail.patient_name} <span className="text-sm text-muted-foreground font-normal">({detail.mrn})</span></h3>
            <p className="text-xs text-muted-foreground">
              {TYPE_LABELS[detail.reconciliation_type]} Reconciliation | {detail.ward_name || "N/A"} / Bed {detail.bed_number || "N/A"}
              {detail.pharmacist_name && ` | Pharmacist: ${detail.pharmacist_name}`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge className={`${STATUS_COLORS[detail.status]} border-0`}>{(detail.status || "").replace(/_/g, " ")}</Badge>
          {detail.reconciliation_type === "discharge" && (
            <Button size="sm" variant="outline" onClick={() => onOpenDischarge(id)}>
              <Printer className="h-4 w-4 mr-1" /> Discharge Card
            </Button>
          )}
          {detail.status !== "completed" && (
            <>
              {detail.reconciliation_type === "discharge" && (
                <Button size="sm" variant="outline" onClick={() => generateDischargeMutation.mutate()} disabled={generateDischargeMutation.isPending}>
                  Generate Discharge List
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => detectMutation.mutate()} disabled={detectMutation.isPending}>
                <RefreshCw className="h-4 w-4 mr-1" /> Detect Discrepancies
              </Button>
              {detail.status === "in_progress" && (
                <Button size="sm" onClick={() => statusMutation.mutate({ status: "pharmacist_reviewed" })}>
                  Mark Pharmacist Reviewed
                </Button>
              )}
              {detail.status === "pharmacist_reviewed" && (
                <Button size="sm" onClick={() => {
                  const doctorName = prompt("Enter doctor name for sign-off:");
                  if (doctorName) statusMutation.mutate({ status: "doctor_signed_off", doctorName });
                }}>
                  Doctor Sign-Off
                </Button>
              )}
              {(detail.status === "doctor_signed_off" || detail.status === "pharmacist_reviewed") && (
                <Button size="sm" className="bg-green-600 hover:bg-green-700" onClick={() => statusMutation.mutate({ status: "completed" })}>
                  <CheckCircle className="h-4 w-4 mr-1" /> Complete
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="border rounded-lg">
          <div className="bg-blue-50 px-4 py-2 flex items-center justify-between rounded-t-lg">
            <h4 className="font-semibold text-sm flex items-center gap-2"><Pill className="h-4 w-4" /> Home Medications (BPMH)</h4>
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setShowAddMed(true)}>
              <Plus className="h-3.5 w-3.5 mr-1" /> Add
            </Button>
          </div>
          <div className="divide-y max-h-[500px] overflow-auto">
            {homeMeds.length === 0 ? (
              <div className="px-4 py-8 text-center text-muted-foreground text-sm">No home medications added yet</div>
            ) : homeMeds.map((med: any) => (
              <div key={med.id} className="px-4 py-3 hover:bg-muted/20">
                <div className="flex items-start justify-between">
                  <div>
                    <div className="font-medium text-sm">{med.drug_name}</div>
                    {med.generic_name && <div className="text-xs text-muted-foreground">{med.generic_name} {med.strength || ""}</div>}
                    <div className="text-xs mt-1">
                      <span className="font-medium">{med.dose}</span> {med.route} <span className="text-muted-foreground">{med.frequency}</span>
                    </div>
                    {med.indication && <div className="text-[10px] text-muted-foreground mt-0.5">Indication: {med.indication}</div>}
                    <div className="flex items-center gap-2 mt-1">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded ${med.source_reliability === "high" ? "bg-green-100 text-green-700" : med.source_reliability === "moderate" ? "bg-blue-100 text-blue-700" : "bg-red-100 text-red-700"}`}>
                        {med.source_reliability} reliability
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                        {SOURCE_LABELS[med.source] || med.source}
                      </span>
                      {med.is_otc && <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 text-purple-700">OTC</span>}
                      {med.is_herbal_supplement && <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700">Herbal</span>}
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-red-500" onClick={() => deleteHomeMedMutation.mutate(med.id)}>
                    <XCircle className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="border rounded-lg">
          <div className="bg-green-50 px-4 py-2 rounded-t-lg">
            <h4 className="font-semibold text-sm flex items-center gap-2"><Pill className="h-4 w-4" /> Hospital Medication Orders</h4>
          </div>
          <div className="divide-y max-h-[500px] overflow-auto">
            {hospitalOrders.length === 0 ? (
              <div className="px-4 py-8 text-center text-muted-foreground text-sm">No active hospital orders</div>
            ) : hospitalOrders.map((order: any) => (
              <div key={order.id} className="px-4 py-3 hover:bg-muted/20">
                <div className="font-medium text-sm">{order.drug_name}</div>
                {order.generic_name && <div className="text-xs text-muted-foreground">{order.generic_name} {order.strength || ""}</div>}
                <div className="text-xs mt-1">
                  <span className="font-medium">{order.dose}</span> {order.route} <span className="text-muted-foreground">{order.frequency}</span>
                </div>
                <div className="flex items-center gap-2 mt-1">
                  <span className={`text-[10px] px-1.5 py-0.5 rounded ${order.status === "active" ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-600"}`}>
                    {order.status}
                  </span>
                  <span className="text-[10px] text-muted-foreground">{order.order_type}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {discrepancies.length > 0 && (
        <div className="border rounded-lg">
          <div className="bg-amber-50 px-4 py-2 rounded-t-lg">
            <h4 className="font-semibold text-sm flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600" /> Discrepancies ({discrepancies.length})
            </h4>
          </div>
          <div className="divide-y">
            {discrepancies.map((disc: any) => (
              <div key={disc.id} className={`px-4 py-3 border-l-4 ${disc.severity === "red" ? "border-l-red-500 bg-red-50/30" : disc.severity === "orange" ? "border-l-orange-500 bg-orange-50/30" : "border-l-yellow-500 bg-yellow-50/30"}`}>
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <span className={`h-2 w-2 rounded-full ${SEVERITY_DOT[disc.severity]}`} />
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${SEVERITY_COLORS[disc.severity]}`}>
                        {DISC_TYPE_LABELS[disc.discrepancy_type] || disc.discrepancy_type}
                      </span>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded ${disc.status === "resolved" || disc.status === "accepted" ? "bg-green-100 text-green-700" : disc.status === "pharmacist_reviewed" ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-700"}`}>
                        {(disc.status || "").replace(/_/g, " ")}
                      </span>
                    </div>
                    <p className="text-sm">{disc.description}</p>
                    {(disc.home_dose || disc.hospital_dose) && (
                      <div className="flex items-center gap-3 mt-1 text-xs">
                        {disc.home_dose && <span>Home: <span className="font-medium">{disc.home_dose}</span> {disc.home_frequency}</span>}
                        {disc.home_dose && disc.hospital_dose && <ChevronRight className="h-3 w-3" />}
                        {disc.hospital_dose && <span>Hospital: <span className="font-medium">{disc.hospital_dose}</span> {disc.hospital_frequency}</span>}
                      </div>
                    )}
                    {disc.pharmacist_notes && <p className="text-xs text-blue-600 mt-1">Pharmacist: {disc.pharmacist_notes}</p>}
                    {disc.resolution_notes && <p className="text-xs text-green-600 mt-1">Resolution: {disc.resolution_notes} ({disc.resolution_action})</p>}
                  </div>
                  {disc.status === "flagged" && (
                    <Button size="sm" variant="outline" className="text-xs h-7" onClick={() => setShowResolve(disc)}>
                      Resolve
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {showAddMed && (
        <AddHomeMedicationDialog
          reconciliationId={id}
          patientId={detail.patient_id}
          onClose={() => setShowAddMed(false)}
          onDone={() => { setShowAddMed(false); qc.invalidateQueries({ queryKey: ["med-recon-detail", id] }); }}
        />
      )}

      {showResolve && (
        <ResolveDiscrepancyDialog
          discrepancy={showResolve}
          onClose={() => setShowResolve(null)}
          onDone={() => { setShowResolve(null); qc.invalidateQueries({ queryKey: ["med-recon-detail", id] }); qc.invalidateQueries({ queryKey: ["med-recon-list"] }); }}
        />
      )}
    </div>
  );
}

function AddHomeMedicationDialog({ reconciliationId, patientId, onClose, onDone }: { reconciliationId: number; patientId: number; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({
    drugName: "", genericName: "", strength: "", dosageForm: "tablet", dose: "", route: "oral",
    frequency: "OD", indication: "", prescribedBy: "", durationOfUse: "", lastTaken: "",
    adherence: "unknown", source: "patient_interview", sourceReliability: "moderate",
    isOtc: false, isHerbalSupplement: false, notes: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.drugName || !form.dose || !form.frequency) { toast({ title: "Drug name, dose, and frequency are required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost(`/pharmacy/med-reconciliation/${reconciliationId}/home-medications`, { ...form, patientId });
      toast({ title: "Home medication added" });
      onDone();
    } catch (err: unknown) { toast({ title: err instanceof Error ? err.message : "Operation failed", variant: "destructive" }); }
    setSubmitting(false);
  };

  const u = (field: string, value: any) => setForm(p => ({ ...p, [field]: value }));

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-xl">
        <DialogHeader><DialogTitle>Add Home Medication (BPMH)</DialogTitle></DialogHeader>
        <div className="space-y-3 max-h-[60vh] overflow-auto pr-2">
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Drug Name *</Label><Input value={form.drugName} onChange={e => u("drugName", e.target.value)} /></div>
            <div><Label>Generic Name</Label><Input value={form.genericName} onChange={e => u("genericName", e.target.value)} /></div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div><Label>Strength</Label><Input value={form.strength} onChange={e => u("strength", e.target.value)} placeholder="e.g. 500mg" /></div>
            <div><Label>Dosage Form</Label>
              <Select value={form.dosageForm} onValueChange={v => u("dosageForm", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["tablet", "capsule", "syrup", "injection", "cream", "drops", "inhaler", "patch", "powder", "solution"].map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div><Label>Route</Label>
              <Select value={form.route} onValueChange={v => u("route", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["oral", "IV", "IM", "SC", "topical", "inhaled", "sublingual", "rectal", "ophthalmic"].map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Dose *</Label><Input value={form.dose} onChange={e => u("dose", e.target.value)} placeholder="e.g. 1 tablet" /></div>
            <div><Label>Frequency *</Label>
              <Select value={form.frequency} onValueChange={v => u("frequency", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["OD", "BD", "TDS", "QDS", "QID", "Q4H", "Q6H", "Q8H", "Q12H", "HS", "PRN", "weekly"].map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div><Label>Indication</Label><Input value={form.indication} onChange={e => u("indication", e.target.value)} placeholder="What is it prescribed for?" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Prescribed By</Label><Input value={form.prescribedBy} onChange={e => u("prescribedBy", e.target.value)} /></div>
            <div><Label>Duration of Use</Label><Input value={form.durationOfUse} onChange={e => u("durationOfUse", e.target.value)} placeholder="e.g. 2 years" /></div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div><Label>Source</Label>
              <Select value={form.source} onValueChange={v => u("source", v)}>
                <SelectTrigger className="text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(SOURCE_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div><Label>Reliability</Label>
              <Select value={form.sourceReliability} onValueChange={v => u("sourceReliability", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="moderate">Moderate</SelectItem>
                  <SelectItem value="low">Low</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label>Adherence</Label>
              <Select value={form.adherence} onValueChange={v => u("adherence", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="good">Good</SelectItem>
                  <SelectItem value="moderate">Moderate</SelectItem>
                  <SelectItem value="poor">Poor</SelectItem>
                  <SelectItem value="unknown">Unknown</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.isOtc} onChange={e => u("isOtc", e.target.checked)} /> OTC Medication
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.isHerbalSupplement} onChange={e => u("isHerbalSupplement", e.target.checked)} /> Herbal/Supplement
            </label>
          </div>
          <div><Label>Notes</Label><Textarea value={form.notes} onChange={e => u("notes", e.target.value)} className="min-h-[50px]" /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Adding..." : "Add Medication"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ResolveDiscrepancyDialog({ discrepancy, onClose, onDone }: { discrepancy: any; onClose: () => void; onDone: () => void }) {
  const [pharmacistNotes, setPharmacistNotes] = useState("");
  const [resolvedByDoctor, setResolvedByDoctor] = useState("");
  const [resolutionAction, setResolutionAction] = useState("no_action");
  const [resolutionNotes, setResolutionNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      await apiPatch(`/pharmacy/med-reconciliation/discrepancies/${discrepancy.id}`, {
        status: resolvedByDoctor ? "resolved" : "pharmacist_reviewed",
        reviewedByPharmacist: "Current Pharmacist",
        pharmacistNotes: pharmacistNotes || undefined,
        resolvedByDoctor: resolvedByDoctor || undefined,
        resolutionAction,
        resolutionNotes: resolutionNotes || undefined,
      });
      toast({ title: "Discrepancy updated" });
      onDone();
    } catch (err: unknown) { toast({ title: err instanceof Error ? err.message : "Operation failed", variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Resolve Discrepancy</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className={`p-3 rounded border-l-4 ${discrepancy.severity === "red" ? "border-l-red-500 bg-red-50" : discrepancy.severity === "orange" ? "border-l-orange-500 bg-orange-50" : "border-l-yellow-500 bg-yellow-50"}`}>
            <p className="text-sm font-medium">{DISC_TYPE_LABELS[discrepancy.discrepancy_type]}</p>
            <p className="text-xs mt-1">{discrepancy.description}</p>
          </div>
          <div>
            <Label>Pharmacist Notes</Label>
            <Textarea value={pharmacistNotes} onChange={e => setPharmacistNotes(e.target.value)} placeholder="Clinical assessment and recommendation" className="min-h-[60px]" />
          </div>
          <div>
            <Label>Resolution Action</Label>
            <Select value={resolutionAction} onValueChange={setResolutionAction}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="continue_home">Continue Home Medication</SelectItem>
                <SelectItem value="continue_hospital">Continue Hospital Medication</SelectItem>
                <SelectItem value="modify">Modify Dose/Frequency</SelectItem>
                <SelectItem value="discontinue">Discontinue</SelectItem>
                <SelectItem value="add_new">Add New Order</SelectItem>
                <SelectItem value="no_action">No Action Required</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Doctor Name (for Sign-Off)</Label>
            <Input value={resolvedByDoctor} onChange={e => setResolvedByDoctor(e.target.value)} placeholder="Leave empty for pharmacist-only review" />
          </div>
          <div>
            <Label>Resolution Notes</Label>
            <Textarea value={resolutionNotes} onChange={e => setResolutionNotes(e.target.value)} placeholder="Reason for decision" className="min-h-[50px]" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : resolvedByDoctor ? "Resolve" : "Submit Review"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DischargeReconciliation({ id, onBack }: { id: number; onBack: () => void }) {
  const [lang, setLang] = useState("en");
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: card, isLoading } = useQuery({
    queryKey: ["discharge-card", id, lang],
    queryFn: () => apiFetch(`/pharmacy/med-reconciliation/${id}/discharge-card?lang=${lang}`),
  });

  const pushMutation = useMutation({
    mutationFn: () => apiPost(`/pharmacy/med-reconciliation/${id}/push-to-discharge-summary`, {}),
    onSuccess: () => toast({ title: "Medications pushed to discharge summary" }),
    onError: (err: Error) => toast({ title: err.message || "Operation failed", variant: "destructive" }),
  });

  const counsellingMutation = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPatch(`/pharmacy/med-reconciliation/${id}`, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["med-recon-detail", id] });
      toast({ title: "Counselling status updated" });
    },
    onError: (err: Error) => toast({ title: err.message || "Failed to update counselling", variant: "destructive" }),
  });

  if (isLoading) return <div className="text-center py-16 text-muted-foreground">Loading discharge card...</div>;
  if (!card) return <div className="text-center py-16 text-muted-foreground">No discharge data. Generate discharge list first.</div>;

  const labels = card.labels || {};
  const meds = card.medications || [];
  const schedule = card.doseSchedule || [];
  const ACTION_COLORS: Record<string, string> = { continue: "bg-green-100 text-green-700", stop: "bg-red-100 text-red-700", new: "bg-blue-100 text-blue-700", modified: "bg-orange-100 text-orange-700" };

  const handlePrint = () => {
    const printWindow = window.open("", "_blank");
    if (!printWindow) return;
    const actionLabel = (a: string) => labels[a] || a;
    printWindow.document.write(`<!DOCTYPE html><html><head><title>${escapeHtml(labels.title)}</title>
      <style>
        @page { size: A5 landscape; margin: 10mm; }
        body { font-family: Arial, sans-serif; font-size: 11px; line-height: 1.4; color: #333; }
        .header { text-align: center; border-bottom: 2px solid #333; padding-bottom: 8px; margin-bottom: 10px; }
        .header h1 { font-size: 16px; margin: 0; }
        .patient-info { display: flex; justify-content: space-between; margin-bottom: 10px; font-size: 10px; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
        th, td { border: 1px solid #ccc; padding: 4px 6px; text-align: center; font-size: 10px; }
        th { background: #f0f0f0; font-weight: bold; }
        .med-name { text-align: left; font-weight: bold; }
        .dose-cell { font-size: 11px; }
        .action-badge { display: inline-block; padding: 1px 6px; border-radius: 3px; font-size: 9px; font-weight: bold; }
        .continue { background: #dcfce7; color: #166534; }
        .stop { background: #fecaca; color: #991b1b; }
        .new { background: #dbeafe; color: #1e40af; }
        .modified { background: #fed7aa; color: #9a3412; }
        .footer { text-align: center; margin-top: 10px; font-size: 9px; color: #666; border-top: 1px solid #ccc; padding-top: 5px; }
        .schedule-icon { font-size: 14px; }
      </style></head><body>
      <div class="header">
        <h1>${escapeHtml(labels.title)}</h1>
      </div>
      <div class="patient-info">
        <div><b>${escapeHtml(labels.patient)}:</b> ${escapeHtml(card.patient?.name) || ""}</div>
        <div><b>${escapeHtml(labels.mrn)}:</b> ${escapeHtml(card.patient?.mrn) || ""}</div>
        <div><b>${escapeHtml(labels.doctor)}:</b> Dr. ${escapeHtml(card.attendingDoctor) || ""}</div>
        <div><b>${escapeHtml(labels.discharged)}:</b> ${card.dischargeDate ? escapeHtml(new Date(card.dischargeDate).toLocaleDateString()) : escapeHtml(new Date().toLocaleDateString())}</div>
      </div>
      <table>
        <thead><tr>
          <th style="text-align:left">${escapeHtml(labels.medication)}</th>
          <th>${escapeHtml(labels.dose)}</th>
          <th><span class="schedule-icon">🌅</span><br/>${escapeHtml(labels.morning)}</th>
          <th><span class="schedule-icon">☀️</span><br/>${escapeHtml(labels.afternoon)}</th>
          <th><span class="schedule-icon">🌆</span><br/>${escapeHtml(labels.evening)}</th>
          <th><span class="schedule-icon">🌙</span><br/>${escapeHtml(labels.night)}</th>
          <th>${escapeHtml(labels.instructions || "Instructions")}</th>
        </tr></thead>
        <tbody>
          ${schedule.map((s: any) => `<tr>
            <td class="med-name">${escapeHtml(s.drugName)} <span class="action-badge ${escapeHtml(s.action)}">${escapeHtml(actionLabel(s.action))}</span></td>
            <td>${escapeHtml(s.dose) || ""}</td>
            <td class="dose-cell">${escapeHtml(s.morning) || "—"}</td>
            <td class="dose-cell">${escapeHtml(s.afternoon) || "—"}</td>
            <td class="dose-cell">${escapeHtml(s.evening) || "—"}</td>
            <td class="dose-cell">${escapeHtml(s.night) || "—"}</td>
            <td style="text-align:left;font-size:9px">${escapeHtml(s.instructions) || ""}</td>
          </tr>`).join("")}
        </tbody>
      </table>
      ${meds.filter((m: any) => m.action === "stop").length > 0 ? `
        <div style="margin-top:8px"><b style="color:#991b1b">${escapeHtml(labels.stop)}:</b>
        ${meds.filter((m: any) => m.action === "stop").map((m: any) => escapeHtml(m.drugName)).join(", ")}</div>
      ` : ""}
      <div class="footer">
        Generated on ${escapeHtml(new Date().toLocaleString())} | ${escapeHtml(labels.title)}
      </div>
      </body></html>`);
    printWindow.document.close();
    printWindow.print();
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" /> Back</Button>
          <h3 className="text-lg font-semibold">{labels.title}</h3>
        </div>
        <div className="flex items-center gap-2">
          <Select value={lang} onValueChange={setLang}>
            <SelectTrigger className="w-[130px] h-8 text-sm"><Globe className="h-3.5 w-3.5 mr-1" /><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="en">English</SelectItem>
              <SelectItem value="te">Telugu</SelectItem>
              <SelectItem value="hi">Hindi</SelectItem>
            </SelectContent>
          </Select>
          <Button size="sm" variant="outline" onClick={() => pushMutation.mutate()} disabled={pushMutation.isPending}>
            <Send className="h-4 w-4 mr-1" /> Push to Discharge Summary
          </Button>
          <Button size="sm" variant="outline" onClick={() => counsellingMutation.mutate({ dischargeCounsellingDone: true })}>
            <CheckCircle className="h-4 w-4 mr-1" /> Mark Counselled
          </Button>
          <Button size="sm" onClick={handlePrint}><Printer className="h-4 w-4 mr-1" /> Print A5 Card</Button>
        </div>
      </div>

      {card.patient && (
        <div className="grid grid-cols-4 gap-3 bg-muted/30 rounded-lg p-3 text-sm">
          <div><span className="text-xs text-muted-foreground block">{labels.patient}</span><span className="font-medium">{card.patient.name}</span></div>
          <div><span className="text-xs text-muted-foreground block">{labels.mrn}</span><span className="font-medium">{card.patient.mrn}</span></div>
          <div><span className="text-xs text-muted-foreground block">{labels.doctor}</span><span className="font-medium">Dr. {card.attendingDoctor}</span></div>
          <div><span className="text-xs text-muted-foreground block">{labels.discharged}</span><span className="font-medium">{card.dischargeDate ? new Date(card.dischargeDate).toLocaleDateString() : "Pending"}</span></div>
        </div>
      )}

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left px-3 py-2 font-medium">{labels.medication}</th>
              <th className="text-center px-3 py-2 font-medium">{labels.dose}</th>
              <th className="text-center px-3 py-2 font-medium">🌅 {labels.morning}</th>
              <th className="text-center px-3 py-2 font-medium">☀️ {labels.afternoon}</th>
              <th className="text-center px-3 py-2 font-medium">🌆 {labels.evening}</th>
              <th className="text-center px-3 py-2 font-medium">🌙 {labels.night}</th>
              <th className="text-center px-3 py-2 font-medium">Action</th>
            </tr>
          </thead>
          <tbody>
            {schedule.map((s: any, i: number) => (
              <tr key={i} className="border-t hover:bg-muted/20">
                <td className="px-3 py-2 font-medium text-xs">{s.drugName}</td>
                <td className="px-3 py-2 text-center text-xs">{s.dose}</td>
                <td className="px-3 py-2 text-center text-xs font-medium">{s.morning || "—"}</td>
                <td className="px-3 py-2 text-center text-xs font-medium">{s.afternoon || "—"}</td>
                <td className="px-3 py-2 text-center text-xs font-medium">{s.evening || "—"}</td>
                <td className="px-3 py-2 text-center text-xs font-medium">{s.night || "—"}</td>
                <td className="px-3 py-2 text-center">
                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${ACTION_COLORS[s.action] || "bg-gray-100"}`}>
                    {labels[s.action] || s.action}
                  </span>
                </td>
              </tr>
            ))}
            {schedule.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground text-sm">No medications in discharge list</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {meds.filter((m: any) => m.action === "stop").length > 0 && (
        <div className="border border-red-200 rounded-lg p-3 bg-red-50/50">
          <h4 className="font-semibold text-sm text-red-700 mb-2">{labels.stop} Medications</h4>
          <div className="flex flex-wrap gap-2">
            {meds.filter((m: any) => m.action === "stop").map((m: any, i: number) => (
              <span key={i} className="text-xs px-2 py-1 rounded bg-red-100 text-red-700">{m.drugName}</span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function QualityMetrics({ onBack }: { onBack: () => void }) {
  const { data: metrics, isLoading } = useQuery({
    queryKey: ["med-recon-metrics"],
    queryFn: () => apiFetch("/pharmacy/med-reconciliation/quality-metrics"),
  });

  if (isLoading) return <div className="text-center py-16 text-muted-foreground">Loading metrics...</div>;
  if (!metrics) return <div className="text-center py-16 text-muted-foreground">No metrics data</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" /> Back</Button>
          <h3 className="text-lg font-semibold flex items-center gap-2"><BarChart3 className="h-5 w-5" /> Quality Metrics Dashboard</h3>
        </div>
        <Badge variant="outline" className="text-xs">Last 30 Days | NABH Compliance Indicators</Badge>
      </div>

      <div className="grid grid-cols-4 gap-4">
        <MetricCard
          label="Admissions Reconciled within 24h"
          value={`${metrics.admissionsReconciledWithin24hPercent}%`}
          sub={`${metrics.reconciledWithin24h} / ${metrics.totalAdmissions}`}
          color={metrics.admissionsReconciledWithin24hPercent >= 80 ? "green" : metrics.admissionsReconciledWithin24hPercent >= 50 ? "amber" : "red"}
        />
        <MetricCard
          label="Avg Discrepancies per Admission"
          value={metrics.avgDiscrepanciesPerAdmission}
          sub={`${metrics.totalDiscrepancies} total discrepancies`}
          color="blue"
        />
        <MetricCard
          label="Resolved Before Discharge"
          value={`${metrics.resolvedBeforeDischargePercent}%`}
          sub={`${metrics.resolvedDiscrepancies} resolved / ${metrics.totalDiscrepancies} total`}
          color={metrics.resolvedBeforeDischargePercent >= 90 ? "green" : metrics.resolvedBeforeDischargePercent >= 70 ? "amber" : "red"}
        />
        <MetricCard
          label="Pending Reconciliations"
          value={metrics.pendingReconciliations}
          sub={`${metrics.inProgressReconciliations} in progress`}
          color={metrics.pendingReconciliations > 10 ? "red" : "green"}
        />
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div className="border rounded-lg p-4">
          <h4 className="font-semibold text-sm mb-3">Reconciliation Summary</h4>
          <div className="space-y-2">
            <div className="flex justify-between text-sm"><span>Total Reconciliations</span><span className="font-bold">{metrics.totalReconciliations}</span></div>
            <div className="flex justify-between text-sm"><span className="text-green-600">Completed</span><span className="font-bold text-green-600">{metrics.completedReconciliations}</span></div>
            <div className="flex justify-between text-sm"><span className="text-blue-600">In Progress</span><span className="font-bold text-blue-600">{metrics.inProgressReconciliations}</span></div>
            <div className="flex justify-between text-sm"><span className="text-gray-600">Pending</span><span className="font-bold text-gray-600">{metrics.pendingReconciliations}</span></div>
          </div>
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="font-semibold text-sm mb-3">Discrepancy Analysis</h4>
          <div className="space-y-2">
            <div className="flex justify-between text-sm"><span>Total Discrepancies</span><span className="font-bold">{metrics.totalDiscrepancies}</span></div>
            <div className="flex justify-between text-sm"><span className="text-green-600">Resolved</span><span className="font-bold text-green-600">{metrics.resolvedDiscrepancies}</span></div>
            <div className="flex justify-between text-sm"><span className="text-red-600">Unresolved</span><span className="font-bold text-red-600">{metrics.unresolvedDiscrepancies}</span></div>
            <div className="flex justify-between text-sm"><span>Avg per Admission</span><span className="font-bold">{metrics.avgDiscrepanciesPerAdmission}</span></div>
          </div>
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="font-semibold text-sm mb-3">Pharmacist Productivity</h4>
          {(metrics.pharmacistProductivity || []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No data</p>
          ) : (
            <div className="space-y-2">
              {(metrics.pharmacistProductivity || []).map((p: any, i: number) => (
                <div key={i} className="flex justify-between text-sm">
                  <span className="truncate mr-2">{p.pharmacist_name}</span>
                  <span className="font-bold">{p.reconciliations_done} <span className="text-xs text-muted-foreground font-normal">({p.completed} done)</span></span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MetricCard({ label, value, sub, color }: { label: string; value: any; sub: string; color: string }) {
  const colorMap: Record<string, string> = {
    green: "bg-green-50 border-green-200",
    amber: "bg-amber-50 border-amber-200",
    red: "bg-red-50 border-red-200",
    blue: "bg-blue-50 border-blue-200",
  };
  const textMap: Record<string, string> = {
    green: "text-green-700",
    amber: "text-amber-700",
    red: "text-red-700",
    blue: "text-blue-700",
  };
  return (
    <div className={`border rounded-lg p-4 ${colorMap[color] || ""}`}>
      <div className={`text-3xl font-bold ${textMap[color] || ""}`}>{value}</div>
      <div className="text-sm font-medium mt-1">{label}</div>
      <div className="text-xs text-muted-foreground mt-0.5">{sub}</div>
    </div>
  );
}
