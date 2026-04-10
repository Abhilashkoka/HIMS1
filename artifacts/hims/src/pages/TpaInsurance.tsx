import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Checkbox } from "@/components/ui/checkbox";
import { ChevronDown, ChevronRight, Search, Plus, Trash2, ExternalLink, AlertTriangle } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
async function apiFetch(url: string) { const r = await fetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); }
async function apiPost(url: string, data: any) { const r = await fetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); }
async function apiPatch(url: string, data: any) { const r = await fetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); }
async function apiDelete(url: string) { const r = await fetch(`${API}${url}`, { method: "DELETE", headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); }

type SubTab = "dashboard" | "tpa-master" | "rate-cards" | "exclusions" | "sublimits" | "copay" | "govt-schemes" | "corporates" | "comparison";
const SUB_TABS: { id: SubTab; label: string }[] = [
  { id: "dashboard", label: "Dashboard" },
  { id: "tpa-master", label: "TPA Master" },
  { id: "rate-cards", label: "Rate Cards" },
  { id: "exclusions", label: "Exclusions" },
  { id: "sublimits", label: "Sub-Limits" },
  { id: "copay", label: "Co-Pay Rules" },
  { id: "govt-schemes", label: "Govt Schemes" },
  { id: "corporates", label: "Corporates" },
  { id: "comparison", label: "Rate Comparison" },
];

const STATUS_COLORS: Record<string, string> = {
  active: "bg-green-100 text-green-700",
  expired: "bg-red-100 text-red-700",
  suspended: "bg-amber-100 text-amber-700",
  terminated: "bg-gray-200 text-gray-700",
};

function daysUntil(d: string | null) {
  if (!d) return null;
  return Math.ceil((new Date(d).getTime() - Date.now()) / 86400000);
}

function expiryBadge(d: string | null) {
  const days = daysUntil(d);
  if (days === null) return null;
  if (days < 0) return <span className="text-xs px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-medium">Expired</span>;
  if (days <= 30) return <span className="text-xs px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-medium">{days}d</span>;
  if (days <= 60) return <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 font-medium">{days}d</span>;
  if (days <= 90) return <span className="text-xs px-1.5 py-0.5 rounded bg-yellow-100 text-yellow-700 font-medium">{days}d</span>;
  return <span className="text-xs text-muted-foreground">{days}d</span>;
}

export default function TpaInsurance() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_master");
  const [sub, setSub] = useState<SubTab>("dashboard");
  return (
    <div className="p-6 space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">TPA / Insurance Management</h1>
      <div className="flex gap-1 border-b overflow-x-auto">
        {SUB_TABS.map(t => (
          <button key={t.id} onClick={() => setSub(t.id)}
            className={`px-3 py-2 text-sm whitespace-nowrap border-b-2 transition-colors ${sub === t.id ? "border-primary text-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {t.label}
          </button>
        ))}
      </div>
      {sub === "dashboard" && <DashboardView />}
      {sub === "tpa-master" && <TpaMasterView />}
      {sub === "rate-cards" && <RateCardsView />}
      {sub === "exclusions" && <ExclusionsView />}
      {sub === "sublimits" && <SublimitsView />}
      {sub === "copay" && <CopayView />}
      {sub === "govt-schemes" && <GovtSchemesView />}
      {sub === "corporates" && <CorporatesView />}
      {sub === "comparison" && <ComparisonView />}
    </div>
  );
}

function DashboardView() {
  const { data } = useQuery({ queryKey: ["tpa-dashboard"], queryFn: () => apiFetch("/tpa/dashboard") });
  if (!data) return <div className="text-sm text-muted-foreground p-4">Loading...</div>;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard label="Active TPAs" value={data.tpas?.active || 0} sub={`${data.tpas?.total || 0} total`} />
        <StatCard label="Rate Cards" value={data.rate_cards?.active || 0} sub={`${data.rate_cards?.total || 0} total`} />
        <StatCard label="Govt Schemes" value={data.schemes?.active || 0} />
        <StatCard label="Corporate Outstanding" value={`Rs ${Number(data.corporates?.outstanding || 0).toLocaleString()}`} sub={`${data.corporates?.total || 0} accounts`} />
      </div>
      {data.expiring_empanelments?.length > 0 && (
        <div className="border rounded-lg p-4 space-y-2">
          <h3 className="font-semibold text-sm flex items-center gap-1"><AlertTriangle className="h-4 w-4 text-amber-500" /> Expiring Empanelments (next 90 days)</h3>
          <div className="space-y-1">
            {data.expiring_empanelments.map((e: any) => (
              <div key={e.id} className="flex items-center justify-between text-sm border-b py-1.5">
                <span className="font-medium">{e.tpa_name}</span>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">{e.valid_upto ? new Date(e.valid_upto).toLocaleDateString() : ""}</span>
                  {expiryBadge(e.valid_upto)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function TpaMasterView() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_master");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [showNew, setShowNew] = useState(false);
  const [showContacts, setShowContacts] = useState<number | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [form, setForm] = useState<any>({});
  const [contactForm, setContactForm] = useState<any>({});

  const { data: tpas = [] } = useQuery({ queryKey: ["tpa-master", statusFilter, search], queryFn: () => apiFetch(`/tpa/master?status=${statusFilter}&search=${search}`) });
  const { data: insurers = [] } = useQuery({ queryKey: ["insurance-companies"], queryFn: () => apiFetch("/tpa/insurance-companies") });
  const { data: contacts = [] } = useQuery({ queryKey: ["tpa-contacts", showContacts], queryFn: () => apiFetch(`/tpa/contacts/${showContacts}`), enabled: !!showContacts });

  const createMut = useMutation({ mutationFn: (d: any) => apiPost("/tpa/master", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["tpa-master"] }); qc.invalidateQueries({ queryKey: ["tpa-dashboard"] }); setShowNew(false); toast({ title: "TPA created" }); } });
  const addContactMut = useMutation({ mutationFn: (d: any) => apiPost("/tpa/contacts", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["tpa-contacts"] }); setContactForm({}); toast({ title: "Contact added" }); } });
  const delContactMut = useMutation({ mutationFn: (id: number) => apiDelete(`/tpa/contacts/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ["tpa-contacts"] }); toast({ title: "Contact removed" }); } });
  const updateMut = useMutation({ mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/tpa/master/${id}`, data), onSuccess: () => { qc.invalidateQueries({ queryKey: ["tpa-master"] }); qc.invalidateQueries({ queryKey: ["tpa-dashboard"] }); toast({ title: "TPA updated" }); } });

  const resetForm = () => setForm({ tpa_name: "", tpa_type: "TPA", insurance_company_id: "", empanelment_number: "", empanelment_date: "", valid_upto: "", preauth_email: "", preauth_phone: "", preauth_portal_url: "", claims_email: "", claims_phone: "", escalation_contact_name: "", escalation_phone: "", escalation_email: "", submission_mode: "online_portal", payment_cycle_days: "30", tds_applicable: false, tds_rate_percent: "0" });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="flex gap-2 items-center">
          <div className="relative"><Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" /><Input placeholder="Search TPA..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8 w-52" /></div>
          <Select value={statusFilter} onValueChange={setStatusFilter}><SelectTrigger className="w-32"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All Status</SelectItem><SelectItem value="active">Active</SelectItem><SelectItem value="expired">Expired</SelectItem><SelectItem value="suspended">Suspended</SelectItem><SelectItem value="terminated">Terminated</SelectItem></SelectContent></Select>
        </div>
        {canWrite && <Button size="sm" onClick={() => { resetForm(); setShowNew(true); }}><Plus className="h-4 w-4 mr-1" /> Add TPA</Button>}
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr><th className="p-2 text-left w-8"></th><th className="p-2 text-left">TPA Name</th><th className="p-2 text-left">Type</th><th className="p-2 text-left">Insurer</th><th className="p-2 text-left">Empanelment</th><th className="p-2 text-left">Expiry</th><th className="p-2 text-left">Status</th><th className="p-2 text-left">Actions</th></tr></thead>
          <tbody>
            {tpas.map((t: any) => (
              <>
                <tr key={t.id} className="border-t hover:bg-muted/30 cursor-pointer" onClick={() => setExpandedId(expandedId === t.id ? null : t.id)}>
                  <td className="p-2">{expandedId === t.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                  <td className="p-2 font-medium">{t.tpa_name}</td>
                  <td className="p-2 text-xs">{t.tpa_type}</td>
                  <td className="p-2 text-xs">{t.insurer_name || "-"}</td>
                  <td className="p-2 text-xs font-mono">{t.empanelment_number || "-"}</td>
                  <td className="p-2">{expiryBadge(t.valid_upto)}</td>
                  <td className="p-2"><span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[t.status] || ""}`}>{t.status}</span></td>
                  <td className="p-2" onClick={e => e.stopPropagation()}>
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setShowContacts(t.id)}>Contacts</Button>
                      {t.status === "active" && <Button size="sm" variant="ghost" className="h-7 text-xs text-red-600" onClick={() => updateMut.mutate({ id: t.id, data: { status: "suspended" } })}>Suspend</Button>}
                      {t.status === "suspended" && <Button size="sm" variant="ghost" className="h-7 text-xs text-green-600" onClick={() => updateMut.mutate({ id: t.id, data: { status: "active" } })}>Activate</Button>}
                    </div>
                  </td>
                </tr>
                {expandedId === t.id && (
                  <tr key={`${t.id}-d`} className="border-t bg-muted/10">
                    <td colSpan={8} className="p-4">
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                        <div><span className="text-muted-foreground">Empanelment Date:</span> {t.empanelment_date || "N/A"}</div>
                        <div><span className="text-muted-foreground">Valid Until:</span> {t.valid_upto || "N/A"}</div>
                        <div><span className="text-muted-foreground">Pre-auth Email:</span> {t.preauth_email || "-"}</div>
                        <div><span className="text-muted-foreground">Pre-auth Phone:</span> {t.preauth_phone || "-"}</div>
                        <div><span className="text-muted-foreground">Claims Email:</span> {t.claims_email || "-"}</div>
                        <div><span className="text-muted-foreground">Claims Phone:</span> {t.claims_phone || "-"}</div>
                        <div><span className="text-muted-foreground">Submission:</span> {t.submission_mode?.replace(/_/g, " ")}</div>
                        <div><span className="text-muted-foreground">Payment Cycle:</span> {t.payment_cycle_days} days</div>
                        <div><span className="text-muted-foreground">TDS:</span> {t.tds_applicable ? `${t.tds_rate_percent}%` : "N/A"}</div>
                        <div><span className="text-muted-foreground">Escalation:</span> {t.escalation_contact_name || "-"} {t.escalation_phone ? `(${t.escalation_phone})` : ""}</div>
                        {t.preauth_portal_url && <div className="col-span-2"><a href={t.preauth_portal_url} target="_blank" className="text-blue-600 hover:underline flex items-center gap-1">Portal <ExternalLink className="h-3 w-3" /></a></div>}
                      </div>
                    </td>
                  </tr>
                )}
              </>
            ))}
            {tpas.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-muted-foreground">No TPAs found</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={showNew} onOpenChange={setShowNew}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto"><DialogHeader><DialogTitle>Add TPA / Insurer</DialogTitle></DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2"><Label>TPA Name</Label><Input value={form.tpa_name || ""} onChange={e => setForm({ ...form, tpa_name: e.target.value })} /></div>
            <div><Label>Type</Label>
              <Select value={form.tpa_type || "TPA"} onValueChange={v => setForm({ ...form, tpa_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="TPA">TPA</SelectItem><SelectItem value="direct_insurer">Direct Insurer</SelectItem><SelectItem value="government">Government</SelectItem><SelectItem value="corporate">Corporate</SelectItem><SelectItem value="PSU">PSU</SelectItem></SelectContent>
              </Select>
            </div>
            <div><Label>Insurance Company</Label>
              <Select value={form.insurance_company_id || "none"} onValueChange={v => setForm({ ...form, insurance_company_id: v === "none" ? "" : v })}>
                <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent><SelectItem value="none">-- None --</SelectItem>{insurers.map((i: any) => <SelectItem key={i.id} value={String(i.id)}>{i.company_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Empanelment Number</Label><Input value={form.empanelment_number || ""} onChange={e => setForm({ ...form, empanelment_number: e.target.value })} /></div>
            <div><Label>Empanelment Date</Label><Input type="date" value={form.empanelment_date || ""} onChange={e => setForm({ ...form, empanelment_date: e.target.value })} /></div>
            <div><Label>Valid Until</Label><Input type="date" value={form.valid_upto || ""} onChange={e => setForm({ ...form, valid_upto: e.target.value })} /></div>
            <div><Label>Pre-auth Email</Label><Input value={form.preauth_email || ""} onChange={e => setForm({ ...form, preauth_email: e.target.value })} /></div>
            <div><Label>Pre-auth Phone</Label><Input value={form.preauth_phone || ""} onChange={e => setForm({ ...form, preauth_phone: e.target.value })} /></div>
            <div className="col-span-2"><Label>Pre-auth Portal URL</Label><Input value={form.preauth_portal_url || ""} onChange={e => setForm({ ...form, preauth_portal_url: e.target.value })} /></div>
            <div><Label>Claims Email</Label><Input value={form.claims_email || ""} onChange={e => setForm({ ...form, claims_email: e.target.value })} /></div>
            <div><Label>Claims Phone</Label><Input value={form.claims_phone || ""} onChange={e => setForm({ ...form, claims_phone: e.target.value })} /></div>
            <div><Label>Submission Mode</Label>
              <Select value={form.submission_mode || "online_portal"} onValueChange={v => setForm({ ...form, submission_mode: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="online_portal">Online Portal</SelectItem><SelectItem value="email">Email</SelectItem><SelectItem value="fax">Fax</SelectItem><SelectItem value="api">API</SelectItem><SelectItem value="hybrid">Hybrid</SelectItem></SelectContent>
              </Select>
            </div>
            <div><Label>Payment Cycle (days)</Label><Input type="number" value={form.payment_cycle_days || "30"} onChange={e => setForm({ ...form, payment_cycle_days: e.target.value })} /></div>
            <div className="flex items-center gap-2 pt-5"><Checkbox checked={form.tds_applicable || false} onCheckedChange={v => setForm({ ...form, tds_applicable: !!v })} /><Label>TDS Applicable</Label></div>
            {form.tds_applicable && <div><Label>TDS Rate %</Label><Input type="number" step="0.01" value={form.tds_rate_percent || "0"} onChange={e => setForm({ ...form, tds_rate_percent: e.target.value })} /></div>}
            <div><Label>Escalation Contact</Label><Input value={form.escalation_contact_name || ""} onChange={e => setForm({ ...form, escalation_contact_name: e.target.value })} /></div>
            <div><Label>Escalation Phone</Label><Input value={form.escalation_phone || ""} onChange={e => setForm({ ...form, escalation_phone: e.target.value })} /></div>
          </div>
          <DialogFooter><Button onClick={() => createMut.mutate({ ...form, insurance_company_id: form.insurance_company_id ? Number(form.insurance_company_id) : null, payment_cycle_days: Number(form.payment_cycle_days || 30), tds_rate_percent: Number(form.tds_rate_percent || 0) })} disabled={!form.tpa_name}>Create TPA</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!showContacts} onOpenChange={() => setShowContacts(null)}>
        <DialogContent className="max-w-lg"><DialogHeader><DialogTitle>TPA Contacts</DialogTitle></DialogHeader>
          <div className="space-y-3">
            {contacts.map((c: any) => (
              <div key={c.id} className="flex items-center justify-between border-b pb-2 text-sm">
                <div>
                  <span className="font-medium">{c.contact_name}</span> {c.is_primary && <span className="text-xs bg-blue-100 text-blue-700 px-1 rounded ml-1">Primary</span>}
                  <div className="text-xs text-muted-foreground">{c.designation || ""} - {c.department}</div>
                  <div className="text-xs">{c.phone} {c.email && `| ${c.email}`}</div>
                </div>
                <Button size="sm" variant="ghost" className="h-7 text-red-600" onClick={() => delContactMut.mutate(c.id)}><Trash2 className="h-3 w-3" /></Button>
              </div>
            ))}
            {contacts.length === 0 && <p className="text-sm text-muted-foreground">No contacts</p>}
            <div className="border-t pt-3 space-y-2">
              <h4 className="text-sm font-medium">Add Contact</h4>
              <div className="grid grid-cols-2 gap-2">
                <Input placeholder="Name" value={contactForm.contact_name || ""} onChange={e => setContactForm({ ...contactForm, contact_name: e.target.value })} />
                <Input placeholder="Designation" value={contactForm.designation || ""} onChange={e => setContactForm({ ...contactForm, designation: e.target.value })} />
                <Select value={contactForm.department || "preauth"} onValueChange={v => setContactForm({ ...contactForm, department: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="preauth">Pre-auth</SelectItem><SelectItem value="claims">Claims</SelectItem><SelectItem value="billing">Billing</SelectItem><SelectItem value="escalation">Escalation</SelectItem><SelectItem value="technical">Technical</SelectItem></SelectContent>
                </Select>
                <Input placeholder="Phone" value={contactForm.phone || ""} onChange={e => setContactForm({ ...contactForm, phone: e.target.value })} />
                <Input placeholder="Email" value={contactForm.email || ""} onChange={e => setContactForm({ ...contactForm, email: e.target.value })} />
                <div className="flex items-center gap-2"><Checkbox checked={contactForm.is_primary || false} onCheckedChange={v => setContactForm({ ...contactForm, is_primary: !!v })} /><Label className="text-xs">Primary</Label></div>
              </div>
              <Button size="sm" onClick={() => addContactMut.mutate({ ...contactForm, tpa_id: showContacts })} disabled={!contactForm.contact_name}>Add Contact</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function RateCardsView() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_master");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [tpaFilter, setTpaFilter] = useState("all");
  const [showNew, setShowNew] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [showAddProc, setShowAddProc] = useState<number | null>(null);
  const [form, setForm] = useState<any>({});
  const [procForm, setProcForm] = useState<any>({});

  const { data: tpas = [] } = useQuery({ queryKey: ["tpa-master"], queryFn: () => apiFetch("/tpa/master?status=all") });
  const { data: cards = [] } = useQuery({ queryKey: ["rate-cards", tpaFilter], queryFn: () => apiFetch(`/tpa/rate-cards${tpaFilter !== "all" ? `?tpa_id=${tpaFilter}` : ""}`) });
  const { data: procs = [] } = useQuery({ queryKey: ["procedure-rates", expandedId], queryFn: () => apiFetch(`/tpa/procedure-rates?rate_card_id=${expandedId}`), enabled: !!expandedId });

  const createMut = useMutation({ mutationFn: (d: any) => apiPost("/tpa/rate-cards", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["rate-cards"] }); qc.invalidateQueries({ queryKey: ["tpa-dashboard"] }); setShowNew(false); toast({ title: "Rate card created" }); } });
  const addProcMut = useMutation({ mutationFn: (d: any) => apiPost("/tpa/procedure-rates", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["procedure-rates"] }); setProcForm({}); toast({ title: "Procedure rate added" }); } });
  const delProcMut = useMutation({ mutationFn: (id: number) => apiDelete(`/tpa/procedure-rates/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ["procedure-rates"] }); toast({ title: "Deleted" }); } });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <Select value={tpaFilter} onValueChange={setTpaFilter}><SelectTrigger className="w-52"><SelectValue placeholder="Filter by TPA" /></SelectTrigger><SelectContent><SelectItem value="all">All TPAs</SelectItem>{tpas.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}</SelectContent></Select>
        {canWrite && <Button size="sm" onClick={() => { setForm({ tpa_id: "", card_name: "", effective_from: "", effective_to: "", room_type: "general", daily_rate: "0", approved_by: "" }); setShowNew(true); }}><Plus className="h-4 w-4 mr-1" /> New Rate Card</Button>}
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr><th className="p-2 text-left w-8"></th><th className="p-2 text-left">Card Name</th><th className="p-2 text-left">TPA</th><th className="p-2 text-left">Room Type</th><th className="p-2 text-left">Daily Rate</th><th className="p-2 text-left">Effective</th><th className="p-2 text-left">Status</th></tr></thead>
          <tbody>
            {cards.map((c: any) => (
              <>
                <tr key={c.id} className="border-t hover:bg-muted/30 cursor-pointer" onClick={() => setExpandedId(expandedId === c.id ? null : c.id)}>
                  <td className="p-2">{expandedId === c.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                  <td className="p-2 font-medium">{c.card_name}</td>
                  <td className="p-2 text-xs">{c.tpa_name || "-"}</td>
                  <td className="p-2 text-xs">{c.room_type}</td>
                  <td className="p-2 font-mono">Rs {Number(c.daily_rate || 0).toLocaleString()}</td>
                  <td className="p-2 text-xs">{c.effective_from || "?"} to {c.effective_to || "ongoing"}</td>
                  <td className="p-2">{c.is_active ? <span className="text-xs px-2 py-0.5 rounded bg-green-100 text-green-700">Active</span> : <span className="text-xs px-2 py-0.5 rounded bg-gray-100 text-gray-600">Inactive</span>}</td>
                </tr>
                {expandedId === c.id && (
                  <tr key={`${c.id}-d`} className="border-t bg-muted/10">
                    <td colSpan={7} className="p-4">
                      <div className="space-y-3">
                        <div className="flex justify-between items-center">
                          <h4 className="text-sm font-semibold">Procedure Rates ({procs.length})</h4>
                          <Button size="sm" variant="outline" onClick={() => { setProcForm({ procedure_name: "", icd10_code: "", cpt_code: "", procedure_category: "surgical", package_rate: "0", includes_room: false, includes_pharmacy: false, includes_consumables: false, includes_doctor_fee: false, max_stay_days: "", implant_billing: "separate" }); setShowAddProc(c.id); }}><Plus className="h-3 w-3 mr-1" /> Add Procedure</Button>
                        </div>
                        <table className="w-full text-xs">
                          <thead><tr className="border-b"><th className="p-1 text-left">Procedure</th><th className="p-1 text-left">ICD-10</th><th className="p-1 text-left">Category</th><th className="p-1 text-right">Package Rate</th><th className="p-1 text-center">Room</th><th className="p-1 text-center">Pharmacy</th><th className="p-1 text-center">Consumables</th><th className="p-1 text-center">Dr Fee</th><th className="p-1"></th></tr></thead>
                          <tbody>
                            {procs.map((p: any) => (
                              <tr key={p.id} className="border-b">
                                <td className="p-1 font-medium">{p.procedure_name}</td>
                                <td className="p-1 font-mono">{p.icd10_code || "-"}</td>
                                <td className="p-1">{p.procedure_category}</td>
                                <td className="p-1 text-right font-mono">Rs {Number(p.package_rate || 0).toLocaleString()}</td>
                                <td className="p-1 text-center">{p.includes_room ? "Y" : "-"}</td>
                                <td className="p-1 text-center">{p.includes_pharmacy ? "Y" : "-"}</td>
                                <td className="p-1 text-center">{p.includes_consumables ? "Y" : "-"}</td>
                                <td className="p-1 text-center">{p.includes_doctor_fee ? "Y" : "-"}</td>
                                <td className="p-1"><Button size="sm" variant="ghost" className="h-6 text-red-600" onClick={() => delProcMut.mutate(p.id)}><Trash2 className="h-3 w-3" /></Button></td>
                              </tr>
                            ))}
                            {procs.length === 0 && <tr><td colSpan={9} className="p-2 text-center text-muted-foreground">No procedures added</td></tr>}
                          </tbody>
                        </table>
                      </div>
                    </td>
                  </tr>
                )}
              </>
            ))}
            {cards.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">No rate cards found</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={showNew} onOpenChange={setShowNew}>
        <DialogContent><DialogHeader><DialogTitle>Create Rate Card</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>TPA</Label>
              <Select value={form.tpa_id || "none"} onValueChange={v => setForm({ ...form, tpa_id: v })}>
                <SelectTrigger><SelectValue placeholder="Select TPA" /></SelectTrigger>
                <SelectContent>{tpas.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Card Name</Label><Input value={form.card_name || ""} onChange={e => setForm({ ...form, card_name: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Effective From</Label><Input type="date" value={form.effective_from || ""} onChange={e => setForm({ ...form, effective_from: e.target.value })} /></div>
              <div><Label>Effective To</Label><Input type="date" value={form.effective_to || ""} onChange={e => setForm({ ...form, effective_to: e.target.value })} /></div>
            </div>
            <div><Label>Room Type</Label>
              <Select value={form.room_type || "general"} onValueChange={v => setForm({ ...form, room_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{["general","semi_private","private","suite","ICU","ICCU","NICU"].map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Daily Rate (Rs)</Label><Input type="number" value={form.daily_rate || "0"} onChange={e => setForm({ ...form, daily_rate: e.target.value })} /></div>
            <div><Label>Approved By</Label><Input value={form.approved_by || ""} onChange={e => setForm({ ...form, approved_by: e.target.value })} /></div>
          </div>
          <DialogFooter><Button onClick={() => createMut.mutate({ ...form, tpa_id: Number(form.tpa_id), daily_rate: Number(form.daily_rate || 0) })} disabled={!form.tpa_id || !form.card_name}>Create</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!showAddProc} onOpenChange={() => setShowAddProc(null)}>
        <DialogContent><DialogHeader><DialogTitle>Add Procedure Rate</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Procedure Name</Label><Input value={procForm.procedure_name || ""} onChange={e => setProcForm({ ...procForm, procedure_name: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>ICD-10 Code</Label><Input value={procForm.icd10_code || ""} onChange={e => setProcForm({ ...procForm, icd10_code: e.target.value })} /></div>
              <div><Label>CPT Code</Label><Input value={procForm.cpt_code || ""} onChange={e => setProcForm({ ...procForm, cpt_code: e.target.value })} /></div>
            </div>
            <div><Label>Category</Label>
              <Select value={procForm.procedure_category || "surgical"} onValueChange={v => setProcForm({ ...procForm, procedure_category: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="surgical">Surgical</SelectItem><SelectItem value="medical">Medical</SelectItem><SelectItem value="day_care">Day Care</SelectItem><SelectItem value="OPD">OPD</SelectItem><SelectItem value="diagnostic">Diagnostic</SelectItem></SelectContent>
              </Select>
            </div>
            <div><Label>Package Rate (Rs)</Label><Input type="number" value={procForm.package_rate || "0"} onChange={e => setProcForm({ ...procForm, package_rate: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex items-center gap-2 text-sm"><Checkbox checked={procForm.includes_room || false} onCheckedChange={v => setProcForm({ ...procForm, includes_room: !!v })} />Includes Room</label>
              <label className="flex items-center gap-2 text-sm"><Checkbox checked={procForm.includes_pharmacy || false} onCheckedChange={v => setProcForm({ ...procForm, includes_pharmacy: !!v })} />Includes Pharmacy</label>
              <label className="flex items-center gap-2 text-sm"><Checkbox checked={procForm.includes_consumables || false} onCheckedChange={v => setProcForm({ ...procForm, includes_consumables: !!v })} />Includes Consumables</label>
              <label className="flex items-center gap-2 text-sm"><Checkbox checked={procForm.includes_doctor_fee || false} onCheckedChange={v => setProcForm({ ...procForm, includes_doctor_fee: !!v })} />Includes Doctor Fee</label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Max Stay Days</Label><Input type="number" value={procForm.max_stay_days || ""} onChange={e => setProcForm({ ...procForm, max_stay_days: e.target.value })} /></div>
              <div><Label>Implant Billing</Label>
                <Select value={procForm.implant_billing || "separate"} onValueChange={v => setProcForm({ ...procForm, implant_billing: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="separate">Separate</SelectItem><SelectItem value="included">Included</SelectItem></SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter><Button onClick={() => { const tpa = cards.find((c: any) => c.id === showAddProc); addProcMut.mutate({ ...procForm, rate_card_id: showAddProc, tpa_id: tpa?.tpa_id || null, package_rate: Number(procForm.package_rate || 0), max_stay_days: procForm.max_stay_days ? Number(procForm.max_stay_days) : null }); }} disabled={!procForm.procedure_name}>Add</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ExclusionsView() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_master");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [tpaFilter, setTpaFilter] = useState("all");
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState<any>({});

  const { data: tpas = [] } = useQuery({ queryKey: ["tpa-master"], queryFn: () => apiFetch("/tpa/master?status=all") });
  const { data: exclusions = [] } = useQuery({ queryKey: ["tpa-exclusions", tpaFilter], queryFn: () => apiFetch(`/tpa/exclusions${tpaFilter !== "all" ? `?tpa_id=${tpaFilter}` : ""}`) });

  const createMut = useMutation({ mutationFn: (d: any) => apiPost("/tpa/exclusions", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["tpa-exclusions"] }); setShowNew(false); toast({ title: "Exclusion added" }); } });
  const toggleMut = useMutation({ mutationFn: ({ id, active }: { id: number; active: boolean }) => apiPatch(`/tpa/exclusions/${id}`, { is_active: active }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["tpa-exclusions"] }); } });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <Select value={tpaFilter} onValueChange={setTpaFilter}><SelectTrigger className="w-52"><SelectValue placeholder="Filter by TPA" /></SelectTrigger><SelectContent><SelectItem value="all">All TPAs</SelectItem>{tpas.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}</SelectContent></Select>
        {canWrite && <Button size="sm" onClick={() => { setForm({ tpa_id: "", exclusion_type: "item", item_name: "", item_code: "", exclusion_reason: "", is_absolute: true }); setShowNew(true); }}><Plus className="h-4 w-4 mr-1" /> Add Exclusion</Button>}
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr><th className="p-2 text-left">Type</th><th className="p-2 text-left">Item/Category</th><th className="p-2 text-left">Code</th><th className="p-2 text-left">Reason</th><th className="p-2 text-left">Absolute</th><th className="p-2 text-left">Active</th></tr></thead>
          <tbody>
            {exclusions.map((e: any) => (
              <tr key={e.id} className="border-t">
                <td className="p-2 text-xs capitalize">{e.exclusion_type}</td>
                <td className="p-2 font-medium">{e.item_name}</td>
                <td className="p-2 text-xs font-mono">{e.item_code || "-"}</td>
                <td className="p-2 text-xs">{e.exclusion_reason || "-"}</td>
                <td className="p-2 text-xs">{e.is_absolute ? "Yes" : "No"}</td>
                <td className="p-2">
                  <Button size="sm" variant="ghost" className={`h-7 text-xs ${e.is_active ? "text-green-600" : "text-gray-400"}`} onClick={() => toggleMut.mutate({ id: e.id, active: !e.is_active })}>{e.is_active ? "Active" : "Inactive"}</Button>
                </td>
              </tr>
            ))}
            {exclusions.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-muted-foreground">No exclusion rules</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={showNew} onOpenChange={setShowNew}>
        <DialogContent><DialogHeader><DialogTitle>Add Exclusion Rule</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>TPA</Label>
              <Select value={form.tpa_id || "none"} onValueChange={v => setForm({ ...form, tpa_id: v })}>
                <SelectTrigger><SelectValue placeholder="Select TPA" /></SelectTrigger>
                <SelectContent>{tpas.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Exclusion Type</Label>
              <Select value={form.exclusion_type || "item"} onValueChange={v => setForm({ ...form, exclusion_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="item">Item</SelectItem><SelectItem value="category">Category</SelectItem><SelectItem value="procedure">Procedure</SelectItem><SelectItem value="condition">Condition</SelectItem></SelectContent>
              </Select>
            </div>
            <div><Label>Item/Category Name</Label><Input value={form.item_name || ""} onChange={e => setForm({ ...form, item_name: e.target.value })} /></div>
            <div><Label>Item Code (optional)</Label><Input value={form.item_code || ""} onChange={e => setForm({ ...form, item_code: e.target.value })} /></div>
            <div><Label>Exclusion Reason</Label><Input value={form.exclusion_reason || ""} onChange={e => setForm({ ...form, exclusion_reason: e.target.value })} /></div>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={form.is_absolute !== false} onCheckedChange={v => setForm({ ...form, is_absolute: !!v })} />Absolute Exclusion</label>
          </div>
          <DialogFooter><Button onClick={() => createMut.mutate({ ...form, tpa_id: Number(form.tpa_id) })} disabled={!form.tpa_id || !form.item_name}>Add Exclusion</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SublimitsView() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_master");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [tpaFilter, setTpaFilter] = useState("all");
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState<any>({});

  const { data: tpas = [] } = useQuery({ queryKey: ["tpa-master"], queryFn: () => apiFetch("/tpa/master?status=all") });
  const { data: sublimits = [] } = useQuery({ queryKey: ["tpa-sublimits", tpaFilter], queryFn: () => apiFetch(`/tpa/sublimits${tpaFilter !== "all" ? `?tpa_id=${tpaFilter}` : ""}`) });

  const createMut = useMutation({ mutationFn: (d: any) => apiPost("/tpa/sublimits", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["tpa-sublimits"] }); setShowNew(false); toast({ title: "Sub-limit added" }); } });
  const delMut = useMutation({ mutationFn: (id: number) => apiDelete(`/tpa/sublimits/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ["tpa-sublimits"] }); toast({ title: "Deleted" }); } });

  const BENEFIT_TYPES = ["room_rent","icu_charges","pharmacy","consumables","doctor_fee","ambulance","maternity","day_care","specific_procedure"];
  const LIMIT_TYPES = ["per_day","per_admission","per_year","percentage_of_sum_insured"];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <Select value={tpaFilter} onValueChange={setTpaFilter}><SelectTrigger className="w-52"><SelectValue placeholder="Filter by TPA" /></SelectTrigger><SelectContent><SelectItem value="all">All TPAs</SelectItem>{tpas.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}</SelectContent></Select>
        {canWrite && <Button size="sm" onClick={() => { setForm({ tpa_id: "", benefit_type: "room_rent", limit_type: "per_day", limit_value: "0", applies_to: "all", notes: "" }); setShowNew(true); }}><Plus className="h-4 w-4 mr-1" /> Add Sub-Limit</Button>}
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr><th className="p-2 text-left">Benefit Type</th><th className="p-2 text-left">Limit Type</th><th className="p-2 text-right">Limit Value</th><th className="p-2 text-left">Applies To</th><th className="p-2 text-left">Notes</th><th className="p-2"></th></tr></thead>
          <tbody>
            {sublimits.map((s: any) => (
              <tr key={s.id} className="border-t">
                <td className="p-2 font-medium capitalize">{s.benefit_type?.replace(/_/g, " ")}</td>
                <td className="p-2 text-xs">{s.limit_type?.replace(/_/g, " ")}</td>
                <td className="p-2 text-right font-mono">{s.limit_type === "percentage_of_sum_insured" ? `${s.limit_value}%` : `Rs ${Number(s.limit_value || 0).toLocaleString()}`}</td>
                <td className="p-2 text-xs capitalize">{s.applies_to?.replace(/_/g, " ")}</td>
                <td className="p-2 text-xs">{s.notes || "-"}</td>
                <td className="p-2"><Button size="sm" variant="ghost" className="h-7 text-red-600" onClick={() => delMut.mutate(s.id)}><Trash2 className="h-3 w-3" /></Button></td>
              </tr>
            ))}
            {sublimits.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-muted-foreground">No sub-limit rules</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={showNew} onOpenChange={setShowNew}>
        <DialogContent><DialogHeader><DialogTitle>Add Sub-Limit Rule</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>TPA</Label>
              <Select value={form.tpa_id || "none"} onValueChange={v => setForm({ ...form, tpa_id: v })}>
                <SelectTrigger><SelectValue placeholder="Select TPA" /></SelectTrigger>
                <SelectContent>{tpas.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Benefit Type</Label>
              <Select value={form.benefit_type || "room_rent"} onValueChange={v => setForm({ ...form, benefit_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{BENEFIT_TYPES.map(b => <SelectItem key={b} value={b}>{b.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Limit Type</Label>
              <Select value={form.limit_type || "per_day"} onValueChange={v => setForm({ ...form, limit_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{LIMIT_TYPES.map(l => <SelectItem key={l} value={l}>{l.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Limit Value</Label><Input type="number" value={form.limit_value || "0"} onChange={e => setForm({ ...form, limit_value: e.target.value })} /></div>
            <div><Label>Applies To</Label>
              <Select value={form.applies_to || "all"} onValueChange={v => setForm({ ...form, applies_to: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="specific_room_category">Specific Room Category</SelectItem></SelectContent>
              </Select>
            </div>
            <div><Label>Notes</Label><Input value={form.notes || ""} onChange={e => setForm({ ...form, notes: e.target.value })} /></div>
          </div>
          <DialogFooter><Button onClick={() => createMut.mutate({ ...form, tpa_id: Number(form.tpa_id), limit_value: Number(form.limit_value || 0) })} disabled={!form.tpa_id}>Add Sub-Limit</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CopayView() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_master");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [tpaFilter, setTpaFilter] = useState("all");
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState<any>({});

  const { data: tpas = [] } = useQuery({ queryKey: ["tpa-master"], queryFn: () => apiFetch("/tpa/master?status=all") });
  const { data: copays = [] } = useQuery({ queryKey: ["copay-rules", tpaFilter], queryFn: () => apiFetch(`/tpa/copay-rules${tpaFilter !== "all" ? `?tpa_id=${tpaFilter}` : ""}`) });

  const createMut = useMutation({ mutationFn: (d: any) => apiPost("/tpa/copay-rules", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["copay-rules"] }); setShowNew(false); toast({ title: "Co-pay rule added" }); } });
  const delMut = useMutation({ mutationFn: (id: number) => apiDelete(`/tpa/copay-rules/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ["copay-rules"] }); toast({ title: "Deleted" }); } });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <Select value={tpaFilter} onValueChange={setTpaFilter}><SelectTrigger className="w-52"><SelectValue placeholder="Filter by TPA" /></SelectTrigger><SelectContent><SelectItem value="all">All TPAs</SelectItem>{tpas.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}</SelectContent></Select>
        {canWrite && <Button size="sm" onClick={() => { setForm({ tpa_id: "", copay_type: "fixed_percent", copay_percent: "", copay_amount: "", applies_to: "all", condition_details: "" }); setShowNew(true); }}><Plus className="h-4 w-4 mr-1" /> Add Co-Pay Rule</Button>}
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr><th className="p-2 text-left">Type</th><th className="p-2 text-right">Percent</th><th className="p-2 text-right">Amount</th><th className="p-2 text-left">Applies To</th><th className="p-2 text-left">Condition</th><th className="p-2"></th></tr></thead>
          <tbody>
            {copays.map((c: any) => (
              <tr key={c.id} className="border-t">
                <td className="p-2 capitalize">{c.copay_type?.replace(/_/g, " ")}</td>
                <td className="p-2 text-right font-mono">{c.copay_percent ? `${c.copay_percent}%` : "-"}</td>
                <td className="p-2 text-right font-mono">{c.copay_amount ? `Rs ${Number(c.copay_amount).toLocaleString()}` : "-"}</td>
                <td className="p-2 text-xs capitalize">{c.applies_to?.replace(/_/g, " ")}</td>
                <td className="p-2 text-xs">{c.condition_details || "-"}</td>
                <td className="p-2"><Button size="sm" variant="ghost" className="h-7 text-red-600" onClick={() => delMut.mutate(c.id)}><Trash2 className="h-3 w-3" /></Button></td>
              </tr>
            ))}
            {copays.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-muted-foreground">No co-pay rules</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={showNew} onOpenChange={setShowNew}>
        <DialogContent><DialogHeader><DialogTitle>Add Co-Pay Rule</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>TPA</Label>
              <Select value={form.tpa_id || "none"} onValueChange={v => setForm({ ...form, tpa_id: v })}>
                <SelectTrigger><SelectValue placeholder="Select TPA" /></SelectTrigger>
                <SelectContent>{tpas.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Co-Pay Type</Label>
              <Select value={form.copay_type || "fixed_percent"} onValueChange={v => setForm({ ...form, copay_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="fixed_percent">Fixed Percent</SelectItem><SelectItem value="fixed_amount">Fixed Amount</SelectItem><SelectItem value="tiered">Tiered</SelectItem></SelectContent>
              </Select>
            </div>
            {(form.copay_type === "fixed_percent" || form.copay_type === "tiered") && <div><Label>Co-Pay Percent (%)</Label><Input type="number" step="0.01" value={form.copay_percent || ""} onChange={e => setForm({ ...form, copay_percent: e.target.value })} /></div>}
            {(form.copay_type === "fixed_amount" || form.copay_type === "tiered") && <div><Label>Co-Pay Amount (Rs)</Label><Input type="number" value={form.copay_amount || ""} onChange={e => setForm({ ...form, copay_amount: e.target.value })} /></div>}
            <div><Label>Applies To</Label>
              <Select value={form.applies_to || "all"} onValueChange={v => setForm({ ...form, applies_to: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="room_upgrade">Room Upgrade</SelectItem><SelectItem value="age_above_60">Age Above 60</SelectItem><SelectItem value="specific_disease">Specific Disease</SelectItem><SelectItem value="specific_procedure">Specific Procedure</SelectItem></SelectContent>
              </Select>
            </div>
            <div><Label>Condition Details</Label><Input value={form.condition_details || ""} onChange={e => setForm({ ...form, condition_details: e.target.value })} /></div>
          </div>
          <DialogFooter><Button onClick={() => createMut.mutate({ ...form, tpa_id: Number(form.tpa_id), copay_percent: form.copay_percent ? Number(form.copay_percent) : null, copay_amount: form.copay_amount ? Number(form.copay_amount) : null })} disabled={!form.tpa_id}>Add Co-Pay Rule</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function GovtSchemesView() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_master");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState<any>({});

  const { data: schemes = [] } = useQuery({ queryKey: ["govt-schemes"], queryFn: () => apiFetch("/tpa/government-schemes") });

  const createMut = useMutation({ mutationFn: (d: any) => apiPost("/tpa/government-schemes", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["govt-schemes"] }); qc.invalidateQueries({ queryKey: ["tpa-dashboard"] }); setShowNew(false); toast({ title: "Scheme added" }); } });
  const toggleMut = useMutation({ mutationFn: ({ id, active }: { id: number; active: boolean }) => apiPatch(`/tpa/government-schemes/${id}`, { is_active: active }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["govt-schemes"] }); } });

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        {canWrite && <Button size="sm" onClick={() => { setForm({ scheme_name: "", scheme_type: "PMJAY", state: "", scheme_code: "", portal_url: "", empanelment_id: "", empanelment_valid_upto: "", helpdesk_phone: "", helpdesk_email: "" }); setShowNew(true); }}><Plus className="h-4 w-4 mr-1" /> Add Scheme</Button>}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {schemes.map((s: any) => (
          <div key={s.id} className={`border rounded-lg p-4 space-y-2 ${s.is_active ? "" : "opacity-60"}`}>
            <div className="flex justify-between items-start">
              <div>
                <h3 className="font-semibold">{s.scheme_name}</h3>
                <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded">{s.scheme_type}</span>
                {s.state && <span className="text-xs text-muted-foreground ml-2">{s.state}</span>}
              </div>
              <Button size="sm" variant="ghost" className={`h-7 text-xs ${s.is_active ? "text-green-600" : "text-gray-400"}`} onClick={() => toggleMut.mutate({ id: s.id, active: !s.is_active })}>{s.is_active ? "Active" : "Inactive"}</Button>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div><span className="text-muted-foreground">Code:</span> {s.scheme_code || "-"}</div>
              <div><span className="text-muted-foreground">Empanelment:</span> {s.empanelment_id || "-"}</div>
              <div><span className="text-muted-foreground">Valid Until:</span> {s.empanelment_valid_upto ? new Date(s.empanelment_valid_upto).toLocaleDateString() : "-"} {expiryBadge(s.empanelment_valid_upto)}</div>
              <div><span className="text-muted-foreground">Helpdesk:</span> {s.helpdesk_phone || "-"}</div>
            </div>
            {s.portal_url && <a href={s.portal_url} target="_blank" className="text-xs text-blue-600 hover:underline flex items-center gap-1">Open Portal <ExternalLink className="h-3 w-3" /></a>}
          </div>
        ))}
        {schemes.length === 0 && <p className="text-sm text-muted-foreground col-span-2 text-center py-6">No government schemes configured</p>}
      </div>

      <Dialog open={showNew} onOpenChange={setShowNew}>
        <DialogContent><DialogHeader><DialogTitle>Add Government Scheme</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Scheme Name</Label><Input value={form.scheme_name || ""} onChange={e => setForm({ ...form, scheme_name: e.target.value })} /></div>
            <div><Label>Scheme Type</Label>
              <Select value={form.scheme_type || "PMJAY"} onValueChange={v => setForm({ ...form, scheme_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="PMJAY">PMJAY</SelectItem><SelectItem value="CGHS">CGHS</SelectItem><SelectItem value="ECHS">ECHS</SelectItem><SelectItem value="state_scheme">State Scheme</SelectItem><SelectItem value="ESI">ESI</SelectItem><SelectItem value="ESIC">ESIC</SelectItem></SelectContent>
              </Select>
            </div>
            <div><Label>State (if state scheme)</Label><Input value={form.state || ""} onChange={e => setForm({ ...form, state: e.target.value })} /></div>
            <div><Label>Scheme Code</Label><Input value={form.scheme_code || ""} onChange={e => setForm({ ...form, scheme_code: e.target.value })} /></div>
            <div><Label>Portal URL</Label><Input value={form.portal_url || ""} onChange={e => setForm({ ...form, portal_url: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Empanelment ID</Label><Input value={form.empanelment_id || ""} onChange={e => setForm({ ...form, empanelment_id: e.target.value })} /></div>
              <div><Label>Valid Until</Label><Input type="date" value={form.empanelment_valid_upto || ""} onChange={e => setForm({ ...form, empanelment_valid_upto: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Helpdesk Phone</Label><Input value={form.helpdesk_phone || ""} onChange={e => setForm({ ...form, helpdesk_phone: e.target.value })} /></div>
              <div><Label>Helpdesk Email</Label><Input value={form.helpdesk_email || ""} onChange={e => setForm({ ...form, helpdesk_email: e.target.value })} /></div>
            </div>
          </div>
          <DialogFooter><Button onClick={() => createMut.mutate(form)} disabled={!form.scheme_name}>Add Scheme</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CorporatesView() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_master");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [showEmployees, setShowEmployees] = useState<number | null>(null);
  const [form, setForm] = useState<any>({});
  const [empForm, setEmpForm] = useState<any>({});

  const { data: corps = [] } = useQuery({ queryKey: ["corporate-accounts", search], queryFn: () => apiFetch(`/tpa/corporate-accounts?search=${search}`) });
  const { data: employees = [] } = useQuery({ queryKey: ["corporate-employees", showEmployees], queryFn: () => apiFetch(`/tpa/corporate-employees/${showEmployees}`), enabled: !!showEmployees });

  const createMut = useMutation({ mutationFn: (d: any) => apiPost("/tpa/corporate-accounts", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["corporate-accounts"] }); qc.invalidateQueries({ queryKey: ["tpa-dashboard"] }); setShowNew(false); toast({ title: "Corporate account created" }); } });
  const addEmpMut = useMutation({ mutationFn: (d: any) => apiPost("/tpa/corporate-employees", d), onSuccess: () => { qc.invalidateQueries({ queryKey: ["corporate-employees"] }); qc.invalidateQueries({ queryKey: ["corporate-accounts"] }); setEmpForm({}); toast({ title: "Employee added" }); } });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="relative"><Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" /><Input placeholder="Search companies..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8 w-52" /></div>
        {canWrite && <Button size="sm" onClick={() => { setForm({ company_name: "", industry: "", hr_contact_name: "", hr_phone: "", hr_email: "", insurance_provider: "", policy_number: "", policy_valid_upto: "", credit_limit: "0", payment_cycle_days: "30", billing_cycle: "monthly" }); setShowNew(true); }}><Plus className="h-4 w-4 mr-1" /> Add Corporate</Button>}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {corps.map((c: any) => (
          <div key={c.id} className="border rounded-lg p-4 space-y-2">
            <div className="flex justify-between items-start">
              <div>
                <h3 className="font-semibold">{c.company_name}</h3>
                <span className="text-xs text-muted-foreground">{c.industry || "N/A"}</span>
              </div>
              <span className={`text-xs px-2 py-0.5 rounded ${c.is_active ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-600"}`}>{c.is_active ? "Active" : "Inactive"}</span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div><span className="text-muted-foreground">HR Contact:</span> {c.hr_contact_name || "-"}</div>
              <div><span className="text-muted-foreground">Phone:</span> {c.hr_phone || "-"}</div>
              <div><span className="text-muted-foreground">Insurer:</span> {c.insurance_provider || "-"}</div>
              <div><span className="text-muted-foreground">Policy:</span> {c.policy_number || "-"}</div>
              <div><span className="text-muted-foreground">Credit Limit:</span> Rs {Number(c.credit_limit || 0).toLocaleString()}</div>
              <div><span className="text-muted-foreground">Outstanding:</span> <span className={Number(c.current_outstanding || 0) > Number(c.credit_limit || 0) * 0.8 ? "text-red-600 font-medium" : ""}>Rs {Number(c.current_outstanding || 0).toLocaleString()}</span></div>
              <div><span className="text-muted-foreground">Employees:</span> {c.active_employees || 0}</div>
              <div><span className="text-muted-foreground">Policy Valid:</span> {c.policy_valid_upto ? new Date(c.policy_valid_upto).toLocaleDateString() : "-"} {expiryBadge(c.policy_valid_upto)}</div>
            </div>
            <Button size="sm" variant="outline" className="w-full" onClick={() => setShowEmployees(c.id)}>View Employees</Button>
          </div>
        ))}
        {corps.length === 0 && <p className="text-sm text-muted-foreground col-span-2 text-center py-6">No corporate accounts</p>}
      </div>

      <Dialog open={showNew} onOpenChange={setShowNew}>
        <DialogContent className="max-w-lg"><DialogHeader><DialogTitle>Add Corporate Account</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Company Name</Label><Input value={form.company_name || ""} onChange={e => setForm({ ...form, company_name: e.target.value })} /></div>
            <div><Label>Industry</Label><Input value={form.industry || ""} onChange={e => setForm({ ...form, industry: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>HR Contact</Label><Input value={form.hr_contact_name || ""} onChange={e => setForm({ ...form, hr_contact_name: e.target.value })} /></div>
              <div><Label>HR Phone</Label><Input value={form.hr_phone || ""} onChange={e => setForm({ ...form, hr_phone: e.target.value })} /></div>
            </div>
            <div><Label>HR Email</Label><Input value={form.hr_email || ""} onChange={e => setForm({ ...form, hr_email: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Insurance Provider</Label><Input value={form.insurance_provider || ""} onChange={e => setForm({ ...form, insurance_provider: e.target.value })} /></div>
              <div><Label>Policy Number</Label><Input value={form.policy_number || ""} onChange={e => setForm({ ...form, policy_number: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Policy Valid Until</Label><Input type="date" value={form.policy_valid_upto || ""} onChange={e => setForm({ ...form, policy_valid_upto: e.target.value })} /></div>
              <div><Label>Credit Limit (Rs)</Label><Input type="number" value={form.credit_limit || "0"} onChange={e => setForm({ ...form, credit_limit: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Payment Cycle (days)</Label><Input type="number" value={form.payment_cycle_days || "30"} onChange={e => setForm({ ...form, payment_cycle_days: e.target.value })} /></div>
              <div><Label>Billing Cycle</Label>
                <Select value={form.billing_cycle || "monthly"} onValueChange={v => setForm({ ...form, billing_cycle: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="monthly">Monthly</SelectItem><SelectItem value="quarterly">Quarterly</SelectItem></SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter><Button onClick={() => createMut.mutate({ ...form, credit_limit: Number(form.credit_limit || 0), payment_cycle_days: Number(form.payment_cycle_days || 30) })} disabled={!form.company_name}>Create Account</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!showEmployees} onOpenChange={() => setShowEmployees(null)}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto"><DialogHeader><DialogTitle>Corporate Employees</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <table className="w-full text-sm">
              <thead className="bg-muted/50"><tr><th className="p-2 text-left">Name</th><th className="p-2 text-left">Employee ID</th><th className="p-2 text-left">Designation</th><th className="p-2 text-right">Sum Insured</th><th className="p-2 text-left">Status</th></tr></thead>
              <tbody>
                {employees.map((e: any) => (
                  <tr key={e.id} className="border-t">
                    <td className="p-2 font-medium">{e.employee_name}</td>
                    <td className="p-2 text-xs font-mono">{e.employee_id || "-"}</td>
                    <td className="p-2 text-xs">{e.designation || "-"}</td>
                    <td className="p-2 text-right font-mono">Rs {Number(e.sum_insured || 0).toLocaleString()}</td>
                    <td className="p-2">{e.is_active ? <span className="text-xs bg-green-100 text-green-700 px-1.5 rounded">Active</span> : <span className="text-xs bg-gray-100 text-gray-600 px-1.5 rounded">Inactive</span>}</td>
                  </tr>
                ))}
                {employees.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-muted-foreground">No employees</td></tr>}
              </tbody>
            </table>
            <div className="border-t pt-3 space-y-2">
              <h4 className="text-sm font-medium">Add Employee</h4>
              <div className="grid grid-cols-2 gap-2">
                <Input placeholder="Employee Name" value={empForm.employee_name || ""} onChange={e => setEmpForm({ ...empForm, employee_name: e.target.value })} />
                <Input placeholder="Employee ID" value={empForm.employee_id || ""} onChange={e => setEmpForm({ ...empForm, employee_id: e.target.value })} />
                <Input placeholder="Designation" value={empForm.designation || ""} onChange={e => setEmpForm({ ...empForm, designation: e.target.value })} />
                <div><Label className="text-xs">Date of Birth</Label><Input type="date" value={empForm.date_of_birth || ""} onChange={e => setEmpForm({ ...empForm, date_of_birth: e.target.value })} /></div>
                <Select value={empForm.gender || "male"} onValueChange={v => setEmpForm({ ...empForm, gender: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="male">Male</SelectItem><SelectItem value="female">Female</SelectItem><SelectItem value="other">Other</SelectItem></SelectContent>
                </Select>
                <Input type="number" placeholder="Sum Insured" value={empForm.sum_insured || ""} onChange={e => setEmpForm({ ...empForm, sum_insured: e.target.value })} />
              </div>
              <Button size="sm" onClick={() => addEmpMut.mutate({ ...empForm, corporate_account_id: showEmployees, sum_insured: Number(empForm.sum_insured || 0) })} disabled={!empForm.employee_name}>Add Employee</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ComparisonView() {
  const [search, setSearch] = useState("");
  const [submitted, setSubmitted] = useState("");
  const { data: results = [] } = useQuery({ queryKey: ["rate-comparison", submitted], queryFn: () => apiFetch(`/tpa/rate-comparison?procedure_name=${submitted}`), enabled: !!submitted });

  return (
    <div className="space-y-4">
      <div className="flex gap-2 items-center">
        <div className="relative flex-1"><Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" /><Input placeholder="Enter procedure name to compare rates across TPAs..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8" onKeyDown={e => e.key === "Enter" && setSubmitted(search)} /></div>
        <Button onClick={() => setSubmitted(search)} disabled={!search}>Compare</Button>
      </div>
      {submitted && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50"><tr><th className="p-2 text-left">TPA</th><th className="p-2 text-left">Rate Card</th><th className="p-2 text-left">Procedure</th><th className="p-2 text-left">Category</th><th className="p-2 text-right">Package Rate</th><th className="p-2 text-center">Room</th><th className="p-2 text-center">Pharmacy</th><th className="p-2 text-center">Dr Fee</th><th className="p-2 text-left">Implant</th></tr></thead>
            <tbody>
              {results.map((r: any, i: number) => (
                <tr key={r.id} className={`border-t ${i === 0 ? "bg-green-50" : ""}`}>
                  <td className="p-2 font-medium">{r.tpa_name}</td>
                  <td className="p-2 text-xs">{r.card_name}</td>
                  <td className="p-2">{r.procedure_name}</td>
                  <td className="p-2 text-xs">{r.procedure_category}</td>
                  <td className="p-2 text-right font-mono font-medium">Rs {Number(r.package_rate || 0).toLocaleString()}</td>
                  <td className="p-2 text-center">{r.includes_room ? "Y" : "-"}</td>
                  <td className="p-2 text-center">{r.includes_pharmacy ? "Y" : "-"}</td>
                  <td className="p-2 text-center">{r.includes_doctor_fee ? "Y" : "-"}</td>
                  <td className="p-2 text-xs">{r.implant_billing}</td>
                </tr>
              ))}
              {results.length === 0 && <tr><td colSpan={9} className="p-6 text-center text-muted-foreground">No matching procedures found across TPAs</td></tr>}
            </tbody>
          </table>
          {results.length > 0 && <div className="px-3 py-2 bg-muted/30 text-xs text-muted-foreground">Lowest rate highlighted. {results.length} result(s) found.</div>}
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
