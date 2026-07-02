import * as React from "react";
import { Fragment, useState, useRef, useCallback } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { GripVertical } from "lucide-react";

interface TabItem {
  value: string;
  label: string;
  icon?: React.ReactNode;
}

interface DraggableTabsListProps {
  tabs: TabItem[];
  onReorder: (tabs: TabItem[]) => void;
  className?: string;
  triggerClassName?: string;
}

const STORAGE_KEY_PREFIX = "draggable-tabs-order-";

function DraggableTabsList({ tabs, onReorder, className, triggerClassName }: DraggableTabsListProps) {
  const [draggedIdx, setDraggedIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const dragNode = useRef<HTMLElement | null>(null);

  // Keyboard drag state. Track grabbed tab by value (stable across
  // reorders) and remember its original index for Escape-cancel.
  const [kbGrabbedValue, setKbGrabbedValue] = useState<string | null>(null);
  const [kbOrigIdx, setKbOrigIdx] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // Task #488: insertion-line cue for the keyboard-grabbed tab.
  const [kbDropNeighborValue, setKbDropNeighborValue] = useState<string | null>(null);
  const [kbDropNeighborSide, setKbDropNeighborSide] = useState<"left" | "right" | null>(null);

  const handleDragStart = useCallback((e: React.DragEvent, idx: number) => {
    dragNode.current = e.currentTarget as HTMLElement;
    setDraggedIdx(idx);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(idx));
    requestAnimationFrame(() => {
      if (dragNode.current) dragNode.current.style.opacity = "0.4";
    });
  }, []);

  const handleDragEnd = useCallback(() => {
    if (dragNode.current) dragNode.current.style.opacity = "1";
    setDraggedIdx(null);
    setDragOverIdx(null);
    dragNode.current = null;
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, idx: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (draggedIdx === null || draggedIdx === idx) return;
    setDragOverIdx(idx);
  }, [draggedIdx]);

  const handleDrop = useCallback((e: React.DragEvent, dropIdx: number) => {
    e.preventDefault();
    if (draggedIdx === null || draggedIdx === dropIdx) return;
    const reordered = [...tabs];
    const [moved] = reordered.splice(draggedIdx, 1);
    reordered.splice(dropIdx, 0, moved);
    onReorder(reordered);
    setDraggedIdx(null);
    setDragOverIdx(null);
  }, [draggedIdx, tabs, onReorder]);

  const reorderByIdx = useCallback((from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= tabs.length || to >= tabs.length) return;
    const reordered = [...tabs];
    const [moved] = reordered.splice(from, 1);
    reordered.splice(to, 0, moved);
    onReorder(reordered);
  }, [tabs, onReorder]);

  const handleGripKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, value: string) => {
    const total = tabs.length;
    const currentIdx = tabs.findIndex((t) => t.value === value);
    if (currentIdx < 0) return;
    const label = tabs[currentIdx].label;
    const isGrabbed = kbGrabbedValue === value;

    if (e.key === " " || e.key === "Enter") {
      // Stop propagation so the parent Radix Tabs roving-focus group
      // doesn't also consume the event (which would activate the tab
      // or move focus). Same scrolling/activation suppression rationale
      // as the saved-view reference implementation.
      e.preventDefault();
      e.stopPropagation();
      if (isGrabbed) {
        setKbGrabbedValue(null);
        setKbOrigIdx(null);
        setKbDropNeighborValue(null);
        setKbDropNeighborSide(null);
        setAnnouncement(`Dropped ${label} at position ${currentIdx + 1} of ${total}.`);
      } else if (kbGrabbedValue === null) {
        setKbGrabbedValue(value);
        setKbOrigIdx(currentIdx);
        setKbDropNeighborValue(null);
        setKbDropNeighborSide(null);
        setAnnouncement(
          `Picked up ${label}. Position ${currentIdx + 1} of ${total}. Use arrow keys to move, Space to drop, Escape to cancel.`,
        );
      }
      return;
    }

    if (!isGrabbed) return;

    if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      // Stop propagation so Radix Tabs' roving focus arrow handler
      // doesn't also move focus to the previous tab while we're trying
      // to reorder.
      e.preventDefault();
      e.stopPropagation();
      if (currentIdx > 0) {
        // After the swap the displaced neighbour sits to the RIGHT
        // of the grabbed tab, so the cue lights its LEFT edge.
        const neighbourValue = tabs[currentIdx - 1].value;
        reorderByIdx(currentIdx, currentIdx - 1);
        setKbDropNeighborValue(neighbourValue);
        setKbDropNeighborSide("left");
        setAnnouncement(`${label}, position ${currentIdx} of ${total}.`);
      }
      return;
    }
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      if (currentIdx < total - 1) {
        const neighbourValue = tabs[currentIdx + 1].value;
        reorderByIdx(currentIdx, currentIdx + 1);
        setKbDropNeighborValue(neighbourValue);
        setKbDropNeighborSide("right");
        setAnnouncement(`${label}, position ${currentIdx + 2} of ${total}.`);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      const restoreTo = kbOrigIdx ?? currentIdx;
      if (restoreTo !== currentIdx) {
        reorderByIdx(currentIdx, restoreTo);
      }
      setAnnouncement(`Cancelled. ${label} returned to position ${restoreTo + 1} of ${total}.`);
      setKbGrabbedValue(null);
      setKbOrigIdx(null);
      setKbDropNeighborValue(null);
      setKbDropNeighborSide(null);
    }
  };

  return (
    <>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-testid="sr-draggable-tabs-announcement"
      >
        {announcement}
      </div>
      <TabsList className={cn("h-10 bg-transparent gap-0 p-0 w-max", className)}>
        {tabs.map((tab, idx) => {
          const isKbGrabbed = kbGrabbedValue === tab.value;
          const isKbDropNeighbor =
            kbGrabbedValue !== null
            && kbGrabbedValue !== tab.value
            && kbDropNeighborValue === tab.value
            && kbDropNeighborSide !== null;
          const kbDropLeft = isKbDropNeighbor && kbDropNeighborSide === "left";
          const kbDropRight = isKbDropNeighbor && kbDropNeighborSide === "right";
          const kbDropSide: "left" | "right" | "" = kbDropLeft
            ? "left"
            : kbDropRight
              ? "right"
              : "";
          return (
            <Fragment key={tab.value}>
              <button
                type="button"
                onKeyDown={(e) => handleGripKeyDown(e, tab.value)}
                onClick={(e) => {
                  // The grip is keyboard-only: a mouse user already has
                  // the whole tab as a draggable surface. Stop the click
                  // bubbling into Radix's TabsList so the active tab
                  // isn't switched when a sighted user accidentally
                  // clicks the grip.
                  e.stopPropagation();
                }}
                className={cn(
                  "flex h-8 w-3 items-center justify-center rounded-sm text-muted-foreground/40 hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                  isKbGrabbed && "text-foreground",
                )}
                title={
                  isKbGrabbed
                    ? "Use arrow keys to move, Space to drop, Escape to cancel"
                    : "Press Space to pick up tab and reorder with arrow keys"
                }
                aria-label={
                  isKbGrabbed
                    ? `${tab.label}, grabbed. Position ${idx + 1} of ${tabs.length}. Use arrow keys to move, Space to drop, Escape to cancel.`
                    : `Reorder tab ${tab.label}. Press Space to pick up.`
                }
                aria-roledescription="draggable"
                aria-pressed={isKbGrabbed}
                aria-keyshortcuts="Space ArrowLeft ArrowRight ArrowUp ArrowDown Escape"
                data-testid={`drag-handle-tab-${tab.value}`}
              >
                <GripVertical className="h-3 w-3" />
              </button>
              <TabsTrigger
                value={tab.value}
                draggable
                onDragStart={(e) => handleDragStart(e, idx)}
                onDragEnd={handleDragEnd}
                onDragOver={(e) => handleDragOver(e, idx)}
                onDrop={(e) => handleDrop(e, idx)}
                className={cn(
                  triggerClassName,
                  "relative select-none cursor-grab active:cursor-grabbing",
                  isKbGrabbed && "opacity-50",
                  dragOverIdx === idx && draggedIdx !== null && draggedIdx < idx && "border-r-2 !border-r-primary",
                  dragOverIdx === idx && draggedIdx !== null && draggedIdx > idx && "border-l-2 !border-l-primary",
                )}
                data-testid={`tab-${tab.value}`}
                data-kb-drop-side={kbDropSide}
                data-kb-grabbed={isKbGrabbed ? "1" : "0"}
              >
                {tab.icon}
                {tab.label}
                {(kbDropLeft || kbDropRight) && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none absolute inset-y-1 w-0.5 rounded-full bg-primary shadow-sm animate-in fade-in zoom-in-95 duration-150",
                      kbDropLeft ? "left-0 -translate-x-1/2" : "right-0 translate-x-1/2",
                    )}
                    data-testid={`tab-drop-line-${tab.value}`}
                    data-side={kbDropSide}
                  />
                )}
              </TabsTrigger>
            </Fragment>
          );
        })}
      </TabsList>
    </>
  );
}

function useDraggableTabs(storageKey: string, defaultTabs: TabItem[]) {
  const [tabs, setTabs] = useState<TabItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_PREFIX + storageKey);
      if (saved) {
        const savedOrder: string[] = JSON.parse(saved);
        const tabMap = new Map(defaultTabs.map((t) => [t.value, t]));
        const ordered = savedOrder
          .filter((v) => tabMap.has(v))
          .map((v) => tabMap.get(v)!);
        const remaining = defaultTabs.filter((t) => !savedOrder.includes(t.value));
        return [...ordered, ...remaining];
      }
    } catch {}
    return defaultTabs;
  });

  const handleReorder = useCallback((newTabs: TabItem[]) => {
    setTabs(newTabs);
    try {
      localStorage.setItem(STORAGE_KEY_PREFIX + storageKey, JSON.stringify(newTabs.map((t) => t.value)));
    } catch {}
  }, [storageKey]);

  return { tabs, handleReorder };
}

export { DraggableTabsList, useDraggableTabs };
export type { TabItem };
