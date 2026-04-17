import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

interface NurseAssessmentProps {
  visitId: number;
  visitStatus: string;
  onAssessmentSaved: () => void;
}

interface VitalsForm {
  bp_systolic: string; bp_diastolic: string; pulse: string; temperature: string;
  spo2: string; respiratory_rate: string; height_cm: string; weight_kg: string;
  blood_sugar_mg: string; pain_score: string; chief_complaint: string;
  history_of_present_illness: string; allergies_noted: string;
  current_medications: string; triage_category: string; nurse_notes: string;
}

const emptyForm: VitalsForm = {
  bp_systolic: "", bp_diastolic: "", pulse: "", temperature: "",
  spo2: "", respiratory_rate: "", height_cm: "", weight_kg: "",
  blood_sugar_mg: "", pain_score: "", chief_complaint: "",
  history_of_present_illness: "", allergies_noted: "",
  current_medications: "", triage_category: "routine", nurse_notes: "",
};

const TRIAGE_OPTIONS = [
  { value: "immediate", label: "Immediate (Red)", color: "bg-red-100 text-red-700" },
  { value: "urgent", label: "Urgent (Orange)", color: "bg-orange-100 text-orange-700" },
  { value: "less_urgent", label: "Less Urgent (Yellow)", color: "bg-yellow-100 text-yellow-700" },
  { value: "routine", label: "Routine (Green)", color: "bg-green-100 text-green-700" },
  { value: "non_urgent", label: "Non-Urgent (Blue)", color: "bg-blue-100 text-blue-700" },
];

export default function OPDNurseAssessment({ visitId, visitStatus, onAssessmentSaved }: NurseAssessmentProps) {
  const [form, setForm] = useState<VitalsForm>(emptyForm);
  const [loading, setLoading] = useState(false);
  const [existing, setExisting] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const canEdit = ["registered_paid", "nurse_assessed"].includes(visitStatus);
  const bmi = (form.height_cm && form.weight_kg && parseFloat(form.height_cm) > 0 && parseFloat(form.weight_kg) > 0)
    ? (parseFloat(form.weight_kg) / ((parseFloat(form.height_cm) / 100) ** 2)).toFixed(1) : "";

  useEffect(() => {
    loadAssessment();
  }, [visitId]);

  const loadAssessment = async () => {
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/nurse-assessment`, { headers: headers() });
      if (r.ok) {
        const data = await r.json();
        setExisting(true);
        setForm({
          bp_systolic: data.bp_systolic?.toString() || "",
          bp_diastolic: data.bp_diastolic?.toString() || "",
          pulse: data.pulse?.toString() || "",
          temperature: data.temperature?.toString() || "",
          spo2: data.spo2?.toString() || "",
          respiratory_rate: data.respiratory_rate?.toString() || "",
          height_cm: data.height_cm?.toString() || "",
          weight_kg: data.weight_kg?.toString() || "",
          blood_sugar_mg: data.blood_sugar_mg?.toString() || "",
          pain_score: data.pain_score?.toString() || "",
          chief_complaint: data.chief_complaint || "",
          history_of_present_illness: data.history_of_present_illness || "",
          allergies_noted: data.allergies_noted || "",
          current_medications: data.current_medications || "",
          triage_category: data.triage_category || "routine",
          nurse_notes: data.nurse_notes || "",
        });
      }
    } catch {}
  };

  const handleSave = async () => {
    setLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/nurse-assessment`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          ...form,
          bp_systolic: form.bp_systolic ? parseInt(form.bp_systolic) : null,
          bp_diastolic: form.bp_diastolic ? parseInt(form.bp_diastolic) : null,
          pulse: form.pulse ? parseInt(form.pulse) : null,
          temperature: form.temperature ? parseFloat(form.temperature) : null,
          spo2: form.spo2 ? parseInt(form.spo2) : null,
          respiratory_rate: form.respiratory_rate ? parseInt(form.respiratory_rate) : null,
          height_cm: form.height_cm ? parseFloat(form.height_cm) : null,
          weight_kg: form.weight_kg ? parseFloat(form.weight_kg) : null,
          blood_sugar_mg: form.blood_sugar_mg ? parseFloat(form.blood_sugar_mg) : null,
          pain_score: form.pain_score ? parseInt(form.pain_score) : null,
        }),
      });
      if (r.ok) {
        setMessage({ type: "success", text: existing ? "Assessment updated" : "Assessment saved. Visit advanced to Nurse Assessed." });
        setExisting(true);
        onAssessmentSaved();
      } else {
        const data = await r.json();
        setMessage({ type: "error", text: data.error || "Save failed" });
      }
    } catch { setMessage({ type: "error", text: "Network error" }); }
    finally { setLoading(false); setTimeout(() => setMessage(null), 4000); }
  };

  const set = (field: keyof VitalsForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm(prev => ({ ...prev, [field]: e.target.value }));

  return (
    <div className="bg-white border rounded-lg p-5">
      <div className="flex items-center justify-between mb-4">
        <h4 className="font-semibold text-gray-900">Nurse Assessment</h4>
        {existing && <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded">Recorded</span>}
      </div>

      {message && (
        <div className={`mb-4 px-3 py-2 rounded text-sm ${
          message.type === "success" ? "bg-green-50 text-green-700" : "bg-red-50 text-red-700"
        }`}>{message.text}</div>
      )}

      <div className="space-y-4">
        <div>
          <div className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-2">Vital Signs</div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1">BP Systolic (mmHg)</label>
              <input type="number" value={form.bp_systolic} onChange={set("bp_systolic")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" placeholder="120" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">BP Diastolic (mmHg)</label>
              <input type="number" value={form.bp_diastolic} onChange={set("bp_diastolic")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" placeholder="80" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Pulse (bpm)</label>
              <input type="number" value={form.pulse} onChange={set("pulse")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" placeholder="72" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Temperature (F)</label>
              <input type="number" step="0.1" value={form.temperature} onChange={set("temperature")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" placeholder="98.6" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">SpO2 (%)</label>
              <input type="number" value={form.spo2} onChange={set("spo2")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" placeholder="98" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Resp. Rate (/min)</label>
              <input type="number" value={form.respiratory_rate} onChange={set("respiratory_rate")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" placeholder="16" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Blood Sugar (mg/dL)</label>
              <input type="number" value={form.blood_sugar_mg} onChange={set("blood_sugar_mg")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" placeholder="100" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Pain Score (0-10)</label>
              <input type="number" min="0" max="10" value={form.pain_score} onChange={set("pain_score")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" placeholder="0" />
            </div>
          </div>
        </div>

        <div>
          <div className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-2">Anthropometry</div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1">Height (cm)</label>
              <input type="number" step="0.1" value={form.height_cm} onChange={set("height_cm")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" placeholder="170" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Weight (kg)</label>
              <input type="number" step="0.1" value={form.weight_kg} onChange={set("weight_kg")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" placeholder="70" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">BMI (auto)</label>
              <input type="text" value={bmi} readOnly className="w-full border rounded px-2 py-1.5 text-sm bg-gray-50" />
            </div>
          </div>
        </div>

        <div>
          <div className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-2">Clinical Notes</div>
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1">Chief Complaint</label>
              <textarea value={form.chief_complaint} onChange={set("chief_complaint")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" rows={2} />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">History of Present Illness</label>
              <textarea value={form.history_of_present_illness} onChange={set("history_of_present_illness")} disabled={!canEdit}
                className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" rows={2} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-gray-500 mb-1">Allergies Noted</label>
                <textarea value={form.allergies_noted} onChange={set("allergies_noted")} disabled={!canEdit}
                  className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" rows={2} />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Current Medications</label>
                <textarea value={form.current_medications} onChange={set("current_medications")} disabled={!canEdit}
                  className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" rows={2} />
              </div>
            </div>
          </div>
        </div>

        <div>
          <div className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-2">Triage</div>
          <div className="flex gap-2 flex-wrap">
            {TRIAGE_OPTIONS.map(t => (
              <button key={t.value} disabled={!canEdit}
                onClick={() => setForm(prev => ({ ...prev, triage_category: t.value }))}
                className={`px-3 py-1.5 rounded text-xs font-medium border transition-all disabled:opacity-50 ${
                  form.triage_category === t.value ? `${t.color} ring-2 ring-offset-1 ring-gray-300` : "bg-gray-50 text-gray-500"
                }`}>{t.label}</button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-xs text-gray-500 mb-1">Nurse Notes</label>
          <textarea value={form.nurse_notes} onChange={set("nurse_notes")} disabled={!canEdit}
            className="w-full border rounded px-2 py-1.5 text-sm disabled:bg-gray-50" rows={2} />
        </div>

        {canEdit && (
          <button onClick={handleSave} disabled={loading}
            className="px-6 py-2 bg-indigo-600 text-white rounded text-sm font-medium hover:bg-indigo-700 disabled:opacity-50">
            {loading ? "Saving..." : existing ? "Update Assessment" : "Save Assessment"}
          </button>
        )}
      </div>
    </div>
  );
}
