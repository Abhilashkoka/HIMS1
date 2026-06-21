import { useMemo } from "react";
import { TrendingDown, Minus, AlertTriangle } from "lucide-react";
import { SCORE_MCIDS as SHARED_SCORE_MCIDS } from "@workspace/shared";
import type { PhysioOutcomeScore, OutcomeScoreName } from "@/lib/physio-api";

export type ScoreDirection = "lower_better" | "higher_better";

/**
 * Direction of clinical improvement for each canonical instrument.
 * Instruments not listed (e.g. `"other"`) are skipped because we
 * can't tell which way is "worse".
 */
export const SCORE_DIRECTIONS: Partial<Record<OutcomeScoreName, ScoreDirection>> = {
  NPRS: "lower_better",
  DASH: "lower_better",
  NDI: "lower_better",
  ODI: "lower_better",
  WOMAC: "lower_better",
  MAS: "lower_better",
  TUG: "lower_better",
  KOOS: "higher_better",
  HOOS: "higher_better",
  OKS: "higher_better",
  LEFS: "higher_better",
  BBS: "higher_better",
  Barthel: "higher_better",
  PSFS: "higher_better",
};

export type TrendSignalKind = "regressed" | "plateau" | "baseline_regression";

/**
 * Where the meaningful-change threshold came from:
 *  - `mcid`: a published per-instrument Minimal Clinically Important
 *    Difference (see `SCORE_MCIDS`).
 *  - `heuristic`: the generic 5%-of-max fallback used when no MCID
 *    is published for the instrument.
 */
export type ThresholdSource = "mcid" | "heuristic";

export interface TrendSignal {
  scoreName: OutcomeScoreName;
  kind: TrendSignalKind;
  message: string;
  thresholdValue: number;
  thresholdSource: ThresholdSource;
  delta?: number;
  readingsConsidered?: number;
}

interface NumericReading {
  date: number;
  value: number;
  maxScore: number | null;
  changeFromBaseline: number | null;
}

/**
 * Published Minimal Clinically Important Difference (MCID) per
 * instrument, in raw score units. These are what physios already
 * treat as clinically significant change, so we prefer them over
 * the generic 5% heuristic when available.
 *
 * The table itself lives in `@workspace/shared` (`physio-mcid`) so the
 * trend-signal chip here and the backend that stamps `mcid_achieved`
 * on each outcome row read identical thresholds and can never drift.
 * Re-exported here (narrowed to `OutcomeScoreName`) for the existing
 * consumers and tests in this module.
 */
export const SCORE_MCIDS: Partial<Record<OutcomeScoreName, number>> =
  SHARED_SCORE_MCIDS as Partial<Record<OutcomeScoreName, number>>;

/**
 * Minimum change we treat as clinically meaningful.
 *
 * Prefer the published per-instrument MCID when one exists in
 * `SCORE_MCIDS`. Otherwise fall back to a conservative generic
 * heuristic: 5% of the instrument's max score with a floor of 1
 * raw unit so small-scale tools still flag movement, or 5% of the
 * latest value when `maxScore` is missing.
 */
interface MeaningfulChange {
  value: number;
  source: ThresholdSource;
}

function meaningfulChangeThreshold(
  scoreName: OutcomeScoreName,
  maxScore: number | null,
  value: number,
): MeaningfulChange {
  const mcid = SCORE_MCIDS[scoreName];
  if (mcid != null && Number.isFinite(mcid) && mcid > 0) {
    return { value: mcid, source: "mcid" };
  }
  if (maxScore != null && Number.isFinite(maxScore) && maxScore > 0) {
    return { value: Math.max(1, maxScore * 0.05), source: "heuristic" };
  }
  const fallback = Math.abs(value) * 0.05;
  return { value: Math.max(1, fallback), source: "heuristic" };
}

function formatDelta(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(1);
}

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * Deterministic "1 Feb 2026"-style label for a reading's timestamp.
 * Uses UTC parts so the rendered date doesn't shift with the viewer's
 * timezone (and stays stable in tests).
 */
function formatBaselineDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTH_ABBR[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

const MS_PER_DAY = 86_400_000;

/**
 * How long before the latest reading the baseline was taken, phrased
 * as "N days/weeks/months ago". This is the clinical signal: a small
 * drift across many weeks reads very differently from the same drift
 * across a few days, so we surface the span the regression unfolded
 * over rather than just the magnitude.
 */
function formatBaselineAge(baselineMs: number, latestMs: number): string {
  const days = Math.max(0, Math.round((latestMs - baselineMs) / MS_PER_DAY));
  if (days < 14) {
    return days === 1 ? "1 day ago" : `${days} days ago`;
  }
  const weeks = Math.round(days / 7);
  if (weeks < 9) {
    return `${weeks} weeks ago`;
  }
  const months = Math.round(days / 30);
  return months === 1 ? "1 month ago" : `${months} months ago`;
}

/**
 * Human-readable reference to the threshold that tripped a signal,
 * naming the published MCID value when one applies or the generic
 * "5% of max" basis otherwise. Used inline in chip messages so
 * physios can sanity-check the call without reading code.
 */
function thresholdReference(t: MeaningfulChange): string {
  return t.source === "mcid"
    ? `MCID ${formatDelta(t.value)}`
    : `5% of max ≈ ${formatDelta(t.value)}`;
}

/**
 * Group raw outcome rows by instrument and emit one signal per
 * instrument when the latest reading regresses or when the most
 * recent three or more readings have plateaued. A regression
 * supersedes a plateau on the same instrument so we don't show
 * conflicting notes.
 */
export function computeOutcomeTrendSignals(
  scores: PhysioOutcomeScore[],
): TrendSignal[] {
  const grouped = new Map<OutcomeScoreName, NumericReading[]>();
  for (const s of scores) {
    if (s.rawScore == null) continue;
    const trimmed = String(s.rawScore).trim();
    if (trimmed === "") continue;
    const value = Number(trimmed);
    if (!Number.isFinite(value)) continue;
    const date = new Date(s.scoreDate).getTime();
    if (Number.isNaN(date)) continue;
    const maxRaw = s.maxScore == null ? null : Number(s.maxScore);
    const maxScore =
      maxRaw != null && Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : null;
    let changeFromBaseline: number | null = null;
    if (s.changeFromBaseline != null) {
      const cfbTrimmed = String(s.changeFromBaseline).trim();
      if (cfbTrimmed !== "") {
        const cfb = Number(cfbTrimmed);
        if (Number.isFinite(cfb)) changeFromBaseline = cfb;
      }
    }
    const list = grouped.get(s.scoreName) ?? [];
    list.push({ date, value, maxScore, changeFromBaseline });
    grouped.set(s.scoreName, list);
  }

  const signals: TrendSignal[] = [];
  for (const [name, readings] of grouped) {
    const direction = SCORE_DIRECTIONS[name];
    if (!direction) continue;
    if (readings.length < 2) continue;
    readings.sort((a, b) => a.date - b.date);

    const latest = readings[readings.length - 1];
    const prev = readings[readings.length - 2];
    const threshold = meaningfulChangeThreshold(name, latest.maxScore, latest.value);
    const thresholdRef = thresholdReference(threshold);
    const basisLabel = threshold.source === "mcid" ? "MCID" : "5% of max";
    const rawDelta = latest.value - prev.value;
    const worsened =
      direction === "lower_better"
        ? rawDelta >= threshold.value
        : -rawDelta >= threshold.value;

    let regressedFlagged = false;
    if (worsened) {
      const magnitude = Math.abs(rawDelta);
      signals.push({
        scoreName: name,
        kind: "regressed",
        delta: magnitude,
        thresholdValue: threshold.value,
        thresholdSource: threshold.source,
        message: `${name} worsened by ${formatDelta(magnitude)} since last reading (${thresholdRef})`,
      });
      regressedFlagged = true;
    }

    if (!regressedFlagged && readings.length >= 3) {
      const tail = readings.slice(-3);
      const tailMax = Math.max(...tail.map((r) => r.value));
      const tailMin = Math.min(...tail.map((r) => r.value));
      if (tailMax - tailMin < threshold.value) {
        let count = 3;
        for (let i = readings.length - 4; i >= 0; i--) {
          const window = readings.slice(i);
          const wMax = Math.max(...window.map((r) => r.value));
          const wMin = Math.min(...window.map((r) => r.value));
          if (wMax - wMin < threshold.value) {
            count = window.length;
          } else {
            break;
          }
        }
        signals.push({
          scoreName: name,
          kind: "plateau",
          readingsConsidered: count,
          thresholdValue: threshold.value,
          thresholdSource: threshold.source,
          message: `${name} plateaued — no meaningful change ≥ ${formatDelta(threshold.value)} in last ${count} readings (${basisLabel})`,
        });
      }
    }

    // Baseline-regression: catches slow drifts back to (or past) the
    // patient's first reading that don't trigger the per-step check.
    // Skipped when the latest step already fired a regression so we
    // don't double-flag the same instrument.
    if (!regressedFlagged) {
      // When the backend supplies changeFromBaseline the true baseline
      // reading may sit outside this slice, so we can't name its date.
      // Otherwise the earliest reading IS the baseline and we surface
      // both its date and how long ago it was taken.
      const usingBackendBaseline = latest.changeFromBaseline != null;
      const baseline = readings[0];
      const baselineDelta = usingBackendBaseline
        ? latest.changeFromBaseline!
        : latest.value - baseline.value;
      const worsenedFromBaseline =
        direction === "lower_better"
          ? baselineDelta >= threshold.value
          : -baselineDelta >= threshold.value;
      if (worsenedFromBaseline) {
        const magnitude = Math.abs(baselineDelta);
        const message = usingBackendBaseline
          ? `${name} is ${formatDelta(magnitude)} worse than baseline (${thresholdRef})`
          : `${name} is ${formatDelta(magnitude)} worse than baseline of ${formatBaselineDate(baseline.date)}, ${formatBaselineAge(baseline.date, latest.date)} (${thresholdRef})`;
        signals.push({
          scoreName: name,
          kind: "baseline_regression",
          delta: magnitude,
          thresholdValue: threshold.value,
          thresholdSource: threshold.source,
          message,
        });
      }
    }
  }

  const KIND_ORDER: Record<TrendSignalKind, number> = {
    regressed: 0,
    baseline_regression: 1,
    plateau: 2,
  };
  signals.sort((a, b) => {
    const byName = a.scoreName.localeCompare(b.scoreName);
    if (byName !== 0) return byName;
    return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  });
  return signals;
}

export interface OutcomeTrendSignalsProps {
  scores: PhysioOutcomeScore[];
}

export function OutcomeTrendSignals({ scores }: OutcomeTrendSignalsProps) {
  const signals = useMemo(() => computeOutcomeTrendSignals(scores), [scores]);
  if (signals.length === 0) return null;
  return (
    <div className="mt-2 space-y-1" data-testid="outcome-trend-signals">
      {signals.map((sig) => {
        const Icon =
          sig.kind === "regressed"
            ? TrendingDown
            : sig.kind === "baseline_regression"
              ? AlertTriangle
              : Minus;
        const tone =
          sig.kind === "regressed"
            ? "border-red-200 bg-red-50 text-red-700"
            : sig.kind === "baseline_regression"
              ? "border-orange-300 bg-orange-50 text-orange-800"
              : "border-amber-200 bg-amber-50 text-amber-700";
        const isMcid = sig.thresholdSource === "mcid";
        const badgeTone = isMcid
          ? "border-current bg-white/60"
          : "border-current/40 bg-transparent opacity-80";
        const badgeLabel = isMcid ? "MCID" : "5% of max";
        const badgeTitle = isMcid
          ? `Backed by the published MCID of ${formatDelta(sig.thresholdValue)} for ${sig.scoreName}`
          : `Heuristic threshold (${formatDelta(sig.thresholdValue)}, 5% of the instrument's max) — no published MCID for ${sig.scoreName}`;
        return (
          <div
            key={`${sig.scoreName}-${sig.kind}`}
            className={`text-xs rounded-md border px-2 py-1 flex items-start gap-2 ${tone}`}
            data-testid={`outcome-trend-signal-${sig.kind}-${sig.scoreName}`}
          >
            <Icon className="h-3.5 w-3.5 mt-0.5 shrink-0" aria-hidden />
            <span className="flex-1">{sig.message}</span>
            <span
              className={`shrink-0 self-center rounded-sm border px-1 text-[10px] font-semibold uppercase leading-tight tracking-wide ${badgeTone}`}
              data-testid={`outcome-trend-signal-basis-${sig.thresholdSource}-${sig.scoreName}`}
              title={badgeTitle}
            >
              {badgeLabel}
            </span>
          </div>
        );
      })}
    </div>
  );
}
