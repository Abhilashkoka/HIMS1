import { db } from "@workspace/db";
import {
  rbacModulesTable, rbacScreensTable, rbacTabsTable, rbacActionsTable,
  rbacRolesTable, rbacPermissionsTable,
} from "@workspace/db";
import { eq, and, isNull, inArray } from "drizzle-orm";
import { ACTIONS_SEED, RBAC_STRUCTURE, SYSTEM_ROLES_SEED } from "./seed-data";

export async function runRbacSeed(orgId = 1) {
  // 1. Actions (idempotent upsert by action_key)
  for (const a of ACTIONS_SEED) {
    const [existing] = await db.select().from(rbacActionsTable).where(eq(rbacActionsTable.actionKey, a.action_key)).limit(1);
    if (existing) {
      await db.update(rbacActionsTable).set({
        actionName: a.action_name, actionCategory: a.action_category, displayOrder: a.display_order,
      }).where(eq(rbacActionsTable.id, existing.id));
    } else {
      await db.insert(rbacActionsTable).values({
        actionKey: a.action_key, actionName: a.action_name, actionCategory: a.action_category, displayOrder: a.display_order,
      });
    }
  }

  // 2. Modules → Screens → Tabs
  const moduleMap: Record<string, number> = {};
  const screenMap: Record<string, number> = {}; // key: module_key:screen_key
  const tabMap: Record<string, number> = {};   // key: module_key:screen_key:tab_key

  for (const m of RBAC_STRUCTURE) {
    let [mod] = await db.select().from(rbacModulesTable).where(eq(rbacModulesTable.moduleKey, m.module_key)).limit(1);
    if (mod) {
      await db.update(rbacModulesTable).set({
        moduleName: m.module_name, icon: m.icon, displayOrder: m.display_order, isActive: true, updatedAt: new Date(),
      }).where(eq(rbacModulesTable.id, mod.id));
    } else {
      [mod] = await db.insert(rbacModulesTable).values({
        moduleKey: m.module_key, moduleName: m.module_name, icon: m.icon, displayOrder: m.display_order, isActive: true,
      }).returning();
    }
    moduleMap[m.module_key] = mod.id;

    for (const sc of m.screens || []) {
      let [scr] = await db.select().from(rbacScreensTable).where(and(eq(rbacScreensTable.moduleId, mod.id), eq(rbacScreensTable.screenKey, sc.screen_key))).limit(1);
      if (scr) {
        await db.update(rbacScreensTable).set({
          screenName: sc.screen_name, routePath: sc.route_path, displayOrder: sc.display_order, isActive: true,
        }).where(eq(rbacScreensTable.id, scr.id));
      } else {
        [scr] = await db.insert(rbacScreensTable).values({
          moduleId: mod.id, screenKey: sc.screen_key, screenName: sc.screen_name,
          routePath: sc.route_path, displayOrder: sc.display_order, isActive: true,
        }).returning();
      }
      screenMap[`${m.module_key}:${sc.screen_key}`] = scr.id;

      for (const tb of sc.tabs || []) {
        let [tab] = await db.select().from(rbacTabsTable).where(and(eq(rbacTabsTable.screenId, scr.id), eq(rbacTabsTable.tabKey, tb.tab_key))).limit(1);
        if (tab) {
          await db.update(rbacTabsTable).set({
            tabName: tb.tab_name, displayOrder: tb.display_order, isActive: true,
          }).where(eq(rbacTabsTable.id, tab.id));
        } else {
          [tab] = await db.insert(rbacTabsTable).values({
            screenId: scr.id, tabKey: tb.tab_key, tabName: tb.tab_name, displayOrder: tb.display_order, isActive: true,
          }).returning();
        }
        tabMap[`${m.module_key}:${sc.screen_key}:${tb.tab_key}`] = tab.id;
      }
    }
  }

  // 3. Actions map
  const actionRows = await db.select().from(rbacActionsTable);
  const actionMap: Record<string, number> = {};
  for (const a of actionRows) actionMap[a.actionKey] = a.id;

  // 4. Roles + permissions
  const roleIdByKey: Record<string, number> = {};
  for (const r of SYSTEM_ROLES_SEED) {
    let [role] = await db.select().from(rbacRolesTable).where(and(eq(rbacRolesTable.orgId, orgId), eq(rbacRolesTable.roleKey, r.role_key))).limit(1);
    if (role) {
      await db.update(rbacRolesTable).set({
        roleName: r.role_name, description: r.description, color: r.color,
        isSystemRole: r.is_system_role || false, updatedAt: new Date(),
      }).where(eq(rbacRolesTable.id, role.id));
    } else {
      [role] = await db.insert(rbacRolesTable).values({
        orgId, roleKey: r.role_key, roleName: r.role_name, description: r.description,
        color: r.color, isSystemRole: r.is_system_role || false, isActive: true,
      }).returning();
    }
    roleIdByKey[r.role_key] = role.id;
  }
  // parent links
  for (const r of SYSTEM_ROLES_SEED) {
    if (r.parent_role_key && roleIdByKey[r.parent_role_key]) {
      await db.update(rbacRolesTable).set({ parentRoleId: roleIdByKey[r.parent_role_key] }).where(eq(rbacRolesTable.id, roleIdByKey[r.role_key]));
    }
  }

  // Permissions: for SYSTEM roles (is_system_role=true) we ALWAYS resync from
  // the spec — the seed file is the source of truth for them and may have
  // been updated to fix gaps.  For non-system / admin-created roles we never
  // touch existing permissions.  Resync = delete + bulk re-insert in a single
  // pass so the role is never momentarily perm-less for live requests; the
  // permission engine has a 5-min cache so no live deny will happen during
  // the gap.
  for (const r of SYSTEM_ROLES_SEED) {
    const roleId = roleIdByKey[r.role_key];
    const existing = await db.select({ id: rbacPermissionsTable.id }).from(rbacPermissionsTable).where(eq(rbacPermissionsTable.roleId, roleId)).limit(1);

    const isResync = existing.length > 0;
    if (isResync && !r.is_system_role) continue; // preserve admin edits on non-system roles

    const inserts: { roleId: number; moduleId: number; screenId: number | null; tabId: number | null; actionId: number; isAllowed: boolean }[] = [];

    if (r.grant_all) {
      for (const modKey of Object.keys(moduleMap)) {
        for (const actKey of Object.keys(actionMap)) {
          inserts.push({ roleId, moduleId: moduleMap[modKey], screenId: null, tabId: null, actionId: actionMap[actKey], isAllowed: true });
        }
      }
    } else if (r.grant_all_except) {
      for (const modKey of Object.keys(moduleMap)) {
        for (const actKey of Object.keys(actionMap)) {
          if (!r.grant_all_except.includes(actKey)) {
            inserts.push({ roleId, moduleId: moduleMap[modKey], screenId: null, tabId: null, actionId: actionMap[actKey], isAllowed: true });
          }
        }
      }
    } else if (r.grant_all_modules) {
      const acts = r.actions || ["view"];
      for (const modKey of Object.keys(moduleMap)) {
        for (const actKey of acts) {
          if (actionMap[actKey]) inserts.push({ roleId, moduleId: moduleMap[modKey], screenId: null, tabId: null, actionId: actionMap[actKey], isAllowed: true });
        }
      }
    } else {
      const acts = r.actions || ["view"];
      if (r.grant_modules) {
        for (const modKey of r.grant_modules) {
          const modId = moduleMap[modKey]; if (!modId) continue;
          for (const actKey of acts) {
            if (actionMap[actKey]) inserts.push({ roleId, moduleId: modId, screenId: null, tabId: null, actionId: actionMap[actKey], isAllowed: true });
          }
        }
      }
      if (r.grant_screens) {
        const moduleWideEmitted = new Set<string>();
        for (const [modKey, scrKeys] of Object.entries(r.grant_screens)) {
          const modId = moduleMap[modKey]; if (!modId) continue;
          for (const scrKey of scrKeys) {
            const scrId = screenMap[`${modKey}:${scrKey}`]; if (!scrId) continue;
            for (const actKey of acts) {
              if (actionMap[actKey]) inserts.push({ roleId, moduleId: modId, screenId: scrId, tabId: null, actionId: actionMap[actKey], isAllowed: true });
            }
          }
          // Also emit module-wide rows so that route-level checks like
          // requireRbac("opd", null, null, "view") — which don't specify a
          // screen — succeed when the role has at least one screen granted
          // in the module.  Without this, screen-only roles (doctor, nurse,
          // receptionist, etc.) get "No permission found" on top-level routes.
          for (const actKey of acts) {
            const k = `${modId}:${actionMap[actKey]}`;
            if (actionMap[actKey] && !moduleWideEmitted.has(k)) {
              inserts.push({ roleId, moduleId: modId, screenId: null, tabId: null, actionId: actionMap[actKey], isAllowed: true });
              moduleWideEmitted.add(k);
            }
          }
        }
      }
    }

    if (!inserts.length && !isResync) continue;

    // Resync (delete + bulk re-insert) wrapped in a transaction so a crash
    // mid-loop can never leave a role with zero permissions.  For brand-new
    // roles (isResync=false) we simply insert.
    await db.transaction(async (tx) => {
      if (isResync) {
        await tx.delete(rbacPermissionsTable).where(eq(rbacPermissionsTable.roleId, roleId));
      }
      for (let i = 0; i < inserts.length; i += 200) {
        await tx.insert(rbacPermissionsTable).values(inserts.slice(i, i + 200));
      }
    });
  }

  return {
    modules: Object.keys(moduleMap).length,
    screens: Object.keys(screenMap).length,
    tabs: Object.keys(tabMap).length,
    actions: Object.keys(actionMap).length,
    roles: Object.keys(roleIdByKey).length,
  };
}

export async function bootstrapRbac() {
  try {
    // Create tables (drizzle push semantics — use raw SQL since no migration runner exists in this project).
    // Tables are auto-created via Drizzle when the app first runs `db.execute`. Instead we ensure via raw SQL.
    await ensureRbacTables();
    const summary = await runRbacSeed(1);
    console.log("[RBAC] Seed complete:", summary);
    try {
      const { seedDemoUserRoles } = await import("./demo-user-roles");
      const demoSummary = await seedDemoUserRoles(1);
      console.log("[RBAC] Demo user-role assignments:", demoSummary);
    } catch (e) {
      console.error("[RBAC] Demo user-role seed failed (non-fatal):", e);
    }
    return summary;
  } catch (e) {
    // Log AND rethrow so downstream chains (e.g. autoRegisterRbac) don't run
    // against a half-bootstrapped DB.  The caller in index.ts has its own
    // .catch() so the process won't crash.
    console.error("[RBAC] Bootstrap failed:", e);
    throw e;
  }
}

async function ensureRbacTables() {
  const { pool } = await import("@workspace/db");
  const client = await pool.connect();
  try {
    await client.query(`
      DO $$ BEGIN
        CREATE TYPE rbac_action_category AS ENUM ('read','write','delete','approve','export','admin','financial');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;

      DO $$ BEGIN
        CREATE TYPE rbac_audit_result AS ENUM ('allowed','denied');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;

      CREATE TABLE IF NOT EXISTS rbac_modules (
        id SERIAL PRIMARY KEY,
        module_key VARCHAR(50) NOT NULL UNIQUE,
        module_name VARCHAR(100) NOT NULL,
        icon VARCHAR(10),
        description TEXT,
        display_order INTEGER NOT NULL DEFAULT 99,
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS rbac_screens (
        id SERIAL PRIMARY KEY,
        module_id INTEGER NOT NULL REFERENCES rbac_modules(id) ON DELETE CASCADE,
        screen_key VARCHAR(80) NOT NULL,
        screen_name VARCHAR(100) NOT NULL,
        route_path VARCHAR(200),
        description TEXT,
        display_order INTEGER NOT NULL DEFAULT 99,
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS rbac_screens_module_key_uq ON rbac_screens (module_id, screen_key);

      CREATE TABLE IF NOT EXISTS rbac_tabs (
        id SERIAL PRIMARY KEY,
        screen_id INTEGER NOT NULL REFERENCES rbac_screens(id) ON DELETE CASCADE,
        tab_key VARCHAR(80) NOT NULL,
        tab_name VARCHAR(100) NOT NULL,
        description TEXT,
        display_order INTEGER NOT NULL DEFAULT 99,
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS rbac_tabs_screen_key_uq ON rbac_tabs (screen_id, tab_key);

      CREATE TABLE IF NOT EXISTS rbac_actions (
        id SERIAL PRIMARY KEY,
        action_key VARCHAR(50) NOT NULL UNIQUE,
        action_name VARCHAR(100) NOT NULL,
        action_category rbac_action_category NOT NULL DEFAULT 'read',
        display_order INTEGER NOT NULL DEFAULT 99
      );

      CREATE TABLE IF NOT EXISTS roles (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        role_key VARCHAR(80) NOT NULL,
        role_name VARCHAR(100) NOT NULL,
        description TEXT,
        parent_role_id INTEGER,
        is_system_role BOOLEAN NOT NULL DEFAULT false,
        color VARCHAR(20) NOT NULL DEFAULT '#6B7280',
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS roles_org_key_uq ON roles (org_id, role_key);

      CREATE TABLE IF NOT EXISTS permissions (
        id SERIAL PRIMARY KEY,
        role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
        module_id INTEGER NOT NULL REFERENCES rbac_modules(id) ON DELETE CASCADE,
        screen_id INTEGER REFERENCES rbac_screens(id) ON DELETE CASCADE,
        tab_id INTEGER REFERENCES rbac_tabs(id) ON DELETE CASCADE,
        action_id INTEGER NOT NULL REFERENCES rbac_actions(id) ON DELETE CASCADE,
        is_allowed BOOLEAN NOT NULL DEFAULT true,
        conditions JSONB,
        created_by INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS permissions_role_idx ON permissions (role_id);
      CREATE INDEX IF NOT EXISTS permissions_module_idx ON permissions (module_id);

      CREATE TABLE IF NOT EXISTS user_roles (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER,
        is_primary BOOLEAN NOT NULL DEFAULT false,
        assigned_by INTEGER,
        valid_from DATE NOT NULL DEFAULT CURRENT_DATE,
        valid_until DATE,
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS user_roles_user_role_org_uq ON user_roles (user_id, role_id, org_id);
      CREATE INDEX IF NOT EXISTS user_roles_user_idx ON user_roles (user_id);

      CREATE TABLE IF NOT EXISTS rbac_audit_logs (
        id BIGSERIAL PRIMARY KEY,
        org_id INTEGER,
        user_id INTEGER,
        user_name VARCHAR(100),
        role_ids INTEGER[],
        module_key VARCHAR(50),
        screen_key VARCHAR(80),
        tab_key VARCHAR(80),
        action_key VARCHAR(50),
        result rbac_audit_result NOT NULL,
        deny_reason VARCHAR(200),
        ip_address VARCHAR(45),
        user_agent VARCHAR(300),
        api_endpoint VARCHAR(200),
        http_method VARCHAR(10),
        checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS rbac_audit_user_idx ON rbac_audit_logs (user_id, checked_at);
      CREATE INDEX IF NOT EXISTS rbac_audit_org_idx ON rbac_audit_logs (org_id, result);
      CREATE INDEX IF NOT EXISTS rbac_audit_module_idx ON rbac_audit_logs (module_key, action_key);
    `);

    // Phase 2c: drop legacy DEFAULT 1 on org_id from existing installs.
    await client.query(`
      ALTER TABLE roles      ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE user_roles ALTER COLUMN org_id DROP DEFAULT;
    `);
  } finally {
    client.release();
  }
  // suppress unused
  void inArray; void isNull;
}
