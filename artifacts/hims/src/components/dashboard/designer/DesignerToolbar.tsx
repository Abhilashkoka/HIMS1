import { useState } from "react";
import { Save, Eye, Grid, Undo2, Redo2, Sparkles, Monitor, Tablet, Smartphone, Palette, GitBranch, Upload, ChevronDown, Check } from "lucide-react";

const THEMES = [
  { key: "light", label: "Light", preview: "#F8FAFC" },
  { key: "dark", label: "Dark", preview: "#111827" },
  { key: "hospital_blue", label: "Hospital Blue", preview: "#EFF6FF" },
  { key: "minimal", label: "Minimal", preview: "#FFFFFF" },
  { key: "high_contrast", label: "High Contrast", preview: "#000000" },
];

interface DesignerToolbarProps {
  dashboard: any;
  isDirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  onPublish: () => void;
  onPreview: () => void;
  onToggleGrid: () => void;
  showGrid: boolean;
  onThemeChange: (theme: string) => void;
  onBreakpointChange: (bp: string) => void;
  breakpoint: string;
  onVersionHistory: () => void;
  onAiGenerate: () => void;
  isSaving: boolean;
  lastSaved: string | null;
  onBack?: () => void;
}

export default function DesignerToolbar({
  dashboard, isDirty, canUndo, canRedo, onUndo, onRedo, onSave, onPublish,
  onPreview, onToggleGrid, showGrid, onThemeChange, onBreakpointChange, breakpoint,
  onAiGenerate, isSaving, lastSaved, onBack,
}: DesignerToolbarProps) {
  const [showThemes, setShowThemes] = useState(false);

  return (
    <div className="flex items-center gap-2 px-4 py-2.5 bg-white border-b border-gray-200 flex-shrink-0">
      {onBack && (
        <button onClick={onBack} className="text-xs text-gray-500 hover:text-gray-700 mr-2">Back</button>
      )}
      <div className="flex items-center gap-2 flex-1 min-w-0">
        <span className="text-sm font-bold text-gray-800 truncate">{dashboard?.dashboard_name || "New Dashboard"}</span>
        {isDirty && <span className="text-[10px] text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded-full flex-shrink-0">Unsaved</span>}
        {dashboard?.status === "published" && <span className="text-[10px] text-green-600 bg-green-50 px-1.5 py-0.5 rounded-full flex-shrink-0">Published</span>}
        {lastSaved && !isDirty && <span className="text-[10px] text-gray-400 flex-shrink-0">Saved {lastSaved}</span>}
      </div>

      <div className="flex items-center gap-0.5 border-r border-gray-200 pr-2">
        <button onClick={onUndo} disabled={!canUndo} className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-30 transition-colors" title="Undo (Ctrl+Z)"><Undo2 size={14} /></button>
        <button onClick={onRedo} disabled={!canRedo} className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-30 transition-colors" title="Redo (Ctrl+Y)"><Redo2 size={14} /></button>
      </div>

      <div className="flex items-center gap-0.5 border-r border-gray-200 pr-2">
        {([
          { key: "desktop", icon: Monitor, title: "Desktop (1200px)" },
          { key: "tablet", icon: Tablet, title: "Tablet (768px)" },
          { key: "mobile", icon: Smartphone, title: "Mobile (375px)" },
        ] as const).map(({ key, icon: Icon, title }) => (
          <button key={key} onClick={() => onBreakpointChange(key)} title={title} className={`p-1.5 rounded-lg transition-colors ${breakpoint === key ? "bg-blue-100 text-blue-600" : "text-gray-400 hover:bg-gray-100"}`}>
            <Icon size={14} />
          </button>
        ))}
      </div>

      <button onClick={onToggleGrid} title="Toggle grid overlay" className={`p-1.5 rounded-lg transition-colors border-r border-gray-200 mr-2 ${showGrid ? "bg-blue-100 text-blue-600" : "text-gray-400 hover:bg-gray-100"}`}>
        <Grid size={14} />
      </button>

      <div className="relative border-r border-gray-200 pr-2">
        <button onClick={() => setShowThemes(!showThemes)} className="flex items-center gap-1.5 p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 transition-colors" title="Change theme">
          <Palette size={14} /><ChevronDown size={10} />
        </button>
        {showThemes && (
          <div className="absolute top-full left-0 mt-1 bg-white rounded-xl shadow-xl border border-gray-200 p-2 z-50 w-44">
            {THEMES.map(theme => (
              <button key={theme.key} onClick={() => { onThemeChange(theme.key); setShowThemes(false); }} className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-gray-50 text-left transition-colors">
                <span className="w-4 h-4 rounded-full border border-gray-200" style={{ background: theme.preview }} />
                <span className="text-xs text-gray-700">{theme.label}</span>
                {dashboard?.theme === theme.key && <Check size={10} className="text-blue-600 ml-auto" />}
              </button>
            ))}
          </div>
        )}
      </div>

      <button onClick={onAiGenerate} className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-50 hover:bg-purple-100 text-purple-700 text-xs font-medium rounded-lg transition-colors" title="AI: Improve layout">
        <Sparkles size={12} /> AI Improve
      </button>

      <button onClick={onPreview} className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-medium rounded-lg transition-colors">
        <Eye size={12} /> Preview
      </button>

      <button onClick={onSave} disabled={isSaving || !isDirty} className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-800 hover:bg-gray-900 text-white text-xs font-medium rounded-lg transition-colors disabled:opacity-50">
        <Save size={12} className={isSaving ? "animate-pulse" : ""} /> {isSaving ? "Saving..." : "Save"}
      </button>

      <button onClick={onPublish} className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors">
        <Upload size={12} /> Publish
      </button>
    </div>
  );
}
