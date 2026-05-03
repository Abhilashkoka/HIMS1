import {
  editorInitialsFromName,
  summarizeSaveDialogPresence,
  type SharedViewPresenceEditorLike,
} from "@/lib/sharedViewPresence";

// Save-dialog presence banner. Splits other editors into active vs
// idle rows; suppresses the overwrite warning and softens chrome
// when every other editor is idle. `nowMs` is injectable so tests
// can pin the wall clock.
//
// Task #926: each editor now renders a small circular avatar before
// the name strings — when `avatarUrl` is present we show the photo,
// otherwise we fall back to the same uppercase initials the chip-row
// bubbles use (`editorInitialsFromName`). Styling intentionally
// mirrors the chip-row stack: h-4 w-4 rounded-full, ring-2 ring
// against the dialog background, bright amber when the editor is
// active and the faded amber treatment when the editor is idle so
// the dark-mode amber accent reads consistently across the page.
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
            className="flex flex-wrap items-center gap-1.5"
            data-testid="text-saved-view-presence-active"
          >
            <EditorAvatarStack editors={active} idle={false} />
            <span>
              <span data-testid="text-saved-view-presence-active-names">
                {activeNamesWithDuration}
              </span>
              {active.length === 1
                ? " is currently editing this shared view. Save now and you may overwrite their change."
                : " are currently editing this shared view. Save now and you may overwrite their changes."}
            </span>
          </span>
        )}
        {idle.length > 0 && (
          <span
            className="flex flex-wrap items-center gap-1.5 opacity-70"
            data-testid="text-saved-view-presence-idle"
          >
            <EditorAvatarStack editors={idle} idle={true} />
            <span>
              <span data-testid="text-saved-view-presence-idle-names">
                {idleNamesWithDuration}
              </span>
              {idle.length === 1
                ? " has the dialog open but is idle."
                : " have the dialog open but are idle."}
            </span>
          </span>
        )}
      </span>
    </p>
  );
}

// Small, horizontally-stacked avatars used in front of each row's
// name list. Mirrors the chip-row bubble shape (h-4 w-4 rounded
// ring) and amber palette so admins recognise the same presence
// affordance across the page. Negative spacing on the wrapper makes
// 2+ editors overlap cleanly without growing the row.
function EditorAvatarStack({
  editors,
  idle,
}: {
  editors: SharedViewPresenceEditorLike[];
  idle: boolean;
}) {
  if (editors.length === 0) return null;
  const baseClass =
    "inline-flex h-4 w-4 items-center justify-center rounded-full ring-2 ring-background";
  const imageWrapperClass = idle
    ? `${baseClass} overflow-hidden bg-amber-200 dark:bg-amber-900/50`
    : `${baseClass} overflow-hidden bg-amber-500 dark:bg-amber-400`;
  const initialsWrapperClass = idle
    ? `${baseClass} bg-amber-200 text-[9px] font-semibold leading-none text-amber-900 dark:bg-amber-900/50 dark:text-amber-200`
    : `${baseClass} bg-amber-500 text-[9px] font-semibold leading-none text-white dark:bg-amber-400 dark:text-amber-950`;
  return (
    <span
      className="inline-flex flex-shrink-0 items-center -space-x-1"
      aria-hidden="true"
      data-testid="text-saved-view-presence-avatars"
      data-editor-count={editors.length}
      data-editor-idle={idle ? "1" : "0"}
    >
      {editors.map((editor) => {
        const avatarUrl = editor.avatarUrl?.trim() ? editor.avatarUrl.trim() : null;
        const who = editor.actorName?.trim() || "Another admin";
        return (
          <span
            key={editor.userId}
            className={avatarUrl ? imageWrapperClass : initialsWrapperClass}
            data-testid={`avatar-saved-view-presence-${editor.userId}`}
            data-editor-has-photo={avatarUrl ? "1" : "0"}
            data-editor-idle={idle ? "1" : "0"}
            title={who}
          >
            {avatarUrl ? (
              <img
                src={avatarUrl}
                alt=""
                aria-hidden="true"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            ) : (
              editorInitialsFromName(editor.actorName)
            )}
          </span>
        );
      })}
    </span>
  );
}
