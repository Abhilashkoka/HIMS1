import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, waitFor, act } from "@testing-library/react";

// Task #1221 — `useInbox` now opens a Server-Sent Events stream so
// new alerts surface within ~1 s instead of waiting on the 30 s
// polling tick. We mock `EventSource` per test below to exercise
// that path without spinning up a real server.

type Listener = (ev: MessageEvent) => void;
class MockEventSource {
  static instances: MockEventSource[] = [];
  url: string;
  onerror: ((e: unknown) => void) | null = null;
  closed = false;
  private listeners: Record<string, Listener[]> = {};
  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }
  addEventListener(name: string, fn: Listener) {
    (this.listeners[name] ||= []).push(fn);
  }
  emit(name: string, data: unknown) {
    const ev = { data: JSON.stringify(data) } as MessageEvent;
    (this.listeners[name] ?? []).forEach((fn) => fn(ev));
  }
  fail() {
    this.onerror?.(new Event("error"));
  }
  close() {
    this.closed = true;
  }
}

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
      <span data-testid="probe-stale">{inbox.sseStale ? "true" : "false"}</span>
      <button data-testid="probe-mark-all" onClick={() => void inbox.markAllRead()}>
        all
      </button>
    </div>
  );
}

const originalEventSource = (globalThis as { EventSource?: unknown }).EventSource;

beforeEach(() => {
  notifApi.listInbox.mockReset();
  notifApi.markInboxRead.mockReset();
  notifApi.markAllInboxRead.mockReset();
  notifApi.markInboxRead.mockResolvedValue({ id: 1, readAt: null });
  notifApi.markAllInboxRead.mockResolvedValue({ updated: 0 });
  MockEventSource.instances = [];
  // Provide a token so the SSE branch is exercised; without it the
  // hook silently falls back to polling-only.
  window.localStorage.setItem("hims_access_token", "test-token");
  (globalThis as { EventSource?: unknown }).EventSource = MockEventSource;
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem("hims_access_token");
  (globalThis as { EventSource?: unknown }).EventSource = originalEventSource;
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

  it("Task #1221: lights up the badge from an SSE inbox_new push without waiting on the poll", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [],
      unreadCount: 0,
      limit: 20,
    });

    const { getByTestId } = render(<Probe pollMs={60_000} />);

    // Initial REST fetch settles → badge is at zero, EventSource opened.
    await waitFor(() => {
      expect(getByTestId("probe-unread").textContent).toBe("0");
      expect(MockEventSource.instances.length).toBe(1);
    });
    const es = MockEventSource.instances[0]!;
    expect(es.url).toContain("/api/physio/notifications/inbox/stream");
    expect(es.url).toContain("token=test-token");

    // Server signals the channel is live with the current count.
    await act(async () => {
      es.emit("inbox_ready", { unreadCount: 0 });
    });

    // A new alert arrives over SSE — the badge ticks up to 1 within
    // a single render cycle, even though `pollMs` is a full minute
    // and the REST mock hasn't been re-armed.
    await act(async () => {
      es.emit("inbox_new", {
        row: {
          id: 99,
          episodeId: null,
          appointmentId: 8800,
          notificationType: "physio_late_arrival",
          message: "Late",
          payload: { detail: "Patient · 5 min late" },
          sentAt: "2026-05-07T10:00:00.000Z",
          createdAt: "2026-05-07T10:00:00.000Z",
          readAt: null,
        },
      });
    });

    await waitFor(() => {
      expect(getByTestId("probe-unread").textContent).toBe("1");
      expect(getByTestId("probe-rows").textContent).toBe("1");
    });
    // The list call count is still small — the SSE push, not a
    // poll, drove the badge update.
    expect(notifApi.listInbox.mock.calls.length).toBeLessThan(3);
  });

  it("Task #1221: falls back to polling when the SSE stream errors out", async () => {
    notifApi.listInbox.mockResolvedValue({
      rows: [],
      unreadCount: 0,
      limit: 20,
    });

    const { getByTestId } = render(<Probe pollMs={20} />);

    await waitFor(() => {
      expect(MockEventSource.instances.length).toBe(1);
    });
    const es = MockEventSource.instances[0]!;
    // Confirm SSE is live first so polling is paused.
    await act(async () => {
      es.emit("inbox_ready", { unreadCount: 0 });
    });
    const baselineCalls = notifApi.listInbox.mock.calls.length;

    // Now the socket drops — the hook must re-arm the polling timer
    // so the badge keeps moving until EventSource reconnects.
    notifApi.listInbox.mockResolvedValue({
      rows: [
        {
          id: 7,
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
    await act(async () => {
      es.fail();
    });

    await waitFor(
      () => {
        expect(notifApi.listInbox.mock.calls.length).toBeGreaterThan(
          baselineCalls,
        );
        expect(getByTestId("probe-unread").textContent).toBe("1");
      },
      { timeout: 2000 },
    );
  });

  it("captures the error message when the fetch fails", async () => {
    notifApi.listInbox.mockRejectedValue(new Error("network down"));

    const { getByTestId } = render(<Probe pollMs={5_000} />);

    await waitFor(() => {
      expect(getByTestId("probe-error").textContent).toBe("network down");
    });
  });

  it("Task #1241: flags the stream stale a few seconds after SSE drops, and clears it on reconnect", async () => {
    vi.useFakeTimers();
    notifApi.listInbox.mockResolvedValue({ rows: [], unreadCount: 0, limit: 20 });

    const { getByTestId } = render(<Probe pollMs={60_000} />);

    // Flush the initial REST fetch + EventSource construction.
    await act(async () => {
      await Promise.resolve();
    });
    const es = MockEventSource.instances[0]!;

    // Channel comes up — the hint is cleared (no flash on connect).
    await act(async () => {
      es.emit("inbox_ready", { unreadCount: 0 });
    });
    expect(getByTestId("probe-stale").textContent).toBe("false");

    // Socket drops. The hint is debounced — still not shown after only
    // a couple of seconds so a brief blip doesn't flicker the bell.
    await act(async () => {
      es.fail();
    });
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(getByTestId("probe-stale").textContent).toBe("false");

    // Once the stream has been down past the debounce window, the
    // bell is flagged stale.
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    expect(getByTestId("probe-stale").textContent).toBe("true");

    // Reconnect clears the hint immediately.
    await act(async () => {
      es.emit("inbox_ready", { unreadCount: 0 });
    });
    expect(getByTestId("probe-stale").textContent).toBe("false");
  });

  it("Task #1241: a momentary drop that reconnects within the debounce never flashes the hint", async () => {
    vi.useFakeTimers();
    notifApi.listInbox.mockResolvedValue({ rows: [], unreadCount: 0, limit: 20 });

    const { getByTestId } = render(<Probe pollMs={60_000} />);
    await act(async () => {
      await Promise.resolve();
    });
    const es = MockEventSource.instances[0]!;
    await act(async () => {
      es.emit("inbox_ready", { unreadCount: 0 });
    });

    // Drop, then reconnect before the debounce elapses.
    await act(async () => {
      es.fail();
    });
    await act(async () => {
      vi.advanceTimersByTime(1_500);
    });
    await act(async () => {
      es.emit("inbox_ready", { unreadCount: 0 });
    });
    // Even past the original window, the hint stayed down.
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    expect(getByTestId("probe-stale").textContent).toBe("false");
  });
});
