import { db } from "@workspace/db";
import { rbacModulesTable, rbacScreensTable, rbacTabsTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import type { SeedModule } from "../services/rbac/seed-data";
import { ALL_MANIFESTS } from "./manifests";

export type RbacManifest = SeedModule & { description?: string };

export interface AutoRegisterSummary {
  manifestsScanned: number;
  modulesUpserted: number;
  newModules: number;
  newScreens: number;
  newTabs: number;
  errors: { module: string; error: string }[];
}

export async function autoRegisterRbac(): Promise<AutoRegisterSummary> {
  const summary: AutoRegisterSummary = {
    manifestsScanned: ALL_MANIFESTS.length,
    modulesUpserted: 0, newModules: 0, newScreens: 0, newTabs: 0, errors: [],
  };

  if (ALL_MANIFESTS.length === 0) {
    console.log("[RBAC] Auto-register: no manifests registered in manifests/index.ts");
    return summary;
  }

  console.log(`[RBAC] Auto-register: processing ${ALL_MANIFESTS.length} manifest(s)...`);

  for (const manifest of ALL_MANIFESTS) {
    try {
      if (!manifest?.module_key || !manifest?.module_name) {
        summary.errors.push({
          module: manifest?.module_key || "<unknown>",
          error: "missing module_key or module_name",
        });
        continue;
      }

      // Upsert module
      let [mod] = await db.select().from(rbacModulesTable)
        .where(eq(rbacModulesTable.moduleKey, manifest.module_key)).limit(1);

      if (mod) {
        await db.update(rbacModulesTable).set({
          moduleName: manifest.module_name,
          icon: manifest.icon || "📋",
          displayOrder: manifest.display_order || 99,
          isActive: true,
          updatedAt: new Date(),
        }).where(eq(rbacModulesTable.id, mod.id));
      } else {
        [mod] = await db.insert(rbacModulesTable).values({
          moduleKey: manifest.module_key,
          moduleName: manifest.module_name,
          icon: manifest.icon || "📋",
          displayOrder: manifest.display_order || 99,
          isActive: true,
        }).returning();
        summary.newModules++;
        console.log(`[RBAC]   ✅ +Module: ${manifest.module_name}`);
      }
      summary.modulesUpserted++;

      for (const sc of manifest.screens || []) {
        let [scr] = await db.select().from(rbacScreensTable).where(
          and(eq(rbacScreensTable.moduleId, mod.id), eq(rbacScreensTable.screenKey, sc.screen_key))
        ).limit(1);

        if (scr) {
          await db.update(rbacScreensTable).set({
            screenName: sc.screen_name,
            routePath: sc.route_path,
            displayOrder: sc.display_order || 99,
            isActive: true,
          }).where(eq(rbacScreensTable.id, scr.id));
        } else {
          [scr] = await db.insert(rbacScreensTable).values({
            moduleId: mod.id,
            screenKey: sc.screen_key,
            screenName: sc.screen_name,
            routePath: sc.route_path,
            displayOrder: sc.display_order || 99,
            isActive: true,
          }).returning();
          summary.newScreens++;
          console.log(`[RBAC]     ↳ +Screen: ${sc.screen_name}`);
        }

        for (const tb of sc.tabs || []) {
          const [tab] = await db.select().from(rbacTabsTable).where(
            and(eq(rbacTabsTable.screenId, scr.id), eq(rbacTabsTable.tabKey, tb.tab_key))
          ).limit(1);

          if (tab) {
            await db.update(rbacTabsTable).set({
              tabName: tb.tab_name,
              displayOrder: tb.display_order || 99,
              isActive: true,
            }).where(eq(rbacTabsTable.id, tab.id));
          } else {
            await db.insert(rbacTabsTable).values({
              screenId: scr.id,
              tabKey: tb.tab_key,
              tabName: tb.tab_name,
              displayOrder: tb.display_order || 99,
              isActive: true,
            });
            summary.newTabs++;
          }
        }
      }
    } catch (e) {
      const err = (e as Error).message;
      summary.errors.push({ module: manifest?.module_key || "<unknown>", error: err });
      console.error(`[RBAC]   ✗ ${manifest?.module_key}: ${err}`);
    }
  }

  console.log(
    `[RBAC] Auto-register complete — manifests:${summary.manifestsScanned} ` +
    `modules:${summary.modulesUpserted} (new:${summary.newModules}) ` +
    `+screens:${summary.newScreens} +tabs:${summary.newTabs} ` +
    `errors:${summary.errors.length}`
  );
  return summary;
}

/**
 * Dev-only watcher.  In dev (NODE_ENV=development) we watch the source
 * manifests directory and log when files change.  Files require a server
 * restart to take effect because the static `manifests/index.ts` is
 * compiled into the bundle.  After adding a new file, run:
 *
 *   bash artifacts/api-server/scripts/regen-manifest-index.sh
 *
 * and restart the API server workflow.
 */
let watcherStarted = false;
export function watchManifests(): void {
  if (watcherStarted) return;
  if (process.env["NODE_ENV"] === "production") return;

  // Resolve the source manifests dir relative to CWD; the watcher is dev-only
  // and the api-server is started from its own package directory.
  const fs = require("node:fs") as typeof import("node:fs");
  const path = require("node:path") as typeof import("node:path");
  const manifestDir = path.resolve(process.cwd(), "src/rbac/manifests");
  if (!fs.existsSync(manifestDir)) return;

  let debounce: NodeJS.Timeout | null = null;
  fs.watch(manifestDir, (_event, filename) => {
    if (!filename || !/\.manifest\.(ts|js|mjs)$/.test(String(filename))) return;
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      console.log(
        `[RBAC] Manifest file changed: ${filename}. ` +
        `Run scripts/regen-manifest-index.sh and restart the API server to register.`
      );
    }, 500);
  });
  watcherStarted = true;
  console.log("[RBAC] Watching manifests/ for additions (dev mode)");
}
