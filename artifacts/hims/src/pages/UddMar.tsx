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
  ClipboardList, CheckCircle, XCircle, Clock, Pause, Ban, ChevronLeft, ChevronRight
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); };

const STATUS_ICONS: Record<string, { icon: any; color: string; bg: string; label: string }> = {
  given: { icon: CheckCircle, color: "text-green-600", bg: "bg-green-100", label: "Given" },
  administered: { icon: CheckCircle, color: "text-green-600", bg: "bg-green-100", label: "Given" },
  missed: { icon: XCircle, color: "text-red-600", bg: "bg-red-100", label: "Missed" },
  held: { icon: Pause, color: "text-yellow-600", bg: "bg-yellow-100", label: "Held" },
  refused: { icon: Ban, color: "text-orange-600", bg: "bg-orange-100", label: "Refused" },
  upcoming: { icon: Clock, color: "text-gray-400", bg: "bg-gray-100", label: "Upcoming" },
  scheduled: { icon: Clock, color: "text-gray-400", bg: "bg-gray-100", label: "Scheduled" },
};

const TIME_SLOTS = ["06:00", "08:00", "10:00", "12:00", "14:00", "16:00", "18:00", "20:00", "22:00", "00:00", "02:00", "04:00"];

interface Props {
  admissionId?: number;
  patientId?: number;
}

export default function UddMar({ admissionId, patientId }: Props) {
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split("T")[0]);
  const [showAdmin, setShowAdmin] = useState<any>(null);
  const [adminForm, setAdminForm] = useState({ status: "given", site: "", reason: "", notes: "", administeredByName: "" });
  const [selectedWard, setSelectedWard] = useState("");
  const [selectedPatient, setSelectedPatient] = useState(admissionId?.toString() || "");
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: wards } = useQuery({ queryKey: ["udd-wards"], queryFn: () => apiFetch("/pharmacy/udd/wards"), enabled: !admissionId });
  const { data: wardPatients } = useQuery({
    queryKey: ["udd-ward-patients", selectedWard],
    queryFn: () => apiFetch(`/pharmacy/udd/ward-patients?wardId=${selectedWard}`),
    enabled: !!selectedWard && !admissionId,
  });

  const queryAdmission = admissionId || (selectedPatient ? parseInt(selectedPatient) : undefined);
  const selectedPatientData = (wardPatients || []).find((p: any) => String(p.admission_id) === selectedPatient);
  const resolvedPatientId = patientId || selectedPatientData?.patient_id || null;
  const { data: marGrid } = useQuery({
    queryKey: ["udd-mar-grid", queryAdmission, selectedDate],
    queryFn: () => apiFetch(`/pharmacy/udd/mar/grid?admissionId=${queryAdmission}&date=${selectedDate}`),
    enabled: !!queryAdmission,
  });

  const adminMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/udd/mar", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["udd-mar-grid"] }); toast({ title: "Administration recorded" }); setShowAdmin(null); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const navigateDate = (offset: number) => {
    const d = new Date(selectedDate);
    d.setDate(d.getDate() + offset);
    setSelectedDate(d.toISOString().split("T")[0]);
  };

  const medications = marGrid?.medications || [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold flex items-center gap-2">
          <ClipboardList className="h-5 w-5" /> Medication Administration Record (MAR)
        </h3>
        <div className="flex items-center gap-2">
          {!admissionId && (
            <>
              <Select value={selectedWard} onValueChange={v => { setSelectedWard(v); setSelectedPatient(""); }}>
                <SelectTrigger className="w-[160px] h-8 text-sm"><SelectValue placeholder="Select ward" /></SelectTrigger>
                <SelectContent>{(wards || []).map((w: any) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}</SelectContent>
              </Select>
              {wardPatients && (
                <Select value={selectedPatient} onValueChange={setSelectedPatient}>
                  <SelectTrigger className="w-[200px] h-8 text-sm"><SelectValue placeholder="Select patient" /></SelectTrigger>
                  <SelectContent>{wardPatients.map((p: any) => <SelectItem key={p.admission_id} value={String(p.admission_id)}>Bed {p.bed_number} - {p.patient_name}</SelectItem>)}</SelectContent>
                </Select>
              )}
            </>
          )}
          <div className="flex items-center gap-1 border rounded-lg px-1">
            <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => navigateDate(-1)}><ChevronLeft className="h-4 w-4" /></Button>
            <Input type="date" className="w-[140px] h-7 text-sm border-0" value={selectedDate} onChange={e => setSelectedDate(e.target.value)} />
            <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => navigateDate(1)}><ChevronRight className="h-4 w-4" /></Button>
          </div>
        </div>
      </div>

      <div className="flex gap-3 text-xs">
        {Object.entries(STATUS_ICONS).filter(([k]) => !["administered", "scheduled"].includes(k)).map(([key, val]) => {
          const Icon = val.icon;
          return (
            <div key={key} className="flex items-center gap-1">
              <div className={`w-5 h-5 rounded flex items-center justify-center ${val.bg}`}><Icon className={`h-3 w-3 ${val.color}`} /></div>
              <span>{val.label}</span>
            </div>
          );
        })}
      </div>

      {!queryAdmission ? (
        <div className="text-center py-16 text-muted-foreground border rounded-lg bg-muted/20">
          <ClipboardList className="h-10 w-10 mx-auto mb-3 opacity-40" />
          <p className="font-medium">Select a patient to view MAR</p>
        </div>
      ) : medications.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground border rounded-lg bg-muted/20">
          <ClipboardList className="h-10 w-10 mx-auto mb-3 opacity-40" />
          <p className="font-medium">No medications scheduled for this date</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left px-3 py-2 font-medium min-w-[200px] sticky left-0 bg-muted/50">Medication</th>
                {TIME_SLOTS.map(t => (
                  <th key={t} className="text-center px-2 py-2 font-medium text-xs min-w-[60px]">{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {medications.map((med: any) => (
                <tr key={med.orderId} className="border-t hover:bg-muted/10">
                  <td className="px-3 py-2 sticky left-0 bg-background">
                    <div className="font-medium text-xs">{med.drugName}</div>
                    <div className="text-[10px] text-muted-foreground">{med.dose} {med.route} | {med.frequency}</div>
                    {med.instructions && <div className="text-[10px] text-blue-600">{med.instructions}</div>}
                  </td>
                  {TIME_SLOTS.map(slot => {
                    const timeEntry = med.times?.find((t: any) => t.scheduledTime?.startsWith(slot));
                    if (!timeEntry) return <td key={slot} className="px-2 py-2 text-center"><span className="text-muted-foreground/20">-</span></td>;

                    const statusKey = timeEntry.marStatus || "upcoming";
                    const si = STATUS_ICONS[statusKey] || STATUS_ICONS.upcoming;
                    const Icon = si.icon;

                    return (
                      <td key={slot} className="px-2 py-2 text-center">
                        <button
                          className={`w-7 h-7 rounded flex items-center justify-center mx-auto transition-all hover:ring-2 hover:ring-primary/30 ${si.bg}`}
                          title={`${si.label}${timeEntry.administeredByName ? ` by ${timeEntry.administeredByName}` : ''}`}
                          onClick={() => {
                            if (statusKey === "upcoming" || statusKey === "scheduled") {
                              setShowAdmin({
                                scheduleId: timeEntry.scheduleId,
                                orderId: med.orderId,
                                drugName: med.drugName,
                                dose: med.dose,
                                route: med.route,
                                scheduledTime: slot,
                              });
                              setAdminForm({ status: "given", site: "", reason: "", notes: "", administeredByName: "" });
                            }
                          }}
                        >
                          <Icon className={`h-3.5 w-3.5 ${si.color}`} />
                        </button>
                        {timeEntry.administeredAt && (
                          <div className="text-[9px] text-muted-foreground mt-0.5">
                            {new Date(timeEntry.administeredAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showAdmin && (
        <Dialog open onOpenChange={() => setShowAdmin(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Record Administration</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="bg-muted/50 rounded p-3">
                <div className="font-medium">{showAdmin.drugName}</div>
                <div className="text-sm text-muted-foreground">{showAdmin.dose} {showAdmin.route} at {showAdmin.scheduledTime}</div>
              </div>

              <div className="space-y-1">
                <Label className="text-sm">Status *</Label>
                <Select value={adminForm.status} onValueChange={v => setAdminForm(f => ({ ...f, status: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="given">Given</SelectItem>
                    <SelectItem value="missed">Missed</SelectItem>
                    <SelectItem value="held">Held</SelectItem>
                    <SelectItem value="refused">Refused</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {adminForm.status === "given" && (
                <div className="space-y-1">
                  <Label className="text-sm">Administration Site</Label>
                  <Input placeholder="e.g. Left arm, Right deltoid" value={adminForm.site} onChange={e => setAdminForm(f => ({ ...f, site: e.target.value }))} />
                </div>
              )}

              {["missed", "held", "refused"].includes(adminForm.status) && (
                <div className="space-y-1">
                  <Label className="text-sm">Reason *</Label>
                  <Textarea placeholder={`Reason for ${adminForm.status} dose...`} value={adminForm.reason} onChange={e => setAdminForm(f => ({ ...f, reason: e.target.value }))} />
                </div>
              )}

              <div className="space-y-1">
                <Label className="text-sm">Administered By</Label>
                <Input placeholder="Nurse name" value={adminForm.administeredByName} onChange={e => setAdminForm(f => ({ ...f, administeredByName: e.target.value }))} />
              </div>

              <div className="space-y-1">
                <Label className="text-sm">Notes</Label>
                <Textarea placeholder="Additional notes..." value={adminForm.notes} onChange={e => setAdminForm(f => ({ ...f, notes: e.target.value }))} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowAdmin(null)}>Cancel</Button>
              <Button disabled={adminMut.isPending || !resolvedPatientId || (["missed", "held", "refused"].includes(adminForm.status) && !adminForm.reason.trim())}
                onClick={() => adminMut.mutate({
                  scheduleId: showAdmin.scheduleId,
                  orderId: showAdmin.orderId,
                  admissionId: queryAdmission,
                  patientId: resolvedPatientId,
                  drugName: showAdmin.drugName,
                  dose: showAdmin.dose,
                  route: showAdmin.route,
                  scheduledDate: selectedDate,
                  scheduledTime: showAdmin.scheduledTime,
                  status: adminForm.status,
                  site: adminForm.site || undefined,
                  missedReason: adminForm.status === "missed" ? adminForm.reason : undefined,
                  heldReason: adminForm.status === "held" ? adminForm.reason : undefined,
                  refusedReason: adminForm.status === "refused" ? adminForm.reason : undefined,
                  notes: adminForm.notes || undefined,
                  administeredByName: adminForm.administeredByName || undefined,
                })}>
                Record
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
