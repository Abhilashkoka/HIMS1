/**
 * Single source of truth for physiotherapy outcome-instrument MCID
 * (Minimal Clinically Important Difference) values and their direction
 * of clinical improvement.
 *
 * Both surfaces that reason about "did this score change meaningfully?"
 * MUST read from this table so they never drift:
 *   - the backend that stamps `mcid_achieved` on each
 *     `physio_outcome_scores` row (api-server outcomes route + the AI
 *     rule-engine fallback), and
 *   - the frontend trend-signal chip that flags regression / plateau.
 *
 * Values are in raw score units.
 *
 * Citations:
 *  - NPRS: 2 points — Farrar et al. (2001), Pain 94(2):149–158.
 *  - ODI: 10 points — Ostelo et al. (2008), Spine 33(1):90–94.
 *  - NDI: 7 points — Cleland et al. (2008), Spine 33(22):2459–2463.
 *  - KOOS: 10 points (within published 8–10 range) —
 *    Roos & Lohmander (2003), Health Qual Life Outcomes 1:64.
 *  - HOOS: 10 points — Nilsdotter et al. (2003), BMC Musculoskelet
 *    Disord 4:10 (mirrors KOOS subscale change).
 *  - OKS: 5 points — Beard et al. (2015), J Bone Joint Surg Br
 *    97-B(11):1538–1544.
 *  - DASH: 10 points — Beaton et al. (2001), J Hand Ther 14(2):128–146.
 *  - LEFS: 9 points — Binkley et al. (1999), Phys Ther 79(4):371–383.
 *  - BBS: 4 points — Donoghue & Stokes (2009), J Rehabil Med 41(5):343–346.
 *  - PSFS: 2 points — Stratford (1995), Physiother Can 47(4):258–263.
 *  - TUG: 2.5 seconds — conservative default (no single agreed MCID;
 *    population-dependent). Used only as a fallback magnitude.
 *  - WOMAC: 9.1 points — Angst et al. (2001), Ann Rheum Dis 60(9):834–840.
 *  - Barthel: 2 points — conservative default.
 *  - MAS (Modified Ashworth): 1 grade — smallest detectable grade change.
 */
export const SCORE_MCIDS: Record<string, number> = {
  NPRS: 2,
  ODI: 10,
  NDI: 7,
  KOOS: 10,
  HOOS: 10,
  OKS: 5,
  DASH: 10,
  LEFS: 9,
  BBS: 4,
  PSFS: 2,
  TUG: 2.5,
  WOMAC: 9.1,
  Barthel: 2,
  MAS: 1,
};

export type ScoreImproveDirection = "decrease" | "increase";

/**
 * Per-instrument direction of improvement. `decrease` means a *lower*
 * raw score is better (e.g. pain on NPRS, disability on ODI). `increase`
 * means a *higher* raw score is better (functional scales like LEFS,
 * KOOS-overall, OKS, BBS). Treating both directions uniformly with
 * `Math.abs(delta) >= MCID` would flag clinical *deterioration* as a
 * positive MCID hit — a serious safety bug. Default for unknowns is
 * `decrease` (most ICF measures are deficit-anchored).
 */
export const SCORE_IMPROVE_DIRECTION: Record<string, ScoreImproveDirection> = {
  NPRS: "decrease",
  ODI: "decrease",
  NDI: "decrease",
  DASH: "decrease",
  TUG: "decrease",
  WOMAC: "decrease",
  MAS: "decrease",
  KOOS: "increase",
  OKS: "increase",
  LEFS: "increase",
  BBS: "increase",
  HOOS: "increase",
  Barthel: "increase",
  PSFS: "increase",
};

/**
 * Decide whether a follow-up reading clears the MCID *in the clinically
 * improving direction* relative to a baseline. Returns `null` when the
 * instrument has no published MCID (we can't make a call) — callers
 * persist `null` rather than guessing.
 *
 * This is the one computation the `mcid_achieved` column is derived from;
 * anything that wants to agree with that column should call this instead
 * of re-deriving the threshold maths.
 */
export function computeMcidAchieved(
  scoreName: string,
  baselineScore: number,
  currentScore: number,
): boolean | null {
  const mcid = SCORE_MCIDS[scoreName];
  if (mcid == null || !Number.isFinite(mcid) || mcid <= 0) return null;
  if (!Number.isFinite(baselineScore) || !Number.isFinite(currentScore)) {
    return null;
  }
  const dir = SCORE_IMPROVE_DIRECTION[scoreName] ?? "decrease";
  const change = currentScore - baselineScore;
  return dir === "decrease" ? change <= -mcid : change >= mcid;
}
