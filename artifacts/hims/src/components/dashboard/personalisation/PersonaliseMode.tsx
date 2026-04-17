import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";
import RGL from "react-grid-layout";
const GridLayout: any = RGL;
import "react-grid-layout/css/styles.css";
import WidgetRenderer from "../WidgetRenderer";
import PersonaliseToolbar from "./PersonaliseToolbar";
import { useAuth } from "@/contexts/AuthContext";

const API = import.meta.env.VITE_API_URL || "";

async function apiFetch(url: string, token: string, opts?: any) {
  const r = await authFetch(`${API}${url}`, { ...opts, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...opts?.headers } });
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `Request failed (${r.status})`); }
  return r.json();
}

interface PersonaliseModeProps {
  dashboard: any;
  widgets: any[];
  personalisation: any;
  widgetData: Record<number, any>;
  onExitPersonalise: () => void;
  containerWidth: number;
}

export default function PersonaliseMode({ dashboard, widgets, personalisation, widgetData, onExitPersonalise, containerWidth }: PersonaliseModeProps) {
  const { accessToken } = useAuth();
  const [layout, setLayout] = useState<any[]>([]);
  const [hiddenIds, setHiddenIds] = useState<Set<number>>(new Set(personalisation?.hidden_widget_ids || []));
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    const overrides = personalisation?.layout_overrides || {};
    const initialLayout = widgets.map(w => {
      const override = overrides[w.id];
      return { i: String(w.id), x: override?.x ?? w.grid_x, y: override?.y ?? w.grid_y, w: override?.w ?? w.grid_w, h: override?.h ?? w.grid_h, minW: 2, minH: 1 };
    });
    setLayout(initialLayout);
  }, [widgets, personalisation]);

  const handleLayoutChange = useCallback((newLayout: any[]) => {
    setLayout(newLayout);
    setIsDirty(true);
  }, []);

  const toggleHide = (widgetId: number) => {
    setHiddenIds(prev => {
      const next = new Set(prev);
      if (next.has(widgetId)) next.delete(widgetId); else next.add(widgetId);
      return next;
    });
    setIsDirty(true);
  };

  const handleSave = async () => {
    if (!accessToken) return;
    setIsSaving(true);
    try {
      const overrides: Record<number, any> = {};
      layout.forEach(item => {
        const wid = parseInt(item.i);
        const original = widgets.find(w => w.id === wid);
        if (original && (item.x !== original.grid_x || item.y !== original.grid_y || item.w !== original.grid_w || item.h !== original.grid_h)) {
          overrides[wid] = { x: item.x, y: item.y, w: item.w, h: item.h };
        }
      });
      await apiFetch(`/api/dashboards/${dashboard.id}/my-layout`, accessToken, {
        method: "POST", body: JSON.stringify({ layout_overrides: overrides, hidden_widget_ids: [...hiddenIds] }),
      });
      setIsDirty(false);
    } catch (e) { console.error("Save personalisation failed", e); }
    finally { setIsSaving(false); }
  };

  const handleReset = async () => {
    if (!accessToken) return;
    await apiFetch(`/api/dashboards/${dashboard.id}/my-layout`, accessToken, {
      method: "POST", body: JSON.stringify({ layout_overrides: {}, hidden_widget_ids: [] }),
    });
    setHiddenIds(new Set());
    setIsDirty(false);
    window.location.reload();
  };

  const visibleWidgets = widgets.filter(w => !hiddenIds.has(w.id));
  const visibleLayout = layout.filter(item => !hiddenIds.has(parseInt(item.i)));

  return (
    <div className="relative">
      <PersonaliseToolbar isDirty={isDirty} isSaving={isSaving} onSave={handleSave} onReset={handleReset} onExit={onExitPersonalise} hiddenCount={hiddenIds.size} />
      <div className="mx-4 mb-3 px-4 py-2 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between text-xs text-amber-700">
        <span><strong>Personalise Mode</strong> -- drag to rearrange, click the eye icon to hide widgets. Changes are saved only for you.</span>
      </div>
      <GridLayout
        layout={visibleLayout}
        cols={12}
        rowHeight={80}
        width={containerWidth || 1200}
        margin={[16, 16] as any}
        onLayoutChange={handleLayoutChange}
        isDraggable={true}
        isResizable={true}
        compactType="vertical"
        draggableHandle=".drag-handle-personalise"
      >
        {visibleWidgets.map(widget => (
          <div key={String(widget.id)} className="group relative">
            <div className="drag-handle-personalise absolute top-0 left-0 right-0 h-8 z-10 cursor-grab" />
            <button onClick={() => toggleHide(widget.id)} className="absolute top-1 right-1 z-20 opacity-0 group-hover:opacity-100 bg-white/90 rounded-full p-1 shadow text-gray-400 hover:text-red-500 transition-all" title="Hide this widget">
              <span className="text-xs">hide</span>
            </button>
            <div className="pointer-events-none select-none w-full h-full">
              <WidgetRenderer widget={widget} data={widgetData?.[widget.id]} isLoading={!widgetData?.[widget.id]} error={widgetData?.[widget.id]?.error} />
            </div>
          </div>
        ))}
      </GridLayout>
      {hiddenIds.size > 0 && (
        <div className="mx-4 mt-4 p-3 bg-gray-100 rounded-xl">
          <p className="text-[11px] text-gray-500 mb-2">Hidden widgets (click to restore):</p>
          <div className="flex flex-wrap gap-2">
            {[...hiddenIds].map(id => {
              const w = widgets.find(x => x.id === id);
              if (!w) return null;
              return (
                <button key={id} onClick={() => toggleHide(id)} className="text-[10px] bg-white border border-gray-200 px-2 py-1 rounded-lg hover:border-blue-400 text-gray-600 transition-colors">
                  + {w.config?.title || w.widget_key}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
