import { useEffect, useRef, useState } from "react";

import { ToastAction } from "@/components/ui/toast";

// ─────────────────────────────────────────────────────────────────────
// Shared "Undo (Ns) → Expired" countdown for recoverable destructive
// toasts.
//
// History
//   Task #422 — added the "Undo" affordance to the Default-view history
//     clear toast on the WebhookSubscriptions page.
//   Task #494 — wrapped that Undo button in a self-ticking countdown
//     ("Undo (Ns)") so admins could see at a glance how much of the
//     recovery window is left, then flip to a disabled "Expired" state
//     for the final second instead of the button just vanishing.
//     Mirrors Gmail/Slack.
//   Task #550 — paused both the visible countdown AND the auto-dismiss
//     timer in lockstep while the admin hovers/focuses the toast, so a
//     fresh Undo button can no longer flip to Expired the instant the
//     mouse leaves the toast.
//   Task #551 — lifted the component out of WebhookSubscriptions.tsx
//     into this shared module so every recoverable destructive toast
//     in HIMS can adopt the same legible recovery window with one
//     import. The constants (`UNDO_COUNTDOWN_SECONDS`,
//     `UNDO_TOAST_DISMISS_MS`) live here so callers don't accidentally
//     pick mismatched values that would let the visible countdown
//     finish either before or well after the auto-dismiss fires.
//
// Audit (Task #551)
//   Today the only destructive admin toast in HIMS that ships a
//   server-issued one-shot undo token — i.e. one we can actually
//   replay against the API on click — is the Default-view history
//   clear flow on the WebhookSubscriptions page. The other
//   destructive admin actions surveyed in HIMS (RBAC user/role
//   delete, saved-view chip delete, OPD/IPD record edits, inventory
//   batch deletes, pharmacy item deletes, etc.) either:
//     1. don't yet stage a server-side undo token, so wiring an Undo
//        button would be dishonest — there's nothing to replay; OR
//     2. already gate the destructive action behind a confirm dialog
//        that lets the admin back out before the mutation fires.
//   Adding server-side undo tokens to those flows is a separate,
//   per-feature backend change and is intentionally out of scope for
//   this lift. When a future task does add a token-backed undo to a
//   new destructive flow, it should drop in <UndoCountdownAction />
//   from this module so every "Undo" affordance reads the same way.

export const UNDO_COUNTDOWN_SECONDS = 11;
export const UNDO_TOAST_DISMISS_MS = 12_000;

// Task #1445 — user-level accessibility preference for how the held
// Undo countdown surfaces its paused state. The default ("text") keeps
// Task #574's inline "· paused" pip plus the dim. Low-vision and
// high-contrast admins may prefer:
//   - "glyph": a single discrete pause glyph (⏸) instead of a word —
//     fewer letters to parse, scans faster, plays well with screen
//     magnifiers that don't reflow narrow inline text.
//   - "dim-only": just the dim, no extra inline content at all — for
//     admins whose AT or theme already renders inline pips noisily.
// The polite screen-reader announcement ("Undo countdown paused" /
// "resumed") is identical across styles by design — the preference
// only changes the visible cue, never what the SR hears.
export type UndoPauseStyle = "text" | "glyph" | "dim-only";

export const UNDO_PAUSE_STYLE_STORAGE_KEY = "hims.undoPauseStyle";
export const UNDO_PAUSE_STYLE_DEFAULT: UndoPauseStyle = "text";
export const UNDO_PAUSE_STYLE_CHANGE_EVENT = "hims:undo-pause-style-change";

const UNDO_PAUSE_STYLES = new Set<UndoPauseStyle>([
  "text",
  "glyph",
  "dim-only",
]);

function readStoredPauseStyle(): UndoPauseStyle {
  if (typeof window === "undefined") return UNDO_PAUSE_STYLE_DEFAULT;
  try {
    const raw = window.localStorage.getItem(UNDO_PAUSE_STYLE_STORAGE_KEY);
    if (raw && UNDO_PAUSE_STYLES.has(raw as UndoPauseStyle)) {
      return raw as UndoPauseStyle;
    }
  } catch {
    // Storage may be unavailable (private mode, disabled cookies, etc.) —
    // fall through to the default rather than throwing into rendering.
  }
  return UNDO_PAUSE_STYLE_DEFAULT;
}

export function getUndoPauseStyle(): UndoPauseStyle {
  return readStoredPauseStyle();
}

export function setUndoPauseStyle(style: UndoPauseStyle): void {
  if (typeof window === "undefined") return;
  if (!UNDO_PAUSE_STYLES.has(style)) return;
  try {
    window.localStorage.setItem(UNDO_PAUSE_STYLE_STORAGE_KEY, style);
  } catch {
    // Best-effort persistence — still notify so any live toasts in the
    // same tab update immediately even if persistence failed.
  }
  // Notify in-tab listeners; the native `storage` event only fires
  // across tabs, so we dispatch our own event to keep open toasts in
  // the current tab in sync with the Settings page that just changed.
  try {
    window.dispatchEvent(new Event(UNDO_PAUSE_STYLE_CHANGE_EVENT));
  } catch {
    // CustomEvent fallback handled implicitly by `Event` in modern envs.
  }
}

export function useUndoPauseStyle(): UndoPauseStyle {
  const [style, setStyle] = useState<UndoPauseStyle>(() =>
    readStoredPauseStyle(),
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const sync = () => setStyle(readStoredPauseStyle());
    // Cross-tab updates land via the native storage event; same-tab
    // updates (Settings page) land via our custom event above.
    const onStorage = (e: StorageEvent) => {
      if (e.key === UNDO_PAUSE_STYLE_STORAGE_KEY) sync();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(UNDO_PAUSE_STYLE_CHANGE_EVENT, sync);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(UNDO_PAUSE_STYLE_CHANGE_EVENT, sync);
    };
  }, []);
  return style;
}

export interface UndoCountdownActionProps {
  seconds: number;
  dismissMs: number;
  onUndo: () => void;
  onDismiss: () => void;
  testId?: string;
  altText: string;
}

export function UndoCountdownAction({
  seconds,
  dismissMs,
  onUndo,
  onDismiss,
  testId,
  altText,
}: UndoCountdownActionProps) {
  const [remaining, setRemaining] = useState(seconds);
  // Task #574 — surface the held-timer state as React state so the
  // button label can grow a subtle "paused" cue (Gmail/Slack-style)
  // while the admin hovers or focuses the toast. The pause logic
  // itself still lives in refs (see below) because the ticker needs
  // to read the latest flags without re-subscribing; this state is a
  // derived, render-only mirror flipped from the same event handlers
  // so the visible indicator appears/disappears in lockstep with the
  // actual pause, never lagging a tick behind the timer.
  const [isPaused, setIsPaused] = useState(false);
  // Tri-state so the polite live region can emit an EXPLICIT
  // "resumed" announcement on unpause rather than just clearing to
  // an empty string (which some SR + browser combos won't reliably
  // read as a transition). We start at "idle" so the toast spawning
  // doesn't blurt anything; only real pause/resume transitions
  // produce announcements.
  const [pauseAnnouncement, setPauseAnnouncement] = useState<
    "idle" | "paused" | "resumed"
  >("idle");
  const actionRef = useRef<HTMLButtonElement | null>(null);
  // Refs (instead of state) drive the timer because pausing must take
  // effect on the very next tick without recreating the interval and
  // resetting our millisecond bookkeeping. `onDismiss` is captured the
  // same way so a parent re-render that hands us a new closure doesn't
  // tear down the active toast.
  //
  // Hover and focus are tracked as INDEPENDENT flags rather than a
  // single boolean: the timer pauses while either is true and only
  // resumes when neither is. A single shared paused flag would let a
  // mouseleave wipe out the pause while the admin still has keyboard
  // focus inside the toast (or vice versa), which would resume the
  // countdown while the admin is still actively engaged.
  const isHoveredRef = useRef(false);
  const hasFocusWithinRef = useRef(false);
  const onDismissRef = useRef(onDismiss);
  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);
  // Listen for hover/focus on the closest toast root (Radix renders
  // Toast.Root with role="status"; we fall back to the closest <li>
  // which is what the Toast Viewport wraps each toast in, so we never
  // accidentally bind to the action button itself and miss hovers
  // over the title/description). On mount we also seed both flags
  // from `:hover` / focused descendants — covers the edge case where
  // the toast spawns under the admin's cursor or under focus from a
  // keyboard-driven flow.
  useEffect(() => {
    const el = actionRef.current;
    if (!el) return;
    const root: HTMLElement | null =
      el.closest<HTMLElement>('[role="status"]') ??
      el.closest<HTMLElement>('[role="alert"]') ??
      el.closest<HTMLElement>("li");
    if (!root) return;
    // Task #574 — keep the visible "paused" indicator in lockstep with
    // the held timer by recomputing it from both flags every time
    // either changes. A naive `setIsPaused(true)` in onEnter / `false`
    // in onLeave would race: e.g. a mouseleave that fires while the
    // admin still has keyboard focus inside the toast would drop the
    // indicator even though the timer is still paused.
    const syncPaused = () => {
      const paused = isHoveredRef.current || hasFocusWithinRef.current;
      setIsPaused((prev) => {
        if (prev === paused) return prev;
        // Only announce on a real transition so the toast spawning
        // (or rapid mouse jitter that doesn't actually flip the
        // aggregate state) never blurts at the screen reader.
        setPauseAnnouncement(paused ? "paused" : "resumed");
        return paused;
      });
    };
    const onEnter = () => {
      isHoveredRef.current = true;
      syncPaused();
    };
    const onLeave = () => {
      isHoveredRef.current = false;
      syncPaused();
    };
    const onFocusIn = () => {
      hasFocusWithinRef.current = true;
      syncPaused();
    };
    const onFocusOut = (e: FocusEvent) => {
      // Only clear the focus-within flag when focus has actually left
      // the toast subtree — tabbing between buttons inside the same
      // toast must not flip it off. Hover state is independent and is
      // unaffected here.
      const next = e.relatedTarget as Node | null;
      if (!next || !root.contains(next)) {
        hasFocusWithinRef.current = false;
        syncPaused();
      }
    };
    if (typeof root.matches === "function" && root.matches(":hover")) {
      isHoveredRef.current = true;
    }
    if (
      typeof document !== "undefined" &&
      document.activeElement instanceof Node &&
      root.contains(document.activeElement)
    ) {
      hasFocusWithinRef.current = true;
    }
    syncPaused();
    root.addEventListener("mouseenter", onEnter);
    root.addEventListener("mouseleave", onLeave);
    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusout", onFocusOut);
    return () => {
      root.removeEventListener("mouseenter", onEnter);
      root.removeEventListener("mouseleave", onLeave);
      root.removeEventListener("focusin", onFocusIn);
      root.removeEventListener("focusout", onFocusOut);
    };
  }, []);
  useEffect(() => {
    // Single rAF-style poller drives both the visible "Undo (Ns)"
    // countdown and the paired auto-dismiss. We track real elapsed
    // time (performance.now delta) instead of decrementing fixed
    // amounts per tick so a paused → resumed cycle never silently
    // burns or doubles up wall-clock time. 200ms cadence is fast
    // enough that the visible second-counter feels responsive while
    // staying well under the 1s display granularity.
    let last =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    let remainingMs = seconds * 1000;
    let dismissRemainingMs = dismissMs;
    let dismissed = false;
    const id = window.setInterval(() => {
      const now =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      const delta = now - last;
      last = now;
      // Pause while the admin is engaged with the toast in EITHER
      // modality. Resuming requires both hover and focus-within to
      // be released — leaving with the mouse while still focused
      // (or vice versa) keeps the timer held.
      if (isHoveredRef.current || hasFocusWithinRef.current) return;
      remainingMs = Math.max(0, remainingMs - delta);
      dismissRemainingMs = Math.max(0, dismissRemainingMs - delta);
      const nextDisplay = Math.ceil(remainingMs / 1000);
      setRemaining((prev) => (prev === nextDisplay ? prev : nextDisplay));
      if (dismissRemainingMs <= 0 && !dismissed) {
        dismissed = true;
        window.clearInterval(id);
        onDismissRef.current();
      }
    }, 200);
    return () => window.clearInterval(id);
  }, [seconds, dismissMs]);
  const expired = remaining <= 0;
  // Task #574 — only show the "paused" cue while the countdown is
  // still live. Once Expired we suppress it: the timer can't be
  // unpaused into more time, so showing "Paused" alongside "Expired"
  // would be misleading.
  const showPausedHint = isPaused && !expired;
  // Task #1445 — read the per-admin accessibility preference for HOW
  // the held state is surfaced. "text" keeps the original "· paused"
  // pip + dim; "glyph" swaps the pip for a single ⏸ glyph; "dim-only"
  // drops the inline cue entirely and relies on the dim alone. The
  // polite SR announcement is unchanged across styles.
  const pauseStyle = useUndoPauseStyle();
  const dim = showPausedHint && pauseStyle !== "dim-only" ? 0.6 : undefined;
  // "dim-only" intentionally still dims the label as the held cue —
  // it's the OTHER two cues (the inline word / glyph) that this style
  // suppresses. Without keeping the dim, the held state would be
  // visually invisible.
  const dimOnlyDim =
    showPausedHint && pauseStyle === "dim-only" ? 0.6 : undefined;
  return (
    <>
      <ToastAction
        ref={actionRef}
        altText={altText}
        onClick={(e) => {
          if (expired) {
            // Defensive: button is also `disabled`, but if a click
            // somehow lands in the same tick the state flips, swallow
            // it so we never fire a doomed mutation that would 410.
            e.preventDefault();
            return;
          }
          onUndo();
        }}
        disabled={expired}
        data-testid={testId}
        data-paused={showPausedHint ? "true" : undefined}
        data-pause-style={showPausedHint ? pauseStyle : undefined}
        // Polite live region so screen readers announce the transition
        // to "Expired" without interrupting whatever the admin is doing.
        aria-live="polite"
      >
        {expired ? (
          "Expired"
        ) : showPausedHint ? (
          <>
            <span style={{ opacity: dim ?? dimOnlyDim }}>
              {`Undo (${remaining}s)`}
            </span>
            {pauseStyle === "text" && (
              <span
                aria-hidden="true"
                data-testid={testId ? `${testId}-paused-pip` : undefined}
                style={{ marginLeft: 6, opacity: 0.7, fontSize: "0.85em" }}
              >
                · paused
              </span>
            )}
            {pauseStyle === "glyph" && (
              <span
                aria-hidden="true"
                data-testid={testId ? `${testId}-paused-glyph` : undefined}
                style={{ marginLeft: 6, opacity: 0.7, fontSize: "0.9em" }}
              >
                ⏸
              </span>
            )}
          </>
        ) : (
          `Undo (${remaining}s)`
        )}
      </ToastAction>
      {/* Task #574 — dedicated polite live region for the pause/resume
          transition. Kept separate from the button's own aria-live so
          the "Expired" announcement and the "paused/resumed" announce-
          ment can't clobber each other, and so keyboard-only admins
          get a clear cue that the timer is held on purpose rather than
          stuck. Visually hidden via the standard sr-only recipe. */}
      <span
        data-testid={testId ? `${testId}-pause-live` : undefined}
        aria-live="polite"
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          padding: 0,
          margin: -1,
          overflow: "hidden",
          clip: "rect(0,0,0,0)",
          whiteSpace: "nowrap",
          border: 0,
        }}
      >
        {pauseAnnouncement === "paused" && showPausedHint
          ? "Undo countdown paused"
          : pauseAnnouncement === "resumed" && !showPausedHint
            ? "Undo countdown resumed"
            : ""}
      </span>
    </>
  );
}
