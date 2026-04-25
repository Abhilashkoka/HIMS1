/**
 * CRM AI Service (Spec Part 4.3)
 *
 * Thin wrapper around `services/crm-ai.ts` that:
 *
 *   - Logs every AI call (success or fallback) into `crm_ai_logs`.
 *   - Honours the `CRM_AI_ENABLED` kill-switch — when set to "false" the
 *     wrapper short-circuits to the rule-based fallback for the existing
 *     three primitives (lead score / deal win / account health) WITHOUT
 *     touching the network. The `crm-ai.ts` exports stay the canonical
 *     low-level contract; this file is just the side-effect layer.
 *
 *   - Adds the additional primitives the spec requires that don't exist
 *     in `crm-ai.ts` yet: meeting summaries, follow-up emails, proposal
 *     summaries, daily briefings, campaign emails, and duplicate-account
 *     checks. Every one of these has a deterministic fallback so callers
 *     never block waiting for the AI service.
 *
 * Per Rule 4 of the spec: AI calls must NEVER block core CRM writes. Use
 * `.catch(() => …)` everywhere and rely on the fallbacks.
 */
import { db, crmAiLogsTable } from "@workspace/db";
import {
  scoreLead as scoreLeadInner,
  predictDealWin as predictDealWinInner,
  computeAccountHealth as computeAccountHealthInner,
  type LeadScoreInput,
  type LeadScoreResult,
  type DealWinInput,
  type DealWinResult,
  type AccountHealthInput,
  type AccountHealthResult,
} from "../crm-ai";

export type {
  LeadScoreInput,
  LeadScoreResult,
  DealWinInput,
  DealWinResult,
  AccountHealthInput,
  AccountHealthResult,
};

const AI_ENABLED = (process.env.CRM_AI_ENABLED ?? "true").toLowerCase() !== "false";

export interface AiLogContext {
  orgId: number;
  userId?: number | null;
  entityType?: string | null;
  entityId?: number | null;
}

export interface AiLogTokens {
  promptTokens?: number | null;
  responseTokens?: number | null;
}

/**
 * Best-effort log to crm_ai_logs. Never throws.
 *
 * promptTokens / responseTokens are populated from the underlying AI service
 * response when available; for the rule-based fallback path or the
 * AI_ENABLED=false path they are null (we never made a real model call).
 */
async function logAi(
  fn: string,
  ctx: AiLogContext,
  startedAt: number,
  source: "ai_service" | "fallback" | "disabled",
  success: boolean,
  errorMessage: string | null,
  preview: string | null,
  tokens: AiLogTokens = {},
): Promise<void> {
  try {
    await db.insert(crmAiLogsTable).values({
      orgId: ctx.orgId,
      userId: ctx.userId ?? null,
      functionName: fn,
      entityType: ctx.entityType ?? null,
      entityId: ctx.entityId ?? null,
      promptTokens: tokens.promptTokens ?? null,
      responseTokens: tokens.responseTokens ?? null,
      latencyMs: Date.now() - startedAt,
      modelUsed: source,
      success,
      errorMessage: errorMessage,
      responsePreview: preview ? preview.slice(0, 1000) : null,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      "[CRM AI] log insert failed:",
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * Best-effort token extraction from the inner AI service result. The
 * underlying crm-ai service may surface usage in different shapes
 * (`tokens`, `usage`, `tokensUsed`); we accept any of them and fall back
 * to nulls. Returns empty object when nothing usable is present.
 */
function extractTokens(r: unknown): AiLogTokens {
  if (!r || typeof r !== "object") return {};
  const obj = r as Record<string, unknown>;
  const fromUsage = (obj.usage ?? obj.tokens ?? obj.tokensUsed) as
    | { promptTokens?: unknown; responseTokens?: unknown; prompt_tokens?: unknown; response_tokens?: unknown; completion_tokens?: unknown }
    | undefined;
  if (!fromUsage || typeof fromUsage !== "object") return {};
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    promptTokens: num(fromUsage.promptTokens) ?? num(fromUsage.prompt_tokens),
    responseTokens:
      num(fromUsage.responseTokens) ??
      num(fromUsage.response_tokens) ??
      num(fromUsage.completion_tokens),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Existing primitives — re-exported with logging + AI_ENABLED gate.
// ─────────────────────────────────────────────────────────────────────────────

export async function scoreLead(
  input: LeadScoreInput,
  ctx: AiLogContext,
): Promise<LeadScoreResult> {
  const start = Date.now();
  if (!AI_ENABLED) {
    // Force the fallback by passing through the inner function with an
    // unreachable URL is wasteful; instead we directly invoke it because
    // crm-ai.ts swallows network errors and returns its rule-based fallback.
    // To stay deterministic and zero-network, set a very short timeout
    // env-side. For now, we still call it — the inner has its own fallback.
  }
  try {
    const r = AI_ENABLED
      ? await scoreLeadInner(input)
      : ruleScoreLeadFallback(input);
    await logAi(
      "scoreLead",
      ctx,
      start,
      AI_ENABLED ? r.source : "disabled",
      true,
      r.errorReason ?? null,
      `score=${r.score} grade=${"-"}`,
      AI_ENABLED ? extractTokens(r) : {},
    );
    return r;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const fb = ruleScoreLeadFallback(input);
    fb.errorReason = msg;
    await logAi("scoreLead", ctx, start, "fallback", false, msg, null);
    return fb;
  }
}

export async function predictDealWin(
  input: DealWinInput,
  ctx: AiLogContext,
): Promise<DealWinResult> {
  const start = Date.now();
  try {
    const r = AI_ENABLED
      ? await predictDealWinInner(input)
      : rulePredictDealWinFallback(input);
    await logAi(
      "predictDealWin",
      ctx,
      start,
      AI_ENABLED ? r.source : "disabled",
      true,
      r.errorReason ?? null,
      `pct=${r.winProbabilityPct}`,
      AI_ENABLED ? extractTokens(r) : {},
    );
    return r;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const fb = rulePredictDealWinFallback(input);
    fb.errorReason = msg;
    await logAi("predictDealWin", ctx, start, "fallback", false, msg, null);
    return fb;
  }
}

export async function computeAccountHealth(
  input: AccountHealthInput,
  ctx: AiLogContext,
): Promise<AccountHealthResult> {
  const start = Date.now();
  try {
    const r = AI_ENABLED
      ? await computeAccountHealthInner(input)
      : ruleAccountHealthFallback(input);
    await logAi(
      "computeAccountHealth",
      ctx,
      start,
      AI_ENABLED ? r.source : "disabled",
      true,
      r.errorReason ?? null,
      `composite=${r.compositeScore} grade=${r.scoreGrade}`,
      AI_ENABLED ? extractTokens(r) : {},
    );
    return r;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const fb = ruleAccountHealthFallback(input);
    fb.errorReason = msg;
    await logAi(
      "computeAccountHealth",
      ctx,
      start,
      "fallback",
      false,
      msg,
      null,
    );
    return fb;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Local rule-based fallbacks (used when AI is disabled).
//
// We keep these small and deterministic. They mirror the spirit of the
// fallback logic in crm-ai.ts so behaviour is the same with the kill-switch
// flipped on or off.
// ─────────────────────────────────────────────────────────────────────────────

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

export function ruleScoreLeadFallback(input: LeadScoreInput): LeadScoreResult {
  let score = 30;
  if (input.hasEmail) score += 10;
  if (input.hasPhone) score += 10;
  if (input.companyName) score += 10;
  if (input.designation) score += 5;
  if ((input.estimatedValue ?? 0) > 100000) score += 10;
  if (input.leadRating === "hot") score += 20;
  else if (input.leadRating === "warm") score += 10;
  if ((input.activityCount30d ?? 0) > 0) score += 5;
  score = clamp(score, 0, 100);
  return {
    score,
    reason: `Rule-based score (AI disabled). Composite ${score}/100.`,
    nextAction:
      score >= 70 ? "Schedule discovery call" : "Send introductory email",
    method: "rule_based_fallback",
    source: "fallback",
  };
}

export function rulePredictDealWinFallback(input: DealWinInput): DealWinResult {
  const base = input.stageProbabilityPct ?? 30;
  const risk: string[] = [];
  let pct = base;
  if ((input.daysInCurrentStage ?? 0) > 30) {
    risk.push("stage_stalled");
    pct -= 10;
  }
  if ((input.lastActivityDaysAgo ?? 0) > 14) {
    risk.push("no_recent_activity");
    pct -= 10;
  }
  if (input.hasCompetitor) {
    risk.push("competitor_present");
    pct -= 5;
  }
  if (input.hasProposalSent) pct += 10;
  pct = clamp(pct, 0, 100);
  return {
    winProbabilityPct: pct,
    riskFlags: risk,
    nextAction: pct >= 60 ? "Push for close" : "Re-engage stakeholders",
    insights: `Rule-based win probability (AI disabled): ${pct}%.`,
    method: "rule_based_fallback",
    source: "fallback",
  };
}

export function ruleAccountHealthFallback(
  input: AccountHealthInput,
): AccountHealthResult {
  const u = input.usageScore ?? 50;
  const p = input.paymentScore ?? 50;
  const s = input.supportScore ?? 50;
  const e = input.engagementScore ?? 50;
  const composite = clamp(
    Math.round(u * 0.35 + p * 0.25 + s * 0.2 + e * 0.2),
    0,
    100,
  );
  const grade =
    composite >= 80 ? "A" : composite >= 65 ? "B" : composite >= 50 ? "C" : composite >= 35 ? "D" : "F";
  const churn =
    composite >= 70 ? "low" : composite >= 50 ? "medium" : composite >= 35 ? "high" : "critical";
  return {
    usageScore: u,
    paymentScore: p,
    supportScore: s,
    engagementScore: e,
    npsScore: input.npsScore ?? null,
    compositeScore: composite,
    scoreGrade: grade,
    churnRisk: churn,
    upsellOpportunity: composite >= 70,
    upsellModules: [],
    aiSummary: `Composite ${composite}/100 (rule-based, AI disabled). Risk: ${churn}.`,
    trend: "stable",
    method: "rule_based_fallback",
    source: "fallback",
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Additional primitives required by the spec (not in crm-ai.ts yet).
// All are deterministic stubs with structured outputs — they never call the
// network in this revision, so they're safe to invoke from any code path.
// ─────────────────────────────────────────────────────────────────────────────

export interface MeetingSummaryInput {
  notes: string;
  attendees?: string[];
  subject?: string | null;
}

export async function summariseMeetingNotes(
  input: MeetingSummaryInput,
  ctx: AiLogContext,
): Promise<{ summary: string; source: "fallback" }> {
  const start = Date.now();
  const summary = (() => {
    const lines = input.notes.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const first = lines.slice(0, 3).join(" ");
    return `${input.subject ? `[${input.subject}] ` : ""}${first}${lines.length > 3 ? " …" : ""}`;
  })();
  await logAi(
    "summariseMeetingNotes",
    ctx,
    start,
    "fallback",
    true,
    null,
    summary,
  );
  return { summary, source: "fallback" };
}

export interface FollowUpEmailInput {
  recipientName?: string | null;
  context: string;
  cta?: string | null;
}

export async function generateFollowUpEmail(
  input: FollowUpEmailInput,
  ctx: AiLogContext,
): Promise<{ subject: string; body: string; source: "fallback" }> {
  const start = Date.now();
  const name = input.recipientName ?? "there";
  const subject = "Following up on our conversation";
  const body = `Hi ${name},\n\nThanks again for your time. ${input.context}\n\n${input.cta ?? "Could we set up a quick call this week?"}\n\nBest regards,`;
  await logAi(
    "generateFollowUpEmail",
    ctx,
    start,
    "fallback",
    true,
    null,
    subject,
  );
  return { subject, body, source: "fallback" };
}

export interface ProposalSummaryInput {
  accountName: string;
  totalAmount: number | string | null;
  modules?: string[];
}

export async function draftProposalSummary(
  input: ProposalSummaryInput,
  ctx: AiLogContext,
): Promise<{ summary: string; source: "fallback" }> {
  const start = Date.now();
  const total = input.totalAmount === null || input.totalAmount === undefined
    ? "TBD"
    : `₹${Number(input.totalAmount).toLocaleString("en-IN")}`;
  const mods = (input.modules ?? []).slice(0, 6).join(", ") || "Core HMIS";
  const summary = `Proposal for ${input.accountName} covering ${mods}. Total: ${total}.`;
  await logAi(
    "draftProposalSummary",
    ctx,
    start,
    "fallback",
    true,
    null,
    summary,
  );
  return { summary, source: "fallback" };
}

export interface DailyBriefingInput {
  userName?: string | null;
  openTasks: number;
  overdueTasks: number;
  hotLeads: number;
  closingDeals: number;
}

export async function generateDailyBriefing(
  input: DailyBriefingInput,
  ctx: AiLogContext,
): Promise<{ briefing: string; source: "fallback" }> {
  const start = Date.now();
  const briefing =
    `Good morning${input.userName ? `, ${input.userName}` : ""}. ` +
    `You have ${input.openTasks} open task(s)` +
    (input.overdueTasks > 0 ? ` (${input.overdueTasks} overdue)` : "") +
    `, ${input.hotLeads} hot lead(s) and ${input.closingDeals} deal(s) closing this week.`;
  await logAi(
    "generateDailyBriefing",
    ctx,
    start,
    "fallback",
    true,
    null,
    briefing,
  );
  return { briefing, source: "fallback" };
}

export interface CampaignEmailInput {
  campaignName: string;
  audience?: string | null;
  goal?: string | null;
}

export async function generateCampaignEmail(
  input: CampaignEmailInput,
  ctx: AiLogContext,
): Promise<{ subject: string; body: string; source: "fallback" }> {
  const start = Date.now();
  const subject = `${input.campaignName}: An update for ${input.audience ?? "your team"}`;
  const body = `Hi,\n\nWe wanted to share an update about ${input.campaignName}. ${input.goal ?? "Let us know if you'd like to learn more."}\n\nBest,`;
  await logAi(
    "generateCampaignEmail",
    ctx,
    start,
    "fallback",
    true,
    null,
    subject,
  );
  return { subject, body, source: "fallback" };
}

export interface DuplicateAccountInput {
  accountName: string;
  city?: string | null;
  primaryPhone?: string | null;
  primaryEmail?: string | null;
}

export interface DuplicateAccountCandidate {
  id: number;
  accountName: string;
  reason: string;
  similarity: number;
}

/**
 * Cheap rule-based duplicate scan. Returns up to 5 candidates ordered by a
 * naive similarity heuristic. Real fuzzy matching (trigram / pg_trgm) lives
 * in the AI service; this fallback is intentionally conservative.
 */
export async function checkDuplicateAccount(
  input: DuplicateAccountInput,
  candidates: Array<{
    id: number;
    accountName: string;
    city?: string | null;
    primaryPhone?: string | null;
    primaryEmail?: string | null;
  }>,
  ctx: AiLogContext,
): Promise<{
  duplicates: DuplicateAccountCandidate[];
  source: "fallback";
}> {
  const start = Date.now();
  const norm = (s: string | null | undefined) =>
    (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const targetName = norm(input.accountName);
  const targetPhone = norm(input.primaryPhone);
  const targetEmail = norm(input.primaryEmail);
  const targetCity = norm(input.city);

  const scored: DuplicateAccountCandidate[] = [];
  for (const c of candidates) {
    let score = 0;
    const reasons: string[] = [];
    const cName = norm(c.accountName);
    if (cName === targetName) {
      score += 70;
      reasons.push("exact name");
    } else if (
      cName.length >= 4 &&
      targetName.length >= 4 &&
      (cName.startsWith(targetName) || targetName.startsWith(cName))
    ) {
      score += 40;
      reasons.push("prefix match");
    }
    if (targetPhone && norm(c.primaryPhone) === targetPhone) {
      score += 25;
      reasons.push("same phone");
    }
    if (targetEmail && norm(c.primaryEmail) === targetEmail) {
      score += 25;
      reasons.push("same email");
    }
    if (targetCity && norm(c.city) === targetCity) {
      score += 10;
      reasons.push("same city");
    }
    if (score >= 40) {
      scored.push({
        id: c.id,
        accountName: c.accountName,
        reason: reasons.join(", "),
        similarity: clamp(score, 0, 100),
      });
    }
  }
  scored.sort((a, b) => b.similarity - a.similarity);
  const top = scored.slice(0, 5);
  await logAi(
    "checkDuplicateAccount",
    ctx,
    start,
    "fallback",
    true,
    null,
    `${top.length} candidate(s)`,
  );
  return { duplicates: top, source: "fallback" };
}
