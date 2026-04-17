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
  ClipboardList, Plus, AlertTriangle, FileText, Search,
  CheckCircle, XCircle, Shield, Clock, ChevronRight,
  Activity, Eye, BarChart3
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });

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

const COMPLAINT_TYPES: Record<string, string> = {
  substandard: "Substandard",
  spurious: "Spurious",
  falsely_labelled: "Falsely Labelled",
  falsified: "Falsified",
  counterfeit: "Counterfeit",
  packaging_defect: "Packaging Defect",
  other: "Other",
};

const COMPLAINT_STATUS_COLORS: Record<string, string> = {
  open: "bg-red-100 text-red-700",
  under_investigation: "bg-amber-100 text-amber-700",
  reported: "bg-blue-100 text-blue-700",
  resolved: "bg-green-100 text-green-700",
  closed: "bg-gray-100 text-gray-700",
};

const CAUSALITY_COLORS: Record<string, string> = {
  certain: "bg-red-100 text-red-700",
  probable: "bg-orange-100 text-orange-700",
  possible: "bg-amber-100 text-amber-700",
  doubtful: "bg-green-100 text-green-700",
};

type SubTab = "dashboard" | "complaints" | "adr-reports" | "naranjo" | "signals" | "reports";

export default function PharmacyPvgi() {
  const [subTab, setSubTab] = useState<SubTab>("dashboard");

  const SUB_TABS: { id: SubTab; label: string; icon: any }[] = [
    { id: "dashboard", label: "Dashboard", icon: BarChart3 },
    { id: "complaints", label: "Drug Quality", icon: AlertTriangle },
    { id: "adr-reports", label: "ADR Reports", icon: FileText },
    { id: "naranjo", label: "Naranjo Calculator", icon: Activity },
    { id: "signals", label: "Signal Detection", icon: Shield },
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
      {subTab === "complaints" && <ComplaintsTab />}
      {subTab === "adr-reports" && <ADRReportsTab />}
      {subTab === "naranjo" && <NaranjoCalculator />}
      {subTab === "signals" && <SignalDetectionTab />}
      {subTab === "reports" && <ReportsTab />}
    </div>
  );
}

function DashboardTab() {
  const { data: dash } = useQuery({
    queryKey: ["pvgi-dashboard"],
    queryFn: () => apiFetch("/pharmacy/pvgi/dashboard"),
  });

  if (!dash) return <div className="text-center py-8 text-muted-foreground">Loading...</div>;

  const complaintTotal = dash.complaint_counts.reduce((s: number, c: any) => s + Number(c.count), 0);
  const adrTotal = dash.adr_counts.reduce((s: number, c: any) => s + Number(c.count), 0);

  return (
    <div className="space-y-4">
      <div className="grid md:grid-cols-4 gap-3">
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">Drug Quality Complaints</div>
          <div className="text-2xl font-bold mt-1">{complaintTotal}</div>
          <div className="flex gap-1 mt-2 flex-wrap">
            {dash.complaint_counts.map((c: any) => (
              <span key={c.status} className={`text-[10px] px-1.5 py-0.5 rounded ${COMPLAINT_STATUS_COLORS[c.status] || 'bg-gray-100'}`}>
                {c.status}: {c.count}
              </span>
            ))}
          </div>
        </div>
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">ADR Reports</div>
          <div className="text-2xl font-bold mt-1">{adrTotal}</div>
          <div className="flex gap-1 mt-2 flex-wrap">
            {dash.adr_counts.map((c: any) => (
              <span key={c.status} className={`text-[10px] px-1.5 py-0.5 rounded ${
                c.status === 'draft' ? 'bg-gray-100 text-gray-700' : c.status === 'submitted' ? 'bg-blue-100 text-blue-700' : 'bg-green-100 text-green-700'
              }`}>{c.status}: {c.count}</span>
            ))}
          </div>
        </div>
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">Safety Signals</div>
          <div className="text-2xl font-bold mt-1 text-red-600">{dash.signal_count}</div>
          <div className="text-xs text-muted-foreground mt-1">Drugs with 3+ ADR reports</div>
        </div>
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">Causality Breakdown</div>
          <div className="flex gap-1 mt-2 flex-wrap">
            {dash.causality_summary.map((c: any) => (
              <span key={c.naranjo_causality} className={`text-[10px] px-1.5 py-0.5 rounded ${CAUSALITY_COLORS[c.naranjo_causality] || 'bg-gray-100'}`}>
                {c.naranjo_causality}: {c.count}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <div className="border rounded-lg p-4">
          <h4 className="font-medium text-sm mb-3">Recent Drug Quality Complaints</h4>
          {dash.recent_complaints.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-4">No complaints yet</p>
          ) : (
            <div className="space-y-2">
              {dash.recent_complaints.map((c: any) => (
                <div key={c.id} className="flex items-center justify-between text-xs border-b pb-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-muted-foreground">{c.complaint_number}</span>
                    <span className="font-medium">{c.drug_name || 'Unknown'}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] ${COMPLAINT_STATUS_COLORS[c.status]}`}>{c.status}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="font-medium text-sm mb-3">Recent ADR Reports</h4>
          {dash.recent_adrs.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-4">No ADR reports yet</p>
          ) : (
            <div className="space-y-2">
              {dash.recent_adrs.map((r: any) => (
                <div key={r.id} className="flex items-center justify-between text-xs border-b pb-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-muted-foreground">{r.report_number}</span>
                    <span className="font-medium">{r.suspect_drug_name}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {r.naranjo_causality && (
                      <span className={`px-1.5 py-0.5 rounded text-[10px] ${CAUSALITY_COLORS[r.naranjo_causality] || 'bg-gray-100'}`}>
                        {r.naranjo_causality}
                      </span>
                    )}
                    <span className={`px-1.5 py-0.5 rounded text-[10px] ${r.seriousness === 'serious' ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                      {r.seriousness}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {dash.signals.length > 0 && (
        <div className="border-2 border-red-200 bg-red-50 rounded-lg p-4">
          <h4 className="font-medium text-sm text-red-700 flex items-center gap-1 mb-2">
            <AlertTriangle className="h-4 w-4" />Active Safety Signals
          </h4>
          <div className="space-y-1">
            {dash.signals.map((s: any) => (
              <div key={s.suspect_drug_name} className="flex items-center justify-between text-xs">
                <span className="font-medium text-red-800">{s.suspect_drug_name}</span>
                <span className="text-red-600">{s.adr_count} ADR reports</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ComplaintsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("all");
  const [showNew, setShowNew] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const { data: complaints = [] } = useQuery({
    queryKey: ["pvgi-complaints", statusFilter],
    queryFn: () => apiFetch(`/pharmacy/pvgi/complaints?status=${statusFilter}`),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Drug Quality Complaints</h4>
        <div className="flex items-center gap-2">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[160px] h-8"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="open">Open</SelectItem>
              <SelectItem value="under_investigation">Under Investigation</SelectItem>
              <SelectItem value="reported">Reported</SelectItem>
              <SelectItem value="resolved">Resolved</SelectItem>
              <SelectItem value="closed">Closed</SelectItem>
            </SelectContent>
          </Select>
          <Button size="sm" onClick={() => setShowNew(true)}>
            <Plus className="h-4 w-4 mr-1" />New Complaint
          </Button>
        </div>
      </div>

      {complaints.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground">No complaints found</p>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2 font-medium">Complaint #</th>
                <th className="text-left p-2 font-medium">Drug</th>
                <th className="text-left p-2 font-medium">Batch</th>
                <th className="text-left p-2 font-medium">Type</th>
                <th className="text-left p-2 font-medium">Action</th>
                <th className="text-left p-2 font-medium">Reporting</th>
                <th className="text-left p-2 font-medium">Status</th>
                <th className="p-2"></th>
              </tr>
            </thead>
            <tbody>
              {complaints.map((c: any) => (
                <tr key={c.id} className="border-t hover:bg-muted/20">
                  <td className="p-2 font-mono text-xs">{c.complaint_number}</td>
                  <td className="p-2">{c.drug_name || '-'}</td>
                  <td className="p-2 font-mono text-xs">{c.batch_no || '-'}</td>
                  <td className="p-2 text-xs">{COMPLAINT_TYPES[c.complaint_type] || c.complaint_type}</td>
                  <td className="p-2 text-xs capitalize">{(c.action_taken || '').replace(/_/g, ' ')}</td>
                  <td className="p-2">
                    <div className="flex gap-1">
                      {c.reported_to_manufacturer && <span className="text-[9px] px-1 py-0.5 rounded bg-blue-100 text-blue-700">MFR</span>}
                      {c.reported_to_sdc && <span className="text-[9px] px-1 py-0.5 rounded bg-purple-100 text-purple-700">SDC</span>}
                      {c.reported_to_cdsco && <span className="text-[9px] px-1 py-0.5 rounded bg-red-100 text-red-700">CDSCO</span>}
                    </div>
                  </td>
                  <td className="p-2">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${COMPLAINT_STATUS_COLORS[c.status]}`}>{c.status}</span>
                  </td>
                  <td className="p-2">
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setSelectedId(c.id)}>
                      <ChevronRight className="h-3 w-3" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showNew && <NewComplaintDialog onClose={() => setShowNew(false)} onDone={() => {
        setShowNew(false);
        qc.invalidateQueries({ queryKey: ["pvgi-complaints"] });
        qc.invalidateQueries({ queryKey: ["pvgi-dashboard"] });
      }} />}

      {selectedId && <ComplaintDetailDialog id={selectedId} onClose={() => setSelectedId(null)} />}
    </div>
  );
}

function NewComplaintDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const [form, setForm] = useState({
    drug_name: "", batch_no: "", manufacturer: "",
    complaint_type: "substandard", description: "", quantity_affected: "",
    complaint_source: "internal_inspection", reported_by: getUsername(), action_taken: "quarantine",
  });

  const mut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/pvgi/complaints", d),
    onSuccess: (data) => { toast({ title: data.message }); onDone(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <AlertTriangle className="h-5 w-5 text-red-600" />Register Drug Quality Complaint
        </DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Drug Name *</Label>
            <Input value={form.drug_name} onChange={e => setForm(f => ({ ...f, drug_name: e.target.value }))} placeholder="Drug name" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Batch Number</Label>
              <Input value={form.batch_no} onChange={e => setForm(f => ({ ...f, batch_no: e.target.value }))} /></div>
            <div><Label>Manufacturer</Label>
              <Input value={form.manufacturer} onChange={e => setForm(f => ({ ...f, manufacturer: e.target.value }))} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Complaint Type *</Label>
              <Select value={form.complaint_type} onValueChange={v => setForm(f => ({ ...f, complaint_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(COMPLAINT_TYPES).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div><Label>Source</Label>
              <Select value={form.complaint_source} onValueChange={v => setForm(f => ({ ...f, complaint_source: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="patient">Patient</SelectItem>
                  <SelectItem value="staff">Staff</SelectItem>
                  <SelectItem value="internal_inspection">Internal Inspection</SelectItem>
                  <SelectItem value="regulatory_alert">Regulatory Alert</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div><Label>Description *</Label>
            <Textarea value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
              placeholder="Describe the quality issue in detail..." rows={3} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Quantity Affected</Label>
              <Input type="number" value={form.quantity_affected} onChange={e => setForm(f => ({ ...f, quantity_affected: e.target.value }))} /></div>
            <div><Label>Immediate Action</Label>
              <Select value={form.action_taken} onValueChange={v => setForm(f => ({ ...f, action_taken: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="quarantine">Quarantine</SelectItem>
                  <SelectItem value="return_to_vendor">Return to Vendor</SelectItem>
                  <SelectItem value="destroy">Destroy</SelectItem>
                  <SelectItem value="under_investigation">Under Investigation</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" onClick={() => {
            if (!form.description || !form.complaint_type) return;
            mut.mutate(form);
          }}>Register Complaint</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ComplaintDetailDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: complaint } = useQuery({
    queryKey: ["pvgi-complaint", id],
    queryFn: () => apiFetch(`/pharmacy/pvgi/complaints/${id}`),
  });

  const updateMut = useMutation({
    mutationFn: (d: any) => apiPatch(`/pharmacy/pvgi/complaints/${id}`, d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pvgi-complaint", id] });
      qc.invalidateQueries({ queryKey: ["pvgi-complaints"] });
      qc.invalidateQueries({ queryKey: ["pvgi-dashboard"] });
      toast({ title: "Complaint updated" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const [resolution, setResolution] = useState("");
  const [mfrRef, setMfrRef] = useState("");
  const [sdcRef, setSdcRef] = useState("");
  const [cdscoRef, setCdscoRef] = useState("");

  if (!complaint) return null;

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <FileText className="h-5 w-5" />Complaint: {complaint.complaint_number}
        </DialogTitle></DialogHeader>

        <div className="grid grid-cols-2 gap-3 text-sm">
          <div><strong>Drug:</strong> {complaint.drug_name || '-'}</div>
          <div><strong>Batch:</strong> {complaint.batch_no || '-'}</div>
          <div><strong>Manufacturer:</strong> {complaint.manufacturer || '-'}</div>
          <div><strong>Type:</strong> {COMPLAINT_TYPES[complaint.complaint_type]}</div>
          <div><strong>Source:</strong> <span className="capitalize">{(complaint.complaint_source || '').replace(/_/g, ' ')}</span></div>
          <div><strong>Action:</strong> <span className="capitalize">{(complaint.action_taken || '').replace(/_/g, ' ')}</span></div>
          <div><strong>Reported By:</strong> {complaint.reported_by}</div>
          <div><strong>Date:</strong> {complaint.report_date}</div>
        </div>
        <div className="border rounded p-2 bg-muted/30 text-sm">{complaint.description}</div>

        <div className="border rounded-lg p-3">
          <h5 className="font-medium text-sm mb-2">Three-Tier Reporting</h5>
          <div className="space-y-3">
            <div className="flex items-center justify-between border-b pb-2">
              <div className="flex items-center gap-2">
                <span className={`h-3 w-3 rounded-full ${complaint.reported_to_manufacturer ? 'bg-green-500' : 'bg-gray-300'}`} />
                <span className="text-sm font-medium">1. Manufacturer Notification</span>
                {complaint.manufacturer_reference && <span className="text-xs text-muted-foreground">Ref: {complaint.manufacturer_reference}</span>}
              </div>
              {!complaint.reported_to_manufacturer ? (
                <div className="flex items-center gap-1">
                  <Input className="h-7 w-[140px] text-xs" placeholder="Reference #" value={mfrRef} onChange={e => setMfrRef(e.target.value)} />
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() =>
                    updateMut.mutate({ reported_to_manufacturer: true, manufacturer_reference: mfrRef || undefined })
                  }>Mark Reported</Button>
                </div>
              ) : <CheckCircle className="h-4 w-4 text-green-600" />}
            </div>

            <div className="flex items-center justify-between border-b pb-2">
              <div className="flex items-center gap-2">
                <span className={`h-3 w-3 rounded-full ${complaint.reported_to_sdc ? 'bg-green-500' : 'bg-gray-300'}`} />
                <span className="text-sm font-medium">2. State Drug Controller (SDC)</span>
                {complaint.sdc_reference && <span className="text-xs text-muted-foreground">Ref: {complaint.sdc_reference}</span>}
              </div>
              {!complaint.reported_to_sdc ? (
                <div className="flex items-center gap-1">
                  <Input className="h-7 w-[140px] text-xs" placeholder="SDC Ref #" value={sdcRef} onChange={e => setSdcRef(e.target.value)} />
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() =>
                    updateMut.mutate({ reported_to_sdc: true, sdc_reference: sdcRef || undefined })
                  }>Mark Reported</Button>
                </div>
              ) : <CheckCircle className="h-4 w-4 text-green-600" />}
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className={`h-3 w-3 rounded-full ${complaint.reported_to_cdsco ? 'bg-green-500' : 'bg-gray-300'}`} />
                <span className="text-sm font-medium">3. CDSCO SSFFC Report</span>
                {complaint.cdsco_reference && <span className="text-xs text-muted-foreground">Ref: {complaint.cdsco_reference}</span>}
              </div>
              {!complaint.reported_to_cdsco ? (
                <div className="flex items-center gap-1">
                  <Input className="h-7 w-[140px] text-xs" placeholder="CDSCO Ref #" value={cdscoRef} onChange={e => setCdscoRef(e.target.value)} />
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() =>
                    updateMut.mutate({ reported_to_cdsco: true, cdsco_reference: cdscoRef || undefined })
                  }>Mark Reported</Button>
                </div>
              ) : <CheckCircle className="h-4 w-4 text-green-600" />}
            </div>
          </div>
        </div>

        {complaint.status !== 'closed' && complaint.status !== 'resolved' && (
          <div className="border rounded-lg p-3">
            <h5 className="font-medium text-sm mb-2">Resolution</h5>
            <Textarea value={resolution} onChange={e => setResolution(e.target.value)}
              placeholder="Record resolution details..." rows={2} />
            <div className="flex gap-2 mt-2">
              <Button size="sm" onClick={() => updateMut.mutate({ resolution, status: 'resolved' })}>
                <CheckCircle className="h-4 w-4 mr-1" />Mark Resolved
              </Button>
              <Button size="sm" variant="outline" onClick={() => updateMut.mutate({ status: 'under_investigation' })}>
                Under Investigation
              </Button>
              <Button size="sm" variant="outline" onClick={() => updateMut.mutate({ status: 'reported' })}>
                Mark as Reported
              </Button>
            </div>
          </div>
        )}

        <DialogFooter>
          {complaint.status === 'resolved' && (
            <Button size="sm" variant="outline" onClick={() => updateMut.mutate({ status: 'closed' })}>
              Close Complaint
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ADRReportsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("all");
  const [showNew, setShowNew] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const { data: reports = [] } = useQuery({
    queryKey: ["pvgi-adr-reports", statusFilter],
    queryFn: () => apiFetch(`/pharmacy/pvgi/adr-reports?status=${statusFilter}`),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">PvPI ADR Reports</h4>
        <div className="flex items-center gap-2">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[140px] h-8"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="submitted">Submitted</SelectItem>
              <SelectItem value="acknowledged">Acknowledged</SelectItem>
              <SelectItem value="closed">Closed</SelectItem>
            </SelectContent>
          </Select>
          <Button size="sm" onClick={() => setShowNew(true)}>
            <Plus className="h-4 w-4 mr-1" />New ADR Report
          </Button>
        </div>
      </div>

      {reports.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground">No ADR reports found</p>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2 font-medium">Report #</th>
                <th className="text-left p-2 font-medium">Patient</th>
                <th className="text-left p-2 font-medium">Suspect Drug</th>
                <th className="text-left p-2 font-medium">Reaction</th>
                <th className="text-left p-2 font-medium">Naranjo</th>
                <th className="text-left p-2 font-medium">Seriousness</th>
                <th className="text-left p-2 font-medium">Status</th>
                <th className="p-2"></th>
              </tr>
            </thead>
            <tbody>
              {reports.map((r: any) => (
                <tr key={r.id} className="border-t hover:bg-muted/20">
                  <td className="p-2 font-mono text-xs">{r.report_number}</td>
                  <td className="p-2 text-xs">{r.patient_name || '-'}</td>
                  <td className="p-2">{r.suspect_drug_name}</td>
                  <td className="p-2 text-xs max-w-[150px] truncate">{r.reaction_description}</td>
                  <td className="p-2">
                    {r.naranjo_causality && (
                      <span className={`text-[10px] px-1.5 py-0.5 rounded ${CAUSALITY_COLORS[r.naranjo_causality] || 'bg-gray-100'}`}>
                        {r.naranjo_causality} ({r.naranjo_score})
                      </span>
                    )}
                  </td>
                  <td className="p-2">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${r.seriousness === 'serious' ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                      {r.seriousness}
                    </span>
                  </td>
                  <td className="p-2">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${
                      r.status === 'draft' ? 'bg-gray-100 text-gray-700' : r.status === 'submitted' ? 'bg-blue-100 text-blue-700' : 'bg-green-100 text-green-700'
                    }`}>{r.status}</span>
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

      {showNew && <NewADRDialog onClose={() => setShowNew(false)} onDone={() => {
        setShowNew(false);
        qc.invalidateQueries({ queryKey: ["pvgi-adr-reports"] });
        qc.invalidateQueries({ queryKey: ["pvgi-dashboard"] });
      }} />}

      {selectedId && <ADRDetailDialog id={selectedId} onClose={() => setSelectedId(null)} />}
    </div>
  );
}

const NARANJO_QUESTIONS = [
  { q: "Are there previous conclusive reports on this reaction?", yes: 1, no: 0, dk: 0 },
  { q: "Did the adverse event appear after the suspected drug was administered?", yes: 2, no: -1, dk: 0 },
  { q: "Did the adverse reaction improve when the drug was discontinued or a specific antagonist was administered?", yes: 1, no: 0, dk: 0 },
  { q: "Did the adverse reaction reappear when the drug was re-administered?", yes: 2, no: -1, dk: 0 },
  { q: "Are there alternative causes that could on their own have caused the reaction?", yes: -1, no: 2, dk: 0 },
  { q: "Did the reaction reappear when a placebo was given?", yes: -1, no: 1, dk: 0 },
  { q: "Was the drug detected in the blood in concentrations known to be toxic?", yes: 1, no: 0, dk: 0 },
  { q: "Was the reaction more severe when the dose was increased, or less severe when the dose was decreased?", yes: 1, no: 0, dk: 0 },
  { q: "Did the patient have a similar reaction to the same or similar drugs in any previous exposure?", yes: 1, no: 0, dk: 0 },
  { q: "Was the adverse event confirmed by any objective evidence?", yes: 1, no: 0, dk: 0 },
];

function NaranjoWidget({ answers, onChange }: { answers: number[]; onChange: (a: number[]) => void }) {
  const score = answers.reduce((s, a) => s + (a || 0), 0);
  const causality = score >= 9 ? 'Definite' : score >= 5 ? 'Probable' : score >= 1 ? 'Possible' : 'Doubtful';
  const causalityColor = score >= 9 ? 'text-red-700 bg-red-100' : score >= 5 ? 'text-orange-700 bg-orange-100' : score >= 1 ? 'text-amber-700 bg-amber-100' : 'text-green-700 bg-green-100';

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h5 className="font-medium text-sm">Naranjo Algorithm</h5>
        <div className="flex items-center gap-2">
          <span className="text-sm font-mono font-bold">Score: {score}</span>
          <span className={`text-xs px-2 py-0.5 rounded font-medium ${causalityColor}`}>{causality}</span>
        </div>
      </div>
      <div className="text-xs text-muted-foreground">
        {"Definite >= 9 | Probable 5-8 | Possible 1-4 | Doubtful <= 0"}
      </div>
      <div className="space-y-2">
        {NARANJO_QUESTIONS.map((nq, i) => (
          <div key={i} className="border rounded p-2">
            <div className="text-xs mb-1">{i + 1}. {nq.q}</div>
            <div className="flex gap-2">
              {[
                { label: `Yes (+${nq.yes})`, value: nq.yes },
                { label: `No (${nq.no >= 0 ? '+' : ''}${nq.no})`, value: nq.no },
                { label: "Don't Know (0)", value: nq.dk },
              ].map((opt, j) => (
                <button key={j} onClick={() => {
                  const newA = [...answers];
                  newA[i] = opt.value;
                  onChange(newA);
                }}
                  className={`text-[10px] px-2 py-1 rounded border transition-colors ${
                    answers[i] === opt.value ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-muted'
                  }`}>
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function NewADRDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const [form, setForm] = useState({
    patient_name: "", patient_age: "", patient_gender: "not_specified",
    suspect_drug_name: "", batch_no: "", dose: "", frequency: "", route: "oral",
    indication: "", therapy_start_date: "",
    reaction_description: "", reaction_start_date: "",
    reaction_outcome: "unknown", seriousness: "non_serious",
    serious_criteria: [] as string[],
    action_taken_with_drug: "unknown",
    reported_by: getUsername(),
  });
  const [naranjoAnswers, setNaranjoAnswers] = useState<number[]>(new Array(10).fill(0));
  const [step, setStep] = useState(1);

  const mut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/pvgi/adr-reports", d),
    onSuccess: (data) => { toast({ title: data.message }); onDone(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const SERIOUS_CRITERIA = [
    "life_threatening", "hospitalization", "disability", "congenital_anomaly", "death", "other"
  ];

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <FileText className="h-5 w-5 text-blue-600" />New ADR Report (PvPI / ICSR Format)
        </DialogTitle></DialogHeader>

        <div className="flex gap-1 border-b pb-2 mb-3">
          {[1, 2, 3].map(s => (
            <button key={s} onClick={() => setStep(s)}
              className={`text-xs px-3 py-1.5 rounded ${step === s ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
              {s === 1 ? 'Patient & Drug' : s === 2 ? 'Reaction & Seriousness' : 'Naranjo Assessment'}
            </button>
          ))}
        </div>

        {step === 1 && (
          <div className="space-y-3">
            <h5 className="text-sm font-medium">Patient Information</h5>
            <div className="grid grid-cols-3 gap-3">
              <div><Label>Patient Name</Label>
                <Input value={form.patient_name} onChange={e => setForm(f => ({ ...f, patient_name: e.target.value }))} /></div>
              <div><Label>Age</Label>
                <Input type="number" value={form.patient_age} onChange={e => setForm(f => ({ ...f, patient_age: e.target.value }))} /></div>
              <div><Label>Gender</Label>
                <Select value={form.patient_gender} onValueChange={v => setForm(f => ({ ...f, patient_gender: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="male">Male</SelectItem>
                    <SelectItem value="female">Female</SelectItem>
                    <SelectItem value="not_specified">Not Specified</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <h5 className="text-sm font-medium mt-4">Suspect Drug</h5>
            <div><Label>Drug Name *</Label>
              <Input value={form.suspect_drug_name} onChange={e => setForm(f => ({ ...f, suspect_drug_name: e.target.value }))} placeholder="Generic / brand name" /></div>
            <div className="grid grid-cols-3 gap-3">
              <div><Label>Batch No</Label>
                <Input value={form.batch_no} onChange={e => setForm(f => ({ ...f, batch_no: e.target.value }))} /></div>
              <div><Label>Dose</Label>
                <Input value={form.dose} onChange={e => setForm(f => ({ ...f, dose: e.target.value }))} placeholder="e.g. 500mg" /></div>
              <div><Label>Frequency</Label>
                <Input value={form.frequency} onChange={e => setForm(f => ({ ...f, frequency: e.target.value }))} placeholder="e.g. BID" /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Route</Label>
                <Select value={form.route} onValueChange={v => setForm(f => ({ ...f, route: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {["oral","iv","im","sc","topical","inhalation","other"].map(r => (
                      <SelectItem key={r} value={r}>{r.toUpperCase()}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Therapy Start Date</Label>
                <Input type="date" value={form.therapy_start_date} onChange={e => setForm(f => ({ ...f, therapy_start_date: e.target.value }))} /></div>
            </div>
            <div><Label>Indication</Label>
              <Input value={form.indication} onChange={e => setForm(f => ({ ...f, indication: e.target.value }))} /></div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <h5 className="text-sm font-medium">Adverse Reaction Details</h5>
            <div><Label>Reaction Description *</Label>
              <Textarea value={form.reaction_description} onChange={e => setForm(f => ({ ...f, reaction_description: e.target.value }))}
                placeholder="Describe the adverse reaction in detail..." rows={3} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Reaction Start Date</Label>
                <Input type="date" value={form.reaction_start_date} onChange={e => setForm(f => ({ ...f, reaction_start_date: e.target.value }))} /></div>
              <div><Label>Outcome</Label>
                <Select value={form.reaction_outcome} onValueChange={v => setForm(f => ({ ...f, reaction_outcome: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="recovered">Recovered</SelectItem>
                    <SelectItem value="recovering">Recovering</SelectItem>
                    <SelectItem value="not_recovered">Not Recovered</SelectItem>
                    <SelectItem value="recovered_with_sequelae">Recovered with Sequelae</SelectItem>
                    <SelectItem value="fatal">Fatal</SelectItem>
                    <SelectItem value="unknown">Unknown</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <h5 className="text-sm font-medium mt-4">Seriousness Assessment</h5>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Seriousness</Label>
                <Select value={form.seriousness} onValueChange={v => setForm(f => ({ ...f, seriousness: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="non_serious">Non-Serious</SelectItem>
                    <SelectItem value="serious">Serious</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Action Taken with Drug</Label>
                <Select value={form.action_taken_with_drug} onValueChange={v => setForm(f => ({ ...f, action_taken_with_drug: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="withdrawn">Drug Withdrawn</SelectItem>
                    <SelectItem value="dose_reduced">Dose Reduced</SelectItem>
                    <SelectItem value="not_changed">Not Changed</SelectItem>
                    <SelectItem value="unknown">Unknown</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {form.seriousness === 'serious' && (
              <div>
                <Label className="text-xs">Serious Criteria (check all that apply)</Label>
                <div className="grid grid-cols-3 gap-1 mt-1">
                  {SERIOUS_CRITERIA.map(c => (
                    <label key={c} className={`flex items-center gap-1 text-xs p-1.5 rounded ${
                      form.serious_criteria.includes(c) ? 'bg-red-50' : 'hover:bg-muted/30'
                    }`}>
                      <input type="checkbox" className="h-3 w-3"
                        checked={form.serious_criteria.includes(c)}
                        onChange={e => {
                          setForm(f => ({
                            ...f,
                            serious_criteria: e.target.checked
                              ? [...f.serious_criteria, c]
                              : f.serious_criteria.filter(x => x !== c)
                          }));
                        }} />
                      {c.replace(/_/g, ' ')}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {step === 3 && <NaranjoWidget answers={naranjoAnswers} onChange={setNaranjoAnswers} />}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {step < 3 && <Button onClick={() => setStep(s => (s + 1) as any)}>Next</Button>}
          {step === 3 && (
            <Button onClick={() => {
              if (!form.suspect_drug_name || !form.reaction_description) {
                toast({ title: "Drug name and reaction description are required", variant: "destructive" });
                return;
              }
              mut.mutate({ ...form, naranjo_answers: naranjoAnswers });
            }}>Submit ADR Report</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ADRDetailDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: report } = useQuery({
    queryKey: ["pvgi-adr-report", id],
    queryFn: () => apiFetch(`/pharmacy/pvgi/adr-reports/${id}`),
  });

  const submitMut = useMutation({
    mutationFn: () => apiPost(`/pharmacy/pvgi/adr-reports/${id}/submit-pvpi`, {}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pvgi-adr-report", id] });
      qc.invalidateQueries({ queryKey: ["pvgi-adr-reports"] });
      qc.invalidateQueries({ queryKey: ["pvgi-dashboard"] });
      toast({ title: "Report submitted to PvPI" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const updateMut = useMutation({
    mutationFn: (d: any) => apiPatch(`/pharmacy/pvgi/adr-reports/${id}`, d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pvgi-adr-report", id] });
      qc.invalidateQueries({ queryKey: ["pvgi-adr-reports"] });
      toast({ title: "Report updated" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  if (!report) return null;

  const naranjoScore = report.naranjo_score || 0;
  const causalityColor = naranjoScore >= 9 ? 'bg-red-100 text-red-700' : naranjoScore >= 5 ? 'bg-orange-100 text-orange-700' : naranjoScore >= 1 ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700';
  const concomitant = typeof report.concomitant_drugs === 'string' ? JSON.parse(report.concomitant_drugs) : (report.concomitant_drugs || []);
  const seriousCriteria = typeof report.serious_criteria === 'string' ? JSON.parse(report.serious_criteria) : (report.serious_criteria || []);

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <FileText className="h-5 w-5" />ADR Report: {report.report_number}
        </DialogTitle></DialogHeader>

        <div className="flex items-center gap-2 mb-2">
          <span className={`text-xs px-2 py-0.5 rounded font-medium ${
            report.status === 'draft' ? 'bg-gray-100 text-gray-700' : report.status === 'submitted' ? 'bg-blue-100 text-blue-700' : 'bg-green-100 text-green-700'
          }`}>{report.status}</span>
          <span className={`text-xs px-2 py-0.5 rounded font-medium ${report.seriousness === 'serious' ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
            {report.seriousness}
          </span>
          {report.naranjo_causality && (
            <span className={`text-xs px-2 py-0.5 rounded font-medium ${causalityColor}`}>
              Naranjo: {report.naranjo_causality} ({naranjoScore})
            </span>
          )}
        </div>

        <div className="grid md:grid-cols-2 gap-4">
          <div className="border rounded-lg p-3">
            <h5 className="font-medium text-xs text-muted-foreground mb-2">PATIENT</h5>
            <div className="text-sm space-y-0.5">
              <div><strong>Name:</strong> {report.patient_name || '-'}</div>
              <div><strong>Age:</strong> {report.patient_age || '-'} | <strong>Gender:</strong> {report.patient_gender || '-'}</div>
              {report.patient_weight && <div><strong>Weight:</strong> {report.patient_weight} kg</div>}
            </div>
          </div>
          <div className="border rounded-lg p-3">
            <h5 className="font-medium text-xs text-muted-foreground mb-2">SUSPECT DRUG</h5>
            <div className="text-sm space-y-0.5">
              <div><strong>Drug:</strong> {report.suspect_drug_name}</div>
              <div><strong>Dose:</strong> {report.dose || '-'} | <strong>Freq:</strong> {report.frequency || '-'} | <strong>Route:</strong> {report.route || '-'}</div>
              {report.batch_no && <div><strong>Batch:</strong> {report.batch_no}</div>}
              <div><strong>Indication:</strong> {report.indication || '-'}</div>
              <div><strong>Started:</strong> {report.therapy_start_date || '-'}</div>
            </div>
          </div>
        </div>

        <div className="border rounded-lg p-3">
          <h5 className="font-medium text-xs text-muted-foreground mb-2">ADVERSE REACTION</h5>
          <div className="text-sm bg-muted/30 p-2 rounded">{report.reaction_description}</div>
          <div className="grid grid-cols-2 gap-2 mt-2 text-xs">
            <div><strong>Started:</strong> {report.reaction_start_date || '-'}</div>
            <div><strong>Outcome:</strong> <span className="capitalize">{(report.reaction_outcome || '').replace(/_/g, ' ')}</span></div>
            <div><strong>Drug Action:</strong> <span className="capitalize">{(report.action_taken_with_drug || '').replace(/_/g, ' ')}</span></div>
            <div><strong>Rechallenge:</strong> {report.rechallenge || '-'}</div>
          </div>
        </div>

        {seriousCriteria.length > 0 && (
          <div className="border border-red-200 rounded-lg p-3 bg-red-50">
            <h5 className="font-medium text-xs text-red-700 mb-1">SERIOUS CRITERIA</h5>
            <div className="flex gap-1 flex-wrap">
              {seriousCriteria.map((c: string) => (
                <span key={c} className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-700 capitalize">
                  {c.replace(/_/g, ' ')}
                </span>
              ))}
            </div>
          </div>
        )}

        {report.pvpi_submission_id && (
          <div className="border border-blue-200 rounded-lg p-3 bg-blue-50">
            <h5 className="font-medium text-xs text-blue-700 mb-1">PvPI SUBMISSION</h5>
            <div className="text-xs space-y-0.5">
              <div><strong>Submission ID:</strong> {report.pvpi_submission_id}</div>
              <div><strong>Submitted:</strong> {report.pvpi_submitted_at ? new Date(report.pvpi_submitted_at).toLocaleString() : '-'}</div>
              {report.amc_acknowledgement && <div><strong>AMC Acknowledgement:</strong> {report.amc_acknowledgement}</div>}
            </div>
          </div>
        )}

        <DialogFooter className="flex-wrap gap-2">
          {report.status === 'draft' && (
            <Button size="sm" onClick={() => submitMut.mutate()}>
              <CheckCircle className="h-4 w-4 mr-1" />Submit to PvPI
            </Button>
          )}
          {report.status === 'submitted' && (
            <Button size="sm" variant="outline" onClick={() => updateMut.mutate({ status: 'acknowledged' })}>
              Mark Acknowledged
            </Button>
          )}
          {report.status !== 'closed' && (
            <Button size="sm" variant="outline" onClick={() => updateMut.mutate({ status: 'closed' })}>
              Close Report
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NaranjoCalculator() {
  const [answers, setAnswers] = useState<number[]>(new Array(10).fill(0));
  const score = answers.reduce((s, a) => s + (a || 0), 0);
  const causality = score >= 9 ? 'Definite' : score >= 5 ? 'Probable' : score >= 1 ? 'Possible' : 'Doubtful';

  return (
    <div className="max-w-2xl mx-auto">
      <div className="border rounded-lg p-4">
        <h4 className="font-medium mb-1">Naranjo Adverse Drug Reaction Probability Scale</h4>
        <p className="text-xs text-muted-foreground mb-4">
          Answer each question based on the clinical case. The algorithm produces a score indicating the likelihood
          that the adverse event is related to the suspect drug.
        </p>
        <NaranjoWidget answers={answers} onChange={setAnswers} />
        <div className="mt-4 border-t pt-3">
          <Button variant="outline" onClick={() => setAnswers(new Array(10).fill(0))}>Reset</Button>
        </div>
      </div>
    </div>
  );
}

function SignalDetectionTab() {
  const { data: signals = [] } = useQuery({
    queryKey: ["pvgi-signals"],
    queryFn: () => apiFetch("/pharmacy/pvgi/signals"),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="font-medium">Safety Signal Detection</h4>
          <p className="text-xs text-muted-foreground">Drugs with 3 or more ADR reports flagged as potential signals for quality team review</p>
        </div>
      </div>

      {signals.length === 0 ? (
        <div className="border rounded-lg p-8 text-center">
          <Shield className="h-12 w-12 mx-auto text-green-500 mb-3" />
          <p className="text-muted-foreground">No safety signals detected</p>
          <p className="text-xs text-muted-foreground mt-1">Signals are generated when a drug has 3 or more ADR reports</p>
        </div>
      ) : (
        <div className="space-y-3">
          {signals.map((s: any) => {
            const reactions = typeof s.reactions === 'string' ? JSON.parse(s.reactions) : (s.reactions || []);
            const causalities = typeof s.causalities === 'string' ? JSON.parse(s.causalities) : (s.causalities || []);
            return (
              <div key={s.suspect_drug_name} className="border-2 border-red-200 rounded-lg p-4 bg-red-50">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-5 w-5 text-red-600" />
                    <h5 className="font-medium text-red-800">{s.suspect_drug_name}</h5>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-red-700">{s.adr_count} ADR Reports</span>
                    <span className="text-xs text-red-600">({s.serious_count} serious)</span>
                  </div>
                </div>
                <div className="text-xs text-red-800 space-y-1">
                  <div><strong>Reported Reactions:</strong></div>
                  <div className="flex flex-wrap gap-1">
                    {reactions.slice(0, 5).map((r: string, i: number) => (
                      <span key={i} className="px-1.5 py-0.5 rounded bg-red-100 text-red-700">{r.length > 60 ? r.substring(0, 60) + '...' : r}</span>
                    ))}
                    {reactions.length > 5 && <span className="text-red-500">+{reactions.length - 5} more</span>}
                  </div>
                  <div className="flex items-center gap-1 mt-1">
                    <strong>Causalities:</strong>
                    {causalities.map((c: string) => (
                      <span key={c} className={`px-1.5 py-0.5 rounded text-[10px] ${CAUSALITY_COLORS[c] || 'bg-gray-100'}`}>{c}</span>
                    ))}
                  </div>
                  {s.latest_report && <div><strong>Latest Report:</strong> {new Date(s.latest_report).toLocaleDateString()}</div>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ReportsTab() {
  const [reportType, setReportType] = useState("complaint-log");
  const year = new Date().getFullYear();

  const { data: annualData } = useQuery({
    queryKey: ["pvgi-annual", year],
    queryFn: () => apiFetch(`/pharmacy/pvgi/reports/annual-summary?year=${year}`),
    enabled: reportType === "annual",
  });

  const { data: complaintLog = [] } = useQuery({
    queryKey: ["pvgi-complaint-log"],
    queryFn: () => apiFetch("/pharmacy/pvgi/reports/complaint-log"),
    enabled: reportType === "complaint-log",
  });

  const { data: adrLog = [] } = useQuery({
    queryKey: ["pvgi-adr-log"],
    queryFn: () => apiFetch("/pharmacy/pvgi/reports/adr-log"),
    enabled: reportType === "adr-log",
  });

  const { data: signals = [] } = useQuery({
    queryKey: ["pvgi-signals-report"],
    queryFn: () => apiFetch("/pharmacy/pvgi/signals"),
    enabled: reportType === "signals",
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        {[
          { id: "complaint-log", label: "Complaint Log" },
          { id: "adr-log", label: "ADR Log" },
          { id: "signals", label: "Signal Detection" },
          { id: "annual", label: "Annual Summary" },
        ].map(r => (
          <button key={r.id} onClick={() => setReportType(r.id)}
            className={`text-xs px-3 py-1.5 rounded-md ${reportType === r.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
            {r.label}
          </button>
        ))}
      </div>

      {reportType === "complaint-log" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2">Complaint #</th>
                <th className="text-left p-2">Drug</th>
                <th className="text-left p-2">Batch</th>
                <th className="text-left p-2">Type</th>
                <th className="text-left p-2">MFR</th>
                <th className="text-left p-2">SDC</th>
                <th className="text-left p-2">CDSCO</th>
                <th className="text-left p-2">Status</th>
                <th className="text-left p-2">Date</th>
              </tr>
            </thead>
            <tbody>
              {complaintLog.map((c: any) => (
                <tr key={c.id} className="border-t">
                  <td className="p-2 font-mono">{c.complaint_number}</td>
                  <td className="p-2">{c.drug_name || '-'}</td>
                  <td className="p-2 font-mono">{c.batch_no || '-'}</td>
                  <td className="p-2">{COMPLAINT_TYPES[c.complaint_type] || c.complaint_type}</td>
                  <td className="p-2">{c.reported_to_manufacturer ? <CheckCircle className="h-3 w-3 text-green-600" /> : <XCircle className="h-3 w-3 text-gray-300" />}</td>
                  <td className="p-2">{c.reported_to_sdc ? <CheckCircle className="h-3 w-3 text-green-600" /> : <XCircle className="h-3 w-3 text-gray-300" />}</td>
                  <td className="p-2">{c.reported_to_cdsco ? <CheckCircle className="h-3 w-3 text-green-600" /> : <XCircle className="h-3 w-3 text-gray-300" />}</td>
                  <td className="p-2"><span className={`px-1.5 py-0.5 rounded ${COMPLAINT_STATUS_COLORS[c.status]}`}>{c.status}</span></td>
                  <td className="p-2">{c.report_date}</td>
                </tr>
              ))}
              {complaintLog.length === 0 && <tr><td colSpan={9} className="p-4 text-center text-muted-foreground">No complaints</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {reportType === "adr-log" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2">Report #</th>
                <th className="text-left p-2">Patient</th>
                <th className="text-left p-2">Drug</th>
                <th className="text-left p-2">Reaction</th>
                <th className="text-left p-2">Naranjo</th>
                <th className="text-left p-2">Seriousness</th>
                <th className="text-left p-2">PvPI</th>
                <th className="text-left p-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {adrLog.map((r: any) => (
                <tr key={r.id} className="border-t">
                  <td className="p-2 font-mono">{r.report_number}</td>
                  <td className="p-2">{r.patient_name || '-'}</td>
                  <td className="p-2">{r.suspect_drug_name}</td>
                  <td className="p-2 max-w-[150px] truncate">{r.reaction_description}</td>
                  <td className="p-2">{r.naranjo_causality && <span className={`px-1 py-0.5 rounded ${CAUSALITY_COLORS[r.naranjo_causality]}`}>{r.naranjo_causality} ({r.naranjo_score})</span>}</td>
                  <td className="p-2"><span className={`px-1 py-0.5 rounded ${r.seriousness === 'serious' ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>{r.seriousness}</span></td>
                  <td className="p-2">{r.pvpi_submission_id ? <CheckCircle className="h-3 w-3 text-green-600" /> : <XCircle className="h-3 w-3 text-gray-300" />}</td>
                  <td className="p-2"><span className={`px-1 py-0.5 rounded ${r.status === 'draft' ? 'bg-gray-100' : r.status === 'submitted' ? 'bg-blue-100 text-blue-700' : 'bg-green-100 text-green-700'}`}>{r.status}</span></td>
                </tr>
              ))}
              {adrLog.length === 0 && <tr><td colSpan={8} className="p-4 text-center text-muted-foreground">No ADR reports</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {reportType === "signals" && (
        <div className="space-y-2">
          {signals.length === 0 ? (
            <p className="text-center py-8 text-muted-foreground">No signals detected</p>
          ) : signals.map((s: any) => (
            <div key={s.suspect_drug_name} className="border rounded-lg p-3 bg-red-50 border-red-200">
              <div className="flex items-center justify-between">
                <span className="font-medium text-red-800">{s.suspect_drug_name}</span>
                <span className="text-sm text-red-700">{s.adr_count} reports ({s.serious_count} serious)</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {reportType === "annual" && annualData && (
        <div className="space-y-3">
          <h4 className="font-medium">Annual Pharmacovigilance Summary - {annualData.year}</h4>
          <div className="grid md:grid-cols-2 gap-4">
            <div className="border rounded-lg p-3">
              <h5 className="text-sm font-medium mb-2">Drug Quality Complaints by Type</h5>
              {annualData.complaint_summary.length === 0 ? (
                <p className="text-xs text-muted-foreground">No data</p>
              ) : (
                <div className="space-y-1">
                  {annualData.complaint_summary.map((c: any, i: number) => (
                    <div key={i} className="flex items-center justify-between text-xs">
                      <span>{COMPLAINT_TYPES[c.complaint_type] || c.complaint_type} ({c.status})</span>
                      <span className="font-bold">{c.count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="border rounded-lg p-3">
              <h5 className="text-sm font-medium mb-2">ADR Summary by Causality</h5>
              {annualData.adr_summary.length === 0 ? (
                <p className="text-xs text-muted-foreground">No data</p>
              ) : (
                <div className="space-y-1">
                  {annualData.adr_summary.map((a: any, i: number) => (
                    <div key={i} className="flex items-center justify-between text-xs">
                      <span className="capitalize">{a.naranjo_causality || 'unscored'} / {a.seriousness} / {(a.reaction_outcome || '').replace(/_/g, ' ')}</span>
                      <span className="font-bold">{a.count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="grid md:grid-cols-2 gap-4">
            <div className="border rounded-lg p-3">
              <h5 className="text-sm font-medium mb-2">Monthly Complaints</h5>
              <div className="flex items-end gap-1 h-[100px]">
                {Array.from({ length: 12 }, (_, i) => {
                  const d = annualData.monthly_complaints.find((m: any) => Number(m.month) === i + 1);
                  const count = d ? Number(d.count) : 0;
                  const maxC = Math.max(...annualData.monthly_complaints.map((m: any) => Number(m.count)), 1);
                  return (
                    <div key={i} className="flex-1 flex flex-col items-center gap-0.5">
                      <div className="w-full bg-red-200 rounded-t" style={{ height: `${(count / maxC) * 80}px`, minHeight: count > 0 ? '4px' : '0' }} />
                      <span className="text-[8px]">{['J','F','M','A','M','J','J','A','S','O','N','D'][i]}</span>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="border rounded-lg p-3">
              <h5 className="text-sm font-medium mb-2">Monthly ADR Reports</h5>
              <div className="flex items-end gap-1 h-[100px]">
                {Array.from({ length: 12 }, (_, i) => {
                  const d = annualData.monthly_adrs.find((m: any) => Number(m.month) === i + 1);
                  const count = d ? Number(d.count) : 0;
                  const maxC = Math.max(...annualData.monthly_adrs.map((m: any) => Number(m.count)), 1);
                  return (
                    <div key={i} className="flex-1 flex flex-col items-center gap-0.5">
                      <div className="w-full bg-blue-200 rounded-t" style={{ height: `${(count / maxC) * 80}px`, minHeight: count > 0 ? '4px' : '0' }} />
                      <span className="text-[8px]">{['J','F','M','A','M','J','J','A','S','O','N','D'][i]}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
