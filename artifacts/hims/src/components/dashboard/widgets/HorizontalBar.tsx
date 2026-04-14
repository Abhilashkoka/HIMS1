import WidgetWrapper from "./WidgetWrapper";

export default function HorizontalBar(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const rows = data?.rows || [];
  const yKey = data?.y_key || "value";
  const xKey = data?.x_key || "name";

  const maxVal = rows.reduce((m: number, r: any) => {
    const v = parseFloat(r[yKey] || r.occupied || r.value || r.revenue || r.attendance_pct || 0);
    return Math.max(m, v);
  }, 0);

  const isOccupancy = rows.some((r: any) => r.total_beds !== undefined || r.total !== undefined);

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="space-y-2 overflow-y-auto h-full">
        {rows.map((row: any, i: number) => {
          const label = row[xKey] || row.ward_name || row.name || row.label || row.doctor_name || row.department || row.category;
          let val: number;
          let pct: number;
          let displayText: string;

          if (isOccupancy) {
            const occ = parseInt(row.occupied || row.value || 0);
            const total = parseInt(row.total_beds || row.total || 100);
            pct = total > 0 ? Math.round((occ / total) * 100) : 0;
            displayText = `${occ}/${total} (${pct}%)`;
          } else {
            val = parseFloat(row[yKey] || row.value || row.revenue || row.attendance_pct || 0);
            pct = maxVal > 0 ? Math.round((val / maxVal) * 100) : 0;
            if (val >= 100000) {
              displayText = `Rs.${(val / 100000).toFixed(1)}L`;
            } else if (val >= 1000) {
              displayText = `Rs.${(val / 1000).toFixed(0)}K`;
            } else {
              displayText = String(val);
            }
            if (row.attendance_pct !== undefined) displayText = `${val}%`;
          }

          const barColor = isOccupancy
            ? (pct >= 95 ? "#EF4444" : pct >= 80 ? "#F59E0B" : "#10B981")
            : "#3B82F6";

          return (
            <div key={i}>
              <div className="flex justify-between items-center mb-0.5">
                <span className="text-[11px] text-gray-600 font-medium truncate max-w-[140px]">{label}</span>
                <span className="text-[10px] text-gray-500 font-semibold">{displayText}</span>
              </div>
              <div className="w-full bg-gray-100 rounded-full h-1.5">
                <div className="h-1.5 rounded-full transition-all duration-700" style={{ width: `${Math.min(pct, 100)}%`, backgroundColor: barColor }} />
              </div>
            </div>
          );
        })}
      </div>
    </WidgetWrapper>
  );
}
