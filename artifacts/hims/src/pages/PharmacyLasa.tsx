import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { TallManText } from "@/components/TallManText";
import {
  Shield, Search, Plus, AlertTriangle, CheckCircle, Eye, Pencil,
  ToggleLeft, ToggleRight, BarChart3, FileText, Printer, ClipboardList,
  TrendingUp, XCircle, Download
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error(await r.text()); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };

type LasaTab = "pairs" | "incidents" | "trend" | "segregation" | "printable";

const RISK_COLORS: Record<string, string> = {
  high: "bg-red-100 text-red-700 border-red-200",
  medium: "bg-amber-100 text-amber-700 border-amber-200",
};

const TYPE_COLORS: Record<string, string> = {
  "look-alike": "bg-purple-100 text-purple-700",
  "sound-alike": "bg-blue-100 text-blue-700",
  "both": "bg-indigo-100 text-indigo-700",
};

const STATUS_COLORS: Record<string, string> = {
  reported: "bg-blue-100 text-blue-700",
  investigating: "bg-amber-100 text-amber-700",
  resolved: "bg-green-100 text-green-700",
  closed: "bg-gray-100 text-gray-600",
};

const INCIDENT_COLORS: Record<string, string> = {
  near_miss: "bg-amber-100 text-amber-700",
  error: "bg-red-100 text-red-700",
};

export default function PharmacyLasa() {
  const [tab, setTab] = useState<LasaTab>("pairs");
  const { toast } = useToast();
  const qc = useQueryClient();

  const seedMut = useMutation({
    mutationFn: () => apiPost("/pharmacy/lasa/seed", {}),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["lasa-pairs"] });
      toast({ title: data.message || "LASA pairs seeded" });
    },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const TABS: { id: LasaTab; label: string; icon: any }[] = [
    { id: "pairs", label: "LASA Pairs", icon: Shield },
    { id: "incidents", label: "Incident Reports", icon: ClipboardList },
    { id: "trend", label: "Monthly Trend", icon: TrendingUp },
    { id: "segregation", label: "Segregation Compliance", icon: BarChart3 },
    { id: "printable", label: "Printable List", icon: Printer },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold flex items-center gap-2">
            <Shield className="h-5 w-5 text-amber-600" />
            LASA Drug Safety Module
          </h3>
          <p className="text-xs text-muted-foreground">Look-Alike Sound-Alike drug management and safety</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => seedMut.mutate()} disabled={seedMut.isPending}>
          <Download className="h-4 w-4 mr-1" />
          {seedMut.isPending ? "Seeding..." : "Seed Standard LASA Pairs"}
        </Button>
      </div>

      <div className="flex gap-1 border-b overflow-x-auto">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-sm font-medium border-b-2 transition-all flex items-center gap-1.5 whitespace-nowrap ${tab === t.id ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>

      {tab === "pairs" && <LasaPairsTab />}
      {tab === "incidents" && <IncidentsTab />}
      {tab === "trend" && <MonthlyTrendTab />}
      {tab === "segregation" && <SegregationTab />}
      {tab === "printable" && <PrintableListTab />}
    </div>
  );
}

function LasaPairsTab() {
  const [search, setSearch] = useState("");
  const [riskFilter, setRiskFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [editPair, setEditPair] = useState<any>(null);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: pairs, isLoading } = useQuery({
    queryKey: ["lasa-pairs", search, riskFilter, typeFilter, showInactive],
    queryFn: () => apiFetch(`/pharmacy/lasa/pairs?search=${encodeURIComponent(search)}&activeOnly=${!showInactive}${riskFilter ? `&riskLevel=${riskFilter}` : ''}${typeFilter ? `&similarityType=${typeFilter}` : ''}`),
  });

  const toggleMut = useMutation({
    mutationFn: (id: number) => apiPatch(`/pharmacy/lasa/pairs/${id}/toggle`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["lasa-pairs"] }); toast({ title: "Pair toggled" }); },
  });

  const highCount = (pairs || []).filter((p: any) => p.risk_level === 'high').length;
  const mediumCount = (pairs || []).filter((p: any) => p.risk_level === 'medium').length;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-3">
        <div className="border rounded-lg p-3 bg-background text-center">
          <p className="text-2xl font-bold">{(pairs || []).length}</p>
          <p className="text-xs text-muted-foreground">Total LASA Pairs</p>
        </div>
        <div className="border-2 border-red-200 rounded-lg p-3 bg-red-50 text-center">
          <p className="text-2xl font-bold text-red-600">{highCount}</p>
          <p className="text-xs text-red-600 font-medium">High Risk</p>
        </div>
        <div className="border-2 border-amber-200 rounded-lg p-3 bg-amber-50 text-center">
          <p className="text-2xl font-bold text-amber-600">{mediumCount}</p>
          <p className="text-xs text-amber-600 font-medium">Medium Risk</p>
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8 h-8 text-sm" placeholder="Search drug names..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={riskFilter} onChange={e => setRiskFilter(e.target.value)}>
          <option value="">All Risk Levels</option>
          <option value="high">High Risk</option>
          <option value="medium">Medium Risk</option>
        </select>
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={typeFilter} onChange={e => setTypeFilter(e.target.value)}>
          <option value="">All Types</option>
          <option value="look-alike">Look-Alike</option>
          <option value="sound-alike">Sound-Alike</option>
          <option value="both">Both</option>
        </select>
        <Button variant="outline" size="sm" onClick={() => setShowInactive(!showInactive)}>
          {showInactive ? <ToggleRight className="h-4 w-4 mr-1" /> : <ToggleLeft className="h-4 w-4 mr-1" />}
          {showInactive ? "Showing All" : "Active Only"}
        </Button>
        <Button size="sm" onClick={() => setShowAdd(true)}>
          <Plus className="h-4 w-4 mr-1" />Add Pair
        </Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2.5 font-medium">Drug A (TALL MAN)</th>
              <th className="text-left p-2.5 font-medium">Drug B (TALL MAN)</th>
              <th className="text-center p-2.5 font-medium">Type</th>
              <th className="text-center p-2.5 font-medium">Risk</th>
              <th className="text-center p-2.5 font-medium">Source</th>
              <th className="text-center p-2.5 font-medium">Status</th>
              <th className="text-center p-2.5 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isLoading ? (
              <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : !pairs || pairs.length === 0 ? (
              <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">No LASA pairs found. Click "Seed Standard LASA Pairs" to populate.</td></tr>
            ) : (
              pairs.map((pair: any) => (
                <tr key={pair.id} className={`hover:bg-muted/30 ${!pair.is_active ? 'opacity-50' : ''}`}>
                  <td className="p-2.5">
                    <TallManText text={pair.drug_a_tallman} className="text-sm font-medium" />
                    <p className="text-xs text-muted-foreground">{pair.drug_a_name}</p>
                  </td>
                  <td className="p-2.5">
                    <TallManText text={pair.drug_b_tallman} className="text-sm font-medium" />
                    <p className="text-xs text-muted-foreground">{pair.drug_b_name}</p>
                  </td>
                  <td className="p-2.5 text-center">
                    <span className={`text-xs px-2 py-0.5 rounded ${TYPE_COLORS[pair.similarity_type] || ''}`}>
                      {pair.similarity_type}
                    </span>
                  </td>
                  <td className="p-2.5 text-center">
                    <span className={`text-xs px-2 py-0.5 rounded border font-semibold ${RISK_COLORS[pair.risk_level] || ''}`}>
                      {pair.risk_level.toUpperCase()}
                    </span>
                  </td>
                  <td className="p-2.5 text-center text-xs text-muted-foreground">{pair.source}</td>
                  <td className="p-2.5 text-center">
                    <span className={`text-xs px-2 py-0.5 rounded ${pair.is_active ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
                      {pair.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="p-2.5 text-center">
                    <div className="flex items-center justify-center gap-1">
                      <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => setEditPair(pair)} title="Edit">
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => toggleMut.mutate(pair.id)} title="Toggle active">
                        {pair.is_active ? <ToggleRight className="h-3.5 w-3.5 text-green-600" /> : <ToggleLeft className="h-3.5 w-3.5 text-gray-400" />}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {(showAdd || editPair) && (
        <LasaPairDialog
          pair={editPair}
          onClose={() => { setShowAdd(false); setEditPair(null); qc.invalidateQueries({ queryKey: ["lasa-pairs"] }); }}
        />
      )}
    </div>
  );
}

function LasaPairDialog({ pair, onClose }: { pair: any; onClose: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    drugAName: pair?.drug_a_name || "",
    drugBName: pair?.drug_b_name || "",
    drugATallman: pair?.drug_a_tallman || "",
    drugBTallman: pair?.drug_b_tallman || "",
    similarityType: pair?.similarity_type || "both",
    riskLevel: pair?.risk_level || "medium",
    source: pair?.source || "manual",
    notes: pair?.notes || "",
  });

  const saveMut = useMutation({
    mutationFn: (data: any) => pair ? apiPatch(`/pharmacy/lasa/pairs/${pair.id}`, data) : apiPost("/pharmacy/lasa/pairs", data),
    onSuccess: () => { toast({ title: pair ? "Pair updated" : "Pair created" }); onClose(); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const handleSave = () => {
    if (!form.drugAName || !form.drugBName || !form.drugATallman || !form.drugBTallman) {
      toast({ title: "All drug name fields are required", variant: "destructive" });
      return;
    }
    saveMut.mutate(form);
  };

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{pair ? "Edit LASA Pair" : "Add LASA Pair"}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Drug A Name</Label>
              <Input className="h-8 text-sm" value={form.drugAName} onChange={e => setForm({ ...form, drugAName: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs">Drug B Name</Label>
              <Input className="h-8 text-sm" value={form.drugBName} onChange={e => setForm({ ...form, drugBName: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Drug A TALL MAN (use **CAPS** for emphasis)</Label>
              <Input className="h-8 text-sm" value={form.drugATallman} onChange={e => setForm({ ...form, drugATallman: e.target.value })} />
              <div className="mt-1"><TallManText text={form.drugATallman} className="text-xs" /></div>
            </div>
            <div>
              <Label className="text-xs">Drug B TALL MAN (use **CAPS** for emphasis)</Label>
              <Input className="h-8 text-sm" value={form.drugBTallman} onChange={e => setForm({ ...form, drugBTallman: e.target.value })} />
              <div className="mt-1"><TallManText text={form.drugBTallman} className="text-xs" /></div>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Similarity Type</Label>
              <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={form.similarityType} onChange={e => setForm({ ...form, similarityType: e.target.value })}>
                <option value="look-alike">Look-Alike</option>
                <option value="sound-alike">Sound-Alike</option>
                <option value="both">Both</option>
              </select>
            </div>
            <div>
              <Label className="text-xs">Risk Level</Label>
              <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={form.riskLevel} onChange={e => setForm({ ...form, riskLevel: e.target.value })}>
                <option value="high">High</option>
                <option value="medium">Medium</option>
              </select>
            </div>
            <div>
              <Label className="text-xs">Source</Label>
              <Input className="h-8 text-sm" value={form.source} onChange={e => setForm({ ...form, source: e.target.value })} />
            </div>
          </div>
          <div>
            <Label className="text-xs">Notes</Label>
            <textarea className="w-full border rounded-md px-2 py-1.5 text-sm bg-background resize-none h-16" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSave} disabled={saveMut.isPending}>{saveMut.isPending ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function IncidentsTab() {
  const [showAdd, setShowAdd] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: incidents, isLoading } = useQuery({
    queryKey: ["lasa-incidents", statusFilter, typeFilter],
    queryFn: () => apiFetch(`/pharmacy/lasa/incidents?${statusFilter ? `status=${statusFilter}` : ''}${typeFilter ? `&incidentType=${typeFilter}` : ''}`),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/lasa/incidents/${id}`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["lasa-incidents"] }); toast({ title: "Incident updated" }); },
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={typeFilter} onChange={e => setTypeFilter(e.target.value)}>
            <option value="">All Types</option>
            <option value="near_miss">Near Miss</option>
            <option value="error">Error</option>
          </select>
          <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
            <option value="">All Status</option>
            <option value="reported">Reported</option>
            <option value="investigating">Investigating</option>
            <option value="resolved">Resolved</option>
            <option value="closed">Closed</option>
          </select>
        </div>
        <Button size="sm" onClick={() => setShowAdd(true)}>
          <Plus className="h-4 w-4 mr-1" />Report Incident
        </Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2.5 font-medium">Date</th>
              <th className="text-center p-2.5 font-medium">Type</th>
              <th className="text-left p-2.5 font-medium">Intended Drug</th>
              <th className="text-left p-2.5 font-medium">Picked Drug</th>
              <th className="text-center p-2.5 font-medium">Stage Caught</th>
              <th className="text-left p-2.5 font-medium">Reported By</th>
              <th className="text-center p-2.5 font-medium">Severity</th>
              <th className="text-center p-2.5 font-medium">Status</th>
              <th className="text-center p-2.5 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isLoading ? (
              <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : !incidents || incidents.length === 0 ? (
              <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">No incidents reported</td></tr>
            ) : (
              incidents.map((inc: any) => (
                <tr key={inc.id} className="hover:bg-muted/30">
                  <td className="p-2.5 text-xs">{new Date(inc.incident_date).toLocaleDateString()}</td>
                  <td className="p-2.5 text-center">
                    <span className={`text-xs px-2 py-0.5 rounded ${INCIDENT_COLORS[inc.incident_type] || ''}`}>
                      {inc.incident_type === 'near_miss' ? 'Near Miss' : 'Error'}
                    </span>
                  </td>
                  <td className="p-2.5 font-medium">{inc.intended_drug_name}</td>
                  <td className="p-2.5 font-medium">{inc.picked_drug_name}</td>
                  <td className="p-2.5 text-center text-xs">{inc.stage_caught?.replace(/_/g, ' ')}</td>
                  <td className="p-2.5 text-xs">{inc.reported_by}</td>
                  <td className="p-2.5 text-center">
                    <span className={`text-xs px-2 py-0.5 rounded ${inc.patient_harmed ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                      {inc.severity || 'none'}
                    </span>
                  </td>
                  <td className="p-2.5 text-center">
                    <span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[inc.status] || ''}`}>
                      {inc.status}
                    </span>
                  </td>
                  <td className="p-2.5 text-center">
                    <select className="border rounded text-xs px-1 py-0.5 bg-background"
                      value={inc.status}
                      onChange={e => updateMut.mutate({ id: inc.id, data: { status: e.target.value } })}>
                      <option value="reported">Reported</option>
                      <option value="investigating">Investigating</option>
                      <option value="resolved">Resolved</option>
                      <option value="closed">Closed</option>
                    </select>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {showAdd && <IncidentReportDialog onClose={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["lasa-incidents"] }); }} />}
    </div>
  );
}

function IncidentReportDialog({ onClose }: { onClose: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    incidentType: "near_miss" as "near_miss" | "error",
    intendedDrugName: "",
    pickedDrugName: "",
    stageCaught: "dispensing" as "ordering" | "picking" | "dispensing" | "administration" | "patient_report",
    reportedBy: "",
    patientHarmed: false,
    severity: "none" as "none" | "minor" | "moderate" | "major" | "catastrophic",
    rootCause: "",
    correctiveAction: "",
    incidentDate: new Date().toISOString().split('T')[0],
  });

  const saveMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/lasa/incidents", data),
    onSuccess: () => { toast({ title: "Incident reported" }); onClose(); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Report LASA Incident</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Incident Type</Label>
              <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={form.incidentType} onChange={e => setForm({ ...form, incidentType: e.target.value as any })}>
                <option value="near_miss">Near Miss</option>
                <option value="error">Error</option>
              </select>
            </div>
            <div>
              <Label className="text-xs">Incident Date</Label>
              <Input type="date" className="h-8 text-sm" value={form.incidentDate} onChange={e => setForm({ ...form, incidentDate: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Intended Drug</Label>
              <Input className="h-8 text-sm" value={form.intendedDrugName} onChange={e => setForm({ ...form, intendedDrugName: e.target.value })} placeholder="Drug that was meant to be picked" />
            </div>
            <div>
              <Label className="text-xs">Picked Drug</Label>
              <Input className="h-8 text-sm" value={form.pickedDrugName} onChange={e => setForm({ ...form, pickedDrugName: e.target.value })} placeholder="Drug that was actually picked" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Stage Caught</Label>
              <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={form.stageCaught} onChange={e => setForm({ ...form, stageCaught: e.target.value as any })}>
                <option value="ordering">Ordering</option>
                <option value="picking">Picking</option>
                <option value="dispensing">Dispensing</option>
                <option value="administration">Administration</option>
                <option value="patient_report">Patient Report</option>
              </select>
            </div>
            <div>
              <Label className="text-xs">Reported By</Label>
              <Input className="h-8 text-sm" value={form.reportedBy} onChange={e => setForm({ ...form, reportedBy: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex items-center gap-2">
              <input type="checkbox" checked={form.patientHarmed} onChange={e => setForm({ ...form, patientHarmed: e.target.checked })} />
              <Label className="text-xs">Patient Harmed</Label>
            </div>
            <div>
              <Label className="text-xs">Severity</Label>
              <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={form.severity} onChange={e => setForm({ ...form, severity: e.target.value as any })}>
                <option value="none">None</option>
                <option value="minor">Minor</option>
                <option value="moderate">Moderate</option>
                <option value="major">Major</option>
                <option value="catastrophic">Catastrophic</option>
              </select>
            </div>
          </div>
          <div>
            <Label className="text-xs">Root Cause</Label>
            <textarea className="w-full border rounded-md px-2 py-1.5 text-sm bg-background resize-none h-16" value={form.rootCause} onChange={e => setForm({ ...form, rootCause: e.target.value })} />
          </div>
          <div>
            <Label className="text-xs">Corrective Action</Label>
            <textarea className="w-full border rounded-md px-2 py-1.5 text-sm bg-background resize-none h-16" value={form.correctiveAction} onChange={e => setForm({ ...form, correctiveAction: e.target.value })} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => saveMut.mutate(form)} disabled={saveMut.isPending || !form.intendedDrugName || !form.pickedDrugName || !form.reportedBy}>
            {saveMut.isPending ? "Submitting..." : "Submit Report"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MonthlyTrendTab() {
  const { data: trend, isLoading } = useQuery({
    queryKey: ["lasa-trend"],
    queryFn: () => apiFetch("/pharmacy/lasa/incidents/monthly-trend?months=12"),
  });

  if (isLoading) return <p className="text-center text-muted-foreground py-8">Loading...</p>;
  const rows = trend || [];
  const maxVal = Math.max(1, ...rows.map((r: any) => parseInt(r.total_incidents)));

  return (
    <div className="space-y-4">
      <h4 className="font-semibold text-sm">LASA Incident Monthly Trend (Last 12 Months)</h4>

      {rows.length === 0 ? (
        <div className="text-center py-8 text-muted-foreground border rounded-lg">
          <BarChart3 className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p className="text-sm">No incident data available yet</p>
        </div>
      ) : (
        <>
          <div className="border rounded-lg p-4">
            <p className="text-xs text-muted-foreground mb-3">Incidents per Month</p>
            <div className="flex items-end gap-2 h-40">
              {rows.slice().reverse().map((r: any, i: number) => {
                const h = (parseInt(r.total_incidents) / maxVal) * 100;
                const nearMiss = parseInt(r.near_misses);
                const errors = parseInt(r.errors);
                return (
                  <div key={i} className="flex-1 flex flex-col items-center gap-1 group relative">
                    <div className="w-full flex flex-col items-stretch" style={{ height: `${Math.max(4, h)}%` }}>
                      {errors > 0 && <div className="bg-red-500 rounded-t flex-shrink-0" style={{ height: `${(errors / (nearMiss + errors)) * 100}%`, minHeight: '2px' }} />}
                      {nearMiss > 0 && <div className="bg-amber-500 flex-grow rounded-b" />}
                    </div>
                    <span className="text-[9px] text-muted-foreground">{r.month}/{String(r.year).slice(2)}</span>
                    <div className="hidden group-hover:block absolute bottom-full left-1/2 -translate-x-1/2 bg-foreground text-background text-[9px] px-2 py-1 rounded z-10 mb-1 whitespace-nowrap">
                      {r.total_incidents} total | {r.near_misses} near-miss | {r.errors} errors
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex gap-3 mt-2 text-[10px]">
              <div className="flex items-center gap-1"><div className="w-2 h-2 bg-amber-500 rounded" />Near Misses</div>
              <div className="flex items-center gap-1"><div className="w-2 h-2 bg-red-500 rounded" />Errors</div>
            </div>
          </div>

          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className="text-left p-2.5 font-medium">Month</th>
                  <th className="text-right p-2.5 font-medium">Total</th>
                  <th className="text-right p-2.5 font-medium">Near Misses</th>
                  <th className="text-right p-2.5 font-medium">Errors</th>
                  <th className="text-right p-2.5 font-medium">Patient Harmed</th>
                  <th className="text-right p-2.5 font-medium">Caught at Ordering</th>
                  <th className="text-right p-2.5 font-medium">Caught at Picking</th>
                  <th className="text-right p-2.5 font-medium">Caught at Dispensing</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r: any, i: number) => (
                  <tr key={i} className="hover:bg-muted/30">
                    <td className="p-2.5 font-medium">{new Date(r.year, r.month - 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}</td>
                    <td className="p-2.5 text-right font-bold">{r.total_incidents}</td>
                    <td className="p-2.5 text-right">{r.near_misses}</td>
                    <td className="p-2.5 text-right text-red-600 font-medium">{r.errors}</td>
                    <td className="p-2.5 text-right">{r.patient_harmed_count}</td>
                    <td className="p-2.5 text-right">{r.caught_ordering}</td>
                    <td className="p-2.5 text-right">{r.caught_picking}</td>
                    <td className="p-2.5 text-right">{r.caught_dispensing}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function SegregationTab() {
  const { data, isLoading } = useQuery({
    queryKey: ["lasa-segregation"],
    queryFn: () => apiFetch("/pharmacy/lasa/segregation-compliance"),
  });

  if (isLoading) return <p className="text-center text-muted-foreground py-8">Loading...</p>;

  return (
    <div className="space-y-4">
      <h4 className="font-semibold text-sm">LASA Rack Segregation Compliance Report</h4>

      {data && (
        <div className="grid grid-cols-3 gap-3">
          <div className="border rounded-lg p-3 bg-background text-center">
            <p className="text-2xl font-bold">{data.totalPairsChecked}</p>
            <p className="text-xs text-muted-foreground">Pairs Checked</p>
          </div>
          <div className="border-2 border-green-200 rounded-lg p-3 bg-green-50 text-center">
            <p className="text-2xl font-bold text-green-600">{data.compliantCount}</p>
            <p className="text-xs text-green-600 font-medium">Compliant</p>
          </div>
          <div className="border-2 border-red-200 rounded-lg p-3 bg-red-50 text-center">
            <p className="text-2xl font-bold text-red-600">{data.nonCompliantCount}</p>
            <p className="text-xs text-red-600 font-medium">Non-Compliant</p>
          </div>
        </div>
      )}

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2.5 font-medium">Drug A</th>
              <th className="text-left p-2.5 font-medium">Location A</th>
              <th className="text-left p-2.5 font-medium">Drug B</th>
              <th className="text-left p-2.5 font-medium">Location B</th>
              <th className="text-center p-2.5 font-medium">Shelf Gap</th>
              <th className="text-center p-2.5 font-medium">Risk</th>
              <th className="text-center p-2.5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {!data || !data.pairs || data.pairs.length === 0 ? (
              <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">No LASA pairs with rack locations found</td></tr>
            ) : (
              data.pairs.map((p: any, i: number) => (
                <tr key={i} className={`hover:bg-muted/30 ${p.compliance_status === 'non_compliant' ? 'bg-red-50' : ''}`}>
                  <td className="p-2.5">
                    <TallManText text={p.drug_a_tallman} className="text-sm font-medium" />
                  </td>
                  <td className="p-2.5 font-mono text-xs">{p.drug_a_rack}-{p.drug_a_shelf}-{p.drug_a_bin}</td>
                  <td className="p-2.5">
                    <TallManText text={p.drug_b_tallman} className="text-sm font-medium" />
                  </td>
                  <td className="p-2.5 font-mono text-xs">{p.drug_b_rack}-{p.drug_b_shelf}-{p.drug_b_bin}</td>
                  <td className="p-2.5 text-center font-bold">{p.shelf_gap}</td>
                  <td className="p-2.5 text-center">
                    <span className={`text-xs px-2 py-0.5 rounded border font-semibold ${RISK_COLORS[p.risk_level] || ''}`}>
                      {p.risk_level?.toUpperCase()}
                    </span>
                  </td>
                  <td className="p-2.5 text-center">
                    <span className={`text-xs px-2 py-0.5 rounded font-medium ${p.compliance_status === 'non_compliant' ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                      {p.compliance_status === 'non_compliant' ? 'NON-COMPLIANT' : 'COMPLIANT'}
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PrintableListTab() {
  const { data: pairs, isLoading } = useQuery({
    queryKey: ["lasa-printable"],
    queryFn: () => apiFetch("/pharmacy/lasa/printable-list"),
  });

  if (isLoading) return <p className="text-center text-muted-foreground py-8">Loading...</p>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h4 className="font-semibold text-sm">Printable LASA Drug List</h4>
        <Button size="sm" variant="outline" onClick={() => window.print()}>
          <Printer className="h-4 w-4 mr-1" />Print List
        </Button>
      </div>

      <div className="border rounded-lg p-6 bg-white print:border-none print:p-0" id="lasa-print-area">
        <div className="text-center mb-4 print:mb-6">
          <h2 className="text-xl font-bold">LASA Drug List</h2>
          <p className="text-sm text-muted-foreground">Look-Alike Sound-Alike Drugs - For Display at Pharmacy Counter</p>
          <p className="text-xs text-muted-foreground mt-1">Generated: {new Date().toLocaleDateString()}</p>
        </div>

        <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded text-sm">
          <AlertTriangle className="h-4 w-4 inline mr-1 text-amber-600" />
          <strong>WARNING:</strong> These drug pairs can be easily confused. Always verify drug name, strength, and dosage form before dispensing. TALL MAN letters highlight the distinguishing portions.
        </div>

        <div className="space-y-1">
          <div className="mb-3">
            <h3 className="font-bold text-red-700 text-sm border-b border-red-200 pb-1 mb-2">HIGH RISK PAIRS</h3>
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-red-50">
                  <th className="text-left p-2 font-medium">Drug A</th>
                  <th className="text-left p-2 font-medium">Drug B</th>
                  <th className="text-center p-2 font-medium">Type</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(pairs || []).filter((p: any) => p.risk_level === 'high').map((p: any, i: number) => (
                  <tr key={i}>
                    <td className="p-2"><TallManText text={p.drug_a_tallman} className="font-medium" /></td>
                    <td className="p-2"><TallManText text={p.drug_b_tallman} className="font-medium" /></td>
                    <td className="p-2 text-center text-xs">{p.similarity_type}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <h3 className="font-bold text-amber-700 text-sm border-b border-amber-200 pb-1 mb-2">MEDIUM RISK PAIRS</h3>
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-amber-50">
                  <th className="text-left p-2 font-medium">Drug A</th>
                  <th className="text-left p-2 font-medium">Drug B</th>
                  <th className="text-center p-2 font-medium">Type</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(pairs || []).filter((p: any) => p.risk_level === 'medium').map((p: any, i: number) => (
                  <tr key={i}>
                    <td className="p-2"><TallManText text={p.drug_a_tallman} className="font-medium" /></td>
                    <td className="p-2"><TallManText text={p.drug_b_tallman} className="font-medium" /></td>
                    <td className="p-2 text-center text-xs">{p.similarity_type}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
