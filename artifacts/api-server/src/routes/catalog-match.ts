import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { requireAuth } from "../middleware/auth";

/**
 * Catalog match endpoint — used by the OPD consultation picker and by
 * the AI suggestion auto-mapper. Returns the top candidates from the
 * pathology or radiology master, ranked by trigram similarity.
 *
 * Both masters are global (no org / branch scoping), so this is a
 * straight lookup over the canonical catalog.
 *
 * GET /api/catalog/match?q=cbc&category=pathology[&limit=8]
 *
 * Response:
 *   {
 *     query: "cbc",
 *     category: "pathology",
 *     matches: [
 *       { id: 27, name: "Complete Blood Count (CBC)", department: "Hematology",
 *         price: 300, score: 0.92, exact: false }
 *     ]
 *   }
 *
 * Score is in [0,1] (1 = exact name). The frontend treats score >= 0.85
 * as confident enough to auto-map an AI suggestion; otherwise the doctor
 * must pick from the dropdown.
 */

const router: IRouter = Router();

interface MatchRow {
  id: number;
  name: string;
  department: string | null;
  price: number;
  score: number;
  exact: boolean;
}

async function matchPathology(q: string, limit: number): Promise<MatchRow[]> {
  // Three signal sources, max wins:
  //   1. similarity(name, q)        — whole-string trigram
  //   2. word_similarity(q, name)   — best-token (catches "cbc" inside
  //                                   "Complete Blood Count (CBC)")
  //   3. exact alias hit            — clinical shorthand seeded in
  //                                   `aliases` column ("LFT", "BSF", "HbA1c")
  //                                   gets a clean 1.0 so the auto-mapper
  //                                   treats it as canonical.
  // The exact flag is true on a canonical-name match OR an exact alias.
  const r = await pool.query(
    `SELECT id, name, department, price::float AS price,
            GREATEST(
              similarity(lower(name), lower($1)),
              word_similarity(lower($1), lower(name)),
              CASE WHEN EXISTS (
                SELECT 1 FROM unnest(COALESCE(aliases, ARRAY[]::text[])) a
                 WHERE lower(a) = lower($1)
              ) THEN 1.0 ELSE 0 END
            ) AS score,
            (lower(name) = lower($1)
             OR EXISTS (
               SELECT 1 FROM unnest(COALESCE(aliases, ARRAY[]::text[])) a
                WHERE lower(a) = lower($1)
             )) AS exact
       FROM path_test_master
      WHERE is_active = true
        AND (lower(name) % lower($1)
             OR lower(name) ILIKE '%' || lower($1) || '%'
             OR EXISTS (
               SELECT 1 FROM unnest(COALESCE(aliases, ARRAY[]::text[])) a
                WHERE lower(a) = lower($1)
                   OR lower(a) % lower($1)
                   OR lower(a) ILIKE '%' || lower($1) || '%'
             ))
      ORDER BY exact DESC, score DESC, name ASC
      LIMIT $2`,
    [q, limit]
  );
  return r.rows.map(row => ({
    id: Number(row.id),
    name: row.name,
    department: row.department,
    price: Number(row.price ?? 0),
    score: Number(row.score ?? 0),
    exact: Boolean(row.exact),
  }));
}

async function matchRadiology(q: string, limit: number, orgId: number): Promise<MatchRow[]> {
  // investigation_master is org-scoped — must restrict to the caller's
  // org so we (a) don't leak other tenants' test names/prices and
  // (b) only return rows that finalize-orders (also org-scoped) will
  // actually accept. modality stands in for "department" in the picker
  // hint.
  const r = await pool.query(
    `SELECT id,
            investigation_name AS name,
            modality AS department,
            COALESCE(base_price, 0)::float AS price,
            GREATEST(
              similarity(lower(investigation_name), lower($1)),
              word_similarity(lower($1), lower(investigation_name)),
              CASE WHEN EXISTS (
                SELECT 1 FROM unnest(COALESCE(aliases, ARRAY[]::text[])) a
                 WHERE lower(a) = lower($1)
              ) THEN 1.0 ELSE 0 END
            ) AS score,
            (lower(investigation_name) = lower($1)
             OR EXISTS (
               SELECT 1 FROM unnest(COALESCE(aliases, ARRAY[]::text[])) a
                WHERE lower(a) = lower($1)
             )) AS exact
       FROM investigation_master
      WHERE org_id = $3
        AND is_active = true
        AND (lower(investigation_name) % lower($1)
             OR lower(investigation_name) ILIKE '%' || lower($1) || '%'
             OR EXISTS (
               SELECT 1 FROM unnest(COALESCE(aliases, ARRAY[]::text[])) a
                WHERE lower(a) = lower($1)
                   OR lower(a) % lower($1)
                   OR lower(a) ILIKE '%' || lower($1) || '%'
             ))
      ORDER BY exact DESC, score DESC, investigation_name ASC
      LIMIT $2`,
    [q, limit, orgId]
  );
  return r.rows.map(row => ({
    id: Number(row.id),
    name: row.name,
    department: row.department,
    price: Number(row.price ?? 0),
    score: Number(row.score ?? 0),
    exact: Boolean(row.exact),
  }));
}

router.get("/catalog/match", requireAuth, async (req, res): Promise<void> => {
  const q = String(req.query.q ?? "").trim();
  const categoryRaw = String(req.query.category ?? "").trim().toLowerCase();
  const limitRaw = Number(req.query.limit ?? 8);
  const limit = Math.min(Math.max(Number.isFinite(limitRaw) ? limitRaw : 8, 1), 25);

  if (!q || q.length < 2) {
    res.json({ query: q, category: categoryRaw, matches: [] });
    return;
  }

  if (categoryRaw !== "pathology" && categoryRaw !== "radiology") {
    res.status(400).json({ error: "category must be 'pathology' or 'radiology'" });
    return;
  }

  const orgId = (req.user as { orgId?: number } | undefined)?.orgId;
  if (categoryRaw === "radiology" && typeof orgId !== "number") {
    res.status(403).json({ error: "missing org context" });
    return;
  }

  try {
    const matches = categoryRaw === "pathology"
      ? await matchPathology(q, limit)
      : await matchRadiology(q, limit, orgId as number);
    res.json({ query: q, category: categoryRaw, matches });
  } catch (err) {
    req.log?.error({ err, q, categoryRaw }, "catalog match failed");
    res.status(500).json({ error: "catalog match failed" });
  }
});

export default router;
