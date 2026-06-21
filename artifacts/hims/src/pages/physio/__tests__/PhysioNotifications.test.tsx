import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";

// Task #1236 — the notifications viewer surfaces a "N days merged"
// chip on `physio_queued_log_dropped` rows so admins can see how many
// would-be stale-HEP emails the dropped-update batcher (Task #1229)
// collapsed into a single queued email. These tests lock down:
//   • a dropped-update row whose payload.logDates lists >1 day shows
//     the chip with the unique day count;
//   • a single-day dropped row (or one with no logDates) shows no chip;
//   • a non-dropped notification type never shows the chip even if it
//     happens to carry a logDates payload.

vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    Link: ({
      href,
      children,
      ...rest
    }: {
      href?: string;
      children: React.ReactNode;
    } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
      <a href={href} {...rest}>
        {children}
      </a>
    ),
  };
});

vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => <div data-testid="stub-physio-sub-nav" />,
}));

const listMock = vi.fn();
const summaryMock = vi.fn();

vi.mock("@/lib/physio-api", () => ({
  physioNotificationsApi: {
    list: (...args: unknown[]) => listMock(...args),
    summary: (...args: unknown[]) => summaryMock(...args),
    runDispatch: vi.fn(),
    retry: vi.fn(),
  },
}));

import PhysioNotifications from "../PhysioNotifications";

function baseRow(over: Record<string, unknown>) {
  return {
    id: 1,
    orgId: 1,
    episodeId: null,
    appointmentId: null,
    recipientType: "patient",
    recipientId: 7,
    recipient: "pat@example.com",
    notificationType: "physio_queued_log_dropped",
    channel: "email",
    message: "stale",
    payload: null,
    status: "queued",
    providerMessageId: null,
    errorMessage: null,
    sentAt: null,
    failedAt: null,
    createdAt: "2026-06-21T08:00:00.000Z",
    updatedAt: null,
    ...over,
  };
}

const EMPTY_SUMMARY = {
  lookbackHours: 24,
  channels: {},
};

describe("PhysioNotifications — merged-days chip", () => {
  beforeEach(() => {
    summaryMock.mockResolvedValue(EMPTY_SUMMARY);
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the day count for a multi-day merged dropped-update row", async () => {
    listMock.mockResolvedValue({
      rows: [
        baseRow({
          id: 11,
          payload: {
            logDates: ["2026-05-04", "2026-05-05", "2026-05-06"],
            hepId: 3,
          },
        }),
      ],
      total: 1,
      limit: 50,
      offset: 0,
    });
    render(<PhysioNotifications />);
    const chip = await screen.findByTestId("physio-notifications-merged-11");
    expect(chip.textContent).toContain("3 days merged");
  });

  it("de-duplicates repeated days before counting", async () => {
    listMock.mockResolvedValue({
      rows: [
        baseRow({
          id: 12,
          payload: { logDates: ["2026-05-04", "2026-05-04", "2026-05-05"] },
        }),
      ],
      total: 1,
      limit: 50,
      offset: 0,
    });
    render(<PhysioNotifications />);
    const chip = await screen.findByTestId("physio-notifications-merged-12");
    expect(chip.textContent).toContain("2 days merged");
  });

  it("shows no chip for a single-day or empty dropped-update row", async () => {
    listMock.mockResolvedValue({
      rows: [
        baseRow({ id: 13, payload: { logDates: ["2026-05-04"] } }),
        baseRow({ id: 14, payload: null }),
      ],
      total: 2,
      limit: 50,
      offset: 0,
    });
    render(<PhysioNotifications />);
    await screen.findByTestId("physio-notifications-row-13");
    expect(
      screen.queryByTestId("physio-notifications-merged-13"),
    ).toBeNull();
    expect(
      screen.queryByTestId("physio-notifications-merged-14"),
    ).toBeNull();
  });

  it("never shows the chip for a non-dropped notification type", async () => {
    listMock.mockResolvedValue({
      rows: [
        baseRow({
          id: 15,
          notificationType: "physio_reminder_24h",
          payload: { logDates: ["2026-05-04", "2026-05-05"] },
        }),
      ],
      total: 1,
      limit: 50,
      offset: 0,
    });
    render(<PhysioNotifications />);
    await screen.findByTestId("physio-notifications-row-15");
    await waitFor(() =>
      expect(
        screen.queryByTestId("physio-notifications-merged-15"),
      ).toBeNull(),
    );
  });
});
