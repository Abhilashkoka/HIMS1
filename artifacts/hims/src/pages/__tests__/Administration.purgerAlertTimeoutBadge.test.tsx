import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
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

function jsonResponse(
  body: unknown,
  init?: { ok?: boolean; status?: number },
): Response {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    json: async () => body,
  } as unknown as Response;
}

interface DeliverySummary {
  url: string;
  lastSuccessAt: string | null;
  lastSuccessStatusCode: number | null;
  lastErrorAt: string | null;
  lastErrorStatusCode: number | null;
  lastErrorMessage: string | null;
  lastAttemptAt: string | null;
}

const TIMEOUT_URL = "https://slow.example.com/hooks/timeout";
const NETWORK_URL = "https://broken.example.com/hooks/dnsfail";

// One URL whose last error is a deadline timeout (status code null, message
// starting with "Timed out after"), and a sibling URL whose last error is a
// generic network failure — only the first should earn the Timeout badge.
const DELIVERIES: DeliverySummary[] = [
  {
    url: TIMEOUT_URL,
    lastSuccessAt: null,
    lastSuccessStatusCode: null,
    lastErrorAt: new Date("2026-06-26T10:00:00.000Z").toISOString(),
    lastErrorStatusCode: null,
    lastErrorMessage: "Timed out after 5s",
    lastAttemptAt: new Date("2026-06-26T10:00:00.000Z").toISOString(),
  },
  {
    url: NETWORK_URL,
    lastSuccessAt: null,
    lastSuccessStatusCode: null,
    lastErrorAt: new Date("2026-06-26T10:01:00.000Z").toISOString(),
    lastErrorStatusCode: null,
    lastErrorMessage: "getaddrinfo ENOTFOUND broken.example.com",
    lastAttemptAt: new Date("2026-06-26T10:01:00.000Z").toISOString(),
  },
];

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
  authFetchMock.mockImplementation(async (input: string) => {
    if (input.includes("/admin/webhook-purger-alert-settings")) {
      return jsonResponse({
        alertEnabled: true,
        stallMinutes: 60,
        consecutiveFailures: 3,
        extraRecipients: [],
        webhookUrls: [TIMEOUT_URL, NETWORK_URL],
        signingSecret: "x".repeat(32),
        smtpConfigured: true,
        state: [],
        webhookDeliveries: DELIVERIES,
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
});

afterEach(() => {
  cleanup();
});

describe("PurgerAlertTab — per-URL Timeout badge (Task #1398)", () => {
  it("shows an amber 'Timeout' badge for a URL whose last error timed out", async () => {
    renderTab();

    await waitFor(() => {
      expect(
        screen.getByTestId(
          `row-purger-alert-webhook-delivery-${TIMEOUT_URL}`,
        ),
      ).toBeTruthy();
    });

    const badge = screen.getByTestId(
      `badge-purger-alert-webhook-timeout-${TIMEOUT_URL}`,
    );
    expect(badge).toBeTruthy();
    expect(badge.textContent).toContain("Timeout");
  });

  it("does NOT show the Timeout badge for a generic network error", async () => {
    renderTab();

    await waitFor(() => {
      expect(
        screen.getByTestId(
          `row-purger-alert-webhook-delivery-${NETWORK_URL}`,
        ),
      ).toBeTruthy();
    });

    expect(
      screen.queryByTestId(
        `badge-purger-alert-webhook-timeout-${NETWORK_URL}`,
      ),
    ).toBeNull();
  });
});
