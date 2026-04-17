import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useRef, useCallback } from "react";
import { POLLING_INTERVALS } from "@/config/realtimeTierMap";
import { useAuth } from "@/contexts/AuthContext";

const API = import.meta.env.VITE_API_URL || "";

const usePollingWidget = (widgetKey: string | null, filters: Record<string, any> = {}) => {
  const [data, setData] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const { accessToken } = useAuth();

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorCountRef = useRef(0);
  const mountedRef = useRef(true);
  const filtersKey = JSON.stringify(filters);

  const baseInterval =
    ((widgetKey ? POLLING_INTERVALS[widgetKey] : null) || POLLING_INTERVALS._default) * 1000;

  const getInterval = () => {
    const jitter = baseInterval * 0.1;
    return baseInterval + (Math.random() * jitter * 2 - jitter);
  };

  const getBackoffInterval = (errorCount: number) => {
    return Math.min(baseInterval * Math.pow(2, errorCount), 300000);
  };

  const fetchData = useCallback(async () => {
    if (!widgetKey || !accessToken || document.hidden) return;

    try {
      const res = await authFetch(`${API}/api/dashboards/data/widget`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ widget_key: widgetKey, filters }),
        signal: AbortSignal.timeout(10000),
      });
      const json = await res.json();

      if (!mountedRef.current) return;
      setData(json?.data ?? json);
      setError(null);
      setLastUpdated(new Date());
      setIsLoading(false);
      errorCountRef.current = 0;
      timerRef.current = setTimeout(fetchData, getInterval());
    } catch (e: any) {
      if (!mountedRef.current) return;
      errorCountRef.current += 1;
      setError(e.message);
      setIsLoading(false);
      timerRef.current = setTimeout(fetchData, getBackoffInterval(errorCountRef.current));
    }
  }, [widgetKey, filtersKey, accessToken]);

  useEffect(() => {
    if (!widgetKey) return;

    mountedRef.current = true;
    errorCountRef.current = 0;
    setIsLoading(true);
    setData(null);

    fetchData();

    const onVisible = () => {
      if (!document.hidden) {
        if (timerRef.current) clearTimeout(timerRef.current);
        fetchData();
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [widgetKey, filtersKey]);

  return {
    data,
    isLoading,
    error,
    lastUpdated,
    refresh: () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      fetchData();
    },
  };
};

export default usePollingWidget;
