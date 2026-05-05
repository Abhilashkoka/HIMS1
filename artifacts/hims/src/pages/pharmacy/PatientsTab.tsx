import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Plus, Search, Phone } from "lucide-react";
import { apiFetch, apiPost } from "./_shared";
export default function PatientsTab() {
  const [search, setSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [showAdd, setShowAdd] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: patients } = useQuery({ queryKey: ["pharm-patients", search], queryFn: () => apiFetch(`/pharmacy/patients?search=${search}`) });
  const { data: detail } = useQuery({ queryKey: ["pharm-patient-detail", selectedPatient?.id], queryFn: () => apiFetch(`/pharmacy/patients/${selectedPatient?.id}`), enabled: !!selectedPatient });

  const [form, setForm] = useState({ name: "", age: "", gender: "male", phone: "", email: "", blood_group: "", address: "" });

  const createMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/patients", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharm-patients"] }); setShowAdd(false); setForm({ name: "", age: "", gender: "male", phone: "", email: "", blood_group: "", address: "" }); toast({ title: "Patient added" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  void Phone;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="relative w-80">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="Search by name, phone, or MRN..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Patient</Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left px-4 py-2 font-medium">Name</th>
              <th className="text-left px-4 py-2 font-medium">MRN</th>
              <th className="text-left px-4 py-2 font-medium">Age/Gender</th>
              <th className="text-left px-4 py-2 font-medium">Phone</th>
              <th className="text-left px-4 py-2 font-medium">Blood Group</th>
              <th className="text-left px-4 py-2 font-medium">Allergies</th>
              <th className="text-left px-4 py-2 font-medium">Conditions</th>
            </tr>
          </thead>
          <tbody>
            {(patients || []).map((p: any) => (
              <tr key={p.id} onClick={() => setSelectedPatient(p)} className="border-t hover:bg-muted/30 cursor-pointer">
                <td className="px-4 py-2 font-medium">{p.name}</td>
                <td className="px-4 py-2 text-xs text-muted-foreground font-mono">{p.mrn || '-'}</td>
                <td className="px-4 py-2">{p.age ? `${p.age}y` : '-'} {p.gender || ''}</td>
                <td className="px-4 py-2">{p.phone || '-'}</td>
                <td className="px-4 py-2">{p.blood_group || '-'}</td>
                <td className="px-4 py-2 text-xs">{Array.isArray(p.known_allergies) && p.known_allergies.length > 0 ? <span className="text-red-600">{p.known_allergies.map((a: any) => a.class || a).join(', ')}</span> : <span className="text-muted-foreground">None</span>}</td>
                <td className="px-4 py-2 text-xs">{Array.isArray(p.chronic_conditions) && p.chronic_conditions.length > 0 ? p.chronic_conditions.join(', ') : '-'}</td>
              </tr>
            ))}
            {(patients || []).length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No patients found</td></tr>}
          </tbody>
        </table>
      </div>

      {selectedPatient && detail && (
        <Dialog open onOpenChange={() => setSelectedPatient(null)}>
          <DialogContent className="max-w-3xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{detail.name} {detail.mrn ? <span className="text-sm font-normal text-muted-foreground ml-2">{detail.mrn}</span> : ''}</DialogTitle>
            </DialogHeader>
            <div className="grid grid-cols-3 gap-4 text-sm">
              <div><span className="text-muted-foreground">Age:</span> {detail.age || '-'}</div>
              <div><span className="text-muted-foreground">Gender:</span> {detail.gender || '-'}</div>
              <div><span className="text-muted-foreground">Blood Group:</span> {detail.blood_group || '-'}</div>
              <div><span className="text-muted-foreground">Phone:</span> {detail.phone || '-'}</div>
              <div><span className="text-muted-foreground">Email:</span> {detail.email || '-'}</div>
              <div><span className="text-muted-foreground">HMIS Link:</span> {detail.patient_id ? 'Yes' : 'Walk-in'}</div>
            </div>

            {Array.isArray(detail.known_allergies) && detail.known_allergies.length > 0 && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3">
                <div className="font-medium text-red-700 text-sm">Known Allergies</div>
                {detail.known_allergies.map((a: any, i: number) => (
                  <div key={i} className="text-sm text-red-600 mt-1">{a.class} {a.specific_drugs?.length ? `(${a.specific_drugs.join(', ')})` : ''} - {a.severity} - {a.reaction}</div>
                ))}
              </div>
            )}

            {Array.isArray(detail.current_medications) && detail.current_medications.length > 0 && (
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                <div className="font-medium text-blue-700 text-sm">Current Medications</div>
                <div className="flex flex-wrap gap-2 mt-1">{detail.current_medications.map((m: any, i: number) => <span key={i} className="bg-blue-100 text-blue-700 text-xs px-2 py-1 rounded">{m.drug} ({m.frequency}) since {m.since}</span>)}</div>
              </div>
            )}

            <div>
              <h4 className="font-medium text-sm mb-2">Medication History</h4>
              {detail.medication_history?.length === 0 && <p className="text-sm text-muted-foreground">No dispensing history</p>}
              <div className="space-y-1 max-h-48 overflow-y-auto">
                {(detail.medication_history || []).map((h: any) => (
                  <div key={h.id} className="flex justify-between border rounded px-3 py-1.5 text-sm">
                    <span>{h.drug_name || h.drug_brand || 'Unknown'} x{h.qty}</span>
                    <span className="text-xs text-muted-foreground">{new Date(h.dispensed_date).toLocaleDateString()} | {h.dispensed_by || '-'}</span>
                  </div>
                ))}
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Pharmacy Patient</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Name *</Label><Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
            <div className="grid grid-cols-3 gap-2">
              <div><Label>Age</Label><Input type="number" value={form.age} onChange={e => setForm({ ...form, age: e.target.value })} /></div>
              <div><Label>Gender</Label>
                <select value={form.gender} onChange={e => setForm({ ...form, gender: e.target.value })} className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm">
                  <option value="male">Male</option><option value="female">Female</option><option value="other">Other</option>
                </select>
              </div>
              <div><Label>Blood Group</Label><Input value={form.blood_group} onChange={e => setForm({ ...form, blood_group: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Phone</Label><Input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></div>
              <div><Label>Email</Label><Input value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
            <Button onClick={() => createMut.mutate({ name: form.name, age: parseInt(form.age) || undefined, gender: form.gender, phone: form.phone || undefined, email: form.email || undefined, blood_group: form.blood_group || undefined })} disabled={!form.name}>Add Patient</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
