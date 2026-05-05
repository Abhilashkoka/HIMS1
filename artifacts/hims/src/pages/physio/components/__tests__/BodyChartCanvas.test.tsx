import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";

// Task #1101 — focused unit tests for the form widgets the
// Initial Assessment page stubs out. Each test exercises a single
// widget's input logic and the shape of the data it emits via
// onChange so a regression in any of them is caught even though
// the page-level test mocks the widgets out entirely.

import { BodyChartCanvas, type PainMarker } from "../BodyChartCanvas";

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
      { id: "m1", x: 10, y: 10, view: "front", painType: "dull" },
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
      { id: "m1", x: 10, y: 10, view: "front", painType: "sharp" },
    ];
    render(<BodyChartCanvas value={existing} onChange={onChange} />);

    fireEvent.click(screen.getByTestId("body-chart-clear"));

    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("removing a marker chip emits the array without that marker", () => {
    const onChange = vi.fn();
    const existing: PainMarker[] = [
      { id: "keep", x: 10, y: 10, view: "front", painType: "sharp" },
      { id: "drop", x: 20, y: 20, view: "back", painType: "dull" },
    ];
    const { container } = render(
      <BodyChartCanvas value={existing} onChange={onChange} />,
    );

    // The chip row exposes a Trash2 button per marker. There are also
    // two svg <g> markers on the body diagrams, so target the chips.
    const chipButtons = container.querySelectorAll('span[class*="rounded-full"] button');
    expect(chipButtons.length).toBe(2);
    fireEvent.click(chipButtons[1]);

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as PainMarker[];
    expect(next).toHaveLength(1);
    expect(next[0].id).toBe("keep");
  });

  it("readOnly hides pain-type pickers and ignores SVG clicks", () => {
    const onChange = vi.fn();
    const existing: PainMarker[] = [
      { id: "m1", x: 50, y: 50, view: "front", painType: "aching" },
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

  it("renders a chip per marker showing pain type, view, and coords", () => {
    const onChange = vi.fn();
    const existing: PainMarker[] = [
      { id: "m1", x: 12, y: 34, view: "back", painType: "numbness" },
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
  });
});
