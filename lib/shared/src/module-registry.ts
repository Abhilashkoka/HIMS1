/**
 * Shared registry of toggleable HMS modules — the SINGLE SOURCE OF TRUTH.
 *
 * Adding a new module means adding **one entry** here. From this entry the
 * platform automatically derives:
 *   - The Settings → Modules toggle list (Org/Branch on/off switch).
 *   - The frontend sidebar gating (`MODULE_MAP` is derived from `paths`).
 *   - The backend `moduleGate` middleware path map (also from `paths`),
 *     which 403s non-admin API requests when the module is disabled.
 *   - The frontend `<ModuleGate>` route guard for direct navigation.
 *   - `/auth/permissions` → `disabledModules` for the caller.
 *
 * `key` MUST match the RBAC `module_key` returned by `/auth/permissions`
 * so disabling a module here also revokes any per-permission grant on it.
 *
 * `paths` lists the URL prefixes that belong to the module. These work
 * for BOTH the client-side router (e.g. `/patients`, `/patients/:id`) and
 * the Express API router under `/api` (e.g. a request to `/api/patients`
 * is matched as `/patients` after the `/api` prefix is stripped). List
 * the most specific prefixes first if any other module nests under a
 * common parent — `findModuleForPath` resolves longest-prefix-wins.
 *
 * `defaultEnabled` is the value used when neither an org-level nor a
 * branch-level row exists in `module_toggles`. New tenants see all
 * modules enabled by default — no migration is needed when this list grows.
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
  /**
   * URL prefixes owned by this module. The first entry (if present) is
   * also treated as the canonical sidebar href so the Sidebar can derive
   * its `MODULE_MAP` from this list. List specific prefixes first; the
   * longest-match resolver handles ordering across modules.
   *
   * Required modules and modules that aren't surfaced as routes at all
   * (e.g. `dashboard` shares the root `/` route which is not gated) may
   * omit this field.
   */
  paths?: ReadonlyArray<string>;
}

export const MODULE_REGISTRY: ReadonlyArray<ModuleRegistryEntry> = [
  // Clinical
  { key: "patients", label: "Patients", description: "Patient registration, demographics, and history.", category: "clinical", defaultEnabled: true, paths: ["/patients"] },
  { key: "opd", label: "OPD", description: "Outpatient queues, consultations, prescriptions.", category: "clinical", defaultEnabled: true, paths: ["/opd/module", "/opd/consultation", "/opd/visits", "/opd/prescriptions", "/opd", "/book-appointments", "/appointments"] },
  { key: "ipd", label: "IPD", description: "Inpatient admissions, ward stays, deposits.", category: "clinical", defaultEnabled: true, paths: ["/ipd/advance-deposits", "/ipd/patient", "/ipd/admissions", "/ipd"] },
  { key: "ot", label: "Operation Theater", description: "OT scheduling and rooms.", category: "clinical", defaultEnabled: true, paths: ["/operation-theater", "/ot"] },
  { key: "pathology", label: "Pathology", description: "Lab orders, samples, results.", category: "clinical", defaultEnabled: true, paths: ["/pathology"] },
  { key: "radiology", label: "Radiology", description: "Imaging orders and reports.", category: "clinical", defaultEnabled: true, paths: ["/radiology"] },
  { key: "blood_bank", label: "Blood Bank", description: "Donor and inventory management.", category: "clinical", defaultEnabled: true, paths: ["/blood-bank"] },
  { key: "doctors", label: "Doctors", description: "Doctor master and schedules.", category: "clinical", defaultEnabled: true, paths: ["/doctors"] },
  { key: "pharmacy", label: "Pharmacy", description: "Dispensing, returns, formulary, MTM.", category: "clinical", defaultEnabled: true, paths: ["/pharmacy"] },
  { key: "referral", label: "Referral Management", description: "Inbound/outbound referrals and tracking.", category: "clinical", defaultEnabled: true, paths: ["/referral-management", "/referral"] },
  // Addon — opt-in. The vc gate in `vcFeatureGuard` is stricter than the
  // generic moduleGate (admins are NOT exempted) because VC is sold as a
  // paid addon: orgs that haven't enabled it must be blocked at the API
  // edge regardless of caller role.
  { key: "vc", label: "Virtual Consultation", description: "Telemedicine: video consultations, AI assist, subscriptions, corporate plans.", category: "clinical", defaultEnabled: false, paths: ["/vc"] },
  { key: "physio", label: "Physiotherapy & Rehabilitation", description: "Referrals, assessments, treatment plans, session notes, HEP, IPD rehab protocols, outcome tracking, and AI-assisted clinical workflows.", category: "clinical", defaultEnabled: false, paths: ["/physio"] },
  { key: "mch", label: "Mother & Child Care", description: "Fertility (IUI/IVF) → Pregnancy → ANC → Labor & Delivery → NICU → Pediatrics. Auto-activates for fertility specialists, gynecologists, pediatricians.", category: "clinical", defaultEnabled: true, paths: ["/mch"] },

  // Operations
  { key: "inventory", label: "Inventory", description: "Stock, indents, GRN, vendor portal.", category: "operations", defaultEnabled: true, paths: ["/inventory", "/budget-control"] },
  { key: "fleet", label: "Fleet & Ambulance", description: "Vehicles, dispatch, fuel logs.", category: "operations", defaultEnabled: true, paths: ["/fleet"] },
  { key: "duty_roster", label: "Duty Roster", description: "Shifts, attendance, locum coverage.", category: "operations", defaultEnabled: true, paths: ["/duty-roster", "/roster"] },
  { key: "hr", label: "Human Resources", description: "Staff records, payroll inputs.", category: "operations", defaultEnabled: true, paths: ["/hr"] },
  { key: "dashboard", label: "Dashboard", description: "Real-time operational dashboards.", category: "operations", defaultEnabled: true, required: true },

  // Billing & finance
  { key: "billing", label: "Billing", description: "Invoices, receipts, refunds.", category: "billing", defaultEnabled: true, paths: ["/billing", "/finance", "/financial-reports"] },
  { key: "tpa_master", label: "TPA / Insurance", description: "TPA master, preauth, claims.", category: "billing", defaultEnabled: true, paths: ["/tpa-insurance"] },

  // CRM
  { key: "crm", label: "CRM (umbrella)", description: "Enables the full CRM workspace.", category: "crm", defaultEnabled: true, paths: ["/crm"] },
  { key: "crm_leads", label: "CRM • Leads", description: "Lead capture and qualification.", category: "crm", defaultEnabled: true, paths: ["/crm/leads"] },
  { key: "crm_accounts", label: "CRM • Accounts", description: "Customer accounts and health.", category: "crm", defaultEnabled: true, paths: ["/crm/accounts"] },
  { key: "crm_pipelines", label: "CRM • Pipelines", description: "Pipeline configuration.", category: "crm", defaultEnabled: true, paths: ["/crm/pipelines"] },
  { key: "crm_deals", label: "CRM • Deals", description: "Deals, stages, AI win probability.", category: "crm", defaultEnabled: true, paths: ["/crm/deals"] },
  { key: "crm_campaigns", label: "CRM • Campaigns", description: "Outbound campaigns and lists.", category: "crm", defaultEnabled: true, paths: ["/crm/campaigns"] },
  { key: "crm_proposals", label: "CRM • Proposals", description: "Proposal builder and approvals.", category: "crm", defaultEnabled: true, paths: ["/crm/proposals"] },
  { key: "crm_onboarding", label: "CRM • Onboarding", description: "Account onboarding workflows.", category: "crm", defaultEnabled: true, paths: ["/crm/onboarding"] },
  { key: "crm_partners", label: "CRM • Partners", description: "Partner directory and incentives.", category: "crm", defaultEnabled: true, paths: ["/crm/partners"] },
  { key: "crm_reports", label: "CRM • Reports", description: "CRM analytics and reports.", category: "crm", defaultEnabled: true, paths: ["/crm/reports"] },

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
