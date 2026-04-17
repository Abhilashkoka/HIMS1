import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

export default function FatigueTab() {
  const [view, setView] = useState<"dashboard" | "scores" | "intensity" | "surveys" | "burnout">("dashboard");
  const [dashboard, setDashboard] = useState<any>(null);
  const [scores, setScores] = useState<any[]>([]);
  const [intensities, setIntensities] = useState<any[]>([]);
  const [surveys, setSurveys] = useState<any[]>([]);
  const [burnout, setBurnout] = useState<any[]>([]);
  const [calculating, setCalculating] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({});

  useEffect(() => { loadAll(); }, []);

  async function loadAll() {
    try {
      const [dR, sR, iR, svR, bR] = await Promise.all([
        authFetch(`${API}/api/roster/fatigue/dashboard`, { headers: headers() }),
        authFetch(`${API}/api/roster/fatigue/scores`, { headers: headers() }),
        authFetch(`${API}/api/roster/fatigue/intensity`, { headers: headers() }),
        authFetch(`${API}/api/roster/wellbeing/surveys`, { headers: headers() }),
        authFetch(`${API}/api/roster/burnout/register`, { headers: headers() })
      ]);
      setDashboard(await dR.json());
      setScores(await sR.json());
      setIntensities(await iR.json());
      setSurveys(await svR.json());
      setBurnout(await bR.json());
    } catch {}
  }

  async function calculateFatigue() {
    setCalculating(true);
    try {
      await authFetch(`${API}/api/roster/fatigue/calculate`, {
        method: "POST", headers: headers(), body: JSON.stringify({})
      });
      loadAll();
    } catch {}
    setCalculating(false);
  }

  async function evaluateBurnout() {
    try {
      await authFetch(`${API}/api/roster/burnout/evaluate`, {
        method: "POST", headers: headers(), body: JSON.stringify({})
      });
      loadAll();
    } catch {}
  }

  async function addIntensity() {
    try {
      await authFetch(`${API}/api/roster/fatigue/intensity`, {
        method: "POST", headers: headers(), body: JSON.stringify(form)
      });
      setShowForm(false);
      setForm({});
      loadAll();
    } catch {}
  }

  async function updateBurnoutCase(id: number, updates: any) {
    await authFetch(`${API}/api/roster/burnout/register/${id}`, {
      method: "PUT", headers: headers(), body: JSON.stringify(updates)
    });
    loadAll();
  }

  const levelColor = (level: string) => {
    switch (level) {
      case "CRITICAL": return "bg-red-100 text-red-700";
      case "HIGH": return "bg-orange-100 text-orange-700";
      case "MODERATE": return "bg-amber-100 text-amber-700";
      default: return "bg-green-100 text-green-700";
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2 border-b pb-2">
        {(["dashboard", "scores", "intensity", "surveys", "burnout"] as const).map(v => (
          <button key={v} onClick={() => setView(v)}
            className={`px-3 py-1.5 text-sm rounded-t ${view === v ? "bg-white border border-b-0 font-medium" : "text-gray-500 hover:text-gray-800"}`}>
            {v === "dashboard" ? "Wellbeing Dashboard" : v === "scores" ? "Fatigue Scores" : v === "intensity" ? "Shift Intensity" : v === "surveys" ? "Wellbeing Surveys" : "Burnout Register"}
          </button>
        ))}
      </div>

      {view === "dashboard" && (
        <div className="space-y-4">
          <div className="flex justify-end gap-2">
            <button onClick={calculateFatigue} disabled={calculating} className="px-3 py-1.5 text-sm border rounded hover:bg-gray-50">
              {calculating ? "Calculating..." : "Calculate Fatigue Scores"}
            </button>
            <button onClick={evaluateBurnout} className="px-3 py-1.5 text-sm bg-black text-white rounded">Evaluate Burnout Risk</button>
          </div>

          <div className="grid grid-cols-4 gap-4">
            {["LOW", "MODERATE", "HIGH", "CRITICAL"].map(level => {
              const count = dashboard?.distribution?.find((d: any) => d.fatigue_level === level)?.count || 0;
              return (
                <div key={level} className="border rounded p-4">
                  <div className="text-xs text-gray-500 uppercase mb-1">{level}</div>
                  <div className={`text-2xl font-semibold ${level === "CRITICAL" ? "text-red-600" : level === "HIGH" ? "text-orange-600" : level === "MODERATE" ? "text-amber-600" : "text-green-600"}`}>{count}</div>
                  <div className="text-xs text-gray-400">staff</div>
                </div>
              );
            })}
          </div>

          {dashboard?.departmentAverages?.length > 0 && (
            <div className="border rounded p-4">
              <h3 className="font-medium mb-3">Average Fatigue by Department</h3>
              <div className="space-y-2">
                {dashboard.departmentAverages.map((d: any, i: number) => (
                  <div key={i} className="flex items-center gap-3">
                    <div className="w-32 text-sm truncate">{d.department_name}</div>
                    <div className="flex-1 bg-gray-100 rounded-full h-4 relative">
                      <div className={`h-4 rounded-full ${parseFloat(d.avg_score) >= 70 ? "bg-red-400" : parseFloat(d.avg_score) >= 50 ? "bg-amber-400" : "bg-green-400"}`}
                        style={{ width: `${Math.min(parseFloat(d.avg_score), 100)}%` }} />
                    </div>
                    <div className="w-16 text-sm text-right">{parseFloat(d.avg_score).toFixed(1)}</div>
                    <div className="w-16 text-xs text-gray-400">{d.staff_count} staff</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {dashboard?.criticalStaff?.length > 0 && (
            <div className="border border-red-200 rounded p-4">
              <h3 className="font-medium mb-3 text-red-700">High/Critical Fatigue Staff</h3>
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-gray-500">
                  <th className="pb-2">Staff</th><th className="pb-2">Department</th><th className="pb-2">Score</th>
                </tr></thead>
                <tbody>
                  {dashboard.criticalStaff.map((s: any) => (
                    <tr key={s.staff_id} className="border-b">
                      <td className="py-2">{s.username}</td>
                      <td>{s.department_name}</td>
                      <td><span className={`px-2 py-0.5 text-xs rounded ${s.total_fatigue_score >= 85 ? "bg-red-100 text-red-700" : "bg-orange-100 text-orange-700"}`}>{s.total_fatigue_score}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {dashboard?.burnoutOpenCases?.length > 0 && (
            <div className="border rounded p-4">
              <h3 className="font-medium mb-2">Open Burnout Cases</h3>
              <div className="flex gap-4">
                {dashboard.burnoutOpenCases.map((c: any) => (
                  <div key={c.risk_level} className="text-center">
                    <div className={`text-lg font-semibold ${c.risk_level === "HIGH" ? "text-red-600" : c.risk_level === "MEDIUM" ? "text-amber-600" : "text-green-600"}`}>{c.count}</div>
                    <div className="text-xs text-gray-500">{c.risk_level}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {view === "scores" && (
        <div className="space-y-4">
          <h3 className="font-medium">Fatigue Scores ({scores.length})</h3>
          {scores.length === 0 ? <p className="text-sm text-gray-500">No scores calculated. Click "Calculate Fatigue Scores" to generate.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Staff</th><th className="pb-2">Dept</th><th className="pb-2">Total</th>
                <th className="pb-2">Level</th><th className="pb-2">Consec</th><th className="pb-2">Night</th>
                <th className="pb-2">Hours(7d)</th><th className="pb-2">Intensity</th>
              </tr></thead>
              <tbody>
                {scores.map((s: any) => (
                  <tr key={s.id} className="border-b hover:bg-gray-50">
                    <td className="py-2">{s.username}</td>
                    <td>{s.department_name}</td>
                    <td className="font-medium">{s.total_fatigue_score}</td>
                    <td><span className={`px-2 py-0.5 text-xs rounded ${levelColor(s.fatigue_level)}`}>{s.fatigue_level}</span></td>
                    <td>{s.consecutive_shifts_score}</td>
                    <td>{s.night_frequency_score}</td>
                    <td>{s.hours_last_7_days_score}</td>
                    <td>{s.shift_intensity_score}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {view === "intensity" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">Shift Intensity Master ({intensities.length})</h3>
            <button onClick={() => { setForm({ intensity_score: 5 }); setShowForm(true); }} className="px-3 py-1.5 text-sm bg-black text-white rounded">Add Intensity</button>
          </div>
          {intensities.length === 0 ? <p className="text-sm text-gray-500">No intensity scores configured</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Department</th><th className="pb-2">Shift</th><th className="pb-2">Score (1-10)</th><th className="pb-2">Reason</th>
              </tr></thead>
              <tbody>
                {intensities.map((i: any) => (
                  <tr key={i.id} className="border-b">
                    <td className="py-2">{i.department_name || i.department_id}</td>
                    <td>{i.shift_code}</td>
                    <td>
                      <div className="flex items-center gap-2">
                        <div className="w-20 bg-gray-100 rounded-full h-2"><div className={`h-2 rounded-full ${i.intensity_score >= 8 ? "bg-red-400" : i.intensity_score >= 5 ? "bg-amber-400" : "bg-green-400"}`} style={{ width: `${i.intensity_score * 10}%` }} /></div>
                        <span>{i.intensity_score}</span>
                      </div>
                    </td>
                    <td className="text-gray-500">{i.intensity_reason || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {view === "surveys" && (
        <div className="space-y-4">
          <h3 className="font-medium">Wellbeing Surveys ({surveys.length})</h3>
          {surveys.length === 0 ? <p className="text-sm text-gray-500">No surveys sent yet</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Staff</th><th className="pb-2">Period</th><th className="pb-2">Satisfaction</th>
                <th className="pb-2">Rest</th><th className="pb-2">Fairness</th><th className="pb-2">Wellbeing</th>
                <th className="pb-2">Score</th><th className="pb-2">Status</th>
              </tr></thead>
              <tbody>
                {surveys.map((s: any) => (
                  <tr key={s.id} className="border-b">
                    <td className="py-2">{s.is_anonymous ? "Anonymous" : s.username}</td>
                    <td>{s.survey_period}</td>
                    <td>{s.roster_satisfaction || "-"}</td>
                    <td>{s.rest_adequacy || "-"}</td>
                    <td>{s.workload_fairness || "-"}</td>
                    <td>{s.overall_wellbeing || "-"}</td>
                    <td className="font-medium">{s.wellbeing_score || "-"}</td>
                    <td><span className={`text-xs px-2 py-0.5 rounded ${s.completed_at ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>{s.completed_at ? "Completed" : "Pending"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {view === "burnout" && (
        <div className="space-y-4">
          <h3 className="font-medium">Burnout Risk Register ({burnout.length})</h3>
          {burnout.length === 0 ? <p className="text-sm text-gray-500">No burnout risk cases. Run "Evaluate Burnout Risk" to check.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Staff</th><th className="pb-2">Dept</th><th className="pb-2">Risk</th>
                <th className="pb-2">Avg Fatigue</th><th className="pb-2">Wellbeing</th>
                <th className="pb-2">Swaps</th><th className="pb-2">Status</th><th className="pb-2">Actions</th>
              </tr></thead>
              <tbody>
                {burnout.map((b: any) => (
                  <tr key={b.id} className="border-b hover:bg-gray-50">
                    <td className="py-2">{b.username}</td>
                    <td>{b.department_name}</td>
                    <td><span className={`px-2 py-0.5 text-xs rounded ${levelColor(b.risk_level)}`}>{b.risk_level}</span></td>
                    <td>{b.avg_fatigue_score_last_30_days}</td>
                    <td>{b.wellbeing_survey_score || "-"}</td>
                    <td>{b.swap_requests_initiated}</td>
                    <td><span className={`text-xs px-2 py-0.5 rounded ${b.status === "resolved" ? "bg-green-100 text-green-700" : b.status === "actioned" ? "bg-blue-100 text-blue-700" : "bg-amber-100 text-amber-700"}`}>{b.status}</span></td>
                    <td className="space-x-1">
                      {b.status === "open" && (
                        <button onClick={() => updateBurnoutCase(b.id, { status: "in_review" })} className="text-xs text-blue-600 hover:underline">Review</button>
                      )}
                      {b.status === "in_review" && (
                        <button onClick={() => updateBurnoutCase(b.id, { status: "actioned", action_taken: "Welfare check scheduled" })} className="text-xs text-blue-600 hover:underline">Action</button>
                      )}
                      {b.status === "actioned" && (
                        <button onClick={() => updateBurnoutCase(b.id, { status: "resolved" })} className="text-xs text-green-600 hover:underline">Resolve</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {showForm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-[400px]">
            <h3 className="font-medium mb-4">Add Shift Intensity</h3>
            <div className="space-y-3">
              <div><label className="block text-sm text-gray-600 mb-1">Department ID</label>
                <input type="number" className="w-full border rounded px-3 py-2 text-sm" value={form.department_id || ""} onChange={e => setForm({...form, department_id: parseInt(e.target.value)})} /></div>
              <div><label className="block text-sm text-gray-600 mb-1">Shift Code</label>
                <input className="w-full border rounded px-3 py-2 text-sm" value={form.shift_code || ""} onChange={e => setForm({...form, shift_code: e.target.value})} /></div>
              <div><label className="block text-sm text-gray-600 mb-1">Intensity (1-10)</label>
                <input type="number" min="1" max="10" className="w-full border rounded px-3 py-2 text-sm" value={form.intensity_score || 5} onChange={e => setForm({...form, intensity_score: parseInt(e.target.value)})} /></div>
              <div><label className="block text-sm text-gray-600 mb-1">Reason</label>
                <input className="w-full border rounded px-3 py-2 text-sm" value={form.intensity_reason || ""} onChange={e => setForm({...form, intensity_reason: e.target.value})} /></div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setShowForm(false)} className="px-3 py-1.5 text-sm border rounded">Cancel</button>
              <button onClick={addIntensity} className="px-3 py-1.5 text-sm bg-black text-white rounded">Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
