import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { Request } from "express";

// Test runners (Playwright e2e suite) sign in dozens of times in quick
// succession from a single IP and would otherwise saturate the
// per-IP+username login bucket halfway through the suite, surfacing
// 429s as cascading "spec failed at sign-in" errors instead of the
// real product bugs they were trying to exercise. Allow the api-server
// process to opt out of HTTP-layer rate limiting via an explicit env
// flag so production deployments stay protected by default.
const RATE_LIMIT_DISABLED =
  process.env.DISABLE_RATE_LIMIT === "1"
  || process.env.DISABLE_RATE_LIMIT === "true";
const skipWhenDisabled = () => RATE_LIMIT_DISABLED;

export const globalApiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many requests, please slow down." },
  skip: skipWhenDisabled,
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
  skip: skipWhenDisabled,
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
 * Manual "resend follow-up digest" actions from the admin readout
 * (Task #642). Re-runs touch the SMTP transport and the digest log
 * table, so the bucket is org-wide rather than per-user — a single
 * admin's misclick shouldn't lock out a co-admin, but a click-storm
 * shouldn't be able to spam every rep in the org either.
 */
export const crmFollowupDigestResendLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const orgId = (req as any).user?.orgId ?? "anon";
    return `followup-digest-resend|${orgId}`;
  },
  message: {
    error:
      "Too many follow-up digest resends for this organisation. Please wait a few minutes before trying again.",
  },
  skip: skipWhenDisabled,
});

// Bulk health-score recomputes (POST /api/crm/health/recompute-all) used
// to be rate-limited here with `express-rate-limit`. Task #619 moved the
// 30-min-per-org cooldown into Postgres (`crm_health_recompute_runs` +
// `claimManualBulkRecompute` in healthScoreService.ts) so the lockout
// survives api-server restarts and stays consistent across replicas.
// The route still returns the same 429 body (`BULK_RECOMPUTE_BLOCKED_MESSAGE`)
// and writes the same `rate_limited` audit row — only the enforcement
// layer changed.
