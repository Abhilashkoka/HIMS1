import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { Sparkles } from "lucide-react";
import WidgetWrapper from "./WidgetWrapper";
import { format } from "date-fns";

export default function AiForecastCard(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const forecast = data?.forecast ?? 0;
  const range = data?.range || {};
  const rows = data?.rows || [];
  const trend = data?.trend_pct ?? 0;
  const summary = data?.summary || "";

  const fmt = (v: number) => {
    if (v >= 10000000) return `Rs.${(v / 10000000).toFixed(2)}Cr`;
    if (v >= 100000) return `Rs.${(v / 100000).toFixed(1)}L`;
    return `Rs.${v.toLocaleString("en-IN")}`;
  };

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="flex flex-col h-full gap-2">
        <div className="flex items-start justify-between flex-shrink-0">
          <div>
            <div className="text-2xl font-bold text-gray-800">{fmt(forecast)}</div>
            <div className="text-[10px] text-gray-400">Forecast this month</div>
          </div>
          <div className="text-right">
            <div className={`text-sm font-semibold ${trend >= 0 ? "text-green-600" : "text-red-600"}`}>
              {trend >= 0 ? "+" : ""}{trend}%
            </div>
            <div className="text-[10px] text-gray-400">vs last month</div>
          </div>
        </div>
        {range.low && range.high && (
          <div className="flex items-center gap-2 bg-blue-50 rounded-lg px-2 py-1 flex-shrink-0">
            <Sparkles size={10} className="text-blue-500" />
            <span className="text-[10px] text-blue-600">AI range: {fmt(range.low)} - {fmt(range.high)}</span>
          </div>
        )}
        {rows.length > 0 && (
          <div className="flex-1 min-h-[80px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={rows} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="fcast" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#3B82F6" stopOpacity={0.2} />
                    <stop offset="95%" stopColor="#3B82F6" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#F3F4F6" vertical={false} />
                <XAxis
                  dataKey="date"
                  tickFormatter={(v) => { try { return format(new Date(v), "d"); } catch { return v; } }}
                  tick={{ fontSize: 9, fill: "#9CA3AF" }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis hide />
                <Tooltip formatter={(v: any) => [fmt(v), "Revenue"]} contentStyle={{ fontSize: 10 }} />
                <Area type="monotone" dataKey="revenue" stroke="#3B82F6" strokeWidth={1.5} fill="url(#fcast)" strokeDasharray="4 4" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
        {summary && (
          <p className="text-[10px] text-gray-500 leading-relaxed flex-shrink-0 border-t border-gray-100 pt-1">{summary}</p>
        )}
      </div>
    </WidgetWrapper>
  );
}
