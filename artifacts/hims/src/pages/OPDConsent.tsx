import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

interface ConsentTemplate {
  id: number; template_code: string; template_name: string; procedure_category: string;
  base_content: string; risk_factors: any[]; required_signatures: string[];
}

interface PatientConsent {
  id: number; patient_id: number; visit_id: number; template_name: string; template_code: string;
  consent_given: boolean; patient_signature: string | null; patient_signed_at: string | null;
  consent_given_at: string; language_used: string; comprehension_score: number | null;
  ai_generated: boolean; final_content: string; created_at: string;
}

export default function OPDConsent() {
  const [templates, setTemplates] = useState<ConsentTemplate[]>([]);
  const [consents, setConsents] = useState<PatientConsent[]>([]);
  const [compliance, setCompliance] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [activeView, setActiveView] = useState<"list" | "generate">("list");
  const [visitId, setVisitId] = useState("");
  const [patientId, setPatientId] = useState("");
  const [selectedTemplate, setSelectedTemplate] = useState<number | null>(null);
  const [aiContent, setAiContent] = useState<any>(null);
  const [personalizedContent, setPersonalizedContent] = useState("");
  const [generating, setGenerating] = useState(false);
  const [signing, setSigning] = useState(false);
  const [signatureText, setSignatureText] = useState("");
  const [language, setLanguage] = useState("en");

  const loadTemplates = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/consent/templates`, { headers: headers() });
      if (r.ok) setTemplates(await r.json());
    } catch {}
  }, []);

  const loadConsents = useCallback(async () => {
    if (!visitId) return;
    setLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/consent/visit/${visitId}`, { headers: headers() });
      if (r.ok) setConsents(await r.json());
    } catch {}
    setLoading(false);
  }, [visitId]);

  const loadCompliance = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/consent/compliance/report`, { headers: headers() });
      if (r.ok) setCompliance(await r.json());
    } catch {}
  }, []);

  useEffect(() => { loadTemplates(); loadCompliance(); }, [loadTemplates, loadCompliance]);
  useEffect(() => { if (visitId) loadConsents(); }, [visitId, loadConsents]);

  const generateConsent = async () => {
    if (!selectedTemplate || !patientId || !visitId) return;
    setGenerating(true);
    try {
      const r = await authFetch(`${API}/api/opd/consent/generate`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({ template_id: selectedTemplate, patient_id: parseInt(patientId), visit_id: parseInt(visitId), preferred_language: language })
      });
      if (r.ok) {
        const data = await r.json();
        setAiContent(data);
        setPersonalizedContent(data.personalized_content || data.template?.base_content || "");
        setActiveView("generate");
      }
    } catch {}
    setGenerating(false);
  };

  const signConsent = async () => {
    if (!personalizedContent || !signatureText) return;
    setSigning(true);
    try {
      const r = await authFetch(`${API}/api/opd/consent/sign`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          template_id: selectedTemplate,
          patient_id: parseInt(patientId),
          visit_id: parseInt(visitId),
          consent_type: "procedure",
          final_content: personalizedContent,
          language_used: language,
          patient_signature: signatureText,
          consent_given: true,
          ai_personalised_content: aiContent?.ai_content ? JSON.stringify(aiContent.ai_content) : null,
          ai_interaction_log_id: aiContent?.ai_log_id || null,
          comprehension_questions: aiContent?.comprehension_questions,
          comprehension_answers: [],
          comprehension_score: null
        })
      });
      if (r.ok) {
        setActiveView("list");
        setAiContent(null);
        setPersonalizedContent("");
        setSignatureText("");
        loadConsents();
      }
    } catch {}
    setSigning(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Consent Management</h2>
          <p className="text-sm text-gray-500 mt-1">AI-assisted informed consent generation and tracking</p>
        </div>
        {compliance && (
          <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-2 text-sm">
            <span className="text-gray-600">Compliance: </span>
            <span className={`font-semibold ${parseFloat(compliance.compliance_percent || 0) >= 90 ? "text-green-700" : "text-amber-700"}`}>
              {compliance.compliance_percent || 0}%
            </span>
            <span className="text-gray-500 ml-2">({compliance.signed_consents || 0}/{compliance.total_consents || 0} signed)</span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-4 gap-4">
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Visit ID</label>
          <input type="number" value={visitId} onChange={e => setVisitId(e.target.value)}
            className="w-full border rounded px-3 py-2 text-sm" placeholder="Visit ID" />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Patient ID</label>
          <input type="number" value={patientId} onChange={e => setPatientId(e.target.value)}
            className="w-full border rounded px-3 py-2 text-sm" placeholder="Patient ID" />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Template</label>
          <select value={selectedTemplate || ""} onChange={e => setSelectedTemplate(Number(e.target.value) || null)}
            className="w-full border rounded px-3 py-2 text-sm">
            <option value="">Select template...</option>
            {templates.map(t => (
              <option key={t.id} value={t.id}>{t.template_name}</option>
            ))}
          </select>
        </div>
        <div className="flex items-end gap-2">
          <select value={language} onChange={e => setLanguage(e.target.value)}
            className="border rounded px-3 py-2 text-sm">
            <option value="en">English</option>
            <option value="te">Telugu</option>
            <option value="hi">Hindi</option>
          </select>
          <button onClick={generateConsent} disabled={generating || !selectedTemplate || !patientId || !visitId}
            className="bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700 disabled:opacity-50">
            {generating ? "Generating..." : "Generate Consent"}
          </button>
        </div>
      </div>

      {activeView === "generate" && aiContent && (
        <div className="bg-white border rounded-lg p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-gray-900">AI-Generated Consent Document</h3>
            <span className="text-xs bg-blue-100 text-blue-700 px-2 py-1 rounded">AI Draft - Review Required</span>
          </div>

          {aiContent.ai_content && (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <h4 className="text-sm font-medium text-gray-700 mb-2">Clinical Content</h4>
                <div className="bg-gray-50 rounded p-3 text-sm space-y-2">
                  {aiContent.ai_content.procedure_explanation && (
                    <div><span className="font-medium">Procedure: </span>{aiContent.ai_content.procedure_explanation}</div>
                  )}
                  {aiContent.ai_content.risks && (
                    <div>
                      <span className="font-medium">Risks:</span>
                      <ul className="list-disc ml-4 mt-1">
                        {aiContent.ai_content.risks.map((r: string, i: number) => <li key={i}>{r}</li>)}
                      </ul>
                    </div>
                  )}
                  {aiContent.ai_content.alternatives && (
                    <div>
                      <span className="font-medium">Alternatives:</span>
                      <ul className="list-disc ml-4 mt-1">
                        {aiContent.ai_content.alternatives.map((a: string, i: number) => <li key={i}>{a}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
              <div>
                <h4 className="text-sm font-medium text-gray-700 mb-2">Patient-Friendly Version</h4>
                <div className="bg-green-50 rounded p-3 text-sm">
                  {aiContent.ai_content.expected_outcomes && (
                    <div><span className="font-medium">Expected Outcomes: </span>{aiContent.ai_content.expected_outcomes}</div>
                  )}
                  {aiContent.ai_content.refusal_consequences && (
                    <div className="mt-2"><span className="font-medium">If you decline: </span>{aiContent.ai_content.refusal_consequences}</div>
                  )}
                </div>
              </div>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Final Consent Content (editable)</label>
            <textarea value={personalizedContent} onChange={e => setPersonalizedContent(e.target.value)}
              rows={6} className="w-full border rounded px-3 py-2 text-sm" />
          </div>

          {aiContent.comprehension_questions?.length > 0 && (
            <div className="bg-yellow-50 border border-yellow-200 rounded p-4">
              <h4 className="text-sm font-medium text-gray-700 mb-2">Comprehension Check</h4>
              {aiContent.comprehension_questions.map((q: any, i: number) => (
                <div key={i} className="flex items-center gap-2 text-sm py-1">
                  <span>{q.question}</span>
                </div>
              ))}
            </div>
          )}

          <div className="border-t pt-4">
            <label className="block text-sm font-medium text-gray-700 mb-1">Patient Signature (Type full name)</label>
            <input type="text" value={signatureText} onChange={e => setSignatureText(e.target.value)}
              className="w-full border rounded px-3 py-2 text-sm font-serif italic text-lg"
              placeholder="Type patient full name as signature" />
          </div>

          <div className="flex gap-3">
            <button onClick={signConsent} disabled={signing || !signatureText || !personalizedContent}
              className="bg-green-600 text-white px-6 py-2 text-sm rounded hover:bg-green-700 disabled:opacity-50">
              {signing ? "Saving..." : "Sign & Save Consent"}
            </button>
            <button onClick={() => { setActiveView("list"); setAiContent(null); }}
              className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Cancel</button>
          </div>
        </div>
      )}

      <div>
        <h3 className="text-sm font-semibold text-gray-700 mb-3">Consent Records {visitId && `for Visit #${visitId}`}</h3>
        {loading ? (
          <div className="text-sm text-gray-500 py-4 text-center">Loading...</div>
        ) : consents.length === 0 ? (
          <div className="text-sm text-gray-500 py-8 text-center border rounded bg-gray-50">
            {visitId ? "No consents recorded for this visit" : "Enter a Visit ID to view consent records"}
          </div>
        ) : (
          <div className="border rounded overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className="text-left px-4 py-2 font-medium text-gray-600">Template</th>
                  <th className="text-left px-4 py-2 font-medium text-gray-600">Language</th>
                  <th className="text-left px-4 py-2 font-medium text-gray-600">Status</th>
                  <th className="text-left px-4 py-2 font-medium text-gray-600">AI Generated</th>
                  <th className="text-left px-4 py-2 font-medium text-gray-600">Comprehension</th>
                  <th className="text-left px-4 py-2 font-medium text-gray-600">Signed At</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {consents.map(c => (
                  <tr key={c.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3">{c.template_name || c.template_code}</td>
                    <td className="px-4 py-3 uppercase">{c.language_used}</td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                        c.consent_given && c.patient_signature ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"
                      }`}>
                        {c.consent_given && c.patient_signature ? "Signed" : "Pending"}
                      </span>
                    </td>
                    <td className="px-4 py-3">{c.ai_generated ? "Yes" : "No"}</td>
                    <td className="px-4 py-3">{c.comprehension_score != null ? `${c.comprehension_score}%` : "--"}</td>
                    <td className="px-4 py-3 text-gray-500">{c.patient_signed_at ? new Date(c.patient_signed_at).toLocaleString() : "--"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <h3 className="text-sm font-semibold text-gray-700 mb-3">Available Templates</h3>
        <div className="grid grid-cols-3 gap-3">
          {templates.map(t => (
            <div key={t.id} className="border rounded p-3 bg-white hover:border-blue-300">
              <div className="font-medium text-sm">{t.template_name}</div>
              <div className="text-xs text-gray-500 mt-1">{t.procedure_category}</div>
              <div className="text-xs text-gray-400 mt-1">Signatures: {(t.required_signatures || []).join(", ")}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
