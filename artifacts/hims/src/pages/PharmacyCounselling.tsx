import { authFetch } from "@/lib/authFetch";
import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  MessageSquare, Star, Bell, UserCheck, ClipboardCheck, Plus,
  Phone, Search, AlertTriangle, Clock, RefreshCw, XCircle,
  CheckCircle, ChevronDown, ChevronRight, TrendingUp, Users
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error(await r.text()); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };

type CounselTab = "sessions" | "reminders" | "adherence" | "feedback";

function ErrorPanel({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div className="border border-red-200 bg-red-50 rounded-lg p-6 text-center">
      <AlertTriangle className="h-6 w-6 text-red-500 mx-auto mb-2" />
      <p className="text-sm text-red-700 font-medium">{message || "Failed to load data"}</p>
      {onRetry && <Button variant="outline" size="sm" className="mt-3" onClick={onRetry}><RefreshCw className="h-3 w-3 mr-1" />Retry</Button>}
    </div>
  );
}

const safeJsonArray = (val: any): any[] => {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') { try { const p = JSON.parse(val); return Array.isArray(p) ? p : []; } catch { return []; } }
  return [];
};

const UNDERSTANDING_COLORS: Record<string, string> = {
  good: "bg-green-100 text-green-700",
  partial: "bg-amber-100 text-amber-700",
  poor: "bg-red-100 text-red-700",
};

const CHANNEL_COLORS: Record<string, string> = {
  sms: "bg-blue-100 text-blue-700",
  whatsapp: "bg-green-100 text-green-700",
  app_push: "bg-purple-100 text-purple-700",
};

export default function PharmacyCounselling() {
  const [tab, setTab] = useState<CounselTab>("sessions");

  const { data: stats } = useQuery({
    queryKey: ["counsel-stats"],
    queryFn: () => apiFetch("/pharmacy/counselling/stats"),
  });

  const TABS: { id: CounselTab; label: string; icon: any }[] = [
    { id: "sessions", label: "Counselling", icon: ClipboardCheck },
    { id: "reminders", label: "Reminders", icon: Bell },
    { id: "adherence", label: "Adherence", icon: TrendingUp },
    { id: "feedback", label: "Feedback", icon: Star },
  ];

  return (
    <div className="space-y-4">
      {stats && (
        <div className="grid grid-cols-5 gap-3">
          <div className="border rounded-lg p-3 bg-background">
            <div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">Sessions (30d)</p><ClipboardCheck className="h-4 w-4 text-muted-foreground" /></div>
            <p className="text-lg font-bold mt-1">{stats.sessions_30d}</p>
            <p className="text-[11px] text-muted-foreground">{stats.total_sessions} total</p>
          </div>
          <div className="border rounded-lg p-3 bg-background">
            <div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">Follow-ups Due</p><Clock className="h-4 w-4 text-amber-500" /></div>
            <p className="text-lg font-bold mt-1 text-amber-600">{stats.pending_followups}</p>
            <p className="text-[11px] text-muted-foreground">{stats.poor_understanding} poor understanding</p>
          </div>
          <div className="border rounded-lg p-3 bg-background">
            <div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">Active Reminders</p><Bell className="h-4 w-4 text-blue-500" /></div>
            <p className="text-lg font-bold mt-1">{stats.active_reminders}</p>
            <p className="text-[11px] text-muted-foreground">{stats.patients_with_reminders} patients</p>
          </div>
          <div className="border rounded-lg p-3 bg-background">
            <div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">Avg Rating</p><Star className="h-4 w-4 text-yellow-500" /></div>
            <p className="text-lg font-bold mt-1">{stats.avg_rating || '-'} / 5</p>
            <p className="text-[11px] text-muted-foreground">{stats.total_feedback} reviews</p>
          </div>
          <div className="border rounded-lg p-3 bg-background">
            <div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">Negative (1-2)</p><AlertTriangle className="h-4 w-4 text-red-500" /></div>
            <p className="text-lg font-bold mt-1 text-red-600">{stats.negative_feedback}</p>
            <p className="text-[11px] text-muted-foreground">{stats.feedback_7d} this week</p>
          </div>
        </div>
      )}

      <div className="flex gap-1 border-b overflow-x-auto">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-sm font-medium border-b-2 transition-all flex items-center gap-1.5 whitespace-nowrap ${tab === t.id ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>

      {tab === "sessions" && <SessionsTab />}
      {tab === "reminders" && <RemindersTab />}
      {tab === "adherence" && <AdherenceTab />}
      {tab === "feedback" && <FeedbackTab />}
    </div>
  );
}

// ===================== COUNSELLING SESSIONS =====================

function SessionsTab() {
  const [filter, setFilter] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [viewSession, setViewSession] = useState<any>(null);
  const qc = useQueryClient();

  const { data: sessions, isLoading, isError, refetch } = useQuery({
    queryKey: ["counsel-sessions", filter],
    queryFn: () => apiFetch(`/pharmacy/counselling/sessions?${filter ? `understanding=${filter}` : ''}`),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="">All Levels</option>
            <option value="good">Good Understanding</option>
            <option value="partial">Partial Understanding</option>
            <option value="poor">Poor Understanding</option>
          </select>
        </div>
        <Button size="sm" onClick={() => setShowCreate(true)} data-testid="btn-new-session"><Plus className="h-4 w-4 mr-1" />New Session</Button>
      </div>

      {isError ? <ErrorPanel message="Failed to load sessions" onRetry={() => refetch()} /> : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2.5 font-medium">Patient</th>
                <th className="text-left p-2.5 font-medium">Drugs Counselled</th>
                <th className="text-center p-2.5 font-medium">Understanding</th>
                <th className="text-center p-2.5 font-medium">Language</th>
                <th className="text-center p-2.5 font-medium">Duration</th>
                <th className="text-center p-2.5 font-medium">Follow-up</th>
                <th className="text-left p-2.5 font-medium">Date</th>
                <th className="text-center p-2.5 font-medium w-16"></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {isLoading ? (
                <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
              ) : !sessions || sessions.length === 0 ? (
                <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">No counselling sessions found</td></tr>
              ) : (
                sessions.map((s: any) => {
                  const drugs = safeJsonArray(s.drugs_counselled);
                  return (
                    <tr key={s.id} className="hover:bg-muted/30">
                      <td className="p-2.5"><p className="font-medium">{s.patient_name || `Patient #${s.patient_id}`}</p></td>
                      <td className="p-2.5">
                        <div className="flex flex-wrap gap-1">
                          {drugs.slice(0, 2).map((d: any, i: number) => (
                            <span key={i} className="text-xs bg-muted px-1.5 py-0.5 rounded">{d.drug_name}</span>
                          ))}
                          {drugs.length > 2 && <span className="text-xs text-muted-foreground">+{drugs.length - 2} more</span>}
                        </div>
                      </td>
                      <td className="p-2.5 text-center">
                        <span className={`text-xs px-2 py-0.5 rounded font-medium ${UNDERSTANDING_COLORS[s.patient_understanding_level]}`}>
                          {s.patient_understanding_level}
                        </span>
                      </td>
                      <td className="p-2.5 text-center text-xs">{s.language_used}</td>
                      <td className="p-2.5 text-center text-xs">{s.duration_minutes} min</td>
                      <td className="p-2.5 text-center">
                        {s.follow_up_required ? (
                          <span className="text-xs bg-amber-100 text-amber-700 px-2 py-0.5 rounded">
                            {s.follow_up_date ? new Date(s.follow_up_date).toLocaleDateString() : 'Required'}
                          </span>
                        ) : <span className="text-xs text-muted-foreground">-</span>}
                      </td>
                      <td className="p-2.5 text-xs">{new Date(s.counselling_date).toLocaleDateString()}</td>
                      <td className="p-2.5 text-center">
                        <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setViewSession(s)}>
                          <ChevronRight className="h-3.5 w-3.5" />
                        </Button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>New Counselling Session</DialogTitle></DialogHeader>
          <CreateSessionForm onDone={() => { setShowCreate(false); qc.invalidateQueries({ queryKey: ["counsel-sessions"] }); qc.invalidateQueries({ queryKey: ["counsel-stats"] }); }} />
        </DialogContent>
      </Dialog>

      <Dialog open={!!viewSession} onOpenChange={() => setViewSession(null)}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Session Details</DialogTitle></DialogHeader>
          {viewSession && <SessionDetail session={viewSession} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SessionDetail({ session }: { session: any }) {
  const drugs = safeJsonArray(session.drugs_counselled);
  return (
    <div className="space-y-4 pt-2">
      <div className="grid grid-cols-2 gap-3 text-sm">
        <div><p className="text-xs text-muted-foreground">Patient</p><p className="font-medium">{session.patient_name || `Patient #${session.patient_id}`}</p></div>
        <div><p className="text-xs text-muted-foreground">Date</p><p>{new Date(session.counselling_date).toLocaleString()}</p></div>
        <div><p className="text-xs text-muted-foreground">Language</p><p>{session.language_used}</p></div>
        <div><p className="text-xs text-muted-foreground">Duration</p><p>{session.duration_minutes} minutes</p></div>
        <div>
          <p className="text-xs text-muted-foreground">Understanding</p>
          <span className={`text-xs px-2 py-0.5 rounded font-medium ${UNDERSTANDING_COLORS[session.patient_understanding_level]}`}>{session.patient_understanding_level}</span>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Follow-up</p>
          <p>{session.follow_up_required ? (session.follow_up_date ? new Date(session.follow_up_date).toLocaleDateString() : 'Required') : 'Not required'}</p>
        </div>
      </div>

      <div>
        <p className="text-xs font-semibold text-muted-foreground mb-2">DRUGS COUNSELLED</p>
        <div className="space-y-2">
          {drugs.map((d: any, i: number) => (
            <div key={i} className="border rounded-lg p-3">
              <p className="font-medium text-sm mb-1.5">{d.drug_name}</p>
              <div className="space-y-1">
                {(d.points_covered || []).map((p: string, pi: number) => (
                  <div key={pi} className="flex items-start gap-1.5 text-xs text-muted-foreground">
                    <CheckCircle className="h-3 w-3 text-green-500 mt-0.5 flex-shrink-0" />
                    <span>{p}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {session.notes && (
        <div><p className="text-xs font-semibold text-muted-foreground mb-1">NOTES</p><p className="text-sm bg-muted/30 rounded p-2">{session.notes}</p></div>
      )}
    </div>
  );
}

function CreateSessionForm({ onDone }: { onDone: () => void }) {
  const [patientSearch, setPatientSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [language, setLanguage] = useState("English");
  const [duration, setDuration] = useState(10);
  const [understanding, setUnderstanding] = useState<"good" | "partial" | "poor">("good");
  const [followUp, setFollowUp] = useState(false);
  const [followUpDate, setFollowUpDate] = useState("");
  const [notes, setNotes] = useState("");
  const [drugs, setDrugs] = useState<any[]>([]);
  const [drugSearch, setDrugSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("");
  const { toast } = useToast();

  const { data: patients } = useQuery({
    queryKey: ["counsel-patient-search", patientSearch],
    queryFn: () => apiFetch(`/pharmacy/patients?search=${encodeURIComponent(patientSearch)}`),
    enabled: patientSearch.length >= 2,
  });

  const { data: drugResults } = useQuery({
    queryKey: ["counsel-drug-search", drugSearch],
    queryFn: () => apiFetch(`/pharmacy/pos/drug-search?q=${encodeURIComponent(drugSearch)}`),
    enabled: drugSearch.length >= 2,
  });

  const { data: checklists } = useQuery({
    queryKey: ["counsel-checklists"],
    queryFn: () => apiFetch("/pharmacy/counselling/checklists"),
  });

  const addDrug = (drug: any) => {
    if (drugs.some(d => d.drug_id === drug.id)) return;
    const cat = guessDrugCategory(drug);
    const defaultPoints = checklists && checklists[cat] ? [...checklists[cat]] : (checklists?.general || ["Take as directed"]);
    setDrugs([...drugs, { drug_id: drug.id, drug_name: `${drug.brand_name} ${drug.strength || ''}`.trim(), category: cat, points_covered: defaultPoints }]);
    setDrugSearch("");
  };

  const guessDrugCategory = (drug: any): string => {
    const name = ((drug.brand_name || '') + ' ' + (drug.generic_name || '')).toLowerCase();
    if (drug.dosage_form === 'inhaler') return 'inhalers';
    if (name.includes('insulin') || name.includes('glargine')) return 'insulin';
    if (name.includes('warfarin') || name.includes('heparin') || name.includes('rivaroxaban')) return 'anticoagulants';
    if (name.includes('prednisolone') || name.includes('dexamethasone') || name.includes('methylprednisolone')) return 'steroids';
    if (name.includes('amoxicillin') || name.includes('azithromycin') || name.includes('ciprofloxacin') || name.includes('cephalexin') || name.includes('doxycycline')) return 'antibiotics';
    if (name.includes('metformin') || name.includes('glimepiride') || name.includes('sitagliptin')) return 'antidiabetics';
    if (name.includes('amlodipine') || name.includes('losartan') || name.includes('enalapril') || name.includes('telmisartan')) return 'antihypertensives';
    if (name.includes('atorvastatin') || name.includes('aspirin') || name.includes('clopidogrel')) return 'cardiac';
    if (name.includes('paracetamol') || name.includes('ibuprofen') || name.includes('diclofenac')) return 'analgesics';
    return 'general';
  };

  const togglePoint = (drugIdx: number, point: string) => {
    const updated = [...drugs];
    const pts = updated[drugIdx].points_covered;
    if (pts.includes(point)) updated[drugIdx].points_covered = pts.filter((p: string) => p !== point);
    else updated[drugIdx].points_covered = [...pts, point];
    setDrugs(updated);
  };

  const createSession = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/counselling/sessions", data),
    onSuccess: () => { toast({ title: "Counselling session recorded" }); onDone(); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4 pt-2">
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label className="text-xs">Patient</Label>
          {selectedPatient ? (
            <div className="flex items-center gap-2 border rounded-md px-2 py-1.5">
              <p className="text-sm flex-1">{selectedPatient.name}</p>
              <button onClick={() => setSelectedPatient(null)}><XCircle className="h-3.5 w-3.5 text-muted-foreground" /></button>
            </div>
          ) : (
            <div className="relative">
              <Input className="h-8 text-sm" placeholder="Search patient..." value={patientSearch} onChange={e => setPatientSearch(e.target.value)} data-testid="input-patient-search" />
              {patientSearch.length >= 2 && patients && patients.length > 0 && (
                <div className="absolute top-9 left-0 right-0 border rounded bg-background shadow-lg z-10 max-h-28 overflow-y-auto">
                  {patients.map((p: any) => (
                    <button key={p.id} className="w-full text-left px-2 py-1 hover:bg-muted text-xs" onClick={() => { setSelectedPatient(p); setPatientSearch(""); }}>
                      {p.name} {p.phone ? `| ${p.phone}` : ''}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Language</Label>
          <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={language} onChange={e => setLanguage(e.target.value)} data-testid="select-language">
            <option>English</option><option>Telugu</option><option>Hindi</option><option>Tamil</option><option>Kannada</option><option>Marathi</option><option>Bengali</option><option>Urdu</option>
          </select>
        </div>
      </div>

      <div>
        <Label className="text-xs mb-1.5 block">Add Drugs to Counsel</Label>
        <div className="relative">
          <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8 h-8 text-sm" placeholder="Search drug..." value={drugSearch} onChange={e => setDrugSearch(e.target.value)} />
        </div>
        {drugSearch.length >= 2 && drugResults && drugResults.length > 0 && (
          <div className="border rounded-lg bg-background shadow mt-1 max-h-28 overflow-y-auto">
            {drugResults.map((d: any) => (
              <button key={d.id} className="w-full text-left px-3 py-1.5 hover:bg-muted/50 border-b last:border-0 text-xs" onClick={() => addDrug(d)}>
                {d.brand_name} ({d.generic_name}) {d.strength}
              </button>
            ))}
          </div>
        )}
      </div>

      {drugs.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-muted-foreground">COUNSELLING CHECKLIST</p>
          {drugs.map((drug, idx) => (
            <DrugChecklistCard key={idx} drug={drug} checklists={checklists || {}} onToggle={(pt) => togglePoint(idx, pt)} onRemove={() => setDrugs(drugs.filter((_, i) => i !== idx))} />
          ))}
        </div>
      )}

      <div className="grid grid-cols-3 gap-3">
        <div className="space-y-1.5">
          <Label className="text-xs">Understanding Level</Label>
          <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={understanding} onChange={e => setUnderstanding(e.target.value as any)} data-testid="select-understanding">
            <option value="good">Good</option><option value="partial">Partial</option><option value="poor">Poor</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Duration (min)</Label>
          <Input className="h-8 text-sm" type="number" min={1} value={duration} onChange={e => setDuration(parseInt(e.target.value) || 0)} />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Follow-up</Label>
          <div className="flex items-center gap-2">
            <input type="checkbox" checked={followUp} onChange={e => setFollowUp(e.target.checked)} className="rounded" />
            {followUp && <Input className="h-8 text-xs flex-1" type="date" value={followUpDate} onChange={e => setFollowUpDate(e.target.value)} />}
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs">Notes</Label>
        <textarea className="w-full border rounded-md px-2 py-1.5 text-sm min-h-[50px] resize-none bg-background" value={notes} onChange={e => setNotes(e.target.value)} data-testid="input-notes" />
      </div>

      <Button className="w-full" disabled={drugs.length === 0 || createSession.isPending} data-testid="btn-save-session"
        onClick={() => createSession.mutate({
          patient_id: selectedPatient?.id, drugs_counselled: drugs.map(d => ({ drug_id: d.drug_id, drug_name: d.drug_name, points_covered: d.points_covered })),
          patient_understanding_level: understanding, language_used: language, follow_up_required: followUp,
          follow_up_date: followUp && followUpDate ? followUpDate : undefined, notes: notes || undefined, duration_minutes: duration,
        })}>
        {createSession.isPending ? "Saving..." : `Record Session (${drugs.length} drugs)`}
      </Button>
    </div>
  );
}

function DrugChecklistCard({ drug, checklists, onToggle, onRemove }: { drug: any; checklists: Record<string, string[]>; onToggle: (pt: string) => void; onRemove: () => void }) {
  const [expanded, setExpanded] = useState(true);
  const allPoints = checklists[drug.category] || checklists.general || [];

  return (
    <div className="border rounded-lg">
      <div className="flex items-center px-3 py-2 cursor-pointer" onClick={() => setExpanded(!expanded)}>
        {expanded ? <ChevronDown className="h-4 w-4 mr-1.5" /> : <ChevronRight className="h-4 w-4 mr-1.5" />}
        <p className="text-sm font-medium flex-1">{drug.drug_name}</p>
        <span className="text-[10px] bg-muted px-1.5 py-0.5 rounded mr-2">{drug.category}</span>
        <span className="text-xs text-muted-foreground mr-2">{drug.points_covered.length}/{allPoints.length}</span>
        <button onClick={(e) => { e.stopPropagation(); onRemove(); }}><XCircle className="h-3.5 w-3.5 text-red-400" /></button>
      </div>
      {expanded && (
        <div className="px-3 pb-2 space-y-1 border-t pt-2">
          {allPoints.map((pt, i) => (
            <label key={i} className="flex items-start gap-2 text-xs cursor-pointer hover:bg-muted/30 rounded px-1 py-0.5">
              <input type="checkbox" checked={drug.points_covered.includes(pt)} onChange={() => onToggle(pt)} className="mt-0.5 rounded" />
              <span className={drug.points_covered.includes(pt) ? '' : 'text-muted-foreground'}>{pt}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

// ===================== MEDICATION REMINDERS =====================

function RemindersTab() {
  const [showCreate, setShowCreate] = useState(false);
  const [activeFilter, setActiveFilter] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: reminders, isLoading, isError, refetch } = useQuery({
    queryKey: ["counsel-reminders", activeFilter],
    queryFn: () => apiFetch(`/pharmacy/counselling/reminders?${activeFilter ? `active=${activeFilter}` : ''}`),
  });

  const toggleReminder = useMutation({
    mutationFn: ({ id, active }: { id: number; active: boolean }) => apiPatch(`/pharmacy/counselling/reminders/${id}`, { is_active: active }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["counsel-reminders"] }); qc.invalidateQueries({ queryKey: ["counsel-stats"] }); toast({ title: "Reminder updated" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={activeFilter} onChange={e => setActiveFilter(e.target.value)}>
          <option value="">All Reminders</option><option value="true">Active</option><option value="false">Inactive</option>
        </select>
        <Button size="sm" onClick={() => setShowCreate(true)} data-testid="btn-new-reminder"><Plus className="h-4 w-4 mr-1" />New Reminder</Button>
      </div>

      {isError ? <ErrorPanel message="Failed to load reminders" onRetry={() => refetch()} /> : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2.5 font-medium">Patient</th>
                <th className="text-left p-2.5 font-medium">Drug</th>
                <th className="text-left p-2.5 font-medium">Times</th>
                <th className="text-center p-2.5 font-medium">Channel</th>
                <th className="text-center p-2.5 font-medium">Period</th>
                <th className="text-center p-2.5 font-medium">Refill In</th>
                <th className="text-center p-2.5 font-medium">Status</th>
                <th className="text-center p-2.5 font-medium w-20">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {isLoading ? (
                <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
              ) : !reminders || reminders.length === 0 ? (
                <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">No reminders found</td></tr>
              ) : (
                reminders.map((r: any) => {
                  const times = safeJsonArray(r.reminder_times);
                  const refillDays = r.days_until_refill_reminder !== null ? parseInt(r.days_until_refill_reminder) : null;
                  return (
                    <tr key={r.id} className="hover:bg-muted/30">
                      <td className="p-2.5"><p className="font-medium">{r.patient_name || `Patient #${r.patient_id}`}</p><p className="text-xs text-muted-foreground">{r.patient_phone}</p></td>
                      <td className="p-2.5"><p className="text-sm">{r.brand_name || '-'}</p><p className="text-xs text-muted-foreground">{r.generic_name} {r.strength}</p></td>
                      <td className="p-2.5">
                        <div className="flex flex-wrap gap-1">
                          {times.map((t: string, i: number) => <span key={i} className="text-xs bg-muted px-1.5 py-0.5 rounded font-mono">{t}</span>)}
                        </div>
                      </td>
                      <td className="p-2.5 text-center"><span className={`text-xs px-2 py-0.5 rounded ${CHANNEL_COLORS[r.channel]}`}>{r.channel}</span></td>
                      <td className="p-2.5 text-center text-xs">{new Date(r.start_date).toLocaleDateString()} - {r.end_date ? new Date(r.end_date).toLocaleDateString() : 'Ongoing'}</td>
                      <td className="p-2.5 text-center">
                        {refillDays !== null && refillDays <= 3 ? (
                          <span className="text-xs bg-red-100 text-red-700 px-2 py-0.5 rounded font-medium">{refillDays <= 0 ? 'Refill due' : `${refillDays}d`}</span>
                        ) : refillDays !== null ? (
                          <span className="text-xs text-muted-foreground">{refillDays}d</span>
                        ) : <span className="text-xs text-muted-foreground">-</span>}
                      </td>
                      <td className="p-2.5 text-center">
                        <span className={`text-xs px-2 py-0.5 rounded ${r.is_active ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>{r.is_active ? 'Active' : 'Inactive'}</span>
                      </td>
                      <td className="p-2.5 text-center">
                        <Button variant="outline" size="sm" className="h-6 text-xs" onClick={() => toggleReminder.mutate({ id: r.id, active: !r.is_active })}>
                          {r.is_active ? 'Pause' : 'Activate'}
                        </Button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>New Medication Reminder</DialogTitle></DialogHeader>
          <CreateReminderForm onDone={() => { setShowCreate(false); qc.invalidateQueries({ queryKey: ["counsel-reminders"] }); qc.invalidateQueries({ queryKey: ["counsel-stats"] }); }} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CreateReminderForm({ onDone }: { onDone: () => void }) {
  const [patientSearch, setPatientSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [drugSearch, setDrugSearch] = useState("");
  const [selectedDrug, setSelectedDrug] = useState<any>(null);
  const [times, setTimes] = useState(["08:00"]);
  const [channel, setChannel] = useState("sms");
  const [startDate, setStartDate] = useState(new Date().toISOString().split('T')[0]);
  const [endDate, setEndDate] = useState("");
  const { toast } = useToast();

  const { data: patients } = useQuery({
    queryKey: ["rem-patient-search", patientSearch],
    queryFn: () => apiFetch(`/pharmacy/patients?search=${encodeURIComponent(patientSearch)}`),
    enabled: patientSearch.length >= 2,
  });

  const { data: drugResults } = useQuery({
    queryKey: ["rem-drug-search", drugSearch],
    queryFn: () => apiFetch(`/pharmacy/pos/drug-search?q=${encodeURIComponent(drugSearch)}`),
    enabled: drugSearch.length >= 2,
  });

  const createReminder = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/counselling/reminders", data),
    onSuccess: () => { toast({ title: "Reminder created" }); onDone(); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3 pt-2">
      <div className="space-y-1.5">
        <Label className="text-xs">Patient</Label>
        {selectedPatient ? (
          <div className="flex items-center gap-2 border rounded-md px-2 py-1.5">
            <p className="text-sm flex-1">{selectedPatient.name}</p>
            <button onClick={() => setSelectedPatient(null)}><XCircle className="h-3.5 w-3.5 text-muted-foreground" /></button>
          </div>
        ) : (
          <div className="relative">
            <Input className="h-8 text-sm" placeholder="Search patient..." value={patientSearch} onChange={e => setPatientSearch(e.target.value)} />
            {patientSearch.length >= 2 && patients && patients.length > 0 && (
              <div className="absolute top-9 left-0 right-0 border rounded bg-background shadow-lg z-10 max-h-28 overflow-y-auto">
                {patients.map((p: any) => (
                  <button key={p.id} className="w-full text-left px-2 py-1 hover:bg-muted text-xs" onClick={() => { setSelectedPatient(p); setPatientSearch(""); }}>
                    {p.name} | {p.phone}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs">Drug</Label>
        {selectedDrug ? (
          <div className="flex items-center gap-2 border rounded-md px-2 py-1.5">
            <p className="text-sm flex-1">{selectedDrug.brand_name} {selectedDrug.strength}</p>
            <button onClick={() => setSelectedDrug(null)}><XCircle className="h-3.5 w-3.5 text-muted-foreground" /></button>
          </div>
        ) : (
          <div className="relative">
            <Input className="h-8 text-sm" placeholder="Search drug..." value={drugSearch} onChange={e => setDrugSearch(e.target.value)} />
            {drugSearch.length >= 2 && drugResults && drugResults.length > 0 && (
              <div className="absolute top-9 left-0 right-0 border rounded bg-background shadow-lg z-10 max-h-28 overflow-y-auto">
                {drugResults.map((d: any) => (
                  <button key={d.id} className="w-full text-left px-2 py-1 hover:bg-muted text-xs" onClick={() => { setSelectedDrug(d); setDrugSearch(""); }}>
                    {d.brand_name} ({d.generic_name}) {d.strength}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs">Reminder Times</Label>
        <div className="flex flex-wrap gap-2">
          {times.map((t, i) => (
            <div key={i} className="flex items-center gap-1">
              <Input className="h-7 w-24 text-xs" type="time" value={t} onChange={e => { const u = [...times]; u[i] = e.target.value; setTimes(u); }} />
              {times.length > 1 && <button onClick={() => setTimes(times.filter((_, j) => j !== i))}><XCircle className="h-3 w-3 text-red-400" /></button>}
            </div>
          ))}
          <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setTimes([...times, "12:00"])}>+ Add Time</Button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div className="space-y-1.5">
          <Label className="text-xs">Channel</Label>
          <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={channel} onChange={e => setChannel(e.target.value)}>
            <option value="sms">SMS</option><option value="whatsapp">WhatsApp</option><option value="app_push">App Push</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Start Date</Label>
          <Input className="h-8 text-sm" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">End Date</Label>
          <Input className="h-8 text-sm" type="date" value={endDate} onChange={e => setEndDate(e.target.value)} />
        </div>
      </div>

      <Button className="w-full" disabled={!selectedPatient || times.length === 0 || createReminder.isPending} data-testid="btn-create-reminder"
        onClick={() => createReminder.mutate({
          patient_id: selectedPatient.id, drug_master_id: selectedDrug?.id, reminder_times: times,
          start_date: startDate, end_date: endDate || undefined, channel,
        })}>
        {createReminder.isPending ? "Creating..." : "Create Reminder"}
      </Button>
    </div>
  );
}

// ===================== ADHERENCE TRACKING =====================

function AdherenceTab() {
  const { data: adherence, isLoading, isError, refetch } = useQuery({
    queryKey: ["counsel-adherence"],
    queryFn: () => apiFetch("/pharmacy/counselling/adherence"),
  });

  if (isError) return <ErrorPanel message="Failed to load adherence data" onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold">Medication Adherence (Estimated MPR)</p>
      <p className="text-xs text-muted-foreground">Medication Possession Ratio tracks refill regularity for chronic disease patients. Low MPR indicates potential non-adherence.</p>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2.5 font-medium">Patient</th>
              <th className="text-center p-2.5 font-medium">Phone</th>
              <th className="text-center p-2.5 font-medium">Active Drugs</th>
              <th className="text-center p-2.5 font-medium">Total Drugs</th>
              <th className="text-center p-2.5 font-medium">MPR</th>
              <th className="text-center p-2.5 font-medium">Status</th>
              <th className="text-center p-2.5 font-medium w-24">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isLoading ? (
              <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : !adherence || adherence.length === 0 ? (
              <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">No adherence data available</td></tr>
            ) : (
              adherence.map((a: any) => {
                const mpr = parseInt(a.estimated_mpr);
                const status = mpr < 50 ? 'critical' : mpr < 80 ? 'low' : 'good';
                return (
                  <tr key={a.patient_id} className="hover:bg-muted/30">
                    <td className="p-2.5 font-medium">{a.patient_name || `Patient #${a.patient_id}`}</td>
                    <td className="p-2.5 text-center text-xs">{a.phone || '-'}</td>
                    <td className="p-2.5 text-center">{a.active_reminders}</td>
                    <td className="p-2.5 text-center">{a.total_drugs}</td>
                    <td className="p-2.5 text-center">
                      <div className="flex items-center justify-center gap-2">
                        <div className="w-16 bg-muted rounded-full h-2">
                          <div className={`h-2 rounded-full ${status === 'critical' ? 'bg-red-500' : status === 'low' ? 'bg-amber-500' : 'bg-green-500'}`} style={{ width: `${mpr}%` }} />
                        </div>
                        <span className="text-xs font-semibold">{mpr}%</span>
                      </div>
                    </td>
                    <td className="p-2.5 text-center">
                      <span className={`text-xs px-2 py-0.5 rounded font-medium ${status === 'critical' ? 'bg-red-100 text-red-700' : status === 'low' ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'}`}>
                        {status === 'critical' ? 'Non-Adherent' : status === 'low' ? 'At Risk' : 'Adherent'}
                      </span>
                    </td>
                    <td className="p-2.5 text-center">
                      {status !== 'good' && (
                        <Button variant="outline" size="sm" className="h-6 text-xs">
                          <Phone className="h-3 w-3 mr-1" />Follow-up
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ===================== PATIENT FEEDBACK =====================

function FeedbackTab() {
  const [showCreate, setShowCreate] = useState(false);
  const [ratingFilter, setRatingFilter] = useState("");
  const qc = useQueryClient();

  const { data: feedback, isLoading, isError, refetch } = useQuery({
    queryKey: ["counsel-feedback", ratingFilter],
    queryFn: () => {
      let params = '';
      if (ratingFilter === 'negative') params = 'max_rating=2';
      else if (ratingFilter === 'positive') params = 'min_rating=4';
      return apiFetch(`/pharmacy/counselling/feedback?${params}`);
    },
  });

  const ratingDist = useMemo(() => {
    if (!feedback) return {};
    const dist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    feedback.forEach((f: any) => { dist[f.rating] = (dist[f.rating] || 0) + 1; });
    return dist;
  }, [feedback]);

  const avgRating = useMemo(() => {
    if (!feedback || feedback.length === 0) return 0;
    return (feedback.reduce((s: number, f: any) => s + f.rating, 0) / feedback.length).toFixed(1);
  }, [feedback]);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-4">
        <div className="border rounded-lg p-4 text-center">
          <p className="text-3xl font-bold">{avgRating}</p>
          <div className="flex justify-center gap-0.5 mt-1">
            {[1, 2, 3, 4, 5].map(s => <Star key={s} className={`h-4 w-4 ${s <= Math.round(parseFloat(avgRating as string)) ? 'fill-yellow-400 text-yellow-400' : 'text-gray-200'}`} />)}
          </div>
          <p className="text-xs text-muted-foreground mt-1">{feedback?.length || 0} reviews</p>
        </div>
        <div className="border rounded-lg p-3 col-span-2">
          <p className="text-xs font-semibold text-muted-foreground mb-2">RATING DISTRIBUTION</p>
          <div className="space-y-1">
            {[5, 4, 3, 2, 1].map(r => {
              const count = ratingDist[r] || 0;
              const pct = feedback?.length ? (count / feedback.length) * 100 : 0;
              return (
                <div key={r} className="flex items-center gap-2 text-xs">
                  <span className="w-4 text-right">{r}</span>
                  <Star className="h-3 w-3 text-yellow-400" />
                  <div className="flex-1 bg-muted rounded-full h-2"><div className={`h-2 rounded-full ${r >= 4 ? 'bg-green-500' : r === 3 ? 'bg-amber-500' : 'bg-red-500'}`} style={{ width: `${pct}%` }} /></div>
                  <span className="w-8 text-muted-foreground">{count}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={ratingFilter} onChange={e => setRatingFilter(e.target.value)}>
          <option value="">All Ratings</option><option value="positive">Positive (4-5)</option><option value="negative">Negative (1-2)</option>
        </select>
        <Button size="sm" onClick={() => setShowCreate(true)} data-testid="btn-new-feedback"><Plus className="h-4 w-4 mr-1" />Record Feedback</Button>
      </div>

      {isError ? <ErrorPanel message="Failed to load feedback" onRetry={() => refetch()} /> : (
        <div className="space-y-2">
          {isLoading ? (
            <p className="text-center text-muted-foreground py-8">Loading...</p>
          ) : !feedback || feedback.length === 0 ? (
            <p className="text-center text-muted-foreground py-8">No feedback found</p>
          ) : (
            feedback.map((f: any) => (
              <div key={f.id} className={`border rounded-lg p-3 ${f.rating <= 2 ? 'border-red-200 bg-red-50/50' : ''}`}>
                <div className="flex items-start justify-between">
                  <div>
                    <p className="font-medium text-sm">{f.patient_name || `Patient #${f.patient_id || 'Anonymous'}`}</p>
                    <div className="flex gap-0.5 mt-0.5">
                      {[1, 2, 3, 4, 5].map(s => <Star key={s} className={`h-3 w-3 ${s <= f.rating ? 'fill-yellow-400 text-yellow-400' : 'text-gray-200'}`} />)}
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-muted-foreground">{new Date(f.submitted_at).toLocaleDateString()}</p>
                    {f.rating <= 2 && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded">Requires attention</span>}
                  </div>
                </div>
                {f.feedback_text && <p className="text-sm text-muted-foreground mt-2">{f.feedback_text}</p>}
              </div>
            ))
          )}
        </div>
      )}

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Record Patient Feedback</DialogTitle></DialogHeader>
          <FeedbackForm onDone={() => { setShowCreate(false); qc.invalidateQueries({ queryKey: ["counsel-feedback"] }); qc.invalidateQueries({ queryKey: ["counsel-stats"] }); }} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FeedbackForm({ onDone }: { onDone: () => void }) {
  const [rating, setRating] = useState(0);
  const [hoverRating, setHoverRating] = useState(0);
  const [text, setText] = useState("");
  const [patientSearch, setPatientSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const { toast } = useToast();

  const { data: patients } = useQuery({
    queryKey: ["fb-patient-search", patientSearch],
    queryFn: () => apiFetch(`/pharmacy/patients?search=${encodeURIComponent(patientSearch)}`),
    enabled: patientSearch.length >= 2,
  });

  const submitFeedback = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/counselling/feedback", data),
    onSuccess: () => { toast({ title: "Feedback recorded" }); onDone(); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4 pt-2">
      <div className="space-y-1.5">
        <Label className="text-xs">Patient (optional)</Label>
        {selectedPatient ? (
          <div className="flex items-center gap-2 border rounded-md px-2 py-1.5">
            <p className="text-sm flex-1">{selectedPatient.name}</p>
            <button onClick={() => setSelectedPatient(null)}><XCircle className="h-3.5 w-3.5 text-muted-foreground" /></button>
          </div>
        ) : (
          <div className="relative">
            <Input className="h-8 text-sm" placeholder="Search patient..." value={patientSearch} onChange={e => setPatientSearch(e.target.value)} />
            {patientSearch.length >= 2 && patients && patients.length > 0 && (
              <div className="absolute top-9 left-0 right-0 border rounded bg-background shadow-lg z-10 max-h-28 overflow-y-auto">
                {patients.map((p: any) => (
                  <button key={p.id} className="w-full text-left px-2 py-1 hover:bg-muted text-xs" onClick={() => { setSelectedPatient(p); setPatientSearch(""); }}>
                    {p.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="text-center space-y-2">
        <Label className="text-xs">Rating</Label>
        <div className="flex justify-center gap-1">
          {[1, 2, 3, 4, 5].map(s => (
            <button key={s} onMouseEnter={() => setHoverRating(s)} onMouseLeave={() => setHoverRating(0)} onClick={() => setRating(s)} className="p-1">
              <Star className={`h-8 w-8 transition-colors ${s <= (hoverRating || rating) ? 'fill-yellow-400 text-yellow-400' : 'text-gray-200'}`} />
            </button>
          ))}
        </div>
        {rating > 0 && <p className="text-xs text-muted-foreground">{rating <= 2 ? 'We apologize for the experience' : rating === 3 ? 'Thank you for the feedback' : 'Thank you!'}</p>}
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs">Comments (optional)</Label>
        <textarea className="w-full border rounded-md px-2 py-1.5 text-sm min-h-[60px] resize-none bg-background" value={text} onChange={e => setText(e.target.value)} placeholder="Share your experience..." data-testid="input-feedback-text" />
      </div>

      <Button className="w-full" disabled={rating === 0 || submitFeedback.isPending} data-testid="btn-submit-feedback"
        onClick={() => submitFeedback.mutate({ patient_id: selectedPatient?.id, rating, feedback_text: text || undefined })}>
        {submitFeedback.isPending ? "Submitting..." : "Submit Feedback"}
      </Button>
    </div>
  );
}
