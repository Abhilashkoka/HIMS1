import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

// Task #1101 — focused unit tests for the ROM widget the Initial
// Assessment page stubs. We mock the shadcn Select wrapper (which
// is a Radix primitive that misbehaves in jsdom) with a native
// <select> so we can drive end-feel changes via fireEvent.change.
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
  RomMeasurementTable,
  getDefaultRomEntries,
  type RomEntry,
} from "../RomMeasurementTable";

afterEach(() => {
  cleanup();
});

function makeRows(): RomEntry[] {
  return [
    {
      joint: "Shoulder",
      plane: "Flexion",
      activeRom: null,
      passiveRom: null,
      endFeel: "none",
      painOnMovement: false,
    },
    {
      joint: "Shoulder",
      plane: "Abduction",
      activeRom: 90,
      passiveRom: null,
      endFeel: "none",
      painOnMovement: false,
    },
  ];
}

describe("Task #1101: getDefaultRomEntries()", () => {
  it("returns one row per default joint/plane with empty measurement defaults", () => {
    const defaults = getDefaultRomEntries();
    expect(defaults.length).toBeGreaterThan(20);
    for (const row of defaults) {
      expect(row.activeRom).toBeNull();
      expect(row.passiveRom).toBeNull();
      expect(row.endFeel).toBe("none");
      expect(row.painOnMovement).toBe(false);
      expect(typeof row.joint).toBe("string");
      expect(typeof row.plane).toBe("string");
    }
    // Spot-check one well-known default.
    const cervFlex = defaults.find(
      (r) => r.joint === "Cervical" && r.plane === "Flexion",
    );
    expect(cervFlex).toBeTruthy();
  });
});

describe("Task #1101: <RomMeasurementTable />", () => {
  it("editing the active ROM input emits the row patched with the new number", () => {
    const onChange = vi.fn();
    render(<RomMeasurementTable value={makeRows()} onChange={onChange} />);

    fireEvent.change(screen.getByTestId("rom-active-0"), { target: { value: "120" } });

    const next = onChange.mock.calls[0][0] as RomEntry[];
    expect(next).toHaveLength(2);
    expect(next[0].activeRom).toBe(120);
    // Other row is left intact.
    expect(next[1]).toEqual(makeRows()[1]);
  });

  it("clamps active ROM to the 0–180 range and rounds non-integers", () => {
    const onChange = vi.fn();
    render(<RomMeasurementTable value={makeRows()} onChange={onChange} />);

    fireEvent.change(screen.getByTestId("rom-active-0"), { target: { value: "999" } });
    expect((onChange.mock.calls[0][0] as RomEntry[])[0].activeRom).toBe(180);

    fireEvent.change(screen.getByTestId("rom-active-0"), { target: { value: "-30" } });
    expect((onChange.mock.calls[1][0] as RomEntry[])[0].activeRom).toBe(0);

    fireEvent.change(screen.getByTestId("rom-active-0"), { target: { value: "45.7" } });
    expect((onChange.mock.calls[2][0] as RomEntry[])[0].activeRom).toBe(46);
  });

  it("clearing the input emits null (not 0) for that row's activeRom", () => {
    const onChange = vi.fn();
    const rows = makeRows();
    rows[0].activeRom = 90;
    render(<RomMeasurementTable value={rows} onChange={onChange} />);

    fireEvent.change(screen.getByTestId("rom-active-0"), { target: { value: "" } });

    expect((onChange.mock.calls[0][0] as RomEntry[])[0].activeRom).toBeNull();
  });

  it("changing passive ROM independently updates passiveRom while activeRom stays put", () => {
    const onChange = vi.fn();
    render(<RomMeasurementTable value={makeRows()} onChange={onChange} />);

    fireEvent.change(screen.getByTestId("rom-passive-1"), { target: { value: "100" } });

    const next = onChange.mock.calls[0][0] as RomEntry[];
    expect(next[1].passiveRom).toBe(100);
    expect(next[1].activeRom).toBe(90);
  });

  it("toggling the pain checkbox emits painOnMovement=true on that row only", () => {
    const onChange = vi.fn();
    render(<RomMeasurementTable value={makeRows()} onChange={onChange} />);

    fireEvent.click(screen.getByTestId("rom-pain-1"));

    const next = onChange.mock.calls[0][0] as RomEntry[];
    expect(next[1].painOnMovement).toBe(true);
    expect(next[0].painOnMovement).toBe(false);
  });

  it("changing the end-feel select emits the new endFeel string", () => {
    const onChange = vi.fn();
    render(<RomMeasurementTable value={makeRows()} onChange={onChange} />);

    fireEvent.change(screen.getByTestId("rom-endfeel-0"), {
      target: { value: "firm" },
    });

    const next = onChange.mock.calls[0][0] as RomEntry[];
    expect(next[0].endFeel).toBe("firm");
  });

  it("readOnly mode renders cell values without inputs and never calls onChange", () => {
    const onChange = vi.fn();
    const rows = makeRows();
    rows[0].activeRom = 75;
    rows[0].painOnMovement = true;
    render(<RomMeasurementTable value={rows} onChange={onChange} readOnly />);

    expect(screen.queryByTestId("rom-active-0")).toBeNull();
    expect(screen.queryByTestId("rom-pain-0")).toBeNull();
    expect(screen.queryByTestId("mock-select")).toBeNull();

    // The numeric value still shows in read-only display.
    expect(screen.getByText("75")).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("repeats the joint label only on the first row of each joint group", () => {
    const onChange = vi.fn();
    render(<RomMeasurementTable value={makeRows()} onChange={onChange} />);

    const row0 = screen.getByTestId("rom-row-0");
    const row1 = screen.getByTestId("rom-row-1");
    expect(row0.textContent).toContain("Shoulder");
    // The joint cell on the second row of the same joint is empty.
    const jointCellRow1 = row1.querySelectorAll("td")[0];
    expect(jointCellRow1.textContent).toBe("");
  });
});
