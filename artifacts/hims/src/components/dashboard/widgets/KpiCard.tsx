import CountUp from "react-countup";
import { TrendingUp, TrendingDown, Minus } from "lucide-react";
import WidgetWrapper from "./WidgetWrapper";

const COLOR_SCHEMES: Record<string, { bg: string; text: string; icon: string }> = {
  blue: { bg: "bg-blue-50", text: "text-blue-700", icon: "text-blue-400" },
  green: { bg: "bg-green-50", text: "text-green-700", icon: "text-green-400" },
  red: { bg: "bg-red-50", text: "text-red-700", icon: "text-red-400" },
  orange: { bg: "bg-orange-50", text: "text-orange-700", icon: "text-orange-400" },
  purple: { bg: "bg-purple-50", text: "text-purple-700", icon: "text-purple-400" },
  teal: { bg: "bg-teal-50", text: "text-teal-700", icon: "text-teal-400" },
};

export default function KpiCard(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const config = widget?.config || {};
  const scheme = COLOR_SCHEMES[config.color_scheme || "blue"] || COLOR_SCHEMES.blue;
  const value = data?.value ?? 0;
  const trend = parseFloat(data?.trend ?? 0);
  const prefix = config.prefix || data?.prefix || "";
  const suffix = config.suffix || data?.suffix || "";
  const decimals = config.decimal_places ?? 0;
  const format = data?.format || "number";

  const formatValue = (val: number) => {
    if (format === "currency") {
      if (val >= 10000000) return `${(val / 10000000).toFixed(2)} Cr`;
      if (val >= 100000) return `${(val / 100000).toFixed(1)}L`;
      if (val >= 1000) return `${(val / 1000).toFixed(1)}K`;
    }
    return val.toFixed(decimals);
  };

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className={`rounded-lg p-3 h-full flex flex-col justify-between ${scheme.bg}`}>
        <div>
          <div className={`font-bold leading-tight ${scheme.text}`} style={{ fontSize: "clamp(20px, 4vw, 32px)" }}>
            {prefix}
            <CountUp end={parseFloat(String(value))} duration={1.5} decimals={decimals} formattingFn={format === "currency" ? formatValue : undefined} separator="," useEasing />
            {format !== "currency" && suffix}
          </div>
          {data?.trend !== null && data?.trend !== undefined && (
            <div className="flex items-center gap-1 mt-1">
              {trend > 0 ? <TrendingUp size={13} className="text-green-500" /> : trend < 0 ? <TrendingDown size={13} className="text-red-500" /> : <Minus size={13} className="text-gray-400" />}
              <span className={`text-xs font-medium ${trend > 0 ? "text-green-600" : trend < 0 ? "text-red-600" : "text-gray-400"}`}>
                {Math.abs(trend)}% vs yesterday
              </span>
            </div>
          )}
          {data?.count !== undefined && (
            <p className={`text-[11px] mt-1 ${scheme.icon}`}>{data.count} transactions</p>
          )}
        </div>
      </div>
    </WidgetWrapper>
  );
}
