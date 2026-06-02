/**
 * Per-org ward-name → care-level mappings for the `oldCareLevel` /
 * `newCareLevel` fields on the `admission.transferred` webhook payload.
 *
 * The built-in categoriser (see `domain-events.deriveCareLevel`) recognises
 * a small fixed keyword list (`icu`, `hdu`, `recovery`, `emergency`,
 * `general`). In practice every hospital names its wards differently — a
 * ward called "Critical Care" or "Step-Down Unit" silently falls through to
 * `general`. This module lets org admins maintain their own mapping table:
 *
 *   - `pattern`    - free text; matched as a case-insensitive substring of
 *                    the ward name. Whitespace is trimmed.
 *   - `careLevel`  - any non-empty slug-ish string (admins may invent new
 *                    care levels beyond the built-ins).
 *
 * Lookups consult the org-defined mappings first; when nothing matches the
 * built-in keyword categoriser is used as a fallback. Mappings are cached
 * in-memory per org and the cache is invalidated on any mutation, so
 * changes take effect on the next emit without a deploy. This mirrors the
 * `cancellation-categories` module one-for-one.
 */

import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

let bootstrapped = false;

export async function bootstrapWardCareLevelMappings(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ward_care_level_mappings (
      id          BIGSERIAL PRIMARY KEY,
      org_id      INTEGER NOT NULL,
      pattern     TEXT NOT NULL,
      care_level  TEXT NOT NULL,
      created_by  INTEGER,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ward_care_lvl_map_org_pattern_uq
      ON ward_care_level_mappings (org_id, lower(pattern));
    CREATE INDEX IF NOT EXISTS ward_care_lvl_map_org_idx
      ON ward_care_level_mappings (org_id);
  `);
  bootstrapped = true;
}

export interface WardCareLevelMapping {
  id: number;
  org_id: number;
  pattern: string;
  care_level: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

const CARE_LEVEL_PATTERN = /^[a-z0-9_][a-z0-9_-]{0,63}$/;
const MAX_PATTERN_LEN = 200;

export function normalisePattern(raw: unknown): string {
  return String(raw ?? "").trim();
}

export function normaliseCareLevel(raw: unknown): string {
  return String(raw ?? "").trim().toLowerCase();
}

export function validateCareLevel(careLevel: string): string | null {
  if (!careLevel) return "care level required";
  if (careLevel.length > 64) return "care level too long (max 64 chars)";
  if (!CARE_LEVEL_PATTERN.test(careLevel)) {
    return "care level must be lowercase letters, digits, _ or -";
  }
  return null;
}

export function validatePattern(pattern: string): string | null {
  if (!pattern) return "pattern required";
  if (pattern.length > MAX_PATTERN_LEN) {
    return `pattern too long (max ${MAX_PATTERN_LEN} chars)`;
  }
  return null;
}

// In-memory cache, lazily loaded per org. Invalidated on any mutation.
// Matching is case-insensitive substring; longer patterns win on tie so
// admins can layer specific overrides on top of broader catch-alls.
interface CachedMapping {
  pattern: string;
  patternLower: string;
  careLevel: string;
}
const cache = new Map<number, CachedMapping[]>();

export function invalidateCache(orgId: number): void {
  cache.delete(orgId);
}

async function loadCache(orgId: number): Promise<CachedMapping[]> {
  await bootstrapWardCareLevelMappings();
  const rows = (await db.execute(sql`
    SELECT pattern, care_level
    FROM ward_care_level_mappings
    WHERE org_id = ${orgId}
  `)) as unknown as { rows: { pattern: string; care_level: string }[] };
  // Sort longest pattern first so the most specific match wins.
  const sorted = rows.rows
    .map((r) => ({
      pattern: r.pattern,
      patternLower: r.pattern.toLowerCase(),
      careLevel: r.care_level,
    }))
    .sort((a, b) => b.patternLower.length - a.patternLower.length);
  cache.set(orgId, sorted);
  return sorted;
}

/**
 * Internal: find the winning mapping for a ward name, or null. Shared by
 * the production lookup and the admin preview endpoint so both behave
 * identically.
 */
async function findMappingMatch(
  orgId: number,
  wardName: string | null | undefined,
): Promise<CachedMapping | null> {
  if (!Number.isInteger(orgId) || orgId <= 0) return null;
  const text = (wardName ?? "").toLowerCase().trim();
  if (!text) return null;
  const list = cache.get(orgId) ?? (await loadCache(orgId));
  for (const m of list) {
    if (m.patternLower && text.includes(m.patternLower)) return m;
  }
  return null;
}

/**
 * Look up the org-defined care level for a ward name. Returns `null` when
 * no mapping matches; callers should fall back to the built-in keyword
 * categoriser (`deriveCareLevel`).
 */
export async function lookupCareLevelFromMappings(
  orgId: number,
  wardName: string | null | undefined,
): Promise<string | null> {
  const match = await findMappingMatch(orgId, wardName);
  return match ? match.careLevel : null;
}

/**
 * Admin-facing preview: explain which mapping (if any) would win for a
 * given ward name, or that the built-in keyword categoriser would be used
 * as a fallback. Reuses the exact same matching logic as
 * `lookupCareLevelFromMappings` so the preview is guaranteed to match
 * production behaviour.
 */
export async function previewCareLevelMatch(
  orgId: number,
  wardName: string | null | undefined,
): Promise<
  | { source: "mapping"; matchedPattern: string; careLevel: string }
  | { source: "builtin"; careLevel: string | null }
> {
  const match = await findMappingMatch(orgId, wardName);
  if (match) {
    return {
      source: "mapping",
      matchedPattern: match.pattern,
      careLevel: match.careLevel,
    };
  }
  // Defer to the built-in keyword categoriser. Imported lazily to avoid a
  // module-load cycle (domain-events imports from this file).
  const { deriveCareLevel } = await import("./domain-events");
  return { source: "builtin", careLevel: deriveCareLevel(wardName) };
}

export async function listMappings(
  orgId: number,
): Promise<WardCareLevelMapping[]> {
  await bootstrapWardCareLevelMappings();
  const rows = (await db.execute(sql`
    SELECT id, org_id, pattern, care_level, created_by,
           created_at::text AS created_at,
           updated_at::text AS updated_at
    FROM ward_care_level_mappings
    WHERE org_id = ${orgId}
    ORDER BY care_level ASC, pattern ASC
  `)) as unknown as { rows: WardCareLevelMapping[] };
  return rows.rows;
}

export interface CreateMappingInput {
  orgId: number;
  pattern: string;
  careLevel: string;
  createdBy?: number | null;
}

export async function createMapping(
  input: CreateMappingInput,
): Promise<WardCareLevelMapping> {
  await bootstrapWardCareLevelMappings();
  const pattern = normalisePattern(input.pattern);
  const careLevel = normaliseCareLevel(input.careLevel);
  const patternErr = validatePattern(pattern);
  if (patternErr) throw new Error(patternErr);
  const lvlErr = validateCareLevel(careLevel);
  if (lvlErr) throw new Error(lvlErr);
  const ins = (await db.execute(sql`
    INSERT INTO ward_care_level_mappings (org_id, pattern, care_level, created_by)
    VALUES (${input.orgId}, ${pattern}, ${careLevel}, ${input.createdBy ?? null})
    RETURNING id, org_id, pattern, care_level, created_by,
              created_at::text AS created_at,
              updated_at::text AS updated_at
  `)) as unknown as { rows: WardCareLevelMapping[] };
  invalidateCache(input.orgId);
  return ins.rows[0]!;
}

export async function updateMapping(opts: {
  orgId: number;
  id: number;
  pattern?: string;
  careLevel?: string;
}): Promise<WardCareLevelMapping | null> {
  await bootstrapWardCareLevelMappings();
  if (!Number.isInteger(opts.id) || opts.id <= 0) return null;
  const sets: ReturnType<typeof sql>[] = [];
  if (opts.pattern !== undefined) {
    const pattern = normalisePattern(opts.pattern);
    const err = validatePattern(pattern);
    if (err) throw new Error(err);
    sets.push(sql`pattern = ${pattern}`);
  }
  if (opts.careLevel !== undefined) {
    const careLevel = normaliseCareLevel(opts.careLevel);
    const err = validateCareLevel(careLevel);
    if (err) throw new Error(err);
    sets.push(sql`care_level = ${careLevel}`);
  }
  if (sets.length === 0) return null;
  sets.push(sql`updated_at = NOW()`);
  let setClause = sets[0]!;
  for (let i = 1; i < sets.length; i++) {
    setClause = sql`${setClause}, ${sets[i]}`;
  }
  const rows = (await db.execute(sql`
    UPDATE ward_care_level_mappings
    SET ${setClause}
    WHERE id = ${opts.id} AND org_id = ${opts.orgId}
    RETURNING id, org_id, pattern, care_level, created_by,
              created_at::text AS created_at,
              updated_at::text AS updated_at
  `)) as unknown as { rows: WardCareLevelMapping[] };
  invalidateCache(opts.orgId);
  return rows.rows[0] ?? null;
}

export async function deleteMapping(
  orgId: number,
  id: number,
): Promise<boolean> {
  await bootstrapWardCareLevelMappings();
  if (!Number.isInteger(id) || id <= 0) return false;
  const rows = (await db.execute(sql`
    DELETE FROM ward_care_level_mappings
    WHERE id = ${id} AND org_id = ${orgId}
    RETURNING id
  `)) as unknown as { rows: { id: number }[] };
  invalidateCache(orgId);
  return rows.rows.length > 0;
}
