import { PieChart, Pie, Cell } from "recharts";
import WidgetWrapper from "./WidgetWrapper";

export default function GaugeWidget(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const config = widget?.config || {};
  const value = data?.value ?? 0;
  const suffix = config.suffix || data?.suffix || "%";
  const thresholds = config.thresholds || data?.thresholds || { warning: 70, critical: 90 };
  const occupied = data?.occupied ?? 0;
  const total = data?.total ?? 0;
  const available = data?.available ?? 0;

  const gaugeColor = value >= thresholds.critical ? "#EF4444" : value >= thresholds.warning ? "#F59E0B" : "#10B981";
  const gaugeData = [{ value }, { value: 100 - value }];

  const status = value >= thresholds.critical
    ? { text: "Critical", color: "#EF4444" }
    : value >= thresholds.warning
    ? { text: "High", color: "#F59E0B" }
    : { text: "Normal", color: "#10B981" };

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="flex flex-col items-center justify-center h-full">
        <div className="relative">
          <PieChart width={160} height={90}>
            <Pie data={gaugeData} startAngle={180} endAngle={0} innerRadius={55} outerRadius={75} dataKey="value" strokeWidth={0}>
              <Cell fill={gaugeColor} />
              <Cell fill="#F3F4F6" />
            </Pie>
          </PieChart>
          <div className="absolute inset-0 flex flex-col items-center justify-end pb-1">
            <span className="text-2xl font-bold text-gray-800 leading-none">{value}{suffix}</span>
            <span className="text-[10px] font-medium" style={{ color: status.color }}>{status.text}</span>
          </div>
        </div>
        {total > 0 && (
          <div className="flex gap-4 mt-1">
            <div className="text-center">
              <div className="text-sm font-bold text-gray-700">{occupied}</div>
              <div className="text-[10px] text-gray-400">Occupied</div>
            </div>
            <div className="text-center">
              <div className="text-sm font-bold text-green-600">{available}</div>
              <div className="text-[10px] text-gray-400">Free</div>
            </div>
            <div className="text-center">
              <div className="text-sm font-bold text-gray-500">{total}</div>
              <div className="text-[10px] text-gray-400">Total</div>
            </div>
          </div>
        )}
      </div>
    </WidgetWrapper>
  );
}
