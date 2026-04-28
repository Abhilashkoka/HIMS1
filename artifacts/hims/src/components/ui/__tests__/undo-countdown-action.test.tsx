import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as ToastPrimitives from "@radix-ui/react-toast";
import {
  UndoCountdownAction,
  UNDO_COUNTDOWN_SECONDS,
  UNDO_TOAST_DISMISS_MS,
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
    // timer, so the label should be unchanged.
    expect(getButton().textContent).toBe("Undo (4s)");

    act(() => {
      fireEvent.mouseLeave(root);
    });
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(getButton().textContent).toBe("Undo (3s)");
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
