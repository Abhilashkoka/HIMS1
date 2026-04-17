import { useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Activity,
  Stethoscope,
  Pill,
  IndianRupee,
  Check,
  Bell,
  Inbox,
  Archive,
  FlaskConical,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import type { DashboardData } from "@/lib/dashboard-templates";

type Urgency = "critical" | "high" | "normal" | "low";
type ActionType = "doctor" | "billing" | "pharmacy" | "lab" | "discharge" | "notify";

interface TriageItem {
  id: string;
  urgency: Urgency;
  type: ActionType;
  title: string;
  description: string;
  actions: { label: string; primary?: boolean }[];
  status: "open" | "resolved";
}

function buildItems(data: DashboardData): TriageItem[] {
  const items: TriageItem[] = [];
  const status = data.today.status_breakdown;

  data.doctor_utilization.forEach((d) => {
    const inProg = Number(d.in_progress) || 0;
    const total = Number(d.total_visits) || 0;
    const done = Number(d.completed) || 0;
    const waiting = Math.max(total - done - inProg, 0);
    if (waiting >= 5) {
      items.push({
        id: `doc-${d.doctor_id}`,
        urgency: waiting >= 8 ? "critical" : "high",
        type: "doctor",
        title: `${d.doctor_name} has a long queue`,
        description: `${waiting} patients waiting · ${inProg} in consultation · ${done} completed today.`,
        actions: [{ label: "Notify Doctor", primary: true }, { label: "Reassign" }],
        status: "open",
      });
    }
  });

  if ((data.today.pending_prescriptions || 0) >= 3) {
    items.push({
      id: "rx-backlog",
      urgency: data.today.pending_prescriptions >= 8 ? "critical" : "high",
      type: "pharmacy",
      title: "Prescription Backlog",
      description: `${data.today.pending_prescriptions} prescriptions pending dispatch at the pharmacy counter.`,
      actions: [{ label: "Open Pharmacy", primary: true }, { label: "Snooze" }],
      status: "open",
    });
  }

  if ((data.today.pending_investigations || 0) >= 3) {
    items.push({
      id: "inv-backlog",
      urgency: "high",
      type: "lab",
      title: "Pending Investigations",
      description: `${data.today.pending_investigations} investigations awaiting results or sample collection.`,
      actions: [{ label: "Open Pathology", primary: true }, { label: "Notify Lab" }],
      status: "open",
    });
  }

  const unpaid = status.registered_unpaid || 0;
  if (unpaid >= 1) {
    items.push({
      id: "unpaid",
      urgency: unpaid >= 3 ? "high" : "normal",
      type: "billing",
      title: "Awaiting Payment",
      description: `${unpaid} registered visits have not completed payment yet.`,
      actions: [{ label: "Open Billing", primary: true }, { label: "Send Reminder" }],
      status: "open",
    });
  }

  const consultDone = status.consultation_complete || 0;
  if (consultDone >= 1) {
    items.push({
      id: "ready-discharge",
      urgency: "normal",
      type: "discharge",
      title: "Ready for Discharge",
      description: `${consultDone} patients have completed consultation and can be discharged.`,
      actions: [{ label: "Process Discharge", primary: true }],
      status: "open",
    });
  }

  const waitMin = data.wait_times.avg_registration_to_nurse_min;
  if (waitMin && waitMin > 25) {
    items.push({
      id: "wait-time",
      urgency: waitMin > 45 ? "critical" : "high",
      type: "notify",
      title: "High Average Wait Time",
      description: `Average registration-to-nurse wait is ${waitMin} minutes today.`,
      actions: [{ label: "Open Triage", primary: true }, { label: "Notify Staff" }],
      status: "open",
    });
  }

  return items;
}

const URGENCY_TONE: Record<Urgency, string> = {
  critical: "bg-red-50 text-red-700 border-red-200",
  high: "bg-amber-50 text-amber-700 border-amber-200",
  normal: "bg-blue-50 text-blue-700 border-blue-200",
  low: "bg-gray-50 text-gray-600 border-gray-200",
};

const TYPE_ICON: Record<ActionType, any> = {
  doctor: Stethoscope,
  billing: IndianRupee,
  pharmacy: Pill,
  lab: FlaskConical,
  discharge: CheckCircle2,
  notify: Bell,
};

export default function TriageActionCenter({ data }: { data: DashboardData }) {
  const [resolved, setResolved] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<"open" | "resolved">("open");

  const items = useMemo(() => buildItems(data), [data]);
  const open = items.filter((i) => !resolved.has(i.id));
  const done = items.filter((i) => resolved.has(i.id));
  const list = tab === "open" ? open : done;

  return (
    <div className="flex min-h-[calc(100vh-180px)] bg-white text-gray-800 overflow-hidden font-sans border rounded-lg">
      {/* Sidebar */}
      <div className="w-64 bg-gray-50 border-r border-gray-200 flex flex-col flex-shrink-0">
        <div className="h-14 border-b border-gray-200 flex items-center px-4">
          <div className="flex items-center gap-2 font-semibold text-base tracking-tight text-blue-600">
            <Activity className="w-5 h-5" />
            HIMS Triage
          </div>
        </div>

        <div className="p-3">
          <div className="space-y-1">
            <button
              onClick={() => setTab("open")}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                tab === "open" ? "bg-blue-100 text-blue-700" : "text-gray-600 hover:bg-gray-100"
              }`}
            >
              <div className="flex items-center gap-2">
                <Inbox className="w-4 h-4" />
                Action Inbox
              </div>
              {open.length > 0 && (
                <span className="bg-blue-600 text-white text-xs px-2 py-0.5 rounded-full">
                  {open.length}
                </span>
              )}
            </button>
            <button
              onClick={() => setTab("resolved")}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                tab === "resolved" ? "bg-blue-100 text-blue-700" : "text-gray-600 hover:bg-gray-100"
              }`}
            >
              <div className="flex items-center gap-2">
                <Archive className="w-4 h-4" />
                Resolved
              </div>
              {done.length > 0 && (
                <span className="bg-gray-300 text-gray-700 text-xs px-2 py-0.5 rounded-full">
                  {done.length}
                </span>
              )}
            </button>
          </div>
        </div>

        <Separator />

        <div className="p-4 flex-1 overflow-y-auto">
          <h3 className="text-xs font-semibold text-gray-500 tracking-wider uppercase mb-4">
            Live Context
          </h3>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-white p-3 rounded-lg border border-gray-200">
                <div className="text-xs text-gray-500 mb-1">Today's Visits</div>
                <div className="text-xl font-semibold">{data.today.total_visits}</div>
              </div>
              <div className="bg-white p-3 rounded-lg border border-gray-200">
                <div className="text-xs text-gray-500 mb-1">Avg Wait</div>
                <div className="text-xl font-semibold">
                  {data.wait_times.avg_registration_to_nurse_min || 0}m
                </div>
              </div>
            </div>

            <div className="bg-white p-3 rounded-lg border border-gray-200 space-y-3">
              <div className="flex justify-between items-center text-sm">
                <span className="text-gray-500">Pending Inv.</span>
                <span className="font-semibold text-amber-600">
                  {data.today.pending_investigations}
                </span>
              </div>
              <div className="flex justify-between items-center text-sm">
                <span className="text-gray-500">Rx Queue</span>
                <span className="font-semibold text-blue-600">
                  {data.today.pending_prescriptions}
                </span>
              </div>
              <div className="flex justify-between items-center text-sm">
                <span className="text-gray-500">Revenue</span>
                <span className="font-semibold">
                  ₹{data.today.total_collected.toLocaleString("en-IN")}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Main */}
      <div className="flex-1 flex flex-col bg-white">
        <header className="h-14 border-b border-gray-200 flex items-center justify-between px-6 bg-white sticky top-0 z-10">
          <h1 className="text-lg font-semibold tracking-tight">
            {tab === "open" ? "Action Inbox" : "Resolved Items"}
          </h1>
          <div className="flex items-center gap-3 text-xs text-gray-500">
            <Clock className="w-4 h-4" />
            Updated just now
          </div>
        </header>

        <ScrollArea className="flex-1 px-6 py-6 max-h-[600px]">
          <div className="max-w-4xl mx-auto space-y-3">
            {list.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-gray-500">
                <CheckCircle2 className="w-12 h-12 mb-4 text-gray-300" />
                <h3 className="text-lg font-medium text-gray-700">All caught up</h3>
                <p className="text-sm">No actionable items in this queue.</p>
              </div>
            ) : (
              list.map((item) => {
                const Icon = TYPE_ICON[item.type] || AlertCircle;
                const isResolved = resolved.has(item.id);
                return (
                  <div
                    key={item.id}
                    className={`group relative bg-white border rounded-lg p-4 transition-all duration-200 hover:shadow-sm hover:border-blue-200 flex items-start gap-4 ${
                      isResolved ? "opacity-60" : ""
                    }`}
                  >
                    <div className="mt-1">
                      <div
                        className={`w-8 h-8 rounded-full flex items-center justify-center border ${URGENCY_TONE[item.urgency]}`}
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between mb-1">
                        <div className="flex items-center gap-2">
                          <h3 className="text-base font-semibold leading-tight text-gray-900">
                            {item.title}
                          </h3>
                          {item.urgency === "critical" && (
                            <Badge
                              variant="outline"
                              className="text-[10px] uppercase tracking-wider text-red-700 border-red-200 px-1.5 py-0 h-4 bg-red-50"
                            >
                              Urgent
                            </Badge>
                          )}
                        </div>
                      </div>

                      <p className="text-sm text-gray-600 leading-relaxed pr-12">
                        {item.description}
                      </p>

                      {!isResolved && (
                        <div className="mt-4 flex flex-wrap items-center gap-2">
                          {item.actions.map((action, idx) => (
                            <Button
                              key={idx}
                              variant={action.primary ? "default" : "outline"}
                              size="sm"
                              className="h-8 text-xs"
                              onClick={() => setResolved((s) => new Set([...s, item.id]))}
                            >
                              {action.label}
                            </Button>
                          ))}
                          <div className="flex-1" />
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 text-xs text-gray-500 hover:text-gray-700"
                            onClick={() => setResolved((s) => new Set([...s, item.id]))}
                          >
                            <Check className="w-3.5 h-3.5 mr-1" />
                            Mark Done
                          </Button>
                        </div>
                      )}
                    </div>

                    {item.urgency === "critical" && !isResolved && (
                      <div className="absolute left-0 top-0 bottom-0 w-1 bg-red-500 rounded-l-lg" />
                    )}
                    {item.urgency === "high" && !isResolved && (
                      <div className="absolute left-0 top-0 bottom-0 w-1 bg-amber-500 rounded-l-lg" />
                    )}
                  </div>
                );
              })
            )}
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}
