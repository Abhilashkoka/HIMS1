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

const TARGET_URL = "https://hooks.example.com/__pad1387__/incoming";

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

describe("PurgerAlertTab — signature-rejected banner (Task #1387)", () => {
  it("renders the signature-rejected banner and clicking it opens the history dialog scoped to that URL", async () => {
    const historyRows = [
      {
        id: 9001,
        url: TARGET_URL,
        purger: "delivery_body" as const,
        kind: "stall",
        success: false,
        statusCode: 401,
        error: "HTTP 401: invalid signature header",
        sentAt: new Date(Date.now() - 60_000).toISOString(),
      },
    ];

    authFetchMock.mockImplementation(async (input: string) => {
      if (input.includes("/admin/webhook-purger-alert-deliveries?url=")) {
        return jsonResponse({
          url: TARGET_URL,
          rows: historyRows,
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
              lastSuccessAt: null,
              lastSuccessStatusCode: null,
              lastErrorAt: new Date(Date.now() - 60_000).toISOString(),
              lastErrorStatusCode: 401,
              lastErrorMessage: "HTTP 401: invalid signature header",
              lastAttemptAt: new Date(Date.now() - 60_000).toISOString(),
              signatureRejected: true,
              signatureRejectionWindowSize: 3,
              signatureRejectionStatusCodes: [401, 403],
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

    // The signature-rejected warning banner renders for the configured URL
    // once the settings query resolves, with the HTTP status codes visible.
    const banner = await screen.findByTestId(
      "warning-purger-alert-signature-rejected-" + TARGET_URL,
    );
    expect(banner).toBeTruthy();
    expect(banner.textContent).toContain("Signature rejected by receiver.");
    // Status codes from signatureRejectionStatusCodes are joined with "/".
    expect(banner.textContent).toContain("401/403");

    // Dialog is not mounted until the history link is clicked.
    expect(
      screen.queryByTestId("dialog-purger-alert-webhook-history"),
    ).toBeNull();

    // The banner exposes a dedicated "View delivery history" link (it sits
    // alongside the "I've fixed it — re-test" action, so the banner body
    // itself is no longer the click target).
    const historyLink = screen.getByTestId(
      "button-purger-alert-signature-rejected-history-" + TARGET_URL,
    );
    await user.click(historyLink);

    // Clicking the link opens the per-URL delivery history dialog.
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

    // The history row returned by the per-URL endpoint is rendered.
    expect(
      screen.getByTestId("row-purger-alert-webhook-history-9001"),
    ).toBeTruthy();

    // The dialog hit the per-URL trailing history endpoint scoped to TARGET_URL.
    const historyCall = authFetchMock.mock.calls.find(([u]) =>
      typeof u === "string" &&
      u.includes("/admin/webhook-purger-alert-deliveries?url=") &&
      u.includes(encodeURIComponent(TARGET_URL)),
    );
    expect(historyCall).toBeTruthy();
  });
});
