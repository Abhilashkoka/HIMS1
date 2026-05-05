import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";

// Task #1101 — focused unit tests for the outcome-score widget the
// Initial Assessment page stubs. The shadcn Select wrapper is mocked
// to a native <select> so the "Add outcome tool" picker can be
// driven via fireEvent.change.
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
        <option value="" disabled hidden>
          placeholder
        </option>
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

import { OutcomeScoreForm, type OutcomeScoreEntry } from "../OutcomeScoreForm";
import type { OutcomeScoreName } from "@/lib/physio-api";

afterEach(() => {
  cleanup();
});

function pickTool(toolName: OutcomeScoreName) {
  fireEvent.change(screen.getByTestId("outcome-add-tool"), {
    target: { value: toolName },
  });
  fireEvent.click(screen.getByTestId("outcome-add-btn"));
}

describe("Task #1101: <OutcomeScoreForm /> — adding an instrument", () => {
  it("emits an entry with the tool's default max and a null raw score", () => {
    const onChange = vi.fn();
    render(<OutcomeScoreForm value={[]} onChange={onChange} />);

    pickTool("DASH");

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as OutcomeScoreEntry[];
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({
      scoreName: "DASH",
      rawScore: null,
      maxScore: 100,
      percentageScore: null,
      severity: "",
    });
    // DASH is not a questionnaire; itemResponses should be undefined.
    expect(next[0].itemResponses).toBeUndefined();
  });

  it("for a questionnaire-backed tool (NDI), seeds an itemResponses array of -1s", () => {
    const onChange = vi.fn();
    render(<OutcomeScoreForm value={[]} onChange={onChange} />);

    pickTool("NDI");

    const next = onChange.mock.calls[0][0] as OutcomeScoreEntry[];
    expect(next[0].scoreName).toBe("NDI");
    expect(next[0].maxScore).toBe(50);
    expect(Array.isArray(next[0].itemResponses)).toBe(true);
    expect(next[0].itemResponses!.length).toBeGreaterThan(0);
    for (const r of next[0].itemResponses!) expect(r).toBe(-1);
  });
});

describe("Task #1101: <OutcomeScoreForm /> — manual raw-score entry", () => {
  it("typing a raw score recomputes percentage and severity", () => {
    const onChange = vi.fn();
    const entry: OutcomeScoreEntry = {
      scoreName: "DASH",
      rawScore: null,
      maxScore: 100,
      percentageScore: null,
      severity: "",
    };
    render(<OutcomeScoreForm value={[entry]} onChange={onChange} />);

    fireEvent.change(screen.getByTestId("outcome-raw-0"), { target: { value: "70" } });

    const next = onChange.mock.calls[0][0] as OutcomeScoreEntry[];
    expect(next[0].rawScore).toBe(70);
    expect(next[0].percentageScore).toBe(70);
    // DASH severity at 70% is "Severe".
    expect(next[0].severity).toBe("Severe");
  });

  it("clearing the raw score emits null with no percentage and no severity", () => {
    const onChange = vi.fn();
    const entry: OutcomeScoreEntry = {
      scoreName: "DASH",
      rawScore: 40,
      maxScore: 100,
      percentageScore: 40,
      severity: "Mild",
    };
    render(<OutcomeScoreForm value={[entry]} onChange={onChange} />);

    fireEvent.change(screen.getByTestId("outcome-raw-0"), { target: { value: "" } });

    const next = onChange.mock.calls[0][0] as OutcomeScoreEntry[];
    expect(next[0].rawScore).toBeNull();
    expect(next[0].percentageScore).toBeNull();
    expect(next[0].severity).toBe("");
  });
});

describe("Task #1101: <OutcomeScoreForm /> — NPRS slider", () => {
  it("clicking a 0–10 button emits rawScore + percentage + severity", () => {
    const onChange = vi.fn();
    const entry: OutcomeScoreEntry = {
      scoreName: "NPRS",
      rawScore: null,
      maxScore: 10,
      percentageScore: null,
      severity: "",
    };
    const { container } = render(<OutcomeScoreForm value={[entry]} onChange={onChange} />);

    const slider = container.querySelector('[data-testid="nprs-slider"]')!;
    const buttons = within(slider as HTMLElement).getAllByRole("button");
    fireEvent.click(buttons[8]); // score = 8 → severe

    const next = onChange.mock.calls[0][0] as OutcomeScoreEntry[];
    expect(next[0].rawScore).toBe(8);
    expect(next[0].percentageScore).toBe(80);
    expect(next[0].severity).toBe("Severe");
  });
});

describe("Task #1101: <OutcomeScoreForm /> — questionnaire flow", () => {
  it("answering an NDI question fills itemResponses and totals the raw score", () => {
    const onChange = vi.fn();
    const entry: OutcomeScoreEntry = {
      scoreName: "NDI",
      rawScore: null,
      maxScore: 50,
      percentageScore: null,
      severity: "",
      itemResponses: new Array(10).fill(-1),
    };
    render(<OutcomeScoreForm value={[entry]} onChange={onChange} />);

    // Pick the option labelled "[3]" on the first NDI question.
    const radios = screen.getAllByRole("radio");
    // 10 questions × 6 options = 60 radios; the first 6 belong to Q1.
    // index 3 = the option valued [3].
    fireEvent.click(radios[3]);

    const next = onChange.mock.calls[0][0] as OutcomeScoreEntry[];
    expect(next[0].itemResponses![0]).toBe(3);
    expect(next[0].rawScore).toBe(3);
    expect(next[0].percentageScore).toBe(6); // 3/50 = 6%
    // 6% on NDI maps to "Minimal" severity.
    expect(next[0].severity).toBe("Minimal");
  });
});

describe("Task #1101: <OutcomeScoreForm /> — entry management", () => {
  it("clicking 'Remove' on an entry emits the array without that entry", () => {
    const onChange = vi.fn();
    const value: OutcomeScoreEntry[] = [
      { scoreName: "DASH", rawScore: null, maxScore: 100, percentageScore: null, severity: "" },
      { scoreName: "OKS", rawScore: null, maxScore: 48, percentageScore: null, severity: "" },
    ];
    render(<OutcomeScoreForm value={value} onChange={onChange} />);

    fireEvent.click(screen.getByTestId("outcome-remove-0"));

    expect(onChange).toHaveBeenCalledWith([value[1]]);
  });
});

describe("Task #1101: <OutcomeScoreForm /> — enabledInstruments scoping", () => {
  it("limits the picker to the enabled set when provided", () => {
    const onChange = vi.fn();
    const enabled = new Set<OutcomeScoreName>(["DASH", "NDI"]);
    render(
      <OutcomeScoreForm value={[]} onChange={onChange} enabledInstruments={enabled} />,
    );

    const picker = screen.getByTestId("outcome-add-tool");
    const optionValues = Array.from(picker.querySelectorAll("option"))
      .map((o) => (o as HTMLOptionElement).value)
      .filter((v) => v !== "");
    expect(new Set(optionValues)).toEqual(new Set(["DASH", "NDI"]));
  });

  it("shows the empty-state hint when enabledInstruments is empty and no entries exist", () => {
    const onChange = vi.fn();
    render(
      <OutcomeScoreForm
        value={[]}
        onChange={onChange}
        enabledInstruments={new Set<OutcomeScoreName>()}
      />,
    );

    expect(screen.getByTestId("outcome-no-enabled-instruments")).toBeInTheDocument();
    // No picker rendered when no tools are available.
    expect(screen.queryByTestId("outcome-add-tool")).toBeNull();
  });

  it("readOnly hides the Remove button and the Add picker", () => {
    const onChange = vi.fn();
    const value: OutcomeScoreEntry[] = [
      { scoreName: "DASH", rawScore: 30, maxScore: 100, percentageScore: 30, severity: "Mild" },
    ];
    render(<OutcomeScoreForm value={value} onChange={onChange} readOnly />);

    expect(screen.queryByTestId("outcome-remove-0")).toBeNull();
    expect(screen.queryByTestId("outcome-add-tool")).toBeNull();
    expect(screen.queryByTestId("outcome-add-btn")).toBeNull();
  });
});
