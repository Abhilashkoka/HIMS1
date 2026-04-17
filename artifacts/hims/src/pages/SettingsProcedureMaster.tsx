import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

interface Procedure {
  id: number;
  department: string;
  procedure_name: string;
  procedure_code: string | null;
  icd10_code: string | null;
  category: string;
  sub_category: string | null;
  default_cost: number;
  duration_minutes: number;
  anaesthesia_type: string;
  requires_consent: boolean;
  requires_admission: boolean;
  complexity: string;
  gender_specific: string | null;
  age_group: string | null;
  is_active: boolean;
  notes: string | null;
}

const CATEGORIES = ["surgical", "medical", "diagnostic", "therapeutic", "other"];
const ANAESTHESIA_TYPES = ["none", "local", "sedation", "spinal", "general"];
const COMPLEXITY = ["simple", "moderate", "complex"];

const emptyForm = {
  department: "", procedure_name: "", procedure_code: "", icd10_code: "", category: "surgical",
  sub_category: "", default_cost: "", duration_minutes: "30", anaesthesia_type: "none",
  requires_consent: true, requires_admission: false, complexity: "moderate",
  gender_specific: "", age_group: "", notes: "",
};

export default function SettingsProcedureMaster() {
  const [procedures, setProcedures] = useState<Procedure[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [deptFilter, setDeptFilter] = useState("");
  const [catFilter, setCatFilter] = useState("");
  const [search, setSearch] = useState("");
  const [activeFilter, setActiveFilter] = useState("true");
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState({ ...emptyForm });
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const LIMIT = 25;

  const showMsg = (type: "success" | "error", text: string) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 4000);
  };

  const loadDepartments = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/admin/procedure-master/departments`, { headers: headers() });
      if (r.ok) setDepartments(await r.json());
    } catch {}
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
      if (deptFilter) params.set("department", deptFilter);
      if (catFilter) params.set("category", catFilter);
      if (search) params.set("search", search);
      if (activeFilter) params.set("is_active", activeFilter);
      const r = await authFetch(`${API}/api/admin/procedure-master?${params}`, { headers: headers() });
      if (r.ok) {
        const d = await r.json();
        setProcedures(d.data);
        setTotal(d.total);
      }
    } catch {}
    setLoading(false);
  }, [page, deptFilter, catFilter, search, activeFilter]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadDepartments(); }, [loadDepartments]);
  useEffect(() => { setPage(1); }, [deptFilter, catFilter, search, activeFilter]);

  const openCreate = () => {
    setEditingId(null);
    setForm({ ...emptyForm });
    setShowModal(true);
  };

  const openEdit = (p: Procedure) => {
    setEditingId(p.id);
    setForm({
      department: p.department,
      procedure_name: p.procedure_name,
      procedure_code: p.procedure_code || "",
      icd10_code: p.icd10_code || "",
      category: p.category,
      sub_category: p.sub_category || "",
      default_cost: String(p.default_cost),
      duration_minutes: String(p.duration_minutes),
      anaesthesia_type: p.anaesthesia_type,
      requires_consent: p.requires_consent,
      requires_admission: p.requires_admission,
      complexity: p.complexity,
      gender_specific: p.gender_specific || "",
      age_group: p.age_group || "",
      notes: p.notes || "",
    });
    setShowModal(true);
  };

  const save = async () => {
    if (!form.department.trim() || !form.procedure_name.trim()) {
      showMsg("error", "Department and Procedure Name are required");
      return;
    }
    try {
      const body = {
        ...form,
        default_cost: parseFloat(form.default_cost) || 0,
        duration_minutes: parseInt(form.duration_minutes) || 30,
        gender_specific: form.gender_specific || null,
        age_group: form.age_group || null,
        notes: form.notes || null,
        sub_category: form.sub_category || null,
      };
      const url = editingId ? `${API}/api/admin/procedure-master/${editingId}` : `${API}/api/admin/procedure-master`;
      const method = editingId ? "PATCH" : "POST";
      const r = await authFetch(url, { method, headers: headers(), body: JSON.stringify(body) });
      if (r.ok) {
        showMsg("success", editingId ? "Procedure updated" : "Procedure created");
        setShowModal(false);
        load();
        loadDepartments();
      } else {
        const d = await r.json();
        showMsg("error", d.error || "Save failed");
      }
    } catch {
      showMsg("error", "Network error");
    }
  };

  const toggleActive = async (p: Procedure) => {
    try {
      await authFetch(`${API}/api/admin/procedure-master/${p.id}`, {
        method: "PATCH", headers: headers(),
        body: JSON.stringify({ is_active: !p.is_active }),
      });
      load();
    } catch {}
  };

  const bulkToggle = async (active: boolean) => {
    if (!selectedIds.size) return;
    try {
      await authFetch(`${API}/api/admin/procedure-master/bulk-toggle`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({ ids: Array.from(selectedIds), is_active: active }),
      });
      setSelectedIds(new Set());
      load();
      showMsg("success", `${selectedIds.size} procedures ${active ? "activated" : "deactivated"}`);
    } catch {}
  };

  const toggleSelect = (id: number) => {
    const s = new Set(selectedIds);
    s.has(id) ? s.delete(id) : s.add(id);
    setSelectedIds(s);
  };

  const selectAll = () => {
    if (selectedIds.size === procedures.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(procedures.map(p => p.id)));
  };

  const totalPages = Math.ceil(total / LIMIT);
  const f = (v: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm(p => ({ ...p, [v]: e.target.value }));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold text-gray-900">Procedure Master</h3>
          <p className="text-xs text-gray-500 mt-0.5">{total} procedures across {departments.length} departments</p>
        </div>
        <button onClick={openCreate} className="bg-blue-600 text-white px-4 py-2 text-sm rounded hover:bg-blue-700">
          Add Procedure
        </button>
      </div>

      {message && (
        <div className={`text-sm px-3 py-2 rounded ${message.type === "success" ? "bg-green-50 text-green-700 border border-green-200" : "bg-red-50 text-red-700 border border-red-200"}`}>
          {message.text}
        </div>
      )}

      <div className="flex flex-wrap gap-2 items-end">
        <div>
          <label className="text-xs text-gray-500 block mb-1">Search</label>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Name, CPT, or ICD code..."
            className="border rounded px-3 py-1.5 text-sm w-56" />
        </div>
        <div>
          <label className="text-xs text-gray-500 block mb-1">Department</label>
          <select value={deptFilter} onChange={e => setDeptFilter(e.target.value)} className="border rounded px-3 py-1.5 text-sm">
            <option value="">All Departments</option>
            {departments.map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
        <div>
          <label className="text-xs text-gray-500 block mb-1">Category</label>
          <select value={catFilter} onChange={e => setCatFilter(e.target.value)} className="border rounded px-3 py-1.5 text-sm">
            <option value="">All Categories</option>
            {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <div>
          <label className="text-xs text-gray-500 block mb-1">Status</label>
          <select value={activeFilter} onChange={e => setActiveFilter(e.target.value)} className="border rounded px-3 py-1.5 text-sm">
            <option value="true">Active</option>
            <option value="false">Inactive</option>
            <option value="">All</option>
          </select>
        </div>
        {selectedIds.size > 0 && (
          <div className="flex gap-2 ml-auto">
            <span className="text-xs text-gray-500 self-center">{selectedIds.size} selected</span>
            <button onClick={() => bulkToggle(true)} className="text-xs border border-green-300 text-green-700 px-3 py-1.5 rounded hover:bg-green-50">Activate</button>
            <button onClick={() => bulkToggle(false)} className="text-xs border border-red-300 text-red-700 px-3 py-1.5 rounded hover:bg-red-50">Deactivate</button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="text-sm text-gray-500 text-center py-8">Loading...</div>
      ) : procedures.length === 0 ? (
        <div className="text-sm text-gray-400 text-center py-8 bg-gray-50 rounded border">No procedures found</div>
      ) : (
        <div className="border rounded overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className="px-3 py-2 text-left w-8">
                    <input type="checkbox" checked={selectedIds.size === procedures.length && procedures.length > 0}
                      onChange={selectAll} className="rounded" />
                  </th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Department</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Procedure Name</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Code</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">ICD-10</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Category</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Cost (Rs.)</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Duration</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Anaesthesia</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Complexity</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Status</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {procedures.map(p => (
                  <tr key={p.id} className={`hover:bg-gray-50 ${!p.is_active ? "opacity-50" : ""}`}>
                    <td className="px-3 py-2">
                      <input type="checkbox" checked={selectedIds.has(p.id)} onChange={() => toggleSelect(p.id)} className="rounded" />
                    </td>
                    <td className="px-3 py-2 text-xs text-gray-600">{p.department}</td>
                    <td className="px-3 py-2 font-medium text-gray-900">{p.procedure_name}</td>
                    <td className="px-3 py-2 text-xs font-mono text-gray-500">{p.procedure_code || "--"}</td>
                    <td className="px-3 py-2 text-xs font-mono text-gray-500">{p.icd10_code || "--"}</td>
                    <td className="px-3 py-2">
                      <span className={`text-xs px-1.5 py-0.5 rounded ${
                        p.category === "surgical" ? "bg-red-50 text-red-700" :
                        p.category === "diagnostic" ? "bg-blue-50 text-blue-700" :
                        p.category === "therapeutic" ? "bg-green-50 text-green-700" :
                        p.category === "medical" ? "bg-purple-50 text-purple-700" :
                        "bg-gray-50 text-gray-700"
                      }`}>{p.category}</span>
                    </td>
                    <td className="px-3 py-2 text-right text-xs">{parseFloat(String(p.default_cost)).toLocaleString("en-IN")}</td>
                    <td className="px-3 py-2 text-xs text-gray-500">{p.duration_minutes} min</td>
                    <td className="px-3 py-2 text-xs text-gray-500 capitalize">{p.anaesthesia_type}</td>
                    <td className="px-3 py-2">
                      <span className={`text-xs px-1.5 py-0.5 rounded ${
                        p.complexity === "simple" ? "bg-green-50 text-green-700" :
                        p.complexity === "complex" ? "bg-red-50 text-red-700" :
                        "bg-yellow-50 text-yellow-700"
                      }`}>{p.complexity}</span>
                    </td>
                    <td className="px-3 py-2">
                      <button onClick={() => toggleActive(p)}
                        className={`text-xs px-2 py-0.5 rounded ${p.is_active ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>
                        {p.is_active ? "Active" : "Inactive"}
                      </button>
                    </td>
                    <td className="px-3 py-2">
                      <button onClick={() => openEdit(p)} className="text-xs text-blue-600 hover:text-blue-700 font-medium">Edit</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-gray-500">Page {page} of {totalPages} ({total} total)</span>
          <div className="flex gap-1">
            <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1}
              className="px-3 py-1 border rounded text-xs hover:bg-gray-50 disabled:opacity-50">Prev</button>
            <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page >= totalPages}
              className="px-3 py-1 border rounded text-xs hover:bg-gray-50 disabled:opacity-50">Next</button>
          </div>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setShowModal(false)}>
          <div className="bg-white rounded-lg p-6 w-[700px] max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-gray-900 mb-4">
              {editingId ? "Edit Procedure" : "Add New Procedure"}
            </h3>
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-gray-600 block mb-1">Department *</label>
                  <input value={form.department} onChange={f("department")} list="dept-list"
                    placeholder="e.g. General Surgery" className="w-full border rounded px-3 py-1.5 text-sm" />
                  <datalist id="dept-list">
                    {departments.map(d => <option key={d} value={d} />)}
                  </datalist>
                </div>
                <div>
                  <label className="text-xs text-gray-600 block mb-1">Procedure Name *</label>
                  <input value={form.procedure_name} onChange={f("procedure_name")}
                    placeholder="e.g. Appendectomy" className="w-full border rounded px-3 py-1.5 text-sm" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs text-gray-600 block mb-1">CPT Code</label>
                  <input value={form.procedure_code} onChange={f("procedure_code")}
                    placeholder="e.g. 44950" className="w-full border rounded px-3 py-1.5 text-sm" />
                </div>
                <div>
                  <label className="text-xs text-gray-600 block mb-1">ICD-10 Code</label>
                  <input value={form.icd10_code} onChange={f("icd10_code")}
                    placeholder="e.g. K35" className="w-full border rounded px-3 py-1.5 text-sm" />
                </div>
                <div>
                  <label className="text-xs text-gray-600 block mb-1">Category</label>
                  <select value={form.category} onChange={f("category")} className="w-full border rounded px-3 py-1.5 text-sm">
                    {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs text-gray-600 block mb-1">Default Cost (Rs.)</label>
                  <input type="number" value={form.default_cost} onChange={f("default_cost")}
                    min="0" className="w-full border rounded px-3 py-1.5 text-sm" />
                </div>
                <div>
                  <label className="text-xs text-gray-600 block mb-1">Duration (minutes)</label>
                  <input type="number" value={form.duration_minutes} onChange={f("duration_minutes")}
                    min="1" className="w-full border rounded px-3 py-1.5 text-sm" />
                </div>
                <div>
                  <label className="text-xs text-gray-600 block mb-1">Anaesthesia Type</label>
                  <select value={form.anaesthesia_type} onChange={f("anaesthesia_type")} className="w-full border rounded px-3 py-1.5 text-sm">
                    {ANAESTHESIA_TYPES.map(a => <option key={a} value={a}>{a}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs text-gray-600 block mb-1">Complexity</label>
                  <select value={form.complexity} onChange={f("complexity")} className="w-full border rounded px-3 py-1.5 text-sm">
                    {COMPLEXITY.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs text-gray-600 block mb-1">Gender Specific</label>
                  <select value={form.gender_specific} onChange={f("gender_specific")} className="w-full border rounded px-3 py-1.5 text-sm">
                    <option value="">Not Specific</option>
                    <option value="male">Male Only</option>
                    <option value="female">Female Only</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-gray-600 block mb-1">Age Group</label>
                  <select value={form.age_group} onChange={f("age_group")} className="w-full border rounded px-3 py-1.5 text-sm">
                    <option value="">All Ages</option>
                    <option value="neonate">Neonate</option>
                    <option value="pediatric">Pediatric</option>
                    <option value="adult">Adult</option>
                    <option value="geriatric">Geriatric</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs text-gray-600 block mb-1">Sub-category</label>
                  <input value={form.sub_category} onChange={f("sub_category")}
                    placeholder="e.g. Laparoscopic" className="w-full border rounded px-3 py-1.5 text-sm" />
                </div>
                <div className="flex items-center gap-4 pt-5">
                  <label className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" checked={form.requires_consent}
                      onChange={e => setForm(p => ({ ...p, requires_consent: e.target.checked }))} className="rounded" />
                    Requires Consent
                  </label>
                </div>
                <div className="flex items-center gap-4 pt-5">
                  <label className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" checked={form.requires_admission}
                      onChange={e => setForm(p => ({ ...p, requires_admission: e.target.checked }))} className="rounded" />
                    Requires Admission
                  </label>
                </div>
              </div>
              <div>
                <label className="text-xs text-gray-600 block mb-1">Notes</label>
                <textarea value={form.notes} onChange={f("notes")} rows={2}
                  placeholder="Additional notes..." className="w-full border rounded px-3 py-1.5 text-sm" />
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setShowModal(false)} className="px-4 py-2 border rounded text-sm hover:bg-gray-50">Cancel</button>
              <button onClick={save} disabled={!form.department.trim() || !form.procedure_name.trim()}
                className="px-4 py-2 bg-blue-600 text-white rounded text-sm hover:bg-blue-700 disabled:opacity-50">
                {editingId ? "Update" : "Create"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
