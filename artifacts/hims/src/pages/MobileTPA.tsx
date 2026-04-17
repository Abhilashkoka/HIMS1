import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MobileDocScanner } from "@/components/MobileDocScanner";
import {
  Search, CheckCircle, XCircle, AlertTriangle, Clock,
  Loader2, ChevronRight, Send, FileText, Camera,
  DollarSign, Package, TrendingUp, MessageSquare, Eye,
  RefreshCw, Mail,
} from "lucide-react";
import { addToQueue, isOnline } from "@/lib/offlineQueue";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });

async function mFetch(url: string) {
  const res = await authFetch(`${API}${url}`, { headers: headers() });
  if (!res.ok) throw new Error("Failed");
  return res.json();
}
async function mPost(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}
async function mPatch(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}
async function mPut(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "PUT", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

function Empty({ label }: { label: string }) {
  return <div className="text-center py-8 text-muted-foreground"><Package className="h-8 w-8 mx-auto mb-2 opacity-30" /><div className="text-sm">{label}</div></div>;
}

function Badge({ text, color }: { text: string; color: string }) {
  return <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${color}`}>{text}</span>;
}

function formatCurrency(v: number | string | null | undefined) {
  if (v == null) return "--";
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(v));
}

const STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-700",
  submitted: "bg-blue-100 text-blue-700",
  acknowledged: "bg-indigo-100 text-indigo-700",
  query_raised: "bg-amber-100 text-amber-700",
  approved: "bg-green-100 text-green-700",
  partially_approved: "bg-lime-100 text-lime-700",
  denied: "bg-red-100 text-red-700",
  cancelled: "bg-gray-200 text-gray-600",
  pending: "bg-amber-100 text-amber-700",
  responded: "bg-green-100 text-green-700",
  overdue: "bg-red-100 text-red-700",
  open: "bg-blue-100 text-blue-700",
  settled: "bg-emerald-100 text-emerald-700",
  under_processing: "bg-purple-100 text-purple-700",
  documents_pending: "bg-yellow-100 text-yellow-700",
  rejected: "bg-red-100 text-red-700",
};

function TatCountdown({ deadline }: { deadline: string | null }) {
  const [remaining, setRemaining] = useState("");
  const [isOverdue, setIsOverdue] = useState(false);

  useEffect(() => {
    if (!deadline) return;
    const update = () => {
      const diff = new Date(deadline).getTime() - Date.now();
      if (diff <= 0) {
        const overMs = Math.abs(diff);
        const hrs = Math.floor(overMs / 3600000);
        const mins = Math.floor((overMs % 3600000) / 60000);
        setRemaining(`-${hrs}h ${mins}m`);
        setIsOverdue(true);
      } else {
        const hrs = Math.floor(diff / 3600000);
        const mins = Math.floor((diff % 3600000) / 60000);
        setRemaining(`${hrs}h ${mins}m`);
        setIsOverdue(false);
      }
    };
    update();
    const timer = setInterval(update, 60000);
    return () => clearInterval(timer);
  }, [deadline]);

  if (!deadline) return null;

  return (
    <div className={`flex items-center gap-1 text-[10px] font-medium ${isOverdue ? "text-red-600" : "text-green-600"}`}>
      <Clock className="h-3 w-3" />
      {remaining}
    </div>
  );
}

export function PreAuthQueue() {
  const [filter, setFilter] = useState("all");
  const [refreshing, setRefreshing] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [actionLoading, setActionLoading] = useState<number | null>(null);

  const { data: requests = [], isLoading, refetch } = useQuery({
    queryKey: ["m-preauth-list", filter],
    queryFn: () => mFetch(`/preauth/requests?status=${filter}`),
  });

  const handleRefresh = async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  };

  const handleStatusAction = async (id: number, newStatus: string) => {
    setActionLoading(id);
    try {
      await mPost(`/preauth/requests/${id}/status`, { status: newStatus, user: "mobile" });
      refetch();
    } catch {}
    setActionLoading(null);
  };

  const filtered = requests;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {["all", "draft", "submitted", "query_raised", "approved"].map((s) => (
            <button key={s} onClick={() => setFilter(s)} className={`text-xs px-3 py-1.5 rounded-full whitespace-nowrap ${filter === s ? "bg-slate-900 text-white" : "bg-gray-200 text-gray-700"}`}>
              {s === "all" ? "All" : s === "query_raised" ? "Queries" : s.charAt(0).toUpperCase() + s.slice(1)}
            </button>
          ))}
        </div>
        <button onClick={handleRefresh} className="p-2" disabled={refreshing}>
          <RefreshCw className={`h-4 w-4 text-muted-foreground ${refreshing ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div className="text-xs text-muted-foreground">{filtered.length} request(s)</div>

      {isLoading ? <Loader2 className="h-6 w-6 animate-spin mx-auto mt-8" /> : filtered.length === 0 ? <Empty label="No pre-auth requests" /> : (
        <div className="space-y-2">
          {filtered.map((req: any) => (
            <div key={req.id} className="bg-white rounded-xl border p-3" onClick={() => setSelectedId(selectedId === req.id ? null : req.id)}>
              <div className="flex items-start justify-between mb-1.5">
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-sm truncate">{req.patient_name || `Patient #${req.patient_id}`}</div>
                  <div className="text-xs text-muted-foreground font-mono">{req.preauth_number}</div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <Badge text={req.status?.replace(/_/g, " ")} color={STATUS_COLORS[req.status] || "bg-gray-100 text-gray-700"} />
                  <TatCountdown deadline={req.tat_deadline} />
                </div>
              </div>
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span>{req.tpa_name || "No TPA"}</span>
                <span>Rs {Number(req.estimated_cost || 0).toLocaleString()}</span>
                <span>{req.admission_type}</span>
              </div>

              {selectedId === req.id && (
                <div className="mt-3 pt-3 border-t space-y-2">
                  {req.doctor_name && <div className="text-xs"><span className="text-muted-foreground">Doctor:</span> {req.doctor_name}</div>}
                  {req.created_at && <div className="text-xs"><span className="text-muted-foreground">Created:</span> {new Date(req.created_at).toLocaleDateString("en-IN")}</div>}
                  <div className="flex gap-2 flex-wrap">
                    {req.status === "draft" && (
                      <Button size="sm" className="h-8 text-xs flex-1" onClick={(e) => { e.stopPropagation(); handleStatusAction(req.id, "submitted"); }} disabled={actionLoading === req.id}>
                        {actionLoading === req.id ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <Send className="h-3 w-3 mr-1" />}
                        Submit
                      </Button>
                    )}
                    {req.status === "submitted" && (
                      <Button size="sm" variant="outline" className="h-8 text-xs flex-1" onClick={(e) => { e.stopPropagation(); handleStatusAction(req.id, "acknowledged"); }} disabled={actionLoading === req.id}>
                        {actionLoading === req.id ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <CheckCircle className="h-3 w-3 mr-1" />}
                        Mark Acknowledged
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function QuickPreAuthSubmit() {
  const qc = useQueryClient();
  const [step, setStep] = useState<"form" | "docs" | "review" | "done">("form");
  const [form, setForm] = useState({
    patient_id: "", tpa_id: "", diagnosis: "", estimated_cost: "",
    admission_type: "planned", room_type: "general", expected_los: "1",
  });
  const [documents, setDocuments] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [createdPA, setCreatedPA] = useState<any>(null);
  const [patientSearch, setPatientSearch] = useState("");

  const { data: patients = [] } = useQuery({
    queryKey: ["m-patients-search", patientSearch],
    queryFn: () => patientSearch.length >= 2 ? mFetch(`/patients?search=${encodeURIComponent(patientSearch)}`) : Promise.resolve([]),
    enabled: patientSearch.length >= 2,
  });
  const { data: tpas = [] } = useQuery({
    queryKey: ["m-tpa-list"],
    queryFn: () => mFetch("/tpa/master?status=active"),
  });

  const selectedPatient = (Array.isArray(patients) ? patients : []).find((p: any) => String(p.id) === form.patient_id);
  const selectedTpa = tpas.find((t: any) => String(t.id) === form.tpa_id);

  const handleDocCapture = (imgData: string) => {
    setDocuments((prev) => [...prev, imgData]);
  };

  const removeDoc = (idx: number) => {
    setDocuments((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (asDraft: boolean) => {
    setSubmitting(true);
    const payload = {
      patient_id: Number(form.patient_id),
      tpa_id: form.tpa_id ? Number(form.tpa_id) : null,
      diagnosis_codes: form.diagnosis ? [{ code: "custom", description: form.diagnosis }] : [],
      estimated_cost: Number(form.estimated_cost) || 0,
      admission_type: form.admission_type,
      room_type: form.room_type,
      expected_los: Number(form.expected_los) || 1,
      status: asDraft ? "draft" : "submitted",
      notes: `Created via mobile. ${documents.length} document(s) attached.`,
    };

    if (!isOnline()) {
      addToQueue({ url: `${API}/preauth/requests`, method: "POST", body: payload, type: "preauth-submit" });
      setCreatedPA({ preauth_number: "Queued offline" });
      setStep("done");
    } else {
      try {
        const result = await mPost("/preauth/requests", payload);
        setCreatedPA(result.data);
        if (documents.length > 0 && result.data?.id) {
          for (let i = 0; i < documents.length; i++) {
            await mPost("/preauth/documents", {
              preauth_id: result.data.id,
              document_name: `Mobile Scan ${i + 1}`,
              document_type: "other",
              file_url: documents[i],
              uploaded_by: "mobile",
            }).catch(() => {});
          }
        }
        qc.invalidateQueries({ queryKey: ["m-preauth-list"] });
        setStep("done");
      } catch (e: any) {
        alert(e.message || "Failed to submit");
      }
    }
    setSubmitting(false);
  };

  const openEmailSubmit = () => {
    const patient = selectedPatient;
    const tpa = selectedTpa;
    const subject = encodeURIComponent(`Pre-Authorization Request - ${patient?.first_name || ""} ${patient?.last_name || ""}`);
    const body = encodeURIComponent(
      `Dear ${tpa?.tpa_name || "TPA"},\n\nPlease process the following pre-authorization request:\n\n` +
      `Patient: ${patient?.first_name || ""} ${patient?.last_name || ""}\n` +
      `Admission Type: ${form.admission_type}\n` +
      `Diagnosis: ${form.diagnosis}\n` +
      `Estimated Cost: Rs ${form.estimated_cost}\n` +
      `Room Type: ${form.room_type}\n` +
      `Expected LOS: ${form.expected_los} day(s)\n\n` +
      `Please acknowledge and process at the earliest.\n\nRegards,\nHospital Insurance Desk`
    );
    const email = tpa?.preauth_email || "";
    window.open(`mailto:${email}?subject=${subject}&body=${body}`, "_blank");
  };

  if (step === "done") {
    return (
      <div className="text-center py-12">
        <CheckCircle className="h-16 w-16 text-green-500 mx-auto mb-4" />
        <div className="text-lg font-bold mb-1">Pre-Auth Submitted</div>
        <div className="text-sm text-muted-foreground mb-2">{createdPA?.preauth_number || "Queued"}</div>
        <div className="flex flex-col gap-2 max-w-xs mx-auto">
          <Button onClick={openEmailSubmit} variant="outline">
            <Mail className="h-4 w-4 mr-1" />Send via Email
          </Button>
          <Button onClick={() => { setStep("form"); setForm({ patient_id: "", tpa_id: "", diagnosis: "", estimated_cost: "", admission_type: "planned", room_type: "general", expected_los: "1" }); setDocuments([]); }}>
            Create Another
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-1">
        {["form", "docs", "review"].map((s, i) => (
          <div key={s} className={`flex-1 h-1.5 rounded-full ${i <= ["form", "docs", "review"].indexOf(step) ? "bg-blue-500" : "bg-gray-200"}`} />
        ))}
      </div>

      {step === "form" && (
        <div className="space-y-3">
          <div>
            <Label className="text-xs">Patient Search</Label>
            <Input value={patientSearch} onChange={(e) => setPatientSearch(e.target.value)} placeholder="Type patient name..." className="mt-1" />
            {patientSearch.length >= 2 && !form.patient_id && (
              <div className="border rounded-lg mt-1 max-h-32 overflow-y-auto">
                {(Array.isArray(patients) ? patients : []).slice(0, 8).map((p: any) => (
                  <button key={p.id} onClick={() => { setForm((f) => ({ ...f, patient_id: String(p.id) })); setPatientSearch(`${p.first_name} ${p.last_name}`); }}
                    className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50 border-b last:border-0">
                    {p.first_name} {p.last_name} <span className="text-xs text-muted-foreground ml-1">MRN: {p.mrn || p.id}</span>
                  </button>
                ))}
              </div>
            )}
            {selectedPatient && (
              <div className="bg-blue-50 rounded-lg p-2 mt-1 text-xs">
                <span className="font-medium">{selectedPatient.first_name} {selectedPatient.last_name}</span>
                {selectedPatient.phone && <span className="ml-2 text-muted-foreground">{selectedPatient.phone}</span>}
                <button onClick={() => { setForm((f) => ({ ...f, patient_id: "" })); setPatientSearch(""); }} className="ml-2 text-red-500">x</button>
              </div>
            )}
          </div>
          <div>
            <Label className="text-xs">TPA / Insurer</Label>
            <Select value={form.tpa_id || "none"} onValueChange={(v) => setForm((f) => ({ ...f, tpa_id: v === "none" ? "" : v }))}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select TPA" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">-- Select TPA --</SelectItem>
                {tpas.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Diagnosis</Label>
            <Textarea value={form.diagnosis} onChange={(e) => setForm((f) => ({ ...f, diagnosis: e.target.value }))} rows={2} className="mt-1" placeholder="Primary diagnosis..." />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Estimated Cost (Rs)</Label>
              <Input type="number" value={form.estimated_cost} onChange={(e) => setForm((f) => ({ ...f, estimated_cost: e.target.value }))} className="mt-1" placeholder="0" />
            </div>
            <div>
              <Label className="text-xs">Admission Type</Label>
              <Select value={form.admission_type} onValueChange={(v) => setForm((f) => ({ ...f, admission_type: v }))}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="planned">Planned</SelectItem>
                  <SelectItem value="emergency">Emergency</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Room Type</Label>
              <Select value={form.room_type} onValueChange={(v) => setForm((f) => ({ ...f, room_type: v }))}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="general">General</SelectItem>
                  <SelectItem value="semi_private">Semi-Private</SelectItem>
                  <SelectItem value="private">Private</SelectItem>
                  <SelectItem value="icu">ICU</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Expected LOS (days)</Label>
              <Input type="number" min="1" value={form.expected_los} onChange={(e) => setForm((f) => ({ ...f, expected_los: e.target.value }))} className="mt-1" />
            </div>
          </div>
          <Button className="w-full" onClick={() => setStep("docs")} disabled={!form.patient_id}>
            Next: Attach Documents <ChevronRight className="h-4 w-4 ml-1" />
          </Button>
        </div>
      )}

      {step === "docs" && (
        <div className="space-y-3">
          <div className="text-sm font-medium">Attach Documents</div>
          <div className="text-xs text-muted-foreground">Capture insurance card, ID proof, prescriptions using your camera</div>

          <MobileDocScanner onCapture={handleDocCapture} buttonLabel="Scan Document" buttonClassName="w-full" buttonVariant="outline" />

          {documents.length > 0 && (
            <div className="space-y-2">
              {documents.map((doc, idx) => (
                <div key={idx} className="flex items-center gap-3 bg-white border rounded-lg p-2">
                  <img src={doc} alt={`Doc ${idx + 1}`} className="w-12 h-12 object-cover rounded" />
                  <div className="flex-1 text-xs">Document {idx + 1}</div>
                  <button onClick={() => removeDoc(idx)} className="text-red-500 text-xs p-1">
                    <XCircle className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setStep("form")} className="flex-1">Back</Button>
            <Button onClick={() => setStep("review")} className="flex-1">
              Review <ChevronRight className="h-4 w-4 ml-1" />
            </Button>
          </div>
        </div>
      )}

      {step === "review" && (
        <div className="space-y-3">
          <div className="text-sm font-medium">Review & Submit</div>
          <div className="bg-white rounded-xl border p-3 space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">Patient</span><span className="font-medium">{selectedPatient ? `${selectedPatient.first_name} ${selectedPatient.last_name}` : `#${form.patient_id}`}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">TPA</span><span>{selectedTpa?.tpa_name || "None"}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Diagnosis</span><span className="text-right max-w-[60%] truncate">{form.diagnosis || "-"}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Estimated Cost</span><span className="font-medium">Rs {Number(form.estimated_cost || 0).toLocaleString()}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Type</span><span>{form.admission_type}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Room</span><span>{form.room_type}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">LOS</span><span>{form.expected_los} day(s)</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Documents</span><span>{documents.length} attached</span></div>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setStep("docs")} className="flex-1">Back</Button>
            <Button onClick={() => handleSubmit(true)} disabled={submitting} variant="outline" className="flex-1">
              Save Draft
            </Button>
            <Button onClick={() => handleSubmit(false)} disabled={submitting} className="flex-1">
              {submitting ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Send className="h-4 w-4 mr-1" />}
              Submit
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function QueryAlerts() {
  const [tab, setTab] = useState<"preauth" | "claims">("preauth");
  const [respondingId, setRespondingId] = useState<number | null>(null);
  const [responseText, setResponseText] = useState("");
  const [responseDoc, setResponseDoc] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const qc = useQueryClient();

  const { data: preauthQueries = [], isLoading: loadingPA, refetch: refetchPA } = useQuery({
    queryKey: ["m-preauth-open-queries"],
    queryFn: () => mFetch("/preauth/all-open-queries"),
  });

  const { data: claimQueries = [], isLoading: loadingCL, refetch: refetchCL } = useQuery({
    queryKey: ["m-claim-open-queries"],
    queryFn: () => mFetch("/claims/queries-open"),
  });

  const handleRespondPreauth = async (queryId: number) => {
    if (!responseText.trim()) return;
    setSubmitting(true);
    try {
      await mPatch(`/preauth/queries/${queryId}/respond`, {
        response_text: responseText,
        responded_by: "mobile",
        attachments: responseDoc ? [{ type: "scan", data: responseDoc }] : [],
      });
      refetchPA();
      setRespondingId(null);
      setResponseText("");
      setResponseDoc(null);
    } catch {}
    setSubmitting(false);
  };

  const handleRespondClaim = async (queryId: number) => {
    if (!responseText.trim()) return;
    setSubmitting(true);
    try {
      await mPut(`/claims/queries/${queryId}/respond`, {
        responseText: responseText,
        responseDocuments: responseDoc ? [{ type: "scan", data: responseDoc }] : [],
      });
      refetchCL();
      setRespondingId(null);
      setResponseText("");
      setResponseDoc(null);
    } catch {}
    setSubmitting(false);
  };

  useEffect(() => {
    if ("serviceWorker" in navigator && "PushManager" in window) {
      navigator.serviceWorker.ready.then(async (reg) => {
        try {
          const sub = await reg.pushManager.getSubscription();
          if (!sub) {
            const permission = await Notification.requestPermission();
            if (permission === "granted") {
              try {
                const vapidRes = await mFetch("/notifications/vapid-public-key");
                if (vapidRes?.key) {
                  const newSub = await reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: vapidRes.key,
                  });
                  await mPost("/notifications/push-subscription", {
                    endpoint: newSub.endpoint,
                    keys: {
                      p256dh: btoa(String.fromCharCode(...new Uint8Array(newSub.getKey("p256dh") || new ArrayBuffer(0)))),
                      auth: btoa(String.fromCharCode(...new Uint8Array(newSub.getKey("auth") || new ArrayBuffer(0)))),
                    },
                    topics: ["query_alerts"],
                  });
                }
              } catch {
                console.warn("[TPA Mobile] VAPID key not configured; push subscription deferred");
              }
            }
          }
        } catch (err) {
          console.warn("[TPA Mobile] Push subscription failed:", err);
        }
      }).catch(() => {});
    }
  }, []);

  const isLoading = loadingPA || loadingCL;
  const queries = tab === "preauth" ? preauthQueries : claimQueries;

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <button onClick={() => setTab("preauth")} className={`flex-1 text-xs py-2 rounded-lg font-medium ${tab === "preauth" ? "bg-slate-900 text-white" : "bg-gray-200 text-gray-700"}`}>
          Pre-Auth ({Array.isArray(preauthQueries) ? preauthQueries.length : 0})
        </button>
        <button onClick={() => setTab("claims")} className={`flex-1 text-xs py-2 rounded-lg font-medium ${tab === "claims" ? "bg-slate-900 text-white" : "bg-gray-200 text-gray-700"}`}>
          Claims ({Array.isArray(claimQueries) ? claimQueries.length : 0})
        </button>
      </div>

      {isLoading ? <Loader2 className="h-6 w-6 animate-spin mx-auto mt-8" /> : !Array.isArray(queries) || queries.length === 0 ? <Empty label="No open queries" /> : (
        <div className="space-y-2">
          {queries.map((q: any) => {
            const isOverdue = q.response_deadline && new Date(q.response_deadline) < new Date();
            const deadlineDays = q.response_deadline ? Math.ceil((new Date(q.response_deadline).getTime() - Date.now()) / 86400000) : null;

            return (
              <div key={`${tab}-${q.id}`} className={`bg-white rounded-xl border p-3 ${isOverdue ? "border-red-300" : ""}`}>
                <div className="flex items-start justify-between mb-1.5">
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-sm truncate">{q.patient_name || "Unknown Patient"}</div>
                    <div className="text-xs text-muted-foreground font-mono">
                      {tab === "preauth" ? q.preauth_number : q.claim_number}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <Badge text={q.status || "pending"} color={isOverdue ? "bg-red-100 text-red-700" : STATUS_COLORS[q.status] || "bg-amber-100 text-amber-700"} />
                    {deadlineDays !== null && (
                      <span className={`text-[10px] font-medium ${isOverdue ? "text-red-600" : deadlineDays <= 1 ? "text-amber-600" : "text-green-600"}`}>
                        {isOverdue ? `${Math.abs(deadlineDays)}d overdue` : `${deadlineDays}d left`}
                      </span>
                    )}
                  </div>
                </div>

                <div className="bg-gray-50 rounded-lg p-2 text-xs mt-2 mb-2">
                  <div className="font-medium text-gray-700 mb-0.5">Query:</div>
                  <div className="text-gray-600">{q.query_text || q.query_type || "No details"}</div>
                </div>

                <div className="text-xs text-muted-foreground mb-2">
                  Received: {q.query_date || q.query_received_at ? new Date(q.query_date || q.query_received_at).toLocaleDateString("en-IN") : "-"}
                </div>

                {respondingId === q.id ? (
                  <div className="space-y-2 pt-2 border-t">
                    <Textarea value={responseText} onChange={(e) => setResponseText(e.target.value)} placeholder="Type your response..." rows={3} className="text-sm" />
                    <div className="flex items-center gap-2">
                      <MobileDocScanner onCapture={(img) => setResponseDoc(img)} buttonLabel="Attach Doc" buttonSize="sm" buttonVariant="outline" />
                      {responseDoc && <span className="text-xs text-green-600">1 doc attached</span>}
                    </div>
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" onClick={() => { setRespondingId(null); setResponseText(""); setResponseDoc(null); }} className="flex-1">Cancel</Button>
                      <Button size="sm" onClick={() => tab === "preauth" ? handleRespondPreauth(q.id) : handleRespondClaim(q.id)} disabled={submitting || !responseText.trim()} className="flex-1">
                        {submitting ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <Send className="h-3 w-3 mr-1" />}
                        Send Response
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button size="sm" variant="outline" className="w-full h-8 text-xs" onClick={() => setRespondingId(q.id)}>
                    <MessageSquare className="h-3 w-3 mr-1" />Respond to Query
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ClaimStatusLookup() {
  const [search, setSearch] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedClaim, setSelectedClaim] = useState<any>(null);

  const { data: claims = [], isLoading } = useQuery({
    queryKey: ["m-claims-search", searchTerm],
    queryFn: () => searchTerm.length >= 2 ? mFetch(`/claims/list?search=${encodeURIComponent(searchTerm)}`) : Promise.resolve([]),
    enabled: searchTerm.length >= 2,
  });

  const { data: claimDetail } = useQuery({
    queryKey: ["m-claim-detail", selectedClaim?.id],
    queryFn: () => mFetch(`/claims/${selectedClaim.id}`),
    enabled: !!selectedClaim?.id,
  });

  const { data: claimQueries = [] } = useQuery({
    queryKey: ["m-claim-queries", selectedClaim?.id],
    queryFn: () => mFetch(`/claims/${selectedClaim.id}/queries`),
    enabled: !!selectedClaim?.id,
  });

  const doSearch = () => {
    if (search.length >= 2) {
      setSearchTerm(search);
      setSelectedClaim(null);
    }
  };

  if (selectedClaim) {
    const d = claimDetail || selectedClaim;
    return (
      <div className="space-y-3">
        <button onClick={() => setSelectedClaim(null)} className="text-xs text-blue-600 flex items-center gap-1">
          ← Back to results
        </button>
        <div className="bg-white rounded-xl border p-4">
          <div className="flex items-start justify-between mb-3">
            <div>
              <div className="font-bold text-base">{d.first_name} {d.last_name}</div>
              <div className="text-xs text-muted-foreground font-mono">{d.claim_number}</div>
              {d.mrn && <div className="text-xs text-muted-foreground">MRN: {d.mrn}</div>}
            </div>
            <Badge text={d.status?.replace(/_/g, " ") || "unknown"} color={STATUS_COLORS[d.status] || "bg-gray-100 text-gray-700"} />
          </div>

          <div className="space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">TPA</span><span>{d.tpa_name || "--"}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Claim Amount</span><span className="font-medium">{formatCurrency(d.claim_amount)}</span></div>
            {d.approved_amount != null && <div className="flex justify-between"><span className="text-muted-foreground">Approved</span><span className="text-green-600 font-medium">{formatCurrency(d.approved_amount)}</span></div>}
            {d.settled_amount != null && Number(d.settled_amount) > 0 && <div className="flex justify-between"><span className="text-muted-foreground">Settled</span><span className="text-emerald-600 font-medium">{formatCurrency(d.settled_amount)}</span></div>}
            {d.disallowed_amount != null && Number(d.disallowed_amount) > 0 && <div className="flex justify-between"><span className="text-muted-foreground">Disallowed</span><span className="text-red-600 font-medium">{formatCurrency(d.disallowed_amount)}</span></div>}
            <div className="flex justify-between"><span className="text-muted-foreground">Type</span><span>{d.submission_type?.replace(/_/g, " ") || "--"}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Submitted</span><span>{d.submission_date ? new Date(d.submission_date).toLocaleDateString("en-IN") : "--"}</span></div>
            {d.policy_number && <div className="flex justify-between"><span className="text-muted-foreground">Policy</span><span className="font-mono text-xs">{d.policy_number}</span></div>}
          </div>
        </div>

        {claimQueries.length > 0 && (
          <div>
            <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Query History ({claimQueries.length})</div>
            <div className="space-y-2">
              {claimQueries.map((q: any) => (
                <div key={q.id} className={`bg-white rounded-lg border p-3 text-xs ${q.status === "overdue" ? "border-red-200" : ""}`}>
                  <div className="flex justify-between mb-1">
                    <Badge text={q.status} color={STATUS_COLORS[q.status] || "bg-gray-100 text-gray-700"} />
                    <span className="text-muted-foreground">{q.query_received_at ? new Date(q.query_received_at).toLocaleDateString("en-IN") : "-"}</span>
                  </div>
                  <div className="text-gray-700 mt-1">{q.query_text || q.query_type}</div>
                  {q.response_text && (
                    <div className="mt-2 bg-green-50 rounded p-2">
                      <div className="text-[10px] text-green-700 font-medium">Response:</div>
                      <div className="text-green-800">{q.response_text}</div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Claim # or patient name..."
            onKeyDown={(e) => e.key === "Enter" && doSearch()} />
        </div>
        <Button onClick={doSearch} disabled={search.length < 2}>Search</Button>
      </div>

      {isLoading && <Loader2 className="h-6 w-6 animate-spin mx-auto mt-6" />}

      {searchTerm && !isLoading && (
        <div className="text-xs text-muted-foreground">{claims.length} result(s)</div>
      )}

      {searchTerm && claims.length === 0 && !isLoading && <Empty label={`No claims found for "${searchTerm}"`} />}

      <div className="space-y-2">
        {claims.map((c: any) => (
          <div key={c.id} onClick={() => setSelectedClaim(c)} className="bg-white rounded-xl border p-3 active:bg-gray-50 cursor-pointer">
            <div className="flex items-start justify-between mb-1">
              <div>
                <div className="font-semibold text-sm">{c.first_name} {c.last_name}</div>
                <div className="text-xs text-muted-foreground font-mono">{c.claim_number}</div>
              </div>
              <Badge text={c.status?.replace(/_/g, " ") || ""} color={STATUS_COLORS[c.status] || "bg-gray-100 text-gray-700"} />
            </div>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>{c.tpa_name || "No TPA"}</span>
              <span className="font-medium">{formatCurrency(c.claim_amount)}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function OutstandingSnapshot() {
  const { data: dashboard, isLoading: loadingDash } = useQuery({
    queryKey: ["m-ar-dashboard"],
    queryFn: () => mFetch("/ar/dashboard"),
  });

  const { data: aging = [], isLoading: loadingAging } = useQuery({
    queryKey: ["m-ar-aging"],
    queryFn: () => mFetch("/ar/aging"),
  });

  const isLoading = loadingDash || loadingAging;

  if (isLoading) return <Loader2 className="h-6 w-6 animate-spin mx-auto mt-8" />;

  const OVERDUE_THRESHOLD = 500000;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <div className="bg-white rounded-xl border p-3">
          <div className="flex items-center gap-2 mb-1">
            <TrendingUp className="h-4 w-4 text-blue-500" />
            <span className="text-[10px] text-muted-foreground uppercase">Outstanding</span>
          </div>
          <div className="text-lg font-bold text-blue-600">{formatCurrency(dashboard?.totalOutstanding)}</div>
        </div>
        <div className="bg-white rounded-xl border p-3">
          <div className="flex items-center gap-2 mb-1">
            <AlertTriangle className="h-4 w-4 text-red-500" />
            <span className="text-[10px] text-muted-foreground uppercase">Overdue 90d+</span>
          </div>
          <div className="text-lg font-bold text-red-600">{formatCurrency(dashboard?.overdue90)}</div>
        </div>
        <div className="bg-white rounded-xl border p-3">
          <div className="flex items-center gap-2 mb-1">
            <DollarSign className="h-4 w-4 text-green-500" />
            <span className="text-[10px] text-muted-foreground uppercase">Month Received</span>
          </div>
          <div className="text-lg font-bold text-green-600">{formatCurrency(dashboard?.monthReceived)}</div>
        </div>
        <div className="bg-white rounded-xl border p-3">
          <div className="flex items-center gap-2 mb-1">
            <FileText className="h-4 w-4 text-indigo-500" />
            <span className="text-[10px] text-muted-foreground uppercase">Month Submitted</span>
          </div>
          <div className="text-lg font-bold text-indigo-600">{formatCurrency(dashboard?.monthSubmitted)}</div>
        </div>
      </div>

      <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">TPA-wise Outstanding</div>

      {aging.length === 0 ? <Empty label="No outstanding data" /> : (
        <div className="space-y-2">
          {aging.filter((row: any) => Number(row.total_outstanding) > 0).map((row: any) => {
            const total = Number(row.total_outstanding || 0);
            const over90 = Number(row.bucket_91_180 || 0) + Number(row.bucket_above_180 || 0);
            const isOverdue = total > OVERDUE_THRESHOLD || over90 > 0;

            return (
              <div key={row.tpa_id} className={`bg-white rounded-xl border p-3 ${isOverdue ? "border-red-200" : ""}`}>
                <div className="flex items-start justify-between mb-2">
                  <div className="font-semibold text-sm">{row.tpa_name}</div>
                  <div className={`text-sm font-bold ${isOverdue ? "text-red-600" : "text-gray-900"}`}>
                    {formatCurrency(total)}
                  </div>
                </div>
                {isOverdue && (
                  <div className="flex items-center gap-1 text-[10px] text-red-600 font-medium mb-2">
                    <AlertTriangle className="h-3 w-3" />
                    {over90 > 0 ? `Rs ${over90.toLocaleString()} overdue (90+ days)` : "High outstanding"}
                  </div>
                )}
                <div className="grid grid-cols-4 gap-1 text-center">
                  <div className="bg-green-50 rounded p-1.5">
                    <div className="text-[10px] text-muted-foreground">0-30d</div>
                    <div className="text-xs font-medium">{formatCurrency(row.bucket_0_30)}</div>
                  </div>
                  <div className="bg-yellow-50 rounded p-1.5">
                    <div className="text-[10px] text-muted-foreground">31-60d</div>
                    <div className="text-xs font-medium">{formatCurrency(row.bucket_31_60)}</div>
                  </div>
                  <div className="bg-orange-50 rounded p-1.5">
                    <div className="text-[10px] text-muted-foreground">61-90d</div>
                    <div className="text-xs font-medium">{formatCurrency(row.bucket_61_90)}</div>
                  </div>
                  <div className={`rounded p-1.5 ${Number(row.bucket_91_180) + Number(row.bucket_above_180) > 0 ? "bg-red-50" : "bg-gray-50"}`}>
                    <div className="text-[10px] text-muted-foreground">90d+</div>
                    <div className={`text-xs font-medium ${Number(row.bucket_91_180) + Number(row.bucket_above_180) > 0 ? "text-red-600" : ""}`}>
                      {formatCurrency(Number(row.bucket_91_180 || 0) + Number(row.bucket_above_180 || 0))}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function SettlementEntry() {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    tpaId: "", utrNumber: "", amount: "", date: new Date().toISOString().split("T")[0], remarks: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [step, setStep] = useState<"form" | "confirm" | "done">("form");

  const { data: tpas = [] } = useQuery({
    queryKey: ["m-tpa-list"],
    queryFn: () => mFetch("/tpa/master?status=active"),
  });

  const selectedTpa = tpas.find((t: any) => String(t.id) === form.tpaId);

  const handleSubmit = async () => {
    setSubmitting(true);
    const payload = {
      tpaId: form.tpaId,
      transactionType: "settlement_received",
      amount: form.amount,
      transactionDate: form.date,
      referenceNumber: form.utrNumber,
      narration: `Settlement: UTR ${form.utrNumber}${form.remarks ? ` - ${form.remarks}` : ""}`,
    };

    if (!isOnline()) {
      addToQueue({ url: `${API}/ar/ledger`, method: "POST", body: payload, type: "settlement-entry" });
      setStep("done");
    } else {
      try {
        await mPost("/ar/ledger", payload);
        qc.invalidateQueries({ queryKey: ["m-ar-dashboard"] });
        qc.invalidateQueries({ queryKey: ["m-ar-aging"] });
        setStep("done");
      } catch (e: any) {
        alert(e.message || "Failed to record settlement");
      }
    }
    setSubmitting(false);
  };

  if (step === "done") {
    return (
      <div className="text-center py-12">
        <CheckCircle className="h-16 w-16 text-green-500 mx-auto mb-4" />
        <div className="text-lg font-bold mb-1">Settlement Recorded</div>
        <div className="text-sm text-muted-foreground mb-2">
          {formatCurrency(form.amount)} from {selectedTpa?.tpa_name || "TPA"}
        </div>
        <div className="text-xs text-muted-foreground mb-4">UTR: {form.utrNumber}</div>
        <Button onClick={() => { setStep("form"); setForm({ tpaId: "", utrNumber: "", amount: "", date: new Date().toISOString().split("T")[0], remarks: "" }); }}>
          Record Another
        </Button>
      </div>
    );
  }

  if (step === "confirm") {
    return (
      <div className="space-y-4">
        <div className="text-sm font-medium">Confirm Settlement</div>
        <div className="bg-white rounded-xl border p-4 space-y-2 text-sm">
          <div className="flex justify-between"><span className="text-muted-foreground">TPA</span><span className="font-medium">{selectedTpa?.tpa_name || "--"}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">UTR Number</span><span className="font-mono">{form.utrNumber}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Amount</span><span className="font-bold text-green-600">{formatCurrency(form.amount)}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Date</span><span>{new Date(form.date).toLocaleDateString("en-IN")}</span></div>
          {form.remarks && <div className="flex justify-between"><span className="text-muted-foreground">Remarks</span><span>{form.remarks}</span></div>}
        </div>
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <div>This will post a settlement_received transaction to the AR ledger. Please verify all details before confirming.</div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setStep("form")} className="flex-1">Back</Button>
          <Button onClick={handleSubmit} disabled={submitting} className="flex-1 bg-green-600 hover:bg-green-700">
            {submitting ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <CheckCircle className="h-4 w-4 mr-1" />}
            Confirm
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div>
        <Label className="text-xs">TPA / Insurer *</Label>
        <Select value={form.tpaId || "none"} onValueChange={(v) => setForm((f) => ({ ...f, tpaId: v === "none" ? "" : v }))}>
          <SelectTrigger className="mt-1"><SelectValue placeholder="Select TPA" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">-- Select TPA --</SelectItem>
            {tpas.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div>
        <Label className="text-xs">UTR / Reference Number *</Label>
        <Input value={form.utrNumber} onChange={(e) => setForm((f) => ({ ...f, utrNumber: e.target.value }))} className="mt-1" placeholder="Enter UTR number" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="text-xs">Amount (Rs) *</Label>
          <Input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} className="mt-1" placeholder="0.00" />
        </div>
        <div>
          <Label className="text-xs">Date *</Label>
          <Input type="date" value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} className="mt-1" />
        </div>
      </div>
      <div>
        <Label className="text-xs">Remarks (optional)</Label>
        <Textarea value={form.remarks} onChange={(e) => setForm((f) => ({ ...f, remarks: e.target.value }))} rows={2} className="mt-1" placeholder="Any additional notes..." />
      </div>
      <Button className="w-full" onClick={() => setStep("confirm")} disabled={!form.tpaId || !form.utrNumber || !form.amount}>
        <DollarSign className="h-4 w-4 mr-1" />
        Review Settlement
      </Button>
    </div>
  );
}

export function MobileDocScannerScreen() {
  const [captures, setCaptures] = useState<string[]>([]);
  const [linkType, setLinkType] = useState<"preauth" | "claim" | "">("");
  const [linkId, setLinkId] = useState("");
  const [uploading, setUploading] = useState(false);
  const [success, setSuccess] = useState(false);

  const handleCapture = (imgData: string) => {
    setCaptures((prev) => [...prev, imgData]);
  };

  const removeCapture = (idx: number) => {
    setCaptures((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleUpload = async () => {
    if (!linkType || !linkId || captures.length === 0) return;
    setUploading(true);
    try {
      for (let i = 0; i < captures.length; i++) {
        if (linkType === "preauth") {
          await mPost("/preauth/documents", {
            preauth_id: Number(linkId),
            document_name: `Mobile Scan ${i + 1}`,
            document_type: "other",
            file_url: captures[i],
            uploaded_by: "mobile",
          });
        } else if (linkType === "claim") {
          await mPost("/claims/documents", {
            claim_id: Number(linkId),
            document_name: `Mobile Scan ${i + 1}`,
            document_type: "other",
            file_url: captures[i],
            uploaded_by: "mobile",
          });
        }
      }
      setSuccess(true);
      setTimeout(() => {
        setSuccess(false);
        setCaptures([]);
        setLinkId("");
        setLinkType("");
      }, 2000);
    } catch {}
    setUploading(false);
  };

  if (success) {
    return (
      <div className="text-center py-12">
        <CheckCircle className="h-16 w-16 text-green-500 mx-auto mb-4" />
        <div className="text-lg font-bold">Documents Uploaded</div>
        <div className="text-sm text-muted-foreground">{captures.length} document(s) attached</div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="text-sm text-muted-foreground">Capture documents using your device camera and attach to a pre-auth or claim record.</div>

      <MobileDocScanner onCapture={handleCapture} buttonLabel="Capture Document" buttonClassName="w-full h-12" />

      {captures.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">{captures.length} document(s) captured</div>
          <div className="grid grid-cols-3 gap-2">
            {captures.map((cap, idx) => (
              <div key={idx} className="relative">
                <img src={cap} alt={`Scan ${idx + 1}`} className="w-full h-24 object-cover rounded-lg border" />
                <button onClick={() => removeCapture(idx)} className="absolute -top-1 -right-1 bg-red-500 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs">×</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {captures.length > 0 && (
        <div className="space-y-3 pt-2 border-t">
          <div className="text-sm font-medium">Attach to Record</div>
          <div>
            <Label className="text-xs">Record Type</Label>
            <Select value={linkType || "none"} onValueChange={(v: string) => setLinkType(v === "none" ? "" : v === "preauth" ? "preauth" : v === "claim" ? "claim" : "")}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select type" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">-- Select --</SelectItem>
                <SelectItem value="preauth">Pre-Auth Request</SelectItem>
                <SelectItem value="claim">Claim</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Record ID (numeric)</Label>
            <Input value={linkId} onChange={(e) => setLinkId(e.target.value.replace(/[^0-9]/g, ""))} className="mt-1" placeholder="Enter numeric record ID" type="tel" inputMode="numeric" />
          </div>
          <Button className="w-full" onClick={handleUpload} disabled={uploading || !linkType || !linkId || !/^\d+$/.test(linkId)}>
            {uploading ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Camera className="h-4 w-4 mr-1" />}
            Upload {captures.length} Document(s)
          </Button>
        </div>
      )}
    </div>
  );
}
