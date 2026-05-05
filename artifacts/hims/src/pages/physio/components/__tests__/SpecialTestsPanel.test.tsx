import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

// Task #1101 — focused unit tests for the special-tests widget the
// Initial Assessment page stubs. The shadcn Select wrapper is mocked
// to a native <select> so test-result changes can be driven via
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
  SpecialTestsPanel,
  getDefaultSpecialTests,
  type SpecialTestEntry,
} from "../SpecialTestsPanel";

afterEach(() => {
  cleanup();
});

describe("Task #1101: getDefaultSpecialTests()", () => {
  it("returns one entry per region/test pair with default 'not_performed' result and no notes", () => {
    const defaults = getDefaultSpecialTests();
    expect(defaults.length).toBeGreaterThan(20);
    for (const t of defaults) {
      expect(t.result).toBe("not_performed");
      expect(t.notes).toBe("");
      expect(typeof t.region).toBe("string");
      expect(typeof t.testName).toBe("string");
    }
    // Spot-check coverage of a couple of canonical regions.
    const regions = new Set(defaults.map((t) => t.region));
    expect(regions.has("Shoulder")).toBe(true);
    expect(regions.has("Knee")).toBe(true);

    const hawkins = defaults.find((t) => t.testName === "Hawkins-Kennedy");
    expect(hawkins?.region).toBe("Shoulder");
  });
});

describe("Task #1101: <SpecialTestsPanel />", () => {
  it("regions start collapsed; clicking the header expands and reveals tests", () => {
    const onChange = vi.fn();
    render(
      <SpecialTestsPanel value={getDefaultSpecialTests()} onChange={onChange} />,
    );

    // Test rows are not in the DOM until the region is expanded.
    expect(screen.queryByTestId("special-test-0")).toBeNull();

    fireEvent.click(screen.getByTestId("special-tests-region-shoulder"));

    expect(screen.getByTestId("special-test-0")).toBeInTheDocument();
  });

  it("changing the result select emits the entry with the new result", () => {
    const onChange = vi.fn();
    const value = getDefaultSpecialTests();
    render(<SpecialTestsPanel value={value} onChange={onChange} />);

    fireEvent.click(screen.getByTestId("special-tests-region-shoulder"));
    // Result select for the first shoulder test:
    fireEvent.change(screen.getByTestId("special-test-result-0"), {
      target: { value: "positive" },
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as SpecialTestEntry[];
    expect(next[0].result).toBe("positive");
    // Other entries are untouched.
    expect(next[1]).toEqual(value[1]);
  });

  it("typing into the notes textarea emits the entry with updated notes", () => {
    const onChange = vi.fn();
    const value = getDefaultSpecialTests();
    render(<SpecialTestsPanel value={value} onChange={onChange} />);

    fireEvent.click(screen.getByTestId("special-tests-region-shoulder"));
    fireEvent.change(screen.getByTestId("special-test-notes-0"), {
      target: { value: "reproduces pain" },
    });

    const next = onChange.mock.calls[0][0] as SpecialTestEntry[];
    expect(next[0].notes).toBe("reproduces pain");
  });

  it("renders a 'positive' badge on the region header reflecting positive count", () => {
    const onChange = vi.fn();
    const value = getDefaultSpecialTests();
    // Mark the first shoulder test as positive without expanding the panel.
    const firstShoulderIdx = value.findIndex((t) => t.region === "Shoulder");
    value[firstShoulderIdx] = { ...value[firstShoulderIdx], result: "positive" };

    render(<SpecialTestsPanel value={value} onChange={onChange} />);

    const header = screen.getByTestId("special-tests-region-shoulder");
    expect(header.textContent).toContain("1 positive");
  });

  it("highlightedTests adds an 'AI suggested' header chip on matching regions", () => {
    const onChange = vi.fn();
    render(
      <SpecialTestsPanel
        value={getDefaultSpecialTests()}
        onChange={onChange}
        highlightedTests={["Hawkins-Kennedy"]}
      />,
    );

    const header = screen.getByTestId("special-tests-region-shoulder");
    expect(header.textContent).toContain("AI suggested");

    // And on the test row itself once expanded:
    fireEvent.click(header);
    const aiBadges = screen.getAllByText("AI");
    expect(aiBadges.length).toBeGreaterThan(0);
  });

  it("readOnly mode hides the result selects and notes textareas", () => {
    const onChange = vi.fn();
    const value = getDefaultSpecialTests();
    value[0] = { ...value[0], result: "negative", notes: "no symptoms" };
    render(<SpecialTestsPanel value={value} onChange={onChange} readOnly />);

    fireEvent.click(screen.getByTestId(`special-tests-region-${value[0].region.toLowerCase()}`));

    expect(screen.queryByTestId("special-test-result-0")).toBeNull();
    expect(screen.queryByTestId("special-test-notes-0")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});
