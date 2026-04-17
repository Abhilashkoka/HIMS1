export interface DashboardData {
  today: {
    total_visits: number;
    status_breakdown: Record<string, number>;
    total_collected: number;
    paying_visits: number;
    pending_investigations: number;
    pending_prescriptions: number;
  };
  wait_times: {
    avg_registration_to_nurse_min: number;
    avg_nurse_to_consultation_min: number;
  };
  doctor_utilization: {
    doctor_id: number;
    doctor_name: string;
    total_visits: string;
    completed: string;
    in_progress: string;
  }[];
  week_trend: { date: string; visits: string; revenue: string }[];
}

export type TemplateId = "live-ops-console" | "triage-action-center" | "patient-flow-pipeline";

export interface DashboardTemplate {
  id: TemplateId;
  name: string;
  tagline: string;
  description: string;
  bestFor: string[];
  theme: "dark-terminal" | "light-inbox" | "dark-pipeline";
  preview: {
    bg: string;
    accent: string;
  };
}

export const TEMPLATES: DashboardTemplate[] = [
  {
    id: "live-ops-console",
    name: "Live Ops Console",
    tagline: "Mission-control terminal",
    description:
      "Dense, monospace ops board with always-on live queue, provider utilization rail and an event ticker. Designed for control rooms and large displays.",
    bestFor: ["Front-desk wall display", "OPD floor lead", "Night-shift command"],
    theme: "dark-terminal",
    preview: { bg: "#0f172a", accent: "#2dd4bf" },
  },
  {
    id: "triage-action-center",
    name: "Triage Action Center",
    tagline: "Inbox-style action queue",
    description:
      "Clean, light, list-first layout that surfaces what needs human action — bottlenecks, overdue waits, pending bills — with one-click resolutions.",
    bestFor: ["Operations manager", "OPD coordinator", "Daily morning huddle"],
    theme: "light-inbox",
    preview: { bg: "#fafafa", accent: "#3b82f6" },
  },
  {
    id: "patient-flow-pipeline",
    name: "Patient Flow Pipeline",
    tagline: "Stage-by-stage flow visualization",
    description:
      "Visual pipeline showing patients flowing across registration → triage → doctor → investigations → pharmacy → discharge with bottleneck heatmap.",
    bestFor: ["Medical director", "Process improvement", "Capacity planning"],
    theme: "dark-pipeline",
    preview: { bg: "#0f0f11", accent: "#14b8a6" },
  },
];

export const TEMPLATE_BY_ID: Record<TemplateId, DashboardTemplate> = TEMPLATES.reduce(
  (acc, t) => ({ ...acc, [t.id]: t }),
  {} as Record<TemplateId, DashboardTemplate>,
);

export interface ModuleOption {
  id: string;
  label: string;
  href: string;
  wired: boolean;
}

export const ASSIGNABLE_MODULES: ModuleOption[] = [
  { id: "opd", label: "OPD Module", href: "/opd/module", wired: true },
  { id: "ipd", label: "IPD", href: "/ipd", wired: false },
  { id: "ot", label: "Operation Theater", href: "/operation-theater", wired: false },
  { id: "pathology", label: "Pathology", href: "/pathology", wired: false },
  { id: "radiology", label: "Radiology", href: "/radiology", wired: false },
  { id: "pharmacy", label: "Pharmacy", href: "/pharmacy", wired: false },
  { id: "blood_bank", label: "Blood Bank", href: "/blood-bank", wired: false },
  { id: "fleet", label: "Fleet & Ambulance", href: "/fleet", wired: false },
  { id: "billing", label: "Billing", href: "/billing", wired: false },
  { id: "inventory", label: "Inventory", href: "/inventory", wired: false },
  { id: "hr", label: "Human Resources", href: "/hr", wired: false },
  { id: "doctors", label: "Doctors", href: "/doctors", wired: false },
];

const STORAGE_KEY = "hims_dashboard_template_assignments_v1";
const EVENT_NAME = "hims:dashboard-template-changed";

export type AssignmentMap = Partial<Record<string, TemplateId>>;

export function getAssignments(): AssignmentMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const clean: AssignmentMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && (v as TemplateId) in TEMPLATE_BY_ID) {
        clean[k] = v as TemplateId;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function getAssignment(moduleId: string): TemplateId | null {
  const a = getAssignments();
  const v = a[moduleId];
  return v && TEMPLATE_BY_ID[v as TemplateId] ? (v as TemplateId) : null;
}

export function setAssignment(moduleId: string, templateId: TemplateId | null) {
  if (typeof window === "undefined") return;
  const a = getAssignments();
  if (templateId === null) {
    delete a[moduleId];
  } else {
    a[moduleId] = templateId;
  }
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(a));
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { moduleId, templateId } }));
}

export function subscribeAssignments(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb();
  const storageHandler = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY || e.key === null) cb();
  };
  window.addEventListener(EVENT_NAME, handler);
  window.addEventListener("storage", storageHandler);
  return () => {
    window.removeEventListener(EVENT_NAME, handler);
    window.removeEventListener("storage", storageHandler);
  };
}
