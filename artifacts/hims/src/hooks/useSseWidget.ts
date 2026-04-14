import { useState, useEffect } from "react";

const API = import.meta.env.VITE_API_URL || "";

const sseConnections = new Map<number, EventSource>();
const sseSubscribers = new Map<number, Map<string, Set<(data: any) => void>>>();
const sseRetryCount = new Map<number, number>();

const getOrCreateSse = (dashboardId: number, widgetKeys: string[], token: string): EventSource => {
  if (sseConnections.has(dashboardId)) {
    return sseConnections.get(dashboardId)!;
  }

  const keysParam = widgetKeys.join(",");
  const url = `${API}/api/dashboards/sse/widgets?token=${encodeURIComponent(token)}&keys=${keysParam}`;

  const es = new EventSource(url);
  sseConnections.set(dashboardId, es);
  if (!sseSubscribers.has(dashboardId)) {
    sseSubscribers.set(dashboardId, new Map());
  }
  if (!sseRetryCount.has(dashboardId)) {
    sseRetryCount.set(dashboardId, 0);
  }

  es.addEventListener("widget_data", (e: MessageEvent) => {
    sseRetryCount.set(dashboardId, 0);
    const { widget_key, data } = JSON.parse(e.data);
    const subs = sseSubscribers.get(dashboardId)?.get(widget_key);
    subs?.forEach((cb) => cb(data));
  });

  es.onerror = () => {
    es.close();
    sseConnections.delete(dashboardId);
    const retries = (sseRetryCount.get(dashboardId) || 0) + 1;
    sseRetryCount.set(dashboardId, retries);
    if (retries > 5) {
      sseRetryCount.delete(dashboardId);
      return;
    }
    const delay = Math.min(5000 * Math.pow(2, retries - 1), 60000);
    setTimeout(() => {
      if (sseSubscribers.has(dashboardId)) {
        getOrCreateSse(dashboardId, widgetKeys, token);
      }
    }, delay);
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
