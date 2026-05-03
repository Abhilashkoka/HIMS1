import {
  summarizeSaveDialogPresence,
  type SharedViewPresenceEditorLike,
} from "@/lib/sharedViewPresence";

// Save-dialog presence banner. Splits other editors into active vs
// idle rows; suppresses the overwrite warning and softens chrome
// when every other editor is idle. `nowMs` is injectable so tests
// can pin the wall clock.
export function SaveDialogPresenceBanner({
  others,
  nowMs,
}: {
  others: SharedViewPresenceEditorLike[];
  nowMs?: number;
}) {
  if (others.length === 0) return null;

  const summary = summarizeSaveDialogPresence(others, nowMs ?? Date.now());
  const {
    active,
    idle,
    anyActive,
    activeNamesWithDuration,
    idleNamesWithDuration,
    ariaLabel,
  } = summary;

  // Bare name list kept for back-compat with callers/tests that
  // scrape `data-editor-names`.
  const names = others
    .map((e) => e.actorName?.trim() || "Another admin")
    .join(", ");

  return (
    <p
      className={`flex items-start gap-2 rounded-md border px-2 py-1.5 text-xs ${
        anyActive
          ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
          : "border-amber-200 bg-amber-50/60 text-amber-900/80 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200/80"
      }`}
      role="status"
      aria-label={ariaLabel}
      data-testid="text-saved-view-presence"
      data-editor-count={others.length}
      data-editor-any-active={anyActive ? "1" : "0"}
      data-editor-active-count={active.length}
      data-editor-idle-count={idle.length}
      data-editor-names={names}
      data-editor-active-names={activeNamesWithDuration}
      data-editor-idle-names={idleNamesWithDuration}
    >
      <span
        className={`mt-1 inline-block h-2 w-2 flex-shrink-0 rounded-full ${
          anyActive
            ? "bg-amber-500 animate-pulse"
            : "bg-amber-300 dark:bg-amber-700"
        }`}
        aria-hidden="true"
        data-testid="text-saved-view-presence-dot"
        data-editor-pulse={anyActive ? "1" : "0"}
      />
      <span className="flex-1 min-w-0 space-y-0.5">
        {anyActive && (
          <span
            className="block"
            data-testid="text-saved-view-presence-active"
          >
            <span data-testid="text-saved-view-presence-active-names">
              {activeNamesWithDuration}
            </span>
            {active.length === 1
              ? " is currently editing this shared view. Save now and you may overwrite their change."
              : " are currently editing this shared view. Save now and you may overwrite their changes."}
          </span>
        )}
        {idle.length > 0 && (
          <span
            className="block opacity-70"
            data-testid="text-saved-view-presence-idle"
          >
            <span data-testid="text-saved-view-presence-idle-names">
              {idleNamesWithDuration}
            </span>
            {idle.length === 1
              ? " has the dialog open but is idle."
              : " have the dialog open but are idle."}
          </span>
        )}
      </span>
    </p>
  );
}
