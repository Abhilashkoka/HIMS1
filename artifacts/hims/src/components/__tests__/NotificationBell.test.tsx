import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, waitFor, act } from "@testing-library/react";

// ── Task #518 (regression pin) ───────────────────────────────────────
// Task #518 added the same opportunistic-reconnect listeners (window
// 'online' + document 'visibilitychange') to the global notification
// bell's admin-alerts SSE that Task #498 / Task #518 added to the
// WebhookSubscriptions saved-views + subscriptions streams. The bell's
// admin-alerts SSE useEffect uses the same exponential backoff (5s →
// 10s → 20s → 40s, capped at 60s), so without an opportunistic signal
// an admin returning to a backgrounded tab after a network outage would
// sit on the up-to-60s ceiling before global notifications resumed.
//
// Unlike the WebhookSubscriptions streams this behaviour had no test, so
// a regression that strips the listeners back out would go unnoticed.
// We pin it here with the same focused shape used for those streams:
//   1. Install a global EventSource mock so the SSE useEffect runs.
//   2. Render <NotificationBell /> with an authenticated admin and a
//      truthy accessToken so the useEffect doesn't bail.
//   3. Drive the EventSource into the disconnected/backoff state.
//   4. Dispatch `online` / `visibilitychange` and assert the next
//      EventSource is constructed synchronously — i.e. without waiting
//      on the (still-pending) backoff timer.

// Mutable auth state so individual tests can drive accessToken /
// admin-ness. Hoisted so the auth `vi.mock` factory (itself hoisted by
// Vitest) can close over it.
const { authState } = vi.hoisted(() => ({
  authState: {
    accessToken: null as string | null,
    isAdmin: true,
  },
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: {
      id: 1,
      username: "orgadmin",
      fullName: "Org Admin",
      email: null,
      role: "org_admin",
      branchId: 1,
      branchName: "Main Branch",
      permissions: [],
    },
    accessToken: authState.accessToken,
    hasRole: (...roles: string[]) =>
      authState.isAdmin &&
      roles.some((r) => r === "org_admin" || r === "super_admin"),
    hasPermission: () => true,
    isAuthenticated: true,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn(), dismiss: vi.fn(), toasts: [] }),
}));

// The component reads `useLocation()` from wouter for navigation; render
// it outside a Router, so stub the hook to a no-op navigate.
vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useLocation: () => ["/", vi.fn()],
  };
});

// load() fires on mount and on every reconnect. Keep it benign: resolve
// an empty alerts payload so no toasts / state churn distract the SSE
// connect-cadence assertions below.
vi.mock("@/lib/authFetch", () => ({
  authFetch: vi.fn(async () =>
    new Response(JSON.stringify({ alerts: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  ),
}));

import { NotificationBell } from "../NotificationBell";

describe("NotificationBell: admin-alerts SSE opportunistic reconnect on online / visibilitychange", () => {
  // Capture every EventSource the component constructs so we can assert
  // on the connect cadence directly. Reset before each test.
  class MockEventSource {
    static instances: MockEventSource[] = [];
    url: string;
    onerror: ((evt: Event) => void) | null = null;
    onopen: ((evt: Event) => void) | null = null;
    onmessage: ((evt: MessageEvent) => void) | null = null;
    closed = false;
    listeners: Map<string, Array<(evt: Event | MessageEvent) => void>> =
      new Map();
    constructor(url: string) {
      this.url = url;
      MockEventSource.instances.push(this);
    }
    addEventListener(
      type: string,
      fn: (evt: Event | MessageEvent) => void,
    ): void {
      const arr = this.listeners.get(type) ?? [];
      arr.push(fn);
      this.listeners.set(type, arr);
    }
    removeEventListener(
      type: string,
      fn: (evt: Event | MessageEvent) => void,
    ): void {
      const arr = this.listeners.get(type);
      if (!arr) return;
      this.listeners.set(
        type,
        arr.filter((f) => f !== fn),
      );
    }
    dispatchEvent(_evt: Event): boolean {
      return true;
    }
    close(): void {
      this.closed = true;
    }
    // Test helpers ----------------------------------------------------
    fireError(): void {
      this.onerror?.(new Event("error"));
    }
    fireReady(): void {
      const fns = this.listeners.get("ready") ?? [];
      for (const fn of fns) fn(new Event("ready"));
    }
  }

  let realEventSource: typeof EventSource | undefined;
  let realVisibilityDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    // Real timers — the test asserts that the new EventSource is
    // constructed *immediately* on the dispatched event, ahead of any
    // pending backoff timer firing. Real timers keep the assertion
    // honest: a regression that waits on the backoff timer would never
    // reach `instances.length === 2` within the test budget.
    vi.useRealTimers();
    MockEventSource.instances.length = 0;
    realEventSource = (
      globalThis as unknown as { EventSource?: typeof EventSource }
    ).EventSource;
    (globalThis as unknown as { EventSource: unknown }).EventSource =
      MockEventSource;
    // jsdom's `document.visibilityState` is a read-only getter; stash
    // the original descriptor so we can override + restore it.
    realVisibilityDescriptor = Object.getOwnPropertyDescriptor(
      Document.prototype,
      "visibilityState",
    );
    authState.accessToken = "tok-bell";
    authState.isAdmin = true;
  });

  afterEach(() => {
    cleanup();
    authState.accessToken = null;
    authState.isAdmin = true;
    if (realEventSource) {
      (globalThis as unknown as { EventSource: unknown }).EventSource =
        realEventSource;
    } else {
      delete (globalThis as unknown as { EventSource?: unknown }).EventSource;
    }
    if (realVisibilityDescriptor) {
      Object.defineProperty(
        Document.prototype,
        "visibilityState",
        realVisibilityDescriptor,
      );
    }
    MockEventSource.instances.length = 0;
    vi.clearAllMocks();
  });

  const STREAM_URL_RE = /\/notifications\/admin-alerts\/stream/;
  const streamInstances = (): MockEventSource[] =>
    MockEventSource.instances.filter((es) => STREAM_URL_RE.test(es.url));

  function renderBell() {
    return render(<NotificationBell />);
  }

  it("opens an immediate fresh EventSource when 'online' fires while disconnected, instead of waiting on the exponential-backoff timer", async () => {
    renderBell();

    await waitFor(() => {
      expect(streamInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = streamInstances()[0];
    expect(first.url).toMatch(/token=tok-bell/);

    // Drop the connection. onerror runs setState, so wrap in act().
    await act(async () => {
      first.fireError();
    });
    expect(first.closed).toBe(true);
    // The retry timer is now pending (5s base delay). No new stream has
    // been constructed — proves we're in the backoff state the
    // opportunistic-reconnect path is meant to short-circuit.
    expect(streamInstances().length).toBe(1);

    // Dispatch the browser's 'online' signal. The handler should cancel
    // the pending backoff timer and call connect() inline, so a
    // brand-new EventSource shows up synchronously — not 5s later when
    // the timer would have fired.
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(streamInstances().length).toBe(2);
    const second = streamInstances()[1];
    expect(second.url).toMatch(/token=tok-bell/);
    expect(second.closed).toBe(false);

    // Sanity: the original backoff timer was cancelled, not just beaten
    // to the punch — wait past a couple of event-loop ticks and confirm
    // no extra stream was constructed by a stale timer.
    await new Promise((r) => setTimeout(r, 50));
    expect(streamInstances().length).toBe(2);
  });

  it("opens an immediate fresh EventSource when the tab becomes visible while disconnected", async () => {
    // Start the page with the tab hidden so the visibilitychange
    // dispatched below corresponds to a tab that just regained focus.
    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });

    renderBell();
    await waitFor(() => {
      expect(streamInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = streamInstances()[0];

    await act(async () => {
      first.fireError();
    });
    expect(first.closed).toBe(true);
    expect(streamInstances().length).toBe(1);

    // Now the tab "regains focus" — flip visibilityState to visible and
    // fire the event. The handler should cancel the pending backoff
    // timer and reconnect immediately.
    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(streamInstances().length).toBe(2);
    expect(streamInstances()[1].closed).toBe(false);
  });

  it("ignores 'online' / 'visibilitychange' while the SSE is currently live (no reconnect storm)", async () => {
    renderBell();
    await waitFor(() => {
      expect(streamInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = streamInstances()[0];

    // Server confirms the stream is live. The opportunistic-reconnect
    // path must skip in this state — otherwise a normal tab-focus or a
    // passing 'online' blip would tear down a healthy connection.
    await act(async () => {
      first.fireReady();
    });

    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
    });

    // Same single stream we started with — no extra EventSource was
    // constructed and the original wasn't closed.
    expect(streamInstances().length).toBe(1);
    expect(first.closed).toBe(false);
  });

  it("removes the 'online' / 'visibilitychange' listeners on unmount so they can't reconnect against a torn-down effect", async () => {
    const { unmount } = renderBell();
    await waitFor(() => {
      expect(streamInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = streamInstances()[0];
    await act(async () => {
      first.fireError();
    });
    expect(streamInstances().length).toBe(1);

    // Tear the component down.
    unmount();
    expect(first.closed).toBe(true);

    // Dispatch the events that previously would have re-attached. No new
    // stream should be constructed because the cleanup removed the
    // listeners.
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(streamInstances().length).toBe(1);
  });
});
