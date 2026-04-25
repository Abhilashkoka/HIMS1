import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import WidgetPalette from "../WidgetPalette";

const LIBRARY = [
  {
    widget_key: "kpi_revenue",
    widget_name: "Revenue KPI",
    widget_category: "kpi_card",
    module_source: "finance",
    default_width: 4,
    default_height: 2,
    is_active: true,
  },
  {
    widget_key: "kpi_patients",
    widget_name: "Patients KPI",
    widget_category: "kpi_card",
    module_source: "opd",
    default_width: 3,
    default_height: 2,
    is_active: true,
  },
];

function renderPalette(overrides: Partial<React.ComponentProps<typeof WidgetPalette>> = {}) {
  const onKeyboardAdd = vi.fn();
  const utils = render(
    <WidgetPalette
      widgetLibrary={LIBRARY}
      existingWidgets={[]}
      onKeyboardAdd={onKeyboardAdd}
      gridCols={12}
      getInitialDropY={() => 5}
      {...overrides}
    />,
  );
  return { ...utils, onKeyboardAdd };
}

const liveRegion = () =>
  screen.getByTestId("sr-widget-palette-announcement");

afterEach(cleanup);

describe("WidgetPalette item keyboard accessibility", () => {
  it("renders palette items with aria-pressed=false initially and proper draggable hints", () => {
    renderPalette();
    const item = screen.getByTestId("palette-item-kpi_revenue");
    expect(item).toHaveAttribute("aria-pressed", "false");
    expect(item).toHaveAttribute("aria-roledescription", "draggable widget");
    expect(item.getAttribute("aria-keyshortcuts") || "").toContain("Space");
    expect(item.getAttribute("aria-keyshortcuts") || "").toContain("Escape");
    expect(liveRegion().textContent).toBe("");
  });

  it("Space pickup sets aria-pressed=true, seeds drop position from getInitialDropY, and announces", () => {
    renderPalette();
    const item = screen.getByTestId("palette-item-kpi_revenue");
    fireEvent.keyDown(item, { key: " " });
    expect(item).toHaveAttribute("aria-pressed", "true");
    expect(liveRegion().textContent).toMatch(/Picked up Revenue KPI/i);
    // initialY=5 → row 6
    expect(liveRegion().textContent).toMatch(/column 1, row 6/i);
  });

  it("Arrow keys adjust the destination on the canvas grid and announce", () => {
    renderPalette();
    const item = screen.getByTestId("palette-item-kpi_revenue");
    fireEvent.keyDown(item, { key: " " });
    fireEvent.keyDown(item, { key: "ArrowRight" });
    expect(liveRegion().textContent).toMatch(/Revenue KPI, drop position column 2, row 6/i);
    fireEvent.keyDown(item, { key: "ArrowDown" });
    expect(liveRegion().textContent).toMatch(/Revenue KPI, drop position column 2, row 7/i);
  });

  it("Space drop calls onKeyboardAdd with the chosen position, clears aria-pressed, and announces", () => {
    const { onKeyboardAdd } = renderPalette();
    const item = screen.getByTestId("palette-item-kpi_revenue");
    fireEvent.keyDown(item, { key: " " });
    fireEvent.keyDown(item, { key: "ArrowRight" });
    fireEvent.keyDown(item, { key: "ArrowRight" });
    fireEvent.keyDown(item, { key: " " });
    expect(item).toHaveAttribute("aria-pressed", "false");
    expect(onKeyboardAdd).toHaveBeenCalledTimes(1);
    const [addedItem, position] = onKeyboardAdd.mock.calls[0];
    expect(addedItem.widget_key).toBe("kpi_revenue");
    expect(position).toEqual({ x: 2, y: 5, w: 4, h: 2 });
    expect(liveRegion().textContent).toMatch(/Added Revenue KPI at column 3, row 6/i);
  });

  it("Escape cancels the pickup, does not call onKeyboardAdd, and announces", () => {
    const { onKeyboardAdd } = renderPalette();
    const item = screen.getByTestId("palette-item-kpi_revenue");
    fireEvent.keyDown(item, { key: " " });
    fireEvent.keyDown(item, { key: "ArrowRight" });
    fireEvent.keyDown(item, { key: "Escape" });
    expect(item).toHaveAttribute("aria-pressed", "false");
    expect(onKeyboardAdd).not.toHaveBeenCalled();
    expect(liveRegion().textContent).toMatch(/Cancelled.*Revenue KPI not added/i);
  });

  it("Arrow keys without a grabbed item move focus between palette cards instead of changing position", () => {
    renderPalette();
    const itemA = screen.getByTestId("palette-item-kpi_revenue");
    const itemB = screen.getByTestId("palette-item-kpi_patients");
    itemA.focus();
    fireEvent.keyDown(itemA, { key: "ArrowDown" });
    expect(document.activeElement).toBe(itemB);
    expect(liveRegion().textContent).toBe("");
  });
});
