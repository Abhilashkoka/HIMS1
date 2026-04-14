import { Wifi, Radio } from "lucide-react";

interface RealtimeIndicatorProps {
  tier: "socket" | "sse" | "polling";
  isLive?: boolean;
  urgency?: string | null;
  lastUpdated?: Date | string | null;
  className?: string;
}

export default function RealtimeIndicator({
  tier,
  isLive,
  urgency,
  lastUpdated,
  className = "",
}: RealtimeIndicatorProps) {
  if (urgency === "critical") {
    return (
      <span
        className={`inline-flex items-center gap-1 bg-red-500 text-white text-[9px] font-bold px-1.5 py-0.5 rounded-full animate-pulse ${className}`}
      >
        <Radio size={8} />
        CRITICAL
      </span>
    );
  }

  if (urgency === "high") {
    return (
      <span
        className={`inline-flex items-center gap-1 bg-orange-500 text-white text-[9px] font-bold px-1.5 py-0.5 rounded-full ${className}`}
      >
        <Radio size={8} />
        ALERT
      </span>
    );
  }

  if (isLive) {
    return (
      <span
        className={`inline-flex items-center gap-1 bg-green-500 text-white text-[9px] font-medium px-1.5 py-0.5 rounded-full transition-all duration-500 ${className}`}
      >
        <span className="w-1.5 h-1.5 bg-white rounded-full animate-ping" />
        LIVE
      </span>
    );
  }

  const tierConfig: Record<string, { icon: React.ReactNode; label: string; color: string }> = {
    socket: { icon: <Wifi size={9} />, label: "Live", color: "text-green-500" },
    sse: { icon: <Radio size={9} />, label: "Push", color: "text-blue-400" },
    polling: {
      icon: null,
      label: lastUpdated
        ? new Date(lastUpdated).toLocaleTimeString("en-IN", {
            hour: "2-digit",
            minute: "2-digit",
          })
        : "",
      color: "text-gray-300",
    },
  };

  const tc = tierConfig[tier] || tierConfig.polling;
  if (!tc.label) return null;

  return (
    <span className={`inline-flex items-center gap-0.5 text-[9px] ${tc.color} ${className}`}>
      {tc.icon}
      {tc.label}
    </span>
  );
}
