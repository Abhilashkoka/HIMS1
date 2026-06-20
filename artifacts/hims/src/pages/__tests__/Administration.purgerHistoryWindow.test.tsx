import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, within } from "@testing-library/react";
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

const TARGET_URL = "https://hooks.example.com/__pad1383__/incoming";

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

function buildRows(count: number) {
  const rows = [] as Array<{
    id: number;
    url: string;
    purger: "delivery_body";
    kind: string;
    success: boolean;
    statusCode: number | null;
    error: string | null;
    sentAt: string;
  }>;
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const isFailure = i % 5 === 0;
    rows.push({
      id: 10_000 + i,
      url: TARGET_URL,
      purger: "delivery_body",
      kind: isFailure ? "stall" : "recovery",
      success: !isFailure,
      statusCode: isFailure ? 500 : 200,
      error: isFailure ? "HTTP 500: receiver exploded" : null,
      sentAt: new Date(now - (i + 1) * 60_000).toISOString(),
    });
  }
  return rows;
}

const ROWS_20 = buildRows(20);
const ROWS_100 = buildRows(100);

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
  authFetchMock.mockReset();
  authFetchMock.mockImplementation(async (input: string) => {
    if (input.includes("/admin/webhook-purger-alert-deliveries?url=")) {
      const m = /[?&]limit=(\d+)/.exec(input);
      const limit = m ? Number(m[1]) : 20;
      const rows = limit >= 100 ? ROWS_100 : ROWS_20;
      const failures = rows.filter((r) => !r.success).length;
      return jsonResponse({
        url: TARGET_URL,
        rows,
        limit,
        windowAttempts: rows.length,
        windowFailures: failures,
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
    if (input.includes("/admin/webhook-purger-alert-history")) {
      return jsonResponse({ rows: [], hasMore: false, limit: 50, offset: 0 });
    }
    return jsonResponse({ rows: [], hasMore: false, limit: 50, offset: 0 });
  });
});

afterEach(() => {
  cleanup();
});

describe("PurgerAlertTab — widen trailing window selector (Task #1383)", () => {
  it("refetches with limit=100, shows more rows, and updates the counter", async () => {
    const user = userEvent.setup();
    renderTab();

    // Open the dialog for TARGET_URL.
    const historyButton = await screen.findByTestId(
      "button-purger-alert-webhook-history-" + TARGET_URL,
    );
    await user.click(historyButton);

    // Initial fetch is at the default window of 20.
    await waitFor(() => {
      expect(
        screen.getByTestId("table-purger-alert-webhook-history"),
      ).toBeTruthy();
    });
    const initialCall = authFetchMock.mock.calls.find(([u]) =>
      typeof u === "string" &&
      u.includes("/admin/webhook-purger-alert-deliveries?url=") &&
      u.includes("limit=20"),
    );
    expect(initialCall).toBeTruthy();

    const initialTable = screen.getByTestId("table-purger-alert-webhook-history");
    const initialRowCount = within(initialTable).getAllByTestId(
      /^row-purger-alert-webhook-history-/,
    ).length;
    expect(initialRowCount).toBe(20);

    // Counter reflects the 20-row window (4 failures: ids 10000, 10005, 10010, 10015).
    expect(
      screen.getByTestId("text-purger-alert-webhook-history-counter").textContent,
    ).toMatch(/4 failures \/ 20 attempts/);

    // Widen the window to Last 100. The Radix Select trigger opens a
    // listbox where each item is selected by its visible label.
    const trigger = screen.getByTestId(
      "select-purger-alert-webhook-history-limit",
    );
    await user.click(trigger);
    const option = await screen.findByRole("option", { name: "Last 100" });
    await user.click(option);

    // The expanded fetch fires with limit=100 and the table grows.
    await waitFor(() => {
      const widened = authFetchMock.mock.calls.find(([u]) =>
        typeof u === "string" &&
        u.includes("/admin/webhook-purger-alert-deliveries?url=") &&
        u.includes("limit=100"),
      );
      expect(widened).toBeTruthy();
    });

    await waitFor(() => {
      const table = screen.getByTestId("table-purger-alert-webhook-history");
      const rows = within(table).getAllByTestId(
        /^row-purger-alert-webhook-history-/,
      );
      expect(rows.length).toBe(100);
    });

    // Counter now reflects the wider window (20 failures across 100 attempts).
    await waitFor(() => {
      expect(
        screen.getByTestId("text-purger-alert-webhook-history-counter").textContent,
      ).toMatch(/20 failures \/ 100 attempts/);
    });
  });
});
