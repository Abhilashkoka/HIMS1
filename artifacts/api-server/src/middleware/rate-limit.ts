import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { Request, Response } from "express";
import {
  recordBulkRecomputeAudit,
  actorFromRequest,
} from "../lib/crm-health-audit";

export const globalApiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many requests, please slow down." },
});

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const ip = ipKeyGenerator(req.ip ?? "");
    const id = (req.body?.username || req.body?.email || "").toString().toLowerCase().slice(0, 200);
    return `${ip}|${id}`;
  },
  message: { error: "Too many login attempts. Try again in a few minutes." },
});

export const passwordChangeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many password changes. Try again later." },
});

/**
 * Manual CRM health-score recomputes hit the AI service, which is expensive.
 * Reps may legitimately want a fresh number after a save/escalation, but a
 * loop or accidental click-storm should not be able to hammer the AI provider.
 *
 * Scoped per-user + per-account so two reps working different accounts in
 * the same org don't share a budget, and a single rep can't drive 5 minutes
 * of AI traffic against one account just by holding the button.
 */
export const crmHealthRecomputeLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const ip = ipKeyGenerator(req.ip ?? "");
    const userId = (req as any).user?.userId ?? "anon";
    const accountId = req.params?.id ?? "0";
    return `${ip}|${userId}|${accountId}`;
  },
  message: {
    error: "Too many health-score refreshes for this account. Please wait a few minutes before trying again.",
  },
});

/**
 * Bulk health-score recomputes (POST /api/crm/health/recompute-all) walk
 * every customer account in the caller's org and call the AI scoring service
 * for each one. The nightly scheduler already covers the common case; this
 * endpoint is the manual escape hatch for ops/CS leaders after an outage or
 * pricing change.
 *
 * We cap it at one run per 30 minutes per org so that:
 *   - two admins clicking the button in quick succession can't double-bill
 *     the AI provider,
 *   - the rate is keyed off the org (not the user) — switching admins does
 *     not unlock a fresh budget,
 *   - org_admins from different tenants don't share a quota.
 *
 * The handler still requires the caller to be an org_admin / super_admin and
 * scopes the recompute to their orgId — the limiter is the abuse guard, not
 * the authorization boundary.
 */
const BULK_RECOMPUTE_BLOCKED_MESSAGE =
  "A bulk health-score recompute was already triggered for your organisation recently. Please wait before running it again.";

export const crmHealthRecomputeAllLimiter = rateLimit({
  windowMs: 30 * 60 * 1000,
  limit: 1,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const orgId = (req as any).user?.orgId;
    if (typeof orgId === "number") return `org:${orgId}`;
    // Fall back to IP for unauthenticated / legacy tokens so we still enforce
    // some ceiling. The handler will reject these before doing real work.
    return `ip:${ipKeyGenerator(req.ip ?? "")}`;
  },
  // Custom handler so we can write an audit-trail row before sending the
  // 429. Admins reviewing usage spikes need to see *blocked* attempts as
  // much as successful ones — without this entry a click-storm would
  // leave only a single "ok" row in the log even though five admins all
  // tried to fire the recompute at once.
  handler: (req: Request, res: Response, _next, options) => {
    void recordBulkRecomputeAudit({
      source: "manual",
      outcome: "rate_limited",
      actor: actorFromRequest(req),
    });
    res
      .status(options.statusCode)
      .json({ error: BULK_RECOMPUTE_BLOCKED_MESSAGE });
  },
});
