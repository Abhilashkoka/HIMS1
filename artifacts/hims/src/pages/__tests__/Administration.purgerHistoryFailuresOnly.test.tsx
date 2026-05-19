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

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1 } }),
}));

import { authFetch } from "@/lib/authFetch";
import { PurgerAlertTab } from "../Administration";

const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;

const TARGET_URL = "https://hooks.example.com/__pad1353__/incoming";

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

const SUCCESS_ROW = {
  id: 9100,
  url: TARGET_URL,
  purger: "delivery_body" as const,
  kind: "recovery",
  success: true,
  statusCode: 200,
  error: null,
  sentAt: new Date(Date.now() - 30 * 60_000).toISOString(),
};

const FAILURE_ROW = {
  id: 9101,
  url: TARGET_URL,
  purger: "delivery_body" as const,
  kind: "stall",
  success: false,
  statusCode: 500,
  error: "HTTP 500: receiver exploded",
  sentAt: new Date(Date.now() - 60_000).toISOString(),
};

beforeEach(() => {
  authFetchMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("PurgerAlertTab — Failures-only toggle on the history dialog (Task #1353)", () => {
  it("flipping the toggle on appends success=false and re-renders with only failure rows", async () => {
    // Track which trailing-history fetches the dialog fires so we can
    // assert both the unfiltered and the failures-only call shapes.
    const historyCalls: string[] = [];

    authFetchMock.mockImplementation(async (input: string) => {
      if (input.includes("/admin/webhook-purger-alert-deliveries?url=")) {
        historyCalls.push(input);
        // When the toggle is on the backend would scope server-side;
        // mirror that here by returning only the failure row. Otherwise
        // return both the success and the failure row.
        const failuresOnly = input.includes("success=false");
        return jsonResponse({
          url: TARGET_URL,
          rows: failuresOnly ? [FAILURE_ROW] : [FAILURE_ROW, SUCCESS_ROW],
          limit: 20,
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
              lastSuccessAt: SUCCESS_ROW.sentAt,
              lastSuccessStatusCode: 200,
              lastErrorAt: FAILURE_ROW.sentAt,
              lastErrorStatusCode: 500,
              lastErrorMessage: FAILURE_ROW.error,
              lastAttemptAt: FAILURE_ROW.sentAt,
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

    const user = userEvent.setup();
    renderTab();

    const historyButton = await screen.findByTestId(
      "button-purger-alert-webhook-history-" + TARGET_URL,
    );
    await user.click(historyButton);

    // Initial open: both rows render and the first history call did NOT
    // include success=false.
    const table = await screen.findByTestId(
      "table-purger-alert-webhook-history",
    );
    await waitFor(() => {
      expect(
        within(table).queryByTestId("row-purger-alert-webhook-history-" + SUCCESS_ROW.id),
      ).toBeTruthy();
      expect(
        within(table).queryByTestId("row-purger-alert-webhook-history-" + FAILURE_ROW.id),
      ).toBeTruthy();
    });
    expect(historyCalls.length).toBeGreaterThan(0);
    expect(historyCalls[0]).not.toContain("success=false");

    // Flip the "Failures only" switch.
    const toggle = screen.getByTestId(
      "switch-purger-alert-webhook-history-failures-only",
    );
    await user.click(toggle);

    // After the toggle, a new history fetch must fire scoped to the
    // same URL with `success=false` appended.
    await waitFor(() => {
      const last = historyCalls[historyCalls.length - 1] ?? "";
      expect(last).toContain("/admin/webhook-purger-alert-deliveries?url=");
      expect(last).toContain(encodeURIComponent(TARGET_URL));
      expect(last).toContain("success=false");
    });

    // And the table now shows only the failure row — the success row
    // is gone because the backend (mock) returned only failures.
    await waitFor(() => {
      const refreshed = screen.getByTestId("table-purger-alert-webhook-history");
      expect(
        within(refreshed).queryByTestId("row-purger-alert-webhook-history-" + FAILURE_ROW.id),
      ).toBeTruthy();
      expect(
        within(refreshed).queryByTestId("row-purger-alert-webhook-history-" + SUCCESS_ROW.id),
      ).toBeNull();
    });
  });
});
