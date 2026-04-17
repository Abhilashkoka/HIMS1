import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";
import {
  getAssignment,
  subscribeAssignments,
  type DashboardData,
  type TemplateId,
} from "@/lib/dashboard-templates";
import LiveOpsConsole from "./opd/templates/LiveOpsConsole";
import TriageActionCenter from "./opd/templates/TriageActionCenter";
import PatientFlowPipeline from "./opd/templates/PatientFlowPipeline";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

const STATUS_LABELS: Record<string, string> = {
  registered_unpaid: "Awaiting Payment", registered_paid: "Paid",
  nurse_assessed: "Nurse Assessed", in_consultation: "In Consultation",
  consultation_complete: "Consultation Done", investigations_pending: "Investigations",
  prescription_collected: "Rx Collected", visit_complete: "Completed", cancelled: "Cancelled",
};

const STATUS_COLORS: Record<string, string> = {
  registered_unpaid: "bg-red-500", registered_paid: "bg-blue-500",
  nurse_assessed: "bg-indigo-500", in_consultation: "bg-yellow-500",
  consultation_complete: "bg-emerald-500", investigations_pending: "bg-orange-500",
  prescription_collected: "bg-teal-500", visit_complete: "bg-gray-400", cancelled: "bg-red-300",
};

export default function OPDDashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [templateId, setTemplateId] = useState<TemplateId | null>(() => getAssignment("opd"));

  const load = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/dashboard`, { headers: headers() });
      if (r.ok) setData(await r.json());
    } catch {}
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); const iv = setInterval(load, 30000); return () => clearInterval(iv); }, [load]);

  useEffect(() => {
    const unsub = subscribeAssignments(() => setTemplateId(getAssignment("opd")));
    return unsub;
  }, []);

  if (loading) return <div className="text-sm text-gray-400 py-8 text-center">Loading dashboard...</div>;
  if (!data) return <div className="text-sm text-red-500 py-8 text-center">Failed to load dashboard data</div>;

  if (templateId === "live-ops-console") return <LiveOpsConsole data={data} />;
  if (templateId === "triage-action-center") return <TriageActionCenter data={data} />;
  if (templateId === "patient-flow-pipeline") return <PatientFlowPipeline data={data} />;

  return <DefaultDashboard data={data} />;
}

function DefaultDashboard({ data }: { data: DashboardData }) {
  const totalVisits = data.today.total_visits;
  const statusEntries = Object.entries(data.today.status_breakdown).filter(([, v]) => v > 0);
  const maxTrend = Math.max(...data.week_trend.map(d => parseInt(d.visits) || 1), 1);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <StatCard label="Total Visits" value={totalVisits} color="bg-white" />
        <StatCard label="Revenue" value={`Rs. ${data.today.total_collected.toLocaleString("en-IN")}`} color="bg-green-50" />
        <StatCard label="Paying Visits" value={data.today.paying_visits} color="bg-blue-50" />
        <StatCard label="Pending Inv." value={data.today.pending_investigations} color="bg-orange-50" />
        <StatCard label="Pending Rx" value={data.today.pending_prescriptions} color="bg-yellow-50" />
        <StatCard
          label="Avg Wait (Nurse)"
          value={data.wait_times.avg_registration_to_nurse_min ? `${data.wait_times.avg_registration_to_nurse_min} min` : "--"}
          color="bg-purple-50"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border rounded-lg p-5">
          <h4 className="font-semibold text-gray-900 mb-4">Visit Pipeline</h4>
          {totalVisits === 0 ? (
            <div className="text-sm text-gray-400 py-4 text-center">No visits today</div>
          ) : (
            <div className="space-y-2">
              {statusEntries.map(([status, count]) => (
                <div key={status} className="flex items-center gap-3">
                  <div className="w-36 text-xs text-gray-600 text-right truncate">
                    {STATUS_LABELS[status] || status}
                  </div>
                  <div className="flex-1 h-6 bg-gray-100 rounded overflow-hidden relative">
                    <div
                      className={`h-full rounded ${STATUS_COLORS[status] || "bg-gray-400"} transition-all`}
                      style={{ width: `${Math.max((count / totalVisits) * 100, 4)}%` }}
                    />
                    <span className="absolute right-2 top-0.5 text-xs font-medium text-gray-700">{count}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border rounded-lg p-5">
          <h4 className="font-semibold text-gray-900 mb-4">7-Day Trend</h4>
          {data.week_trend.length === 0 ? (
            <div className="text-sm text-gray-400 py-4 text-center">No data for past 7 days</div>
          ) : (
            <div className="flex items-end gap-2 h-40">
              {data.week_trend.map(d => {
                const visits = parseInt(d.visits) || 0;
                const h = Math.max((visits / maxTrend) * 100, 4);
                const dayLabel = new Date(d.date).toLocaleDateString("en-IN", { weekday: "short" });
                return (
                  <div key={d.date} className="flex-1 flex flex-col items-center gap-1">
                    <span className="text-xs font-medium text-gray-700">{visits}</span>
                    <div className="w-full bg-blue-500 rounded-t transition-all" style={{ height: `${h}%` }} />
                    <span className="text-xs text-gray-500">{dayLabel}</span>
                  </div>
                );
              })}
            </div>
          )}
          {data.week_trend.length > 0 && (
            <div className="mt-3 pt-3 border-t flex justify-between text-xs text-gray-500">
              <span>Weekly Revenue</span>
              <span className="font-medium text-gray-700">
                Rs. {data.week_trend.reduce((sum, d) => sum + parseFloat(d.revenue || "0"), 0).toLocaleString("en-IN")}
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="bg-white border rounded-lg p-5">
        <h4 className="font-semibold text-gray-900 mb-4">Doctor Utilization</h4>
        {data.doctor_utilization.length === 0 ? (
          <div className="text-sm text-gray-400 py-4 text-center">No doctor data for today</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-3 py-2 text-left text-xs text-gray-500 font-medium">Doctor</th>
                <th className="px-3 py-2 text-center text-xs text-gray-500 font-medium">Total</th>
                <th className="px-3 py-2 text-center text-xs text-gray-500 font-medium">Completed</th>
                <th className="px-3 py-2 text-center text-xs text-gray-500 font-medium">In Progress</th>
                <th className="px-3 py-2 text-left text-xs text-gray-500 font-medium">Completion Rate</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.doctor_utilization.map(doc => {
                const total = parseInt(doc.total_visits) || 1;
                const completed = parseInt(doc.completed) || 0;
                const pct = Math.round((completed / total) * 100);
                return (
                  <tr key={doc.doctor_id}>
                    <td className="px-3 py-2 font-medium text-gray-900">{doc.doctor_name || `Doctor #${doc.doctor_id}`}</td>
                    <td className="px-3 py-2 text-center">{doc.total_visits}</td>
                    <td className="px-3 py-2 text-center text-green-600 font-medium">{doc.completed}</td>
                    <td className="px-3 py-2 text-center text-yellow-600">{doc.in_progress}</td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <div className="w-20 h-2 bg-gray-200 rounded-full overflow-hidden">
                          <div className="h-full bg-green-500 rounded-full" style={{ width: `${pct}%` }} />
                        </div>
                        <span className="text-xs text-gray-600">{pct}%</span>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="bg-white border rounded-lg p-5">
        <h4 className="font-semibold text-gray-900 mb-3">Wait Time Analysis</h4>
        <div className="grid grid-cols-2 gap-4">
          <div className="bg-gray-50 rounded-lg p-4 text-center">
            <div className="text-2xl font-semibold text-gray-900">
              {data.wait_times.avg_registration_to_nurse_min || "--"} <span className="text-sm font-normal text-gray-500">min</span>
            </div>
            <div className="text-xs text-gray-500 mt-1">Registration to Nurse Assessment</div>
          </div>
          <div className="bg-gray-50 rounded-lg p-4 text-center">
            <div className="text-2xl font-semibold text-gray-900">
              {data.wait_times.avg_nurse_to_consultation_min || "--"} <span className="text-sm font-normal text-gray-500">min</span>
            </div>
            <div className="text-xs text-gray-500 mt-1">Nurse to Doctor Consultation</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function StatCard({ label, value, color }: { label: string; value: string | number; color: string }) {
  return (
    <div className={`${color} border rounded-lg p-4`}>
      <div className="text-xl font-semibold text-gray-900">{value}</div>
      <div className="text-xs text-gray-500 mt-1">{label}</div>
    </div>
  );
}
