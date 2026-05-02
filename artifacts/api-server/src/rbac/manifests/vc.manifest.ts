// AUTO-GENERATED facade — re-exports the "vc" module entry from
// seed-data.ts as a manifest. Edit seed-data.ts to change existing
// modules, or replace this file with a literal RbacManifest object
// for full control.
//
// This facade is what wires the Virtual Consultation routes (Task
// #957) into the production RBAC engine. Without it,
// `requireRbac("vc", ...)` would resolve to "Unknown module or
// action" and every non-mocked caller would 403.
import { RBAC_STRUCTURE } from "../../services/rbac/seed-data";
import type { RbacManifest } from "../auto-register";

const manifest: RbacManifest = RBAC_STRUCTURE.find((m) => m.module_key === "vc")!;
if (!manifest) throw new Error("[RBAC manifest] module 'vc' not found in RBAC_STRUCTURE");

export default manifest;
