import { useMemo } from "react";
import { TrendingDown, Minus, AlertTriangle } from "lucide-react";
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

export interface TrendSignal {
  scoreName: OutcomeScoreName;
  kind: TrendSignalKind;
  message: string;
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
 * Minimum change we treat as clinically meaningful.
 *
 * Without per-instrument MCID values we use a conservative
 * generic heuristic: 5% of the instrument's max score, with a
 * floor of 1 raw unit so small-scale tools (NPRS 0–10, MAS 0–4)
 * still flag movement. If `maxScore` is missing we fall back to
 * 5% of the latest value.
 */
function meaningfulChangeThreshold(
  maxScore: number | null,
  value: number,
): number {
  if (maxScore != null && Number.isFinite(maxScore) && maxScore > 0) {
    return Math.max(1, maxScore * 0.05);
  }
  const fallback = Math.abs(value) * 0.05;
  return Math.max(1, fallback);
}

function formatDelta(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(1);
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
    const threshold = meaningfulChangeThreshold(latest.maxScore, latest.value);
    const rawDelta = latest.value - prev.value;
    const worsened =
      direction === "lower_better"
        ? rawDelta >= threshold
        : -rawDelta >= threshold;

    let regressedFlagged = false;
    if (worsened) {
      const magnitude = Math.abs(rawDelta);
      signals.push({
        scoreName: name,
        kind: "regressed",
        delta: magnitude,
        message: `${name} worsened by ${formatDelta(magnitude)} since last reading`,
      });
      regressedFlagged = true;
    }

    if (!regressedFlagged && readings.length >= 3) {
      const tail = readings.slice(-3);
      const tailMax = Math.max(...tail.map((r) => r.value));
      const tailMin = Math.min(...tail.map((r) => r.value));
      if (tailMax - tailMin < threshold) {
        let count = 3;
        for (let i = readings.length - 4; i >= 0; i--) {
          const window = readings.slice(i);
          const wMax = Math.max(...window.map((r) => r.value));
          const wMin = Math.min(...window.map((r) => r.value));
          if (wMax - wMin < threshold) {
            count = window.length;
          } else {
            break;
          }
        }
        signals.push({
          scoreName: name,
          kind: "plateau",
          readingsConsidered: count,
          message: `${name} plateaued — no meaningful change in last ${count} readings`,
        });
      }
    }

    // Baseline-regression: catches slow drifts back to (or past) the
    // patient's first reading that don't trigger the per-step check.
    // Skipped when the latest step already fired a regression so we
    // don't double-flag the same instrument.
    if (!regressedFlagged) {
      const baselineDelta =
        latest.changeFromBaseline != null
          ? latest.changeFromBaseline
          : latest.value - readings[0].value;
      const worsenedFromBaseline =
        direction === "lower_better"
          ? baselineDelta >= threshold
          : -baselineDelta >= threshold;
      if (worsenedFromBaseline) {
        const magnitude = Math.abs(baselineDelta);
        signals.push({
          scoreName: name,
          kind: "baseline_regression",
          delta: magnitude,
          message: `${name} is ${formatDelta(magnitude)} worse than baseline`,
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
        return (
          <div
            key={`${sig.scoreName}-${sig.kind}`}
            className={`text-xs rounded-md border px-2 py-1 flex items-start gap-2 ${tone}`}
            data-testid={`outcome-trend-signal-${sig.kind}-${sig.scoreName}`}
          >
            <Icon className="h-3.5 w-3.5 mt-0.5 shrink-0" aria-hidden />
            <span>{sig.message}</span>
          </div>
        );
      })}
    </div>
  );
}
