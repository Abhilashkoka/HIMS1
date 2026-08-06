import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// Stub the data-fetching hooks so we can hand the slot a snapshot with a
// renewal date directly, without standing up a fake server.
const accountHealthMock = vi.fn();
const recomputeMock = vi.fn();
const historyMock = vi.fn();
vi.mock("@/lib/crm/hooks", () => ({
  useAccountHealth: () => accountHealthMock(),
  useAccountHealthHistory: () => historyMock(),
  useRecomputeAccountHealth: (opts: unknown) => recomputeMock(opts),
  useSetRenewalAlertMute: () => ({ mutate: vi.fn(), isPending: false }),
}));

// Grant read + write permission so the slot renders.
vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => ({ can: () => true, isAdmin: true }),
}));

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));

import { HealthSlot } from "../HealthSlot";

const NOW = new Date("2026-05-27T12:00:00Z");

/** Local-noon ISO timestamp `days` away from the frozen "now". */
function dayOffset(days: number): string {
  const now = new Date();
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + days,
    12,
    0,
    0,
  ).toISOString();
}

function mockSnapshot(renewalDate: string) {
  accountHealthMock.mockReturnValue({
    isLoading: false,
    isError: false,
    data: {
      compositeScore: 72,
      scoreGrade: "B",
      computedAt: new Date(NOW.getTime() - 60 * 60_000).toISOString(),
      lastManualRefreshAt: null,
      lastManualRefreshByName: null,
      renewalDate,
    },
  });
}

describe("HealthSlot renewal countdown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    historyMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: { entries: [] },
    });
    recomputeMock.mockReturnValue({ mutate: vi.fn(), isPending: false });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    accountHealthMock.mockReset();
    recomputeMock.mockReset();
    historyMock.mockReset();
    toastMock.mockReset();
  });

  it("renders the countdown next to the renewal date", () => {
    mockSnapshot(dayOffset(28));

    render(<HealthSlot accountId={42} />);

    // Both the formatted date and the relative countdown sit inside the
    // same renewal row.
    expect(screen.getByTestId("health-slot-renewal-date")).toBeTruthy();
    const countdown = screen.getByTestId("health-slot-renewal-countdown");
    expect(countdown.textContent).toBe("in 28 days");
  });

  it("does not apply the destructive color for a future renewal", () => {
    mockSnapshot(dayOffset(28));

    render(<HealthSlot accountId={42} />);

    const countdown = screen.getByTestId("health-slot-renewal-countdown");
    expect(countdown.className).not.toContain("text-destructive");
    expect(countdown.className).toContain("text-muted-foreground");
  });

  it("applies the destructive color when the renewal is overdue", () => {
    mockSnapshot(dayOffset(-3));

    render(<HealthSlot accountId={42} />);

    const countdown = screen.getByTestId("health-slot-renewal-countdown");
    expect(countdown.textContent).toBe("overdue by 3 days");
    expect(countdown.className).toContain("text-destructive");
  });
});
