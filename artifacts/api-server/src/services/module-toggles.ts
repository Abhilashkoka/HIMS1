import { db } from "@workspace/db";
import { moduleTogglesTable, authBranchesTable } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  MODULE_REGISTRY,
  getModuleDefault,
  isKnownModuleKey,
  isRequiredModule,
} from "@workspace/shared";

/**
 * Resolve the effective on/off state for every known module given an
 * (orgId, branchId?) context. Branch overrides win over org defaults, which
 * win over the registry default. Required modules are always enabled.
 *
 * Returns:
 *   - effective:  Record<moduleKey, boolean>  — what the caller should respect
 *   - disabled:   string[]                    — keys that resolved to false
 *   - orgRows:    Record<moduleKey, boolean>  — explicit org-level overrides
 *   - branchRows: Record<branchId, Record<moduleKey, boolean>>
 *                                              — explicit branch overrides
 *
 * Used by both `/auth/permissions` (effective + disabled, scoped to the
 * caller's allowed branches) and the Settings → Modules admin UI (full
 * orgRows + branchRows for the toggle picker).
 */
export interface ResolvedToggles {
  effective: Record<string, boolean>;
  disabled: string[];
  orgRows: Record<string, boolean>;
  branchRows: Record<number, Record<string, boolean>>;
}

export async function loadAllToggles(orgId: number): Promise<{
  orgRows: Record<string, boolean>;
  branchRows: Record<number, Record<string, boolean>>;
}> {
  const rows = await db
    .select({
      branchId: moduleTogglesTable.branchId,
      moduleKey: moduleTogglesTable.moduleKey,
      isEnabled: moduleTogglesTable.isEnabled,
    })
    .from(moduleTogglesTable)
    .where(eq(moduleTogglesTable.orgId, orgId));

  const orgRows: Record<string, boolean> = {};
  const branchRows: Record<number, Record<string, boolean>> = {};
  for (const r of rows) {
    if (r.branchId == null) {
      orgRows[r.moduleKey] = r.isEnabled;
    } else {
      (branchRows[r.branchId] ??= {})[r.moduleKey] = r.isEnabled;
    }
  }
  return { orgRows, branchRows };
}

/**
 * Resolve effective module state for a caller. If `branchId` is provided we
 * apply branch-level overrides on top of org-level defaults; otherwise only
 * the org-level state is computed (used when the caller has access to all
 * branches and we want a conservative "any branch could see this" union —
 * we surface a module as enabled if it is enabled at the org level even if
 * a specific branch turned it off, because the caller hasn't narrowed yet).
 */
export async function resolveModuleEnabled(
  orgId: number,
  branchId: number | null,
  moduleKey: string,
): Promise<boolean> {
  if (isRequiredModule(moduleKey)) return true;
  if (branchId != null) {
    const [branchRow] = await db
      .select({ isEnabled: moduleTogglesTable.isEnabled })
      .from(moduleTogglesTable)
      .where(and(
        eq(moduleTogglesTable.orgId, orgId),
        eq(moduleTogglesTable.branchId, branchId),
        eq(moduleTogglesTable.moduleKey, moduleKey),
      ))
      .limit(1);
    if (branchRow) return branchRow.isEnabled;
  }
  const [orgRow] = await db
    .select({ isEnabled: moduleTogglesTable.isEnabled })
    .from(moduleTogglesTable)
    .where(and(
      eq(moduleTogglesTable.orgId, orgId),
      isNull(moduleTogglesTable.branchId),
      eq(moduleTogglesTable.moduleKey, moduleKey),
    ))
    .limit(1);
  if (orgRow) return orgRow.isEnabled;
  return getModuleDefault(moduleKey);
}

/**
 * Build the full resolved view for an admin/Settings UI: every registry key
 * with its effective state for the org and per branch, plus the explicit
 * stored rows. Branches without an override row inherit the org default.
 */
export async function resolveAllForOrg(
  orgId: number,
  branchIds: number[],
): Promise<ResolvedToggles> {
  const { orgRows, branchRows } = await loadAllToggles(orgId);
  const effective: Record<string, boolean> = {};
  const disabled: string[] = [];
  for (const m of MODULE_REGISTRY) {
    if (m.required) {
      effective[m.key] = true;
      continue;
    }
    const orgDefault = orgRows[m.key] ?? m.defaultEnabled;
    // For the union of all caller-allowed branches, the module is "effectively
    // enabled" if it is enabled at the org level OR enabled in any allowed
    // branch override. This matches `/auth/permissions` semantics for users
    // with access to multiple branches: we shouldn't hide a module from the
    // sidebar just because one branch turned it off.
    let anyBranchOn = false;
    for (const bid of branchIds) {
      const branchOverride = branchRows[bid]?.[m.key];
      if (branchOverride === true) {
        anyBranchOn = true;
        break;
      }
    }
    const isOn = anyBranchOn || (
      orgDefault &&
      // If every allowed branch explicitly disabled it, treat as off.
      !(branchIds.length > 0 && branchIds.every((bid) => branchRows[bid]?.[m.key] === false))
    );
    effective[m.key] = isOn;
    if (!isOn) disabled.push(m.key);
  }
  return { effective, disabled, orgRows, branchRows };
}

/**
 * Compact view used by `/auth/permissions` so the sidebar can hide disabled
 * modules. `allowedBranchIds === null` (admins / "all branches") means the
 * caller can see any active branch, so we resolve against the full active
 * branch list — NOT just the branches that happen to have an override row.
 * Otherwise a partial branch override would silently hide the module from
 * an org-wide caller whose other branches have it on by default.
 */
export async function disabledModulesForCaller(
  orgId: number,
  allowedBranchIds: number[] | null,
): Promise<string[]> {
  const { orgRows, branchRows } = await loadAllToggles(orgId);
  let branches: number[];
  if (allowedBranchIds == null) {
    // Pull the full active branch list so the union below correctly
    // reflects "any branch the caller could be looking at".
    const rows = await db
      .select({ id: authBranchesTable.id })
      .from(authBranchesTable)
      .where(eq(authBranchesTable.isActive, true));
    branches = rows.map((r) => r.id);
  } else {
    branches = allowedBranchIds;
  }
  const out: string[] = [];
  for (const m of MODULE_REGISTRY) {
    if (m.required) continue;
    const orgDefault = orgRows[m.key] ?? m.defaultEnabled;
    if (branches.length === 0) {
      if (!orgDefault) out.push(m.key);
      continue;
    }
    // Module is on for the caller if any allowed branch sees it on, where
    // a branch's effective state = branch override (if any) else org default.
    const visibleSomewhere = branches.some((bid) => {
      const ov = branchRows[bid]?.[m.key];
      if (ov === true) return true;
      if (ov === false) return false;
      return orgDefault;
    });
    if (!visibleSomewhere) out.push(m.key);
  }
  return out;
}

/**
 * Lazy table creation so this feature can ship without a hand-written
 * Drizzle migration. Mirrors the pattern used by `admin-alerts` and
 * `inventory-ai`. The two partial unique indexes match the Drizzle schema
 * declarations in `lib/db/src/schema/module-toggles.ts`.
 */
let tableReady: Promise<void> | null = null;
export function ensureModuleTogglesTable(): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS module_toggles (
          id          SERIAL PRIMARY KEY,
          org_id      INTEGER NOT NULL,
          branch_id   INTEGER,
          module_key  VARCHAR(50) NOT NULL,
          is_enabled  BOOLEAN NOT NULL DEFAULT TRUE,
          updated_by  INTEGER,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await db.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS module_toggles_org_uq
          ON module_toggles(org_id, module_key) WHERE branch_id IS NULL
      `);
      await db.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS module_toggles_branch_uq
          ON module_toggles(org_id, branch_id, module_key) WHERE branch_id IS NOT NULL
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS module_toggles_org_idx ON module_toggles(org_id)
      `);
    })();
  }
  return tableReady;
}

export function validateModuleKey(moduleKey: unknown): moduleKey is string {
  return typeof moduleKey === "string" && isKnownModuleKey(moduleKey);
}

/* ─────────────────── Toggle change registry ─────────────────── */

/**
 * Listener fired by the module-toggles route after a successful
 * upsert. Lets feature modules (e.g. VC subscriptions) reactively
 * pause/resume their state when admins flip the master toggle.
 *
 * Listeners are best-effort: an exception thrown by one handler MUST
 * NOT prevent other handlers from running, and MUST NOT bubble back
 * up to the route layer (the toggle row is already persisted).
 */
export interface ModuleToggleChangeEvent {
  orgId: number;
  branchId: number | null;
  moduleKey: string;
  isEnabled: boolean;
  /** Previous effective state at the same scope, if known. */
  prevEnabled?: boolean;
}

type ModuleToggleListener = (event: ModuleToggleChangeEvent) => void | Promise<void>;

const listeners = new Set<ModuleToggleListener>();

export function onModuleToggleChange(listener: ModuleToggleListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function emitModuleToggleChange(event: ModuleToggleChangeEvent): Promise<void> {
  for (const l of Array.from(listeners)) {
    try {
      await l(event);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[module-toggles] listener failed:", e);
    }
  }
}
