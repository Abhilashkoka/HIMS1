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
    const onEnter = () => {
      isHoveredRef.current = true;
    };
    const onLeave = () => {
      isHoveredRef.current = false;
    };
    const onFocusIn = () => {
      hasFocusWithinRef.current = true;
    };
    const onFocusOut = (e: FocusEvent) => {
      // Only clear the focus-within flag when focus has actually left
      // the toast subtree — tabbing between buttons inside the same
      // toast must not flip it off. Hover state is independent and is
      // unaffected here.
      const next = e.relatedTarget as Node | null;
      if (!next || !root.contains(next)) {
        hasFocusWithinRef.current = false;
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
  return (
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
      // Polite live region so screen readers announce the transition
      // to "Expired" without interrupting whatever the admin is doing.
      aria-live="polite"
    >
      {expired ? "Expired" : `Undo (${remaining}s)`}
    </ToastAction>
  );
}
