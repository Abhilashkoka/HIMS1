import { useState, useEffect } from "react";

const API = import.meta.env.VITE_API_URL || "";

const sseConnections = new Map<number, EventSource>();
const sseSubscribers = new Map<number, Map<string, Set<(data: any) => void>>>();

const getOrCreateSse = (dashboardId: number, widgetKeys: string[], token: string): EventSource => {
  if (sseConnections.has(dashboardId)) {
    return sseConnections.get(dashboardId)!;
  }

  const keysParam = widgetKeys.join(",");
  const url = `${API}/api/dashboards/sse/widgets?token=${encodeURIComponent(token)}&keys=${keysParam}`;

  const es = new EventSource(url);
  sseConnections.set(dashboardId, es);
  sseSubscribers.set(dashboardId, new Map());

  es.addEventListener("widget_data", (e: MessageEvent) => {
    const { widget_key, data } = JSON.parse(e.data);
    const subs = sseSubscribers.get(dashboardId)?.get(widget_key);
    subs?.forEach((cb) => cb(data));
  });

  es.onerror = () => {
    es.close();
    sseConnections.delete(dashboardId);
    setTimeout(() => {
      getOrCreateSse(dashboardId, widgetKeys, token);
    }, 5000);
  };

  return es;
};

const useSseWidget = (
  dashboardId: number | null,
  widgetKey: string | null,
  allDashboardWidgetKeys: string[],
  token: string | null
) => {
  const [data, setData] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  useEffect(() => {
    if (!dashboardId || !widgetKey || !token) return;

    getOrCreateSse(dashboardId, allDashboardWidgetKeys, token);

    const subscribers = sseSubscribers.get(dashboardId);
    if (!subscribers) return;

    if (!subscribers.has(widgetKey)) {
      subscribers.set(widgetKey, new Set());
    }

    const handler = (newData: any) => {
      setData(newData);
      setIsLoading(false);
      setLastUpdated(new Date());
    };
    subscribers.get(widgetKey)!.add(handler);

    return () => {
      subscribers.get(widgetKey)?.delete(handler);

      let totalSubs = 0;
      subscribers.forEach((s) => (totalSubs += s.size));
      if (totalSubs === 0) {
        sseConnections.get(dashboardId)?.close();
        sseConnections.delete(dashboardId);
        sseSubscribers.delete(dashboardId);
      }
    };
  }, [dashboardId, widgetKey, token]);

  return {
    data,
    isLoading: isLoading && !data,
    lastUpdated,
  };
};

export default useSseWidget;
