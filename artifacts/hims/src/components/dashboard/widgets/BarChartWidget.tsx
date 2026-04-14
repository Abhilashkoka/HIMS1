import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell, Legend } from "recharts";
import WidgetWrapper from "./WidgetWrapper";
import { format } from "date-fns";

const CHART_COLORS = ["#3B82F6", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6", "#06B6D4", "#F97316", "#84CC16"];

const CustomTooltip = ({ active, payload, label, prefix }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white border border-gray-200 rounded-lg shadow-lg p-2 text-xs">
      <p className="font-semibold text-gray-700 mb-1">{label}</p>
      {payload.map((p: any, i: number) => (
        <p key={i} style={{ color: p.color }}>
          {p.name}: {prefix || ""}
          {typeof p.value === "number" ? (p.value >= 100000 ? `${(p.value / 100000).toFixed(1)}L` : p.value.toLocaleString("en-IN")) : p.value}
        </p>
      ))}
    </div>
  );
};

export default function BarChartWidget(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const config = widget?.config || {};
  const rows = data?.rows || [];
  const xKey = data?.x_key || "label";
  const yKey = data?.y_key || "value";
  const prefix = config.prefix || data?.prefix || "";
  const showLegend = config.show_legend ?? false;
  const colorSingle = config.color || "#3B82F6";

  const formatXAxis = (val: any) => {
    if (!val) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(val))) {
      try { return format(new Date(val), "d MMM"); } catch { return val; }
    }
    return String(val).length > 10 ? String(val).slice(0, 9) + "\u2026" : val;
  };

  const formatYAxis = (val: number): string => {
    if (val >= 1000000) return `${(val / 1000000).toFixed(1)}M`;
    if (val >= 100000) return `${(val / 100000).toFixed(1)}L`;
    if (val >= 1000) return `${(val / 1000).toFixed(0)}K`;
    return String(val);
  };

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="w-full h-full min-h-[120px]">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#F3F4F6" vertical={false} />
            <XAxis dataKey={xKey} tickFormatter={formatXAxis} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} />
            <YAxis tickFormatter={formatYAxis} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} width={40} />
            <Tooltip content={<CustomTooltip prefix={prefix} />} />
            {showLegend && <Legend wrapperStyle={{ fontSize: 10 }} />}
            <Bar dataKey={yKey} radius={[4, 4, 0, 0]} maxBarSize={48}>
              {config.multi_color
                ? rows.map((_: any, i: number) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)
                : rows.map((_: any, i: number) => <Cell key={i} fill={colorSingle} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </WidgetWrapper>
  );
}
