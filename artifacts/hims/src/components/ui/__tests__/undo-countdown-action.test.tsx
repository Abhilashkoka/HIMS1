import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as ToastPrimitives from "@radix-ui/react-toast";
import {
  UndoCountdownAction,
  UNDO_COUNTDOWN_SECONDS,
  UNDO_PAUSE_STYLE_STORAGE_KEY,
  UNDO_TOAST_DISMISS_MS,
  setUndoPauseStyle,
} from "../undo-countdown-action";

function renderCountdown(opts: {
  seconds?: number;
  dismissMs?: number;
  onUndo?: () => void;
  onDismiss?: () => void;
} = {}) {
  const seconds = opts.seconds ?? UNDO_COUNTDOWN_SECONDS;
  // Default dismissMs slightly longer than the visible countdown so the
  // "Expired" tail is observable before the toast auto-closes — same
  // contract the production callers use.
  const dismissMs = opts.dismissMs ?? UNDO_TOAST_DISMISS_MS;
  const onUndo = opts.onUndo ?? vi.fn();
  const onDismiss = opts.onDismiss ?? vi.fn();
  const utils = render(
    <ToastPrimitives.Provider>
      <ToastPrimitives.Root open>
        <UndoCountdownAction
          seconds={seconds}
          dismissMs={dismissMs}
          onUndo={onUndo}
          onDismiss={onDismiss}
          testId="undo-countdown"
          altText="Undo"
        />
      </ToastPrimitives.Root>
      <ToastPrimitives.Viewport />
    </ToastPrimitives.Provider>,
  );
  return { ...utils, onUndo, onDismiss };
}

function getButton() {
  return screen.getByTestId("undo-countdown") as HTMLButtonElement;
}

beforeEach(() => {
  // The component derives elapsed time from `performance.now()` (with a
  // `Date.now()` fallback) rather than counting interval ticks, so the
  // fake timers must also virtualise `performance` and `Date` for
  // `vi.advanceTimersByTime` to actually move the displayed countdown.
  vi.useFakeTimers({
    toFake: [
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
      "performance",
      "Date",
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  // Reset the Task #1445 pause-style preference between tests so the
  // default-style suite above never sees a leaked "glyph"/"dim-only"
  // selection from the suite below (or vice versa).
  try {
    window.localStorage.removeItem(UNDO_PAUSE_STYLE_STORAGE_KEY);
  } catch {
    /* ignore */
  }
});

describe("UndoCountdownAction", () => {
  it("renders the initial Undo (Ns) label and is enabled", () => {
    renderCountdown({ seconds: 3 });
    const btn = getButton();
    expect(btn.textContent).toBe("Undo (3s)");
    expect(btn).not.toBeDisabled();
  });

  it("decrements the countdown by one each second", () => {
    renderCountdown({ seconds: 3 });
    expect(getButton().textContent).toBe("Undo (3s)");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(getButton().textContent).toBe("Undo (2s)");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(getButton().textContent).toBe("Undo (1s)");
    expect(getButton()).not.toBeDisabled();
  });

  it("shows Expired and disables the button once the countdown elapses", () => {
    renderCountdown({ seconds: 2, dismissMs: 5_000 });
    expect(getButton().textContent).toBe("Undo (2s)");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(getButton().textContent).toBe("Undo (1s)");
    expect(getButton()).not.toBeDisabled();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(getButton().textContent).toBe("Expired");
    expect(getButton()).toBeDisabled();
  });

  it("walks the full label sequence Undo (Ns) -> Undo (1s) -> Expired", () => {
    renderCountdown({ seconds: 4, dismissMs: 10_000 });
    const labels: string[] = [getButton().textContent ?? ""];
    for (let i = 0; i < 5; i++) {
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      labels.push(getButton().textContent ?? "");
    }
    expect(labels).toEqual([
      "Undo (4s)",
      "Undo (3s)",
      "Undo (2s)",
      "Undo (1s)",
      "Expired",
      "Expired",
    ]);
    expect(getButton()).toBeDisabled();
  });

  it("stops ticking after Expired so the label does not regress or churn", () => {
    renderCountdown({ seconds: 1, dismissMs: 30_000 });
    expect(getButton().textContent).toBe("Undo (1s)");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(getButton().textContent).toBe("Expired");

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(getButton().textContent).toBe("Expired");
    expect(getButton()).toBeDisabled();
  });

  it("invokes onUndo when clicked before the countdown elapses", () => {
    const onUndo = vi.fn();
    renderCountdown({ seconds: 3, onUndo });
    fireEvent.click(getButton());
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("swallows clicks once Expired so a doomed mutation never fires", () => {
    const onUndo = vi.fn();
    renderCountdown({ seconds: 1, dismissMs: 30_000, onUndo });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(getButton().textContent).toBe("Expired");
    fireEvent.click(getButton());
    expect(onUndo).not.toHaveBeenCalled();
  });

  it("invokes onDismiss exactly once when the auto-dismiss window elapses", () => {
    const onDismiss = vi.fn();
    renderCountdown({ seconds: 2, dismissMs: 3_000, onDismiss });
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(2_500);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    // Subsequent ticks must not re-fire the dismiss handler.
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("pauses the countdown while the toast is hovered and resumes on mouseleave", () => {
    renderCountdown({ seconds: 5, dismissMs: 30_000 });
    const root = getButton().closest("li") as HTMLElement;
    expect(root).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(getButton().textContent).toBe("Undo (4s)");

    act(() => {
      fireEvent.mouseEnter(root);
    });
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    // Hover holds both the visible countdown AND the auto-dismiss
    // timer, so the seconds-counter portion of the label should be
    // unchanged. Task #574 additionally appends a "· paused" pip
    // while held, which is asserted separately below.
    expect(getButton().textContent).toBe("Undo (4s)· paused");

    act(() => {
      fireEvent.mouseLeave(root);
    });
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(getButton().textContent).toBe("Undo (3s)");
  });

  it("holds the auto-dismiss in lockstep with the visible countdown while hovered", () => {
    // Task #576 — the hover pause test above proves the visible label
    // freezes, but the contract from Task #550 is that the *auto-dismiss*
    // timer is also held so the toast can't vanish while the admin is
    // still mid-recovery. Use a tight dismissMs (3s) so that without the
    // pause it would absolutely fire inside the hovered window, then
    // assert onDismiss never lands until after we release the hover.
    const onDismiss = vi.fn();
    renderCountdown({ seconds: 5, dismissMs: 3_000, onDismiss });
    const root = getButton().closest("li") as HTMLElement;
    expect(root).not.toBeNull();

    act(() => {
      fireEvent.mouseEnter(root);
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    // Both timers are held while hovered — far past the 3s dismiss
    // window — and the dismiss handler must not have fired. Task #574
    // additionally appends a "· paused" pip to the held label.
    expect(getButton().textContent).toBe("Undo (5s)· paused");
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => {
      fireEvent.mouseLeave(root);
    });
    // Once released, the auto-dismiss resumes from where it paused
    // (3s remaining) — not from zero — and fires after that residual.
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("pauses the countdown while focus is inside the toast and resumes when focus leaves", () => {
    // Render a sibling button outside the toast so we have a legitimate
    // focus target to move to when we want to release the focus-within
    // pause. Without an external target, `focusout` would have a null
    // relatedTarget and the component would correctly treat that as
    // focus leaving the toast — but that's not the realistic admin
    // flow we want to lock in.
    const onDismiss = vi.fn();
    render(
      <>
        <ToastPrimitives.Provider>
          <ToastPrimitives.Root open>
            <UndoCountdownAction
              seconds={5}
              dismissMs={30_000}
              onUndo={vi.fn()}
              onDismiss={onDismiss}
              testId="undo-countdown"
              altText="Undo"
            />
          </ToastPrimitives.Root>
          <ToastPrimitives.Viewport />
        </ToastPrimitives.Provider>
        <button type="button" data-testid="outside-target">
          outside
        </button>
      </>,
    );
    const btn = screen.getByTestId("undo-countdown") as HTMLButtonElement;
    const outside = screen.getByTestId("outside-target") as HTMLButtonElement;

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(btn.textContent).toBe("Undo (4s)");

    act(() => {
      btn.focus();
      // jsdom doesn't always emit focusin from .focus() the way browsers
      // do; fire it explicitly so the closest-root listener observes it.
      fireEvent.focusIn(btn);
    });
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    // Focus-within holds the visible countdown (with Task #574's
    // "· paused" pip appended).
    expect(btn.textContent).toBe("Undo (4s)· paused");

    act(() => {
      outside.focus();
      fireEvent.focusOut(btn, { relatedTarget: outside });
    });
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    // Resumes once focus has actually left the toast subtree.
    expect(btn.textContent).toBe("Undo (3s)");
  });

  it("keeps the timer paused when focus tabs between buttons inside the same toast", () => {
    // Render a second focusable element *inside* the toast root so we
    // can simulate the admin tabbing between the Undo button and a
    // sibling control inside the same toast. A focusout whose
    // relatedTarget is still inside the toast must NOT resume the
    // timer — that's the bug Task #550 fixed and Task #576 is locking
    // in.
    render(
      <ToastPrimitives.Provider>
        <ToastPrimitives.Root open>
          <UndoCountdownAction
            seconds={5}
            dismissMs={30_000}
            onUndo={vi.fn()}
            onDismiss={vi.fn()}
            testId="undo-countdown"
            altText="Undo"
          />
          <button type="button" data-testid="inside-sibling">
            close
          </button>
        </ToastPrimitives.Root>
        <ToastPrimitives.Viewport />
      </ToastPrimitives.Provider>,
    );
    const btn = screen.getByTestId("undo-countdown") as HTMLButtonElement;
    const sibling = screen.getByTestId("inside-sibling") as HTMLButtonElement;
    const root = btn.closest("li") as HTMLElement;
    expect(root).not.toBeNull();
    expect(root.contains(sibling)).toBe(true);

    act(() => {
      btn.focus();
      fireEvent.focusIn(btn);
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(btn.textContent).toBe("Undo (5s)· paused");

    // Tab from the Undo button onto the sibling — relatedTarget is
    // still inside the toast, so focus-within must stay true.
    act(() => {
      sibling.focus();
      fireEvent.focusOut(btn, { relatedTarget: sibling });
      fireEvent.focusIn(sibling);
    });
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    // Still paused — tabbing inside the toast didn't resume. Task #574
    // keeps the "· paused" pip visible across the intra-toast tab.
    expect(btn.textContent).toBe("Undo (5s)· paused");
  });

  it("holds the auto-dismiss in lockstep while focus is inside the toast", () => {
    // Companion to the hover-lockstep test — same contract but driven
    // by keyboard focus instead of pointer hover.
    const onDismiss = vi.fn();
    render(
      <>
        <ToastPrimitives.Provider>
          <ToastPrimitives.Root open>
            <UndoCountdownAction
              seconds={5}
              dismissMs={3_000}
              onUndo={vi.fn()}
              onDismiss={onDismiss}
              testId="undo-countdown"
              altText="Undo"
            />
          </ToastPrimitives.Root>
          <ToastPrimitives.Viewport />
        </ToastPrimitives.Provider>
        <button type="button" data-testid="outside-target">
          outside
        </button>
      </>,
    );
    const btn = screen.getByTestId("undo-countdown") as HTMLButtonElement;
    const outside = screen.getByTestId("outside-target") as HTMLButtonElement;

    act(() => {
      btn.focus();
      fireEvent.focusIn(btn);
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(btn.textContent).toBe("Undo (5s)· paused");
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => {
      outside.focus();
      fireEvent.focusOut(btn, { relatedTarget: outside });
    });
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("still reaches the Expired terminal state once both timers complete after a pause", () => {
    // The hover/focus pauses must defer — not skip — the eventual
    // Expired transition. After holding through several recovery
    // windows we still expect the button to flip to "Expired" once
    // the residual time elapses, and the auto-dismiss to fire once
    // its residual elapses too.
    const onDismiss = vi.fn();
    renderCountdown({ seconds: 2, dismissMs: 3_000, onDismiss });
    const root = getButton().closest("li") as HTMLElement;
    expect(root).not.toBeNull();

    act(() => {
      fireEvent.mouseEnter(root);
    });
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    // Still the original label, still alive (Task #574 appends the
    // "· paused" pip to the held label).
    expect(getButton().textContent).toBe("Undo (2s)· paused");
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => {
      fireEvent.mouseLeave(root);
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(getButton().textContent).toBe("Expired");
    expect(getButton()).toBeDisabled();
    // Auto-dismiss had 3s residual when we released, so it has not
    // fired yet at 2s past release.
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(getButton().textContent).toBe("Expired");
  });

  // Task #574 — Mature undo affordances (Gmail/Slack) show a small
  // "paused" cue while the timer is held so the admin knows the
  // countdown is held on purpose rather than stuck. These tests pin
  // the cue's visible + screen-reader behaviour.
  it("shows a 'paused' pip on the button and announces it to screen readers while hovered", () => {
    renderCountdown({ seconds: 5, dismissMs: 30_000 });
    const btn = getButton();
    const root = btn.closest("li") as HTMLElement;
    expect(root).not.toBeNull();
    // Not paused initially.
    expect(btn.getAttribute("data-paused")).toBeNull();
    expect(screen.queryByTestId("undo-countdown-paused-pip")).toBeNull();
    expect(
      screen.getByTestId("undo-countdown-pause-live").textContent,
    ).toBe("");

    act(() => {
      fireEvent.mouseEnter(root);
    });
    // Cue appears immediately on hover, in lockstep with the held timer.
    expect(btn.getAttribute("data-paused")).toBe("true");
    expect(screen.getByTestId("undo-countdown-paused-pip").textContent).toBe(
      "· paused",
    );
    expect(btn.textContent).toBe("Undo (5s)· paused");
    expect(
      screen.getByTestId("undo-countdown-pause-live").textContent,
    ).toBe("Undo countdown paused");

    act(() => {
      fireEvent.mouseLeave(root);
    });
    // Cue disappears the moment the admin moves away.
    expect(btn.getAttribute("data-paused")).toBeNull();
    expect(screen.queryByTestId("undo-countdown-paused-pip")).toBeNull();
    expect(btn.textContent).toBe("Undo (5s)");
    // Explicit resumed announcement so SR + browser combos that
    // don't reliably read a clear-to-empty as a transition still
    // get told the timer is live again.
    expect(
      screen.getByTestId("undo-countdown-pause-live").textContent,
    ).toBe("Undo countdown resumed");
  });

  it("keeps the 'paused' cue while focus remains in the toast even after the mouse leaves", () => {
    renderCountdown({ seconds: 5, dismissMs: 30_000 });
    const btn = getButton();
    const root = btn.closest("li") as HTMLElement;

    act(() => {
      fireEvent.mouseEnter(root);
      fireEvent.focusIn(root, { target: btn });
    });
    expect(btn.getAttribute("data-paused")).toBe("true");

    // Mouseleave while focus is still inside the toast must NOT drop
    // the cue (or unpause the timer) — same independence guarantee as
    // the underlying pause flags.
    act(() => {
      fireEvent.mouseLeave(root);
    });
    expect(btn.getAttribute("data-paused")).toBe("true");

    // Once focus actually leaves the toast subtree, the cue clears.
    act(() => {
      fireEvent.focusOut(root, { relatedTarget: document.body });
    });
    expect(btn.getAttribute("data-paused")).toBeNull();
  });

  it("does not show the 'paused' cue once the countdown has Expired", () => {
    renderCountdown({ seconds: 1, dismissMs: 30_000 });
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    const btn = getButton();
    expect(btn.textContent).toBe("Expired");
    const root = btn.closest("li") as HTMLElement;
    act(() => {
      fireEvent.mouseEnter(root);
    });
    // Showing "Paused" next to "Expired" would be misleading — the
    // timer can't be unpaused into more time.
    expect(btn.getAttribute("data-paused")).toBeNull();
    expect(btn.textContent).toBe("Expired");
    expect(
      screen.getByTestId("undo-countdown-pause-live").textContent,
    ).toBe("");
  });

  // Task #1445 — admins can pick a calmer pause indicator. The default
  // ("text") keeps the inline "· paused" pip — already pinned by the
  // tests above. These cover the two alternative styles plus the live-
  // update contract when the preference flips while a toast is open.
  it("renders a single ⏸ glyph instead of the inline word when the 'glyph' style is selected", () => {
    setUndoPauseStyle("glyph");
    renderCountdown({ seconds: 5, dismissMs: 30_000 });
    const btn = getButton();
    const root = btn.closest("li") as HTMLElement;
    act(() => {
      fireEvent.mouseEnter(root);
    });
    expect(btn.getAttribute("data-paused")).toBe("true");
    expect(btn.getAttribute("data-pause-style")).toBe("glyph");
    // The pip is suppressed; the glyph takes its place. Both are
    // aria-hidden — the polite live region carries the SR cue.
    expect(screen.queryByTestId("undo-countdown-paused-pip")).toBeNull();
    const glyph = screen.getByTestId("undo-countdown-paused-glyph");
    expect(glyph.textContent).toBe("⏸");
    expect(glyph.getAttribute("aria-hidden")).toBe("true");
    expect(btn.textContent).toBe("Undo (5s)⏸");
    // SR announcement is unchanged across styles — that's the whole
    // point of this preference.
    expect(
      screen.getByTestId("undo-countdown-pause-live").textContent,
    ).toBe("Undo countdown paused");
  });

  it("suppresses both the inline pip and the glyph when the 'dim-only' style is selected", () => {
    setUndoPauseStyle("dim-only");
    renderCountdown({ seconds: 5, dismissMs: 30_000 });
    const btn = getButton();
    const root = btn.closest("li") as HTMLElement;
    act(() => {
      fireEvent.mouseEnter(root);
    });
    expect(btn.getAttribute("data-paused")).toBe("true");
    expect(btn.getAttribute("data-pause-style")).toBe("dim-only");
    expect(screen.queryByTestId("undo-countdown-paused-pip")).toBeNull();
    expect(screen.queryByTestId("undo-countdown-paused-glyph")).toBeNull();
    // Only the countdown text — no trailing inline cue at all.
    expect(btn.textContent).toBe("Undo (5s)");
    // SR announcement is still emitted so the held state is never
    // silent for assistive tech even when the visible cue is just dim.
    expect(
      screen.getByTestId("undo-countdown-pause-live").textContent,
    ).toBe("Undo countdown paused");
  });

  it("falls back to the default 'text' style when storage holds an unknown value", () => {
    // Defends against a future stale value (renamed option, bug in
    // settings UI, manual localStorage edit) silently disabling the
    // held cue. Unknown values must coerce to the documented default.
    window.localStorage.setItem(UNDO_PAUSE_STYLE_STORAGE_KEY, "rainbow");
    renderCountdown({ seconds: 5, dismissMs: 30_000 });
    const btn = getButton();
    const root = btn.closest("li") as HTMLElement;
    act(() => {
      fireEvent.mouseEnter(root);
    });
    expect(btn.getAttribute("data-pause-style")).toBe("text");
    expect(btn.textContent).toBe("Undo (5s)· paused");
  });

  it("updates an open toast live when the admin changes the pause style in another tab", () => {
    // Settings page lives on the same tab as the toast (same-tab
    // updates use our custom event), but admins also commonly keep
    // Settings open in a second tab. The hook listens to the native
    // `storage` event so the open toast picks up the change without
    // requiring a page reload.
    renderCountdown({ seconds: 5, dismissMs: 30_000 });
    const btn = getButton();
    const root = btn.closest("li") as HTMLElement;
    act(() => {
      fireEvent.mouseEnter(root);
    });
    expect(btn.textContent).toBe("Undo (5s)· paused");
    act(() => {
      window.localStorage.setItem(UNDO_PAUSE_STYLE_STORAGE_KEY, "glyph");
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: UNDO_PAUSE_STYLE_STORAGE_KEY,
          newValue: "glyph",
        }),
      );
    });
    expect(btn.textContent).toBe("Undo (5s)⏸");
    expect(screen.queryByTestId("undo-countdown-paused-pip")).toBeNull();
    expect(
      screen.getByTestId("undo-countdown-paused-glyph"),
    ).not.toBeNull();
  });

  it("updates an open toast live when the admin changes the pause style in the same tab", () => {
    // Same-tab update path — Settings page calls setUndoPauseStyle()
    // which dispatches our custom event. The open toast must reflect
    // the change immediately (no reload, no remount).
    renderCountdown({ seconds: 5, dismissMs: 30_000 });
    const btn = getButton();
    const root = btn.closest("li") as HTMLElement;
    act(() => {
      fireEvent.mouseEnter(root);
    });
    expect(btn.textContent).toBe("Undo (5s)· paused");
    act(() => {
      setUndoPauseStyle("dim-only");
    });
    expect(btn.textContent).toBe("Undo (5s)");
    expect(screen.queryByTestId("undo-countdown-paused-pip")).toBeNull();
    expect(screen.queryByTestId("undo-countdown-paused-glyph")).toBeNull();
    // Held state must remain machine-readable for tests / styling
    // hooks even when the inline cue is suppressed.
    expect(btn.getAttribute("data-paused")).toBe("true");
    expect(btn.getAttribute("data-pause-style")).toBe("dim-only");
  });

  it("exports recovery-window constants so callers cannot pick mismatched values", () => {
    // Co-locating the constants with the component is the whole point
    // of the lift — protect against an accidental future re-introduction
    // of per-page magic numbers that would let the visible countdown
    // and the auto-dismiss drift apart.
    expect(UNDO_COUNTDOWN_SECONDS).toBeGreaterThan(0);
    expect(UNDO_TOAST_DISMISS_MS).toBeGreaterThanOrEqual(
      UNDO_COUNTDOWN_SECONDS * 1000,
    );
  });
});
