import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const API = "/api";
const getToken = () => localStorage.getItem("hims_access_token") || "";
const apiFetch = async (url: string, opts?: any) => {
  const r = await authFetch(`${API}${url}`, { ...opts, headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}`, ...opts?.headers } });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
};

const conditionColor: Record<string, string> = {
  stable: "bg-emerald-100 text-emerald-800", improving: "bg-blue-100 text-blue-800",
  guarded: "bg-amber-100 text-amber-800", critical: "bg-red-100 text-red-800",
  deteriorating: "bg-red-200 text-red-900",
};

const handoverStatusColor: Record<string, string> = {
  initiated: "bg-gray-100 text-gray-800", in_progress: "bg-amber-100 text-amber-800",
  completed: "bg-emerald-100 text-emerald-800", overdue: "bg-red-100 text-red-800",
};

export default function HandoverTab() {
  const [subView, setSubView] = useState("dashboard");
  return (
    <Tabs value={subView} onValueChange={setSubView}>
      <TabsList className="mb-4">
        <TabsTrigger value="dashboard">Dashboard</TabsTrigger>
        <TabsTrigger value="handovers">Handover List</TabsTrigger>
        <TabsTrigger value="new">New Handover</TabsTrigger>
        <TabsTrigger value="ews">EWS Calculator</TabsTrigger>
      </TabsList>
      <TabsContent value="dashboard"><HandoverDashboard /></TabsContent>
      <TabsContent value="handovers"><HandoverList /></TabsContent>
      <TabsContent value="new"><NewHandover /></TabsContent>
      <TabsContent value="ews"><EWSCalculator /></TabsContent>
    </Tabs>
  );
}

function HandoverDashboard() {
  const [data, setData] = useState<any>(null);
  const load = () => apiFetch("/roster/handovers/dashboard/summary").then(setData).catch(() => {});
  useEffect(() => { load(); }, []);

  if (!data) return <p className="text-sm text-gray-500">Loading...</p>;
  const s = data.summary;

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <h3 className="text-lg font-semibold">Handover Dashboard -- {data.date}</h3>
        <Button variant="outline" size="sm" onClick={load}>Refresh</Button>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { label: "Total", value: s.total, color: "text-gray-800" },
          { label: "Completed", value: s.completed, color: "text-emerald-700" },
          { label: "In Progress", value: s.inProgress, color: "text-amber-700" },
          { label: "Overdue", value: s.overdue, color: "text-red-700" },
        ].map(c => (
          <Card key={c.label}><CardContent className="p-4 text-center">
            <p className={`text-2xl font-bold ${c.color}`}>{c.value}</p>
            <p className="text-xs text-gray-500 mt-1">{c.label}</p>
          </CardContent></Card>
        ))}
      </div>

      {data.pendingHandovers.length > 0 && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm">Pending Handovers</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-2">{data.pendingHandovers.map((h: any) => (
              <div key={h.id} className="flex justify-between items-center text-sm border rounded p-2">
                <div>
                  <span className="font-medium">{h.outgoing_nurse_name}</span>
                  <span className="text-xs text-gray-500 ml-2">Ward {h.ward_id || '--'}, {h.total_patients} patients</span>
                </div>
                <Badge className={`text-[10px] ${handoverStatusColor[h.status] || ''}`}>{h.status}</Badge>
              </div>
            ))}</div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function HandoverList() {
  const [handovers, setHandovers] = useState<any[]>([]);
  const [date, setDate] = useState(new Date().toISOString().split('T')[0]);
  const [selected, setSelected] = useState<any>(null);

  const load = () => apiFetch(`/roster/handovers?date=${date}`).then(d => setHandovers(d.handovers || [])).catch(() => {});
  useEffect(() => { load(); }, [date]);

  const loadDetail = async (id: number) => {
    const data = await apiFetch(`/roster/handovers/${id}`);
    setSelected(data);
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-3 items-end">
        <div><Label>Date</Label><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
        <Button variant="outline" size="sm" onClick={load}>Refresh</Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="border rounded-lg overflow-auto max-h-[500px]">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 sticky top-0"><tr>
              <th className="text-left p-2">Outgoing</th><th className="text-left p-2">Incoming</th>
              <th className="text-left p-2">Patients</th><th className="text-left p-2">Status</th>
            </tr></thead>
            <tbody>{handovers.map(h => (
              <tr key={h.id} className={`border-t hover:bg-gray-50 cursor-pointer ${selected?.id === h.id ? 'bg-blue-50' : ''}`} onClick={() => loadDetail(h.id)}>
                <td className="p-2">{h.outgoing_nurse_name}</td>
                <td className="p-2">{h.incoming_nurse_name || '--'}</td>
                <td className="p-2 text-center">{h.total_patients}</td>
                <td className="p-2"><Badge className={`text-[10px] ${handoverStatusColor[h.status] || ''}`}>{h.status}</Badge></td>
              </tr>
            ))}</tbody>
          </table>
          {handovers.length === 0 && <p className="text-center text-sm text-gray-400 py-8">No handovers for this date</p>}
        </div>

        {selected && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex justify-between items-center">
                <span>Handover #{selected.id}</span>
                <Badge className={`text-[10px] ${handoverStatusColor[selected.status] || ''}`}>{selected.status}</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="text-sm space-y-3">
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div><span className="text-gray-500">Outgoing:</span> {selected.outgoing_nurse_name}</div>
                <div><span className="text-gray-500">Incoming:</span> {selected.incoming_nurse_name || 'Pending'}</div>
                <div><span className="text-gray-500">Med Cart:</span> {selected.medication_cart_checked ? 'Checked' : 'Not checked'}</div>
                <div><span className="text-gray-500">Crash Cart:</span> {selected.crash_cart_checked ? 'Checked' : 'Not checked'}</div>
              </div>

              {(() => {
                let entries: any[] = [];
                try { entries = typeof selected.patient_handover_entries === 'string' ? JSON.parse(selected.patient_handover_entries) : (selected.patient_handover_entries || []); } catch { entries = []; }
                if (entries.length === 0) return <p className="text-xs text-gray-400">No patient entries</p>;
                return (
                  <div className="space-y-2 max-h-[300px] overflow-auto">
                    <p className="text-xs font-medium">Patient Entries ({entries.length})</p>
                    {entries.map((e: any, i: number) => (
                      <div key={i} className="border rounded p-2 text-xs space-y-1">
                        <div className="flex justify-between">
                          <span className="font-medium">{e.patient_name || `Patient ${e.patient_id}`}</span>
                          <div className="flex gap-1">
                            {e.condition && <Badge className={`text-[9px] ${conditionColor[e.condition] || ''}`}>{e.condition}</Badge>}
                            {e.incoming_nurse_acknowledged && <Badge className="text-[9px] bg-emerald-100 text-emerald-800">ACK</Badge>}
                          </div>
                        </div>
                        {e.bed_number && <p className="text-gray-500">Bed: {e.bed_number}</p>}
                        {e.current_diagnosis && <p className="text-gray-500">Dx: {e.current_diagnosis}</p>}
                        {e.nursing_notes && <p className="text-gray-600">{e.nursing_notes}</p>}
                      </div>
                    ))}
                  </div>
                );
              })()}

              {selected.status === 'in_progress' && (
                <div className="flex gap-2">
                  <Button size="sm" className="text-xs" onClick={async () => {
                    await apiFetch(`/roster/handovers/${selected.id}/acknowledge`, { method: "PUT", body: JSON.stringify({ signature: 'acknowledged' }) });
                    loadDetail(selected.id);
                    load();
                  }}>Acknowledge & Complete</Button>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function NewHandover() {
  const [form, setForm] = useState<any>({
    handover_date: new Date().toISOString().split('T')[0],
    department_id: "", ward_id: "", incoming_nurse_id: "",
    outgoing_shift_id: "", incoming_shift_id: "",
    medication_cart_checked: false, crash_cart_checked: false,
    equipment_status: {},
    patient_handover_entries: [{ patient_id: "", patient_name: "", bed_number: "", current_diagnosis: "", condition: "stable", nursing_notes: "", special_instructions: "", critical_alerts: [] }],
  });
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  const addPatient = () => setForm({
    ...form,
    patient_handover_entries: [...form.patient_handover_entries, { patient_id: "", patient_name: "", bed_number: "", current_diagnosis: "", condition: "stable", nursing_notes: "", special_instructions: "", critical_alerts: [] }]
  });

  const updatePatient = (idx: number, field: string, value: any) => {
    const entries = [...form.patient_handover_entries];
    entries[idx] = { ...entries[idx], [field]: value };
    setForm({ ...form, patient_handover_entries: entries });
  };

  const removePatient = (idx: number) => {
    const entries = form.patient_handover_entries.filter((_: any, i: number) => i !== idx);
    setForm({ ...form, patient_handover_entries: entries });
  };

  const submit = async () => {
    setError(""); setMsg("");
    try {
      await apiFetch("/roster/handovers", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          department_id: form.department_id ? parseInt(form.department_id) : null,
          ward_id: form.ward_id ? parseInt(form.ward_id) : null,
          incoming_nurse_id: form.incoming_nurse_id ? parseInt(form.incoming_nurse_id) : null,
          outgoing_shift_id: form.outgoing_shift_id ? parseInt(form.outgoing_shift_id) : null,
          incoming_shift_id: form.incoming_shift_id ? parseInt(form.incoming_shift_id) : null,
          total_patients: form.patient_handover_entries.length,
        }),
      });
      setMsg("Handover created successfully");
    } catch (e: any) { setError(e.message); }
  };

  return (
    <div className="space-y-4 max-w-3xl">
      <h3 className="font-semibold">Create New Handover</h3>

      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
        <div><Label>Handover Date</Label><Input type="date" value={form.handover_date} onChange={e => setForm({ ...form, handover_date: e.target.value })} /></div>
        <div><Label>Department ID</Label><Input value={form.department_id} onChange={e => setForm({ ...form, department_id: e.target.value })} /></div>
        <div><Label>Ward ID</Label><Input value={form.ward_id} onChange={e => setForm({ ...form, ward_id: e.target.value })} /></div>
        <div><Label>Incoming Nurse ID</Label><Input value={form.incoming_nurse_id} onChange={e => setForm({ ...form, incoming_nurse_id: e.target.value })} /></div>
        <div><Label>Outgoing Shift ID</Label><Input value={form.outgoing_shift_id} onChange={e => setForm({ ...form, outgoing_shift_id: e.target.value })} /></div>
        <div><Label>Incoming Shift ID</Label><Input value={form.incoming_shift_id} onChange={e => setForm({ ...form, incoming_shift_id: e.target.value })} /></div>
      </div>

      <div className="flex items-center gap-4">
        <div className="flex items-center gap-2">
          <Switch checked={form.medication_cart_checked} onCheckedChange={v => setForm({ ...form, medication_cart_checked: v })} />
          <Label>Medication Cart Checked</Label>
        </div>
        <div className="flex items-center gap-2">
          <Switch checked={form.crash_cart_checked} onCheckedChange={v => setForm({ ...form, crash_cart_checked: v })} />
          <Label>Crash Cart Checked</Label>
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex justify-between items-center">
          <Label className="text-sm font-semibold">Patient Entries ({form.patient_handover_entries.length})</Label>
          <Button size="sm" variant="outline" onClick={addPatient}>Add Patient</Button>
        </div>

        {form.patient_handover_entries.map((p: any, idx: number) => (
          <Card key={idx}>
            <CardContent className="p-3 space-y-2">
              <div className="flex justify-between items-center">
                <span className="text-xs font-medium">Patient {idx + 1}</span>
                {form.patient_handover_entries.length > 1 && <Button size="sm" variant="ghost" className="text-red-500 text-xs h-6" onClick={() => removePatient(idx)}>Remove</Button>}
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <div><Label className="text-xs">Patient ID</Label><Input className="h-8 text-xs" value={p.patient_id} onChange={e => updatePatient(idx, 'patient_id', e.target.value)} /></div>
                <div><Label className="text-xs">Name</Label><Input className="h-8 text-xs" value={p.patient_name} onChange={e => updatePatient(idx, 'patient_name', e.target.value)} /></div>
                <div><Label className="text-xs">Bed</Label><Input className="h-8 text-xs" value={p.bed_number} onChange={e => updatePatient(idx, 'bed_number', e.target.value)} /></div>
                <div><Label className="text-xs">Condition</Label>
                  <Select value={p.condition} onValueChange={v => updatePatient(idx, 'condition', v)}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="stable">Stable</SelectItem><SelectItem value="improving">Improving</SelectItem>
                      <SelectItem value="guarded">Guarded</SelectItem><SelectItem value="critical">Critical</SelectItem>
                      <SelectItem value="deteriorating">Deteriorating</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div><Label className="text-xs">Diagnosis</Label><Input className="h-8 text-xs" value={p.current_diagnosis} onChange={e => updatePatient(idx, 'current_diagnosis', e.target.value)} /></div>
              <div><Label className="text-xs">Nursing Notes</Label><Input className="h-8 text-xs" value={p.nursing_notes} onChange={e => updatePatient(idx, 'nursing_notes', e.target.value)} /></div>
              <div><Label className="text-xs">Special Instructions</Label><Input className="h-8 text-xs" value={p.special_instructions} onChange={e => updatePatient(idx, 'special_instructions', e.target.value)} /></div>
            </CardContent>
          </Card>
        ))}
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {msg && <p className="text-sm text-emerald-600">{msg}</p>}
      <Button onClick={submit}>Create Handover</Button>
    </div>
  );
}

function EWSCalculator() {
  const [vitals, setVitals] = useState({ bp_systolic: "", pulse: "", rr: "", spo2: "", temperature: "", consciousness: "alert" });
  const [result, setResult] = useState<any>(null);

  const calculate = async () => {
    try {
      const data = await apiFetch("/roster/handovers/ews-calculate", {
        method: "POST",
        body: JSON.stringify({
          bp_systolic: vitals.bp_systolic ? parseFloat(vitals.bp_systolic) : null,
          pulse: vitals.pulse ? parseFloat(vitals.pulse) : null,
          rr: vitals.rr ? parseFloat(vitals.rr) : null,
          spo2: vitals.spo2 ? parseFloat(vitals.spo2) : null,
          temperature: vitals.temperature ? parseFloat(vitals.temperature) : null,
          consciousness: vitals.consciousness,
        }),
      });
      setResult(data);
    } catch { setResult(null); }
  };

  const alertColor = result?.alert === 'red' ? 'bg-red-100 text-red-800 border-red-300' : result?.alert === 'amber' ? 'bg-amber-100 text-amber-800 border-amber-300' : 'bg-emerald-100 text-emerald-800 border-emerald-300';

  return (
    <div className="max-w-md space-y-4">
      <h3 className="font-semibold">NEWS (Early Warning Score) Calculator</h3>
      <div className="grid grid-cols-2 gap-3">
        <div><Label>Systolic BP (mmHg)</Label><Input value={vitals.bp_systolic} onChange={e => setVitals({ ...vitals, bp_systolic: e.target.value })} /></div>
        <div><Label>Pulse (bpm)</Label><Input value={vitals.pulse} onChange={e => setVitals({ ...vitals, pulse: e.target.value })} /></div>
        <div><Label>Respiratory Rate</Label><Input value={vitals.rr} onChange={e => setVitals({ ...vitals, rr: e.target.value })} /></div>
        <div><Label>SpO2 (%)</Label><Input value={vitals.spo2} onChange={e => setVitals({ ...vitals, spo2: e.target.value })} /></div>
        <div><Label>Temperature (C)</Label><Input value={vitals.temperature} onChange={e => setVitals({ ...vitals, temperature: e.target.value })} /></div>
        <div><Label>Consciousness</Label>
          <Select value={vitals.consciousness} onValueChange={v => setVitals({ ...vitals, consciousness: v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="alert">Alert</SelectItem><SelectItem value="verbal">Responds to Voice</SelectItem>
              <SelectItem value="pain">Responds to Pain</SelectItem><SelectItem value="unresponsive">Unresponsive</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <Button onClick={calculate}>Calculate NEWS Score</Button>
      {result && (
        <Card className={`border-2 ${alertColor}`}><CardContent className="p-4 text-center">
          <p className="text-3xl font-bold">{result.newsScore}</p>
          <p className="text-sm font-medium mt-1">NEWS Score</p>
          <Badge className={`mt-2 ${result.alert === 'red' ? 'bg-red-600' : result.alert === 'amber' ? 'bg-amber-600' : 'bg-emerald-600'} text-white`}>
            {result.alert === 'red' ? 'RED ALERT' : result.alert === 'amber' ? 'AMBER ALERT' : 'LOW RISK'}
          </Badge>
          <p className="text-xs mt-2">{result.escalation}</p>
        </CardContent></Card>
      )}
    </div>
  );
}
