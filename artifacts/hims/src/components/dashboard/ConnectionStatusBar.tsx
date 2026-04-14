import { useState, useEffect } from "react";
import { Wifi, WifiOff } from "lucide-react";

export default function ConnectionStatusBar() {
  const [socketStatus, setSocketStatus] = useState<"connecting" | "connected" | "disconnected">(
    "connecting"
  );
  const [sseStatus, setSseStatus] = useState<"active" | "offline">("active");

  useEffect(() => {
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

    const onOnline = () => setSseStatus("active");
    const onOffline = () => setSseStatus("offline");
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    return () => {
      clearInterval(checkSocket);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  if (socketStatus === "connected" && sseStatus === "active") return null;

  return (
    <div
      className={`fixed bottom-4 right-4 z-50 flex items-center gap-2 px-4 py-2 rounded-xl shadow-xl text-xs font-medium transition-all duration-300 ${
        socketStatus === "disconnected" || sseStatus === "offline"
          ? "bg-red-600 text-white"
          : "bg-amber-500 text-white"
      }`}
    >
      {socketStatus === "disconnected" || sseStatus === "offline" ? (
        <WifiOff size={13} />
      ) : (
        <Wifi size={13} className="animate-pulse" />
      )}
      {sseStatus === "offline"
        ? "No internet -- data may be outdated"
        : socketStatus === "connecting"
        ? "Reconnecting live data..."
        : "Live data disconnected"}
    </div>
  );
}
