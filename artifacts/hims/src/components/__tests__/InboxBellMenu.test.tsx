import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

// Task #1220 — generic in-app bell shared by the receptionist and
// admin headers. Same UI as PhysioBellMenu, but parameterised by
// `recipientType` so each role only sees rows addressed to its own
// recipient bucket on the server.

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

import { InboxBellMenu } from "../InboxBellMenu";

function row(id: number, readAt: string | null = null) {
  return {
    id,
    episodeId: null,
    appointmentId: null,
    notificationType: "physio_appointment_confirmed",
    message: "Patient confirmed",
    payload: { detail: "Jane Patient confirmed" },
    sentAt: "2026-05-05T08:30:00.000Z",
    createdAt: "2026-05-05T08:29:00.000Z",
    readAt,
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

describe("Task #1220: <InboxBellMenu /> for receptionist/admin headers", () => {
  it("scopes the inbox fetch to the role's recipient_type", async () => {
    notifApi.listInbox.mockResolvedValue({ rows: [], unreadCount: 0, limit: 20 });

    render(<InboxBellMenu recipientType="coordinator" surface="reception" />);

    await waitFor(() => {
      expect(notifApi.listInbox).toHaveBeenCalledWith({
        limit: 20,
        recipientType: "coordinator",
      });
    });
    const bell = screen.getByTestId("reception-bell-btn");
    expect(bell.getAttribute("data-recipient-type")).toBe("coordinator");
  });

  it("uses the admin recipient type and surface namespace when rendered for admins", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [row(11), row(12)],
      unreadCount: 2,
      limit: 20,
    });

    render(<InboxBellMenu recipientType="department" surface="admin" />);

    const badge = await screen.findByTestId("admin-bell-count");
    expect(badge.textContent).toBe("2");
    const bell = screen.getByTestId("admin-bell-btn");
    expect(bell.getAttribute("aria-label")).toBe("Notifications, 2 unread");
    expect(bell.getAttribute("data-recipient-type")).toBe("department");
    // The original physio bell's testids must remain untouched so the
    // therapist sub-nav bell keeps working alongside the new ones.
    expect(screen.queryByTestId("btn-physio-bell")).toBeNull();
  });

  it("forwards the recipient type when marking individual rows read", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [row(91)],
      unreadCount: 1,
      limit: 20,
    });

    render(<InboxBellMenu recipientType="coordinator" surface="reception" />);

    fireEvent.click(await screen.findByTestId("reception-bell-btn"));
    fireEvent.click(await screen.findByTestId("btn-physio-bell-inbox-read-91"));

    await waitFor(() => {
      expect(notifApi.markInboxRead).toHaveBeenCalledWith(91, {
        recipientType: "coordinator",
      });
    });
  });

  it("forwards the recipient type when marking all read so admins clear only the admin inbox", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [row(101), row(102)],
      unreadCount: 2,
      limit: 20,
    });

    render(<InboxBellMenu recipientType="department" surface="admin" />);

    fireEvent.click(await screen.findByTestId("admin-bell-btn"));
    fireEvent.click(await screen.findByTestId("admin-bell-mark-all"));

    await waitFor(() => {
      expect(notifApi.markAllInboxRead).toHaveBeenCalledWith({
        recipientType: "department",
      });
    });
  });

  it("renders a role-specific empty state when there are no alerts", async () => {
    notifApi.listInbox.mockResolvedValue({ rows: [], unreadCount: 0, limit: 20 });

    render(
      <InboxBellMenu
        recipientType="coordinator"
        surface="reception"
        emptyMessage="Nothing for the front desk right now."
      />,
    );

    fireEvent.click(await screen.findByTestId("reception-bell-btn"));
    const empty = await screen.findByTestId("reception-bell-empty");
    expect(empty.textContent).toBe("Nothing for the front desk right now.");
  });
});
