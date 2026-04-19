// Module tab styling library.
//
// Modules expose multiple sub-screens via a tab strip. Different modules in
// the codebase historically used different visual styles (underline / boxed /
// segmented / folder). We surface those as named, themable variants so a
// super-admin can either harmonize one style across the whole app or pick a
// style per-module.

export type TabStyleId =
  | "underline" // colored bottom border on active tab (OPD / Billing / Radiology)
  | "segmented" // shadcn-style segmented control with active pill (IPD / Pathology)
  | "boxed" // muted bg strip, active = white card with shadow (Pharmacy / Inventory)
  | "folder" // rounded-top folder tabs (HR)
  | "minimal"; // just colored text + dot indicator, no chrome

export interface TabStyleMeta {
  id: TabStyleId;
  label: string;
  description: string;
}

export const TAB_STYLES: TabStyleMeta[] = [
  {
    id: "underline",
    label: "Underline",
    description: "Active tab marked by a colored bottom border. Calm and traditional.",
  },
  {
    id: "segmented",
    label: "Segmented",
    description: "Active tab is a filled pill inside a muted strip. Modern and compact.",
  },
  {
    id: "boxed",
    label: "Boxed",
    description: "Tabs sit inside a muted container; active tab is a white card with shadow.",
  },
  {
    id: "folder",
    label: "Folder",
    description: "Rounded-top folder tabs. Familiar from desktop applications.",
  },
  {
    id: "minimal",
    label: "Minimal",
    description: "Just colored text on active. Maximum content space.",
  },
];

export const TAB_STYLE_IDS: TabStyleId[] = TAB_STYLES.map((s) => s.id);

// Stable catalog of modules that have customizable tab strips. Keys are short
// identifiers used as cache keys in the spec. Add an entry here when a new
// module migrates to <ModuleTabs/>.
export interface ModuleCatalogEntry {
  id: string;
  label: string;
  description: string;
}

// Static fallback. The settings UI also fetches the live list from
// `/api/rbac/modules` and merges in any new modules added after release.
export const MODULE_CATALOG: ModuleCatalogEntry[] = [
  { id: "opd", label: "OPD", description: "Outpatient department, registration & visits" },
  { id: "ipd", label: "IPD", description: "Inpatient department & ward management" },
  { id: "pharmacy", label: "Pharmacy", description: "Dispensing, formulary, inventory" },
  { id: "inventory", label: "Inventory", description: "Stock, indents, vendors" },
  { id: "lab", label: "Laboratory", description: "Lab orders, samples, results" },
  { id: "radiology", label: "Radiology", description: "Imaging orders & reports" },
  { id: "finance", label: "Finance", description: "Ledger, AR/AP, GST & reports" },
  { id: "hr", label: "HR & Staff", description: "Staff, attendance, payroll" },
  { id: "billing", label: "Billing", description: "Invoices, payments, claims" },
  { id: "referral", label: "Referral", description: "Inter-facility referrals" },
  { id: "procedures", label: "Procedures", description: "Procedure & OT management" },
  { id: "ambulance", label: "Ambulance", description: "Fleet & dispatch" },
  { id: "dashboard", label: "Dashboard", description: "Executive overview" },
  { id: "admin", label: "Administration", description: "System & user administration" },
  // Legacy alias kept for back-compat with existing per-module style entries.
  { id: "pathology", label: "Pathology", description: "Lab orders (legacy alias for lab)" },
];

export const DEFAULT_GLOBAL_TAB_STYLE: TabStyleId = "underline";

export type TabStyleMode = "global" | "per_module";
