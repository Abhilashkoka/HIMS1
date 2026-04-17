import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

export default function TrainingTab() {
  const [view, setView] = useState<"dashboard" | "master" | "records" | "compliance" | "induction">("dashboard");
  const [dashboard, setDashboard] = useState<any>(null);
  const [masterList, setMasterList] = useState<any[]>([]);
  const [records, setRecords] = useState<any[]>([]);
  const [compliance, setCompliance] = useState<any[]>([]);
  const [inductions, setInductions] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [formType, setFormType] = useState<"training" | "record" | "induction">("training");
  const [form, setForm] = useState<any>({});

  useEffect(() => { loadAll(); }, []);

  async function loadAll() {
    try {
      const [dR, mR, rR, cR, iR] = await Promise.all([
        authFetch(`${API}/api/roster/training/dashboard`, { headers: headers() }),
        authFetch(`${API}/api/roster/training/master`, { headers: headers() }),
        authFetch(`${API}/api/roster/training/records`, { headers: headers() }),
        authFetch(`${API}/api/roster/training/compliance`, { headers: headers() }),
        authFetch(`${API}/api/roster/training/induction`, { headers: headers() })
      ]);
      setDashboard(await dR.json());
      setMasterList(await mR.json());
      setRecords(await rR.json());
      setCompliance(await cR.json());
      setInductions(await iR.json());
    } catch {}
  }

  async function submit() {
    try {
      const urls: Record<string, string> = {
        training: "/api/roster/training/master",
        record: "/api/roster/training/records",
        induction: "/api/roster/training/induction"
      };
      await authFetch(`${API}${urls[formType]}`, { method: "POST", headers: headers(), body: JSON.stringify(form) });
      setShowForm(false);
      setForm({});
      loadAll();
    } catch {}
  }

  async function refreshCompliance() {
    await authFetch(`${API}/api/roster/training/compliance/refresh`, { method: "POST", headers: headers() });
    loadAll();
  }

  async function updateInduction(id: number, updates: any) {
    await authFetch(`${API}/api/roster/training/induction/${id}`, {
      method: "PUT", headers: headers(), body: JSON.stringify(updates)
    });
    loadAll();
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-2 border-b pb-2">
        {(["dashboard", "master", "records", "compliance", "induction"] as const).map(v => (
          <button key={v} onClick={() => setView(v)}
            className={`px-3 py-1.5 text-sm rounded-t ${view === v ? "bg-white border border-b-0 font-medium" : "text-gray-500 hover:text-gray-800"}`}>
            {v === "dashboard" ? "Training Dashboard" : v === "master" ? "Training Master" : v === "records" ? "Records" : v === "compliance" ? "Compliance" : "Induction"}
          </button>
        ))}
      </div>

      {view === "dashboard" && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button onClick={refreshCompliance} className="px-3 py-1.5 text-sm border rounded hover:bg-gray-50">Refresh Compliance</button>
          </div>

          {dashboard && (
            <>
              <div className="grid grid-cols-3 gap-4">
                <div className="border rounded p-4">
                  <div className="text-xs text-gray-500 uppercase mb-1">Overall Compliance</div>
                  <div className="text-2xl font-semibold">
                    {dashboard.complianceRate?.total > 0
                      ? `${((dashboard.complianceRate.compliant / dashboard.complianceRate.total) * 100).toFixed(0)}%`
                      : "N/A"}
                  </div>
                  <div className="text-xs text-gray-400">{dashboard.complianceRate?.compliant || 0} / {dashboard.complianceRate?.total || 0}</div>
                </div>
                <div className="border border-amber-200 rounded p-4">
                  <div className="text-xs text-gray-500 uppercase mb-1">Expiring (30 days)</div>
                  <div className="text-2xl font-semibold text-amber-600">{dashboard.expiringSoon?.length || 0}</div>
                </div>
                <div className="border border-red-200 rounded p-4">
                  <div className="text-xs text-gray-500 uppercase mb-1">Overdue</div>
                  <div className="text-2xl font-semibold text-red-600">{dashboard.overdue?.length || 0}</div>
                </div>
              </div>

              {dashboard.byTraining?.length > 0 && (
                <div className="border rounded p-4">
                  <h3 className="font-medium mb-3">Compliance by Training</h3>
                  <div className="space-y-2">
                    {dashboard.byTraining.map((t: any, i: number) => {
                      const pct = t.total > 0 ? (t.compliant / t.total) * 100 : 0;
                      return (
                        <div key={i} className="flex items-center gap-3">
                          <div className="w-48 text-sm truncate">{t.training_name}</div>
                          <div className="flex-1 bg-gray-100 rounded-full h-3">
                            <div className={`h-3 rounded-full ${pct >= 80 ? "bg-green-400" : pct >= 50 ? "bg-amber-400" : "bg-red-400"}`} style={{ width: `${pct}%` }} />
                          </div>
                          <div className="w-20 text-sm text-right">{t.compliant}/{t.total}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {dashboard.inductionStats?.length > 0 && (
                <div className="border rounded p-4">
                  <h3 className="font-medium mb-2">Induction Status</h3>
                  <div className="flex gap-4">
                    {dashboard.inductionStats.map((s: any) => (
                      <div key={s.overall_status} className="text-center">
                        <div className={`text-lg font-semibold ${s.overall_status === "completed" ? "text-green-600" : s.overall_status === "in_progress" ? "text-blue-600" : "text-gray-600"}`}>{s.count}</div>
                        <div className="text-xs text-gray-500">{s.overall_status?.replace(/_/g, " ")}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {dashboard.expiringSoon?.length > 0 && (
                <div className="border border-amber-200 rounded p-4">
                  <h3 className="font-medium mb-3 text-amber-700">Expiring Soon</h3>
                  <table className="w-full text-sm">
                    <thead><tr className="border-b text-left text-gray-500">
                      <th className="pb-2">Staff</th><th className="pb-2">Training</th><th className="pb-2">Days Left</th>
                    </tr></thead>
                    <tbody>
                      {dashboard.expiringSoon.map((e: any) => (
                        <tr key={e.id} className="border-b">
                          <td className="py-1">{e.username}</td>
                          <td>{e.training_name}</td>
                          <td><span className={`text-xs px-2 py-0.5 rounded ${e.days_until_expiry <= 7 ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>{e.days_until_expiry} days</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {view === "master" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">Mandatory Training Master ({masterList.length})</h3>
            <button onClick={() => { setFormType("training"); setForm({ training_category: "clinical", frequency_months: 12, validity_months: 12, is_mandatory: true }); setShowForm(true); }}
              className="px-3 py-1.5 text-sm bg-black text-white rounded">Add Training</button>
          </div>
          {masterList.length === 0 ? <p className="text-sm text-gray-500">No training programs configured</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Training</th><th className="pb-2">Code</th><th className="pb-2">Category</th>
                <th className="pb-2">Frequency</th><th className="pb-2">Validity</th><th className="pb-2">Mandatory</th><th className="pb-2">Status</th>
              </tr></thead>
              <tbody>
                {masterList.map((t: any) => (
                  <tr key={t.id} className="border-b hover:bg-gray-50">
                    <td className="py-2 font-medium">{t.training_name}</td>
                    <td className="text-xs text-gray-400">{t.training_code || "-"}</td>
                    <td>{t.training_category}</td>
                    <td>{t.frequency_months}m</td>
                    <td>{t.validity_months}m</td>
                    <td>{t.is_mandatory ? <span className="text-xs bg-red-100 text-red-700 px-1.5 py-0.5 rounded">Yes</span> : "No"}</td>
                    <td><span className={`text-xs px-2 py-0.5 rounded ${t.is_active ? "bg-green-100 text-green-700" : "bg-gray-100"}`}>{t.is_active ? "Active" : "Inactive"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {view === "records" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">Training Records ({records.length})</h3>
            <button onClick={() => { setFormType("record"); setForm({ training_mode: "classroom", status: "enrolled" }); setShowForm(true); }}
              className="px-3 py-1.5 text-sm bg-black text-white rounded">Add Record</button>
          </div>
          {records.length === 0 ? <p className="text-sm text-gray-500">No training records</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Staff</th><th className="pb-2">Training</th><th className="pb-2">Date</th>
                <th className="pb-2">Score</th><th className="pb-2">Passed</th><th className="pb-2">Valid Until</th><th className="pb-2">Status</th>
              </tr></thead>
              <tbody>
                {records.map((r: any) => (
                  <tr key={r.id} className="border-b">
                    <td className="py-2">{r.username}</td>
                    <td>{r.training_name}</td>
                    <td>{r.training_date?.split("T")[0] || "-"}</td>
                    <td>{r.score || "-"}</td>
                    <td>{r.passed === true ? <span className="text-green-600">Yes</span> : r.passed === false ? <span className="text-red-600">No</span> : "-"}</td>
                    <td>{r.valid_until?.split("T")[0] || "-"}</td>
                    <td><span className={`text-xs px-2 py-0.5 rounded ${r.status === "completed" ? "bg-green-100 text-green-700" : r.status === "enrolled" ? "bg-blue-100 text-blue-700" : "bg-gray-100"}`}>{r.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {view === "compliance" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">Training Compliance ({compliance.length})</h3>
            <button onClick={refreshCompliance} className="px-3 py-1.5 text-sm border rounded hover:bg-gray-50">Refresh</button>
          </div>
          {compliance.length === 0 ? <p className="text-sm text-gray-500">No compliance data. Click "Refresh" to generate.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Staff</th><th className="pb-2">Training</th><th className="pb-2">Last Done</th>
                <th className="pb-2">Next Due</th><th className="pb-2">Days Left</th><th className="pb-2">Status</th>
              </tr></thead>
              <tbody>
                {compliance.map((c: any) => (
                  <tr key={c.id} className="border-b hover:bg-gray-50">
                    <td className="py-2">{c.username}</td>
                    <td>{c.training_name}</td>
                    <td>{c.last_completed_date?.split("T")[0] || "Never"}</td>
                    <td>{c.next_due_date?.split("T")[0] || "-"}</td>
                    <td>
                      {c.days_until_expiry !== null ? (
                        <span className={`text-xs px-2 py-0.5 rounded ${c.days_until_expiry < 0 ? "bg-red-100 text-red-700" : c.days_until_expiry <= 30 ? "bg-amber-100 text-amber-700" : "bg-green-100 text-green-700"}`}>
                          {c.days_until_expiry < 0 ? `${Math.abs(c.days_until_expiry)}d overdue` : `${c.days_until_expiry}d`}
                        </span>
                      ) : "-"}
                    </td>
                    <td><span className={`text-xs px-2 py-0.5 rounded ${c.is_compliant ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>{c.is_compliant ? "Compliant" : "Non-compliant"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {view === "induction" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">New Joiner Induction ({inductions.length})</h3>
            <button onClick={() => { setFormType("induction"); setForm({ supernumerary_shifts: 3 }); setShowForm(true); }}
              className="px-3 py-1.5 text-sm bg-black text-white rounded">Add Joiner</button>
          </div>
          {inductions.length === 0 ? <p className="text-sm text-gray-500">No induction records</p> : (
            <div className="space-y-3">
              {inductions.map((ind: any) => {
                const checks = [
                  { key: "orientation_completed", label: "Orientation" },
                  { key: "system_access_granted", label: "System Access" },
                  { key: "uniform_issued", label: "Uniform" },
                  { key: "id_card_issued", label: "ID Card" },
                  { key: "department_tour", label: "Dept Tour" },
                  { key: "safety_briefing", label: "Safety Briefing" },
                  { key: "fire_drill_attended", label: "Fire Drill" },
                  { key: "infection_control_trained", label: "Infection Control" },
                  { key: "ehr_training", label: "EHR Training" },
                  { key: "competency_sign_off", label: "Competency Sign-off" }
                ];
                const completed = checks.filter(c => ind[c.key]).length;
                const pct = (completed / checks.length) * 100;
                return (
                  <div key={ind.id} className="border rounded p-4">
                    <div className="flex justify-between items-start">
                      <div>
                        <div className="font-medium">{ind.username}</div>
                        <div className="text-xs text-gray-500">{ind.department_name} -- Joined {ind.join_date?.split("T")[0]}</div>
                      </div>
                      <span className={`text-xs px-2 py-0.5 rounded ${ind.overall_status === "completed" ? "bg-green-100 text-green-700" : "bg-blue-100 text-blue-700"}`}>{ind.overall_status?.replace(/_/g, " ")}</span>
                    </div>
                    <div className="mt-3">
                      <div className="flex justify-between text-xs text-gray-500 mb-1">
                        <span>Progress: {completed}/{checks.length}</span>
                        <span>{pct.toFixed(0)}%</span>
                      </div>
                      <div className="w-full bg-gray-100 rounded-full h-2">
                        <div className="bg-blue-400 h-2 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 mt-3">
                      {checks.map(c => (
                        <button key={c.key} onClick={() => !ind[c.key] && updateInduction(ind.id, { [c.key]: true })}
                          className={`text-xs px-2 py-1 rounded border ${ind[c.key] ? "bg-green-50 border-green-200 text-green-700" : "hover:bg-gray-50 cursor-pointer"}`}>
                          {ind[c.key] ? "Done" : ""} {c.label}
                        </button>
                      ))}
                    </div>
                    <div className="text-xs text-gray-500 mt-2">
                      Supernumerary: {ind.supernumerary_completed}/{ind.supernumerary_shifts} shifts
                      {ind.buddy_name && ` | Buddy: ${ind.buddy_name}`}
                    </div>
                    {ind.overall_status !== "completed" && completed === checks.length && (
                      <button onClick={() => updateInduction(ind.id, { overall_status: "completed" })}
                        className="mt-2 text-xs px-3 py-1 bg-green-600 text-white rounded">Mark Complete</button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {showForm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-[500px] max-h-[80vh] overflow-y-auto">
            <h3 className="font-medium mb-4">
              {formType === "training" ? "Add Training Program" : formType === "record" ? "Add Training Record" : "New Joiner Induction"}
            </h3>

            {formType === "training" && (
              <div className="space-y-3">
                <div><label className="block text-sm text-gray-600 mb-1">Training Name</label>
                  <input className="w-full border rounded px-3 py-2 text-sm" value={form.training_name || ""} onChange={e => setForm({...form, training_name: e.target.value})} /></div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Code</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.training_code || ""} onChange={e => setForm({...form, training_code: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Category</label>
                    <select className="w-full border rounded px-3 py-2 text-sm" value={form.training_category || "clinical"} onChange={e => setForm({...form, training_category: e.target.value})}>
                      <option value="clinical">Clinical</option><option value="safety">Safety</option>
                      <option value="compliance">Compliance</option><option value="soft_skills">Soft Skills</option>
                      <option value="technical">Technical</option><option value="mandatory">Mandatory</option>
                    </select></div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Frequency (months)</label>
                    <input type="number" className="w-full border rounded px-3 py-2 text-sm" value={form.frequency_months || 12} onChange={e => setForm({...form, frequency_months: parseInt(e.target.value)})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Validity (months)</label>
                    <input type="number" className="w-full border rounded px-3 py-2 text-sm" value={form.validity_months || 12} onChange={e => setForm({...form, validity_months: parseInt(e.target.value)})} /></div>
                </div>
                <div><label className="block text-sm text-gray-600 mb-1">Passing Score</label>
                  <input type="number" step="0.1" className="w-full border rounded px-3 py-2 text-sm" value={form.passing_score || ""} onChange={e => setForm({...form, passing_score: parseFloat(e.target.value)})} /></div>
              </div>
            )}

            {formType === "record" && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Staff ID</label>
                    <input type="number" className="w-full border rounded px-3 py-2 text-sm" value={form.staff_id || ""} onChange={e => setForm({...form, staff_id: parseInt(e.target.value)})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Training</label>
                    <select className="w-full border rounded px-3 py-2 text-sm" value={form.training_id || ""} onChange={e => setForm({...form, training_id: parseInt(e.target.value)})}>
                      <option value="">Select...</option>
                      {masterList.map(t => <option key={t.id} value={t.id}>{t.training_name}</option>)}
                    </select></div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Training Date</label>
                    <input type="date" className="w-full border rounded px-3 py-2 text-sm" value={form.training_date || ""} onChange={e => setForm({...form, training_date: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Mode</label>
                    <select className="w-full border rounded px-3 py-2 text-sm" value={form.training_mode || "classroom"} onChange={e => setForm({...form, training_mode: e.target.value})}>
                      <option value="classroom">Classroom</option><option value="online">Online</option>
                      <option value="on_the_job">On-the-Job</option><option value="simulation">Simulation</option>
                    </select></div>
                </div>
                <div><label className="block text-sm text-gray-600 mb-1">Trainer Name</label>
                  <input className="w-full border rounded px-3 py-2 text-sm" value={form.trainer_name || ""} onChange={e => setForm({...form, trainer_name: e.target.value})} /></div>
              </div>
            )}

            {formType === "induction" && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Staff ID</label>
                    <input type="number" className="w-full border rounded px-3 py-2 text-sm" value={form.staff_id || ""} onChange={e => setForm({...form, staff_id: parseInt(e.target.value)})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Join Date</label>
                    <input type="date" className="w-full border rounded px-3 py-2 text-sm" value={form.join_date || ""} onChange={e => setForm({...form, join_date: e.target.value})} /></div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Buddy Name</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.buddy_name || ""} onChange={e => setForm({...form, buddy_name: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Supernumerary Shifts</label>
                    <input type="number" className="w-full border rounded px-3 py-2 text-sm" value={form.supernumerary_shifts || 3} onChange={e => setForm({...form, supernumerary_shifts: parseInt(e.target.value)})} /></div>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setShowForm(false)} className="px-3 py-1.5 text-sm border rounded">Cancel</button>
              <button onClick={submit} className="px-3 py-1.5 text-sm bg-black text-white rounded">Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
