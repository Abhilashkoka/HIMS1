import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import {
  Search, Plus, Clock, FileText, Send, ExternalLink, AlertTriangle,
  CheckCircle, XCircle, HelpCircle, ChevronRight, ChevronLeft,
  Upload, Mail, Globe, Eye, MessageSquare, ArrowUpRight, RefreshCw,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
async function apiFetch(url: string) { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); }
async function apiPost(url: string, data: any) { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); }
async function apiPatch(url: string, data: any) { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); }

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: any }> = {
  draft: { label: "Draft", color: "bg-gray-100 text-gray-700", icon: FileText },
  submitted: { label: "Submitted", color: "bg-blue-100 text-blue-700", icon: Send },
  acknowledged: { label: "Acknowledged", color: "bg-indigo-100 text-indigo-700", icon: CheckCircle },
  query_raised: { label: "Query Raised", color: "bg-amber-100 text-amber-700", icon: HelpCircle },
  approved: { label: "Approved", color: "bg-green-100 text-green-700", icon: CheckCircle },
  partially_approved: { label: "Partially Approved", color: "bg-lime-100 text-lime-700", icon: CheckCircle },
  denied: { label: "Denied", color: "bg-red-100 text-red-700", icon: XCircle },
  cancelled: { label: "Cancelled", color: "bg-gray-200 text-gray-600", icon: XCircle },
};

const DEFAULT_DOCS_CHECKLIST = [
  { name: "Insurance Card Copy", required: true, uploaded: false },
  { name: "Patient ID Proof", required: true, uploaded: false },
  { name: "Pre-Auth Form (Signed)", required: true, uploaded: false },
  { name: "Doctor's Prescription", required: true, uploaded: false },
  { name: "Investigation Reports", required: false, uploaded: false },
  { name: "Previous Medical Records", required: false, uploaded: false },
  { name: "Discharge Summary (if follow-up)", required: false, uploaded: false },
];

type ViewMode = "dashboard" | "list" | "create" | "detail" | "query" | "enhancement";

export default function PreAuth() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_preauth");
  const [view, setView] = useState<ViewMode>("dashboard");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const { toast } = useToast();
  const qc = useQueryClient();

  useEffect(() => {
    apiPost("/preauth/ensure-tables", {}).catch(() => {});
  }, []);

  const openDetail = (id: number) => { setSelectedId(id); setView("detail"); };
  const openQuery = (id: number) => { setSelectedId(id); setView("query"); };
  const openEnhancement = (id: number) => { setSelectedId(id); setView("enhancement"); };

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Pre-Authorization Management</h1>
        <div className="flex gap-2">
          {view !== "dashboard" && (
            <Button variant="outline" size="sm" onClick={() => setView("dashboard")}>
              <ChevronLeft className="h-4 w-4 mr-1" /> Dashboard
            </Button>
          )}
          {canWrite && <Button size="sm" onClick={() => setView("create")}>
            <Plus className="h-4 w-4 mr-1" /> New Pre-Auth
          </Button>}
        </div>
      </div>

      {view === "dashboard" && (
        <DashboardView
          onViewList={(status) => { setStatusFilter(status); setView("list"); }}
          onOpenDetail={openDetail}
        />
      )}
      {view === "list" && (
        <ListView
          statusFilter={statusFilter}
          setStatusFilter={setStatusFilter}
          search={search}
          setSearch={setSearch}
          onOpenDetail={openDetail}
          onOpenQuery={openQuery}
        />
      )}
      {view === "create" && (
        <CreateWizard
          onComplete={(id) => { toast({ title: "Pre-auth created" }); openDetail(id); qc.invalidateQueries({ queryKey: ["preauth"] }); }}
          onCancel={() => setView("dashboard")}
        />
      )}
      {view === "detail" && selectedId && (
        <DetailView
          id={selectedId}
          onBack={() => setView("list")}
          onOpenQuery={() => setView("query")}
          onOpenEnhancement={() => openEnhancement(selectedId)}
        />
      )}
      {view === "query" && selectedId && (
        <QueryWorkspace
          preauthId={selectedId}
          onBack={() => openDetail(selectedId)}
        />
      )}
      {view === "enhancement" && selectedId && (
        <EnhancementForm
          parentId={selectedId}
          onComplete={(id) => { toast({ title: "Enhancement created" }); openDetail(id); qc.invalidateQueries({ queryKey: ["preauth"] }); }}
          onCancel={() => openDetail(selectedId)}
        />
      )}
    </div>
  );
}

function DashboardView({ onViewList, onOpenDetail }: { onViewList: (s: string) => void; onOpenDetail: (id: number) => void }) {
  const { data: dashboard } = useQuery({ queryKey: ["preauth", "dashboard"], queryFn: () => apiFetch("/preauth/dashboard") });
  const { data: requests = [] } = useQuery({ queryKey: ["preauth", "requests", "all"], queryFn: () => apiFetch("/preauth/requests?status=all") });

  const overdue = useMemo(() =>
    requests.filter((r: any) => r.tat_deadline && new Date(r.tat_deadline) < new Date() && !["approved", "denied", "cancelled", "partially_approved"].includes(r.status)),
    [requests]
  );

  const cards = [
    { key: "draft", label: "Draft", count: dashboard?.draft || 0, color: "bg-gray-50 border-gray-200 text-gray-700" },
    { key: "submitted", label: "Submitted", count: dashboard?.submitted || 0, color: "bg-blue-50 border-blue-200 text-blue-700" },
    { key: "query_raised", label: "Query Raised", count: dashboard?.query_raised || 0, color: "bg-amber-50 border-amber-200 text-amber-700" },
    { key: "approved", label: "Approved", count: dashboard?.approved || 0, color: "bg-green-50 border-green-200 text-green-700" },
    { key: "partially_approved", label: "Partially Approved", count: dashboard?.partially_approved || 0, color: "bg-lime-50 border-lime-200 text-lime-700" },
    { key: "denied", label: "Denied", count: dashboard?.denied || 0, color: "bg-red-50 border-red-200 text-red-700" },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {cards.map(c => (
          <button key={c.key} onClick={() => onViewList(c.key)}
            className={`border rounded-lg p-4 text-left hover:shadow-md transition-shadow ${c.color}`}>
            <div className="text-2xl font-bold">{c.count}</div>
            <div className="text-xs font-medium mt-1">{c.label}</div>
          </button>
        ))}
      </div>

      {Number(dashboard?.overdue || 0) > 0 && (
        <div className="border border-red-200 bg-red-50 rounded-lg p-4 space-y-2">
          <h3 className="font-semibold text-sm flex items-center gap-1 text-red-700">
            <AlertTriangle className="h-4 w-4" /> TAT Breached ({dashboard?.overdue})
          </h3>
          <div className="space-y-1">
            {overdue.slice(0, 5).map((r: any) => (
              <div key={r.id} className="flex items-center justify-between text-sm border-b border-red-100 py-1.5">
                <div>
                  <span className="font-medium font-mono text-xs">{r.preauth_number}</span>
                  <span className="ml-2 text-red-600">{r.patient_name}</span>
                </div>
                <div className="flex items-center gap-2">
                  <TatBadge deadline={r.tat_deadline} admissionType={r.admission_type} />
                  <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => onOpenDetail(r.id)}>View</Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-sm">Recent Pre-Auth Requests</h3>
          <Button variant="link" size="sm" onClick={() => onViewList("all")}>View All</Button>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="p-2 text-left">PA Number</th>
                <th className="p-2 text-left">Patient</th>
                <th className="p-2 text-left">TPA</th>
                <th className="p-2 text-left">Amount</th>
                <th className="p-2 text-left">Status</th>
                <th className="p-2 text-left">TAT</th>
                <th className="p-2 text-left">Date</th>
              </tr>
            </thead>
            <tbody>
              {requests.slice(0, 10).map((r: any) => (
                <tr key={r.id} className="border-t hover:bg-muted/30 cursor-pointer" onClick={() => onOpenDetail(r.id)}>
                  <td className="p-2 font-mono text-xs font-medium">{r.preauth_number}</td>
                  <td className="p-2">{r.patient_name}</td>
                  <td className="p-2 text-xs">{r.tpa_name || "-"}</td>
                  <td className="p-2 font-mono text-xs">Rs {Number(r.estimated_cost || 0).toLocaleString()}</td>
                  <td className="p-2"><StatusBadge status={r.status} /></td>
                  <td className="p-2"><TatBadge deadline={r.tat_deadline} admissionType={r.admission_type} /></td>
                  <td className="p-2 text-xs text-muted-foreground">{r.created_at ? new Date(r.created_at).toLocaleDateString() : ""}</td>
                </tr>
              ))}
              {requests.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">No pre-auth requests yet</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function ListView({ statusFilter, setStatusFilter, search, setSearch, onOpenDetail, onOpenQuery }: any) {
  const { data: requests = [] } = useQuery({
    queryKey: ["preauth", "requests", statusFilter, search],
    queryFn: () => apiFetch(`/preauth/requests?status=${statusFilter}&search=${search}`),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center">
        <div className="relative">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8 w-52" />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            {Object.entries(STATUS_CONFIG).map(([k, v]) => (
              <SelectItem key={k} value={k}>{v.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="p-2 text-left">PA Number</th>
              <th className="p-2 text-left">Patient</th>
              <th className="p-2 text-left">Doctor</th>
              <th className="p-2 text-left">TPA</th>
              <th className="p-2 text-left">Type</th>
              <th className="p-2 text-left">Amount</th>
              <th className="p-2 text-left">Status</th>
              <th className="p-2 text-left">TAT</th>
              <th className="p-2 text-left">Actions</th>
            </tr>
          </thead>
          <tbody>
            {requests.map((r: any) => (
              <tr key={r.id} className="border-t hover:bg-muted/30">
                <td className="p-2 font-mono text-xs font-medium cursor-pointer text-blue-600 hover:underline" onClick={() => onOpenDetail(r.id)}>{r.preauth_number}</td>
                <td className="p-2">{r.patient_name}</td>
                <td className="p-2 text-xs">{r.doctor_name || "-"}</td>
                <td className="p-2 text-xs">{r.tpa_name || "-"}</td>
                <td className="p-2"><Badge variant="outline" className="text-xs">{r.admission_type}</Badge></td>
                <td className="p-2 font-mono text-xs">Rs {Number(r.estimated_cost || 0).toLocaleString()}</td>
                <td className="p-2"><StatusBadge status={r.status} /></td>
                <td className="p-2"><TatBadge deadline={r.tat_deadline} admissionType={r.admission_type} /></td>
                <td className="p-2">
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => onOpenDetail(r.id)}>
                      <Eye className="h-3 w-3" />
                    </Button>
                    {r.status === "query_raised" && (
                      <Button size="sm" variant="ghost" className="h-7 text-xs text-amber-600" onClick={() => onOpenQuery(r.id)}>
                        <MessageSquare className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {requests.length === 0 && <tr><td colSpan={9} className="p-6 text-center text-muted-foreground">No results</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CreateWizard({ onComplete, onCancel }: { onComplete: (id: number) => void; onCancel: () => void }) {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<any>({
    admission_type: "planned",
    request_type: "initial",
    diagnosis_codes: [],
    procedures: [],
    documents_checklist: [...DEFAULT_DOCS_CHECKLIST],
    estimated_cost: 0,
    expected_los: 1,
    room_charges_per_day: 0,
  });
  const [diagSearch, setDiagSearch] = useState("");
  const [procSearch, setProcSearch] = useState("");
  const { toast } = useToast();

  const { data: admissions = [] } = useQuery({
    queryKey: ["preauth-admissions"],
    queryFn: () => apiFetch("/preauth/admissions-lookup"),
  });
  const { data: tpas = [] } = useQuery({
    queryKey: ["tpa-master-list"],
    queryFn: () => apiFetch("/tpa/master?status=active"),
  });
  const { data: patients = [] } = useQuery({
    queryKey: ["patients-list"],
    queryFn: () => apiFetch("/patients"),
  });
  const { data: doctors = [] } = useQuery({
    queryKey: ["doctors-list"],
    queryFn: () => apiFetch("/doctors"),
  });
  const { data: procRates = [] } = useQuery({
    queryKey: ["proc-rates-search", procSearch, form.tpa_id],
    queryFn: () => apiFetch(`/tpa/procedure-rates?search=${procSearch}${form.tpa_id ? `&tpa_id=${form.tpa_id}` : ""}`),
    enabled: procSearch.length >= 2,
  });

  const createMut = useMutation({
    mutationFn: (data: any) => apiPost("/preauth/requests", data),
    onSuccess: (res) => { onComplete(res.data.id); },
    onError: (e: any) => { toast({ title: "Error", description: e.message, variant: "destructive" }); },
  });

  const linkAdmission = (adm: any) => {
    setForm((f: any) => ({
      ...f,
      admission_id: adm.id,
      patient_id: adm.patient_id,
      doctor_id: adm.doctor_id,
      patient_name: adm.patient_name,
      doctor_name: adm.doctor_name,
    }));
  };

  const addDiagnosis = (code: string, desc: string) => {
    if (form.diagnosis_codes.find((d: any) => d.code === code)) return;
    setForm((f: any) => ({ ...f, diagnosis_codes: [...f.diagnosis_codes, { code, description: desc }] }));
    setDiagSearch("");
  };

  const removeDiagnosis = (code: string) => {
    setForm((f: any) => ({ ...f, diagnosis_codes: f.diagnosis_codes.filter((d: any) => d.code !== code) }));
  };

  const addProcedure = (proc: any) => {
    const existing = form.procedures.find((p: any) => p.name === proc.procedure_name);
    if (existing) return;
    const newProc = {
      name: proc.procedure_name,
      cptCode: proc.cpt_code || null,
      icd10Code: proc.icd10_code || null,
      estimatedCost: Number(proc.package_rate || 0),
      tpaRate: Number(proc.package_rate || 0),
      category: proc.procedure_category || "surgical",
    };
    const procs = [...form.procedures, newProc];
    const totalCost = procs.reduce((sum: number, p: any) => sum + p.estimatedCost, 0) +
      (form.room_charges_per_day * form.expected_los);
    setForm((f: any) => ({ ...f, procedures: procs, estimated_cost: totalCost }));
    setProcSearch("");
  };

  const removeProcedure = (idx: number) => {
    const procs = form.procedures.filter((_: any, i: number) => i !== idx);
    const totalCost = procs.reduce((sum: number, p: any) => sum + p.estimatedCost, 0) +
      (form.room_charges_per_day * form.expected_los);
    setForm((f: any) => ({ ...f, procedures: procs, estimated_cost: totalCost }));
  };

  const addManualProcedure = () => {
    const newProc = { name: procSearch || "New Procedure", cptCode: null, icd10Code: null, estimatedCost: 0, tpaRate: null, category: "surgical" };
    const procs = [...form.procedures, newProc];
    setForm((f: any) => ({ ...f, procedures: procs }));
    setProcSearch("");
  };

  const updateProcCost = (idx: number, cost: number) => {
    const procs = [...form.procedures];
    procs[idx] = { ...procs[idx], estimatedCost: cost };
    const totalCost = procs.reduce((sum: number, p: any) => sum + p.estimatedCost, 0) +
      (form.room_charges_per_day * form.expected_los);
    setForm((f: any) => ({ ...f, procedures: procs, estimated_cost: totalCost }));
  };

  const recalcTotal = () => {
    const procTotal = form.procedures.reduce((sum: number, p: any) => sum + p.estimatedCost, 0);
    const roomTotal = (form.room_charges_per_day || 0) * (form.expected_los || 1);
    setForm((f: any) => ({ ...f, estimated_cost: procTotal + roomTotal }));
  };

  const toggleDocCheck = (idx: number) => {
    const docs = [...form.documents_checklist];
    docs[idx] = { ...docs[idx], uploaded: !docs[idx].uploaded };
    setForm((f: any) => ({ ...f, documents_checklist: docs }));
  };

  const steps = ["Patient / Admission", "Diagnosis", "Procedures", "Cost Estimate", "Documents", "Review & Submit"];
  const canNext = () => {
    if (step === 0) return !!form.patient_id;
    if (step === 1) return form.diagnosis_codes.length > 0;
    return true;
  };

  const handleSubmit = (asDraft: boolean) => {
    createMut.mutate({
      ...form,
      status: asDraft ? "draft" : "submitted",
      patient_id: Number(form.patient_id),
      doctor_id: form.doctor_id ? Number(form.doctor_id) : null,
      tpa_id: form.tpa_id ? Number(form.tpa_id) : null,
      admission_id: form.admission_id ? Number(form.admission_id) : null,
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 border-b pb-3">
        {steps.map((s, i) => (
          <div key={i} className="flex items-center gap-1">
            <button
              onClick={() => i <= step && setStep(i)}
              className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors ${
                i === step ? "bg-primary text-primary-foreground" :
                i < step ? "bg-green-100 text-green-700" :
                "bg-muted text-muted-foreground"
              }`}
            >
              <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] border">
                {i < step ? "✓" : i + 1}
              </span>
              <span className="hidden md:inline">{s}</span>
            </button>
            {i < steps.length - 1 && <ChevronRight className="h-3 w-3 text-muted-foreground" />}
          </div>
        ))}
      </div>

      <div className="min-h-[400px]">
        {step === 0 && (
          <div className="space-y-4">
            <h3 className="font-semibold">Step 1: Patient / Admission Details</h3>
            <div className="grid grid-cols-2 gap-4">
              <div className="col-span-2">
                <Label>Link to Admission (optional)</Label>
                <Select value={form.admission_id ? String(form.admission_id) : "none"} onValueChange={v => {
                  if (v === "none") {
                    setForm((f: any) => ({ ...f, admission_id: null }));
                  } else {
                    const adm = admissions.find((a: any) => a.id === Number(v));
                    if (adm) linkAdmission(adm);
                  }
                }}>
                  <SelectTrigger><SelectValue placeholder="Select admission..." /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">-- No linked admission --</SelectItem>
                    {admissions.map((a: any) => (
                      <SelectItem key={a.id} value={String(a.id)}>#{a.id} - {a.patient_name} ({a.doctor_name})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Patient *</Label>
                <Select value={form.patient_id ? String(form.patient_id) : ""} onValueChange={v => setForm((f: any) => ({ ...f, patient_id: Number(v) }))}>
                  <SelectTrigger><SelectValue placeholder="Select patient" /></SelectTrigger>
                  <SelectContent>
                    {patients.map((p: any) => (
                      <SelectItem key={p.id} value={String(p.id)}>{p.first_name} {p.last_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Doctor</Label>
                <Select value={form.doctor_id ? String(form.doctor_id) : "none"} onValueChange={v => setForm((f: any) => ({ ...f, doctor_id: v === "none" ? null : Number(v) }))}>
                  <SelectTrigger><SelectValue placeholder="Select doctor" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">-- None --</SelectItem>
                    {doctors.map((d: any) => (
                      <SelectItem key={d.id} value={String(d.id)}>{d.name} ({d.specialization})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>TPA / Insurer</Label>
                <Select value={form.tpa_id ? String(form.tpa_id) : "none"} onValueChange={v => setForm((f: any) => ({ ...f, tpa_id: v === "none" ? null : Number(v) }))}>
                  <SelectTrigger><SelectValue placeholder="Select TPA" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">-- None --</SelectItem>
                    {tpas.map((t: any) => (
                      <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Admission Type</Label>
                <Select value={form.admission_type} onValueChange={v => setForm((f: any) => ({ ...f, admission_type: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="planned">Planned</SelectItem>
                    <SelectItem value="emergency">Emergency</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Policy Number</Label>
                <Input value={form.policy_number || ""} onChange={e => setForm((f: any) => ({ ...f, policy_number: e.target.value }))} />
              </div>
              <div>
                <Label>Insurance Card Number</Label>
                <Input value={form.insurance_card_number || ""} onChange={e => setForm((f: any) => ({ ...f, insurance_card_number: e.target.value }))} />
              </div>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <h3 className="font-semibold">Step 2: Diagnosis (ICD-10)</h3>
            <div className="flex gap-2">
              <Input placeholder="Search ICD-10 code or description..." value={diagSearch} onChange={e => setDiagSearch(e.target.value)} className="flex-1" />
            </div>
            {diagSearch.length >= 2 && (
              <div className="border rounded-lg p-2 max-h-48 overflow-y-auto space-y-1">
                {ICD10_SAMPLE.filter(d => d.code.toLowerCase().includes(diagSearch.toLowerCase()) || d.desc.toLowerCase().includes(diagSearch.toLowerCase())).slice(0, 10).map(d => (
                  <button key={d.code} onClick={() => addDiagnosis(d.code, d.desc)}
                    className="w-full text-left px-2 py-1 rounded text-sm hover:bg-muted flex justify-between">
                    <span><span className="font-mono text-xs font-medium text-blue-600">{d.code}</span> - {d.desc}</span>
                    <Plus className="h-4 w-4 text-muted-foreground" />
                  </button>
                ))}
                <button onClick={() => addDiagnosis(diagSearch.toUpperCase(), diagSearch)}
                  className="w-full text-left px-2 py-1 rounded text-sm text-muted-foreground hover:bg-muted">
                  + Add custom: "{diagSearch}"
                </button>
              </div>
            )}
            <div className="space-y-1">
              <Label>Selected Diagnoses</Label>
              {form.diagnosis_codes.map((d: any) => (
                <div key={d.code} className="flex items-center justify-between bg-muted/50 rounded px-3 py-1.5 text-sm">
                  <span><span className="font-mono text-xs font-medium text-blue-600">{d.code}</span> - {d.description}</span>
                  <Button size="sm" variant="ghost" className="h-6 text-xs text-red-500" onClick={() => removeDiagnosis(d.code)}>Remove</Button>
                </div>
              ))}
              {form.diagnosis_codes.length === 0 && <p className="text-sm text-muted-foreground">No diagnoses added yet</p>}
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <h3 className="font-semibold">Step 3: Procedures (CPT)</h3>
            <div className="flex gap-2">
              <Input placeholder="Search procedure by name or CPT code..." value={procSearch} onChange={e => setProcSearch(e.target.value)} className="flex-1" />
              <Button size="sm" variant="outline" onClick={addManualProcedure}>Add Manual</Button>
            </div>
            {procSearch.length >= 2 && procRates.length > 0 && (
              <div className="border rounded-lg p-2 max-h-48 overflow-y-auto space-y-1">
                {procRates.slice(0, 10).map((p: any) => (
                  <button key={p.id} onClick={() => addProcedure(p)}
                    className="w-full text-left px-2 py-1 rounded text-sm hover:bg-muted flex justify-between">
                    <span>
                      {p.cpt_code && <span className="font-mono text-xs mr-1">[{p.cpt_code}]</span>}
                      {p.procedure_name}
                    </span>
                    <span className="font-mono text-xs">Rs {Number(p.package_rate || 0).toLocaleString()}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="space-y-2">
              <Label>Selected Procedures</Label>
              {form.procedures.map((p: any, idx: number) => (
                <div key={idx} className="flex items-center gap-2 bg-muted/50 rounded px-3 py-2 text-sm">
                  <div className="flex-1">
                    <div className="font-medium">{p.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {p.cptCode && <span className="mr-2">CPT: {p.cptCode}</span>}
                      {p.tpaRate != null && <span>TPA Rate: Rs {p.tpaRate.toLocaleString()}</span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <Label className="text-xs">Est. Cost</Label>
                    <Input type="number" value={p.estimatedCost} onChange={e => updateProcCost(idx, Number(e.target.value))} className="w-28 h-8 text-xs" />
                  </div>
                  <Button size="sm" variant="ghost" className="h-6 text-xs text-red-500" onClick={() => removeProcedure(idx)}>Remove</Button>
                </div>
              ))}
              {form.procedures.length === 0 && <p className="text-sm text-muted-foreground">No procedures added</p>}
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <h3 className="font-semibold">Step 4: Cost Estimate Summary</h3>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Room Type</Label>
                <Select value={form.room_type || "general"} onValueChange={v => setForm((f: any) => ({ ...f, room_type: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="general">General</SelectItem>
                    <SelectItem value="semi_private">Semi Private</SelectItem>
                    <SelectItem value="private">Private</SelectItem>
                    <SelectItem value="deluxe">Deluxe</SelectItem>
                    <SelectItem value="icu">ICU</SelectItem>
                    <SelectItem value="nicu">NICU</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Room Charges / Day</Label>
                <Input type="number" value={form.room_charges_per_day || 0} onChange={e => {
                  setForm((f: any) => ({ ...f, room_charges_per_day: Number(e.target.value) }));
                  setTimeout(recalcTotal, 0);
                }} />
              </div>
              <div>
                <Label>Expected Length of Stay (days)</Label>
                <Input type="number" value={form.expected_los || 1} onChange={e => {
                  setForm((f: any) => ({ ...f, expected_los: Number(e.target.value) }));
                  setTimeout(recalcTotal, 0);
                }} />
              </div>
            </div>
            <div className="border rounded-lg p-4 space-y-2">
              <h4 className="font-medium text-sm">Cost Breakdown</h4>
              {form.procedures.map((p: any, idx: number) => (
                <div key={idx} className="flex justify-between text-sm">
                  <span>{p.name}</span>
                  <span className="font-mono">Rs {Number(p.estimatedCost || 0).toLocaleString()}</span>
                </div>
              ))}
              <div className="flex justify-between text-sm">
                <span>Room Charges ({form.expected_los || 1} days x Rs {(form.room_charges_per_day || 0).toLocaleString()})</span>
                <span className="font-mono">Rs {((form.room_charges_per_day || 0) * (form.expected_los || 1)).toLocaleString()}</span>
              </div>
              <div className="border-t pt-2 flex justify-between font-semibold">
                <span>Total Estimated Cost</span>
                <span className="font-mono text-lg">Rs {Number(form.estimated_cost || 0).toLocaleString()}</span>
              </div>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <h3 className="font-semibold">Step 5: Documents Checklist</h3>
            <div className="space-y-2">
              {form.documents_checklist.map((doc: any, idx: number) => (
                <div key={idx} className="flex items-center gap-3 border rounded px-3 py-2">
                  <input type="checkbox" checked={doc.uploaded} onChange={() => toggleDocCheck(idx)} className="h-4 w-4" />
                  <span className="flex-1 text-sm">
                    {doc.name}
                    {doc.required && <span className="text-red-500 ml-1">*</span>}
                  </span>
                  <Badge variant={doc.uploaded ? "default" : "outline"} className="text-xs">
                    {doc.uploaded ? "Ready" : "Pending"}
                  </Badge>
                </div>
              ))}
            </div>
            <div className="text-xs text-muted-foreground">
              * Required documents. Actual file uploads can be done after creating the pre-auth request.
            </div>
          </div>
        )}

        {step === 5 && (
          <div className="space-y-4">
            <h3 className="font-semibold">Step 6: Review & Submit</h3>
            <div className="grid grid-cols-2 gap-4 border rounded-lg p-4">
              <div><Label className="text-xs text-muted-foreground">Patient ID</Label><p className="text-sm font-medium">{form.patient_name || `#${form.patient_id}`}</p></div>
              <div><Label className="text-xs text-muted-foreground">Doctor</Label><p className="text-sm font-medium">{form.doctor_name || `#${form.doctor_id || "N/A"}`}</p></div>
              <div><Label className="text-xs text-muted-foreground">Admission Type</Label><p className="text-sm font-medium capitalize">{form.admission_type}</p></div>
              <div><Label className="text-xs text-muted-foreground">TAT</Label><p className="text-sm font-medium">{form.admission_type === "emergency" ? "2 hours" : "6 hours"}</p></div>
              <div className="col-span-2">
                <Label className="text-xs text-muted-foreground">Diagnoses</Label>
                <div className="flex flex-wrap gap-1 mt-1">
                  {form.diagnosis_codes.map((d: any) => <Badge key={d.code} variant="outline" className="text-xs">{d.code}: {d.description}</Badge>)}
                </div>
              </div>
              <div className="col-span-2">
                <Label className="text-xs text-muted-foreground">Procedures ({form.procedures.length})</Label>
                {form.procedures.map((p: any, i: number) => (
                  <div key={i} className="text-sm flex justify-between mt-1">
                    <span>{p.name}</span>
                    <span className="font-mono">Rs {p.estimatedCost.toLocaleString()}</span>
                  </div>
                ))}
              </div>
              <div><Label className="text-xs text-muted-foreground">Room</Label><p className="text-sm">{form.room_type} - Rs {form.room_charges_per_day}/day x {form.expected_los} days</p></div>
              <div><Label className="text-xs text-muted-foreground">Total Estimate</Label><p className="text-lg font-bold font-mono">Rs {Number(form.estimated_cost || 0).toLocaleString()}</p></div>
            </div>
            <div>
              <Label>Notes</Label>
              <Textarea value={form.notes || ""} onChange={e => setForm((f: any) => ({ ...f, notes: e.target.value }))} placeholder="Additional notes..." />
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between border-t pt-4">
        <Button variant="outline" onClick={step === 0 ? onCancel : () => setStep(step - 1)}>
          {step === 0 ? "Cancel" : "Previous"}
        </Button>
        <div className="flex gap-2">
          {step === 5 && (
            <>
              <Button variant="outline" onClick={() => handleSubmit(true)} disabled={createMut.isPending}>Save as Draft</Button>
              <Button onClick={() => handleSubmit(false)} disabled={createMut.isPending}>Submit Pre-Auth</Button>
            </>
          )}
          {step < 5 && (
            <Button onClick={() => setStep(step + 1)} disabled={!canNext()}>
              Next <ChevronRight className="h-4 w-4 ml-1" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function DetailView({ id, onBack, onOpenQuery, onOpenEnhancement }: { id: number; onBack: () => void; onOpenQuery: () => void; onOpenEnhancement: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showApproval, setShowApproval] = useState(false);
  const [showDenial, setShowDenial] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [approvalForm, setApprovalForm] = useState<any>({});
  const [denialForm, setDenialForm] = useState<any>({});
  const [uploadForm, setUploadForm] = useState<any>({});

  const { data: pa } = useQuery({ queryKey: ["preauth", "detail", id], queryFn: () => apiFetch(`/preauth/requests/${id}`) });
  const { data: approvals = [] } = useQuery({ queryKey: ["preauth", "approvals", id], queryFn: () => apiFetch(`/preauth/approvals/${id}`) });
  const { data: queries = [] } = useQuery({ queryKey: ["preauth", "queries", id], queryFn: () => apiFetch(`/preauth/queries/${id}`) });
  const { data: docs = [] } = useQuery({ queryKey: ["preauth", "documents", id], queryFn: () => apiFetch(`/preauth/documents/${id}`) });

  const statusMut = useMutation({
    mutationFn: (data: any) => apiPost(`/preauth/requests/${id}/status`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["preauth"] }); toast({ title: "Status updated" }); },
  });
  const approvalMut = useMutation({
    mutationFn: (data: any) => apiPost("/preauth/approvals", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["preauth"] }); setShowApproval(false); toast({ title: "Approval recorded" }); },
  });
  const denialMut = useMutation({
    mutationFn: (data: any) => apiPost(`/preauth/requests/${id}/status`, { status: "denied", ...data }),
    onSuccess: async () => {
      if (denialForm.denial_reason) {
        await apiPatch(`/preauth/requests/${id}`, { denial_reason: denialForm.denial_reason, denial_category: denialForm.denial_category });
      }
      qc.invalidateQueries({ queryKey: ["preauth"] }); setShowDenial(false); toast({ title: "Denial recorded" });
    },
  });
  const uploadMut = useMutation({
    mutationFn: (data: any) => apiPost("/preauth/documents", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["preauth", "documents"] }); setShowUpload(false); toast({ title: "Document added" }); },
  });
  const markSubmittedMut = useMutation({
    mutationFn: (docId: number) => apiPatch(`/preauth/documents/${docId}/mark-submitted`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["preauth", "documents"] }); toast({ title: "Marked submitted" }); },
  });
  const emailMut = useMutation({
    mutationFn: () => apiPost(`/preauth/requests/${id}/submit-email`, {}),
    onSuccess: (res) => { qc.invalidateQueries({ queryKey: ["preauth"] }); toast({ title: "Email composed", description: `To: ${res.email?.to}` }); },
  });
  const portalMut = useMutation({
    mutationFn: () => apiPost(`/preauth/requests/${id}/submit-portal`, {}),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["preauth"] });
      if (res.portal_url) window.open(res.portal_url, "_blank");
      toast({ title: "Portal submission logged" });
    },
  });

  if (!pa) return <div className="text-sm text-muted-foreground p-4">Loading...</div>;

  const procedures = pa.procedures || [];
  const diagCodes = pa.diagnosis_codes || [];
  const statusLog = pa.status_log || [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-3">
            <h2 className="text-xl font-bold font-mono">{pa.preauth_number}</h2>
            <StatusBadge status={pa.status} />
            <TatBadge deadline={pa.tat_deadline} admissionType={pa.admission_type} />
          </div>
          <p className="text-sm text-muted-foreground mt-1">
            {pa.patient_name} | Dr. {pa.doctor_name || "N/A"} | {pa.tpa_name || "No TPA"}
          </p>
        </div>
        <div className="flex gap-2">
          {pa.status === "draft" && (
            <Button size="sm" onClick={() => statusMut.mutate({ status: "submitted", user: "admin" })}>
              <Send className="h-4 w-4 mr-1" /> Submit
            </Button>
          )}
          {pa.status === "submitted" && (
            <Button size="sm" variant="outline" onClick={() => statusMut.mutate({ status: "acknowledged", user: "admin" })}>
              Acknowledge
            </Button>
          )}
          {["submitted", "acknowledged"].includes(pa.status) && (
            <>
              <Button size="sm" className="bg-green-600 hover:bg-green-700" onClick={() => { setApprovalForm({ preauth_id: id, approval_type: "full", approved_amount: pa.estimated_cost || 0 }); setShowApproval(true); }}>
                <CheckCircle className="h-4 w-4 mr-1" /> Approve
              </Button>
              <Button size="sm" variant="destructive" onClick={() => { setDenialForm({}); setShowDenial(true); }}>
                <XCircle className="h-4 w-4 mr-1" /> Deny
              </Button>
            </>
          )}
          {["approved", "partially_approved"].includes(pa.status) && (
            <Button size="sm" variant="outline" onClick={onOpenEnhancement}>
              <ArrowUpRight className="h-4 w-4 mr-1" /> Enhancement
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-4">
          <div className="border rounded-lg p-4 space-y-3">
            <h3 className="font-semibold text-sm">Patient & Admission Details</h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
              <div><span className="text-xs text-muted-foreground block">Patient</span>{pa.patient_name}</div>
              <div><span className="text-xs text-muted-foreground block">DOB</span>{pa.patient_dob ? new Date(pa.patient_dob).toLocaleDateString() : "N/A"}</div>
              <div><span className="text-xs text-muted-foreground block">Gender</span>{pa.patient_gender || "N/A"}</div>
              <div><span className="text-xs text-muted-foreground block">Phone</span>{pa.patient_phone || "N/A"}</div>
              <div><span className="text-xs text-muted-foreground block">Doctor</span>{pa.doctor_name || "N/A"}</div>
              <div><span className="text-xs text-muted-foreground block">Specialization</span>{pa.doctor_specialization || "N/A"}</div>
              <div><span className="text-xs text-muted-foreground block">Admission Type</span><span className="capitalize">{pa.admission_type}</span></div>
              <div><span className="text-xs text-muted-foreground block">Policy No.</span>{pa.policy_number || "N/A"}</div>
            </div>
          </div>

          <div className="border rounded-lg p-4 space-y-2">
            <h3 className="font-semibold text-sm">Diagnosis</h3>
            <div className="flex flex-wrap gap-1">
              {diagCodes.map((d: any) => <Badge key={d.code} variant="outline" className="text-xs">{d.code}: {d.description}</Badge>)}
              {diagCodes.length === 0 && <span className="text-sm text-muted-foreground">None</span>}
            </div>
          </div>

          <div className="border rounded-lg p-4 space-y-2">
            <h3 className="font-semibold text-sm">Procedures & Cost Estimate</h3>
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-muted-foreground border-b"><th className="text-left py-1">Procedure</th><th className="text-left py-1">CPT</th><th className="text-right py-1">TPA Rate</th><th className="text-right py-1">Estimate</th></tr></thead>
              <tbody>
                {procedures.map((p: any, i: number) => (
                  <tr key={i} className="border-b"><td className="py-1">{p.name}</td><td className="py-1 font-mono text-xs">{p.cptCode || "-"}</td><td className="py-1 text-right font-mono text-xs">{p.tpaRate != null ? `Rs ${p.tpaRate.toLocaleString()}` : "-"}</td><td className="py-1 text-right font-mono text-xs">Rs {Number(p.estimatedCost || 0).toLocaleString()}</td></tr>
                ))}
                <tr className="border-b"><td className="py-1">Room ({pa.expected_los || 1} days)</td><td></td><td></td><td className="py-1 text-right font-mono text-xs">Rs {((pa.room_charges_per_day || 0) * (pa.expected_los || 1)).toLocaleString()}</td></tr>
              </tbody>
              <tfoot><tr className="font-semibold"><td colSpan={3} className="py-2">Total</td><td className="py-2 text-right font-mono">Rs {Number(pa.estimated_cost || 0).toLocaleString()}</td></tr></tfoot>
            </table>
          </div>

          {approvals.length > 0 && (
            <div className="border rounded-lg p-4 space-y-2">
              <h3 className="font-semibold text-sm">Approvals</h3>
              {approvals.map((a: any) => (
                <div key={a.id} className="bg-green-50 rounded p-3 text-sm space-y-1">
                  <div className="flex justify-between">
                    <span className="font-medium capitalize">{a.approval_type} Approval</span>
                    <span className="font-mono font-bold text-green-700">Rs {Number(a.approved_amount).toLocaleString()}</span>
                  </div>
                  {a.approval_number && <div className="text-xs text-muted-foreground">Approval #: {a.approval_number}</div>}
                  {a.remarks && <div className="text-xs">{a.remarks}</div>}
                  <div className="text-xs text-muted-foreground">Recorded: {new Date(a.created_at).toLocaleString()}</div>
                </div>
              ))}
            </div>
          )}

          {pa.status === "denied" && (
            <div className="border border-red-200 rounded-lg p-4 bg-red-50 space-y-2">
              <h3 className="font-semibold text-sm text-red-700">Denial Details</h3>
              {pa.denial_reason && <p className="text-sm">{pa.denial_reason}</p>}
              {pa.denial_category && <Badge variant="outline" className="text-xs">{pa.denial_category}</Badge>}
              <div className="pt-2">
                <Button size="sm" variant="outline" className="text-xs" onClick={() => toast({ title: "Appeal workflow", description: "Appeal functionality will be available soon" })}>
                  File Appeal (Coming Soon)
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div className="border rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm">Submission</h3>
            </div>
            <div className="space-y-2">
              <Button size="sm" variant="outline" className="w-full justify-start text-xs" onClick={() => emailMut.mutate()} disabled={!pa.tpa_email}>
                <Mail className="h-3 w-3 mr-2" /> Email to TPA
                {pa.tpa_email && <span className="ml-auto text-muted-foreground truncate max-w-[120px]">{pa.tpa_email}</span>}
              </Button>
              <Button size="sm" variant="outline" className="w-full justify-start text-xs" onClick={() => portalMut.mutate()}>
                <Globe className="h-3 w-3 mr-2" /> Portal Submission
                {pa.tpa_portal_url && <ExternalLink className="h-3 w-3 ml-auto" />}
              </Button>
            </div>
            {pa.submitted_at && (
              <div className="text-xs text-muted-foreground">
                Last submitted: {new Date(pa.submitted_at).toLocaleString()}
                {pa.submission_mode && ` via ${pa.submission_mode.replace(/_/g, " ")}`}
              </div>
            )}
          </div>

          <div className="border rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm">Queries ({queries.length})</h3>
              <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={onOpenQuery}>
                <MessageSquare className="h-3 w-3 mr-1" /> Manage
              </Button>
            </div>
            {queries.slice(0, 3).map((q: any) => (
              <div key={q.id} className={`text-xs rounded p-2 ${q.status === "pending" ? "bg-amber-50" : "bg-green-50"}`}>
                <div className="font-medium truncate">{q.query_text}</div>
                <div className="text-muted-foreground mt-1">
                  {q.status === "pending" ? "Awaiting response" : "Responded"}
                  {q.response_deadline && ` | Due: ${new Date(q.response_deadline).toLocaleDateString()}`}
                </div>
              </div>
            ))}
            {queries.length === 0 && <p className="text-xs text-muted-foreground">No queries</p>}
          </div>

          <div className="border rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm">Documents ({docs.length})</h3>
              <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => { setUploadForm({ preauth_id: id }); setShowUpload(true); }}>
                <Upload className="h-3 w-3 mr-1" /> Upload
              </Button>
            </div>
            {docs.filter((d: any) => !d.replaced_by_doc_id).map((d: any) => (
              <div key={d.id} className="flex items-center justify-between text-xs border-b pb-1">
                <div>
                  <div className="font-medium">{d.document_name}</div>
                  <div className="text-muted-foreground">v{d.version} | {d.document_type}</div>
                </div>
                <div className="flex items-center gap-1">
                  {d.is_submitted_to_tpa ? (
                    <Badge className="text-[10px] bg-green-100 text-green-700">Sent</Badge>
                  ) : (
                    <Button size="sm" variant="ghost" className="h-5 text-[10px]" onClick={() => markSubmittedMut.mutate(d.id)}>Mark Sent</Button>
                  )}
                </div>
              </div>
            ))}
            {docs.length === 0 && <p className="text-xs text-muted-foreground">No documents</p>}
          </div>

          <div className="border rounded-lg p-4 space-y-2">
            <h3 className="font-semibold text-sm">Status Timeline</h3>
            <div className="space-y-2">
              {statusLog.map((log: any, i: number) => (
                <div key={i} className="flex gap-2 text-xs">
                  <div className="w-1.5 h-1.5 rounded-full bg-primary mt-1.5 flex-shrink-0" />
                  <div>
                    <div className="font-medium capitalize">{log.status.replace(/_/g, " ")}</div>
                    <div className="text-muted-foreground">{new Date(log.timestamp).toLocaleString()} by {log.user}</div>
                    {log.notes && <div className="text-muted-foreground">{log.notes}</div>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <Dialog open={showApproval} onOpenChange={setShowApproval}>
        <DialogContent><DialogHeader><DialogTitle>Record Approval</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Approval Type</Label>
              <Select value={approvalForm.approval_type || "full"} onValueChange={v => setApprovalForm((f: any) => ({ ...f, approval_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="full">Full Approval</SelectItem><SelectItem value="partial">Partial Approval</SelectItem></SelectContent>
              </Select>
            </div>
            <div><Label>Approved Amount (Rs)</Label><Input type="number" value={approvalForm.approved_amount || 0} onChange={e => setApprovalForm((f: any) => ({ ...f, approved_amount: Number(e.target.value) }))} /></div>
            <div><Label>Approval Number</Label><Input value={approvalForm.approval_number || ""} onChange={e => setApprovalForm((f: any) => ({ ...f, approval_number: e.target.value }))} /></div>
            <div><Label>Valid From</Label><Input type="datetime-local" value={approvalForm.valid_from || ""} onChange={e => setApprovalForm((f: any) => ({ ...f, valid_from: e.target.value }))} /></div>
            <div><Label>Valid To</Label><Input type="datetime-local" value={approvalForm.valid_to || ""} onChange={e => setApprovalForm((f: any) => ({ ...f, valid_to: e.target.value }))} /></div>
            <div><Label>Remarks</Label><Textarea value={approvalForm.remarks || ""} onChange={e => setApprovalForm((f: any) => ({ ...f, remarks: e.target.value }))} /></div>
          </div>
          <DialogFooter><Button onClick={() => approvalMut.mutate(approvalForm)}>Record Approval</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showDenial} onOpenChange={setShowDenial}>
        <DialogContent><DialogHeader><DialogTitle>Record Denial</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Denial Category</Label>
              <Select value={denialForm.denial_category || "medical"} onValueChange={v => setDenialForm((f: any) => ({ ...f, denial_category: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="medical">Medical Grounds</SelectItem>
                  <SelectItem value="policy">Policy Exclusion</SelectItem>
                  <SelectItem value="documentation">Insufficient Documentation</SelectItem>
                  <SelectItem value="waiting_period">Waiting Period</SelectItem>
                  <SelectItem value="pre_existing">Pre-existing Condition</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label>Denial Reason</Label><Textarea value={denialForm.denial_reason || ""} onChange={e => setDenialForm((f: any) => ({ ...f, denial_reason: e.target.value }))} placeholder="Detailed reason..." /></div>
          </div>
          <DialogFooter><Button variant="destructive" onClick={() => denialMut.mutate({ notes: denialForm.denial_reason })}>Record Denial</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showUpload} onOpenChange={setShowUpload}>
        <DialogContent><DialogHeader><DialogTitle>Upload Document</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Document Name</Label><Input value={uploadForm.document_name || ""} onChange={e => setUploadForm((f: any) => ({ ...f, document_name: e.target.value }))} /></div>
            <div>
              <Label>Document Type</Label>
              <Select value={uploadForm.document_type || "other"} onValueChange={v => setUploadForm((f: any) => ({ ...f, document_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="insurance_card">Insurance Card</SelectItem>
                  <SelectItem value="id_proof">ID Proof</SelectItem>
                  <SelectItem value="preauth_form">Pre-Auth Form</SelectItem>
                  <SelectItem value="prescription">Prescription</SelectItem>
                  <SelectItem value="investigation">Investigation Report</SelectItem>
                  <SelectItem value="discharge_summary">Discharge Summary</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label>File URL (or reference)</Label><Input value={uploadForm.file_url || ""} onChange={e => setUploadForm((f: any) => ({ ...f, file_url: e.target.value }))} placeholder="Enter file path or URL" /></div>
          </div>
          <DialogFooter><Button onClick={() => uploadMut.mutate(uploadForm)} disabled={!uploadForm.document_name}>Upload</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function QueryWorkspace({ preauthId, onBack }: { preauthId: number; onBack: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showAdd, setShowAdd] = useState(false);
  const [queryForm, setQueryForm] = useState<any>({});
  const [responseText, setResponseText] = useState<Record<number, string>>({});

  const { data: queries = [] } = useQuery({ queryKey: ["preauth", "queries", preauthId], queryFn: () => apiFetch(`/preauth/queries/${preauthId}`) });
  const { data: pa } = useQuery({ queryKey: ["preauth", "detail", preauthId], queryFn: () => apiFetch(`/preauth/requests/${preauthId}`) });

  const addQueryMut = useMutation({
    mutationFn: (data: any) => apiPost("/preauth/queries", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["preauth"] }); setShowAdd(false); toast({ title: "Query added" }); },
  });
  const respondMut = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/preauth/queries/${id}/respond`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["preauth"] }); toast({ title: "Response submitted" }); },
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold">Query Workspace</h2>
          <p className="text-sm text-muted-foreground">{pa?.preauth_number} - {pa?.patient_name}</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => { setQueryForm({ preauth_id: preauthId }); setShowAdd(true); }}>
            <Plus className="h-4 w-4 mr-1" /> Add TPA Query
          </Button>
          <Button size="sm" variant="outline" onClick={onBack}>
            <ChevronLeft className="h-4 w-4 mr-1" /> Back
          </Button>
        </div>
      </div>

      <div className="space-y-4">
        {queries.map((q: any) => (
          <div key={q.id} className={`border rounded-lg p-4 space-y-3 ${q.status === "pending" ? "border-amber-200 bg-amber-50/30" : "border-green-200 bg-green-50/30"}`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Badge variant={q.status === "pending" ? "destructive" : "default"} className="text-xs">
                  {q.status === "pending" ? "Pending Response" : "Responded"}
                </Badge>
                <span className="text-xs text-muted-foreground">From: {q.query_from}</span>
              </div>
              <div className="text-xs text-muted-foreground">
                {new Date(q.query_date).toLocaleString()}
                {q.response_deadline && (
                  <span className={`ml-2 font-medium ${new Date(q.response_deadline) < new Date() ? "text-red-600" : "text-amber-600"}`}>
                    Due: {new Date(q.response_deadline).toLocaleDateString()}
                  </span>
                )}
              </div>
            </div>
            <div className="bg-white rounded p-3 text-sm border">
              <Label className="text-xs text-muted-foreground">Query</Label>
              <p className="mt-1">{q.query_text}</p>
            </div>
            {q.status === "responded" && q.response_text && (
              <div className="bg-green-50 rounded p-3 text-sm border border-green-200">
                <Label className="text-xs text-muted-foreground">Response</Label>
                <p className="mt-1">{q.response_text}</p>
                <p className="text-xs text-muted-foreground mt-2">By {q.responded_by} on {q.response_date ? new Date(q.response_date).toLocaleString() : ""}</p>
              </div>
            )}
            {q.status === "pending" && (
              <div className="space-y-2">
                <Textarea
                  value={responseText[q.id] || ""}
                  onChange={e => setResponseText(prev => ({ ...prev, [q.id]: e.target.value }))}
                  placeholder="Type your response..."
                  rows={3}
                />
                <Button size="sm" onClick={() => respondMut.mutate({ id: q.id, data: { response_text: responseText[q.id], responded_by: "admin" } })}
                  disabled={!responseText[q.id]}>
                  <Send className="h-3 w-3 mr-1" /> Send Response
                </Button>
              </div>
            )}
          </div>
        ))}
        {queries.length === 0 && (
          <div className="text-center py-8 text-muted-foreground">
            <MessageSquare className="h-8 w-8 mx-auto mb-2 opacity-30" />
            <p>No queries yet</p>
          </div>
        )}
      </div>

      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent><DialogHeader><DialogTitle>Add TPA Query</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Query Text</Label><Textarea value={queryForm.query_text || ""} onChange={e => setQueryForm((f: any) => ({ ...f, query_text: e.target.value }))} placeholder="Enter query from TPA..." rows={4} /></div>
            <div><Label>Response Deadline</Label><Input type="datetime-local" value={queryForm.response_deadline || ""} onChange={e => setQueryForm((f: any) => ({ ...f, response_deadline: e.target.value }))} /></div>
          </div>
          <DialogFooter><Button onClick={() => addQueryMut.mutate(queryForm)} disabled={!queryForm.query_text}>Add Query</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EnhancementForm({ parentId, onComplete, onCancel }: { parentId: number; onComplete: (id: number) => void; onCancel: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState<any>({ procedures: [], notes: "" });
  const [procSearch, setProcSearch] = useState("");

  const { data: parent } = useQuery({ queryKey: ["preauth", "detail", parentId], queryFn: () => apiFetch(`/preauth/requests/${parentId}`) });
  const { data: approvals = [] } = useQuery({ queryKey: ["preauth", "approvals", parentId], queryFn: () => apiFetch(`/preauth/approvals/${parentId}`) });
  const { data: procRates = [] } = useQuery({
    queryKey: ["proc-rates-enh", procSearch, parent?.tpa_id],
    queryFn: () => apiFetch(`/tpa/procedure-rates?search=${procSearch}${parent?.tpa_id ? `&tpa_id=${parent.tpa_id}` : ""}`),
    enabled: procSearch.length >= 2,
  });

  const createMut = useMutation({
    mutationFn: (data: any) => apiPost("/preauth/requests", data),
    onSuccess: (res) => { onComplete(res.data.id); },
    onError: (e: any) => { toast({ title: "Error", description: e.message, variant: "destructive" }); },
  });

  if (!parent) return <div className="text-sm text-muted-foreground p-4">Loading...</div>;

  const totalApproved = approvals.reduce((sum: number, a: any) => sum + Number(a.approved_amount || 0), 0);
  const additionalCost = form.procedures.reduce((sum: number, p: any) => sum + Number(p.estimatedCost || 0), 0);

  const addProcedure = (proc: any) => {
    const newProc = {
      name: proc.procedure_name || proc.name,
      cptCode: proc.cpt_code || proc.cptCode || null,
      icd10Code: proc.icd10_code || proc.icd10Code || null,
      estimatedCost: Number(proc.package_rate || 0),
      tpaRate: Number(proc.package_rate || 0),
      category: proc.procedure_category || "surgical",
    };
    setForm((f: any) => ({ ...f, procedures: [...f.procedures, newProc] }));
    setProcSearch("");
  };

  const handleSubmit = () => {
    createMut.mutate({
      patient_id: parent.patient_id,
      doctor_id: parent.doctor_id,
      tpa_id: parent.tpa_id,
      admission_id: parent.admission_id,
      policy_number: parent.policy_number,
      insurance_card_number: parent.insurance_card_number,
      request_type: "enhancement",
      admission_type: parent.admission_type,
      status: "submitted",
      diagnosis_codes: parent.diagnosis_codes || [],
      procedures: form.procedures,
      estimated_cost: additionalCost,
      room_type: parent.room_type,
      room_charges_per_day: parent.room_charges_per_day,
      expected_los: parent.expected_los,
      documents_checklist: [],
      parent_preauth_id: parentId,
      notes: form.notes,
    });
  };

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">Enhancement Request</h2>
      <p className="text-sm text-muted-foreground">Linked to: {parent.preauth_number}</p>

      <div className="border rounded-lg p-4 space-y-2">
        <h3 className="font-semibold text-sm">Original Approval Summary</h3>
        <div className="grid grid-cols-3 gap-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">Original Estimated</span><span className="font-mono font-medium">Rs {Number(parent.estimated_cost || 0).toLocaleString()}</span></div>
          <div><span className="text-xs text-muted-foreground block">Approved Amount</span><span className="font-mono font-medium text-green-600">Rs {totalApproved.toLocaleString()}</span></div>
          <div><span className="text-xs text-muted-foreground block">Status</span><StatusBadge status={parent.status} /></div>
        </div>
      </div>

      <div className="space-y-3">
        <h3 className="font-semibold text-sm">Additional Items</h3>
        <div className="flex gap-2">
          <Input placeholder="Search procedure..." value={procSearch} onChange={e => setProcSearch(e.target.value)} className="flex-1" />
          <Button size="sm" variant="outline" onClick={() => { if (procSearch) addProcedure({ procedure_name: procSearch, package_rate: 0 }); }}>Add Manual</Button>
        </div>
        {procSearch.length >= 2 && procRates.length > 0 && (
          <div className="border rounded p-2 max-h-32 overflow-y-auto space-y-1">
            {procRates.slice(0, 5).map((p: any) => (
              <button key={p.id} onClick={() => addProcedure(p)} className="w-full text-left px-2 py-1 rounded text-sm hover:bg-muted flex justify-between">
                <span>{p.procedure_name}</span>
                <span className="font-mono text-xs">Rs {Number(p.package_rate || 0).toLocaleString()}</span>
              </button>
            ))}
          </div>
        )}
        {form.procedures.map((p: any, idx: number) => (
          <div key={idx} className="flex items-center gap-2 bg-muted/50 rounded px-3 py-2 text-sm">
            <div className="flex-1 font-medium">{p.name}</div>
            <Input type="number" value={p.estimatedCost} onChange={e => {
              const procs = [...form.procedures];
              procs[idx] = { ...procs[idx], estimatedCost: Number(e.target.value) };
              setForm((f: any) => ({ ...f, procedures: procs }));
            }} className="w-28 h-8 text-xs" />
            <Button size="sm" variant="ghost" className="h-6 text-xs text-red-500" onClick={() => setForm((f: any) => ({ ...f, procedures: f.procedures.filter((_: any, i: number) => i !== idx) }))}>Remove</Button>
          </div>
        ))}
      </div>

      <div className="border rounded-lg p-4 space-y-2 bg-blue-50">
        <h3 className="font-semibold text-sm">Enhancement Summary</h3>
        <div className="grid grid-cols-3 gap-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">Already Approved</span><span className="font-mono">Rs {totalApproved.toLocaleString()}</span></div>
          <div><span className="text-xs text-muted-foreground block">Additional Amount</span><span className="font-mono">Rs {additionalCost.toLocaleString()}</span></div>
          <div><span className="text-xs text-muted-foreground block">New Total</span><span className="font-mono font-bold text-lg">Rs {(totalApproved + additionalCost).toLocaleString()}</span></div>
        </div>
      </div>

      <div><Label>Notes</Label><Textarea value={form.notes} onChange={e => setForm((f: any) => ({ ...f, notes: e.target.value }))} placeholder="Reason for enhancement..." /></div>

      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onCancel}>Cancel</Button>
        <Button onClick={handleSubmit} disabled={form.procedures.length === 0 || createMut.isPending}>Submit Enhancement</Button>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const config = STATUS_CONFIG[status] || { label: status, color: "bg-gray-100 text-gray-700" };
  return <span className={`px-2 py-0.5 rounded text-xs font-medium ${config.color}`}>{config.label}</span>;
}

function TatBadge({ deadline, admissionType }: { deadline: string | null; admissionType?: string }) {
  if (!deadline) return null;
  const now = Date.now();
  const dl = new Date(deadline).getTime();
  const remaining = dl - now;
  const totalMs = admissionType === "emergency" ? 2 * 3600000 : 6 * 3600000;
  const pct = Math.max(0, remaining / totalMs);

  if (remaining < 0) {
    const overMs = Math.abs(remaining);
    const overH = Math.floor(overMs / 3600000);
    const overM = Math.floor((overMs % 3600000) / 60000);
    return (
      <span className="flex items-center gap-1 text-xs font-medium text-red-600 bg-red-50 px-1.5 py-0.5 rounded">
        <Clock className="h-3 w-3" /> -{overH}h {overM}m
      </span>
    );
  }

  const h = Math.floor(remaining / 3600000);
  const m = Math.floor((remaining % 3600000) / 60000);
  const color = pct > 0.5 ? "text-green-600 bg-green-50" : pct > 0.25 ? "text-yellow-600 bg-yellow-50" : "text-red-600 bg-red-50";

  return (
    <span className={`flex items-center gap-1 text-xs font-medium px-1.5 py-0.5 rounded ${color}`}>
      <Clock className="h-3 w-3" /> {h}h {m}m
    </span>
  );
}

const ICD10_SAMPLE = [
  { code: "I21.0", desc: "Acute transmural MI of anterior wall" },
  { code: "I21.1", desc: "Acute transmural MI of inferior wall" },
  { code: "I21.9", desc: "Acute myocardial infarction, unspecified" },
  { code: "J18.0", desc: "Bronchopneumonia, unspecified organism" },
  { code: "J18.9", desc: "Pneumonia, unspecified organism" },
  { code: "K35.80", desc: "Unspecified acute appendicitis" },
  { code: "K80.00", desc: "Calculus of gallbladder with acute cholecystitis" },
  { code: "K80.10", desc: "Calculus of gallbladder with chronic cholecystitis" },
  { code: "M17.11", desc: "Primary osteoarthritis, right knee" },
  { code: "M17.12", desc: "Primary osteoarthritis, left knee" },
  { code: "N20.0", desc: "Calculus of kidney" },
  { code: "N40.1", desc: "Benign prostatic hyperplasia with LUTS" },
  { code: "C50.911", desc: "Malignant neoplasm of unspecified site of right female breast" },
  { code: "C34.90", desc: "Malignant neoplasm of unspecified part of bronchus or lung" },
  { code: "E11.9", desc: "Type 2 diabetes mellitus without complications" },
  { code: "I10", desc: "Essential (primary) hypertension" },
  { code: "J44.1", desc: "COPD with acute exacerbation" },
  { code: "K40.90", desc: "Unilateral inguinal hernia without obstruction or gangrene" },
  { code: "S72.001A", desc: "Fracture of unspecified part of neck of right femur" },
  { code: "O80", desc: "Encounter for full-term uncomplicated delivery" },
  { code: "O82", desc: "Encounter for cesarean delivery without indication" },
  { code: "Z51.11", desc: "Encounter for antineoplastic chemotherapy" },
  { code: "G40.909", desc: "Epilepsy, unspecified, not intractable" },
  { code: "I63.9", desc: "Cerebral infarction, unspecified" },
  { code: "N18.6", desc: "End stage renal disease" },
];
