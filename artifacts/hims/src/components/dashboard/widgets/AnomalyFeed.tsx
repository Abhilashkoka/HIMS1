import { useState, useEffect } from "react";
import { AlertCircle, AlertTriangle, Info, CheckCircle } from "lucide-react";
import WidgetWrapper from "./WidgetWrapper";

const SEVERITY: Record<string, { iconEl: any; bg: string; time: string }> = {
  critical: { iconEl: <AlertCircle size={13} className="text-red-500 flex-shrink-0" />, bg: "bg-red-50 border-red-100", time: "text-red-300" },
  warning: { iconEl: <AlertTriangle size={13} className="text-amber-500 flex-shrink-0" />, bg: "bg-amber-50 border-amber-100", time: "text-amber-300" },
  info: { iconEl: <Info size={13} className="text-blue-400 flex-shrink-0" />, bg: "bg-blue-50 border-blue-100", time: "text-blue-300" },
};

export default function AnomalyFeed(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const [anomalies, setAnomalies] = useState<any[]>(data?.rows || []);

  useEffect(() => {
    if (data?.rows) setAnomalies(data.rows);
  }, [data]);

  const timeAgo = (ts: string) => {
    if (!ts) return "";
    const diff = Math.floor((Date.now() - new Date(ts).getTime()) / 60000);
    if (diff < 1) return "just now";
    if (diff < 60) return `${diff}m ago`;
    return `${Math.floor(diff / 60)}h ago`;
  };

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      {anomalies.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-full gap-2">
          <CheckCircle size={28} className="text-green-400" />
          <p className="text-xs text-gray-400">No anomalies detected</p>
        </div>
      ) : (
        <div className="space-y-2 overflow-y-auto h-full">
          {anomalies.map((a: any, i: number) => {
            const sev = SEVERITY[a.severity] || SEVERITY.info;
            return (
              <div key={i} className={`rounded-lg border p-2 flex items-start gap-2 ${sev.bg}`}>
                {sev.iconEl}
                <div className="flex-1 min-w-0">
                  <p className="text-[11px] text-gray-700 font-medium leading-snug">{a.message}</p>
                  {a.action && <p className="text-[10px] text-gray-500 mt-0.5 leading-snug">{a.action}</p>}
                  <p className={`text-[9px] mt-0.5 ${sev.time}`}>{a.type} - {timeAgo(a.timestamp)}</p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </WidgetWrapper>
  );
}
