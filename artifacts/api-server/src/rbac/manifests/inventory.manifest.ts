// AUTO-GENERATED facade — re-exports the "inventory" module entry from
// seed-data.ts as a manifest. Edit seed-data.ts to change existing modules,
// or replace this file with a literal RbacManifest object for full control.
import { RBAC_STRUCTURE } from "../../services/rbac/seed-data";
import type { RbacManifest } from "../auto-register";

const manifest: RbacManifest = RBAC_STRUCTURE.find(m => m.module_key === "inventory")!;
if (!manifest) throw new Error("[RBAC manifest] module 'inventory' not found in RBAC_STRUCTURE");

export default manifest;
