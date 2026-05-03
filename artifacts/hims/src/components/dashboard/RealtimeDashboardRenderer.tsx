import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback, useRef, memo } from "react";
import RGL from "react-grid-layout";
const GridLayout: any = RGL;
import "react-grid-layout/css/styles.css";
import { DashboardRealtimeProvider } from "@/contexts/DashboardRealtimeContext";
import WidgetRenderer from "./WidgetRenderer";
import ConnectionStatusBar from "./ConnectionStatusBar";
import useWidgetData from "@/hooks/useWidgetData";
import { useAuth } from "@/contexts/AuthContext";
import PersonaliseMode from "./personalisation/PersonaliseMode";

const API = import.meta.env.VITE_API_URL || "";

function apiFetch(url: string, token: string, opts?: RequestInit) {
  return authFetch(`${API}${url}`, {
    ...opts,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(opts?.headers || {}) },
  }).then((r) => r.json());
}

const LiveWidget = memo(function LiveWidget({
  widget,
  onDrillDown,
  isDesignMode,
}: {
  widget: any;
  onDrillDown?: (route: string) => void;
  isDesignMode?: boolean;
}) {
  const widgetResult = useWidgetData(
    widget.widget_key,
    { filters: widget.config?.filters || {} }
  ) as any;
  const { data, isLoading, lastUpdated, refresh, tier, ...rest } = widgetResult;
  const error = widgetResult.error ?? null;

  const isLive = "isLive" in rest ? (rest as any).isLive : false;
  const urgency = "urgency" in rest ? (rest as any).urgency : null;

  const enrichedData = data ? { ...data, tier, isLive, urgency } : null;

  return (
    <WidgetRenderer
      widget={{ ...widget, config: { title: widget.widget_name || widget.widget_key, ...(widget.config || {}) } }}
      data={enrichedData}
      isLoading={isLoading}
      error={typeof error === "string" ? error : null}
      onRefresh={refresh}
      onDrillDown={onDrillDown}
      isDesignMode={isDesignMode}
    />
  );
});

function FilterBar({
  dashboard,
  onFiltersChange,
}: {
  dashboard: any;
  onFiltersChange: (f: Record<string, any>) => void;
}) {
  const [dateRange, setDateRange] = useState("today");
  const [branch, setBranch] = useState("");

  return (
    <div className="flex items-center gap-3 px-4 py-2 bg-white border-b border-gray-200 flex-shrink-0">
      <span className="text-xs font-semibold text-gray-500">Filters:</span>
      <select
        value={dateRange}
        onChange={(e) => {
          setDateRange(e.target.value);
          onFiltersChange({ date_range: e.target.value, branch });
        }}
        className="text-xs border border-gray-200 rounded-lg px-2 py-1 outline-none focus:border-blue-400"
      >
        <option value="today">Today</option>
        <option value="yesterday">Yesterday</option>
        <option value="last_7_days">Last 7 Days</option>
        <option value="this_month">This Month</option>
        <option value="last_month">Last Month</option>
      </select>
      {dashboard?.show_branch_filter && (
        <select
          value={branch}
          onChange={(e) => {
            setBranch(e.target.value);
            onFiltersChange({ date_range: dateRange, branch: e.target.value });
          }}
          className="text-xs border border-gray-200 rounded-lg px-2 py-1 outline-none focus:border-blue-400"
        >
          <option value="">All Branches</option>
        </select>
      )}
      <span className="ml-auto text-[10px] text-gray-400 flex items-center gap-1">
        <span className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse inline-block" />
        Live
      </span>
    </div>
  );
}

const THEMES: Record<string, string> = {
  light: "bg-gray-50",
  dark: "bg-gray-900",
  hospital_blue: "bg-blue-50",
  minimal: "bg-white",
  high_contrast: "bg-black",
};

export default function RealtimeDashboardRenderer({
  dashboardId,
  containerWidth,
}: {
  dashboardId: number;
  containerWidth?: number;
}) {
  const { accessToken } = useAuth();
  const [dashboard, setDashboard] = useState<any>(null);
  const [widgets, setWidgets] = useState<any[]>([]);
  const [filters, setFilters] = useState<Record<string, any>>({ date_range: "today" });
  const [loading, setLoading] = useState(true);
  const [personaliseMode, setPersonaliseMode] = useState(false);
  const [personalisation, setPersonalisation] = useState<any>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState(containerWidth || 1200);

  useEffect(() => {
    if (!containerRef.current) return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) setMeasuredWidth(entry.contentRect.width);
    });
    obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!dashboardId || !accessToken) return;
    setLoading(true);
    apiFetch(`/api/dashboards/${dashboardId}`, accessToken)
      .then((res: any) => {
        setDashboard(res.dashboard || res);
        const w = res.widgets || res.dashboard?.widgets || [];
        setWidgets(w);
        (window as any).__dashboardWidgetKeys = w.map((wi: any) => wi.widget_key);
        setLoading(false);
      })
      .catch(() => setLoading(false));
    return () => { (window as any).__dashboardWidgetKeys = undefined; };
  }, [dashboardId, accessToken]);

  useEffect(() => {
    if (!dashboardId || !accessToken) return;
    apiFetch(`/api/dashboards/${dashboardId}/my-layout`, accessToken)
      .then((r: any) => setPersonalisation(r))
      .catch(() => {});
  }, [dashboardId, accessToken]);

  const handleDrillDown = useCallback((route: string) => {
    if (route) window.location.href = route;
  }, []);

  if (loading || !dashboard) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-center">
          <div className="text-3xl mb-2 animate-pulse text-gray-300">...</div>
          <p className="text-sm text-gray-400">Loading dashboard...</p>
        </div>
      </div>
    );
  }

  const layout = widgets
    .filter((w: any) => w.is_visible)
    .map((w: any) => ({
      i: String(w.id),
      x: w.grid_x || w.x || 0,
      y: w.grid_y || w.y || 0,
      w: w.grid_w || w.w || 4,
      h: w.grid_h || w.h || 3,
      static: true,
    }));

  const effectiveWidth = containerWidth || measuredWidth;

  return (
    <DashboardRealtimeProvider dashboardId={dashboardId} widgets={widgets} filters={filters}>
      <div
        ref={containerRef}
        className={`flex flex-col h-full ${THEMES[dashboard.theme] || THEMES.light}`}
        style={{ background: dashboard.background_color }}
      >
        {dashboard.show_header && (
          <div className="flex items-center gap-3 px-4 py-3 flex-shrink-0">
            <h1 className="text-base font-bold text-gray-800 flex-1">{dashboard.dashboard_name}</h1>
            <button
              onClick={() => setPersonaliseMode(true)}
              className="px-3 py-1.5 text-sm border rounded hover:bg-amber-50 text-amber-700 border-amber-200"
            >
              Personalise
            </button>
          </div>
        )}

        {dashboard.show_date_filter && <FilterBar dashboard={dashboard} onFiltersChange={setFilters} />}

        {personaliseMode ? (
          <PersonaliseMode
            dashboard={dashboard}
            widgets={widgets}
            personalisation={personalisation}
            widgetData={{}}
            onExitPersonalise={() => setPersonaliseMode(false)}
            containerWidth={effectiveWidth}
          />
        ) : (
          <div className="flex-1 overflow-auto p-4">
            <GridLayout
              layout={layout}
              cols={dashboard.grid_columns || 12}
              rowHeight={dashboard.grid_row_height || 80}
              width={effectiveWidth}
              margin={[16, 16] as any}
              isDraggable={false}
              isResizable={false}
              compactType="vertical"
            >
              {widgets
                .filter((w: any) => w.is_visible)
                .map((widget: any) => (
                  <div key={String(widget.id)}>
                    <LiveWidget widget={widget} onDrillDown={handleDrillDown} isDesignMode={false} />
                  </div>
                ))}
            </GridLayout>
          </div>
        )}

        <ConnectionStatusBar />
      </div>
    </DashboardRealtimeProvider>
  );
}
