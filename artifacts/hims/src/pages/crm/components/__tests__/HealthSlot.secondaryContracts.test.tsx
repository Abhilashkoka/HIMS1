import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// Stub the data-fetching hooks the slot uses so we can hand it a snapshot
// directly without standing up a fake server. The history panel is closed
// by default, so its fetcher only needs to not blow up.
const accountHealthMock = vi.fn();
const recomputeMock = vi.fn();
const historyMock = vi.fn();
vi.mock("@/lib/crm/hooks", () => ({
  useAccountHealth: () => accountHealthMock(),
  useAccountHealthHistory: () => historyMock(),
  useRecomputeAccountHealth: (opts: unknown) => recomputeMock(opts),
  useSetRenewalAlertMute: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => ({ can: () => true, isAdmin: true }),
}));

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));

import { HealthSlot } from "../HealthSlot";

describe("HealthSlot secondary active contracts", () => {
  beforeEach(() => {
    historyMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: { entries: [] },
    });
    recomputeMock.mockReturnValue({ mutate: vi.fn(), isPending: false });
  });

  afterEach(() => {
    cleanup();
    accountHealthMock.mockReset();
    recomputeMock.mockReset();
    historyMock.mockReset();
    toastMock.mockReset();
  });

  it("shows only the headline renewal and no '+N more' toggle when there is a single active contract", () => {
    accountHealthMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        compositeScore: 72,
        scoreGrade: "B",
        renewalDate: "2026-05-25",
        renewalStatus: "due_soon",
        secondaryContracts: [],
      },
    });

    render(<HealthSlot accountId={42} />);
    expect(screen.getByTestId("health-slot-renewal-date")).toBeTruthy();
    expect(screen.queryByTestId("health-slot-renewal-more-toggle")).toBeNull();
  });

  it("surfaces a '+N more' affordance and expands to list the other active contracts", () => {
    accountHealthMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        compositeScore: 81,
        scoreGrade: "A",
        renewalDate: "2026-06-15",
        renewalStatus: "due_soon",
        secondaryContracts: [
          {
            id: 5103,
            endDate: "2026-06-15",
            renewalStatus: "active",
            contractValue: "10000.00",
          },
          {
            id: 5101,
            endDate: "2027-01-10",
            renewalStatus: "renewing",
            contractValue: "12000.00",
          },
        ],
      },
    });

    render(<HealthSlot accountId={42} />);

    const toggle = screen.getByTestId("health-slot-renewal-more-toggle");
    expect(toggle.textContent).toContain("+2 more active contracts");
    // Collapsed by default — the secondary list is not yet rendered.
    expect(screen.queryByTestId("health-slot-renewal-more-list")).toBeNull();

    fireEvent.click(toggle);

    expect(screen.getByTestId("health-slot-renewal-more-list")).toBeTruthy();
    expect(screen.getByTestId("health-slot-renewal-more-row-5103")).toBeTruthy();
    expect(screen.getByTestId("health-slot-renewal-more-row-5101")).toBeTruthy();

    const statuses = screen
      .getAllByTestId("health-slot-renewal-more-status")
      .map((el) => el.textContent);
    expect(statuses).toContain("active");
    expect(statuses).toContain("renewing");
  });

  it("uses the singular noun for a single secondary contract", () => {
    accountHealthMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        compositeScore: 60,
        renewalDate: "2026-05-25",
        renewalStatus: "due_soon",
        secondaryContracts: [
          {
            id: 5102,
            endDate: null,
            renewalStatus: null,
            contractValue: null,
          },
        ],
      },
    });

    render(<HealthSlot accountId={42} />);
    const toggle = screen.getByTestId("health-slot-renewal-more-toggle");
    expect(toggle.textContent).toContain("+1 more active contract");
    expect(toggle.textContent).not.toContain("contracts");

    fireEvent.click(toggle);
    // A contract with no end date renders a friendly placeholder rather
    // than a blank date.
    const row = screen.getByTestId("health-slot-renewal-more-row-5102");
    expect(row.textContent).toContain("No end date");
  });
});
