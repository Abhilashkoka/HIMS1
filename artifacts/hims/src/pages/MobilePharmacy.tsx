import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BarcodeScanner } from "@/components/BarcodeScanner";
import {
  Search, CheckCircle, XCircle, AlertTriangle, Clock,
  Loader2, ChevronRight, Pill, MapPin, Thermometer,
  ClipboardCheck, Shield, ListChecks, Package, FileText, User
} from "lucide-react";
import { addToQueue } from "@/lib/offlineQueue";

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

export function PrescriptionQueue() {
  const [filter, setFilter] = useState("pending");
  const { data: queue, isLoading, refetch } = useQuery({ queryKey: ["m-rx-queue", filter], queryFn: () => mFetch("/pharmacy/prescriptions/queue") });
  const [accepting, setAccepting] = useState<number | null>(null);

  const handleAccept = async (id: number) => {
    setAccepting(id);
    try {
      await mPost(`/pharmacy/dispensing/orders`, { prescription_id: id });
      refetch();
    } catch { }
    setAccepting(null);
  };

  const statusColor: Record<string, string> = {
    pending: "bg-amber-100 text-amber-800",
    queued: "bg-blue-100 text-blue-800",
    in_progress: "bg-purple-100 text-purple-800",
    dispensed: "bg-green-100 text-green-800",
  };

  const filtered = (queue || []).filter((rx: any) => {
    if (filter === "pending") return rx.status === "pending" || rx.status === "queued";
    return rx.status === filter;
  });

  return (
    <div className="space-y-3">
      <div className="flex gap-2 overflow-x-auto pb-1">
        {["pending", "in_progress", "dispensed"].map(s => (
          <button key={s} onClick={() => setFilter(s)} className={`text-xs px-3 py-1.5 rounded-full whitespace-nowrap ${filter === s ? "bg-slate-900 text-white" : "bg-gray-200 text-gray-700"}`}>
            {s === "pending" ? "Pending" : s === "in_progress" ? "Processing" : "Dispensed"}
          </button>
        ))}
      </div>

      <div className="text-xs text-muted-foreground">{filtered.length} prescription(s)</div>

      {isLoading ? <Loader2 className="h-6 w-6 animate-spin mx-auto mt-8" /> : filtered.length === 0 ? <Empty label="No prescriptions in queue" /> : (
        <div className="space-y-2">
          {filtered.map((rx: any) => (
            <div key={rx.id} className="bg-white rounded-xl border p-3 active:bg-gray-50">
              <div className="flex items-start justify-between mb-2">
                <div>
                  <div className="font-semibold text-sm">{rx.patient_name || `Patient #${rx.patient_id || rx.pharm_patient_id}`}</div>
                  <div className="text-xs text-muted-foreground">Dr. {rx.doctor_name || "Unknown"}</div>
                </div>
                <Badge text={rx.status} color={statusColor[rx.status] || "bg-gray-100 text-gray-700"} />
              </div>
              <div className="text-xs text-muted-foreground mb-2">
                {rx.items_count || rx.item_count || "?"} item(s) -- {rx.created_at ? new Date(rx.created_at).toLocaleString("en-IN", { hour: "2-digit", minute: "2-digit" }) : ""}
              </div>
              {(rx.status === "pending" || rx.status === "queued") && (
                <Button size="sm" className="w-full h-9 text-xs" onClick={() => handleAccept(rx.id)} disabled={accepting === rx.id}>
                  {accepting === rx.id ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <CheckCircle className="h-3 w-3 mr-1" />}
                  Accept & Start Processing
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function QuickDispense() {
  const [step, setStep] = useState<"scan" | "review" | "confirm" | "done">("scan");
  const [rxId, setRxId] = useState("");
  const [rxData, setRxData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [otp, setOtp] = useState("");
  const [dispensing, setDispensing] = useState(false);

  const handleScan = (code: string) => {
    setRxId(code);
    lookupRx(code);
  };

  const lookupRx = async (id: string) => {
    setLoading(true); setError("");
    try {
      const data = await mFetch(`/pharmacy/prescriptions/${id}`);
      setRxData(data);
      setStep("review");
    } catch {
      setError("Prescription not found. Check ID and try again.");
    }
    setLoading(false);
  };

  const handleDispense = async () => {
    if (!rxData) return;
    setDispensing(true);
    try {
      await mPost(`/pharmacy/prescriptions/${rxData.id}/dispense`, { otp_confirmed: otp.length >= 4, otp_code: otp });
      setStep("done");
    } catch (e: any) {
      setError(e.message || "Dispense failed");
    }
    setDispensing(false);
  };

  if (step === "done") {
    return (
      <div className="text-center py-12">
        <CheckCircle className="h-16 w-16 text-green-500 mx-auto mb-4" />
        <div className="text-lg font-bold mb-1">Dispensed Successfully</div>
        <div className="text-sm text-muted-foreground mb-4">Prescription #{rxData?.id} has been dispensed</div>
        <Button onClick={() => { setStep("scan"); setRxData(null); setRxId(""); setOtp(""); }}>Scan Next</Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {step === "scan" && (
        <>
          <BarcodeScanner onScan={handleScan} label="Scan Prescription QR/Barcode" />
          <div className="text-center text-xs text-muted-foreground my-2">-- or enter manually --</div>
          <div className="flex gap-2">
            <Input placeholder="Prescription ID" value={rxId} onChange={e => setRxId(e.target.value)} className="flex-1" />
            <Button onClick={() => lookupRx(rxId)} disabled={!rxId || loading}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Lookup"}
            </Button>
          </div>
        </>
      )}

      {error && <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700">{error}</div>}

      {step === "review" && rxData && (
        <div className="space-y-3">
          <div className="bg-white rounded-xl border p-4">
            <div className="flex justify-between items-start mb-3">
              <div>
                <div className="font-bold text-base">{rxData.patient_name || `Patient #${rxData.pharm_patient_id}`}</div>
                <div className="text-xs text-muted-foreground">Dr. {rxData.doctor_name || "Unknown"}</div>
              </div>
              <Badge text={`Rx #${rxData.id}`} color="bg-blue-100 text-blue-800" />
            </div>

            <div className="text-xs font-semibold text-muted-foreground mb-2 uppercase tracking-wide">Items to Dispense</div>
            <div className="space-y-2">
              {(rxData.items || []).map((item: any, i: number) => (
                <div key={i} className="bg-gray-50 rounded-lg p-3">
                  <div className="flex justify-between">
                    <div className="font-medium text-sm">{item.drug_name || item.brand_name}</div>
                    <div className="text-sm font-bold">{item.qty_prescribed || item.quantity} units</div>
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">{item.dosage || ""} {item.frequency || ""} {item.duration ? `x ${item.duration}` : ""}</div>
                  {item.batch_no && <div className="text-xs mt-1">Batch: {item.batch_no} | Exp: {item.expiry_date ? new Date(item.expiry_date).toLocaleDateString("en-IN") : "-"}</div>}
                </div>
              ))}
            </div>
          </div>

          <Button className="w-full" onClick={() => setStep("confirm")}>
            <ChevronRight className="h-4 w-4 mr-1" />Proceed to Confirm
          </Button>
          <Button variant="outline" className="w-full" onClick={() => { setStep("scan"); setRxData(null); }}>Back</Button>
        </div>
      )}

      {step === "confirm" && (
        <div className="space-y-4">
          <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
            <div className="font-semibold text-sm mb-1">Patient Confirmation</div>
            <div className="text-xs text-muted-foreground mb-3">Enter patient OTP or verification code to confirm handover</div>
            <Input placeholder="Enter OTP (4+ digits)" value={otp} onChange={e => setOtp(e.target.value)} className="text-center text-lg tracking-widest" maxLength={6} />
          </div>

          <Button className="w-full h-12 text-base" onClick={handleDispense} disabled={dispensing}>
            {dispensing ? <Loader2 className="h-5 w-5 animate-spin mr-2" /> : <CheckCircle className="h-5 w-5 mr-2" />}
            Confirm Dispense
          </Button>
          <Button variant="outline" className="w-full" onClick={() => setStep("review")}>Back to Review</Button>
        </div>
      )}
    </div>
  );
}

export function PharmStockLookup() {
  const [query, setQuery] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [showScanner, setShowScanner] = useState(false);

  const { data: results, isLoading } = useQuery({
    queryKey: ["m-pharm-stock", searchTerm],
    queryFn: () => searchTerm.length >= 2 ? mFetch(`/pharmacy/branches/stock/cross-lookup?q=${encodeURIComponent(searchTerm)}`) : Promise.resolve([]),
    enabled: searchTerm.length >= 2,
  });

  const handleScan = (code: string) => {
    setQuery(code);
    setSearchTerm(code);
    setShowScanner(false);
  };

  const grouped: Record<string, any[]> = {};
  (results || []).forEach((r: any) => {
    const key = `${r.drug_id}-${r.brand_name}`;
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(r);
  });

  return (
    <div className="space-y-3">
      {showScanner && <BarcodeScanner onScan={handleScan} label="Scan drug barcode" />}

      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search drug name..."
            onKeyDown={e => e.key === "Enter" && setSearchTerm(query)} />
        </div>
        <Button variant="outline" onClick={() => setShowScanner(!showScanner)} className="px-3">
          <Package className="h-4 w-4" />
        </Button>
        <Button onClick={() => setSearchTerm(query)} disabled={query.length < 2}>Go</Button>
      </div>

      {isLoading && <Loader2 className="h-6 w-6 animate-spin mx-auto mt-6" />}

      {searchTerm && Object.keys(grouped).length === 0 && !isLoading && (
        <Empty label={`No stock found for "${searchTerm}"`} />
      )}

      {Object.entries(grouped).map(([key, stocks]) => (
        <div key={key} className="bg-white rounded-xl border overflow-hidden">
          <div className="p-3 border-b bg-gray-50">
            <div className="font-semibold text-sm">{stocks[0].brand_name}</div>
            <div className="text-xs text-muted-foreground">{stocks[0].generic_name} -- {stocks[0].strength} {stocks[0].dosage_form}</div>
          </div>
          {stocks.map((s: any, i: number) => (
            <div key={i} className="p-3 border-b last:border-0 text-xs">
              <div className="flex justify-between mb-1">
                <div className="font-medium flex items-center gap-1"><MapPin className="h-3 w-3" />{s.pharmacy_name}</div>
                <div className="font-bold text-base text-green-700">{s.qty_available}</div>
              </div>
              <div className="flex gap-3 text-muted-foreground">
                <span>Batch: {s.batch_no}</span>
                <span>Exp: {s.expiry_date ? new Date(s.expiry_date).toLocaleDateString("en-IN") : "-"}</span>
                <span>MRP: Rs {Number(s.mrp).toFixed(2)}</span>
              </div>
              {s.rack_code && <div className="mt-1 flex items-center gap-1"><MapPin className="h-3 w-3" />Rack: {s.rack_code}</div>}
            </div>
          ))}
          <div className="p-2 bg-blue-50 text-xs text-center font-medium text-blue-800">
            Total across all: {stocks.reduce((t: number, s: any) => t + Number(s.qty_available), 0)} units
          </div>
        </div>
      ))}
    </div>
  );
}

export function NearExpiryAlerts() {
  const { data, isLoading } = useQuery({ queryKey: ["m-near-expiry"], queryFn: () => mFetch("/pharmacy/inventory/near-expiry?tier=all") });

  const tiers: Record<string, { label: string; color: string }> = {
    expired: { label: "Expired", color: "bg-red-100 text-red-800 border-red-200" },
    critical: { label: "Critical (<7d)", color: "bg-orange-100 text-orange-800 border-orange-200" },
    warning: { label: "Warning (<15d)", color: "bg-amber-100 text-amber-800 border-amber-200" },
    watch: { label: "Watch (<30d)", color: "bg-yellow-100 text-yellow-800 border-yellow-200" },
  };

  const items = Array.isArray(data) ? data : (data?.items || []);

  const categorize = (item: any) => {
    if (!item.expiry_date) return "watch";
    const days = Math.ceil((new Date(item.expiry_date).getTime() - Date.now()) / 86400000);
    if (days <= 0) return "expired";
    if (days <= 7) return "critical";
    if (days <= 15) return "warning";
    return "watch";
  };

  const grouped: Record<string, any[]> = { expired: [], critical: [], warning: [], watch: [] };
  items.forEach((item: any) => {
    const tier = categorize(item);
    grouped[tier].push(item);
  });

  if (isLoading) return <Loader2 className="h-6 w-6 animate-spin mx-auto mt-8" />;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-4 gap-2">
        {Object.entries(tiers).map(([key, info]) => (
          <div key={key} className={`text-center p-2 rounded-lg border ${info.color}`}>
            <div className="text-lg font-bold">{grouped[key].length}</div>
            <div className="text-[10px]">{info.label}</div>
          </div>
        ))}
      </div>

      {Object.entries(grouped).filter(([, list]) => list.length > 0).map(([tier, list]) => (
        <div key={tier}>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">{tiers[tier].label}</div>
          <div className="space-y-2">
            {list.slice(0, 20).map((item: any, i: number) => {
              const days = item.expiry_date ? Math.ceil((new Date(item.expiry_date).getTime() - Date.now()) / 86400000) : 0;
              return (
                <div key={i} className={`bg-white rounded-xl border p-3 ${tier === "expired" ? "border-red-200" : ""}`}>
                  <div className="flex justify-between items-start">
                    <div>
                      <div className="font-medium text-sm">{item.brand_name || item.item_name || item.drug_name}</div>
                      <div className="text-xs text-muted-foreground">Batch: {item.batch_no} | Qty: {item.qty_available}</div>
                    </div>
                    <div className={`text-right ${days <= 0 ? "text-red-600" : days <= 7 ? "text-orange-600" : "text-amber-600"}`}>
                      <div className="text-sm font-bold">{days <= 0 ? "EXPIRED" : `${days}d`}</div>
                      <div className="text-[10px]">{item.expiry_date ? new Date(item.expiry_date).toLocaleDateString("en-IN") : ""}</div>
                    </div>
                  </div>
                  {item.rack_code && <div className="text-xs text-muted-foreground mt-1"><MapPin className="h-3 w-3 inline mr-1" />{item.rack_code}</div>}
                </div>
              );
            })}
          </div>
        </div>
      ))}

      {items.length === 0 && <Empty label="No near-expiry items found" />}
    </div>
  );
}

export function NarcoticLogEntry() {
  const [form, setForm] = useState({
    drug_name: "", batch_no: "", transaction_type: "issue",
    quantity: "", patient_name: "", patient_id: "",
    prescriber: "", witness: "", remarks: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);

  const { data: drugs } = useQuery({ queryKey: ["m-narc-drugs"], queryFn: () => mFetch("/pharmacy/drugs?schedule=narcotic") });

  const handleSubmit = async () => {
    if (!form.drug_name || !form.quantity) return;
    setSubmitting(true);
    try {
      if (navigator.onLine) {
        await mPost("/pharmacy/narcotic-log", {
          drug_name: form.drug_name,
          batch_no: form.batch_no,
          transaction_type: form.transaction_type,
          quantity: Number(form.quantity),
          patient_name: form.patient_name,
          patient_id: form.patient_id,
          prescriber: form.prescriber,
          witness: form.witness,
          remarks: form.remarks,
        });
      } else {
        addToQueue({
          url: "/pharmacy/narcotic-log",
          method: "POST",
          body: { ...form, quantity: Number(form.quantity) },
          type: "narcotic-log",
        });
      }
      setSuccess(true);
      setTimeout(() => {
        setSuccess(false);
        setForm({ drug_name: "", batch_no: "", transaction_type: "issue", quantity: "", patient_name: "", patient_id: "", prescriber: "", witness: "", remarks: "" });
      }, 2000);
    } catch { }
    setSubmitting(false);
  };

  if (success) {
    return (
      <div className="text-center py-12">
        <CheckCircle className="h-16 w-16 text-green-500 mx-auto mb-4" />
        <div className="text-lg font-bold">Entry Recorded</div>
        <div className="text-sm text-muted-foreground">Narcotic transaction logged successfully</div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-800 flex items-start gap-2">
        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
        <div>NDPS Act Compliance: All narcotic transactions must be recorded with patient details and witness information.</div>
      </div>

      <div className="space-y-2.5">
        <div>
          <Label className="text-xs">Drug Name</Label>
          {drugs && drugs.length > 0 ? (
            <Select value={form.drug_name} onValueChange={v => setForm({ ...form, drug_name: v })}>
              <SelectTrigger className="h-10"><SelectValue placeholder="Select narcotic drug" /></SelectTrigger>
              <SelectContent>
                {drugs.map((d: any) => <SelectItem key={d.id} value={d.brand_name}>{d.brand_name} ({d.generic_name})</SelectItem>)}
              </SelectContent>
            </Select>
          ) : (
            <Input value={form.drug_name} onChange={e => setForm({ ...form, drug_name: e.target.value })} placeholder="Drug name" />
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div><Label className="text-xs">Batch No</Label><Input value={form.batch_no} onChange={e => setForm({ ...form, batch_no: e.target.value })} /></div>
          <div>
            <Label className="text-xs">Transaction Type</Label>
            <Select value={form.transaction_type} onValueChange={v => setForm({ ...form, transaction_type: v })}>
              <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="receipt">Receipt</SelectItem>
                <SelectItem value="issue">Issue to Patient</SelectItem>
                <SelectItem value="return">Return</SelectItem>
                <SelectItem value="destruction">Destruction</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div><Label className="text-xs">Quantity</Label><Input type="number" value={form.quantity} onChange={e => setForm({ ...form, quantity: e.target.value })} /></div>

        {form.transaction_type === "issue" && (
          <div className="grid grid-cols-2 gap-2">
            <div><Label className="text-xs">Patient Name</Label><Input value={form.patient_name} onChange={e => setForm({ ...form, patient_name: e.target.value })} /></div>
            <div><Label className="text-xs">Patient ID</Label><Input value={form.patient_id} onChange={e => setForm({ ...form, patient_id: e.target.value })} /></div>
          </div>
        )}

        <div><Label className="text-xs">Prescriber / Doctor</Label><Input value={form.prescriber} onChange={e => setForm({ ...form, prescriber: e.target.value })} /></div>
        <div><Label className="text-xs">Witness Name</Label><Input value={form.witness} onChange={e => setForm({ ...form, witness: e.target.value })} /></div>
        <div><Label className="text-xs">Remarks</Label><Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} rows={2} /></div>
      </div>

      <Button className="w-full h-12" onClick={handleSubmit} disabled={submitting || !form.drug_name || !form.quantity}>
        {submitting ? <Loader2 className="h-5 w-5 animate-spin mr-2" /> : <FileText className="h-5 w-5 mr-2" />}
        Record Narcotic Entry
      </Button>
    </div>
  );
}

export function CounsellingChecklist() {
  const [patientSearch, setPatientSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [category, setCategory] = useState("general");
  const [checklist, setChecklist] = useState<{ item: string; checked: boolean }[]>([]);
  const [notes, setNotes] = useState("");
  const [understanding, setUnderstanding] = useState("good");
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);

  const { data: patients } = useQuery({
    queryKey: ["m-counsel-patients", patientSearch],
    queryFn: () => patientSearch.length >= 2 ? mFetch(`/pharmacy/patients?q=${encodeURIComponent(patientSearch)}`) : Promise.resolve([]),
    enabled: patientSearch.length >= 2,
  });

  const { data: checklistItems } = useQuery({
    queryKey: ["m-checklist", category],
    queryFn: () => mFetch(`/pharmacy/counselling/checklist/${category}`),
  });

  useEffect(() => {
    if (checklistItems && Array.isArray(checklistItems)) {
      setChecklist(checklistItems.map((item: any) => ({ item: typeof item === "string" ? item : item.item || item.label, checked: false })));
    }
  }, [checklistItems]);

  const toggleItem = (idx: number) => {
    const updated = [...checklist];
    updated[idx] = { ...updated[idx], checked: !updated[idx].checked };
    setChecklist(updated);
  };

  const handleSubmit = async () => {
    if (!selectedPatient) return;
    setSubmitting(true);
    try {
      await mPost("/pharmacy/counselling/sessions", {
        pharm_patient_id: selectedPatient.id,
        category,
        checklist_items: checklist,
        counsellor_notes: notes,
        understanding_level: understanding,
        language: "English",
      });
      setSuccess(true);
      setTimeout(() => {
        setSuccess(false);
        setSelectedPatient(null);
        setNotes("");
        setChecklist([]);
      }, 2000);
    } catch { }
    setSubmitting(false);
  };

  if (success) {
    return (
      <div className="text-center py-12">
        <CheckCircle className="h-16 w-16 text-green-500 mx-auto mb-4" />
        <div className="text-lg font-bold">Session Recorded</div>
        <div className="text-sm text-muted-foreground">Counselling checklist completed</div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {!selectedPatient ? (
        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-9" value={patientSearch} onChange={e => setPatientSearch(e.target.value)} placeholder="Search patient by name or phone..." />
          </div>
          {(patients || []).length > 0 && (
            <div className="space-y-1">
              {(patients || []).slice(0, 10).map((p: any) => (
                <button key={p.id} onClick={() => setSelectedPatient(p)} className="w-full bg-white rounded-lg border p-3 text-left flex items-center gap-3 active:bg-gray-50">
                  <User className="h-8 w-8 text-muted-foreground bg-gray-100 rounded-full p-1.5" />
                  <div>
                    <div className="font-medium text-sm">{p.name}</div>
                    <div className="text-xs text-muted-foreground">{p.phone || ""} {p.age ? `| ${p.age}y` : ""} {p.gender || ""}</div>
                  </div>
                  <ChevronRight className="h-4 w-4 ml-auto text-muted-foreground" />
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="bg-blue-50 rounded-xl p-3 flex items-center gap-3">
            <User className="h-8 w-8 text-blue-600 bg-blue-100 rounded-full p-1.5" />
            <div>
              <div className="font-medium text-sm">{selectedPatient.name}</div>
              <div className="text-xs text-muted-foreground">{selectedPatient.phone || ""}</div>
            </div>
            <button onClick={() => setSelectedPatient(null)} className="ml-auto text-xs text-blue-600">Change</button>
          </div>

          <div>
            <Label className="text-xs">Category</Label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="general">General</SelectItem>
                <SelectItem value="antibiotic">Antibiotic</SelectItem>
                <SelectItem value="chronic">Chronic Disease</SelectItem>
                <SelectItem value="insulin">Insulin / Diabetes</SelectItem>
                <SelectItem value="inhaler">Inhaler / Respiratory</SelectItem>
                <SelectItem value="narcotic">Narcotic / Controlled</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="bg-white rounded-xl border overflow-hidden">
            <div className="p-3 border-b bg-gray-50 text-xs font-semibold uppercase tracking-wide">Checklist</div>
            {checklist.length === 0 ? (
              <div className="p-4 text-center text-sm text-muted-foreground">No checklist items for this category</div>
            ) : (
              checklist.map((item, i) => (
                <button key={i} onClick={() => toggleItem(i)} className="w-full flex items-center gap-3 p-3 border-b last:border-0 text-left active:bg-gray-50">
                  <div className={`h-5 w-5 rounded border-2 flex items-center justify-center shrink-0 ${item.checked ? "bg-green-500 border-green-500" : "border-gray-300"}`}>
                    {item.checked && <CheckCircle className="h-3 w-3 text-white" />}
                  </div>
                  <span className={`text-sm ${item.checked ? "line-through text-muted-foreground" : ""}`}>{item.item}</span>
                </button>
              ))
            )}
          </div>

          <div>
            <Label className="text-xs">Understanding Level</Label>
            <Select value={understanding} onValueChange={setUnderstanding}>
              <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="excellent">Excellent</SelectItem>
                <SelectItem value="good">Good</SelectItem>
                <SelectItem value="fair">Fair</SelectItem>
                <SelectItem value="poor">Poor -- Needs Follow-up</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div><Label className="text-xs">Counsellor Notes</Label><Textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} placeholder="Additional notes..." /></div>

          <Button className="w-full h-12" onClick={handleSubmit} disabled={submitting}>
            {submitting ? <Loader2 className="h-5 w-5 animate-spin mr-2" /> : <ClipboardCheck className="h-5 w-5 mr-2" />}
            Complete Counselling Session
          </Button>
        </div>
      )}
    </div>
  );
}

export function PharmTempLog() {
  const [form, setForm] = useState({ zone: "refrigerated", temperature: "", location: "pharmacy_fridge_1", remarks: "" });
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [breach, setBreach] = useState(false);

  const zones: Record<string, { label: string; min: number; max: number }> = {
    refrigerated: { label: "Refrigerator (2-8C)", min: 2, max: 8 },
    frozen: { label: "Freezer (-25 to -15C)", min: -25, max: -15 },
    ambient: { label: "Room Temp (15-25C)", min: 15, max: 25 },
  };

  const handleSubmit = async () => {
    const temp = parseFloat(form.temperature);
    if (isNaN(temp)) return;
    setSubmitting(true);

    const zone = zones[form.zone];
    const isBreach = temp < zone.min || temp > zone.max;
    setBreach(isBreach);

    try {
      const payload = {
        zone_name: form.zone,
        temperature: temp,
        location: form.location,
        remarks: form.remarks || (isBreach ? "BREACH DETECTED" : ""),
        is_breach: isBreach,
      };
      if (navigator.onLine) {
        await mPost("/inventory/cold-chain/temp-logs", payload);
      } else {
        addToQueue({ url: "/inventory/cold-chain/temp-logs", method: "POST", body: payload, type: "cold-chain-temp-log" });
      }
      setSuccess(true);
      setTimeout(() => {
        setSuccess(false);
        setBreach(false);
        setForm({ zone: "refrigerated", temperature: "", location: "pharmacy_fridge_1", remarks: "" });
      }, 3000);
    } catch { }
    setSubmitting(false);
  };

  if (success) {
    return (
      <div className="text-center py-12">
        {breach ? (
          <>
            <AlertTriangle className="h-16 w-16 text-red-500 mx-auto mb-4" />
            <div className="text-lg font-bold text-red-600">Temperature Breach!</div>
            <div className="text-sm text-muted-foreground">Alert sent to supervisors. Investigate immediately.</div>
          </>
        ) : (
          <>
            <CheckCircle className="h-16 w-16 text-green-500 mx-auto mb-4" />
            <div className="text-lg font-bold">Temperature Logged</div>
            <div className="text-sm text-muted-foreground">Reading within acceptable range</div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-xs text-blue-800 flex items-start gap-2">
        <Thermometer className="h-4 w-4 mt-0.5 shrink-0" />
        <div>Pharmacy cold chain monitoring. Record temperatures at scheduled intervals.</div>
      </div>

      <div>
        <Label className="text-xs">Storage Zone</Label>
        <Select value={form.zone} onValueChange={v => setForm({ ...form, zone: v })}>
          <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(zones).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      <div>
        <Label className="text-xs">Location</Label>
        <Select value={form.location} onValueChange={v => setForm({ ...form, location: v })}>
          <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="pharmacy_fridge_1">Pharmacy Fridge 1</SelectItem>
            <SelectItem value="pharmacy_fridge_2">Pharmacy Fridge 2</SelectItem>
            <SelectItem value="pharmacy_freezer">Pharmacy Freezer</SelectItem>
            <SelectItem value="ward_fridge">Ward Pharmacy Fridge</SelectItem>
            <SelectItem value="emergency_fridge">Emergency Pharmacy Fridge</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div>
        <Label className="text-xs">Temperature (Celsius)</Label>
        <Input type="number" step="0.1" value={form.temperature} onChange={e => setForm({ ...form, temperature: e.target.value })}
          placeholder={`Expected: ${zones[form.zone].min} to ${zones[form.zone].max}C`} className="text-lg h-12 text-center" />
        {form.temperature && (parseFloat(form.temperature) < zones[form.zone].min || parseFloat(form.temperature) > zones[form.zone].max) && (
          <div className="text-xs text-red-600 mt-1 flex items-center gap-1"><AlertTriangle className="h-3 w-3" />Outside acceptable range!</div>
        )}
      </div>

      <div><Label className="text-xs">Remarks</Label><Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} rows={2} /></div>

      <Button className="w-full h-12" onClick={handleSubmit} disabled={submitting || !form.temperature}>
        {submitting ? <Loader2 className="h-5 w-5 animate-spin mr-2" /> : <Thermometer className="h-5 w-5 mr-2" />}
        Log Temperature
      </Button>
    </div>
  );
}

export function MyPharmTasks() {
  const { data: queue } = useQuery({ queryKey: ["m-tasks-queue"], queryFn: () => mFetch("/pharmacy/prescriptions/queue") });
  const { data: nearExpiry } = useQuery({ queryKey: ["m-tasks-expiry"], queryFn: () => mFetch("/pharmacy/inventory/near-expiry?tier=critical") });
  const { data: counselling } = useQuery({ queryKey: ["m-tasks-counsel"], queryFn: () => mFetch("/pharmacy/counselling/sessions?status=pending") });
  const { data: transfers } = useQuery({ queryKey: ["m-tasks-transfers"], queryFn: () => mFetch("/pharmacy/transfers?status=requested") });

  const pendingRx = (queue || []).filter((r: any) => r.status === "pending" || r.status === "queued").length;
  const expiryItems = Array.isArray(nearExpiry) ? nearExpiry : (nearExpiry?.items || []);
  const expiryCount = expiryItems.length;
  const pendingCounsel = Array.isArray(counselling) ? counselling.filter((c: any) => c.status === "pending" || c.follow_up_required).length : 0;
  const pendingTransfers = Array.isArray(transfers) ? transfers.length : 0;

  const tasks = [
    { label: "Pending Prescriptions", count: pendingRx, icon: <Pill className="h-5 w-5" />, color: "bg-blue-500", urgent: pendingRx > 5 },
    { label: "Near-Expiry Drugs", count: expiryCount, icon: <AlertTriangle className="h-5 w-5" />, color: "bg-red-500", urgent: expiryCount > 0 },
    { label: "Pending Counselling", count: pendingCounsel, icon: <ClipboardCheck className="h-5 w-5" />, color: "bg-purple-500", urgent: false },
    { label: "Transfer Requests", count: pendingTransfers, icon: <Package className="h-5 w-5" />, color: "bg-indigo-500", urgent: false },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        {tasks.map((t, i) => (
          <div key={i} className={`bg-white rounded-xl border p-4 ${t.urgent ? "border-red-300 bg-red-50" : ""}`}>
            <div className={`${t.color} text-white rounded-lg w-10 h-10 flex items-center justify-center mb-2`}>{t.icon}</div>
            <div className="text-2xl font-bold">{t.count}</div>
            <div className="text-xs text-muted-foreground">{t.label}</div>
          </div>
        ))}
      </div>

      <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Recent Prescriptions</div>
      <div className="space-y-2">
        {(queue || []).slice(0, 5).map((rx: any) => (
          <div key={rx.id} className="bg-white rounded-xl border p-3 flex items-center gap-3">
            <div className={`h-2 w-2 rounded-full ${rx.status === "pending" ? "bg-amber-500" : rx.status === "in_progress" ? "bg-blue-500" : "bg-green-500"}`} />
            <div className="flex-1">
              <div className="font-medium text-sm">{rx.patient_name || `Patient #${rx.patient_id || rx.pharm_patient_id}`}</div>
              <div className="text-xs text-muted-foreground">{rx.items_count || "?"} items -- {rx.status}</div>
            </div>
            <Clock className="h-4 w-4 text-muted-foreground" />
          </div>
        ))}
        {(!queue || queue.length === 0) && <Empty label="No pending tasks" />}
      </div>
    </div>
  );
}
