import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from "recharts";
import WidgetWrapper from "./WidgetWrapper";

const COLORS = ["#3B82F6", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6", "#06B6D4"];
const LABELS: Record<string, string> = {
  cash: "Cash", upi: "UPI", card: "Card", cheque: "Cheque", neft: "NEFT",
  tpa_cashless: "TPA", corporate_credit: "Corporate", govt_scheme: "Govt",
  opd: "OPD", ipd: "IPD", lab: "Lab", pharmacy: "Pharmacy", radiology: "Radiology",
};

const fmt = (val: number | string, isCurrency = true) => {
  const n = parseFloat(String(val));
  if (isNaN(n)) return String(val);
  if (!isCurrency) return n.toLocaleString("en-IN");
  if (n >= 100000) return `Rs.${(n / 100000).toFixed(1)}L`;
  if (n >= 1000) return `Rs.${(n / 1000).toFixed(0)}K`;
  return `Rs.${n.toLocaleString("en-IN")}`;
};

export default function DonutWithTable(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const rows = data?.rows || [];
  const yKey = data?.y_key || "value";
  const xKey = data?.x_key || "name";

  const pieData = rows.map((r: any) => ({
    name: LABELS[r.payment_mode] || LABELS[r[xKey]] || r.payment_mode || r[xKey] || r.name || r.department,
    value: parseFloat(r.amount || r[yKey] || r.value || r.patients || 0),
  }));

  const total = data?.total ?? pieData.reduce((s: number, p: any) => s + p.value, 0);
  const isCurrency = rows.some((r: any) => r.amount !== undefined || r.revenue !== undefined);

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="flex gap-3 h-full items-center">
        <div className="flex-shrink-0 relative">
          <PieChart width={90} height={90}>
            <Pie data={pieData} innerRadius={28} outerRadius={42} dataKey="value" strokeWidth={2} stroke="#fff">
              {pieData.map((_: any, i: number) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
            </Pie>
            <Tooltip formatter={(val: any) => isCurrency ? fmt(val) : val.toLocaleString("en-IN")} contentStyle={{ fontSize: 10 }} />
          </PieChart>
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="text-[10px] font-bold text-gray-600">{isCurrency ? fmt(total) : total}</span>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto max-h-full">
          {pieData.slice(0, 6).map((p: any, i: number) => {
            const pct = total > 0 ? Math.round((p.value / total) * 100) : 0;
            return (
              <div key={i} className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: COLORS[i % COLORS.length] }} />
                  <span className="text-[11px] text-gray-600 truncate">{p.name}</span>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-[11px] font-semibold text-gray-700">{isCurrency ? fmt(p.value) : p.value}</span>
                  <span className="text-[10px] text-gray-400 w-7 text-right">{pct}%</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </WidgetWrapper>
  );
}
