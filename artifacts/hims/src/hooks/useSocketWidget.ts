import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { io, Socket } from "socket.io-client";

const API = import.meta.env.VITE_API_URL || "";

let sharedSocket: Socket | null = null;
let socketRefCount = 0;
const socketListeners = new Map<string, Set<(data: any, urgency?: string) => void>>();

const getSharedSocket = (token: string): Socket => {
  if (sharedSocket?.connected) return sharedSocket;

  sharedSocket = io(API || window.location.origin, {
    auth: { token },
    path: "/api/dashboards/ws",
    transports: ["websocket", "polling"],
    reconnection: true,
    reconnectionAttempts: 10,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 30000,
    randomizationFactor: 0.5,
  });

  sharedSocket.on("widget_update", (payload: any) => {
    const { widget_key, data, urgency } = payload;
    const listeners = socketListeners.get(widget_key);
    if (!listeners) return;
    listeners.forEach((cb) => cb(data, urgency));
  });

  sharedSocket.on("connect", () => {
    console.log("[Dashboard] socket connected");
    const keys = [...socketListeners.keys()];
    if (keys.length > 0) {
      sharedSocket!.emit("subscribe_widgets", { widget_keys: keys });
    }
  });

  sharedSocket.on("disconnect", (reason) => {
    console.warn("[Dashboard] socket disconnected:", reason);
  });

  (window as any).__dashboardSocket = sharedSocket;

  return sharedSocket;
};

const useSocketWidget = (widgetKey: string | null, token: string | null) => {
  const [data, setData] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [urgency, setUrgency] = useState<string | null>(null);

  useEffect(() => {
    if (!widgetKey || !token) return;
    let mounted = true;

    const fetchInitial = async () => {
      try {
        const res = await authFetch(`${API}/api/dashboards/data/widget`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ widget_key: widgetKey, filters: {} }),
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (!mounted) return;
        setData(json?.data ?? json);
        setIsLoading(false);
        setLastUpdated(new Date());
      } catch {
        if (mounted) setIsLoading(false);
      }
    };
    fetchInitial();

    const socket = getSharedSocket(token);
    socketRefCount++;

    if (!socketListeners.has(widgetKey)) {
      socketListeners.set(widgetKey, new Set());
    }

    const handler = (newData: any, alertUrgency?: string) => {
      if (!mounted) return;
      setData(newData);
      setIsLoading(false);
      setLastUpdated(new Date());
      setIsLive(true);
      setUrgency(alertUrgency || null);
      setTimeout(() => { if (mounted) setIsLive(false); }, 3000);
    };

    socketListeners.get(widgetKey)!.add(handler);

    socket.emit("subscribe_widgets", { widget_keys: [widgetKey] });

    return () => {
      mounted = false;
      socketListeners.get(widgetKey)?.delete(handler);
      socketRefCount--;

      if (socketListeners.get(widgetKey)?.size === 0) {
        socketListeners.delete(widgetKey);
        socket.emit("unsubscribe_widgets", { widget_keys: [widgetKey] });
      }

      if (socketRefCount <= 0 && sharedSocket) {
        sharedSocket.disconnect();
        sharedSocket = null;
        socketRefCount = 0;
        (window as any).__dashboardSocket = null;
      }
    };
  }, [widgetKey, token]);

  return {
    data,
    isLoading: isLoading && !data,
    lastUpdated,
    isLive,
    urgency,
    refresh: () => {
      sharedSocket?.emit("refresh_widget", { widget_key: widgetKey });
    },
  };
};

export default useSocketWidget;
