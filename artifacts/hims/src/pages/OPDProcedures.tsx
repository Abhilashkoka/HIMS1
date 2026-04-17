import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback, useRef } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

const CATEGORIES = ["minor_surgery","injection","dressing","nebulization","biopsy","splinting","suturing","iv_cannula","ecg","spirometry","surgical","medical","diagnostic","therapeutic","other"];

interface MasterProcedure {
  id: number;
  department: string;
  procedure_name: string;
  procedure_code: string | null;
  icd10_code: string | null;
  category: string;
  default_cost: number;
  duration_minutes: number;
  anaesthesia_type: string;
  requires_consent: boolean;
  requires_admission: boolean;
  complexity: string;
}

export default function OPDProcedures() {
  const [procedures, setProcedures] = useState<any[]>([]);
  const [rooms, setRooms] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [safetyCheck, setSafetyCheck] = useState<any>(null);
  const [generatedNote, setGeneratedNote] = useState<string>("");
  const [noteForProcedureId, setNoteForProcedureId] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState("");
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const [form, setForm] = useState({
    visit_id: "", patient_id: "", procedure_name: "", procedure_code: "",
    procedure_category: "other", room_id: "", performed_by: "",
    assisted_by: "", anaesthetic_used: "", anaesthetic_dose: "",
    drug_injected: "", drug_dose: "", procedure_site: "", procedure_approach: "",
    estimated_cost: ""
  });

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<MasterProcedure[]>([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const [selectedMaster, setSelectedMaster] = useState<MasterProcedure | null>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const searchTimeout = useRef<any>(null);

  const showMsg = (type: "success" | "error", text: string) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 5000);
  };

  const loadProcedures = useCallback(async () => {
    setLoading(true);
    try {
      const qs = statusFilter ? `?status=${statusFilter}` : "";
      const r = await authFetch(`${API}/api/opd/procedures${qs}`, { headers: headers() });
      if (r.ok) setProcedures(await r.json());
    } catch {}
    setLoading(false);
  }, [statusFilter]);

  const loadRooms = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/procedure-rooms`, { headers: headers() });
      if (r.ok) setRooms(await r.json());
    } catch {}
  }, []);

  useEffect(() => { loadProcedures(); loadRooms(); }, [loadProcedures, loadRooms]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const searchMaster = async (q: string) => {
    if (q.length < 2) { setSearchResults([]); setShowDropdown(false); return; }
    try {
      const r = await authFetch(`${API}/api/admin/procedure-master/search?q=${encodeURIComponent(q)}&limit=15`, { headers: headers() });
      if (r.ok) {
        const data = await r.json();
        setSearchResults(data);
        setShowDropdown(data.length > 0);
      }
    } catch {}
  };

  const handleSearchInput = (value: string) => {
    setSearchQuery(value);
    setSelectedMaster(null);
    setForm(p => ({ ...p, procedure_name: value }));
    if (searchTimeout.current) clearTimeout(searchTimeout.current);
    searchTimeout.current = setTimeout(() => searchMaster(value), 250);
  };

  const selectMasterProcedure = (mp: MasterProcedure) => {
    setSelectedMaster(mp);
    setSearchQuery(mp.procedure_name);
    setShowDropdown(false);
    setForm(p => ({
      ...p,
      procedure_name: mp.procedure_name,
      procedure_code: mp.procedure_code || "",
      procedure_category: mp.category || "other",
      estimated_cost: String(mp.default_cost || ""),
      anaesthetic_used: mp.anaesthesia_type !== "none" ? mp.anaesthesia_type : "",
    }));
  };

  const runSafetyCheck = async () => {
    if (!form.patient_id || !form.procedure_name) return;
    try {
      const r = await authFetch(`${API}/api/opd/procedures/safety-check`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          patient_id: parseInt(form.patient_id),
          procedure_name: form.procedure_name,
          anaesthetic_planned: form.anaesthetic_used || null,
          visit_id: form.visit_id ? parseInt(form.visit_id) : null
        })
      });
      if (r.ok) setSafetyCheck(await r.json());
    } catch {}
  };

  const createProcedure = async () => {
    try {
      const body: any = { ...form };
      body.visit_id = parseInt(form.visit_id);
      body.patient_id = parseInt(form.patient_id);
      if (form.room_id) body.room_id = parseInt(form.room_id);
      if (form.performed_by) body.performed_by = parseInt(form.performed_by);
      if (form.assisted_by) body.assisted_by = parseInt(form.assisted_by);
      body.estimated_cost = parseFloat(form.estimated_cost) || 0;

      const r = await authFetch(`${API}/api/opd/procedures`, {
        method: "POST", headers: headers(), body: JSON.stringify(body)
      });
      if (r.ok) {
        setShowCreate(false);
        setForm({ visit_id: "", patient_id: "", procedure_name: "", procedure_code: "",
          procedure_category: "other", room_id: "", performed_by: "", assisted_by: "",
          anaesthetic_used: "", anaesthetic_dose: "", drug_injected: "", drug_dose: "",
          procedure_site: "", procedure_approach: "", estimated_cost: "" });
        setSearchQuery("");
        setSelectedMaster(null);
        setSafetyCheck(null);
        showMsg("success", "Procedure ordered. Direct patient to Billing counter for payment.");
        loadProcedures();
      }
    } catch {}
  };

  const updateStatus = async (id: number, status: string, extra: any = {}) => {
    try {
      const r = await authFetch(`${API}/api/opd/procedures/${id}/status`, {
        method: "PATCH", headers: headers(),
        body: JSON.stringify({ status, ...extra })
      });
      if (r.ok) {
        loadProcedures();
      } else if (r.status === 402) {
        const d = await r.json();
        showMsg("error", d.error || "Payment required. Direct patient to Billing counter.");
      } else {
        const d = await r.json();
        showMsg("error", d.error || "Update failed");
      }
    } catch {}
  };

  const generateNote = async (id: number) => {
    try {
      const r = await authFetch(`${API}/api/opd/procedures/generate-note`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({ procedure_id: id })
      });
      if (r.ok) {
        const data = await r.json();
        setGeneratedNote(data.procedure_note || "");
        setNoteForProcedureId(id);
      }
    } catch {}
  };

  const saveNote = async () => {
    if (!generatedNote || !noteForProcedureId) return;
    await updateStatus(noteForProcedureId, "completed", { procedure_note: generatedNote, ai_generated_note: true });
    setGeneratedNote("");
    setNoteForProcedureId(null);
  };

  const statusColor = (s: string) => {
    const map: Record<string, string> = {
      ordered: "bg-blue-100 text-blue-700", consent_pending: "bg-amber-100 text-amber-700",
      safety_checked: "bg-cyan-100 text-cyan-700", in_progress: "bg-purple-100 text-purple-700",
      completed: "bg-green-100 text-green-700", cancelled: "bg-gray-100 text-gray-500"
    };
    return map[s] || "bg-gray-100 text-gray-700";
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Procedure Management</h2>
          <p className="text-sm text-gray-500 mt-1">OPD procedures with AI safety checks and note generation</p>
        </div>
        <button onClick={() => setShowCreate(true)} className="bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700">
          New Procedure
        </button>
      </div>

      {message && (
        <div className={`text-sm px-4 py-2 rounded ${
          message.type === "success" ? "bg-green-50 text-green-700 border border-green-200" : "bg-red-50 text-red-700 border border-red-200"
        }`}>{message.text}</div>
      )}

      {showCreate && (
        <div className="border rounded-lg p-4 bg-white space-y-4">
          <h3 className="font-semibold text-gray-900">Order New Procedure</h3>
          <div className="grid grid-cols-4 gap-3">
            <input type="number" placeholder="Visit ID" value={form.visit_id}
              onChange={e => setForm(p => ({...p, visit_id: e.target.value}))} className="border rounded px-3 py-2 text-sm" />
            <input type="number" placeholder="Patient ID" value={form.patient_id}
              onChange={e => setForm(p => ({...p, patient_id: e.target.value}))} className="border rounded px-3 py-2 text-sm" />
            <div className="col-span-2 relative" ref={searchRef}>
              <input type="text" placeholder="Search procedure name..." value={searchQuery}
                onChange={e => handleSearchInput(e.target.value)}
                onFocus={() => searchResults.length > 0 && setShowDropdown(true)}
                className="border rounded px-3 py-2 text-sm w-full" autoComplete="off" />
              {showDropdown && searchResults.length > 0 && (
                <div className="absolute z-20 mt-1 w-full bg-white border rounded-lg shadow-lg max-h-64 overflow-y-auto">
                  {searchResults.map(mp => (
                    <button key={mp.id} onClick={() => selectMasterProcedure(mp)}
                      className="w-full text-left px-3 py-2 hover:bg-blue-50 border-b last:border-b-0">
                      <div className="flex items-center justify-between">
                        <div>
                          <span className="text-sm font-medium text-gray-900">{mp.procedure_name}</span>
                          <span className="text-xs text-gray-500 ml-2">{mp.department}</span>
                        </div>
                        <span className="text-xs text-gray-500">Rs. {mp.default_cost.toLocaleString("en-IN")}</span>
                      </div>
                      <div className="text-xs text-gray-400 mt-0.5">
                        {mp.procedure_code && `CPT: ${mp.procedure_code}`}
                        {mp.icd10_code && ` | ICD: ${mp.icd10_code}`}
                        {` | ${mp.category} | ${mp.anaesthesia_type} anaesthesia | ${mp.complexity}`}
                      </div>
                    </button>
                  ))}
                </div>
              )}
              {selectedMaster && (
                <div className="mt-1 text-xs text-green-700 bg-green-50 border border-green-200 rounded px-2 py-1">
                  From master: {selectedMaster.department} | CPT: {selectedMaster.procedure_code || "--"} | ICD: {selectedMaster.icd10_code || "--"} | {selectedMaster.complexity} complexity
                  {selectedMaster.requires_admission && " | Requires admission"}
                  {selectedMaster.requires_consent && " | Requires consent"}
                </div>
              )}
            </div>
          </div>
          <div className="grid grid-cols-4 gap-3">
            <select value={form.procedure_category} onChange={e => setForm(p => ({...p, procedure_category: e.target.value}))}
              className="border rounded px-3 py-2 text-sm">
              {CATEGORIES.map(c => <option key={c} value={c}>{c.replace(/_/g, " ")}</option>)}
            </select>
            <input type="text" placeholder="Procedure Site" value={form.procedure_site}
              onChange={e => setForm(p => ({...p, procedure_site: e.target.value}))} className="border rounded px-3 py-2 text-sm" />
            <input type="text" placeholder="Anaesthetic" value={form.anaesthetic_used}
              onChange={e => setForm(p => ({...p, anaesthetic_used: e.target.value}))} className="border rounded px-3 py-2 text-sm" />
            <input type="number" placeholder="Performed By (User ID)" value={form.performed_by}
              onChange={e => setForm(p => ({...p, performed_by: e.target.value}))} className="border rounded px-3 py-2 text-sm" />
          </div>
          <div className="grid grid-cols-4 gap-3">
            <select value={form.room_id} onChange={e => setForm(p => ({...p, room_id: e.target.value}))}
              className="border rounded px-3 py-2 text-sm">
              <option value="">Select Room...</option>
              {rooms.map(r => <option key={r.id} value={r.id}>{r.room_name} ({r.current_status})</option>)}
            </select>
            <input type="number" placeholder="Estimated Cost (Rs.)" value={form.estimated_cost}
              onChange={e => setForm(p => ({...p, estimated_cost: e.target.value}))} className="border rounded px-3 py-2 text-sm" min="0" />
            <input type="text" placeholder="Procedure Code (CPT)" value={form.procedure_code}
              onChange={e => setForm(p => ({...p, procedure_code: e.target.value}))} className="border rounded px-3 py-2 text-sm" />
          </div>
          <div className="mt-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
            After ordering, direct the patient to the Billing counter for payment before the procedure can proceed.
          </div>
          <div className="flex gap-3">
            <button onClick={runSafetyCheck} disabled={!form.patient_id || !form.procedure_name}
              className="border border-amber-500 text-amber-700 px-4 py-2 text-sm rounded hover:bg-amber-50 disabled:opacity-50">
              AI Safety Check
            </button>
            <button onClick={createProcedure}
              disabled={!form.visit_id || !form.patient_id || !form.procedure_name}
              className="bg-green-600 text-white px-4 py-2 text-sm rounded hover:bg-green-700 disabled:opacity-50">
              Create Procedure
            </button>
            <button onClick={() => { setShowCreate(false); setSafetyCheck(null); setSearchQuery(""); setSelectedMaster(null); }}
              className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Cancel</button>
          </div>

          {safetyCheck && (
            <div className={`rounded p-3 ${safetyCheck.safety_cleared ? "bg-green-50 border border-green-200" : "bg-red-50 border border-red-200"}`}>
              <div className="text-sm font-medium mb-2">
                {safetyCheck.safety_cleared ? "Safety Check Passed" : "Safety Concerns Found"}
              </div>
              {safetyCheck.safety_flags?.map((f: any, i: number) => (
                <div key={i} className={`text-xs py-1 ${f.severity === "critical" ? "text-red-700" : "text-amber-700"}`}>
                  [{f.severity}] {f.flag} - {f.recommendation}
                </div>
              ))}
              {safetyCheck.safety_flags?.length === 0 && (
                <div className="text-xs text-green-600">No safety concerns identified</div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="flex gap-2 mb-3">
        {["", "ordered", "in_progress", "completed", "cancelled"].map(s => (
          <button key={s} onClick={() => setStatusFilter(s)}
            className={`px-3 py-1 text-xs rounded border ${statusFilter === s ? "bg-blue-50 border-blue-300 text-blue-700" : "hover:bg-gray-50"}`}>
            {s || "All"}
          </button>
        ))}
      </div>

      {loading ? <div className="text-sm text-gray-500 text-center py-4">Loading...</div> :
       procedures.length === 0 ? <div className="text-sm text-gray-500 text-center py-8 bg-gray-50 rounded border">No procedures found</div> : (
        <div className="border rounded overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="text-left px-4 py-2 font-medium text-gray-600">ID</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Patient</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Procedure</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Category</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Status</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Payment</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Safety</th>
                <th className="text-left px-4 py-2 font-medium text-gray-600">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {procedures.map((p: any) => {
                const cost = parseFloat(p.estimated_cost) || 0;
                const isUnpaid = cost > 0 && p.payment_status !== "paid";
                return (
                <tr key={p.id} className={`hover:bg-gray-50 ${isUnpaid ? "bg-amber-50/30" : ""}`}>
                  <td className="px-4 py-3 font-mono text-xs">{p.id}</td>
                  <td className="px-4 py-3">{p.first_name} {p.last_name}</td>
                  <td className="px-4 py-3 font-medium">{p.procedure_name}</td>
                  <td className="px-4 py-3 text-gray-500">{p.procedure_category?.replace(/_/g, " ")}</td>
                  <td className="px-4 py-3">
                    <span className={`px-2 py-0.5 rounded text-xs font-medium ${statusColor(p.status)}`}>{p.status}</span>
                  </td>
                  <td className="px-4 py-3">
                    {cost > 0 ? (
                      <div>
                        <span className={`px-2 py-0.5 rounded text-xs font-medium ${p.payment_status === "paid" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                          Rs. {cost.toLocaleString("en-IN")} - {p.payment_status === "paid" ? "Paid" : "Unpaid"}
                        </span>
                        {isUnpaid && (
                          <a href="/billing" className="block text-xs text-blue-600 hover:text-blue-700 underline mt-1">Go to Billing</a>
                        )}
                      </div>
                    ) : (
                      <span className="text-xs text-gray-400">--</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {p.ai_safety_check_done ? (
                      p.ai_safety_cleared ? <span className="text-green-600 text-xs">Cleared</span> : <span className="text-red-600 text-xs">Flagged</span>
                    ) : <span className="text-gray-400 text-xs">--</span>}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex gap-1">
                      {p.status === "ordered" && !isUnpaid && (
                        <button onClick={() => updateStatus(p.id, "in_progress")}
                          className="text-xs border px-2 py-1 rounded hover:bg-gray-50">Start</button>
                      )}
                      {p.status === "ordered" && isUnpaid && (
                        <span className="text-xs text-amber-700">Awaiting payment</span>
                      )}
                      {p.status === "in_progress" && (
                        <>
                          <button onClick={() => generateNote(p.id)}
                            className="text-xs border border-purple-300 text-purple-700 px-2 py-1 rounded hover:bg-purple-50">AI Note</button>
                          <button onClick={() => updateStatus(p.id, "completed")}
                            className="text-xs bg-green-600 text-white px-2 py-1 rounded hover:bg-green-700">Complete</button>
                        </>
                      )}
                      {p.status !== "cancelled" && p.status !== "completed" && (
                        <button onClick={() => updateStatus(p.id, "cancelled")}
                          className="text-xs text-red-600 px-2 py-1 rounded hover:bg-red-50">Cancel</button>
                      )}
                    </div>
                  </td>
                </tr>
              );
              })}
            </tbody>
          </table>
        </div>
      )}

      {generatedNote && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-[600px] space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">AI-Generated Procedure Note</h3>
              <span className="text-xs bg-blue-100 text-blue-700 px-2 py-1 rounded">AI Draft</span>
            </div>
            <textarea value={generatedNote} onChange={e => setGeneratedNote(e.target.value)}
              rows={10} className="w-full border rounded px-3 py-2 text-sm" />
            <div className="flex gap-2">
              <button onClick={saveNote}
                className="bg-green-600 text-white px-4 py-2 text-sm rounded hover:bg-green-700">Approve & Save</button>
              <button onClick={() => { setGeneratedNote(""); setNoteForProcedureId(null); }} className="border px-4 py-2 text-sm rounded hover:bg-gray-50">Discard</button>
            </div>
          </div>
        </div>
      )}

      {rooms.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-gray-700 mb-3">Procedure Rooms</h3>
          <div className="grid grid-cols-4 gap-3">
            {rooms.map(r => (
              <div key={r.id} className={`border rounded p-3 ${
                r.current_status === "available" ? "bg-green-50 border-green-200" :
                r.current_status === "occupied" ? "bg-red-50 border-red-200" :
                r.current_status === "cleaning" ? "bg-amber-50 border-amber-200" : "bg-gray-50"
              }`}>
                <div className="font-medium text-sm">{r.room_name}</div>
                <div className="text-xs text-gray-500">{r.room_type}</div>
                <div className={`text-xs font-medium mt-1 capitalize ${
                  r.current_status === "available" ? "text-green-700" :
                  r.current_status === "occupied" ? "text-red-700" : "text-amber-700"
                }`}>{r.current_status}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
