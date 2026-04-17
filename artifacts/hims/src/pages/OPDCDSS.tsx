import { authFetch } from "@/lib/authFetch";
import { useState, useCallback } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

export default function OPDCDSS() {
  const [visitId, setVisitId] = useState("");
  const [patientId, setPatientId] = useState("");
  const [loading, setLoading] = useState(false);

  const [vitalsForm, setVitalsForm] = useState({
    bp_systolic: "", bp_diastolic: "", pulse_rate: "", respiratory_rate: "",
    temperature: "", spo2: "", weight: ""
  });
  const [vitalsResult, setVitalsResult] = useState<any>(null);

  const [diagnosis, setDiagnosis] = useState("");
  const [diagnosisResult, setDiagnosisResult] = useState<any>(null);
  const [riskScores, setRiskScores] = useState<any[]>([]);
  const [protocols, setProtocols] = useState<any[]>([]);

  const analyseVitals = async () => {
    if (!visitId || !patientId) return;
    setLoading(true);
    try {
      const vitals: any = {};
      if (vitalsForm.bp_systolic) vitals.bp_systolic = parseFloat(vitalsForm.bp_systolic);
      if (vitalsForm.bp_diastolic) vitals.bp_diastolic = parseFloat(vitalsForm.bp_diastolic);
      if (vitalsForm.pulse_rate) vitals.pulse_rate = parseFloat(vitalsForm.pulse_rate);
      if (vitalsForm.respiratory_rate) vitals.respiratory_rate = parseFloat(vitalsForm.respiratory_rate);
      if (vitalsForm.temperature) vitals.temperature = parseFloat(vitalsForm.temperature);
      if (vitalsForm.spo2) vitals.spo2 = parseFloat(vitalsForm.spo2);

      const r = await authFetch(`${API}/api/opd/cdss/analyse-vitals`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({ visit_id: parseInt(visitId), patient_id: parseInt(patientId), vitals })
      });
      if (r.ok) setVitalsResult(await r.json());
    } catch {}
    setLoading(false);
  };

  const analyseDiagnosis = async () => {
    if (!visitId || !diagnosis) return;
    setLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/cdss/analyse-diagnosis`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          visit_id: parseInt(visitId), patient_id: patientId ? parseInt(patientId) : null,
          diagnosis, patient_context: {}, clinical_context: { chief_complaint: diagnosis }
        })
      });
      if (r.ok) setDiagnosisResult(await r.json());
    } catch {}
    setLoading(false);
  };

  const loadRiskScores = useCallback(async () => {
    if (!visitId) return;
    try {
      const r = await authFetch(`${API}/api/opd/cdss/risk-scores/${visitId}`, { headers: headers() });
      if (r.ok) setRiskScores(await r.json());
    } catch {}
  }, [visitId]);

  const loadProtocols = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/cdss/protocols`, { headers: headers() });
      if (r.ok) setProtocols(await r.json());
    } catch {}
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">Clinical Decision Support System (CDSS)</h2>
        <p className="text-sm text-gray-500 mt-1">AI-powered risk scoring, differential diagnosis, and protocol adherence</p>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Visit ID</label>
          <input type="number" value={visitId} onChange={e => setVisitId(e.target.value)}
            className="w-full border rounded px-3 py-2 text-sm" />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Patient ID</label>
          <input type="number" value={patientId} onChange={e => setPatientId(e.target.value)}
            className="w-full border rounded px-3 py-2 text-sm" />
        </div>
        <div className="flex items-end gap-2">
          <button onClick={() => { loadRiskScores(); loadProtocols(); }}
            className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Load History</button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-6">
        <div className="border rounded-lg p-4 bg-white">
          <h3 className="font-semibold text-gray-900 mb-3">Vitals Risk Analysis</h3>
          <div className="grid grid-cols-3 gap-3 mb-4">
            {[
              { key: "bp_systolic", label: "SBP (mmHg)", placeholder: "120" },
              { key: "bp_diastolic", label: "DBP (mmHg)", placeholder: "80" },
              { key: "pulse_rate", label: "Pulse (/min)", placeholder: "72" },
              { key: "respiratory_rate", label: "RR (/min)", placeholder: "16" },
              { key: "temperature", label: "Temp (C)", placeholder: "36.5" },
              { key: "spo2", label: "SpO2 (%)", placeholder: "98" }
            ].map(f => (
              <div key={f.key}>
                <label className="block text-xs text-gray-600 mb-1">{f.label}</label>
                <input type="number" step="0.1" placeholder={f.placeholder}
                  value={(vitalsForm as any)[f.key]}
                  onChange={e => setVitalsForm(prev => ({ ...prev, [f.key]: e.target.value }))}
                  className="w-full border rounded px-2 py-1.5 text-sm" />
              </div>
            ))}
          </div>
          <button onClick={analyseVitals} disabled={loading || !visitId || !patientId}
            className="w-full bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700 disabled:opacity-50">
            {loading ? "Analysing..." : "Calculate Risk Scores"}
          </button>

          {vitalsResult && (
            <div className="mt-4 space-y-3">
              <div className={`rounded p-3 ${vitalsResult.critical ? "bg-red-50 border border-red-200" : "bg-green-50 border border-green-200"}`}>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">NEWS Score</span>
                  <span className={`text-lg font-bold ${
                    vitalsResult.news?.level === "high" ? "text-red-700" :
                    vitalsResult.news?.level === "medium" ? "text-amber-700" : "text-green-700"
                  }`}>{vitalsResult.news?.total}</span>
                </div>
                <div className="text-xs mt-1">
                  Risk: <span className="font-medium uppercase">{vitalsResult.news?.level}</span>
                  <span className="ml-2 inline-block w-3 h-3 rounded-full" style={{
                    backgroundColor: vitalsResult.news?.color === "red" ? "#ef4444" :
                      vitalsResult.news?.color === "amber" ? "#f59e0b" : "#22c55e"
                  }} />
                </div>
              </div>

              <div className="rounded p-3 bg-gray-50 border">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">qSOFA Score</span>
                  <span className={`text-lg font-bold ${
                    vitalsResult.qsofa?.level === "sepsis_risk" ? "text-red-700" : "text-green-700"
                  }`}>{vitalsResult.qsofa?.total}/2</span>
                </div>
                <div className="text-xs mt-1">{vitalsResult.qsofa?.level === "sepsis_risk" ? "Sepsis risk - further assessment needed" : "Low risk"}</div>
              </div>

              {vitalsResult.alerts?.length > 0 && (
                <div className="space-y-1">
                  {vitalsResult.alerts.map((a: string, i: number) => (
                    <div key={i} className={`text-xs px-3 py-2 rounded ${
                      a.startsWith("CRITICAL") ? "bg-red-100 text-red-800" :
                      a.startsWith("WARNING") ? "bg-amber-100 text-amber-800" : "bg-blue-100 text-blue-800"
                    }`}>{a}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="border rounded-lg p-4 bg-white">
          <h3 className="font-semibold text-gray-900 mb-3">AI Differential Diagnosis</h3>
          <div className="mb-4">
            <label className="block text-xs text-gray-600 mb-1">Working Diagnosis / Chief Complaint</label>
            <input type="text" value={diagnosis} onChange={e => setDiagnosis(e.target.value)}
              className="w-full border rounded px-3 py-2 text-sm"
              placeholder="e.g. Chest pain, shortness of breath" />
          </div>
          <button onClick={analyseDiagnosis} disabled={loading || !visitId || !diagnosis}
            className="w-full bg-purple-600 text-white px-4 py-2 text-sm rounded hover:bg-purple-700 disabled:opacity-50">
            {loading ? "Analysing..." : "Get AI Differentials"}
          </button>

          {diagnosisResult && (
            <div className="mt-4 space-y-3">
              {diagnosisResult.ai_differentials?.differentials && (
                <div>
                  <h4 className="text-xs font-medium text-gray-600 mb-2">Differential Diagnoses</h4>
                  {diagnosisResult.ai_differentials.differentials.map((d: any, i: number) => (
                    <div key={i} className="flex items-center gap-2 py-1.5 border-b last:border-0">
                      <span className="text-xs font-mono w-6">{i + 1}.</span>
                      <div className="flex-1">
                        <div className="text-sm font-medium">{d.diagnosis}</div>
                        <div className="text-xs text-gray-500">{d.supporting_evidence}</div>
                      </div>
                      <div className="text-right">
                        <div className="text-sm font-semibold">{d.probability_percent}%</div>
                        <div className="w-20 bg-gray-200 rounded-full h-1.5">
                          <div className="bg-blue-600 rounded-full h-1.5" style={{ width: `${d.probability_percent}%` }} />
                        </div>
                      </div>
                      {d.icd10 && <span className="text-xs text-gray-400 font-mono">{d.icd10}</span>}
                    </div>
                  ))}
                </div>
              )}

              {diagnosisResult.ai_differentials?.red_flags && (
                <div className="bg-red-50 rounded p-3">
                  <h4 className="text-xs font-medium text-red-700 mb-1">Red Flags</h4>
                  <ul className="text-xs text-red-600 space-y-0.5">
                    {diagnosisResult.ai_differentials.red_flags.map((f: string, i: number) => (
                      <li key={i}>- {f}</li>
                    ))}
                  </ul>
                </div>
              )}

              {diagnosisResult.ai_differentials?.recommended_next_steps && (
                <div className="bg-blue-50 rounded p-3">
                  <h4 className="text-xs font-medium text-blue-700 mb-1">Recommended Next Steps</h4>
                  <ul className="text-xs text-blue-600 space-y-0.5">
                    {diagnosisResult.ai_differentials.recommended_next_steps.map((s: string, i: number) => (
                      <li key={i}>- {s}</li>
                    ))}
                  </ul>
                </div>
              )}

              {diagnosisResult.matching_protocols?.length > 0 && (
                <div className="bg-amber-50 rounded p-3">
                  <h4 className="text-xs font-medium text-amber-700 mb-1">Matching Protocols</h4>
                  {diagnosisResult.matching_protocols.map((p: any, i: number) => (
                    <div key={i} className="text-xs text-amber-600">
                      {p.protocol_name} ({p.specialty})
                    </div>
                  ))}
                </div>
              )}

              {diagnosisResult.protocol_adherence && (
                <div className="border rounded p-3">
                  <h4 className="text-xs font-medium text-gray-700 mb-2">Protocol Adherence</h4>
                  {diagnosisResult.protocol_adherence.completed_steps && (
                    <div className="text-xs text-green-600 mb-1">
                      Completed: {diagnosisResult.protocol_adherence.completed_steps.join(", ")}
                    </div>
                  )}
                  {diagnosisResult.protocol_adherence.missing_steps && (
                    <div className="text-xs text-red-600">
                      Missing: {diagnosisResult.protocol_adherence.missing_steps.map((s: any) =>
                        typeof s === "string" ? s : s.step
                      ).join(", ")}
                    </div>
                  )}
                </div>
              )}

              <div className="text-xs text-gray-400 italic">
                AI suggestion - review before acting. Processed locally.
              </div>
            </div>
          )}
        </div>
      </div>

      {riskScores.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-gray-700 mb-3">Risk Score History</h3>
          <div className="border rounded overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className="text-left px-4 py-2 font-medium text-gray-600">Type</th>
                  <th className="text-left px-4 py-2 font-medium text-gray-600">Score</th>
                  <th className="text-left px-4 py-2 font-medium text-gray-600">Level</th>
                  <th className="text-left px-4 py-2 font-medium text-gray-600">Alert</th>
                  <th className="text-left px-4 py-2 font-medium text-gray-600">Calculated</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {riskScores.map((s: any) => (
                  <tr key={s.id} className="hover:bg-gray-50">
                    <td className="px-4 py-2 uppercase font-mono">{s.score_type}</td>
                    <td className="px-4 py-2 font-semibold">{s.score_value}</td>
                    <td className="px-4 py-2">
                      <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                        s.score_interpretation === "high" || s.score_interpretation === "sepsis_risk" ? "bg-red-100 text-red-700" :
                        s.score_interpretation === "medium" ? "bg-amber-100 text-amber-700" : "bg-green-100 text-green-700"
                      }`}>{s.score_interpretation}</span>
                    </td>
                    <td className="px-4 py-2">{s.alert_triggered ? "Yes" : "No"}</td>
                    <td className="px-4 py-2 text-gray-500">{new Date(s.calculated_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {protocols.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-gray-700 mb-3">Available Clinical Protocols</h3>
          <div className="grid grid-cols-3 gap-3">
            {protocols.map((p: any) => (
              <div key={p.id} className="border rounded p-3 bg-white">
                <div className="font-medium text-sm">{p.protocol_name}</div>
                <div className="text-xs text-gray-500">{p.specialty}</div>
                <div className="text-xs text-gray-400 mt-1">
                  Triggers: {(p.trigger_keywords || []).slice(0, 3).join(", ")}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
