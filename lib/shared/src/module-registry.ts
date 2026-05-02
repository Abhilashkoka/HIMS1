/**
 * Shared registry of toggleable HMS modules.
 *
 * Single source of truth for the org/branch on/off switches in Settings → Modules.
 * The frontend Sidebar, the backend `/auth/permissions` endpoint, the admin
 * "Modules" tab, and any future `requireModuleEnabled()` middleware all read
 * from this list so a new module gets a switch automatically by adding one
 * entry here.
 *
 * `key` MUST match the RBAC `module_key` used in `MODULE_MAP` on the sidebar
 * and the permissions returned by `/auth/permissions` so disabling a module
 * here also hides it from the navigation for non-admin users.
 *
 * `defaultEnabled` is the value used when neither an org-level nor a
 * branch-level row exists in `module_toggles`. New tenants see all modules
 * enabled by default — no migration is needed when this list grows.
 */

export type ModuleCategory =
  | "clinical"
  | "billing"
  | "operations"
  | "crm"
  | "admin";

export interface ModuleRegistryEntry {
  /** Stable RBAC module_key used across sidebar, permissions, and toggles. */
  key: string;
  /** Human-readable label shown in the Settings → Modules toggle list. */
  label: string;
  /** Short description shown beside the toggle. */
  description: string;
  /** Group used to bucket the toggles in the UI. */
  category: ModuleCategory;
  /**
   * True if the module is on by default for tenants that have no row in
   * `module_toggles`. Almost every module ships enabled; flip to false only
   * for modules that should require explicit opt-in.
   */
  defaultEnabled: boolean;
  /**
   * If true, the module cannot be disabled from the UI (e.g. core admin
   * surfaces). The toggle is rendered as disabled with a tooltip.
   */
  required?: boolean;
}

export const MODULE_REGISTRY: ReadonlyArray<ModuleRegistryEntry> = [
  // Clinical
  { key: "patients", label: "Patients", description: "Patient registration, demographics, and history.", category: "clinical", defaultEnabled: true },
  { key: "opd", label: "OPD", description: "Outpatient queues, consultations, prescriptions.", category: "clinical", defaultEnabled: true },
  { key: "ipd", label: "IPD", description: "Inpatient admissions, ward stays, deposits.", category: "clinical", defaultEnabled: true },
  { key: "ot", label: "Operation Theater", description: "OT scheduling and rooms.", category: "clinical", defaultEnabled: true },
  { key: "pathology", label: "Pathology", description: "Lab orders, samples, results.", category: "clinical", defaultEnabled: true },
  { key: "radiology", label: "Radiology", description: "Imaging orders and reports.", category: "clinical", defaultEnabled: true },
  { key: "blood_bank", label: "Blood Bank", description: "Donor and inventory management.", category: "clinical", defaultEnabled: true },
  { key: "doctors", label: "Doctors", description: "Doctor master and schedules.", category: "clinical", defaultEnabled: true },
  { key: "pharmacy", label: "Pharmacy", description: "Dispensing, returns, formulary, MTM.", category: "clinical", defaultEnabled: true },
  { key: "referral", label: "Referral Management", description: "Inbound/outbound referrals and tracking.", category: "clinical", defaultEnabled: true },

  // Operations
  { key: "inventory", label: "Inventory", description: "Stock, indents, GRN, vendor portal.", category: "operations", defaultEnabled: true },
  { key: "fleet", label: "Fleet & Ambulance", description: "Vehicles, dispatch, fuel logs.", category: "operations", defaultEnabled: true },
  { key: "duty_roster", label: "Duty Roster", description: "Shifts, attendance, locum coverage.", category: "operations", defaultEnabled: true },
  { key: "hr", label: "Human Resources", description: "Staff records, payroll inputs.", category: "operations", defaultEnabled: true },
  { key: "dashboard", label: "Dashboard", description: "Real-time operational dashboards.", category: "operations", defaultEnabled: true, required: true },

  // Billing & finance
  { key: "billing", label: "Billing", description: "Invoices, receipts, refunds.", category: "billing", defaultEnabled: true },
  { key: "tpa_master", label: "TPA / Insurance", description: "TPA master, preauth, claims.", category: "billing", defaultEnabled: true },

  // CRM
  { key: "crm", label: "CRM (umbrella)", description: "Enables the full CRM workspace.", category: "crm", defaultEnabled: true },
  { key: "crm_leads", label: "CRM • Leads", description: "Lead capture and qualification.", category: "crm", defaultEnabled: true },
  { key: "crm_accounts", label: "CRM • Accounts", description: "Customer accounts and health.", category: "crm", defaultEnabled: true },
  { key: "crm_pipelines", label: "CRM • Pipelines", description: "Pipeline configuration.", category: "crm", defaultEnabled: true },
  { key: "crm_deals", label: "CRM • Deals", description: "Deals, stages, AI win probability.", category: "crm", defaultEnabled: true },
  { key: "crm_campaigns", label: "CRM • Campaigns", description: "Outbound campaigns and lists.", category: "crm", defaultEnabled: true },
  { key: "crm_proposals", label: "CRM • Proposals", description: "Proposal builder and approvals.", category: "crm", defaultEnabled: true },
  { key: "crm_onboarding", label: "CRM • Onboarding", description: "Account onboarding workflows.", category: "crm", defaultEnabled: true },
  { key: "crm_partners", label: "CRM • Partners", description: "Partner directory and incentives.", category: "crm", defaultEnabled: true },
  { key: "crm_reports", label: "CRM • Reports", description: "CRM analytics and reports.", category: "crm", defaultEnabled: true },

  // Admin (cannot be disabled — required to manage other toggles)
  { key: "settings", label: "Settings & Administration", description: "Required to manage all other toggles. Cannot be disabled.", category: "admin", defaultEnabled: true, required: true },
];

const KEYS = new Set(MODULE_REGISTRY.map((m) => m.key));

/** Lookup helper used by the resolver service. Returns the entry or null. */
export function getModuleEntry(moduleKey: string): ModuleRegistryEntry | null {
  for (const m of MODULE_REGISTRY) if (m.key === moduleKey) return m;
  return null;
}

/** True if `moduleKey` is a known toggleable module. */
export function isKnownModuleKey(moduleKey: string): boolean {
  return KEYS.has(moduleKey);
}

/** True if `moduleKey` is required and cannot be disabled. */
export function isRequiredModule(moduleKey: string): boolean {
  return getModuleEntry(moduleKey)?.required === true;
}

/** Default enabled state for a module key. Unknown keys default to enabled. */
export function getModuleDefault(moduleKey: string): boolean {
  const entry = getModuleEntry(moduleKey);
  if (!entry) return true;
  return entry.defaultEnabled;
}

export const MODULE_CATEGORY_ORDER: ReadonlyArray<{ id: ModuleCategory; label: string }> = [
  { id: "clinical", label: "Clinical" },
  { id: "operations", label: "Operations" },
  { id: "billing", label: "Billing & Finance" },
  { id: "crm", label: "CRM" },
  { id: "admin", label: "Administration" },
];
