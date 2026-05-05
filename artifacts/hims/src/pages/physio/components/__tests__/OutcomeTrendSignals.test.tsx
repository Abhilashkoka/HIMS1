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
} from "../OutcomeTrendSignals";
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
      message: "NPRS worsened by 2 since last reading",
    });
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
});
