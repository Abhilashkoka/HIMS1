import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensurePhysioTables } from "./bootstrap";

/**
 * Read/write helpers for the physio addon master flags persisted on
 * `org_settings`. Other modules MUST call these helpers rather than
 * touching the columns directly so the column list and the
 * "missing row → defaults" behaviour stay in one place.
 *
 * Flags (Section 1 of the spec):
 *   - physio_module_enabled        master org gate
 *   - physio_enabled_branches      JSONB array of branch_id ints
 *   - physio_ipd_integration       opt-in IPD post-surgical integration
 *   - physio_hep_portal_enabled    home exercise programme portal
 *   - physio_tele_physio_enabled   teleconsultation for physio
 */

const ORG_ID_FALLBACK = 1;

export interface PhysioSettings {
  physioModuleEnabled: boolean;
  physioEnabledBranches: number[];
  physioEnabledAt: string | null;
  physioDisabledAt: string | null;
  physioEnabledBy: number | null;
  physioIpdIntegration: boolean;
  physioHepPortalEnabled: boolean;
  physioTelePhysioEnabled: boolean;
}

const DEFAULTS: PhysioSettings = {
  physioModuleEnabled: false,
  physioEnabledBranches: [],
  physioEnabledAt: null,
  physioDisabledAt: null,
  physioEnabledBy: null,
  physioIpdIntegration: false,
  physioHepPortalEnabled: true,
  physioTelePhysioEnabled: false,
};

interface RawRow {
  physio_module_enabled: boolean | null;
  physio_enabled_branches: unknown;
  physio_enabled_at: Date | string | null;
  physio_disabled_at: Date | string | null;
  physio_enabled_by: number | null;
  physio_ipd_integration: boolean | null;
  physio_hep_portal_enabled: boolean | null;
  physio_tele_physio_enabled: boolean | null;
}

function rowToSettings(row: RawRow | undefined): PhysioSettings {
  if (!row) return { ...DEFAULTS };
  const branches = Array.isArray(row.physio_enabled_branches)
    ? (row.physio_enabled_branches.filter((v) => typeof v === "number") as number[])
    : [];
  const toIso = (v: Date | string | null): string | null =>
    v == null ? null : v instanceof Date ? v.toISOString() : String(v);
  return {
    physioModuleEnabled: row.physio_module_enabled ?? DEFAULTS.physioModuleEnabled,
    physioEnabledBranches: branches,
    physioEnabledAt: toIso(row.physio_enabled_at),
    physioDisabledAt: toIso(row.physio_disabled_at),
    physioEnabledBy: row.physio_enabled_by,
    physioIpdIntegration: row.physio_ipd_integration ?? DEFAULTS.physioIpdIntegration,
    physioHepPortalEnabled: row.physio_hep_portal_enabled ?? DEFAULTS.physioHepPortalEnabled,
    physioTelePhysioEnabled: row.physio_tele_physio_enabled ?? DEFAULTS.physioTelePhysioEnabled,
  };
}

export async function getPhysioSettings(orgId?: number | null): Promise<PhysioSettings> {
  await ensurePhysioTables();
  const id = typeof orgId === "number" ? orgId : ORG_ID_FALLBACK;
  const result = await db.execute(sql`
    SELECT physio_module_enabled, physio_enabled_branches, physio_enabled_at,
           physio_disabled_at, physio_enabled_by, physio_ipd_integration,
           physio_hep_portal_enabled, physio_tele_physio_enabled
    FROM org_settings WHERE org_id = ${id} LIMIT 1
  `);
  const row = (result as unknown as { rows: RawRow[] }).rows?.[0];
  return rowToSettings(row);
}

export interface PhysioSettingsUpdate {
  physioModuleEnabled?: boolean;
  physioEnabledBranches?: number[];
  physioIpdIntegration?: boolean;
  physioHepPortalEnabled?: boolean;
  physioTelePhysioEnabled?: boolean;
  /** User id performing the toggle; recorded on enable/disable. */
  actingUserId?: number | null;
}

/**
 * One-click enable/disable. When `physioModuleEnabled` flips, we also
 * stamp `physio_enabled_at` / `physio_disabled_at` and `physio_enabled_by`
 * for audit. Historical data is never touched — disable is a flag flip
 * only, per spec §1 ("All historical data preserved — nothing deleted").
 */
export async function updatePhysioSettings(
  orgId: number | null | undefined,
  patch: PhysioSettingsUpdate,
): Promise<PhysioSettings> {
  await ensurePhysioTables();
  const id = typeof orgId === "number" ? orgId : ORG_ID_FALLBACK;

  // Ensure the row exists; INSERT-on-conflict keeps the call idempotent
  // for fresh orgs that haven't materialised an org_settings row yet.
  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${id})
    ON CONFLICT (org_id) DO NOTHING
  `);

  const setFragments: ReturnType<typeof sql>[] = [];
  if (patch.physioModuleEnabled !== undefined) {
    setFragments.push(sql`physio_module_enabled = ${patch.physioModuleEnabled}`);
    if (patch.physioModuleEnabled) {
      setFragments.push(sql`physio_enabled_at = NOW()`);
      setFragments.push(sql`physio_disabled_at = NULL`);
      if (patch.actingUserId != null) {
        setFragments.push(sql`physio_enabled_by = ${patch.actingUserId}`);
      }
    } else {
      setFragments.push(sql`physio_disabled_at = NOW()`);
    }
  }
  if (patch.physioEnabledBranches !== undefined) {
    const cleaned = patch.physioEnabledBranches.filter((b) => Number.isInteger(b));
    setFragments.push(sql`physio_enabled_branches = ${JSON.stringify(cleaned)}::jsonb`);
  }
  if (patch.physioIpdIntegration !== undefined) {
    setFragments.push(sql`physio_ipd_integration = ${patch.physioIpdIntegration}`);
  }
  if (patch.physioHepPortalEnabled !== undefined) {
    setFragments.push(sql`physio_hep_portal_enabled = ${patch.physioHepPortalEnabled}`);
  }
  if (patch.physioTelePhysioEnabled !== undefined) {
    setFragments.push(sql`physio_tele_physio_enabled = ${patch.physioTelePhysioEnabled}`);
  }

  if (setFragments.length > 0) {
    await db.execute(
      sql`UPDATE org_settings SET ${sql.join(setFragments, sql`, `)} WHERE org_id = ${id}`,
    );
  }

  return getPhysioSettings(id);
}

/**
 * Cheap path used by the per-request feature guard. Returns `{org, branch}`
 * gates without ever throwing — consumers decide which 403 envelope to
 * emit. Branch gate is `true` when the org-level flag is on AND either
 * (a) `enabled_branches` is empty (= all branches) OR (b) the branch_id
 * is explicitly listed.
 */
export async function resolvePhysioGate(
  orgId: number | null | undefined,
  branchId: number | null | undefined,
): Promise<{ orgEnabled: boolean; branchEnabled: boolean }> {
  const s = await getPhysioSettings(orgId);
  const orgEnabled = s.physioModuleEnabled;
  const branchEnabled =
    !orgEnabled
      ? false
      : branchId == null
        ? true
        : s.physioEnabledBranches.length === 0
          ? true
          : s.physioEnabledBranches.includes(branchId);
  return { orgEnabled, branchEnabled };
}
