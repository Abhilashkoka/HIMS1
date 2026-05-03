// AUTO-GENERATED facade — re-exports the "physio" module entry from
// seed-data.ts as a manifest. Edit seed-data.ts to change existing
// modules, or replace this file with a literal RbacManifest object
// for full control.
//
// Wires the Physiotherapy & Rehabilitation routes into the production
// RBAC engine. Without it, `requireRbac("physio", ...)` would resolve
// to "Unknown module or action" and every non-mocked caller would 403.
import { RBAC_STRUCTURE } from "../../services/rbac/seed-data";
import type { RbacManifest } from "../auto-register";

const manifest: RbacManifest = RBAC_STRUCTURE.find((m) => m.module_key === "physio")!;
if (!manifest) throw new Error("[RBAC manifest] module 'physio' not found in RBAC_STRUCTURE");

export default manifest;
