import WidgetWrapper from "./WidgetWrapper";

export default function DataTableWidget(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const rows = data?.rows || [];
  const config = widget?.config || {};
  const highlightCol = data?.highlight_column;
  const limit = config.data_limit || 10;

  const columns = rows.length ? Object.keys(rows[0]) : [];

  const formatCell = (col: string, val: any) => {
    if (val === null || val === undefined) return "\u2014";
    const v = String(val);
    if (["amount", "revenue", "total", "outstanding", "amount_60plus"].includes(col) && !isNaN(parseFloat(val))) {
      const n = parseFloat(val);
      if (n >= 100000) return `Rs.${(n / 100000).toFixed(1)}L`;
      if (n >= 1000) return `Rs.${(n / 1000).toFixed(0)}K`;
      return `Rs.${n.toLocaleString("en-IN")}`;
    }
    return v.length > 20 ? v.slice(0, 19) + "\u2026" : v;
  };

  const formatHeader = (col: string) =>
    col.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="overflow-auto h-full">
        <table className="w-full text-[11px] border-collapse">
          <thead>
            <tr className="border-b border-gray-100">
              {columns.map((col) => (
                <th key={col} className="text-left text-[10px] font-semibold text-gray-400 pb-1.5 pr-3 whitespace-nowrap">{formatHeader(col)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((row: any, i: number) => (
              <tr key={i} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                {columns.map((col) => (
                  <td key={col} className={`py-1.5 pr-3 whitespace-nowrap ${col === highlightCol && parseFloat(row[col]) > 0 ? "text-red-600 font-semibold" : "text-gray-700"}`}>
                    {formatCell(col, row[col])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > limit && (
          <p className="text-[10px] text-gray-400 text-center pt-1">+{rows.length - limit} more rows</p>
        )}
      </div>
    </WidgetWrapper>
  );
}
