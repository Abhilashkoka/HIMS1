/**
 * CRM AI scoring client.
 *
 * Talks to the Python AI service (artifacts/ai-service) under /ai/crm/*.
 * Every call is wrapped with a deterministic, rule-based fallback so callers
 * always receive a result — even if the AI service is unreachable, slow, or
 * returns malformed data.
 *
 * The fallback rules mirror (in shape) the rules used inside the AI service
 * so behaviour stays predictable across environments.
 */

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";
const DEFAULT_TIMEOUT_MS = Number(process.env.CRM_AI_TIMEOUT_MS || 5_000);

// ─────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────

export interface LeadScoreInput {
  leadId?: number;
  leadStatus?: string | null;
  leadRating?: string | null;
  leadSource?: string | null;
  estimatedValue?: number | null;
  productInterest?: string | null;
  hasEmail?: boolean;
  hasPhone?: boolean;
  companyName?: string | null;
  designation?: string | null;
  lastContactedDaysAgo?: number | null;
  activityCount30d?: number;
}

export interface LeadScoreResult {
  score: number;            // 0-100
  reason: string;
  nextAction: string;
  method: "ai_service" | "rule_based_fallback";
  source: "ai_service" | "fallback";
  errorReason?: string;
}

export interface DealWinInput {
  dealId?: number;
  stageProbabilityPct?: number | null;
  dealValue?: number | null;
  daysInCurrentStage?: number | null;
  daysToExpectedClose?: number | null;
  lastActivityDaysAgo?: number | null;
  activityCount30d?: number;
  hasProposalSent?: boolean;
  hasCompetitor?: boolean;
}

export interface DealWinResult {
  winProbabilityPct: number;
  riskFlags: string[];
  nextAction: string;
  insights: string;
  method: "ai_service" | "rule_based_fallback";
  source: "ai_service" | "fallback";
  errorReason?: string;
}

export interface AccountHealthInput {
  accountId?: number;
  usageScore?: number | null;
  paymentScore?: number | null;
  supportScore?: number | null;
  engagementScore?: number | null;
  npsScore?: number | null;
  openCriticalTickets?: number;
  overdueInvoices?: number;
  daysSinceLastLogin?: number | null;
  modulesUsed?: string[];
  modulesAvailable?: string[];
}

export interface AccountHealthResult {
  usageScore: number;
  paymentScore: number;
  supportScore: number;
  engagementScore: number;
  npsScore: number | null;
  compositeScore: number;
  scoreGrade: string;       // A|B|C|D|F
  churnRisk: string;        // low|medium|high|critical
  upsellOpportunity: boolean;
  upsellModules: string[];
  aiSummary: string;
  trend: string;            // improving|stable|declining
  method: "ai_service" | "rule_based_fallback";
  source: "ai_service" | "fallback";
  errorReason?: string;
}

// ─────────────────────────────────────────────────────────────
// HTTP helper with timeout
// ─────────────────────────────────────────────────────────────

async function postWithTimeout<T>(
  path: string,
  body: unknown,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${AI_SERVICE_URL}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`AI service ${path} returned HTTP ${resp.status}`);
    }
    return (await resp.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isStringOrEmpty(v: unknown): v is string {
  return typeof v === "string";
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(x => typeof x === "string");
}

// ─────────────────────────────────────────────────────────────
// LEAD SCORE
// ─────────────────────────────────────────────────────────────

export function scoreLeadFallback(input: LeadScoreInput): LeadScoreResult {
  let score = 30;
  const reasons: string[] = [];

  if (input.leadRating === "hot") { score += 25; reasons.push("rated hot"); }
  else if (input.leadRating === "warm") { score += 12; reasons.push("rated warm"); }
  else if (input.leadRating === "cold") { score -= 10; reasons.push("rated cold"); }

  if (input.leadStatus === "qualified") { score += 20; reasons.push("already qualified"); }
  else if (input.leadStatus === "contacted") { score += 10; reasons.push("contacted"); }
  else if (input.leadStatus === "unqualified" || input.leadStatus === "lost") {
    score = Math.max(0, score - 30); reasons.push(`status=${input.leadStatus}`);
  }

  const highSrc = new Set(["referral", "partner", "inbound_call", "exhibition"]);
  const lowSrc = new Set(["cold_call", "social_media"]);
  if (input.leadSource && highSrc.has(input.leadSource)) {
    score += 10; reasons.push(`high-quality source (${input.leadSource})`);
  } else if (input.leadSource && lowSrc.has(input.leadSource)) {
    score -= 5;
  }

  if (input.estimatedValue && input.estimatedValue >= 1_000_000) {
    score += 15; reasons.push("high deal value");
  } else if (input.estimatedValue && input.estimatedValue >= 100_000) {
    score += 8;
  }

  if (input.hasEmail && input.hasPhone) {
    score += 5; reasons.push("contact info complete");
  } else if (!input.hasEmail && !input.hasPhone) {
    score -= 10; reasons.push("missing contact info");
  }

  const designation = (input.designation || "").toLowerCase();
  if (["ceo", "cmo", "cto", "director", "owner", "founder", "head"].some(t => designation.includes(t))) {
    score += 8; reasons.push("senior decision-maker");
  }

  if (input.lastContactedDaysAgo != null) {
    if (input.lastContactedDaysAgo <= 7) { score += 8; reasons.push("recently engaged"); }
    else if (input.lastContactedDaysAgo > 30) { score -= 8; reasons.push("stale (>30d no contact)"); }
  }
  if ((input.activityCount30d ?? 0) >= 3) { score += 5; reasons.push("active in last 30d"); }

  score = clamp(score, 0, 100);

  let nextAction: string;
  if (score >= 75) nextAction = "Schedule a demo within 48 hours";
  else if (score >= 50) nextAction = "Call to qualify within 3 days";
  else if (score >= 30) nextAction = "Send intro email and nurture";
  else nextAction = "Add to long-term nurture campaign";

  return {
    score,
    reason: reasons.length ? reasons.join("; ") : "baseline scoring",
    nextAction,
    method: "rule_based_fallback",
    source: "fallback",
  };
}

export async function scoreLead(input: LeadScoreInput): Promise<LeadScoreResult> {
  try {
    const payload = {
      lead_id: input.leadId,
      lead_status: input.leadStatus,
      lead_rating: input.leadRating,
      lead_source: input.leadSource,
      estimated_value: input.estimatedValue,
      product_interest: input.productInterest,
      has_email: !!input.hasEmail,
      has_phone: !!input.hasPhone,
      company_name: input.companyName,
      designation: input.designation,
      last_contacted_days_ago: input.lastContactedDaysAgo,
      activity_count_30d: input.activityCount30d ?? 0,
    };
    const resp = await postWithTimeout<Record<string, unknown>>(
      "/ai/crm/lead-score", payload, DEFAULT_TIMEOUT_MS,
    );
    if (!isFiniteNumber(resp.score) || !isStringOrEmpty(resp.next_action)) {
      throw new Error("AI service /lead-score returned malformed response");
    }
    return {
      score: clamp(Math.round(resp.score), 0, 100),
      reason: isStringOrEmpty(resp.reason) ? resp.reason : "",
      nextAction: resp.next_action,
      method: "ai_service",
      source: "ai_service",
    };
  } catch (err) {
    const fb = scoreLeadFallback(input);
    fb.errorReason = err instanceof Error ? err.message : String(err);
    return fb;
  }
}

// ─────────────────────────────────────────────────────────────
// DEAL WIN PROBABILITY
// ─────────────────────────────────────────────────────────────

export function dealWinFallback(input: DealWinInput): DealWinResult {
  let base = input.stageProbabilityPct ?? 30;
  const flags: string[] = [];

  if ((input.lastActivityDaysAgo ?? 0) > 7) { base -= 10; flags.push("no_activity_7d"); }
  if ((input.lastActivityDaysAgo ?? 0) > 21) { base -= 10; flags.push("no_activity_21d"); }
  if ((input.daysInCurrentStage ?? 0) > 30) { base -= 8; flags.push("stuck_in_stage_30d"); }
  if (input.hasCompetitor) { base -= 8; flags.push("competitive_deal"); }
  if (input.hasProposalSent) base += 6;
  if ((input.activityCount30d ?? 0) >= 5) base += 5;
  if (input.daysToExpectedClose != null) {
    if (input.daysToExpectedClose < 0) { base -= 12; flags.push("past_expected_close"); }
    else if (input.daysToExpectedClose <= 14) base += 4;
  }

  const pct = clamp(base, 0, 100);
  let nextAction: string;
  if (pct >= 70) nextAction = "Confirm signature timeline and prep onboarding kickoff";
  else if (pct >= 45) nextAction = "Address open objections; schedule decision-maker call";
  else nextAction = "Re-qualify; verify budget and decision process";

  return {
    winProbabilityPct: pct,
    riskFlags: flags,
    nextAction,
    insights: `Computed from stage baseline ${input.stageProbabilityPct ?? 30}% with ${flags.length} risk signals.`,
    method: "rule_based_fallback",
    source: "fallback",
  };
}

export async function predictDealWin(input: DealWinInput): Promise<DealWinResult> {
  try {
    const payload = {
      deal_id: input.dealId,
      stage_probability_pct: input.stageProbabilityPct,
      deal_value: input.dealValue,
      days_in_current_stage: input.daysInCurrentStage,
      days_to_expected_close: input.daysToExpectedClose,
      last_activity_days_ago: input.lastActivityDaysAgo,
      activity_count_30d: input.activityCount30d ?? 0,
      has_proposal_sent: !!input.hasProposalSent,
      has_competitor: !!input.hasCompetitor,
    };
    const resp = await postWithTimeout<Record<string, unknown>>(
      "/ai/crm/deal-win-probability", payload, DEFAULT_TIMEOUT_MS,
    );
    if (
      !isFiniteNumber(resp.win_probability_pct) ||
      !isStringOrEmpty(resp.next_action)
    ) {
      throw new Error("AI service /deal-win-probability returned malformed response");
    }
    return {
      winProbabilityPct: clamp(Math.round(resp.win_probability_pct), 0, 100),
      riskFlags: isStringArray(resp.risk_flags) ? resp.risk_flags : [],
      nextAction: resp.next_action,
      insights: isStringOrEmpty(resp.insights) ? resp.insights : "",
      method: "ai_service",
      source: "ai_service",
    };
  } catch (err) {
    const fb = dealWinFallback(input);
    fb.errorReason = err instanceof Error ? err.message : String(err);
    return fb;
  }
}

// ─────────────────────────────────────────────────────────────
// ACCOUNT HEALTH
// ─────────────────────────────────────────────────────────────

function coerce(v: number | null | undefined, def = 50): number {
  if (v == null) return def;
  return clamp(Math.round(v), 0, 100);
}

export function accountHealthFallback(input: AccountHealthInput): AccountHealthResult {
  let usage = coerce(input.usageScore);
  let payment = coerce(input.paymentScore);
  let support = coerce(input.supportScore);
  const engagement = coerce(input.engagementScore);
  const nps = input.npsScore != null ? coerce(input.npsScore) : null;

  if ((input.openCriticalTickets ?? 0) > 0) {
    support = Math.max(0, support - 15 * (input.openCriticalTickets ?? 0));
  }
  if ((input.overdueInvoices ?? 0) > 0) {
    payment = Math.max(0, payment - 12 * (input.overdueInvoices ?? 0));
  }
  if (input.daysSinceLastLogin != null && input.daysSinceLastLogin > 14) {
    usage = Math.max(0, usage - Math.min(30, input.daysSinceLastLogin - 14));
  }

  const composite = Math.round(
    usage * 0.30 +
    payment * 0.25 +
    support * 0.20 +
    engagement * 0.15 +
    (nps ?? engagement) * 0.10,
  );

  let grade: string, churn: string;
  if (composite >= 85) { grade = "A"; churn = "low"; }
  else if (composite >= 70) { grade = "B"; churn = "low"; }
  else if (composite >= 55) { grade = "C"; churn = "medium"; }
  else if (composite >= 40) { grade = "D"; churn = "high"; }
  else { grade = "F"; churn = "critical"; }

  let upsellModules: string[] = [];
  if (input.modulesUsed && input.modulesAvailable) {
    const used = new Set(input.modulesUsed.map(m => m.toLowerCase()));
    upsellModules = input.modulesAvailable.filter(m => !used.has(m.toLowerCase()));
  }
  const upsellOpportunity = composite >= 70 && upsellModules.length > 0;

  let trend: string;
  if (usage >= 75 && engagement >= 65) trend = "improving";
  else if (composite < 50) trend = "declining";
  else trend = "stable";

  const summaryParts = [
    `Composite ${composite}/100 (grade ${grade}).`,
    `Churn risk: ${churn}.`,
  ];
  if ((input.openCriticalTickets ?? 0) > 0) {
    summaryParts.push(`${input.openCriticalTickets} open critical ticket(s).`);
  }
  if ((input.overdueInvoices ?? 0) > 0) {
    summaryParts.push(`${input.overdueInvoices} overdue invoice(s).`);
  }
  if (upsellOpportunity) {
    summaryParts.push(`Upsell candidates: ${upsellModules.slice(0, 3).join(", ")}.`);
  }

  return {
    usageScore: usage,
    paymentScore: payment,
    supportScore: support,
    engagementScore: engagement,
    npsScore: nps,
    compositeScore: composite,
    scoreGrade: grade,
    churnRisk: churn,
    upsellOpportunity,
    upsellModules,
    aiSummary: summaryParts.join(" "),
    trend,
    method: "rule_based_fallback",
    source: "fallback",
  };
}

export async function computeAccountHealth(input: AccountHealthInput): Promise<AccountHealthResult> {
  try {
    const payload = {
      account_id: input.accountId,
      usage_score: input.usageScore,
      payment_score: input.paymentScore,
      support_score: input.supportScore,
      engagement_score: input.engagementScore,
      nps_score: input.npsScore,
      open_critical_tickets: input.openCriticalTickets ?? 0,
      overdue_invoices: input.overdueInvoices ?? 0,
      days_since_last_login: input.daysSinceLastLogin,
      modules_used: input.modulesUsed,
      modules_available: input.modulesAvailable,
    };
    const resp = await postWithTimeout<Record<string, unknown>>(
      "/ai/crm/account-health", payload, DEFAULT_TIMEOUT_MS,
    );
    if (
      !isFiniteNumber(resp.composite_score) ||
      !isStringOrEmpty(resp.score_grade) ||
      !isStringOrEmpty(resp.churn_risk) ||
      !isStringOrEmpty(resp.trend) ||
      typeof resp.upsell_opportunity !== "boolean"
    ) {
      throw new Error("AI service /account-health returned malformed response");
    }
    return {
      usageScore: isFiniteNumber(resp.usage_score) ? resp.usage_score : 0,
      paymentScore: isFiniteNumber(resp.payment_score) ? resp.payment_score : 0,
      supportScore: isFiniteNumber(resp.support_score) ? resp.support_score : 0,
      engagementScore: isFiniteNumber(resp.engagement_score) ? resp.engagement_score : 0,
      npsScore: isFiniteNumber(resp.nps_score) ? resp.nps_score : null,
      compositeScore: clamp(Math.round(resp.composite_score), 0, 100),
      scoreGrade: resp.score_grade,
      churnRisk: resp.churn_risk,
      upsellOpportunity: resp.upsell_opportunity,
      upsellModules: isStringArray(resp.upsell_modules) ? resp.upsell_modules : [],
      aiSummary: isStringOrEmpty(resp.ai_summary) ? resp.ai_summary : "",
      trend: resp.trend,
      method: "ai_service",
      source: "ai_service",
    };
  } catch (err) {
    const fb = accountHealthFallback(input);
    fb.errorReason = err instanceof Error ? err.message : String(err);
    return fb;
  }
}
