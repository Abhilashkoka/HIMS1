import { useState, useCallback, useRef } from "react";
import RGL from "react-grid-layout";
const GridLayout: any = RGL;
import "react-grid-layout/css/styles.css";
import WidgetRenderer from "../WidgetRenderer";
import GridOverlay from "./GridOverlay";
import { Trash2, Settings, GripVertical, Lock, Unlock, Copy, EyeOff } from "lucide-react";

const COLS = 12;
const ROW_HEIGHT = 80;
const MARGIN: [number, number] = [16, 16];
const CONTAINER_PADDING: [number, number] = [16, 16];

function WidgetToolbar({ onConfig, onDelete, onDuplicate, onHide, onLock, isLocked }: {
  onConfig: () => void; onDelete: () => void; onDuplicate: () => void;
  onHide: () => void; onLock: () => void; isLocked: boolean;
}) {
  return (
    <div className="absolute top-1 right-1 z-20 flex items-center gap-0.5 bg-white/90 backdrop-blur-sm rounded-lg shadow-md border border-gray-200 px-1 py-0.5 opacity-0 group-hover:opacity-100 transition-opacity duration-150">
      <div className="drag-handle cursor-grab active:cursor-grabbing p-1 text-gray-400 hover:text-gray-600" title="Drag to move">
        <GripVertical size={12} />
      </div>
      <div className="w-px h-4 bg-gray-200 mx-0.5" />
      <button onClick={e => { e.stopPropagation(); onConfig(); }} className="p-1 text-gray-400 hover:text-blue-600 rounded transition-colors" title="Configure widget"><Settings size={12} /></button>
      <button onClick={e => { e.stopPropagation(); onDuplicate(); }} className="p-1 text-gray-400 hover:text-green-600 rounded transition-colors" title="Duplicate widget"><Copy size={12} /></button>
      <button onClick={e => { e.stopPropagation(); onLock(); }} className={`p-1 rounded transition-colors ${isLocked ? "text-amber-500 hover:text-amber-700" : "text-gray-400 hover:text-amber-500"}`} title={isLocked ? "Unlock position" : "Lock position"}>
        {isLocked ? <Lock size={12} /> : <Unlock size={12} />}
      </button>
      <button onClick={e => { e.stopPropagation(); onHide(); }} className="p-1 text-gray-400 hover:text-purple-600 rounded transition-colors" title="Hide widget (still saved)"><EyeOff size={12} /></button>
      <div className="w-px h-4 bg-gray-200 mx-0.5" />
      <button onClick={e => { e.stopPropagation(); onDelete(); }} className="p-1 text-gray-400 hover:text-red-600 rounded transition-colors" title="Remove widget"><Trash2 size={12} /></button>
    </div>
  );
}

function EmptyDropZone() {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center border-2 border-dashed border-gray-300 rounded-2xl m-4 bg-gray-50/50 pointer-events-none">
      <p className="text-sm font-medium text-gray-500">Drag widgets from the palette to get started</p>
      <p className="text-xs text-gray-400 mt-1">Or use AI to auto-generate a layout</p>
    </div>
  );
}

interface DesignerCanvasProps {
  dashboard: any;
  widgets: any[];
  widgetData: Record<number, any>;
  onLayoutChange: (updated: { id: number; grid_x: number; grid_y: number; grid_w: number; grid_h: number }[]) => void;
  onWidgetConfig: (id: number) => void;
  onWidgetDelete: (id: number) => void;
  onWidgetDuplicate: (id: number) => void;
  onWidgetHide: (id: number) => void;
  onWidgetLock: (id: number) => void;
  onDropFromPalette: (item: any, pos: { x: number; y: number; w: number; h: number }) => void;
  selectedWidgetId: number | null;
  onWidgetSelect: (id: number) => void;
  showGrid: boolean;
  theme: string;
  containerWidth: number;
  droppingItem?: { i: string; w: number; h: number };
}

export default function DesignerCanvas({
  dashboard, widgets, widgetData, onLayoutChange, onWidgetConfig, onWidgetDelete,
  onWidgetDuplicate, onWidgetHide, onWidgetLock, onDropFromPalette,
  selectedWidgetId, onWidgetSelect, showGrid, theme, containerWidth, droppingItem,
}: DesignerCanvasProps) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [lockedWidgets, setLockedWidgets] = useState<Set<number>>(new Set());

  const visibleWidgets = widgets.filter(w => w.is_visible !== false);

  const layout = visibleWidgets.map(w => ({
    i: String(w.id),
    x: w.grid_x,
    y: w.grid_y,
    w: w.grid_w,
    h: w.grid_h,
    minW: 2,
    minH: 1,
    static: lockedWidgets.has(w.id),
  }));

  const handleLayoutChange = useCallback((newLayout: any[]) => {
    const updated = newLayout.map((item: any) => ({
      id: parseInt(item.i),
      grid_x: item.x,
      grid_y: item.y,
      grid_w: item.w,
      grid_h: item.h,
    }));
    onLayoutChange(updated);
  }, [onLayoutChange]);

  const handleCanvasDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const paletteData = e.dataTransfer?.getData("application/widget-palette");
    if (!paletteData) return;
    let widgetLibraryItem: any;
    try { widgetLibraryItem = JSON.parse(paletteData); } catch { return; }

    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;

    const [mh, mv] = MARGIN;
    const [ph, pv] = CONTAINER_PADDING;
    const colWidth = (containerWidth - ph * 2 - mh * (COLS - 1)) / COLS;
    const mouseX = e.clientX - rect.left + (canvasRef.current?.scrollLeft || 0) - ph;
    const mouseY = e.clientY - rect.top + (canvasRef.current?.scrollTop || 0) - pv;

    const gridX = Math.max(0, Math.min(COLS - (widgetLibraryItem.default_width || 4), Math.floor(mouseX / (colWidth + mh))));
    const gridY = Math.max(0, Math.floor(mouseY / (ROW_HEIGHT + mv)));

    onDropFromPalette(widgetLibraryItem, {
      x: gridX, y: gridY,
      w: widgetLibraryItem.default_width || 4,
      h: widgetLibraryItem.default_height || 2,
    });
  }, [onDropFromPalette, containerWidth]);

  const handleLock = (widgetId: number) => {
    setLockedWidgets(prev => {
      const next = new Set(prev);
      if (next.has(widgetId)) next.delete(widgetId);
      else next.add(widgetId);
      return next;
    });
    onWidgetLock(widgetId);
  };

  const themes: Record<string, string> = {
    light: "bg-gray-50", dark: "bg-gray-900", hospital_blue: "bg-blue-50",
    minimal: "bg-white", high_contrast: "bg-black",
  };
  const bgClass = themes[theme] || themes.light;

  return (
    <div
      ref={canvasRef}
      className={`relative min-h-screen rounded-xl overflow-auto transition-colors duration-200 ${bgClass} ${isDragOver ? "ring-2 ring-blue-400 ring-inset bg-blue-50/30" : ""}`}
      style={{ background: dashboard?.background_color || undefined }}
      onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setIsDragOver(true); }}
      onDragLeave={e => { if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node)) setIsDragOver(false); }}
      onDrop={handleCanvasDrop}
    >
      {showGrid && <GridOverlay cols={COLS} rowHeight={ROW_HEIGHT} margin={MARGIN} containerWidth={containerWidth} />}
      {visibleWidgets.length === 0 && <EmptyDropZone />}
      <GridLayout
        className="layout"
        layout={layout}
        cols={COLS}
        rowHeight={ROW_HEIGHT}
        width={containerWidth || 1200}
        margin={MARGIN as any}
        containerPadding={CONTAINER_PADDING as any}
        onLayoutChange={handleLayoutChange}
        isDraggable={true}
        isResizable={true}
        compactType="vertical"
        preventCollision={false}
        useCSSTransforms={true}
        draggableHandle=".drag-handle"
        resizeHandles={["se", "sw", "s", "e"] as any}
      >
        {visibleWidgets.map(widget => (
          <div
            key={String(widget.id)}
            className={`group relative ${selectedWidgetId === widget.id ? "ring-2 ring-blue-500 rounded-xl" : ""}`}
          >
            <WidgetToolbar
              onConfig={() => onWidgetConfig(widget.id)}
              onDelete={() => onWidgetDelete(widget.id)}
              onDuplicate={() => onWidgetDuplicate(widget.id)}
              onHide={() => onWidgetHide(widget.id)}
              onLock={() => handleLock(widget.id)}
              isLocked={lockedWidgets.has(widget.id)}
            />
            <div
              className="w-full h-full cursor-pointer"
              onClick={() => {
                onWidgetSelect(widget.id);
                onWidgetConfig(widget.id);
              }}
            >
              <WidgetRenderer
                widget={widget}
                data={widgetData?.[widget.id]}
                isLoading={!widgetData?.[widget.id]}
                error={widgetData?.[widget.id]?.error}
                isDesignMode={true}
                onConfigClick={() => onWidgetConfig(widget.id)}
              />
            </div>
            {selectedWidgetId === widget.id && (
              <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-blue-500 rounded-b-xl z-30" />
            )}
          </div>
        ))}
      </GridLayout>
    </div>
  );
}
