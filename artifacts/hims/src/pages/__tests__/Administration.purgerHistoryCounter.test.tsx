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

const TARGET_URL = "https://hooks.example.com/__pad1366__/incoming";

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

const WINDOW_FAILURES = 4;
const WINDOW_ATTEMPTS = 20;

// 4 failures + 16 successes for the unfiltered call. The failures-only
// response keeps the same window totals (computed server-side) but only
// returns the failure rows for the table.
const FAILURE_ROWS = Array.from({ length: WINDOW_FAILURES }).map((_, i) => ({
  id: 7700 + i,
  url: TARGET_URL,
  purger: "delivery_body" as const,
  kind: "stall",
  success: false,
  statusCode: 500,
  error: `HTTP 500: fail-${i}`,
  sentAt: new Date(Date.now() - (200 + i) * 60_000).toISOString(),
}));
const SUCCESS_ROWS = Array.from({
  length: WINDOW_ATTEMPTS - WINDOW_FAILURES,
}).map((_, i) => ({
  id: 7800 + i,
  url: TARGET_URL,
  purger: "delivery_body" as const,
  kind: "recovery",
  success: true,
  statusCode: 200,
  error: null,
  sentAt: new Date(Date.now() - (100 - i) * 60_000).toISOString(),
}));

beforeEach(() => {
  authFetchMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("PurgerAlertTab — history dialog failures-vs-attempts counter (Task #1366)", () => {
  it("shows '4 failures / 20 attempts' and keeps that wording stable when 'Failures only' is toggled", async () => {
    authFetchMock.mockImplementation(async (input: string) => {
      if (input.includes("/admin/webhook-purger-alert-deliveries?url=")) {
        const failuresOnly = input.includes("success=false");
        // The key contract under test: regardless of the success
        // filter the server returns the SAME windowAttempts /
        // windowFailures for the trailing window so the dialog
        // header doesn't visibly "collapse" to 4 / 4 when the
        // toggle is on.
        return jsonResponse({
          url: TARGET_URL,
          rows: failuresOnly
            ? FAILURE_ROWS
            : [...FAILURE_ROWS, ...SUCCESS_ROWS],
          limit: 20,
          offset: 0,
          hasMore: false,
          windowAttempts: WINDOW_ATTEMPTS,
          windowFailures: WINDOW_FAILURES,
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
              lastSuccessAt: SUCCESS_ROWS[0]?.sentAt ?? null,
              lastSuccessStatusCode: 200,
              lastErrorAt: FAILURE_ROWS[0]?.sentAt ?? null,
              lastErrorStatusCode: 500,
              lastErrorMessage: FAILURE_ROWS[0]?.error ?? null,
              lastAttemptAt: FAILURE_ROWS[0]?.sentAt ?? null,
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

    // Wait for the dialog to open and the counter to render with the
    // exact wording the header is supposed to use.
    const counter = await screen.findByTestId(
      "text-purger-alert-webhook-history-counter",
    );
    // Collapse internal whitespace so the assertion isn't brittle to
    // JSX whitespace between adjacent expressions.
    const normalize = (s: string) => s.replace(/\s+/g, " ").trim();
    expect(normalize(counter.textContent ?? "")).toBe(
      `${WINDOW_FAILURES} failures / ${WINDOW_ATTEMPTS} attempts`,
    );

    // All 20 rows render in the unfiltered view.
    const table = await screen.findByTestId(
      "table-purger-alert-webhook-history",
    );
    await waitFor(() => {
      const rows = within(table).getAllByTestId(
        /^row-purger-alert-webhook-history-/,
      );
      expect(rows).toHaveLength(WINDOW_ATTEMPTS);
    });

    // Flip "Failures only" — rows shrink to the 4 failures, but the
    // counter wording MUST stay "4 failures / 20 attempts". A
    // regression that scoped the totals by the success filter would
    // make this render "4 failures / 4 attempts".
    const toggle = screen.getByTestId(
      "switch-purger-alert-webhook-history-failures-only",
    );
    await user.click(toggle);

    await waitFor(() => {
      const refreshedTable = screen.getByTestId(
        "table-purger-alert-webhook-history",
      );
      const rows = within(refreshedTable).getAllByTestId(
        /^row-purger-alert-webhook-history-/,
      );
      expect(rows).toHaveLength(WINDOW_FAILURES);
    });

    const counterAfter = screen.getByTestId(
      "text-purger-alert-webhook-history-counter",
    );
    expect(normalize(counterAfter.textContent ?? "")).toBe(
      `${WINDOW_FAILURES} failures / ${WINDOW_ATTEMPTS} attempts`,
    );

    // Sanity-check the actual contract the dialog used: the
    // failures-only refetch did include success=false in the URL.
    const lastDeliveriesCall = [...authFetchMock.mock.calls]
      .reverse()
      .find(
        ([u]) =>
          typeof u === "string" &&
          u.includes("/admin/webhook-purger-alert-deliveries?url="),
      );
    expect(lastDeliveriesCall).toBeTruthy();
    expect(lastDeliveriesCall![0]).toContain("success=false");
  });
});
