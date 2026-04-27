import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import * as ToastPrimitives from "@radix-ui/react-toast";
import { UndoCountdownAction } from "../WebhookSubscriptions";

function renderCountdown(seconds: number, onUndo = vi.fn()) {
  const utils = render(
    <ToastPrimitives.Provider>
      <ToastPrimitives.Root open>
        <UndoCountdownAction
          seconds={seconds}
          onUndo={onUndo}
          testId="undo-countdown"
          altText="Undo clearing default-view history"
        />
      </ToastPrimitives.Root>
      <ToastPrimitives.Viewport />
    </ToastPrimitives.Provider>,
  );
  return { ...utils, onUndo };
}

function getButton() {
  return screen.getByTestId("undo-countdown") as HTMLButtonElement;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("UndoCountdownAction", () => {
  it("renders the initial Undo (Ns) label and is enabled", () => {
    renderCountdown(3);
    const btn = getButton();
    expect(btn.textContent).toBe("Undo (3s)");
    expect(btn).not.toBeDisabled();
  });

  it("decrements the countdown by one each second", () => {
    renderCountdown(3);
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
    renderCountdown(2);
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
    renderCountdown(4);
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
    renderCountdown(1);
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
});
