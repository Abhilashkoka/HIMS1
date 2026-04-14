import { useState, useEffect, useCallback } from "react";
import { X, Sparkles, ChevronDown } from "lucide-react";

function TextField({ label, value, onChange, placeholder }: { label: string; value?: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="mb-3">
      <label className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide block mb-1">{label}</label>
      <input type="text" value={value || ""} onChange={e => onChange(e.target.value)} placeholder={placeholder} className="w-full text-xs border border-gray-200 rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100 bg-white" />
    </div>
  );
}

function SelectField({ label, value, options, onChange }: { label: string; value?: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <div className="mb-3">
      {label && <label className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide block mb-1">{label}</label>}
      <div className="relative">
        <select value={value || ""} onChange={e => onChange(e.target.value)} className="w-full text-xs border border-gray-200 rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-400 bg-white appearance-none pr-7">
          {options.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
        <ChevronDown size={12} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
      </div>
    </div>
  );
}

function ToggleField({ label, value, onChange, description }: { label: string; value?: boolean; onChange: (v: boolean) => void; description?: string }) {
  return (
    <div className="flex items-center justify-between mb-3">
      <div>
        <p className="text-[11px] font-medium text-gray-700">{label}</p>
        {description && <p className="text-[10px] text-gray-400">{description}</p>}
      </div>
      <button onClick={() => onChange(!value)} className={`relative w-9 h-5 rounded-full transition-colors duration-200 ${value ? "bg-blue-600" : "bg-gray-300"}`}>
        <span className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform duration-200 ${value ? "translate-x-4" : "translate-x-0"}`} />
      </button>
    </div>
  );
}

function ColorField({ label, value, onChange }: { label: string; value?: string; onChange: (v: string) => void }) {
  const PRESETS = ["#3B82F6", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6", "#06B6D4", "#F97316", "#84CC16", "#EC4899", "#6B7280"];
  return (
    <div className="mb-3">
      <label className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide block mb-1">{label}</label>
      <div className="flex items-center gap-2">
        <div className="flex flex-wrap gap-1 flex-1">
          {PRESETS.map(color => (
            <button key={color} onClick={() => onChange(color)} className={`w-5 h-5 rounded-full transition-transform hover:scale-110 ${value === color ? "ring-2 ring-offset-1 ring-blue-500" : ""}`} style={{ backgroundColor: color }} />
          ))}
        </div>
        <input type="color" value={value || "#3B82F6"} onChange={e => onChange(e.target.value)} className="w-7 h-7 rounded cursor-pointer border border-gray-200" />
      </div>
    </div>
  );
}

function NumberField({ label, value, onChange, min, max, step = 1 }: { label: string; value?: number; onChange: (v: number) => void; min?: number; max?: number; step?: number }) {
  return (
    <div className="mb-3">
      <label className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide block mb-1">{label}</label>
      <div className="flex items-center gap-2">
        <input type="range" value={value || 0} min={min || 0} max={max || 100} step={step} onChange={e => onChange(parseFloat(e.target.value))} className="flex-1" />
        <span className="text-xs font-medium text-gray-600 w-8 text-right">{value}</span>
      </div>
    </div>
  );
}

function ThresholdField({ label, value, onChange }: { label: string; value?: { warning: number; critical: number }; onChange: (v: { warning: number; critical: number }) => void }) {
  const thresholds = value || { warning: 70, critical: 90 };
  return (
    <div className="mb-3">
      <label className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide block mb-1">{label}</label>
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-amber-600 w-14">Warning</span>
          <input type="number" value={thresholds.warning} onChange={e => onChange({ ...thresholds, warning: parseInt(e.target.value) })} className="flex-1 text-xs border rounded-lg px-2 py-1 outline-none focus:border-blue-400" />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-red-600 w-14">Critical</span>
          <input type="number" value={thresholds.critical} onChange={e => onChange({ ...thresholds, critical: parseInt(e.target.value) })} className="flex-1 text-xs border rounded-lg px-2 py-1 outline-none focus:border-blue-400" />
        </div>
      </div>
    </div>
  );
}

function Section({ title, children, defaultOpen = true }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-gray-100 pb-3 mb-1">
      <button onClick={() => setOpen(!open)} className="flex items-center justify-between w-full py-2">
        <span className="text-[11px] font-bold text-gray-600 uppercase tracking-wide">{title}</span>
        <ChevronDown size={12} className={`text-gray-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div>{children}</div>}
    </div>
  );
}

function getWidgetIcon(category: string): string {
  const icons: Record<string, string> = {
    kpi_card: "#", chart_bar: "|||", chart_line: "/\\", chart_gauge: "G",
    chart_pie: "O", alert_table: "!", ai_narrative: "Ai", nl_query_box: "NL",
    data_table: "=", anomaly_feed: "AN",
  };
  return icons[category] || "W";
}

interface ConfigPanelProps {
  widget: any | null;
  widgetLibraryItem: any | null;
  onConfigChange: (widgetId: number, newConfig: any, extraFields?: any) => void;
  onClose: () => void;
  onAiEnhance: (widgetId: number, config: any) => Promise<void>;
  livePreviewData?: any;
}

export default function ConfigPanel({ widget, widgetLibraryItem, onConfigChange, onClose, onAiEnhance }: ConfigPanelProps) {
  const [config, setConfig] = useState<any>(widget?.config || {});
  const [aiLoading, setAiLoading] = useState(false);
  const [activeTab, setActiveTab] = useState("display");

  useEffect(() => {
    setConfig(widget?.config || {});
  }, [widget?.id]);

  useEffect(() => {
    if (!widget) return;
    const timer = setTimeout(() => {
      onConfigChange(widget.id, config);
    }, 300);
    return () => clearTimeout(timer);
  }, [config]);

  const updateConfig = useCallback((key: string, value: any) => {
    setConfig((prev: any) => ({ ...prev, [key]: value }));
  }, []);

  const handleAiEnhance = async () => {
    setAiLoading(true);
    try { await onAiEnhance(widget.id, config); } finally { setAiLoading(false); }
  };

  if (!widget) {
    return (
      <div className="w-72 flex-shrink-0 bg-gray-50 border-l border-gray-200 flex items-center justify-center text-center p-8">
        <div>
          <p className="text-xs text-gray-400">Click any widget on the canvas to configure it</p>
        </div>
      </div>
    );
  }

  const category = widgetLibraryItem?.widget_category || "";
  const isChart = category.startsWith("chart");
  const isKpi = category.includes("kpi") || category === "scorecard_grid";
  const isGauge = category === "chart_gauge";

  return (
    <div className="w-72 flex-shrink-0 h-full flex flex-col bg-white border-l border-gray-200 overflow-hidden">
      <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between flex-shrink-0 bg-gray-50">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-gray-500">{getWidgetIcon(category)}</span>
          <div>
            <p className="text-xs font-bold text-gray-700 leading-tight">Widget Config</p>
            <p className="text-[10px] text-gray-400">{widgetLibraryItem?.widget_name}</p>
          </div>
        </div>
        <button onClick={onClose} className="text-gray-400 hover:text-gray-600 p-1 rounded"><X size={14} /></button>
      </div>

      <div className="px-4 py-2 flex-shrink-0 border-b border-gray-100">
        <button onClick={handleAiEnhance} disabled={aiLoading} className="w-full flex items-center justify-center gap-2 bg-purple-50 hover:bg-purple-100 text-purple-700 text-xs font-medium py-1.5 rounded-lg transition-colors disabled:opacity-50">
          <Sparkles size={11} className={aiLoading ? "animate-spin" : ""} />
          {aiLoading ? "AI thinking..." : "AI: Enhance this widget"}
        </button>
      </div>

      <div className="flex border-b border-gray-100 flex-shrink-0">
        {["display", "data", "alerts", "advanced"].map(tab => (
          <button key={tab} onClick={() => setActiveTab(tab)} className={`flex-1 text-[10px] font-medium py-2 capitalize transition-colors ${activeTab === tab ? "text-blue-600 border-b-2 border-blue-600 -mb-px" : "text-gray-400 hover:text-gray-600"}`}>
            {tab}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {activeTab === "display" && (
          <>
            <Section title="Labels">
              <TextField label="Title" value={config.title} onChange={v => updateConfig("title", v)} placeholder={widgetLibraryItem?.widget_name} />
              <TextField label="Subtitle" value={config.subtitle} onChange={v => updateConfig("subtitle", v)} placeholder="Optional subtitle" />
            </Section>
            <Section title="Appearance">
              <ColorField label="Primary Color" value={config.color} onChange={v => updateConfig("color", v)} />
              <SelectField label="Color Scheme" value={config.color_scheme} onChange={v => updateConfig("color_scheme", v)} options={[
                { value: "blue", label: "Blue" }, { value: "green", label: "Green" }, { value: "red", label: "Red" },
                { value: "orange", label: "Orange" }, { value: "purple", label: "Purple" }, { value: "teal", label: "Teal" },
              ]} />
              {isChart && <ToggleField label="Multi-color bars" value={config.multi_color} onChange={v => updateConfig("multi_color", v)} />}
              {isChart && <ToggleField label="Show Legend" value={config.show_legend} onChange={v => updateConfig("show_legend", v)} />}
              {isChart && <ToggleField label="Show Average Line" value={config.show_average} onChange={v => updateConfig("show_average", v)} />}
            </Section>
            {isKpi && (
              <Section title="Number Format">
                <SelectField label="Prefix" value={config.prefix} onChange={v => updateConfig("prefix", v)} options={[
                  { value: "", label: "None" }, { value: "Rs.", label: "Rs. Rupee" }, { value: "#", label: "# Hash" },
                ]} />
                <TextField label="Suffix" value={config.suffix} onChange={v => updateConfig("suffix", v)} placeholder="e.g. %, days, min" />
                <NumberField label="Decimal places" value={config.decimal_places || 0} onChange={v => updateConfig("decimal_places", v)} min={0} max={4} />
                <SelectField label="Icon" value={config.icon} onChange={v => updateConfig("icon", v)} options={[
                  { value: "", label: "None" }, { value: "rupee", label: "Rupee" }, { value: "users", label: "Users" },
                  { value: "bed", label: "Bed" }, { value: "flask", label: "Flask" }, { value: "pill", label: "Pill" },
                  { value: "heart", label: "Heart" }, { value: "chart", label: "Chart" },
                ]} />
              </Section>
            )}
            {isGauge && (
              <Section title="Gauge Thresholds">
                <ThresholdField label="Alert Thresholds (%)" value={config.thresholds} onChange={v => updateConfig("thresholds", v)} />
              </Section>
            )}
          </>
        )}

        {activeTab === "data" && (
          <>
            <Section title="Date Range">
              <SelectField label="Default Date Range" value={config.date_range} onChange={v => updateConfig("date_range", v)} options={[
                { value: "today", label: "Today" }, { value: "yesterday", label: "Yesterday" },
                { value: "last_7_days", label: "Last 7 Days" }, { value: "last_30_days", label: "Last 30 Days" },
                { value: "this_month", label: "This Month" }, { value: "last_month", label: "Last Month" },
                { value: "this_fy", label: "This Financial Year" },
              ]} />
            </Section>
            <Section title="Filters">
              <SelectField label="Department" value={config.department_filter} onChange={v => updateConfig("department_filter", v)} options={[
                { value: "all", label: "All Departments" }, { value: "opd", label: "OPD" }, { value: "ipd", label: "IPD" },
                { value: "lab", label: "Laboratory" }, { value: "pharmacy", label: "Pharmacy" }, { value: "radiology", label: "Radiology" },
              ]} />
              <NumberField label="Max rows / items" value={config.data_limit || 10} onChange={v => updateConfig("data_limit", v)} min={3} max={50} />
              <SelectField label="Sort Order" value={config.sort_by || "desc"} onChange={v => updateConfig("sort_by", v)} options={[
                { value: "desc", label: "Highest first" }, { value: "asc", label: "Lowest first" },
                { value: "date_desc", label: "Newest first" }, { value: "date_asc", label: "Oldest first" },
              ]} />
            </Section>
            <Section title="Refresh">
              <SelectField label="Auto-refresh interval" value={String(config.refresh_interval || 60)} onChange={v => updateConfig("refresh_interval", parseInt(v))} options={[
                { value: "0", label: "Manual only" }, { value: "15", label: "Every 15 seconds" },
                { value: "60", label: "Every 1 minute" }, { value: "300", label: "Every 5 minutes" },
                { value: "900", label: "Every 15 minutes" },
              ]} />
            </Section>
          </>
        )}

        {activeTab === "alerts" && (
          <>
            <Section title="Alert Rules">
              <ToggleField label="Enable alerts" value={widget.alert_enabled} onChange={v => onConfigChange(widget.id, config, { alert_enabled: v })} />
              {widget.alert_enabled && (
                <>
                  <p className="text-[10px] text-gray-500 mb-2">Alert when value is:</p>
                  {(widget.alert_conditions || []).map((cond: any, i: number) => (
                    <div key={i} className="flex items-center gap-2 mb-2">
                      <SelectField label="" value={cond.operator} onChange={v => {
                        const conditions = [...(widget.alert_conditions || [])];
                        conditions[i] = { ...conditions[i], operator: v };
                        onConfigChange(widget.id, config, { alert_conditions: conditions });
                      }} options={[{ value: ">", label: ">" }, { value: "<", label: "<" }, { value: ">=", label: ">=" }, { value: "<=", label: "<=" }]} />
                      <input type="number" value={cond.threshold} onChange={e => {
                        const conditions = [...(widget.alert_conditions || [])];
                        conditions[i] = { ...conditions[i], threshold: parseFloat(e.target.value) };
                        onConfigChange(widget.id, config, { alert_conditions: conditions });
                      }} className="flex-1 text-xs border rounded-lg px-2 py-1 outline-none focus:border-blue-400" placeholder="Value" />
                    </div>
                  ))}
                </>
              )}
            </Section>
            <Section title="Visibility Rules">
              <SelectField label="Show this widget only:" value={widget.visibility_condition?.type || "always"} onChange={v => {
                const cond = v === "always" ? null : { type: v };
                onConfigChange(widget.id, config, { visibility_condition: cond });
              }} options={[
                { value: "always", label: "Always" }, { value: "time", label: "During hours only" },
                { value: "day_of_week", label: "On specific days" }, { value: "metric_threshold", label: "When value meets condition" },
              ]} />
            </Section>
          </>
        )}

        {activeTab === "advanced" && (
          <>
            <Section title="Drill-down">
              <ToggleField label="Enable drill-down" description="Click widget to navigate" value={widget.drill_down_enabled} onChange={v => onConfigChange(widget.id, config, { drill_down_enabled: v })} />
              {widget.drill_down_enabled && (
                <TextField label="Target Route" value={widget.drill_down_target} onChange={v => onConfigChange(widget.id, config, { drill_down_target: v })} placeholder="/finance/billing" />
              )}
            </Section>
            <Section title="Font & Size">
              <NumberField label="Title font size (px)" value={config.custom_title_font_size || 12} onChange={v => updateConfig("custom_title_font_size", v)} min={9} max={20} />
            </Section>
            <Section title="Custom CSS">
              <textarea value={config.custom_class || ""} onChange={e => updateConfig("custom_class", e.target.value)} placeholder="Extra Tailwind classes" className="w-full text-[11px] font-mono border border-gray-200 rounded-lg px-2 py-1.5 outline-none focus:border-blue-400 resize-none h-16" />
            </Section>
          </>
        )}
      </div>

      <div className="px-4 py-3 border-t border-gray-100 flex items-center gap-2 flex-shrink-0 bg-gray-50">
        <button onClick={() => setConfig(widgetLibraryItem?.default_config || {})} className="flex-1 text-xs text-gray-500 hover:text-gray-700 border border-gray-200 rounded-lg py-1.5 transition-colors">Reset defaults</button>
        <button onClick={onClose} className="flex-1 text-xs text-white bg-blue-600 hover:bg-blue-700 rounded-lg py-1.5 transition-colors">Done</button>
      </div>
    </div>
  );
}
