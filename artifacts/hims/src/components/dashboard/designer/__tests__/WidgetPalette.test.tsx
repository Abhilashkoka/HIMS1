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

describe("WidgetPalette item one-click add", () => {
  it("clicking the Add button calls onKeyboardAdd at the first free slot and announces", () => {
    const { onKeyboardAdd } = renderPalette();
    const addBtn = screen.getByTestId("palette-add-kpi_revenue");
    fireEvent.click(addBtn);
    expect(onKeyboardAdd).toHaveBeenCalledTimes(1);
    const [addedItem, position] = onKeyboardAdd.mock.calls[0];
    expect(addedItem.widget_key).toBe("kpi_revenue");
    expect(position).toEqual({ x: 0, y: 5, w: 4, h: 2 });
    expect(liveRegion().textContent).toMatch(/Added Revenue KPI at column 1, row 6/i);
  });

  it("Enter key on a palette item does one-click add without entering pickup mode", () => {
    const { onKeyboardAdd } = renderPalette();
    const item = screen.getByTestId("palette-item-kpi_revenue");
    fireEvent.keyDown(item, { key: "Enter" });
    expect(item).toHaveAttribute("aria-pressed", "false");
    expect(onKeyboardAdd).toHaveBeenCalledTimes(1);
    const [addedItem, position] = onKeyboardAdd.mock.calls[0];
    expect(addedItem.widget_key).toBe("kpi_revenue");
    expect(position).toEqual({ x: 0, y: 5, w: 4, h: 2 });
    expect(liveRegion().textContent).toMatch(/Added Revenue KPI at column 1, row 6/i);
  });

  it("Space key still enters the pickup flow on a palette item", () => {
    const { onKeyboardAdd } = renderPalette();
    const item = screen.getByTestId("palette-item-kpi_revenue");
    fireEvent.keyDown(item, { key: " " });
    expect(item).toHaveAttribute("aria-pressed", "true");
    expect(onKeyboardAdd).not.toHaveBeenCalled();
    expect(liveRegion().textContent).toMatch(/Picked up Revenue KPI/i);
  });

  it("Add button has correct aria-label", () => {
    renderPalette();
    const addBtn = screen.getByTestId("palette-add-kpi_revenue");
    expect(addBtn).toHaveAttribute("aria-label", "Add Revenue KPI to dashboard");
  });

  it("non-grabbed palette item aria-label mentions Enter to add and Space to pick up", () => {
    renderPalette();
    const item = screen.getByTestId("palette-item-kpi_revenue");
    const label = item.getAttribute("aria-label") || "";
    expect(label).toMatch(/Press Enter to add now/);
    expect(label).toMatch(/Space to pick up and position/);
  });

  it("Enter while a palette item is grabbed drops at the chosen position (does not one-click add)", () => {
    const { onKeyboardAdd } = renderPalette();
    const item = screen.getByTestId("palette-item-kpi_revenue");
    fireEvent.keyDown(item, { key: " " });
    fireEvent.keyDown(item, { key: "ArrowRight" });
    fireEvent.keyDown(item, { key: "Enter" });
    expect(item).toHaveAttribute("aria-pressed", "false");
    expect(onKeyboardAdd).toHaveBeenCalledTimes(1);
    const [, position] = onKeyboardAdd.mock.calls[0];
    expect(position).toEqual({ x: 1, y: 5, w: 4, h: 2 });
  });
});

describe("WidgetPalette AI suggestion keyboard accessibility", () => {
  const SUGGESTIONS = [
    { widget_key: "kpi_revenue", reason: "Top metric for finance leads" },
    { widget_key: "kpi_patients", reason: "Tracks daily OPD throughput" },
  ];

  it("renders AI suggestion cards as focusable buttons with reason in aria-label and proper draggable hints", () => {
    renderPalette({ aiSuggestions: SUGGESTIONS });
    const card = screen.getByTestId("palette-ai-suggestion-kpi_revenue");
    expect(card).toHaveAttribute("tabIndex", "0");
    expect(card).toHaveAttribute("role", "button");
    expect(card).toHaveAttribute("aria-pressed", "false");
    expect(card).toHaveAttribute("aria-roledescription", "draggable widget");
    expect(card.getAttribute("aria-keyshortcuts") || "").toContain("Space");
    expect(card.getAttribute("aria-keyshortcuts") || "").toContain("Escape");
    expect(card.getAttribute("aria-label") || "").toMatch(/Revenue KPI/);
    expect(card.getAttribute("aria-label") || "").toMatch(/Top metric for finance leads/);
  });

  it("Space pickup on an AI suggestion announces via the same live region and toggles aria-pressed", () => {
    renderPalette({ aiSuggestions: SUGGESTIONS });
    const card = screen.getByTestId("palette-ai-suggestion-kpi_revenue");
    fireEvent.keyDown(card, { key: " " });
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(liveRegion().textContent).toMatch(/Picked up Revenue KPI/i);
    expect(liveRegion().textContent).toMatch(/column 1, row 6/i);
  });

  it("Arrow + Space drop on an AI suggestion calls onKeyboardAdd with the chosen position", () => {
    const { onKeyboardAdd } = renderPalette({ aiSuggestions: SUGGESTIONS });
    const card = screen.getByTestId("palette-ai-suggestion-kpi_revenue");
    fireEvent.keyDown(card, { key: " " });
    fireEvent.keyDown(card, { key: "ArrowRight" });
    fireEvent.keyDown(card, { key: " " });
    expect(card).toHaveAttribute("aria-pressed", "false");
    expect(onKeyboardAdd).toHaveBeenCalledTimes(1);
    const [addedItem, position] = onKeyboardAdd.mock.calls[0];
    expect(addedItem.widget_key).toBe("kpi_revenue");
    expect(position).toEqual({ x: 1, y: 5, w: 4, h: 2 });
    expect(liveRegion().textContent).toMatch(/Added Revenue KPI at column 2, row 6/i);
  });

  it("Escape on an AI suggestion cancels without calling onKeyboardAdd and announces", () => {
    const { onKeyboardAdd } = renderPalette({ aiSuggestions: SUGGESTIONS });
    const card = screen.getByTestId("palette-ai-suggestion-kpi_revenue");
    fireEvent.keyDown(card, { key: " " });
    fireEvent.keyDown(card, { key: "ArrowRight" });
    fireEvent.keyDown(card, { key: "Escape" });
    expect(card).toHaveAttribute("aria-pressed", "false");
    expect(onKeyboardAdd).not.toHaveBeenCalled();
    expect(liveRegion().textContent).toMatch(/Cancelled.*Revenue KPI not added/i);
  });

  it("Arrow keys without a grabbed item move focus across AI suggestion cards (and into main palette items)", () => {
    renderPalette({ aiSuggestions: SUGGESTIONS });
    const cardA = screen.getByTestId("palette-ai-suggestion-kpi_revenue");
    const cardB = screen.getByTestId("palette-ai-suggestion-kpi_patients");
    cardA.focus();
    fireEvent.keyDown(cardA, { key: "ArrowDown" });
    expect(document.activeElement).toBe(cardB);
    expect(liveRegion().textContent).toBe("");
  });
});

describe("WidgetPalette AI suggestion one-click add", () => {
  const SUGGESTIONS = [
    { widget_key: "kpi_revenue", reason: "Top metric for finance leads" },
    { widget_key: "kpi_patients", reason: "Tracks daily OPD throughput" },
  ];

  it("clicking the Add button calls onKeyboardAdd at the first free slot and announces", () => {
    const { onKeyboardAdd } = renderPalette({ aiSuggestions: SUGGESTIONS });
    const addBtn = screen.getByTestId("ai-suggestion-add-kpi_revenue");
    fireEvent.click(addBtn);
    expect(onKeyboardAdd).toHaveBeenCalledTimes(1);
    const [addedItem, position, opts] = onKeyboardAdd.mock.calls[0];
    expect(addedItem.widget_key).toBe("kpi_revenue");
    expect(position).toEqual({ x: 0, y: 5, w: 4, h: 2 });
    expect(opts).toEqual({ quickAdd: true });
    expect(liveRegion().textContent).toMatch(/Added Revenue KPI at column 1, row 6/i);
  });

  it("Enter key on an AI suggestion card does one-click add without entering pickup mode", () => {
    const { onKeyboardAdd } = renderPalette({ aiSuggestions: SUGGESTIONS });
    const card = screen.getByTestId("palette-ai-suggestion-kpi_revenue");
    fireEvent.keyDown(card, { key: "Enter" });
    expect(card).toHaveAttribute("aria-pressed", "false");
    expect(onKeyboardAdd).toHaveBeenCalledTimes(1);
    const [addedItem, position, opts] = onKeyboardAdd.mock.calls[0];
    expect(addedItem.widget_key).toBe("kpi_revenue");
    expect(position).toEqual({ x: 0, y: 5, w: 4, h: 2 });
    expect(opts).toEqual({ quickAdd: true });
    expect(liveRegion().textContent).toMatch(/Added Revenue KPI at column 1, row 6/i);
  });

  it("positioned Space-drop does NOT flag quickAdd (so no undo toast fires)", () => {
    const { onKeyboardAdd } = renderPalette({ aiSuggestions: SUGGESTIONS });
    const card = screen.getByTestId("palette-ai-suggestion-kpi_revenue");
    fireEvent.keyDown(card, { key: " " });
    fireEvent.keyDown(card, { key: "ArrowRight" });
    fireEvent.keyDown(card, { key: " " });
    expect(onKeyboardAdd).toHaveBeenCalledTimes(1);
    const opts = onKeyboardAdd.mock.calls[0][2];
    expect(opts?.quickAdd).toBeFalsy();
  });

  it("Space key still enters pickup mode on an AI suggestion card", () => {
    const { onKeyboardAdd } = renderPalette({ aiSuggestions: SUGGESTIONS });
    const card = screen.getByTestId("palette-ai-suggestion-kpi_revenue");
    fireEvent.keyDown(card, { key: " " });
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(onKeyboardAdd).not.toHaveBeenCalled();
    expect(liveRegion().textContent).toMatch(/Picked up Revenue KPI/i);
  });

  it("Add button has correct aria-label", () => {
    renderPalette({ aiSuggestions: SUGGESTIONS });
    const addBtn = screen.getByTestId("ai-suggestion-add-kpi_revenue");
    expect(addBtn).toHaveAttribute("aria-label", "Add Revenue KPI to dashboard");
  });

  it("non-grabbed AI suggestion card aria-label mentions Enter to add and Space to pick up", () => {
    renderPalette({ aiSuggestions: SUGGESTIONS });
    const card = screen.getByTestId("palette-ai-suggestion-kpi_revenue");
    const label = card.getAttribute("aria-label") || "";
    expect(label).toMatch(/Press Enter to add now/);
    expect(label).toMatch(/Space to pick up and position/);
  });
});
