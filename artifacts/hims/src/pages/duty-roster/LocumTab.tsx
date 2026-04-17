import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

export default function LocumTab() {
  const [view, setView] = useState<"pool" | "agencies" | "requests" | "open-shifts" | "costs">("pool");
  const [locumStaff, setLocumStaff] = useState<any[]>([]);
  const [agencies, setAgencies] = useState<any[]>([]);
  const [poolTypes, setPoolTypes] = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [openShifts, setOpenShifts] = useState<any[]>([]);
  const [costSummary, setCostSummary] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [formType, setFormType] = useState<"staff" | "agency" | "request" | "pool-type">("staff");
  const [form, setForm] = useState<any>({});

  useEffect(() => { loadAll(); }, []);

  async function loadAll() {
    try {
      const [sR, aR, ptR, rR, osR, cR] = await Promise.all([
        authFetch(`${API}/api/roster/locum/staff`, { headers: headers() }),
        authFetch(`${API}/api/roster/locum/agencies`, { headers: headers() }),
        authFetch(`${API}/api/roster/locum/pool-types`, { headers: headers() }),
        authFetch(`${API}/api/roster/locum/requests`, { headers: headers() }),
        authFetch(`${API}/api/roster/locum/open-shifts`, { headers: headers() }),
        authFetch(`${API}/api/roster/locum/cost-summary`, { headers: headers() })
      ]);
      setLocumStaff(await sR.json());
      setAgencies(await aR.json());
      setPoolTypes(await ptR.json());
      setRequests(await rR.json());
      setOpenShifts(await osR.json());
      setCostSummary(await cR.json());
    } catch {}
  }

  async function submitForm() {
    try {
      const urlMap: Record<string, string> = {
        "staff": "/api/roster/locum/staff",
        "agency": "/api/roster/locum/agencies",
        "request": "/api/roster/locum/requests",
        "pool-type": "/api/roster/locum/pool-types"
      };
      await authFetch(`${API}${urlMap[formType]}`, { method: "POST", headers: headers(), body: JSON.stringify(form) });
      setShowForm(false);
      setForm({});
      loadAll();
    } catch {}
  }

  async function verifyLocum(id: number) {
    await authFetch(`${API}/api/roster/locum/staff/${id}/verify`, { method: "PUT", headers: headers() });
    loadAll();
  }

  async function completeInduction(id: number) {
    await authFetch(`${API}/api/roster/locum/staff/${id}/induction`, { method: "PUT", headers: headers() });
    loadAll();
  }

  async function assignLocum(requestId: number, locumId: number) {
    await authFetch(`${API}/api/roster/locum/requests/${requestId}/assign`, {
      method: "PUT", headers: headers(), body: JSON.stringify({ locum_id: locumId })
    });
    loadAll();
  }

  async function escalateRequest(requestId: number) {
    const agencyId = agencies[0]?.id;
    if (!agencyId) return;
    await authFetch(`${API}/api/roster/locum/requests/${requestId}/escalate`, {
      method: "PUT", headers: headers(), body: JSON.stringify({ agency_id: agencyId })
    });
    loadAll();
  }

  const credStatus = (l: any) => {
    if (!l.credentials_verified) return { label: "PENDING", cls: "bg-amber-100 text-amber-700" };
    if (l.registration_valid_upto && new Date(l.registration_valid_upto) < new Date())
      return { label: "EXPIRED", cls: "bg-red-100 text-red-700" };
    return { label: "VERIFIED", cls: "bg-green-100 text-green-700" };
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2 border-b pb-2">
        {(["pool", "agencies", "requests", "open-shifts", "costs"] as const).map(v => (
          <button key={v} onClick={() => setView(v)}
            className={`px-3 py-1.5 text-sm rounded-t ${view === v ? "bg-white border border-b-0 font-medium" : "text-gray-500 hover:text-gray-800"}`}>
            {v === "pool" ? "Locum Pool" : v === "agencies" ? "Agencies" : v === "requests" ? "Requests" : v === "open-shifts" ? "Open Shifts" : "Cost Dashboard"}
          </button>
        ))}
      </div>

      {view === "pool" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">Locum Staff Directory ({locumStaff.length})</h3>
            <div className="flex gap-2">
              <button onClick={() => { setFormType("pool-type"); setForm({}); setShowForm(true); }}
                className="px-3 py-1.5 text-sm border rounded hover:bg-gray-50">Add Pool Type</button>
              <button onClick={() => { setFormType("staff"); setForm({}); setShowForm(true); }}
                className="px-3 py-1.5 text-sm bg-black text-white rounded">Add Locum Staff</button>
            </div>
          </div>
          {locumStaff.length === 0 ? <p className="text-sm text-gray-500">No locum staff registered</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">ID</th><th className="pb-2">Name</th><th className="pb-2">Role</th>
                <th className="pb-2">Pool</th><th className="pb-2">Credentials</th><th className="pb-2">Rating</th>
                <th className="pb-2">Shifts</th><th className="pb-2">Actions</th>
              </tr></thead>
              <tbody>
                {locumStaff.map((l: any) => {
                  const cs = credStatus(l);
                  return (
                    <tr key={l.id} className="border-b hover:bg-gray-50">
                      <td className="py-2 text-xs text-gray-400">{l.locum_number}</td>
                      <td className="font-medium">{l.first_name} {l.last_name}</td>
                      <td>{l.role_type} {l.grade && `(${l.grade})`}</td>
                      <td>{l.pool_name || "-"}</td>
                      <td><span className={`px-2 py-0.5 rounded text-xs ${cs.cls}`}>{cs.label}</span></td>
                      <td>{l.avg_rating ? `${l.avg_rating}/5` : "-"}</td>
                      <td>{l.total_shifts_completed}</td>
                      <td className="space-x-1">
                        {!l.credentials_verified && (
                          <button onClick={() => verifyLocum(l.id)} className="text-xs text-blue-600 hover:underline">Verify</button>
                        )}
                        {!l.induction_completed && l.credentials_verified && (
                          <button onClick={() => completeInduction(l.id)} className="text-xs text-blue-600 hover:underline">Induction</button>
                        )}
                        {l.blacklisted && <span className="text-xs text-red-600">Blacklisted</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {view === "agencies" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">Empanelled Agencies ({agencies.length})</h3>
            <button onClick={() => { setFormType("agency"); setForm({}); setShowForm(true); }}
              className="px-3 py-1.5 text-sm bg-black text-white rounded">Add Agency</button>
          </div>
          {agencies.length === 0 ? <p className="text-sm text-gray-500">No agencies registered</p> : (
            <div className="grid grid-cols-2 gap-4">
              {agencies.map((a: any) => (
                <div key={a.id} className="border rounded p-4">
                  <div className="flex justify-between">
                    <div className="font-medium">{a.agency_name}</div>
                    <span className={`text-xs px-2 py-0.5 rounded ${a.is_active ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>
                      {a.is_active ? "Active" : "Inactive"}
                    </span>
                  </div>
                  <div className="text-sm text-gray-500 mt-1">{a.contact_person} -- {a.phone}</div>
                  <div className="grid grid-cols-3 gap-2 mt-3 text-xs">
                    <div><span className="text-gray-500">SLA:</span> {a.sla_response_hours}h</div>
                    <div><span className="text-gray-500">Markup:</span> {a.standard_markup_percent}%</div>
                    <div><span className="text-gray-500">Fulfillment:</span> {a.fulfillment_rate_percent || 0}%</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {view === "requests" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">Locum Requests ({requests.length})</h3>
            <button onClick={() => { setFormType("request"); setForm({ urgency: "routine", trigger_type: "planned_shortage" }); setShowForm(true); }}
              className="px-3 py-1.5 text-sm bg-black text-white rounded">New Request</button>
          </div>
          {requests.length === 0 ? <p className="text-sm text-gray-500">No locum requests</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Ref</th><th className="pb-2">Date</th><th className="pb-2">Dept</th>
                <th className="pb-2">Role</th><th className="pb-2">Urgency</th><th className="pb-2">Stage</th>
                <th className="pb-2">Status</th><th className="pb-2">Assigned To</th><th className="pb-2">Actions</th>
              </tr></thead>
              <tbody>
                {requests.map((r: any) => (
                  <tr key={r.id} className="border-b hover:bg-gray-50">
                    <td className="py-2 text-xs">{r.request_number}</td>
                    <td>{r.required_date?.split("T")[0]}</td>
                    <td>{r.department_name || "-"}</td>
                    <td>{r.role_type}</td>
                    <td><span className={`text-xs px-1.5 py-0.5 rounded ${r.urgency === "emergency" ? "bg-red-100 text-red-700" : r.urgency === "urgent" ? "bg-amber-100 text-amber-700" : "bg-gray-100"}`}>{r.urgency}</span></td>
                    <td>Step {r.escalation_level}</td>
                    <td><span className={`text-xs px-1.5 py-0.5 rounded ${r.status === "filled" ? "bg-green-100 text-green-700" : r.status === "cancelled" ? "bg-gray-100" : "bg-blue-100 text-blue-700"}`}>{r.status}</span></td>
                    <td>{r.locum_name ? `${r.locum_name} ${r.locum_last_name || ""}` : "-"}</td>
                    <td className="space-x-1">
                      {r.status !== "filled" && r.status !== "cancelled" && (
                        <>
                          {locumStaff.filter(l => l.credentials_verified && l.induction_completed && !l.blacklisted).length > 0 && (
                            <button onClick={() => assignLocum(r.id, locumStaff.find(l => l.credentials_verified && l.induction_completed && !l.blacklisted)?.id)}
                              className="text-xs text-blue-600 hover:underline">Assign</button>
                          )}
                          {r.escalation_level < 3 && (
                            <button onClick={() => escalateRequest(r.id)} className="text-xs text-amber-600 hover:underline">Escalate</button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {view === "open-shifts" && (
        <div className="space-y-4">
          <h3 className="font-medium">Open Shift Board ({openShifts.length})</h3>
          {openShifts.length === 0 ? <p className="text-sm text-gray-500">No open shifts</p> : (
            <div className="grid grid-cols-2 gap-4">
              {openShifts.map((os: any) => (
                <div key={os.id} className={`border rounded p-4 ${os.status === "filled" ? "border-green-200 bg-green-50" : os.status === "expired" ? "bg-gray-50" : ""}`}>
                  <div className="flex justify-between">
                    <div className="font-medium text-sm">{os.department_name} -- {os.shift_name}</div>
                    <span className={`text-xs px-2 py-0.5 rounded ${os.status === "open" ? "bg-blue-100 text-blue-700" : os.status === "filled" ? "bg-green-100 text-green-700" : "bg-gray-100"}`}>{os.status}</span>
                  </div>
                  <div className="text-sm text-gray-500 mt-1">{os.required_date?.split("T")[0]}</div>
                  <div className="text-xs text-gray-400 mt-1">
                    Role: {os.role_type_required || "Any"} |
                    Expires: {os.expiry_at ? new Date(os.expiry_at).toLocaleTimeString() : "N/A"}
                  </div>
                  {os.responses && JSON.parse(os.responses || "[]").length > 0 && (
                    <div className="text-xs mt-2 text-green-600">{JSON.parse(os.responses).length} response(s)</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {view === "costs" && (
        <div className="space-y-4">
          <h3 className="font-medium">Locum Cost Dashboard</h3>
          {costSummary.length === 0 ? <p className="text-sm text-gray-500">No cost data available</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Department</th><th className="pb-2">Total Requests</th>
                <th className="pb-2">Filled</th><th className="pb-2">Unfilled</th><th className="pb-2">Total Cost</th>
              </tr></thead>
              <tbody>
                {costSummary.map((c: any, i: number) => (
                  <tr key={i} className="border-b">
                    <td className="py-2 font-medium">{c.department_name || "Unknown"}</td>
                    <td>{c.total_requests}</td>
                    <td className="text-green-600">{c.filled_count}</td>
                    <td className="text-red-600">{c.unfilled_count}</td>
                    <td className="font-medium">{parseFloat(c.total_cost).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {showForm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-[500px] max-h-[80vh] overflow-y-auto">
            <h3 className="font-medium mb-4">
              {formType === "staff" ? "Add Locum Staff" : formType === "agency" ? "Add Agency" : formType === "request" ? "New Locum Request" : "Add Pool Type"}
            </h3>

            {formType === "pool-type" && (
              <div className="space-y-3">
                <div><label className="block text-sm text-gray-600 mb-1">Pool Name</label>
                  <input className="w-full border rounded px-3 py-2 text-sm" value={form.pool_name || ""} onChange={e => setForm({...form, pool_name: e.target.value})} /></div>
                <div><label className="block text-sm text-gray-600 mb-1">Pool Type</label>
                  <select className="w-full border rounded px-3 py-2 text-sm" value={form.pool_type || "internal_bank"} onChange={e => setForm({...form, pool_type: e.target.value})}>
                    <option value="internal_bank">Internal Bank</option><option value="agency">Agency</option>
                    <option value="freelance">Freelance</option><option value="retired_rehire">Retired Rehire</option>
                  </select></div>
                <div><label className="block text-sm text-gray-600 mb-1">Billing Model</label>
                  <select className="w-full border rounded px-3 py-2 text-sm" value={form.billing_model || "per_shift"} onChange={e => setForm({...form, billing_model: e.target.value})}>
                    <option value="hourly">Hourly</option><option value="daily">Daily</option>
                    <option value="per_shift">Per Shift</option><option value="agency_invoice">Agency Invoice</option>
                  </select></div>
              </div>
            )}

            {formType === "staff" && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">First Name</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.first_name || ""} onChange={e => setForm({...form, first_name: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Last Name</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.last_name || ""} onChange={e => setForm({...form, last_name: e.target.value})} /></div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Phone</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.phone || ""} onChange={e => setForm({...form, phone: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Email</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.email || ""} onChange={e => setForm({...form, email: e.target.value})} /></div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Role Type</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.role_type || ""} onChange={e => setForm({...form, role_type: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Pool Type</label>
                    <select className="w-full border rounded px-3 py-2 text-sm" value={form.pool_type_id || ""} onChange={e => setForm({...form, pool_type_id: parseInt(e.target.value)})}>
                      <option value="">Select...</option>
                      {poolTypes.map((pt: any) => <option key={pt.id} value={pt.id}>{pt.pool_name}</option>)}
                    </select></div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Registration #</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.registration_number || ""} onChange={e => setForm({...form, registration_number: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Registration Valid Until</label>
                    <input type="date" className="w-full border rounded px-3 py-2 text-sm" value={form.registration_valid_upto || ""} onChange={e => setForm({...form, registration_valid_upto: e.target.value})} /></div>
                </div>
                <div><label className="block text-sm text-gray-600 mb-1">Shift Rate</label>
                  <input type="number" className="w-full border rounded px-3 py-2 text-sm" value={form.agreed_shift_rate || ""} onChange={e => setForm({...form, agreed_shift_rate: parseFloat(e.target.value)})} /></div>
              </div>
            )}

            {formType === "agency" && (
              <div className="space-y-3">
                <div><label className="block text-sm text-gray-600 mb-1">Agency Name</label>
                  <input className="w-full border rounded px-3 py-2 text-sm" value={form.agency_name || ""} onChange={e => setForm({...form, agency_name: e.target.value})} /></div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Contact Person</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.contact_person || ""} onChange={e => setForm({...form, contact_person: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Phone</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.phone || ""} onChange={e => setForm({...form, phone: e.target.value})} /></div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">SLA Response (hours)</label>
                    <input type="number" className="w-full border rounded px-3 py-2 text-sm" value={form.sla_response_hours || 2} onChange={e => setForm({...form, sla_response_hours: parseInt(e.target.value)})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Markup %</label>
                    <input type="number" step="0.1" className="w-full border rounded px-3 py-2 text-sm" value={form.standard_markup_percent || ""} onChange={e => setForm({...form, standard_markup_percent: parseFloat(e.target.value)})} /></div>
                </div>
              </div>
            )}

            {formType === "request" && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Required Date</label>
                    <input type="date" className="w-full border rounded px-3 py-2 text-sm" value={form.required_date || ""} onChange={e => setForm({...form, required_date: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Urgency</label>
                    <select className="w-full border rounded px-3 py-2 text-sm" value={form.urgency || "routine"} onChange={e => setForm({...form, urgency: e.target.value})}>
                      <option value="routine">Routine</option><option value="urgent">Urgent</option><option value="emergency">Emergency</option>
                    </select></div>
                </div>
                <div><label className="block text-sm text-gray-600 mb-1">Role Required</label>
                  <input className="w-full border rounded px-3 py-2 text-sm" value={form.role_type || ""} onChange={e => setForm({...form, role_type: e.target.value})} /></div>
                <div><label className="block text-sm text-gray-600 mb-1">Trigger</label>
                  <select className="w-full border rounded px-3 py-2 text-sm" value={form.trigger_type || "planned_shortage"} onChange={e => setForm({...form, trigger_type: e.target.value})}>
                    <option value="absent_replacement">Absent Replacement</option><option value="planned_shortage">Planned Shortage</option>
                    <option value="extra_coverage">Extra Coverage</option><option value="special_event">Special Event</option>
                  </select></div>
              </div>
            )}

            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setShowForm(false)} className="px-3 py-1.5 text-sm border rounded">Cancel</button>
              <button onClick={submitForm} className="px-3 py-1.5 text-sm bg-black text-white rounded">Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
