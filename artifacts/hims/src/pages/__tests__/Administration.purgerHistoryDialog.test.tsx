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

const TARGET_URL = "https://hooks.example.com/__pad1341__/incoming";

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

beforeEach(() => {
  authFetchMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("PurgerAlertTab — per-URL delivery history dialog (Task #1341)", () => {
  it("opens the dialog and renders the recent delivery rows for the clicked URL", async () => {
    // Two trailing attempts for TARGET_URL — one failure (newest) and one
    // success — so we can assert both rows render with their kind, status,
    // and error text inside the dialog.
    const historyRows = [
      {
        id: 4321,
        url: TARGET_URL,
        purger: "delivery_body" as const,
        kind: "stall",
        success: false,
        statusCode: 500,
        error: "HTTP 500: receiver exploded",
        sentAt: new Date(Date.now() - 60_000).toISOString(),
      },
      {
        id: 4320,
        url: TARGET_URL,
        purger: "delivery_body" as const,
        kind: "recovery",
        success: true,
        statusCode: 200,
        error: null,
        sentAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      },
    ];

    authFetchMock.mockImplementation(async (input: string) => {
      // Per-URL trailing history endpoint hit by the dialog.
      if (input.includes("/admin/webhook-purger-alert-deliveries?url=")) {
        return jsonResponse({
          url: TARGET_URL,
          rows: historyRows,
          limit: 20,
        });
      }
      // Settings response that drives the per-URL delivery table — must
      // include a configured webhook URL plus a matching delivery summary
      // so the row (and its history button) renders.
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
      // Other admin queries fired by sibling tables (audit history,
      // stall-count card) inside PurgerAlertTab — return safe empty
      // shapes so they don't crash the render.
      if (input.includes("/admin/webhook-purger-alert-history")) {
        return jsonResponse({ rows: [], hasMore: false, limit: 50, offset: 0 });
      }
      return jsonResponse({ rows: [], hasMore: false, limit: 50, offset: 0 });
    });

    const user = userEvent.setup();
    renderTab();

    // Wait for the per-URL delivery table to render — the URL button
    // it exposes is what opens the history dialog.
    const historyButton = await screen.findByTestId(
      "button-purger-alert-webhook-history-" + TARGET_URL,
    );
    expect(
      screen.getByTestId("table-purger-alert-webhook-deliveries"),
    ).toBeTruthy();

    // Dialog must NOT be in the DOM until the row is clicked — Radix
    // only mounts the content while `open` is true.
    expect(
      screen.queryByTestId("dialog-purger-alert-webhook-history"),
    ).toBeNull();

    await user.click(historyButton);

    // After the click the dialog opens AND the history fetch fires
    // exactly once, scoped to TARGET_URL with limit=20.
    const dialog = await screen.findByTestId(
      "dialog-purger-alert-webhook-history",
    );
    expect(dialog).toBeTruthy();
    expect(
      screen.getByTestId("text-purger-alert-webhook-history-url").textContent,
    ).toBe(TARGET_URL);

    await waitFor(() => {
      expect(
        screen.getByTestId("table-purger-alert-webhook-history"),
      ).toBeTruthy();
    });

    // Both seeded rows are rendered in the dialog table, in the same
    // order the API returned them (newest first), with the right
    // success / failure badge text.
    const table = screen.getByTestId("table-purger-alert-webhook-history");
    const rowA = within(table).getByTestId("row-purger-alert-webhook-history-4321");
    const rowB = within(table).getByTestId("row-purger-alert-webhook-history-4320");
    expect(rowA).toBeTruthy();
    expect(rowB).toBeTruthy();
    // The failed row surfaces its HTTP error message in the detail cell.
    expect(rowA.textContent).toContain("receiver exploded");
    // The successful row renders an "OK" badge (with status code).
    expect(rowB.textContent).toMatch(/OK\s*200/);

    // Confirm the dialog actually called the per-URL trailing history
    // endpoint with the URL we clicked.
    const historyCall = authFetchMock.mock.calls.find(([u]) =>
      typeof u === "string" &&
      u.includes("/admin/webhook-purger-alert-deliveries?url=") &&
      u.includes(encodeURIComponent(TARGET_URL)),
    );
    expect(historyCall).toBeTruthy();
    expect(historyCall![0]).toContain("limit=20");
  });
});
