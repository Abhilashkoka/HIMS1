import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

// Stub the two react-query hooks the admin card uses so we can drive
// the cooldown deadline directly without standing up a fake server.
// `useLastBulkAccountHealth` is the only signal that matters for this
// test; `useRecentBulkAccountHealthRuns` just needs to not blow up.
const lastRunMock = vi.fn();
const recentRunsMock = vi.fn();
vi.mock("@/lib/crm/hooks", async () => {
  const actual = await vi.importActual<typeof import("@/lib/crm/hooks")>(
    "@/lib/crm/hooks",
  );
  return {
    ...actual,
    useLastBulkAccountHealth: () => lastRunMock(),
    useRecentBulkAccountHealthRuns: () => recentRunsMock(),
    // The card also renders a "Last cleanup: …" line backed by its own
    // react-query hook. This test isn't about that line, so stub it to a
    // settled empty state — otherwise it hits the real `useQuery` with no
    // QueryClientProvider in the render tree and throws.
    useLastHealthRecomputeCleanup: () => ({
      isLoading: false,
      isError: false,
      data: null,
    }),
  };
});

import { HealthRecomputeAdminCard } from "../Reports";

const NOW = new Date("2026-04-30T12:00:00Z");

describe("HealthRecomputeAdminCard cooldown countdown", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.setSystemTime(NOW);
    recentRunsMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: { runs: [] },
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    lastRunMock.mockReset();
    recentRunsMock.mockReset();
  });

  it("ticks the button label down each second and re-enables it without refetching", async () => {
    const nextAvailableAt = new Date(NOW.getTime() + 2 * 60_000).toISOString();
    lastRunMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        lastRun: {
          id: 1,
          completedAt: new Date(NOW.getTime() - 60_000).toISOString(),
          ok: 5,
          failed: 0,
          total: 5,
          triggerSource: "manual",
          triggeredByName: "Alex Admin",
        },
        nextAvailableAt,
      },
    });

    const mutate = vi.fn();
    render(
      <HealthRecomputeAdminCard
        recomputeAll={{ mutate, isPending: false }}
        serverNextAvailableAt={null}
      />,
    );

    const button = screen.getByTestId(
      "button-recompute-all-health",
    ) as HTMLButtonElement;
    expect(button).toBeDisabled();
    expect(button.textContent).toContain("Available in 02:00");

    // One tick later the countdown should have decremented by a second
    // — proving the live clock isn't waiting on a refetch.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(button.textContent).toContain("Available in 01:59");
    expect(button).toBeDisabled();

    // Halfway through the cooldown the countdown should still be live.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000);
    });
    expect(button.textContent).toContain("Available in 01:00");

    // After the deadline elapses the button must re-enable itself
    // without any refetch / remount.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(button).not.toBeDisabled();
    expect(button.textContent).toContain("Recompute all health scores");
    expect(mutate).not.toHaveBeenCalled();
  });

  it("uses the 429-driven deadline when it is later than the cached one", async () => {
    const cachedNext = new Date(NOW.getTime() + 30_000).toISOString();
    const serverNext = new Date(NOW.getTime() + 5 * 60_000).toISOString();
    lastRunMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        lastRun: {
          id: 2,
          completedAt: new Date(NOW.getTime() - 1_000).toISOString(),
          ok: 1,
          failed: 0,
          total: 1,
          triggerSource: "scheduled",
          triggeredByName: null,
        },
        nextAvailableAt: cachedNext,
      },
    });

    render(
      <HealthRecomputeAdminCard
        recomputeAll={{ mutate: vi.fn(), isPending: false }}
        serverNextAvailableAt={serverNext}
      />,
    );

    const button = screen.getByTestId(
      "button-recompute-all-health",
    ) as HTMLButtonElement;
    expect(button.textContent).toContain("Available in 05:00");
    expect(button).toBeDisabled();
  });
});
