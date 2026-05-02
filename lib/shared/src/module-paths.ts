/**
 * Path → moduleKey resolver, derived from the canonical MODULE_REGISTRY.
 *
 * Both consumers — the frontend `<ModuleGate>` route guard AND the backend
 * `moduleGate` Express middleware — use `findModuleForPath` so the same
 * data drives both gates. Adding a new module only requires adding one
 * entry to MODULE_REGISTRY (with its `paths`); no separate map to keep
 * in sync.
 *
 * Backend usage: strip the API mount prefix (`/api`) before calling, so
 * `/api/patients/123` becomes `/patients/123` and matches the `patients`
 * module's `["/patients"]` prefix list.
 *
 * Resolution is longest-prefix-wins so `/ipd/advance-deposits` beats
 * `/ipd`, regardless of declaration order in the registry.
 */
import { MODULE_REGISTRY } from "./module-registry";

export interface ModulePathEntry {
  prefix: string;
  moduleKey: string;
}

/** Flat (prefix, moduleKey) list expanded from `MODULE_REGISTRY[].paths`. */
export const MODULE_PATH_MAP: ReadonlyArray<ModulePathEntry> = MODULE_REGISTRY
  .flatMap((m) => (m.paths ?? []).map((prefix) => ({ prefix, moduleKey: m.key })));

const SORTED_PATHS: ReadonlyArray<ModulePathEntry> = [...MODULE_PATH_MAP].sort(
  (a, b) => b.prefix.length - a.prefix.length,
);

/**
 * Match a URL path to a module key, longest-prefix-wins. Returns null when
 * the path doesn't belong to a gateable module (e.g. `/auth/login`,
 * `/admin/module-toggles`, the dashboard root, `/settings`). Callers MUST
 * pass the path without any `/api` prefix.
 */
export function findModuleForPath(path: string): string | null {
  for (const entry of SORTED_PATHS) {
    if (path === entry.prefix || path.startsWith(entry.prefix + "/")) {
      return entry.moduleKey;
    }
  }
  return null;
}
