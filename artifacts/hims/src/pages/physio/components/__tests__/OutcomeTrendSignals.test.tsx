import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

// Task #1128 — verify the inline trend-signal helper that calls
// out a regression vs. the previous reading or an extended
// plateau on the episode-level Outcomes tab. The pure helper is
// exercised directly so plateau windowing and direction-of-
// improvement maths stay locked.

import {
  OutcomeTrendSignals,
  computeOutcomeTrendSignals,
  SCORE_MCIDS,
} from "../OutcomeTrendSignals";
import { computeMcidAchieved } from "@workspace/shared";
import type { PhysioOutcomeScore } from "@/lib/physio-api";

function score(
  partial: Partial<PhysioOutcomeScore> & {
    scoreDate: string;
    scoreName: PhysioOutcomeScore["scoreName"];
    rawScore: string;
  },
): PhysioOutcomeScore {
  return {
    id: 0,
    orgId: 1,
    episodeId: 11,
    patientId: 5,
    physioId: null,
    measurementPoint: null,
    maxScore: "10",
    percentageScore: null,
    interpretation: null,
    changeFromBaseline: null,
    mcidAchieved: null,
    createdAt: partial.scoreDate,
    ...partial,
  };
}

afterEach(() => cleanup());

describe("computeOutcomeTrendSignals", () => {
  it("returns no signals when there is only a single reading", () => {
    const signals = computeOutcomeTrendSignals([
      score({ scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "4" }),
    ]);
    expect(signals).toEqual([]);
  });

  it("flags a regression on a lower-better instrument when pain rises", () => {
    const signals = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "3" }),
      score({ id: 2, scoreDate: "2026-04-15", scoreName: "NPRS", rawScore: "5" }),
    ]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      scoreName: "NPRS",
      kind: "regressed",
      delta: 2,
      thresholdValue: 2,
      thresholdSource: "mcid",
      message: "NPRS worsened by 2 since last reading (MCID 2)",
    });
  });

  it("uses WOMAC's published MCID rather than the generic 5%-of-max rule", () => {
    // WOMAC's published MCID is 9.1 points (shared SCORE_MCIDS).
    // A 10-point rise clears it, so the chip should cite the MCID
    // rather than the old 5%-of-max heuristic.
    const signals = computeOutcomeTrendSignals([
      score({
        id: 1,
        scoreDate: "2026-04-01",
        scoreName: "WOMAC",
        rawScore: "20",
        maxScore: "96",
      }),
      score({
        id: 2,
        scoreDate: "2026-04-15",
        scoreName: "WOMAC",
        rawScore: "30",
        maxScore: "96",
      }),
    ]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      scoreName: "WOMAC",
      kind: "regressed",
      delta: 10,
      thresholdSource: "mcid",
      message: "WOMAC worsened by 10 since last reading (MCID 9.1)",
    });
    expect(signals[0].thresholdValue).toBeCloseTo(9.1, 5);
  });

  it("stays quiet on a WOMAC change below its published MCID", () => {
    // A 6-point WOMAC rise sits under the 9.1-point MCID, so it
    // should no longer trip a regression chip the way the old
    // 5%-of-96 (= 4.8) heuristic would have.
    const signals = computeOutcomeTrendSignals([
      score({
        id: 1,
        scoreDate: "2026-04-01",
        scoreName: "WOMAC",
        rawScore: "20",
        maxScore: "96",
      }),
      score({
        id: 2,
        scoreDate: "2026-04-15",
        scoreName: "WOMAC",
        rawScore: "26",
        maxScore: "96",
      }),
    ]);
    expect(signals).toEqual([]);
  });

  it("does not flag a 1-point NPRS bump as a regression (below the 2-point MCID)", () => {
    // NPRS' published MCID is ~2 points. A single-point uptick
    // sits within day-to-day measurement noise, so we should stay
    // quiet rather than light up an inline alert chip.
    const signals = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "4" }),
      score({ id: 2, scoreDate: "2026-04-15", scoreName: "NPRS", rawScore: "5" }),
    ]);
    expect(signals).toEqual([]);
  });

  it("flags a regression on a higher-better instrument when function drops", () => {
    const signals = computeOutcomeTrendSignals([
      score({
        id: 1,
        scoreDate: "2026-04-01",
        scoreName: "KOOS",
        rawScore: "60",
        maxScore: "100",
      }),
      score({
        id: 2,
        scoreDate: "2026-04-15",
        scoreName: "KOOS",
        rawScore: "48",
        maxScore: "100",
      }),
    ]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      scoreName: "KOOS",
      kind: "regressed",
      delta: 12,
    });
  });

  it("does not flag an improvement (lower pain) as a regression", () => {
    const signals = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "6" }),
      score({ id: 2, scoreDate: "2026-04-15", scoreName: "NPRS", rawScore: "3" }),
    ]);
    expect(signals).toEqual([]);
  });

  it("flags a plateau when three consecutive readings stay within the meaningful-change threshold", () => {
    const signals = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-03-15", scoreName: "NPRS", rawScore: "5" }),
      score({ id: 2, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "5" }),
      score({ id: 3, scoreDate: "2026-04-15", scoreName: "NPRS", rawScore: "5" }),
    ]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      scoreName: "NPRS",
      kind: "plateau",
      readingsConsidered: 3,
    });
    expect(signals[0].message).toContain("3 readings");
  });

  it("extends the plateau window when more readings stay flat", () => {
    const signals = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-02-15", scoreName: "NPRS", rawScore: "5" }),
      score({ id: 2, scoreDate: "2026-03-01", scoreName: "NPRS", rawScore: "5" }),
      score({ id: 3, scoreDate: "2026-03-15", scoreName: "NPRS", rawScore: "5" }),
      score({ id: 4, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "5" }),
    ]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ kind: "plateau", readingsConsidered: 4 });
  });

  it("prefers a regression callout over a plateau on the same instrument", () => {
    const signals = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-03-15", scoreName: "NPRS", rawScore: "4" }),
      score({ id: 2, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "4" }),
      score({ id: 3, scoreDate: "2026-04-15", scoreName: "NPRS", rawScore: "7" }),
    ]);
    expect(signals).toHaveLength(1);
    expect(signals[0].kind).toBe("regressed");
  });

  it("ignores instruments without a known direction (e.g. 'other')", () => {
    const signals = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-04-01", scoreName: "other", rawScore: "3" }),
      score({ id: 2, scoreDate: "2026-04-15", scoreName: "other", rawScore: "9" }),
    ]);
    expect(signals).toEqual([]);
  });

  it("emits one signal per instrument when multiple are tracked", () => {
    const signals = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "3" }),
      score({ id: 2, scoreDate: "2026-04-15", scoreName: "NPRS", rawScore: "6" }),
      score({
        id: 3,
        scoreDate: "2026-03-01",
        scoreName: "OKS",
        rawScore: "30",
        maxScore: "48",
      }),
      score({
        id: 4,
        scoreDate: "2026-03-15",
        scoreName: "OKS",
        rawScore: "30",
        maxScore: "48",
      }),
      score({
        id: 5,
        scoreDate: "2026-04-01",
        scoreName: "OKS",
        rawScore: "30",
        maxScore: "48",
      }),
    ]);
    const kinds = Object.fromEntries(signals.map((s) => [s.scoreName, s.kind]));
    expect(kinds).toEqual({ NPRS: "regressed", OKS: "plateau" });
  });

  it("ignores rows with non-numeric or null raw scores", () => {
    const signals = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "3" }),
      score({ id: 2, scoreDate: "2026-04-15", scoreName: "NPRS", rawScore: "abc" }),
      { ...score({ id: 3, scoreDate: "2026-04-20", scoreName: "NPRS", rawScore: "5" }), rawScore: null },
    ]);
    expect(signals).toEqual([]);
  });

  it("treats blank-string raw scores as missing rather than zero", () => {
    // Without the trim guard, Number("") parses to 0 and would
    // turn an NPRS=5 baseline into a phantom regression.
    const signals = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "5" }),
      score({ id: 2, scoreDate: "2026-04-15", scoreName: "NPRS", rawScore: "  " }),
    ]);
    expect(signals).toEqual([]);
  });

  // Task #1152 — slow drifts back to baseline (or past it) won't
  // trip the per-step regression check, so a separate baseline
  // comparison surfaces them instead.
  describe("baseline regression", () => {
    it("flags a lower-better instrument when small steps add up to a worse-than-baseline reading", () => {
      // ODI's published MCID is 10 points. Per-step climbs of 2–8
      // stay under that threshold, but the cumulative 12-point drift
      // back from baseline crosses it and surfaces a chip.
      const signals = computeOutcomeTrendSignals([
        score({
          id: 1,
          scoreDate: "2026-02-01",
          scoreName: "ODI",
          rawScore: "10",
          maxScore: "100",
        }),
        score({
          id: 2,
          scoreDate: "2026-02-15",
          scoreName: "ODI",
          rawScore: "12",
          maxScore: "100",
        }),
        score({
          id: 3,
          scoreDate: "2026-03-01",
          scoreName: "ODI",
          rawScore: "14",
          maxScore: "100",
        }),
        score({
          id: 4,
          scoreDate: "2026-03-15",
          scoreName: "ODI",
          rawScore: "22",
          maxScore: "100",
        }),
      ]);
      expect(signals).toHaveLength(1);
      expect(signals[0]).toMatchObject({
        scoreName: "ODI",
        kind: "baseline_regression",
        delta: 12,
        thresholdValue: 10,
        thresholdSource: "mcid",
        // Baseline reading was 1 Feb 2026; the latest is 15 Mar 2026,
        // so the drift has unfolded over ~6 weeks. The chip names both
        // the baseline date and how long ago it was taken.
        message:
          "ODI is 12 worse than baseline of 1 Feb 2026, 6 weeks ago (MCID 10)",
      });
    });

    it("names the baseline date and age across a longer 5-month drift", () => {
      // Per-step climbs of 3 stay under ODI's MCID of 10, so only the
      // cumulative baseline drift fires. The baseline reading is 1 Jan
      // 2026 and the latest is ~5 months later, so the chip surfaces a
      // months-scale age rather than weeks.
      const signals = computeOutcomeTrendSignals([
        score({ id: 1, scoreDate: "2026-01-01", scoreName: "ODI", rawScore: "10", maxScore: "100" }),
        score({ id: 2, scoreDate: "2026-02-15", scoreName: "ODI", rawScore: "11", maxScore: "100" }),
        score({ id: 3, scoreDate: "2026-04-01", scoreName: "ODI", rawScore: "16", maxScore: "100" }),
        score({ id: 4, scoreDate: "2026-06-01", scoreName: "ODI", rawScore: "22", maxScore: "100" }),
      ]);
      expect(signals).toHaveLength(1);
      expect(signals[0]).toMatchObject({
        scoreName: "ODI",
        kind: "baseline_regression",
        delta: 12,
        message:
          "ODI is 12 worse than baseline of 1 Jan 2026, 5 months ago (MCID 10)",
      });
    });

    it("does not break (and omits the date) with only two readings via backend baseline", () => {
      // The minimal two-reading case where the backend supplies the
      // baseline. The true baseline reading isn't in this slice, so we
      // can't name its date — the chip falls back to the dateless copy
      // and the new date/age code path stays inert.
      const signals = computeOutcomeTrendSignals([
        score({
          id: 1,
          scoreDate: "2026-03-01",
          scoreName: "ODI",
          rawScore: "20",
          maxScore: "100",
          changeFromBaseline: "10",
        }),
        score({
          id: 2,
          scoreDate: "2026-03-15",
          scoreName: "ODI",
          rawScore: "22",
          maxScore: "100",
          changeFromBaseline: "12",
        }),
      ]);
      expect(signals).toHaveLength(1);
      expect(signals[0]).toMatchObject({
        scoreName: "ODI",
        kind: "baseline_regression",
        delta: 12,
        message: "ODI is 12 worse than baseline (MCID 10)",
      });
    });

    it("flags a higher-better instrument when function drifts down toward the baseline value", () => {
      // KOOS' published MCID is 10 points. Per-step drops of 5
      // stay under that threshold but the cumulative 15-point fall
      // from baseline crosses it.
      const signals = computeOutcomeTrendSignals([
        score({
          id: 1,
          scoreDate: "2026-02-01",
          scoreName: "KOOS",
          rawScore: "70",
          maxScore: "100",
        }),
        score({
          id: 2,
          scoreDate: "2026-02-15",
          scoreName: "KOOS",
          rawScore: "65",
          maxScore: "100",
        }),
        score({
          id: 3,
          scoreDate: "2026-03-01",
          scoreName: "KOOS",
          rawScore: "60",
          maxScore: "100",
        }),
        score({
          id: 4,
          scoreDate: "2026-03-15",
          scoreName: "KOOS",
          rawScore: "55",
          maxScore: "100",
        }),
      ]);
      expect(signals).toHaveLength(1);
      expect(signals[0]).toMatchObject({
        scoreName: "KOOS",
        kind: "baseline_regression",
        delta: 15,
      });
    });

    it("does not double-fire when the latest step already triggers a per-step regression", () => {
      // The first → last delta is also "worse than baseline", but the
      // per-step regression already covers it so we suppress the
      // baseline chip to avoid two red notes for one event.
      const signals = computeOutcomeTrendSignals([
        score({ id: 1, scoreDate: "2026-03-01", scoreName: "NPRS", rawScore: "2" }),
        score({ id: 2, scoreDate: "2026-03-15", scoreName: "NPRS", rawScore: "5" }),
      ]);
      expect(signals).toHaveLength(1);
      expect(signals[0].kind).toBe("regressed");
    });

    it("does not flag baseline regression when the latest reading is at or better than baseline", () => {
      const signals = computeOutcomeTrendSignals([
        score({ id: 1, scoreDate: "2026-02-01", scoreName: "NPRS", rawScore: "6" }),
        score({ id: 2, scoreDate: "2026-02-15", scoreName: "NPRS", rawScore: "5" }),
        score({ id: 3, scoreDate: "2026-03-01", scoreName: "NPRS", rawScore: "4" }),
        score({ id: 4, scoreDate: "2026-03-15", scoreName: "NPRS", rawScore: "3" }),
      ]);
      expect(signals).toEqual([]);
    });

    it("can co-exist with a plateau chip when readings have stalled above baseline", () => {
      // First reading is the baseline (NPRS=2). Subsequent readings
      // plateau at NPRS=5, which is both stalled AND worse than the
      // patient started — admins should see both notes.
      const signals = computeOutcomeTrendSignals([
        score({ id: 1, scoreDate: "2026-02-01", scoreName: "NPRS", rawScore: "2" }),
        score({ id: 2, scoreDate: "2026-02-15", scoreName: "NPRS", rawScore: "5" }),
        score({ id: 3, scoreDate: "2026-03-01", scoreName: "NPRS", rawScore: "5" }),
        score({ id: 4, scoreDate: "2026-03-15", scoreName: "NPRS", rawScore: "5" }),
      ]);
      const kinds = signals.map((s) => s.kind).sort();
      expect(kinds).toEqual(["baseline_regression", "plateau"]);
    });

    it("prefers the backend-provided changeFromBaseline when it disagrees with the earliest reading", () => {
      // The earliest reading in this slice is ODI=20 (a follow-up),
      // but the backend says the patient's true baseline was 10 — so
      // changeFromBaseline=12 should drive the signal, not the slice's
      // first row. Per-step delta of 2 stays under ODI's MCID of 10.
      const signals = computeOutcomeTrendSignals([
        score({
          id: 1,
          scoreDate: "2026-03-01",
          scoreName: "ODI",
          rawScore: "20",
          maxScore: "100",
          changeFromBaseline: "10",
        }),
        score({
          id: 2,
          scoreDate: "2026-03-15",
          scoreName: "ODI",
          rawScore: "22",
          maxScore: "100",
          changeFromBaseline: "12",
        }),
      ]);
      expect(signals).toHaveLength(1);
      expect(signals[0]).toMatchObject({
        kind: "baseline_regression",
        delta: 12,
        thresholdSource: "mcid",
        message: "ODI is 12 worse than baseline (MCID 10)",
      });
    });
  });
});

// Task #1161 — the chip's "meaningful change" threshold and the
// backend-stamped `mcidAchieved` flag must read the *same* per-
// instrument MCID, so they can never contradict each other on a
// borderline reading. Both pull from the shared `SCORE_MCIDS` table.
describe("MCID agreement between the trend chip and mcidAchieved", () => {
  it("uses the same shared MCID table the backend flag is derived from", () => {
    // The chip re-exports the shared table; computeMcidAchieved (the
    // backend producer of the column) reads it too. Spot-check a value.
    expect(SCORE_MCIDS.NPRS).toBe(2);
  });

  it("agrees on a borderline NPRS reading (lower-better)", () => {
    const mcid = SCORE_MCIDS.NPRS!;
    expect(mcid).toBe(2);

    // Exactly at the threshold: an improvement of `mcid` clears the
    // flag, and the mirror-image worsening lights up the chip.
    expect(computeMcidAchieved("NPRS", 6, 6 - mcid)).toBe(true);
    const worsened = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "4" }),
      score({
        id: 2,
        scoreDate: "2026-04-15",
        scoreName: "NPRS",
        rawScore: String(4 + mcid),
      }),
    ]);
    expect(worsened).toHaveLength(1);
    expect(worsened[0].kind).toBe("regressed");

    // Just under the threshold: neither surface fires.
    expect(computeMcidAchieved("NPRS", 6, 6 - (mcid - 0.1))).toBe(false);
    const subThreshold = computeOutcomeTrendSignals([
      score({ id: 1, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "4" }),
      score({
        id: 2,
        scoreDate: "2026-04-15",
        scoreName: "NPRS",
        rawScore: String(4 + (mcid - 0.1)),
      }),
    ]);
    expect(subThreshold).toEqual([]);
  });

  it("agrees on a borderline KOOS reading (higher-better)", () => {
    const mcid = SCORE_MCIDS.KOOS!;
    expect(mcid).toBe(10);

    // Improvement of exactly `mcid` clears the flag; a drop of the
    // same magnitude trips the regression chip.
    expect(computeMcidAchieved("KOOS", 50, 50 + mcid)).toBe(true);
    const worsened = computeOutcomeTrendSignals([
      score({
        id: 1,
        scoreDate: "2026-04-01",
        scoreName: "KOOS",
        rawScore: "60",
        maxScore: "100",
      }),
      score({
        id: 2,
        scoreDate: "2026-04-15",
        scoreName: "KOOS",
        rawScore: String(60 - mcid),
        maxScore: "100",
      }),
    ]);
    expect(worsened).toHaveLength(1);
    expect(worsened[0].kind).toBe("regressed");

    expect(computeMcidAchieved("KOOS", 50, 50 + (mcid - 0.1))).toBe(false);
  });
});

describe("<OutcomeTrendSignals />", () => {
  it("renders nothing when there are no actionable signals", () => {
    const { container } = render(
      <OutcomeTrendSignals
        scores={[
          score({ id: 1, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "5" }),
        ]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the regression note next to the chart when the latest reading worsens", () => {
    render(
      <OutcomeTrendSignals
        scores={[
          score({ id: 1, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "3" }),
          score({ id: 2, scoreDate: "2026-04-15", scoreName: "NPRS", rawScore: "5" }),
        ]}
      />,
    );
    expect(screen.getByTestId("outcome-trend-signals")).toBeInTheDocument();
    const note = screen.getByTestId("outcome-trend-signal-regressed-NPRS");
    expect(note.textContent).toContain("NPRS worsened by 2 since last reading");
  });

  it("shows a plateau note when an instrument has stalled across three readings", () => {
    render(
      <OutcomeTrendSignals
        scores={[
          score({ id: 1, scoreDate: "2026-03-15", scoreName: "NPRS", rawScore: "5" }),
          score({ id: 2, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "5" }),
          score({ id: 3, scoreDate: "2026-04-15", scoreName: "NPRS", rawScore: "5" }),
        ]}
      />,
    );
    const note = screen.getByTestId("outcome-trend-signal-plateau-NPRS");
    expect(note.textContent).toContain("plateaued");
    expect(note.textContent).toContain("last 3 readings");
  });

  it("renders the baseline-regression note in its own amber-red tone", () => {
    render(
      <OutcomeTrendSignals
        scores={[
          score({
            id: 1,
            scoreDate: "2026-02-01",
            scoreName: "ODI",
            rawScore: "10",
            maxScore: "100",
          }),
          score({
            id: 2,
            scoreDate: "2026-02-15",
            scoreName: "ODI",
            rawScore: "12",
            maxScore: "100",
          }),
          score({
            id: 3,
            scoreDate: "2026-03-01",
            scoreName: "ODI",
            rawScore: "14",
            maxScore: "100",
          }),
          score({
            id: 4,
            scoreDate: "2026-03-15",
            scoreName: "ODI",
            rawScore: "22",
            maxScore: "100",
          }),
        ]}
      />,
    );
    const note = screen.getByTestId(
      "outcome-trend-signal-baseline_regression-ODI",
    );
    expect(note.textContent).toContain("ODI is 12 worse than baseline");
    // Distinct tone vs. red `regressed` and amber `plateau` chips.
    expect(note.className).toContain("orange");
  });

  it("tags an MCID-backed chip with an MCID basis badge naming the value", () => {
    render(
      <OutcomeTrendSignals
        scores={[
          score({ id: 1, scoreDate: "2026-04-01", scoreName: "NPRS", rawScore: "3" }),
          score({ id: 2, scoreDate: "2026-04-15", scoreName: "NPRS", rawScore: "5" }),
        ]}
      />,
    );
    const badge = screen.getByTestId("outcome-trend-signal-basis-mcid-NPRS");
    expect(badge.textContent).toBe("MCID");
    expect(badge.getAttribute("title")).toContain("published MCID of 2");
    // The chip text itself also names the threshold.
    const note = screen.getByTestId("outcome-trend-signal-regressed-NPRS");
    expect(note.textContent).toContain("(MCID 2)");
  });

  it("tags a WOMAC chip with an MCID basis badge naming its published value", () => {
    render(
      <OutcomeTrendSignals
        scores={[
          score({
            id: 1,
            scoreDate: "2026-04-01",
            scoreName: "WOMAC",
            rawScore: "20",
            maxScore: "96",
          }),
          score({
            id: 2,
            scoreDate: "2026-04-15",
            scoreName: "WOMAC",
            rawScore: "30",
            maxScore: "96",
          }),
        ]}
      />,
    );
    const badge = screen.getByTestId("outcome-trend-signal-basis-mcid-WOMAC");
    expect(badge.textContent).toBe("MCID");
    expect(badge.getAttribute("title")).toContain("published MCID of 9.1");
    const note = screen.getByTestId("outcome-trend-signal-regressed-WOMAC");
    expect(note.textContent).toContain("(MCID 9.1)");
  });
});
