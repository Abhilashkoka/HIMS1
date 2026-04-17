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
  BookOpen, Plus, AlertTriangle, FileText, CheckCircle,
  XCircle, ChevronRight, BarChart3, Users, Calendar,
  Shield, Eye, Clock, Lock
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const getUsername = () => {
  try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
};

async function apiFetch(url: string) {
  const r = await authFetch(`${API}${url}`, { headers: headers() });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}
async function apiPost(url: string, data: any) {
  const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}
async function apiPatch(url: string, data: any) {
  const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}
async function apiDelete(url: string) {
  const r = await authFetch(`${API}${url}`, { method: "DELETE", headers: headers() });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}

const REQUEST_TYPES: Record<string, string> = {
  add: "Add Drug",
  remove: "Remove Drug",
  modify: "Modify",
  therapeutic_substitution: "Therapeutic Substitution",
};

const STATUS_COLORS: Record<string, string> = {
  submitted: "bg-blue-100 text-blue-700",
  under_review: "bg-amber-100 text-amber-700",
  committee_pending: "bg-purple-100 text-purple-700",
  decided: "bg-indigo-100 text-indigo-700",
  implemented: "bg-green-100 text-green-700",
  closed: "bg-gray-100 text-gray-700",
};

const DECISION_COLORS: Record<string, string> = {
  approved: "bg-green-100 text-green-700",
  rejected: "bg-red-100 text-red-700",
  deferred: "bg-yellow-100 text-yellow-700",
  approved_with_restriction: "bg-orange-100 text-orange-700",
};

const RESTRICTION_TYPES: Record<string, string> = {
  restricted_to_specialty: "Restricted to Specialty",
  requires_approval: "Requires Approval",
  senior_pharmacist_only: "Senior Pharmacist Only",
  committee_approval_per_use: "Committee Approval Per Use",
};

type SubTab = "dashboard" | "requests" | "committees" | "meetings" | "restrictions" | "reports";

export default function PharmacyFormularyMgmt() {
  const [subTab, setSubTab] = useState<SubTab>("dashboard");

  const SUB_TABS: { id: SubTab; label: string; icon: any }[] = [
    { id: "dashboard", label: "Dashboard", icon: BarChart3 },
    { id: "requests", label: "Requests", icon: FileText },
    { id: "committees", label: "Committees", icon: Users },
    { id: "meetings", label: "Meetings", icon: Calendar },
    { id: "restrictions", label: "Restrictions", icon: Lock },
    { id: "reports", label: "Reports", icon: Eye },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 border-b pb-3">
        {SUB_TABS.map(t => (
          <button key={t.id} onClick={() => setSubTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md transition-colors ${
              subTab === t.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'
            }`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>
      {subTab === "dashboard" && <DashboardTab />}
      {subTab === "requests" && <RequestsTab />}
      {subTab === "committees" && <CommitteesTab />}
      {subTab === "meetings" && <MeetingsTab />}
      {subTab === "restrictions" && <RestrictionsTab />}
      {subTab === "reports" && <ReportsTab />}
    </div>
  );
}

function DashboardTab() {
  const { data: dash } = useQuery({
    queryKey: ["formulary-dashboard"],
    queryFn: () => apiFetch("/pharmacy/formulary/dashboard"),
  });

  if (!dash) return <div className="text-center py-8 text-muted-foreground">Loading...</div>;

  const totalRequests = dash.request_counts.reduce((s: number, c: any) => s + Number(c.count), 0);
  const pendingCount = dash.request_counts
    .filter((c: any) => !['implemented', 'closed'].includes(c.status))
    .reduce((s: number, c: any) => s + Number(c.count), 0);

  return (
    <div className="space-y-4">
      <div className="grid md:grid-cols-4 gap-3">
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">Active Committees</div>
          <div className="text-2xl font-bold mt-1">{dash.committee_count}</div>
        </div>
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">Total Requests</div>
          <div className="text-2xl font-bold mt-1">{totalRequests}</div>
          <div className="flex gap-1 mt-2 flex-wrap">
            {dash.request_counts.map((c: any) => (
              <span key={c.status} className={`text-[10px] px-1.5 py-0.5 rounded ${STATUS_COLORS[c.status] || 'bg-gray-100'}`}>
                {c.status}: {c.count}
              </span>
            ))}
          </div>
        </div>
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">Pending Action</div>
          <div className={`text-2xl font-bold mt-1 ${pendingCount > 0 ? 'text-amber-600' : 'text-green-600'}`}>{pendingCount}</div>
          <div className="flex gap-1 mt-2 flex-wrap">
            {dash.by_type.map((t: any) => (
              <span key={t.request_type} className="text-[10px] px-1.5 py-0.5 rounded bg-muted">
                {REQUEST_TYPES[t.request_type] || t.request_type}: {t.count}
              </span>
            ))}
          </div>
        </div>
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">Active Restrictions</div>
          <div className="text-2xl font-bold mt-1">{dash.restriction_count}</div>
          <div className="text-xs text-muted-foreground mt-1">
            NLEM: {dash.nlem_stats?.nlem_count || 0} | WHO: {dash.nlem_stats?.who_count || 0}
          </div>
        </div>
      </div>

      {dash.urgent_pending.length > 0 && (
        <div className="border-2 border-red-200 bg-red-50 rounded-lg p-4">
          <h4 className="font-medium text-sm text-red-700 flex items-center gap-1 mb-2">
            <AlertTriangle className="h-4 w-4" />Urgent Pending Requests
          </h4>
          <div className="space-y-1">
            {dash.urgent_pending.map((r: any) => (
              <div key={r.id} className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-muted-foreground">{r.request_number}</span>
                  <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-700 text-[10px]">{REQUEST_TYPES[r.request_type]}</span>
                  <span className="font-medium">{r.requested_by}</span>
                </div>
                <span className={`px-1.5 py-0.5 rounded text-[10px] ${STATUS_COLORS[r.status]}`}>{r.status}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-4">
        <div className="border rounded-lg p-4">
          <h4 className="font-medium text-sm mb-3">Upcoming Meetings</h4>
          {dash.upcoming_meetings.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-4">No upcoming meetings</p>
          ) : (
            <div className="space-y-2">
              {dash.upcoming_meetings.map((m: any) => (
                <div key={m.id} className="flex items-center justify-between text-xs border-b pb-1">
                  <div className="flex items-center gap-2">
                    <Calendar className="h-3 w-3 text-muted-foreground" />
                    <span className="font-medium">{m.committee_name}</span>
                  </div>
                  <span>{m.meeting_date} {m.meeting_time || ''}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="font-medium text-sm mb-3">Recent Decisions</h4>
          {dash.recent_decisions.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-4">No decisions yet</p>
          ) : (
            <div className="space-y-2">
              {dash.recent_decisions.map((r: any) => (
                <div key={r.id} className="flex items-center justify-between text-xs border-b pb-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-muted-foreground">{r.request_number}</span>
                    <span className="px-1 py-0.5 rounded text-[10px] bg-muted">{REQUEST_TYPES[r.request_type]}</span>
                  </div>
                  <span className={`px-1.5 py-0.5 rounded text-[10px] ${DECISION_COLORS[r.committee_decision] || 'bg-gray-100'}`}>
                    {(r.committee_decision || '').replace(/_/g, ' ')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RequestsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("all");
  const [showNew, setShowNew] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const { data: requests = [] } = useQuery({
    queryKey: ["formulary-requests", statusFilter],
    queryFn: () => apiFetch(`/pharmacy/formulary/requests?status=${statusFilter}`),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Formulary Requests</h4>
        <div className="flex items-center gap-2">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[160px] h-8"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="submitted">Submitted</SelectItem>
              <SelectItem value="under_review">Under Review</SelectItem>
              <SelectItem value="committee_pending">Committee Pending</SelectItem>
              <SelectItem value="decided">Decided</SelectItem>
              <SelectItem value="implemented">Implemented</SelectItem>
              <SelectItem value="closed">Closed</SelectItem>
            </SelectContent>
          </Select>
          <Button size="sm" onClick={() => setShowNew(true)}>
            <Plus className="h-4 w-4 mr-1" />New Request
          </Button>
        </div>
      </div>

      {requests.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground">No requests found</p>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2 font-medium">Request #</th>
                <th className="text-left p-2 font-medium">Type</th>
                <th className="text-left p-2 font-medium">Requested By</th>
                <th className="text-left p-2 font-medium">Urgency</th>
                <th className="text-left p-2 font-medium">NLEM</th>
                <th className="text-left p-2 font-medium">WHO</th>
                <th className="text-left p-2 font-medium">Decision</th>
                <th className="text-left p-2 font-medium">Status</th>
                <th className="p-2"></th>
              </tr>
            </thead>
            <tbody>
              {requests.map((r: any) => (
                <tr key={r.id} className={`border-t hover:bg-muted/20 ${r.urgency === 'urgent' ? 'bg-red-50' : ''}`}>
                  <td className="p-2 font-mono text-xs">{r.request_number}</td>
                  <td className="p-2 text-xs">{REQUEST_TYPES[r.request_type] || r.request_type}</td>
                  <td className="p-2 text-xs">{r.requested_by || '-'}</td>
                  <td className="p-2">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${r.urgency === 'urgent' ? 'bg-red-100 text-red-700' : 'bg-gray-100'}`}>
                      {r.urgency}
                    </span>
                  </td>
                  <td className="p-2">{r.nlem_aligned ? <CheckCircle className="h-3 w-3 text-green-600" /> : <XCircle className="h-3 w-3 text-gray-300" />}</td>
                  <td className="p-2">{r.who_essential ? <CheckCircle className="h-3 w-3 text-green-600" /> : <XCircle className="h-3 w-3 text-gray-300" />}</td>
                  <td className="p-2">
                    {r.committee_decision && (
                      <span className={`text-[10px] px-1.5 py-0.5 rounded ${DECISION_COLORS[r.committee_decision] || 'bg-gray-100'}`}>
                        {(r.committee_decision || '').replace(/_/g, ' ')}
                      </span>
                    )}
                  </td>
                  <td className="p-2">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${STATUS_COLORS[r.status]}`}>{r.status.replace(/_/g, ' ')}</span>
                  </td>
                  <td className="p-2">
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setSelectedId(r.id)}>
                      <ChevronRight className="h-3 w-3" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showNew && <NewRequestDialog onClose={() => setShowNew(false)} onDone={() => {
        setShowNew(false);
        qc.invalidateQueries({ queryKey: ["formulary-requests"] });
        qc.invalidateQueries({ queryKey: ["formulary-dashboard"] });
      }} />}

      {selectedId && <RequestDetailDialog id={selectedId} onClose={() => setSelectedId(null)} />}
    </div>
  );
}

function NewRequestDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    request_type: "add",
    proposed_drug_details: { name: "", generic_name: "", dosage_form: "", strength: "", manufacturer: "", estimated_cost: "" },
    clinical_justification: "",
    evidence_references: "",
    nlem_aligned: false,
    who_essential: false,
    urgency: "routine",
    requested_by: getUsername(),
  });

  const mut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/formulary/requests", d),
    onSuccess: (data) => { toast({ title: data.message }); onDone(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <FileText className="h-5 w-5 text-blue-600" />New Formulary Request
        </DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Request Type *</Label>
              <Select value={form.request_type} onValueChange={v => setForm(f => ({ ...f, request_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(REQUEST_TYPES).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div><Label>Urgency</Label>
              <Select value={form.urgency} onValueChange={v => setForm(f => ({ ...f, urgency: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="routine">Routine</SelectItem>
                  <SelectItem value="urgent">Urgent</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {(form.request_type === 'add' || form.request_type === 'therapeutic_substitution') && (
            <>
              <h5 className="text-sm font-medium mt-2">Proposed Drug Details</h5>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Drug Name</Label>
                  <Input value={form.proposed_drug_details.name}
                    onChange={e => setForm(f => ({ ...f, proposed_drug_details: { ...f.proposed_drug_details, name: e.target.value } }))} /></div>
                <div><Label>Generic Name</Label>
                  <Input value={form.proposed_drug_details.generic_name}
                    onChange={e => setForm(f => ({ ...f, proposed_drug_details: { ...f.proposed_drug_details, generic_name: e.target.value } }))} /></div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div><Label>Dosage Form</Label>
                  <Input value={form.proposed_drug_details.dosage_form}
                    onChange={e => setForm(f => ({ ...f, proposed_drug_details: { ...f.proposed_drug_details, dosage_form: e.target.value } }))} /></div>
                <div><Label>Strength</Label>
                  <Input value={form.proposed_drug_details.strength}
                    onChange={e => setForm(f => ({ ...f, proposed_drug_details: { ...f.proposed_drug_details, strength: e.target.value } }))} /></div>
                <div><Label>Est. Cost</Label>
                  <Input value={form.proposed_drug_details.estimated_cost}
                    onChange={e => setForm(f => ({ ...f, proposed_drug_details: { ...f.proposed_drug_details, estimated_cost: e.target.value } }))} /></div>
              </div>
            </>
          )}

          <div><Label>Clinical Justification *</Label>
            <Textarea value={form.clinical_justification} onChange={e => setForm(f => ({ ...f, clinical_justification: e.target.value }))}
              placeholder="Provide clinical rationale, patient population, therapeutic need..." rows={3} /></div>

          <div><Label>Evidence / References</Label>
            <Textarea value={form.evidence_references} onChange={e => setForm(f => ({ ...f, evidence_references: e.target.value }))}
              placeholder="Cite clinical trials, guidelines, published evidence..." rows={2} /></div>

          <div className="flex gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4" checked={form.nlem_aligned}
                onChange={e => setForm(f => ({ ...f, nlem_aligned: e.target.checked }))} />
              NLEM 2022 Aligned
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4" checked={form.who_essential}
                onChange={e => setForm(f => ({ ...f, who_essential: e.target.checked }))} />
              WHO Essential Medicines
            </label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => {
            if (!form.clinical_justification) {
              toast({ title: "Clinical justification is required", variant: "destructive" });
              return;
            }
            mut.mutate(form);
          }}>Submit Request</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RequestDetailDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [reviewNotes, setReviewNotes] = useState("");
  const [committeeNotes, setCommitteeNotes] = useState("");
  const [decision, setDecision] = useState("approved");

  const { data: req } = useQuery({
    queryKey: ["formulary-request", id],
    queryFn: () => apiFetch(`/pharmacy/formulary/requests/${id}`),
  });

  const updateMut = useMutation({
    mutationFn: (data: any) => apiPatch(`/pharmacy/formulary/requests/${id}`, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["formulary-request", id] });
      qc.invalidateQueries({ queryKey: ["formulary-requests"] });
      qc.invalidateQueries({ queryKey: ["formulary-dashboard"] });
      toast({ title: "Request updated" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  if (!req) return null;

  const drugDetails = typeof req.proposed_drug_details === 'string' ? JSON.parse(req.proposed_drug_details) : (req.proposed_drug_details || {});
  const STATUS_PIPELINE = ['submitted', 'under_review', 'committee_pending', 'decided', 'implemented', 'closed'];
  const currentStep = STATUS_PIPELINE.indexOf(req.status);

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <FileText className="h-5 w-5" />Request: {req.request_number}
        </DialogTitle></DialogHeader>

        <div className="flex items-center gap-1 mb-3">
          {STATUS_PIPELINE.map((s, i) => (
            <div key={s} className="flex items-center gap-1">
              <div className={`text-[9px] px-2 py-1 rounded ${i <= currentStep ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}>
                {s.replace(/_/g, ' ')}
              </div>
              {i < STATUS_PIPELINE.length - 1 && <ChevronRight className="h-3 w-3 text-muted-foreground" />}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3 text-sm">
          <div><strong>Type:</strong> {REQUEST_TYPES[req.request_type]}</div>
          <div><strong>Urgency:</strong> <span className={`px-1.5 py-0.5 rounded text-xs ${req.urgency === 'urgent' ? 'bg-red-100 text-red-700' : 'bg-gray-100'}`}>{req.urgency}</span></div>
          <div><strong>Requested By:</strong> {req.requested_by}</div>
          <div><strong>Date:</strong> {req.request_date}</div>
          <div><strong>NLEM:</strong> {req.nlem_aligned ? 'Yes' : 'No'}</div>
          <div><strong>WHO Essential:</strong> {req.who_essential ? 'Yes' : 'No'}</div>
        </div>

        {drugDetails.name && (
          <div className="border rounded-lg p-3 bg-blue-50">
            <h5 className="text-xs font-medium text-blue-700 mb-1">PROPOSED DRUG</h5>
            <div className="grid grid-cols-2 gap-1 text-xs">
              {drugDetails.name && <div><strong>Name:</strong> {drugDetails.name}</div>}
              {drugDetails.generic_name && <div><strong>Generic:</strong> {drugDetails.generic_name}</div>}
              {drugDetails.dosage_form && <div><strong>Form:</strong> {drugDetails.dosage_form}</div>}
              {drugDetails.strength && <div><strong>Strength:</strong> {drugDetails.strength}</div>}
              {drugDetails.estimated_cost && <div><strong>Est. Cost:</strong> {drugDetails.estimated_cost}</div>}
            </div>
          </div>
        )}

        <div className="border rounded p-2 bg-muted/30">
          <h5 className="text-xs font-medium text-muted-foreground mb-1">CLINICAL JUSTIFICATION</h5>
          <div className="text-sm">{req.clinical_justification}</div>
        </div>

        {req.evidence_references && (
          <div className="border rounded p-2 bg-muted/30">
            <h5 className="text-xs font-medium text-muted-foreground mb-1">EVIDENCE / REFERENCES</h5>
            <div className="text-sm whitespace-pre-wrap">{req.evidence_references}</div>
          </div>
        )}

        {req.pharmacist_review_notes && (
          <div className="border rounded-lg p-3 bg-amber-50">
            <h5 className="text-xs font-medium text-amber-700 mb-1">PHARMACIST REVIEW</h5>
            <div className="text-sm">{req.pharmacist_review_notes}</div>
            <div className="text-xs text-muted-foreground mt-1">Reviewed by: {req.reviewed_by_pharmacist}</div>
          </div>
        )}

        {req.committee_decision && (
          <div className={`border rounded-lg p-3 ${req.committee_decision === 'approved' ? 'bg-green-50 border-green-200' : req.committee_decision === 'rejected' ? 'bg-red-50 border-red-200' : 'bg-yellow-50 border-yellow-200'}`}>
            <h5 className="text-xs font-medium mb-1">COMMITTEE DECISION</h5>
            <div className="flex items-center gap-2">
              <span className={`text-xs px-2 py-0.5 rounded font-medium ${DECISION_COLORS[req.committee_decision]}`}>
                {(req.committee_decision || '').replace(/_/g, ' ').toUpperCase()}
              </span>
              {req.decision_date && <span className="text-xs text-muted-foreground">{req.decision_date}</span>}
            </div>
            {req.committee_notes && <div className="text-sm mt-1">{req.committee_notes}</div>}
          </div>
        )}

        {req.status === 'submitted' && (
          <div className="border rounded-lg p-3">
            <h5 className="font-medium text-sm mb-2">Pharmacist Review</h5>
            <Textarea value={reviewNotes} onChange={e => setReviewNotes(e.target.value)}
              placeholder="Therapeutic review, cost analysis, available alternatives..." rows={3} />
            <div className="flex gap-2 mt-2">
              <Button size="sm" onClick={() => updateMut.mutate({
                status: 'under_review',
                reviewed_by_pharmacist: getUsername(),
                pharmacist_review_notes: reviewNotes,
              })}>Submit Review</Button>
              <Button size="sm" variant="outline" onClick={() => updateMut.mutate({ status: 'committee_pending' })}>
                Forward to Committee
              </Button>
            </div>
          </div>
        )}

        {req.status === 'under_review' && (
          <div className="flex gap-2">
            <Button size="sm" onClick={() => updateMut.mutate({ status: 'committee_pending' })}>
              Queue for Committee
            </Button>
          </div>
        )}

        {req.status === 'committee_pending' && (
          <div className="border rounded-lg p-3">
            <h5 className="font-medium text-sm mb-2">Committee Decision</h5>
            <div className="grid grid-cols-2 gap-3 mb-2">
              <div><Label>Decision</Label>
                <Select value={decision} onValueChange={setDecision}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="approved">Approved</SelectItem>
                    <SelectItem value="rejected">Rejected</SelectItem>
                    <SelectItem value="deferred">Deferred</SelectItem>
                    <SelectItem value="approved_with_restriction">Approved with Restriction</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <Textarea value={committeeNotes} onChange={e => setCommitteeNotes(e.target.value)}
              placeholder="Committee notes..." rows={2} />
            <Button size="sm" className="mt-2" onClick={() => updateMut.mutate({
              status: 'decided',
              committee_decision: decision,
              committee_notes: committeeNotes,
              decision_date: new Date().toISOString().slice(0, 10),
            })}>Record Decision</Button>
          </div>
        )}

        {req.status === 'decided' && req.committee_decision === 'approved' && (
          <div className="flex gap-2">
            <Button size="sm" onClick={() => updateMut.mutate({
              status: 'implemented',
              implemented_by: getUsername(),
            })}><CheckCircle className="h-4 w-4 mr-1" />Mark Implemented</Button>
          </div>
        )}

        {req.status === 'decided' && req.committee_decision !== 'approved' && (
          <Button size="sm" variant="outline" onClick={() => updateMut.mutate({ status: 'closed' })}>
            Close Request
          </Button>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CommitteesTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showNew, setShowNew] = useState(false);

  const { data: committees = [] } = useQuery({
    queryKey: ["formulary-committees"],
    queryFn: () => apiFetch("/pharmacy/formulary/committees"),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Formulary Committees</h4>
        <Button size="sm" onClick={() => setShowNew(true)}>
          <Plus className="h-4 w-4 mr-1" />New Committee
        </Button>
      </div>

      {committees.length === 0 ? (
        <div className="border rounded-lg p-8 text-center">
          <Users className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
          <p className="text-muted-foreground">No committees defined</p>
        </div>
      ) : (
        <div className="grid md:grid-cols-2 gap-3">
          {committees.map((c: any) => {
            const members = typeof c.members === 'string' ? JSON.parse(c.members) : (c.members || []);
            return (
              <div key={c.id} className="border rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <h5 className="font-medium">{c.committee_name}</h5>
                  <span className="text-xs px-1.5 py-0.5 rounded bg-muted capitalize">{c.meeting_frequency}</span>
                </div>
                <div className="text-xs space-y-0.5 text-muted-foreground">
                  <div><strong>Chairperson:</strong> {c.chairperson_id || '-'}</div>
                  <div><strong>Secretary:</strong> {c.secretary_id || '-'}</div>
                  <div><strong>Members:</strong> {members.length > 0 ? members.map((m: any) => typeof m === 'string' ? m : m.user_id).join(', ') : 'None'}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showNew && <NewCommitteeDialog onClose={() => setShowNew(false)} onDone={() => {
        setShowNew(false);
        qc.invalidateQueries({ queryKey: ["formulary-committees"] });
        qc.invalidateQueries({ queryKey: ["formulary-dashboard"] });
      }} />}
    </div>
  );
}

function NewCommitteeDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    committee_name: "", chairperson_id: "", secretary_id: "",
    meeting_frequency: "quarterly", membersText: "",
  });

  const mut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/formulary/committees", d),
    onSuccess: (data) => { toast({ title: data.message }); onDone(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <Users className="h-5 w-5" />New Formulary Committee
        </DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Committee Name *</Label>
            <Input value={form.committee_name} onChange={e => setForm(f => ({ ...f, committee_name: e.target.value }))} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Chairperson</Label>
              <Input value={form.chairperson_id} onChange={e => setForm(f => ({ ...f, chairperson_id: e.target.value }))} placeholder="Username" /></div>
            <div><Label>Secretary</Label>
              <Input value={form.secretary_id} onChange={e => setForm(f => ({ ...f, secretary_id: e.target.value }))} placeholder="Username" /></div>
          </div>
          <div><Label>Meeting Frequency</Label>
            <Select value={form.meeting_frequency} onValueChange={v => setForm(f => ({ ...f, meeting_frequency: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="monthly">Monthly</SelectItem>
                <SelectItem value="quarterly">Quarterly</SelectItem>
                <SelectItem value="biannual">Biannual</SelectItem>
                <SelectItem value="annual">Annual</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label>Members (comma-separated usernames)</Label>
            <Input value={form.membersText} onChange={e => setForm(f => ({ ...f, membersText: e.target.value }))}
              placeholder="e.g. dr.sharma, pharmacist1, admin" /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => {
            if (!form.committee_name) return;
            const members = form.membersText.split(',').map(m => m.trim()).filter(Boolean).map(m => ({ user_id: m }));
            mut.mutate({ ...form, members, membersText: undefined });
          }}>Create Committee</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MeetingsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showNew, setShowNew] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const { data: meetings = [] } = useQuery({
    queryKey: ["formulary-meetings"],
    queryFn: () => apiFetch("/pharmacy/formulary/meetings"),
  });

  const { data: committees = [] } = useQuery({
    queryKey: ["formulary-committees"],
    queryFn: () => apiFetch("/pharmacy/formulary/committees"),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Committee Meetings</h4>
        <Button size="sm" onClick={() => setShowNew(true)} disabled={committees.length === 0}>
          <Plus className="h-4 w-4 mr-1" />Schedule Meeting
        </Button>
      </div>

      {meetings.length === 0 ? (
        <div className="border rounded-lg p-8 text-center">
          <Calendar className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
          <p className="text-muted-foreground">No meetings scheduled</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2 font-medium">Committee</th>
                <th className="text-left p-2 font-medium">Date</th>
                <th className="text-left p-2 font-medium">Time</th>
                <th className="text-left p-2 font-medium">Venue</th>
                <th className="text-left p-2 font-medium">Status</th>
                <th className="p-2"></th>
              </tr>
            </thead>
            <tbody>
              {meetings.map((m: any) => (
                <tr key={m.id} className="border-t hover:bg-muted/20">
                  <td className="p-2">{m.committee_name || '-'}</td>
                  <td className="p-2">{m.meeting_date}</td>
                  <td className="p-2 text-xs">{m.meeting_time || '-'}</td>
                  <td className="p-2 text-xs">{m.venue || '-'}</td>
                  <td className="p-2">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${
                      m.status === 'scheduled' ? 'bg-blue-100 text-blue-700' :
                      m.status === 'completed' ? 'bg-green-100 text-green-700' : 'bg-purple-100 text-purple-700'
                    }`}>{m.status.replace(/_/g, ' ')}</span>
                  </td>
                  <td className="p-2">
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setSelectedId(m.id)}>
                      <ChevronRight className="h-3 w-3" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showNew && <NewMeetingDialog committees={committees} onClose={() => setShowNew(false)} onDone={() => {
        setShowNew(false);
        qc.invalidateQueries({ queryKey: ["formulary-meetings"] });
        qc.invalidateQueries({ queryKey: ["formulary-dashboard"] });
      }} />}

      {selectedId && <MeetingDetailDialog id={selectedId} onClose={() => setSelectedId(null)} />}
    </div>
  );
}

function NewMeetingDialog({ committees, onClose, onDone }: { committees: any[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    committee_id: committees.length > 0 ? String(committees[0].id) : "",
    meeting_date: "", meeting_time: "", venue: "",
    agendaText: "",
  });

  const mut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/formulary/meetings", d),
    onSuccess: (data) => { toast({ title: data.message }); onDone(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <Calendar className="h-5 w-5" />Schedule Meeting
        </DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Committee *</Label>
            <Select value={form.committee_id} onValueChange={v => setForm(f => ({ ...f, committee_id: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {committees.map(c => <SelectItem key={c.id} value={String(c.id)}>{c.committee_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Date *</Label>
              <Input type="date" value={form.meeting_date} onChange={e => setForm(f => ({ ...f, meeting_date: e.target.value }))} /></div>
            <div><Label>Time</Label>
              <Input type="time" value={form.meeting_time} onChange={e => setForm(f => ({ ...f, meeting_time: e.target.value }))} /></div>
          </div>
          <div><Label>Venue</Label>
            <Input value={form.venue} onChange={e => setForm(f => ({ ...f, venue: e.target.value }))} placeholder="Conference room, etc." /></div>
          <div><Label>Agenda Items (one per line)</Label>
            <Textarea value={form.agendaText} onChange={e => setForm(f => ({ ...f, agendaText: e.target.value }))}
              placeholder="Item 1&#10;Item 2&#10;Item 3" rows={3} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => {
            if (!form.committee_id || !form.meeting_date) return;
            const agenda = form.agendaText.split('\n').map(a => a.trim()).filter(Boolean);
            mut.mutate({ ...form, committee_id: Number(form.committee_id), agenda, agendaText: undefined });
          }}>Schedule</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MeetingDetailDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [minutes, setMinutes] = useState("");

  const { data: meeting } = useQuery({
    queryKey: ["formulary-meeting", id],
    queryFn: () => apiFetch(`/pharmacy/formulary/meetings/${id}`),
  });

  const updateMut = useMutation({
    mutationFn: (data: any) => apiPatch(`/pharmacy/formulary/meetings/${id}`, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["formulary-meeting", id] });
      qc.invalidateQueries({ queryKey: ["formulary-meetings"] });
      toast({ title: "Meeting updated" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  if (!meeting) return null;

  const agenda = typeof meeting.agenda === 'string' ? JSON.parse(meeting.agenda) : (meeting.agenda || []);
  const pendingRequests = meeting.pending_requests || [];
  const isLocked = meeting.status === 'minutes_approved';

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <Calendar className="h-5 w-5" />Meeting: {meeting.committee_name} - {meeting.meeting_date}
          {isLocked && <Lock className="h-4 w-4 text-muted-foreground" />}
        </DialogTitle></DialogHeader>

        <div className="grid grid-cols-3 gap-3 text-sm">
          <div><strong>Date:</strong> {meeting.meeting_date}</div>
          <div><strong>Time:</strong> {meeting.meeting_time || '-'}</div>
          <div><strong>Venue:</strong> {meeting.venue || '-'}</div>
        </div>

        <div className="border rounded-lg p-3">
          <h5 className="font-medium text-sm mb-2">Agenda</h5>
          {agenda.length === 0 ? (
            <p className="text-xs text-muted-foreground">No agenda items</p>
          ) : (
            <ol className="list-decimal list-inside text-sm space-y-0.5">
              {agenda.map((a: string, i: number) => <li key={i}>{a}</li>)}
            </ol>
          )}
        </div>

        {pendingRequests.length > 0 && (
          <div className="border rounded-lg p-3">
            <h5 className="font-medium text-sm mb-2">Pending Formulary Requests</h5>
            <div className="space-y-1">
              {pendingRequests.map((r: any) => (
                <div key={r.id} className="flex items-center justify-between text-xs border-b pb-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono">{r.request_number}</span>
                    <span className="px-1 py-0.5 rounded bg-muted">{REQUEST_TYPES[r.request_type]}</span>
                    {r.urgency === 'urgent' && <span className="px-1 py-0.5 rounded bg-red-100 text-red-700">URGENT</span>}
                  </div>
                  <span className="text-muted-foreground">{r.requested_by}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {!isLocked && (
          <div className="border rounded-lg p-3">
            <h5 className="font-medium text-sm mb-2">Minutes</h5>
            <Textarea value={minutes || meeting.minutes || ''} onChange={e => setMinutes(e.target.value)}
              placeholder="Record meeting minutes..." rows={5} />
          </div>
        )}

        {isLocked && meeting.minutes && (
          <div className="border rounded-lg p-3 bg-muted/30">
            <h5 className="font-medium text-sm mb-2 flex items-center gap-1">
              <Lock className="h-3 w-3" />Minutes (Approved)
            </h5>
            <div className="text-sm whitespace-pre-wrap">{meeting.minutes}</div>
            <div className="text-xs text-muted-foreground mt-2">
              Approved by: {meeting.minutes_approved_by} at {meeting.approved_at ? new Date(meeting.approved_at).toLocaleString() : '-'}
            </div>
          </div>
        )}

        <DialogFooter className="flex-wrap gap-2">
          {meeting.status === 'scheduled' && (
            <>
              <Button size="sm" onClick={() => updateMut.mutate({
                status: 'completed',
                minutes: minutes || meeting.minutes,
              })}>
                <CheckCircle className="h-4 w-4 mr-1" />Complete Meeting
              </Button>
            </>
          )}
          {meeting.status === 'completed' && (
            <>
              <Button size="sm" variant="outline" onClick={() => updateMut.mutate({ minutes: minutes || meeting.minutes })}>
                Save Minutes
              </Button>
              <Button size="sm" onClick={() => updateMut.mutate({
                status: 'minutes_approved',
                minutes: minutes || meeting.minutes,
                minutes_approved_by: getUsername(),
              })}>
                <Lock className="h-4 w-4 mr-1" />Approve Minutes
              </Button>
            </>
          )}
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RestrictionsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showNew, setShowNew] = useState(false);

  const { data: restrictions = [] } = useQuery({
    queryKey: ["formulary-restrictions"],
    queryFn: () => apiFetch("/pharmacy/formulary/restrictions"),
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) => apiDelete(`/pharmacy/formulary/restrictions/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["formulary-restrictions"] });
      toast({ title: "Restriction deactivated" });
    },
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="font-medium">Formulary Restriction Rules</h4>
          <p className="text-xs text-muted-foreground">Drugs with special dispensing restrictions</p>
        </div>
        <Button size="sm" onClick={() => setShowNew(true)}>
          <Plus className="h-4 w-4 mr-1" />Add Restriction
        </Button>
      </div>

      {restrictions.length === 0 ? (
        <div className="border rounded-lg p-8 text-center">
          <Lock className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
          <p className="text-muted-foreground">No restriction rules</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2 font-medium">Drug</th>
                <th className="text-left p-2 font-medium">Restriction</th>
                <th className="text-left p-2 font-medium">Notes</th>
                <th className="text-left p-2 font-medium">Approved By</th>
                <th className="text-left p-2 font-medium">Valid From</th>
                <th className="p-2"></th>
              </tr>
            </thead>
            <tbody>
              {restrictions.map((r: any) => (
                <tr key={r.id} className="border-t hover:bg-muted/20">
                  <td className="p-2">{r.drug_name || `Drug #${r.drug_master_id}`}</td>
                  <td className="p-2">
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-orange-100 text-orange-700">
                      {RESTRICTION_TYPES[r.restriction_type] || r.restriction_type}
                    </span>
                  </td>
                  <td className="p-2 text-xs max-w-[200px] truncate">{r.restriction_notes || '-'}</td>
                  <td className="p-2 text-xs">{r.approved_by || '-'}</td>
                  <td className="p-2 text-xs">{r.valid_from}</td>
                  <td className="p-2">
                    <Button size="sm" variant="ghost" className="h-6 text-xs text-red-600" onClick={() => deleteMut.mutate(r.id)}>
                      <XCircle className="h-3 w-3" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showNew && <NewRestrictionDialog onClose={() => setShowNew(false)} onDone={() => {
        setShowNew(false);
        qc.invalidateQueries({ queryKey: ["formulary-restrictions"] });
        qc.invalidateQueries({ queryKey: ["formulary-dashboard"] });
      }} />}
    </div>
  );
}

function NewRestrictionDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    drug_name: "", drug_master_id: "",
    restriction_type: "requires_approval",
    restriction_notes: "",
    approved_by: getUsername(),
  });

  const mut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/formulary/restrictions", d),
    onSuccess: (data) => { toast({ title: data.message }); onDone(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <Lock className="h-5 w-5" />Add Restriction Rule
        </DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Drug Name *</Label>
            <Input value={form.drug_name} onChange={e => setForm(f => ({ ...f, drug_name: e.target.value }))} /></div>
          <div><Label>Drug Master ID</Label>
            <Input type="number" value={form.drug_master_id} onChange={e => setForm(f => ({ ...f, drug_master_id: e.target.value }))} /></div>
          <div><Label>Restriction Type *</Label>
            <Select value={form.restriction_type} onValueChange={v => setForm(f => ({ ...f, restriction_type: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(RESTRICTION_TYPES).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Notes</Label>
            <Textarea value={form.restriction_notes} onChange={e => setForm(f => ({ ...f, restriction_notes: e.target.value }))} rows={2} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => {
            if (!form.drug_name || !form.restriction_type) return;
            mut.mutate({
              ...form,
              drug_master_id: form.drug_master_id ? Number(form.drug_master_id) : null,
            });
          }}>Add Restriction</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReportsTab() {
  const [reportType, setReportType] = useState("revision");

  const { data: revisionHistory = [] } = useQuery({
    queryKey: ["formulary-report-revision"],
    queryFn: () => apiFetch("/pharmacy/formulary/reports/revision-history"),
    enabled: reportType === "revision",
  });

  const { data: decisionLog = [] } = useQuery({
    queryKey: ["formulary-report-decisions"],
    queryFn: () => apiFetch("/pharmacy/formulary/reports/decision-log"),
    enabled: reportType === "decisions",
  });

  const { data: nlemCoverage } = useQuery({
    queryKey: ["formulary-report-nlem"],
    queryFn: () => apiFetch("/pharmacy/formulary/reports/nlem-coverage"),
    enabled: reportType === "nlem",
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        {[
          { id: "revision", label: "Revision History" },
          { id: "decisions", label: "Decision Log" },
          { id: "nlem", label: "NLEM Coverage" },
        ].map(r => (
          <button key={r.id} onClick={() => setReportType(r.id)}
            className={`text-xs px-3 py-1.5 rounded-md ${reportType === r.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
            {r.label}
          </button>
        ))}
      </div>

      {reportType === "revision" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2">Request #</th>
                <th className="text-left p-2">Type</th>
                <th className="text-left p-2">Requested By</th>
                <th className="text-left p-2">Decision</th>
                <th className="text-left p-2">Decision Date</th>
                <th className="text-left p-2">NLEM</th>
                <th className="text-left p-2">WHO</th>
                <th className="text-left p-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {revisionHistory.map((r: any) => (
                <tr key={r.id} className="border-t">
                  <td className="p-2 font-mono">{r.request_number}</td>
                  <td className="p-2">{REQUEST_TYPES[r.request_type] || r.request_type}</td>
                  <td className="p-2">{r.requested_by || '-'}</td>
                  <td className="p-2"><span className={`px-1 py-0.5 rounded ${DECISION_COLORS[r.committee_decision] || 'bg-gray-100'}`}>
                    {(r.committee_decision || '').replace(/_/g, ' ')}
                  </span></td>
                  <td className="p-2">{r.decision_date || '-'}</td>
                  <td className="p-2">{r.nlem_aligned ? <CheckCircle className="h-3 w-3 text-green-600" /> : <XCircle className="h-3 w-3 text-gray-300" />}</td>
                  <td className="p-2">{r.who_essential ? <CheckCircle className="h-3 w-3 text-green-600" /> : <XCircle className="h-3 w-3 text-gray-300" />}</td>
                  <td className="p-2"><span className={`px-1 py-0.5 rounded ${STATUS_COLORS[r.status]}`}>{r.status.replace(/_/g, ' ')}</span></td>
                </tr>
              ))}
              {revisionHistory.length === 0 && <tr><td colSpan={8} className="p-4 text-center text-muted-foreground">No revision history</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {reportType === "decisions" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2">Request #</th>
                <th className="text-left p-2">Type</th>
                <th className="text-left p-2">Meeting</th>
                <th className="text-left p-2">Decision</th>
                <th className="text-left p-2">Notes</th>
                <th className="text-left p-2">Date</th>
              </tr>
            </thead>
            <tbody>
              {decisionLog.map((r: any) => (
                <tr key={r.id} className="border-t">
                  <td className="p-2 font-mono">{r.request_number}</td>
                  <td className="p-2">{REQUEST_TYPES[r.request_type] || r.request_type}</td>
                  <td className="p-2">{r.meeting_date || '-'}</td>
                  <td className="p-2"><span className={`px-1 py-0.5 rounded ${DECISION_COLORS[r.committee_decision] || 'bg-gray-100'}`}>
                    {(r.committee_decision || '').replace(/_/g, ' ')}
                  </span></td>
                  <td className="p-2 max-w-[200px] truncate">{r.committee_notes || '-'}</td>
                  <td className="p-2">{r.decision_date || '-'}</td>
                </tr>
              ))}
              {decisionLog.length === 0 && <tr><td colSpan={6} className="p-4 text-center text-muted-foreground">No decisions</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {reportType === "nlem" && nlemCoverage && (
        <div className="space-y-3">
          <div className="grid md:grid-cols-4 gap-3">
            <div className="border rounded-lg p-3 text-center">
              <div className="text-xs text-muted-foreground">Total Approved</div>
              <div className="text-2xl font-bold">{nlemCoverage.total_approved}</div>
            </div>
            <div className="border rounded-lg p-3 text-center">
              <div className="text-xs text-green-600">NLEM Aligned</div>
              <div className="text-2xl font-bold text-green-600">{nlemCoverage.nlem_aligned}</div>
              <div className="text-xs text-muted-foreground">{nlemCoverage.nlem_pct}%</div>
            </div>
            <div className="border rounded-lg p-3 text-center">
              <div className="text-xs text-blue-600">WHO Essential</div>
              <div className="text-2xl font-bold text-blue-600">{nlemCoverage.who_essential}</div>
              <div className="text-xs text-muted-foreground">{nlemCoverage.who_pct}%</div>
            </div>
            <div className="border rounded-lg p-3 text-center">
              <div className="text-xs text-muted-foreground">NLEM Coverage</div>
              <div className={`text-2xl font-bold ${nlemCoverage.nlem_pct >= 80 ? 'text-green-600' : nlemCoverage.nlem_pct >= 50 ? 'text-yellow-600' : 'text-red-600'}`}>
                {nlemCoverage.nlem_pct}%
              </div>
            </div>
          </div>
          {nlemCoverage.drugs.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="text-left p-2">Request #</th>
                    <th className="text-left p-2">NLEM</th>
                    <th className="text-left p-2">WHO Essential</th>
                    <th className="text-left p-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {nlemCoverage.drugs.map((d: any) => (
                    <tr key={d.id} className="border-t">
                      <td className="p-2 font-mono">{d.request_number}</td>
                      <td className="p-2">{d.nlem_aligned ? <CheckCircle className="h-3 w-3 text-green-600" /> : <XCircle className="h-3 w-3 text-gray-300" />}</td>
                      <td className="p-2">{d.who_essential ? <CheckCircle className="h-3 w-3 text-blue-600" /> : <XCircle className="h-3 w-3 text-gray-300" />}</td>
                      <td className="p-2"><span className={`px-1 py-0.5 rounded ${STATUS_COLORS[d.status]}`}>{d.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
