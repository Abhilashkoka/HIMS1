import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

export default function OPDPrescriptionAI() {
  const [tab, setTab] = useState<"check" | "templates" | "stewardship">("check");
  const [loading, setLoading] = useState(false);

  const [patientId, setPatientId] = useState("");
  const [visitId, setVisitId] = useState("");
  const [diagnosis, setDiagnosis] = useState("");
  const [medications, setMedications] = useState<any[]>([{ drug_name: "", dose: "", frequency: "", duration: "", route: "oral" }]);
  const [checkResult, setCheckResult] = useState<any>(null);

  const [templates, setTemplates] = useState<any[]>([]);
  const [showCreateTemplate, setShowCreateTemplate] = useState(false);
  const [tplForm, setTplForm] = useState({ template_name: "", condition_tags: "", medications: "" });

  const [stewardshipReport, setStewardshipReport] = useState<any>(null);

  const addMed = () => setMedications(prev => [...prev, { drug_name: "", dose: "", frequency: "", duration: "", route: "oral" }]);
  const removeMed = (idx: number) => setMedications(prev => prev.filter((_, i) => i !== idx));
  const updateMed = (idx: number, field: string, value: string) => {
    setMedications(prev => prev.map((m, i) => i === idx ? { ...m, [field]: value } : m));
  };

  const runCheck = async () => {
    if (!patientId || medications.filter(m => m.drug_name).length === 0) return;
    setLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/prescriptions/ai-check`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          patient_id: parseInt(patientId),
          medications: medications.filter(m => m.drug_name),
          diagnosis,
          visit_id: visitId ? parseInt(visitId) : null
        })
      });
      if (r.ok) setCheckResult(await r.json());
    } catch {}
    setLoading(false);
  };

  const loadTemplates = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/prescription-templates`, { headers: headers() });
      if (r.ok) setTemplates(await r.json());
    } catch {}
  }, []);

  const createTemplate = async () => {
    try {
      const meds = tplForm.medications ? JSON.parse(tplForm.medications) : medications.filter(m => m.drug_name);
      const tags = tplForm.condition_tags ? tplForm.condition_tags.split(",").map(t => t.trim()) : [];
      const r = await authFetch(`${API}/api/opd/prescription-templates`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          template_name: tplForm.template_name,
          condition_tags: tags,
          medications: meds
        })
      });
      if (r.ok) {
        setShowCreateTemplate(false);
        setTplForm({ template_name: "", condition_tags: "", medications: "" });
        loadTemplates();
      }
    } catch {}
  };

  const useTemplate = async (tpl: any) => {
    try {
      await authFetch(`${API}/api/opd/prescription-templates/${tpl.id}/use`, { method: "PATCH", headers: headers() });
      setMedications(tpl.medications || []);
      setTab("check");
      loadTemplates();
    } catch {}
  };

  const loadStewardship = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/antibiotic-stewardship/report`, { headers: headers() });
      if (r.ok) setStewardshipReport(await r.json());
    } catch {}
  }, []);

  useEffect(() => { if (tab === "templates") loadTemplates(); }, [tab, loadTemplates]);
  useEffect(() => { if (tab === "stewardship") loadStewardship(); }, [tab, loadStewardship]);

  const severityColor = (s: string) => {
    if (s === "Major" || s === "critical") return "text-red-700 bg-red-50";
    if (s === "Moderate" || s === "warnings") return "text-amber-700 bg-amber-50";
    return "text-green-700 bg-green-50";
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">Prescription Intelligence</h2>
        <p className="text-sm text-gray-500 mt-1">AI drug analysis, prescription templates, and antibiotic stewardship</p>
      </div>

      <div className="flex gap-1 border-b">
        {[
          { id: "check" as const, label: "AI Drug Check" },
          { id: "templates" as const, label: "Prescription Templates" },
          { id: "stewardship" as const, label: "Antibiotic Stewardship" }
        ].map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === t.id ? "border-blue-600 text-blue-600" : "border-transparent text-gray-500 hover:text-gray-700"}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === "check" && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-4">
            <input type="number" placeholder="Patient ID" value={patientId}
              onChange={e => setPatientId(e.target.value)} className="border rounded px-3 py-2 text-sm" />
            <input type="number" placeholder="Visit ID (optional)" value={visitId}
              onChange={e => setVisitId(e.target.value)} className="border rounded px-3 py-2 text-sm" />
            <input type="text" placeholder="Diagnosis" value={diagnosis}
              onChange={e => setDiagnosis(e.target.value)} className="border rounded px-3 py-2 text-sm" />
          </div>

          <div className="border rounded-lg p-4 bg-white">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-sm text-gray-900">Medications</h3>
              <button onClick={addMed} className="text-xs text-blue-600 hover:underline">+ Add Medication</button>
            </div>
            <div className="space-y-2">
              {medications.map((m, i) => (
                <div key={i} className="grid grid-cols-6 gap-2">
                  <input type="text" placeholder="Drug name" value={m.drug_name}
                    onChange={e => updateMed(i, "drug_name", e.target.value)}
                    className="border rounded px-2 py-1.5 text-sm col-span-2" />
                  <input type="text" placeholder="Dose" value={m.dose}
                    onChange={e => updateMed(i, "dose", e.target.value)}
                    className="border rounded px-2 py-1.5 text-sm" />
                  <input type="text" placeholder="Frequency" value={m.frequency}
                    onChange={e => updateMed(i, "frequency", e.target.value)}
                    className="border rounded px-2 py-1.5 text-sm" />
                  <select value={m.route} onChange={e => updateMed(i, "route", e.target.value)}
                    className="border rounded px-2 py-1.5 text-sm">
                    <option value="oral">Oral</option>
                    <option value="iv">IV</option>
                    <option value="im">IM</option>
                    <option value="sc">SC</option>
                    <option value="topical">Topical</option>
                    <option value="inhaled">Inhaled</option>
                  </select>
                  <button onClick={() => removeMed(i)} className="text-xs text-red-500 hover:text-red-700">Remove</button>
                </div>
              ))}
            </div>
          </div>

          <div className="flex gap-3">
            <button onClick={runCheck} disabled={loading || !patientId || medications.filter(m => m.drug_name).length === 0}
              className="bg-blue-600 text-white px-6 py-2 text-sm rounded hover:bg-blue-700 disabled:opacity-50">
              {loading ? "Analysing..." : "Run AI Drug Check"}
            </button>
            <button onClick={() => { setShowCreateTemplate(true); setTab("check"); }}
              disabled={medications.filter(m => m.drug_name).length === 0}
              className="border px-4 py-2 text-sm rounded hover:bg-gray-50 disabled:opacity-50">
              Save as Template
            </button>
          </div>

          {checkResult && (
            <div className="space-y-4">
              <div className={`rounded-lg p-4 border ${severityColor(checkResult.overall_safety)}`}>
                <div className="flex items-center gap-2">
                  <span className="font-semibold">Overall Safety: </span>
                  <span className="uppercase font-medium">{checkResult.overall_safety}</span>
                </div>
                {checkResult.ai_analysis?.summary && (
                  <div className="text-sm mt-1">{checkResult.ai_analysis.summary}</div>
                )}
              </div>

              {checkResult.interactions?.length > 0 && (
                <div className="border rounded p-3">
                  <h4 className="text-sm font-medium mb-2">Drug-Drug Interactions</h4>
                  {checkResult.interactions.map((i: any, idx: number) => (
                    <div key={idx} className={`text-xs p-2 rounded mb-1 ${severityColor(i.severity)}`}>
                      <span className="font-medium">[{i.severity}] </span>
                      {(i.drugs || []).join(" + ")}: {i.description}
                      {i.recommendation && <div className="mt-0.5 italic">Recommendation: {i.recommendation}</div>}
                    </div>
                  ))}
                </div>
              )}

              {checkResult.contraindications?.length > 0 && (
                <div className="border rounded p-3">
                  <h4 className="text-sm font-medium mb-2">Contraindications</h4>
                  {checkResult.contraindications.map((c: any, idx: number) => (
                    <div key={idx} className="text-xs p-2 rounded mb-1 bg-red-50 text-red-700">
                      {c.drug}: {c.condition} ({c.severity}) - {c.recommendation}
                    </div>
                  ))}
                </div>
              )}

              {checkResult.allergy_conflicts?.length > 0 && (
                <div className="border rounded p-3 bg-red-50">
                  <h4 className="text-sm font-medium text-red-700 mb-2">Allergy Conflicts</h4>
                  {checkResult.allergy_conflicts.map((a: any, idx: number) => (
                    <div key={idx} className="text-xs text-red-600 py-1">
                      {a.drug} - Patient allergic to: {a.allergy} ({a.severity})
                    </div>
                  ))}
                </div>
              )}

              {checkResult.dose_issues?.length > 0 && (
                <div className="border rounded p-3">
                  <h4 className="text-sm font-medium mb-2">Dose Issues</h4>
                  {checkResult.dose_issues.map((d: any, idx: number) => (
                    <div key={idx} className="text-xs p-2 rounded mb-1 bg-amber-50 text-amber-700">
                      {d.drug}: {d.issue} - {d.recommendation}
                    </div>
                  ))}
                </div>
              )}

              {checkResult.stewardship_alerts?.length > 0 && (
                <div className="border rounded p-3 bg-purple-50">
                  <h4 className="text-sm font-medium text-purple-700 mb-2">Antibiotic Stewardship</h4>
                  {checkResult.stewardship_alerts.map((a: any, idx: number) => (
                    <div key={idx} className="text-xs text-purple-600 py-1">{a.message}</div>
                  ))}
                </div>
              )}

              <div className="text-xs text-gray-400 italic">{checkResult.disclaimer}</div>
            </div>
          )}
        </div>
      )}

      {showCreateTemplate && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-96 space-y-4">
            <h3 className="font-semibold">Save Prescription Template</h3>
            <input type="text" placeholder="Template Name" value={tplForm.template_name}
              onChange={e => setTplForm(p => ({...p, template_name: e.target.value}))}
              className="w-full border rounded px-3 py-2 text-sm" />
            <input type="text" placeholder="Condition Tags (comma separated)" value={tplForm.condition_tags}
              onChange={e => setTplForm(p => ({...p, condition_tags: e.target.value}))}
              className="w-full border rounded px-3 py-2 text-sm" />
            <div className="text-xs text-gray-500">
              {medications.filter(m => m.drug_name).length} medication(s) will be saved
            </div>
            <div className="flex gap-2">
              <button onClick={createTemplate} disabled={!tplForm.template_name}
                className="bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700 disabled:opacity-50">Save Template</button>
              <button onClick={() => setShowCreateTemplate(false)}
                className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Cancel</button>
            </div>
          </div>
        </div>
      )}

      {tab === "templates" && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button onClick={() => setShowCreateTemplate(true)}
              className="bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700">
              Create Template
            </button>
          </div>
          {templates.length === 0 ? (
            <div className="text-sm text-gray-500 text-center py-8 bg-gray-50 rounded border">
              No prescription templates yet
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4">
              {templates.map(t => (
                <div key={t.id} className="border rounded-lg p-4 bg-white">
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="font-medium text-sm">{t.template_name}</h4>
                    <div className="flex items-center gap-2">
                      {t.is_ai_learned && <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded">AI Learned</span>}
                      <span className="text-xs text-gray-400">Used {t.usage_count}x</span>
                    </div>
                  </div>
                  {t.condition_tags?.length > 0 && (
                    <div className="flex gap-1 mb-2 flex-wrap">
                      {t.condition_tags.map((tag: string, i: number) => (
                        <span key={i} className="text-xs bg-gray-100 px-2 py-0.5 rounded">{tag}</span>
                      ))}
                    </div>
                  )}
                  <div className="text-xs text-gray-500 mb-3">
                    {(t.medications || []).length} medication(s):
                    {(t.medications || []).map((m: any) => m.drug_name || m.name).join(", ")}
                  </div>
                  <button onClick={() => useTemplate(t)}
                    className="text-xs bg-blue-50 text-blue-600 px-3 py-1 rounded hover:bg-blue-100">
                    Use Template
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "stewardship" && (
        <div className="space-y-4">
          {stewardshipReport ? (
            <>
              <div className="grid grid-cols-4 gap-4">
                {[
                  { label: "Total Antibiotics (30d)", value: stewardshipReport.summary?.total || 0 },
                  { label: "AI Appropriate", value: stewardshipReport.summary?.appropriate || 0 },
                  { label: "AI Inappropriate", value: stewardshipReport.summary?.inappropriate || 0 },
                  { label: "Justified Overrides", value: stewardshipReport.summary?.justified_overrides || 0 }
                ].map((s, i) => (
                  <div key={i} className="border rounded-lg p-4 bg-white">
                    <div className="text-2xl font-bold text-gray-900">{s.value}</div>
                    <div className="text-xs text-gray-500 mt-1">{s.label}</div>
                  </div>
                ))}
              </div>

              {stewardshipReport.by_antibiotic?.length > 0 && (
                <div className="border rounded-lg p-4 bg-white">
                  <h3 className="font-semibold text-sm text-gray-900 mb-3">Antibiotic Usage (30 days)</h3>
                  <div className="space-y-2">
                    {stewardshipReport.by_antibiotic.map((a: any) => (
                      <div key={a.antibiotic_name} className="flex items-center gap-3 text-sm">
                        <span className="flex-1">{a.antibiotic_name}</span>
                        <span className="text-gray-500">{a.count} prescriptions</span>
                        <span className="text-green-600">{a.appropriate_count} appropriate</span>
                        <div className="w-24 bg-gray-200 rounded-full h-2">
                          <div className="bg-green-600 rounded-full h-2"
                            style={{ width: `${a.count > 0 ? (a.appropriate_count / a.count) * 100 : 0}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="text-sm text-gray-500 text-center py-8 bg-gray-50 rounded border">
              Loading stewardship report...
            </div>
          )}
        </div>
      )}
    </div>
  );
}
