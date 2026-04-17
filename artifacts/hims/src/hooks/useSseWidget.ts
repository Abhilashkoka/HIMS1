import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useRef } from "react";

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
  const [error, setError] = useState<string | null>(null);
  const pollingRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    if (!widgetKey || !token) return;
    mountedRef.current = true;

    const fetchViaRest = async () => {
      try {
        const res = await authFetch(`${API}/api/dashboards/data/widget`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ widget_key: widgetKey, filters: {} }),
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (!mountedRef.current) return;
        setData(json?.data ?? json);
        setError(null);
        setIsLoading(false);
        setLastUpdated(new Date());
      } catch (e: any) {
        if (!mountedRef.current) return;
        setError(e.message);
        setIsLoading(false);
      }
    };

    fetchViaRest();

    const startPollingFallback = () => {
      if (pollingRef.current) clearTimeout(pollingRef.current);
      pollingRef.current = setTimeout(async () => {
        if (!mountedRef.current) return;
        await fetchViaRest();
        if (mountedRef.current) startPollingFallback();
      }, 60000);
    };
    startPollingFallback();

    if (dashboardId && allDashboardWidgetKeys.length > 0) {
      getOrCreateSse(dashboardId, allDashboardWidgetKeys, token);

      const subscribers = sseSubscribers.get(dashboardId);
      if (subscribers) {
        if (!subscribers.has(widgetKey)) {
          subscribers.set(widgetKey, new Set());
        }

        const handler = (newData: any) => {
          if (!mountedRef.current) return;
          setData(newData);
          setIsLoading(false);
          setLastUpdated(new Date());
          setError(null);
          if (pollingRef.current) clearTimeout(pollingRef.current);
        };
        subscribers.get(widgetKey)!.add(handler);

        return () => {
          mountedRef.current = false;
          if (pollingRef.current) clearTimeout(pollingRef.current);
          subscribers.get(widgetKey)?.delete(handler);

          let totalSubs = 0;
          subscribers.forEach((s) => (totalSubs += s.size));
          if (totalSubs === 0) {
            sseConnections.get(dashboardId)?.close();
            sseConnections.delete(dashboardId);
            sseSubscribers.delete(dashboardId);
          }
        };
      }
    }

    return () => {
      mountedRef.current = false;
      if (pollingRef.current) clearTimeout(pollingRef.current);
    };
  }, [dashboardId, widgetKey, token]);

  return {
    data,
    isLoading: isLoading && !data,
    lastUpdated,
    error,
  };
};

export default useSseWidget;
