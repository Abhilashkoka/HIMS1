/**
 * Shared URL-prefix → module-key map used by:
 *   - the frontend `<ModuleGate>` route guard, to render a friendly
 *     "module disabled" screen on direct navigation.
 *   - the backend `requireModuleEnabled` middleware, to 403 API requests
 *     for disabled modules with `{ error: "MODULE_DISABLED", … }`.
 *
 * Both consumers strip the API mount prefix (`/api`) before matching, so
 * the same prefixes work for client routes (`/patients`) and for the
 * Express router that lives under `/api/patients`.
 *
 * Order matters: the longest matching prefix wins (e.g. `/ipd/advance-…`
 * is checked before `/ipd`). Keep more specific entries above more
 * general ones, OR rely on `findModuleForPath` which sorts by length.
 *
 * Adding a new module:
 *   1. Add a row to MODULE_REGISTRY in `module-registry.ts`.
 *   2. Add the URL prefixes here so the gate can find it.
 *   3. (Frontend only) ensure Sidebar's MODULE_MAP also covers the
 *      sidebar item href so the menu hides when disabled.
 */
export interface ModulePathEntry {
  prefix: string;
  moduleKey: string;
}

export const MODULE_PATH_MAP: ReadonlyArray<ModulePathEntry> = [
  // IPD must come before nothing here, but the longest-match resolver
  // handles ordering; this is purely for readability.
  { prefix: "/ipd/advance-deposits", moduleKey: "ipd" },
  { prefix: "/ipd/patient", moduleKey: "ipd" },
  { prefix: "/ipd/admissions", moduleKey: "ipd" },
  { prefix: "/ipd", moduleKey: "ipd" },
  { prefix: "/opd/module", moduleKey: "opd" },
  { prefix: "/opd/consultation", moduleKey: "opd" },
  { prefix: "/opd/visits", moduleKey: "opd" },
  { prefix: "/opd/prescriptions", moduleKey: "opd" },
  { prefix: "/opd", moduleKey: "opd" },
  { prefix: "/book-appointments", moduleKey: "opd" },
  { prefix: "/appointments", moduleKey: "opd" },
  { prefix: "/operation-theater", moduleKey: "ot" },
  { prefix: "/ot", moduleKey: "ot" },
  { prefix: "/pathology", moduleKey: "pathology" },
  { prefix: "/radiology", moduleKey: "radiology" },
  { prefix: "/doctors", moduleKey: "doctors" },
  { prefix: "/inventory", moduleKey: "inventory" },
  { prefix: "/budget-control", moduleKey: "inventory" },
  { prefix: "/pharmacy", moduleKey: "pharmacy" },
  { prefix: "/tpa-insurance", moduleKey: "tpa_master" },
  { prefix: "/billing", moduleKey: "billing" },
  { prefix: "/finance", moduleKey: "billing" },
  { prefix: "/financial-reports", moduleKey: "billing" },
  { prefix: "/blood-bank", moduleKey: "blood_bank" },
  { prefix: "/fleet", moduleKey: "fleet" },
  { prefix: "/duty-roster", moduleKey: "duty_roster" },
  { prefix: "/roster", moduleKey: "duty_roster" },
  { prefix: "/hr", moduleKey: "hr" },
  { prefix: "/referral-management", moduleKey: "referral" },
  { prefix: "/referral", moduleKey: "referral" },
  { prefix: "/crm/leads", moduleKey: "crm_leads" },
  { prefix: "/crm/accounts", moduleKey: "crm_accounts" },
  { prefix: "/crm/pipelines", moduleKey: "crm_pipelines" },
  { prefix: "/crm/deals", moduleKey: "crm_deals" },
  { prefix: "/crm/campaigns", moduleKey: "crm_campaigns" },
  { prefix: "/crm/proposals", moduleKey: "crm_proposals" },
  { prefix: "/crm/onboarding", moduleKey: "crm_onboarding" },
  { prefix: "/crm/partners", moduleKey: "crm_partners" },
  { prefix: "/crm/reports", moduleKey: "crm_reports" },
  { prefix: "/crm", moduleKey: "crm" },
  { prefix: "/patients", moduleKey: "patients" },
];

const SORTED_PATHS: ReadonlyArray<ModulePathEntry> = [...MODULE_PATH_MAP].sort(
  (a, b) => b.prefix.length - a.prefix.length,
);

/**
 * Match a URL path to a module key, longest-prefix-wins. Returns null when
 * the path doesn't belong to a gateable module (e.g. `/auth/login`,
 * `/admin/module-toggles`, the dashboard root). Callers MUST pass the path
 * without any `/api` prefix.
 */
export function findModuleForPath(path: string): string | null {
  for (const entry of SORTED_PATHS) {
    if (path === entry.prefix || path.startsWith(entry.prefix + "/")) {
      return entry.moduleKey;
    }
  }
  return null;
}
