import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useAuth } from "@/contexts/AuthContext";
import RGL from "react-grid-layout";
const GridLayout: any = RGL;
import "react-grid-layout/css/styles.css";
import WidgetRenderer from "@/components/dashboard/WidgetRenderer";
import DesignerCanvas from "@/components/dashboard/designer/DesignerCanvas";
import WidgetPalette from "@/components/dashboard/designer/WidgetPalette";
import ConfigPanel from "@/components/dashboard/designer/ConfigPanel";
import DesignerToolbar from "@/components/dashboard/designer/DesignerToolbar";
import { UndoRedoManager } from "@/components/dashboard/designer/UndoRedoManager";
import PersonaliseMode from "@/components/dashboard/personalisation/PersonaliseMode";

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
  const { data: dashboardData, reload } = useFetch<any>(`/api/dashboards/${dashboardId}`, [dashboardId]);
  const { data: widgetLib } = useFetch<any[]>("/api/dashboards/widget-library");
  const { accessToken } = useAuth();

  const [dashboard, setDashboard] = useState<any>(null);
  const [widgets, setWidgets] = useState<any[]>([]);
  const [widgetData, setWidgetData] = useState<Record<number, any>>({});
  const [selectedWidgetId, setSelectedWidgetId] = useState<number | null>(null);
  const [aiSuggestions, setAiSuggestions] = useState<any[]>([]);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isPreview, setIsPreview] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [breakpoint, setBreakpoint] = useState("desktop");
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const [undoState, setUndoState] = useState({ canUndo: false, canRedo: false });

  const containerRef = useRef<HTMLDivElement>(null);
  const containerWidth = useContainerWidth(containerRef, 1200);

  const undoRedoRef = useRef(new UndoRedoManager<{ widgets: any[]; dashboard: any }>(30));
  const undoRedo = undoRedoRef.current;

  const BREAKPOINT_WIDTHS: Record<string, string> = { desktop: "100%", tablet: "768px", mobile: "375px" };

  useEffect(() => {
    if (!dashboardData) return;
    const dash = { ...dashboardData };
    const w = dash.widgets || [];
    delete dash.widgets;
    setDashboard(dash);
    setWidgets(w);
    undoRedo.init({ widgets: w, dashboard: dash });
    setUndoState({ canUndo: false, canRedo: false });
  }, [dashboardData]);

  useEffect(() => {
    if (!widgets.length || !accessToken) return;
    const fetchData = async () => {
      try {
        const res = await apiFetch("/api/dashboards/data/dashboard", accessToken, {
          method: "POST", body: JSON.stringify({ dashboard_id: dashboardId, filters: {} }),
        });
        const dataByKey = res.data || {};
        const dataById: Record<number, any> = {};
        widgets.forEach((w: any) => { if (dataByKey[w.widget_key]) dataById[w.id] = dataByKey[w.widget_key]; });
        setWidgetData(dataById);
      } catch {}
    };
    fetchData();
  }, [widgets.length, accessToken, dashboardId]);

  useEffect(() => {
    if (!isDirty) return;
    const timer = setTimeout(() => handleSave(true), 30000);
    return () => clearTimeout(timer);
  }, [isDirty, widgets]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === "z" && !e.shiftKey) { e.preventDefault(); handleUndo(); }
      if ((e.ctrlKey && e.key === "y") || (e.ctrlKey && e.shiftKey && e.key === "z")) { e.preventDefault(); handleRedo(); }
      if (e.ctrlKey && e.key === "s") { e.preventDefault(); handleSave(); }
      if (e.key === "Delete" && selectedWidgetId) handleWidgetDelete(selectedWidgetId);
      if (e.key === "Escape") setSelectedWidgetId(null);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedWidgetId, widgets]);

  const pushHistory = useCallback((newWidgets: any[]) => {
    undoRedo.push({ widgets: newWidgets, dashboard });
    setUndoState({ canUndo: undoRedo.canUndo(), canRedo: undoRedo.canRedo() });
    setIsDirty(true);
  }, [dashboard]);

  const handleUndo = useCallback(() => {
    const prev = undoRedo.undo();
    if (prev) { setWidgets(prev.widgets); setUndoState({ canUndo: undoRedo.canUndo(), canRedo: undoRedo.canRedo() }); }
  }, []);

  const handleRedo = useCallback(() => {
    const next = undoRedo.redo();
    if (next) { setWidgets(next.widgets); setUndoState({ canUndo: undoRedo.canUndo(), canRedo: undoRedo.canRedo() }); }
  }, []);

  const handleLayoutChange = useCallback((updatedLayout: { id: number; grid_x: number; grid_y: number; grid_w: number; grid_h: number }[]) => {
    const newWidgets = widgets.map(w => {
      const updated = updatedLayout.find(u => u.id === w.id);
      return updated ? { ...w, grid_x: updated.grid_x, grid_y: updated.grid_y, grid_w: updated.grid_w, grid_h: updated.grid_h } : w;
    });
    setWidgets(newWidgets);
    pushHistory(newWidgets);
  }, [widgets, pushHistory]);

  const handleDropFromPalette = useCallback(async (libraryItem: any, position: { x: number; y: number; w: number; h: number }) => {
    if (!accessToken) return;
    try {
      const res = await apiFetch(`/api/dashboards/${dashboardId}/widgets`, accessToken, {
        method: "POST", body: JSON.stringify({
          widget_key: libraryItem.widget_key, grid_x: position.x, grid_y: position.y,
          grid_w: position.w, grid_h: position.h, config: libraryItem.default_config || {},
        }),
      });
      const newWidget = res.widget || res;
      const newWidgets = [...widgets, newWidget];
      setWidgets(newWidgets);
      setSelectedWidgetId(newWidget.id);
      pushHistory(newWidgets);
      try {
        const dataRes = await apiFetch("/api/dashboards/data/widget", accessToken, {
          method: "POST", body: JSON.stringify({ widget_key: newWidget.widget_key, filters: {} }),
        });
        setWidgetData(prev => ({ ...prev, [newWidget.id]: dataRes }));
      } catch {}
    } catch (e) { console.error("Drop failed", e); }
  }, [widgets, dashboardId, pushHistory, accessToken]);

  const handleConfigChange = useCallback(async (widgetId: number, newConfig: any, extraFields: any = {}) => {
    const newWidgets = widgets.map(w => w.id === widgetId ? { ...w, config: newConfig, ...extraFields } : w);
    setWidgets(newWidgets);
    pushHistory(newWidgets);
    if (!accessToken) return;
    try { await apiFetch(`/api/dashboards/${dashboardId}/widgets/${widgetId}`, accessToken, { method: "PUT", body: JSON.stringify({ config: newConfig, ...extraFields }) }); } catch {}
  }, [widgets, dashboardId, pushHistory, accessToken]);

  const handleWidgetDelete = useCallback(async (widgetId: number) => {
    if (!window.confirm("Remove this widget from the dashboard?")) return;
    if (!accessToken) return;
    await apiFetch(`/api/dashboards/${dashboardId}/widgets/${widgetId}`, accessToken, { method: "DELETE" });
    const newWidgets = widgets.filter(w => w.id !== widgetId);
    setWidgets(newWidgets);
    setSelectedWidgetId(null);
    pushHistory(newWidgets);
  }, [widgets, dashboardId, pushHistory, accessToken]);

  const handleWidgetDuplicate = useCallback(async (widgetId: number) => {
    if (!accessToken) return;
    const original = widgets.find(w => w.id === widgetId);
    if (!original) return;
    const res = await apiFetch(`/api/dashboards/${dashboardId}/widgets`, accessToken, {
      method: "POST", body: JSON.stringify({
        widget_key: original.widget_key, grid_x: original.grid_x + original.grid_w, grid_y: original.grid_y,
        grid_w: original.grid_w, grid_h: original.grid_h, config: { ...original.config, title: (original.config?.title || "") + " (copy)" },
      }),
    });
    const newWidgets = [...widgets, res.widget || res];
    setWidgets(newWidgets);
    pushHistory(newWidgets);
  }, [widgets, dashboardId, pushHistory, accessToken]);

  const handleWidgetHide = useCallback(async (widgetId: number) => {
    if (!accessToken) return;
    await apiFetch(`/api/dashboards/${dashboardId}/widgets/${widgetId}`, accessToken, { method: "PUT", body: JSON.stringify({ is_visible: false }) });
    const newWidgets = widgets.map(w => w.id === widgetId ? { ...w, is_visible: false } : w);
    setWidgets(newWidgets);
    pushHistory(newWidgets);
  }, [widgets, dashboardId, pushHistory, accessToken]);

  const handleWidgetLock = useCallback((_widgetId: number) => {}, []);

  const handleSave = useCallback(async (silent = false) => {
    if (!accessToken) return;
    setIsSaving(true);
    try {
      await apiFetch(`/api/dashboards/${dashboardId}/layout`, accessToken, {
        method: "POST", body: JSON.stringify({ widgets: widgets.map(w => ({ id: w.id, x: w.grid_x, y: w.grid_y, w: w.grid_w, h: w.grid_h })) }),
      });
      setIsDirty(false);
      setLastSaved(new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }));
    } catch (e) { if (!silent) alert("Save failed"); }
    finally { setIsSaving(false); }
  }, [widgets, dashboardId, accessToken]);

  const handlePublish = async () => {
    if (!accessToken) return;
    await handleSave();
    await apiFetch(`/api/dashboards/${dashboardId}/publish`, accessToken, { method: "POST" });
    setDashboard((prev: any) => ({ ...prev, status: "published" }));
  };

  const handleThemeChange = async (theme: string) => {
    if (!accessToken) return;
    await apiFetch(`/api/dashboards/${dashboardId}`, accessToken, { method: "PUT", body: JSON.stringify({ theme }) });
    setDashboard((prev: any) => ({ ...prev, theme }));
    setIsDirty(true);
  };

  const handleAiSuggest = async () => {
    if (!accessToken) return;
    try {
      const res = await apiFetch("/api/dashboards/ai/suggest-widgets", accessToken, {
        method: "POST", body: JSON.stringify({ role: dashboard?.created_for_role, existing_widgets: widgets.map(w => w.widget_key) }),
      });
      setAiSuggestions(Array.isArray(res) ? res : res.suggestions || []);
    } catch {}
  };

  const handleAiEnhanceWidget = async (widgetId: number) => {
    if (!accessToken) return;
    try {
      const res = await apiFetch("/api/dashboards/ai/layout-advice", accessToken, {
        method: "POST", body: JSON.stringify({ dashboard_id: dashboardId, widget_id: widgetId }),
      });
      if (res.suggested_config) handleConfigChange(widgetId, res.suggested_config);
    } catch {}
  };

  const selectedWidget = widgets.find(w => w.id === selectedWidgetId) || null;
  const selectedLibraryItem = (widgetLib || []).find((w: any) => w.widget_key === selectedWidget?.widget_key) || null;

  if (!dashboard) return <div className="flex items-center justify-center h-screen"><p className="text-sm text-gray-500">Loading designer...</p></div>;

  if (isPreview) {
    return (
      <div>
        <div className="flex items-center gap-3 px-4 py-2 bg-gray-900 text-white">
          <span className="text-sm font-medium">Preview Mode</span>
          <button onClick={() => setIsPreview(false)} className="ml-auto text-xs bg-white/20 hover:bg-white/30 px-3 py-1 rounded-lg">Back to Designer</button>
        </div>
        <DashboardRenderer dashboardId={dashboardId} />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-[calc(100vh-120px)] bg-gray-100 overflow-hidden rounded-lg">
      <DesignerToolbar
        dashboard={dashboard} isDirty={isDirty} canUndo={undoState.canUndo} canRedo={undoState.canRedo}
        onUndo={handleUndo} onRedo={handleRedo} onSave={() => handleSave()} onPublish={handlePublish}
        onPreview={() => setIsPreview(true)} onToggleGrid={() => setShowGrid(!showGrid)} showGrid={showGrid}
        onThemeChange={handleThemeChange} onBreakpointChange={setBreakpoint} breakpoint={breakpoint}
        onVersionHistory={() => {}} onAiGenerate={handleAiSuggest} isSaving={isSaving} lastSaved={lastSaved} onBack={onBack}
      />
      <div className="flex flex-1 overflow-hidden">
        <WidgetPalette
          widgetLibrary={widgetLib || []} existingWidgets={widgets} onDragStart={() => {}}
          onAiSuggest={handleAiSuggest} aiSuggestions={aiSuggestions} currentRole={dashboard.created_for_role}
        />
        <div ref={containerRef} className="flex-1 overflow-auto p-4">
          <div style={{ maxWidth: BREAKPOINT_WIDTHS[breakpoint], margin: "0 auto", transition: "max-width 0.3s ease" }}>
            <DesignerCanvas
              dashboard={dashboard} widgets={widgets} widgetData={widgetData}
              onLayoutChange={handleLayoutChange} onWidgetConfig={(id) => setSelectedWidgetId(id)}
              onWidgetDelete={handleWidgetDelete} onWidgetDuplicate={handleWidgetDuplicate}
              onWidgetHide={handleWidgetHide} onWidgetLock={handleWidgetLock}
              onDropFromPalette={handleDropFromPalette} selectedWidgetId={selectedWidgetId}
              onWidgetSelect={setSelectedWidgetId} showGrid={showGrid} theme={dashboard.theme}
              containerWidth={Math.max(300, containerWidth - 32)}
            />
          </div>
        </div>
        <ConfigPanel
          widget={selectedWidget} widgetLibraryItem={selectedLibraryItem}
          onConfigChange={handleConfigChange} onClose={() => setSelectedWidgetId(null)}
          onAiEnhance={handleAiEnhanceWidget} livePreviewData={widgetData?.[selectedWidgetId!]}
        />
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
  const [personaliseMode, setPersonaliseMode] = useState(false);
  const [personalisation, setPersonalisation] = useState<any>(null);
  const personaliseContainerRef = useRef<HTMLDivElement>(null);
  const personaliseWidth = useContainerWidth(personaliseContainerRef, 1200);

  useEffect(() => {
    if (!dashboardId || !accessToken) return;
    apiFetch(`/api/dashboards/${dashboardId}/my-layout`, accessToken)
      .then((r: any) => setPersonalisation(r))
      .catch(() => {});
  }, [dashboardId, accessToken]);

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
            <button onClick={() => { setPersonaliseMode(true); }} className="px-3 py-1.5 text-sm border rounded hover:bg-amber-50 text-amber-700 border-amber-200">Personalise</button>
          </div>
        </div>
      )}

      {personaliseMode ? (
        <div ref={personaliseContainerRef}>
          <PersonaliseMode
            dashboard={dashboard}
            widgets={widgets}
            personalisation={personalisation}
            widgetData={Object.fromEntries(widgets.map((w: any) => [w.id, widgetData[w.widget_key]]))}
            onExitPersonalise={() => setPersonaliseMode(false)}
            containerWidth={personaliseWidth}
          />
        </div>
      ) : (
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
      )}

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
