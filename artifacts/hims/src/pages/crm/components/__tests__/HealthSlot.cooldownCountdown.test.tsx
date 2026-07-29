import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

// Stub the data-fetching hooks the slot uses so we can drive the
// cross-user cooldown deadline directly without standing up a fake
// server. The history panel is closed by default, so its fetcher only
// needs to not blow up.
const accountHealthMock = vi.fn();
const recomputeMock = vi.fn();
const historyMock = vi.fn();
vi.mock("@/lib/crm/hooks", () => ({
  useAccountHealth: () => accountHealthMock(),
  useAccountHealthHistory: () => historyMock(),
  useRecomputeAccountHealth: (opts: unknown) => recomputeMock(opts),
  useSetRenewalAlertMute: () => ({ mutate: vi.fn(), isPending: false }),
}));

// Always grant the read + write permission so the slot renders and the
// in-card Refresh button is mounted (the cooldown countdown UI lives on
// that button — without it there is nothing under test).
vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => ({ can: () => true, isAdmin: true }),
}));

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));

import { HealthSlot } from "../HealthSlot";

const NOW = new Date("2026-05-27T12:00:00Z");

describe("HealthSlot per-account cooldown countdown", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.setSystemTime(NOW);
    historyMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: { entries: [] },
    });
    recomputeMock.mockReturnValue({
      mutate: vi.fn(),
      isPending: false,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    accountHealthMock.mockReset();
    recomputeMock.mockReset();
    historyMock.mockReset();
    toastMock.mockReset();
  });

  it("renders the Refresh label without a countdown when there's no recent refresh", () => {
    accountHealthMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        compositeScore: 72,
        scoreGrade: "B",
        computedAt: new Date(NOW.getTime() - 60 * 60_000).toISOString(),
        lastManualRefreshAt: null,
        lastManualRefreshByName: null,
      },
    });

    render(<HealthSlot accountId={42} />);
    const button = screen.getByTestId("health-slot-refresh") as HTMLButtonElement;
    expect(button).not.toBeDisabled();
    expect(button.textContent).toContain("Refresh");
    expect(button.textContent).not.toContain("Available in");
  });

  it("shows the same MM:SS 'Available in' countdown the bulk card uses, ticking each second", async () => {
    // A teammate refreshed 15 seconds ago; with the default 60s window
    // we expect a 45-second remaining countdown rendered as 00:45.
    const lastRefreshAt = new Date(NOW.getTime() - 15_000).toISOString();
    accountHealthMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        compositeScore: 81,
        scoreGrade: "A",
        computedAt: lastRefreshAt,
        lastManualRefreshAt: lastRefreshAt,
        lastManualRefreshByName: "Priya",
      },
    });

    render(<HealthSlot accountId={42} />);
    const button = screen.getByTestId("health-slot-refresh") as HTMLButtonElement;
    expect(button).toBeDisabled();
    expect(button.textContent).toContain("Available in 00:45");
    expect(button.getAttribute("aria-label")).toContain("00:45");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(button.textContent).toContain("Available in 00:44");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(44_000);
    });
    expect(button).not.toBeDisabled();
    expect(button.textContent).toContain("Refresh");
    expect(button.textContent).not.toContain("Available in");
  });

  it("locks the button out using the server's nextAvailableAt when a 429 lands", async () => {
    accountHealthMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        compositeScore: 50,
        scoreGrade: "C",
        computedAt: new Date(NOW.getTime() - 24 * 60 * 60_000).toISOString(),
        // No cached cross-user refresh — the only cooldown signal in
        // this test comes from the simulated 429 response.
        lastManualRefreshAt: null,
        lastManualRefreshByName: null,
      },
    });

    // Capture the onError option so we can fire it as if the mutation
    // had returned a 429 carrying `nextAvailableAt` two minutes out.
    let capturedOnError:
      | ((err: { status: number; body: { error: string; nextAvailableAt: string } }) => void)
      | null = null;
    recomputeMock.mockImplementation((opts: any) => {
      capturedOnError = opts?.onError ?? null;
      return { mutate: vi.fn(), isPending: false };
    });

    render(<HealthSlot accountId={42} />);
    const button = screen.getByTestId("health-slot-refresh") as HTMLButtonElement;
    expect(button).not.toBeDisabled();

    await act(async () => {
      capturedOnError?.({
        status: 429,
        body: {
          error: "Wait 120 s before refreshing again.",
          nextAvailableAt: new Date(NOW.getTime() + 2 * 60_000).toISOString(),
        },
      });
    });

    expect(button).toBeDisabled();
    expect(button.textContent).toContain("Available in 02:00");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(button.textContent).toContain("Available in 01:59");

    // The 429 toast must surface the retry-after wall-clock + MM:SS
    // countdown — not just the bare server error — so the admin sees
    // the same retry guidance the button now shows.
    expect(toastMock).toHaveBeenCalled();
    const toastCall = toastMock.mock.calls.at(-1)?.[0] as
      | { variant?: string; description?: string }
      | undefined;
    expect(toastCall?.variant).toBe("destructive");
    expect(toastCall?.description ?? "").toMatch(/Try again in 0[12]:\d{2}/);
  });
});
