import { AlertCircle, AlertTriangle, Info } from "lucide-react";
import WidgetWrapper from "./WidgetWrapper";

const LEVEL_CONFIG: Record<string, { bg: string; text: string; border: string; iconEl: any; badge: string }> = {
  critical: { bg: "bg-red-50", text: "text-red-700", border: "border-red-200", iconEl: <AlertCircle size={12} className="text-red-500" />, badge: "bg-red-100 text-red-700" },
  high: { bg: "bg-orange-50", text: "text-orange-700", border: "border-orange-200", iconEl: <AlertTriangle size={12} className="text-orange-500" />, badge: "bg-orange-100 text-orange-700" },
  medium: { bg: "bg-yellow-50", text: "text-yellow-700", border: "border-yellow-200", iconEl: <Info size={12} className="text-yellow-500" />, badge: "bg-yellow-100 text-yellow-700" },
  low: { bg: "bg-gray-50", text: "text-gray-600", border: "border-gray-200", iconEl: <Info size={12} className="text-gray-400" />, badge: "bg-gray-100 text-gray-600" },
};

export default function AlertTableWidget(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const rows = data?.rows || [];
  const alertCol = data?.alert_column || "alert_level";

  if (rows.length === 0) {
    return (
      <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
        <div className="flex items-center justify-center h-full">
          <p className="text-xs text-gray-400">No active alerts</p>
        </div>
      </WidgetWrapper>
    );
  }

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="overflow-y-auto h-full space-y-1.5">
        {rows.map((row: any, i: number) => {
          const level = (row[alertCol] || "medium").toLowerCase();
          const lvl = LEVEL_CONFIG[level] || LEVEL_CONFIG.medium;
          return (
            <div key={i} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 border ${lvl.bg} ${lvl.border}`}>
              <div className="flex-shrink-0">{lvl.iconEl}</div>
              <div className="flex-1 min-w-0">
                <p className={`text-[11px] font-medium truncate ${lvl.text}`}>{row.patient_name || row.name || row.description}</p>
                <p className="text-[10px] text-gray-400 truncate">{[row.ward_name, row.bed_number].filter(Boolean).join(" - ")}</p>
              </div>
              {row.mews_score !== undefined && (
                <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${lvl.badge} flex-shrink-0`}>{row.mews_score}</span>
              )}
            </div>
          );
        })}
      </div>
    </WidgetWrapper>
  );
}
