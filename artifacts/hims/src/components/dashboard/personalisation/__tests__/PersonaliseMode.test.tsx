import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("react-grid-layout", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="rgl-mock">{children}</div>
  );
  return { default: Passthrough };
});
vi.mock("react-grid-layout/css/styles.css", () => ({}));

vi.mock("../../WidgetRenderer", () => ({
  default: ({ widget }: any) => (
    <div data-testid={`widget-renderer-${widget.id}`}>{widget.widget_key}</div>
  ),
}));

vi.mock("../PersonaliseToolbar", () => ({
  default: () => <div data-testid="personalise-toolbar" />,
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ accessToken: "test-token" }),
}));

vi.mock("@/lib/authFetch", () => ({
  authFetch: vi.fn(async () => ({
    ok: true,
    json: async () => ({}),
  })),
}));

import PersonaliseMode from "../PersonaliseMode";

const WIDGETS = [
  {
    id: 1,
    widget_key: "kpi_card",
    config: { title: "Revenue" },
    grid_x: 0,
    grid_y: 0,
    grid_w: 4,
    grid_h: 2,
  },
  {
    id: 2,
    widget_key: "chart_bar",
    config: { title: "Sales" },
    grid_x: 4,
    grid_y: 0,
    grid_w: 4,
    grid_h: 2,
  },
];

function renderPersonalise() {
  return render(
    <PersonaliseMode
      dashboard={{ id: 99 }}
      widgets={WIDGETS}
      personalisation={{ layout_overrides: {}, hidden_widget_ids: [] }}
      widgetData={{}}
      onExitPersonalise={vi.fn()}
      containerWidth={1200}
    />,
  );
}

const liveRegion = () =>
  screen.getByTestId("sr-personalise-mode-announcement");

afterEach(cleanup);

describe("PersonaliseMode grip keyboard accessibility", () => {
  it("renders a grip per widget with aria-pressed=false and proper draggable hints", () => {
    renderPersonalise();
    for (const w of WIDGETS) {
      const grip = screen.getByTestId(`drag-handle-personalise-${w.id}`);
      expect(grip).toHaveAttribute("aria-pressed", "false");
      expect(grip).toHaveAttribute("aria-roledescription", "draggable");
      expect(grip.getAttribute("aria-keyshortcuts") || "").toContain("Space");
      expect(grip.getAttribute("aria-keyshortcuts") || "").toContain("Escape");
    }
    expect(liveRegion().textContent).toBe("");
  });

  it("Space pickup sets aria-pressed=true and announces label and position", () => {
    renderPersonalise();
    const grip = screen.getByTestId("drag-handle-personalise-1");
    fireEvent.keyDown(grip, { key: " " });
    expect(grip).toHaveAttribute("aria-pressed", "true");
    expect(liveRegion().textContent).toMatch(/Picked up Revenue/i);
    expect(liveRegion().textContent).toMatch(/column 1, row 1/i);
  });

  it("Arrow keys move the grabbed widget and announce the new column/row", () => {
    renderPersonalise();
    const grip = screen.getByTestId("drag-handle-personalise-1");
    fireEvent.keyDown(grip, { key: " " });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    expect(liveRegion().textContent).toMatch(/Revenue, column 2, row 1/i);
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    expect(liveRegion().textContent).toMatch(/Revenue, column 2, row 2/i);
  });

  it("Space drop clears aria-pressed and announces drop coordinates", () => {
    renderPersonalise();
    const grip = screen.getByTestId("drag-handle-personalise-1");
    fireEvent.keyDown(grip, { key: " " });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    fireEvent.keyDown(grip, { key: " " });
    expect(grip).toHaveAttribute("aria-pressed", "false");
    expect(liveRegion().textContent).toMatch(/Dropped Revenue at column 3, row 1/i);
  });

  it("Escape cancels the pickup, restores the original position, and announces", () => {
    renderPersonalise();
    const grip = screen.getByTestId("drag-handle-personalise-1");
    fireEvent.keyDown(grip, { key: " " });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    expect(liveRegion().textContent).toMatch(/Revenue, column 3, row 1/i);
    fireEvent.keyDown(grip, { key: "Escape" });
    expect(grip).toHaveAttribute("aria-pressed", "false");
    expect(liveRegion().textContent).toMatch(/Cancelled.*Revenue.*returned to column 1, row 1/i);
  });

  it("Arrow keys do nothing when no widget is grabbed", () => {
    renderPersonalise();
    const grip = screen.getByTestId("drag-handle-personalise-1");
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    expect(grip).toHaveAttribute("aria-pressed", "false");
    expect(liveRegion().textContent).toBe("");
  });
});
