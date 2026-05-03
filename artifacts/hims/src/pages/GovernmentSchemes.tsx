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
  Search, Plus, RefreshCw, CheckCircle2, XCircle, Clock, AlertTriangle,
  ArrowRight, FileText, IndianRupee, Landmark, Shield, Activity,
  Building2, CircleDot
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
async function apiFetch(url: string) { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); }
async function apiPost(url: string, data: Record<string, unknown>) { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); }
async function apiPatch(url: string, data: Record<string, unknown>) { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); }

interface SchemeRecord { id: number; scheme_code: string; scheme_name: string; scheme_type: string; description: string; is_active: boolean; api_status: string; empanelment_id?: string; api_endpoint?: string; portal_url?: string; helpdesk_phone?: string; helpdesk_email?: string; nodal_officer?: string; package_list_url?: string; claim_portal_url?: string; config?: Record<string, unknown> }
interface HbpPackage { id: number; package_code: string; package_name: string; specialty: string; package_amount: number; procedure_type: string }
interface Transaction { id: number; patient_id?: number; patient_name?: string; mrn?: string; claim_status?: string; status?: string; claim_amount?: number; package_amount?: number; package_name?: string; hbp_package_name?: string; treatment_type?: string; procedure_name?: string; pre_auth_status?: string; pmjay_id?: string; cghs_card_number?: string; echs_card_number?: string; beneficiary_id?: string; scheme_name?: string; requires_zo_approval?: boolean; notes?: string; created_at?: string; claim_form_number?: string; ward_entitlement?: string; total_billed_amount?: number; cghs_payable_amount?: number; claim_paid_amount?: number; estimated_cost?: number; zo_approval_status?: string; zo_approval_number?: string; [key: string]: any }
interface ClaimEntry { id: number; scheme: string; beneficiary_id: string; description: string; status: string; amount: number; paid_amount: number; submitted_at: string | null; approved_at: string | null; paid_at: string | null; patient_name: string }
interface DashboardData { pmjay: Record<string, number>; cghs: Record<string, number>; echs: Record<string, number>; stateSchemes: Record<string, number>; schemes: SchemeRecord[] }

type Tab = "dashboard" | "pmjay" | "cghs" | "echs" | "state" | "esi" | "tracker";
const TABS: { id: Tab; label: string }[] = [
  { id: "dashboard", label: "Dashboard" },
  { id: "pmjay", label: "PMJAY" },
  { id: "cghs", label: "CGHS" },
  { id: "echs", label: "ECHS" },
  { id: "state", label: "State Schemes" },
  { id: "esi", label: "ESI/ESIC" },
  { id: "tracker", label: "Claim Tracker" },
];

const STATUS_COLORS: Record<string, string> = {
  not_submitted: "bg-gray-100 text-gray-700",
  submitted: "bg-blue-100 text-blue-700",
  approved: "bg-green-100 text-green-700",
  paid: "bg-emerald-100 text-emerald-700",
  rejected: "bg-red-100 text-red-700",
  pending: "bg-amber-100 text-amber-700",
  verified: "bg-green-100 text-green-700",
  connected: "bg-green-100 text-green-700",
  disconnected: "bg-red-100 text-red-700",
};

function StatusBadge({ status }: { status: string | undefined | null }) {
  status = status || "";
  return (
    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${STATUS_COLORS[status] || "bg-gray-100 text-gray-700"}`}>
      {status.replace(/_/g, " ")}
    </span>
  );
}

function formatCurrency(n: number | null | undefined) {
  if (!n) return "₹0";
  return "₹" + Number(n).toLocaleString("en-IN");
}

function KpiCard({ title, value, subtitle, icon: Icon, color }: { title: string; value: string | number; subtitle?: string; icon: React.ComponentType<{ className?: string }>; color: string }) {
  return (
    <div className="bg-white rounded-lg border p-4 flex items-start gap-3">
      <div className={`p-2 rounded-lg ${color}`}>
        <Icon className="h-5 w-5" />
      </div>
      <div>
        <p className="text-xs text-muted-foreground">{title}</p>
        <p className="text-xl font-bold">{value}</p>
        {subtitle && <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>}
      </div>
    </div>
  );
}

export default function GovernmentSchemes() {
  const [tab, setTab] = useState<Tab>("dashboard");
  const { toast } = useToast();

  const ensureMut = useMutation({
    mutationFn: () => apiPost("/government-schemes/ensure-tables", {}),
    onSuccess: () => toast({ title: "Tables initialized" }),
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Landmark className="h-6 w-6 text-primary" />
          <h1 className="text-2xl font-bold tracking-tight">Government Schemes</h1>
        </div>
        <Button size="sm" variant="outline" onClick={() => ensureMut.mutate()} disabled={ensureMut.isPending}>
          {ensureMut.isPending ? <RefreshCw className="h-4 w-4 animate-spin mr-1" /> : null}
          Initialize Tables
        </Button>
      </div>
      <div className="flex gap-1 border-b overflow-x-auto">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-sm whitespace-nowrap border-b-2 transition-colors ${tab === t.id ? "border-primary text-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "dashboard" && <DashboardView />}
      {tab === "pmjay" && <PmjayView />}
      {tab === "cghs" && <CghsView />}
      {tab === "echs" && <EchsView />}
      {tab === "state" && <StateView />}
      {tab === "esi" && <EsiView />}
      {tab === "tracker" && <ClaimTrackerView />}
    </div>
  );
}

function DashboardView() {
  const { data, isLoading } = useQuery({ queryKey: ["gov-dashboard"], queryFn: () => apiFetch("/government-schemes/dashboard") });
  if (isLoading) return <div className="text-center py-8 text-muted-foreground">Loading dashboard...</div>;
  if (!data) return <div className="text-center py-8 text-muted-foreground">No data available. Click "Initialize Tables" first.</div>;

  const p = data.pmjay || {};
  const c = data.cghs || {};
  const e = data.echs || {};
  const s = data.stateSchemes || {};
  const schemes = data.schemes || [];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard title="PMJAY Active" value={Number(p.total || 0)} subtitle={`${formatCurrency(p.outstanding_amount)} outstanding`} icon={Shield} color="bg-blue-50 text-blue-600" />
        <KpiCard title="CGHS Active" value={Number(c.total || 0)} subtitle={`${formatCurrency(c.outstanding_amount)} outstanding`} icon={Building2} color="bg-green-50 text-green-600" />
        <KpiCard title="ECHS Active" value={Number(e.total || 0)} subtitle={`${e.pending_zo_approval || 0} pending ZO`} icon={Shield} color="bg-amber-50 text-amber-600" />
        <KpiCard title="State Schemes" value={Number(s.total || 0)} subtitle={`${formatCurrency(s.outstanding_amount)} outstanding`} icon={Landmark} color="bg-purple-50 text-purple-600" />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white rounded-lg border p-4">
          <h3 className="font-semibold mb-3">Claims Pipeline</h3>
          <div className="space-y-2">
            {[
              { label: "Submitted", pmjay: Number(p.pending_claims || 0), cghs: Number(c.pending_claims || 0), echs: Number(e.pending_claims || 0), state: Number(s.pending_claims || 0) },
              { label: "Approved", pmjay: Number(p.approved_claims || 0), cghs: Number(c.approved_claims || 0), echs: Number(e.approved_claims || 0), state: Number(s.approved_claims || 0) },
              { label: "Paid", pmjay: Number(p.paid_claims || 0), cghs: Number(c.paid_claims || 0), echs: Number(e.paid_claims || 0), state: Number(s.paid_claims || 0) },
            ].map(row => (
              <div key={row.label} className="flex items-center gap-2 text-sm">
                <span className="w-24 font-medium">{row.label}</span>
                <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 text-xs">PMJAY: {row.pmjay}</span>
                <span className="px-2 py-0.5 rounded bg-green-50 text-green-700 text-xs">CGHS: {row.cghs}</span>
                <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-700 text-xs">ECHS: {row.echs}</span>
                <span className="px-2 py-0.5 rounded bg-purple-50 text-purple-700 text-xs">State: {row.state}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white rounded-lg border p-4">
          <h3 className="font-semibold mb-3">API Integration Status</h3>
          {schemes.length === 0 ? (
            <p className="text-sm text-muted-foreground">No schemes configured yet.</p>
          ) : (
            <div className="space-y-2">
              {schemes.map((s: SchemeRecord) => (
                <div key={s.id} className="flex items-center justify-between text-sm">
                  <div className="flex items-center gap-2">
                    <CircleDot className={`h-3 w-3 ${s.api_status === 'connected' ? 'text-green-500' : 'text-red-400'}`} />
                    <span>{s.scheme_name}</span>
                  </div>
                  <StatusBadge status={s.api_status} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="bg-white rounded-lg border p-4">
        <h3 className="font-semibold mb-3">Outstanding Amounts</h3>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="text-center">
            <p className="text-lg font-bold text-blue-600">{formatCurrency(p.outstanding_amount)}</p>
            <p className="text-xs text-muted-foreground">PMJAY Outstanding</p>
            <p className="text-xs text-green-600">{formatCurrency(p.paid_amount)} paid</p>
          </div>
          <div className="text-center">
            <p className="text-lg font-bold text-green-600">{formatCurrency(c.outstanding_amount)}</p>
            <p className="text-xs text-muted-foreground">CGHS Outstanding</p>
            <p className="text-xs text-green-600">{formatCurrency(c.paid_amount)} paid</p>
          </div>
          <div className="text-center">
            <p className="text-lg font-bold text-amber-600">{formatCurrency(e.outstanding_amount)}</p>
            <p className="text-xs text-muted-foreground">ECHS Outstanding</p>
            <p className="text-xs text-green-600">{formatCurrency(e.paid_amount)} paid</p>
          </div>
          <div className="text-center">
            <p className="text-lg font-bold text-purple-600">{formatCurrency(s.outstanding_amount)}</p>
            <p className="text-xs text-muted-foreground">State Schemes</p>
            <p className="text-xs text-green-600">{formatCurrency(s.paid_amount)} paid</p>
          </div>
        </div>
      </div>
    </div>
  );
}

function PmjayView() {
  const [sub, setSub] = useState<"verify" | "packages" | "preauth" | "claims">("verify");
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {(["verify", "packages", "preauth", "claims"] as const).map(s => (
          <Button key={s} size="sm" variant={sub === s ? "default" : "outline"} onClick={() => setSub(s)} className="capitalize">
            {s === "verify" ? "Verify Beneficiary" : s === "packages" ? "HBP Packages" : s === "preauth" ? "Pre-Auth" : "Claims"}
          </Button>
        ))}
      </div>
      {sub === "verify" && <PmjayVerify />}
      {sub === "packages" && <HbpPackages />}
      {sub === "preauth" && <PmjayPreAuth />}
      {sub === "claims" && <PmjayClaims />}
    </div>
  );
}

function PmjayVerify() {
  const [pmjayId, setPmjayId] = useState("");
  const [patientId, setPatientId] = useState("");
  const { toast } = useToast();
  const verifyMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/pmjay/verify", data),
  });

  return (
    <div className="bg-white rounded-lg border p-6 max-w-lg">
      <h3 className="font-semibold mb-4 flex items-center gap-2"><Shield className="h-5 w-5 text-blue-500" /> PMJAY Beneficiary Verification</h3>
      <div className="space-y-3">
        <div>
          <Label>PMJAY ID / Ayushman Card Number</Label>
          <Input value={pmjayId} onChange={e => setPmjayId(e.target.value)} placeholder="Enter PMJAY ID" />
        </div>
        <div>
          <Label>Patient ID</Label>
          <Input type="number" value={patientId} onChange={e => setPatientId(e.target.value)} placeholder="Enter Patient ID" />
        </div>
        <Button onClick={() => {
          if (!pmjayId || !patientId) { toast({ title: "Fill all fields", variant: "destructive" }); return; }
          verifyMut.mutate({ pmjay_id: pmjayId, patient_id: Number(patientId) });
        }} disabled={verifyMut.isPending}>
          {verifyMut.isPending ? <RefreshCw className="h-4 w-4 animate-spin mr-1" /> : <Search className="h-4 w-4 mr-1" />}
          Verify Beneficiary
        </Button>
        {verifyMut.data && (
          <div className={`mt-4 p-4 rounded-lg border ${verifyMut.data.verified ? "bg-green-50 border-green-200" : "bg-red-50 border-red-200"}`}>
            <div className="flex items-center gap-2 mb-2">
              {verifyMut.data.verified ? <CheckCircle2 className="h-5 w-5 text-green-600" /> : <XCircle className="h-5 w-5 text-red-600" />}
              <span className="font-semibold">{verifyMut.data.verified ? "Verified" : "Not Verified"}</span>
            </div>
            <p className="text-sm">Name: {verifyMut.data.beneficiary_name}</p>
            <p className="text-sm">Family ID: {verifyMut.data.family_id}</p>
            <p className="text-sm text-muted-foreground mt-1">{verifyMut.data.message}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function HbpPackages() {
  const [search, setSearch] = useState("");
  const [specialty, setSpecialty] = useState("");
  const { data, isLoading, refetch } = useQuery({
    queryKey: ["hbp-packages", search, specialty],
    queryFn: () => apiFetch(`/government-schemes/pmjay/hbp-packages?search=${encodeURIComponent(search)}&specialty=${encodeURIComponent(specialty)}`),
    enabled: false,
  });

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-lg border p-4">
        <h3 className="font-semibold mb-3">HBP Package Search (3000+ Packages)</h3>
        <div className="flex gap-2 mb-4">
          <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search package name or code..." className="max-w-xs" />
          <Input value={specialty} onChange={e => setSpecialty(e.target.value)} placeholder="Filter by specialty..." className="max-w-xs" />
          <Button onClick={() => refetch()}>
            <Search className="h-4 w-4 mr-1" /> Search
          </Button>
        </div>
        {isLoading && <p className="text-sm text-muted-foreground">Searching...</p>}
        {data && Array.isArray(data) && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-gray-50">
                  <th className="text-left p-2">Code</th>
                  <th className="text-left p-2">Package Name</th>
                  <th className="text-left p-2">Specialty</th>
                  <th className="text-right p-2">Package Rate</th>
                </tr>
              </thead>
              <tbody>
                {data.length === 0 ? (
                  <tr><td colSpan={4} className="text-center p-4 text-muted-foreground">No packages found. Ensure HBP reference data is seeded.</td></tr>
                ) : data.map((pkg: HbpPackage) => (
                  <tr key={pkg.id || pkg.package_code} className="border-b hover:bg-gray-50">
                    <td className="p-2 font-mono text-xs">{pkg.package_code}</td>
                    <td className="p-2">{pkg.package_name}</td>
                    <td className="p-2">{pkg.specialty}</td>
                    <td className="p-2 text-right font-medium">{formatCurrency(pkg.package_amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function PmjayPreAuth() {
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({ patient_id: "", pmjay_id: "", beneficiary_name: "", family_id: "", hbp_package_code: "", hbp_package_name: "", hbp_specialty: "", package_amount: "" });
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data: txns, isLoading } = useQuery({ queryKey: ["pmjay-txns"], queryFn: () => apiFetch("/government-schemes/pmjay/transactions") });

  const createMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/pmjay/pre-auth", data),
    onSuccess: () => { toast({ title: "Pre-auth submitted" }); qc.invalidateQueries({ queryKey: ["pmjay-txns"] }); setShowForm(false); },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-semibold">PMJAY Pre-Authorization</h3>
        <Button size="sm" onClick={() => setShowForm(true)}><Plus className="h-4 w-4 mr-1" /> New Pre-Auth</Button>
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : (
        <div className="bg-white rounded-lg border overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-gray-50">
                <th className="text-left p-2">PMJAY ID</th>
                <th className="text-left p-2">Patient</th>
                <th className="text-left p-2">Package</th>
                <th className="text-right p-2">Amount</th>
                <th className="text-left p-2">Pre-Auth</th>
                <th className="text-left p-2">Claim</th>
              </tr>
            </thead>
            <tbody>
              {(!txns || txns.length === 0) ? (
                <tr><td colSpan={6} className="text-center p-4 text-muted-foreground">No PMJAY transactions</td></tr>
              ) : txns.map((t: Transaction) => (
                <tr key={t.id} className="border-b hover:bg-gray-50">
                  <td className="p-2 font-mono text-xs">{t.pmjay_id}</td>
                  <td className="p-2">{t.patient_name || `#${t.patient_id}`}</td>
                  <td className="p-2 text-xs">{t.hbp_package_name || "-"}</td>
                  <td className="p-2 text-right">{formatCurrency(t.package_amount)}</td>
                  <td className="p-2"><StatusBadge status={t.pre_auth_status} /></td>
                  <td className="p-2"><StatusBadge status={t.claim_status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Submit PMJAY Pre-Authorization</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Patient ID</Label><Input type="number" value={form.patient_id} onChange={e => setForm({ ...form, patient_id: e.target.value })} /></div>
              <div><Label>PMJAY ID</Label><Input value={form.pmjay_id} onChange={e => setForm({ ...form, pmjay_id: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Beneficiary Name</Label><Input value={form.beneficiary_name} onChange={e => setForm({ ...form, beneficiary_name: e.target.value })} /></div>
              <div><Label>Family ID</Label><Input value={form.family_id} onChange={e => setForm({ ...form, family_id: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>HBP Package Code</Label><Input value={form.hbp_package_code} onChange={e => setForm({ ...form, hbp_package_code: e.target.value })} /></div>
              <div><Label>Package Amount</Label><Input type="number" value={form.package_amount} onChange={e => setForm({ ...form, package_amount: e.target.value })} /></div>
            </div>
            <div><Label>HBP Package Name</Label><Input value={form.hbp_package_name} onChange={e => setForm({ ...form, hbp_package_name: e.target.value })} /></div>
            <div><Label>Specialty</Label><Input value={form.hbp_specialty} onChange={e => setForm({ ...form, hbp_specialty: e.target.value })} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={() => createMut.mutate({ ...form, patient_id: Number(form.patient_id), package_amount: Number(form.package_amount) })} disabled={createMut.isPending}>
              Submit Pre-Auth
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PmjayClaims() {
  const { data, isLoading } = useQuery({ queryKey: ["pmjay-txns"], queryFn: () => apiFetch("/government-schemes/pmjay/transactions") });
  const qc = useQueryClient();
  const { toast } = useToast();
  const updateMut = useMutation({
    mutationFn: ({ id, ...data }: { id: number; [key: string]: unknown }) => apiPatch(`/government-schemes/pmjay/transactions/${id}`, data),
    onSuccess: () => { toast({ title: "Claim updated" }); qc.invalidateQueries({ queryKey: ["pmjay-txns"] }); },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
  const syncMut = useMutation({
    mutationFn: (id: number) => apiPost("/government-schemes/pmjay/claim-status-sync", { transaction_id: id }),
    onSuccess: (data) => toast({ title: "Sync complete", description: data.message }),
  });

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading...</p>;

  return (
    <div className="space-y-4">
      <h3 className="font-semibold">PMJAY Claim Tracking</h3>
      <div className="bg-white rounded-lg border overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-gray-50">
              <th className="text-left p-2">PMJAY ID</th>
              <th className="text-left p-2">Patient</th>
              <th className="text-left p-2">Package</th>
              <th className="text-right p-2">Claim Amt</th>
              <th className="text-left p-2">Status</th>
              <th className="text-right p-2">Paid</th>
              <th className="text-left p-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {(!data || data.length === 0) ? (
              <tr><td colSpan={7} className="text-center p-4 text-muted-foreground">No claims</td></tr>
            ) : data.map((t: Transaction) => (
              <tr key={t.id} className="border-b hover:bg-gray-50">
                <td className="p-2 font-mono text-xs">{t.pmjay_id}</td>
                <td className="p-2">{t.patient_name || `#${t.patient_id}`}</td>
                <td className="p-2 text-xs">{t.hbp_package_name || "-"}</td>
                <td className="p-2 text-right">{formatCurrency(t.claim_amount)}</td>
                <td className="p-2"><StatusBadge status={t.claim_status} /></td>
                <td className="p-2 text-right">{formatCurrency(t.claim_paid_amount)}</td>
                <td className="p-2">
                  <div className="flex gap-1">
                    {t.claim_status === "not_submitted" && (
                      <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => updateMut.mutate({ id: t.id, claim_status: "submitted", claim_amount: t.package_amount })}>
                        Submit
                      </Button>
                    )}
                    {t.claim_status === "submitted" && (
                      <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => syncMut.mutate(t.id)}>
                        <RefreshCw className="h-3 w-3 mr-1" /> Sync
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CghsView() {
  const [sub, setSub] = useState<"validate" | "entitlement" | "claims">("validate");
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {(["validate", "entitlement", "claims"] as const).map(s => (
          <Button key={s} size="sm" variant={sub === s ? "default" : "outline"} onClick={() => setSub(s)} className="capitalize">
            {s === "validate" ? "Card Validation" : s === "entitlement" ? "Ward Entitlement" : "Claims"}
          </Button>
        ))}
      </div>
      {sub === "validate" && <CghsValidate />}
      {sub === "entitlement" && <CghsEntitlement />}
      {sub === "claims" && <CghsClaims />}
    </div>
  );
}

function CghsValidate() {
  const [cardNumber, setCardNumber] = useState("");
  const [patientId, setPatientId] = useState("");
  const { toast } = useToast();
  const validateMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/cghs/validate", data),
  });

  return (
    <div className="bg-white rounded-lg border p-6 max-w-lg">
      <h3 className="font-semibold mb-4 flex items-center gap-2"><Building2 className="h-5 w-5 text-green-500" /> CGHS Card Validation</h3>
      <div className="space-y-3">
        <div><Label>CGHS Card Number</Label><Input value={cardNumber} onChange={e => setCardNumber(e.target.value)} placeholder="Enter CGHS card number" /></div>
        <div><Label>Patient ID</Label><Input type="number" value={patientId} onChange={e => setPatientId(e.target.value)} placeholder="Enter Patient ID" /></div>
        <Button onClick={() => {
          if (!cardNumber || !patientId) { toast({ title: "Fill all fields", variant: "destructive" }); return; }
          validateMut.mutate({ cghs_card_number: cardNumber, patient_id: Number(patientId) });
        }} disabled={validateMut.isPending}>
          {validateMut.isPending ? <RefreshCw className="h-4 w-4 animate-spin mr-1" /> : <Search className="h-4 w-4 mr-1" />}
          Validate Card
        </Button>
        {validateMut.data && (
          <div className={`mt-4 p-4 rounded-lg border ${validateMut.data.valid ? "bg-green-50 border-green-200" : "bg-red-50 border-red-200"}`}>
            <div className="flex items-center gap-2 mb-2">
              {validateMut.data.valid ? <CheckCircle2 className="h-5 w-5 text-green-600" /> : <XCircle className="h-5 w-5 text-red-600" />}
              <span className="font-semibold">{validateMut.data.valid ? "Valid" : "Invalid"}</span>
            </div>
            <p className="text-sm">Name: {validateMut.data.beneficiary_name}</p>
            <p className="text-sm">Type: {validateMut.data.beneficiary_type}</p>
            <p className="text-sm text-muted-foreground mt-1">{validateMut.data.message}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function CghsEntitlement() {
  const [payLevel, setPayLevel] = useState("");
  const entitlementMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/cghs/ward-entitlement", data),
  });

  return (
    <div className="bg-white rounded-lg border p-6 max-w-lg">
      <h3 className="font-semibold mb-4">Ward Entitlement Calculator</h3>
      <div className="space-y-3">
        <div>
          <Label>Pay Level (7th CPC)</Label>
          <Select value={payLevel} onValueChange={setPayLevel}>
            <SelectTrigger><SelectValue placeholder="Select pay level" /></SelectTrigger>
            <SelectContent>
              {["1","2","3","4","5","6","7","8","9","10","11","12","13","13A","14"].map(l => (
                <SelectItem key={l} value={l}>Level {l}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button onClick={() => payLevel && entitlementMut.mutate({ pay_level: payLevel })} disabled={entitlementMut.isPending || !payLevel}>
          Calculate Entitlement
        </Button>
        {entitlementMut.data && (
          <div className="mt-4 p-4 rounded-lg border bg-blue-50 border-blue-200">
            <h4 className="font-semibold mb-2">Entitlement Details</h4>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <span className="text-muted-foreground">Pay Level:</span>
              <span className="font-medium">Level {entitlementMut.data.pay_level}</span>
              <span className="text-muted-foreground">Ward Type:</span>
              <span className="font-medium capitalize">{entitlementMut.data.ward?.replace(/_/g, " ")}</span>
              <span className="text-muted-foreground">Room Rent Limit:</span>
              <span className="font-medium">{formatCurrency(entitlementMut.data.room_rent_limit)}/day</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function CghsClaims() {
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({ patient_id: "", cghs_card_number: "", beneficiary_name: "", pay_level: "", ward_entitlement: "", treatment_type: "", total_billed_amount: "", cghs_payable_amount: "" });
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["cghs-txns"], queryFn: () => apiFetch("/government-schemes/cghs/transactions") });

  const createMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/cghs/transactions", data),
    onSuccess: () => { toast({ title: "CGHS claim form generated" }); qc.invalidateQueries({ queryKey: ["cghs-txns"] }); setShowForm(false); },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, ...data }: { id: number; [key: string]: unknown }) => apiPatch(`/government-schemes/cghs/transactions/${id}`, data),
    onSuccess: () => { toast({ title: "Updated" }); qc.invalidateQueries({ queryKey: ["cghs-txns"] }); },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-semibold">CGHS Claims</h3>
        <Button size="sm" onClick={() => setShowForm(true)}><Plus className="h-4 w-4 mr-1" /> Generate Claim Form</Button>
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : (
        <div className="bg-white rounded-lg border overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-gray-50">
                <th className="text-left p-2">Card No.</th>
                <th className="text-left p-2">Patient</th>
                <th className="text-left p-2">Form No.</th>
                <th className="text-left p-2">Ward</th>
                <th className="text-right p-2">Billed</th>
                <th className="text-right p-2">CGHS Payable</th>
                <th className="text-left p-2">Status</th>
                <th className="text-left p-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(!data || data.length === 0) ? (
                <tr><td colSpan={8} className="text-center p-4 text-muted-foreground">No CGHS transactions</td></tr>
              ) : data.map((t: Transaction) => (
                <tr key={t.id} className="border-b hover:bg-gray-50">
                  <td className="p-2 font-mono text-xs">{t.cghs_card_number}</td>
                  <td className="p-2">{t.patient_name || `#${t.patient_id}`}</td>
                  <td className="p-2 text-xs">{t.claim_form_number}</td>
                  <td className="p-2 text-xs capitalize">{t.ward_entitlement?.replace(/_/g, " ") || "-"}</td>
                  <td className="p-2 text-right">{formatCurrency(t.total_billed_amount)}</td>
                  <td className="p-2 text-right font-medium">{formatCurrency(t.cghs_payable_amount)}</td>
                  <td className="p-2"><StatusBadge status={t.claim_status} /></td>
                  <td className="p-2">
                    {t.claim_status === "not_submitted" && (
                      <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => updateMut.mutate({ id: t.id, claim_status: "submitted" })}>
                        Submit Claim
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Generate CGHS Claim Form</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Patient ID</Label><Input type="number" value={form.patient_id} onChange={e => setForm({ ...form, patient_id: e.target.value })} /></div>
              <div><Label>CGHS Card Number</Label><Input value={form.cghs_card_number} onChange={e => setForm({ ...form, cghs_card_number: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Beneficiary Name</Label><Input value={form.beneficiary_name} onChange={e => setForm({ ...form, beneficiary_name: e.target.value })} /></div>
              <div>
                <Label>Pay Level</Label>
                <Select value={form.pay_level} onValueChange={v => setForm({ ...form, pay_level: v })}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    {["1","2","3","4","5","6","7","8","9","10","11","12","13","13A","14"].map(l => (
                      <SelectItem key={l} value={l}>Level {l}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Treatment Type</Label><Input value={form.treatment_type} onChange={e => setForm({ ...form, treatment_type: e.target.value })} placeholder="e.g., Surgery, OPD" /></div>
              <div><Label>Ward Entitlement</Label>
                <Select value={form.ward_entitlement} onValueChange={v => setForm({ ...form, ward_entitlement: v })}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="general">General</SelectItem>
                    <SelectItem value="semi_private">Semi-Private</SelectItem>
                    <SelectItem value="private">Private</SelectItem>
                    <SelectItem value="deluxe">Deluxe</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Total Billed Amount</Label><Input type="number" value={form.total_billed_amount} onChange={e => setForm({ ...form, total_billed_amount: e.target.value })} /></div>
              <div><Label>CGHS Payable Amount</Label><Input type="number" value={form.cghs_payable_amount} onChange={e => setForm({ ...form, cghs_payable_amount: e.target.value })} /></div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={() => createMut.mutate({
              ...form, patient_id: Number(form.patient_id), pay_level: form.pay_level || undefined,
              total_billed_amount: Number(form.total_billed_amount), cghs_payable_amount: Number(form.cghs_payable_amount),
              patient_payable_amount: Number(form.total_billed_amount) - Number(form.cghs_payable_amount)
            })} disabled={createMut.isPending}>
              Generate Form
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EchsView() {
  const [sub, setSub] = useState<"verify" | "transactions" | "zo">("verify");
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {(["verify", "transactions", "zo"] as const).map(s => (
          <Button key={s} size="sm" variant={sub === s ? "default" : "outline"} onClick={() => setSub(s)} className="capitalize">
            {s === "verify" ? "Card Verification" : s === "transactions" ? "Transactions" : "ZO Approvals"}
          </Button>
        ))}
      </div>
      {sub === "verify" && <EchsVerify />}
      {sub === "transactions" && <EchsTransactions />}
      {sub === "zo" && <EchsZoApprovals />}
    </div>
  );
}

function EchsVerify() {
  const [cardNumber, setCardNumber] = useState("");
  const [patientId, setPatientId] = useState("");
  const { toast } = useToast();
  const verifyMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/echs/verify", data),
  });

  return (
    <div className="bg-white rounded-lg border p-6 max-w-lg">
      <h3 className="font-semibold mb-4 flex items-center gap-2"><Shield className="h-5 w-5 text-amber-500" /> ECHS Card Verification</h3>
      <div className="space-y-3">
        <div><Label>ECHS Card Number</Label><Input value={cardNumber} onChange={e => setCardNumber(e.target.value)} placeholder="Enter ECHS card number" /></div>
        <div><Label>Patient ID</Label><Input type="number" value={patientId} onChange={e => setPatientId(e.target.value)} placeholder="Enter Patient ID" /></div>
        <Button onClick={() => {
          if (!cardNumber || !patientId) { toast({ title: "Fill all fields", variant: "destructive" }); return; }
          verifyMut.mutate({ echs_card_number: cardNumber, patient_id: Number(patientId) });
        }} disabled={verifyMut.isPending}>
          Verify Card
        </Button>
        {verifyMut.data && (
          <div className={`mt-4 p-4 rounded-lg border ${verifyMut.data.valid ? "bg-green-50 border-green-200" : "bg-red-50 border-red-200"}`}>
            <div className="flex items-center gap-2 mb-2">
              {verifyMut.data.valid ? <CheckCircle2 className="h-5 w-5 text-green-600" /> : <XCircle className="h-5 w-5 text-red-600" />}
              <span className="font-semibold">{verifyMut.data.valid ? "Verified" : "Not Verified"}</span>
            </div>
            <p className="text-sm">Name: {verifyMut.data.beneficiary_name}</p>
            <p className="text-sm">Relation: {verifyMut.data.dependent_relation}</p>
            <p className="text-sm text-muted-foreground mt-1">{verifyMut.data.message}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function EchsTransactions() {
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({ patient_id: "", echs_card_number: "", beneficiary_name: "", procedure_name: "", estimated_cost: "" });
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["echs-txns"], queryFn: () => apiFetch("/government-schemes/echs/transactions") });

  const createMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/echs/transactions", data),
    onSuccess: (res) => {
      toast({ title: "ECHS transaction created", description: res.zo_message || undefined });
      qc.invalidateQueries({ queryKey: ["echs-txns"] });
      setShowForm(false);
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-semibold">ECHS Transactions</h3>
        <Button size="sm" onClick={() => setShowForm(true)}><Plus className="h-4 w-4 mr-1" /> New Transaction</Button>
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : (
        <div className="bg-white rounded-lg border overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-gray-50">
                <th className="text-left p-2">Card No.</th>
                <th className="text-left p-2">Patient</th>
                <th className="text-left p-2">Procedure</th>
                <th className="text-right p-2">Cost</th>
                <th className="text-left p-2">ZO Approval</th>
                <th className="text-left p-2">Claim</th>
              </tr>
            </thead>
            <tbody>
              {(!data || data.length === 0) ? (
                <tr><td colSpan={6} className="text-center p-4 text-muted-foreground">No ECHS transactions</td></tr>
              ) : data.map((t: Transaction) => (
                <tr key={t.id} className="border-b hover:bg-gray-50">
                  <td className="p-2 font-mono text-xs">{t.echs_card_number}</td>
                  <td className="p-2">{t.patient_name || `#${t.patient_id}`}</td>
                  <td className="p-2 text-xs">{t.procedure_name || "-"}</td>
                  <td className="p-2 text-right">{formatCurrency(t.estimated_cost)}</td>
                  <td className="p-2">
                    {t.requires_zo_approval ? (
                      <div className="flex items-center gap-1">
                        <AlertTriangle className="h-3 w-3 text-amber-500" />
                        <StatusBadge status={t.zo_approval_status || "pending"} />
                      </div>
                    ) : <span className="text-xs text-muted-foreground">N/A</span>}
                  </td>
                  <td className="p-2"><StatusBadge status={t.claim_status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>New ECHS Transaction</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Patient ID</Label><Input type="number" value={form.patient_id} onChange={e => setForm({ ...form, patient_id: e.target.value })} /></div>
            <div><Label>ECHS Card Number</Label><Input value={form.echs_card_number} onChange={e => setForm({ ...form, echs_card_number: e.target.value })} /></div>
            <div><Label>Beneficiary Name</Label><Input value={form.beneficiary_name} onChange={e => setForm({ ...form, beneficiary_name: e.target.value })} /></div>
            <div><Label>Procedure Name</Label><Input value={form.procedure_name} onChange={e => setForm({ ...form, procedure_name: e.target.value })} /></div>
            <div><Label>Estimated Cost (₹)</Label><Input type="number" value={form.estimated_cost} onChange={e => setForm({ ...form, estimated_cost: e.target.value })} /></div>
            {Number(form.estimated_cost) > 50000 && (
              <div className="flex items-center gap-2 p-2 bg-amber-50 rounded text-sm text-amber-700">
                <AlertTriangle className="h-4 w-4" />
                Zone Office approval will be required (cost exceeds ₹50,000)
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={() => createMut.mutate({ ...form, patient_id: Number(form.patient_id), estimated_cost: Number(form.estimated_cost) })} disabled={createMut.isPending}>
              Create Transaction
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EchsZoApprovals() {
  const { data, isLoading } = useQuery({ queryKey: ["echs-txns"], queryFn: () => apiFetch("/government-schemes/echs/transactions") });
  const qc = useQueryClient();
  const { toast } = useToast();
  const updateMut = useMutation({
    mutationFn: ({ id, ...data }: { id: number; [key: string]: unknown }) => apiPatch(`/government-schemes/echs/transactions/${id}`, data),
    onSuccess: () => { toast({ title: "Updated" }); qc.invalidateQueries({ queryKey: ["echs-txns"] }); },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const zoItems = (data || []).filter((t: Transaction) => t.requires_zo_approval);

  return (
    <div className="space-y-4">
      <h3 className="font-semibold flex items-center gap-2">
        <AlertTriangle className="h-5 w-5 text-amber-500" /> Zone Office Approval Tracking
      </h3>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : (
        <div className="bg-white rounded-lg border overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-gray-50">
                <th className="text-left p-2">Card No.</th>
                <th className="text-left p-2">Patient</th>
                <th className="text-left p-2">Procedure</th>
                <th className="text-right p-2">Cost</th>
                <th className="text-left p-2">ZO Status</th>
                <th className="text-left p-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {zoItems.length === 0 ? (
                <tr><td colSpan={6} className="text-center p-4 text-muted-foreground">No items requiring ZO approval</td></tr>
              ) : zoItems.map((t: Transaction) => (
                <tr key={t.id} className="border-b hover:bg-gray-50">
                  <td className="p-2 font-mono text-xs">{t.echs_card_number}</td>
                  <td className="p-2">{t.patient_name || `#${t.patient_id}`}</td>
                  <td className="p-2 text-xs">{t.procedure_name}</td>
                  <td className="p-2 text-right">{formatCurrency(t.estimated_cost)}</td>
                  <td className="p-2"><StatusBadge status={t.zo_approval_status || "pending"} /></td>
                  <td className="p-2">
                    {(t.zo_approval_status === "pending" || !t.zo_approval_status) && (
                      <div className="flex gap-1">
                        <Button size="sm" variant="outline" className="h-6 text-xs text-green-600" onClick={() => updateMut.mutate({ id: t.id, zo_approval_status: "approved", zo_approval_number: `ZO/${Date.now()}` })}>
                          Approve
                        </Button>
                        <Button size="sm" variant="outline" className="h-6 text-xs text-red-600" onClick={() => updateMut.mutate({ id: t.id, zo_approval_status: "rejected", zo_remarks: "Rejected by ZO" })}>
                          Reject
                        </Button>
                      </div>
                    )}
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

function StateVerify() {
  const [beneficiaryId, setBeneficiaryId] = useState("");
  const [patientId, setPatientId] = useState("");
  const [schemeId, setSchemeId] = useState("");
  const { data: schemes } = useQuery({ queryKey: ["gov-schemes"], queryFn: () => apiFetch("/government-schemes/schemes") });
  const stateSchemes = (schemes || []).filter((s: SchemeRecord) => s.scheme_type?.toLowerCase() === "state");
  const verifyMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/state/verify", data),
  });

  return (
    <div className="bg-white rounded-lg border p-6 max-w-lg">
      <h4 className="font-medium mb-3 flex items-center gap-2"><Search className="h-4 w-4" /> Verify State Scheme Beneficiary</h4>
      <div className="space-y-3">
        <div><Label>Beneficiary ID</Label><Input value={beneficiaryId} onChange={e => setBeneficiaryId(e.target.value)} placeholder="Enter beneficiary ID" /></div>
        <div><Label>Patient ID</Label><Input type="number" value={patientId} onChange={e => setPatientId(e.target.value)} placeholder="Patient ID" /></div>
        <div>
          <Label>Scheme (optional)</Label>
          <Select value={schemeId} onValueChange={setSchemeId}>
            <SelectTrigger><SelectValue placeholder="Any state scheme" /></SelectTrigger>
            <SelectContent>
              {stateSchemes.map((s: SchemeRecord) => (
                <SelectItem key={s.id} value={String(s.id)}>{s.scheme_name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button onClick={() => verifyMut.mutate({ beneficiary_id: beneficiaryId, patient_id: Number(patientId), ...(schemeId ? { scheme_id: Number(schemeId) } : {}) })} disabled={!beneficiaryId || !patientId || verifyMut.isPending}>
          {verifyMut.isPending ? "Verifying..." : "Verify Beneficiary"}
        </Button>
      </div>
      {verifyMut.data && (
        <div className="mt-4 p-3 rounded-lg bg-green-50 border border-green-200 text-sm space-y-1">
          <p className="font-medium text-green-800">Verification Result</p>
          <p>Name: <strong>{(verifyMut.data as Record<string, unknown>).beneficiary_name as string}</strong></p>
          <p>Scheme: {(verifyMut.data as Record<string, unknown>).scheme_name as string}</p>
          <p>Family ID: {(verifyMut.data as Record<string, unknown>).family_id as string}</p>
          <p>Status: <StatusBadge status={(verifyMut.data as Record<string, unknown>).status as string} /></p>
          <p className="text-xs text-muted-foreground">{(verifyMut.data as Record<string, unknown>).message as string}</p>
        </div>
      )}
    </div>
  );
}

interface StatePackage { code: string; name: string; specialty: string; amount: number }

function StatePackages() {
  const [search, setSearch] = useState("");
  const { data, isLoading } = useQuery({
    queryKey: ["state-packages", search],
    queryFn: () => apiFetch(`/government-schemes/state/packages${search ? `?search=${encodeURIComponent(search)}` : ""}`),
  });

  return (
    <div className="bg-white rounded-lg border p-6">
      <h4 className="font-medium mb-3 flex items-center gap-2"><FileText className="h-4 w-4" /> State Scheme Packages</h4>
      <div className="mb-3">
        <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search packages by name, code, or specialty..." className="max-w-md" />
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : (
        <div className="overflow-x-auto max-h-80 overflow-y-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b bg-gray-50">
              <th className="text-left p-2">Code</th><th className="text-left p-2">Package Name</th><th className="text-left p-2">Specialty</th><th className="text-right p-2">Amount</th>
            </tr></thead>
            <tbody>
              {(!data || data.length === 0) ? (
                <tr><td colSpan={4} className="text-center p-4 text-muted-foreground">No packages found</td></tr>
              ) : data.map((pkg: StatePackage) => (
                <tr key={pkg.code} className="border-b hover:bg-gray-50">
                  <td className="p-2 font-mono text-xs">{pkg.code}</td>
                  <td className="p-2">{pkg.name}</td>
                  <td className="p-2">{pkg.specialty}</td>
                  <td className="p-2 text-right">{formatCurrency(pkg.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function StateView() {
  const [stateSub, setStateSub] = useState<"verify" | "packages" | "transactions">("verify");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({ patient_id: "", scheme_id: "", beneficiary_id: "", beneficiary_name: "", package_code: "", package_name: "", package_amount: "" });
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data: schemes } = useQuery({ queryKey: ["gov-schemes"], queryFn: () => apiFetch("/government-schemes/schemes") });
  const { data, isLoading } = useQuery({ queryKey: ["state-txns"], queryFn: () => apiFetch("/government-schemes/state/transactions") });

  const stateSchemes = (schemes || []).filter((s: SchemeRecord) => s.scheme_type?.toLowerCase() === "state");

  const createMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/state/transactions", data),
    onSuccess: () => { toast({ title: "State scheme transaction created" }); qc.invalidateQueries({ queryKey: ["state-txns"] }); setShowForm(false); },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, ...data }: { id: number; [key: string]: unknown }) => apiPatch(`/government-schemes/state/transactions/${id}`, data),
    onSuccess: () => { toast({ title: "Updated" }); qc.invalidateQueries({ queryKey: ["state-txns"] }); },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex gap-2 border-b pb-2">
        {(["verify", "packages", "transactions"] as const).map(sub => (
          <Button key={sub} size="sm" variant={stateSub === sub ? "default" : "outline"} onClick={() => setStateSub(sub)} className="capitalize">
            {sub === "verify" ? "Verify Beneficiary" : sub === "packages" ? "Package List" : "Transactions"}
          </Button>
        ))}
      </div>

      {stateSub === "verify" && <StateVerify />}
      {stateSub === "packages" && <StatePackages />}
      {stateSub === "transactions" && <>
      <div className="flex justify-between items-center">
        <h3 className="font-semibold">State Scheme Transactions (Aarogyasri, etc.)</h3>
        <Button size="sm" onClick={() => setShowForm(true)}><Plus className="h-4 w-4 mr-1" /> New Transaction</Button>
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : (
        <div className="bg-white rounded-lg border overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-gray-50">
                <th className="text-left p-2">Scheme</th>
                <th className="text-left p-2">Beneficiary ID</th>
                <th className="text-left p-2">Patient</th>
                <th className="text-left p-2">Package</th>
                <th className="text-right p-2">Amount</th>
                <th className="text-left p-2">Pre-Auth</th>
                <th className="text-left p-2">Claim</th>
                <th className="text-left p-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(!data || data.length === 0) ? (
                <tr><td colSpan={8} className="text-center p-4 text-muted-foreground">No state scheme transactions</td></tr>
              ) : data.map((t: Transaction) => (
                <tr key={t.id} className="border-b hover:bg-gray-50">
                  <td className="p-2 text-xs">{t.scheme_name}</td>
                  <td className="p-2 font-mono text-xs">{t.beneficiary_id}</td>
                  <td className="p-2">{t.patient_name || `#${t.patient_id}`}</td>
                  <td className="p-2 text-xs">{t.package_name || "-"}</td>
                  <td className="p-2 text-right">{formatCurrency(t.package_amount)}</td>
                  <td className="p-2"><StatusBadge status={t.pre_auth_status} /></td>
                  <td className="p-2"><StatusBadge status={t.claim_status} /></td>
                  <td className="p-2">
                    {t.claim_status === "not_submitted" && (
                      <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => updateMut.mutate({ id: t.id, claim_status: "submitted", claim_amount: t.package_amount })}>
                        Submit Claim
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>New State Scheme Transaction</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Patient ID</Label><Input type="number" value={form.patient_id} onChange={e => setForm({ ...form, patient_id: e.target.value })} /></div>
              <div>
                <Label>Scheme</Label>
                <Select value={form.scheme_id} onValueChange={v => setForm({ ...form, scheme_id: v })}>
                  <SelectTrigger><SelectValue placeholder="Select scheme" /></SelectTrigger>
                  <SelectContent>
                    {stateSchemes.map((s: SchemeRecord) => (
                      <SelectItem key={s.id} value={String(s.id)}>{s.scheme_name}</SelectItem>
                    ))}
                    {stateSchemes.length === 0 && <SelectItem value="" disabled>No state schemes configured</SelectItem>}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Beneficiary ID</Label><Input value={form.beneficiary_id} onChange={e => setForm({ ...form, beneficiary_id: e.target.value })} /></div>
              <div><Label>Beneficiary Name</Label><Input value={form.beneficiary_name} onChange={e => setForm({ ...form, beneficiary_name: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Package Code</Label><Input value={form.package_code} onChange={e => setForm({ ...form, package_code: e.target.value })} /></div>
              <div><Label>Package Amount</Label><Input type="number" value={form.package_amount} onChange={e => setForm({ ...form, package_amount: e.target.value })} /></div>
            </div>
            <div><Label>Package Name</Label><Input value={form.package_name} onChange={e => setForm({ ...form, package_name: e.target.value })} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={() => createMut.mutate({ ...form, patient_id: Number(form.patient_id), scheme_id: Number(form.scheme_id), package_amount: Number(form.package_amount) })} disabled={createMut.isPending}>
              Create Transaction
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </>}
    </div>
  );
}

function EsiView() {
  const [esiSub, setEsiSub] = useState<"verify" | "referral" | "claim">("verify");
  const [esiNumber, setEsiNumber] = useState("");
  const [patientId, setPatientId] = useState("");
  const [refForm, setRefForm] = useState<Record<string, string>>({ esi_number: "", patient_id: "", referring_dispensary: "", referred_hospital: "", diagnosis: "", treatment_required: "" });
  const [claimForm, setClaimForm] = useState<Record<string, string>>({ esi_number: "", patient_id: "", referral_number: "", treatment_details: "", claim_amount: "" });
  const { toast } = useToast();

  const verifyMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/esi/verify", data),
  });
  const referralMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/esi/referral", data),
    onSuccess: (data: Record<string, unknown>) => toast({ title: "Referral Created", description: `Referral #${data.referral_number} generated` }),
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
  const claimMut = useMutation({
    mutationFn: (data: Record<string, unknown>) => apiPost("/government-schemes/esi/claim", data),
    onSuccess: (data: Record<string, unknown>) => toast({ title: "Claim Submitted", description: `Claim #${data.claim_id} submitted` }),
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex gap-2 mb-4">
        {[{ id: "verify" as const, label: "Verify Beneficiary" }, { id: "referral" as const, label: "Referral Tracking" }, { id: "claim" as const, label: "Claim Submission" }].map(s => (
          <Button key={s.id} variant={esiSub === s.id ? "default" : "outline"} size="sm" onClick={() => setEsiSub(s.id)}>{s.label}</Button>
        ))}
      </div>

      {esiSub === "verify" && (
        <div className="bg-white rounded-lg border p-6 max-w-lg">
          <h3 className="font-semibold mb-4 flex items-center gap-2"><Activity className="h-5 w-5 text-indigo-500" /> ESI/ESIC Beneficiary Verification</h3>
          <div className="space-y-3">
            <div><Label>ESI/IP Number</Label><Input value={esiNumber} onChange={e => setEsiNumber(e.target.value)} placeholder="Enter ESI number" /></div>
            <div><Label>Patient ID</Label><Input type="number" value={patientId} onChange={e => setPatientId(e.target.value)} placeholder="Enter Patient ID" /></div>
            <Button onClick={() => {
              if (!esiNumber || !patientId) { toast({ title: "Fill all fields", variant: "destructive" }); return; }
              verifyMut.mutate({ esi_number: esiNumber, patient_id: Number(patientId) });
            }} disabled={verifyMut.isPending}>
              Verify Beneficiary
            </Button>
            {verifyMut.data && (
              <div className={`mt-4 p-4 rounded-lg border ${verifyMut.data.valid ? "bg-green-50 border-green-200" : "bg-red-50 border-red-200"}`}>
                <div className="flex items-center gap-2 mb-2">
                  {verifyMut.data.valid ? <CheckCircle2 className="h-5 w-5 text-green-600" /> : <XCircle className="h-5 w-5 text-red-600" />}
                  <span className="font-semibold">{verifyMut.data.valid ? "Verified" : "Not Verified"}</span>
                </div>
                <p className="text-sm">Name: {verifyMut.data.beneficiary_name}</p>
                <p className="text-sm">Employer: {verifyMut.data.employer}</p>
                <p className="text-sm">Dispensary: {verifyMut.data.dispensary}</p>
                <p className="text-sm">IP Number: {verifyMut.data.ip_number}</p>
                <p className="text-sm">Contribution Status: {verifyMut.data.contribution_valid ? "Valid" : "Lapsed"}</p>
                <p className="text-sm text-muted-foreground mt-1">{verifyMut.data.message}</p>
              </div>
            )}
          </div>
        </div>
      )}

      {esiSub === "referral" && (
        <div className="bg-white rounded-lg border p-6 max-w-lg">
          <h3 className="font-semibold mb-4 flex items-center gap-2"><FileText className="h-5 w-5 text-indigo-500" /> ESI Referral Tracking</h3>
          <div className="space-y-3">
            <div><Label>ESI/IP Number</Label><Input value={refForm.esi_number} onChange={e => setRefForm({ ...refForm, esi_number: e.target.value })} placeholder="Enter ESI number" /></div>
            <div><Label>Patient ID</Label><Input type="number" value={refForm.patient_id} onChange={e => setRefForm({ ...refForm, patient_id: e.target.value })} placeholder="Enter Patient ID" /></div>
            <div><Label>Referring Dispensary</Label><Input value={refForm.referring_dispensary} onChange={e => setRefForm({ ...refForm, referring_dispensary: e.target.value })} placeholder="ESI Dispensary" /></div>
            <div><Label>Referred Hospital</Label><Input value={refForm.referred_hospital} onChange={e => setRefForm({ ...refForm, referred_hospital: e.target.value })} placeholder="Hospital name" /></div>
            <div><Label>Diagnosis</Label><Input value={refForm.diagnosis} onChange={e => setRefForm({ ...refForm, diagnosis: e.target.value })} placeholder="Diagnosis" /></div>
            <div><Label>Treatment Required</Label><Input value={refForm.treatment_required} onChange={e => setRefForm({ ...refForm, treatment_required: e.target.value })} placeholder="Treatment details" /></div>
            <Button onClick={() => {
              if (!refForm.esi_number || !refForm.patient_id) { toast({ title: "ESI number and Patient ID required", variant: "destructive" }); return; }
              referralMut.mutate({ ...refForm, patient_id: Number(refForm.patient_id) });
            }} disabled={referralMut.isPending}>
              Generate Referral
            </Button>
            {referralMut.data && (
              <div className="mt-4 p-4 rounded-lg border bg-green-50 border-green-200">
                <div className="flex items-center gap-2 mb-2">
                  <CheckCircle2 className="h-5 w-5 text-green-600" />
                  <span className="font-semibold">Referral Generated</span>
                </div>
                <p className="text-sm">Referral #: {referralMut.data.referral_number}</p>
                <p className="text-sm">Status: {referralMut.data.status}</p>
                <p className="text-sm">Valid Until: {new Date(referralMut.data.valid_until).toLocaleDateString()}</p>
                <p className="text-sm text-muted-foreground mt-1">{referralMut.data.message}</p>
              </div>
            )}
          </div>
        </div>
      )}

      {esiSub === "claim" && (
        <div className="bg-white rounded-lg border p-6 max-w-lg">
          <h3 className="font-semibold mb-4 flex items-center gap-2"><IndianRupee className="h-5 w-5 text-indigo-500" /> ESI Claim Submission</h3>
          <div className="space-y-3">
            <div><Label>ESI/IP Number</Label><Input value={claimForm.esi_number} onChange={e => setClaimForm({ ...claimForm, esi_number: e.target.value })} placeholder="Enter ESI number" /></div>
            <div><Label>Patient ID</Label><Input type="number" value={claimForm.patient_id} onChange={e => setClaimForm({ ...claimForm, patient_id: e.target.value })} placeholder="Enter Patient ID" /></div>
            <div><Label>Referral Number (optional)</Label><Input value={claimForm.referral_number} onChange={e => setClaimForm({ ...claimForm, referral_number: e.target.value })} placeholder="ESI/REF/..." /></div>
            <div><Label>Treatment Details</Label><Input value={claimForm.treatment_details} onChange={e => setClaimForm({ ...claimForm, treatment_details: e.target.value })} placeholder="Treatment description" /></div>
            <div><Label>Claim Amount (₹)</Label><Input type="number" value={claimForm.claim_amount} onChange={e => setClaimForm({ ...claimForm, claim_amount: e.target.value })} placeholder="Amount" /></div>
            <Button onClick={() => {
              if (!claimForm.esi_number || !claimForm.patient_id) { toast({ title: "ESI number and Patient ID required", variant: "destructive" }); return; }
              claimMut.mutate({ ...claimForm, patient_id: Number(claimForm.patient_id), claim_amount: Number(claimForm.claim_amount) || 0 });
            }} disabled={claimMut.isPending}>
              Submit Claim
            </Button>
            {claimMut.data && (
              <div className="mt-4 p-4 rounded-lg border bg-green-50 border-green-200">
                <div className="flex items-center gap-2 mb-2">
                  <CheckCircle2 className="h-5 w-5 text-green-600" />
                  <span className="font-semibold">Claim Submitted</span>
                </div>
                <p className="text-sm">Claim ID: {claimMut.data.claim_id}</p>
                <p className="text-sm">Status: {claimMut.data.status}</p>
                <p className="text-sm text-muted-foreground mt-1">{claimMut.data.message}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ClaimTrackerView() {
  const [schemeFilter, setSchemeFilter] = useState("");
  const { data, isLoading } = useQuery({
    queryKey: ["claim-tracker", schemeFilter],
    queryFn: () => apiFetch(`/government-schemes/claim-tracker${schemeFilter ? `?scheme_type=${schemeFilter}` : ""}`),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Scheme-wise Claim Tracker</h3>
        <Select value={schemeFilter} onValueChange={setSchemeFilter}>
          <SelectTrigger className="w-40"><SelectValue placeholder="All schemes" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Schemes</SelectItem>
            <SelectItem value="pmjay">PMJAY</SelectItem>
            <SelectItem value="cghs">CGHS</SelectItem>
            <SelectItem value="echs">ECHS</SelectItem>
            <SelectItem value="state">State Schemes</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-3 gap-3 mb-4">
        {["submitted", "approved", "paid"].map(status => {
          const count = (data || []).filter((c: ClaimEntry) => c.status === status).length;
          const total = (data || []).filter((c: ClaimEntry) => c.status === status).reduce((s: number, c: ClaimEntry) => s + (Number(c.amount) || 0), 0);
          return (
            <div key={status} className="bg-white rounded-lg border p-3 text-center">
              <p className="text-xs text-muted-foreground capitalize">{status}</p>
              <p className="text-lg font-bold">{count}</p>
              <p className="text-xs text-muted-foreground">{formatCurrency(total)}</p>
            </div>
          );
        })}
      </div>

      {isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : (
        <div className="bg-white rounded-lg border overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-gray-50">
                <th className="text-left p-2">Scheme</th>
                <th className="text-left p-2">Patient</th>
                <th className="text-left p-2">Beneficiary ID</th>
                <th className="text-left p-2">Description</th>
                <th className="text-right p-2">Amount</th>
                <th className="text-left p-2">Status</th>
                <th className="text-right p-2">Paid</th>
                <th className="text-left p-2">Submitted</th>
              </tr>
            </thead>
            <tbody>
              {(!data || data.length === 0) ? (
                <tr><td colSpan={8} className="text-center p-4 text-muted-foreground">No claims to track</td></tr>
              ) : data.map((c: ClaimEntry, i: number) => (
                <tr key={`${c.scheme}-${c.id}-${i}`} className="border-b hover:bg-gray-50">
                  <td className="p-2"><span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                    c.scheme === "PMJAY" ? "bg-blue-100 text-blue-700" :
                    c.scheme === "CGHS" ? "bg-green-100 text-green-700" :
                    c.scheme === "ECHS" ? "bg-amber-100 text-amber-700" :
                    "bg-purple-100 text-purple-700"
                  }`}>{c.scheme}</span></td>
                  <td className="p-2">{c.patient_name || "-"}</td>
                  <td className="p-2 font-mono text-xs">{c.beneficiary_id}</td>
                  <td className="p-2 text-xs">{c.description || "-"}</td>
                  <td className="p-2 text-right">{formatCurrency(c.amount)}</td>
                  <td className="p-2">
                    <div className="flex items-center gap-1">
                      <StatusBadge status={c.status} />
                      {c.status === "submitted" && <ArrowRight className="h-3 w-3 text-muted-foreground" />}
                    </div>
                  </td>
                  <td className="p-2 text-right">{formatCurrency(c.paid_amount)}</td>
                  <td className="p-2 text-xs text-muted-foreground">{c.submitted_at ? new Date(c.submitted_at).toLocaleDateString() : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
