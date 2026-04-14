import { Suspense, lazy, ComponentType } from "react";
import RealtimeIndicator from "./widgets/RealtimeIndicator";

const KpiCard = lazy(() => import("./widgets/KpiCard"));
const KpiWithBreakdown = lazy(() => import("./widgets/KpiWithBreakdown"));
const ScorecardGrid = lazy(() => import("./widgets/ScorecardGrid"));
const BarChartWidget = lazy(() => import("./widgets/BarChartWidget"));
const LineChartWidget = lazy(() => import("./widgets/LineChartWidget"));
const GaugeWidget = lazy(() => import("./widgets/GaugeWidget"));
const DonutWithTable = lazy(() => import("./widgets/DonutWithTable"));
const DataTableWidget = lazy(() => import("./widgets/DataTableWidget"));
const AlertTableWidget = lazy(() => import("./widgets/AlertTableWidget"));
const ProgressKpi = lazy(() => import("./widgets/ProgressKpi"));
const HorizontalBar = lazy(() => import("./widgets/HorizontalBar"));
const AnomalyFeed = lazy(() => import("./widgets/AnomalyFeed"));
const AiNarrativeCard = lazy(() => import("./widgets/AiNarrativeCard"));
const AiForecastCard = lazy(() => import("./widgets/AiForecastCard"));
const NlQueryBox = lazy(() => import("./widgets/NlQueryBox"));

const FORMAT_MAP: Record<string, ComponentType<any>> = {
  currency: KpiCard,
  number: KpiCard,
  kpi_with_breakdown: KpiWithBreakdown,
  kpi_multi: KpiWithBreakdown,
  scorecard_grid: ScorecardGrid,
  bar_chart: BarChartWidget,
  line_chart: LineChartWidget,
  area_chart: LineChartWidget,
  pie_chart: DonutWithTable,
  donut_with_table: DonutWithTable,
  gauge: GaugeWidget,
  gauge_with_breakdown: GaugeWidget,
  data_table: DataTableWidget,
  table: DataTableWidget,
  alert_table: AlertTableWidget,
  alert_list: AlertTableWidget,
  progress_kpi: ProgressKpi,
  horizontal_bar: HorizontalBar,
  stacked_bar: BarChartWidget,
  ai_narrative: AiNarrativeCard,
  narrative: AiNarrativeCard,
  ai_forecast: AiForecastCard,
  nl_query: NlQueryBox,
  anomaly_feed: AnomalyFeed,
};

interface WidgetRendererProps {
  widget: any;
  data: any;
  isLoading: boolean;
  error?: string | null;
  onRefresh?: () => void;
  onDrillDown?: (route: string) => void;
  isDesignMode?: boolean;
  onConfigClick?: () => void;
}

export default function WidgetRenderer({
  widget,
  data,
  isLoading,
  error,
  onRefresh,
  onDrillDown,
  isDesignMode = false,
  onConfigClick,
}: WidgetRendererProps) {
  if (!data && !isLoading && !error) return null;

  const format = data?.format || "number";
  const Component = FORMAT_MAP[format] || KpiCard;

  const hasTier = data?.tier && !isDesignMode;

  return (
    <div className="relative h-full w-full">
      <Suspense fallback={<div className="h-full w-full animate-pulse bg-gray-100 rounded-xl" />}>
        <Component
          widget={widget}
          data={data}
          isLoading={isLoading}
          error={error}
          onRefresh={onRefresh}
          onDrillDown={onDrillDown}
          isDesignMode={isDesignMode}
          onConfigClick={onConfigClick}
        />
      </Suspense>
      {hasTier && (
        <div className="absolute bottom-1 right-2">
          <RealtimeIndicator
            tier={data.tier}
            isLive={data.isLive}
            urgency={data.urgency}
            lastUpdated={data.generated_at || data.lastUpdated}
          />
        </div>
      )}
    </div>
  );
}
