import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/authFetch", () => ({
  authFetch: vi.fn(),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn(), dismiss: vi.fn(), toasts: [] }),
}));

// PurgerAlertTab reads the signed-in admin from AuthContext to key its
// per-user history-limit localStorage preference. Stub it so the tab can
// render without the full AuthProvider (which makes network calls on mount).
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1 } }),
}));

import { authFetch } from "@/lib/authFetch";
import { PurgerAlertTab } from "../Administration";

const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;

const TARGET_URL = "https://hooks.example.com/__pad1394__/incoming";
// Mirrors the per-user storage key built in PurgerAlertTab from the mocked
// admin id (1). If the key scheme changes, this test should change with it.
const STORAGE_KEY = "hims:purger-alert:history-limit:1";

function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }): Response {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    json: async () => body,
  } as unknown as Response;
}

function renderTab() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PurgerAlertTab />
    </QueryClientProvider>,
  );
}

// Records every delivery-history fetch URL so tests can assert which window
// (limit) the tab requested, in order.
function installAuthFetchMock(historyCalls: string[]) {
  authFetchMock.mockReset();
  authFetchMock.mockImplementation(async (input: string) => {
    if (input.includes("/admin/webhook-purger-alert-deliveries?url=")) {
      historyCalls.push(input);
      const m = /[?&]limit=(\d+)/.exec(input);
      const limit = m ? Number(m[1]) : 20;
      const rows = Array.from({ length: Math.min(limit, 3) }, (_, i) => ({
        id: 10_000 + i,
        url: TARGET_URL,
        purger: "delivery_body" as const,
        kind: "recovery",
        success: true,
        statusCode: 200,
        error: null,
        sentAt: new Date(Date.now() - (i + 1) * 60_000).toISOString(),
      }));
      return jsonResponse({
        url: TARGET_URL,
        rows,
        limit,
        windowAttempts: rows.length,
        windowFailures: 0,
      });
    }
    if (input.includes("/admin/webhook-purger-alert-settings")) {
      return jsonResponse({
        alertEnabled: true,
        stallMinutes: 60,
        consecutiveFailures: 3,
        extraRecipients: [],
        webhookUrls: [TARGET_URL],
        signingSecret: "x".repeat(32),
        smtpConfigured: true,
        state: [],
        webhookDeliveries: [
          {
            url: TARGET_URL,
            lastSuccessAt: new Date(Date.now() - 5 * 60_000).toISOString(),
            lastSuccessStatusCode: 200,
            lastErrorAt: new Date(Date.now() - 60_000).toISOString(),
            lastErrorStatusCode: 500,
            lastErrorMessage: "HTTP 500: receiver exploded",
            lastAttemptAt: new Date(Date.now() - 60_000).toISOString(),
          },
        ],
        stallCountAlert: {
          alertEnabled: false,
          threshold: 5,
          windowHours: 24,
          state: {
            state: "healthy",
            stateSince: new Date().toISOString(),
            lastCount: 0,
            lastThreshold: 5,
            lastWindowHours: 24,
            lastAlertSentAt: null,
            lastRecoverySentAt: null,
            updatedAt: new Date().toISOString(),
          },
        },
      });
    }
    return jsonResponse({ rows: [], hasMore: false, limit: 50, offset: 0 });
  });
}

beforeEach(() => {
  // jsdom doesn't implement the Pointer Events APIs Radix's Select
  // primitive relies on. Without these polyfills clicking the trigger
  // throws an unhandled error even though the test would otherwise pass.
  const protoAny = Element.prototype as unknown as Record<string, unknown>;
  if (typeof protoAny.hasPointerCapture !== "function") {
    protoAny.hasPointerCapture = () => false;
  }
  if (typeof protoAny.releasePointerCapture !== "function") {
    protoAny.releasePointerCapture = () => {};
  }
  if (typeof protoAny.setPointerCapture !== "function") {
    protoAny.setPointerCapture = () => {};
  }
  if (
    typeof (
      Element.prototype as unknown as { scrollIntoView?: unknown }
    ).scrollIntoView !== "function"
  ) {
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView =
      () => {};
  }
  window.localStorage.removeItem(STORAGE_KEY);
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(STORAGE_KEY);
});

describe("PurgerAlertTab — window selection persists between visits (Task #1394)", () => {
  it("writes the chosen window to localStorage and re-uses it after a remount", async () => {
    const historyCalls: string[] = [];
    installAuthFetchMock(historyCalls);

    const user = userEvent.setup();
    const { unmount } = renderTab();

    // Open the dialog and confirm the default window is 20.
    await user.click(
      await screen.findByTestId(
        "button-purger-alert-webhook-history-" + TARGET_URL,
      ),
    );
    await screen.findByTestId("table-purger-alert-webhook-history");
    expect(historyCalls[0]).toContain("limit=20");

    // Widen to Last 100 via the Radix Select.
    await user.click(
      screen.getByTestId("select-purger-alert-webhook-history-limit"),
    );
    await user.click(await screen.findByRole("option", { name: "Last 100" }));

    // The choice is persisted immediately.
    await waitFor(() => {
      expect(window.localStorage.getItem(STORAGE_KEY)).toBe("100");
    });

    // Simulate navigating away and back (or a reload) by fully unmounting
    // and rendering a brand-new tab instance.
    unmount();
    cleanup();
    const remountCalls: string[] = [];
    installAuthFetchMock(remountCalls);
    renderTab();

    // Reopen the dialog — the very first history fetch must already use the
    // remembered window of 100, not the 20 default.
    await user.click(
      await screen.findByTestId(
        "button-purger-alert-webhook-history-" + TARGET_URL,
      ),
    );
    await screen.findByTestId("table-purger-alert-webhook-history");
    await waitFor(() => {
      expect(remountCalls.length).toBeGreaterThan(0);
      expect(remountCalls[0]).toContain("limit=100");
    });
    expect(remountCalls.every((u) => !u.includes("limit=20"))).toBe(true);
  });

  it("rehydrates the window from localStorage on a fresh mount (survives reloads)", async () => {
    window.localStorage.setItem(STORAGE_KEY, "50");

    const historyCalls: string[] = [];
    installAuthFetchMock(historyCalls);

    const user = userEvent.setup();
    renderTab();

    await user.click(
      await screen.findByTestId(
        "button-purger-alert-webhook-history-" + TARGET_URL,
      ),
    );
    await screen.findByTestId("table-purger-alert-webhook-history");

    // The first history call after a fresh mount must already reflect the
    // stored window of 50.
    await waitFor(() => {
      expect(historyCalls.length).toBeGreaterThan(0);
      expect(historyCalls[0]).toContain("limit=50");
    });
  });
});
