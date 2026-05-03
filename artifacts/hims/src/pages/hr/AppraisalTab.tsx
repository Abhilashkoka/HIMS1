import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  Plus, ArrowLeft, ChevronRight, Star, CheckCircle, Clock,
  Users, User, UserCheck, FileSignature, Target, Award,
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

function useFetch<T>(key: readonly unknown[], url: string, enabled = true) {
  return useQuery<T>({
    queryKey: key as unknown[],
    queryFn: async () => { const r = await authFetch(`${API}${url}`); if (!r.ok) throw new Error(`${r.status}`); return r.json(); },
    enabled,
  });
}

const STATUSES: Record<string, { label: string; color: string }> = {
  pending: { label: "Pending", color: "bg-zinc-100 text-zinc-700" },
  "self-assessed": { label: "Self-Assessed", color: "bg-blue-50 text-blue-700" },
  "peer-reviewed": { label: "Peer Reviewed", color: "bg-amber-50 text-amber-700" },
  completed: { label: "Completed", color: "bg-emerald-50 text-emerald-700" },
};

const STEPS = [
  { key: "pending", label: "Pending", icon: Clock },
  { key: "self-assessed", label: "Self-Assessment", icon: User },
  { key: "peer-reviewed", label: "Peer Review", icon: Users },
  { key: "completed", label: "HOD Sign-off", icon: CheckCircle },
];

function StatusBadge({ status }: { status: string }) {
  const s = STATUSES[status] || { label: status, color: "bg-zinc-100 text-zinc-700" };
  return <span className={`px-2 py-0.5 rounded text-xs font-medium ${s.color}`}>{s.label}</span>;
}

function RatingStars({ value, max = 10 }: { value: number | string | null; max?: number }) {
  if (value === null || value === undefined) return <span className="text-xs text-zinc-400">--</span>;
  const v = typeof value === "string" ? parseFloat(value) : value;
  return <span className="text-sm font-semibold text-zinc-900">{v.toFixed(1)}<span className="text-zinc-400 font-normal">/{max}</span></span>;
}

function ProgressStepper({ status }: { status: string }) {
  const idx = STEPS.findIndex(s => s.key === status);
  const activeIdx = status === "completed" ? STEPS.length - 1 : idx;
  return (
    <div className="flex items-center gap-1 w-full">
      {STEPS.map((step, i) => {
        const done = i <= activeIdx;
        const Icon = step.icon;
        return (
          <div key={step.key} className="flex items-center flex-1">
            <div className={`flex items-center gap-1.5 px-2 py-1.5 rounded text-xs font-medium ${done ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-400"}`}>
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{step.label}</span>
            </div>
            {i < STEPS.length - 1 && <ChevronRight className={`h-4 w-4 mx-1 ${done ? "text-zinc-900" : "text-zinc-300"}`} />}
          </div>
        );
      })}
    </div>
  );
}

function CycleManager({ onSelectCycle }: { onSelectCycle: (id: number) => void }) {
  const qc = useQueryClient();
  const { data: cycles = [] } = useFetch<any[]>(["appraisal-cycles"], "/hr/appraisal-cycles");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: "", type: "annual", startDate: "", endDate: "" });

  const create = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/appraisal-cycles`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["appraisal-cycles"] }); setOpen(false); setForm({ title: "", type: "annual", startDate: "", endDate: "" }); },
  });

  const activate = useMutation({
    mutationFn: (id: number) => authFetch(`${API}/hr/appraisal-cycles/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "active" }) }).then(r => r.json()),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["appraisal-cycles"] }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-zinc-800">Appraisal Cycles</h3>
          <p className="text-xs text-zinc-500 mt-0.5">Create and manage appraisal periods</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm"><Plus className="h-3.5 w-3.5 mr-1" /> New Cycle</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create Appraisal Cycle</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Title</Label><Input value={form.title} onChange={e => setForm(p => ({ ...p, title: e.target.value }))} placeholder="e.g. Annual Appraisal 2026" /></div>
              <div><Label>Type</Label>
                <Select value={form.type} onValueChange={v => setForm(p => ({ ...p, type: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="annual">Annual</SelectItem>
                    <SelectItem value="half-yearly">Half-Yearly</SelectItem>
                    <SelectItem value="quarterly">Quarterly</SelectItem>
                    <SelectItem value="probation">Probation</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Start Date</Label><Input type="date" value={form.startDate} onChange={e => setForm(p => ({ ...p, startDate: e.target.value }))} /></div>
                <div><Label>End Date</Label><Input type="date" value={form.endDate} onChange={e => setForm(p => ({ ...p, endDate: e.target.value }))} /></div>
              </div>
              <Button className="w-full" onClick={() => create.mutate(form)} disabled={!form.title || !form.startDate || !form.endDate}>Create Cycle</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {cycles.length === 0 ? (
        <div className="text-center py-12 text-zinc-400 text-sm border border-zinc-200 rounded-lg bg-white">No appraisal cycles created yet.</div>
      ) : (
        <div className="border border-zinc-200 rounded-lg bg-white overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-zinc-200 bg-zinc-50"><th className="text-left px-4 py-2 font-medium text-zinc-600">Cycle</th><th className="text-left px-4 py-2 font-medium text-zinc-600">Type</th><th className="text-left px-4 py-2 font-medium text-zinc-600">Period</th><th className="text-left px-4 py-2 font-medium text-zinc-600">Status</th><th className="px-4 py-2"></th></tr></thead>
            <tbody>
              {cycles.map((c: any) => (
                <tr key={c.id} className="border-b border-zinc-100 hover:bg-zinc-50 cursor-pointer" onClick={() => onSelectCycle(c.id)}>
                  <td className="px-4 py-3 font-medium text-zinc-900">{c.title}</td>
                  <td className="px-4 py-3 text-zinc-600 capitalize">{c.type}</td>
                  <td className="px-4 py-3 text-zinc-600">{c.startDate} to {c.endDate}</td>
                  <td className="px-4 py-3">
                    <span className={`px-2 py-0.5 rounded text-xs font-medium ${c.status === "active" ? "bg-emerald-50 text-emerald-700" : c.status === "closed" ? "bg-zinc-100 text-zinc-500" : "bg-amber-50 text-amber-700"}`}>{c.status}</span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {c.status === "draft" && (
                      <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); activate.mutate(c.id); }}>Activate</Button>
                    )}
                    <ChevronRight className="h-4 w-4 text-zinc-400 inline-block ml-2" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function AppraisalList({ cycleId, onBack, onSelect }: { cycleId: number; onBack: () => void; onSelect: (id: number) => void }) {
  const qc = useQueryClient();
  const { data: cycles = [] } = useFetch<any[]>(["appraisal-cycles"], "/hr/appraisal-cycles");
  const cycle = cycles.find((c: any) => c.id === cycleId);
  const { data: appraisals = [] } = useFetch<any[]>(["appraisals", cycleId], `/hr/appraisals?cycleId=${cycleId}`);
  const { data: employees = [] } = useFetch<any[]>(["hr-employees-list"], "/hr/employees");
  const [statusFilter, setStatusFilter] = useState("all");
  const [open, setOpen] = useState(false);
  const [selEmpId, setSelEmpId] = useState("");

  const createSingle = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/appraisals`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["appraisals", cycleId] }); setOpen(false); setSelEmpId(""); },
  });

  const bulkCreate = useMutation({
    mutationFn: () => {
      const activeEmps = employees.filter((e: any) => (e.employee?.status || e.status) === "active");
      const ids = activeEmps.map((e: any) => e.employee?.id || e.id);
      return authFetch(`${API}/hr/appraisals/bulk-create`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cycleId, employeeIds: ids }) }).then(r => r.json());
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["appraisals", cycleId] }),
  });

  const filtered = statusFilter === "all" ? appraisals : appraisals.filter((a: any) => a.status === statusFilter);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" /> Back</Button>
        <div className="flex-1">
          <h3 className="text-sm font-semibold text-zinc-800">{cycle?.title || "Appraisal Cycle"}</h3>
          <p className="text-xs text-zinc-500">{cycle?.startDate} to {cycle?.endDate} -- {cycle?.type}</p>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="self-assessed">Self-Assessed</SelectItem>
            <SelectItem value="peer-reviewed">Peer Reviewed</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex-1" />
        <Button size="sm" variant="outline" onClick={() => bulkCreate.mutate()} disabled={bulkCreate.isPending}>
          <Users className="h-3.5 w-3.5 mr-1" /> Create for All Active
        </Button>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm"><Plus className="h-3.5 w-3.5 mr-1" /> Add Appraisal</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create Appraisal</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Employee</Label>
                <Select value={selEmpId} onValueChange={setSelEmpId}>
                  <SelectTrigger><SelectValue placeholder="Select employee" /></SelectTrigger>
                  <SelectContent>
                    {employees.filter((e: any) => (e.employee?.status || e.status) === "active").map((e: any) => {
                      const emp = e.employee || e;
                      return <SelectItem key={emp.id} value={String(emp.id)}>{emp.firstName} {emp.lastName} ({emp.employeeCode})</SelectItem>;
                    })}
                  </SelectContent>
                </Select>
              </div>
              <Button className="w-full" onClick={() => createSingle.mutate({ employeeId: parseInt(selEmpId), cycleId })} disabled={!selEmpId}>Create</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {filtered.length === 0 ? (
        <div className="text-center py-12 text-zinc-400 text-sm border border-zinc-200 rounded-lg bg-white">No appraisals found.</div>
      ) : (
        <div className="border border-zinc-200 rounded-lg bg-white overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-zinc-200 bg-zinc-50">
              <th className="text-left px-4 py-2 font-medium text-zinc-600">Employee</th>
              <th className="text-left px-4 py-2 font-medium text-zinc-600">Code</th>
              <th className="text-left px-4 py-2 font-medium text-zinc-600">Department</th>
              <th className="text-left px-4 py-2 font-medium text-zinc-600">Status</th>
              <th className="text-left px-4 py-2 font-medium text-zinc-600">Self</th>
              <th className="text-left px-4 py-2 font-medium text-zinc-600">Peer</th>
              <th className="text-left px-4 py-2 font-medium text-zinc-600">HOD</th>
              <th className="text-left px-4 py-2 font-medium text-zinc-600">Final</th>
            </tr></thead>
            <tbody>
              {filtered.map((a: any) => (
                <tr key={a.id} className="border-b border-zinc-100 hover:bg-zinc-50 cursor-pointer" onClick={() => onSelect(a.id)}>
                  <td className="px-4 py-3 font-medium text-zinc-900">{a.employeeName}</td>
                  <td className="px-4 py-3 text-zinc-500 text-xs font-mono">{a.employeeCode}</td>
                  <td className="px-4 py-3 text-zinc-600">{a.department || "--"}</td>
                  <td className="px-4 py-3"><StatusBadge status={a.status} /></td>
                  <td className="px-4 py-3"><RatingStars value={a.selfRating} /></td>
                  <td className="px-4 py-3"><RatingStars value={a.peerRating} /></td>
                  <td className="px-4 py-3"><RatingStars value={a.hodRating} /></td>
                  <td className="px-4 py-3"><RatingStars value={a.finalRating} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function AppraisalDetail({ appraisalId, onBack }: { appraisalId: number; onBack: () => void }) {
  const qc = useQueryClient();
  const { data: detail } = useFetch<any>(["appraisal-detail", appraisalId], `/hr/appraisals/${appraisalId}`);
  const { data: employees = [] } = useFetch<any[]>(["hr-employees-list"], "/hr/employees");
  const [subTab, setSubTab] = useState<"overview" | "kras" | "self" | "peer" | "hod">("overview");
  const [kraForm, setKraForm] = useState({ title: "", description: "", weightage: "", target: "" });
  const [kraOpen, setKraOpen] = useState(false);
  const [selfForm, setSelfForm] = useState({ selfRating: "", selfComments: "" });
  const [peerForm, setPeerForm] = useState({ peerReviewerId: "", peerRating: "", peerComments: "" });
  const [hodForm, setHodForm] = useState({ hodRating: "", hodComments: "", finalRating: "", recommendation: "" });

  const addKra = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/kras`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["appraisal-detail", appraisalId] }); setKraOpen(false); setKraForm({ title: "", description: "", weightage: "", target: "" }); },
  });

  const updateKra = useMutation({
    mutationFn: ({ id, ...data }: any) => authFetch(`${API}/hr/kras/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => r.json()),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["appraisal-detail", appraisalId] }),
  });

  const deleteKra = useMutation({
    mutationFn: (id: number) => authFetch(`${API}/hr/kras/${id}`, { method: "DELETE" }).then(r => r.json()),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["appraisal-detail", appraisalId] }),
  });

  const selfAssess = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/appraisals/${appraisalId}/self-assess`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["appraisal-detail", appraisalId] }),
  });

  const peerReview = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/appraisals/${appraisalId}/peer-review`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["appraisal-detail", appraisalId] }),
  });

  const hodSignoff = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/appraisals/${appraisalId}/hod-signoff`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["appraisal-detail", appraisalId] }),
  });

  if (!detail) return <div className="flex items-center justify-center py-20"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-zinc-900" /></div>;

  const totalWeightage = (detail.kras || []).reduce((s: number, k: any) => s + parseFloat(k.weightage || 0), 0);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" /> Back</Button>
        <div className="flex-1">
          <h3 className="text-sm font-semibold text-zinc-800">{detail.employeeName}</h3>
          <p className="text-xs text-zinc-500">{detail.employeeCode} -- {detail.department || "No Dept"} -- {detail.designation || "No Designation"}</p>
        </div>
        <StatusBadge status={detail.status} />
      </div>

      <ProgressStepper status={detail.status} />

      <div className="flex gap-1 border-b border-zinc-200">
        {(["overview", "kras", "self", "peer", "hod"] as const).map(t => (
          <button key={t} onClick={() => setSubTab(t)} className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors ${subTab === t ? "border-zinc-900 text-zinc-900" : "border-transparent text-zinc-500 hover:text-zinc-700"}`}>
            {t === "overview" && "Overview"}
            {t === "kras" && "KRAs"}
            {t === "self" && "Self-Assessment"}
            {t === "peer" && "Peer Review"}
            {t === "hod" && "HOD Sign-off"}
          </button>
        ))}
      </div>

      {subTab === "overview" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-white border border-zinc-200 rounded-lg p-4 space-y-3">
            <h4 className="text-xs font-semibold text-zinc-600 uppercase tracking-wide">Ratings Summary</h4>
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-zinc-50 rounded-lg p-3 text-center">
                <p className="text-xs text-zinc-500">Self Rating</p>
                <p className="text-xl font-semibold mt-1"><RatingStars value={detail.selfRating} /></p>
              </div>
              <div className="bg-zinc-50 rounded-lg p-3 text-center">
                <p className="text-xs text-zinc-500">Peer Rating</p>
                <p className="text-xl font-semibold mt-1"><RatingStars value={detail.peerRating} /></p>
              </div>
              <div className="bg-zinc-50 rounded-lg p-3 text-center">
                <p className="text-xs text-zinc-500">HOD Rating</p>
                <p className="text-xl font-semibold mt-1"><RatingStars value={detail.hodRating} /></p>
              </div>
              <div className="bg-zinc-50 rounded-lg p-3 text-center border-2 border-zinc-900">
                <p className="text-xs text-zinc-500">Final Rating</p>
                <p className="text-xl font-semibold mt-1"><RatingStars value={detail.finalRating} /></p>
              </div>
            </div>
            {detail.recommendation && (
              <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 rounded px-3 py-2">
                <Award className="h-4 w-4 text-emerald-600" />
                <span className="text-xs font-medium text-emerald-800">Recommendation: {detail.recommendation}</span>
              </div>
            )}
          </div>

          <div className="bg-white border border-zinc-200 rounded-lg p-4 space-y-3">
            <h4 className="text-xs font-semibold text-zinc-600 uppercase tracking-wide">Timeline</h4>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between"><span className="text-zinc-500">Created</span><span className="text-zinc-700">{new Date(detail.createdAt).toLocaleDateString()}</span></div>
              {detail.selfSubmittedAt && <div className="flex justify-between"><span className="text-zinc-500">Self-Assessment</span><span className="text-zinc-700">{new Date(detail.selfSubmittedAt).toLocaleDateString()}</span></div>}
              {detail.peerSubmittedAt && <div className="flex justify-between"><span className="text-zinc-500">Peer Review</span><span className="text-zinc-700">{new Date(detail.peerSubmittedAt).toLocaleDateString()}</span></div>}
              {detail.hodSignedOffAt && <div className="flex justify-between"><span className="text-zinc-500">HOD Sign-off</span><span className="text-zinc-700">{new Date(detail.hodSignedOffAt).toLocaleDateString()}</span></div>}
              {detail.peerReviewerName && <div className="flex justify-between"><span className="text-zinc-500">Peer Reviewer</span><span className="text-zinc-700">{detail.peerReviewerName}</span></div>}
            </div>
            <h4 className="text-xs font-semibold text-zinc-600 uppercase tracking-wide pt-2">KRA Summary</h4>
            <div className="flex justify-between text-xs">
              <span className="text-zinc-500">Total KRAs</span><span className="text-zinc-700">{(detail.kras || []).length}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-zinc-500">Total Weightage</span><span className={`font-medium ${totalWeightage === 100 ? "text-emerald-600" : "text-amber-600"}`}>{totalWeightage}%</span>
            </div>
          </div>
        </div>
      )}

      {subTab === "kras" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Target className="h-4 w-4 text-zinc-500" />
              <span className="text-sm font-medium text-zinc-800">Key Result Areas</span>
              <span className={`text-xs px-2 py-0.5 rounded ${totalWeightage === 100 ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>Weightage: {totalWeightage}%</span>
            </div>
            <Dialog open={kraOpen} onOpenChange={setKraOpen}>
              <DialogTrigger asChild>
                <Button size="sm"><Plus className="h-3.5 w-3.5 mr-1" /> Add KRA</Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>Add KRA</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div><Label>KRA Title</Label><Input value={kraForm.title} onChange={e => setKraForm(p => ({ ...p, title: e.target.value }))} placeholder="e.g. Patient Satisfaction Score" /></div>
                  <div><Label>Description</Label><Textarea value={kraForm.description} onChange={e => setKraForm(p => ({ ...p, description: e.target.value }))} rows={2} /></div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>Weightage (%)</Label><Input type="number" value={kraForm.weightage} onChange={e => setKraForm(p => ({ ...p, weightage: e.target.value }))} min="0" max="100" /></div>
                    <div><Label>Target</Label><Input value={kraForm.target} onChange={e => setKraForm(p => ({ ...p, target: e.target.value }))} placeholder="e.g. >= 90%" /></div>
                  </div>
                  <Button className="w-full" onClick={() => addKra.mutate({ employeeId: detail.employeeId, cycleId: detail.cycleId, ...kraForm, weightage: parseFloat(kraForm.weightage) || 0 })} disabled={!kraForm.title}>Add KRA</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>

          {(detail.kras || []).length === 0 ? (
            <div className="text-center py-8 text-zinc-400 text-sm border border-zinc-200 rounded-lg bg-white">No KRAs defined. Add KRAs before starting the appraisal.</div>
          ) : (
            <div className="space-y-2">
              {(detail.kras || []).map((k: any) => (
                <div key={k.id} className="bg-white border border-zinc-200 rounded-lg p-4">
                  <div className="flex items-start justify-between">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <h5 className="text-sm font-medium text-zinc-900">{k.title}</h5>
                        <span className="text-xs bg-zinc-100 text-zinc-600 px-1.5 py-0.5 rounded">{k.weightage}%</span>
                      </div>
                      {k.description && <p className="text-xs text-zinc-500 mt-1">{k.description}</p>}
                      <div className="flex gap-4 mt-2 text-xs">
                        {k.target && <span className="text-zinc-500">Target: <span className="text-zinc-700 font-medium">{k.target}</span></span>}
                        {k.achievement && <span className="text-zinc-500">Achievement: <span className="text-zinc-700 font-medium">{k.achievement}</span></span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 ml-4">
                      <div className="text-center">
                        <p className="text-[10px] text-zinc-400">Self</p>
                        <RatingStars value={k.selfScore} />
                      </div>
                      <div className="text-center">
                        <p className="text-[10px] text-zinc-400">Reviewer</p>
                        <RatingStars value={k.reviewerScore} />
                      </div>
                      <Button size="sm" variant="ghost" className="text-red-500 h-7 w-7 p-0" onClick={() => deleteKra.mutate(k.id)}>x</Button>
                    </div>
                  </div>
                  {(detail.status === "pending" || detail.status === "self-assessed") && (
                    <div className="flex gap-2 mt-3 pt-3 border-t border-zinc-100">
                      <Input placeholder="Achievement" className="flex-1 h-8 text-xs" defaultValue={k.achievement || ""} onBlur={e => { if (e.target.value !== (k.achievement || "")) updateKra.mutate({ id: k.id, achievement: e.target.value }); }} />
                      <Input placeholder="Self Score" className="w-20 h-8 text-xs" type="number" min="0" max="10" step="0.5" defaultValue={k.selfScore || ""} onBlur={e => { if (e.target.value) updateKra.mutate({ id: k.id, selfScore: parseFloat(e.target.value) }); }} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "self" && (
        <div className="bg-white border border-zinc-200 rounded-lg p-6 space-y-4">
          <div className="flex items-center gap-2">
            <User className="h-4 w-4 text-zinc-500" />
            <h4 className="text-sm font-semibold text-zinc-800">Self-Assessment</h4>
          </div>
          {detail.status === "pending" ? (
            <div className="space-y-3">
              <p className="text-xs text-zinc-500">Rate your own performance and provide comments.</p>
              <div><Label>Overall Self Rating (0-10)</Label><Input type="number" min="0" max="10" step="0.5" value={selfForm.selfRating} onChange={e => setSelfForm(p => ({ ...p, selfRating: e.target.value }))} /></div>
              <div><Label>Comments</Label><Textarea value={selfForm.selfComments} onChange={e => setSelfForm(p => ({ ...p, selfComments: e.target.value }))} rows={4} placeholder="Describe your key achievements, challenges, and areas of improvement..." /></div>
              {selfAssess.isError && <p className="text-xs text-red-600">{(selfAssess.error as Error).message}</p>}
              <Button onClick={() => selfAssess.mutate({ selfRating: parseFloat(selfForm.selfRating), selfComments: selfForm.selfComments })} disabled={!selfForm.selfRating || selfAssess.isPending}>
                <FileSignature className="h-3.5 w-3.5 mr-1" /> Submit Self-Assessment
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="bg-zinc-50 rounded-lg p-4">
                <div className="flex justify-between items-center mb-2">
                  <span className="text-xs text-zinc-500">Self Rating</span>
                  <RatingStars value={detail.selfRating} />
                </div>
                {detail.selfComments && <p className="text-sm text-zinc-700">{detail.selfComments}</p>}
                {detail.selfSubmittedAt && <p className="text-xs text-zinc-400 mt-2">Submitted on {new Date(detail.selfSubmittedAt).toLocaleDateString()}</p>}
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === "peer" && (
        <div className="bg-white border border-zinc-200 rounded-lg p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-zinc-500" />
            <h4 className="text-sm font-semibold text-zinc-800">Peer Review</h4>
          </div>
          {detail.status === "self-assessed" ? (
            <div className="space-y-3">
              <p className="text-xs text-zinc-500">Provide peer assessment for this employee.</p>
              <div><Label>Peer Reviewer</Label>
                <Select value={peerForm.peerReviewerId} onValueChange={v => setPeerForm(p => ({ ...p, peerReviewerId: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select reviewer" /></SelectTrigger>
                  <SelectContent>
                    {employees.filter((e: any) => { const emp = e.employee || e; return emp.id !== detail.employeeId && (emp.status === "active" || e.employee?.status === "active"); }).map((e: any) => {
                      const emp = e.employee || e;
                      return <SelectItem key={emp.id} value={String(emp.id)}>{emp.firstName} {emp.lastName}</SelectItem>;
                    })}
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Peer Rating (0-10)</Label><Input type="number" min="0" max="10" step="0.5" value={peerForm.peerRating} onChange={e => setPeerForm(p => ({ ...p, peerRating: e.target.value }))} /></div>
              <div><Label>Comments</Label><Textarea value={peerForm.peerComments} onChange={e => setPeerForm(p => ({ ...p, peerComments: e.target.value }))} rows={4} placeholder="Assess the employee's teamwork, collaboration, and performance..." /></div>
              {peerReview.isError && <p className="text-xs text-red-600">{(peerReview.error as Error).message}</p>}
              <Button onClick={() => peerReview.mutate({ peerReviewerId: peerForm.peerReviewerId ? parseInt(peerForm.peerReviewerId) : undefined, peerRating: parseFloat(peerForm.peerRating), peerComments: peerForm.peerComments })} disabled={!peerForm.peerRating || peerReview.isPending}>
                <UserCheck className="h-3.5 w-3.5 mr-1" /> Submit Peer Review
              </Button>
            </div>
          ) : detail.peerRating ? (
            <div className="bg-zinc-50 rounded-lg p-4 space-y-2">
              <div className="flex justify-between items-center">
                <span className="text-xs text-zinc-500">Peer Rating</span>
                <RatingStars value={detail.peerRating} />
              </div>
              {detail.peerReviewerName && <div className="flex justify-between text-xs"><span className="text-zinc-500">Reviewer</span><span className="text-zinc-700">{detail.peerReviewerName}</span></div>}
              {detail.peerComments && <p className="text-sm text-zinc-700">{detail.peerComments}</p>}
              {detail.peerSubmittedAt && <p className="text-xs text-zinc-400 mt-2">Submitted on {new Date(detail.peerSubmittedAt).toLocaleDateString()}</p>}
            </div>
          ) : (
            <p className="text-sm text-zinc-400">Peer review will be available after self-assessment is submitted.</p>
          )}
        </div>
      )}

      {subTab === "hod" && (
        <div className="bg-white border border-zinc-200 rounded-lg p-6 space-y-4">
          <div className="flex items-center gap-2">
            <CheckCircle className="h-4 w-4 text-zinc-500" />
            <h4 className="text-sm font-semibold text-zinc-800">HOD Sign-off</h4>
          </div>
          {detail.status === "peer-reviewed" ? (
            <div className="space-y-3">
              <p className="text-xs text-zinc-500">Review all ratings and provide final assessment.</p>
              <div className="bg-zinc-50 rounded-lg p-3 grid grid-cols-2 gap-3 text-xs">
                <div><span className="text-zinc-500">Self Rating:</span> <span className="font-medium">{detail.selfRating}</span></div>
                <div><span className="text-zinc-500">Peer Rating:</span> <span className="font-medium">{detail.peerRating}</span></div>
              </div>
              <div><Label>HOD Rating (0-10)</Label><Input type="number" min="0" max="10" step="0.5" value={hodForm.hodRating} onChange={e => setHodForm(p => ({ ...p, hodRating: e.target.value }))} /></div>
              <div><Label>Final Rating (0-10)</Label><Input type="number" min="0" max="10" step="0.5" value={hodForm.finalRating} onChange={e => setHodForm(p => ({ ...p, finalRating: e.target.value }))} /></div>
              <div><Label>Recommendation</Label>
                <Select value={hodForm.recommendation} onValueChange={v => setHodForm(p => ({ ...p, recommendation: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select recommendation" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="promotion">Promotion</SelectItem>
                    <SelectItem value="increment">Increment</SelectItem>
                    <SelectItem value="retention">Retention</SelectItem>
                    <SelectItem value="pip">Performance Improvement Plan</SelectItem>
                    <SelectItem value="no-change">No Change</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Comments</Label><Textarea value={hodForm.hodComments} onChange={e => setHodForm(p => ({ ...p, hodComments: e.target.value }))} rows={4} placeholder="Final remarks and justification for the rating..." /></div>
              {hodSignoff.isError && <p className="text-xs text-red-600">{(hodSignoff.error as Error).message}</p>}
              <Button onClick={() => hodSignoff.mutate({ hodRating: parseFloat(hodForm.hodRating), hodComments: hodForm.hodComments, finalRating: parseFloat(hodForm.finalRating), recommendation: hodForm.recommendation })} disabled={!hodForm.hodRating || !hodForm.finalRating || hodSignoff.isPending}>
                <CheckCircle className="h-3.5 w-3.5 mr-1" /> Complete Appraisal
              </Button>
            </div>
          ) : detail.hodRating ? (
            <div className="bg-zinc-50 rounded-lg p-4 space-y-2">
              <div className="flex justify-between items-center">
                <span className="text-xs text-zinc-500">HOD Rating</span>
                <RatingStars value={detail.hodRating} />
              </div>
              <div className="flex justify-between items-center">
                <span className="text-xs text-zinc-500">Final Rating</span>
                <RatingStars value={detail.finalRating} />
              </div>
              {detail.recommendation && <div className="flex justify-between text-xs"><span className="text-zinc-500">Recommendation</span><span className="text-zinc-700 capitalize font-medium">{detail.recommendation}</span></div>}
              {detail.hodComments && <p className="text-sm text-zinc-700 mt-2">{detail.hodComments}</p>}
              {detail.hodSignedOffAt && <p className="text-xs text-zinc-400 mt-2">Signed off on {new Date(detail.hodSignedOffAt).toLocaleDateString()}</p>}
            </div>
          ) : (
            <p className="text-sm text-zinc-400">HOD sign-off will be available after peer review is submitted.</p>
          )}
        </div>
      )}
    </div>
  );
}

export default function AppraisalTab() {
  const [view, setView] = useState<"cycles" | "list" | "detail">("cycles");
  const [selectedCycleId, setSelectedCycleId] = useState<number | null>(null);
  const [selectedAppraisalId, setSelectedAppraisalId] = useState<number | null>(null);

  if (view === "detail" && selectedAppraisalId) {
    return <AppraisalDetail appraisalId={selectedAppraisalId} onBack={() => setView("list")} />;
  }

  if (view === "list" && selectedCycleId) {
    return (
      <AppraisalList
        cycleId={selectedCycleId}
        onBack={() => setView("cycles")}
        onSelect={(id) => { setSelectedAppraisalId(id); setView("detail"); }}
      />
    );
  }

  return <CycleManager onSelectCycle={(id) => { setSelectedCycleId(id); setView("list"); }} />;
}
