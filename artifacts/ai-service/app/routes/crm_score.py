"""CRM AI scoring routes.

Rule-based scoring for CRM entities (leads, deals, accounts).
LLM-based enhancements can be plugged in later; the rule engine is the
deterministic fallback that always returns a result so api-server callers
have a stable contract.
"""
from typing import List, Optional, Dict, Any
from datetime import datetime, timezone

from fastapi import APIRouter
from pydantic import BaseModel, Field

router = APIRouter(prefix="/ai/crm", tags=["CRM Scoring"])


# ─────────────────────────────────────────────────────────────
# LEAD SCORING
# ─────────────────────────────────────────────────────────────

class LeadScoreRequest(BaseModel):
    lead_id: Optional[int] = None
    lead_status: Optional[str] = None  # new|contacted|qualified|...
    lead_rating: Optional[str] = None  # hot|warm|cold
    lead_source: Optional[str] = None
    estimated_value: Optional[float] = None
    product_interest: Optional[str] = None
    has_email: bool = False
    has_phone: bool = False
    company_name: Optional[str] = None
    designation: Optional[str] = None
    last_contacted_days_ago: Optional[int] = None
    activity_count_30d: Optional[int] = 0


class LeadScoreResponse(BaseModel):
    score: int = Field(..., ge=0, le=100)
    reason: str
    next_action: str
    method: str = "rule_based"


@router.post("/lead-score", response_model=LeadScoreResponse)
def score_lead(req: LeadScoreRequest) -> LeadScoreResponse:
    score = 30  # baseline
    reasons: List[str] = []

    # Rating
    if req.lead_rating == "hot":
        score += 25
        reasons.append("rated hot")
    elif req.lead_rating == "warm":
        score += 12
        reasons.append("rated warm")
    elif req.lead_rating == "cold":
        score -= 10
        reasons.append("rated cold")

    # Status progression
    if req.lead_status == "qualified":
        score += 20
        reasons.append("already qualified")
    elif req.lead_status == "contacted":
        score += 10
        reasons.append("contacted")
    elif req.lead_status == "unqualified" or req.lead_status == "lost":
        score = max(0, score - 30)
        reasons.append(f"status={req.lead_status}")

    # Source quality
    high_value_sources = {"referral", "partner", "inbound_call", "exhibition"}
    low_value_sources = {"cold_call", "social_media"}
    if req.lead_source in high_value_sources:
        score += 10
        reasons.append(f"high-quality source ({req.lead_source})")
    elif req.lead_source in low_value_sources:
        score -= 5

    # Deal size
    if req.estimated_value and req.estimated_value >= 1_000_000:
        score += 15
        reasons.append("high deal value")
    elif req.estimated_value and req.estimated_value >= 100_000:
        score += 8

    # Reachability
    if req.has_email and req.has_phone:
        score += 5
        reasons.append("contact info complete")
    elif not req.has_email and not req.has_phone:
        score -= 10
        reasons.append("missing contact info")

    # Senior decision-maker hints
    designation = (req.designation or "").lower()
    if any(t in designation for t in ("ceo", "cmo", "cto", "director", "owner", "founder", "head")):
        score += 8
        reasons.append("senior decision-maker")

    # Engagement recency
    if req.last_contacted_days_ago is not None:
        if req.last_contacted_days_ago <= 7:
            score += 8
            reasons.append("recently engaged")
        elif req.last_contacted_days_ago > 30:
            score -= 8
            reasons.append("stale (>30d no contact)")

    if (req.activity_count_30d or 0) >= 3:
        score += 5
        reasons.append("active in last 30d")

    # Clamp
    score = max(0, min(100, score))

    # Next action
    if score >= 75:
        next_action = "Schedule a demo within 48 hours"
    elif score >= 50:
        next_action = "Call to qualify within 3 days"
    elif score >= 30:
        next_action = "Send intro email and nurture"
    else:
        next_action = "Add to long-term nurture campaign"

    return LeadScoreResponse(
        score=score,
        reason="; ".join(reasons) if reasons else "baseline scoring",
        next_action=next_action,
    )


# ─────────────────────────────────────────────────────────────
# DEAL WIN PROBABILITY
# ─────────────────────────────────────────────────────────────

class DealWinRequest(BaseModel):
    deal_id: Optional[int] = None
    stage_probability_pct: Optional[int] = None
    deal_value: Optional[float] = None
    days_in_current_stage: Optional[int] = None
    days_to_expected_close: Optional[int] = None
    last_activity_days_ago: Optional[int] = None
    activity_count_30d: Optional[int] = 0
    has_proposal_sent: bool = False
    has_competitor: bool = False


class DealWinResponse(BaseModel):
    win_probability_pct: int = Field(..., ge=0, le=100)
    risk_flags: List[str]
    next_action: str
    insights: str
    method: str = "rule_based"


@router.post("/deal-win-probability", response_model=DealWinResponse)
def deal_win(req: DealWinRequest) -> DealWinResponse:
    base = req.stage_probability_pct if req.stage_probability_pct is not None else 30
    flags: List[str] = []

    if (req.last_activity_days_ago or 0) > 7:
        base -= 10
        flags.append("no_activity_7d")
    if (req.last_activity_days_ago or 0) > 21:
        base -= 10
        flags.append("no_activity_21d")
    if (req.days_in_current_stage or 0) > 30:
        base -= 8
        flags.append("stuck_in_stage_30d")
    if req.has_competitor:
        base -= 8
        flags.append("competitive_deal")
    if req.has_proposal_sent:
        base += 6
    if (req.activity_count_30d or 0) >= 5:
        base += 5
    if req.days_to_expected_close is not None:
        if req.days_to_expected_close < 0:
            base -= 12
            flags.append("past_expected_close")
        elif req.days_to_expected_close <= 14:
            base += 4

    pct = max(0, min(100, base))

    if pct >= 70:
        next_action = "Confirm signature timeline and prep onboarding kickoff"
    elif pct >= 45:
        next_action = "Address open objections; schedule decision-maker call"
    else:
        next_action = "Re-qualify; verify budget and decision process"

    insights = (
        f"Computed from stage baseline {req.stage_probability_pct or 30}% with "
        f"{len(flags)} risk signals."
    )
    return DealWinResponse(
        win_probability_pct=pct,
        risk_flags=flags,
        next_action=next_action,
        insights=insights,
    )


# ─────────────────────────────────────────────────────────────
# ACCOUNT HEALTH SCORE
# ─────────────────────────────────────────────────────────────

class AccountHealthRequest(BaseModel):
    account_id: Optional[int] = None
    # 0-100 component inputs (anything missing is treated as neutral 50)
    usage_score: Optional[int] = None        # how often HMIS is used
    payment_score: Optional[int] = None      # invoices on time?
    support_score: Optional[int] = None      # ticket health
    engagement_score: Optional[int] = None   # CRM responsiveness
    nps_score: Optional[int] = None          # 0-100 (NPS normalized)

    # Optional contextual signals
    open_critical_tickets: Optional[int] = 0
    overdue_invoices: Optional[int] = 0
    days_since_last_login: Optional[int] = None
    modules_used: Optional[List[str]] = None
    modules_available: Optional[List[str]] = None


class AccountHealthResponse(BaseModel):
    usage_score: int
    payment_score: int
    support_score: int
    engagement_score: int
    nps_score: Optional[int] = None
    composite_score: int
    score_grade: str         # A|B|C|D|F
    churn_risk: str          # low|medium|high|critical
    upsell_opportunity: bool
    upsell_modules: List[str]
    ai_summary: str
    trend: str               # improving|stable|declining
    method: str = "rule_based"


def _coerce(v: Optional[int], default: int = 50) -> int:
    if v is None:
        return default
    return max(0, min(100, int(v)))


@router.post("/account-health", response_model=AccountHealthResponse)
def account_health(req: AccountHealthRequest) -> AccountHealthResponse:
    usage = _coerce(req.usage_score)
    payment = _coerce(req.payment_score)
    support = _coerce(req.support_score)
    engagement = _coerce(req.engagement_score)
    nps = _coerce(req.nps_score) if req.nps_score is not None else None

    # Penalties from raw signals
    if (req.open_critical_tickets or 0) > 0:
        support = max(0, support - 15 * req.open_critical_tickets)  # type: ignore[arg-type]
    if (req.overdue_invoices or 0) > 0:
        payment = max(0, payment - 12 * req.overdue_invoices)  # type: ignore[arg-type]
    if req.days_since_last_login is not None and req.days_since_last_login > 14:
        usage = max(0, usage - min(30, req.days_since_last_login - 14))

    # Weighted composite
    weights = {"usage": 0.30, "payment": 0.25, "support": 0.20, "engagement": 0.15, "nps": 0.10}
    composite_raw = (
        usage * weights["usage"]
        + payment * weights["payment"]
        + support * weights["support"]
        + engagement * weights["engagement"]
        + (nps if nps is not None else engagement) * weights["nps"]
    )
    composite = int(round(composite_raw))

    # Grade
    if composite >= 85:
        grade, churn = "A", "low"
    elif composite >= 70:
        grade, churn = "B", "low"
    elif composite >= 55:
        grade, churn = "C", "medium"
    elif composite >= 40:
        grade, churn = "D", "high"
    else:
        grade, churn = "F", "critical"

    # Upsell opportunity: healthy + unused modules
    upsell_modules: List[str] = []
    if req.modules_used and req.modules_available:
        used = set(m.lower() for m in req.modules_used)
        upsell_modules = [m for m in req.modules_available if m.lower() not in used]
    upsell_opp = composite >= 70 and len(upsell_modules) > 0

    # Trend (rule-based heuristic; real trend requires history)
    if usage >= 75 and engagement >= 65:
        trend = "improving"
    elif composite < 50:
        trend = "declining"
    else:
        trend = "stable"

    summary_parts = [
        f"Composite {composite}/100 (grade {grade}).",
        f"Churn risk: {churn}.",
    ]
    if (req.open_critical_tickets or 0) > 0:
        summary_parts.append(f"{req.open_critical_tickets} open critical ticket(s).")
    if (req.overdue_invoices or 0) > 0:
        summary_parts.append(f"{req.overdue_invoices} overdue invoice(s).")
    if upsell_opp:
        summary_parts.append(f"Upsell candidates: {', '.join(upsell_modules[:3])}.")
    summary = " ".join(summary_parts)

    return AccountHealthResponse(
        usage_score=usage,
        payment_score=payment,
        support_score=support,
        engagement_score=engagement,
        nps_score=nps,
        composite_score=composite,
        score_grade=grade,
        churn_risk=churn,
        upsell_opportunity=upsell_opp,
        upsell_modules=upsell_modules,
        ai_summary=summary,
        trend=trend,
    )


@router.get("/health")
def health() -> Dict[str, Any]:
    return {
        "status": "healthy",
        "service": "crm-scoring",
        "method": "rule_based",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
