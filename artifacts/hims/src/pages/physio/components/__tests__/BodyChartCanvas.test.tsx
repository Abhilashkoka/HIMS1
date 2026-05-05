import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";

// Task #1101 — focused unit tests for the form widgets the
// Initial Assessment page stubs out. Each test exercises a single
// widget's input logic and the shape of the data it emits via
// onChange so a regression in any of them is caught even though
// the page-level test mocks the widgets out entirely.
//
// Task #1189 extended this widget with an explicit body-side label
// (left / right / midline) on each marker, derived from the click
// location and overridable from the chip row.

import {
  BodyChartCanvas,
  deriveSideFromX,
  summarizeMarkerSides,
  type PainMarker,
} from "../BodyChartCanvas";

const ORIGINAL_GBCR = Element.prototype.getBoundingClientRect;

beforeEach(() => {
  // jsdom returns a zero-width rect by default which would make the
  // SVG-coord conversion divide by zero. Pin the SVG to a realistic
  // 200x220 viewport so x/y math is deterministic.
  Element.prototype.getBoundingClientRect = vi.fn(() => ({
    width: 200,
    height: 220,
    top: 0,
    left: 0,
    right: 200,
    bottom: 220,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })) as typeof Element.prototype.getBoundingClientRect;
});

afterEach(() => {
  cleanup();
  Element.prototype.getBoundingClientRect = ORIGINAL_GBCR;
});

describe("Task #1101: <BodyChartCanvas />", () => {
  it("clicking the front SVG emits a marker with the active pain type and view='front'", () => {
    const onChange = vi.fn();
    render(<BodyChartCanvas value={[]} onChange={onChange} />);

    fireEvent.click(screen.getByTestId("body-chart-svg-front"), {
      clientX: 50,
      clientY: 100,
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as PainMarker[];
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({
      view: "front",
      painType: "sharp", // default selection
      x: Math.round(50 * (250 / 200)),
      y: Math.round(100 * (220 / 220)),
    });
    expect(typeof next[0].id).toBe("string");
    expect(next[0].id.length).toBeGreaterThan(0);
  });

  it("switching to a different pain type before clicking flows through to the new marker", () => {
    const onChange = vi.fn();
    render(<BodyChartCanvas value={[]} onChange={onChange} />);

    fireEvent.click(screen.getByTestId("body-chart-pain-type-burning"));
    fireEvent.click(screen.getByTestId("body-chart-svg-back"), {
      clientX: 80,
      clientY: 60,
    });

    const next = onChange.mock.calls[0][0] as PainMarker[];
    expect(next[0].painType).toBe("burning");
    expect(next[0].view).toBe("back");
  });

  it("appends to the existing markers rather than replacing them", () => {
    const onChange = vi.fn();
    const existing: PainMarker[] = [
      { id: "m1", x: 10, y: 10, view: "front", painType: "dull", side: "right" },
    ];
    render(<BodyChartCanvas value={existing} onChange={onChange} />);

    fireEvent.click(screen.getByTestId("body-chart-svg-front"), {
      clientX: 30,
      clientY: 30,
    });

    const next = onChange.mock.calls[0][0] as PainMarker[];
    expect(next).toHaveLength(2);
    expect(next[0]).toEqual(existing[0]);
    expect(next[1].painType).toBe("sharp");
  });

  it("'Clear all' emits an empty array", () => {
    const onChange = vi.fn();
    const existing: PainMarker[] = [
      { id: "m1", x: 10, y: 10, view: "front", painType: "sharp", side: "right" },
    ];
    render(<BodyChartCanvas value={existing} onChange={onChange} />);

    fireEvent.click(screen.getByTestId("body-chart-clear"));

    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("removing a marker chip emits the array without that marker", () => {
    const onChange = vi.fn();
    const existing: PainMarker[] = [
      { id: "keep", x: 10, y: 10, view: "front", painType: "sharp", side: "right" },
      { id: "drop", x: 20, y: 20, view: "back", painType: "dull", side: "left" },
    ];
    const { container } = render(
      <BodyChartCanvas value={existing} onChange={onChange} />,
    );

    // The chip row exposes a Trash2 button per marker. The side-toggle
    // button also lives inside each chip span, so target the trailing
    // (Trash) button of each chip explicitly.
    const dropChip = container.querySelector(
      '[data-testid="body-chart-chip-drop"]',
    );
    expect(dropChip).not.toBeNull();
    const buttons = dropChip!.querySelectorAll("button");
    fireEvent.click(buttons[buttons.length - 1]);

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as PainMarker[];
    expect(next).toHaveLength(1);
    expect(next[0].id).toBe("keep");
  });

  it("readOnly hides pain-type pickers and ignores SVG clicks", () => {
    const onChange = vi.fn();
    const existing: PainMarker[] = [
      { id: "m1", x: 50, y: 50, view: "front", painType: "aching", side: "right" },
    ];
    render(<BodyChartCanvas value={existing} onChange={onChange} readOnly />);

    expect(screen.queryByTestId("body-chart-pain-type-sharp")).toBeNull();
    expect(screen.queryByTestId("body-chart-clear")).toBeNull();

    fireEvent.click(screen.getByTestId("body-chart-svg-front"), {
      clientX: 10,
      clientY: 10,
    });

    expect(onChange).not.toHaveBeenCalled();
  });

  // Task #1190 regression — Task #1136 fixed a bug where the back diagram
  // was a byte-for-byte copy of the front. Lock in that the two views
  // render structurally different SVG content so the bug can't silently
  // come back.
  it("renders a structurally different back diagram from the front", () => {
    render(<BodyChartCanvas value={[]} onChange={vi.fn()} />);

    const frontSvg = screen.getByTestId("body-chart-svg-front");
    const backSvg = screen.getByTestId("body-chart-svg-back");

    const frontPathDs = Array.from(frontSvg.querySelectorAll("path")).map(
      (p) => p.getAttribute("d"),
    );
    const backPathDs = Array.from(backSvg.querySelectorAll("path")).map(
      (p) => p.getAttribute("d"),
    );

    // Both views should actually have body-silhouette paths.
    expect(frontPathDs.length).toBeGreaterThan(0);
    expect(backPathDs.length).toBeGreaterThan(0);

    // The back must not be a byte-for-byte copy of the front.
    expect(backPathDs).not.toEqual(frontPathDs);
    expect(backSvg.innerHTML).not.toBe(frontSvg.innerHTML);

    // Back-only anatomy (spine / scapulae / iliac crest) should be on
    // the back view and absent from the front view.
    expect(
      within(backSvg).getByTestId("body-chart-back-anatomy"),
    ).toBeTruthy();
    expect(
      within(frontSvg).queryByTestId("body-chart-back-anatomy"),
    ).toBeNull();
  });

  it("renders a chip per marker showing pain type, view, side, and coords", () => {
    const onChange = vi.fn();
    const existing: PainMarker[] = [
      { id: "m1", x: 12, y: 34, view: "back", painType: "numbness", side: "left" },
    ];
    const { container } = render(
      <BodyChartCanvas value={existing} onChange={onChange} readOnly />,
    );

    // The marker chips live in the trailing flex-wrap row; pick the
    // single chip span (avoids matching the SVG <title> tooltip).
    const chips = container.querySelectorAll('div.flex-wrap > span');
    expect(chips).toHaveLength(1);
    expect(chips[0].textContent).toMatch(/Numbness/i);
    expect(chips[0].textContent).toMatch(/back/i);
    expect(chips[0].textContent).toContain("12,34");
    expect(chips[0].textContent).toContain("[L]");
  });
});

describe("Task #1189: body-side labelling", () => {
  describe("deriveSideFromX()", () => {
    it("front view: viewer-right is the patient's LEFT (anatomical mirroring)", () => {
      // x > 125 on the front diagram is on the viewer's right, which is
      // the patient's left.
      expect(deriveSideFromX(180, "front")).toBe("left");
    });

    it("front view: viewer-left is the patient's RIGHT", () => {
      expect(deriveSideFromX(60, "front")).toBe("right");
    });

    it("back view: viewer-left is the patient's LEFT (no mirroring)", () => {
      expect(deriveSideFromX(60, "back")).toBe("left");
    });

    it("back view: viewer-right is the patient's RIGHT", () => {
      expect(deriveSideFromX(180, "back")).toBe("right");
    });

    it("clicks within tolerance of x=125 are treated as midline on either view", () => {
      expect(deriveSideFromX(125, "front")).toBe("midline");
      expect(deriveSideFromX(127, "back")).toBe("midline");
      expect(deriveSideFromX(120, "front")).toBe("midline");
    });
  });

  it("clicking the front SVG attaches a derived side to the new marker", () => {
    const onChange = vi.fn();
    render(<BodyChartCanvas value={[]} onChange={onChange} />);

    // clientX 30 on a 200-wide rect → SVG x = round(30 * 250/200) = 38,
    // which is well left of 125 → patient's RIGHT on the front view.
    fireEvent.click(screen.getByTestId("body-chart-svg-front"), {
      clientX: 30,
      clientY: 80,
    });

    const next = onChange.mock.calls[0][0] as PainMarker[];
    expect(next[0].side).toBe("right");
  });

  it("clicking near the centerline produces a midline marker", () => {
    const onChange = vi.fn();
    render(<BodyChartCanvas value={[]} onChange={onChange} />);

    // clientX 100 on a 200-wide rect → SVG x = round(100 * 250/200) = 125.
    fireEvent.click(screen.getByTestId("body-chart-svg-front"), {
      clientX: 100,
      clientY: 80,
    });

    const next = onChange.mock.calls[0][0] as PainMarker[];
    expect(next[0].side).toBe("midline");
  });

  it("clicking the side button on a chip cycles left → right → midline → left", () => {
    const onChange = vi.fn();
    let value: PainMarker[] = [
      { id: "m1", x: 60, y: 60, view: "back", painType: "sharp", side: "left" },
    ];
    const { rerender } = render(
      <BodyChartCanvas
        value={value}
        onChange={(next) => {
          value = next;
          onChange(next);
        }}
      />,
    );

    const click = () => {
      fireEvent.click(screen.getByTestId("body-chart-chip-side-m1"));
      rerender(
        <BodyChartCanvas
          value={value}
          onChange={(next) => {
            value = next;
            onChange(next);
          }}
        />,
      );
    };

    click();
    expect(value[0].side).toBe("right");
    click();
    expect(value[0].side).toBe("midline");
    click();
    expect(value[0].side).toBe("left");
  });

  it("readOnly chips show the side as plain text, not as a button", () => {
    const existing: PainMarker[] = [
      { id: "ro", x: 60, y: 60, view: "front", painType: "dull", side: "midline" },
    ];
    render(<BodyChartCanvas value={existing} onChange={vi.fn()} readOnly />);

    const sideEl = screen.getByTestId("body-chart-chip-side-ro");
    expect(sideEl.tagName.toLowerCase()).toBe("span");
    expect(sideEl.textContent).toContain("[M]");
  });

  it("legacy markers without a side field render with a midpoint-derived default", () => {
    // Simulates persisted data from before the side field existed —
    // the type cast mirrors what PhysioInitialAssessment does when it
    // hydrates assessment.bodyChartData from the API.
    const legacy = [
      { id: "legacy", x: 180, y: 90, view: "front", painType: "aching" },
    ] as unknown as PainMarker[];

    render(<BodyChartCanvas value={legacy} onChange={vi.fn()} readOnly />);

    // x=180 on the front view is the patient's LEFT.
    const sideEl = screen.getByTestId("body-chart-chip-side-legacy");
    expect(sideEl.textContent).toContain("[L]");
  });

  it("legacy markers without a side field don't crash the editable view either", () => {
    const onChange = vi.fn();
    const legacy = [
      { id: "legacy", x: 60, y: 90, view: "back", painType: "burning" },
    ] as unknown as PainMarker[];

    render(<BodyChartCanvas value={legacy} onChange={onChange} />);

    // The first cycle click should now write an explicit side back to
    // the marker (cycling from the derived "left" → "right").
    fireEvent.click(screen.getByTestId("body-chart-chip-side-legacy"));
    const next = onChange.mock.calls[0][0] as PainMarker[];
    expect(next[0].side).toBe("right");
  });
});

describe("Task #1204: printed laterality summary", () => {
  describe("summarizeMarkerSides()", () => {
    it("returns zeroes for an empty marker list", () => {
      expect(summarizeMarkerSides([])).toEqual({
        left: 0,
        right: 0,
        midline: 0,
      });
    });

    it("tallies markers across all three sides", () => {
      const markers: PainMarker[] = [
        { id: "a", x: 60, y: 60, view: "back", painType: "sharp", side: "left" },
        { id: "b", x: 70, y: 60, view: "back", painType: "dull", side: "left" },
        { id: "c", x: 180, y: 60, view: "back", painType: "aching", side: "right" },
        { id: "d", x: 125, y: 60, view: "front", painType: "burning", side: "midline" },
      ];
      expect(summarizeMarkerSides(markers)).toEqual({
        left: 2,
        right: 1,
        midline: 1,
      });
    });

    it("backfills the side from the coordinate for legacy markers", () => {
      // Legacy persisted marker without a `side` field — the printed
      // summary must still classify it instead of crashing or silently
      // dropping it.
      const legacy = [
        { id: "legacy", x: 180, y: 80, view: "front", painType: "sharp" },
      ] as unknown as PainMarker[];
      // x=180 on the front view is the patient's LEFT.
      expect(summarizeMarkerSides(legacy)).toEqual({
        left: 1,
        right: 0,
        midline: 0,
      });
    });
  });

  it("renders a left / right / midline summary in the printed (readOnly) view", () => {
    const markers: PainMarker[] = [
      { id: "a", x: 60, y: 60, view: "back", painType: "sharp", side: "left" },
      { id: "b", x: 70, y: 60, view: "back", painType: "dull", side: "left" },
      { id: "c", x: 180, y: 60, view: "back", painType: "aching", side: "right" },
      { id: "d", x: 125, y: 60, view: "front", painType: "burning", side: "midline" },
    ];
    render(<BodyChartCanvas value={markers} onChange={vi.fn()} readOnly />);

    const summary = screen.getByTestId("body-chart-side-summary");
    expect(summary.textContent).toMatch(/4 markers/);
    expect(summary.textContent).toContain("2 left");
    expect(summary.textContent).toContain("1 right");
    expect(summary.textContent).toContain("1 midline");
  });

  it("uses the singular 'marker' wording when only one is recorded", () => {
    const markers: PainMarker[] = [
      { id: "only", x: 60, y: 60, view: "back", painType: "sharp", side: "left" },
    ];
    render(<BodyChartCanvas value={markers} onChange={vi.fn()} readOnly />);

    const summary = screen.getByTestId("body-chart-side-summary");
    expect(summary.textContent).toMatch(/^1 marker /);
    expect(summary.textContent).not.toMatch(/markers/);
  });

  it("falls back to a friendly message when there are no markers in the printed view", () => {
    render(<BodyChartCanvas value={[]} onChange={vi.fn()} readOnly />);

    expect(
      screen.getByTestId("body-chart-side-summary").textContent,
    ).toBe("No pain markers recorded");
  });

  it("does not show the laterality summary in the editable view (already has its own footer)", () => {
    const markers: PainMarker[] = [
      { id: "a", x: 60, y: 60, view: "back", painType: "sharp", side: "left" },
    ];
    render(<BodyChartCanvas value={markers} onChange={vi.fn()} />);

    expect(screen.queryByTestId("body-chart-side-summary")).toBeNull();
  });
});
