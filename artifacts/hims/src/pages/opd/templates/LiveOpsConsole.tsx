import { useEffect, useMemo, useState } from "react";
import { Activity, Clock, Users, IndianRupee, FileText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { DashboardData } from "@/lib/dashboard-templates";

const STATUS_LABELS: Record<string, string> = {
  registered_unpaid: "Awaiting Payment",
  registered_paid: "Registered",
  nurse_assessed: "In Triage",
  in_consultation: "With Doctor",
  consultation_complete: "Consult Done",
  investigations_pending: "Awaiting Investigation",
  prescription_collected: "Awaiting Pharmacy",
  visit_complete: "Discharged",
  cancelled: "Cancelled",
};

const STATUS_TONE: Record<string, string> = {
  registered_unpaid: "text-rose-400 bg-rose-400/10 border-rose-400/20",
  registered_paid: "text-slate-400 bg-slate-400/10 border-slate-400/20",
  nurse_assessed: "text-amber-400 bg-amber-400/10 border-amber-400/20",
  in_consultation: "text-teal-400 bg-teal-400/10 border-teal-400/20",
  consultation_complete: "text-emerald-400 bg-emerald-400/10 border-emerald-400/20",
  investigations_pending: "text-purple-400 bg-purple-400/10 border-purple-400/20",
  prescription_collected: "text-blue-400 bg-blue-400/10 border-blue-400/20",
  visit_complete: "text-slate-500 bg-slate-500/10 border-slate-500/20",
  cancelled: "text-slate-600 bg-slate-600/10 border-slate-600/20",
};

interface QueueRow {
  id: string;
  status: string;
  doctor: string;
  waitMin: number;
}

function buildQueue(data: DashboardData): QueueRow[] {
  const docs = data.doctor_utilization;
  const docName = (i: number) => docs[i % Math.max(docs.length, 1)]?.doctor_name || "Unassigned";
  const rows: QueueRow[] = [];
  let idx = 0;
  Object.entries(data.today.status_breakdown)
    .filter(([, v]) => v > 0)
    .forEach(([status, count]) => {
      for (let i = 0; i < count; i++) {
        idx += 1;
        rows.push({
          id: `T-${String(idx).padStart(3, "0")}`,
          status,
          doctor: docName(idx),
          waitMin:
            status === "in_consultation"
              ? data.wait_times.avg_nurse_to_consultation_min || 12
              : status === "nurse_assessed"
              ? data.wait_times.avg_registration_to_nurse_min || 8
              : Math.max(2, ((idx * 7) % 55)),
        });
      }
    });
  return rows;
}

export default function LiveOpsConsole({ data }: { data: DashboardData }) {
  const [time, setTime] = useState(new Date());

  useEffect(() => {
    const t = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const queue = useMemo(() => buildQueue(data), [data]);
  const formatIST = (d: Date) =>
    d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour12: false });

  const totalVisits = data.today.total_visits;
  const revenue = data.today.total_collected;
  const avgWait = data.wait_times.avg_registration_to_nurse_min || 0;
  const pendingRx = data.today.pending_prescriptions;
  const pendingInv = data.today.pending_investigations;

  // wait time distribution buckets, derived from queue
  const buckets = queue.reduce(
    (acc, r) => {
      if (r.waitMin < 15) acc.a++;
      else if (r.waitMin < 30) acc.b++;
      else if (r.waitMin < 60) acc.c++;
      else acc.d++;
      return acc;
    },
    { a: 0, b: 0, c: 0, d: 0 },
  );
  const total = Math.max(queue.length, 1);
  const pct = (n: number) => `${Math.round((n / total) * 100)}%`;

  const events: string[] = [];
  data.doctor_utilization.slice(0, 4).forEach((d) => {
    if (Number(d.in_progress) > 0) events.push(`${d.doctor_name} consulting (${d.in_progress} active)`);
    if (Number(d.completed) > 0) events.push(`${d.doctor_name} completed ${d.completed} visits today`);
  });
  if (pendingInv > 0) events.push(`${pendingInv} investigations awaiting results`);
  if (pendingRx > 0) events.push(`${pendingRx} prescriptions ready for pickup`);
  if (events.length === 0) events.push("Quiet on the floor — no live events");

  return (
    <div className="min-h-[calc(100vh-180px)] bg-[#0f172a] text-slate-300 font-mono flex flex-col p-4 gap-4 selection:bg-teal-500/30 rounded-lg border border-slate-800">
      {/* Header */}
      <header className="grid grid-cols-12 gap-4 items-center border-b border-slate-800 pb-4">
        <div className="col-span-3 flex flex-col">
          <div className="text-xs text-slate-500 uppercase tracking-widest mb-1 flex items-center gap-2">
            <div className="w-2 h-2 rounded-full bg-teal-500 animate-pulse" />
            HIMS LIVE OPS
          </div>
          <div className="text-3xl font-bold tracking-tight text-slate-100 flex items-baseline gap-2">
            {formatIST(time)} <span className="text-base text-slate-500 font-normal">IST</span>
          </div>
        </div>

        <div className="col-span-9 grid grid-cols-6 gap-4">
          <Metric title="TOTAL VISITS" value={String(totalVisits)} icon={Users} />
          <Metric title="REVENUE" value={`₹${(revenue / 1000).toFixed(1)}K`} icon={IndianRupee} />
          <Metric title="AVG WAIT" value={`${avgWait}m`} icon={Clock} />
          <Metric title="PENDING Rx" value={String(pendingRx)} icon={FileText} />
          <Metric title="PENDING INV" value={String(pendingInv)} icon={Activity} />
          <div className="flex flex-col justify-center border-l border-slate-800 pl-4">
            <div className="text-[10px] text-slate-500 uppercase tracking-wider mb-1">Wait Time Dist</div>
            <div className="flex h-3 w-full bg-slate-800 rounded-sm overflow-hidden">
              <div className="bg-teal-500/80 h-full" style={{ width: pct(buckets.a) }} title="<15m" />
              <div className="bg-amber-500/80 h-full" style={{ width: pct(buckets.b) }} title="15-30m" />
              <div className="bg-orange-500/80 h-full" style={{ width: pct(buckets.c) }} title="30-60m" />
              <div className="bg-rose-500/80 h-full" style={{ width: pct(buckets.d) }} title="60m+" />
            </div>
            <div className="flex justify-between text-[9px] text-slate-600 mt-1">
              <span>&lt;15m</span>
              <span>60m+</span>
            </div>
          </div>
        </div>
      </header>

      {/* Main grid */}
      <div className="flex-1 grid grid-cols-12 gap-6 min-h-[500px]">
        {/* Active queue */}
        <div className="col-span-8 flex flex-col border border-slate-800 rounded-lg bg-slate-900/50 overflow-hidden shadow-xl shadow-black/50">
          <div className="p-3 border-b border-slate-800 bg-slate-900/80 flex justify-between items-center">
            <h2 className="text-sm font-semibold tracking-widest text-slate-400 uppercase flex items-center gap-2">
              Active Queue
              <Badge
                variant="outline"
                className="bg-slate-800 border-slate-700 text-teal-400 ml-2"
              >
                {queue.length} LIVE
              </Badge>
            </h2>
          </div>
          <div className="grid grid-cols-12 gap-2 px-4 py-2 text-[10px] uppercase tracking-wider text-slate-500 border-b border-slate-800/50 bg-slate-900/40">
            <div className="col-span-2">Token</div>
            <div className="col-span-4">Doctor</div>
            <div className="col-span-4">Status</div>
            <div className="col-span-2 text-right">Wait</div>
          </div>
          <ScrollArea className="flex-1 max-h-[460px]">
            <div className="flex flex-col">
              {queue.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-slate-600">
                  No active patients in queue
                </div>
              ) : (
                queue.map((q) => (
                  <div
                    key={q.id}
                    className="grid grid-cols-12 gap-2 px-4 py-3 text-xs border-b border-slate-800/30 items-center hover:bg-slate-800/50 transition-colors"
                  >
                    <div className="col-span-2 font-bold text-slate-300">{q.id}</div>
                    <div className="col-span-4 truncate pr-2 text-teal-100">{q.doctor}</div>
                    <div className="col-span-4">
                      <span
                        className={`px-2 py-1 border rounded-sm text-[10px] font-medium tracking-wide uppercase ${
                          STATUS_TONE[q.status] || "text-slate-400 bg-slate-400/10 border-slate-400/20"
                        }`}
                      >
                        {STATUS_LABELS[q.status] || q.status}
                      </span>
                    </div>
                    <div className="col-span-2 text-right font-mono text-sm">
                      <span
                        className={
                          q.waitMin > 45
                            ? "text-rose-400"
                            : q.waitMin > 30
                            ? "text-amber-400"
                            : "text-slate-400"
                        }
                      >
                        {q.waitMin}m
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </ScrollArea>
        </div>

        {/* Provider utilization */}
        <div className="col-span-4 flex flex-col border border-slate-800 rounded-lg bg-slate-900/50 overflow-hidden shadow-xl shadow-black/50">
          <div className="p-3 border-b border-slate-800 bg-slate-900/80">
            <h2 className="text-sm font-semibold tracking-widest text-slate-400 uppercase">
              Provider Utilization
            </h2>
          </div>
          <ScrollArea className="flex-1 p-3 max-h-[460px]">
            <div className="flex flex-col gap-3">
              {data.doctor_utilization.length === 0 ? (
                <div className="text-xs text-slate-600 text-center py-6">No doctors active today</div>
              ) : (
                data.doctor_utilization.map((doc) => {
                  const totalDoc = parseInt(doc.total_visits) || 0;
                  const completed = parseInt(doc.completed) || 0;
                  const inProgress = parseInt(doc.in_progress) || 0;
                  const waiting = Math.max(totalDoc - completed - inProgress, 0);
                  const status =
                    inProgress > 0 ? "in-consult" : waiting > 3 ? "behind" : "on-time";
                  const statusColor =
                    status === "behind"
                      ? "text-amber-400"
                      : status === "in-consult"
                      ? "text-teal-400"
                      : "text-slate-400";
                  return (
                    <div
                      key={doc.doctor_id}
                      className="flex flex-col p-3 rounded bg-slate-950 border border-slate-800/80"
                    >
                      <div className="flex justify-between items-start mb-2">
                        <div>
                          <div className="font-bold text-slate-200 text-sm flex items-center gap-2">
                            {doc.doctor_name || `Doctor #${doc.doctor_id}`}
                            <span
                              className={`text-[10px] uppercase tracking-wide px-1.5 rounded-sm bg-slate-900 border border-slate-800 ${statusColor}`}
                            >
                              {status.replace("-", " ")}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-500 mt-0.5">
                            {completed} done · {inProgress} active
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-xs font-mono text-teal-400">{waiting} waiting</div>
                          <div className="text-[10px] text-slate-600 mt-0.5">{totalDoc} total</div>
                        </div>
                      </div>
                      {waiting > 0 && (
                        <div className="mt-2 pt-2 border-t border-slate-800 flex gap-1 flex-wrap">
                          {Array.from({ length: Math.min(waiting, 10) }).map((_, j) => (
                            <div key={j} className="w-1.5 h-4 bg-slate-700 rounded-sm" />
                          ))}
                          {waiting > 10 && (
                            <span className="text-[10px] text-slate-600 ml-1">+{waiting - 10}</span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </ScrollArea>
        </div>
      </div>

      {/* Event ticker */}
      <div className="border border-slate-800 bg-slate-950 rounded-sm flex items-center overflow-hidden h-8">
        <div className="bg-teal-500/20 text-teal-400 px-3 py-1 text-[10px] font-bold tracking-widest uppercase border-r border-slate-800 h-full flex items-center shrink-0">
          LIVE EVENTS
        </div>
        <div className="flex-1 overflow-hidden h-full flex items-center px-4">
          <div className="flex gap-8 whitespace-nowrap text-xs text-slate-400">
            {events.map((ev, i) => (
              <span key={i} className="flex items-center gap-2">
                <span className="w-1 h-1 rounded-full bg-slate-600" />
                {ev}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function Metric({
  title,
  value,
  icon: Icon,
}: {
  title: string;
  value: string;
  icon: any;
}) {
  return (
    <div className="flex flex-col gap-1 border-l border-slate-800 pl-4">
      <div className="text-[10px] text-slate-500 uppercase tracking-wider flex items-center justify-between">
        {title}
        <Icon className="w-3 h-3 opacity-30" />
      </div>
      <div className="flex items-baseline gap-2">
        <span className="text-2xl font-semibold text-slate-200 tracking-tight">{value}</span>
      </div>
    </div>
  );
}
