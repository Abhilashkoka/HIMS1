import { useContext } from "react";
import { getWidgetTier, SSE_WIDGETS } from "@/config/realtimeTierMap";
import useSocketWidget from "./useSocketWidget";
import useSseWidget from "./useSseWidget";
import usePollingWidget from "./usePollingWidget";
import { useAuth } from "@/contexts/AuthContext";
import { DashboardRealtimeContext } from "@/contexts/DashboardRealtimeContext";

const useWidgetData = (widgetKey: string, config: { filters?: Record<string, any> } = {}) => {
  const { accessToken } = useAuth();
  const { dashboardId, allSseWidgetKeys, filters } = useContext(DashboardRealtimeContext);

  const tier = getWidgetTier(widgetKey);

  const socketResult = useSocketWidget(tier === "socket" ? widgetKey : null, accessToken);

  const sseResult = useSseWidget(
    tier === "sse" ? dashboardId : null,
    tier === "sse" ? widgetKey : null,
    allSseWidgetKeys,
    accessToken
  );

  const pollResult = usePollingWidget(
    tier === "polling" ? widgetKey : null,
    { ...filters, ...(config.filters || {}) }
  );

  switch (tier) {
    case "socket":
      return { ...socketResult, tier: "socket" as const, isRealtime: true };
    case "sse":
      return {
        ...sseResult,
        tier: "sse" as const,
        isRealtime: true,
        refresh: () => {},
      };
    case "polling":
    default:
      return { ...pollResult, tier: "polling" as const, isRealtime: false };
  }
};

export default useWidgetData;
