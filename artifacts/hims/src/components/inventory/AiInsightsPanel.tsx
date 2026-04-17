import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";
import {
  Brain,
  Search,
  Send,
  Loader2,
  TrendingUp,
  Shield,
  FileCheck,
  Star,
  Newspaper,
  Pill,
  AlertTriangle,
  Sparkles,
  X,
  Table,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Activity,
  Settings2,
} from "lucide-react";

const API = (import.meta as any).env.VITE_API_URL || "/api";

function authHeaders(json = false) {
  const t = localStorage.getItem("hims_access_token") || "";
  const h: Record<string, string> = { Authorization: `Bearer ${t}` };
  if (json) h["Content-Type"] = "application/json";
  return h;
}

interface AiStatus {
  org_master_enabled: boolean;
  zones: Record<string, boolean>;
}

export default function AiInsightsPanel({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [nlQuery, setNlQuery] = useState("");
  const [nlResult, setNlResult] = useState<any>(null);
  const [nlLoading, setNlLoading] = useState(false);
  const [narrativeResult, setNarrativeResult] = useState<any>(null);
  const [narrativeLoading, setNarrativeLoading] = useState(false);
  const [expandedSection, setExpandedSection] = useState<string | null>("nl_query");

  const fetchStatus = useCallback(async () => {
    try {
      const res = await authFetch(`${API}/inventory/ai/status`, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setStatus(data);
      }
    } catch {} finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const runNlQuery = async () => {
    if (!nlQuery.trim()) return;
    setNlLoading(true);
    setNlResult(null);
    try {
      const res = await authFetch(`${API}/inventory/ai/nl-query`, {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ question: nlQuery }),
      });
      if (res.ok) {
        const data = await res.json();
        const parsed = data.parsed;
        if (parsed && (parsed.results || parsed.sql || parsed.description || parsed.error)) {
          setNlResult(parsed);
        } else if (parsed?.raw_content) {
          setNlResult({ error: parsed.error || "Could not generate SQL", raw_content: parsed.raw_content });
        } else if (data.content) {
          setNlResult({ error: "Could not parse AI response", raw_content: data.content });
        } else {
          setNlResult({ error: "No results returned from AI" });
        }
      } else {
        const err = await res.json();
        setNlResult({ error: err.error || "AI query failed" });
      }
    } catch (e: any) {
      setNlResult({ error: e.message });
    } finally {
      setNlLoading(false);
    }
  };

  const generateNarrative = async () => {
    setNarrativeLoading(true);
    setNarrativeResult(null);
    try {
      const res = await authFetch(`${API}/inventory/ai/daily-narrative`, {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ date: new Date().toLocaleDateString("en-IN") }),
      });
      if (res.ok) {
        const data = await res.json();
        setNarrativeResult(data);
      } else {
        const err = await res.json();
        setNarrativeResult({ error: err.error });
      }
    } catch (e: any) {
      setNarrativeResult({ error: e.message });
    } finally {
      setNarrativeLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-32">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!status?.org_master_enabled) {
    return (
      <div className="rounded-xl border-2 border-dashed border-gray-200 bg-gray-50/50 p-8 text-center">
        <Brain className="h-10 w-10 text-gray-300 mx-auto mb-3" />
        <h3 className="text-sm font-semibold text-gray-500 mb-1">AI Engine is Off</h3>
        <p className="text-xs text-muted-foreground mb-4">
          Enable AI features from the AI Settings tab to unlock intelligent inventory insights
        </p>
        {onOpenSettings && (
          <button
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:text-indigo-800"
          >
            <Settings2 className="h-3.5 w-3.5" />
            Open AI Settings
          </button>
        )}
      </div>
    );
  }

  const enabledZones = Object.entries(status.zones).filter(([_, v]) => v);
  const activeCount = enabledZones.length;

  const sections = [
    { id: "nl_query", label: "Ask Inventory AI", icon: Search, zone: "nl_query" },
    { id: "narrative", label: "Daily Briefing", icon: Newspaper, zone: "daily_narrative" },
  ];

  const toggle = (id: string) => setExpandedSection(expandedSection === id ? null : id);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center">
            <Sparkles className="h-4 w-4 text-white" />
          </div>
          <div>
            <h3 className="text-sm font-semibold">AI Insights</h3>
            <p className="text-[10px] text-muted-foreground">{activeCount} zone{activeCount !== 1 ? "s" : ""} active</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="flex items-center gap-1 text-[10px] text-green-600 font-medium bg-green-50 px-2 py-0.5 rounded-full">
            <Activity className="h-3 w-3" />
            AI Active
          </span>
          {onOpenSettings && (
            <button
              onClick={onOpenSettings}
              className="p-1.5 rounded-md hover:bg-muted transition-colors"
              title="AI Settings"
            >
              <Settings2 className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
          )}
        </div>
      </div>

      {status.zones.nl_query && (
        <div className="rounded-lg border">
          <button
            onClick={() => toggle("nl_query")}
            className="flex items-center justify-between w-full p-3 text-left"
          >
            <div className="flex items-center gap-2">
              <Search className="h-4 w-4 text-indigo-600" />
              <span className="text-sm font-medium">Ask Inventory AI</span>
            </div>
            {expandedSection === "nl_query" ? (
              <ChevronDown className="h-4 w-4 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            )}
          </button>
          {expandedSection === "nl_query" && (
            <div className="border-t p-3 space-y-3">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={nlQuery}
                  onChange={(e) => setNlQuery(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && runNlQuery()}
                  placeholder="e.g., Show items below reorder level"
                  className="flex-1 rounded-md border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  onClick={runNlQuery}
                  disabled={nlLoading || !nlQuery.trim()}
                  className="rounded-md bg-indigo-600 text-white px-3 py-2 text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-1.5"
                >
                  {nlLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  Ask
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[
                  "Show low stock items",
                  "Top 10 vendors by PO count",
                  "Items expiring in 30 days",
                  "Total stock value by category",
                ].map((q) => (
                  <button
                    key={q}
                    onClick={() => { setNlQuery(q); }}
                    className="text-[10px] px-2 py-1 rounded-full border hover:bg-muted transition-colors text-muted-foreground"
                  >
                    {q}
                  </button>
                ))}
              </div>

              {nlResult && (
                <div className="rounded-lg border bg-gray-50 p-3">
                  {nlResult.error ? (
                    <div>
                      <p className="text-sm text-red-600">{nlResult.error}</p>
                      {nlResult.raw_content && (
                        <details className="mt-2">
                          <summary className="text-[10px] text-muted-foreground cursor-pointer">View AI Response</summary>
                          <pre className="text-[10px] bg-gray-100 rounded p-2 mt-1 whitespace-pre-wrap break-words">{nlResult.raw_content}</pre>
                        </details>
                      )}
                    </div>
                  ) : (
                    <>
                      {nlResult.description && (
                        <p className="text-xs text-muted-foreground mb-2">{nlResult.description}</p>
                      )}
                      {nlResult.sql && (
                        <details className="mb-2">
                          <summary className="text-[10px] text-muted-foreground cursor-pointer">View SQL</summary>
                          <pre className="text-[10px] bg-gray-100 rounded p-2 mt-1 overflow-x-auto">{nlResult.sql}</pre>
                        </details>
                      )}
                      {nlResult.results && nlResult.results.length > 0 ? (
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs border-collapse">
                            <thead>
                              <tr className="bg-gray-100">
                                {Object.keys(nlResult.results[0]).map((col) => (
                                  <th key={col} className="text-left px-2 py-1 border-b font-medium">
                                    {col}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {nlResult.results.slice(0, 50).map((row: any, i: number) => (
                                <tr key={i} className="hover:bg-gray-50">
                                  {Object.values(row).map((v: any, j: number) => (
                                    <td key={j} className="px-2 py-1 border-b">
                                      {v === null ? "-" : String(v)}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          <p className="text-[10px] text-muted-foreground mt-1">
                            {nlResult.row_count} row{nlResult.row_count !== 1 ? "s" : ""} returned
                          </p>
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">No results found</p>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {status.zones.daily_narrative && (
        <div className="rounded-lg border">
          <button
            onClick={() => toggle("narrative")}
            className="flex items-center justify-between w-full p-3 text-left"
          >
            <div className="flex items-center gap-2">
              <Newspaper className="h-4 w-4 text-indigo-600" />
              <span className="text-sm font-medium">Daily Briefing</span>
            </div>
            {expandedSection === "narrative" ? (
              <ChevronDown className="h-4 w-4 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            )}
          </button>
          {expandedSection === "narrative" && (
            <div className="border-t p-3 space-y-3">
              <button
                onClick={generateNarrative}
                disabled={narrativeLoading}
                className="rounded-md bg-indigo-600 text-white px-3 py-2 text-xs font-medium hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-1.5"
              >
                {narrativeLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                Generate Morning Briefing
              </button>
              {narrativeResult && (
                <div className="rounded-lg border bg-gray-50 p-3">
                  {narrativeResult.error ? (
                    <p className="text-sm text-red-600">{narrativeResult.error}</p>
                  ) : (
                    <div className="prose prose-sm max-w-none">
                      <p className="text-sm whitespace-pre-wrap">{narrativeResult.content || narrativeResult.parsed || "No narrative generated"}</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[
          { zone: "demand_forecast", icon: TrendingUp, label: "Demand Forecast" },
          { zone: "anomaly_detection", icon: Shield, label: "Anomaly Detect" },
          { zone: "indent_validation", icon: FileCheck, label: "Indent Validate" },
          { zone: "vendor_scoring", icon: Star, label: "Vendor Score" },
          { zone: "drug_interaction", icon: Pill, label: "Drug Interact" },
          { zone: "expiry_risk", icon: AlertTriangle, label: "Expiry Risk" },
        ].map(({ zone, icon: Icon, label }) => {
          const enabled = status.zones[zone];
          return (
            <div
              key={zone}
              className={`rounded-lg border p-3 text-center transition-colors ${
                enabled ? "bg-white" : "bg-gray-50 opacity-50"
              }`}
            >
              <Icon className={`h-5 w-5 mx-auto mb-1 ${enabled ? "text-indigo-600" : "text-gray-300"}`} />
              <p className="text-[10px] font-medium">{label}</p>
              <span
                className={`text-[9px] ${
                  enabled ? "text-green-600" : "text-gray-400"
                }`}
              >
                {enabled ? "Active" : "Off"}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
