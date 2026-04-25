import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";
import RGL from "react-grid-layout";
const GridLayout: any = RGL;
import "react-grid-layout/css/styles.css";
import WidgetRenderer from "../WidgetRenderer";
import PersonaliseToolbar from "./PersonaliseToolbar";
import { useAuth } from "@/contexts/AuthContext";
import { GripVertical } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "";
const COLS = 12;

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

  // Keyboard drag state. Track widget id + original position so Escape
  // can restore.
  const [kbGrabbedId, setKbGrabbedId] = useState<number | null>(null);
  const [kbOrigPos, setKbOrigPos] = useState<{ x: number; y: number } | null>(null);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    const overrides = personalisation?.layout_overrides || {};
    const initialLayout = widgets.map(w => {
      const override = overrides[w.id];
      return { i: String(w.id), x: override?.x ?? w.grid_x, y: override?.y ?? w.grid_y, w: override?.w ?? w.grid_w, h: override?.h ?? w.grid_h, minW: 2, minH: 1 };
    });
    setLayout(initialLayout);
  }, [widgets, personalisation]);

  const handleLayoutChange = useCallback((newLayout: any[]) => {
    // Suppress RGL's compaction churn while a keyboard drag is in
    // flight — we own positioning during that time and only want to
    // commit on Space drop. Without this guard, RGL could overwrite
    // our in-progress preview with its post-compact positions.
    if (kbGrabbedId !== null) return;
    setLayout(newLayout);
    setIsDirty(true);
  }, [kbGrabbedId]);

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

  const handleGripKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, widget: any) => {
    const total = visibleWidgets.length;
    const widgetLabel = widget.config?.title || widget.widget_key || `Widget ${widget.id}`;
    const isGrabbed = kbGrabbedId === widget.id;
    const visIdx = visibleWidgets.findIndex((x) => x.id === widget.id);
    const layoutItem = layout.find((l) => parseInt(l.i) === widget.id);
    if (!layoutItem) return;
    const w = layoutItem.w;
    const curX = layoutItem.x;
    const curY = layoutItem.y;

    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (isGrabbed) {
        setIsDirty(true);
        setAnnouncement(`Dropped ${widgetLabel} at column ${curX + 1}, row ${curY + 1}.`);
        setKbGrabbedId(null);
        setKbOrigPos(null);
      } else if (kbGrabbedId === null) {
        setKbGrabbedId(widget.id);
        setKbOrigPos({ x: curX, y: curY });
        setAnnouncement(
          `Picked up ${widgetLabel}. Position ${visIdx + 1} of ${total}, column ${curX + 1}, row ${curY + 1}. Use arrow keys to move, Space to drop, Escape to cancel.`,
        );
      }
      return;
    }

    if (!isGrabbed) return;

    const move = (dx: number, dy: number) => {
      const nx = Math.max(0, Math.min(COLS - w, curX + dx));
      const ny = Math.max(0, curY + dy);
      if (nx === curX && ny === curY) return;
      setLayout((prev) =>
        prev.map((l) => (parseInt(l.i) === widget.id ? { ...l, x: nx, y: ny } : l)),
      );
      setAnnouncement(`${widgetLabel}, column ${nx + 1}, row ${ny + 1}.`);
    };

    if (e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); move(-1, 0); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); move(1, 0); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); move(0, -1); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); move(0, 1); return; }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      const orig = kbOrigPos ?? { x: curX, y: curY };
      setLayout((prev) =>
        prev.map((l) => (parseInt(l.i) === widget.id ? { ...l, x: orig.x, y: orig.y } : l)),
      );
      setAnnouncement(`Cancelled. ${widgetLabel} returned to column ${orig.x + 1}, row ${orig.y + 1}.`);
      setKbGrabbedId(null);
      setKbOrigPos(null);
    }
  };

  // Cancel an in-flight keyboard drag if the grabbed widget disappears
  // (hidden, removed) so the live region doesn't strand in stale state.
  useEffect(() => {
    if (kbGrabbedId === null) return;
    if (!visibleWidgets.some((w) => w.id === kbGrabbedId)) {
      setKbGrabbedId(null);
      setKbOrigPos(null);
    }
  }, [visibleWidgets, kbGrabbedId]);

  return (
    <div className="relative">
      <PersonaliseToolbar isDirty={isDirty} isSaving={isSaving} onSave={handleSave} onReset={handleReset} onExit={onExitPersonalise} hiddenCount={hiddenIds.size} />
      <div className="mx-4 mb-3 px-4 py-2 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between text-xs text-amber-700">
        <span><strong>Personalise Mode</strong> -- drag to rearrange, click the eye icon to hide widgets. Changes are saved only for you.</span>
      </div>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-testid="sr-personalise-mode-announcement"
      >
        {announcement}
      </div>
      <GridLayout
        layout={visibleLayout}
        cols={COLS}
        rowHeight={80}
        width={containerWidth || 1200}
        margin={[16, 16] as any}
        onLayoutChange={handleLayoutChange}
        isDraggable={kbGrabbedId === null}
        isResizable={kbGrabbedId === null}
        compactType="vertical"
        draggableHandle=".drag-handle-personalise"
      >
        {visibleWidgets.map(widget => {
          const isKbGrabbed = kbGrabbedId === widget.id;
          const widgetLabel = widget.config?.title || widget.widget_key || `Widget ${widget.id}`;
          const visIdx = visibleWidgets.findIndex((x) => x.id === widget.id);
          return (
            <div
              key={String(widget.id)}
              className={`group relative ${isKbGrabbed ? "ring-2 ring-blue-500 rounded-xl" : ""}`}
              data-keyboard-grabbed={isKbGrabbed ? "1" : "0"}
              data-testid={`personalise-widget-${widget.id}`}
            >
              <div className="drag-handle-personalise absolute top-0 left-0 right-0 h-8 z-10 cursor-grab" />
              <button
                type="button"
                onKeyDown={(e) => handleGripKeyDown(e, widget)}
                onClick={(e) => e.stopPropagation()}
                className={`absolute top-1 left-1 z-20 p-1 rounded bg-white/90 shadow text-gray-400 hover:text-gray-700 transition-opacity duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  isKbGrabbed ? "opacity-100 ring-2 ring-blue-500 text-gray-700" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                }`}
                title={
                  isKbGrabbed
                    ? "Use arrow keys to move, Space to drop, Escape to cancel"
                    : "Drag to move, or press Space to pick up with the keyboard"
                }
                aria-label={
                  isKbGrabbed
                    ? `${widgetLabel}, grabbed. Position ${visIdx + 1} of ${visibleWidgets.length}. Use arrow keys to move, Space to drop, Escape to cancel.`
                    : `Reorder widget ${widgetLabel}. Press Space to pick up.`
                }
                aria-roledescription="draggable"
                aria-pressed={isKbGrabbed}
                aria-keyshortcuts="Space ArrowUp ArrowDown ArrowLeft ArrowRight Escape"
                data-testid={`drag-handle-personalise-${widget.id}`}
              >
                <GripVertical size={12} />
              </button>
              <button onClick={() => toggleHide(widget.id)} className="absolute top-1 right-1 z-20 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 bg-white/90 rounded-full p-1 shadow text-gray-400 hover:text-red-500 transition-all" title="Hide this widget">
                <span className="text-xs">hide</span>
              </button>
              <div className="pointer-events-none select-none w-full h-full">
                <WidgetRenderer widget={widget} data={widgetData?.[widget.id]} isLoading={!widgetData?.[widget.id]} error={widgetData?.[widget.id]?.error} />
              </div>
            </div>
          );
        })}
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
