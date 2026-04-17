import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

export default function TemplatesTab() {
  const [view, setView] = useState<"templates" | "copy" | "versions">("templates");
  const [templates, setTemplates] = useState<any[]>([]);
  const [copyHistory, setCopyHistory] = useState<any[]>([]);
  const [versions, setVersions] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [formType, setFormType] = useState<"template" | "copy" | "version" | "apply">("template");
  const [form, setForm] = useState<any>({});

  useEffect(() => { loadAll(); }, []);

  async function loadAll() {
    try {
      const [tR, cR, vR] = await Promise.all([
        authFetch(`${API}/api/roster/templates`, { headers: headers() }),
        authFetch(`${API}/api/roster/copy/history`, { headers: headers() }),
        authFetch(`${API}/api/roster/versions`, { headers: headers() })
      ]);
      setTemplates(await tR.json());
      setCopyHistory(await cR.json());
      setVersions(await vR.json());
    } catch {}
  }

  async function submit() {
    try {
      const urlMap: Record<string, { url: string; method: string }> = {
        template: { url: "/api/roster/templates", method: "POST" },
        copy: { url: "/api/roster/copy", method: "POST" },
        version: { url: "/api/roster/versions", method: "POST" },
        apply: { url: `/api/roster/templates/${form.template_id}/apply`, method: "POST" }
      };
      const { url, method } = urlMap[formType];
      await authFetch(`${API}${url}`, { method, headers: headers(), body: JSON.stringify(form) });
      setShowForm(false);
      setForm({});
      loadAll();
    } catch {}
  }

  async function restoreVersion(id: number) {
    if (!confirm("Restore this version? Current assignments in the date range will be replaced.")) return;
    await authFetch(`${API}/api/roster/versions/${id}/restore`, { method: "POST", headers: headers() });
    loadAll();
  }

  async function deleteTemplate(id: number) {
    if (!confirm("Delete this template?")) return;
    await authFetch(`${API}/api/roster/templates/${id}`, { method: "DELETE", headers: headers() });
    loadAll();
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-2 border-b pb-2">
        {(["templates", "copy", "versions"] as const).map(v => (
          <button key={v} onClick={() => setView(v)}
            className={`px-3 py-1.5 text-sm rounded-t ${view === v ? "bg-white border border-b-0 font-medium" : "text-gray-500 hover:text-gray-800"}`}>
            {v === "templates" ? "Roster Templates" : v === "copy" ? "Copy Roster" : "Version History"}
          </button>
        ))}
      </div>

      {view === "templates" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">Templates ({templates.length})</h3>
            <button onClick={() => { setFormType("template"); setForm({ template_type: "weekly", rotation_weeks: 1 }); setShowForm(true); }}
              className="px-3 py-1.5 text-sm bg-black text-white rounded">Create Template</button>
          </div>
          {templates.length === 0 ? <p className="text-sm text-gray-500">No templates created yet</p> : (
            <div className="grid grid-cols-2 gap-4">
              {templates.map((t: any) => {
                const data = typeof t.template_data === 'string' ? JSON.parse(t.template_data) : (t.template_data || []);
                return (
                  <div key={t.id} className={`border rounded p-4 ${!t.is_active ? "opacity-50" : ""}`}>
                    <div className="flex justify-between items-start">
                      <div>
                        <div className="font-medium">{t.template_name}</div>
                        <div className="text-xs text-gray-500">{t.template_code || "No code"} -- {t.template_type} ({t.rotation_weeks} week{t.rotation_weeks > 1 ? "s" : ""})</div>
                      </div>
                      <div className="flex gap-1">
                        {t.is_default && <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded">Default</span>}
                        <span className={`text-xs px-2 py-0.5 rounded ${t.is_active ? "bg-green-100 text-green-700" : "bg-gray-100"}`}>{t.is_active ? "Active" : "Inactive"}</span>
                      </div>
                    </div>
                    <div className="text-sm text-gray-500 mt-2">{data.length} assignment entries</div>
                    <div className="flex gap-2 mt-3">
                      <button onClick={() => { setFormType("apply"); setForm({ template_id: t.id }); setShowForm(true); }}
                        className="text-xs text-blue-600 hover:underline">Apply</button>
                      <button onClick={() => deleteTemplate(t.id)} className="text-xs text-red-600 hover:underline">Delete</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {view === "copy" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">Copy Roster</h3>
            <button onClick={() => { setFormType("copy"); setForm({ copy_assignments: true, copy_oncall: true, copy_leaves: false }); setShowForm(true); }}
              className="px-3 py-1.5 text-sm bg-black text-white rounded">Copy Week/Period</button>
          </div>
          <h4 className="text-sm font-medium mt-4">Copy History ({copyHistory.length})</h4>
          {copyHistory.length === 0 ? <p className="text-sm text-gray-500">No copy jobs run yet</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Source</th><th className="pb-2">Target</th>
                <th className="pb-2">Staff</th><th className="pb-2">Assignments</th><th className="pb-2">Status</th>
              </tr></thead>
              <tbody>
                {copyHistory.map((c: any) => (
                  <tr key={c.id} className="border-b">
                    <td className="py-2">{c.source_start_date?.split("T")[0]} to {c.source_end_date?.split("T")[0]}</td>
                    <td>{c.target_start_date?.split("T")[0]} to {c.target_end_date?.split("T")[0]}</td>
                    <td>{c.staff_count_copied}</td>
                    <td>{c.assignments_copied}</td>
                    <td><span className={`text-xs px-2 py-0.5 rounded ${c.status === "completed" ? "bg-green-100 text-green-700" : c.status === "failed" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>{c.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {view === "versions" && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="font-medium">Version History ({versions.length})</h3>
            <button onClick={() => { setFormType("version"); setForm({}); setShowForm(true); }}
              className="px-3 py-1.5 text-sm bg-black text-white rounded">Save Version</button>
          </div>
          {versions.length === 0 ? <p className="text-sm text-gray-500">No versions saved</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Label</th><th className="pb-2">Period</th>
                <th className="pb-2">Created</th><th className="pb-2">Restored</th><th className="pb-2">Actions</th>
              </tr></thead>
              <tbody>
                {versions.map((v: any) => (
                  <tr key={v.id} className="border-b hover:bg-gray-50">
                    <td className="py-2 font-medium">{v.version_label || `Version #${v.id}`}</td>
                    <td>{v.roster_start_date?.split("T")[0]} to {v.roster_end_date?.split("T")[0]}</td>
                    <td className="text-xs text-gray-500">{new Date(v.created_at).toLocaleDateString()}</td>
                    <td>{v.restored_at ? <span className="text-xs text-green-600">{new Date(v.restored_at).toLocaleDateString()}</span> : "-"}</td>
                    <td><button onClick={() => restoreVersion(v.id)} className="text-xs text-blue-600 hover:underline">Restore</button></td>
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
              {formType === "template" ? "Create Template" : formType === "copy" ? "Copy Roster Period" : formType === "version" ? "Save Version Snapshot" : "Apply Template"}
            </h3>

            {formType === "template" && (
              <div className="space-y-3">
                <div><label className="block text-sm text-gray-600 mb-1">Template Name</label>
                  <input className="w-full border rounded px-3 py-2 text-sm" value={form.template_name || ""} onChange={e => setForm({...form, template_name: e.target.value})} /></div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Code</label>
                    <input className="w-full border rounded px-3 py-2 text-sm" value={form.template_code || ""} onChange={e => setForm({...form, template_code: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Type</label>
                    <select className="w-full border rounded px-3 py-2 text-sm" value={form.template_type || "weekly"} onChange={e => setForm({...form, template_type: e.target.value})}>
                      <option value="weekly">Weekly</option><option value="fortnightly">Fortnightly</option>
                      <option value="monthly">Monthly</option><option value="rotation">Rotation</option>
                    </select></div>
                </div>
                <div><label className="block text-sm text-gray-600 mb-1">Rotation Weeks</label>
                  <input type="number" min="1" className="w-full border rounded px-3 py-2 text-sm" value={form.rotation_weeks || 1} onChange={e => setForm({...form, rotation_weeks: parseInt(e.target.value)})} /></div>
              </div>
            )}

            {formType === "copy" && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Source Start</label>
                    <input type="date" className="w-full border rounded px-3 py-2 text-sm" value={form.source_start_date || ""} onChange={e => setForm({...form, source_start_date: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">Source End</label>
                    <input type="date" className="w-full border rounded px-3 py-2 text-sm" value={form.source_end_date || ""} onChange={e => setForm({...form, source_end_date: e.target.value})} /></div>
                </div>
                <div><label className="block text-sm text-gray-600 mb-1">Target Start Date</label>
                  <input type="date" className="w-full border rounded px-3 py-2 text-sm" value={form.target_start_date || ""} onChange={e => setForm({...form, target_start_date: e.target.value})} /></div>
                <div className="flex gap-4 mt-2">
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.copy_assignments !== false} onChange={e => setForm({...form, copy_assignments: e.target.checked})} /> Assignments</label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.copy_oncall !== false} onChange={e => setForm({...form, copy_oncall: e.target.checked})} /> On-Call</label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.copy_leaves || false} onChange={e => setForm({...form, copy_leaves: e.target.checked})} /> Leaves</label>
                </div>
              </div>
            )}

            {formType === "version" && (
              <div className="space-y-3">
                <div><label className="block text-sm text-gray-600 mb-1">Version Label</label>
                  <input className="w-full border rounded px-3 py-2 text-sm" value={form.version_label || ""} onChange={e => setForm({...form, version_label: e.target.value})} /></div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="block text-sm text-gray-600 mb-1">Start Date</label>
                    <input type="date" className="w-full border rounded px-3 py-2 text-sm" value={form.roster_start_date || ""} onChange={e => setForm({...form, roster_start_date: e.target.value})} /></div>
                  <div><label className="block text-sm text-gray-600 mb-1">End Date</label>
                    <input type="date" className="w-full border rounded px-3 py-2 text-sm" value={form.roster_end_date || ""} onChange={e => setForm({...form, roster_end_date: e.target.value})} /></div>
                </div>
              </div>
            )}

            {formType === "apply" && (
              <div className="space-y-3">
                <div><label className="block text-sm text-gray-600 mb-1">Target Start Date</label>
                  <input type="date" className="w-full border rounded px-3 py-2 text-sm" value={form.target_start_date || ""} onChange={e => setForm({...form, target_start_date: e.target.value})} /></div>
              </div>
            )}

            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setShowForm(false)} className="px-3 py-1.5 text-sm border rounded">Cancel</button>
              <button onClick={submit} className="px-3 py-1.5 text-sm bg-black text-white rounded">
                {formType === "apply" ? "Apply" : formType === "copy" ? "Copy" : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
