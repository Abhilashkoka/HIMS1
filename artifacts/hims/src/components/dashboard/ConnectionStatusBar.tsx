import { useState, useEffect, useContext } from "react";
import { Wifi, WifiOff } from "lucide-react";
import { DashboardRealtimeContext } from "@/contexts/DashboardRealtimeContext";
import { SOCKET_WIDGETS } from "@/config/realtimeTierMap";

export default function ConnectionStatusBar() {
  const { allSseWidgetKeys } = useContext(DashboardRealtimeContext);
  const [socketStatus, setSocketStatus] = useState<"connecting" | "connected" | "disconnected" | "not_needed">("not_needed");
  const [sseStatus, setSseStatus] = useState<"active" | "offline">("active");

  const dashboardWidgets = (window as any).__dashboardWidgetKeys as string[] | undefined;
  const hasSocketWidgets = dashboardWidgets?.some(k => SOCKET_WIDGETS.has(k)) ?? false;
  const hasSseWidgets = allSseWidgetKeys.length > 0;

  useEffect(() => {
    if (!hasSocketWidgets) {
      setSocketStatus("not_needed");
      return;
    }

    const checkSocket = setInterval(() => {
      const sock = (window as any).__dashboardSocket;
      if (!sock) {
        setSocketStatus("disconnected");
      } else if (sock.connected) {
        setSocketStatus("connected");
      } else {
        setSocketStatus("connecting");
      }
    }, 3000);

    return () => clearInterval(checkSocket);
  }, [hasSocketWidgets]);

  useEffect(() => {
    const onOnline = () => setSseStatus("active");
    const onOffline = () => setSseStatus("offline");
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  const socketOk = socketStatus === "connected" || socketStatus === "not_needed";
  const sseOk = sseStatus === "active";

  if (socketOk && sseOk) return null;

  const isError = socketStatus === "disconnected" || sseStatus === "offline";

  return (
    <div
      className={`fixed bottom-4 right-4 z-50 flex items-center gap-2 px-4 py-2 rounded-xl shadow-xl text-xs font-medium transition-all duration-300 ${
        isError ? "bg-red-600 text-white" : "bg-amber-500 text-white"
      }`}
    >
      {isError ? <WifiOff size={13} /> : <Wifi size={13} className="animate-pulse" />}
      {sseStatus === "offline"
        ? "No internet -- data may be outdated"
        : socketStatus === "connecting"
        ? "Reconnecting live data..."
        : "Live data disconnected"}
    </div>
  );
}
