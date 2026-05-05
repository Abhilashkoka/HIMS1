import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { AlertTriangle, Plus, CheckCircle, XCircle, FileSpreadsheet, Pill, Pause, Ban, ArrowRight, Download } from "lucide-react";
import { apiFetch, apiPost, apiPatch, STATUS_COLORS, SEVERITY_COLORS, ROUTES, FREQUENCIES, StatCard } from "./_shared";
export default function PrescriptionsTab() {
  const [filter, setFilter] = useState("queue");
  const [selectedRx, setSelectedRx] = useState<any>(null);
  const [showNew, setShowNew] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: queue } = useQuery({ queryKey: ["pharm-rx-queue"], queryFn: () => apiFetch("/pharmacy/prescriptions/queue"), refetchInterval: 15000 });
  const { data: all } = useQuery({ queryKey: ["pharm-rx-all", filter], queryFn: () => apiFetch(`/pharmacy/prescriptions${filter !== 'queue' ? `?status=${filter}` : ''}`), enabled: filter !== 'queue' });
  const { data: rxStats } = useQuery({ queryKey: ["pharm-rx-stats"], queryFn: () => apiFetch("/pharmacy/prescriptions/stats/summary"), refetchInterval: 15000 });
  const { data: hmis } = useQuery({ queryKey: ["pharm-rx-hmis"], queryFn: () => apiFetch("/pharmacy/prescriptions/pending-hmis"), enabled: showImport });

  const list = filter === 'queue' ? (queue || []) : (all || []);

  const importMut = useMutation({
    mutationFn: (hmisId: number) => apiPost(`/pharmacy/prescriptions/import-hmis/${hmisId}`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharm-rx-queue"] }); qc.invalidateQueries({ queryKey: ["pharm-rx-hmis"] }); qc.invalidateQueries({ queryKey: ["pharm-rx-stats"] }); toast({ title: "Prescription imported" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex gap-2 flex-wrap">
          {[
            { id: "queue", label: "Active Queue" },
            { id: "received", label: "New" },
            { id: "verified", label: "Verified" },
            { id: "partially_dispensed", label: "Partial" },
            { id: "on_hold", label: "On Hold" },
            { id: "fully_dispensed", label: "Completed" },
            { id: "cancelled", label: "Cancelled" },
          ].map(f => (
            <button key={f.id} onClick={() => setFilter(f.id)} className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${filter === f.id ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}>{f.label}</button>
          ))}
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" className="text-amber-700 border-amber-300 hover:bg-amber-50" onClick={() => window.dispatchEvent(new CustomEvent('open-lasa-incident'))}><AlertTriangle className="h-4 w-4 mr-1" />Report LASA Incident</Button>
          <Button size="sm" variant="outline" onClick={() => setShowImport(true)}><Download className="h-4 w-4 mr-1" />Import from HMIS</Button>
          <Button size="sm" onClick={() => setShowNew(true)}><Plus className="h-4 w-4 mr-1" />New Prescription</Button>
        </div>
      </div>

      {rxStats && (
        <div className="flex gap-3 flex-wrap">
          <StatCard label="Pending" value={rxStats.pending_count} accent="text-blue-600" />
          <StatCard label="Verified" value={rxStats.verified_count} accent="text-green-600" />
          <StatCard label="Partial" value={rxStats.partial_count} accent="text-orange-600" />
          <StatCard label="On Hold" value={rxStats.on_hold_count} accent="text-yellow-600" />
          <StatCard label="Dispensed Today" value={rxStats.dispensed_today} />
          <StatCard label="Patients" value={rxStats.total_patients} />
        </div>
      )}

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left px-4 py-2 font-medium">Rx #</th>
              <th className="text-left px-4 py-2 font-medium">Patient</th>
              <th className="text-left px-4 py-2 font-medium">Doctor</th>
              <th className="text-left px-4 py-2 font-medium">Visit</th>
              <th className="text-left px-4 py-2 font-medium">Items</th>
              <th className="text-left px-4 py-2 font-medium">Status</th>
              <th className="text-left px-4 py-2 font-medium">Date</th>
            </tr>
          </thead>
          <tbody>
            {list.map((rx: any) => (
              <tr key={rx.id} onClick={() => setSelectedRx(rx)} className="border-t hover:bg-muted/30 cursor-pointer">
                <td className="px-4 py-2 font-mono text-xs">{rx.prescription_number}</td>
                <td className="px-4 py-2">
                  <div className="font-medium">{rx.patient_name}</div>
                  {rx.patient_phone && <div className="text-xs text-muted-foreground">{rx.patient_phone}</div>}
                </td>
                <td className="px-4 py-2 text-muted-foreground">{rx.doctor_name || '-'}</td>
                <td className="px-4 py-2"><span className="text-xs px-2 py-0.5 rounded bg-muted">{rx.visit_type}</span></td>
                <td className="px-4 py-2">
                  {rx.pending_items > 0 ? <span className="text-orange-600">{rx.pending_items}/{rx.item_count} pending</span> : <span>{rx.item_count} items</span>}
                </td>
                <td className="px-4 py-2"><span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[rx.status] || 'bg-muted'}`}>{rx.status.replace(/_/g, ' ')}</span></td>
                <td className="px-4 py-2 text-xs text-muted-foreground">{new Date(rx.created_at).toLocaleDateString()}</td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No prescriptions found</td></tr>}
          </tbody>
        </table>
      </div>

      {selectedRx && <PrescriptionDetailDialog rx={selectedRx} onClose={() => { setSelectedRx(null); qc.invalidateQueries({ queryKey: ["pharm-rx-queue"] }); qc.invalidateQueries({ queryKey: ["pharm-rx-all"] }); qc.invalidateQueries({ queryKey: ["pharm-rx-stats"] }); }} />}
      {showNew && <NewPrescriptionDialog onClose={() => { setShowNew(false); qc.invalidateQueries({ queryKey: ["pharm-rx-queue"] }); qc.invalidateQueries({ queryKey: ["pharm-rx-stats"] }); }} />}

      <Dialog open={showImport} onOpenChange={setShowImport}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Import Prescriptions from HMIS</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">Recent prescriptions from the doctor module not yet imported into pharmacy queue:</p>
          <div className="space-y-2 mt-2">
            {(hmis || []).length === 0 && <p className="text-sm text-muted-foreground text-center py-4">No pending HMIS prescriptions</p>}
            {(hmis || []).map((h: any) => (
              <div key={h.id} className="border rounded-lg p-3 flex items-center justify-between">
                <div>
                  <div className="font-medium">{h.patient_name} <span className="text-xs text-muted-foreground ml-1">{h.mrn}</span></div>
                  <div className="text-sm text-muted-foreground">Dr. {h.doctor_name || 'Unknown'} | {h.diagnosis || 'No diagnosis'}</div>
                  <div className="text-xs text-muted-foreground">{new Date(h.created_at).toLocaleString()} | {Array.isArray(h.medications) ? h.medications.length : 0} medications</div>
                </div>
                <Button size="sm" onClick={() => importMut.mutate(h.id)} disabled={importMut.isPending}><ArrowRight className="h-4 w-4 mr-1" />Import</Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PrescriptionDetailDialog({ rx, onClose }: { rx: any; onClose: () => void }) {
  const [detailTab, setDetailTab] = useState<"items" | "validate" | "history">("items");
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data: detail } = useQuery({ queryKey: ["pharm-rx-detail", rx.id], queryFn: () => apiFetch(`/pharmacy/prescriptions/${rx.id}`) });
  const { data: validation, refetch: revalidate } = useQuery({ queryKey: ["pharm-rx-validate", rx.id], queryFn: () => apiPost(`/pharmacy/prescriptions/${rx.id}/validate`, {}), enabled: false });
  const { data: medHistory } = useQuery({ queryKey: ["pharm-patient-hist", rx.patient_id], queryFn: () => apiFetch(`/pharmacy/patients/${rx.patient_id}/medication-history`), enabled: detailTab === "history" });

  const statusMut = useMutation({
    mutationFn: (data: any) => apiPatch(`/pharmacy/prescriptions/${rx.id}/status`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharm-rx-detail", rx.id] }); toast({ title: "Status updated" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const dispenseMut = useMutation({
    mutationFn: (data: any) => apiPost(`/pharmacy/prescriptions/${rx.id}/dispense`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharm-rx-detail", rx.id] }); toast({ title: "Items dispensed" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const items = detail?.items || [];
  const allergies = Array.isArray(detail?.known_allergies) ? detail.known_allergies : [];
  const currentMeds = Array.isArray(detail?.current_medications) ? detail.current_medications : [];

  const handleDispenseAll = () => {
    const pending = items.filter((i: any) => i.status === 'pending' || i.status === 'partially_dispensed');
    if (!pending.length) { toast({ title: "No items to dispense" }); return; }
    dispenseMut.mutate({ items: pending.map((i: any) => ({ item_id: i.id, qty_dispensed: i.qty_pending || i.total_qty_prescribed })), dispensed_by: "pharmacist" });
  };

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <span className="font-mono">{rx.prescription_number}</span>
            <span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[detail?.status || rx.status] || 'bg-muted'}`}>{(detail?.status || rx.status).replace(/_/g, ' ')}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-3 gap-4 text-sm border-b pb-4">
          <div>
            <div className="text-muted-foreground text-xs">Patient</div>
            <div className="font-medium">{detail?.patient_name || rx.patient_name}</div>
            <div className="text-xs text-muted-foreground">{detail?.patient_age ? `${detail.patient_age}y ${detail.patient_gender}` : ''} {detail?.patient_blood_group ? `| ${detail.patient_blood_group}` : ''}</div>
          </div>
          <div>
            <div className="text-muted-foreground text-xs">Doctor</div>
            <div>{detail?.doctor_name || rx.doctor_name || '-'}</div>
            <div className="text-xs text-muted-foreground">{detail?.doctor_reg_number || ''}</div>
          </div>
          <div>
            <div className="text-muted-foreground text-xs">Visit</div>
            <div>{detail?.visit_type || rx.visit_type} | {detail?.prescription_source || 'digital'}</div>
            <div className="text-xs text-muted-foreground">{new Date(rx.created_at).toLocaleString()}</div>
          </div>
        </div>

        {allergies.length > 0 && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3">
            <div className="font-medium text-red-700 text-sm flex items-center gap-1"><AlertTriangle className="h-4 w-4" /> Known Allergies</div>
            <div className="text-xs text-red-600 mt-1">{allergies.map((a: any, i: number) => <span key={i} className="mr-3">{a.class}{a.specific_drugs?.length ? ` (${a.specific_drugs.join(', ')})` : ''} - {a.reaction}</span>)}</div>
          </div>
        )}

        {currentMeds.length > 0 && (
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
            <div className="font-medium text-blue-700 text-sm">Current Medications</div>
            <div className="text-xs text-blue-600 mt-1 flex flex-wrap gap-2">{currentMeds.map((m: any, i: number) => <span key={i} className="bg-blue-100 px-2 py-0.5 rounded">{m.drug} ({m.frequency})</span>)}</div>
          </div>
        )}

        <div className="flex gap-1 border-b">
          {[
            { id: "items" as const, label: "Items & Dispensing" },
            { id: "validate" as const, label: "Validation Checks" },
            { id: "history" as const, label: "Patient History" },
          ].map(t => (
            <button key={t.id} onClick={() => { setDetailTab(t.id); if (t.id === 'validate') revalidate(); }}
              className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${detailTab === t.id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>{t.label}</button>
          ))}
        </div>

        {detailTab === "items" && (
          <div className="space-y-3">
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className="text-left px-3 py-2 font-medium">Drug</th>
                  <th className="text-left px-3 py-2 font-medium">Dose</th>
                  <th className="text-left px-3 py-2 font-medium">Freq</th>
                  <th className="text-left px-3 py-2 font-medium">Duration</th>
                  <th className="text-left px-3 py-2 font-medium">Qty</th>
                  <th className="text-left px-3 py-2 font-medium">Dispensed</th>
                  <th className="text-left px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item: any) => (
                  <tr key={item.id} className="border-t">
                    <td className="px-3 py-2">
                      <div className="font-medium">{item.brand_name}</div>
                      <div className="text-xs text-muted-foreground">{item.generic_name} {item.strength}</div>
                      {item.instructions && <div className="text-xs text-blue-600 mt-0.5">{item.instructions}</div>}
                      {item.substituted_drug_id && <div className="text-xs text-orange-600 mt-0.5">Substituted: {item.substitution_reason}</div>}
                    </td>
                    <td className="px-3 py-2">{item.dose_quantity} {item.dose_unit}</td>
                    <td className="px-3 py-2">{item.frequency}</td>
                    <td className="px-3 py-2">{item.duration_days ? `${item.duration_days}d` : '-'}</td>
                    <td className="px-3 py-2">{item.total_qty_prescribed}</td>
                    <td className="px-3 py-2">
                      <span className={item.qty_dispensed > 0 ? 'text-green-600 font-medium' : ''}>{item.qty_dispensed}</span>
                      {item.qty_pending > 0 && <span className="text-orange-600 text-xs ml-1">({item.qty_pending} pending)</span>}
                    </td>
                    <td className="px-3 py-2"><span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[item.status] || 'bg-muted'}`}>{item.status.replace(/_/g, ' ')}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="flex gap-2 justify-end pt-2 border-t">
              {(detail?.status === 'received') && (
                <Button size="sm" variant="outline" onClick={() => statusMut.mutate({ status: "verified", verified_by: "pharmacist" })}><CheckCircle className="h-4 w-4 mr-1" />Verify</Button>
              )}
              {detail?.status === 'verified' && (
                <Button size="sm" variant="default" onClick={async () => {
                  try {
                    await apiPost("/pharmacy/dispensing/orders", { prescription_id: detail.id });
                    toast({ title: "Sent to dispensing counter" });
                    qc.invalidateQueries({ queryKey: ["disp-orders"] });
                    qc.invalidateQueries({ queryKey: ["disp-stats"] });
                  } catch (e: any) { toast({ title: e.message || "Failed", variant: "destructive" }); }
                }}><FileSpreadsheet className="h-4 w-4 mr-1" />Send to Dispensing</Button>
              )}
              {['verified', 'partially_dispensed'].includes(detail?.status) && (
                <Button size="sm" onClick={handleDispenseAll}><Pill className="h-4 w-4 mr-1" />Dispense All Pending</Button>
              )}
              {!['on_hold', 'cancelled', 'fully_dispensed'].includes(detail?.status) && (
                <>
                  <Button size="sm" variant="outline" onClick={() => statusMut.mutate({ status: "on_hold", hold_reason: "Drug unavailable" })}><Pause className="h-4 w-4 mr-1" />Hold</Button>
                  <Button size="sm" variant="destructive" onClick={() => statusMut.mutate({ status: "cancelled" })}><Ban className="h-4 w-4 mr-1" />Cancel</Button>
                </>
              )}
              {detail?.status === 'on_hold' && (
                <Button size="sm" onClick={() => statusMut.mutate({ status: "received" })}><ArrowRight className="h-4 w-4 mr-1" />Resume</Button>
              )}
            </div>
          </div>
        )}

        {detailTab === "validate" && (
          <div className="space-y-3">
            {!validation && <Button size="sm" onClick={() => revalidate()}>Run Validation Checks</Button>}
            {validation && (
              <>
                <div className="flex gap-3">
                  <StatCard label="Warnings" value={validation.total_warnings} accent={validation.has_blocking_warnings ? 'text-red-600' : ''} />
                  <StatCard label="Blocking" value={validation.has_blocking_warnings ? 'Yes' : 'No'} accent={validation.has_blocking_warnings ? 'text-red-600' : 'text-green-600'} />
                </div>
                {validation.warnings.length === 0 && <div className="text-center py-6 text-green-600 font-medium"><CheckCircle className="h-8 w-8 mx-auto mb-2" />All checks passed. Safe to dispense.</div>}
                <div className="space-y-2">
                  {validation.warnings.map((w: any, i: number) => (
                    <div key={i} className={`border rounded-lg p-3 ${w.severity === 'severe' || w.severity === 'contraindicated' ? 'border-red-300 bg-red-50' : w.severity === 'moderate' ? 'border-amber-300 bg-amber-50' : 'border-blue-200 bg-blue-50'}`}>
                      <div className="flex items-center gap-2 mb-1">
                        <span className={`text-xs font-medium px-2 py-0.5 rounded ${SEVERITY_COLORS[w.severity] || 'bg-muted'}`}>{w.severity}</span>
                        <span className="text-xs font-medium px-2 py-0.5 rounded bg-muted">{w.type.replace(/_/g, ' ')}</span>
                        <span className="font-medium text-sm">{w.drug}</span>
                      </div>
                      <p className="text-sm">{w.message}</p>
                      {w.management && <p className="text-xs text-muted-foreground mt-1">Management: {w.management}</p>}
                      {w.alternatives?.length > 0 && (
                        <div className="text-xs mt-1">Alternatives: {w.alternatives.map((a: any) => `${a.brand_name} (${a.generic_name} ${a.strength})`).join(', ')}</div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {detailTab === "history" && (
          <div className="space-y-2">
            <h4 className="text-sm font-medium">Medication History (last 6 months)</h4>
            {(medHistory || []).length === 0 && <p className="text-sm text-muted-foreground text-center py-4">No dispensing history</p>}
            <div className="space-y-1">
              {(medHistory || []).map((h: any) => (
                <div key={h.id} className="flex items-center justify-between border rounded px-3 py-2 text-sm">
                  <div>
                    <span className="font-medium">{h.drug_name || h.drug_brand || 'Unknown'}</span>
                    <span className="text-muted-foreground ml-2">x{h.qty}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">{new Date(h.dispensed_date).toLocaleDateString()} | {h.dispensed_by || '-'}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function NewPrescriptionDialog({ onClose }: { onClose: () => void }) {
  const [patientSearch, setPatientSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [showNewPatient, setShowNewPatient] = useState(false);
  const [newPatient, setNewPatient] = useState({ name: "", age: "", gender: "male", phone: "" });
  const [doctorName, setDoctorName] = useState("");
  const [visitType, setVisitType] = useState("walkin");
  const [rxItems, setRxItems] = useState<any[]>([{ brand_name: "", generic_name: "", strength: "", frequency: "", duration_days: "", total_qty_prescribed: "", route: "oral", instructions: "", drug_master_id: null }]);
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data: drugs } = useQuery({ queryKey: ["pharm-drugs-list"], queryFn: () => apiFetch("/pharmacy/drugs") });
  const { data: patients } = useQuery({ queryKey: ["pharm-patient-search", patientSearch], queryFn: () => apiFetch(`/pharmacy/patients?search=${patientSearch}`), enabled: patientSearch.length >= 2 });

  const createPatientMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/patients", data),
    onSuccess: (p) => { setSelectedPatient(p); setShowNewPatient(false); toast({ title: "Patient registered" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const createRxMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/prescriptions", data),
    onSuccess: () => { toast({ title: "Prescription created" }); onClose(); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const addItem = () => setRxItems([...rxItems, { brand_name: "", generic_name: "", strength: "", frequency: "", duration_days: "", total_qty_prescribed: "", route: "oral", instructions: "", drug_master_id: null }]);
  const removeItem = (idx: number) => { if (rxItems.length > 1) setRxItems(rxItems.filter((_, i) => i !== idx)); };
  const updateItem = (idx: number, field: string, val: any) => {
    const n = [...rxItems];
    n[idx] = { ...n[idx], [field]: val };
    if (field === 'drug_master_id' && val) {
      const drug = (drugs || []).find((d: any) => d.id === parseInt(val));
      if (drug) { n[idx].brand_name = drug.brand_name; n[idx].generic_name = drug.generic_name; n[idx].strength = drug.strength || ''; n[idx].dosage_form = drug.dosage_form || ''; }
    }
    setRxItems(n);
  };

  void qc;

  const handleSubmit = () => {
    if (!selectedPatient) { toast({ title: "Select a patient", variant: "destructive" }); return; }
    const validItems = rxItems.filter(i => i.brand_name && i.generic_name);
    if (!validItems.length) { toast({ title: "Add at least one drug", variant: "destructive" }); return; }
    createRxMut.mutate({
      patient_id: selectedPatient.id,
      visit_type: visitType,
      doctor_name: doctorName || undefined,
      prescription_source: "paper",
      items: validItems.map(i => ({ ...i, duration_days: parseInt(i.duration_days) || undefined, total_qty_prescribed: parseInt(i.total_qty_prescribed) || 0, drug_master_id: i.drug_master_id ? parseInt(i.drug_master_id) : undefined })),
    });
  };

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>New Prescription</DialogTitle></DialogHeader>

        {!selectedPatient ? (
          <div className="space-y-3">
            <Label>Search Patient (name, phone, or MRN)</Label>
            <div className="flex gap-2">
              <Input value={patientSearch} onChange={e => setPatientSearch(e.target.value)} placeholder="Search patient..." />
              <Button variant="outline" onClick={() => setShowNewPatient(true)}><Plus className="h-4 w-4 mr-1" />Walk-in</Button>
            </div>
            {patients && patients.length > 0 && (
              <div className="border rounded-lg max-h-40 overflow-y-auto">
                {patients.map((p: any) => (
                  <div key={p.id} onClick={() => setSelectedPatient(p)} className="px-3 py-2 hover:bg-muted cursor-pointer border-b last:border-0 flex justify-between">
                    <span className="font-medium">{p.name} {p.mrn ? <span className="text-xs text-muted-foreground ml-1">{p.mrn}</span> : ''}</span>
                    <span className="text-sm text-muted-foreground">{p.phone}</span>
                  </div>
                ))}
              </div>
            )}
            {showNewPatient && (
              <div className="border rounded-lg p-3 space-y-2 bg-muted/30">
                <h4 className="font-medium text-sm">Quick Registration</h4>
                <div className="grid grid-cols-4 gap-2">
                  <Input placeholder="Name *" value={newPatient.name} onChange={e => setNewPatient({ ...newPatient, name: e.target.value })} />
                  <Input placeholder="Phone" value={newPatient.phone} onChange={e => setNewPatient({ ...newPatient, phone: e.target.value })} />
                  <Input placeholder="Age" type="number" value={newPatient.age} onChange={e => setNewPatient({ ...newPatient, age: e.target.value })} />
                  <select value={newPatient.gender} onChange={e => setNewPatient({ ...newPatient, gender: e.target.value })} className="h-10 rounded-md border border-input bg-background px-3 text-sm">
                    <option value="male">Male</option><option value="female">Female</option><option value="other">Other</option>
                  </select>
                </div>
                <Button size="sm" onClick={() => createPatientMut.mutate({ name: newPatient.name, age: parseInt(newPatient.age) || undefined, gender: newPatient.gender, phone: newPatient.phone || undefined })} disabled={!newPatient.name}>Register</Button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <div className="font-medium">{selectedPatient.name} {selectedPatient.mrn ? <span className="text-xs text-muted-foreground">{selectedPatient.mrn}</span> : ''}</div>
                <div className="text-xs text-muted-foreground">{selectedPatient.age ? `${selectedPatient.age}y` : ''} {selectedPatient.gender || ''} {selectedPatient.phone ? `| ${selectedPatient.phone}` : ''}</div>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setSelectedPatient(null)}>Change Patient</Button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Doctor Name</Label>
                <Input value={doctorName} onChange={e => setDoctorName(e.target.value)} placeholder="Dr." />
              </div>
              <div>
                <Label>Visit Type</Label>
                <select value={visitType} onChange={e => setVisitType(e.target.value)} className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm">
                  <option value="walkin">Walk-in</option><option value="OPD">OPD</option><option value="IPD">IPD</option><option value="teleconsult">Teleconsult</option>
                </select>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="font-medium text-sm">Prescription Items</h4>
                <Button variant="outline" size="sm" onClick={addItem}><Plus className="h-3 w-3 mr-1" />Add Drug</Button>
              </div>
              {rxItems.map((item, idx) => (
                <div key={idx} className="border rounded-lg p-3 space-y-2 relative">
                  {rxItems.length > 1 && <button onClick={() => removeItem(idx)} className="absolute top-2 right-2 text-red-400 hover:text-red-600"><XCircle className="h-4 w-4" /></button>}
                  <div className="grid grid-cols-4 gap-2">
                    <div className="col-span-2">
                      <Label className="text-xs">Drug</Label>
                      <select value={item.drug_master_id || ''} onChange={e => updateItem(idx, 'drug_master_id', e.target.value)}
                        className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                        <option value="">-- Select from database --</option>
                        {(drugs || []).map((d: any) => <option key={d.id} value={d.id}>{d.brand_name} ({d.generic_name} {d.strength || ''})</option>)}
                      </select>
                    </div>
                    <div><Label className="text-xs">Brand</Label><Input className="h-9" value={item.brand_name} onChange={e => updateItem(idx, 'brand_name', e.target.value)} /></div>
                    <div><Label className="text-xs">Generic</Label><Input className="h-9" value={item.generic_name} onChange={e => updateItem(idx, 'generic_name', e.target.value)} /></div>
                  </div>
                  <div className="grid grid-cols-5 gap-2">
                    <div><Label className="text-xs">Strength</Label><Input className="h-9" value={item.strength} onChange={e => updateItem(idx, 'strength', e.target.value)} /></div>
                    <div><Label className="text-xs">Frequency</Label>
                      <select value={item.frequency} onChange={e => updateItem(idx, 'frequency', e.target.value)} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                        <option value="">-</option>{FREQUENCIES.map(f => <option key={f} value={f}>{f}</option>)}
                      </select>
                    </div>
                    <div><Label className="text-xs">Days</Label><Input className="h-9" type="number" value={item.duration_days} onChange={e => updateItem(idx, 'duration_days', e.target.value)} /></div>
                    <div><Label className="text-xs">Total Qty</Label><Input className="h-9" type="number" value={item.total_qty_prescribed} onChange={e => updateItem(idx, 'total_qty_prescribed', e.target.value)} /></div>
                    <div><Label className="text-xs">Route</Label>
                      <select value={item.route} onChange={e => updateItem(idx, 'route', e.target.value)} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                        {ROUTES.map(r => <option key={r} value={r}>{r}</option>)}
                      </select>
                    </div>
                  </div>
                  <Input placeholder="Instructions (e.g. after food)" value={item.instructions || ''} onChange={e => updateItem(idx, 'instructions', e.target.value)} />
                </div>
              ))}
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button onClick={handleSubmit} disabled={createRxMut.isPending}>{createRxMut.isPending ? 'Creating...' : 'Create Prescription'}</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
