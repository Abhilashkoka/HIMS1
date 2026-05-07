import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";

// Task #1207 — global bell badge in the physio header. The bell:
//   • polls the inbox on mount + every ~30 s so new alerts surface
//     without a page refresh;
//   • renders the unread count as a small badge over the icon, only
//     when there's actually anything unread;
//   • opens a popover with the same row list as the dashboard
//     "Notifications" card (Task #1147), with the same Open / Mark
//     read / Mark all actions;
//   • flips the badge optimistically when a row is acknowledged so
//     the count drops without waiting on the server round-trip.

vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    Link: ({ href, children }: { href?: string; children: React.ReactNode }) => (
      <a href={href}>{children}</a>
    ),
  };
});

const { notifApi } = vi.hoisted(() => ({
  notifApi: {
    listInbox: vi.fn(),
    markInboxRead: vi.fn(),
    markAllInboxRead: vi.fn(),
  },
}));
vi.mock("@/lib/physio-api", () => ({
  physioNotificationsApi: notifApi,
}));

import { PhysioBellMenu } from "../PhysioBellMenu";

function row(overrides: {
  id: number;
  notificationType?: string;
  appointmentId?: number | null;
  episodeId?: number | null;
  message?: string | null;
  payload?: Record<string, unknown> | null;
  readAt?: string | null;
}) {
  return {
    id: overrides.id,
    episodeId: overrides.episodeId ?? null,
    appointmentId: overrides.appointmentId ?? null,
    notificationType: overrides.notificationType ?? "physio_late_arrival",
    message: overrides.message ?? "Patient is 12 minutes late",
    payload: overrides.payload ?? { detail: "Jane Patient · 12 min late" },
    sentAt: "2026-05-05T08:30:00.000Z",
    createdAt: "2026-05-05T08:29:00.000Z",
    readAt: overrides.readAt ?? null,
  };
}

beforeEach(() => {
  notifApi.listInbox.mockReset();
  notifApi.markInboxRead.mockReset();
  notifApi.markAllInboxRead.mockReset();
  notifApi.markInboxRead.mockResolvedValue({ id: 1, readAt: new Date().toISOString() });
  notifApi.markAllInboxRead.mockResolvedValue({ updated: 0 });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Task #1207: <PhysioBellMenu />", () => {
  it("renders only the bell icon (no badge) when there are no unread alerts", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [row({ id: 1, readAt: new Date().toISOString() })],
      unreadCount: 0,
      limit: 20,
    });

    render(<PhysioBellMenu />);

    const bell = await screen.findByTestId("btn-physio-bell");
    expect(bell).toBeInTheDocument();
    expect(bell.getAttribute("data-unread-count")).toBe("0");
    expect(bell.getAttribute("aria-label")).toBe("Notifications");
    // No count badge stamped over the icon when the caseload is clear.
    expect(screen.queryByTestId("badge-physio-bell-count")).toBeNull();
  });

  it("shows the unread count on the bell badge and in the aria label", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [
        row({ id: 1 }),
        row({ id: 2 }),
        row({ id: 3 }),
      ],
      unreadCount: 3,
      limit: 20,
    });

    render(<PhysioBellMenu />);

    const badge = await screen.findByTestId("badge-physio-bell-count");
    expect(badge.textContent).toBe("3");
    const bell = screen.getByTestId("btn-physio-bell");
    expect(bell.getAttribute("aria-label")).toBe("Notifications, 3 unread");
    expect(bell.getAttribute("data-unread-count")).toBe("3");
  });

  it("caps the visible badge at 99+ when the unread count is huge", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [row({ id: 1 })],
      unreadCount: 142,
      limit: 20,
    });

    render(<PhysioBellMenu />);

    const badge = await screen.findByTestId("badge-physio-bell-count");
    expect(badge.textContent).toBe("99+");
    // The aria-label still surfaces the true count for screen readers.
    expect(screen.getByTestId("btn-physio-bell").getAttribute("aria-label")).toBe(
      "Notifications, 142 unread",
    );
  });

  it("opens a popover with the same row list when the bell is clicked", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [
        row({
          id: 41,
          appointmentId: 9001,
          notificationType: "physio_late_arrival",
          payload: { detail: "Jane Patient · 12 min late" },
        }),
        row({
          id: 42,
          episodeId: 5001,
          notificationType: "physio_review_due",
          message: "Progress review is due",
          payload: null,
        }),
      ],
      unreadCount: 2,
      limit: 20,
    });

    render(<PhysioBellMenu />);

    const bell = await screen.findByTestId("btn-physio-bell");
    fireEvent.click(bell);

    const list = await screen.findByTestId("list-physio-bell-inbox");
    expect(list).toBeInTheDocument();

    const lateRow = screen.getByTestId("row-physio-bell-inbox-41");
    expect(lateRow.textContent).toContain("Patient running late");
    expect(lateRow.textContent).toContain("Jane Patient · 12 min late");
    // `physio_late_arrival` rows deep-link to the schedule, highlighting
    // the appointment via `?appointmentId=`.
    const lateLink = screen.getByTestId("link-physio-bell-inbox-41");
    expect(lateLink.closest("a[href]")?.getAttribute("href")).toBe(
      "/physio/schedule?appointmentId=9001",
    );

    const reviewRow = screen.getByTestId("row-physio-bell-inbox-42");
    expect(reviewRow.textContent).toContain("Progress review due");
    // Task #1223 — `physio_review_due` rows now deep-link to the
    // Reviews tab so the matching banner / row can ring on arrival.
    // When no `reviewId` is in the payload we still force the tab.
    const reviewLink = screen.getByTestId("link-physio-bell-inbox-42");
    expect(reviewLink.closest("a[href]")?.getAttribute("href")).toBe(
      "/physio/episodes/5001?tab=reviews",
    );
  });

  it("renders an empty state in the popover when the inbox is clear", async () => {
    notifApi.listInbox.mockResolvedValue({ rows: [], unreadCount: 0, limit: 20 });

    render(<PhysioBellMenu />);

    const bell = await screen.findByTestId("btn-physio-bell");
    fireEvent.click(bell);

    await waitFor(() => {
      expect(screen.getByTestId("text-physio-bell-empty")).toBeInTheDocument();
    });
  });

  it("surfaces an explicit error message instead of crashing when the fetch fails", async () => {
    notifApi.listInbox.mockRejectedValue(new Error("offline"));

    render(<PhysioBellMenu />);

    // Bell still renders even when the very first fetch blows up — a
    // network blip should not blank the global header.
    const bell = await screen.findByTestId("btn-physio-bell");
    fireEvent.click(bell);

    await waitFor(() => {
      expect(screen.getByTestId("text-physio-bell-error")).toBeInTheDocument();
    });
  });

  it("optimistically drops the unread count when a single row is marked read", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [
        row({ id: 51 }),
        row({ id: 52 }),
      ],
      unreadCount: 2,
      limit: 20,
    });

    render(<PhysioBellMenu />);

    fireEvent.click(await screen.findByTestId("btn-physio-bell"));

    const markBtn = await screen.findByTestId("btn-physio-bell-inbox-read-51");
    fireEvent.click(markBtn);

    // Optimistic flip — the badge drops to 1 before the API resolves.
    await waitFor(() => {
      const badge = screen.getByTestId("badge-physio-bell-count");
      expect(badge.textContent).toBe("1");
    });
    // Task #1220 — useInbox now forwards the recipient scope so the
    // same hook can power the receptionist/admin bells too. The
    // physio bell continues to scope to the therapist's own inbox.
    expect(notifApi.markInboxRead).toHaveBeenCalledWith(51, {
      recipientType: "physio",
    });
  });

  it("clears the badge when 'Mark all as read' is pressed", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [row({ id: 61 }), row({ id: 62 })],
      unreadCount: 2,
      limit: 20,
    });

    render(<PhysioBellMenu />);
    fireEvent.click(await screen.findByTestId("btn-physio-bell"));

    fireEvent.click(await screen.findByTestId("btn-physio-bell-mark-all"));

    await waitFor(() => {
      expect(screen.queryByTestId("badge-physio-bell-count")).toBeNull();
    });
    expect(notifApi.markAllInboxRead).toHaveBeenCalled();
  });

});
