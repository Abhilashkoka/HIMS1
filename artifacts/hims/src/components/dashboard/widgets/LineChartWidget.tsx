import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from "recharts";
import WidgetWrapper from "./WidgetWrapper";
import { format } from "date-fns";

export default function LineChartWidget(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const config = widget?.config || {};
  const rows = data?.rows || [];
  const xKey = data?.x_key || "date";
  const yKey = data?.y_key || "value";
  const lineColor = config.color || "#3B82F6";

  const formatX = (val: any) => {
    if (/^\d{4}-\d{2}-\d{2}/.test(String(val))) {
      try { return format(new Date(val), "d MMM"); } catch { return val; }
    }
    return val;
  };

  const formatY = (val: number): string => {
    if (val >= 100000) return `${(val / 100000).toFixed(1)}L`;
    if (val >= 1000) return `${(val / 1000).toFixed(0)}K`;
    return String(val);
  };

  const avg = rows.length ? rows.reduce((s: number, r: any) => s + parseFloat(r[yKey] || 0), 0) / rows.length : 0;

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="w-full h-full min-h-[100px]">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#F3F4F6" vertical={false} />
            <XAxis dataKey={xKey} tickFormatter={formatX} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} />
            <YAxis tickFormatter={formatY} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} width={40} />
            <Tooltip
              formatter={(val: any) => [val >= 100000 ? `Rs.${(val / 100000).toFixed(1)}L` : Number(val).toLocaleString("en-IN"), data?.label || yKey]}
              labelFormatter={formatX}
              contentStyle={{ fontSize: 11, border: "1px solid #E5E7EB", borderRadius: 8 }}
            />
            {config.show_average && (
              <ReferenceLine y={avg} stroke="#9CA3AF" strokeDasharray="4 4" label={{ value: "Avg", fontSize: 9, fill: "#9CA3AF" }} />
            )}
            <Line type="monotone" dataKey={yKey} stroke={lineColor} strokeWidth={2} dot={{ r: 3, fill: lineColor }} activeDot={{ r: 5 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </WidgetWrapper>
  );
}
