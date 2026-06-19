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
// Separate latch for the defensive `patient_bills` column adds used by
// `listUnmappedRecentReasons`. We can't fold this into the main
// `bootstrapped` flag because that latch fires from many code paths
// (every mapping create/update/delete) that have no business issuing
// DDL against `patient_bills`.
let patientBillsColumnsEnsured = false;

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

/**
 * Task #257 — admin "test a list" preview. Run the same matcher as
 * {@link previewCancellationMatch} for a batch of free-text reasons in
 * a single round-trip so admins can paste yesterday's actual cancel
 * reasons (or upload a CSV) and spot which ones still bucket as the
 * built-in `other` fallback — i.e. which operator vocabulary still
 * needs a mapping.
 *
 * Empty / whitespace-only rows are reported with `source: "empty"` so
 * the admin sees that copy-pasted blank lines were skipped on purpose,
 * rather than silently disappearing from the result table.
 *
 * Caller is responsible for capping the input list size at the route
 * layer; this service trusts its input and only does the matching.
 *
 * `otherCount` counts rows that fell through to the built-in
 * categoriser AND landed on `other` — the canonical "still needs a
 * mapping" gap. Built-in matches like `duplicate` or
 * `appointment_cancelled` are deliberately excluded from the gap
 * count: they're already classified, just not via a custom mapping.
 */
export type BulkPreviewRowResult =
  | { row: number; reason: string; source: "mapping"; matchedPhrase: string; category: string }
  | { row: number; reason: string; source: "builtin"; category: string }
  | { row: number; reason: string; source: "empty" };

export interface BulkPreviewResult {
  rows: BulkPreviewRowResult[];
  total: number;
  otherCount: number;
  mappingCount: number;
  builtinCount: number;
  emptyCount: number;
}

export async function bulkPreviewCancellationMatches(opts: {
  orgId: number;
  reasons: ReadonlyArray<string | null | undefined>;
}): Promise<BulkPreviewResult> {
  // Prime the cache once so a 200-row preview doesn't re-issue the
  // SELECT against the mappings table for every row. findMappingMatch
  // already memoises per-org, but loading once up-front keeps the
  // first row's latency consistent with the rest.
  await loadCacheIfMissing(opts.orgId);

  const rows: BulkPreviewRowResult[] = [];
  let otherCount = 0;
  let mappingCount = 0;
  let builtinCount = 0;
  let emptyCount = 0;
  for (let i = 0; i < opts.reasons.length; i++) {
    const raw = opts.reasons[i];
    const reason = String(raw ?? "");
    const rowNum = i + 1;
    if (!reason.trim()) {
      emptyCount++;
      rows.push({ row: rowNum, reason, source: "empty" });
      continue;
    }
    const result = await previewCancellationMatch(opts.orgId, reason);
    if (result.source === "mapping") {
      mappingCount++;
      rows.push({
        row: rowNum,
        reason,
        source: "mapping",
        matchedPhrase: result.matchedPhrase,
        category: result.category,
      });
    } else {
      builtinCount++;
      if (result.category === "other") otherCount++;
      rows.push({
        row: rowNum,
        reason,
        source: "builtin",
        category: result.category,
      });
    }
  }
  return {
    rows,
    total: opts.reasons.length,
    otherCount,
    mappingCount,
    builtinCount,
    emptyCount,
  };
}

async function loadCacheIfMissing(orgId: number): Promise<void> {
  if (!Number.isInteger(orgId) || orgId <= 0) return;
  if (cache.has(orgId)) return;
  await loadCache(orgId);
}

/**
 * Task #820 — cheap freshness signal for the partner-facing
 * `GET /api/v1/bills/cancellation-categories` discovery endpoint.
 *
 * Partners cache that vocabulary in long-lived dropdowns and need a way
 * to tell, without re-pulling the whole payload, whether an org admin has
 * since added / edited / deleted a mapping. We summarise the org's
 * mappings table into a compact `{ maxUpdatedAt, count }` pair:
 *
 *   - `maxUpdatedAt` (epoch millis) moves forward on every insert/update
 *     (both stamp `updated_at = NOW()`).
 *   - `count` moves on every insert/delete, covering the one case
 *     `maxUpdatedAt` can't see on its own: deleting a row leaves the
 *     remaining rows' timestamps untouched, but the count drops.
 *
 * The route combines this with a built-in vocabulary version (so a deploy
 * that changes `BUILTIN_CANCELLATION_CATEGORIES` also rotates the ETag)
 * to form the ETag / `version` field. Kept here next to the mutation
 * helpers so the invalidation story lives in one place.
 */
export async function getCancellationCategoriesVersionInfo(
  orgId: number,
): Promise<{ maxUpdatedAt: number | null; count: number }> {
  await bootstrapCancellationCategoryMappings();
  const rows = (await db.execute(sql`
    SELECT
      COUNT(*)::int                                   AS count,
      EXTRACT(EPOCH FROM MAX(updated_at)) * 1000      AS max_updated_at_ms
    FROM cancellation_category_mappings
    WHERE org_id = ${orgId}
  `)) as unknown as {
    rows: { count: number; max_updated_at_ms: string | number | null }[];
  };
  const row = rows.rows[0];
  const count = row ? Number(row.count) : 0;
  const rawMax = row?.max_updated_at_ms ?? null;
  const maxUpdatedAt =
    rawMax === null ? null : Math.round(Number(rawMax));
  return { maxUpdatedAt, count };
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
  /**
   * Task #939 — dry-run only: the category of the row that would be
   * overwritten, so the admin can see a `previousCategory -> category`
   * diff in the preview panel before committing. Set on `status:
   * "updated"` rows only; absent for inserts and errors. The live
   * import path leaves it undefined to avoid a second SELECT round
   * trip on the hot import path — the diff is a preview-time aid.
   */
  previousCategory?: string;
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
  /**
   * Task #880 — dry-run / preview mode. When true, the function runs
   * the *exact* same validation, in-upload duplicate-detection and
   * insert-vs-update classification as the live path, but issues no
   * INSERTs and skips the post-run cache invalidation. Result rows
   * still carry `status: "inserted" | "updated" | "error"` (i.e.
   * "would-insert" / "would-update" semantics) so the admin UI can
   * render the preview with the same shape as the live response.
   *
   * To classify each row without touching the DB, we snapshot the org's
   * existing lower-cased phrases up front and check against the set as
   * we walk the upload. New phrases also get added to the set so a row
   * pasted twice in the same upload is reported once as "would insert"
   * and once as "duplicate phrase in upload" — matching what the live
   * path does (the second occurrence errors before reaching ON CONFLICT).
   */
  dryRun?: boolean;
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

  // Dry-run only: snapshot the org's existing phrases (lower-cased) so
  // we can decide insert vs update without writing. We deliberately
  // re-query rather than reuse the matcher cache because the cache
  // sorts/filters for the longest-match lookup and may exclude empty
  // phrases — for the upsert pipeline we just need the raw phrase
  // → category map. The `category` is needed by Task #939 so updated
  // rows can carry `previousCategory` for the on-screen diff.
  let existingByLower: Map<string, string> | null = null;
  if (opts.dryRun) {
    const existing = (await db.execute(sql`
      SELECT lower(phrase) AS phrase_lower, category
      FROM cancellation_category_mappings
      WHERE org_id = ${opts.orgId}
    `)) as unknown as { rows: { phrase_lower: string; category: string }[] };
    existingByLower = new Map(
      existing.rows.map((r) => [r.phrase_lower, r.category]),
    );
  }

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

    if (opts.dryRun) {
      // Classify against the snapshot WITHOUT mutating the DB. Update
      // the snapshot too so a row that "would insert" is treated as
      // existing for any later rows that depend on it (irrelevant
      // today since duplicate detection short-circuits earlier, but
      // keeps the snapshot self-consistent for future use).
      const previousCategory = existingByLower!.get(lower);
      if (previousCategory !== undefined) {
        updated++;
        // Task #939 — surface the row that would be overwritten so the
        // preview panel can render `oldCat -> newCat` and flag no-ops
        // (same category) so admins can spot accidental reclassifications
        // from a stale spreadsheet.
        results.push({
          row: rowNum,
          phrase,
          category,
          status: "updated",
          previousCategory,
        });
      } else {
        inserted++;
        results.push({ row: rowNum, phrase, category, status: "inserted" });
        existingByLower!.set(lower, category);
      }
      continue;
    }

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
  // Dry runs never mutate the DB so there's nothing to invalidate; we
  // skip the call to keep "preview" cheap and side-effect-free.
  if (!opts.dryRun) invalidateCache(opts.orgId);
  return { results, inserted, updated, errors };
}

/**
 * Admin-facing: surface the most-frequent recent cancellation reasons that
 * still fall through to the catch-all `other` bucket — i.e. neither the
 * org's own phrase mappings nor the built-in keyword categoriser would
 * match them today. Lets admins discover which operator vocabulary is
 * worth mapping next.
 *
 * Aggregates `patient_bills` rows from the trailing window (default 30
 * days) by lower-cased trimmed reason, picks a canonical representative
 * (the most recent casing as stored), then re-runs the live matcher per
 * candidate so the result reflects the org's *current* mappings — not
 * whatever `cancellation_category` happened to be stamped at cancel time.
 *
 * The candidate pool from SQL is bounded so an org with thousands of
 * unique noisy reasons can't blow up the request; we then return the top
 * `limit` after filtering. Reasons map to "unmapped" when both the
 * per-org mapping lookup and the built-in keyword categoriser yield no
 * useful category (the latter falls back to `other`).
 */
/**
 * Task #814 — a "why is this in 'other'?" hint attached to each unmapped
 * reason. Points the admin at the closest *near-miss*: either an existing
 * org mapping whose phrase is a typo away ("re-billd" vs the saved
 * "re-billed") or a built-in keyword the reason almost tripped ("patient
 * ask" vs "patient asked"). Computed with a cheap Levenshtein match so
 * admins fix the typo in the existing mapping instead of creating a
 * duplicate, and learn which built-in keywords exist.
 *
 * `kind`:
 *   - "mapping"  — the near-miss is an existing org mapping. `mappingId`
 *                  is set so the UI can jump straight to editing it.
 *   - "builtin"  — the near-miss is a built-in keyword. `mappingId` is
 *                  absent; the UI pre-fills `phrase` as a new mapping.
 * `phrase`    — the candidate phrase as it should be shown / pre-filled.
 * `category`  — the category that candidate resolves to (the mapping's
 *               own category, or the built-in keyword's bucket).
 * `distance`  — Levenshtein edit distance of the closest token window;
 *               always ≥ 1 (an exact match would already have matched).
 */
export interface UnmappedReasonHint {
  kind: "mapping" | "builtin";
  phrase: string;
  category: string;
  distance: number;
  mappingId?: number;
}

export interface UnmappedRecentReason {
  reason: string;
  count: number;
  lastSeenAt: string;
  hint?: UnmappedReasonHint;
}

// Built-in keyword near-miss candidates. These mirror the keyword checks
// in `domain-events.categoriseCancellationReason` — when one of those
// checks *almost* fired (a typo/inflection away) we surface the canonical
// keyword so the admin can map it explicitly. The `phrase` is what the UI
// pre-fills as a new mapping; `category` is the bucket the built-in
// categoriser assigns when the keyword matches exactly.
const BUILTIN_KEYWORD_CANDIDATES: ReadonlyArray<{
  phrase: string;
  category: string;
}> = [
  { phrase: "duplicate", category: "duplicate" },
  { phrase: "appointment cancelled", category: "appointment_cancelled" },
  { phrase: "patient request", category: "patient_request" },
  { phrase: "patient requested", category: "patient_request" },
  { phrase: "patient asked", category: "patient_request" },
];

// Max Levenshtein distance for a near-miss to be worth surfacing. ≤ 2
// catches single typos and short inflections ("ask" → "asked") without
// pairing unrelated phrases.
const NEAR_MISS_MAX_DISTANCE = 2;

interface HintCandidate {
  kind: "mapping" | "builtin";
  phrase: string;
  phraseLower: string;
  category: string;
  mappingId?: number;
}

/**
 * Classic two-row Levenshtein edit distance. Small inputs (cancel
 * reasons and phrase windows), so the O(m·n) DP is fine.
 */
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    const curr = new Array<number>(n + 1);
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[n];
}

/**
 * Distance of the closest token-window in `words` (the reason split on
 * whitespace) to `phraseLower`. We slide a window the same word-count as
 * the candidate phrase so a short phrase ("duplicate") is compared
 * against individual reason words rather than the whole sentence — that
 * keeps the distance meaningful for long noisy reasons. Returns `null`
 * when nothing lands within the near-miss threshold, or when the closest
 * window is an exact match (distance 0) — an exact match would already
 * have been caught by the substring matcher / built-in categoriser, so
 * it can't be an *unmapped* reason.
 */
function nearMissDistance(
  words: string[],
  reasonLower: string,
  phraseLower: string,
): number | null {
  const phraseWords = phraseLower.split(/\s+/).filter(Boolean);
  const wc = phraseWords.length;
  if (wc === 0) return null;
  let dist = Infinity;
  if (words.length >= wc) {
    for (let i = 0; i + wc <= words.length; i++) {
      const window = words.slice(i, i + wc).join(" ");
      const d = levenshtein(window, phraseLower);
      if (d < dist) dist = d;
      if (dist === 0) break;
    }
  } else {
    dist = levenshtein(reasonLower, phraseLower);
  }
  if (!Number.isFinite(dist) || dist === 0) return null;
  // Don't let the fixed cap pair tiny phrases with anything: a distance
  // of 2 against a 3-char phrase is noise. Cap at phrase length - 1.
  const maxAllowed = Math.min(
    NEAR_MISS_MAX_DISTANCE,
    Math.max(1, phraseLower.length - 1),
  );
  if (dist > maxAllowed) return null;
  return dist;
}

/**
 * Pick the single best near-miss hint for one reason. Lowest distance
 * wins; ties prefer an existing mapping over a built-in keyword (so
 * admins fix their own typo instead of duplicating it), then the longer
 * (more specific) phrase.
 */
function findUnmappedHint(
  reasonLower: string,
  candidates: HintCandidate[],
): UnmappedReasonHint | null {
  if (!reasonLower) return null;
  const words = reasonLower.split(/\s+/).filter(Boolean);
  let best: { candidate: HintCandidate; distance: number } | null = null;
  for (const c of candidates) {
    const d = nearMissDistance(words, reasonLower, c.phraseLower);
    if (d === null) continue;
    if (best === null) {
      best = { candidate: c, distance: d };
      continue;
    }
    if (d < best.distance) {
      best = { candidate: c, distance: d };
    } else if (d === best.distance) {
      const better =
        c.kind !== best.candidate.kind
          ? c.kind === "mapping"
          : c.phraseLower.length > best.candidate.phraseLower.length;
      if (better) best = { candidate: c, distance: d };
    }
  }
  if (!best) return null;
  return {
    kind: best.candidate.kind,
    phrase: best.candidate.phrase,
    category: best.candidate.category,
    distance: best.distance,
    ...(best.candidate.mappingId !== undefined
      ? { mappingId: best.candidate.mappingId }
      : {}),
  };
}

const UNMAPPED_DEFAULT_DAYS = 30;
const UNMAPPED_DEFAULT_LIMIT = 20;
const UNMAPPED_MAX_LIMIT = 100;
const UNMAPPED_MAX_DAYS = 365;
const UNMAPPED_CANDIDATE_POOL = 200;

export async function listUnmappedRecentReasons(opts: {
  orgId: number;
  days?: number;
  limit?: number;
}): Promise<{ rows: UnmappedRecentReason[]; days: number; limit: number }> {
  await bootstrapCancellationCategoryMappings();
  // Make sure the cancelled_at / cancellation_reason columns exist on
  // older databases. Latched so we don't issue DDL on every request —
  // important both for cost (the route is admin-facing but could be
  // polled by the UI) and for hardened DB roles that may not have DDL
  // permissions in production once the schema is settled.
  if (!patientBillsColumnsEnsured) {
    await db.execute(sql`
      ALTER TABLE patient_bills
        ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
        ADD COLUMN IF NOT EXISTS cancellation_reason text
    `);
    patientBillsColumnsEnsured = true;
  }

  const days = clampInt(opts.days, UNMAPPED_DEFAULT_DAYS, 1, UNMAPPED_MAX_DAYS);
  const limit = clampInt(
    opts.limit,
    UNMAPPED_DEFAULT_LIMIT,
    1,
    UNMAPPED_MAX_LIMIT,
  );

  // Aggregate distinct cancellation reasons in the window for this org.
  // Lower-case + trim grouping collapses casing/whitespace variants; we
  // surface the most-recently-seen original casing for display so the
  // "Map this" button gets a phrase the admin will recognise.
  const aggregated = (await db.execute(sql`
    SELECT
      LOWER(TRIM(cancellation_reason))                              AS key,
      (ARRAY_AGG(cancellation_reason ORDER BY cancelled_at DESC))[1] AS display_reason,
      COUNT(*)::int                                                 AS count,
      MAX(cancelled_at)::text                                       AS last_seen_at
    FROM patient_bills
    WHERE org_id = ${opts.orgId}
      AND is_cancelled = true
      AND cancelled_at IS NOT NULL
      AND cancelled_at >= NOW() - (${days}::int * INTERVAL '1 day')
      AND cancellation_reason IS NOT NULL
      AND LENGTH(TRIM(cancellation_reason)) > 0
    GROUP BY LOWER(TRIM(cancellation_reason))
    ORDER BY COUNT(*) DESC, MAX(cancelled_at) DESC
    LIMIT ${UNMAPPED_CANDIDATE_POOL}
  `)) as unknown as {
    rows: {
      key: string;
      display_reason: string;
      count: number;
      last_seen_at: string;
    }[];
  };

  if (aggregated.rows.length === 0) {
    return { rows: [], days, limit };
  }

  // Lazy import to avoid the module-load cycle described above.
  const { categoriseCancellationReason } = await import("./domain-events");

  // Task #814 — assemble the near-miss candidate pool once: the org's
  // own mappings (with id + category so the UI can jump to edit) plus the
  // built-in keywords. Reused for every unmapped row's hint computation.
  const mappingRows = (await db.execute(sql`
    SELECT id, phrase, category
    FROM cancellation_category_mappings
    WHERE org_id = ${opts.orgId}
  `)) as unknown as {
    rows: { id: number; phrase: string; category: string }[];
  };
  const hintCandidates: HintCandidate[] = [];
  for (const m of mappingRows.rows) {
    const phrase = String(m.phrase);
    const phraseLower = phrase.toLowerCase().trim();
    if (!phraseLower) continue;
    hintCandidates.push({
      kind: "mapping",
      phrase,
      phraseLower,
      category: String(m.category),
      mappingId: Number(m.id),
    });
  }
  for (const b of BUILTIN_KEYWORD_CANDIDATES) {
    hintCandidates.push({
      kind: "builtin",
      phrase: b.phrase,
      phraseLower: b.phrase,
      category: b.category,
    });
  }

  const out: UnmappedRecentReason[] = [];
  for (const row of aggregated.rows) {
    const reason = String(row.display_reason ?? "").trim();
    if (!reason) continue;
    const mapped = await findMappingMatch(opts.orgId, reason);
    if (mapped) continue;
    if (categoriseCancellationReason(reason) !== "other") continue;
    const hint = findUnmappedHint(reason.toLowerCase().trim(), hintCandidates);
    out.push({
      reason,
      count: Number(row.count) || 0,
      lastSeenAt: String(row.last_seen_at),
      ...(hint ? { hint } : {}),
    });
    if (out.length >= limit) break;
  }
  return { rows: out, days, limit };
}

/**
 * Task #258 — admin-facing per-mapping usage counts.
 *
 * For each mapping the org has defined, count how many real cancellations
 * in the trailing window (default 30 days) it would have matched today.
 * "Today" is the operative word: like the unmapped-reasons feed and the
 * preview endpoint, attribution is recomputed from the *current* mapping
 * table, not from whatever `cancellation_category` happened to be stamped
 * at cancel time. That way an admin who renames or re-targets a mapping
 * sees the numbers update on the very next page load, instead of having
 * to wait for new cancellations to come in.
 *
 * Attribution mirrors the production matcher (see `findMappingMatch`):
 * the longest matching phrase wins per reason, so a single bill is only
 * credited to one mapping rather than every mapping whose phrase happens
 * to appear in the reason text.
 *
 * Mappings with no matches in the window are simply omitted from the
 * response — the frontend merges the result into the existing mappings
 * table by id and treats absent rows as a count of 0. Doing the merge
 * client-side keeps this endpoint cheap (no extra join back to the
 * mappings table just to materialise zero rows) and keeps the existing
 * `GET /cancellation-mappings` listing as the source of truth for which
 * mappings exist.
 *
 * Bounded by the same `UNMAPPED_CANDIDATE_POOL` cap as the unmapped
 * feed: at most the top-200 most-frequent distinct reason strings in
 * the window are considered, so a noisy org can't blow up the request.
 * Real-world taxonomies sit comfortably under that ceiling and the
 * tail beyond it would barely move the displayed counts anyway.
 */
export interface MappingUsageStat {
  mappingId: number;
  count: number;
  lastMatchedAt: string | null;
}

export interface MappingUsageStatsResult {
  rows: MappingUsageStat[];
  days: number;
}

const USAGE_DEFAULT_DAYS = UNMAPPED_DEFAULT_DAYS;
const USAGE_MAX_DAYS = UNMAPPED_MAX_DAYS;

export async function getMappingUsageStats(opts: {
  orgId: number;
  days?: number;
}): Promise<MappingUsageStatsResult> {
  await bootstrapCancellationCategoryMappings();
  if (!patientBillsColumnsEnsured) {
    await db.execute(sql`
      ALTER TABLE patient_bills
        ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
        ADD COLUMN IF NOT EXISTS cancellation_reason text
    `);
    patientBillsColumnsEnsured = true;
  }

  const days = clampInt(opts.days, USAGE_DEFAULT_DAYS, 1, USAGE_MAX_DAYS);

  // Pull all mappings for the org (with id, so we can attribute counts
  // back to them). Sorted longest-phrase-first so the in-memory loop
  // mirrors the production matcher's "longest wins" tiebreak.
  const mappingsRes = (await db.execute(sql`
    SELECT id, phrase
    FROM cancellation_category_mappings
    WHERE org_id = ${opts.orgId}
  `)) as unknown as { rows: { id: number; phrase: string }[] };

  if (mappingsRes.rows.length === 0) {
    return { rows: [], days };
  }

  const mappings = mappingsRes.rows
    .map((m) => ({ id: Number(m.id), phraseLower: String(m.phrase).toLowerCase() }))
    .filter((m) => m.phraseLower.length > 0)
    .sort((a, b) => b.phraseLower.length - a.phraseLower.length);

  // Aggregate distinct reasons + counts in the window. Same SQL shape
  // as `listUnmappedRecentReasons` so the two functions share the read
  // path (and the same 200-row candidate-pool cap).
  const aggregated = (await db.execute(sql`
    SELECT
      LOWER(TRIM(cancellation_reason))                              AS key,
      (ARRAY_AGG(cancellation_reason ORDER BY cancelled_at DESC))[1] AS display_reason,
      COUNT(*)::int                                                 AS count,
      MAX(cancelled_at)::text                                       AS last_seen_at
    FROM patient_bills
    WHERE org_id = ${opts.orgId}
      AND is_cancelled = true
      AND cancelled_at IS NOT NULL
      AND cancelled_at >= NOW() - (${days}::int * INTERVAL '1 day')
      AND cancellation_reason IS NOT NULL
      AND LENGTH(TRIM(cancellation_reason)) > 0
    GROUP BY LOWER(TRIM(cancellation_reason))
    ORDER BY COUNT(*) DESC, MAX(cancelled_at) DESC
    LIMIT ${UNMAPPED_CANDIDATE_POOL}
  `)) as unknown as {
    rows: { key: string; display_reason: string; count: number; last_seen_at: string }[];
  };

  const counts = new Map<number, { count: number; lastAt: string | null }>();
  for (const row of aggregated.rows) {
    const text = String(row.key ?? "");
    if (!text) continue;
    let winnerId: number | null = null;
    for (const m of mappings) {
      if (text.includes(m.phraseLower)) {
        winnerId = m.id;
        break;
      }
    }
    if (winnerId === null) continue;
    const lastAt = row.last_seen_at ?? null;
    const add = Number(row.count) || 0;
    const existing = counts.get(winnerId);
    if (!existing) {
      counts.set(winnerId, { count: add, lastAt });
    } else {
      existing.count += add;
      if (lastAt && (!existing.lastAt || lastAt > existing.lastAt)) {
        existing.lastAt = lastAt;
      }
    }
  }

  const rows: MappingUsageStat[] = [];
  for (const [id, c] of counts) {
    rows.push({ mappingId: id, count: c.count, lastMatchedAt: c.lastAt });
  }
  // Sort highest-usage first so a UI that just truncates the list still
  // shows the most-active mappings; ties broken by id for stability.
  rows.sort((a, b) => b.count - a.count || a.mappingId - b.mappingId);
  return { rows, days };
}

/**
 * Admin-facing: given a candidate phrase, replay it against the org's
 * recent cancellation history and report how many past cancel reasons it
 * would have matched, plus a small sample. Lets an admin sanity-check a
 * new mapping ("would this phrase be too broad and accidentally catch
 * dozens of unrelated reasons?") before committing it.
 *
 * Read-only: never writes a mapping. Matching uses the *exact* same
 * case-insensitive substring rule the live categoriser applies in
 * `findMappingMatch` so the preview is faithful to what the live
 * `billing.cancelled` webhook would emit.
 *
 * Aggregates `patient_bills` over a trailing window (default 30 days)
 * by lower-cased trimmed reason — so casing and whitespace variants
 * collapse to one sample row but their occurrences all roll into the
 * total `matchCount`. The sample is bounded so an org with thousands of
 * matching reasons can't blow up the response.
 */
export interface PreviewMatchesSample {
  reason: string;
  count: number;
  lastSeenAt: string;
}

export interface PreviewMatchesResult {
  phrase: string;
  matchCount: number;
  distinctReasonCount: number;
  sample: PreviewMatchesSample[];
  days: number;
  sampleLimit: number;
}

const PREVIEW_MATCHES_DEFAULT_DAYS = 30;
const PREVIEW_MATCHES_DEFAULT_SAMPLE = 5;
const PREVIEW_MATCHES_MAX_SAMPLE = 25;
const PREVIEW_MATCHES_MAX_DAYS = 365;

export async function previewPhraseMatches(opts: {
  orgId: number;
  phrase: string;
  days?: number;
  sampleLimit?: number;
}): Promise<PreviewMatchesResult> {
  await bootstrapCancellationCategoryMappings();
  // Same defensive column-add as `listUnmappedRecentReasons`. Latched at
  // module scope so we don't issue DDL on every preview click.
  if (!patientBillsColumnsEnsured) {
    await db.execute(sql`
      ALTER TABLE patient_bills
        ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
        ADD COLUMN IF NOT EXISTS cancellation_reason text
    `);
    patientBillsColumnsEnsured = true;
  }

  const phrase = normalisePhrase(opts.phrase);
  const phraseErr = validatePhrase(phrase);
  if (phraseErr) throw new Error(phraseErr);
  const days = clampInt(
    opts.days,
    PREVIEW_MATCHES_DEFAULT_DAYS,
    1,
    PREVIEW_MATCHES_MAX_DAYS,
  );
  const sampleLimit = clampInt(
    opts.sampleLimit,
    PREVIEW_MATCHES_DEFAULT_SAMPLE,
    1,
    PREVIEW_MATCHES_MAX_SAMPLE,
  );
  const phraseLower = phrase.toLowerCase();

  // POSITION(needle IN haystack) > 0 mirrors JS `text.includes(needle)`
  // exactly — including matches that span leading/trailing whitespace —
  // so the preview agrees with `findMappingMatch` byte-for-byte. We
  // group by the lower-cased trimmed reason so casing/whitespace
  // variants collapse into a single sample row whose `count` includes
  // every occurrence. Display reason picks the most-recent casing so
  // the admin sees the phrase as it most recently appeared in the wild.
  const aggregated = (await db.execute(sql`
    SELECT
      LOWER(TRIM(cancellation_reason))                              AS key,
      (ARRAY_AGG(cancellation_reason ORDER BY cancelled_at DESC))[1] AS display_reason,
      COUNT(*)::int                                                 AS count,
      MAX(cancelled_at)::text                                       AS last_seen_at
    FROM patient_bills
    WHERE org_id = ${opts.orgId}
      AND is_cancelled = true
      AND cancelled_at IS NOT NULL
      AND cancelled_at >= NOW() - (${days}::int * INTERVAL '1 day')
      AND cancellation_reason IS NOT NULL
      AND LENGTH(TRIM(cancellation_reason)) > 0
      AND POSITION(${phraseLower} IN LOWER(cancellation_reason)) > 0
    GROUP BY LOWER(TRIM(cancellation_reason))
    ORDER BY COUNT(*) DESC, MAX(cancelled_at) DESC
  `)) as unknown as {
    rows: {
      key: string;
      display_reason: string;
      count: number;
      last_seen_at: string;
    }[];
  };

  let matchCount = 0;
  for (const r of aggregated.rows) matchCount += Number(r.count) || 0;
  const sample: PreviewMatchesSample[] = aggregated.rows
    .slice(0, sampleLimit)
    .map((r) => ({
      reason: String(r.display_reason ?? "").trim(),
      count: Number(r.count) || 0,
      lastSeenAt: String(r.last_seen_at),
    }));

  return {
    phrase,
    matchCount,
    distinctReasonCount: aggregated.rows.length,
    sample,
    days,
    sampleLimit,
  };
}

/**
 * Task #878 — drill-down list of cancelled bills attributed to a single
 * mapping in the trailing window. Lets admins click the "Usage (Nd)"
 * badge in the Active mappings table and see exactly which bills were
 * counted, so they can sanity-check coverage before pruning a mapping
 * (or spot a too-broad phrase that's vacuuming up unrelated reasons).
 *
 * Attribution mirrors `getMappingUsageStats` and the live categoriser
 * (`findMappingMatch`): a bill is credited to this mapping only when no
 * *longer* phrase from the same org also matches the reason text. That
 * way the row count the admin sees in the drill-down agrees with the
 * badge count they just clicked. Equal-length ties break the same way
 * as the production matcher's stable sort — either mapping may win, but
 * no bill is double-counted.
 *
 * Returns `null` when the mapping does not exist (or belongs to another
 * org) so the route can render 404 without having to re-check.
 *
 * Hard-capped output. Admins who need every match for a busy mapping
 * can widen the window via `days`, but pagination intentionally stays
 * out of scope here — the drill-down is a sanity-check, not a CSV
 * export. `totalCount` is reported separately via a `COUNT(*) OVER ()`
 * window so the UI can show "Showing 100 of 432 matches" without us
 * paying for two scans.
 */
export interface MatchedBillRow {
  id: number;
  billNumber: string | null;
  patientId: number | null;
  patientName: string | null;
  patientMrn: string | null;
  branchId: number | null;
  branchName: string | null;
  netAmount: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
}

export interface MatchedBillsResult {
  mapping: { id: number; phrase: string; category: string };
  rows: MatchedBillRow[];
  /**
   * Total number of matches in the trailing window, ignoring the
   * cursor. Computed only on the first page (when no cursor is
   * supplied) — subsequent "Load more" pages return `null` here so
   * we don't pay for a redundant COUNT on every page. The UI keeps
   * the value from the first response and reuses it for the
   * "Showing N of M" label.
   */
  totalCount: number | null;
  /**
   * Opaque cursor to fetch the next page, or `null` when the current
   * page is the last one. Format is `${cancelled_at}|${id}` of the
   * last row returned — callers should treat it as opaque and pass
   * it back verbatim. Task #928.
   */
  nextCursor: string | null;
  days: number;
  limit: number;
}

const MATCHED_BILLS_DEFAULT_DAYS = UNMAPPED_DEFAULT_DAYS;
const MATCHED_BILLS_MAX_DAYS = UNMAPPED_MAX_DAYS;
const MATCHED_BILLS_DEFAULT_LIMIT = 100;
const MATCHED_BILLS_MAX_LIMIT = 500;

/**
 * Parse an opaque page cursor produced by {@link listMatchedBillsForMapping}.
 * Returns `null` for invalid input — callers treat that as "start from
 * the beginning" rather than a 4xx so a stale/corrupt cursor degrades
 * gracefully (matches how saved-views' polling cursors are handled).
 */
function parseMatchedBillsCursor(
  raw: string | undefined | null,
): { cancelledAt: string; id: number } | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw);
  const idx = s.lastIndexOf("|");
  if (idx <= 0 || idx === s.length - 1) return null;
  const cancelledAt = s.slice(0, idx);
  const id = Number(s.slice(idx + 1));
  if (!Number.isInteger(id) || id <= 0) return null;
  // Sanity check the timestamp is parseable; we pass it through to
  // Postgres as a string anyway but a malformed value would cause a
  // SQL error, and we'd rather bail to "start from the top" early.
  if (!Number.isFinite(Date.parse(cancelledAt))) return null;
  return { cancelledAt, id };
}

export async function listMatchedBillsForMapping(opts: {
  orgId: number;
  mappingId: number;
  days?: number;
  limit?: number;
  /**
   * Task #928 — opaque cursor from a previous response's
   * `nextCursor`. When omitted, returns the first page along with
   * `totalCount` for the "Showing N of M" label. When provided,
   * returns the following page (rows strictly older than the cursor
   * row) and skips the COUNT.
   */
  cursor?: string | null;
}): Promise<MatchedBillsResult | null> {
  await bootstrapCancellationCategoryMappings();
  if (!patientBillsColumnsEnsured) {
    await db.execute(sql`
      ALTER TABLE patient_bills
        ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
        ADD COLUMN IF NOT EXISTS cancellation_reason text
    `);
    patientBillsColumnsEnsured = true;
  }
  if (!Number.isInteger(opts.mappingId) || opts.mappingId <= 0) return null;
  if (!Number.isInteger(opts.orgId) || opts.orgId <= 0) return null;

  const mappingRes = (await db.execute(sql`
    SELECT id, phrase, category
    FROM cancellation_category_mappings
    WHERE id = ${opts.mappingId} AND org_id = ${opts.orgId}
  `)) as unknown as {
    rows: { id: number; phrase: string; category: string }[];
  };
  const mapping = mappingRes.rows[0];
  if (!mapping) return null;

  const days = clampInt(
    opts.days,
    MATCHED_BILLS_DEFAULT_DAYS,
    1,
    MATCHED_BILLS_MAX_DAYS,
  );
  const limit = clampInt(
    opts.limit,
    MATCHED_BILLS_DEFAULT_LIMIT,
    1,
    MATCHED_BILLS_MAX_LIMIT,
  );

  // Phrases are normalised on save (`normalisePhrase` trims whitespace),
  // so a plain LOWER() comparison agrees with the production matcher
  // without us re-trimming here. An empty/whitespace-only stored phrase
  // would short-circuit attribution to nothing, mirroring how the in-
  // memory matcher skips zero-length `phraseLower` entries.
  const phraseLower = String(mapping.phrase).toLowerCase();
  if (phraseLower.length === 0) {
    return {
      mapping,
      rows: [],
      totalCount: opts.cursor ? null : 0,
      nextCursor: null,
      days,
      limit,
    };
  }
  const phraseLen = phraseLower.length;

  // Task #928 — cursor-based pagination. Cursor encodes the
  // (cancelled_at, id) of the last row from the previous page so we
  // page strictly *older* than that boundary, matching the
  // ORDER BY cancelled_at DESC, id DESC. We fetch `limit + 1` rows
  // to detect whether a further page exists without a second COUNT.
  // The `totalCount` window function only runs on the first page;
  // subsequent pages return `totalCount: null` and the UI keeps the
  // value from the first response.
  const cursor = parseMatchedBillsCursor(opts.cursor ?? null);
  const cursorClause = cursor
    ? sql`AND (b.cancelled_at, b.id) < (${cursor.cancelledAt}::timestamptz, ${cursor.id}::int)`
    : sql``;
  const totalCountSelect = cursor
    ? sql`NULL::bigint AS total_count`
    : sql`COUNT(*) OVER () AS total_count`;
  const fetchLimit = limit + 1;

  // Longest-wins attribution lives in the NOT EXISTS subquery —
  // strictly `>`, never `>=`, so this mapping itself doesn't
  // disqualify its own bills.
  const rowsRes = (await db.execute(sql`
    SELECT
      b.id,
      b.bill_number,
      b.patient_id,
      NULLIF(TRIM(CONCAT_WS(' ', p.first_name, p.last_name)), '') AS patient_name,
      p.mrn                  AS patient_mrn,
      b.branch_id,
      br.name                AS branch_name,
      b.net_amount::text     AS net_amount,
      b.cancelled_at::text   AS cancelled_at,
      b.cancellation_reason,
      ${totalCountSelect}
    FROM patient_bills b
    LEFT JOIN auth_branches br ON br.id = b.branch_id
    LEFT JOIN patients p ON p.id = b.patient_id
    WHERE b.org_id = ${opts.orgId}
      AND b.is_cancelled = true
      AND b.cancelled_at IS NOT NULL
      AND b.cancelled_at >= NOW() - (${days}::int * INTERVAL '1 day')
      AND b.cancellation_reason IS NOT NULL
      AND POSITION(${phraseLower} IN LOWER(b.cancellation_reason)) > 0
      ${cursorClause}
      AND NOT EXISTS (
        SELECT 1
        FROM cancellation_category_mappings m2
        WHERE m2.org_id = ${opts.orgId}
          AND LENGTH(m2.phrase) > ${phraseLen}
          AND POSITION(LOWER(m2.phrase) IN LOWER(b.cancellation_reason)) > 0
      )
    ORDER BY b.cancelled_at DESC, b.id DESC
    LIMIT ${fetchLimit}
  `)) as unknown as {
    rows: {
      id: number;
      bill_number: string | null;
      patient_id: number | null;
      patient_name: string | null;
      patient_mrn: string | null;
      branch_id: number | null;
      branch_name: string | null;
      net_amount: string | null;
      cancelled_at: string | null;
      cancellation_reason: string | null;
      total_count: number | string | null;
    }[];
  };

  const fetched = rowsRes.rows;
  const hasMore = fetched.length > limit;
  const pageRows = hasMore ? fetched.slice(0, limit) : fetched;

  let totalCount: number | null;
  if (cursor) {
    totalCount = null;
  } else {
    totalCount =
      fetched.length === 0
        ? 0
        : Number(fetched[0]!.total_count) || 0;
  }

  const rows: MatchedBillRow[] = pageRows.map((r) => ({
    id: Number(r.id),
    billNumber: r.bill_number,
    patientId: r.patient_id == null ? null : Number(r.patient_id),
    patientName: r.patient_name,
    patientMrn: r.patient_mrn,
    branchId: r.branch_id == null ? null : Number(r.branch_id),
    branchName: r.branch_name,
    netAmount: r.net_amount,
    cancelledAt: r.cancelled_at,
    cancellationReason: r.cancellation_reason,
  }));

  // Build the cursor from the last row we kept. Empty pages → null
  // (nothing to page past). The cursor is opaque to callers; format
  // documented on the return type.
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last && last.cancelled_at
      ? `${last.cancelled_at}|${Number(last.id)}`
      : null;

  return {
    mapping: {
      id: Number(mapping.id),
      phrase: String(mapping.phrase),
      category: String(mapping.category),
    },
    rows,
    totalCount,
    nextCursor,
    days,
    limit,
  };
}

/**
 * Task #884 — drill-down behind the "Preview matches" panel on the Add
 * mapping form. The preview (see {@link previewPhraseMatches}) shows a
 * count and a small sample of distinct *reasons* a candidate phrase
 * would match. Admins repeatedly want to inspect the *actual bills*
 * those reasons came from — patient/date/amount/full reason — to
 * spot-check whether a proposed mapping really makes sense before
 * saving it. This returns those bill rows, paginated.
 *
 * Unlike {@link listMatchedBillsForMapping} (which credits a bill to a
 * *saved* mapping only when no longer phrase also matches — the
 * "longest-wins" attribution), this works for an arbitrary candidate
 * phrase that has NOT been saved yet, so there is nothing to attribute
 * against. It simply returns every cancelled bill whose reason contains
 * the phrase (case-insensitive substring), exactly mirroring how
 * {@link previewPhraseMatches} computes its `matchCount`. That keeps the
 * drill-down's `totalCount` in lockstep with the count shown in the
 * preview panel.
 *
 * Read-only; org-scoped; same trailing-window default as the preview
 * (30 days) so the bills shown line up with the numbers the admin just
 * saw. Cursor-paginated using the same opaque `${cancelled_at}|${id}`
 * format as the per-mapping drill-down.
 */
export interface PhraseMatchedBillsResult {
  phrase: string;
  rows: MatchedBillRow[];
  /**
   * Total matches in the window, ignoring the cursor. Computed only on
   * the first page (no cursor); `null` on subsequent pages so the UI
   * reuses the first-page value for the "Showing N of M" label.
   */
  totalCount: number | null;
  /** Opaque next-page cursor, or `null` on the last page. */
  nextCursor: string | null;
  days: number;
  limit: number;
}

export async function listMatchedBillsForPhrase(opts: {
  orgId: number;
  phrase: string;
  days?: number;
  limit?: number;
  cursor?: string | null;
}): Promise<PhraseMatchedBillsResult> {
  await bootstrapCancellationCategoryMappings();
  if (!patientBillsColumnsEnsured) {
    await db.execute(sql`
      ALTER TABLE patient_bills
        ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
        ADD COLUMN IF NOT EXISTS cancellation_reason text
    `);
    patientBillsColumnsEnsured = true;
  }

  const phrase = normalisePhrase(opts.phrase);
  const phraseErr = validatePhrase(phrase);
  if (phraseErr) throw new Error(phraseErr);

  // Match the preview window bounds so the drill-down agrees with the
  // numbers the admin just saw in the "Preview matches" panel.
  const days = clampInt(
    opts.days,
    PREVIEW_MATCHES_DEFAULT_DAYS,
    1,
    PREVIEW_MATCHES_MAX_DAYS,
  );
  const limit = clampInt(
    opts.limit,
    MATCHED_BILLS_DEFAULT_LIMIT,
    1,
    MATCHED_BILLS_MAX_LIMIT,
  );

  if (!Number.isInteger(opts.orgId) || opts.orgId <= 0) {
    return {
      phrase,
      rows: [],
      totalCount: opts.cursor ? null : 0,
      nextCursor: null,
      days,
      limit,
    };
  }

  const phraseLower = phrase.toLowerCase();
  // validatePhrase already rejects empty phrases, but guard anyway so a
  // whitespace-only phrase can never produce an everything-matches scan.
  if (phraseLower.length === 0) {
    return {
      phrase,
      rows: [],
      totalCount: opts.cursor ? null : 0,
      nextCursor: null,
      days,
      limit,
    };
  }

  const cursor = parseMatchedBillsCursor(opts.cursor ?? null);
  const cursorClause = cursor
    ? sql`AND (b.cancelled_at, b.id) < (${cursor.cancelledAt}::timestamptz, ${cursor.id}::int)`
    : sql``;
  const totalCountSelect = cursor
    ? sql`NULL::bigint AS total_count`
    : sql`COUNT(*) OVER () AS total_count`;
  const fetchLimit = limit + 1;

  // No "longest-wins" NOT EXISTS here: the phrase is a candidate, not a
  // saved mapping, so we return every bill whose reason contains it —
  // matching `previewPhraseMatches`' POSITION(...) > 0 count exactly.
  const rowsRes = (await db.execute(sql`
    SELECT
      b.id,
      b.bill_number,
      b.patient_id,
      NULLIF(TRIM(CONCAT_WS(' ', p.first_name, p.last_name)), '') AS patient_name,
      p.mrn                  AS patient_mrn,
      b.branch_id,
      br.name                AS branch_name,
      b.net_amount::text     AS net_amount,
      b.cancelled_at::text   AS cancelled_at,
      b.cancellation_reason,
      ${totalCountSelect}
    FROM patient_bills b
    LEFT JOIN auth_branches br ON br.id = b.branch_id
    LEFT JOIN patients p ON p.id = b.patient_id
    WHERE b.org_id = ${opts.orgId}
      AND b.is_cancelled = true
      AND b.cancelled_at IS NOT NULL
      AND b.cancelled_at >= NOW() - (${days}::int * INTERVAL '1 day')
      AND b.cancellation_reason IS NOT NULL
      AND POSITION(${phraseLower} IN LOWER(b.cancellation_reason)) > 0
      ${cursorClause}
    ORDER BY b.cancelled_at DESC, b.id DESC
    LIMIT ${fetchLimit}
  `)) as unknown as {
    rows: {
      id: number;
      bill_number: string | null;
      patient_id: number | null;
      patient_name: string | null;
      patient_mrn: string | null;
      branch_id: number | null;
      branch_name: string | null;
      net_amount: string | null;
      cancelled_at: string | null;
      cancellation_reason: string | null;
      total_count: number | string | null;
    }[];
  };

  const fetched = rowsRes.rows;
  const hasMore = fetched.length > limit;
  const pageRows = hasMore ? fetched.slice(0, limit) : fetched;

  let totalCount: number | null;
  if (cursor) {
    totalCount = null;
  } else {
    totalCount =
      fetched.length === 0 ? 0 : Number(fetched[0]!.total_count) || 0;
  }

  const rows: MatchedBillRow[] = pageRows.map((r) => ({
    id: Number(r.id),
    billNumber: r.bill_number,
    patientId: r.patient_id == null ? null : Number(r.patient_id),
    patientName: r.patient_name,
    patientMrn: r.patient_mrn,
    branchId: r.branch_id == null ? null : Number(r.branch_id),
    branchName: r.branch_name,
    netAmount: r.net_amount,
    cancelledAt: r.cancelled_at,
    cancellationReason: r.cancellation_reason,
  }));

  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last && last.cancelled_at
      ? `${last.cancelled_at}|${Number(last.id)}`
      : null;

  return {
    phrase,
    rows,
    totalCount,
    nextCursor,
    days,
    limit,
  };
}

function clampInt(
  raw: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw === null) return fallback;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

// Test helper: clear in-memory cache for all orgs and reset the
// `patient_bills` column-ensure latch. Not exported via the public
// surface; only used by integration tests that swap DB state.
export function _resetCacheForTests(): void {
  cache.clear();
  patientBillsColumnsEnsured = false;
}
