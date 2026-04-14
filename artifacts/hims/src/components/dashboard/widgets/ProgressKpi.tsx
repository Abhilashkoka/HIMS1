import CountUp from "react-countup";
import WidgetWrapper from "./WidgetWrapper";

export default function ProgressKpi(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const pct = data?.completion_pct ?? 0;
  const total = data?.total ?? 0;
  const resulted = data?.resulted ?? 0;
  const pending = data?.pending ?? 0;
  const avgTat = data?.avg_tat ?? 0;

  const barColor = pct >= 90 ? "#10B981" : pct >= 70 ? "#F59E0B" : "#EF4444";

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="flex flex-col justify-between h-full">
        <div>
          <div className="flex justify-between items-center mb-1">
            <span className="text-xs text-gray-500">Completion</span>
            <span className="text-sm font-bold" style={{ color: barColor }}>{pct}%</span>
          </div>
          <div className="w-full bg-gray-100 rounded-full h-2.5">
            <div className="h-2.5 rounded-full transition-all duration-1000" style={{ width: `${pct}%`, backgroundColor: barColor }} />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 mt-2">
          <div className="text-center bg-blue-50 rounded-lg py-1.5">
            <div className="text-base font-bold text-blue-700"><CountUp end={total} duration={1} /></div>
            <div className="text-[10px] text-blue-400">Total</div>
          </div>
          <div className="text-center bg-green-50 rounded-lg py-1.5">
            <div className="text-base font-bold text-green-700"><CountUp end={resulted} duration={1} /></div>
            <div className="text-[10px] text-green-400">Done</div>
          </div>
          <div className="text-center bg-orange-50 rounded-lg py-1.5">
            <div className="text-base font-bold text-orange-700"><CountUp end={pending} duration={1} /></div>
            <div className="text-[10px] text-orange-400">Pending</div>
          </div>
        </div>
        {avgTat > 0 && (
          <div className="mt-2 flex items-center justify-between bg-gray-50 rounded-lg px-3 py-1.5">
            <span className="text-[11px] text-gray-500">Avg TAT</span>
            <span className={`text-sm font-bold ${avgTat > 120 ? "text-red-600" : avgTat > 60 ? "text-amber-600" : "text-green-600"}`}>{avgTat} min</span>
          </div>
        )}
      </div>
    </WidgetWrapper>
  );
}
