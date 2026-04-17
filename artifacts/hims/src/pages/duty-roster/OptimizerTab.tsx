import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

interface RunHistory {
  id: number;
  solver_selected: string;
  solver_selection_reason: string;
  duration_ms: number;
  solution_found: boolean;
  is_optimal: boolean;
  is_feasible: boolean;
  hard_score: number;
  soft_score: number;
  staff_count: number;
  departments_count: number;
  red_conflicts_in_solution: number;
  amber_warnings_in_solution: number;
  estimated_roster_cost: number;
  estimated_ot_cost: number;
  run_at: string;
  triggered_by_name: string;
}

interface SolverConfig {
  solver_override: string;
  quality_vs_speed: string;
  ortools_time_limit_seconds: number;
  pulp_time_limit_seconds: number;
  optaplanner_time_limit_seconds: number;
  last_solver_used: string;
  last_run_at: string;
  last_run_duration_ms: number;
  last_solution_quality_score: number;
}

export default function OptimizerTab() {
  const [view, setView] = useState<"dashboard" | "config" | "history" | "run">("dashboard");
  const [health, setHealth] = useState<any>(null);
  const [config, setConfig] = useState<SolverConfig | null>(null);
  const [history, setHistory] = useState<RunHistory[]>([]);
  const [periods, setPeriods] = useState<any[]>([]);
  const [selectedPeriod, setSelectedPeriod] = useState("");
  const [solverOverride, setSolverOverride] = useState("auto");
  const [running, setRunning] = useState(false);
  const [lastResult, setLastResult] = useState<any>(null);
  const [editConfig, setEditConfig] = useState<any>({});

  useEffect(() => { loadAll(); }, []);

  async function loadAll() {
    try {
      const [hRes, cRes, histRes, pRes] = await Promise.all([
        authFetch(`${API}/api/roster/optimizer/health`, { headers: headers() }),
        authFetch(`${API}/api/roster/optimizer/config`, { headers: headers() }),
        authFetch(`${API}/api/roster/optimizer/history`, { headers: headers() }),
        authFetch(`${API}/api/roster/periods`, { headers: headers() })
      ]);
      setHealth(await hRes.json());
      const c = await cRes.json();
      setConfig(c);
      setEditConfig(c || {});
      setHistory(await histRes.json());
      const pData = await pRes.json();
      setPeriods(Array.isArray(pData) ? pData : []);
    } catch {}
  }

  async function runOptimizer() {
    if (!selectedPeriod) return;
    setRunning(true);
    setLastResult(null);
    try {
      const res = await authFetch(`${API}/api/roster/optimizer/solve`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          period_id: parseInt(selectedPeriod),
          solver_override: solverOverride !== "auto" ? solverOverride : undefined
        })
      });
      const data = await res.json();
      setLastResult(data);
      loadAll();
    } catch (e: any) {
      setLastResult({ error: e.message });
    }
    setRunning(false);
  }

  async function saveConfig() {
    try {
      await authFetch(`${API}/api/roster/optimizer/config`, {
        method: "PUT", headers: headers(),
        body: JSON.stringify(editConfig)
      });
      loadAll();
    } catch {}
  }

  const solverLabel: Record<string, string> = {
    pulp: "PuLP (MILP)", ortools: "OR-Tools (CP-SAT)", optaplanner: "OptaPlanner (Metaheuristic)"
  };

  return (
    <div className="space-y-6">
      <div className="flex gap-2 border-b pb-2">
        {(["dashboard", "run", "config", "history"] as const).map(v => (
          <button key={v} onClick={() => setView(v)}
            className={`px-3 py-1.5 text-sm rounded-t ${view === v ? "bg-white border border-b-0 font-medium" : "text-gray-500 hover:text-gray-800"}`}>
            {v === "dashboard" ? "Engine Status" : v === "run" ? "Run Optimizer" : v === "config" ? "Configuration" : "Run History"}
          </button>
        ))}
      </div>

      {view === "dashboard" && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-4">
            <div className="border rounded p-4">
              <div className="text-xs text-gray-500 uppercase mb-1">Service Status</div>
              <div className={`text-lg font-semibold ${health?.status === "healthy" ? "text-green-700" : "text-red-700"}`}>
                {health?.status === "healthy" ? "Online" : "Unavailable"}
              </div>
            </div>
            <div className="border rounded p-4">
              <div className="text-xs text-gray-500 uppercase mb-1">Last Solver Used</div>
              <div className="text-lg font-semibold">{config?.last_solver_used || "None"}</div>
              {config?.last_run_at && <div className="text-xs text-gray-400">{new Date(config.last_run_at).toLocaleString()}</div>}
            </div>
            <div className="border rounded p-4">
              <div className="text-xs text-gray-500 uppercase mb-1">Last Quality Score</div>
              <div className="text-lg font-semibold">{config?.last_solution_quality_score ?? "N/A"}%</div>
              {config?.last_run_duration_ms && <div className="text-xs text-gray-400">{(config.last_run_duration_ms / 1000).toFixed(1)}s</div>}
            </div>
          </div>

          <div className="border rounded p-4">
            <h3 className="font-medium mb-3">Available Solvers</h3>
            <div className="grid grid-cols-3 gap-4">
              {health?.solver_capabilities && Object.entries(health.solver_capabilities).map(([key, val]: [string, any]) => (
                <div key={key} className="border rounded p-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-medium text-sm">{solverLabel[key] || key}</span>
                    <span className={`text-xs px-2 py-0.5 rounded ${val.available ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                      {val.available ? "Available" : "Not Installed"}
                    </span>
                  </div>
                  <div className="text-xs text-gray-500 space-y-1">
                    <div>Max staff: {val.max_staff_recommended}</div>
                    <div>Avg time: {val.avg_solve_time}</div>
                    <div>Type: {val.solution_type}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="border rounded p-4">
            <h3 className="font-medium mb-3">Recent Runs</h3>
            {history.length === 0 ? <p className="text-sm text-gray-500">No optimization runs yet</p> : (
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-gray-500">
                  <th className="pb-2">Date</th><th className="pb-2">Solver</th><th className="pb-2">Staff</th>
                  <th className="pb-2">Duration</th><th className="pb-2">Quality</th><th className="pb-2">Conflicts</th>
                </tr></thead>
                <tbody>
                  {history.slice(0, 5).map(r => (
                    <tr key={r.id} className="border-b">
                      <td className="py-2">{new Date(r.run_at).toLocaleDateString()}</td>
                      <td>{r.solver_selected}</td>
                      <td>{r.staff_count}</td>
                      <td>{(r.duration_ms / 1000).toFixed(1)}s</td>
                      <td>{r.is_feasible ? (r.is_optimal ? "Optimal" : "Feasible") : "Infeasible"}</td>
                      <td>
                        {r.red_conflicts_in_solution > 0 && <span className="text-red-600 mr-1">{r.red_conflicts_in_solution} red</span>}
                        {r.amber_warnings_in_solution > 0 && <span className="text-amber-600">{r.amber_warnings_in_solution} amber</span>}
                        {r.red_conflicts_in_solution === 0 && r.amber_warnings_in_solution === 0 && <span className="text-green-600">Clean</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {view === "run" && (
        <div className="space-y-4">
          <div className="border rounded p-4">
            <h3 className="font-medium mb-3">Run Roster Optimization</h3>
            <div className="grid grid-cols-2 gap-4 mb-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Roster Period</label>
                <select value={selectedPeriod} onChange={e => setSelectedPeriod(e.target.value)}
                  className="w-full border rounded px-3 py-2 text-sm">
                  <option value="">Select period...</option>
                  {periods.map((p: any) => (
                    <option key={p.id} value={p.id}>{p.period_name || `${p.start_date} to ${p.end_date}`}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Solver</label>
                <select value={solverOverride} onChange={e => setSolverOverride(e.target.value)}
                  className="w-full border rounded px-3 py-2 text-sm">
                  <option value="auto">Auto-select (recommended)</option>
                  <option value="pulp">PuLP (small hospital)</option>
                  <option value="ortools">OR-Tools (mid-large)</option>
                  <option value="optaplanner">OptaPlanner (enterprise)</option>
                </select>
              </div>
            </div>
            <button onClick={runOptimizer} disabled={running || !selectedPeriod}
              className="px-4 py-2 bg-black text-white text-sm rounded disabled:opacity-50">
              {running ? "Optimizing..." : "Run Optimization"}
            </button>
          </div>

          {lastResult && !lastResult.error && (
            <div className="border rounded p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-medium">Optimization Result</h3>
                <span className={`px-2 py-0.5 text-xs rounded ${lastResult.status === "OPTIMAL" ? "bg-green-100 text-green-700" : lastResult.status === "FEASIBLE" ? "bg-blue-100 text-blue-700" : "bg-red-100 text-red-700"}`}>
                  {lastResult.status}
                </span>
              </div>

              <div className="grid grid-cols-4 gap-3">
                <div className="bg-gray-50 rounded p-3">
                  <div className="text-xs text-gray-500">Solver</div>
                  <div className="font-medium text-sm">{solverLabel[lastResult.solver_used] || lastResult.solver_used}</div>
                </div>
                <div className="bg-gray-50 rounded p-3">
                  <div className="text-xs text-gray-500">Solve Time</div>
                  <div className="font-medium text-sm">{(lastResult.duration_ms / 1000).toFixed(1)}s</div>
                </div>
                <div className="bg-gray-50 rounded p-3">
                  <div className="text-xs text-gray-500">Quality</div>
                  <div className="font-medium text-sm">{lastResult.scores?.solution_quality_percent}%</div>
                </div>
                <div className="bg-gray-50 rounded p-3">
                  <div className="text-xs text-gray-500">Assignments</div>
                  <div className="font-medium text-sm">{lastResult.statistics?.total_assignments || 0}</div>
                </div>
              </div>

              <div className="text-sm text-gray-600">{lastResult.solver_selection_reason}</div>

              <div className="grid grid-cols-3 gap-3">
                <div className="border rounded p-3">
                  <div className="text-xs text-gray-500">Hard Score</div>
                  <div className={`font-medium ${lastResult.scores?.hard_score === 0 ? "text-green-700" : "text-red-700"}`}>
                    {lastResult.scores?.hard_score} {lastResult.scores?.hard_score === 0 ? "(No violations)" : "(Violations found)"}
                  </div>
                </div>
                <div className="border rounded p-3">
                  <div className="text-xs text-gray-500">Fairness Index</div>
                  <div className="font-medium">{lastResult.statistics?.fairness_index}%</div>
                </div>
                <div className="border rounded p-3">
                  <div className="text-xs text-gray-500">Preference Fulfillment</div>
                  <div className="font-medium">{lastResult.statistics?.preference_fulfillment_percent}%</div>
                </div>
              </div>

              {lastResult.statistics && (
                <div className="grid grid-cols-4 gap-3 text-sm">
                  <div><span className="text-gray-500">Night Shift Std Dev:</span> {lastResult.statistics.night_shift_std_deviation}</div>
                  <div><span className="text-gray-500">Weekend Std Dev:</span> {lastResult.statistics.weekend_shift_std_deviation}</div>
                  <div><span className="text-gray-500">OT Shifts:</span> {lastResult.statistics.ot_shifts}</div>
                  <div><span className="text-gray-500">Cross-Branch:</span> {lastResult.statistics.cross_branch_assignments}</div>
                </div>
              )}

              {lastResult.conflicts?.length > 0 && (
                <div>
                  <h4 className="font-medium text-sm mb-2">Conflicts ({lastResult.conflicts.length})</h4>
                  <div className="max-h-48 overflow-y-auto space-y-1">
                    {lastResult.conflicts.slice(0, 20).map((c: any, i: number) => (
                      <div key={i} className={`text-xs p-2 rounded ${c.severity === "red" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"}`}>
                        <span className="font-medium">{c.type}</span>: {c.description}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {lastResult?.error && (
            <div className="border border-red-200 bg-red-50 rounded p-3 text-sm text-red-700">{lastResult.error}</div>
          )}
        </div>
      )}

      {view === "config" && (
        <div className="space-y-4">
          <div className="border rounded p-4">
            <h3 className="font-medium mb-4">Optimization Engine Configuration</h3>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Solver Override</label>
                <select value={editConfig.solver_override || "auto"}
                  onChange={e => setEditConfig({ ...editConfig, solver_override: e.target.value })}
                  className="w-full border rounded px-3 py-2 text-sm">
                  <option value="auto">Auto-select</option>
                  <option value="pulp">PuLP</option>
                  <option value="ortools">OR-Tools</option>
                  <option value="optaplanner">OptaPlanner</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Quality vs Speed</label>
                <select value={editConfig.quality_vs_speed || "balanced"}
                  onChange={e => setEditConfig({ ...editConfig, quality_vs_speed: e.target.value })}
                  className="w-full border rounded px-3 py-2 text-sm">
                  <option value="fast">Fast (30s)</option>
                  <option value="balanced">Balanced (60s)</option>
                  <option value="quality">Quality (120s)</option>
                  <option value="exhaustive">Exhaustive (300s)</option>
                </select>
              </div>
            </div>

            <h4 className="font-medium mt-6 mb-3 text-sm">Solver-Specific Settings</h4>
            <div className="grid grid-cols-3 gap-4">
              <div className="border rounded p-3">
                <div className="text-sm font-medium mb-2">PuLP</div>
                <label className="block text-xs text-gray-500 mb-1">Time Limit (s)</label>
                <input type="number" value={editConfig.pulp_time_limit_seconds || 60}
                  onChange={e => setEditConfig({ ...editConfig, pulp_time_limit_seconds: parseInt(e.target.value) })}
                  className="w-full border rounded px-2 py-1 text-sm" />
              </div>
              <div className="border rounded p-3">
                <div className="text-sm font-medium mb-2">OR-Tools</div>
                <label className="block text-xs text-gray-500 mb-1">Time Limit (s)</label>
                <input type="number" value={editConfig.ortools_time_limit_seconds || 30}
                  onChange={e => setEditConfig({ ...editConfig, ortools_time_limit_seconds: parseInt(e.target.value) })}
                  className="w-full border rounded px-2 py-1 text-sm" />
                <label className="block text-xs text-gray-500 mt-2 mb-1">Workers</label>
                <input type="number" value={editConfig.ortools_num_workers || 4}
                  onChange={e => setEditConfig({ ...editConfig, ortools_num_workers: parseInt(e.target.value) })}
                  className="w-full border rounded px-2 py-1 text-sm" />
              </div>
              <div className="border rounded p-3">
                <div className="text-sm font-medium mb-2">OptaPlanner</div>
                <label className="block text-xs text-gray-500 mb-1">Time Limit (s)</label>
                <input type="number" value={editConfig.optaplanner_time_limit_seconds || 120}
                  onChange={e => setEditConfig({ ...editConfig, optaplanner_time_limit_seconds: parseInt(e.target.value) })}
                  className="w-full border rounded px-2 py-1 text-sm" />
              </div>
            </div>

            <div className="mt-4">
              <button onClick={saveConfig} className="px-4 py-2 bg-black text-white text-sm rounded">Save Configuration</button>
            </div>
          </div>
        </div>
      )}

      {view === "history" && (
        <div className="border rounded p-4">
          <h3 className="font-medium mb-3">Optimization Run History</h3>
          {history.length === 0 ? <p className="text-sm text-gray-500">No runs recorded</p> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-gray-500">
                <th className="pb-2">Date</th><th className="pb-2">Triggered By</th><th className="pb-2">Solver</th>
                <th className="pb-2">Reason</th><th className="pb-2">Staff</th><th className="pb-2">Duration</th>
                <th className="pb-2">Hard</th><th className="pb-2">Soft</th><th className="pb-2">Cost</th>
              </tr></thead>
              <tbody>
                {history.map(r => (
                  <tr key={r.id} className="border-b hover:bg-gray-50">
                    <td className="py-2">{new Date(r.run_at).toLocaleString()}</td>
                    <td>{r.triggered_by_name || "System"}</td>
                    <td className="font-medium">{r.solver_selected}</td>
                    <td className="text-xs text-gray-500 max-w-48 truncate">{r.solver_selection_reason}</td>
                    <td>{r.staff_count}</td>
                    <td>{(r.duration_ms / 1000).toFixed(1)}s</td>
                    <td className={r.hard_score === 0 ? "text-green-600" : "text-red-600"}>{r.hard_score}</td>
                    <td>{r.soft_score}</td>
                    <td>{r.estimated_roster_cost?.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
