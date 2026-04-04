import * as React from "react";
import { useState, useRef, useCallback, useEffect } from "react";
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

  return (
    <TabsList className={cn("h-10 bg-transparent gap-0 p-0 w-max", className)}>
      {tabs.map((tab, idx) => (
        <TabsTrigger
          key={tab.value}
          value={tab.value}
          draggable
          onDragStart={(e) => handleDragStart(e, idx)}
          onDragEnd={handleDragEnd}
          onDragOver={(e) => handleDragOver(e, idx)}
          onDrop={(e) => handleDrop(e, idx)}
          className={cn(
            triggerClassName,
            "select-none cursor-grab active:cursor-grabbing",
            dragOverIdx === idx && draggedIdx !== null && draggedIdx < idx && "border-r-2 !border-r-primary",
            dragOverIdx === idx && draggedIdx !== null && draggedIdx > idx && "border-l-2 !border-l-primary",
          )}
        >
          {tab.icon}
          {tab.label}
        </TabsTrigger>
      ))}
    </TabsList>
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
