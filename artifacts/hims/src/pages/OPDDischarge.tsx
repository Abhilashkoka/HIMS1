import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

interface DischargeSummary {
  id: number; diagnosis_final: string | null; summary_text: string | null;
  advice_on_discharge: string | null; medications_on_discharge: any[];
  follow_up_date: string | null; follow_up_notes: string | null;
}

interface Props {
  visitId: number;
  visitStatus: string;
  patientName: string;
  onCompleted: () => void;
}

export default function OPDDischarge({ visitId, visitStatus, patientName, onCompleted }: Props) {
  const [summary, setSummary] = useState<DischargeSummary | null>(null);
  const [form, setForm] = useState({
    diagnosis_final: "", summary_text: "", advice_on_discharge: "",
    follow_up_date: "", follow_up_notes: "", medications_on_discharge: [] as any[],
  });
  const [saving, setSaving] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [showForceConfirm, setShowForceConfirm] = useState(false);

  const showMsg = (type: "success" | "error", text: string) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 5000);
  };

  const load = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/discharge-summary`, { headers: headers() });
      if (r.ok) {
        const data = await r.json();
        if (data) {
          setSummary(data);
          setForm({
            diagnosis_final: data.diagnosis_final || "",
            summary_text: data.summary_text || "",
            advice_on_discharge: data.advice_on_discharge || "",
            follow_up_date: data.follow_up_date ? data.follow_up_date.slice(0, 10) : "",
            follow_up_notes: data.follow_up_notes || "",
            medications_on_discharge: data.medications_on_discharge || [],
          });
        }
      }
    } catch {}
  }, [visitId]);

  useEffect(() => { load(); }, [load]);

  const saveSummary = async () => {
    setSaving(true);
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/discharge-summary`, {
        method: "POST", headers: headers(),
        body: JSON.stringify(form),
      });
      if (r.ok) {
        const data = await r.json();
        setSummary(data);
        showMsg("success", "Discharge summary saved");
      } else {
        const d = await r.json();
        showMsg("error", d.error || "Failed to save");
      }
    } catch { showMsg("error", "Network error"); }
    finally { setSaving(false); }
  };

  const generateWithAI = async () => {
    setGenerating(true);
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/discharge-summary/ai-generate`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({ existing: form }),
      });
      if (r.ok) {
        const data = await r.json();
        setForm(prev => ({
          ...prev,
          diagnosis_final: data.diagnosis_final || prev.diagnosis_final,
          summary_text: data.summary_text || prev.summary_text,
          advice_on_discharge: data.advice_on_discharge || prev.advice_on_discharge,
          follow_up_date: data.follow_up_date || prev.follow_up_date,
          follow_up_notes: data.follow_up_notes || prev.follow_up_notes,
        }));
        showMsg("success", "AI draft generated. Please review before saving.");
      } else {
        const d = await r.json().catch(() => ({}));
        showMsg("error", d.error || "AI generation failed");
      }
    } catch { showMsg("error", "Network error"); }
    finally { setGenerating(false); }
  };

  const completeVisit = async (force = false) => {
    setCompleting(true);
    setShowForceConfirm(false);
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/complete`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({ force }),
      });
      if (r.ok) {
        showMsg("success", "Visit completed successfully");
        onCompleted();
      } else {
        const data = await r.json();
        if (data.requireForce) {
          setWarnings(data.warnings || []);
          setShowForceConfirm(true);
        } else {
          showMsg("error", data.error || "Cannot complete visit");
        }
      }
    } catch { showMsg("error", "Network error"); }
    finally { setCompleting(false); }
  };

  const canEdit = !["visit_complete", "cancelled"].includes(visitStatus);
  const canComplete = ["consultation_complete", "investigations_pending", "prescription_collected"].includes(visitStatus);
  const isComplete = visitStatus === "visit_complete";

  return (
    <div className="bg-white border rounded-lg p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h4 className="font-semibold text-gray-900">
            {isComplete ? "Visit Summary" : "Discharge Summary & Visit Completion"}
          </h4>
          <p className="text-xs text-gray-500 mt-0.5">{patientName}</p>
        </div>
        <div className="flex items-center gap-2">
          {canEdit && (
            <button onClick={generateWithAI} disabled={generating}
              title="Auto-fill the discharge summary using AI based on visit data"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-purple-600 text-white rounded text-xs font-medium hover:bg-purple-700 disabled:opacity-50">
              <span aria-hidden>✨</span>
              {generating ? "Generating..." : "Generate with AI"}
            </button>
          )}
          {isComplete && (
            <span className="px-3 py-1 bg-green-100 text-green-700 rounded-full text-xs font-medium">Visit Complete</span>
          )}
        </div>
      </div>

      {message && (
        <div className={`mb-3 px-3 py-2 rounded text-sm ${
          message.type === "success" ? "bg-green-50 text-green-700 border border-green-200" : "bg-red-50 text-red-700 border border-red-200"
        }`}>{message.text}</div>
      )}

      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Final Diagnosis</label>
          <textarea value={form.diagnosis_final} onChange={e => setForm({ ...form, diagnosis_final: e.target.value })}
            disabled={!canEdit} placeholder="Enter final diagnosis..."
            className="w-full px-3 py-2 border rounded text-sm disabled:bg-gray-50" rows={2} />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Visit Summary</label>
          <textarea value={form.summary_text} onChange={e => setForm({ ...form, summary_text: e.target.value })}
            disabled={!canEdit} placeholder="Summary of findings, treatment given, procedures performed..."
            className="w-full px-3 py-2 border rounded text-sm disabled:bg-gray-50" rows={4} />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Advice on Discharge</label>
          <textarea value={form.advice_on_discharge} onChange={e => setForm({ ...form, advice_on_discharge: e.target.value })}
            disabled={!canEdit} placeholder="Diet advice, activity restrictions, warning signs..."
            className="w-full px-3 py-2 border rounded text-sm disabled:bg-gray-50" rows={3} />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Follow-up Date</label>
            <input type="date" value={form.follow_up_date} onChange={e => setForm({ ...form, follow_up_date: e.target.value })}
              disabled={!canEdit}
              className="w-full px-3 py-2 border rounded text-sm disabled:bg-gray-50" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Follow-up Notes</label>
            <input type="text" value={form.follow_up_notes} onChange={e => setForm({ ...form, follow_up_notes: e.target.value })}
              disabled={!canEdit} placeholder="e.g. Review with reports"
              className="w-full px-3 py-2 border rounded text-sm disabled:bg-gray-50" />
          </div>
        </div>

        {canEdit && (
          <div className="flex gap-3 pt-2 border-t">
            <button onClick={saveSummary} disabled={saving}
              className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
              {saving ? "Saving..." : (summary ? "Update Summary" : "Save Summary")}
            </button>

            {canComplete && (
              <button onClick={() => completeVisit(false)} disabled={completing}
                className="px-4 py-2 bg-green-600 text-white rounded text-sm font-medium hover:bg-green-700 disabled:opacity-50">
                {completing ? "Completing..." : "Complete Visit"}
              </button>
            )}
          </div>
        )}

        {showForceConfirm && (
          <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
            <h5 className="text-sm font-medium text-yellow-800 mb-2">Pending Items Warning</h5>
            <ul className="text-sm text-yellow-700 list-disc list-inside mb-3">
              {warnings.map((w, i) => <li key={i}>{w}</li>)}
            </ul>
            <div className="flex gap-2">
              <button onClick={() => completeVisit(true)}
                className="px-3 py-1.5 bg-yellow-600 text-white rounded text-sm font-medium hover:bg-yellow-700">
                Complete Anyway
              </button>
              <button onClick={() => setShowForceConfirm(false)}
                className="px-3 py-1.5 border rounded text-sm text-gray-700 hover:bg-gray-50">
                Go Back
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
