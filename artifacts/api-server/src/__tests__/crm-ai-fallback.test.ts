/**
 * Unit tests for the CRM AI fallback path in
 * src/services/crm/crmAiService.ts.
 *
 * These verify:
 *   1. The rule-based fallback functions return deterministic, in-range
 *      scores for the three core AI primitives (lead score, deal-win,
 *      account health).
 *   2. The fallback fields (`source`, `method`) are stamped correctly so
 *      downstream code knows the result didn't come from the live AI service.
 *   3. The grade/risk thresholds line up with the spec.
 */
import { describe, it, expect } from "vitest";
import {
  ruleScoreLeadFallback,
  rulePredictDealWinFallback,
  ruleAccountHealthFallback,
} from "../services/crm/crmAiService";

describe("ruleScoreLeadFallback", () => {
  it("returns minimum score for an empty lead", () => {
    const r = ruleScoreLeadFallback({});
    expect(r.score).toBe(30);
    expect(r.source).toBe("fallback");
    expect(r.method).toBe("rule_based_fallback");
    expect(r.nextAction).toMatch(/email/i);
  });

  it("rewards a fully-qualified hot lead with a high score", () => {
    const r = ruleScoreLeadFallback({
      hasEmail: true,
      hasPhone: true,
      companyName: "Acme",
      designation: "CEO",
      estimatedValue: 500_000,
      leadRating: "hot",
      activityCount30d: 5,
    });
    expect(r.score).toBeGreaterThanOrEqual(70);
    expect(r.score).toBeLessThanOrEqual(100);
    expect(r.nextAction).toMatch(/discovery|call/i);
  });

  it("clamps score to 0..100", () => {
    // Plug in extreme inputs to make sure clamp() works.
    const r = ruleScoreLeadFallback({
      hasEmail: true,
      hasPhone: true,
      companyName: "Acme",
      designation: "CEO",
      estimatedValue: 100_000_000,
      leadRating: "hot",
      activityCount30d: 1000,
    });
    expect(r.score).toBeLessThanOrEqual(100);
    expect(r.score).toBeGreaterThanOrEqual(0);
  });
});

describe("rulePredictDealWinFallback", () => {
  it("uses stage probability as the base when no signals override it", () => {
    const r = rulePredictDealWinFallback({
      stageProbabilityPct: 50,
      daysInCurrentStage: 1,
      lastActivityDaysAgo: 1,
    });
    expect(r.winProbabilityPct).toBe(50);
    expect(r.riskFlags).toEqual([]);
    expect(r.source).toBe("fallback");
  });

  it("flags stalled deals and lowers probability", () => {
    const r = rulePredictDealWinFallback({
      stageProbabilityPct: 60,
      daysInCurrentStage: 45, // > 30 → -10
      lastActivityDaysAgo: 20, // > 14 → -10
      hasCompetitor: true, // -5
    });
    expect(r.winProbabilityPct).toBe(35); // 60 - 10 - 10 - 5
    expect(r.riskFlags).toContain("stage_stalled");
    expect(r.riskFlags).toContain("no_recent_activity");
    expect(r.riskFlags).toContain("competitor_present");
    expect(r.nextAction).toMatch(/re-?engage/i);
  });

  it("boosts probability when proposal already sent", () => {
    const r = rulePredictDealWinFallback({
      stageProbabilityPct: 60,
      daysInCurrentStage: 5,
      lastActivityDaysAgo: 2,
      hasProposalSent: true,
    });
    expect(r.winProbabilityPct).toBe(70);
    expect(r.nextAction).toMatch(/close/i);
  });

  it("clamps to 0..100", () => {
    const high = rulePredictDealWinFallback({
      stageProbabilityPct: 95,
      hasProposalSent: true,
    });
    expect(high.winProbabilityPct).toBeLessThanOrEqual(100);
    const low = rulePredictDealWinFallback({
      stageProbabilityPct: 5,
      daysInCurrentStage: 90,
      lastActivityDaysAgo: 90,
      hasCompetitor: true,
    });
    expect(low.winProbabilityPct).toBeGreaterThanOrEqual(0);
  });
});

describe("ruleAccountHealthFallback", () => {
  it("computes weighted composite (0.35 usage + 0.25 payment + 0.2 support + 0.2 engagement)", () => {
    const r = ruleAccountHealthFallback({
      accountId: 1,
      usageScore: 100,
      paymentScore: 100,
      supportScore: 100,
      engagementScore: 100,
    });
    expect(r.compositeScore).toBe(100);
    expect(r.scoreGrade).toBe("A");
    expect(r.churnRisk).toBe("low");
    expect(r.upsellOpportunity).toBe(true);
  });

  it("maps grades to A/B/C/D/F bands", () => {
    expect(
      ruleAccountHealthFallback({ accountId: 1, usageScore: 90, paymentScore: 90, supportScore: 90, engagementScore: 90 }).scoreGrade,
    ).toBe("A");
    expect(
      ruleAccountHealthFallback({ accountId: 1, usageScore: 70, paymentScore: 70, supportScore: 70, engagementScore: 70 }).scoreGrade,
    ).toBe("B");
    expect(
      ruleAccountHealthFallback({ accountId: 1, usageScore: 55, paymentScore: 55, supportScore: 55, engagementScore: 55 }).scoreGrade,
    ).toBe("C");
    expect(
      ruleAccountHealthFallback({ accountId: 1, usageScore: 40, paymentScore: 40, supportScore: 40, engagementScore: 40 }).scoreGrade,
    ).toBe("D");
    expect(
      ruleAccountHealthFallback({ accountId: 1, usageScore: 20, paymentScore: 20, supportScore: 20, engagementScore: 20 }).scoreGrade,
    ).toBe("F");
  });

  it("flags critical churn risk for very low composites", () => {
    const r = ruleAccountHealthFallback({
      accountId: 1,
      usageScore: 5,
      paymentScore: 5,
      supportScore: 5,
      engagementScore: 5,
    });
    expect(r.churnRisk).toBe("critical");
    expect(r.upsellOpportunity).toBe(false);
  });

  it("uses 50 as the default when a sub-score is omitted", () => {
    const r = ruleAccountHealthFallback({ accountId: 1 });
    expect(r.compositeScore).toBe(50);
    expect(r.scoreGrade).toBe("C");
    expect(r.churnRisk).toBe("medium");
  });

  it("preserves the source/method labels", () => {
    const r = ruleAccountHealthFallback({ accountId: 1 });
    expect(r.source).toBe("fallback");
    expect(r.method).toBe("rule_based_fallback");
  });
});
