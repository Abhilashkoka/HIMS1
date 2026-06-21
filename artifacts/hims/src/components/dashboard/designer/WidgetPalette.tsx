import { useState, useMemo } from "react";
import { Search, ChevronDown, ChevronRight, Sparkles, Zap } from "lucide-react";

const CATEGORIES = [
  { key: "kpi", label: "KPI Cards", icon: "#", color: "blue" },
  { key: "chart", label: "Charts", icon: "~", color: "green" },
  { key: "table", label: "Tables & Lists", icon: "=", color: "purple" },
  { key: "alert", label: "Alerts", icon: "!", color: "red" },
  { key: "ai", label: "AI Widgets", icon: "*", color: "violet" },
  { key: "layout", label: "Layout", icon: "-", color: "gray" },
];

const CATEGORY_MAP: Record<string, string> = {
  kpi_card: "kpi", kpi_multi: "kpi", scorecard_grid: "kpi",
  chart_bar: "chart", chart_line: "chart", chart_area: "chart",
  chart_pie: "chart", chart_donut: "chart", chart_gauge: "chart",
  chart_heatmap: "chart", chart_funnel: "chart", chart_scatter: "chart",
  data_table: "table", data_list: "table", horizontal_bar: "table",
  alert_panel: "alert", alert_table: "alert", alert_list: "alert",
  ai_insight_card: "ai", ai_narrative: "ai", ai_forecast_card: "ai",
  nl_query_box: "ai", anomaly_feed: "ai",
  text_block: "layout", divider: "layout", calendar_view: "layout", countdown_timer: "layout",
};

const MODULE_COLORS: Record<string, string> = {
  opd: "bg-blue-100 text-blue-700", ipd: "bg-purple-100 text-purple-700",
  finance: "bg-green-100 text-green-700", pharmacy: "bg-orange-100 text-orange-700",
  lab: "bg-pink-100 text-pink-700", radiology: "bg-indigo-100 text-indigo-700",
  hr: "bg-yellow-100 text-yellow-700", referral: "bg-teal-100 text-teal-700",
  inventory: "bg-red-100 text-red-700", cross_module: "bg-gray-100 text-gray-700",
};

function getWidgetIcon(category: string): string {
  const icons: Record<string, string> = {
    kpi_card: "#", kpi_multi: "##", scorecard_grid: "+++",
    chart_bar: "|||", chart_line: "/\\", chart_area: "~",
    chart_pie: "O", chart_donut: "()", chart_gauge: "G",
    data_table: "=", data_list: "-", horizontal_bar: "---",
    alert_panel: "!", alert_table: "!!", alert_list: "!-",
    ai_insight_card: "AI", ai_narrative: "Ai", ai_forecast_card: "AF",
    nl_query_box: "NL", anomaly_feed: "AN",
    text_block: "T", divider: "--", progress_bar: ">>",
  };
  return icons[category] || "W";
}

interface PaletteItemProps {
  item: any;
  onDragStart?: (item: any) => void;
  isKbGrabbed: boolean;
  kbDropLabel?: string;
  onGripKeyDown: (e: React.KeyboardEvent<HTMLDivElement>, item: any) => void;
  onQuickAdd?: (item: any) => void;
}

function PaletteItem({ item, onDragStart, isKbGrabbed, kbDropLabel, onGripKeyDown, onQuickAdd }: PaletteItemProps) {
  const moduleColor = MODULE_COLORS[item.module_source] || MODULE_COLORS.cross_module;
  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      onDragStart={e => {
        e.dataTransfer.setData("application/widget-palette", JSON.stringify(item));
        e.dataTransfer.effectAllowed = "copy";
        onDragStart?.(item);
      }}
      onKeyDown={(e) => onGripKeyDown(e, item)}
      className={`group flex items-center gap-2.5 p-2.5 rounded-xl border bg-white hover:bg-blue-50 hover:border-blue-200 cursor-grab active:cursor-grabbing transition-all duration-150 active:scale-95 active:shadow-lg select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
        isKbGrabbed ? "border-blue-500 ring-2 ring-blue-500" : "border-gray-100"
      }`}
      title={
        isKbGrabbed
          ? "Use arrow keys to move, Space or Enter to drop, Escape to cancel"
          : item.description || item.widget_name
      }
      aria-label={
        isKbGrabbed
          ? `${item.widget_name}, picked up.${kbDropLabel ? ` ${kbDropLabel}.` : ""} Use arrow keys to move, Space or Enter to drop, Escape to cancel.`
          : `${item.widget_name}. Press Enter to add now, or Space to pick up and position.`
      }
      aria-pressed={isKbGrabbed}
      aria-roledescription="draggable widget"
      aria-keyshortcuts="Space Enter Escape ArrowUp ArrowDown ArrowLeft ArrowRight"
      data-testid={`palette-item-${item.widget_key}`}
      data-keyboard-grabbed={isKbGrabbed ? "1" : "0"}
    >
      <div className="w-10 h-8 flex-shrink-0 bg-gray-100 group-hover:bg-blue-100 rounded-lg flex items-center justify-center text-[10px] font-bold text-gray-500 transition-colors">
        {getWidgetIcon(item.widget_category)}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[11px] font-semibold text-gray-700 truncate leading-tight">{item.widget_name}</p>
        <div className="flex items-center gap-1 mt-0.5">
          <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-medium ${moduleColor}`}>{item.module_source}</span>
          <span className="text-[9px] text-gray-400">{item.default_width}x{item.default_height}</span>
        </div>
      </div>
      <button
        onClick={(e) => {
          e.stopPropagation();
          onQuickAdd?.(item);
        }}
        className="flex-shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100 text-[9px] font-semibold text-blue-600 hover:text-white bg-blue-100 hover:bg-blue-600 px-1.5 py-0.5 rounded transition-all"
        aria-label={`Add ${item.widget_name} to dashboard`}
        data-testid={`palette-add-${item.widget_key}`}
        tabIndex={-1}
      >
        Add
      </button>
    </div>
  );
}

interface WidgetPaletteProps {
  widgetLibrary: any[];
  existingWidgets: any[];
  onDragStart?: (item: any) => void;
  onAiSuggest?: () => void;
  aiSuggestions?: any[];
  currentRole?: string;
  onKeyboardAdd?: (item: any, position: { x: number; y: number; w: number; h: number }, opts?: { quickAdd?: boolean }) => void;
  gridCols?: number;
  getInitialDropY?: () => number;
}

export default function WidgetPalette({
  widgetLibrary = [], existingWidgets = [], onDragStart, onAiSuggest,
  aiSuggestions = [], onKeyboardAdd,
  gridCols = 12, getInitialDropY,
}: WidgetPaletteProps) {
  const [search, setSearch] = useState("");
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(new Set(["kpi", "chart", "ai"]));
  const [activeFilter, setActiveFilter] = useState("all");

  // Track grabbed item by widget_key (stable across re-filtering) plus a
  // tentative drop position the user adjusts with arrow keys before
  // committing with Space.
  const [kbGrabbedKey, setKbGrabbedKey] = useState<string | null>(null);
  const [kbDropPos, setKbDropPos] = useState<{ x: number; y: number } | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const existingKeys = new Set(existingWidgets.map(w => w.widget_key));

  const modules = useMemo(() => {
    const mods = new Set(widgetLibrary.map(w => w.module_source));
    return ["all", ...mods];
  }, [widgetLibrary]);

  const filtered = useMemo(() => {
    return widgetLibrary.filter(item => {
      const matchSearch = !search || item.widget_name.toLowerCase().includes(search.toLowerCase()) || item.module_source.toLowerCase().includes(search.toLowerCase());
      const matchModule = activeFilter === "all" || item.module_source === activeFilter;
      return matchSearch && matchModule && item.is_active !== false;
    });
  }, [widgetLibrary, search, activeFilter]);

  const grouped = useMemo(() => {
    const groups: Record<string, any[]> = {};
    filtered.forEach(item => {
      const cat = CATEGORY_MAP[item.widget_category] || "layout";
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(item);
    });
    return groups;
  }, [filtered]);

  const toggleCategory = (key: string) => {
    setExpandedCategories(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const handleItemKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, item: any) => {
    const isGrabbed = kbGrabbedKey === item.widget_key;
    const w = item.default_width || 4;
    const h = item.default_height || 2;
    const maxX = Math.max(0, gridCols - w);

    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (isGrabbed && kbDropPos) {
        onKeyboardAdd?.(item, { x: kbDropPos.x, y: kbDropPos.y, w, h });
        setAnnouncement(`Added ${item.widget_name} at column ${kbDropPos.x + 1}, row ${kbDropPos.y + 1}.`);
        setKbGrabbedKey(null);
        setKbDropPos(null);
      } else if (kbGrabbedKey === null) {
        const initialY = getInitialDropY ? getInitialDropY() : 0;
        setKbGrabbedKey(item.widget_key);
        setKbDropPos({ x: 0, y: initialY });
        setAnnouncement(
          `Picked up ${item.widget_name}. Drop position column 1, row ${initialY + 1}. Use arrow keys to move, Space or Enter to drop, Escape to cancel.`,
        );
      }
      return;
    }
    if (isGrabbed && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setAnnouncement(`Cancelled. ${item.widget_name} not added.`);
      setKbGrabbedKey(null);
      setKbDropPos(null);
      return;
    }
    if (
      e.key === "ArrowDown" || e.key === "ArrowRight" ||
      e.key === "ArrowUp" || e.key === "ArrowLeft"
    ) {
      // While grabbed, arrows adjust the destination position on the
      // canvas grid. Otherwise they move focus between palette cards
      // so keyboard users can browse without Tabbing through every
      // item.
      if (isGrabbed && kbDropPos) {
        e.preventDefault();
        e.stopPropagation();
        const dx = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        const dy = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        const nx = Math.max(0, Math.min(maxX, kbDropPos.x + dx));
        const ny = Math.max(0, kbDropPos.y + dy);
        if (nx === kbDropPos.x && ny === kbDropPos.y) return;
        setKbDropPos({ x: nx, y: ny });
        setAnnouncement(`${item.widget_name}, drop position column ${nx + 1}, row ${ny + 1}.`);
        return;
      }
      if (kbGrabbedKey !== null) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const target = e.currentTarget as HTMLElement;
      const root = target.closest("[data-palette-root]");
      if (!root) return;
      const items = Array.from(
        root.querySelectorAll<HTMLElement>(
          '[data-testid^="palette-item-"], [data-testid^="palette-ai-suggestion-"]',
        ),
      );
      const idx = items.indexOf(target);
      if (idx === -1) return;
      const delta = (e.key === "ArrowDown" || e.key === "ArrowRight") ? 1 : -1;
      const next = items[idx + delta];
      if (!next) return;
      e.preventDefault();
      e.stopPropagation();
      next.focus();
    }
  };

  const dropLabel = (item: any) =>
    kbDropPos && kbGrabbedKey === item.widget_key
      ? `Drop position column ${kbDropPos.x + 1}, row ${kbDropPos.y + 1}`
      : undefined;

  const handleQuickAdd = (item: any) => {
    const w = item.default_width || 4;
    const h = item.default_height || 2;
    const initialY = getInitialDropY ? getInitialDropY() : 0;
    onKeyboardAdd?.(item, { x: 0, y: initialY, w, h }, { quickAdd: true });
    setAnnouncement(`Added ${item.widget_name} at column 1, row ${initialY + 1}.`);
    setKbGrabbedKey(null);
    setKbDropPos(null);
  };

  // Enter does a one-click add at the next free slot (when not in pickup
  // mode); Space still enters the position-picking flow. Shared by both the
  // main palette items and the AI suggestion cards.
  const handleQuickAddKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, item: any) => {
    if (e.key === "Enter" && kbGrabbedKey === null) {
      e.preventDefault();
      e.stopPropagation();
      handleQuickAdd(item);
      return;
    }
    handleItemKeyDown(e, item);
  };

  return (
    <div data-palette-root className="w-64 flex-shrink-0 h-full flex flex-col bg-gray-50 border-r border-gray-200 overflow-hidden">
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-testid="sr-widget-palette-announcement"
      >
        {announcement}
      </div>
      <div className="px-3 pt-4 pb-2 flex-shrink-0">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-bold text-gray-700 uppercase tracking-wide">Widget Library</h3>
          <span className="text-[10px] text-gray-400">{widgetLibrary.length} widgets</span>
        </div>
        <div className="flex items-center gap-2 bg-white rounded-xl px-3 py-2 border border-gray-200 focus-within:border-blue-400 focus-within:ring-1 focus-within:ring-blue-100 mb-3">
          <Search size={13} className="text-gray-400" />
          <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search widgets..." className="flex-1 bg-transparent text-xs outline-none text-gray-700 placeholder-gray-400" />
          {search && <button onClick={() => setSearch("")} className="text-gray-300 hover:text-gray-500 text-xs">x</button>}
        </div>
        <div className="flex gap-1 flex-wrap">
          {modules.slice(0, 6).map(mod => (
            <button key={mod} onClick={() => setActiveFilter(mod)} className={`text-[10px] px-2 py-0.5 rounded-full transition-colors capitalize ${activeFilter === mod ? "bg-blue-600 text-white" : "bg-white text-gray-500 border border-gray-200 hover:border-blue-300"}`}>
              {mod === "all" ? "All" : mod}
            </button>
          ))}
        </div>
      </div>

      {aiSuggestions.length > 0 && (
        <div className="mx-3 mb-2 flex-shrink-0">
          <div className="bg-purple-50 border border-purple-200 rounded-xl p-2.5">
            <div className="flex items-center gap-1.5 mb-2">
              <Sparkles size={11} className="text-purple-600" />
              <span className="text-[10px] font-semibold text-purple-700">AI Suggestions for this role</span>
            </div>
            <div className="space-y-1.5">
              {aiSuggestions.slice(0, 3).map((s: any, i: number) => {
                const item = widgetLibrary.find(w => w.widget_key === s.widget_key);
                if (!item) return null;
                const isGrabbed = kbGrabbedKey === item.widget_key;
                const reasonText = s.reason ? String(s.reason) : "";
                const dropPosLabel = dropLabel(item);
                return (
                  <div
                    key={i}
                    role="button"
                    tabIndex={0}
                    draggable
                    onDragStart={e => {
                      e.dataTransfer.setData("application/widget-palette", JSON.stringify(item));
                      e.dataTransfer.effectAllowed = "copy";
                      onDragStart?.(item);
                    }}
                    onKeyDown={(e) => handleQuickAddKeyDown(e, item)}
                    className={`flex items-center gap-2 bg-white rounded-lg p-1.5 border cursor-grab hover:border-purple-300 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 ${
                      isGrabbed ? "border-purple-500 ring-2 ring-purple-500" : "border-purple-100"
                    }`}
                    aria-label={
                      isGrabbed
                        ? `AI suggestion ${i + 1}: ${item.widget_name}.${reasonText ? ` Reason: ${reasonText}.` : ""} Picked up.${dropPosLabel ? ` ${dropPosLabel}.` : ""} Use arrow keys to move, Space or Enter to drop, Escape to cancel.`
                        : `AI suggestion ${i + 1}: ${item.widget_name}.${reasonText ? ` Reason: ${reasonText}.` : ""} Press Enter to add now, or Space to pick up and position.`
                    }
                    aria-pressed={isGrabbed}
                    aria-roledescription="draggable widget"
                    aria-keyshortcuts="Space Enter Escape ArrowUp ArrowDown ArrowLeft ArrowRight"
                    title={
                      isGrabbed
                        ? "Use arrow keys to move, Space or Enter to drop, Escape to cancel"
                        : reasonText || item.widget_name
                    }
                    data-testid={`palette-ai-suggestion-${item.widget_key}`}
                    data-keyboard-grabbed={isGrabbed ? "1" : "0"}
                  >
                    <span className="text-[10px] font-bold text-gray-500">{getWidgetIcon(item.widget_category)}</span>
                    <div className="flex-1 min-w-0">
                      <p className="text-[10px] font-medium text-gray-700 truncate">{item.widget_name}</p>
                      <p className="text-[9px] text-purple-500 truncate">{reasonText.slice(0, 40)}...</p>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleQuickAdd(item);
                      }}
                      className="flex-shrink-0 text-[9px] font-semibold text-purple-600 hover:text-white bg-purple-100 hover:bg-purple-600 px-1.5 py-0.5 rounded transition-colors"
                      aria-label={`Add ${item.widget_name} to dashboard`}
                      data-testid={`ai-suggestion-add-${item.widget_key}`}
                      tabIndex={-1}
                    >
                      Add
                    </button>
                  </div>
                );
              })}
            </div>
            <button onClick={onAiSuggest} className="w-full mt-2 text-[10px] text-purple-600 hover:text-purple-800 font-medium flex items-center justify-center gap-1">
              <Zap size={10} /> Refresh suggestions
            </button>
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-3 pb-4">
        {CATEGORIES.map(category => {
          const items = grouped[category.key] || [];
          if (items.length === 0) return null;
          const isExpanded = expandedCategories.has(category.key);
          return (
            <div key={category.key} className="mb-2">
              <button onClick={() => toggleCategory(category.key)} className="w-full flex items-center gap-2 py-2 text-left hover:text-gray-800 transition-colors">
                <span className="text-xs font-bold text-gray-500">{category.icon}</span>
                <span className="text-[11px] font-semibold text-gray-600 flex-1 uppercase tracking-wide">{category.label}</span>
                <span className="text-[10px] text-gray-400 bg-gray-200 px-1.5 py-0.5 rounded-full">{items.length}</span>
                {isExpanded ? <ChevronDown size={12} className="text-gray-400" /> : <ChevronRight size={12} className="text-gray-400" />}
              </button>
              {isExpanded && (
                <div className="space-y-1.5 ml-1">
                  {items.map((item: any) => (
                    <div key={item.widget_key} className="relative">
                      {existingKeys.has(item.widget_key) && (
                        <div className="absolute -top-1 -right-1 bg-green-500 text-white text-[8px] px-1 py-0.5 rounded-full z-10 leading-none">added</div>
                      )}
                      <PaletteItem
                        item={item}
                        onDragStart={onDragStart}
                        isKbGrabbed={kbGrabbedKey === item.widget_key}
                        kbDropLabel={dropLabel(item)}
                        onGripKeyDown={handleQuickAddKeyDown}
                        onQuickAdd={handleQuickAdd}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {filtered.length === 0 && (
          <div className="text-center py-8"><p className="text-xs text-gray-400">No widgets found for "{search}"</p></div>
        )}
      </div>

      <div className="px-3 py-2.5 border-t border-gray-200 flex-shrink-0 bg-white">
        <button onClick={onAiSuggest} className="w-full flex items-center justify-center gap-2 bg-purple-600 hover:bg-purple-700 text-white text-xs font-medium py-2 rounded-xl transition-colors">
          <Sparkles size={12} /> AI: Suggest widgets for this role
        </button>
      </div>
    </div>
  );
}
