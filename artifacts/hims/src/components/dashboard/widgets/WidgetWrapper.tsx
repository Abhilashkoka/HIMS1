import React, { useState, useEffect, useRef, ReactNode } from "react";
import { RefreshCw, AlertTriangle, ExternalLink, MoreVertical, Clock } from "lucide-react";

interface WidgetWrapperProps {
  widget: any;
  data: any;
  isLoading: boolean;
  error?: string | null;
  onRefresh?: () => void;
  onDrillDown?: (route: string) => void;
  isDesignMode?: boolean;
  onConfigClick?: () => void;
  className?: string;
  children?: ReactNode;
}

export default function WidgetWrapper({
  widget,
  data,
  isLoading,
  error,
  onRefresh,
  onDrillDown,
  isDesignMode,
  onConfigClick,
  className = "",
  children,
}: WidgetWrapperProps) {
  const [isAlerted, setIsAlerted] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!widget?.alert_enabled || !widget?.alert_conditions || !data) return;
    const value = data.value ?? data.total ?? 0;
    const alerted = widget.alert_conditions.some((cond: any) => {
      if (cond.operator === ">") return value > cond.threshold;
      if (cond.operator === "<") return value < cond.threshold;
      if (cond.operator === ">=") return value >= cond.threshold;
      if (cond.operator === "<=") return value <= cond.threshold;
      return false;
    });
    setIsAlerted(alerted);
  }, [data, widget?.alert_conditions, widget?.alert_enabled]);

  const config = widget?.config || {};
  const title = config.title || widget?.widget_key || "";
  const subtitle = config.subtitle || "";
  const alertClass = isAlerted
    ? "border-2 border-red-500 shadow-red-100 shadow-lg"
    : "border border-gray-200";

  if (isLoading) {
    return (
      <div className={`bg-white rounded-xl p-4 h-full ${alertClass} ${className} animate-pulse`}>
        <div className="h-4 bg-gray-200 rounded w-3/4 mb-3" />
        <div className="h-3 bg-gray-100 rounded w-1/2 mb-6" />
        <div className="h-24 bg-gray-100 rounded" />
      </div>
    );
  }

  if (error) {
    return (
      <div className={`bg-white rounded-xl p-4 h-full border border-gray-200 ${className}`}>
        <p className="text-xs font-semibold text-gray-500 mb-2">{title}</p>
        <div className="flex flex-col items-center justify-center h-3/4 gap-2">
          <AlertTriangle className="text-amber-400" size={28} />
          <p className="text-xs text-gray-400 text-center">Data unavailable</p>
          {onRefresh && (
            <button onClick={onRefresh} className="text-xs text-blue-500 hover:underline">
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={wrapperRef}
      className={`bg-white rounded-xl flex flex-col h-full overflow-hidden transition-all duration-200 ${alertClass} ${isDesignMode ? "cursor-move hover:ring-2 hover:ring-blue-400" : ""} ${widget?.drill_down_enabled && !isDesignMode ? "cursor-pointer" : ""} ${className}`}
      onClick={() => {
        if (widget?.drill_down_enabled && !isDesignMode && onDrillDown) {
          onDrillDown(widget.drill_down_target);
        }
        if (isDesignMode && onConfigClick) {
          onConfigClick();
        }
      }}
    >
      <div className="flex items-start justify-between px-4 pt-3 pb-1 flex-shrink-0">
        <div className="flex-1 min-w-0">
          <h3
            className="text-xs font-semibold text-gray-600 truncate"
            style={{ fontSize: config.custom_title_font_size || 12 }}
          >
            {title}
          </h3>
          {subtitle && (
            <p className="text-[10px] text-gray-400 truncate mt-0.5">{subtitle}</p>
          )}
        </div>
        <div className="flex items-center gap-1 flex-shrink-0 ml-2">
          {isAlerted && (
            <span className="flex items-center gap-1 bg-red-50 text-red-600 text-[10px] px-1.5 py-0.5 rounded-full font-medium">
              <AlertTriangle size={10} />
              Alert
            </span>
          )}
          {!isDesignMode && onRefresh && (
            <button
              onClick={(e) => { e.stopPropagation(); onRefresh(); }}
              className="text-gray-300 hover:text-gray-500 transition-colors"
              title="Refresh widget"
            >
              <RefreshCw size={12} />
            </button>
          )}
          {widget?.drill_down_enabled && !isDesignMode && (
            <ExternalLink size={12} className="text-gray-300" />
          )}
          {isDesignMode && (
            <button
              onClick={(e) => { e.stopPropagation(); onConfigClick?.(); }}
              className="text-gray-300 hover:text-blue-500"
            >
              <MoreVertical size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-hidden px-4 pb-3">{children}</div>

      {data?.generated_at && !isDesignMode && (
        <div className="px-4 pb-1.5 flex items-center gap-1 flex-shrink-0">
          <Clock size={9} className="text-gray-300" />
          <span className="text-[9px] text-gray-300">
            {new Date(data.generated_at).toLocaleTimeString("en-IN", {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        </div>
      )}
    </div>
  );
}
