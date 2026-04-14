import CountUp from "react-countup";
import WidgetWrapper from "./WidgetWrapper";

export default function KpiWithBreakdown(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const value = data?.value ?? 0;
  const breakdown = data?.breakdown || {};

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="flex flex-col h-full justify-between">
        <div className="text-center py-2">
          <div className="text-4xl font-bold text-gray-800 leading-none">
            <CountUp end={value} duration={1.2} separator="," />
          </div>
          <p className="text-xs text-gray-400 mt-1">{data?.label}</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {Object.entries(breakdown).map(([key, val]) => (
            <div key={key} className="bg-gray-50 rounded-lg p-2 text-center">
              <div className="text-lg font-bold text-gray-700">
                <CountUp end={val as number} duration={1} />
              </div>
              <div className="text-[10px] text-gray-400 capitalize">{key}</div>
            </div>
          ))}
        </div>
      </div>
    </WidgetWrapper>
  );
}
