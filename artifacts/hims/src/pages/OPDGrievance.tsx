import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

export default function OPDGrievance() {
  const [tab, setTab] = useState<"grievances" | "satisfaction" | "dashboard">("grievances");
  const [grievances, setGrievances] = useState<any[]>([]);
  const [dashboard, setDashboard] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [showSubmit, setShowSubmit] = useState(false);
  const [showSurvey, setShowSurvey] = useState(false);

  const [gForm, setGForm] = useState({ patient_id: "", complaint_text: "", submission_channel: "reception", visit_id: "" });
  const [sForm, setSForm] = useState({
    visit_id: "", patient_id: "", doctor_id: "", department_id: "",
    score_waiting_time: "", score_doctor_communication: "", score_staff_behaviour: "",
    score_cleanliness: "", score_overall: "", positive_feedback: "", improvement_feedback: ""
  });
  const [resolveId, setResolveId] = useState<number | null>(null);
  const [resolveNotes, setResolveNotes] = useState("");

  const loadGrievances = useCallback(async () => {
    setLoading(true);
    try {
      const qs = statusFilter ? `?status=${statusFilter}` : "";
      const r = await authFetch(`${API}/api/opd/grievances${qs}`, { headers: headers() });
      if (r.ok) setGrievances(await r.json());
    } catch {}
    setLoading(false);
  }, [statusFilter]);

  const loadDashboard = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/satisfaction/dashboard`, { headers: headers() });
      if (r.ok) setDashboard(await r.json());
    } catch {}
  }, []);

  useEffect(() => { if (tab === "grievances") loadGrievances(); }, [tab, loadGrievances]);
  useEffect(() => { if (tab === "dashboard") loadDashboard(); }, [tab, loadDashboard]);

  const submitGrievance = async () => {
    try {
      const r = await authFetch(`${API}/api/opd/grievance/submit`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          patient_id: parseInt(gForm.patient_id),
          complaint_text: gForm.complaint_text,
          submission_channel: gForm.submission_channel,
          visit_id: gForm.visit_id ? parseInt(gForm.visit_id) : null
        })
      });
      if (r.ok) {
        setShowSubmit(false);
        setGForm({ patient_id: "", complaint_text: "", submission_channel: "reception", visit_id: "" });
        loadGrievances();
      }
    } catch {}
  };

  const submitSurvey = async () => {
    try {
      const body: any = {
        visit_id: sForm.visit_id ? parseInt(sForm.visit_id) : null,
        patient_id: parseInt(sForm.patient_id),
        doctor_id: sForm.doctor_id ? parseInt(sForm.doctor_id) : null,
        department_id: sForm.department_id ? parseInt(sForm.department_id) : null,
        positive_feedback: sForm.positive_feedback,
        improvement_feedback: sForm.improvement_feedback
      };
      for (const k of ["score_waiting_time","score_doctor_communication","score_staff_behaviour","score_cleanliness","score_overall"]) {
        if ((sForm as any)[k]) body[k] = parseInt((sForm as any)[k]);
      }
      const r = await authFetch(`${API}/api/opd/satisfaction/submit`, {
        method: "POST", headers: headers(), body: JSON.stringify(body)
      });
      if (r.ok) {
        setShowSurvey(false);
        setSForm({ visit_id: "", patient_id: "", doctor_id: "", department_id: "",
          score_waiting_time: "", score_doctor_communication: "", score_staff_behaviour: "",
          score_cleanliness: "", score_overall: "", positive_feedback: "", improvement_feedback: "" });
      }
    } catch {}
  };

  const resolveGrievance = async () => {
    if (!resolveId) return;
    try {
      await authFetch(`${API}/api/opd/grievance/${resolveId}/resolve`, {
        method: "PATCH", headers: headers(),
        body: JSON.stringify({ resolution_notes: resolveNotes, patient_satisfied: true })
      });
      setResolveId(null); setResolveNotes("");
      loadGrievances();
    } catch {}
  };

  const acknowledgeGrievance = async (id: number) => {
    try {
      await authFetch(`${API}/api/opd/grievance/${id}/acknowledge`, { method: "PATCH", headers: headers() });
      loadGrievances();
    } catch {}
  };

  const severityColor = (s: string) => {
    if (s === "critical") return "bg-red-100 text-red-700";
    if (s === "high") return "bg-orange-100 text-orange-700";
    if (s === "medium") return "bg-amber-100 text-amber-700";
    return "bg-green-100 text-green-700";
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Grievance & Satisfaction</h2>
          <p className="text-sm text-gray-500 mt-1">Patient feedback, complaints, and satisfaction tracking</p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => setShowSubmit(true)} className="bg-red-600 text-white px-4 py-2 text-sm rounded hover:bg-red-700">
            New Grievance
          </button>
          <button onClick={() => setShowSurvey(true)} className="bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700">
            New Survey
          </button>
        </div>
      </div>

      <div className="flex gap-1 border-b">
        {[
          { id: "grievances" as const, label: "Grievances" },
          { id: "satisfaction" as const, label: "Satisfaction Surveys" },
          { id: "dashboard" as const, label: "Dashboard" }
        ].map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === t.id ? "border-blue-600 text-blue-600" : "border-transparent text-gray-500 hover:text-gray-700"}`}>
            {t.label}
          </button>
        ))}
      </div>

      {showSubmit && (
        <div className="border rounded-lg p-4 bg-white space-y-3">
          <h3 className="font-semibold text-gray-900">Submit Grievance</h3>
          <div className="grid grid-cols-3 gap-3">
            <input type="number" placeholder="Patient ID" value={gForm.patient_id}
              onChange={e => setGForm(p => ({ ...p, patient_id: e.target.value }))}
              className="border rounded px-3 py-2 text-sm" />
            <input type="number" placeholder="Visit ID (optional)" value={gForm.visit_id}
              onChange={e => setGForm(p => ({ ...p, visit_id: e.target.value }))}
              className="border rounded px-3 py-2 text-sm" />
            <select value={gForm.submission_channel} onChange={e => setGForm(p => ({ ...p, submission_channel: e.target.value }))}
              className="border rounded px-3 py-2 text-sm">
              <option value="reception">Reception</option>
              <option value="phone">Phone</option>
              <option value="email">Email</option>
              <option value="portal">Portal</option>
              <option value="whatsapp">WhatsApp</option>
            </select>
          </div>
          <textarea placeholder="Complaint details..." value={gForm.complaint_text}
            onChange={e => setGForm(p => ({ ...p, complaint_text: e.target.value }))}
            rows={3} className="w-full border rounded px-3 py-2 text-sm" />
          <div className="flex gap-2">
            <button onClick={submitGrievance} disabled={!gForm.patient_id || !gForm.complaint_text}
              className="bg-red-600 text-white px-4 py-2 text-sm rounded hover:bg-red-700 disabled:opacity-50">Submit</button>
            <button onClick={() => setShowSubmit(false)} className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Cancel</button>
          </div>
        </div>
      )}

      {showSurvey && (
        <div className="border rounded-lg p-4 bg-white space-y-3">
          <h3 className="font-semibold text-gray-900">Satisfaction Survey</h3>
          <div className="grid grid-cols-4 gap-3">
            <input type="number" placeholder="Patient ID" value={sForm.patient_id}
              onChange={e => setSForm(p => ({ ...p, patient_id: e.target.value }))} className="border rounded px-3 py-2 text-sm" />
            <input type="number" placeholder="Visit ID" value={sForm.visit_id}
              onChange={e => setSForm(p => ({ ...p, visit_id: e.target.value }))} className="border rounded px-3 py-2 text-sm" />
            <input type="number" placeholder="Doctor ID" value={sForm.doctor_id}
              onChange={e => setSForm(p => ({ ...p, doctor_id: e.target.value }))} className="border rounded px-3 py-2 text-sm" />
            <input type="number" placeholder="Dept ID" value={sForm.department_id}
              onChange={e => setSForm(p => ({ ...p, department_id: e.target.value }))} className="border rounded px-3 py-2 text-sm" />
          </div>
          <div className="grid grid-cols-5 gap-3">
            {[
              { key: "score_waiting_time", label: "Waiting Time" },
              { key: "score_doctor_communication", label: "Doctor Comm." },
              { key: "score_staff_behaviour", label: "Staff Behaviour" },
              { key: "score_cleanliness", label: "Cleanliness" },
              { key: "score_overall", label: "Overall" }
            ].map(s => (
              <div key={s.key}>
                <label className="block text-xs text-gray-600 mb-1">{s.label} (1-5)</label>
                <input type="number" min="1" max="5" value={(sForm as any)[s.key]}
                  onChange={e => setSForm(p => ({ ...p, [s.key]: e.target.value }))}
                  className="w-full border rounded px-3 py-2 text-sm" />
              </div>
            ))}
          </div>
          <textarea placeholder="Positive feedback..." value={sForm.positive_feedback}
            onChange={e => setSForm(p => ({ ...p, positive_feedback: e.target.value }))}
            rows={2} className="w-full border rounded px-3 py-2 text-sm" />
          <textarea placeholder="Suggestions for improvement..." value={sForm.improvement_feedback}
            onChange={e => setSForm(p => ({ ...p, improvement_feedback: e.target.value }))}
            rows={2} className="w-full border rounded px-3 py-2 text-sm" />
          <div className="flex gap-2">
            <button onClick={submitSurvey} disabled={!sForm.patient_id}
              className="bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700 disabled:opacity-50">Submit Survey</button>
            <button onClick={() => setShowSurvey(false)} className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Cancel</button>
          </div>
        </div>
      )}

      {tab === "grievances" && (
        <div>
          <div className="flex gap-2 mb-3">
            {["", "open", "acknowledged", "investigating", "resolved", "escalated", "closed"].map(s => (
              <button key={s} onClick={() => setStatusFilter(s)}
                className={`px-3 py-1 text-xs rounded border ${statusFilter === s ? "bg-blue-50 border-blue-300 text-blue-700" : "hover:bg-gray-50"}`}>
                {s || "All"}
              </button>
            ))}
          </div>
          {loading ? <div className="text-sm text-gray-500 text-center py-4">Loading...</div> :
           grievances.length === 0 ? <div className="text-sm text-gray-500 text-center py-8 bg-gray-50 rounded border">No grievances found</div> : (
            <div className="space-y-3">
              {grievances.map(g => (
                <div key={g.id} className="border rounded-lg p-4 bg-white">
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-semibold">{g.grievance_number}</span>
                        <span className={`px-2 py-0.5 rounded text-xs font-medium ${severityColor(g.ai_severity || "low")}`}>
                          {g.ai_severity || "unclassified"}
                        </span>
                        <span className="px-2 py-0.5 rounded text-xs border">{g.status}</span>
                      </div>
                      <div className="text-sm text-gray-600 mt-1">
                        {g.first_name} {g.last_name} | {g.submission_channel} | {new Date(g.created_at).toLocaleDateString()}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      {g.status === "open" && (
                        <button onClick={() => acknowledgeGrievance(g.id)}
                          className="text-xs border px-3 py-1 rounded hover:bg-gray-50">Acknowledge</button>
                      )}
                      {g.status !== "resolved" && g.status !== "closed" && (
                        <button onClick={() => setResolveId(g.id)}
                          className="text-xs bg-green-600 text-white px-3 py-1 rounded hover:bg-green-700">Resolve</button>
                      )}
                    </div>
                  </div>
                  <div className="mt-2 text-sm text-gray-700 bg-gray-50 rounded p-2">{g.complaint_text}</div>
                  {(g.ai_category || g.ai_suggested_response) && (
                    <div className="mt-2 grid grid-cols-2 gap-3 text-xs">
                      <div>
                        <span className="font-medium text-gray-600">AI Category: </span>
                        <span>{g.ai_category}</span>
                        {g.ai_sentiment && <span className="ml-2 text-gray-400">({g.ai_sentiment})</span>}
                      </div>
                      {g.ai_suggested_response && (
                        <div>
                          <span className="font-medium text-gray-600">AI Suggested Response: </span>
                          <span className="text-gray-500">{g.ai_suggested_response}</span>
                        </div>
                      )}
                    </div>
                  )}
                  {g.sla_due_at && (
                    <div className={`text-xs mt-2 ${new Date(g.sla_due_at) < new Date() && g.status !== "resolved" ? "text-red-600 font-medium" : "text-gray-400"}`}>
                      SLA: {new Date(g.sla_due_at).toLocaleString()}
                      {new Date(g.sla_due_at) < new Date() && g.status !== "resolved" && " (BREACHED)"}
                    </div>
                  )}
                  {g.resolution_notes && (
                    <div className="mt-2 text-xs text-green-700 bg-green-50 rounded p-2">
                      Resolution: {g.resolution_notes}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {resolveId && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-96 space-y-4">
            <h3 className="font-semibold">Resolve Grievance</h3>
            <textarea value={resolveNotes} onChange={e => setResolveNotes(e.target.value)}
              rows={4} className="w-full border rounded px-3 py-2 text-sm" placeholder="Resolution notes..." />
            <div className="flex gap-2">
              <button onClick={resolveGrievance} className="bg-green-600 text-white px-4 py-2 text-sm rounded hover:bg-green-700">Resolve</button>
              <button onClick={() => setResolveId(null)} className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Cancel</button>
            </div>
          </div>
        </div>
      )}

      {tab === "satisfaction" && (
        <div className="space-y-4">
          <div className="text-sm text-gray-500">Recent satisfaction surveys submitted through the survey form above.</div>
          <div className="text-sm text-gray-500 text-center py-8 bg-gray-50 rounded border">
            Click "New Survey" above to record a patient satisfaction survey. View aggregate results in the Dashboard tab.
          </div>
        </div>
      )}

      {tab === "dashboard" && dashboard && (
        <div className="space-y-6">
          <div className="grid grid-cols-4 gap-4">
            {[
              { label: "Total Surveys", value: dashboard.satisfaction?.total_surveys || 0 },
              { label: "Avg Overall", value: dashboard.satisfaction?.avg_overall || "--" },
              { label: "Avg Waiting Time", value: dashboard.satisfaction?.avg_waiting || "--" },
              { label: "Priority Flags", value: dashboard.satisfaction?.priority_flags || 0 }
            ].map((s, i) => (
              <div key={i} className="border rounded-lg p-4 bg-white">
                <div className="text-2xl font-bold text-gray-900">{s.value}</div>
                <div className="text-xs text-gray-500 mt-1">{s.label}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-6">
            <div className="border rounded-lg p-4 bg-white">
              <h3 className="font-semibold text-gray-900 mb-3">Grievance Status</h3>
              <div className="space-y-2">
                {(dashboard.grievance_stats || []).map((gs: any) => (
                  <div key={gs.status} className="flex items-center justify-between text-sm">
                    <span className="capitalize">{gs.status}</span>
                    <span className="font-semibold">{gs.count}</span>
                  </div>
                ))}
                <div className="border-t pt-2 flex items-center justify-between text-sm text-red-600 font-medium">
                  <span>SLA Breached</span><span>{dashboard.sla_breached}</span>
                </div>
              </div>
            </div>

            <div className="border rounded-lg p-4 bg-white">
              <h3 className="font-semibold text-gray-900 mb-3">Satisfaction by Doctor</h3>
              <div className="space-y-2">
                {(dashboard.by_doctor || []).map((d: any) => (
                  <div key={d.doctor_id} className="flex items-center gap-3 text-sm">
                    <span className="flex-1 truncate">{d.doctor_name || `Doctor #${d.doctor_id}`}</span>
                    <span className="text-gray-500">{d.survey_count} surveys</span>
                    <span className="font-semibold w-8 text-right">{d.avg_score}</span>
                    <div className="w-20 bg-gray-200 rounded-full h-2">
                      <div className="bg-blue-600 rounded-full h-2" style={{ width: `${(parseFloat(d.avg_score || 0) / 5) * 100}%` }} />
                    </div>
                  </div>
                ))}
                {(dashboard.by_doctor || []).length === 0 && <div className="text-sm text-gray-500">No survey data yet</div>}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
