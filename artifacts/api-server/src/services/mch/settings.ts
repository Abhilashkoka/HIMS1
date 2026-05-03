import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensureMchTables } from "./bootstrap";

/**
 * Read/write helpers for the MCH module master flags persisted on
 * `org_settings`. Mirrors the physio settings pattern.
 *
 * Sub-module flags allow per-tenant suppression of specific phases
 * (e.g. a fertility-only clinic may disable NICU/Pediatrics).
 */

const ORG_ID_FALLBACK = 1;

export interface MchSettings {
  mchModuleEnabled: boolean;
  mchEnabledBranches: number[];
  mchEnabledAt: string | null;
  mchDisabledAt: string | null;
  mchEnabledBy: number | null;
  mchFertilityEnabled: boolean;
  mchAncEnabled: boolean;
  mchDeliveryEnabled: boolean;
  mchNicuEnabled: boolean;
  mchPediatricsEnabled: boolean;
  mchPatientPwaEnabled: boolean;
  mch3dVisualizationsEnabled: boolean;
  mchAutoActivateBySpecialty: boolean;
}

const DEFAULTS: MchSettings = {
  mchModuleEnabled: true,
  mchEnabledBranches: [],
  mchEnabledAt: null,
  mchDisabledAt: null,
  mchEnabledBy: null,
  mchFertilityEnabled: true,
  mchAncEnabled: true,
  mchDeliveryEnabled: true,
  mchNicuEnabled: true,
  mchPediatricsEnabled: true,
  mchPatientPwaEnabled: true,
  mch3dVisualizationsEnabled: true,
  mchAutoActivateBySpecialty: true,
};

interface RawRow {
  mch_module_enabled: boolean | null;
  mch_enabled_branches: unknown;
  mch_enabled_at: Date | string | null;
  mch_disabled_at: Date | string | null;
  mch_enabled_by: number | null;
  mch_fertility_enabled: boolean | null;
  mch_anc_enabled: boolean | null;
  mch_delivery_enabled: boolean | null;
  mch_nicu_enabled: boolean | null;
  mch_pediatrics_enabled: boolean | null;
  mch_patient_pwa_enabled: boolean | null;
  mch_3d_visualizations_enabled: boolean | null;
  mch_auto_activate_by_specialty: boolean | null;
}

function rowToSettings(row: RawRow | undefined): MchSettings {
  if (!row) return { ...DEFAULTS };
  const branches = Array.isArray(row.mch_enabled_branches)
    ? (row.mch_enabled_branches.filter((v) => typeof v === "number") as number[])
    : [];
  const toIso = (v: Date | string | null): string | null =>
    v == null ? null : v instanceof Date ? v.toISOString() : String(v);
  const b = (v: boolean | null, def: boolean) => (v == null ? def : v);
  return {
    mchModuleEnabled: b(row.mch_module_enabled, DEFAULTS.mchModuleEnabled),
    mchEnabledBranches: branches,
    mchEnabledAt: toIso(row.mch_enabled_at),
    mchDisabledAt: toIso(row.mch_disabled_at),
    mchEnabledBy: row.mch_enabled_by,
    mchFertilityEnabled: b(row.mch_fertility_enabled, DEFAULTS.mchFertilityEnabled),
    mchAncEnabled: b(row.mch_anc_enabled, DEFAULTS.mchAncEnabled),
    mchDeliveryEnabled: b(row.mch_delivery_enabled, DEFAULTS.mchDeliveryEnabled),
    mchNicuEnabled: b(row.mch_nicu_enabled, DEFAULTS.mchNicuEnabled),
    mchPediatricsEnabled: b(row.mch_pediatrics_enabled, DEFAULTS.mchPediatricsEnabled),
    mchPatientPwaEnabled: b(row.mch_patient_pwa_enabled, DEFAULTS.mchPatientPwaEnabled),
    mch3dVisualizationsEnabled: b(row.mch_3d_visualizations_enabled, DEFAULTS.mch3dVisualizationsEnabled),
    mchAutoActivateBySpecialty: b(row.mch_auto_activate_by_specialty, DEFAULTS.mchAutoActivateBySpecialty),
  };
}

export async function getMchSettings(orgId?: number | null): Promise<MchSettings> {
  await ensureMchTables();
  const id = typeof orgId === "number" ? orgId : ORG_ID_FALLBACK;
  const result = await db.execute(sql`
    SELECT mch_module_enabled, mch_enabled_branches, mch_enabled_at,
           mch_disabled_at, mch_enabled_by,
           mch_fertility_enabled, mch_anc_enabled, mch_delivery_enabled,
           mch_nicu_enabled, mch_pediatrics_enabled,
           mch_patient_pwa_enabled, mch_3d_visualizations_enabled,
           mch_auto_activate_by_specialty
    FROM org_settings WHERE org_id = ${id} LIMIT 1
  `);
  const row = (result as unknown as { rows: RawRow[] }).rows?.[0];
  return rowToSettings(row);
}

export interface MchSettingsUpdate {
  mchModuleEnabled?: boolean;
  mchEnabledBranches?: number[];
  mchFertilityEnabled?: boolean;
  mchAncEnabled?: boolean;
  mchDeliveryEnabled?: boolean;
  mchNicuEnabled?: boolean;
  mchPediatricsEnabled?: boolean;
  mchPatientPwaEnabled?: boolean;
  mch3dVisualizationsEnabled?: boolean;
  mchAutoActivateBySpecialty?: boolean;
  actingUserId?: number | null;
}

export async function updateMchSettings(
  orgId: number | null | undefined,
  patch: MchSettingsUpdate,
): Promise<MchSettings> {
  await ensureMchTables();
  const id = typeof orgId === "number" ? orgId : ORG_ID_FALLBACK;

  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${id})
    ON CONFLICT (org_id) DO NOTHING
  `);

  const setFragments: ReturnType<typeof sql>[] = [];
  if (patch.mchModuleEnabled !== undefined) {
    setFragments.push(sql`mch_module_enabled = ${patch.mchModuleEnabled}`);
    if (patch.mchModuleEnabled) {
      setFragments.push(sql`mch_enabled_at = NOW()`);
      setFragments.push(sql`mch_disabled_at = NULL`);
      if (patch.actingUserId != null) {
        setFragments.push(sql`mch_enabled_by = ${patch.actingUserId}`);
      }
    } else {
      setFragments.push(sql`mch_disabled_at = NOW()`);
    }
  }
  if (patch.mchEnabledBranches !== undefined) {
    const cleaned = patch.mchEnabledBranches.filter((b) => Number.isInteger(b));
    setFragments.push(sql`mch_enabled_branches = ${JSON.stringify(cleaned)}::jsonb`);
  }
  const subFlags: Array<[keyof MchSettingsUpdate, string]> = [
    ["mchFertilityEnabled", "mch_fertility_enabled"],
    ["mchAncEnabled", "mch_anc_enabled"],
    ["mchDeliveryEnabled", "mch_delivery_enabled"],
    ["mchNicuEnabled", "mch_nicu_enabled"],
    ["mchPediatricsEnabled", "mch_pediatrics_enabled"],
    ["mchPatientPwaEnabled", "mch_patient_pwa_enabled"],
    ["mch3dVisualizationsEnabled", "mch_3d_visualizations_enabled"],
    ["mchAutoActivateBySpecialty", "mch_auto_activate_by_specialty"],
  ];
  for (const [key, col] of subFlags) {
    const v = patch[key];
    if (v === undefined) continue;
    setFragments.push(sql.raw(`${col} = ${v ? "TRUE" : "FALSE"}`));
  }

  if (setFragments.length > 0) {
    await db.execute(
      sql`UPDATE org_settings SET ${sql.join(setFragments, sql`, `)} WHERE org_id = ${id}`,
    );
  }

  return getMchSettings(id);
}

export async function resolveMchGate(
  orgId: number | null | undefined,
  branchId: number | null | undefined,
): Promise<{ orgEnabled: boolean; branchEnabled: boolean }> {
  const s = await getMchSettings(orgId);
  const orgEnabled = s.mchModuleEnabled;
  const branchEnabled =
    !orgEnabled
      ? false
      : branchId == null
        ? true
        : s.mchEnabledBranches.length === 0
          ? true
          : s.mchEnabledBranches.includes(branchId);
  return { orgEnabled, branchEnabled };
}

/**
 * Map a doctor/staff specialty string to the MCH sub-scope they
 * should auto-activate into. Used by `/auth/permissions` so the
 * sidebar shows only the screens relevant to the caller's clinical role.
 *
 *   - fertility scope: couples, fertility cycles, embryology, cryo
 *   - anc/delivery scope: pregnancies, ANC, labor, partograph, newborns handover
 *   - neonatal/pediatrics scope: newborns, NICU, vaccinations, pediatric visits
 */
export type MchScope = "fertility" | "anc_delivery" | "neonatal_pediatrics";

export function mchScopesForSpecialty(
  specialty: string | null | undefined,
  role: string | null | undefined,
): MchScope[] {
  const s = (specialty || "").toLowerCase();
  const r = (role || "").toLowerCase();
  const scopes = new Set<MchScope>();

  if (s.includes("fertility") || s.includes("ivf") || s.includes("reproductive") ||
      r === "fertility_specialist" || r === "embryologist") {
    scopes.add("fertility");
    scopes.add("anc_delivery");
  }
  if (s.includes("obstetric") || s.includes("gynec") || s.includes("ob/gyn") ||
      r === "gynecologist_obstetrician") {
    scopes.add("fertility");
    scopes.add("anc_delivery");
  }
  if (s.includes("pediatric") || s.includes("paediatric") ||
      s.includes("neonat") || r === "pediatrician" || r === "neonatologist" ||
      r === "nicu_nurse") {
    scopes.add("neonatal_pediatrics");
  }
  return Array.from(scopes);
}
