import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  ChevronRight,
  Clock,
  FlaskConical,
  Pill,
  Receipt,
  Stethoscope,
  UserCheck,
  Users,
  ActivitySquare,
  TrendingUp,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { DashboardData } from "@/lib/dashboard-templates";

const PIPELINE_STAGES = [
  { id: "registration", name: "Registration", icon: Users, capacity: 50, statuses: ["registered_unpaid", "registered_paid"] },
  { id: "triage", name: "Triage", icon: Activity, capacity: 30, statuses: ["nurse_assessed"] },
  { id: "doctor", name: "With Doctor", icon: Stethoscope, capacity: 40, statuses: ["in_consultation"] },
  { id: "investigation", name: "Investigations", icon: FlaskConical, capacity: 60, statuses: ["investigations_pending"] },
  { id: "pharmacy", name: "Pharmacy", icon: Pill, capacity: 40, statuses: ["prescription_collected"] },
  { id: "billing", name: "Billing", icon: Receipt, capacity: 50, statuses: ["consultation_complete"] },
  { id: "discharge", name: "Discharge", icon: UserCheck, capacity: 100, statuses: ["visit_complete"] },
] as const;

function getHeatColor(count: number, capacity: number) {
  const ratio = count / Math.max(capacity * 0.5, 1);
  if (ratio > 0.8) return "text-amber-500 bg-amber-500/10 border-amber-500/30";
  if (ratio > 0.5) return "text-orange-400 bg-orange-500/10 border-orange-500/30";
  return "text-teal-400 bg-teal-500/10 border-teal-500/30";
}

function getHeatGradient(count: number, capacity: number) {
  const ratio = count / Math.max(capacity * 0.5, 1);
  if (ratio > 0.8) return "from-amber-500 to-red-500";
  if (ratio > 0.5) return "from-orange-400 to-amber-500";
  return "from-teal-400 to-emerald-400";
}

function MetricAnnotation({
  label,
  value,
  trend,
  suffix = "",
}: {
  label: string;
  value: string;
  trend?: "up" | "down";
  suffix?: string;
}) {
  return (
    <div className="flex flex-col">
      <span className="text-[10px] uppercase tracking-widest text-zinc-500 font-mono">{label}</span>
      <div className="flex items-baseline gap-1.5">
        <span className="text-xl font-light text-zinc-100 tracking-tight">{value}</span>
        {suffix && <span className="text-xs text-zinc-500">{suffix}</span>}
        {trend === "up" && <TrendingUp className="w-3 h-3 text-teal-400 ml-1" />}
      </div>
    </div>
  );
}

export default function PatientFlowPipeline({ data }: { data: DashboardData }) {
  const [time, setTime] = useState("");

  useEffect(() => {
    const update = () => {
      setTime(
        new Date().toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Asia/Kolkata",
        }),
      );
    };
    update();
    const t = setInterval(update, 60000);
    return () => clearInterval(t);
  }, []);

  const countsByStage = useMemo(() => {
    const counts: Record<string, number> = {};
    PIPELINE_STAGES.forEach((s) => {
      counts[s.id] = s.statuses.reduce(
        (sum, st) => sum + (data.today.status_breakdown[st] || 0),
        0,
      );
    });
    return counts;
  }, [data]);

  const totalVisits = data.today.total_visits;
  const avgWait = data.wait_times.avg_registration_to_nurse_min || 0;

  return (
    <div className="min-h-[calc(100vh-180px)] bg-[#0f0f11] text-zinc-300 font-sans selection:bg-teal-500/30 overflow-hidden flex flex-col rounded-lg border border-zinc-800">
      {/* Header */}
      <header className="flex-none px-8 py-6 border-b border-zinc-800/50 bg-[#0f0f11]/80 backdrop-blur-md sticky top-0 z-40">
        <div className="flex items-end justify-between flex-wrap gap-4">
          <div>
            <h1 className="text-2xl font-light tracking-tight text-white flex items-center gap-3">
              OPD Pipeline{" "}
              <span className="text-zinc-600 font-mono text-sm tracking-widest uppercase">
                Live View
              </span>
            </h1>
            <div className="text-zinc-500 text-sm mt-1 font-mono tracking-wide flex items-center gap-4">
              <span>HIMS // OPD FLOOR</span>
              <span className="text-teal-400/80 flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-teal-400 animate-pulse" />
                SYNCED {time} IST
              </span>
            </div>
          </div>

          <div className="flex gap-10 flex-wrap">
            <MetricAnnotation label="Today's Visits" value={String(totalVisits)} />
            <MetricAnnotation label="Avg Wait" value={String(avgWait)} suffix="min" />
            <MetricAnnotation label="Pending Rx" value={String(data.today.pending_prescriptions)} />
            <MetricAnnotation
              label="Revenue"
              value={`₹${(data.today.total_collected / 1000).toFixed(1)}K`}
              trend="up"
            />
          </div>
        </div>
      </header>

      <main className="flex-1 flex flex-col relative">
        <div
          className="absolute inset-0 pointer-events-none opacity-[0.03]"
          style={{
            backgroundImage:
              "linear-gradient(rgba(255,255,255,1) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,1) 1px, transparent 1px)",
            backgroundSize: "40px 40px",
          }}
        />

        {/* Pipeline */}
        <div className="flex-1 px-8 py-12 flex items-center relative z-10 overflow-x-auto overflow-y-hidden">
          <div className="flex items-stretch min-w-max h-full w-full py-10">
            {PIPELINE_STAGES.map((stage, i) => {
              const Icon = stage.icon;
              const count = countsByStage[stage.id] || 0;
              const heatClass = getHeatColor(count, stage.capacity);
              const gradientClass = getHeatGradient(count, stage.capacity);
              const isJammed = count > stage.capacity * 0.4;

              return (
                <div key={stage.id} className="contents">
                  <div className="flex flex-col relative min-w-[200px] max-w-[280px] flex-1">
                    <div className="absolute bottom-[calc(100%+24px)] left-0 w-full flex flex-col items-center">
                      {isJammed && (
                        <div className="mb-3 px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-400 text-[10px] font-mono uppercase tracking-wider animate-pulse flex items-center gap-1.5">
                          <AlertCircle className="w-3 h-3" />
                          Bottleneck
                        </div>
                      )}
                      <div className="text-center space-y-1">
                        <div className="text-[10px] uppercase tracking-widest text-zinc-500 font-mono">
                          Capacity
                        </div>
                        <div className="text-xl font-light text-zinc-200">
                          {Math.round((count / stage.capacity) * 100)}%
                        </div>
                      </div>
                    </div>

                    <div
                      className={cn(
                        "relative flex flex-col h-64 border bg-zinc-900/40 backdrop-blur-sm rounded-xl overflow-hidden transition-all duration-500",
                        heatClass,
                      )}
                    >
                      <div
                        className="absolute bottom-0 left-0 w-full bg-zinc-800/50"
                        style={{ height: "4px" }}
                      >
                        <div
                          className={cn(
                            "h-full transition-all duration-1000 bg-gradient-to-r",
                            gradientClass,
                          )}
                          style={{ width: `${Math.min(100, (count / stage.capacity) * 100)}%` }}
                        />
                      </div>

                      <div className="p-5 flex flex-col h-full z-10">
                        <div className="flex items-start justify-between mb-4">
                          <Icon className={cn("w-5 h-5", isJammed ? "text-amber-400" : "text-zinc-400")} />
                          <div className="flex flex-col items-end">
                            <span className="text-3xl font-light tracking-tighter">{count}</span>
                            <span className="text-[10px] uppercase tracking-widest text-zinc-500 font-mono">
                              In Stage
                            </span>
                          </div>
                        </div>

                        <h3 className="font-medium text-zinc-100 tracking-wide mb-auto">
                          {stage.name}
                        </h3>

                        <div className="mt-4 flex flex-wrap gap-1.5 content-end min-h-[60px]">
                          {Array.from({ length: Math.min(count, 24) }).map((_, idx) => (
                            <div
                              key={idx}
                              className="w-2.5 h-2.5 rounded-full bg-zinc-400/80 shadow-[0_0_8px_rgba(255,255,255,0.1)]"
                              style={{
                                animation: "pulse-subtle 3s infinite alternate",
                                animationDelay: `${idx * 50}ms`,
                              }}
                            />
                          ))}
                          {count > 24 && (
                            <div className="text-xs text-zinc-500 font-mono self-end ml-1 mb-1">
                              +{count - 24}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {i < PIPELINE_STAGES.length - 1 && (
                    <div className="flex items-center justify-center w-12 relative">
                      <div className="w-full h-0.5 bg-zinc-800 relative overflow-hidden">
                        <div className="absolute inset-0 bg-zinc-500 w-1/3 animate-[flow_2s_linear_infinite]" />
                      </div>
                      <ChevronRight className="w-4 h-4 text-zinc-700 absolute right-0 translate-x-1/2 bg-[#0f0f11]" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Lower panels */}
        <div className="flex-none border-t border-zinc-800/50 bg-zinc-950/50 grid grid-cols-12">
          <div className="col-span-8 border-r border-zinc-800/50 p-6 flex flex-col">
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xs uppercase tracking-widest text-zinc-500 font-mono flex items-center gap-2">
                <ActivitySquare className="w-3.5 h-3.5" />
                Doctor Utilization
              </h3>
              <span className="text-[10px] text-zinc-600 font-mono">
                {data.doctor_utilization.length} active
              </span>
            </div>

            <div className="space-y-4 flex-1 overflow-y-auto pr-4 max-h-[200px]">
              {data.doctor_utilization.length === 0 ? (
                <div className="text-xs text-zinc-600 text-center py-6">No doctors active</div>
              ) : (
                data.doctor_utilization.map((doc) => {
                  const total = parseInt(doc.total_visits) || 0;
                  const completed = parseInt(doc.completed) || 0;
                  const inProg = parseInt(doc.in_progress) || 0;
                  const waiting = Math.max(total - completed - inProg, 0);
                  const status =
                    waiting >= 8 ? "behind" : waiting >= 4 ? "busy" : inProg > 0 ? "consulting" : "on time";
                  const tone =
                    status === "behind"
                      ? "bg-amber-500"
                      : status === "busy"
                      ? "bg-orange-400"
                      : status === "consulting"
                      ? "bg-teal-500"
                      : "bg-zinc-600";
                  return (
                    <div key={doc.doctor_id} className="flex items-center gap-4">
                      <div className="w-32 shrink-0">
                        <div className="text-sm text-zinc-200 truncate">{doc.doctor_name}</div>
                        <div className="text-[10px] text-zinc-500 font-mono">
                          {completed}/{total} done
                        </div>
                      </div>
                      <div className="flex-1 relative h-1.5 bg-zinc-800 rounded-full overflow-hidden">
                        <div
                          className={cn("absolute top-0 left-0 h-full rounded-full", tone)}
                          style={{ width: `${Math.max(5, Math.min(100, total * 8))}%` }}
                        />
                      </div>
                      <div className="w-32 shrink-0 flex flex-col items-end">
                        <span
                          className={cn(
                            "text-[10px] uppercase font-mono tracking-wider",
                            status === "behind"
                              ? "text-amber-400"
                              : status === "busy"
                              ? "text-orange-400"
                              : status === "consulting"
                              ? "text-teal-400"
                              : "text-zinc-500",
                          )}
                        >
                          {status}
                        </span>
                        <span className="text-xs text-zinc-400">
                          {waiting > 0 ? `${waiting} waiting` : "Clear"}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="col-span-4 p-6 flex flex-col">
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xs uppercase tracking-widest text-zinc-500 font-mono flex items-center gap-2">
                <Clock className="w-3.5 h-3.5" />
                7-Day Trend
              </h3>
            </div>
            <div className="flex items-end gap-2 flex-1 max-h-[180px]">
              {data.week_trend.length === 0 ? (
                <div className="text-xs text-zinc-600 mx-auto self-center">No trend data</div>
              ) : (
                (() => {
                  const max = Math.max(
                    ...data.week_trend.map((d) => parseInt(d.visits) || 1),
                    1,
                  );
                  return data.week_trend.map((d) => {
                    const visits = parseInt(d.visits) || 0;
                    const h = Math.max((visits / max) * 100, 4);
                    const day = new Date(d.date).toLocaleDateString("en-IN", { weekday: "short" });
                    return (
                      <div key={d.date} className="flex-1 flex flex-col items-center gap-1">
                        <span className="text-[10px] text-zinc-400 font-mono">{visits}</span>
                        <div
                          className="w-full bg-gradient-to-t from-teal-500/40 to-teal-300/80 rounded-t transition-all"
                          style={{ height: `${h}%` }}
                        />
                        <span className="text-[10px] text-zinc-600 font-mono">{day}</span>
                      </div>
                    );
                  });
                })()
              )}
            </div>
          </div>
        </div>
      </main>

      <style dangerouslySetInnerHTML={{
        __html: `
          @keyframes flow {
            0% { transform: translateX(-100%); }
            100% { transform: translateX(300%); }
          }
          @keyframes pulse-subtle {
            0% { opacity: 0.7; transform: scale(0.95); }
            100% { opacity: 1; transform: scale(1.05); }
          }
        `,
      }} />
    </div>
  );
}
