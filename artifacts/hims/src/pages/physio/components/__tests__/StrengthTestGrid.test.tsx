import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

// Task #1101 — focused unit tests for the strength-grid widget the
// Initial Assessment page stubs. The shadcn Select wrapper is mocked
// to a native <select> so grade changes can be driven via
// fireEvent.change.
vi.mock("@/components/ui/select", async () => {
  const React = await import("react");
  function SelectTrigger(_: { "data-testid"?: string; children?: React.ReactNode }) {
    return null;
  }
  (SelectTrigger as unknown as { __isTrigger: true }).__isTrigger = true;
  const Select = ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (v: string) => void;
    children: React.ReactNode;
  }) => {
    let testId = "mock-select";
    React.Children.forEach(children, (child) => {
      if (
        React.isValidElement(child) &&
        (child.type as { __isTrigger?: true }).__isTrigger
      ) {
        const tid = (child.props as { "data-testid"?: string })["data-testid"];
        if (tid) testId = tid;
      }
    });
    return (
      <select
        data-testid={testId}
        value={value ?? ""}
        onChange={(e) => onValueChange(e.target.value)}
      >
        {children}
      </select>
    );
  };
  const SelectContent = ({ children }: { children: React.ReactNode }) => <>{children}</>;
  const SelectItem = ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  );
  const SelectValue = () => null;
  return { Select, SelectTrigger, SelectContent, SelectItem, SelectValue };
});

import {
  StrengthTestGrid,
  getDefaultStrengthEntries,
  type StrengthEntry,
} from "../StrengthTestGrid";

afterEach(() => {
  cleanup();
});

function makeRows(): StrengthEntry[] {
  return [
    { muscleGroup: "Deltoid", side: "left", grade: null, painOnTesting: false },
    { muscleGroup: "Deltoid", side: "right", grade: 4, painOnTesting: false },
  ];
}

describe("Task #1101: getDefaultStrengthEntries()", () => {
  it("returns left+right rows for each default muscle group with no grade and no pain", () => {
    const defaults = getDefaultStrengthEntries();
    expect(defaults.length).toBeGreaterThan(10);

    const sides = new Set(defaults.map((d) => d.side));
    expect(sides.has("left")).toBe(true);
    expect(sides.has("right")).toBe(true);

    for (const row of defaults) {
      expect(row.grade).toBeNull();
      expect(row.painOnTesting).toBe(false);
    }

    // Spot-check that paired sides exist for at least one muscle group.
    const deltoidPair = defaults.filter((d) => d.muscleGroup === "Deltoid");
    expect(deltoidPair).toHaveLength(2);
    expect(new Set(deltoidPair.map((d) => d.side))).toEqual(new Set(["left", "right"]));
  });
});

describe("Task #1101: <StrengthTestGrid />", () => {
  it("selecting a numeric grade emits the row with grade as a number", () => {
    const onChange = vi.fn();
    render(<StrengthTestGrid value={makeRows()} onChange={onChange} />);

    fireEvent.change(screen.getByTestId("strength-grade-0"), {
      target: { value: "5" },
    });

    const next = onChange.mock.calls[0][0] as StrengthEntry[];
    expect(next[0].grade).toBe(5);
    expect(typeof next[0].grade).toBe("number");
    // Other row is left intact.
    expect(next[1]).toEqual(makeRows()[1]);
  });

  it("selecting the '—' (none) option clears grade back to null", () => {
    const onChange = vi.fn();
    render(<StrengthTestGrid value={makeRows()} onChange={onChange} />);

    fireEvent.change(screen.getByTestId("strength-grade-1"), {
      target: { value: "none" },
    });

    const next = onChange.mock.calls[0][0] as StrengthEntry[];
    expect(next[1].grade).toBeNull();
  });

  it("toggling the pain checkbox emits painOnTesting=true for that row", () => {
    const onChange = vi.fn();
    render(<StrengthTestGrid value={makeRows()} onChange={onChange} />);

    fireEvent.click(screen.getByTestId("strength-pain-0"));

    const next = onChange.mock.calls[0][0] as StrengthEntry[];
    expect(next[0].painOnTesting).toBe(true);
    expect(next[1].painOnTesting).toBe(false);
  });

  it("renders L / R abbreviations and the muscle-group label only once per group", () => {
    const onChange = vi.fn();
    render(<StrengthTestGrid value={makeRows()} onChange={onChange} />);

    const row0 = screen.getByTestId("strength-row-0");
    const row1 = screen.getByTestId("strength-row-1");
    expect(row0.textContent).toContain("Deltoid");
    expect(row0.textContent).toContain("L");
    expect(row1.textContent).toContain("R");
    expect(row1.querySelectorAll("td")[0].textContent).toBe("");
  });

  it("readOnly mode hides the grade selects and pain checkboxes", () => {
    const onChange = vi.fn();
    render(<StrengthTestGrid value={makeRows()} onChange={onChange} readOnly />);

    expect(screen.queryByTestId("mock-select")).toBeNull();
    expect(screen.queryByTestId("strength-pain-0")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});
