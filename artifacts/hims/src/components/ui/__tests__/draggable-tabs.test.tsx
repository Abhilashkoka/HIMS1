import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Tabs } from "@/components/ui/tabs";
import { DraggableTabsList, type TabItem } from "@/components/ui/draggable-tabs";

const TABS: TabItem[] = [
  { value: "alpha", label: "Alpha" },
  { value: "beta", label: "Beta" },
  { value: "gamma", label: "Gamma" },
];

function renderTabs(onReorder = vi.fn()) {
  const utils = render(
    <Tabs value="alpha">
      <DraggableTabsList tabs={TABS} onReorder={onReorder} />
    </Tabs>,
  );
  return { ...utils, onReorder };
}

const liveRegion = () =>
  screen.getByTestId("sr-draggable-tabs-announcement");

afterEach(cleanup);

describe("DraggableTabsList keyboard accessibility", () => {
  it("renders a grip per tab with aria-pressed=false initially", () => {
    renderTabs();
    for (const tab of TABS) {
      const grip = screen.getByTestId(`drag-handle-tab-${tab.value}`);
      expect(grip).toHaveAttribute("aria-pressed", "false");
      expect(grip).toHaveAttribute("aria-roledescription", "draggable");
      expect(grip.getAttribute("aria-keyshortcuts") || "").toContain("Space");
      expect(grip.getAttribute("aria-keyshortcuts") || "").toContain("Escape");
    }
    expect(liveRegion().textContent).toBe("");
  });

  it("Space picks up the tab, sets aria-pressed=true, and announces", () => {
    renderTabs();
    const grip = screen.getByTestId("drag-handle-tab-beta");
    fireEvent.keyDown(grip, { key: " " });
    expect(grip).toHaveAttribute("aria-pressed", "true");
    expect(liveRegion().textContent).toMatch(/Picked up Beta/i);
    expect(liveRegion().textContent).toMatch(/Position 2 of 3/);
  });

  it("Arrow key reorders the grabbed tab and announces new position", () => {
    const { onReorder } = renderTabs();
    const grip = screen.getByTestId("drag-handle-tab-beta");
    fireEvent.keyDown(grip, { key: " " });
    onReorder.mockClear();
    fireEvent.keyDown(grip, { key: "ArrowLeft" });
    expect(onReorder).toHaveBeenCalledTimes(1);
    const reordered = onReorder.mock.calls[0][0] as TabItem[];
    expect(reordered.map((t) => t.value)).toEqual(["beta", "alpha", "gamma"]);
    expect(liveRegion().textContent).toMatch(/Beta, position 1 of 3/i);
  });

  it("Space again drops the tab, clears aria-pressed, and announces drop", () => {
    renderTabs();
    const grip = screen.getByTestId("drag-handle-tab-alpha");
    fireEvent.keyDown(grip, { key: " " });
    expect(grip).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(grip, { key: " " });
    expect(grip).toHaveAttribute("aria-pressed", "false");
    expect(liveRegion().textContent).toMatch(/Dropped Alpha/i);
  });

  it("Escape cancels the pickup and restores the original position", () => {
    const { onReorder, rerender } = renderTabs();
    // Pick up beta and arrow-left it (now at index 0).
    const grip = screen.getByTestId("drag-handle-tab-beta");
    fireEvent.keyDown(grip, { key: " " });
    fireEvent.keyDown(grip, { key: "ArrowLeft" });
    expect(onReorder).toHaveBeenCalledTimes(1);
    const movedOrder = onReorder.mock.calls[0][0] as TabItem[];
    expect(movedOrder.map((t) => t.value)).toEqual(["beta", "alpha", "gamma"]);

    // Re-render with the parent's new tab order so the grip's
    // currentIdx === 0 and Escape can compute "restore to original
    // index 1".
    rerender(
      <Tabs value="alpha">
        <DraggableTabsList tabs={movedOrder} onReorder={onReorder} />
      </Tabs>,
    );
    onReorder.mockClear();
    const gripAfter = screen.getByTestId("drag-handle-tab-beta");
    fireEvent.keyDown(gripAfter, { key: "Escape" });
    expect(onReorder).toHaveBeenCalledTimes(1);
    const restored = onReorder.mock.calls[0][0] as TabItem[];
    expect(restored.map((t) => t.value)).toEqual(["alpha", "beta", "gamma"]);
    expect(gripAfter).toHaveAttribute("aria-pressed", "false");
    expect(liveRegion().textContent).toMatch(/Cancelled.*Beta.*returned to position 2 of 3/i);
  });

  it("Arrow keys do nothing while no tab is grabbed", () => {
    const { onReorder } = renderTabs();
    const grip = screen.getByTestId("drag-handle-tab-beta");
    fireEvent.keyDown(grip, { key: "ArrowLeft" });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    expect(onReorder).not.toHaveBeenCalled();
    expect(grip).toHaveAttribute("aria-pressed", "false");
  });
});
