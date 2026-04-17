import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback, useMemo } from "react";
import { useAuth } from "@/contexts/AuthContext";

const API = import.meta.env.VITE_API_URL || "";

interface TableSchema {
  table: string;
  label: string;
  columns: { name: string; type: string; label: string }[];
}

interface SchemaData {
  tables: TableSchema[];
  aggregates: { value: string; label: string }[];
  date_ranges: { value: string; label: string }[];
  categories: { value: string; label: string }[];
}

interface FilterDef {
  column: string;
  operator: string;
  value: string;
}

interface WidgetDef {
  widget_name: string;
  widget_category: string;
  description: string;
  source_table: string;
  metric_column: string;
  metric_aggregate: string;
  group_by_column: string;
  date_column: string;
  date_range: string;
  filters: FilterDef[];
  display_config: {
    title: string;
    prefix: string;
    suffix: string;
    color: string;
    thresholds?: { warning: number; critical: number };
  };
  default_width: number;
  default_height: number;
}

interface CustomWidget extends WidgetDef {
  id: number;
  widget_key: string;
  created_at: string;
}

const INITIAL_DEF: WidgetDef = {
  widget_name: "",
  widget_category: "kpi_card",
  description: "",
  source_table: "",
  metric_column: "",
  metric_aggregate: "count",
  group_by_column: "",
  date_column: "",
  date_range: "today",
  filters: [],
  display_config: { title: "", prefix: "", suffix: "", color: "#3B82F6" },
  default_width: 4,
  default_height: 2,
};

const CATEGORY_DEFAULTS: Record<string, { width: number; height: number; needsGroup: boolean; needsDate: boolean }> = {
  kpi_card: { width: 3, height: 2, needsGroup: false, needsDate: false },
  chart_bar: { width: 6, height: 3, needsGroup: true, needsDate: false },
  chart_line: { width: 6, height: 3, needsGroup: false, needsDate: true },
  chart_pie: { width: 4, height: 3, needsGroup: true, needsDate: false },
  chart_donut: { width: 4, height: 3, needsGroup: true, needsDate: false },
  chart_gauge: { width: 3, height: 2, needsGroup: false, needsDate: false },
  chart_horizontal_bar: { width: 6, height: 3, needsGroup: true, needsDate: false },
  data_table: { width: 6, height: 3, needsGroup: true, needsDate: false },
  scorecard: { width: 6, height: 2, needsGroup: true, needsDate: false },
};

const CATEGORY_ICONS: Record<string, string> = {
  kpi_card: "1",
  chart_bar: "||",
  chart_line: "/~",
  chart_pie: "O",
  chart_donut: "()",
  chart_gauge: "G",
  chart_horizontal_bar: "=",
  data_table: "#",
  scorecard: ":::",
};

const COLORS = ["#3B82F6", "#10B981", "#8B5CF6", "#F59E0B", "#EF4444", "#06B6D4", "#EC4899", "#6366F1"];

export default function WidgetBuilder() {
  const { accessToken } = useAuth();
  const [schema, setSchema] = useState<SchemaData | null>(null);
  const [step, setStep] = useState(1);
  const [def, setDef] = useState<WidgetDef>({ ...INITIAL_DEF });
  const [previewData, setPreviewData] = useState<any>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedWidgets, setSavedWidgets] = useState<CustomWidget[]>([]);
  const [listView, setListView] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);

  useEffect(() => {
    if (!accessToken) return;
    authFetch(`${API}/api/dashboards/custom-widgets/schema`, { headers: { Authorization: `Bearer ${accessToken}` } })
      .then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); })
      .then(data => { if (data?.tables && data?.categories) setSchema(data); })
      .catch(() => {});
    loadSavedWidgets();
  }, [accessToken]);

  const loadSavedWidgets = useCallback(async () => {
    if (!accessToken) return;
    try {
      const r = await authFetch(`${API}/api/dashboards/custom-widgets`, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (r.ok) {
        const data = await r.json();
        if (Array.isArray(data)) setSavedWidgets(data);
      }
    } catch {}
  }, [accessToken]);

  const selectedTable = useMemo(() => schema?.tables?.find(t => t.table === def.source_table), [schema, def.source_table]);
  const numericColumns = useMemo(() => selectedTable?.columns.filter(c => ["numeric", "integer"].includes(c.type)) || [], [selectedTable]);
  const textColumns = useMemo(() => selectedTable?.columns.filter(c => ["text", "boolean"].includes(c.type)) || [], [selectedTable]);
  const dateColumns = useMemo(() => selectedTable?.columns.filter(c => ["date", "timestamp"].includes(c.type)) || [], [selectedTable]);
  const catDefaults = CATEGORY_DEFAULTS[def.widget_category] || CATEGORY_DEFAULTS.kpi_card;

  const update = (patch: Partial<WidgetDef>) => setDef(prev => ({ ...prev, ...patch }));

  const handlePreview = async () => {
    if (!accessToken) return;
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewData(null);
    try {
      const r = await authFetch(`${API}/api/dashboards/custom-widgets/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify(def),
      });
      const json = await r.json();
      if (!r.ok) throw new Error(json.error || "Preview failed");
      setPreviewData(json.data);
    } catch (e: any) { setPreviewError(e.message); }
    setPreviewLoading(false);
  };

  const handleSave = async () => {
    if (!accessToken || !def.widget_name) return;
    setSaving(true);
    try {
      const url = editingId
        ? `${API}/api/dashboards/custom-widgets/${editingId}`
        : `${API}/api/dashboards/custom-widgets`;
      const r = await authFetch(url, {
        method: editingId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify(def),
      });
      const json = await r.json();
      if (!r.ok) throw new Error(json.error || "Save failed");
      alert(editingId ? "Widget updated and synced to library." : "Widget saved and added to widget library.");
      resetForm();
      loadSavedWidgets();
    } catch (e: any) { alert(e.message); }
    setSaving(false);
  };

  const handleDelete = async (id: number) => {
    if (!accessToken || !confirm("Delete this custom widget? It will be removed from the library.")) return;
    try {
      await authFetch(`${API}/api/dashboards/custom-widgets/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      loadSavedWidgets();
    } catch {}
  };

  const handleEdit = (cw: CustomWidget) => {
    setDef({
      widget_name: cw.widget_name,
      widget_category: cw.widget_category,
      description: cw.description || "",
      source_table: cw.source_table,
      metric_column: cw.metric_column,
      metric_aggregate: cw.metric_aggregate,
      group_by_column: cw.group_by_column || "",
      date_column: cw.date_column || "",
      date_range: cw.date_range || "today",
      filters: Array.isArray(cw.filters) ? cw.filters : [],
      display_config: typeof cw.display_config === "object" ? { title: "", prefix: "", suffix: "", color: "#3B82F6", ...cw.display_config } : { title: "", prefix: "", suffix: "", color: "#3B82F6" },
      default_width: cw.default_width,
      default_height: cw.default_height,
    });
    setEditingId(cw.id);
    setListView(false);
    setStep(1);
    setPreviewData(null);
  };

  const resetForm = () => {
    setDef({ ...INITIAL_DEF });
    setStep(1);
    setPreviewData(null);
    setPreviewError(null);
    setEditingId(null);
  };

  const addFilter = () => {
    if (!selectedTable) return;
    const firstCol = selectedTable.columns[0]?.name || "";
    update({ filters: [...def.filters, { column: firstCol, operator: "=", value: "" }] });
  };

  const updateFilter = (idx: number, patch: Partial<FilterDef>) => {
    const newFilters = def.filters.map((f, i) => i === idx ? { ...f, ...patch } : f);
    update({ filters: newFilters });
  };

  const removeFilter = (idx: number) => {
    update({ filters: def.filters.filter((_, i) => i !== idx) });
  };

  const canProceedStep1 = def.widget_category !== "";
  const canProceedStep2 = def.source_table !== "" && def.metric_column !== "" && def.metric_aggregate !== "";
  const canProceedStep3 = def.widget_name.trim() !== "";

  if (!schema) return <div className="flex items-center justify-center py-12"><p className="text-sm text-gray-500">Loading schema...</p></div>;

  if (listView) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-lg">Custom Widgets</h3>
          <button onClick={() => { resetForm(); setListView(false); }} className="px-4 py-2 text-sm bg-primary text-white rounded hover:opacity-90">+ New Custom Widget</button>
        </div>
        {savedWidgets.length === 0 && <p className="text-center text-gray-400 py-8">No custom widgets yet. Create one to get started.</p>}
        <div className="grid gap-3">
          {savedWidgets.map(cw => (
            <div key={cw.id} className="bg-white border rounded-lg p-4 flex items-start justify-between hover:shadow-sm transition-shadow">
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <span className="w-8 h-8 rounded bg-gray-100 flex items-center justify-center text-xs font-mono">{CATEGORY_ICONS[cw.widget_category] || "?"}</span>
                  <div>
                    <p className="font-medium">{cw.widget_name}</p>
                    <p className="text-xs text-gray-500">{cw.description || "No description"}</p>
                  </div>
                </div>
                <div className="flex gap-3 mt-2 text-xs text-gray-400">
                  <span>{schema?.categories?.find(c => c.value === cw.widget_category)?.label || cw.widget_category}</span>
                  <span>{schema?.tables?.find(t => t.table === cw.source_table)?.label || cw.source_table}</span>
                  <span>{cw.metric_aggregate}({cw.metric_column})</span>
                  <span>{cw.date_range?.replace(/_/g, " ")}</span>
                  <span className="text-gray-300">{cw.widget_key}</span>
                </div>
              </div>
              <div className="flex gap-1 ml-4">
                <button onClick={() => handleEdit(cw)} className="px-2 py-1 text-xs bg-blue-50 text-blue-600 rounded hover:bg-blue-100">Edit</button>
                <button onClick={() => handleDelete(cw.id)} className="px-2 py-1 text-xs bg-red-50 text-red-600 rounded hover:bg-red-100">Delete</button>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h3 className="font-semibold text-lg">{editingId ? "Edit Custom Widget" : "Build Custom Widget"}</h3>
          {editingId && <span className="text-xs bg-blue-50 text-blue-600 px-2 py-0.5 rounded">Editing</span>}
        </div>
        <div className="flex gap-2">
          {savedWidgets.length > 0 && (
            <button onClick={() => setListView(true)} className="px-3 py-1.5 text-sm text-gray-600 border rounded hover:bg-gray-50">
              My Widgets ({savedWidgets.length})
            </button>
          )}
          {(step > 1 || editingId) && (
            <button onClick={resetForm} className="px-3 py-1.5 text-sm text-gray-500 hover:text-gray-700">Reset</button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1 text-sm">
        {[
          { n: 1, label: "Visualization" },
          { n: 2, label: "Data Source" },
          { n: 3, label: "Filters & Display" },
          { n: 4, label: "Preview & Save" },
        ].map(s => (
          <div key={s.n} className="flex items-center gap-1">
            <button
              onClick={() => { if (s.n <= step) setStep(s.n); }}
              className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-medium transition-colors ${step === s.n ? "bg-primary text-white" : step > s.n ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-400"}`}
            >{s.n}</button>
            <span className={`text-xs ${step === s.n ? "text-gray-900 font-medium" : "text-gray-400"}`}>{s.label}</span>
            {s.n < 4 && <span className="mx-1 text-gray-300">--</span>}
          </div>
        ))}
      </div>

      {step === 1 && (
        <div className="bg-white border rounded-lg p-6 space-y-4">
          <p className="text-sm text-gray-600 mb-2">Choose how you want to visualize your data</p>
          <div className="grid grid-cols-3 gap-3">
            {schema.categories.map(cat => (
              <button
                key={cat.value}
                onClick={() => {
                  const defaults = CATEGORY_DEFAULTS[cat.value] || { width: 4, height: 2 };
                  update({ widget_category: cat.value, default_width: defaults.width, default_height: defaults.height });
                }}
                className={`border-2 rounded-lg p-4 text-left transition-all ${def.widget_category === cat.value ? "border-primary bg-blue-50" : "border-gray-200 hover:border-gray-300"}`}
              >
                <span className="text-2xl font-mono block mb-1">{CATEGORY_ICONS[cat.value] || "?"}</span>
                <p className="font-medium text-sm">{cat.label}</p>
                <p className="text-xs text-gray-400 mt-0.5">
                  {cat.value === "kpi_card" && "Single metric with trend"}
                  {cat.value === "chart_bar" && "Compare categories"}
                  {cat.value === "chart_line" && "Show trends over time"}
                  {cat.value === "chart_pie" && "Show proportions"}
                  {cat.value === "chart_donut" && "Proportions with center"}
                  {cat.value === "chart_gauge" && "Progress / percentage"}
                  {cat.value === "chart_horizontal_bar" && "Horizontal comparison"}
                  {cat.value === "data_table" && "Rows and columns"}
                  {cat.value === "scorecard" && "Multiple KPIs in grid"}
                </p>
              </button>
            ))}
          </div>
          <div className="flex justify-end pt-2">
            <button onClick={() => setStep(2)} disabled={!canProceedStep1} className="px-4 py-2 text-sm bg-primary text-white rounded disabled:opacity-40 hover:opacity-90">Next: Data Source</button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="bg-white border rounded-lg p-6 space-y-4">
          <p className="text-sm text-gray-600 mb-2">Select your data source and define the metric</p>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Data Source Table</label>
              <select
                value={def.source_table}
                onChange={e => update({ source_table: e.target.value, metric_column: "", group_by_column: "", date_column: "", filters: [] })}
                className="w-full border rounded px-3 py-2 text-sm"
              >
                <option value="">Select a table...</option>
                {schema.tables.map(t => <option key={t.table} value={t.table}>{t.label}</option>)}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Aggregate Function</label>
              <select value={def.metric_aggregate} onChange={e => update({ metric_aggregate: e.target.value })} className="w-full border rounded px-3 py-2 text-sm">
                {schema.aggregates.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
              </select>
            </div>
          </div>

          {selectedTable && (
            <>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">
                  Metric Column {def.metric_aggregate === "count" && <span className="text-gray-400">(counted rows, column used for reference)</span>}
                </label>
                <select value={def.metric_column} onChange={e => update({ metric_column: e.target.value })} className="w-full border rounded px-3 py-2 text-sm">
                  <option value="">Select column...</option>
                  {(def.metric_aggregate === "count" ? selectedTable.columns : numericColumns).map(c =>
                    <option key={c.name} value={c.name}>{c.label} ({c.type})</option>
                  )}
                </select>
              </div>

              {catDefaults.needsGroup && (
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Group By (categories for chart)</label>
                  <select value={def.group_by_column} onChange={e => update({ group_by_column: e.target.value })} className="w-full border rounded px-3 py-2 text-sm">
                    <option value="">None</option>
                    {[...textColumns, ...selectedTable.columns.filter(c => c.type === "integer")].map(c =>
                      <option key={c.name} value={c.name}>{c.label} ({c.type})</option>
                    )}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Date Column {catDefaults.needsDate && <span className="text-red-400">*</span>}</label>
                  <select value={def.date_column} onChange={e => update({ date_column: e.target.value })} className="w-full border rounded px-3 py-2 text-sm">
                    <option value="">None</option>
                    {dateColumns.map(c => <option key={c.name} value={c.name}>{c.label}</option>)}
                  </select>
                </div>
                {def.date_column && (
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1">Date Range</label>
                    <select value={def.date_range} onChange={e => update({ date_range: e.target.value })} className="w-full border rounded px-3 py-2 text-sm">
                      {schema.date_ranges.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
                    </select>
                  </div>
                )}
              </div>
            </>
          )}

          <div className="flex justify-between pt-2">
            <button onClick={() => setStep(1)} className="px-4 py-2 text-sm text-gray-600 border rounded hover:bg-gray-50">Back</button>
            <button onClick={() => setStep(3)} disabled={!canProceedStep2} className="px-4 py-2 text-sm bg-primary text-white rounded disabled:opacity-40 hover:opacity-90">Next: Filters & Display</button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="bg-white border rounded-lg p-6 space-y-4">
          <p className="text-sm text-gray-600 mb-2">Add filters, display options, and a name</p>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Widget Name *</label>
              <input value={def.widget_name} onChange={e => update({ widget_name: e.target.value })} placeholder="e.g. Emergency Admissions This Week" className="w-full border rounded px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Description</label>
              <input value={def.description} onChange={e => update({ description: e.target.value })} placeholder="What does this widget show?" className="w-full border rounded px-3 py-2 text-sm" />
            </div>
          </div>

          <div className="border-t pt-3">
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-medium text-gray-500">Data Filters</label>
              <button onClick={addFilter} disabled={!selectedTable} className="text-xs text-primary hover:underline">+ Add Filter</button>
            </div>
            {def.filters.length === 0 && <p className="text-xs text-gray-400">No filters applied. All rows will be included.</p>}
            {def.filters.map((f, idx) => (
              <div key={idx} className="flex gap-2 items-center mb-2">
                <select value={f.column} onChange={e => updateFilter(idx, { column: e.target.value })} className="border rounded px-2 py-1.5 text-sm flex-1">
                  {selectedTable?.columns.map(c => <option key={c.name} value={c.name}>{c.label}</option>)}
                </select>
                <select value={f.operator} onChange={e => updateFilter(idx, { operator: e.target.value })} className="border rounded px-2 py-1.5 text-sm w-20">
                  {["=", "!=", ">", "<", ">=", "<=", "LIKE", "IN"].map(op => <option key={op} value={op}>{op}</option>)}
                </select>
                <input value={f.value} onChange={e => updateFilter(idx, { value: e.target.value })} placeholder="Value" className="border rounded px-2 py-1.5 text-sm flex-1" />
                <button onClick={() => removeFilter(idx)} className="text-red-400 hover:text-red-600 text-sm px-1">x</button>
              </div>
            ))}
          </div>

          <div className="border-t pt-3">
            <label className="text-xs font-medium text-gray-500 block mb-2">Display Options</label>
            <div className="grid grid-cols-4 gap-3">
              <div>
                <label className="text-xs text-gray-400 mb-0.5 block">Title Override</label>
                <input value={def.display_config.title} onChange={e => update({ display_config: { ...def.display_config, title: e.target.value } })} placeholder="Auto from name" className="w-full border rounded px-2 py-1.5 text-sm" />
              </div>
              <div>
                <label className="text-xs text-gray-400 mb-0.5 block">Prefix</label>
                <input value={def.display_config.prefix} onChange={e => update({ display_config: { ...def.display_config, prefix: e.target.value } })} placeholder="e.g. Rs." className="w-full border rounded px-2 py-1.5 text-sm" />
              </div>
              <div>
                <label className="text-xs text-gray-400 mb-0.5 block">Suffix</label>
                <input value={def.display_config.suffix} onChange={e => update({ display_config: { ...def.display_config, suffix: e.target.value } })} placeholder="e.g. %" className="w-full border rounded px-2 py-1.5 text-sm" />
              </div>
              <div>
                <label className="text-xs text-gray-400 mb-0.5 block">Color</label>
                <div className="flex gap-1 flex-wrap">
                  {COLORS.map(c => (
                    <button key={c} onClick={() => update({ display_config: { ...def.display_config, color: c } })}
                      className={`w-6 h-6 rounded-full border-2 transition-all ${def.display_config.color === c ? "border-gray-900 scale-110" : "border-transparent"}`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>

          {def.widget_category === "chart_gauge" && (
            <div className="border-t pt-3">
              <label className="text-xs font-medium text-gray-500 block mb-2">Gauge Thresholds</label>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-gray-400 mb-0.5 block">Warning Level</label>
                  <input type="number" value={def.display_config.thresholds?.warning || 70} onChange={e => update({ display_config: { ...def.display_config, thresholds: { warning: parseInt(e.target.value), critical: def.display_config.thresholds?.critical || 90 } } })} className="w-full border rounded px-2 py-1.5 text-sm" />
                </div>
                <div>
                  <label className="text-xs text-gray-400 mb-0.5 block">Critical Level</label>
                  <input type="number" value={def.display_config.thresholds?.critical || 90} onChange={e => update({ display_config: { ...def.display_config, thresholds: { warning: def.display_config.thresholds?.warning || 70, critical: parseInt(e.target.value) } } })} className="w-full border rounded px-2 py-1.5 text-sm" />
                </div>
              </div>
            </div>
          )}

          <div className="border-t pt-3">
            <label className="text-xs font-medium text-gray-500 block mb-2">Grid Size</label>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-gray-400 mb-0.5 block">Width (1-12 columns)</label>
                <input type="number" min={1} max={12} value={def.default_width} onChange={e => update({ default_width: parseInt(e.target.value) || 4 })} className="w-full border rounded px-2 py-1.5 text-sm" />
              </div>
              <div>
                <label className="text-xs text-gray-400 mb-0.5 block">Height (rows)</label>
                <input type="number" min={1} max={6} value={def.default_height} onChange={e => update({ default_height: parseInt(e.target.value) || 2 })} className="w-full border rounded px-2 py-1.5 text-sm" />
              </div>
            </div>
          </div>

          <div className="flex justify-between pt-2">
            <button onClick={() => setStep(2)} className="px-4 py-2 text-sm text-gray-600 border rounded hover:bg-gray-50">Back</button>
            <button onClick={() => { setStep(4); handlePreview(); }} disabled={!canProceedStep3} className="px-4 py-2 text-sm bg-primary text-white rounded disabled:opacity-40 hover:opacity-90">Next: Preview</button>
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="bg-white border rounded-lg p-6 space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-gray-600">Preview your widget with live data, then save it to the library</p>
            <button onClick={handlePreview} disabled={previewLoading} className="px-3 py-1.5 text-xs border rounded hover:bg-gray-50">
              {previewLoading ? "Loading..." : "Refresh Preview"}
            </button>
          </div>

          <div className="bg-gray-50 border rounded-lg p-4 min-h-[200px]">
            {previewLoading && <div className="flex items-center justify-center h-40"><p className="text-sm text-gray-400">Querying database...</p></div>}
            {previewError && (
              <div className="bg-red-50 border border-red-200 rounded p-3">
                <p className="text-sm text-red-600 font-medium">Preview Error</p>
                <p className="text-xs text-red-500 mt-1">{previewError}</p>
              </div>
            )}
            {previewData && !previewLoading && (
              <PreviewWidget data={previewData} category={def.widget_category} displayConfig={def.display_config} name={def.widget_name} />
            )}
          </div>

          <div className="bg-gray-50 border rounded p-3">
            <p className="text-xs font-medium text-gray-500 mb-1">Widget Summary</p>
            <div className="grid grid-cols-3 gap-2 text-xs text-gray-600">
              <div><span className="text-gray-400">Name:</span> {def.widget_name}</div>
              <div><span className="text-gray-400">Type:</span> {schema?.categories?.find(c => c.value === def.widget_category)?.label}</div>
              <div><span className="text-gray-400">Table:</span> {selectedTable?.label}</div>
              <div><span className="text-gray-400">Metric:</span> {def.metric_aggregate}({def.metric_column})</div>
              {def.group_by_column && <div><span className="text-gray-400">Group:</span> {def.group_by_column}</div>}
              {def.date_column && <div><span className="text-gray-400">Date:</span> {def.date_column} / {def.date_range?.replace(/_/g, " ")}</div>}
              <div><span className="text-gray-400">Size:</span> {def.default_width}x{def.default_height}</div>
              {def.filters.length > 0 && <div><span className="text-gray-400">Filters:</span> {def.filters.length} applied</div>}
            </div>
          </div>

          <div className="flex justify-between pt-2">
            <button onClick={() => setStep(3)} className="px-4 py-2 text-sm text-gray-600 border rounded hover:bg-gray-50">Back</button>
            <button onClick={handleSave} disabled={saving || !def.widget_name} className="px-6 py-2 text-sm bg-green-600 text-white rounded hover:bg-green-700 disabled:opacity-40">
              {saving ? "Saving..." : editingId ? "Update Widget" : "Save to Library"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function PreviewWidget({ data, category, displayConfig, name }: { data: any; category: string; displayConfig: any; name: string }) {
  if (!data) return null;

  if (data.error) return <p className="text-sm text-red-400">{data.error}</p>;

  if (data.format === "currency" || data.format === "number" || ["kpi_card", "kpi"].includes(category)) {
    return (
      <div className="text-center py-6">
        <p className="text-3xl font-bold" style={{ color: displayConfig?.color || "#3B82F6" }}>
          {displayConfig?.prefix}{typeof data.value === "number" ? data.value.toLocaleString("en-IN") : data.value}{displayConfig?.suffix}
        </p>
        <p className="text-sm text-gray-500 mt-1">{displayConfig?.title || name}</p>
      </div>
    );
  }

  if (data.format === "gauge") {
    const pct = Math.min(data.value, 100);
    const color = pct >= (displayConfig?.thresholds?.critical || 90) ? "#EF4444" : pct >= (displayConfig?.thresholds?.warning || 70) ? "#F59E0B" : "#10B981";
    return (
      <div className="text-center py-4">
        <div className="relative w-32 h-16 mx-auto overflow-hidden">
          <div className="absolute inset-0 border-8 border-gray-200 rounded-t-full" />
          <div className="absolute inset-0 border-8 rounded-t-full" style={{ borderColor: color, clipPath: `polygon(0 100%, ${pct}% 100%, ${pct}% 0, 0 0)` }} />
        </div>
        <p className="text-2xl font-bold mt-2" style={{ color }}>{pct}{displayConfig?.suffix || "%"}</p>
        <p className="text-sm text-gray-500">{displayConfig?.title || name}</p>
      </div>
    );
  }

  if (data.rows && Array.isArray(data.rows)) {
    if (["bar_chart", "horizontal_bar", "pie_chart", "line_chart"].includes(data.format)) {
      const maxVal = Math.max(...data.rows.map((r: any) => parseFloat(r.value || r[data.y_key] || 0)), 1);
      return (
        <div className="space-y-2">
          <p className="text-sm font-medium text-gray-600">{displayConfig?.title || name}</p>
          {data.rows.slice(0, 12).map((row: any, i: number) => {
            const label = row.label || row[data.x_key] || row.name || `Item ${i + 1}`;
            const val = parseFloat(row.value || row[data.y_key] || row.amount || 0);
            const pct = (val / maxVal) * 100;
            return (
              <div key={i} className="flex items-center gap-2 text-xs">
                <span className="w-24 truncate text-gray-600 text-right">{String(label)}</span>
                <div className="flex-1 bg-gray-200 rounded-full h-4 overflow-hidden">
                  <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, backgroundColor: displayConfig?.color || "#3B82F6" }} />
                </div>
                <span className="w-16 text-right text-gray-700">{displayConfig?.prefix}{val.toLocaleString("en-IN")}{displayConfig?.suffix}</span>
              </div>
            );
          })}
          <p className="text-xs text-gray-400 mt-1">{data.rows.length} rows</p>
        </div>
      );
    }

    if (["donut_with_table", "scorecard_grid"].includes(data.format)) {
      return (
        <div className="space-y-2">
          <p className="text-sm font-medium text-gray-600">{displayConfig?.title || name}</p>
          <div className="grid grid-cols-2 gap-2">
            {(data.rows || data.kpis || []).slice(0, 8).map((item: any, i: number) => (
              <div key={i} className="bg-white border rounded p-2">
                <p className="text-xs text-gray-500">{item.label || item.name || `Item ${i + 1}`}</p>
                <p className="text-lg font-semibold" style={{ color: displayConfig?.color || "#3B82F6" }}>
                  {typeof item.value === "number" ? item.value.toLocaleString("en-IN") : (item.amount || item.value || 0).toLocaleString("en-IN")}
                </p>
              </div>
            ))}
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-2">
        <p className="text-sm font-medium text-gray-600">{displayConfig?.title || name}</p>
        <div className="overflow-auto max-h-48">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b">
                {data.rows[0] && Object.keys(data.rows[0]).map(k => <th key={k} className="text-left py-1 px-2 font-medium text-gray-500">{k}</th>)}
              </tr>
            </thead>
            <tbody>
              {data.rows.slice(0, 10).map((row: any, i: number) => (
                <tr key={i} className="border-b border-gray-100">
                  {Object.values(row).map((v: any, j: number) => <td key={j} className="py-1 px-2 text-gray-600">{String(v ?? "")}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          {data.rows.length > 10 && <p className="text-xs text-gray-400 mt-1">Showing 10 of {data.rows.length} rows</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="text-center py-4">
      <p className="text-sm text-gray-500">Data returned but no matching preview format</p>
      <pre className="text-xs text-left mt-2 bg-white p-2 rounded overflow-auto max-h-32">{JSON.stringify(data, null, 2)}</pre>
    </div>
  );
}
