import { authFetch } from "@/lib/authFetch";
import { useState, useRef } from "react";
import { Sparkles, Send, Loader } from "lucide-react";
import WidgetWrapper from "./WidgetWrapper";
import BarChartWidget from "./BarChartWidget";
import DataTableWidget from "./DataTableWidget";

const API = import.meta.env.VITE_API_URL || "";

const SUGGESTIONS = [
  "OPD revenue last 7 days",
  "Top 5 doctors by revenue",
  "Which TPA has highest rejection rate?",
  "Compare this month vs last month",
  "Current bed occupancy by ward",
  "Low stock medicines today",
];

export default function NlQueryBox(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleQuery = async (q?: string) => {
    const text = q || query;
    if (!text.trim()) return;
    setLoading(true);
    setAiError(null);
    setResult(null);
    try {
      const r = await authFetch(`${API}/api/dashboards/ai/nl-query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: text }),
      });
      if (!r.ok) throw new Error("Failed");
      setResult(await r.json());
      setQuery("");
    } catch {
      setAiError("AI unavailable - try again");
    } finally {
      setLoading(false);
    }
  };

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="flex flex-col h-full gap-2">
        <div className="flex items-center gap-2 bg-gray-50 rounded-xl px-3 py-2 border border-gray-200 focus-within:border-purple-400 flex-shrink-0">
          <Sparkles size={14} className="text-purple-400 flex-shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") handleQuery(); }}
            placeholder="Ask anything about your data..."
            className="flex-1 bg-transparent text-xs outline-none text-gray-700 placeholder-gray-400"
            disabled={loading || isDesignMode}
          />
          <button onClick={() => handleQuery()} disabled={loading || !query.trim() || isDesignMode} className="text-purple-500 hover:text-purple-700 disabled:opacity-40">
            {loading ? <Loader size={14} className="animate-spin" /> : <Send size={14} />}
          </button>
        </div>
        {!result && !loading && (
          <div className="flex flex-wrap gap-1 flex-shrink-0">
            {SUGGESTIONS.slice(0, 4).map((s, i) => (
              <button key={i} onClick={() => handleQuery(s)} disabled={isDesignMode} className="text-[10px] bg-purple-50 text-purple-600 px-2 py-0.5 rounded-full hover:bg-purple-100 transition-colors">
                {s}
              </button>
            ))}
          </div>
        )}
        {result && (
          <div className="flex-1 overflow-y-auto">
            {result.narrative && (
              <p className="text-[11px] text-gray-600 leading-relaxed mb-2 bg-purple-50 rounded-lg px-2 py-1.5">{result.narrative}</p>
            )}
            {result.widget_data?.rows?.length > 0 && (
              <div className="h-32">
                {result.chart_type === "bar" ? (
                  <BarChartWidget widget={{ config: { color: "#8B5CF6" } }} data={{ rows: result.widget_data.rows, x_key: result.widget_data.x_key || "label", y_key: result.widget_data.y_key || "value", format: "bar_chart" }} isLoading={false} />
                ) : (
                  <DataTableWidget widget={{ config: {} }} data={{ rows: result.widget_data.rows, format: "data_table" }} isLoading={false} />
                )}
              </div>
            )}
          </div>
        )}
        {aiError && <p className="text-[10px] text-red-500">{aiError}</p>}
      </div>
    </WidgetWrapper>
  );
}
