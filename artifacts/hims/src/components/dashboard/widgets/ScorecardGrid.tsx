import WidgetWrapper from "./WidgetWrapper";

const COLOR_MAP: Record<string, string> = {
  blue: "bg-blue-50 text-blue-700",
  green: "bg-green-50 text-green-700",
  red: "bg-red-50 text-red-700",
  orange: "bg-orange-50 text-orange-700",
  purple: "bg-purple-50 text-purple-700",
};

export default function ScorecardGrid(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const kpis = data?.kpis || [];

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="grid grid-cols-2 gap-2 h-full">
        {kpis.map((kpi: any, i: number) => (
          <div key={i} className={`rounded-lg p-2 flex flex-col justify-between ${COLOR_MAP[kpi.color] || COLOR_MAP.blue}`}>
            <div>
              <div className="text-lg font-bold leading-none">{kpi.value}</div>
              <div className="text-[10px] opacity-70 mt-0.5 leading-tight">{kpi.label}</div>
            </div>
          </div>
        ))}
      </div>
    </WidgetWrapper>
  );
}
