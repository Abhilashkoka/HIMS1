import {
  summarizeHiddenEditorsForOverflow,
  type SharedViewPresenceEditorLike,
} from "@/lib/sharedViewPresence";

// Task #450: the "+N" overflow bubble on the Webhooks chip-row
// avatar stack. Extracted into a tiny presentational component so
// the active/idle treatment + tooltip wiring can be exercised by a
// focused component test without standing up the full
// WebhookSubscriptions page.
//
// Behaviour:
//   * Fades to the same bg-amber-200 / opacity-70 treatment as the
//     visible idle bubbles when EVERY hidden editor is idle.
//   * Stays bright (bg-amber-500) when at least one hidden editor
//     is still actively typing — so a chip whose only active editor
//     happens to be hidden behind the overflow doesn't read as
//     "everyone is idle".
//   * Carries `data-editor-idle` and `data-hidden-editor-count`
//     attributes for tests / styling, mirroring the per-editor
//     bubbles.
//   * Exposes a `title` listing each hidden editor as
//     "Name (~Xm, idle)" / "Name (~Xm)" / "Name" so hovering
//     surfaces the per-editor truth without a click.
export type SharedViewOverflowEditorBubbleProps = {
  viewName: string;
  hidden: SharedViewPresenceEditorLike[];
  // Injectable for deterministic tests; defaults to the wall clock.
  nowMs?: number;
};

export function SharedViewOverflowEditorBubble({
  viewName,
  hidden,
  nowMs,
}: SharedViewOverflowEditorBubbleProps) {
  if (hidden.length === 0) return null;
  const { allIdle, titleText } = summarizeHiddenEditorsForOverflow(
    hidden,
    nowMs ?? Date.now(),
  );
  const className = allIdle
    ? "inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-200 px-1 text-[9px] font-semibold leading-none text-amber-900 opacity-70 ring-2 ring-background dark:bg-amber-900/50 dark:text-amber-200"
    : "inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-semibold leading-none text-white ring-2 ring-background dark:bg-amber-400 dark:text-amber-950";
  return (
    <span
      aria-hidden="true"
      className={className}
      data-testid={`avatar-overflow-editing-saved-view-${viewName}`}
      data-editor-idle={allIdle ? "1" : "0"}
      data-hidden-editor-count={hidden.length}
      title={titleText}
    >
      +{hidden.length}
    </span>
  );
}
