import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useRef, useCallback } from "react";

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
}

interface ConsultationForm {
  subjective: string; objective: string; assessment: string; plan: string;
  doctor_notes: string; follow_up_date: string; follow_up_notes: string;
}

const emptyForm: ConsultationForm = {
  subjective: "", objective: "", assessment: "", plan: "",
  doctor_notes: "", follow_up_date: "", follow_up_notes: "",
};

const emptyRx: Prescription = { drug_name: "", dosage: "", frequency: "BD", duration: "5 days", route: "oral", instructions: "" };
const emptyInv: Investigation = { test_name: "", urgency: "routine", notes: "" };

const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

export default function OPDConsultation({ visitId, visitStatus, patientName, onConsultationSaved }: ConsultationProps) {
  const [form, setForm] = useState<ConsultationForm>(emptyForm);
  const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
  const [investigations, setInvestigations] = useState<Investigation[]>([]);
  const [diagnosisCodes, setDiagnosisCodes] = useState<string[]>([]);
  const [newDiagnosis, setNewDiagnosis] = useState("");
  const [loading, setLoading] = useState(false);
  const [existing, setExisting] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [asrText, setAsrText] = useState("");
  const [asrLoading, setAsrLoading] = useState(false);
  const [activeSection, setActiveSection] = useState<"soap" | "rx" | "inv">("soap");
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
        if (data.diagnosis_codes?.length) setDiagnosisCodes(data.diagnosis_codes);
        if (data.prescriptions?.length) {
          const validRx = data.prescriptions
            .filter((rx: any) => rx.drug_name)
            .map((rx: any) => ({
              drug_name: rx.drug_name || "",
              dosage: rx.dosage || "",
              frequency: ["OD", "BD", "TDS", "QID", "SOS", "STAT", "HS"].includes(rx.frequency) ? rx.frequency : "BD",
              duration: rx.duration || "5 days",
              route: ["oral", "iv", "im", "sc", "topical", "inhaled"].includes(rx.route) ? rx.route : "oral",
              instructions: rx.instructions || "",
            }));
          if (validRx.length) setPrescriptions(validRx);
        }
        if (data.investigations?.length) {
          const validInv = data.investigations
            .filter((inv: any) => inv.test_name)
            .map((inv: any) => ({
              test_name: inv.test_name || "",
              urgency: ["routine", "urgent", "stat"].includes(inv.urgency) ? inv.urgency : "routine",
              notes: inv.notes || "",
            }));
          if (validInv.length) setInvestigations(validInv);
        }
        const parts = [];
        if (data.subjective || data.objective || data.assessment || data.plan) parts.push("SOAP notes");
        if (data.prescriptions?.length) parts.push(`${data.prescriptions.length} prescription(s)`);
        if (data.investigations?.length) parts.push(`${data.investigations.length} investigation(s)`);
        if (data.diagnosis_codes?.length) parts.push("diagnosis codes");
        setMessage({ type: "success", text: `AI auto-filled: ${parts.join(", ")}` });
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
    setDiagnosisCodes([]);
    setNewDiagnosis("");
    setShowClearConfirm(false);
    setMessage({ type: "success", text: "Recording and AI-filled SOAP data cleared." });
    setTimeout(() => setMessage(null), 3000);
  }, []);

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
          {investigations.map((inv, i) => (
            <div key={i} className="border rounded p-3 bg-gray-50">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-gray-500">Investigation #{i + 1}</span>
                {canEdit && (
                  <button onClick={() => setInvestigations(prev => prev.filter((_, j) => j !== i))}
                    className="text-red-500 text-xs hover:underline">Remove</button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input type="text" value={inv.test_name} onChange={e => updateInv(i, "test_name", e.target.value)} disabled={!canEdit}
                  className="w-full border rounded px-2 py-1 text-sm disabled:bg-gray-100" placeholder="Test name (e.g. CBC)" />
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
          ))}
          {canEdit && (
            <button onClick={() => setInvestigations(prev => [...prev, { ...emptyInv }])}
              className="px-4 py-2 border border-dashed rounded text-sm text-gray-500 hover:bg-gray-50 w-full">
              + Add Investigation
            </button>
          )}
        </div>
      )}

      {canEdit && (
        <div className="flex gap-3 mt-4 pt-4 border-t">
          <button onClick={handleSave} disabled={loading}
            className="px-6 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
            {loading ? "Saving..." : existing ? "Update Consultation" : "Start Consultation"}
          </button>
          {visitStatus === "in_consultation" && (
            <button onClick={handleCompleteConsultation} disabled={loading}
              className="px-6 py-2 bg-green-600 text-white rounded text-sm font-medium hover:bg-green-700 disabled:opacity-50">
              Complete Consultation
            </button>
          )}
        </div>
      )}
    </div>
  );
}
