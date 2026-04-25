import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

// react-grid-layout pulls in ResizeObserver and does heavy DOM math
// that jsdom doesn't support; replace it with a passthrough so we can
// render the canvas's children (the toolbar grip is what we're
// asserting on).
vi.mock("react-grid-layout", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="rgl-mock">{children}</div>
  );
  return { default: Passthrough };
});
vi.mock("react-grid-layout/css/styles.css", () => ({}));

// WidgetRenderer lazy-loads many feature widgets via dynamic imports
// that fail in jsdom; stub it out — we only care about the toolbar
// here.
vi.mock("../../WidgetRenderer", () => ({
  default: ({ widget }: any) => (
    <div data-testid={`widget-renderer-${widget.id}`}>{widget.widget_key}</div>
  ),
}));

vi.mock("../GridOverlay", () => ({
  default: () => <div data-testid="grid-overlay" />,
}));

import DesignerCanvas from "../DesignerCanvas";

const WIDGETS = [
  {
    id: 1,
    widget_key: "kpi_card",
    config: { title: "Revenue" },
    grid_x: 0,
    grid_y: 0,
    grid_w: 4,
    grid_h: 2,
    is_visible: true,
  },
  {
    id: 2,
    widget_key: "chart_bar",
    config: { title: "Sales" },
    grid_x: 4,
    grid_y: 0,
    grid_w: 4,
    grid_h: 2,
    is_visible: true,
  },
];

function renderCanvas(overrides: Partial<React.ComponentProps<typeof DesignerCanvas>> = {}) {
  const onLayoutChange = vi.fn();
  const props: React.ComponentProps<typeof DesignerCanvas> = {
    dashboard: { id: 99 },
    widgets: WIDGETS,
    widgetData: {},
    onLayoutChange,
    onWidgetConfig: vi.fn(),
    onWidgetDelete: vi.fn(),
    onWidgetDuplicate: vi.fn(),
    onWidgetHide: vi.fn(),
    onWidgetLock: vi.fn(),
    onDropFromPalette: vi.fn(),
    selectedWidgetId: null,
    onWidgetSelect: vi.fn(),
    showGrid: false,
    theme: "light",
    containerWidth: 1200,
    ...overrides,
  };
  return { ...render(<DesignerCanvas {...props} />), onLayoutChange };
}

const liveRegion = () =>
  screen.getByTestId("sr-designer-canvas-announcement");

beforeEach(() => {
  // RGL would normally call ResizeObserver; provide a stub even
  // though we mocked the component, so any internal helpers don't
  // explode.
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(cleanup);

describe("DesignerCanvas widget grip keyboard accessibility", () => {
  it("renders a grip per widget with aria-pressed=false initially", () => {
    renderCanvas();
    for (const w of WIDGETS) {
      const grip = screen.getByTestId(`drag-handle-widget-${w.id}`);
      expect(grip).toHaveAttribute("aria-pressed", "false");
      expect(grip).toHaveAttribute("aria-roledescription", "draggable");
      expect(grip.getAttribute("aria-keyshortcuts") || "").toContain("Space");
      expect(grip.getAttribute("aria-keyshortcuts") || "").toContain("Escape");
    }
    expect(liveRegion().textContent).toBe("");
  });

  it("Space pickup sets aria-pressed=true and announces the widget label and position", () => {
    renderCanvas();
    const grip = screen.getByTestId("drag-handle-widget-1");
    fireEvent.keyDown(grip, { key: " " });
    expect(grip).toHaveAttribute("aria-pressed", "true");
    expect(liveRegion().textContent).toMatch(/Picked up Revenue/i);
    expect(liveRegion().textContent).toMatch(/column 1, row 1/i);
  });

  it("Arrow keys move the grabbed widget and announce the new column/row", () => {
    renderCanvas();
    const grip = screen.getByTestId("drag-handle-widget-1");
    fireEvent.keyDown(grip, { key: " " });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    expect(liveRegion().textContent).toMatch(/Revenue, column 2, row 1/i);
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    expect(liveRegion().textContent).toMatch(/Revenue, column 2, row 2/i);
  });

  it("Space drop commits the new layout and announces drop coordinates", () => {
    const { onLayoutChange } = renderCanvas();
    const grip = screen.getByTestId("drag-handle-widget-1");
    fireEvent.keyDown(grip, { key: " " });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    onLayoutChange.mockClear();
    fireEvent.keyDown(grip, { key: " " });
    expect(grip).toHaveAttribute("aria-pressed", "false");
    expect(onLayoutChange).toHaveBeenCalledTimes(1);
    const updated = onLayoutChange.mock.calls[0][0] as Array<{ id: number; grid_x: number; grid_y: number }>;
    const moved = updated.find((u) => u.id === 1)!;
    expect(moved.grid_x).toBe(2);
    expect(moved.grid_y).toBe(0);
    expect(liveRegion().textContent).toMatch(/Dropped Revenue at column 3, row 1/i);
  });

  it("Escape cancels the pickup, restores the original position, and announces", () => {
    const { onLayoutChange } = renderCanvas();
    const grip = screen.getByTestId("drag-handle-widget-1");
    fireEvent.keyDown(grip, { key: " " });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    onLayoutChange.mockClear();
    fireEvent.keyDown(grip, { key: "Escape" });
    expect(grip).toHaveAttribute("aria-pressed", "false");
    expect(onLayoutChange).toHaveBeenCalledTimes(1);
    const restored = onLayoutChange.mock.calls[0][0] as Array<{ id: number; grid_x: number; grid_y: number }>;
    const widget = restored.find((u) => u.id === 1)!;
    expect(widget.grid_x).toBe(0);
    expect(widget.grid_y).toBe(0);
    expect(liveRegion().textContent).toMatch(/Cancelled.*Revenue.*returned to column 1, row 1/i);
  });

  it("Arrow keys do nothing when no widget is grabbed", () => {
    const { onLayoutChange } = renderCanvas();
    const grip = screen.getByTestId("drag-handle-widget-1");
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    expect(onLayoutChange).not.toHaveBeenCalled();
    expect(grip).toHaveAttribute("aria-pressed", "false");
    expect(liveRegion().textContent).toBe("");
  });
});
