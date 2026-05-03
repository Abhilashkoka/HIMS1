import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Checkbox } from "@/components/ui/checkbox";
import { ChevronDown, ChevronRight, Search, Plus, FileText, Shield, CheckCircle, XCircle, AlertTriangle } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
async function apiFetch(url: string) { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); }
async function apiPost(url: string, data: any) { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); }
async function apiPatch(url: string, data: any) { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); }

type SubTab = "dashboard" | "patient-links" | "eprescriptions" | "consents" | "reports";
const SUB_TABS: { id: SubTab; label: string }[] = [
  { id: "dashboard", label: "Dashboard" },
  { id: "patient-links", label: "ABHA Links" },
  { id: "eprescriptions", label: "e-Prescriptions" },
  { id: "consents", label: "Consent Management" },
  { id: "reports", label: "Reports" },
];

const STATUS_COLORS: Record<string, string> = {
  active: "bg-green-100 text-green-700",
  revoked: "bg-red-100 text-red-700",
  received: "bg-blue-100 text-blue-700",
  verified: "bg-green-100 text-green-700",
  linked_to_prescription: "bg-emerald-100 text-emerald-700",
  rejected: "bg-red-100 text-red-700",
  requested: "bg-yellow-100 text-yellow-700",
  granted: "bg-green-100 text-green-700",
  denied: "bg-red-100 text-red-700",
  expired: "bg-gray-100 text-gray-600",
};

const SOURCE_LABELS: Record<string, string> = {
  abdm: "ABDM",
  digilocker: "DigiLocker",
  telemedicine: "Telemedicine",
  manual_upload: "Manual Upload",
};

export default function PharmacyAbdm() {
  const [sub, setSub] = useState<SubTab>("dashboard");
  return (
    <div className="space-y-4">
      <div className="flex gap-1 border-b overflow-x-auto">
        {SUB_TABS.map(t => (
          <button key={t.id} onClick={() => setSub(t.id)}
            className={`px-3 py-2 text-sm whitespace-nowrap border-b-2 transition-colors ${sub === t.id ? "border-primary text-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {t.label}
          </button>
        ))}
      </div>
      {sub === "dashboard" && <DashboardView />}
      {sub === "patient-links" && <PatientLinksView />}
      {sub === "eprescriptions" && <EPrescriptionsView />}
      {sub === "consents" && <ConsentsView />}
      {sub === "reports" && <ReportsView />}
    </div>
  );
}

function DashboardView() {
  const { data } = useQuery({ queryKey: ["abdm-dashboard"], queryFn: () => apiFetch("/pharmacy/abdm/dashboard") });
  if (!data) return <div className="text-sm text-muted-foreground p-4">Loading...</div>;
  const adoptionPct = data.total_patients > 0 ? Math.round((Number(data.links?.active || 0) / Number(data.total_patients)) * 100) : 0;
  const digitalPct = Number(data.eprescriptions?.total || 0) > 0 ? Math.round(((Number(data.eprescriptions?.total || 0) - Number(data.eprescriptions?.received || 0)) / Number(data.eprescriptions?.total || 0)) * 100) : 0;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard label="ABHA-Linked Patients" value={data.links?.active || 0} sub={`${adoptionPct}% adoption`} accent={adoptionPct >= 50 ? "text-green-600" : "text-amber-600"} />
        <StatCard label="e-Prescriptions" value={data.eprescriptions?.total || 0} sub={`${data.eprescriptions?.verified || 0} verified`} />
        <StatCard label="Active Consents" value={data.consents?.granted || 0} sub={`${data.consents?.pending || 0} pending`} />
        <StatCard label="Digital Rx Rate" value={`${digitalPct}%`} sub="vs paper prescriptions" accent={digitalPct >= 30 ? "text-green-600" : "text-amber-600"} />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="border rounded-lg p-4 space-y-2">
          <h3 className="font-semibold text-sm">e-Prescription Status Breakdown</h3>
          <div className="space-y-1 text-sm">
            <StatusRow label="Received (Pending)" count={data.eprescriptions?.received || 0} color="bg-blue-500" total={data.eprescriptions?.total || 1} />
            <StatusRow label="Verified" count={data.eprescriptions?.verified || 0} color="bg-green-500" total={data.eprescriptions?.total || 1} />
            <StatusRow label="Linked to Prescription" count={data.eprescriptions?.linked || 0} color="bg-emerald-500" total={data.eprescriptions?.total || 1} />
            <StatusRow label="Rejected" count={data.eprescriptions?.rejected || 0} color="bg-red-500" total={data.eprescriptions?.total || 1} />
          </div>
        </div>
        <div className="border rounded-lg p-4 space-y-2">
          <h3 className="font-semibold text-sm">Consent Overview</h3>
          <div className="space-y-1 text-sm">
            <StatusRow label="Granted" count={data.consents?.granted || 0} color="bg-green-500" total={data.consents?.total || 1} />
            <StatusRow label="Pending" count={data.consents?.pending || 0} color="bg-yellow-500" total={data.consents?.total || 1} />
            <StatusRow label="Revoked / Expired / Denied" count={data.consents?.inactive || 0} color="bg-gray-400" total={data.consents?.total || 1} />
          </div>
        </div>
      </div>
    </div>
  );
}

function StatusRow({ label, count, color, total }: { label: string; count: number | string; color: string; total: number | string }) {
  const pct = Number(total) > 0 ? Math.round((Number(count) / Number(total)) * 100) : 0;
  return (
    <div className="flex items-center gap-2">
      <span className="w-36 truncate">{label}</span>
      <div className="flex-1 h-3 bg-muted rounded overflow-hidden"><div className={`h-full ${color} rounded`} style={{ width: `${pct}%` }} /></div>
      <span className="w-8 text-right font-medium">{count}</span>
    </div>
  );
}

function PatientLinksView() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [showLink, setShowLink] = useState(false);
  const [showVerify, setShowVerify] = useState(false);
  const [verifyId, setVerifyId] = useState("");
  const [verifyResult, setVerifyResult] = useState<any>(null);
  const [form, setForm] = useState({ patient_id: "", abha_id: "", abha_address: "", consent_given: false, consent_expiry: "" });
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const { data: links = [] } = useQuery({ queryKey: ["abdm-links", filter, search], queryFn: () => apiFetch(`/pharmacy/abdm/patient-links?status=${filter}&search=${search}`) });
  const { data: patients = [] } = useQuery({ queryKey: ["patients-list"], queryFn: () => apiFetch("/patients") });

  const linkMut = useMutation({ mutationFn: (d: any) => apiPost("/pharmacy/abdm/patient-links", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["abdm-links"] }); qc.invalidateQueries({ queryKey: ["abdm-dashboard"] }); setShowLink(false); toast({ title: "ABHA linked" }); } });
  const revokeMut = useMutation({ mutationFn: (id: number) => apiPatch(`/pharmacy/abdm/patient-links/${id}`, { link_status: "revoked" }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["abdm-links"] }); qc.invalidateQueries({ queryKey: ["abdm-dashboard"] }); toast({ title: "Link revoked" }); } });
  const reactivateMut = useMutation({ mutationFn: (id: number) => apiPatch(`/pharmacy/abdm/patient-links/${id}`, { link_status: "active" }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["abdm-links"] }); qc.invalidateQueries({ queryKey: ["abdm-dashboard"] }); toast({ title: "Link reactivated" }); } });

  const handleVerify = async () => {
    try {
      const r = await apiPost("/pharmacy/abdm/verify-abha", { abha_id: verifyId });
      setVerifyResult(r);
    } catch { setVerifyResult({ valid: false, message: "Verification failed" }); }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="flex gap-2 items-center">
          <div className="relative"><Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" /><Input placeholder="Search ABHA ID, patient..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8 w-56" /></div>
          <Select value={filter} onValueChange={setFilter}><SelectTrigger className="w-32"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="active">Active</SelectItem><SelectItem value="revoked">Revoked</SelectItem></SelectContent></Select>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => { setVerifyId(""); setVerifyResult(null); setShowVerify(true); }}><Shield className="h-4 w-4 mr-1" /> Verify ABHA</Button>
          <Button size="sm" onClick={() => { setForm({ patient_id: "", abha_id: "", abha_address: "", consent_given: false, consent_expiry: "" }); setShowLink(true); }}><Plus className="h-4 w-4 mr-1" /> Link ABHA</Button>
        </div>
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr><th className="p-2 text-left w-8"></th><th className="p-2 text-left">Patient</th><th className="p-2 text-left">ABHA ID</th><th className="p-2 text-left">ABHA Address</th><th className="p-2 text-left">Status</th><th className="p-2 text-left">Consent</th><th className="p-2 text-left">Linked</th><th className="p-2 text-left">Actions</th></tr></thead>
          <tbody>
            {links.map((l: any) => (
              <>
                <tr key={l.id} className="border-t hover:bg-muted/30 cursor-pointer" onClick={() => setExpandedId(expandedId === l.id ? null : l.id)}>
                  <td className="p-2">{expandedId === l.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                  <td className="p-2 font-medium">{l.patient_name || "-"}<br /><span className="text-xs text-muted-foreground">{l.mrn || ""}</span></td>
                  <td className="p-2 font-mono text-xs">{l.abha_id}</td>
                  <td className="p-2 text-xs">{l.abha_address || "-"}</td>
                  <td className="p-2"><span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[l.link_status] || ""}`}>{l.link_status}</span></td>
                  <td className="p-2">{l.consent_given ? <CheckCircle className="h-4 w-4 text-green-600" /> : <XCircle className="h-4 w-4 text-red-400" />}</td>
                  <td className="p-2 text-xs">{l.linked_at ? new Date(l.linked_at).toLocaleDateString() : "-"}</td>
                  <td className="p-2">
                    {l.link_status === "active" ? <Button size="sm" variant="ghost" className="text-red-600 h-7 text-xs" onClick={e => { e.stopPropagation(); revokeMut.mutate(l.id); }}>Revoke</Button>
                      : <Button size="sm" variant="ghost" className="text-green-600 h-7 text-xs" onClick={e => { e.stopPropagation(); reactivateMut.mutate(l.id); }}>Reactivate</Button>}
                  </td>
                </tr>
                {expandedId === l.id && (
                  <tr key={`${l.id}-detail`} className="border-t bg-muted/10">
                    <td colSpan={8} className="p-4">
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
                        <div><span className="text-muted-foreground">Patient ID:</span> {l.patient_id}</div>
                        <div><span className="text-muted-foreground">Consent Expiry:</span> {l.consent_expiry ? new Date(l.consent_expiry).toLocaleDateString() : "No expiry"}</div>
                        <div><span className="text-muted-foreground">Created:</span> {new Date(l.created_at).toLocaleString()}</div>
                        <div><span className="text-muted-foreground">Updated:</span> {new Date(l.updated_at).toLocaleString()}</div>
                      </div>
                    </td>
                  </tr>
                )}
              </>
            ))}
            {links.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-muted-foreground">No ABHA links found</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={showLink} onOpenChange={setShowLink}>
        <DialogContent><DialogHeader><DialogTitle>Link ABHA ID to Patient</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Patient</Label>
              <Select value={form.patient_id} onValueChange={v => setForm({ ...form, patient_id: v })}>
                <SelectTrigger><SelectValue placeholder="Select patient" /></SelectTrigger>
                <SelectContent>{(patients as any[]).slice(0, 50).map((p: any) => <SelectItem key={p.id} value={String(p.id)}>{p.firstName} {p.lastName} ({p.mrn})</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>ABHA ID (XX-XXXX-XXXX-XXXX)</Label><Input value={form.abha_id} onChange={e => setForm({ ...form, abha_id: e.target.value })} placeholder="12-3456-7890-1234" /></div>
            <div><Label>ABHA Address</Label><Input value={form.abha_address} onChange={e => setForm({ ...form, abha_address: e.target.value })} placeholder="username@abdm" /></div>
            <div className="flex items-center gap-2"><Checkbox checked={form.consent_given} onCheckedChange={v => setForm({ ...form, consent_given: !!v })} /><Label>Patient consent obtained</Label></div>
            {form.consent_given && <div><Label>Consent Expiry (optional)</Label><Input type="date" value={form.consent_expiry} onChange={e => setForm({ ...form, consent_expiry: e.target.value })} /></div>}
          </div>
          <DialogFooter><Button onClick={() => linkMut.mutate({ ...form, patient_id: Number(form.patient_id) })} disabled={!form.patient_id || !form.abha_id}>Link ABHA</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showVerify} onOpenChange={setShowVerify}>
        <DialogContent><DialogHeader><DialogTitle>Verify ABHA ID</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>ABHA ID</Label><Input value={verifyId} onChange={e => setVerifyId(e.target.value)} placeholder="12-3456-7890-1234" /></div>
            <Button onClick={handleVerify} disabled={!verifyId}>Verify</Button>
            {verifyResult && (
              <div className={`p-3 rounded border text-sm ${verifyResult.valid ? "bg-green-50 border-green-200 text-green-700" : "bg-red-50 border-red-200 text-red-700"}`}>
                {verifyResult.valid ? <CheckCircle className="h-4 w-4 inline mr-1" /> : <XCircle className="h-4 w-4 inline mr-1" />}
                {verifyResult.message}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EPrescriptionsView() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [showImport, setShowImport] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [showFhir, setShowFhir] = useState(false);
  const [fhirInput, setFhirInput] = useState("");
  const [parsedMeds, setParsedMeds] = useState<any[] | null>(null);
  const [form, setForm] = useState({ source: "manual_upload", eprescription_id: "", doctor_name: "", doctor_hpr_id: "", patient_id: "", prescription_content: "{}", notes: "" });

  const { data: epres = [] } = useQuery({ queryKey: ["abdm-epres", statusFilter, sourceFilter, search], queryFn: () => apiFetch(`/pharmacy/abdm/eprescriptions?status=${statusFilter}&source=${sourceFilter}&search=${search}`) });
  const { data: patients = [] } = useQuery({ queryKey: ["patients-list"], queryFn: () => apiFetch("/patients") });

  const importMut = useMutation({ mutationFn: (d: any) => apiPost("/pharmacy/abdm/eprescriptions", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["abdm-epres"] }); qc.invalidateQueries({ queryKey: ["abdm-dashboard"] }); setShowImport(false); toast({ title: "e-Prescription imported" }); } });
  const verifyMut = useMutation({ mutationFn: (id: number) => apiPatch(`/pharmacy/abdm/eprescriptions/${id}`, { status: "verified", verified_by: 1 }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["abdm-epres"] }); qc.invalidateQueries({ queryKey: ["abdm-dashboard"] }); toast({ title: "e-Prescription verified" }); } });
  const rejectMut = useMutation({ mutationFn: ({ id, reason }: { id: number; reason: string }) => apiPatch(`/pharmacy/abdm/eprescriptions/${id}`, { status: "rejected", rejection_reason: reason }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["abdm-epres"] }); qc.invalidateQueries({ queryKey: ["abdm-dashboard"] }); toast({ title: "e-Prescription rejected" }); } });
  const linkMut = useMutation({ mutationFn: (id: number) => apiPatch(`/pharmacy/abdm/eprescriptions/${id}`, { status: "linked_to_prescription" }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["abdm-epres"] }); qc.invalidateQueries({ queryKey: ["abdm-dashboard"] }); toast({ title: "Linked to prescription" }); } });

  const handleParseFhir = async () => {
    try {
      const r = await apiPost("/pharmacy/abdm/parse-fhir", { fhir_content: fhirInput });
      setParsedMeds(r.medications);
    } catch { toast({ title: "Failed to parse FHIR", variant: "destructive" }); }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="flex gap-2 items-center">
          <div className="relative"><Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" /><Input placeholder="Search..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8 w-48" /></div>
          <Select value={statusFilter} onValueChange={setStatusFilter}><SelectTrigger className="w-36"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All Status</SelectItem><SelectItem value="received">Received</SelectItem><SelectItem value="verified">Verified</SelectItem><SelectItem value="linked_to_prescription">Linked</SelectItem><SelectItem value="rejected">Rejected</SelectItem></SelectContent></Select>
          <Select value={sourceFilter} onValueChange={setSourceFilter}><SelectTrigger className="w-36"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All Sources</SelectItem><SelectItem value="abdm">ABDM</SelectItem><SelectItem value="digilocker">DigiLocker</SelectItem><SelectItem value="telemedicine">Telemedicine</SelectItem><SelectItem value="manual_upload">Manual</SelectItem></SelectContent></Select>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => { setFhirInput(""); setParsedMeds(null); setShowFhir(true); }}><FileText className="h-4 w-4 mr-1" /> FHIR Parser</Button>
          <Button size="sm" onClick={() => { setForm({ source: "manual_upload", eprescription_id: "", doctor_name: "", doctor_hpr_id: "", patient_id: "", prescription_content: "{}", notes: "" }); setShowImport(true); }}><Plus className="h-4 w-4 mr-1" /> Import e-Rx</Button>
        </div>
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr><th className="p-2 text-left w-8"></th><th className="p-2 text-left">ID</th><th className="p-2 text-left">Source</th><th className="p-2 text-left">Doctor</th><th className="p-2 text-left">HPR ID</th><th className="p-2 text-left">Patient</th><th className="p-2 text-left">Status</th><th className="p-2 text-left">Received</th><th className="p-2 text-left">Actions</th></tr></thead>
          <tbody>
            {epres.map((e: any) => (
              <>
                <tr key={e.id} className="border-t hover:bg-muted/30 cursor-pointer" onClick={() => setExpandedId(expandedId === e.id ? null : e.id)}>
                  <td className="p-2">{expandedId === e.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                  <td className="p-2 font-mono text-xs">{e.eprescription_id || `#${e.id}`}</td>
                  <td className="p-2"><span className="px-2 py-0.5 rounded text-xs bg-muted">{SOURCE_LABELS[e.source] || e.source}</span>
                    {e.source === "telemedicine" && <span title="Telemedicine - Schedule X restricted"><AlertTriangle className="h-3 w-3 text-amber-500 inline ml-1" /></span>}
                  </td>
                  <td className="p-2">{e.doctor_name || "-"}</td>
                  <td className="p-2 font-mono text-xs">{e.doctor_hpr_id || "-"}</td>
                  <td className="p-2">{e.patient_name || "-"}<br /><span className="text-xs text-muted-foreground">{e.mrn || ""}</span></td>
                  <td className="p-2"><span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[e.status] || ""}`}>{e.status?.replace(/_/g, " ")}</span></td>
                  <td className="p-2 text-xs">{new Date(e.received_at).toLocaleDateString()}</td>
                  <td className="p-2">
                    <div className="flex gap-1" onClick={ev => ev.stopPropagation()}>
                      {e.status === "received" && <><Button size="sm" variant="ghost" className="h-7 text-xs text-green-600" onClick={() => verifyMut.mutate(e.id)}>Verify</Button><Button size="sm" variant="ghost" className="h-7 text-xs text-red-600" onClick={() => rejectMut.mutate({ id: e.id, reason: "Manual rejection" })}>Reject</Button></>}
                      {e.status === "verified" && <Button size="sm" variant="ghost" className="h-7 text-xs text-blue-600" onClick={() => linkMut.mutate(e.id)}>Link to Rx</Button>}
                    </div>
                  </td>
                </tr>
                {expandedId === e.id && (
                  <tr key={`${e.id}-d`} className="border-t bg-muted/10">
                    <td colSpan={9} className="p-4">
                      <div className="space-y-3">
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                          <div><span className="text-muted-foreground">FHIR Resource ID:</span> {e.fhir_resource_id || "N/A"}</div>
                          <div><span className="text-muted-foreground">Verified At:</span> {e.verified_at ? new Date(e.verified_at).toLocaleString() : "Not verified"}</div>
                          <div><span className="text-muted-foreground">Rejection Reason:</span> {e.rejection_reason || "N/A"}</div>
                          <div><span className="text-muted-foreground">Notes:</span> {e.notes || "-"}</div>
                        </div>
                        {e.prescription_content && Object.keys(e.prescription_content).length > 0 && (
                          <div>
                            <h4 className="text-xs font-semibold mb-1">Prescription Content (FHIR)</h4>
                            <pre className="text-[10px] bg-muted p-2 rounded overflow-auto max-h-40 font-mono">{JSON.stringify(e.prescription_content, null, 2)}</pre>
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </>
            ))}
            {epres.length === 0 && <tr><td colSpan={9} className="p-6 text-center text-muted-foreground">No e-Prescriptions found</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={showImport} onOpenChange={setShowImport}>
        <DialogContent className="max-w-lg"><DialogHeader><DialogTitle>Import e-Prescription</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Source</Label>
              <Select value={form.source} onValueChange={v => setForm({ ...form, source: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="abdm">ABDM</SelectItem><SelectItem value="digilocker">DigiLocker</SelectItem><SelectItem value="telemedicine">Telemedicine</SelectItem><SelectItem value="manual_upload">Manual Upload</SelectItem></SelectContent>
              </Select>
            </div>
            <div><Label>e-Prescription ID (optional)</Label><Input value={form.eprescription_id} onChange={e => setForm({ ...form, eprescription_id: e.target.value })} /></div>
            <div><Label>Doctor Name</Label><Input value={form.doctor_name} onChange={e => setForm({ ...form, doctor_name: e.target.value })} /></div>
            <div><Label>Doctor HPR ID (optional)</Label><Input value={form.doctor_hpr_id} onChange={e => setForm({ ...form, doctor_hpr_id: e.target.value })} /></div>
            <div><Label>Patient</Label>
              <Select value={form.patient_id} onValueChange={v => setForm({ ...form, patient_id: v })}>
                <SelectTrigger><SelectValue placeholder="Select patient" /></SelectTrigger>
                <SelectContent>{(patients as any[]).slice(0, 50).map((p: any) => <SelectItem key={p.id} value={String(p.id)}>{p.firstName} {p.lastName} ({p.mrn})</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Prescription Content (JSON/FHIR)</Label><textarea className="w-full border rounded p-2 text-xs font-mono h-24" value={form.prescription_content} onChange={e => setForm({ ...form, prescription_content: e.target.value })} /></div>
            <div><Label>Notes</Label><Input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></div>
          </div>
          <DialogFooter><Button onClick={() => { let pc = {}; try { pc = JSON.parse(form.prescription_content); } catch {} importMut.mutate({ ...form, patient_id: form.patient_id ? Number(form.patient_id) : null, prescription_content: pc }); }} disabled={!form.source}>Import</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showFhir} onOpenChange={setShowFhir}>
        <DialogContent className="max-w-2xl"><DialogHeader><DialogTitle>FHIR MedicationRequest Parser</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Paste FHIR JSON (MedicationRequest Bundle or single resource)</Label>
              <textarea className="w-full border rounded p-2 text-xs font-mono h-32" value={fhirInput} onChange={e => setFhirInput(e.target.value)} placeholder='{"resourceType":"Bundle","entry":[...]}' />
            </div>
            <Button onClick={handleParseFhir} disabled={!fhirInput}>Parse</Button>
            {parsedMeds && (
              <div className="border rounded p-3 space-y-2">
                <h4 className="text-sm font-semibold">Parsed Medications ({parsedMeds.length})</h4>
                {parsedMeds.length === 0 && <p className="text-xs text-muted-foreground">No MedicationRequest resources found in the input</p>}
                <table className="w-full text-xs">
                  <thead><tr className="border-b"><th className="p-1 text-left">Drug</th><th className="p-1 text-left">Dosage</th><th className="p-1 text-left">Frequency</th><th className="p-1 text-left">Route</th><th className="p-1 text-left">Qty</th><th className="p-1 text-left">Duration</th></tr></thead>
                  <tbody>{parsedMeds.map((m: any, i: number) => (
                    <tr key={i} className="border-b"><td className="p-1 font-medium">{m.drug_name}</td><td className="p-1">{m.dosage || "-"}</td><td className="p-1">{m.frequency || "-"}</td><td className="p-1">{m.route || "-"}</td><td className="p-1">{m.quantity || "-"}</td><td className="p-1">{m.duration ? `${m.duration} ${m.duration_unit}` : "-"}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ConsentsView() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [filter, setFilter] = useState("all");
  const [showNew, setShowNew] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [form, setForm] = useState({ patient_id: "", purpose: "share", hi_types: [] as string[], valid_from: "", valid_to: "", notes: "" });

  const { data: consents = [] } = useQuery({ queryKey: ["abdm-consents", filter], queryFn: () => apiFetch(`/pharmacy/abdm/consents?status=${filter}`) });
  const { data: patients = [] } = useQuery({ queryKey: ["patients-list"], queryFn: () => apiFetch("/patients") });

  const createMut = useMutation({ mutationFn: (d: any) => apiPost("/pharmacy/abdm/consents", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["abdm-consents"] }); qc.invalidateQueries({ queryKey: ["abdm-dashboard"] }); setShowNew(false); toast({ title: "Consent requested" }); } });
  const updateMut = useMutation({ mutationFn: ({ id, status }: { id: number; status: string }) => apiPatch(`/pharmacy/abdm/consents/${id}`, { status }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["abdm-consents"] }); qc.invalidateQueries({ queryKey: ["abdm-dashboard"] }); toast({ title: "Consent updated" }); } });

  const HI_TYPES = ["Prescription", "DiagnosticReport", "OPConsultation", "DischargeSummary", "ImmunizationRecord", "HealthDocumentRecord", "WellnessRecord"];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <Select value={filter} onValueChange={setFilter}><SelectTrigger className="w-36"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="requested">Requested</SelectItem><SelectItem value="granted">Granted</SelectItem><SelectItem value="denied">Denied</SelectItem><SelectItem value="revoked">Revoked</SelectItem><SelectItem value="expired">Expired</SelectItem></SelectContent></Select>
        <Button size="sm" onClick={() => { setForm({ patient_id: "", purpose: "share", hi_types: [], valid_from: "", valid_to: "", notes: "" }); setShowNew(true); }}><Plus className="h-4 w-4 mr-1" /> Request Consent</Button>
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr><th className="p-2 text-left w-8"></th><th className="p-2 text-left">Patient</th><th className="p-2 text-left">Purpose</th><th className="p-2 text-left">HI Types</th><th className="p-2 text-left">Status</th><th className="p-2 text-left">Valid Period</th><th className="p-2 text-left">Actions</th></tr></thead>
          <tbody>
            {consents.map((c: any) => (
              <>
                <tr key={c.id} className="border-t hover:bg-muted/30 cursor-pointer" onClick={() => setExpandedId(expandedId === c.id ? null : c.id)}>
                  <td className="p-2">{expandedId === c.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                  <td className="p-2 font-medium">{c.patient_name || "-"}<br /><span className="text-xs text-muted-foreground">{c.mrn || ""}</span></td>
                  <td className="p-2 capitalize">{c.purpose}</td>
                  <td className="p-2 text-xs">{(c.hi_types || []).join(", ") || "-"}</td>
                  <td className="p-2"><span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[c.status] || ""}`}>{c.status}</span></td>
                  <td className="p-2 text-xs">{c.valid_from ? new Date(c.valid_from).toLocaleDateString() : "?"} - {c.valid_to ? new Date(c.valid_to).toLocaleDateString() : "?"}</td>
                  <td className="p-2" onClick={ev => ev.stopPropagation()}>
                    {c.status === "requested" && <><Button size="sm" variant="ghost" className="h-7 text-xs text-green-600" onClick={() => updateMut.mutate({ id: c.id, status: "granted" })}>Grant</Button><Button size="sm" variant="ghost" className="h-7 text-xs text-red-600" onClick={() => updateMut.mutate({ id: c.id, status: "denied" })}>Deny</Button></>}
                    {c.status === "granted" && <Button size="sm" variant="ghost" className="h-7 text-xs text-red-600" onClick={() => updateMut.mutate({ id: c.id, status: "revoked" })}>Revoke</Button>}
                  </td>
                </tr>
                {expandedId === c.id && (
                  <tr key={`${c.id}-d`} className="border-t bg-muted/10">
                    <td colSpan={7} className="p-4">
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                        <div><span className="text-muted-foreground">Consent Artefact ID:</span> {c.consent_id || "N/A"}</div>
                        <div><span className="text-muted-foreground">Granted At:</span> {c.granted_at ? new Date(c.granted_at).toLocaleString() : "Not granted"}</div>
                        <div><span className="text-muted-foreground">Notes:</span> {c.notes || "-"}</div>
                        <div><span className="text-muted-foreground">Created:</span> {new Date(c.created_at).toLocaleString()}</div>
                      </div>
                    </td>
                  </tr>
                )}
              </>
            ))}
            {consents.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">No consent artefacts found</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={showNew} onOpenChange={setShowNew}>
        <DialogContent><DialogHeader><DialogTitle>Request Patient Consent</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Patient</Label>
              <Select value={form.patient_id} onValueChange={v => setForm({ ...form, patient_id: v })}>
                <SelectTrigger><SelectValue placeholder="Select patient" /></SelectTrigger>
                <SelectContent>{(patients as any[]).slice(0, 50).map((p: any) => <SelectItem key={p.id} value={String(p.id)}>{p.firstName} {p.lastName} ({p.mrn})</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Purpose</Label>
              <Select value={form.purpose} onValueChange={v => setForm({ ...form, purpose: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="share">Share Health Records</SelectItem><SelectItem value="link">Link Records</SelectItem><SelectItem value="access">Access Records</SelectItem></SelectContent>
              </Select>
            </div>
            <div><Label>Health Information Types</Label>
              <div className="grid grid-cols-2 gap-1 mt-1">
                {HI_TYPES.map(t => (
                  <label key={t} className="flex items-center gap-1.5 text-xs cursor-pointer">
                    <Checkbox checked={form.hi_types.includes(t)} onCheckedChange={v => setForm({ ...form, hi_types: v ? [...form.hi_types, t] : form.hi_types.filter(x => x !== t) })} />
                    {t}
                  </label>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Valid From</Label><Input type="date" value={form.valid_from} onChange={e => setForm({ ...form, valid_from: e.target.value })} /></div>
              <div><Label>Valid To</Label><Input type="date" value={form.valid_to} onChange={e => setForm({ ...form, valid_to: e.target.value })} /></div>
            </div>
            <div><Label>Notes</Label><Input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></div>
          </div>
          <DialogFooter><Button onClick={() => createMut.mutate({ ...form, patient_id: Number(form.patient_id) })} disabled={!form.patient_id}>Request Consent</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReportsView() {
  const [report, setReport] = useState("adoption");
  const { data: adoption } = useQuery({ queryKey: ["abdm-report-adoption"], queryFn: () => apiFetch("/pharmacy/abdm/reports/adoption"), enabled: report === "adoption" });
  const { data: sources = [] } = useQuery({ queryKey: ["abdm-report-sources"], queryFn: () => apiFetch("/pharmacy/abdm/reports/eprescription-sources"), enabled: report === "sources" });
  const { data: telemed = [] } = useQuery({ queryKey: ["abdm-report-telemed"], queryFn: () => apiFetch("/pharmacy/abdm/reports/telemedicine-compliance"), enabled: report === "telemedicine" });

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {[{ id: "adoption", label: "ABDM Adoption" }, { id: "sources", label: "e-Rx Source Breakdown" }, { id: "telemedicine", label: "Telemedicine Compliance" }].map(r => (
          <button key={r.id} onClick={() => setReport(r.id)} className={`px-3 py-1.5 text-xs rounded border ${report === r.id ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>{r.label}</button>
        ))}
      </div>

      {report === "adoption" && adoption && (
        <div className="space-y-4">
          <h3 className="font-semibold text-sm">ABDM Adoption Metrics</h3>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            <MetricCard label="Total Patients" value={adoption.total_patients} />
            <MetricCard label="ABHA-Linked" value={adoption.linked_patients} sub={`${adoption.total_patients > 0 ? Math.round((Number(adoption.linked_patients) / Number(adoption.total_patients)) * 100) : 0}%`} />
            <MetricCard label="Total e-Prescriptions" value={adoption.total_eprescriptions} />
            <MetricCard label="Digital Prescriptions" value={adoption.digital_prescriptions} />
            <MetricCard label="Telemedicine Rx" value={adoption.telemedicine_prescriptions} />
            <MetricCard label="Active Consents" value={adoption.active_consents} />
          </div>
        </div>
      )}

      {report === "sources" && (
        <div className="space-y-4">
          <h3 className="font-semibold text-sm">e-Prescription Source Breakdown</h3>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-muted/50"><tr><th className="p-2 text-left">Source</th><th className="p-2 text-right">Total</th><th className="p-2 text-right">Verified</th><th className="p-2 text-right">Verification Rate</th></tr></thead>
              <tbody>
                {sources.map((s: any) => (
                  <tr key={s.source} className="border-t">
                    <td className="p-2 font-medium">{SOURCE_LABELS[s.source] || s.source}</td>
                    <td className="p-2 text-right">{s.count}</td>
                    <td className="p-2 text-right">{s.verified_count}</td>
                    <td className="p-2 text-right">{Number(s.count) > 0 ? Math.round((Number(s.verified_count) / Number(s.count)) * 100) : 0}%</td>
                  </tr>
                ))}
                {sources.length === 0 && <tr><td colSpan={4} className="p-4 text-center text-muted-foreground">No data</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {report === "telemedicine" && (
        <div className="space-y-4">
          <h3 className="font-semibold text-sm">Telemedicine Prescription Compliance Log</h3>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-muted/50"><tr><th className="p-2 text-left">#</th><th className="p-2 text-left">Doctor</th><th className="p-2 text-left">HPR ID</th><th className="p-2 text-left">Patient</th><th className="p-2 text-left">Status</th><th className="p-2 text-left">Received</th><th className="p-2 text-left">Verified</th></tr></thead>
              <tbody>
                {telemed.map((t: any) => (
                  <tr key={t.id} className="border-t">
                    <td className="p-2">{t.id}</td>
                    <td className="p-2">{t.doctor_name || "-"}</td>
                    <td className="p-2 font-mono text-xs">{t.doctor_hpr_id || <span className="text-red-500">Missing</span>}</td>
                    <td className="p-2">{t.patient_name || "-"}</td>
                    <td className="p-2"><span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[t.status] || ""}`}>{t.status}</span></td>
                    <td className="p-2 text-xs">{new Date(t.received_at).toLocaleDateString()}</td>
                    <td className="p-2 text-xs">{t.verified_at ? new Date(t.verified_at).toLocaleDateString() : "-"}</td>
                  </tr>
                ))}
                {telemed.length === 0 && <tr><td colSpan={7} className="p-4 text-center text-muted-foreground">No telemedicine prescriptions</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value, sub, accent }: { label: string; value: number | string; sub?: string; accent?: string }) {
  return (
    <div className="bg-background border rounded-lg px-4 py-3 text-center">
      <div className={`text-xl font-bold ${accent || ""}`}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
      {sub && <div className="text-[10px] text-muted-foreground mt-0.5">{sub}</div>}
    </div>
  );
}

function MetricCard({ label, value, sub }: { label: string; value: number | string; sub?: string }) {
  return (
    <div className="border rounded-lg p-3 text-center">
      <div className="text-lg font-bold">{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
      {sub && <div className="text-xs font-medium text-primary">{sub}</div>}
    </div>
  );
}
