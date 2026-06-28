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

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1 } }),
}));

import { authFetch } from "@/lib/authFetch";
import { PurgerAlertTab } from "../Administration";

const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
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
  authFetchMock.mockImplementation(async (input: string) => {
    if (input.includes("/admin/webhook-purger-alert-settings")) {
      return jsonResponse({
        alertEnabled: true,
        stallMinutes: 60,
        consecutiveFailures: 3,
        extraRecipients: [],
        webhookUrls: [],
        signingSecret: "x".repeat(32),
        smtpConfigured: true,
        state: [],
        webhookDeliveries: [],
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

describe("PurgerAlertTab — webhook URL malformed warning chip (Task #1412)", () => {
  it("flags a Slack page URL and a PagerDuty URL missing its routing key, but not a clean URL", async () => {
    const user = userEvent.setup();
    renderTab();

    const textarea = await screen.findByTestId(
      "textarea-purger-alert-webhook-urls",
    );

    // Slack browser/page URL — pasted instead of the incoming-webhook URL.
    await user.click(textarea);
    await user.type(textarea, "https://acme.slack.com/archives/C12345678");

    await waitFor(() => {
      const row0 = screen.getByTestId("row-purger-alert-webhook-preview-0");
      expect(
        row0.querySelector("[data-warning='slack_browser_url']"),
      ).toBeTruthy();
      expect(row0.textContent).toContain("Check Slack URL");
    });

    // PagerDuty enqueue URL missing its routing key.
    await user.type(
      textarea,
      "{Enter}https://events.pagerduty.com/v2/enqueue",
    );
    await waitFor(() => {
      const row1 = screen.getByTestId("row-purger-alert-webhook-preview-1");
      expect(
        row1.querySelector("[data-warning='pagerduty_routing_key_missing']"),
      ).toBeTruthy();
    });

    // A clean Slack incoming-webhook URL — no warning chip.
    await user.type(
      textarea,
      "{Enter}https://hooks.slack.com/services/T0000ABCD/B0000EFGH/abcdefghijklmnopqrst",
    );
    await waitFor(() => {
      const row2 = screen.getByTestId("row-purger-alert-webhook-preview-2");
      expect(row2.textContent).toContain("Slack");
      expect(row2.querySelector("[data-warning]")).toBeNull();
    });
  });
});
