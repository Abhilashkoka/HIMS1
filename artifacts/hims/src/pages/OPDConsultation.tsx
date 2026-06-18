import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useRef, useCallback } from "react";
import { TestCatalogPicker, tryAutoMapCatalog, type CatalogMatch } from "@/components/TestCatalogPicker";
import { SymptomPhotosPanel } from "@/components/SymptomPhotosPanel";
import { IncludedSymptomPhotos } from "@/components/IncludedSymptomPhotos";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

interface ConsultationProps {
  visitId: number;
  visitStatus: string;
  patientName: string;
  onConsultationSaved: () => void;
}

interface Prescription {
  drug_name: string; dosage: string; frequency: string; duration: string; route: string; instructions: string;
}

interface Investigation {
  test_name: string; urgency: string; notes: string;
  category?: "pathology" | "radiology";
  /** Catalog row id once the doctor (or auto-mapper) has resolved this entry
   *  against path_test_master / investigation_master. Required by the OPD
   *  finalize validator — items without it cannot be finalized. */
  catalog_id?: number;
}

interface AiRxSuggestion extends Prescription { _id: string; }
interface AiInvSuggestion extends Investigation {
  _id: string;
  category: "pathology" | "radiology";
  /** True if the AI's raw test_name did not auto-resolve to the catalog and
   *  the doctor must pick a match before this suggestion can be accepted. */
  needs_picking?: boolean;
  /** Original AI-suggested name, kept for the audit trail / tooltip when the
   *  test_name has been swapped by auto-mapping. */
  ai_original_name?: string;
  /** Monotonic version bumped on every user action that would invalidate an
   *  in-flight auto-map response (category switch, manual pick, etc). Stale
   *  auto-map callbacks compare against this and bail. */
  map_version?: number;
}

const RADIOLOGY_KEYWORDS = [
  "x-ray", "xray", " ct ", "ct scan", "ct ", "mri", "ultrasound", "usg",
  "doppler", "mammogram", "mammography", "fluoroscopy", "dexa", "bone density",
  "pet ", "pet-ct", "pet scan", "angiogram", "angiography", "ivp", "barium",
  "hsg", "echo ", "echocardiogram", "tee", "cect", "mrcp", "ercp scan",
];

function classifyInvestigation(name: string): "pathology" | "radiology" {
  const n = ` ${(name || "").toLowerCase()} `;
  return RADIOLOGY_KEYWORDS.some(k => n.includes(k)) ? "radiology" : "pathology";
}

let _suggIdCounter = 0;
const nextSuggId = () => `s${Date.now()}_${++_suggIdCounter}`;

interface ConsultationForm {
  subjective: string; objective: string; assessment: string; plan: string;
  doctor_notes: string; follow_up_date: string; follow_up_notes: string;
}

const emptyForm: ConsultationForm = {
  subjective: "", objective: "", assessment: "", plan: "",
  doctor_notes: "", follow_up_date: "", follow_up_notes: "",
};

const emptyRx: Prescription = { drug_name: "", dosage: "", frequency: "BD", duration: "5 days", route: "oral", instructions: "" };
const emptyInv: Investigation = { test_name: "", urgency: "routine", notes: "", category: "pathology" };

const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

export default function OPDConsultation({ visitId, visitStatus, patientName, onConsultationSaved }: ConsultationProps) {
  const [form, setForm] = useState<ConsultationForm>(emptyForm);
  const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
  const [investigations, setInvestigations] = useState<Investigation[]>([]);
  const [aiRxQueue, setAiRxQueue] = useState<AiRxSuggestion[]>([]);
  const [aiInvQueue, setAiInvQueue] = useState<AiInvSuggestion[]>([]);
  const [aiDxQueue, setAiDxQueue] = useState<string[]>([]);
  const [finalizing, setFinalizing] = useState(false);
  const [finalized, setFinalized] = useState<{ rx: number; path: number; rad: number } | null>(null);
  const [diagnosisCodes, setDiagnosisCodes] = useState<string[]>([]);
  const [newDiagnosis, setNewDiagnosis] = useState("");
  const [loading, setLoading] = useState(false);
  const [existing, setExisting] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [asrText, setAsrText] = useState("");
  const [asrLoading, setAsrLoading] = useState(false);
  const [activeSection, setActiveSection] = useState<"soap" | "rx" | "inv" | "photos">("soap");
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [interimTranscript, setInterimTranscript] = useState("");
  const recognitionRef = useRef<any>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const finalTranscriptRef = useRef("");
  const isRecordingRef = useRef(false);

  const canEdit = ["nurse_assessed", "in_consultation"].includes(visitStatus);

  const startRecording = useCallback(() => {
    if (!SpeechRecognitionAPI) {
      setMessage({ type: "error", text: "Speech recognition is not supported in this browser. Please use Chrome or Edge." });
      setTimeout(() => setMessage(null), 4000);
      return;
    }
    const recognition = new SpeechRecognitionAPI();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-IN";
    recognition.maxAlternatives = 1;

    finalTranscriptRef.current = asrText ? asrText + " " : "";

    recognition.onresult = (event: any) => {
      let interim = "";
      let finalChunk = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const t = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalChunk += t + " ";
        } else {
          interim += t;
        }
      }
      if (finalChunk) {
        finalTranscriptRef.current += finalChunk;
        setAsrText(finalTranscriptRef.current.trim());
      }
      setInterimTranscript(interim);
    };

    recognition.onerror = (event: any) => {
      if (event.error !== "no-speech" && event.error !== "aborted") {
        setMessage({ type: "error", text: `Recording error: ${event.error}` });
        setTimeout(() => setMessage(null), 4000);
      }
    };

    recognition.onend = () => {
      if (isRecordingRef.current) {
        try { recognition.start(); } catch {}
      }
    };

    recognitionRef.current = recognition;
    recognition.start();
    isRecordingRef.current = true;
    setIsRecording(true);
    setRecordingDuration(0);
    setInterimTranscript("");
    timerRef.current = setInterval(() => {
      setRecordingDuration(prev => prev + 1);
    }, 1000);
  }, [asrText, isRecording]);

  const runAiSummarizeRef = useRef<((transcript: string) => Promise<void>) | undefined>(undefined);

  runAiSummarizeRef.current = async (transcript: string) => {
    if (!transcript.trim()) return;
    setAsrLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/consultation`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          ...form, prescriptions, investigations_ordered: investigations,
          diagnosis_codes: diagnosisCodes, asr_transcript: transcript,
        }),
      });
      if (r.ok) setExisting(true);

      const sr = await authFetch(`${API}/api/opd/medasr/summarize`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({ transcript, patient_context: patientName }),
      });
      if (sr.ok) {
        const data = await sr.json();
        setForm(prev => ({
          ...prev,
          subjective: data.subjective || prev.subjective,
          objective: data.objective || prev.objective,
          assessment: data.assessment || prev.assessment,
          plan: data.plan || prev.plan,
          follow_up_date: data.follow_up_date || prev.follow_up_date,
          follow_up_notes: data.follow_up_notes || prev.follow_up_notes,
        }));
        if (data.diagnosis_codes?.length) {
          const newDx = data.diagnosis_codes.filter((c: string) => !diagnosisCodes.includes(c));
          if (newDx.length) setAiDxQueue(prev => Array.from(new Set([...prev, ...newDx])));
        }
        if (data.prescriptions?.length) {
          const validRx: AiRxSuggestion[] = data.prescriptions
            .filter((rx: any) => rx.drug_name)
            .map((rx: any) => ({
              _id: nextSuggId(),
              drug_name: rx.drug_name || "",
              dosage: rx.dosage || "",
              frequency: ["OD", "BD", "TDS", "QID", "SOS", "STAT", "HS"].includes(rx.frequency) ? rx.frequency : "BD",
              duration: rx.duration || "5 days",
              route: ["oral", "iv", "im", "sc", "topical", "inhaled"].includes(rx.route) ? rx.route : "oral",
              instructions: rx.instructions || "",
            }));
          if (validRx.length) setAiRxQueue(prev => [...prev, ...validRx]);
        }
        if (data.investigations?.length) {
          const validInv: AiInvSuggestion[] = data.investigations
            .filter((inv: any) => inv.test_name)
            .map((inv: any) => ({
              _id: nextSuggId(),
              test_name: inv.test_name || "",
              ai_original_name: inv.test_name || "",
              urgency: ["routine", "urgent", "stat"].includes(inv.urgency) ? inv.urgency : "routine",
              notes: inv.notes || "",
              category: classifyInvestigation(inv.test_name || ""),
              needs_picking: true,
            }));
          if (validInv.length) {
            // Stage the suggestions immediately so the doctor sees them, then
            // try to auto-map each one against the canonical catalog. High-
            // confidence matches replace the raw AI name with the canonical
            // catalog name and record the catalog_id so the row can be
            // accepted directly. Low-confidence rows stay flagged as
            // needs_picking and the doctor must pick from the dropdown.
            const seeded = validInv.map(v => ({ ...v, map_version: 0 }));
            setAiInvQueue(prev => [...prev, ...seeded]);
            for (const inv of seeded) {
              const launchedVersion = inv.map_version ?? 0;
              tryAutoMapCatalog(inv.test_name, inv.category).then(match => {
                if (!match) return;
                // Guard against stale responses: if the doctor switched
                // category or manually picked in the meantime, map_version
                // will have advanced and this result is for the wrong query.
                setAiInvQueue(prev => prev.map(x => (x._id === inv._id && (x.map_version ?? 0) === launchedVersion)
                  ? { ...x, test_name: match.name, catalog_id: match.id, needs_picking: false }
                  : x));
              }).catch(() => { /* picker fallback will handle it */ });
            }
          }
        }
        const parts = [];
        if (data.subjective || data.objective || data.assessment || data.plan) parts.push("SOAP notes auto-filled");
        if (data.prescriptions?.length) parts.push(`${data.prescriptions.length} Rx suggested — review needed`);
        if (data.investigations?.length) parts.push(`${data.investigations.length} test(s) suggested — review needed`);
        setMessage({ type: "success", text: `AI: ${parts.join(", ")}` });
      } else {
        setMessage({ type: "error", text: "AI summarization unavailable" });
      }
    } catch { setMessage({ type: "error", text: "AI service not reachable" }); }
    finally { setAsrLoading(false); setTimeout(() => setMessage(null), 5000); }
  };

  const stopRecording = useCallback(async () => {
    isRecordingRef.current = false;
    setIsRecording(false);
    if (recognitionRef.current) {
      recognitionRef.current.onend = null;
      recognitionRef.current.stop();
      recognitionRef.current = null;
    }
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setInterimTranscript("");
    const finalText = finalTranscriptRef.current.trim();
    if (finalText) {
      setAsrText(finalText);
      setActiveSection("soap");
      setMessage({ type: "success", text: "Recording stopped. Processing with AI..." });
      setTimeout(() => setMessage(null), 2000);
      if (runAiSummarizeRef.current) await runAiSummarizeRef.current(finalText);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      }
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  const formatDuration = (s: number) => `${Math.floor(s / 60).toString().padStart(2, "0")}:${(s % 60).toString().padStart(2, "0")}`;

  useEffect(() => { loadConsultation(); }, [visitId]);

  const loadConsultation = async () => {
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/consultation`, { headers: headers() });
      if (r.ok) {
        const data = await r.json();
        setExisting(true);
        setForm({
          subjective: data.subjective || "", objective: data.objective || "",
          assessment: data.assessment || "", plan: data.plan || "",
          doctor_notes: data.doctor_notes || "", follow_up_date: data.follow_up_date?.slice(0, 10) || "",
          follow_up_notes: data.follow_up_notes || "",
        });
        setPrescriptions(data.prescriptions || []);
        setInvestigations(data.investigations_ordered || []);
        setDiagnosisCodes(data.diagnosis_codes || []);
        if (data.asr_transcript) setAsrText(data.asr_transcript);
      }
    } catch {}
  };

  const handleSave = async () => {
    setLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/consultation`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          ...form,
          prescriptions,
          investigations_ordered: investigations,
          diagnosis_codes: diagnosisCodes,
          follow_up_date: form.follow_up_date || null,
          asr_transcript: asrText || null,
        }),
      });
      if (r.ok) {
        setMessage({ type: "success", text: existing ? "Consultation updated" : "Consultation started. Visit is now In Consultation." });
        setExisting(true);
        onConsultationSaved();
      } else {
        const data = await r.json();
        setMessage({ type: "error", text: data.error || "Save failed" });
      }
    } catch { setMessage({ type: "error", text: "Network error" }); }
    finally { setLoading(false); setTimeout(() => setMessage(null), 4000); }
  };

  const handleCompleteConsultation = async () => {
    await handleSave();
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/consultation/complete`, {
        method: "PATCH", headers: headers(),
      });
      if (r.ok) {
        setMessage({ type: "success", text: "Consultation completed" });
        onConsultationSaved();
      } else {
        const data = await r.json();
        setMessage({ type: "error", text: data.error || "Complete failed" });
      }
    } catch { setMessage({ type: "error", text: "Network error" }); }
    finally { setTimeout(() => setMessage(null), 4000); }
  };

  const handleAsrSummarize = () => { if (runAiSummarizeRef.current) runAiSummarizeRef.current(asrText); };

  const [showClearConfirm, setShowClearConfirm] = useState(false);

  const clearRecordingAndSoap = useCallback(() => {
    finalTranscriptRef.current = "";
    setAsrText("");
    setInterimTranscript("");
    setRecordingDuration(0);
    setForm(emptyForm);
    setPrescriptions([]);
    setInvestigations([]);
    setAiRxQueue([]);
    setAiInvQueue([]);
    setAiDxQueue([]);
    setFinalized(null);
    setDiagnosisCodes([]);
    setNewDiagnosis("");
    setShowClearConfirm(false);
    setMessage({ type: "success", text: "Recording and AI-filled SOAP data cleared." });
    setTimeout(() => setMessage(null), 3000);
  }, []);

  const acceptRxSuggestion = useCallback((id: string) => {
    setAiRxQueue(prev => {
      const item = prev.find(x => x._id === id);
      if (item) {
        const { _id, ...rx } = item;
        setPrescriptions(p => [...p, rx]);
      }
      return prev.filter(x => x._id !== id);
    });
  }, []);

  const rejectRxSuggestion = useCallback((id: string) => {
    setAiRxQueue(prev => prev.filter(x => x._id !== id));
  }, []);

  const acceptInvSuggestion = useCallback((id: string) => {
    setAiInvQueue(prev => {
      const item = prev.find(x => x._id === id);
      if (!item) return prev;
      // Hard guard: block accept until the row has been resolved against the
      // catalog. Otherwise the finalize endpoint will silently 400 with
      // unknown_pathology_tests / unknown_radiology_tests and the order will
      // never reach the billing queue.
      if (!item.catalog_id) {
        setMessage({ type: "error", text: "Pick a catalog match for this AI suggestion before accepting." });
        setTimeout(() => setMessage(null), 4000);
        return prev;
      }
      const { _id, needs_picking, ai_original_name, ...inv } = item;
      setInvestigations(p => [...p, inv]);
      return prev.filter(x => x._id !== id);
    });
  }, []);

  const rejectInvSuggestion = useCallback((id: string) => {
    setAiInvQueue(prev => prev.filter(x => x._id !== id));
  }, []);

  const updateRxSuggestion = useCallback((id: string, field: keyof Prescription, value: string) => {
    setAiRxQueue(prev => prev.map(x => x._id === id ? { ...x, [field]: value } : x));
  }, []);

  const updateInvSuggestion = useCallback((id: string, field: keyof Investigation | "category", value: string) => {
    setAiInvQueue(prev => prev.map(x => x._id === id ? { ...x, [field]: value } as AiInvSuggestion : x));
  }, []);

  const acceptAllSuggestions = useCallback(() => {
    // Only auto-accept investigations that successfully auto-mapped to the
    // catalog. Anything still needing a manual pick stays in the queue so the
    // doctor explicitly resolves it; without a catalog_id the finalize call
    // would fail downstream.
    const resolvedInv = aiInvQueue.filter(inv => !!inv.catalog_id);
    const unresolvedInv = aiInvQueue.filter(inv => !inv.catalog_id);
    setPrescriptions(p => [...p, ...aiRxQueue.map(({ _id, ...rx }) => rx)]);
    setInvestigations(p => [...p, ...resolvedInv.map(({ _id, needs_picking, ai_original_name, ...inv }) => inv)]);
    setDiagnosisCodes(p => Array.from(new Set([...p, ...aiDxQueue])));
    setAiRxQueue([]);
    setAiInvQueue(unresolvedInv);
    setAiDxQueue([]);
    if (unresolvedInv.length > 0) {
      setMessage({
        type: "error",
        text: `${unresolvedInv.length} AI suggestion(s) still need a catalog match — pick or reject them before finalising.`,
      });
      setTimeout(() => setMessage(null), 5000);
      return;
    }
    setMessage({ type: "success", text: "All AI suggestions accepted." });
    setTimeout(() => setMessage(null), 2500);
  }, [aiRxQueue, aiInvQueue, aiDxQueue]);

  const rejectAllSuggestions = useCallback(() => {
    setAiRxQueue([]);
    setAiInvQueue([]);
    setAiDxQueue([]);
  }, []);

  const handleFinalize = useCallback(async () => {
    if (prescriptions.length === 0 && investigations.length === 0) {
      setMessage({ type: "error", text: "Add or accept at least one prescription or investigation before finalizing." });
      setTimeout(() => setMessage(null), 4000);
      return;
    }
    setFinalizing(true);
    try {
      // Save the consultation first so the latest accepted items are persisted on the visit.
      // If this fails we must NOT dispatch orders — otherwise the departments receive work
      // that has no corresponding consultation record on the visit.
      const saveRes = await authFetch(`${API}/api/opd/visits/${visitId}/consultation`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          ...form, prescriptions, investigations_ordered: investigations,
          diagnosis_codes: diagnosisCodes,
          follow_up_date: form.follow_up_date || null,
          asr_transcript: asrText || null,
        }),
      });
      if (!saveRes.ok) {
        const d = await saveRes.json().catch(() => ({} as any));
        setMessage({ type: "error", text: d.error || "Could not save consultation — orders were not dispatched." });
        return;
      }
      // Use the explicit category the doctor chose in the AI review panel (carried on each Investigation);
      // only fall back to the keyword heuristic for items added manually without a category.
      const categoryOf = (inv: Investigation): "pathology" | "radiology" =>
        inv.category ?? classifyInvestigation(inv.test_name);
      const pathologyTests = investigations.filter(inv => categoryOf(inv) === "pathology").map(inv => inv.test_name);
      const radiologyTests = investigations.filter(inv => categoryOf(inv) === "radiology").map(inv => inv.test_name);
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/finalize-orders`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          medications: prescriptions,
          pathology_tests: pathologyTests,
          radiology_tests: radiologyTests,
          diagnosis_codes: diagnosisCodes,
        }),
      });
      if (r.ok) {
        const data = await r.json();
        setFinalized({
          rx: prescriptions.length,
          path: pathologyTests.length,
          rad: radiologyTests.length,
        });
        setMessage({ type: "success", text: `Finalized: ${prescriptions.length} Rx, ${pathologyTests.length} pathology, ${radiologyTests.length} radiology sent to departments. Payment workflow will be triggered before service.` });
        onConsultationSaved();
      } else {
        const data = await r.json().catch(() => ({} as any));
        setMessage({ type: "error", text: data.error || "Finalize failed" });
      }
    } catch {
      setMessage({ type: "error", text: "Network error while finalizing" });
    } finally {
      setFinalizing(false);
      setTimeout(() => setMessage(null), 5000);
    }
  }, [visitId, form, prescriptions, investigations, diagnosisCodes, asrText, onConsultationSaved]);

  const set = (field: keyof ConsultationForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm(prev => ({ ...prev, [field]: e.target.value }));

  const updateRx = (idx: number, field: keyof Prescription, value: string) =>
    setPrescriptions(prev => prev.map((p, i) => i === idx ? { ...p, [field]: value } : p));

  const updateInv = (idx: number, field: keyof Investigation, value: string) =>
    setInvestigations(prev => prev.map((inv, i) => i === idx ? { ...inv, [field]: value } : inv));

  const sections = [
    { id: "soap" as const, label: "SOAP Notes" },
    { id: "rx" as const, label: `Prescriptions (${prescriptions.length})` },
    { id: "inv" as const, label: `Investigations (${investigations.length})` },
    { id: "photos" as const, label: "Symptom Photos" },
  ];

  return (
    <div className="bg-white border rounded-lg p-5">
      {canEdit && (
        <div className={`mb-4 rounded-lg border-2 p-4 ${isRecording ? "border-red-300 bg-red-50" : "border-dashed border-gray-200 bg-gray-50"}`}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              {!isRecording ? (
                <>
                  <button onClick={startRecording}
                    className="flex items-center gap-2 px-5 py-2.5 bg-red-600 text-white rounded-lg text-sm font-medium hover:bg-red-700 transition-colors shadow-sm">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
                      <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
                      <line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>
                    </svg>
                    Start Recording
                  </button>
                  <button
                    onClick={() => setShowClearConfirm(true)}
                    disabled={!asrText && !form.subjective && !form.objective && !form.assessment && !form.plan && prescriptions.length === 0 && investigations.length === 0 && diagnosisCodes.length === 0}
                    className="flex items-center gap-2 px-4 py-2.5 bg-white border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 hover:border-gray-400 transition-colors shadow-sm disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-white disabled:hover:border-gray-300"
                    title="Clear the previous recording transcript and any AI-filled SOAP data">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="3 6 5 6 21 6"/>
                      <path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6"/>
                      <path d="M10 11v6"/><path d="M14 11v6"/>
                      <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>
                    </svg>
                    Clear Recording
                  </button>
                </>
              ) : (
                <button onClick={stopRecording}
                  className="flex items-center gap-2 px-5 py-2.5 bg-gray-800 text-white rounded-lg text-sm font-medium hover:bg-gray-900 transition-colors shadow-sm">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                    <rect x="6" y="6" width="12" height="12" rx="2"/>
                  </svg>
                  Stop & Process
                </button>
              )}
              <div className="text-sm text-gray-600">
                {!isRecording ? (
                  <span>Record consultation dictation or doctor-patient discussion</span>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="inline-block w-2 h-2 bg-red-500 rounded-full animate-pulse" />
                    <span className="font-medium text-red-700">Recording {formatDuration(recordingDuration)}</span>
                  </div>
                )}
              </div>
            </div>
            {isRecording && (
              <span className="text-xs text-gray-500">Speak clearly near the microphone</span>
            )}
          </div>
          {isRecording && interimTranscript && (
            <div className="mt-3 px-3 py-2 bg-white/80 rounded border border-gray-200 text-sm text-gray-500 italic">
              {interimTranscript}
            </div>
          )}
          {asrLoading && (
            <div className="mt-3 flex items-center gap-2 text-sm text-purple-700">
              <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
              </svg>
              AI is analyzing transcript and auto-filling SOAP notes, prescriptions, and investigations...
            </div>
          )}
        </div>
      )}

      {showClearConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setShowClearConfirm(false)}>
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3 mb-4">
              <div className="flex-shrink-0 w-10 h-10 rounded-full bg-red-100 flex items-center justify-center">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-red-600">
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                  <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
                </svg>
              </div>
              <div className="flex-1">
                <h3 className="text-base font-semibold text-gray-900">Clear recording and SOAP data?</h3>
                <p className="mt-1 text-sm text-gray-600">
                  This will permanently remove the previous transcript and reset all AI-filled fields, including SOAP notes, prescriptions, investigations, and diagnosis codes. Unsaved changes will be lost.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowClearConfirm(false)}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50">
                Cancel
              </button>
              <button
                onClick={clearRecordingAndSoap}
                className="px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700">
                Yes, clear everything
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between mb-4">
        <h4 className="font-semibold text-gray-900">Doctor Consultation</h4>
        <div className="flex items-center gap-2">
          {existing && <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded">In Progress</span>}
          {visitStatus === "consultation_complete" && <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded">Completed</span>}
        </div>
      </div>

      {message && (
        <div className={`mb-4 px-3 py-2 rounded text-sm ${
          message.type === "success" ? "bg-green-50 text-green-700" : "bg-red-50 text-red-700"
        }`}>{message.text}</div>
      )}

      {(aiRxQueue.length > 0 || aiInvQueue.length > 0 || aiDxQueue.length > 0) && canEdit && (
        <div className="mb-4 rounded-lg border-2 border-purple-200 bg-purple-50/40 p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-purple-600 text-white text-xs font-bold">AI</span>
              <h5 className="font-semibold text-purple-900 text-sm">AI Suggestions — review before sending to departments</h5>
              <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded">
                {aiRxQueue.length + aiInvQueue.length + (aiDxQueue.length ? 1 : 0)} pending
              </span>
            </div>
            <div className="flex gap-2">
              <button onClick={acceptAllSuggestions}
                className="px-3 py-1 bg-purple-600 text-white text-xs font-medium rounded hover:bg-purple-700">
                Accept all
              </button>
              <button onClick={rejectAllSuggestions}
                className="px-3 py-1 bg-white border border-gray-300 text-gray-700 text-xs font-medium rounded hover:bg-gray-50">
                Reject all
              </button>
            </div>
          </div>

          {aiDxQueue.length > 0 && (
            <div className="mb-3">
              <div className="text-xs font-medium text-purple-800 mb-1">Suggested diagnoses (ICD-10)</div>
              <div className="flex flex-wrap gap-1">
                {aiDxQueue.map((code) => (
                  <span key={code} className="bg-white border border-purple-300 text-purple-700 px-2 py-0.5 rounded text-xs flex items-center gap-1.5">
                    {code}
                    <button onClick={() => { setDiagnosisCodes(p => Array.from(new Set([...p, code]))); setAiDxQueue(p => p.filter(c => c !== code)); }}
                      className="text-green-600 hover:text-green-800 font-bold" title={`Accept ${code}`} aria-label={`Accept diagnosis ${code}`}>✓</button>
                    <button onClick={() => setAiDxQueue(p => p.filter(c => c !== code))}
                      className="text-red-500 hover:text-red-700 font-bold" title={`Reject ${code}`} aria-label={`Reject diagnosis ${code}`}>×</button>
                  </span>
                ))}
              </div>
            </div>
          )}

          {aiRxQueue.length > 0 && (
            <div className="mb-3">
              <div className="text-xs font-medium text-purple-800 mb-1">Suggested medications ({aiRxQueue.length})</div>
              <div className="space-y-2">
                {aiRxQueue.map((rx) => (
                  <div key={rx._id} className="bg-white border border-purple-200 rounded p-2.5">
                    <div className="grid grid-cols-2 md:grid-cols-6 gap-2 mb-2">
                      <input value={rx.drug_name} onChange={e => updateRxSuggestion(rx._id, "drug_name", e.target.value)}
                        className="col-span-2 border rounded px-2 py-1 text-sm font-medium" placeholder="Drug name" />
                      <input value={rx.dosage} onChange={e => updateRxSuggestion(rx._id, "dosage", e.target.value)}
                        className="border rounded px-2 py-1 text-sm" placeholder="Dosage" />
                      <select value={rx.frequency} onChange={e => updateRxSuggestion(rx._id, "frequency", e.target.value)}
                        className="border rounded px-2 py-1 text-sm">
                        <option value="OD">OD</option><option value="BD">BD</option><option value="TDS">TDS</option>
                        <option value="QID">QID</option><option value="SOS">SOS</option><option value="STAT">STAT</option><option value="HS">HS</option>
                      </select>
                      <input value={rx.duration} onChange={e => updateRxSuggestion(rx._id, "duration", e.target.value)}
                        className="border rounded px-2 py-1 text-sm" placeholder="Duration" />
                      <select value={rx.route} onChange={e => updateRxSuggestion(rx._id, "route", e.target.value)}
                        className="border rounded px-2 py-1 text-sm">
                        <option value="oral">Oral</option><option value="iv">IV</option><option value="im">IM</option>
                        <option value="sc">SC</option><option value="topical">Topical</option><option value="inhaled">Inhaled</option>
                      </select>
                    </div>
                    {rx.instructions && (
                      <div className="text-xs text-gray-600 mb-2 italic">"{rx.instructions}"</div>
                    )}
                    <div className="flex gap-2 justify-end">
                      <button onClick={() => rejectRxSuggestion(rx._id)}
                        className="px-3 py-1 text-xs border border-gray-300 text-gray-600 rounded hover:bg-gray-50">Reject</button>
                      <button onClick={() => acceptRxSuggestion(rx._id)}
                        className="px-3 py-1 text-xs bg-green-600 text-white rounded hover:bg-green-700">Accept</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {aiInvQueue.length > 0 && (
            <div>
              <div className="text-xs font-medium text-purple-800 mb-1">Suggested investigations ({aiInvQueue.length})</div>
              <div className="space-y-2">
                {aiInvQueue.map((inv) => {
                  const onPick = (m: CatalogMatch) => {
                    setAiInvQueue(prev => prev.map(x => x._id === inv._id
                      ? { ...x, test_name: m.name, catalog_id: m.id, needs_picking: false }
                      : x));
                  };
                  const onCategoryChange = (newCat: "pathology" | "radiology") => {
                    // Switching category invalidates the current catalog match
                    // AND any in-flight auto-map response (bump map_version).
                    setAiInvQueue(prev => prev.map(x => x._id === inv._id
                      ? {
                          ...x,
                          category: newCat,
                          catalog_id: undefined,
                          needs_picking: true,
                          test_name: x.ai_original_name || x.test_name,
                          map_version: (x.map_version ?? 0) + 1,
                        }
                      : x));
                  };
                  return (
                    <div key={inv._id} className="bg-white border border-purple-200 rounded p-2.5">
                      <div className="grid grid-cols-2 md:grid-cols-5 gap-2 mb-2 items-center">
                        <div className="col-span-2 pb-3">
                          <TestCatalogPicker
                            value={inv.catalog_id ? inv.test_name : ""}
                            category={inv.category}
                            onPick={onPick}
                            needsPicking={!inv.catalog_id}
                            placeholder={inv.ai_original_name ? `AI: "${inv.ai_original_name}"` : "Search catalog..."}
                          />
                        </div>
                        <select value={inv.category} onChange={e => onCategoryChange(e.target.value as "pathology" | "radiology")}
                          className={`border rounded px-2 py-1 text-xs font-medium ${inv.category === "radiology" ? "bg-indigo-50 text-indigo-700 border-indigo-200" : "bg-amber-50 text-amber-700 border-amber-200"}`}>
                          <option value="pathology">Pathology / Lab</option>
                          <option value="radiology">Radiology</option>
                        </select>
                        <select value={inv.urgency} onChange={e => updateInvSuggestion(inv._id, "urgency", e.target.value)}
                          className="border rounded px-2 py-1 text-sm">
                          <option value="routine">Routine</option><option value="urgent">Urgent</option><option value="stat">STAT</option>
                        </select>
                        <input value={inv.notes} onChange={e => updateInvSuggestion(inv._id, "notes", e.target.value)}
                          className="border rounded px-2 py-1 text-sm" placeholder="Notes" />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[10px] text-gray-500">
                          {inv.catalog_id
                            ? (inv.ai_original_name && inv.ai_original_name !== inv.test_name
                                ? <span className="text-green-700">AI → mapped to catalog</span>
                                : <span className="text-green-700">catalog confirmed</span>)
                            : <span className="text-amber-700">AI suggested — pick a catalog match before accepting</span>}
                        </div>
                        <div className="flex gap-2">
                          <button onClick={() => rejectInvSuggestion(inv._id)}
                            className="px-3 py-1 text-xs border border-gray-300 text-gray-600 rounded hover:bg-gray-50">Reject</button>
                          <button onClick={() => acceptInvSuggestion(inv._id)}
                            disabled={!inv.catalog_id}
                            className="px-3 py-1 text-xs bg-green-600 text-white rounded hover:bg-green-700 disabled:opacity-40 disabled:cursor-not-allowed">Accept</button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="mt-3 text-xs text-purple-700/80 italic">
            AI suggestions are not saved until you accept them. Click "Finalize & Send to Departments" below once your review is complete.
          </div>
        </div>
      )}

      {finalized && (
        <div className="mb-4 rounded-lg border-2 border-green-200 bg-green-50 p-3 text-sm text-green-800">
          <div className="font-semibold mb-1">Orders dispatched to departments</div>
          <div className="text-xs">
            {finalized.rx > 0 && <span className="mr-3">• {finalized.rx} prescription(s) → Pharmacy</span>}
            {finalized.path > 0 && <span className="mr-3">• {finalized.path} test(s) → Pathology</span>}
            {finalized.rad > 0 && <span className="mr-3">• {finalized.rad} study(ies) → Radiology</span>}
          </div>
          <div className="text-xs mt-1 text-green-700/80 italic">Patient must clear payment (or staff override) before sample collection / scan / dispensing.</div>
        </div>
      )}

      <div className="flex gap-1 mb-4 border-b">
        {sections.map(s => (
          <button key={s.id} onClick={() => setActiveSection(s.id)}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              activeSection === s.id ? "border-blue-600 text-blue-600" : "border-transparent text-gray-500"
            }`}>{s.label}</button>
        ))}
      </div>

      {activeSection === "soap" && (
        <div className="space-y-3">
          <IncludedSymptomPhotos visitId={visitId} />
          <div className="bg-gray-50 border rounded p-3">
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-medium text-gray-500 uppercase">AI Dictation / Transcript</label>
              <button onClick={handleAsrSummarize} disabled={asrLoading || !asrText.trim() || !canEdit}
                className="px-3 py-1 bg-purple-600 text-white rounded text-xs font-medium hover:bg-purple-700 disabled:opacity-50">
                {asrLoading ? "Processing..." : "AI Summarize"}
              </button>
            </div>
            <textarea value={asrText} onChange={e => setAsrText(e.target.value)} disabled={!canEdit}
              className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-100" rows={3}
              placeholder="Paste or type consultation transcript here, then click AI Summarize to auto-fill SOAP fields..." />
          </div>

          {[
            { key: "subjective" as const, label: "S - Subjective", placeholder: "Patient's reported symptoms, history, complaints..." },
            { key: "objective" as const, label: "O - Objective", placeholder: "Clinical findings, examination results..." },
            { key: "assessment" as const, label: "A - Assessment", placeholder: "Diagnosis, differential diagnosis..." },
            { key: "plan" as const, label: "P - Plan", placeholder: "Treatment plan, medications, referrals, follow-up..." },
          ].map(f => (
            <div key={f.key}>
              <label className="block text-xs font-medium text-gray-600 mb-1">{f.label}</label>
              <textarea value={form[f.key]} onChange={set(f.key)} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" rows={3} placeholder={f.placeholder} />
            </div>
          ))}

          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Diagnosis Codes (ICD-10)</label>
            <div className="flex flex-wrap gap-1 mb-2">
              {diagnosisCodes.map((code, i) => (
                <span key={i} className="bg-blue-50 text-blue-700 px-2 py-0.5 rounded text-xs flex items-center gap-1">
                  {code}
                  {canEdit && <button onClick={() => setDiagnosisCodes(prev => prev.filter((_, j) => j !== i))} className="text-blue-400 hover:text-blue-700">x</button>}
                </span>
              ))}
            </div>
            {canEdit && (
              <div className="flex gap-2">
                <input type="text" value={newDiagnosis} onChange={e => setNewDiagnosis(e.target.value)}
                  className="border rounded px-2 py-1 text-sm flex-1" placeholder="e.g. J06.9"
                  onKeyDown={e => { if (e.key === "Enter" && newDiagnosis.trim()) { setDiagnosisCodes(prev => [...prev, newDiagnosis.trim()]); setNewDiagnosis(""); } }} />
                <button onClick={() => { if (newDiagnosis.trim()) { setDiagnosisCodes(prev => [...prev, newDiagnosis.trim()]); setNewDiagnosis(""); } }}
                  className="px-3 py-1 bg-gray-100 border rounded text-xs">Add</button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1">Follow-up Date</label>
              <input type="date" value={form.follow_up_date} onChange={set("follow_up_date")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Follow-up Notes</label>
              <input type="text" value={form.follow_up_notes} onChange={set("follow_up_notes")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" placeholder="Review in 1 week" />
            </div>
          </div>

          <div>
            <label className="block text-xs text-gray-500 mb-1">Doctor Notes (private)</label>
            <textarea value={form.doctor_notes} onChange={set("doctor_notes")} disabled={!canEdit}
              className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" rows={2} />
          </div>
        </div>
      )}

      {activeSection === "rx" && (
        <div className="space-y-3">
          {prescriptions.length === 0 && <div className="text-sm text-gray-400">No prescriptions added</div>}
          {prescriptions.map((rx, i) => (
            <div key={i} className="border rounded p-3 bg-gray-50">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-gray-500">Rx #{i + 1}</span>
                {canEdit && (
                  <button onClick={() => setPrescriptions(prev => prev.filter((_, j) => j !== i))}
                    className="text-red-500 text-xs hover:underline">Remove</button>
                )}
              </div>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                <div className="col-span-2 md:col-span-1">
                  <input type="text" value={rx.drug_name} onChange={e => updateRx(i, "drug_name", e.target.value)} disabled={!canEdit}
                    className="w-full border rounded px-2 py-1 text-sm disabled:bg-gray-100" placeholder="Drug name" />
                </div>
                <input type="text" value={rx.dosage} onChange={e => updateRx(i, "dosage", e.target.value)} disabled={!canEdit}
                  className="w-full border rounded px-2 py-1 text-sm disabled:bg-gray-100" placeholder="Dosage (e.g. 500mg)" />
                <select value={rx.frequency} onChange={e => updateRx(i, "frequency", e.target.value)} disabled={!canEdit}
                  className="w-full border rounded px-2 py-1 text-sm disabled:bg-gray-100">
                  <option value="OD">OD (Once daily)</option>
                  <option value="BD">BD (Twice daily)</option>
                  <option value="TDS">TDS (Thrice daily)</option>
                  <option value="QID">QID (Four times)</option>
                  <option value="SOS">SOS (As needed)</option>
                  <option value="STAT">STAT (Immediately)</option>
                  <option value="HS">HS (At bedtime)</option>
                </select>
                <input type="text" value={rx.duration} onChange={e => updateRx(i, "duration", e.target.value)} disabled={!canEdit}
                  className="w-full border rounded px-2 py-1 text-sm disabled:bg-gray-100" placeholder="Duration" />
                <select value={rx.route} onChange={e => updateRx(i, "route", e.target.value)} disabled={!canEdit}
                  className="w-full border rounded px-2 py-1 text-sm disabled:bg-gray-100">
                  <option value="oral">Oral</option>
                  <option value="iv">IV</option>
                  <option value="im">IM</option>
                  <option value="sc">SC</option>
                  <option value="topical">Topical</option>
                  <option value="inhaled">Inhaled</option>
                </select>
                <input type="text" value={rx.instructions} onChange={e => updateRx(i, "instructions", e.target.value)} disabled={!canEdit}
                  className="w-full border rounded px-2 py-1 text-sm disabled:bg-gray-100" placeholder="Instructions" />
              </div>
            </div>
          ))}
          {canEdit && (
            <button onClick={() => setPrescriptions(prev => [...prev, { ...emptyRx }])}
              className="px-4 py-2 border border-dashed rounded text-sm text-gray-500 hover:bg-gray-50 w-full">
              + Add Prescription
            </button>
          )}
        </div>
      )}

      {activeSection === "inv" && (
        <div className="space-y-3">
          {investigations.length === 0 && <div className="text-sm text-gray-400">No investigations ordered</div>}
          {investigations.map((inv, i) => {
            const cat: "pathology" | "radiology" = inv.category ?? classifyInvestigation(inv.test_name);
            const onCategoryChange = (newCat: "pathology" | "radiology") => {
              // Category change invalidates the current catalog pick since
              // pathology and radiology come from different masters.
              setInvestigations(prev => prev.map((x, j) => j === i
                ? { ...x, category: newCat, catalog_id: undefined, test_name: "" }
                : x));
            };
            return (
              <div key={i} className="border rounded p-3 bg-gray-50">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-gray-500">Investigation #{i + 1}</span>
                  {canEdit && (
                    <button onClick={() => setInvestigations(prev => prev.filter((_, j) => j !== i))}
                      className="text-red-500 text-xs hover:underline">Remove</button>
                  )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2 items-start">
                  <select value={cat} onChange={e => onCategoryChange(e.target.value as "pathology" | "radiology")} disabled={!canEdit}
                    className={`w-full border rounded px-2 py-1 text-sm font-medium disabled:bg-gray-100 ${cat === "radiology" ? "bg-indigo-50 text-indigo-700 border-indigo-200" : "bg-amber-50 text-amber-700 border-amber-200"}`}>
                    <option value="pathology">Pathology / Lab</option>
                    <option value="radiology">Radiology</option>
                  </select>
                  <div className="md:col-span-1 pb-3">
                    <TestCatalogPicker
                      value={inv.catalog_id ? inv.test_name : ""}
                      category={cat}
                      onPick={(m) => {
                        setInvestigations(prev => prev.map((x, j) => j === i
                          ? { ...x, test_name: m.name, catalog_id: m.id, category: cat }
                          : x));
                      }}
                      disabled={!canEdit}
                      needsPicking={!inv.catalog_id}
                      placeholder="Search catalog (min 2 chars)..."
                    />
                  </div>
                  <select value={inv.urgency} onChange={e => updateInv(i, "urgency", e.target.value)} disabled={!canEdit}
                    className="w-full border rounded px-2 py-1 text-sm disabled:bg-gray-100">
                    <option value="routine">Routine</option>
                    <option value="urgent">Urgent</option>
                    <option value="stat">STAT</option>
                  </select>
                  <input type="text" value={inv.notes} onChange={e => updateInv(i, "notes", e.target.value)} disabled={!canEdit}
                    className="w-full border rounded px-2 py-1 text-sm disabled:bg-gray-100" placeholder="Notes" />
                </div>
              </div>
            );
          })}
          {canEdit && (
            <button onClick={() => setInvestigations(prev => [...prev, { ...emptyInv }])}
              className="px-4 py-2 border border-dashed rounded text-sm text-gray-500 hover:bg-gray-50 w-full">
              + Add Investigation
            </button>
          )}
        </div>
      )}

      {activeSection === "photos" && (
        <SymptomPhotosPanel visitId={visitId} canEdit={canEdit} />
      )}

      {canEdit && (
        <div className="flex gap-3 mt-4 pt-4 border-t">
          <button onClick={handleSave} disabled={loading}
            className="px-6 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
            {loading ? "Saving..." : existing ? "Update Consultation" : "Start Consultation"}
          </button>
          {visitStatus === "in_consultation" && (
            <>
              <button onClick={handleFinalize} disabled={finalizing || loading || !!finalized || (prescriptions.length === 0 && investigations.length === 0)}
                className="px-6 py-2 bg-purple-600 text-white rounded text-sm font-medium hover:bg-purple-700 disabled:opacity-50"
                title={finalized ? "Orders for this visit have already been dispatched." : "Save the consultation and dispatch accepted prescriptions, lab tests and radiology studies to the respective departments. Payment will be required before service."}>
                {finalized ? "Orders dispatched" : finalizing ? "Finalizing..." : "Finalize & Send to Departments"}
              </button>
              <button onClick={handleCompleteConsultation} disabled={loading || finalizing}
                className="px-6 py-2 bg-green-600 text-white rounded text-sm font-medium hover:bg-green-700 disabled:opacity-50">
                Complete Consultation
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
