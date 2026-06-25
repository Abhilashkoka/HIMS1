import { db, orgSettingsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";

/**
 * Read/write helpers for the MCH module master flags persisted on
 * `org_settings`. Mirrors the physio settings pattern.
 *
 * Sub-module flags allow per-tenant suppression of specific phases
 * (e.g. a fertility-only clinic may disable NICU/Pediatrics).
 *
 * Both the SELECT and the UPDATE go through typed Drizzle column
 * references on `orgSettingsTable` (declared in
 * `lib/db/src/schema/auth.ts`), so a future `mch_*` column rename
 * surfaces as a compile error here rather than a silent no-op UPDATE.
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

/**
 * Shape of the row returned by the typed SELECT below. Sourced from
 * `orgSettingsTable` so the typechecker catches any future column
 * rename — no hand-typed `mch_*` strings live in this module outside
 * the schema declaration in `lib/db/src/schema/auth.ts`.
 */
type RawRow = {
  mchModuleEnabled: boolean | null;
  mchEnabledBranches: unknown;
  mchEnabledAt: Date | string | null;
  mchDisabledAt: Date | string | null;
  mchEnabledBy: number | null;
  mchFertilityEnabled: boolean | null;
  mchAncEnabled: boolean | null;
  mchDeliveryEnabled: boolean | null;
  mchNicuEnabled: boolean | null;
  mchPediatricsEnabled: boolean | null;
  mchPatientPwaEnabled: boolean | null;
  mch3dVisualizationsEnabled: boolean | null;
  mchAutoActivateBySpecialty: boolean | null;
};

function rowToSettings(row: RawRow | undefined): MchSettings {
  if (!row) return { ...DEFAULTS };
  const branches = Array.isArray(row.mchEnabledBranches)
    ? (row.mchEnabledBranches.filter((v) => typeof v === "number") as number[])
    : [];
  const toIso = (v: Date | string | null): string | null =>
    v == null ? null : v instanceof Date ? v.toISOString() : String(v);
  const b = (v: boolean | null, def: boolean) => (v == null ? def : v);
  return {
    mchModuleEnabled: b(row.mchModuleEnabled, DEFAULTS.mchModuleEnabled),
    mchEnabledBranches: branches,
    mchEnabledAt: toIso(row.mchEnabledAt),
    mchDisabledAt: toIso(row.mchDisabledAt),
    mchEnabledBy: row.mchEnabledBy,
    mchFertilityEnabled: b(row.mchFertilityEnabled, DEFAULTS.mchFertilityEnabled),
    mchAncEnabled: b(row.mchAncEnabled, DEFAULTS.mchAncEnabled),
    mchDeliveryEnabled: b(row.mchDeliveryEnabled, DEFAULTS.mchDeliveryEnabled),
    mchNicuEnabled: b(row.mchNicuEnabled, DEFAULTS.mchNicuEnabled),
    mchPediatricsEnabled: b(row.mchPediatricsEnabled, DEFAULTS.mchPediatricsEnabled),
    mchPatientPwaEnabled: b(row.mchPatientPwaEnabled, DEFAULTS.mchPatientPwaEnabled),
    mch3dVisualizationsEnabled: b(
      row.mch3dVisualizationsEnabled,
      DEFAULTS.mch3dVisualizationsEnabled,
    ),
    mchAutoActivateBySpecialty: b(
      row.mchAutoActivateBySpecialty,
      DEFAULTS.mchAutoActivateBySpecialty,
    ),
  };
}

export async function getMchSettings(orgId?: number | null): Promise<MchSettings> {
  const id = typeof orgId === "number" ? orgId : ORG_ID_FALLBACK;
  // Typed SELECT against orgSettingsTable: the column references are
  // checked at compile time, so renaming any mch_* column in the schema
  // would surface as a TS error here rather than a silent 500/no-op at
  // runtime.
  const rows = await db
    .select({
      mchModuleEnabled: orgSettingsTable.mchModuleEnabled,
      mchEnabledBranches: orgSettingsTable.mchEnabledBranches,
      mchEnabledAt: orgSettingsTable.mchEnabledAt,
      mchDisabledAt: orgSettingsTable.mchDisabledAt,
      mchEnabledBy: orgSettingsTable.mchEnabledBy,
      mchFertilityEnabled: orgSettingsTable.mchFertilityEnabled,
      mchAncEnabled: orgSettingsTable.mchAncEnabled,
      mchDeliveryEnabled: orgSettingsTable.mchDeliveryEnabled,
      mchNicuEnabled: orgSettingsTable.mchNicuEnabled,
      mchPediatricsEnabled: orgSettingsTable.mchPediatricsEnabled,
      mchPatientPwaEnabled: orgSettingsTable.mchPatientPwaEnabled,
      mch3dVisualizationsEnabled: orgSettingsTable.mch3dVisualizationsEnabled,
      mchAutoActivateBySpecialty: orgSettingsTable.mchAutoActivateBySpecialty,
    })
    .from(orgSettingsTable)
    .where(eq(orgSettingsTable.orgId, id))
    .limit(1);
  return rowToSettings(rows[0] as RawRow | undefined);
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

/**
 * Identity map of sub-module flag keys. Each key matches both the
 * `MchSettingsUpdate` patch property and the matching field on
 * `orgSettingsTable`, so the `satisfies` clause makes a future column
 * rename in `lib/db/src/schema/auth.ts` fail compilation here rather
 * than silently no-op the UPDATE (the bug Task #1182 prevents).
 */
const SUB_FLAG_KEYS = [
  "mchFertilityEnabled",
  "mchAncEnabled",
  "mchDeliveryEnabled",
  "mchNicuEnabled",
  "mchPediatricsEnabled",
  "mchPatientPwaEnabled",
  "mch3dVisualizationsEnabled",
  "mchAutoActivateBySpecialty",
] as const satisfies ReadonlyArray<
  keyof MchSettingsUpdate & keyof typeof orgSettingsTable.$inferInsert
>;

export async function updateMchSettings(
  orgId: number | null | undefined,
  patch: MchSettingsUpdate,
): Promise<MchSettings> {
  const id = typeof orgId === "number" ? orgId : ORG_ID_FALLBACK;

  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${id})
    ON CONFLICT (org_id) DO NOTHING
  `);

  // Each entry below assigns to a typed `orgSettingsTable.<field>`
  // property, so the typechecker would reject any future column rename
  // that wasn't propagated through the schema. Values bind as Drizzle
  // parameters (or `sql\`NOW()\`` for server-side timestamps) — no
  // hand-typed `mch_*` strings.
  type OrgSettingsUpdate = Parameters<
    ReturnType<typeof db.update<typeof orgSettingsTable>>["set"]
  >[0];
  const setValues: OrgSettingsUpdate = {};

  if (patch.mchModuleEnabled !== undefined) {
    setValues.mchModuleEnabled = patch.mchModuleEnabled;
    if (patch.mchModuleEnabled) {
      setValues.mchEnabledAt = sql`NOW()`;
      setValues.mchDisabledAt = null;
      if (patch.actingUserId != null) {
        setValues.mchEnabledBy = patch.actingUserId;
      }
    } else {
      setValues.mchDisabledAt = sql`NOW()`;
    }
  }
  if (patch.mchEnabledBranches !== undefined) {
    const cleaned = patch.mchEnabledBranches.filter((b) => Number.isInteger(b));
    setValues.mchEnabledBranches = cleaned;
  }
  for (const k of SUB_FLAG_KEYS) {
    const v = patch[k];
    if (v === undefined) continue;
    setValues[k] = v;
  }

  if (Object.keys(setValues).length > 0) {
    await db
      .update(orgSettingsTable)
      .set(setValues as Partial<typeof orgSettingsTable.$inferInsert>)
      .where(eq(orgSettingsTable.orgId, id));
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
