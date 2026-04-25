import type { Request, Response, NextFunction } from "express";
import { ensureCrmSeeded } from "../services/crm-seed";
import { logger } from "../lib/logger";

/**
 * First-touch CRM seed middleware.
 *
 * The first time an authenticated request hits any /api/crm/* route, fire
 * the deterministic CRM seed for that org. Subsequent requests are no-ops
 * thanks to the in-process cache inside `ensureCrmSeeded`.
 *
 * The middleware never blocks the request on a seed failure — the seed runs
 * await'ed (so the caller sees a populated DB by the time the handler
 * executes), but if it throws we log and continue. Routes that depend on
 * seeded data will surface their own "no rows" errors; we don't want a
 * transient seed failure to take the whole CRM down.
 *
 * Tokens without an orgId (legacy or unauthenticated) skip the seed
 * entirely — there's nothing meaningful to scope to.
 *
 * Note: we deliberately seed with `branchId = null` so the canonical
 * defaults (pipelines, stages, lead sources, templates) are visible to
 * every branch under the org. Otherwise the first caller's branch
 * would silently capture the org-wide defaults and other branches
 * would render an empty CRM. Branch-scoped overrides can still be
 * created by the manual /api/crm/bootstrap endpoint when a body
 * `branchId` is provided.
 */
export async function crmAutoSeed(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const orgId = req.user?.orgId;
  if (typeof orgId !== "number" || orgId <= 0) {
    next();
    return;
  }
  try {
    await ensureCrmSeeded(orgId, null, req.user?.userId ?? null);
  } catch (err) {
    logger.error({ err, orgId }, "[CRM Seed] First-touch seed failed; continuing");
  }
  next();
}
