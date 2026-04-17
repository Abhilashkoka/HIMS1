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
  AlertTriangle, FileText, Search, ClipboardList, TrendingUp,
  Plus, Shield, Activity, CheckCircle, Clock, Eye, XCircle,
  ChevronRight, BarChart3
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

async function apiPatch(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

const ERROR_TYPES = [
  { value: "wrong_drug", label: "Wrong Drug", tip: "A different drug than prescribed was dispensed" },
  { value: "wrong_dose", label: "Wrong Dose", tip: "Incorrect dosage amount" },
  { value: "wrong_patient", label: "Wrong Patient", tip: "Drug dispensed to incorrect patient" },
  { value: "wrong_route", label: "Wrong Route", tip: "Incorrect route of administration" },
  { value: "wrong_time", label: "Wrong Time", tip: "Drug administered at incorrect time" },
  { value: "omission", label: "Omission", tip: "Prescribed drug was not given" },
  { value: "extra_dose", label: "Extra Dose", tip: "Additional dose beyond prescribed" },
  { value: "deteriorated_drug", label: "Deteriorated Drug", tip: "Expired or degraded medication" },
  { value: "wrong_form", label: "Wrong Form", tip: "Incorrect dosage form (e.g. tablet vs capsule)" },
  { value: "wrong_preparation", label: "Wrong Preparation", tip: "Incorrect dilution/reconstitution" },
];

const ERROR_STAGES = [
  { value: "prescribing", label: "Prescribing" },
  { value: "transcribing", label: "Transcribing" },
  { value: "dispensing", label: "Dispensing" },
  { value: "administration", label: "Administration" },
  { value: "monitoring", label: "Monitoring" },
];

const DISCOVERY_STAGES = [
  { value: "prescribing", label: "At Prescribing" },
  { value: "dispensing", label: "At Dispensing" },
  { value: "administration", label: "At Administration" },
  { value: "patient_report", label: "Patient Report" },
];

const SEVERITIES = [
  { value: "near_miss", label: "Near Miss", color: "bg-blue-100 text-blue-700", desc: "Caught before reaching patient" },
  { value: "no_harm", label: "No Harm", color: "bg-green-100 text-green-700", desc: "Reached patient but no injury" },
  { value: "temporary_harm", label: "Temporary Harm", color: "bg-amber-100 text-amber-700", desc: "Required intervention" },
  { value: "prolonged_harm", label: "Prolonged Harm", color: "bg-orange-100 text-orange-800", desc: "Extended hospitalization" },
  { value: "permanent_harm", label: "Permanent Harm", color: "bg-red-100 text-red-700", desc: "Permanent injury" },
  { value: "death", label: "Death", color: "bg-red-200 text-red-900", desc: "Fatal outcome" },
];

const REACTION_TYPES = [
  { value: "allergic", label: "Allergic Reaction" },
  { value: "anaphylaxis", label: "Anaphylaxis" },
  { value: "toxicity", label: "Toxicity" },
  { value: "side_effect", label: "Side Effect" },
  { value: "interaction", label: "Drug Interaction" },
  { value: "idiosyncratic", label: "Idiosyncratic" },
];

const ONSETS = [
  { value: "immediate", label: "Immediate (<1 hr)" },
  { value: "accelerated", label: "Accelerated (1-72 hrs)" },
  { value: "delayed", label: "Delayed (>72 hrs)" },
];

const ADE_SEVERITIES = [
  { value: "mild", label: "Mild", color: "bg-blue-100 text-blue-700" },
  { value: "moderate", label: "Moderate", color: "bg-amber-100 text-amber-700" },
  { value: "severe", label: "Severe", color: "bg-orange-100 text-orange-800" },
  { value: "life_threatening", label: "Life Threatening", color: "bg-red-100 text-red-700" },
  { value: "fatal", label: "Fatal", color: "bg-red-200 text-red-900" },
];

const OUTCOMES = [
  { value: "recovered", label: "Recovered" },
  { value: "recovering", label: "Recovering" },
  { value: "not_recovered", label: "Not Recovered" },
  { value: "recovered_with_sequelae", label: "Recovered with Sequelae" },
  { value: "fatal", label: "Fatal" },
];

const NARANJO_QUESTIONS = [
  { q: "Are there previous conclusive reports on this reaction?", yes: 1, no: 0, unk: 0 },
  { q: "Did the adverse event appear after the suspected drug was administered?", yes: 2, no: -1, unk: 0 },
  { q: "Did the adverse reaction improve when the drug was discontinued or a specific antagonist was administered?", yes: 1, no: 0, unk: 0 },
  { q: "Did the adverse reaction reappear when the drug was re-administered?", yes: 2, no: -1, unk: 0 },
  { q: "Are there alternative causes that could have caused the reaction?", yes: -1, no: 2, unk: 0 },
  { q: "Did the reaction reappear when a placebo was given?", yes: -1, no: 1, unk: 0 },
  { q: "Was the drug detected in blood or other fluids in concentrations known to be toxic?", yes: 1, no: 0, unk: 0 },
  { q: "Was the reaction more severe when the dose was increased or less severe when the dose was decreased?", yes: 1, no: 0, unk: 0 },
  { q: "Did the patient have a similar reaction to the same or similar drugs in any previous exposure?", yes: 1, no: 0, unk: 0 },
  { q: "Was the adverse event confirmed by any objective evidence?", yes: 1, no: 0, unk: 0 },
];

const STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-700",
  submitted: "bg-blue-100 text-blue-700",
  under_review: "bg-amber-100 text-amber-700",
  rca_in_progress: "bg-orange-100 text-orange-800",
  closed: "bg-green-100 text-green-700",
  open: "bg-red-100 text-red-700",
  in_progress: "bg-amber-100 text-amber-700",
  completed: "bg-blue-100 text-blue-700",
  approved: "bg-green-100 text-green-700",
};

type SubTab = "errors" | "ade" | "rca" | "dashboard" | "capa";

export default function PharmacyADE() {
  const [subTab, setSubTab] = useState<SubTab>("dashboard");

  const SUB_TABS: { id: SubTab; label: string; icon: any }[] = [
    { id: "dashboard", label: "Incident Dashboard", icon: BarChart3 },
    { id: "errors", label: "Medication Errors", icon: AlertTriangle },
    { id: "ade", label: "ADE Reports", icon: Activity },
    { id: "rca", label: "RCA / CAPA", icon: Search },
    { id: "capa", label: "CAPA Tracker", icon: CheckCircle },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 border-b pb-3">
        <div className="p-2 bg-orange-100 rounded-lg">
          <AlertTriangle className="h-5 w-5 text-orange-600" />
        </div>
        <div>
          <h2 className="text-lg font-semibold">Adverse Drug Event & Medication Error Reporting</h2>
          <p className="text-sm text-muted-foreground">Patient safety incident management, RCA, and CAPA tracking</p>
        </div>
      </div>

      <div className="bg-orange-50 border border-orange-200 rounded-lg p-3 text-sm text-orange-800">
        <strong>Safety Culture:</strong> Near-miss reporting is encouraged. No punitive action for good-faith error reports.
        All reports support anonymous submission to reduce reporting barriers.
      </div>

      <div className="flex gap-1 bg-muted/50 rounded-lg p-1 flex-wrap">
        {SUB_TABS.map(t => (
          <button key={t.id} onClick={() => setSubTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-md text-sm font-medium transition-all ${
              subTab === t.id ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>

      {subTab === "dashboard" && <DashboardTab />}
      {subTab === "errors" && <MedicationErrorsTab />}
      {subTab === "ade" && <ADEReportsTab />}
      {subTab === "rca" && <RCATab />}
      {subTab === "capa" && <CAPATrackerTab />}
    </div>
  );
}

function DashboardTab() {
  const [days, setDays] = useState("30");
  const { data: dash } = useQuery({ queryKey: ["ade-dashboard", days], queryFn: () => apiFetch(`/pharmacy/ade/dashboard?days=${days}`) });

  if (!dash) return <div className="text-center py-8 text-muted-foreground">Loading dashboard...</div>;

  const sevColor = (s: string) => SEVERITIES.find(x => x.value === s)?.color || "bg-gray-100 text-gray-700";

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Incident Overview</h3>
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="30">Last 30 Days</SelectItem>
            <SelectItem value="90">Last 90 Days</SelectItem>
            <SelectItem value="365">Last 1 Year</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <StatCard label="Total Errors" value={dash.total_errors} accent="text-red-600" />
        <StatCard label="Near Misses" value={dash.total_near_misses} accent="text-blue-600" />
        <StatCard label="Near-Miss Rate" value={`${dash.near_miss_rate}%`} accent={dash.near_miss_rate > 50 ? "text-green-600" : "text-amber-600"} />
        <StatCard label="Open RCAs" value={dash.open_rcas?.total || 0} accent="text-orange-600" />
        <StatCard label="Overdue RCAs" value={dash.open_rcas?.overdue || 0} accent="text-red-600" />
      </div>

      {(dash.near_miss_rate > 50) && (
        <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-sm text-green-800">
          Good safety culture indicator: Near-miss rate is above 50%, suggesting staff actively report potential errors before they reach patients.
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-4">
        <div className="border rounded-lg p-4">
          <h4 className="font-medium mb-3">Errors by Type</h4>
          {dash.errors_by_type?.length ? dash.errors_by_type.map((r: any) => (
            <div key={r.error_type} className="flex justify-between items-center py-1.5 border-b last:border-0">
              <span className="text-sm capitalize">{r.error_type.replace(/_/g, ' ')}</span>
              <span className="font-mono text-sm font-medium">{r.count}</span>
            </div>
          )) : <p className="text-sm text-muted-foreground">No data for selected period</p>}
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="font-medium mb-3">Errors by Severity</h4>
          {dash.errors_by_severity?.length ? dash.errors_by_severity.map((r: any) => (
            <div key={r.severity} className="flex justify-between items-center py-1.5 border-b last:border-0">
              <span className={`text-xs px-2 py-0.5 rounded-full ${sevColor(r.severity)}`}>
                {r.severity.replace(/_/g, ' ')}
              </span>
              <span className="font-mono text-sm font-medium">{r.count}</span>
            </div>
          )) : <p className="text-sm text-muted-foreground">No data</p>}
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="font-medium mb-3">Errors by Stage</h4>
          {dash.errors_by_stage?.length ? dash.errors_by_stage.map((r: any) => (
            <div key={r.error_stage} className="flex justify-between items-center py-1.5 border-b last:border-0">
              <span className="text-sm capitalize">{r.error_stage}</span>
              <span className="font-mono text-sm font-medium">{r.count}</span>
            </div>
          )) : <p className="text-sm text-muted-foreground">No data</p>}
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="font-medium mb-3">ADEs by Severity</h4>
          {dash.ades_by_severity?.length ? dash.ades_by_severity.map((r: any) => (
            <div key={r.severity} className="flex justify-between items-center py-1.5 border-b last:border-0">
              <span className={`text-xs px-2 py-0.5 rounded-full ${ADE_SEVERITIES.find(x => x.value === r.severity)?.color || ""}`}>
                {r.severity.replace(/_/g, ' ')}
              </span>
              <span className="font-mono text-sm font-medium">{r.count}</span>
            </div>
          )) : <p className="text-sm text-muted-foreground">No data</p>}
        </div>
      </div>

      {dash.monthly_trend?.length > 0 && (
        <div className="border rounded-lg p-4">
          <h4 className="font-medium mb-3">Monthly Trend (12 Months)</h4>
          <div className="flex items-end gap-1 h-32">
            {dash.monthly_trend.map((m: any, i: number) => {
              const max = Math.max(...dash.monthly_trend.map((x: any) => x.error_count), 1);
              const h = (m.error_count / max) * 100;
              return (
                <div key={i} className="flex-1 flex flex-col items-center gap-1">
                  <span className="text-[10px] font-mono">{m.error_count}</span>
                  <div className="w-full flex flex-col-reverse gap-0.5" style={{ height: `${Math.max(h, 4)}%` }}>
                    <div className="bg-blue-400 rounded-t" style={{ height: `${m.error_count > 0 ? (m.near_miss_count / m.error_count) * 100 : 0}%`, minHeight: m.near_miss_count > 0 ? 2 : 0 }} />
                    <div className="bg-red-400 rounded-t flex-1" />
                  </div>
                  <span className="text-[9px] text-muted-foreground">{new Date(m.month).toLocaleDateString('en', { month: 'short' })}</span>
                </div>
              );
            })}
          </div>
          <div className="flex gap-4 mt-2 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1"><span className="w-2 h-2 bg-red-400 rounded" />Errors</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 bg-blue-400 rounded" />Near Misses</span>
          </div>
        </div>
      )}
    </div>
  );
}

function MedicationErrorsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showForm, setShowForm] = useState(false);
  const [filter, setFilter] = useState("");
  const [viewId, setViewId] = useState<number | null>(null);

  const { data: errors = [] } = useQuery({ queryKey: ["med-errors"], queryFn: () => apiFetch("/pharmacy/ade/errors") });

  const createMut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/ade/errors", d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["med-errors"] }); qc.invalidateQueries({ queryKey: ["ade-dashboard"] }); setShowForm(false); toast({ title: "Medication error reported" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const submitMut = useMutation({
    mutationFn: (id: number) => apiPost(`/pharmacy/ade/errors/${id}/submit`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["med-errors"] }); toast({ title: "Report submitted" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const filtered = errors.filter((e: any) => {
    if (!filter) return true;
    const s = filter.toLowerCase();
    return e.report_number?.toLowerCase().includes(s) ||
      e.error_type?.includes(s) || e.severity?.includes(s) ||
      e.description?.toLowerCase().includes(s);
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Medication Error Reports</h3>
        <Button size="sm" onClick={() => setShowForm(true)}>
          <Plus className="h-4 w-4 mr-1" />Report Error
        </Button>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input placeholder="Search errors..." className="pl-9" value={filter} onChange={e => setFilter(e.target.value)} />
      </div>

      {filtered.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <AlertTriangle className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No medication errors reported</p>
          <p className="text-xs mt-1">Reporting near-misses helps prevent future errors</p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((e: any) => {
            const sev = SEVERITIES.find(s => s.value === e.severity);
            return (
              <div key={e.id} className="border rounded-lg p-3 hover:bg-muted/30 cursor-pointer" onClick={() => setViewId(e.id)}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-medium">{e.report_number}</span>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${sev?.color || ""}`}>
                      {e.severity?.replace(/_/g, ' ')}
                    </span>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_COLORS[e.status] || ""}`}>
                      {e.status?.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <span className="text-xs text-muted-foreground">{new Date(e.incident_date).toLocaleDateString()}</span>
                </div>
                <div className="mt-1 flex items-center gap-3 text-sm text-muted-foreground">
                  <span className="capitalize">{e.error_type?.replace(/_/g, ' ')}</span>
                  <span>at {e.error_stage}</span>
                  {e.drug_involved_name && <span>Drug: {e.drug_involved_name}</span>}
                  {e.is_anonymous && <span className="text-xs italic">(anonymous)</span>}
                </div>
                {e.status === 'draft' && (
                  <Button size="sm" variant="outline" className="mt-2" onClick={ev => { ev.stopPropagation(); submitMut.mutate(e.id); }}>
                    Submit Report
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {showForm && <MedicationErrorForm onClose={() => setShowForm(false)} onSubmit={d => createMut.mutate(d)} />}
      {viewId && <ErrorDetailDialog id={viewId} onClose={() => setViewId(null)} />}
    </div>
  );
}

function MedicationErrorForm({ onClose, onSubmit }: { onClose: () => void; onSubmit: (d: any) => void }) {
  const [form, setForm] = useState({
    error_type: "", error_stage: "", discovery_stage: "", severity: "",
    incident_date: new Date().toISOString().slice(0, 10), incident_time: "",
    description: "", immediate_action_taken: "", patient_outcome: "",
    patient_id: "", patient_age: "", patient_condition: "",
    drug_involved_id: "", drug_intended_id: "",
    dose_prescribed: "", dose_given: "",
    is_anonymous: false, reported_by: "",
  });
  const [tooltip, setTooltip] = useState("");

  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const handleSubmit = (statusOverride: string) => {
    if (!form.error_type || !form.error_stage || !form.discovery_stage || !form.severity || !form.description) return;
    const reporter = form.reported_by || getUsername() || "unknown";
    onSubmit({
      ...form,
      status: statusOverride,
      reported_by: reporter,
      patient_id: form.patient_id ? parseInt(form.patient_id) : undefined,
      patient_age: form.patient_age ? parseInt(form.patient_age) : undefined,
      drug_involved_id: form.drug_involved_id ? parseInt(form.drug_involved_id) : undefined,
      drug_intended_id: form.drug_intended_id ? parseInt(form.drug_intended_id) : undefined,
    });
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-orange-600" />
            Report Medication Error
          </DialogTitle>
        </DialogHeader>

        <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-sm text-blue-800 mb-2">
          This is a non-punitive reporting system. Near-miss reports are equally valuable
          and help prevent future errors. You may submit anonymously.
        </div>

        <div className="grid md:grid-cols-2 gap-4">
          <div>
            <Label>Error Type *</Label>
            <Select value={form.error_type} onValueChange={v => { setForm(f => ({ ...f, error_type: v })); setTooltip(ERROR_TYPES.find(t => t.value === v)?.tip || ""); }}>
              <SelectTrigger><SelectValue placeholder="Select type" /></SelectTrigger>
              <SelectContent>
                {ERROR_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
            {tooltip && <p className="text-xs text-muted-foreground mt-1">{tooltip}</p>}
          </div>

          <div>
            <Label>Error Stage *</Label>
            <Select value={form.error_stage} onValueChange={v => setForm(f => ({ ...f, error_stage: v }))}>
              <SelectTrigger><SelectValue placeholder="Where did error occur?" /></SelectTrigger>
              <SelectContent>
                {ERROR_STAGES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label>Discovery Stage *</Label>
            <Select value={form.discovery_stage} onValueChange={v => setForm(f => ({ ...f, discovery_stage: v }))}>
              <SelectTrigger><SelectValue placeholder="When was it discovered?" /></SelectTrigger>
              <SelectContent>
                {DISCOVERY_STAGES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label>Severity *</Label>
            <Select value={form.severity} onValueChange={v => setForm(f => ({ ...f, severity: v }))}>
              <SelectTrigger><SelectValue placeholder="Select severity" /></SelectTrigger>
              <SelectContent>
                {SEVERITIES.map(s => <SelectItem key={s.value} value={s.value}>{s.label} -- {s.desc}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label>Incident Date *</Label>
            <Input type="date" value={form.incident_date} onChange={e => setForm(f => ({ ...f, incident_date: e.target.value }))} />
          </div>

          <div>
            <Label>Incident Time</Label>
            <Input type="time" value={form.incident_time} onChange={e => setForm(f => ({ ...f, incident_time: e.target.value }))} />
          </div>

          <div>
            <Label>Drug Involved (ID)</Label>
            <Input type="number" value={form.drug_involved_id} onChange={e => setForm(f => ({ ...f, drug_involved_id: e.target.value }))} placeholder="Drug ID" />
          </div>

          <div>
            <Label>Drug Intended (ID)</Label>
            <Input type="number" value={form.drug_intended_id} onChange={e => setForm(f => ({ ...f, drug_intended_id: e.target.value }))} placeholder="If different from actual" />
          </div>

          <div>
            <Label>Dose Prescribed</Label>
            <Input value={form.dose_prescribed} onChange={e => setForm(f => ({ ...f, dose_prescribed: e.target.value }))} placeholder="e.g. 500mg" />
          </div>

          <div>
            <Label>Dose Given</Label>
            <Input value={form.dose_given} onChange={e => setForm(f => ({ ...f, dose_given: e.target.value }))} placeholder="e.g. 250mg" />
          </div>

          <div>
            <Label>Patient ID</Label>
            <Input type="number" value={form.patient_id} onChange={e => setForm(f => ({ ...f, patient_id: e.target.value }))} />
          </div>

          <div>
            <Label>Patient Age</Label>
            <Input type="number" value={form.patient_age} onChange={e => setForm(f => ({ ...f, patient_age: e.target.value }))} />
          </div>
        </div>

        <div>
          <Label>Description *</Label>
          <textarea className="w-full border rounded-md p-2 text-sm min-h-[80px]"
            value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
            placeholder="Describe what happened in detail..." />
        </div>

        <div>
          <Label>Immediate Action Taken</Label>
          <textarea className="w-full border rounded-md p-2 text-sm min-h-[60px]"
            value={form.immediate_action_taken} onChange={e => setForm(f => ({ ...f, immediate_action_taken: e.target.value }))}
            placeholder="What was done immediately?" />
        </div>

        <div>
          <Label>Patient Outcome</Label>
          <Input value={form.patient_outcome} onChange={e => setForm(f => ({ ...f, patient_outcome: e.target.value }))} />
        </div>

        <div className="flex items-center gap-2">
          <input type="checkbox" id="anon" checked={form.is_anonymous}
            onChange={e => setForm(f => ({ ...f, is_anonymous: e.target.checked }))} />
          <label htmlFor="anon" className="text-sm">Submit anonymously (identity hidden from all except super admin)</label>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="outline" onClick={() => handleSubmit("draft")}>
            Save as Draft
          </Button>
          <Button onClick={() => handleSubmit("submitted")}>
            Submit Report
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ErrorDetailDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const { data: err } = useQuery({ queryKey: ["med-error", id], queryFn: () => apiFetch(`/pharmacy/ade/errors/${id}`) });

  if (!err) return null;
  const sev = SEVERITIES.find(s => s.value === err.severity);

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{err.report_number}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="flex gap-2">
            <span className={`px-2 py-0.5 rounded-full text-xs ${sev?.color}`}>{err.severity?.replace(/_/g, ' ')}</span>
            <span className={`px-2 py-0.5 rounded-full text-xs ${STATUS_COLORS[err.status]}`}>{err.status?.replace(/_/g, ' ')}</span>
          </div>
          <Field label="Error Type" value={err.error_type?.replace(/_/g, ' ')} />
          <Field label="Error Stage" value={err.error_stage} />
          <Field label="Discovery Stage" value={err.discovery_stage} />
          <Field label="Incident Date" value={new Date(err.incident_date).toLocaleDateString()} />
          {err.incident_time && <Field label="Incident Time" value={err.incident_time} />}
          {err.drug_involved_name && <Field label="Drug Involved" value={err.drug_involved_name} />}
          {err.drug_intended_name && <Field label="Drug Intended" value={err.drug_intended_name} />}
          {err.dose_prescribed && <Field label="Dose Prescribed" value={err.dose_prescribed} />}
          {err.dose_given && <Field label="Dose Given" value={err.dose_given} />}
          <Field label="Description" value={err.description} />
          {err.immediate_action_taken && <Field label="Immediate Action" value={err.immediate_action_taken} />}
          {err.patient_outcome && <Field label="Patient Outcome" value={err.patient_outcome} />}
          {err.is_anonymous && <p className="italic text-muted-foreground">Reported anonymously</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ADEReportsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showForm, setShowForm] = useState(false);
  const [filter, setFilter] = useState("");

  const { data: reports = [] } = useQuery({ queryKey: ["ade-reports"], queryFn: () => apiFetch("/pharmacy/ade/reports") });

  const createMut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/ade/reports", d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ade-reports"] }); qc.invalidateQueries({ queryKey: ["ade-dashboard"] }); setShowForm(false); toast({ title: "ADE reported" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const pvpiMut = useMutation({
    mutationFn: (id: number) => apiPost(`/pharmacy/ade/reports/${id}/pvpi`, {}),
    onSuccess: (data) => { qc.invalidateQueries({ queryKey: ["ade-reports"] }); toast({ title: `Reported to PvPI: ${data.pvpi_reference_number}` }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const filtered = reports.filter((r: any) => {
    if (!filter) return true;
    const s = filter.toLowerCase();
    return r.report_number?.toLowerCase().includes(s) || r.drug_name?.toLowerCase().includes(s) ||
      r.reaction_type?.includes(s) || r.severity?.includes(s);
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Adverse Drug Event Reports</h3>
        <Button size="sm" onClick={() => setShowForm(true)}>
          <Plus className="h-4 w-4 mr-1" />Report ADE
        </Button>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input placeholder="Search ADE reports..." className="pl-9" value={filter} onChange={e => setFilter(e.target.value)} />
      </div>

      {filtered.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <Activity className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No ADE reports</p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((r: any) => {
            const sev = ADE_SEVERITIES.find(s => s.value === r.severity);
            return (
              <div key={r.id} className="border rounded-lg p-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-medium">{r.report_number}</span>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${sev?.color || ""}`}>
                      {r.severity?.replace(/_/g, ' ')}
                    </span>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_COLORS[r.status] || ""}`}>
                      {r.status}
                    </span>
                    {r.causality && (
                      <span className="text-xs px-2 py-0.5 rounded-full bg-purple-100 text-purple-700">
                        Naranjo: {r.causality} ({r.naranjo_score})
                      </span>
                    )}
                  </div>
                  <span className="text-xs text-muted-foreground">{new Date(r.report_date).toLocaleDateString()}</span>
                </div>
                <div className="mt-1 flex items-center gap-3 text-sm text-muted-foreground">
                  <span>{r.drug_name || `Drug #${r.drug_master_id}`}</span>
                  <span className="capitalize">{r.reaction_type?.replace(/_/g, ' ')}</span>
                  <span>Onset: {r.onset}</span>
                  <span>Outcome: {r.outcome?.replace(/_/g, ' ')}</span>
                </div>
                <div className="mt-2 flex gap-2">
                  {!r.reported_to_pvpi && (
                    <Button size="sm" variant="outline" onClick={() => pvpiMut.mutate(r.id)}>
                      <FileText className="h-3 w-3 mr-1" />Report to PvPI
                    </Button>
                  )}
                  {r.reported_to_pvpi && (
                    <span className="text-xs bg-green-100 text-green-700 px-2 py-1 rounded-full flex items-center gap-1">
                      <CheckCircle className="h-3 w-3" />PvPI: {r.pvpi_reference_number}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showForm && <ADEReportForm onClose={() => setShowForm(false)} onSubmit={d => createMut.mutate(d)} />}
    </div>
  );
}

function ADEReportForm({ onClose, onSubmit }: { onClose: () => void; onSubmit: (d: any) => void }) {
  const [form, setForm] = useState({
    patient_id: "", drug_master_id: "", batch_no: "",
    reaction_type: "", onset: "", severity: "",
    description: "", treatment_given: "", outcome: "",
    reported_by: "",
  });
  const [naranjo, setNaranjo] = useState<(number | null)[]>(Array(10).fill(null));
  const [showNaranjo, setShowNaranjo] = useState(false);

  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const naranjoScore = naranjo.every(v => v !== null)
    ? naranjo.reduce((s, v) => s! + v!, 0)!
    : null;
  const causality = naranjoScore !== null
    ? naranjoScore >= 9 ? "Definite" : naranjoScore >= 5 ? "Probable" : naranjoScore >= 1 ? "Possible" : "Doubtful"
    : null;

  const handleSubmit = () => {
    if (!form.patient_id || !form.drug_master_id || !form.reaction_type || !form.onset || !form.severity || !form.description || !form.outcome) return;
    const naranjoAnswers = naranjo.every(v => v !== null) ? naranjo as number[] : undefined;
    const reporter = form.reported_by || getUsername() || "unknown";
    onSubmit({
      ...form,
      reported_by: reporter,
      patient_id: parseInt(form.patient_id),
      drug_master_id: parseInt(form.drug_master_id),
      naranjo_answers: naranjoAnswers,
    });
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Activity className="h-5 w-5 text-orange-600" />
            Report Adverse Drug Event
          </DialogTitle>
        </DialogHeader>

        <div className="grid md:grid-cols-2 gap-4">
          <div>
            <Label>Patient ID *</Label>
            <Input type="number" value={form.patient_id} onChange={e => setForm(f => ({ ...f, patient_id: e.target.value }))} />
          </div>
          <div>
            <Label>Drug ID *</Label>
            <Input type="number" value={form.drug_master_id} onChange={e => setForm(f => ({ ...f, drug_master_id: e.target.value }))} />
          </div>
          <div>
            <Label>Batch No.</Label>
            <Input value={form.batch_no} onChange={e => setForm(f => ({ ...f, batch_no: e.target.value }))} />
          </div>
          <div>
            <Label>Reaction Type *</Label>
            <Select value={form.reaction_type} onValueChange={v => setForm(f => ({ ...f, reaction_type: v }))}>
              <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
              <SelectContent>
                {REACTION_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Onset *</Label>
            <Select value={form.onset} onValueChange={v => setForm(f => ({ ...f, onset: v }))}>
              <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
              <SelectContent>
                {ONSETS.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Severity *</Label>
            <Select value={form.severity} onValueChange={v => setForm(f => ({ ...f, severity: v }))}>
              <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
              <SelectContent>
                {ADE_SEVERITIES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Outcome *</Label>
            <Select value={form.outcome} onValueChange={v => setForm(f => ({ ...f, outcome: v }))}>
              <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
              <SelectContent>
                {OUTCOMES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div>
          <Label>Description *</Label>
          <textarea className="w-full border rounded-md p-2 text-sm min-h-[80px]"
            value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
            placeholder="Describe the adverse reaction..." />
        </div>
        <div>
          <Label>Treatment Given</Label>
          <textarea className="w-full border rounded-md p-2 text-sm min-h-[60px]"
            value={form.treatment_given} onChange={e => setForm(f => ({ ...f, treatment_given: e.target.value }))} />
        </div>

        <div className="border rounded-lg p-3">
          <button className="flex items-center justify-between w-full text-sm font-medium"
            onClick={() => setShowNaranjo(!showNaranjo)}>
            <span>Naranjo Causality Assessment Scale</span>
            <ChevronRight className={`h-4 w-4 transition-transform ${showNaranjo ? "rotate-90" : ""}`} />
          </button>
          {showNaranjo && (
            <div className="mt-3 space-y-3">
              {NARANJO_QUESTIONS.map((nq, i) => (
                <div key={i} className="border-b pb-2 last:border-0">
                  <p className="text-sm mb-1">{i + 1}. {nq.q}</p>
                  <div className="flex gap-2">
                    {[
                      { label: `Yes (+${nq.yes})`, val: nq.yes },
                      { label: `No (${nq.no >= 0 ? '+' : ''}${nq.no})`, val: nq.no },
                      { label: "Unknown (0)", val: nq.unk },
                    ].map(opt => (
                      <button key={opt.label}
                        className={`text-xs px-3 py-1 rounded border ${naranjo[i] === opt.val ? "bg-blue-100 border-blue-400 text-blue-700" : "hover:bg-muted"}`}
                        onClick={() => { const n = [...naranjo]; n[i] = opt.val; setNaranjo(n); }}>
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {naranjoScore !== null && (
                <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 text-sm">
                  <strong>Naranjo Score: {naranjoScore}</strong> -- Causality: <strong>{causality}</strong>
                  <p className="text-xs text-muted-foreground mt-1">
                    Definite (9+) | Probable (5-8) | Possible (1-4) | Doubtful (0 or less)
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit}>Submit ADE Report</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RCATab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);

  const { data: rcas = [] } = useQuery({ queryKey: ["rca-list"], queryFn: () => apiFetch("/pharmacy/ade/rca") });
  const { data: editRca } = useQuery({
    queryKey: ["rca-detail", editId],
    queryFn: () => apiFetch(`/pharmacy/ade/rca/${editId}`),
    enabled: !!editId,
  });

  const createMut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/ade/rca", d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["rca-list"] }); setShowForm(false); toast({ title: "RCA created" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/ade/rca/${id}`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["rca-list"] }); qc.invalidateQueries({ queryKey: ["rca-detail", editId] }); toast({ title: "RCA updated" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Root Cause Analysis & Investigations</h3>
        <Button size="sm" onClick={() => setShowForm(true)}>
          <Plus className="h-4 w-4 mr-1" />New RCA
        </Button>
      </div>

      {rcas.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <Search className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No RCA investigations</p>
          <p className="text-xs mt-1">{"RCAs are auto-created for severity >= temporary harm"}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {rcas.map((r: any) => (
            <div key={r.id} className="border rounded-lg p-3 hover:bg-muted/30 cursor-pointer" onClick={() => setEditId(r.id)}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-medium">{r.rca_number}</span>
                  <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_COLORS[r.status] || ""}`}>
                    {r.status?.replace(/_/g, ' ')}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">Assigned: {r.assigned_to}</span>
              </div>
              <div className="mt-1 text-sm text-muted-foreground">
                {r.error_report_number && <span>Error: {r.error_report_number} ({r.error_type}, {r.error_severity}) </span>}
                {r.ade_report_number && <span>ADE: {r.ade_report_number} ({r.reaction_type}, {r.ade_severity}) </span>}
              </div>
              {r.corrective_actions && Array.isArray(JSON.parse(typeof r.corrective_actions === 'string' ? r.corrective_actions : JSON.stringify(r.corrective_actions))) && (
                <div className="mt-1 text-xs text-muted-foreground">
                  {(typeof r.corrective_actions === 'string' ? JSON.parse(r.corrective_actions) : r.corrective_actions).length} corrective action(s)
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {showForm && (
        <Dialog open onOpenChange={() => setShowForm(false)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Create RCA Investigation</DialogTitle></DialogHeader>
            <RCACreateForm onSubmit={d => createMut.mutate(d)} />
          </DialogContent>
        </Dialog>
      )}

      {editId && editRca && (
        <RCADetailDialog rca={editRca} onClose={() => setEditId(null)}
          onUpdate={(data: any) => updateMut.mutate({ id: editId, data })} />
      )}
    </div>
  );
}

function RCACreateForm({ onSubmit }: { onSubmit: (d: any) => void }) {
  const [form, setForm] = useState({ error_id: "", ade_id: "", assigned_to: "" });

  return (
    <div className="space-y-4">
      <div>
        <Label>Medication Error ID (optional)</Label>
        <Input type="number" value={form.error_id} onChange={e => setForm(f => ({ ...f, error_id: e.target.value }))} />
      </div>
      <div>
        <Label>ADE Report ID (optional)</Label>
        <Input type="number" value={form.ade_id} onChange={e => setForm(f => ({ ...f, ade_id: e.target.value }))} />
      </div>
      <div>
        <Label>Assigned To *</Label>
        <Input value={form.assigned_to} onChange={e => setForm(f => ({ ...f, assigned_to: e.target.value }))} placeholder="Name or ID" />
      </div>
      <Button onClick={() => {
        if (!form.assigned_to) return;
        onSubmit({
          error_id: form.error_id ? parseInt(form.error_id) : undefined,
          ade_id: form.ade_id ? parseInt(form.ade_id) : undefined,
          assigned_to: form.assigned_to,
        });
      }}>Create RCA</Button>
    </div>
  );
}

function RCADetailDialog({ rca, onClose, onUpdate }: { rca: any; onClose: () => void; onUpdate: (d: any) => void }) {
  const [rootCauses, setRootCauses] = useState<string[]>(() => {
    const rc = typeof rca.root_causes === 'string' ? JSON.parse(rca.root_causes) : (rca.root_causes || []);
    return rc;
  });
  const [contributing, setContributing] = useState<string[]>(() => {
    const cf = typeof rca.contributing_factors === 'string' ? JSON.parse(rca.contributing_factors) : (rca.contributing_factors || []);
    return cf;
  });
  const [corrective, setCorrective] = useState<any[]>(() => {
    const ca = typeof rca.corrective_actions === 'string' ? JSON.parse(rca.corrective_actions) : (rca.corrective_actions || []);
    return ca;
  });
  const [preventive, setPreventive] = useState<any[]>(() => {
    const pa = typeof rca.preventive_actions === 'string' ? JSON.parse(rca.preventive_actions) : (rca.preventive_actions || []);
    return pa;
  });
  const [newCause, setNewCause] = useState("");
  const [newFactor, setNewFactor] = useState("");
  const [newCA, setNewCA] = useState({ action: "", responsible: "", due_date: "" });
  const [newPA, setNewPA] = useState({ action: "", responsible: "" });

  const FISHBONE = ["People", "Process", "Equipment", "Environment", "Materials", "Management"];

  const save = () => {
    onUpdate({
      root_causes: rootCauses,
      contributing_factors: contributing,
      corrective_actions: corrective,
      preventive_actions: preventive,
    });
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Search className="h-5 w-5" />
            {rca.rca_number} -- RCA Workspace
          </DialogTitle>
        </DialogHeader>

        <div className="flex gap-2 mb-2">
          <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_COLORS[rca.status]}`}>
            {rca.status?.replace(/_/g, ' ')}
          </span>
          <span className="text-xs text-muted-foreground">Assigned: {rca.assigned_to}</span>
        </div>

        {rca.error_description && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm">
            <strong>Error ({rca.error_report_number}):</strong> {rca.error_description}
          </div>
        )}
        {rca.ade_description && (
          <div className="bg-orange-50 border border-orange-200 rounded-lg p-3 text-sm">
            <strong>ADE ({rca.ade_report_number}):</strong> {rca.ade_description}
          </div>
        )}

        <div className="border rounded-lg p-4">
          <h4 className="font-medium mb-2">Fishbone / 5-Why Analysis</h4>
          <p className="text-xs text-muted-foreground mb-3">Identify root causes using the Ishikawa (Fishbone) categories</p>
          <div className="grid grid-cols-3 gap-2 mb-3">
            {FISHBONE.map(cat => (
              <button key={cat} className="text-xs border rounded px-2 py-1.5 hover:bg-muted text-left"
                onClick={() => { if (newCause) setRootCauses([...rootCauses, `[${cat}] ${newCause}`]); setNewCause(""); }}>
                {cat}
              </button>
            ))}
          </div>
          <div className="flex gap-2 mb-2">
            <Input size={1} placeholder="Describe root cause..." value={newCause} onChange={e => setNewCause(e.target.value)} className="text-sm" />
            <Button size="sm" variant="outline" onClick={() => { if (newCause) { setRootCauses([...rootCauses, newCause]); setNewCause(""); } }}>Add</Button>
          </div>
          {rootCauses.map((c, i) => (
            <div key={i} className="flex items-center justify-between text-sm py-1 border-b last:border-0">
              <span>{c}</span>
              <button className="text-xs text-red-500" onClick={() => setRootCauses(rootCauses.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="font-medium mb-2">Contributing Factors</h4>
          <div className="flex gap-2 mb-2">
            <Input placeholder="Add factor..." value={newFactor} onChange={e => setNewFactor(e.target.value)} className="text-sm" />
            <Button size="sm" variant="outline" onClick={() => { if (newFactor) { setContributing([...contributing, newFactor]); setNewFactor(""); } }}>Add</Button>
          </div>
          {contributing.map((f, i) => (
            <div key={i} className="flex items-center justify-between text-sm py-1 border-b last:border-0">
              <span>{f}</span>
              <button className="text-xs text-red-500" onClick={() => setContributing(contributing.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="font-medium mb-2">Corrective Actions (CAPA)</h4>
          <div className="grid grid-cols-3 gap-2 mb-2">
            <Input placeholder="Action" value={newCA.action} onChange={e => setNewCA(f => ({ ...f, action: e.target.value }))} className="text-sm" />
            <Input placeholder="Responsible" value={newCA.responsible} onChange={e => setNewCA(f => ({ ...f, responsible: e.target.value }))} className="text-sm" />
            <div className="flex gap-1">
              <Input type="date" value={newCA.due_date} onChange={e => setNewCA(f => ({ ...f, due_date: e.target.value }))} className="text-sm" />
              <Button size="sm" variant="outline" onClick={() => {
                if (newCA.action && newCA.responsible) {
                  setCorrective([...corrective, { ...newCA, status: "open" }]);
                  setNewCA({ action: "", responsible: "", due_date: "" });
                }
              }}>+</Button>
            </div>
          </div>
          {corrective.map((ca, i) => (
            <div key={i} className="flex items-center justify-between text-sm py-1.5 border-b last:border-0">
              <div>
                <span className="font-medium">{ca.action}</span>
                <span className="text-muted-foreground ml-2">({ca.responsible})</span>
                {ca.due_date && <span className="text-xs text-muted-foreground ml-2">Due: {ca.due_date}</span>}
              </div>
              <div className="flex items-center gap-2">
                <Select value={ca.status || "open"} onValueChange={v => {
                  const u = [...corrective]; u[i] = { ...u[i], status: v }; setCorrective(u);
                }}>
                  <SelectTrigger className="w-[110px] h-7 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="open">Open</SelectItem>
                    <SelectItem value="in_progress">In Progress</SelectItem>
                    <SelectItem value="completed">Completed</SelectItem>
                    <SelectItem value="verified">Verified</SelectItem>
                  </SelectContent>
                </Select>
                <button className="text-xs text-red-500" onClick={() => setCorrective(corrective.filter((_, j) => j !== i))}>X</button>
              </div>
            </div>
          ))}
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="font-medium mb-2">Preventive Actions</h4>
          <div className="grid grid-cols-2 gap-2 mb-2">
            <Input placeholder="Action" value={newPA.action} onChange={e => setNewPA(f => ({ ...f, action: e.target.value }))} className="text-sm" />
            <div className="flex gap-1">
              <Input placeholder="Responsible" value={newPA.responsible} onChange={e => setNewPA(f => ({ ...f, responsible: e.target.value }))} className="text-sm" />
              <Button size="sm" variant="outline" onClick={() => {
                if (newPA.action && newPA.responsible) {
                  setPreventive([...preventive, { ...newPA, status: "open" }]);
                  setNewPA({ action: "", responsible: "" });
                }
              }}>+</Button>
            </div>
          </div>
          {preventive.map((pa, i) => (
            <div key={i} className="flex items-center justify-between text-sm py-1.5 border-b last:border-0">
              <div>
                <span className="font-medium">{pa.action}</span>
                <span className="text-muted-foreground ml-2">({pa.responsible})</span>
              </div>
              <button className="text-xs text-red-500" onClick={() => setPreventive(preventive.filter((_, j) => j !== i))}>X</button>
            </div>
          ))}
        </div>

        <DialogFooter className="flex gap-2">
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button variant="outline" onClick={save}>Save Progress</Button>
          {rca.status === 'in_progress' && (
            <Button onClick={() => onUpdate({ status: 'completed', completed_by: rca.assigned_to })}>
              Mark Complete
            </Button>
          )}
          {rca.status === 'open' && (
            <Button onClick={() => onUpdate({ status: 'in_progress' })}>Start Investigation</Button>
          )}
          {rca.status === 'completed' && (
            <Button onClick={() => onUpdate({ status: 'approved', approved_by: 'pharmacy_manager' })}>
              Approve RCA
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CAPATrackerTab() {
  const { data: capas = [] } = useQuery({ queryKey: ["capa-status"], queryFn: () => apiFetch("/pharmacy/ade/capa-status") });
  const qc = useQueryClient();
  const { toast } = useToast();

  const updateMut = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/ade/rca/${id}`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["capa-status"] }); toast({ title: "Updated" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const groups: Record<string, any[]> = { open: [], in_progress: [], completed: [], approved: [] };
  capas.forEach((c: any) => {
    if (groups[c.status]) groups[c.status].push(c);
  });

  const COLUMNS = [
    { key: "open", label: "Open", color: "border-red-300 bg-red-50" },
    { key: "in_progress", label: "In Progress", color: "border-amber-300 bg-amber-50" },
    { key: "completed", label: "Completed", color: "border-blue-300 bg-blue-50" },
    { key: "approved", label: "Verified / Approved", color: "border-green-300 bg-green-50" },
  ];

  return (
    <div className="space-y-4">
      <h3 className="font-semibold">CAPA Tracker -- Kanban View</h3>
      <div className="grid grid-cols-4 gap-3">
        {COLUMNS.map(col => (
          <div key={col.key} className={`border-2 rounded-lg p-3 min-h-[200px] ${col.color}`}>
            <h4 className="font-medium text-sm mb-2">{col.label} ({groups[col.key]?.length || 0})</h4>
            <div className="space-y-2">
              {(groups[col.key] || []).map((c: any) => {
                const actions = typeof c.corrective_actions === 'string' ? JSON.parse(c.corrective_actions) : (c.corrective_actions || []);
                const paActions = typeof c.preventive_actions === 'string' ? JSON.parse(c.preventive_actions) : (c.preventive_actions || []);
                return (
                  <div key={c.id} className="bg-white border rounded-lg p-2 shadow-sm">
                    <div className="font-mono text-xs font-medium">{c.rca_number}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {c.error_report_number || c.ade_report_number}
                    </div>
                    <div className="text-xs mt-1">{c.assigned_to}</div>
                    {actions.length > 0 && (
                      <div className="text-[10px] mt-1 text-muted-foreground">
                        {actions.length} corrective, {paActions.length} preventive
                      </div>
                    )}
                    {col.key === 'open' && (
                      <Button size="sm" variant="outline" className="mt-1 h-6 text-xs w-full"
                        onClick={() => updateMut.mutate({ id: c.id, data: { status: 'in_progress' } })}>
                        Start
                      </Button>
                    )}
                    {col.key === 'completed' && (
                      <Button size="sm" variant="outline" className="mt-1 h-6 text-xs w-full"
                        onClick={() => updateMut.mutate({ id: c.id, data: { status: 'approved', approved_by: 'quality_officer' } })}>
                        Approve
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function StatCard({ label, value, accent }: { label: string; value: number | string; accent?: string }) {
  return (
    <div className="bg-background border rounded-lg px-4 py-3 text-center">
      <div className={`text-xl font-bold ${accent || ""}`}>{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className="text-xs text-muted-foreground">{label}</span>
      <p className="text-sm capitalize">{value}</p>
    </div>
  );
}
