import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, waitFor, act } from "@testing-library/react";

// Task #1207 — focused tests for the `useInbox` polling hook that
// powers both the dashboard "Notifications" card (Task #1147) and
// the new global header bell. The bell brief is "polls the inbox
// every ~30 seconds … so new alerts appear without a page refresh"
// — these tests pass a tighter `pollMs` so we can verify the
// polling loop actually fires without waiting half a minute.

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

import { useInbox } from "../PhysioInbox";

function Probe({ pollMs }: { pollMs: number }) {
  const inbox = useInbox({ limit: 20, pollMs });
  return (
    <div>
      <span data-testid="probe-unread">{inbox.unreadCount}</span>
      <span data-testid="probe-rows">{inbox.rows.length}</span>
      <span data-testid="probe-error">{inbox.error ?? ""}</span>
      <button data-testid="probe-mark-all" onClick={() => void inbox.markAllRead()}>
        all
      </button>
    </div>
  );
}

beforeEach(() => {
  notifApi.listInbox.mockReset();
  notifApi.markInboxRead.mockReset();
  notifApi.markAllInboxRead.mockReset();
  notifApi.markInboxRead.mockResolvedValue({ id: 1, readAt: null });
  notifApi.markAllInboxRead.mockResolvedValue({ updated: 0 });
});

afterEach(() => {
  cleanup();
});

describe("useInbox()", () => {
  it("re-fetches the inbox on its polling interval so the bell sees new alerts", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [],
      unreadCount: 0,
      limit: 20,
    });

    const { getByTestId } = render(<Probe pollMs={20} />);

    // Initial fetch on mount lands and the badge is at zero.
    await waitFor(() => {
      expect(notifApi.listInbox).toHaveBeenCalledTimes(1);
      expect(getByTestId("probe-unread").textContent).toBe("0");
    });

    // Server-side, a new alert appears.
    notifApi.listInbox.mockResolvedValue({
      rows: [
        {
          id: 1,
          episodeId: null,
          appointmentId: 9001,
          notificationType: "physio_late_arrival",
          message: "Late",
          payload: null,
          sentAt: null,
          createdAt: null,
          readAt: null,
        },
      ],
      unreadCount: 1,
      limit: 20,
    });

    // The polling interval picks up the new value without any user
    // action — the badge updates on its own.
    await waitFor(
      () => {
        expect(notifApi.listInbox.mock.calls.length).toBeGreaterThanOrEqual(2);
        expect(getByTestId("probe-unread").textContent).toBe("1");
      },
      { timeout: 2000 },
    );
  });

  it("optimistically clears the badge when markAllRead is called", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [
        {
          id: 1,
          episodeId: null,
          appointmentId: null,
          notificationType: "physio_review_due",
          message: null,
          payload: null,
          sentAt: null,
          createdAt: null,
          readAt: null,
        },
      ],
      unreadCount: 1,
      limit: 20,
    });

    const { getByTestId } = render(<Probe pollMs={5_000} />);
    await waitFor(() => {
      expect(getByTestId("probe-unread").textContent).toBe("1");
    });

    // After markAllRead the hook re-fetches to reconcile with the
    // server, so flip the mock to "everything is read" first.
    notifApi.listInbox.mockResolvedValue({
      rows: [],
      unreadCount: 0,
      limit: 20,
    });

    await act(async () => {
      getByTestId("probe-mark-all").click();
    });

    await waitFor(() => {
      expect(getByTestId("probe-unread").textContent).toBe("0");
    });
    expect(notifApi.markAllInboxRead).toHaveBeenCalled();
  });

  it("captures the error message when the fetch fails", async () => {
    notifApi.listInbox.mockRejectedValue(new Error("network down"));

    const { getByTestId } = render(<Probe pollMs={5_000} />);

    await waitFor(() => {
      expect(getByTestId("probe-error").textContent).toBe("network down");
    });
  });
});
