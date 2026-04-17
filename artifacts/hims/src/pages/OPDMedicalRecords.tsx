import { authFetch } from "@/lib/authFetch";
import { useState } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

export default function OPDMedicalRecords() {
  const [tab, setTab] = useState<"soap" | "mlc">("soap");
  const [visitId, setVisitId] = useState("");
  const [loading, setLoading] = useState(false);
  const [soapNote, setSoapNote] = useState<any>(null);
  const [mlcRecord, setMlcRecord] = useState<any>(null);
  const [mlcList, setMlcList] = useState<any[]>([]);
  const [showMlcCreate, setShowMlcCreate] = useState(false);

  const [editSoap, setEditSoap] = useState({ subjective: "", objective: "", assessment: "", plan: "" });

  const [mlcForm, setMlcForm] = useState({
    mlc_type: "rta", incident_date: "", incident_location: "", incident_description: "",
    brought_by: "", consciousness_on_arrival: "conscious", police_informed: false,
    police_station: "", fir_number: "", injury_description: ""
  });

  const generateSoap = async () => {
    if (!visitId) return;
    setLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/soap-notes/generate/${visitId}`, {
        method: "POST", headers: headers()
      });
      if (r.ok) {
        const data = await r.json();
        setSoapNote(data);
        setEditSoap({
          subjective: data.ai_draft?.subjective || "",
          objective: data.ai_draft?.objective || "",
          assessment: data.ai_draft?.assessment || "",
          plan: data.ai_draft?.plan || ""
        });
      }
    } catch {}
    setLoading(false);
  };

  const loadSoap = async () => {
    if (!visitId) return;
    try {
      const r = await authFetch(`${API}/api/opd/soap-notes/${visitId}`, { headers: headers() });
      if (r.ok) {
        const data = await r.json();
        if (data) {
          setSoapNote(data);
          setEditSoap({
            subjective: data.final_subjective || data.ai_draft_subjective || "",
            objective: data.final_objective || data.ai_draft_objective || "",
            assessment: data.final_assessment || data.ai_draft_assessment || "",
            plan: data.final_plan || data.ai_draft_plan || ""
          });
        }
      }
    } catch {}
  };

  const approveSoap = async () => {
    if (!visitId) return;
    setLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/soap-notes/approve/${visitId}`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          final_subjective: editSoap.subjective,
          final_objective: editSoap.objective,
          final_assessment: editSoap.assessment,
          final_plan: editSoap.plan
        })
      });
      if (r.ok) {
        const data = await r.json();
        setSoapNote(data);
      }
    } catch {}
    setLoading(false);
  };

  const loadMlc = async () => {
    if (!visitId) return;
    try {
      const r = await authFetch(`${API}/api/opd/mlc/${visitId}`, { headers: headers() });
      if (r.ok) setMlcRecord(await r.json());
    } catch {}
  };

  const loadMlcList = async () => {
    try {
      const r = await authFetch(`${API}/api/opd/mlc`, { headers: headers() });
      if (r.ok) setMlcList(await r.json());
    } catch {}
  };

  const createMlc = async () => {
    if (!visitId) return;
    setLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/mlc/create/${visitId}`, {
        method: "POST", headers: headers(),
        body: JSON.stringify(mlcForm)
      });
      if (r.ok) {
        const data = await r.json();
        setMlcRecord(data);
        setShowMlcCreate(false);
        loadMlcList();
      }
    } catch {}
    setLoading(false);
  };

  const signMlc = async (id: number) => {
    try {
      await authFetch(`${API}/api/opd/mlc/${id}/sign`, { method: "PATCH", headers: headers() });
      loadMlc();
      loadMlcList();
    } catch {}
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">Medical Records</h2>
        <p className="text-sm text-gray-500 mt-1">AI SOAP notes, documentation, and medicolegal case records</p>
      </div>

      <div className="flex gap-1 border-b">
        {[
          { id: "soap" as const, label: "SOAP Notes" },
          { id: "mlc" as const, label: "MLC Records" }
        ].map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === t.id ? "border-blue-600 text-blue-600" : "border-transparent text-gray-500 hover:text-gray-700"}`}>
            {t.label}
          </button>
        ))}
      </div>

      <div className="flex gap-3 items-end">
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Visit ID</label>
          <input type="number" value={visitId} onChange={e => setVisitId(e.target.value)}
            className="border rounded px-3 py-2 text-sm w-40" />
        </div>
        {tab === "soap" && (
          <>
            <button onClick={loadSoap} className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Load Existing</button>
            <button onClick={generateSoap} disabled={loading || !visitId}
              className="bg-purple-600 text-white px-4 py-2 text-sm rounded hover:bg-purple-700 disabled:opacity-50">
              {loading ? "Generating..." : "Generate AI SOAP Note"}
            </button>
          </>
        )}
        {tab === "mlc" && (
          <>
            <button onClick={loadMlc} className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Load MLC</button>
            <button onClick={() => { setShowMlcCreate(true); }}
              className="bg-red-600 text-white px-4 py-2 text-sm rounded hover:bg-red-700">Flag as MLC</button>
            <button onClick={loadMlcList} className="border px-4 py-2 text-sm rounded hover:bg-gray-50">View All MLCs</button>
          </>
        )}
      </div>

      {tab === "soap" && (
        <div className="space-y-4">
          {(soapNote || editSoap.subjective) && (
            <div className="border rounded-lg p-4 bg-white space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-gray-900">SOAP Note {soapNote?.approved_at ? "(Approved)" : "(Draft)"}</h3>
                {soapNote?.ai_generated && (
                  <span className="text-xs bg-blue-100 text-blue-700 px-2 py-1 rounded">
                    AI Generated {soapNote.ai_generation_latency_ms ? `(${soapNote.ai_generation_latency_ms}ms)` : ""}
                  </span>
                )}
              </div>

              {["subjective", "objective", "assessment", "plan"].map(section => (
                <div key={section}>
                  <label className="block text-sm font-medium text-gray-700 mb-1 capitalize">{section}</label>
                  <textarea
                    value={(editSoap as any)[section]}
                    onChange={e => setEditSoap(prev => ({ ...prev, [section]: e.target.value }))}
                    rows={4}
                    className={`w-full border rounded px-3 py-2 text-sm ${soapNote?.approved_at ? "bg-gray-50" : ""}`}
                    readOnly={!!soapNote?.approved_at}
                  />
                </div>
              ))}

              {!soapNote?.approved_at && (
                <div className="flex gap-3">
                  <button onClick={approveSoap} disabled={loading}
                    className="bg-green-600 text-white px-6 py-2 text-sm rounded hover:bg-green-700 disabled:opacity-50">
                    {loading ? "Saving..." : "Approve SOAP Note"}
                  </button>
                  <button onClick={generateSoap} disabled={loading}
                    className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Regenerate</button>
                </div>
              )}

              {soapNote?.approved_at && (
                <div className="text-xs text-green-600">
                  Approved at {new Date(soapNote.approved_at).toLocaleString()}
                </div>
              )}
            </div>
          )}

          {!soapNote && !editSoap.subjective && (
            <div className="text-sm text-gray-500 text-center py-12 bg-gray-50 rounded border">
              Enter a Visit ID and click "Generate AI SOAP Note" to create an AI-drafted clinical note
            </div>
          )}
        </div>
      )}

      {tab === "mlc" && (
        <div className="space-y-4">
          {showMlcCreate && (
            <div className="border rounded-lg p-4 bg-white space-y-4">
              <h3 className="font-semibold text-gray-900">Create MLC Record</h3>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-gray-600 mb-1">MLC Type</label>
                  <select value={mlcForm.mlc_type} onChange={e => setMlcForm(p => ({...p, mlc_type: e.target.value}))}
                    className="w-full border rounded px-3 py-2 text-sm">
                    {["rta","assault","poisoning","burns","fall","sexual_assault","domestic_violence","unnatural_death","other"].map(t =>
                      <option key={t} value={t}>{t.replace(/_/g, " ")}</option>
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-gray-600 mb-1">Incident Date</label>
                  <input type="datetime-local" value={mlcForm.incident_date}
                    onChange={e => setMlcForm(p => ({...p, incident_date: e.target.value}))}
                    className="w-full border rounded px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-gray-600 mb-1">Consciousness</label>
                  <select value={mlcForm.consciousness_on_arrival}
                    onChange={e => setMlcForm(p => ({...p, consciousness_on_arrival: e.target.value}))}
                    className="w-full border rounded px-3 py-2 text-sm">
                    <option value="conscious">Conscious</option>
                    <option value="drowsy">Drowsy</option>
                    <option value="unconscious">Unconscious</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <input type="text" placeholder="Incident Location" value={mlcForm.incident_location}
                  onChange={e => setMlcForm(p => ({...p, incident_location: e.target.value}))}
                  className="border rounded px-3 py-2 text-sm" />
                <input type="text" placeholder="Brought By" value={mlcForm.brought_by}
                  onChange={e => setMlcForm(p => ({...p, brought_by: e.target.value}))}
                  className="border rounded px-3 py-2 text-sm" />
                <div className="flex items-center gap-2">
                  <input type="checkbox" checked={mlcForm.police_informed}
                    onChange={e => setMlcForm(p => ({...p, police_informed: e.target.checked}))} />
                  <label className="text-sm">Police Informed</label>
                </div>
              </div>
              {mlcForm.police_informed && (
                <div className="grid grid-cols-2 gap-3">
                  <input type="text" placeholder="Police Station" value={mlcForm.police_station}
                    onChange={e => setMlcForm(p => ({...p, police_station: e.target.value}))}
                    className="border rounded px-3 py-2 text-sm" />
                  <input type="text" placeholder="FIR Number" value={mlcForm.fir_number}
                    onChange={e => setMlcForm(p => ({...p, fir_number: e.target.value}))}
                    className="border rounded px-3 py-2 text-sm" />
                </div>
              )}
              <textarea placeholder="Incident Description" value={mlcForm.incident_description}
                onChange={e => setMlcForm(p => ({...p, incident_description: e.target.value}))}
                rows={3} className="w-full border rounded px-3 py-2 text-sm" />
              <textarea placeholder="Injury Description (clinical findings)" value={mlcForm.injury_description}
                onChange={e => setMlcForm(p => ({...p, injury_description: e.target.value}))}
                rows={3} className="w-full border rounded px-3 py-2 text-sm" />
              <div className="flex gap-3">
                <button onClick={createMlc} disabled={loading || !visitId || !mlcForm.incident_description}
                  className="bg-red-600 text-white px-4 py-2 text-sm rounded hover:bg-red-700 disabled:opacity-50">
                  {loading ? "Creating..." : "Create MLC with AI Report"}
                </button>
                <button onClick={() => setShowMlcCreate(false)} className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Cancel</button>
              </div>
            </div>
          )}

          {mlcRecord && (
            <div className="border rounded-lg p-4 bg-white space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-gray-900">MLC Record: {mlcRecord.mlc_number}</h3>
                <span className="text-xs bg-red-100 text-red-700 px-2 py-1 rounded uppercase">{mlcRecord.mlc_type?.replace(/_/g, " ")}</span>
              </div>
              <div className="grid grid-cols-3 gap-3 text-sm">
                <div><span className="text-gray-500">Incident: </span>{mlcRecord.incident_date ? new Date(mlcRecord.incident_date).toLocaleString() : "--"}</div>
                <div><span className="text-gray-500">Location: </span>{mlcRecord.incident_location || "--"}</div>
                <div><span className="text-gray-500">Consciousness: </span>{mlcRecord.consciousness_on_arrival}</div>
              </div>
              {mlcRecord.incident_description && (
                <div className="bg-gray-50 rounded p-3 text-sm">{mlcRecord.incident_description}</div>
              )}
              {mlcRecord.injury_description && (
                <div className="bg-amber-50 rounded p-3 text-sm">
                  <span className="font-medium">Injuries: </span>{mlcRecord.injury_description}
                </div>
              )}
              {mlcRecord.ai_generated_report && (
                <div className="bg-blue-50 rounded p-3 text-sm">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="font-medium">AI-Generated Report</span>
                    <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded">Draft</span>
                  </div>
                  <div className="whitespace-pre-wrap">{mlcRecord.ai_generated_report}</div>
                </div>
              )}
              <div className="flex items-center gap-3 text-sm">
                <span className="text-gray-500">Police: {mlcRecord.police_informed ? `Informed (${mlcRecord.police_station || ""})` : "Not informed"}</span>
                {mlcRecord.fir_number && <span className="text-gray-500">FIR: {mlcRecord.fir_number}</span>}
              </div>
              {!mlcRecord.examining_doctor_signed_at && (
                <button onClick={() => signMlc(mlcRecord.id)}
                  className="bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700">Sign MLC</button>
              )}
              {mlcRecord.examining_doctor_signed_at && (
                <div className="text-xs text-green-600">Signed at {new Date(mlcRecord.examining_doctor_signed_at).toLocaleString()}</div>
              )}
            </div>
          )}

          {mlcList.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-gray-700 mb-3">All MLC Records</h3>
              <div className="border rounded overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 border-b">
                    <tr>
                      <th className="text-left px-4 py-2 font-medium text-gray-600">MLC #</th>
                      <th className="text-left px-4 py-2 font-medium text-gray-600">Patient</th>
                      <th className="text-left px-4 py-2 font-medium text-gray-600">Type</th>
                      <th className="text-left px-4 py-2 font-medium text-gray-600">Doctor</th>
                      <th className="text-left px-4 py-2 font-medium text-gray-600">Signed</th>
                      <th className="text-left px-4 py-2 font-medium text-gray-600">Created</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {mlcList.map((m: any) => (
                      <tr key={m.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => setMlcRecord(m)}>
                        <td className="px-4 py-2 font-mono text-xs">{m.mlc_number}</td>
                        <td className="px-4 py-2">{m.first_name} {m.last_name}</td>
                        <td className="px-4 py-2 capitalize">{m.mlc_type?.replace(/_/g, " ")}</td>
                        <td className="px-4 py-2">{m.doctor_name || "--"}</td>
                        <td className="px-4 py-2">{m.examining_doctor_signed_at ? "Yes" : "No"}</td>
                        <td className="px-4 py-2 text-gray-500">{new Date(m.created_at).toLocaleDateString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
