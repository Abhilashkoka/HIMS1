import { createContext, useMemo, ReactNode } from "react";
import { SSE_WIDGETS } from "@/config/realtimeTierMap";

interface DashboardRealtimeContextValue {
  dashboardId: number | null;
  allSseWidgetKeys: string[];
  filters: Record<string, any>;
}

export const DashboardRealtimeContext = createContext<DashboardRealtimeContextValue>({
  dashboardId: null,
  allSseWidgetKeys: [],
  filters: {},
});

export function DashboardRealtimeProvider({
  dashboardId,
  widgets = [],
  filters = {},
  children,
}: {
  dashboardId: number;
  widgets: any[];
  filters?: Record<string, any>;
  children: ReactNode;
}) {
  const allSseWidgetKeys = useMemo(
    () => widgets.map((w: any) => w.widget_key).filter((k: string) => SSE_WIDGETS.has(k)),
    [widgets]
  );

  const value = useMemo(
    () => ({ dashboardId, allSseWidgetKeys, filters }),
    [dashboardId, allSseWidgetKeys, JSON.stringify(filters)]
  );

  return (
    <DashboardRealtimeContext.Provider value={value}>{children}</DashboardRealtimeContext.Provider>
  );
}
