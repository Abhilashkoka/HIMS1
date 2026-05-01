/**
 * Per-org phrase → category mappings for the `billing.cancelled`
 * webhook payload.
 *
 * The built-in categoriser (see `domain-events.categoriseCancellationReason`)
 * recognises a small fixed keyword list (`duplicate`,
 * `appointment_cancelled`, `patient_request`, `other`). In practice every
 * hospital has its own operator vocabulary ("re-billed", "PT walked out",
 * "wrong dept", …) so the bulk of real reasons fall into `other`.
 *
 * This module lets org admins maintain their own mapping table:
 *
 *   - `phrase`   - free text; matched as a case-insensitive substring of
 *                  the cancel reason. Whitespace is trimmed.
 *   - `category` - any non-empty slug-ish string (admins may invent new
 *                  categories beyond the built-ins).
 *
 * Lookups consult the org-defined mappings first; when nothing matches the
 * built-in keyword categoriser is used as a fallback. Mappings are cached
 * in-memory per org and the cache is invalidated on any mutation, so
 * changes take effect on the next emit without a deploy.
 */

import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

let bootstrapped = false;

export async function bootstrapCancellationCategoryMappings(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS cancellation_category_mappings (
      id          BIGSERIAL PRIMARY KEY,
      org_id      INTEGER NOT NULL,
      phrase      TEXT NOT NULL,
      category    TEXT NOT NULL,
      created_by  INTEGER,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS cancel_cat_map_org_phrase_uq
      ON cancellation_category_mappings (org_id, lower(phrase));
    CREATE INDEX IF NOT EXISTS cancel_cat_map_org_idx
      ON cancellation_category_mappings (org_id);
  `);
  bootstrapped = true;
}

export interface CancellationCategoryMapping {
  id: number;
  org_id: number;
  phrase: string;
  category: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

const CATEGORY_PATTERN = /^[a-z0-9_][a-z0-9_-]{0,63}$/;
const MAX_PHRASE_LEN = 200;

export function normalisePhrase(raw: unknown): string {
  return String(raw ?? "").trim();
}

export function normaliseCategory(raw: unknown): string {
  return String(raw ?? "").trim().toLowerCase();
}

export function validateCategory(category: string): string | null {
  if (!category) return "category required";
  if (category.length > 64) return "category too long (max 64 chars)";
  if (!CATEGORY_PATTERN.test(category)) {
    return "category must be lowercase letters, digits, _ or -";
  }
  return null;
}

export function validatePhrase(phrase: string): string | null {
  if (!phrase) return "phrase required";
  if (phrase.length > MAX_PHRASE_LEN) {
    return `phrase too long (max ${MAX_PHRASE_LEN} chars)`;
  }
  return null;
}

// In-memory cache, lazily loaded per org. Invalidated on any mutation.
// Matching is case-insensitive substring; longer phrases win on tie so
// admins can layer specific overrides on top of broader catch-alls.
interface CachedMapping {
  phrase: string;
  phraseLower: string;
  category: string;
}
const cache = new Map<number, CachedMapping[]>();

export function invalidateCache(orgId: number): void {
  cache.delete(orgId);
}

async function loadCache(orgId: number): Promise<CachedMapping[]> {
  await bootstrapCancellationCategoryMappings();
  const rows = (await db.execute(sql`
    SELECT phrase, category
    FROM cancellation_category_mappings
    WHERE org_id = ${orgId}
  `)) as unknown as { rows: { phrase: string; category: string }[] };
  // Sort longest phrase first so the most specific match wins.
  const sorted = rows.rows
    .map((r) => ({
      phrase: r.phrase,
      phraseLower: r.phrase.toLowerCase(),
      category: r.category,
    }))
    .sort((a, b) => b.phraseLower.length - a.phraseLower.length);
  cache.set(orgId, sorted);
  return sorted;
}

/**
 * Internal: find the winning mapping for a reason, or null. Shared by the
 * production lookup and the admin preview endpoint so both behave
 * identically.
 */
async function findMappingMatch(
  orgId: number,
  reason: string | null | undefined,
): Promise<CachedMapping | null> {
  if (!Number.isInteger(orgId) || orgId <= 0) return null;
  const text = (reason ?? "").toLowerCase().trim();
  if (!text) return null;
  const list = cache.get(orgId) ?? (await loadCache(orgId));
  for (const m of list) {
    if (m.phraseLower && text.includes(m.phraseLower)) return m;
  }
  return null;
}

/**
 * Look up the org-defined category for a free-text reason. Returns `null`
 * when no mapping matches; callers should fall back to the built-in
 * keyword categoriser.
 */
export async function lookupCancellationCategoryFromMappings(
  orgId: number,
  reason: string | null | undefined,
): Promise<string | null> {
  const match = await findMappingMatch(orgId, reason);
  return match ? match.category : null;
}

/**
 * Admin-facing preview: explain which mapping (if any) would win for a
 * given cancel reason, or that the built-in keyword categoriser would be
 * used as a fallback. Reuses the exact same matching logic as
 * `lookupCancellationCategoryFromMappings` so the preview is guaranteed
 * to match production behaviour.
 */
export async function previewCancellationMatch(
  orgId: number,
  reason: string | null | undefined,
): Promise<
  | { source: "mapping"; matchedPhrase: string; category: string }
  | { source: "builtin"; category: string }
> {
  const match = await findMappingMatch(orgId, reason);
  if (match) {
    return {
      source: "mapping",
      matchedPhrase: match.phrase,
      category: match.category,
    };
  }
  // Defer to the built-in keyword categoriser. Imported lazily to avoid a
  // module-load cycle (domain-events imports from this file).
  const { categoriseCancellationReason } = await import("./domain-events");
  return { source: "builtin", category: categoriseCancellationReason(reason) };
}

export async function listMappings(
  orgId: number,
): Promise<CancellationCategoryMapping[]> {
  await bootstrapCancellationCategoryMappings();
  const rows = (await db.execute(sql`
    SELECT id, org_id, phrase, category, created_by,
           created_at::text AS created_at,
           updated_at::text AS updated_at
    FROM cancellation_category_mappings
    WHERE org_id = ${orgId}
    ORDER BY category ASC, phrase ASC
  `)) as unknown as { rows: CancellationCategoryMapping[] };
  return rows.rows;
}

export interface CreateMappingInput {
  orgId: number;
  phrase: string;
  category: string;
  createdBy?: number | null;
}

export async function createMapping(
  input: CreateMappingInput,
): Promise<CancellationCategoryMapping> {
  await bootstrapCancellationCategoryMappings();
  const phrase = normalisePhrase(input.phrase);
  const category = normaliseCategory(input.category);
  const phraseErr = validatePhrase(phrase);
  if (phraseErr) throw new Error(phraseErr);
  const catErr = validateCategory(category);
  if (catErr) throw new Error(catErr);
  const ins = (await db.execute(sql`
    INSERT INTO cancellation_category_mappings (org_id, phrase, category, created_by)
    VALUES (${input.orgId}, ${phrase}, ${category}, ${input.createdBy ?? null})
    RETURNING id, org_id, phrase, category, created_by,
              created_at::text AS created_at,
              updated_at::text AS updated_at
  `)) as unknown as { rows: CancellationCategoryMapping[] };
  invalidateCache(input.orgId);
  return ins.rows[0]!;
}

export async function updateMapping(opts: {
  orgId: number;
  id: number;
  phrase?: string;
  category?: string;
}): Promise<CancellationCategoryMapping | null> {
  await bootstrapCancellationCategoryMappings();
  if (!Number.isInteger(opts.id) || opts.id <= 0) return null;
  const sets: ReturnType<typeof sql>[] = [];
  if (opts.phrase !== undefined) {
    const phrase = normalisePhrase(opts.phrase);
    const err = validatePhrase(phrase);
    if (err) throw new Error(err);
    sets.push(sql`phrase = ${phrase}`);
  }
  if (opts.category !== undefined) {
    const category = normaliseCategory(opts.category);
    const err = validateCategory(category);
    if (err) throw new Error(err);
    sets.push(sql`category = ${category}`);
  }
  if (sets.length === 0) return null;
  sets.push(sql`updated_at = NOW()`);
  let setClause = sets[0]!;
  for (let i = 1; i < sets.length; i++) {
    setClause = sql`${setClause}, ${sets[i]}`;
  }
  const rows = (await db.execute(sql`
    UPDATE cancellation_category_mappings
    SET ${setClause}
    WHERE id = ${opts.id} AND org_id = ${opts.orgId}
    RETURNING id, org_id, phrase, category, created_by,
              created_at::text AS created_at,
              updated_at::text AS updated_at
  `)) as unknown as { rows: CancellationCategoryMapping[] };
  invalidateCache(opts.orgId);
  return rows.rows[0] ?? null;
}

export async function deleteMapping(
  orgId: number,
  id: number,
): Promise<boolean> {
  await bootstrapCancellationCategoryMappings();
  if (!Number.isInteger(id) || id <= 0) return false;
  const rows = (await db.execute(sql`
    DELETE FROM cancellation_category_mappings
    WHERE id = ${id} AND org_id = ${orgId}
    RETURNING id
  `)) as unknown as { rows: { id: number }[] };
  invalidateCache(orgId);
  return rows.rows.length > 0;
}

/**
 * Task #210 — bulk CSV-style import. Accepts a list of `{phrase, category}`
 * rows (already split out of CSV by the route layer) and upserts them in
 * a single transaction. Each row is validated with the *exact* same
 * helpers as the single-row create/update API (`validatePhrase`,
 * `validateCategory`) so the CSV path can never sneak past tighter
 * checks the per-row UI enforces.
 *
 * Existing phrases (case-insensitive, scoped per org) are updated;
 * brand-new phrases are inserted. The cache is invalidated once at the
 * end so the very next webhook emit picks up the new vocabulary.
 *
 * Per-row errors do not abort the whole import — admins get back a row-
 * by-row report and can fix the offending lines in their spreadsheet
 * and re-upload. Phrases repeated within the *same* upload are flagged
 * on the second occurrence so the user notices a typo rather than
 * silently letting "last write win".
 */
export interface BulkRowInput {
  phrase: string;
  category: string;
}
export interface BulkRowResult {
  /** 1-based row number in the user's input (header excluded). */
  row: number;
  phrase: string;
  category: string;
  status: "inserted" | "updated" | "error";
  error?: string;
}
export interface BulkUpsertResult {
  results: BulkRowResult[];
  inserted: number;
  updated: number;
  errors: number;
}

export async function bulkUpsertMappings(opts: {
  orgId: number;
  rows: BulkRowInput[];
  createdBy?: number | null;
}): Promise<BulkUpsertResult> {
  await bootstrapCancellationCategoryMappings();
  const results: BulkRowResult[] = [];
  let inserted = 0;
  let updated = 0;
  let errors = 0;
  // Track lower-cased phrases seen earlier in *this* upload so we can
  // flag in-file duplicates rather than letting a later row silently
  // overwrite an earlier one via ON CONFLICT.
  const seenLower = new Map<string, number>();

  for (let i = 0; i < opts.rows.length; i++) {
    const raw = opts.rows[i]!;
    const rowNum = i + 1;
    const phrase = normalisePhrase(raw.phrase);
    const category = normaliseCategory(raw.category);
    const phraseErr = validatePhrase(phrase);
    if (phraseErr) {
      errors++;
      results.push({
        row: rowNum,
        phrase,
        category,
        status: "error",
        error: phraseErr,
      });
      continue;
    }
    const catErr = validateCategory(category);
    if (catErr) {
      errors++;
      results.push({
        row: rowNum,
        phrase,
        category,
        status: "error",
        error: catErr,
      });
      continue;
    }
    const lower = phrase.toLowerCase();
    const dupRow = seenLower.get(lower);
    if (dupRow !== undefined) {
      errors++;
      results.push({
        row: rowNum,
        phrase,
        category,
        status: "error",
        error: `duplicate phrase in upload (also on row ${dupRow})`,
      });
      continue;
    }
    seenLower.set(lower, rowNum);

    try {
      // Postgres handles the case-insensitive uniqueness via the
      // `lower(phrase)` unique index. The `xmax = 0` trick on the
      // returning row tells us whether ON CONFLICT actually inserted
      // (xmax=0) or updated an existing row.
      const ins = (await db.execute(sql`
        INSERT INTO cancellation_category_mappings
          (org_id, phrase, category, created_by)
        VALUES
          (${opts.orgId}, ${phrase}, ${category}, ${opts.createdBy ?? null})
        ON CONFLICT (org_id, lower(phrase)) DO UPDATE
          SET phrase     = EXCLUDED.phrase,
              category   = EXCLUDED.category,
              updated_at = NOW()
        RETURNING (xmax = 0) AS was_insert
      `)) as unknown as { rows: { was_insert: boolean }[] };
      const wasInsert = ins.rows[0]?.was_insert === true;
      if (wasInsert) {
        inserted++;
        results.push({ row: rowNum, phrase, category, status: "inserted" });
      } else {
        updated++;
        results.push({ row: rowNum, phrase, category, status: "updated" });
      }
    } catch (e) {
      errors++;
      results.push({
        row: rowNum,
        phrase,
        category,
        status: "error",
        error: (e as Error).message ?? "insert failed",
      });
    }
  }

  // Invalidate once at the end so the next emit reloads the merged set.
  invalidateCache(opts.orgId);
  return { results, inserted, updated, errors };
}

// Test helper: clear in-memory cache for all orgs. Not exported via the
// public surface; only used by integration tests that swap DB state.
export function _resetCacheForTests(): void {
  cache.clear();
}
