import { useEffect, useState } from "react";
import { CheckCircle2, Layers, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  TEMPLATES,
  ASSIGNABLE_MODULES,
  getAssignments,
  setAssignment,
  subscribeAssignments,
  type DashboardTemplate,
  type TemplateId,
  type AssignmentMap,
} from "@/lib/dashboard-templates";
import LiveOpsConsole from "./templates/LiveOpsConsole";
import TriageActionCenter from "./templates/TriageActionCenter";
import PatientFlowPipeline from "./templates/PatientFlowPipeline";
import type { DashboardData } from "@/lib/dashboard-templates";

const PREVIEW_DATA: DashboardData = {
  today: {
    total_visits: 142,
    status_breakdown: {
      registered_unpaid: 4,
      registered_paid: 18,
      nurse_assessed: 14,
      in_consultation: 9,
      consultation_complete: 6,
      investigations_pending: 12,
      prescription_collected: 8,
      visit_complete: 71,
    },
    total_collected: 384500,
    paying_visits: 119,
    pending_investigations: 12,
    pending_prescriptions: 8,
  },
  wait_times: {
    avg_registration_to_nurse_min: 28,
    avg_nurse_to_consultation_min: 12,
  },
  doctor_utilization: [
    { doctor_id: 1, doctor_name: "Dr. Mehta",   total_visits: "24", completed: "18", in_progress: "1" },
    { doctor_id: 2, doctor_name: "Dr. Iyer",    total_visits: "32", completed: "21", in_progress: "1" },
    { doctor_id: 3, doctor_name: "Dr. Khan",    total_visits: "28", completed: "14", in_progress: "1" },
    { doctor_id: 4, doctor_name: "Dr. Banerjee",total_visits: "16", completed: "13", in_progress: "1" },
    { doctor_id: 5, doctor_name: "Dr. Sharma",  total_visits: "22", completed: "20", in_progress: "0" },
  ],
  week_trend: [
    { date: "2026-04-11", visits: "118", revenue: "298000" },
    { date: "2026-04-12", visits: "104", revenue: "271400" },
    { date: "2026-04-13", visits: "131", revenue: "346200" },
    { date: "2026-04-14", visits: "127", revenue: "318900" },
    { date: "2026-04-15", visits: "145", revenue: "402100" },
    { date: "2026-04-16", visits: "138", revenue: "378500" },
    { date: "2026-04-17", visits: "142", revenue: "384500" },
  ],
};

export default function DashboardTemplates() {
  const [assignments, setAssignmentsState] = useState<AssignmentMap>({});
  const [previewing, setPreviewing] = useState<DashboardTemplate | null>(null);
  const [assigning, setAssigning] = useState<DashboardTemplate | null>(null);

  useEffect(() => {
    setAssignmentsState(getAssignments());
    const unsub = subscribeAssignments(() => setAssignmentsState(getAssignments()));
    return unsub;
  }, []);

  const usageByTemplate = (id: TemplateId) =>
    Object.entries(assignments)
      .filter(([, v]) => v === id)
      .map(([m]) => m);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
            <Layers className="w-5 h-5 text-blue-600" />
            Dashboard Templates
          </h2>
          <p className="text-sm text-gray-500 mt-1 max-w-2xl">
            Pre-designed dashboard layouts you can assign to any HIMS module. The OPD module renders
            the assigned template against live OPD data; other modules show an "Assigned" badge until
            their data sources are wired.
          </p>
        </div>
        <Badge variant="outline" className="text-xs">
          {Object.keys(assignments).length} active assignment{Object.keys(assignments).length === 1 ? "" : "s"}
        </Badge>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {TEMPLATES.map((t) => {
          const used = usageByTemplate(t.id);
          return (
            <div
              key={t.id}
              className="border rounded-lg overflow-hidden bg-white flex flex-col hover:shadow-md transition-shadow"
            >
              <div
                className="h-40 relative flex items-center justify-center"
                style={{ background: t.preview.bg }}
              >
                <PreviewTile template={t} />
                <div className="absolute top-2 right-2">
                  <Badge
                    variant="outline"
                    className="bg-white/10 text-white border-white/20 backdrop-blur-sm text-[10px]"
                  >
                    {t.theme.replace("-", " ")}
                  </Badge>
                </div>
              </div>

              <div className="p-4 flex-1 flex flex-col">
                <div className="flex items-start justify-between gap-2 mb-1">
                  <h3 className="font-semibold text-gray-900">{t.name}</h3>
                  <Sparkles className="w-4 h-4 text-amber-500 shrink-0" />
                </div>
                <p className="text-xs text-gray-500 mb-2">{t.tagline}</p>
                <p className="text-sm text-gray-600 leading-relaxed mb-3">{t.description}</p>

                <div className="mb-4">
                  <div className="text-[10px] uppercase tracking-wider text-gray-400 font-medium mb-1">
                    Best for
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {t.bestFor.map((b) => (
                      <span
                        key={b}
                        className="text-[11px] bg-gray-100 text-gray-700 px-2 py-0.5 rounded"
                      >
                        {b}
                      </span>
                    ))}
                  </div>
                </div>

                {used.length > 0 && (
                  <div className="mb-3 text-xs text-gray-600">
                    <span className="text-gray-400">Assigned to: </span>
                    {used
                      .map((m) => ASSIGNABLE_MODULES.find((x) => x.id === m)?.label || m)
                      .join(", ")}
                  </div>
                )}

                <div className="flex gap-2 mt-auto">
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => setPreviewing(t)}
                  >
                    Preview
                  </Button>
                  <Button size="sm" className="flex-1" onClick={() => setAssigning(t)}>
                    Assign
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Current assignments table */}
      <div className="bg-white border rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b bg-gray-50">
          <h3 className="font-semibold text-sm text-gray-900">Current Module Assignments</h3>
        </div>
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b">
            <tr>
              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">Module</th>
              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">Template</th>
              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">Status</th>
              <th className="px-4 py-2 text-right text-xs font-medium text-gray-500">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {ASSIGNABLE_MODULES.map((m) => {
              const tid = assignments[m.id];
              const t = tid ? TEMPLATES.find((x) => x.id === tid) : null;
              return (
                <tr key={m.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3 font-medium text-gray-900">{m.label}</td>
                  <td className="px-4 py-3 text-gray-700">
                    {t ? t.name : <span className="text-gray-400">— default —</span>}
                  </td>
                  <td className="px-4 py-3">
                    {!t ? (
                      <span className="text-xs text-gray-400">Default dashboard</span>
                    ) : m.wired ? (
                      <Badge className="bg-green-100 text-green-700 hover:bg-green-100 border-0 text-[11px]">
                        <CheckCircle2 className="w-3 h-3 mr-1" /> Live data
                      </Badge>
                    ) : (
                      <Badge className="bg-amber-100 text-amber-700 hover:bg-amber-100 border-0 text-[11px]">
                        Assigned (mock data)
                      </Badge>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {t && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-xs text-red-600 hover:text-red-700 hover:bg-red-50"
                        onClick={() => setAssignment(m.id, null)}
                      >
                        Remove
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Preview dialog */}
      {previewing && (
        <Dialog open={true} onOpenChange={() => setPreviewing(null)}>
          <DialogContent className="max-w-[95vw] w-[1400px] max-h-[90vh] overflow-y-auto p-0">
            <DialogHeader className="px-6 pt-5 pb-3 border-b sticky top-0 bg-white z-10">
              <DialogTitle className="flex items-center gap-2">
                {previewing.name}
                <Badge variant="outline" className="text-[10px]">{previewing.tagline}</Badge>
              </DialogTitle>
              <DialogDescription className="text-xs">
                Preview rendered with sample data — actual OPD data is used when assigned.
              </DialogDescription>
            </DialogHeader>
            <div className="p-4">
              {previewing.id === "live-ops-console" && <LiveOpsConsole data={PREVIEW_DATA} />}
              {previewing.id === "triage-action-center" && <TriageActionCenter data={PREVIEW_DATA} />}
              {previewing.id === "patient-flow-pipeline" && <PatientFlowPipeline data={PREVIEW_DATA} />}
            </div>
            <DialogFooter className="px-6 py-3 border-t sticky bottom-0 bg-white">
              <Button variant="outline" onClick={() => setPreviewing(null)}>
                Close
              </Button>
              <Button
                onClick={() => {
                  setAssigning(previewing);
                  setPreviewing(null);
                }}
              >
                Assign this template
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Assign dialog */}
      {assigning && (
        <AssignDialog
          template={assigning}
          assignments={assignments}
          onClose={() => setAssigning(null)}
        />
      )}
    </div>
  );
}

function AssignDialog({
  template,
  assignments,
  onClose,
}: {
  template: DashboardTemplate;
  assignments: AssignmentMap;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(
    () =>
      new Set(
        Object.entries(assignments)
          .filter(([, v]) => v === template.id)
          .map(([m]) => m),
      ),
  );

  const toggle = (id: string) => {
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };

  const save = () => {
    // Apply to selected modules; remove this template from any module that was previously
    // assigned to it but is no longer selected.
    const previouslyAssigned = Object.entries(assignments)
      .filter(([, v]) => v === template.id)
      .map(([m]) => m);
    previouslyAssigned.forEach((m) => {
      if (!selected.has(m)) setAssignment(m, null);
    });
    selected.forEach((m) => setAssignment(m, template.id));
    onClose();
  };

  return (
    <Dialog open={true} onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Assign "{template.name}"</DialogTitle>
          <DialogDescription>
            Choose which modules should use this dashboard template. Currently only OPD renders the
            template against live data — others show a placeholder until wired.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-80 overflow-y-auto border rounded-md divide-y">
          {ASSIGNABLE_MODULES.map((m) => {
            const checked = selected.has(m.id);
            const otherTemplate = assignments[m.id];
            const conflict = otherTemplate && otherTemplate !== template.id;
            return (
              <label
                key={m.id}
                className={`flex items-center gap-3 px-3 py-2.5 cursor-pointer hover:bg-gray-50 ${
                  checked ? "bg-blue-50/50" : ""
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggle(m.id)}
                  className="w-4 h-4"
                />
                <div className="flex-1">
                  <div className="text-sm font-medium text-gray-900">{m.label}</div>
                  <div className="text-xs text-gray-500 flex items-center gap-2">
                    {m.wired ? (
                      <span className="text-green-600">Live data wired</span>
                    ) : (
                      <span className="text-amber-600">Placeholder only</span>
                    )}
                    {conflict && (
                      <span className="text-gray-500">
                        · currently:{" "}
                        {ASSIGNABLE_MODULES.find((x) => x.id === m.id)?.label} →{" "}
                        <span className="font-medium">
                          {TEMPLATES.find((x) => x.id === otherTemplate)?.name}
                        </span>{" "}
                        (will be replaced)
                      </span>
                    )}
                  </div>
                </div>
              </label>
            );
          })}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            <X className="w-4 h-4 mr-1" /> Cancel
          </Button>
          <Button onClick={save}>Save Assignments</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PreviewTile({ template }: { template: DashboardTemplate }) {
  if (template.theme === "dark-terminal") {
    return (
      <div className="w-full h-full p-3 font-mono text-[8px] text-teal-400 flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <div className="w-1.5 h-1.5 rounded-full bg-teal-400 animate-pulse" />
          <span className="opacity-70">HIMS LIVE OPS · 10:42 IST</span>
        </div>
        <div className="grid grid-cols-4 gap-1.5 text-slate-300">
          {["VISITS 142", "REV ₹3.8L", "WAIT 28m", "Rx 8"].map((m) => (
            <div key={m} className="border-l border-slate-700 pl-1.5 text-[7px]">
              {m}
            </div>
          ))}
        </div>
        <div className="flex-1 flex gap-1.5">
          <div className="flex-1 border border-slate-700 rounded-sm bg-slate-900/50 p-1 space-y-0.5">
            {["T-029 With Dr", "T-030 Triage", "T-031 Pharmacy", "T-032 Reg"].map((r) => (
              <div key={r} className="text-[7px] text-slate-400 flex justify-between">
                <span>{r}</span>
                <span className="text-amber-400">28m</span>
              </div>
            ))}
          </div>
          <div className="w-12 border border-slate-700 rounded-sm bg-slate-900/50 p-1 space-y-0.5">
            <div className="text-[7px] text-slate-400">Dr.M</div>
            <div className="text-[7px] text-slate-400">Dr.I</div>
            <div className="text-[7px] text-slate-400">Dr.K</div>
          </div>
        </div>
      </div>
    );
  }
  if (template.theme === "light-inbox") {
    return (
      <div className="w-full h-full p-3 text-[8px] text-gray-700 flex gap-1.5">
        <div className="w-12 bg-white rounded border border-gray-200 p-1 space-y-1">
          <div className="text-[7px] font-semibold text-blue-600">Inbox 6</div>
          <div className="text-[6px] text-gray-500">Resolved</div>
        </div>
        <div className="flex-1 space-y-1">
          {[
            { t: "Dr. Iyer behind", u: "red" },
            { t: "Rx backlog", u: "amber" },
            { t: "Awaiting payment", u: "blue" },
          ].map((it) => (
            <div
              key={it.t}
              className={`bg-white rounded border-l-2 ${
                it.u === "red"
                  ? "border-l-red-500"
                  : it.u === "amber"
                  ? "border-l-amber-500"
                  : "border-l-blue-500"
              } border border-gray-200 p-1`}
            >
              <div className="text-[7px] font-semibold text-gray-900">{it.t}</div>
              <div className="text-[6px] text-gray-500">2 actions available</div>
            </div>
          ))}
        </div>
      </div>
    );
  }
  // dark-pipeline
  return (
    <div className="w-full h-full p-3 text-[8px] text-zinc-400 flex flex-col">
      <div className="flex items-center gap-1.5 mb-2">
        <div className="w-1.5 h-1.5 rounded-full bg-teal-400 animate-pulse" />
        <span className="font-mono">OPD PIPELINE</span>
      </div>
      <div className="flex-1 flex items-center gap-1">
        {[
          { n: "Reg", c: 22, color: "teal" },
          { n: "Triage", c: 14, color: "orange" },
          { n: "Doc", c: 9, color: "amber" },
          { n: "Inv", c: 12, color: "amber" },
          { n: "Pharm", c: 8, color: "teal" },
        ].map((s, i) => (
          <div key={s.n} className="contents">
            <div
              className={`flex-1 h-16 rounded border bg-zinc-900/40 p-1 flex flex-col justify-between ${
                s.color === "amber"
                  ? "border-amber-500/40 text-amber-400"
                  : s.color === "orange"
                  ? "border-orange-500/40 text-orange-400"
                  : "border-teal-500/40 text-teal-400"
              }`}
            >
              <div className="text-[6px] uppercase tracking-wider opacity-70">{s.n}</div>
              <div className="text-sm font-light leading-none">{s.c}</div>
            </div>
            {i < 4 && <div className="w-1 h-px bg-zinc-700" />}
          </div>
        ))}
      </div>
    </div>
  );
}
