import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// Stub the bulk-recompute hooks the admin card uses; we only care about
// the cooldown notification toggle here, not the rest of the card.
const lastRunMock = vi.fn();
const recentRunsMock = vi.fn();
const cleanupMock = vi.fn(() => ({ isLoading: false, isError: false, data: null }));
vi.mock("@/lib/crm/hooks", async () => {
  const actual = await vi.importActual<typeof import("@/lib/crm/hooks")>(
    "@/lib/crm/hooks",
  );
  return {
    ...actual,
    useLastBulkAccountHealth: () => lastRunMock(),
    useRecentBulkAccountHealthRuns: () => recentRunsMock(),
    useLastHealthRecomputeCleanup: () => cleanupMock(),
  };
});

import { HealthRecomputeAdminCard } from "../Reports";

const NOW = new Date("2026-05-27T12:00:00Z");

class FakeNotification {
  static permission: NotificationPermission = "default";
  static requestPermission = vi.fn(async () => FakeNotification.permission);
  static instances: FakeNotification[] = [];
  title: string;
  options: NotificationOptions;
  onclick: (() => void) | null = null;
  constructor(title: string, options: NotificationOptions = {}) {
    this.title = title;
    this.options = options;
    FakeNotification.instances.push(this);
  }
  close() {}
}

describe("HealthRecomputeAdminCard cooldown notification toggle", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.setSystemTime(NOW);
    recentRunsMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: { runs: [] },
    });
    FakeNotification.permission = "granted";
    FakeNotification.requestPermission = vi.fn(async () => "granted" as NotificationPermission);
    FakeNotification.instances = [];
    (window as unknown as { Notification: typeof FakeNotification }).Notification =
      FakeNotification;
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    lastRunMock.mockReset();
    recentRunsMock.mockReset();
    delete (window as unknown as { Notification?: unknown }).Notification;
  });

  function renderWithDeadline(nextAvailableAt: string | null) {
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
    return render(
      <HealthRecomputeAdminCard
        recomputeAll={{ mutate: vi.fn(), isPending: false }}
        serverNextAvailableAt={null}
      />,
    );
  }

  it("fires a desktop notification when the cooldown elapses with the toggle on", async () => {
    const deadline = new Date(NOW.getTime() + 60_000).toISOString();
    renderWithDeadline(deadline);

    await act(async () => {
      fireEvent.click(screen.getByTestId("checkbox-cooldown-notify"));
    });

    expect(FakeNotification.instances).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]!.title).toContain("recompute is ready");
  });

  it("re-arms (and does not fire on the old deadline) when a new cooldown starts mid-flight", async () => {
    const firstDeadline = new Date(NOW.getTime() + 60_000).toISOString();
    const { rerender } = renderWithDeadline(firstDeadline);

    await act(async () => {
      fireEvent.click(screen.getByTestId("checkbox-cooldown-notify"));
    });

    // 30s in, the admin retries another recompute (in another tab) and
    // the cached deadline jumps forward by 5 min.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    const newDeadline = new Date(NOW.getTime() + 5 * 60_000).toISOString();
    lastRunMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        lastRun: {
          id: 2,
          completedAt: new Date(NOW.getTime() + 30_000).toISOString(),
          ok: 5,
          failed: 0,
          total: 5,
          triggerSource: "manual",
          triggeredByName: "Alex Admin",
        },
        nextAvailableAt: newDeadline,
      },
    });
    rerender(
      <HealthRecomputeAdminCard
        recomputeAll={{ mutate: vi.fn(), isPending: false }}
        serverNextAvailableAt={null}
      />,
    );

    // Past the original deadline — must NOT fire (the new cooldown
    // superseded it).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(FakeNotification.instances).toHaveLength(0);

    // Past the new deadline — should fire exactly once.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(FakeNotification.instances).toHaveLength(1);
  });

  it("does not fire when the cooldown ended before the page (re)mounted", async () => {
    // Toggle pre-enabled from a previous session.
    window.localStorage.setItem("crm.reports.cooldownNotify.enabled", "1");
    // Armed for a deadline that elapsed while the tab was closed.
    window.localStorage.setItem(
      "crm.reports.cooldownNotify.armedFor",
      String(NOW.getTime() - 10_000),
    );

    // No active cooldown right now — server reports nextAvailableAt
    // already in the past, so no new window to arm against either.
    renderWithDeadline(new Date(NOW.getTime() - 5_000).toISOString());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });

    expect(FakeNotification.instances).toHaveLength(0);
    // The stale "armed for" pin should have been cleared.
    expect(
      window.localStorage.getItem("crm.reports.cooldownNotify.armedFor"),
    ).toBeNull();
  });
});
