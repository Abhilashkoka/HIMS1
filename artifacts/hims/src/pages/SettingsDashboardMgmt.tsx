import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useAuth } from "@/contexts/AuthContext";
import GridLayout from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import WidgetRenderer from "@/components/dashboard/WidgetRenderer";

const API = import.meta.env.VITE_API_URL || "";

function useFetch<T>(url: string, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { accessToken } = useAuth();
  const load = useCallback(async (signal?: AbortSignal) => {
    if (!url || !accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`${API}${url}`, { headers: { Authorization: `Bearer ${accessToken}` }, signal });
      if (!r.ok) { setError(`Failed (${r.status})`); setLoading(false); return; }
      setData(await r.json());
    } catch (e: any) { if (e?.name !== "AbortError") setError(e?.message || "Request failed"); }
    setLoading(false);
  }, [url, accessToken, ...deps]);
  useEffect(() => { const ac = new AbortController(); load(ac.signal); return () => ac.abort(); }, [load]);
  return { data, loading, error, reload: () => load() };
}

async function apiFetch(url: string, token: string, opts?: any) {
  const r = await fetch(`${API}${url}`, { ...opts, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...opts?.headers } });
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `Request failed (${r.status})`); }
  return r.json();
}

function formatINR(n: number) {
  if (!n && n !== 0) return "Rs. 0";
  return `Rs. ${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

type View = "registry" | "designer" | "renderer" | "assignments" | "ai-generate";

export default function SettingsDashboardMgmt() {
  const [view, setView] = useState<View>("registry");
  const [selectedDashId, setSelectedDashId] = useState<number | null>(null);

  const openDesigner = (id: number) => { setSelectedDashId(id); setView("designer"); };
  const openRenderer = (id: number) => { setSelectedDashId(id); setView("renderer"); };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 border-b pb-2">
        <button onClick={() => setView("registry")} className={`px-3 py-1.5 text-sm rounded-t ${view === "registry" ? "bg-primary text-white" : "text-gray-600 hover:bg-gray-100"}`}>Registry</button>
        <button onClick={() => setView("assignments")} className={`px-3 py-1.5 text-sm rounded-t ${view === "assignments" ? "bg-primary text-white" : "text-gray-600 hover:bg-gray-100"}`}>Assignments</button>
        <button onClick={() => setView("ai-generate")} className={`px-3 py-1.5 text-sm rounded-t ${view === "ai-generate" ? "bg-primary text-white" : "text-gray-600 hover:bg-gray-100"}`}>AI Generator</button>
        {selectedDashId && view === "designer" && <button className="px-3 py-1.5 text-sm rounded-t bg-primary text-white">Designer</button>}
        {selectedDashId && view === "renderer" && <button className="px-3 py-1.5 text-sm rounded-t bg-primary text-white">Preview</button>}
        {(view === "designer" || view === "renderer") && <button onClick={() => { setView("registry"); setSelectedDashId(null); }} className="ml-auto text-sm text-gray-500 hover:text-gray-700">Back to Registry</button>}
      </div>

      {view === "registry" && <DashboardRegistry onEdit={openDesigner} onView={openRenderer} onCreateNew={() => setView("ai-generate")} />}
      {view === "designer" && selectedDashId && <DashboardDesigner dashboardId={selectedDashId} onBack={() => { setView("registry"); setSelectedDashId(null); }} />}
      {view === "renderer" && selectedDashId && <DashboardRenderer dashboardId={selectedDashId} />}
      {view === "assignments" && <AssignmentManager />}
      {view === "ai-generate" && <SmartDashboardGenerator onCreated={(id) => { setSelectedDashId(id); setView("designer"); }} />}
    </div>
  );
}

function DashboardRegistry({ onEdit, onView, onCreateNew }: { onEdit: (id: number) => void; onView: (id: number) => void; onCreateNew: () => void }) {
  const { data: dashboards, reload } = useFetch<any[]>("/api/dashboards");
  const { accessToken } = useAuth();
  const [showNew, setShowNew] = useState(false);
  const [newForm, setNewForm] = useState({ dashboard_name: "", description: "", dashboard_type: "full_page", theme: "light" });
  const [filter, setFilter] = useState("");

  const handleCreate = async () => {
    try {
      const d = await apiFetch("/api/dashboards", accessToken!, { method: "POST", body: JSON.stringify(newForm) });
      setShowNew(false);
      setNewForm({ dashboard_name: "", description: "", dashboard_type: "full_page", theme: "light" });
      reload();
      onEdit(d.id);
    } catch (e: any) { alert(e.message); }
  };

  const handleClone = async (id: number) => {
    try { await apiFetch(`/api/dashboards/${id}/clone`, accessToken!, { method: "POST" }); reload(); } catch (e: any) { alert(e.message); }
  };

  const handleArchive = async (id: number) => {
    try { await apiFetch(`/api/dashboards/${id}/archive`, accessToken!, { method: "POST" }); reload(); } catch (e: any) { alert(e.message); }
  };

  const handleDelete = async (id: number) => {
    if (!confirm("Delete this dashboard?")) return;
    try { await apiFetch(`/api/dashboards/${id}`, accessToken!, { method: "DELETE" }); reload(); } catch (e: any) { alert(e.message); }
  };

  const filtered = (dashboards || []).filter(d => !filter || d.dashboard_name.toLowerCase().includes(filter.toLowerCase()) || d.status === filter);

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <div className="flex gap-2 items-center">
          <h3 className="font-semibold">Dashboard Registry</h3>
          <input placeholder="Search..." value={filter} onChange={e => setFilter(e.target.value)} className="border rounded px-3 py-1 text-sm w-48" />
        </div>
        <div className="flex gap-2">
          <button onClick={onCreateNew} className="px-3 py-1.5 text-sm bg-indigo-600 text-white rounded">AI Generate</button>
          <button onClick={() => setShowNew(!showNew)} className="px-3 py-1.5 text-sm bg-primary text-white rounded">{showNew ? "Cancel" : "+ New Dashboard"}</button>
        </div>
      </div>

      {showNew && (
        <div className="bg-white border rounded-lg p-4 grid grid-cols-2 gap-3">
          <input placeholder="Dashboard Name *" value={newForm.dashboard_name} onChange={e => setNewForm({ ...newForm, dashboard_name: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <select value={newForm.dashboard_type} onChange={e => setNewForm({ ...newForm, dashboard_type: e.target.value })} className="border rounded px-3 py-1.5 text-sm">
            <option value="full_page">Full Page</option><option value="panel">Panel</option><option value="hybrid">Hybrid</option>
          </select>
          <input placeholder="Description" value={newForm.description} onChange={e => setNewForm({ ...newForm, description: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <select value={newForm.theme} onChange={e => setNewForm({ ...newForm, theme: e.target.value })} className="border rounded px-3 py-1.5 text-sm">
            <option value="light">Light</option><option value="dark">Dark</option><option value="hospital_blue">Hospital Blue</option><option value="minimal">Minimal</option><option value="high_contrast">High Contrast</option>
          </select>
          <button onClick={handleCreate} disabled={!newForm.dashboard_name} className="col-span-2 bg-primary text-white rounded px-3 py-1.5 text-sm disabled:opacity-40">Create</button>
        </div>
      )}

      <div className="grid gap-3">
        {filtered.map(d => (
          <div key={d.id} className="bg-white border rounded-lg p-4 flex justify-between items-start hover:shadow-sm transition-shadow">
            <div className="flex-1">
              <div className="flex items-center gap-2">
                <p className="font-semibold">{d.dashboard_name}</p>
                <span className={`px-2 py-0.5 text-xs rounded ${d.status === "published" ? "bg-green-100 text-green-700" : d.status === "draft" ? "bg-amber-100 text-amber-700" : "bg-gray-100 text-gray-500"}`}>{d.status}</span>
                <span className="px-2 py-0.5 text-xs bg-blue-50 text-blue-600 rounded">{d.dashboard_type}</span>
                {d.is_system_template && <span className="px-2 py-0.5 text-xs bg-purple-50 text-purple-600 rounded">System</span>}
              </div>
              <p className="text-sm text-gray-500 mt-1">{d.description || "No description"}</p>
              <div className="flex gap-4 mt-2 text-xs text-gray-400">
                <span>{d.widget_count} widgets</span>
                <span>{d.assignment_count} assignments</span>
                <span>Theme: {d.theme}</span>
                <span>v{d.version}</span>
              </div>
            </div>
            <div className="flex gap-1 ml-4">
              <button onClick={() => onView(d.id)} className="px-2 py-1 text-xs bg-gray-100 rounded hover:bg-gray-200">View</button>
              <button onClick={() => onEdit(d.id)} className="px-2 py-1 text-xs bg-blue-50 text-blue-600 rounded hover:bg-blue-100">Edit</button>
              <button onClick={() => handleClone(d.id)} className="px-2 py-1 text-xs bg-gray-100 rounded hover:bg-gray-200">Clone</button>
              {d.status !== "archived" && <button onClick={() => handleArchive(d.id)} className="px-2 py-1 text-xs bg-gray-100 rounded hover:bg-gray-200">Archive</button>}
              {!d.is_system_template && <button onClick={() => handleDelete(d.id)} className="px-2 py-1 text-xs bg-red-50 text-red-600 rounded hover:bg-red-100">Delete</button>}
            </div>
          </div>
        ))}
        {filtered.length === 0 && <p className="text-center text-gray-400 py-6">No dashboards found</p>}
      </div>
    </div>
  );
}

function useContainerWidth(ref: React.RefObject<HTMLElement | null>, fallback = 700) {
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(entries => { for (const e of entries) setWidth(e.contentRect.width); });
    ro.observe(ref.current);
    setWidth(ref.current.clientWidth);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

function DashboardDesigner({ dashboardId, onBack }: { dashboardId: number; onBack: () => void }) {
  const { data: dashboard, reload } = useFetch<any>(`/api/dashboards/${dashboardId}`, [dashboardId]);
  const { data: widgetLib } = useFetch<any[]>("/api/dashboards/widget-library");
  const { accessToken } = useAuth();
  const [search, setSearch] = useState("");
  const [selectedWidget, setSelectedWidget] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [layoutChanged, setLayoutChanged] = useState(false);
  const layoutRef = useRef<any[]>([]);
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const gridWidth = useContainerWidth(gridContainerRef);

  const widgets = dashboard?.widgets || [];
  const layout = widgets.map((w: any) => ({
    i: String(w.id), x: w.grid_x, y: w.grid_y, w: w.grid_w, h: w.grid_h, minW: 2, minH: 1
  }));

  const filteredLib = (widgetLib || []).filter(w => !search || w.widget_name.toLowerCase().includes(search.toLowerCase()) || w.module_source.toLowerCase().includes(search.toLowerCase()));
  const libByModule = filteredLib.reduce((acc: Record<string, any[]>, w: any) => { (acc[w.module_source] = acc[w.module_source] || []).push(w); return acc; }, {});

  const handleLayoutChange = (newLayout: any[]) => {
    layoutRef.current = newLayout;
    setLayoutChanged(true);
  };

  const saveLayout = async () => {
    setSaving(true);
    try {
      const mapped = layoutRef.current.map(l => ({ id: parseInt(l.i), x: l.x, y: l.y, w: l.w, h: l.h }));
      await apiFetch(`/api/dashboards/${dashboardId}/layout`, accessToken!, { method: "POST", body: JSON.stringify({ widgets: mapped }) });
      setLayoutChanged(false);
      reload();
    } catch (e: any) { alert(e.message); }
    setSaving(false);
  };

  const addWidget = async (wk: string) => {
    try {
      const lib = widgetLib?.find(w => w.widget_key === wk);
      await apiFetch(`/api/dashboards/${dashboardId}/widgets`, accessToken!, {
        method: "POST", body: JSON.stringify({ widget_key: wk, grid_w: lib?.default_width || 4, grid_h: lib?.default_height || 2, grid_x: 0, grid_y: 100 }),
      });
      reload();
    } catch (e: any) { alert(e.message); }
  };

  const removeWidget = async (wid: number) => {
    try { await apiFetch(`/api/dashboards/${dashboardId}/widgets/${wid}`, accessToken!, { method: "DELETE" }); setSelectedWidget(null); reload(); } catch (e: any) { alert(e.message); }
  };

  const publishDash = async () => {
    try { await apiFetch(`/api/dashboards/${dashboardId}/publish`, accessToken!, { method: "POST" }); reload(); } catch (e: any) { alert(e.message); }
  };

  const updateDashSettings = async (updates: any) => {
    try { await apiFetch(`/api/dashboards/${dashboardId}`, accessToken!, { method: "PUT", body: JSON.stringify(updates) }); reload(); } catch (e: any) { alert(e.message); }
  };

  if (!dashboard) return <p className="text-sm text-gray-400">Loading...</p>;

  return (
    <div className="space-y-3">
      <div className="flex justify-between items-center">
        <div className="flex items-center gap-3">
          <button onClick={onBack} className="text-sm text-gray-500 hover:text-gray-700">Back</button>
          <h3 className="font-semibold">{dashboard.dashboard_name}</h3>
          <span className={`px-2 py-0.5 text-xs rounded ${dashboard.status === "published" ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>{dashboard.status}</span>
        </div>
        <div className="flex gap-2">
          {layoutChanged && <button onClick={saveLayout} disabled={saving} className="px-3 py-1.5 text-sm bg-amber-500 text-white rounded">{saving ? "Saving..." : "Save Layout"}</button>}
          <button onClick={publishDash} className="px-3 py-1.5 text-sm bg-green-600 text-white rounded">Publish</button>
        </div>
      </div>

      <div className="flex gap-4">
        <div className="w-56 shrink-0 bg-white border rounded-lg p-3 max-h-[70vh] overflow-y-auto">
          <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Widget Palette</p>
          <input placeholder="Search widgets..." value={search} onChange={e => setSearch(e.target.value)} className="w-full border rounded px-2 py-1 text-xs mb-2" />
          {Object.entries(libByModule).map(([mod, wdgts]) => (
            <div key={mod} className="mb-3">
              <p className="text-xs font-semibold text-gray-400 uppercase mb-1">{mod}</p>
              {(wdgts as any[]).map(w => {
                const alreadyAdded = widgets.some((ew: any) => ew.widget_key === w.widget_key);
                return (
                  <button key={w.id} onClick={() => !alreadyAdded && addWidget(w.widget_key)} disabled={alreadyAdded}
                    className={`w-full text-left px-2 py-1.5 text-xs rounded mb-1 transition ${alreadyAdded ? "bg-gray-50 text-gray-300 cursor-not-allowed" : "hover:bg-blue-50 text-gray-700"}`}>
                    <span className="font-medium">{w.widget_name}</span>
                    <span className="block text-[10px] text-gray-400">{w.widget_category}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        <div ref={gridContainerRef} className="flex-1 bg-gray-50 border rounded-lg p-4 min-h-[60vh] overflow-auto">
          {widgets.length > 0 ? (
            <GridLayout
              className="layout"
              layout={layout}
              cols={dashboard.grid_columns || 12}
              rowHeight={dashboard.grid_row_height || 80}
              width={Math.max(300, gridWidth - 32)}
              onLayoutChange={handleLayoutChange}
              draggableCancel=".no-drag"
              compactType="vertical"
              isResizable={true}
              isDraggable={true}
            >
              {widgets.map((w: any) => (
                <div key={String(w.id)} className={`bg-white border rounded shadow-sm p-2 cursor-move ${selectedWidget?.id === w.id ? "ring-2 ring-primary" : ""}`}
                  onClick={() => setSelectedWidget(w)}>
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-xs font-semibold truncate">{w.widget_name || w.widget_key}</p>
                      <p className="text-[10px] text-gray-400">{w.widget_category} | {w.module_source}</p>
                    </div>
                    <button onClick={(e) => { e.stopPropagation(); removeWidget(w.id); }} className="no-drag text-gray-300 hover:text-red-500 text-xs p-1">X</button>
                  </div>
                  <div className="mt-1 text-[10px] text-gray-300">{w.grid_w}x{w.grid_h} at ({w.grid_x},{w.grid_y})</div>
                </div>
              ))}
            </GridLayout>
          ) : (
            <div className="flex items-center justify-center h-full text-gray-400 text-sm">
              Drag widgets from the palette to build your dashboard
            </div>
          )}
        </div>

        {selectedWidget && (
          <div className="w-60 shrink-0 bg-white border rounded-lg p-3 max-h-[70vh] overflow-y-auto">
            <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Widget Config</p>
            <div className="space-y-2">
              <div><label className="text-xs text-gray-400">Widget</label><p className="text-sm font-medium">{selectedWidget.widget_name || selectedWidget.widget_key}</p></div>
              <div><label className="text-xs text-gray-400">Type</label><p className="text-xs">{selectedWidget.widget_category}</p></div>
              <div><label className="text-xs text-gray-400">Module</label><p className="text-xs">{selectedWidget.module_source}</p></div>
              <div><label className="text-xs text-gray-400">Size</label><p className="text-xs">{selectedWidget.grid_w} x {selectedWidget.grid_h}</p></div>
              <div><label className="text-xs text-gray-400">Position</label><p className="text-xs">({selectedWidget.grid_x}, {selectedWidget.grid_y})</p></div>
              <button onClick={() => removeWidget(selectedWidget.id)} className="w-full mt-2 px-3 py-1.5 text-xs bg-red-50 text-red-600 rounded hover:bg-red-100">Remove Widget</button>
            </div>
          </div>
        )}
      </div>

      <div className="bg-white border rounded-lg p-4">
        <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Dashboard Settings</p>
        <div className="grid grid-cols-4 gap-3">
          <div><label className="text-xs text-gray-400">Theme</label>
            <select value={dashboard.theme} onChange={e => updateDashSettings({ theme: e.target.value })} className="w-full border rounded px-2 py-1 text-xs">
              <option value="light">Light</option><option value="dark">Dark</option><option value="hospital_blue">Hospital Blue</option><option value="minimal">Minimal</option><option value="high_contrast">High Contrast</option>
            </select>
          </div>
          <div><label className="text-xs text-gray-400">Auto Refresh (sec)</label>
            <input type="number" value={dashboard.auto_refresh_seconds} onChange={e => updateDashSettings({ auto_refresh_seconds: parseInt(e.target.value) || 0 })} className="w-full border rounded px-2 py-1 text-xs" />
          </div>
          <div><label className="text-xs text-gray-400">Type</label>
            <select value={dashboard.dashboard_type} onChange={e => updateDashSettings({ dashboard_type: e.target.value })} className="w-full border rounded px-2 py-1 text-xs">
              <option value="full_page">Full Page</option><option value="panel">Panel</option><option value="hybrid">Hybrid</option>
            </select>
          </div>
          <div className="flex items-end gap-3">
            <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={dashboard.show_date_filter} onChange={e => updateDashSettings({ show_date_filter: e.target.checked })} /> Date Filter</label>
            <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={dashboard.ai_insights_enabled} onChange={e => updateDashSettings({ ai_insights_enabled: e.target.checked })} /> AI</label>
          </div>
        </div>
      </div>
    </div>
  );
}

function WidgetCard({ widgetKey, data, category }: { widgetKey: string; data: any; category?: string }) {
  if (!data) return <div className="animate-pulse bg-gray-100 rounded h-full" />;
  if (data.error) return <div className="text-xs text-red-400 p-2">{data.error}</div>;

  if (data.format === "currency" || data.format === "number" || data.format === "kpi_with_breakdown" || data.format === "kpi_multi") {
    return (
      <div className="h-full flex flex-col justify-center">
        <p className="text-xs text-gray-500 truncate">{data.label}</p>
        <p className="text-2xl font-bold">{data.prefix || ""}{typeof data.value === "number" ? data.value.toLocaleString("en-IN") : data.value}{data.suffix || ""}</p>
        {data.trend && <p className={`text-xs ${parseFloat(data.trend) >= 0 ? "text-green-600" : "text-red-600"}`}>{parseFloat(data.trend) >= 0 ? "+" : ""}{data.trend}%</p>}
        {data.breakdown && <p className="text-xs text-gray-400 mt-1">{Object.entries(data.breakdown).map(([k, v]) => `${k}: ${v}`).join(" | ")}</p>}
        {data.count !== undefined && <p className="text-xs text-gray-400">{data.count} bills</p>}
      </div>
    );
  }

  if (data.format === "gauge" || data.format === "gauge_with_breakdown") {
    const pct = data.value || 0;
    const color = pct >= (data.thresholds?.critical || 95) ? "#ef4444" : pct >= (data.thresholds?.warning || 80) ? "#f59e0b" : "#22c55e";
    return (
      <div className="h-full flex flex-col justify-center items-center">
        <p className="text-xs text-gray-500">{data.label}</p>
        <div className="relative w-20 h-20 mt-1">
          <svg viewBox="0 0 100 100" className="w-full h-full">
            <circle cx="50" cy="50" r="40" fill="none" stroke="#e5e7eb" strokeWidth="10" />
            <circle cx="50" cy="50" r="40" fill="none" stroke={color} strokeWidth="10" strokeDasharray={`${pct * 2.51} 251`} strokeLinecap="round" transform="rotate(-90 50 50)" />
          </svg>
          <div className="absolute inset-0 flex items-center justify-center"><span className="text-lg font-bold">{pct}%</span></div>
        </div>
        <p className="text-xs text-gray-400 mt-1">{data.occupied || 0}/{data.total || 0}</p>
      </div>
    );
  }

  if (data.format === "narrative") {
    return (
      <div className="h-full overflow-auto">
        <p className="text-xs text-gray-500 mb-1">{data.label}</p>
        <pre className="text-xs whitespace-pre-wrap text-gray-700 font-sans leading-relaxed">{data.narrative}</pre>
      </div>
    );
  }

  if (data.format === "scorecard_grid" && data.kpis) {
    return (
      <div className="h-full">
        <p className="text-xs text-gray-500 mb-2">{data.label}</p>
        <div className="grid grid-cols-4 gap-2">
          {data.kpis.map((k: any, i: number) => (
            <div key={i} className="text-center">
              <p className="text-xs text-gray-400">{k.label}</p>
              <p className="text-lg font-bold" style={{ color: k.color === "red" ? "#ef4444" : k.color === "green" ? "#22c55e" : k.color === "blue" ? "#3b82f6" : "#6b7280" }}>{k.value}</p>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (data.rows && (data.format === "data_table" || data.format === "table" || data.format === "alert_table" || data.format === "alert_list")) {
    if (!data.rows.length) return <div className="text-xs text-gray-400 p-2">{data.label}: No data</div>;
    const cols = Object.keys(data.rows[0]);
    return (
      <div className="h-full overflow-auto">
        <p className="text-xs text-gray-500 mb-1">{data.label}</p>
        <table className="w-full text-xs">
          <thead><tr className="border-b">{cols.map(c => <th key={c} className="px-1 py-0.5 text-left text-gray-400 capitalize">{c.replace(/_/g, " ")}</th>)}</tr></thead>
          <tbody>
            {data.rows.slice(0, 8).map((r: any, i: number) => (
              <tr key={i} className="border-b">{cols.map(c => <td key={c} className="px-1 py-0.5">{typeof r[c] === "number" ? r[c].toLocaleString("en-IN") : String(r[c] ?? "")}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (data.rows && (data.format === "bar_chart" || data.format === "horizontal_bar" || data.format === "stacked_bar")) {
    if (!data.rows.length) return <div className="text-xs text-gray-400 p-2">{data.label}: No data</div>;
    const xKey = data.x_key || Object.keys(data.rows[0])[0];
    const yKey = data.y_key || Object.keys(data.rows[0])[1];
    const max = Math.max(...data.rows.map((r: any) => parseFloat(r[yKey]) || 0), 1);
    return (
      <div className="h-full overflow-auto">
        <p className="text-xs text-gray-500 mb-1">{data.label}</p>
        <div className="space-y-1">
          {data.rows.slice(0, 8).map((r: any, i: number) => (
            <div key={i} className="flex items-center gap-2">
              <span className="text-xs text-gray-500 w-20 truncate">{r[xKey]}</span>
              <div className="flex-1 bg-gray-100 rounded h-4"><div className="bg-blue-500 rounded h-4" style={{ width: `${(parseFloat(r[yKey]) / max) * 100}%` }} /></div>
              <span className="text-xs font-medium w-16 text-right">{parseFloat(r[yKey])?.toLocaleString("en-IN")}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (data.rows && (data.format === "line_chart" || data.format === "area_chart")) {
    if (!data.rows.length) return <div className="text-xs text-gray-400 p-2">{data.label}: No data</div>;
    const yKey = data.y_key || Object.keys(data.rows[0])[1];
    const values = data.rows.map((r: any) => parseFloat(r[yKey]) || 0);
    const max = Math.max(...values, 1);
    const min = Math.min(...values, 0);
    const range = max - min || 1;
    const w = 200;
    const h = 60;
    const points = values.map((v: number, i: number) => `${(i / (values.length - 1 || 1)) * w},${h - ((v - min) / range) * h}`).join(" ");
    return (
      <div className="h-full">
        <p className="text-xs text-gray-500 mb-1">{data.label}</p>
        <svg viewBox={`0 0 ${w} ${h + 10}`} className="w-full" preserveAspectRatio="none"><polyline points={points} fill="none" stroke="#3b82f6" strokeWidth="2" /></svg>
        <div className="flex justify-between text-[10px] text-gray-400"><span>{min.toLocaleString("en-IN")}</span><span>{max.toLocaleString("en-IN")}</span></div>
      </div>
    );
  }

  if (data.rows && (data.format === "pie_chart" || data.format === "donut_with_table")) {
    const yKey = data.y_key || "amount";
    const xKey = data.x_key || Object.keys(data.rows[0])[0];
    const total = data.total || data.rows.reduce((s: number, r: any) => s + (parseFloat(r[yKey]) || 0), 0);
    const colors = ["#3b82f6", "#22c55e", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#06b6d4"];
    return (
      <div className="h-full overflow-auto">
        <p className="text-xs text-gray-500 mb-1">{data.label}</p>
        {total > 0 && <p className="text-lg font-bold mb-1">Rs. {total.toLocaleString("en-IN")}</p>}
        <div className="space-y-1">
          {data.rows.slice(0, 6).map((r: any, i: number) => (
            <div key={i} className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: colors[i % colors.length] }} />
              <span className="text-xs text-gray-600 flex-1 truncate">{r[xKey]}</span>
              <span className="text-xs font-medium">{parseFloat(r[yKey])?.toLocaleString("en-IN")}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="text-xs text-gray-400 p-2">
      <p>{data.label || widgetKey}</p>
      {data.value !== undefined && <p className="text-lg font-bold text-gray-700">{data.prefix || ""}{typeof data.value === "number" ? data.value.toLocaleString("en-IN") : data.value}{data.suffix || ""}</p>}
    </div>
  );
}

function DashboardRenderer({ dashboardId }: { dashboardId: number }) {
  const { data: dashboard } = useFetch<any>(`/api/dashboards/${dashboardId}`, [dashboardId]);
  const { accessToken } = useAuth();
  const [widgetData, setWidgetData] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [nlQuery, setNlQuery] = useState("");
  const [nlResult, setNlResult] = useState<any>(null);
  const [nlLoading, setNlLoading] = useState(false);

  const loadData = useCallback(async () => {
    if (!dashboard) return;
    setLoading(true);
    try {
      const r = await apiFetch("/api/dashboards/data/dashboard", accessToken!, { method: "POST", body: JSON.stringify({ dashboard_id: dashboardId }) });
      setWidgetData(r.data || {});
    } catch (e: any) { console.error("[DashRenderer] Load error:", e?.message); }
    setLoading(false);
  }, [dashboard, dashboardId, accessToken]);

  useEffect(() => { loadData(); }, [loadData]);

  useEffect(() => {
    if (!dashboard?.auto_refresh_seconds || dashboard.auto_refresh_seconds <= 0) return;
    const iv = setInterval(loadData, dashboard.auto_refresh_seconds * 1000);
    return () => clearInterval(iv);
  }, [dashboard, loadData]);

  const handleNlQuery = async () => {
    if (!nlQuery.trim()) return;
    setNlLoading(true);
    try {
      const r = await apiFetch("/api/dashboards/ai/nl-query", accessToken!, { method: "POST", body: JSON.stringify({ query: nlQuery }) });
      setNlResult(r);
    } catch (e: any) { setNlResult({ narrative: e?.message || "Query failed" }); }
    setNlLoading(false);
  };

  if (!dashboard) return <p className="text-sm text-gray-400">Loading...</p>;

  const widgets = dashboard.widgets || [];

  return (
    <div className="space-y-4">
      {dashboard.show_header && (
        <div className="flex justify-between items-center">
          <div>
            <h3 className="font-semibold text-lg">{dashboard.dashboard_name}</h3>
            {dashboard.description && <p className="text-sm text-gray-500">{dashboard.description}</p>}
          </div>
          <div className="flex gap-2">
            {dashboard.show_refresh_button && <button onClick={loadData} className="px-3 py-1.5 text-sm border rounded hover:bg-gray-50">{loading ? "Loading..." : "Refresh"}</button>}
          </div>
        </div>
      )}

      <div className="grid grid-cols-12 gap-3 auto-rows-[80px]">
        {widgets.filter((w: any) => w.is_visible).map((w: any) => (
          <div key={w.id} className="overflow-hidden shadow-sm" style={{ gridColumn: `span ${w.grid_w}`, gridRow: `span ${w.grid_h}` }}>
            <WidgetRenderer
              widget={{ ...w, config: { title: w.widget_name || w.widget_key, ...(w.config || {}) } }}
              data={widgetData[w.widget_key]}
              isLoading={loading && !widgetData[w.widget_key]}
              error={widgetData[w.widget_key]?.error || null}
              onRefresh={loadData}
            />
          </div>
        ))}
      </div>

      {dashboard.ai_insights_enabled && (
        <div className="bg-white border rounded-lg p-4">
          <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Ask AI</p>
          <div className="flex gap-2">
            <input value={nlQuery} onChange={e => setNlQuery(e.target.value)} onKeyDown={e => e.key === "Enter" && handleNlQuery()} placeholder="Ask your data anything... e.g. 'Show me revenue trend' or 'Which department has highest visits?'" className="flex-1 border rounded px-3 py-1.5 text-sm" />
            <button onClick={handleNlQuery} disabled={nlLoading || !nlQuery.trim()} className="px-4 py-1.5 text-sm bg-primary text-white rounded disabled:opacity-40">{nlLoading ? "..." : "Ask"}</button>
          </div>
          <div className="flex gap-2 mt-2">
            {["Revenue today", "Bed occupancy", "Top doctors", "Patient flow", "Outstanding bills"].map(s => (
              <button key={s} onClick={() => { setNlQuery(s); }} className="text-xs px-2 py-1 bg-gray-50 rounded hover:bg-gray-100">{s}</button>
            ))}
          </div>
          {nlResult && (
            <div className="mt-3 p-3 bg-gray-50 rounded">
              <p className="text-sm font-medium">{nlResult.narrative}</p>
              {nlResult.widget_data && (
                <div className="mt-2 max-h-48 overflow-auto">
                  <WidgetRenderer
                    widget={{ config: { title: nlResult.widget_key }, widget_key: nlResult.widget_key }}
                    data={nlResult.widget_data}
                    isLoading={false}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AssignmentManager() {
  const { data: assignments, reload } = useFetch<any[]>("/api/dashboards/assignments");
  const { data: dashboards } = useFetch<any[]>("/api/dashboards");
  const { accessToken } = useAuth();
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState({ dashboard_id: "", assignment_type: "role", role_name: "", display_mode: "secondary", priority: "5", can_personalise: false, can_add_widgets: false, embed_in_module: "" });

  const handleSave = async () => {
    try {
      await apiFetch("/api/dashboards/assignments", accessToken!, {
        method: "POST", body: JSON.stringify({ ...form, dashboard_id: parseInt(form.dashboard_id), priority: parseInt(form.priority), embed_in_module: form.embed_in_module || null }),
      });
      setShowNew(false);
      reload();
    } catch (e: any) { alert(e.message); }
  };

  const handleDelete = async (id: number) => {
    try { await apiFetch(`/api/dashboards/assignments/${id}`, accessToken!, { method: "DELETE" }); reload(); } catch (e: any) { alert(e.message); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-semibold">Dashboard Assignments</h3>
        <button onClick={() => setShowNew(!showNew)} className="px-3 py-1.5 text-sm bg-primary text-white rounded">{showNew ? "Cancel" : "+ Add Assignment"}</button>
      </div>

      {showNew && (
        <div className="bg-white border rounded-lg p-4 grid grid-cols-3 gap-3">
          <select value={form.dashboard_id} onChange={e => setForm({ ...form, dashboard_id: e.target.value })} className="border rounded px-3 py-1.5 text-sm">
            <option value="">Select Dashboard...</option>
            {dashboards?.map(d => <option key={d.id} value={d.id}>{d.dashboard_name}</option>)}
          </select>
          <select value={form.assignment_type} onChange={e => setForm({ ...form, assignment_type: e.target.value })} className="border rounded px-3 py-1.5 text-sm">
            <option value="role">Role</option><option value="user">User</option><option value="department">Department</option><option value="branch">Branch</option><option value="all_users">All Users</option>
          </select>
          {form.assignment_type === "role" && (
            <select value={form.role_name} onChange={e => setForm({ ...form, role_name: e.target.value })} className="border rounded px-3 py-1.5 text-sm">
              <option value="">Select Role...</option>
              {["admin","doctor","nurse","receptionist","lab_tech","pharmacist","billing_manager","billing_cashier","billing_executive","hr_manager","referral_manager"].map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          )}
          <select value={form.display_mode} onChange={e => setForm({ ...form, display_mode: e.target.value })} className="border rounded px-3 py-1.5 text-sm">
            <option value="primary">Primary</option><option value="secondary">Secondary</option><option value="widget_only">Widget Only</option>
          </select>
          <input type="number" placeholder="Priority" value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })} className="border rounded px-3 py-1.5 text-sm" />
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={form.can_personalise} onChange={e => setForm({ ...form, can_personalise: e.target.checked })} /> Personalise</label>
            <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={form.can_add_widgets} onChange={e => setForm({ ...form, can_add_widgets: e.target.checked })} /> Add Widgets</label>
          </div>
          <button onClick={handleSave} disabled={!form.dashboard_id} className="col-span-3 bg-primary text-white rounded px-3 py-1.5 text-sm disabled:opacity-40">Save Assignment</button>
        </div>
      )}

      <div className="bg-white border rounded-lg overflow-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50"><tr className="text-xs text-gray-500 uppercase"><th className="px-3 py-2">Dashboard</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Target</th><th className="px-3 py-2">Mode</th><th className="px-3 py-2">Priority</th><th className="px-3 py-2">Active</th><th className="px-3 py-2">Actions</th></tr></thead>
          <tbody>
            {assignments?.map(a => (
              <tr key={a.id} className="border-b">
                <td className="px-3 py-2">{a.dashboard_name}</td>
                <td className="px-3 py-2 capitalize">{a.assignment_type}</td>
                <td className="px-3 py-2">{a.role_name || (a.assignment_type === "all_users" ? "All Users" : a.user_id || a.department_id || "-")}</td>
                <td className="px-3 py-2 capitalize">{a.display_mode}</td>
                <td className="px-3 py-2">{a.priority}</td>
                <td className="px-3 py-2">{a.is_active ? "Yes" : "No"}</td>
                <td className="px-3 py-2"><button onClick={() => handleDelete(a.id)} className="text-xs text-red-600 hover:underline">Remove</button></td>
              </tr>
            ))}
            {(!assignments || assignments.length === 0) && <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-400">No assignments</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SmartDashboardGenerator({ onCreated }: { onCreated: (id: number) => void }) {
  const { accessToken } = useAuth();
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({ name: "", role: "director", focus: "", dashboard_type: "full_page" });
  const [result, setResult] = useState<any>(null);
  const [generating, setGenerating] = useState(false);

  const handleGenerate = async () => {
    setGenerating(true);
    setStep(2);
    try {
      const r = await apiFetch("/api/dashboards/ai/smart-dashboard", accessToken!, { method: "POST", body: JSON.stringify(form) });
      setResult(r);
      setStep(3);
    } catch (e: any) { alert(e.message); setStep(1); }
    setGenerating(false);
  };

  return (
    <div className="max-w-xl mx-auto space-y-6">
      <h3 className="font-semibold text-lg text-center">AI Dashboard Generator</h3>

      {step === 1 && (
        <div className="bg-white border rounded-lg p-6 space-y-4">
          <div><label className="text-sm font-medium">Dashboard Name</label>
            <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. ICU Nursing Dashboard" className="w-full border rounded px-3 py-2 text-sm mt-1" />
          </div>
          <div><label className="text-sm font-medium">For Role</label>
            <div className="grid grid-cols-4 gap-2 mt-1">
              {["director","doctor","nurse","finance","receptionist","referral"].map(r => (
                <button key={r} onClick={() => setForm({ ...form, role: r })} className={`px-3 py-2 text-sm rounded border ${form.role === r ? "bg-primary text-white border-primary" : "hover:bg-gray-50"}`}>{r.charAt(0).toUpperCase() + r.slice(1)}</button>
              ))}
            </div>
          </div>
          <div><label className="text-sm font-medium">Focus Area (optional)</label>
            <input value={form.focus} onChange={e => setForm({ ...form, focus: e.target.value })} placeholder="e.g. ICU + patient monitoring" className="w-full border rounded px-3 py-2 text-sm mt-1" />
          </div>
          <div><label className="text-sm font-medium">Type</label>
            <div className="flex gap-2 mt-1">
              <button onClick={() => setForm({ ...form, dashboard_type: "full_page" })} className={`px-4 py-2 text-sm rounded border ${form.dashboard_type === "full_page" ? "bg-primary text-white" : "hover:bg-gray-50"}`}>Full Page</button>
              <button onClick={() => setForm({ ...form, dashboard_type: "panel" })} className={`px-4 py-2 text-sm rounded border ${form.dashboard_type === "panel" ? "bg-primary text-white" : "hover:bg-gray-50"}`}>Panel</button>
            </div>
          </div>
          <button onClick={handleGenerate} className="w-full bg-indigo-600 text-white rounded px-4 py-2 text-sm">Generate Dashboard</button>
        </div>
      )}

      {step === 2 && (
        <div className="bg-white border rounded-lg p-6 text-center space-y-3">
          <div className="animate-spin w-8 h-8 border-2 border-primary border-t-transparent rounded-full mx-auto" />
          <p className="text-sm text-gray-600">Analyzing role requirements...</p>
          <p className="text-xs text-gray-400">Selecting optimal widgets and layout</p>
        </div>
      )}

      {step === 3 && result && (
        <div className="bg-white border rounded-lg p-6 space-y-4">
          <div className="text-center space-y-2">
            <p className="text-green-600 font-semibold">Dashboard Created</p>
            <p className="text-sm text-gray-600">{result.reasoning}</p>
            <p className="text-xs text-gray-400">{result.widgets_added} widgets added</p>
          </div>
          <div className="flex gap-2 justify-center">
            <button onClick={() => onCreated(result.dashboard_id)} className="px-4 py-2 text-sm bg-primary text-white rounded">Open in Designer</button>
            <button onClick={() => { setStep(1); setResult(null); }} className="px-4 py-2 text-sm border rounded">Create Another</button>
          </div>
        </div>
      )}
    </div>
  );
}
