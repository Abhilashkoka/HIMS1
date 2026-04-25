import { useState } from "react";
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

  it("Task #488: keyboard-grabbed tab lights the insertion-line cue on the passed neighbour, flips side, and clears on drop/Escape", () => {
    const onReorder = vi.fn();
    function ControlledTabs() {
      const [tabs, setTabs] = useState<TabItem[]>(TABS);
      return (
        <Tabs value="alpha">
          <DraggableTabsList
            tabs={tabs}
            onReorder={(next) => {
              setTabs(next);
              onReorder(next);
            }}
          />
        </Tabs>
      );
    }
    render(<ControlledTabs />);

    fireEvent.keyDown(screen.getByTestId("drag-handle-tab-alpha"), { key: " " });

    // Pickup alone shouldn't fire the cue.
    expect(screen.queryByTestId("tab-drop-line-alpha")).not.toBeInTheDocument();
    expect(screen.queryByTestId("tab-drop-line-beta")).not.toBeInTheDocument();
    expect(screen.queryByTestId("tab-drop-line-gamma")).not.toBeInTheDocument();
    for (const value of ["alpha", "beta", "gamma"]) {
      expect(screen.getByTestId(`tab-${value}`)).toHaveAttribute("data-kb-drop-side", "");
    }

    // ArrowRight: Alpha → idx 1, Beta gets the cue on its RIGHT.
    fireEvent.keyDown(screen.getByTestId("drag-handle-tab-alpha"), { key: "ArrowRight" });
    expect((onReorder.mock.calls[0][0] as TabItem[]).map((t) => t.value)).toEqual(["beta", "alpha", "gamma"]);
    expect(screen.getByTestId("tab-drop-line-beta")).toHaveAttribute("data-side", "right");
    expect(screen.getByTestId("tab-beta")).toHaveAttribute("data-kb-drop-side", "right");
    expect(screen.queryByTestId("tab-drop-line-alpha")).not.toBeInTheDocument();
    expect(screen.queryByTestId("tab-drop-line-gamma")).not.toBeInTheDocument();

    // ArrowRight again: Gamma now gets the cue, Beta's clears.
    fireEvent.keyDown(screen.getByTestId("drag-handle-tab-alpha"), { key: "ArrowRight" });
    expect((onReorder.mock.calls[1][0] as TabItem[]).map((t) => t.value)).toEqual(["beta", "gamma", "alpha"]);
    expect(screen.getByTestId("tab-drop-line-gamma")).toHaveAttribute("data-side", "right");
    expect(screen.queryByTestId("tab-drop-line-beta")).not.toBeInTheDocument();
    expect(screen.getByTestId("tab-beta")).toHaveAttribute("data-kb-drop-side", "");

    // ArrowLeft: Gamma's cue flips from RIGHT to LEFT.
    fireEvent.keyDown(screen.getByTestId("drag-handle-tab-alpha"), { key: "ArrowLeft" });
    expect((onReorder.mock.calls[2][0] as TabItem[]).map((t) => t.value)).toEqual(["beta", "alpha", "gamma"]);
    expect(screen.getByTestId("tab-drop-line-gamma")).toHaveAttribute("data-side", "left");
    expect(screen.getByTestId("tab-gamma")).toHaveAttribute("data-kb-drop-side", "left");

    // Escape clears the grab and the cue.
    fireEvent.keyDown(screen.getByTestId("drag-handle-tab-alpha"), { key: "Escape" });
    expect(screen.getByTestId("drag-handle-tab-alpha")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("tab-drop-line-gamma")).not.toBeInTheDocument();
    for (const value of ["alpha", "beta", "gamma"]) {
      expect(screen.getByTestId(`tab-${value}`)).toHaveAttribute("data-kb-drop-side", "");
    }
  });

  it("Task #488: keyboard-grabbed tab dims with opacity-50 in place of the old ring-2 perimeter", () => {
    // Radix's TabsTrigger ships `disabled:opacity-50` by default — we
    // assert the unprefixed token, which is the one we add on grab.
    const hasOpacityFifty = (el: HTMLElement) =>
      el.className.split(/\s+/).includes("opacity-50");
    renderTabs();
    const trigger = screen.getByTestId("tab-beta");
    expect(hasOpacityFifty(trigger)).toBe(false);
    expect(trigger.className).not.toMatch(/ring-2 ring-primary/);
    expect(trigger).toHaveAttribute("data-kb-grabbed", "0");

    fireEvent.keyDown(screen.getByTestId("drag-handle-tab-beta"), { key: " " });
    const grabbedTrigger = screen.getByTestId("tab-beta");
    expect(hasOpacityFifty(grabbedTrigger)).toBe(true);
    expect(grabbedTrigger.className).not.toMatch(/ring-2 ring-primary/);
    expect(grabbedTrigger).toHaveAttribute("data-kb-grabbed", "1");

    fireEvent.keyDown(screen.getByTestId("drag-handle-tab-beta"), { key: " " });
    const droppedTrigger = screen.getByTestId("tab-beta");
    expect(hasOpacityFifty(droppedTrigger)).toBe(false);
    expect(droppedTrigger).toHaveAttribute("data-kb-grabbed", "0");
  });
});
