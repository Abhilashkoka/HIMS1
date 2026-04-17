import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

export default function EmergencyTab() {
  const [view, setView] = useState<"plans" | "activations">("plans");
  const [plans, setPlans] = useState<any[]>([]);
  const [activations, setActivations] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [formType, setFormType] = useState<"plan" | "activate">("plan");
  const [form, setForm] = useState<any>({});

  useEffect(() => { loadAll(); }, []);

  async function loadAll() {
    try {
      const [pR, aR] = await Promise.all([
        authFetch(`${API}/api/roster/emergency/plans`, { headers: headers() }),
        authFetch(`${API}/api/roster/emergency/activations`, { headers: headers() })
      ]);
      setPlans(await pR.json());
      setActivations(await aR.json());
    } catch {}
  }

  async function submit() {
    try {
      const url = formType === "plan" ? "/api/roster/emergency/plans" : "/api/roster/emergency/activate";
      await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(form) });
      setShowForm(false);
      setForm({});
      loadAll();
    } catch {}
  }

  async function deactivate(id: number) {
    const notes = prompt("Debrief notes:");
    if (notes === null) return;
    await authFetch(`${API}/api/roster/emergency/activations/${id}/deactivate`, {
      method: "PUT", headers: headers(), body: JSON.stringify({ debrief_notes: notes })
    });
    loadAll();
  }

  async function respond(id: number) {
    await authFetch(`${API}/api/roster/emergency/activations/${id}/respond`, {
      method: "PUT", headers: headers()
    });
    loadAll();
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-2 border-b pb-2">
        {(["plans", "activations"] as const).map(v => (
          <button key={v} onClick={() => setView(v)}
            className={`px-3 py-1.5 text-sm rounded-t ${view === v ? "bg-white border border-b-0 font-medium" : "text-gray-500 hover:text-gray-800"}`}>
            {v === "plans" ? "Emergency Plans" : "MCI Activations"}
          </button>
        ))}
      </div>

      {view === "plans" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">Emergency Staffing Plans ({plans.length})</h3>
            <button onClick={() => { setFormType("plan"); setForm({ scenario_type: "mass_casualty" }); setShowForm(true); }}
              className="px-3 py-1.5 text-sm bg-black text-white rounded">Create Plan</button>
          </div>
          {plans.length === 0 ? <p className="text-sm text-gray-500">No emergency plans configured</p> : (
            <div className="space-y-3">
              {plans.map((p: any) => {
                const depts = typeof p.departments_affected === 'string' ? JSON.parse(p.departments_affected) : (p.departments_affected || []);
                const channels = typeof p.communication_channels === 'string' ? JSON.parse(p.communication_channels) : (p.communication_channels || []);
                return (
                  <div key={p.id} className={`border rounded p-4 ${!p.is_active ? "opacity-50" : ""}`}>
                    <div className="flex justify-between">
                      <div>
                        <div className="font-medium">{p.plan_name}</div>
                        <div className="text-xs text-gray-500">{p.plan_code} -- {p.scenario_type?.replace(/_/g, " ")}</div>
                      </div>
                      <div className="flex gap-2 items-center">
                        <span className={`text-xs px-2 py-0.5 rounded ${p.is_active ? "bg-green-100 text-green-700" : "bg-gray-100"}`}>{p.is_active ? "Active" : "Inactive"}</span>
                        <button onClick={() => { setFormType("activate"); setForm({ plan_id: p.id, severity_level: "level_2" }); setShowForm(true); }}
                          className="px-2 py-1 text-xs bg-red-600 text-white rounded hover:bg-red-700">ACTIVATE</button>
                      </div>
                    </div>
                    {p.activation_criteria && <div className="text-sm text-gray-600 mt-2">{p.activation_criteria}</div>}
                    <div className="flex gap-4 mt-2 text-xs text-gray-500">
                      <span>Depts: {depts.length || "All"}</span>
                      <span>Channels: {channels.join(", ") || "None"}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {view === "activations" && (
        <div className="space-y-4">
          <h3 className="font-medium">MCI Activations ({activations.length})</h3>
          {activations.length === 0 ? <p className="text-sm text-gray-500">No activations recorded</p> : (
            <div className="space-y-3">
              {activations.map((a: any) => {
                const calledBack = typeof a.staff_called_back === 'string' ? JSON.parse(a.staff_called_back) : (a.staff_called_back || []);
                const responded = typeof a.staff_responded === 'string' ? JSON.parse(a.staff_responded) : (a.staff_responded || []);
                return (
                  <div key={a.id} className={`border rounded p-4 ${a.status === "active" ? "border-red-300 bg-red-50" : ""}`}>
                    <div className="flex justify-between items-start">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{a.activation_number}</span>
                          <span className={`text-xs px-2 py-0.5 rounded ${a.status === "active" ? "bg-red-100 text-red-700" : "bg-gray-100"}`}>{a.status}</span>
                          <span className={`text-xs px-2 py-0.5 rounded ${a.severity_level === "level_3" ? "bg-red-100 text-red-700" : a.severity_level === "level_2" ? "bg-orange-100 text-orange-700" : "bg-amber-100 text-amber-700"}`}>{a.severity_level}</span>
                        </div>
                        <div className="text-sm text-gray-500 mt-1">{a.plan_name}</div>
                        {a.incident_description && <div className="text-sm mt-1">{a.incident_description}</div>}
                      </div>
                      {a.status === "active" && (
                        <div className="flex gap-2">
                          <button onClick={() => respond(a.id)} className="text-xs px-2 py-1 bg-blue-600 text-white rounded">Respond</button>
                          <button onClick={() => deactivate(a.id)} className="text-xs px-2 py-1 bg-gray-600 text-white rounded">Deactivate</button>
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-4 gap-4 mt-3 text-xs">
                      <div><span className="text-gray-500">Activated:</span> {new Date(a.activated_at).toLocaleString()}</div>
                      <div><span className="text-gray-500">Called Back:</span> {calledBack.length} staff</div>
                      <div><span className="text-gray-500">Responded:</span> {responded.length} staff</div>
                      <div><span className="text-gray-500">Response Rate:</span> {a.response_rate_percent || 0}%</div>
                    </div>
                    {a.deactivated_at && (
                      <div className="text-xs text-gray-500 mt-2">Deactivated: {new Date(a.deactivated_at).toLocaleString()}</div>
                    )}
                    {a.debrief_notes && <div className="text-sm mt-2 p-2 bg-gray-50 rounded">{a.debrief_notes}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {showForm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-[500px]">
            <h3 className="font-medium mb-4">{formType === "plan" ? "Create Emergency Plan" : "Activate Emergency Response"}</h3>

            {formType === "plan" && (
              <div className="space-y-3">
                <div><label className="block text-sm text-gray-600 mb-1">Plan Name</label>
                  <input className="w-full border rounded px-3 py-2 text-sm" value={form.plan_name || ""} onChange={e => setForm({...form, plan_name: e.target.value})} /></div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Code</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.plan_code || ""} onChange={e => setForm({...form, plan_code: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Scenario</label>
                    <select className="w-full border rounded px-3 py-2 text-sm" value={form.scenario_type || "mass_casualty"} onChange={e => setForm({...form, scenario_type: e.target.value})}>
                      <option value="mass_casualty">Mass Casualty</option><option value="natural_disaster">Natural Disaster</option>
                      <option value="pandemic_surge">Pandemic Surge</option><option value="infrastructure_failure">Infrastructure Failure</option>
                      <option value="chemical_spill">Chemical Spill</option><option value="fire">Fire</option>
                    </select></div>
                </div>
                <div><label className="block text-sm text-gray-600 mb-1">Activation Criteria</label>
                  <textarea className="w-full border rounded px-3 py-2 text-sm" rows={2} value={form.activation_criteria || ""} onChange={e => setForm({...form, activation_criteria: e.target.value})} /></div>
              </div>
            )}

            {formType === "activate" && (
              <div className="space-y-3">
                <div className="p-3 bg-red-50 border border-red-200 rounded text-sm text-red-700">
                  This will trigger an emergency callback of all available staff. Proceed with caution.
                </div>
                <div><label className="block text-sm text-gray-600 mb-1">Severity Level</label>
                  <select className="w-full border rounded px-3 py-2 text-sm" value={form.severity_level || "level_2"} onChange={e => setForm({...form, severity_level: e.target.value})}>
                    <option value="level_1">Level 1 - Standby</option><option value="level_2">Level 2 - Partial Activation</option>
                    <option value="level_3">Level 3 - Full Activation</option>
                  </select></div>
                <div><label className="block text-sm text-gray-600 mb-1">Incident Description</label>
                  <textarea className="w-full border rounded px-3 py-2 text-sm" rows={3} value={form.incident_description || ""} onChange={e => setForm({...form, incident_description: e.target.value})} /></div>
              </div>
            )}

            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setShowForm(false)} className="px-3 py-1.5 text-sm border rounded">Cancel</button>
              <button onClick={submit} className={`px-3 py-1.5 text-sm text-white rounded ${formType === "activate" ? "bg-red-600 hover:bg-red-700" : "bg-black"}`}>
                {formType === "activate" ? "ACTIVATE" : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
