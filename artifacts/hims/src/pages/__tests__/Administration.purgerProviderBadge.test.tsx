import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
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

const SLACK_URL = "https://hooks.slack.com/services/T000/B000/xxxxxx";
const GENERIC_URL = "https://hooks.example.com/__pad1359__/incoming";
const PAGERDUTY_NO_KEY_URL = "https://events.pagerduty.com/v2/enqueue";

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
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
  authFetchMock.mockImplementation(async (input: string) => {
    if (input.includes("/admin/webhook-purger-alert-settings")) {
      return jsonResponse({
        alertEnabled: true,
        stallMinutes: 60,
        consecutiveFailures: 3,
        extraRecipients: [],
        webhookUrls: [SLACK_URL, GENERIC_URL, PAGERDUTY_NO_KEY_URL],
        signingSecret: "x".repeat(32),
        smtpConfigured: true,
        state: [],
        webhookDeliveries: [
          {
            url: SLACK_URL,
            lastSuccessAt: new Date(Date.now() - 60_000).toISOString(),
            lastSuccessStatusCode: 200,
            lastErrorAt: null,
            lastErrorStatusCode: null,
            lastErrorMessage: null,
            lastAttemptAt: new Date(Date.now() - 60_000).toISOString(),
            provider: "slack",
            pagerDutyRoutingKeyMissing: false,
          },
          {
            url: GENERIC_URL,
            lastSuccessAt: new Date(Date.now() - 60_000).toISOString(),
            lastSuccessStatusCode: 200,
            lastErrorAt: null,
            lastErrorStatusCode: null,
            lastErrorMessage: null,
            lastAttemptAt: new Date(Date.now() - 60_000).toISOString(),
            provider: "generic",
            pagerDutyRoutingKeyMissing: false,
          },
          {
            url: PAGERDUTY_NO_KEY_URL,
            lastSuccessAt: null,
            lastSuccessStatusCode: null,
            lastErrorAt: null,
            lastErrorStatusCode: null,
            lastErrorMessage: null,
            lastAttemptAt: null,
            provider: "pagerduty",
            pagerDutyRoutingKeyMissing: true,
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

describe("PurgerAlertTab — per-webhook provider badge and PagerDuty warning (Task #1355)", () => {
  it("renders a Slack badge for a Slack URL row", async () => {
    renderTab();
    const badge = await screen.findByTestId(
      `badge-purger-alert-webhook-provider-${SLACK_URL}`,
    );
    expect(badge.textContent).toBe("Slack");
  });

  it("renders a Generic badge for a non-provider URL row", async () => {
    renderTab();
    const badge = await screen.findByTestId(
      `badge-purger-alert-webhook-provider-${GENERIC_URL}`,
    );
    expect(badge.textContent).toBe("Generic");
  });

  it("renders the amber missing-routing_key warning for a PagerDuty URL without a routing key, but not for the Slack/Generic rows", async () => {
    renderTab();
    const warning = await screen.findByTestId(
      `warning-purger-alert-pagerduty-routing-key-${PAGERDUTY_NO_KEY_URL}`,
    );
    expect(warning.textContent).toMatch(/routing_key/);
    expect(warning.textContent).toMatch(/Missing PagerDuty/);

    // Sanity: the warning is conditional — it must not render for the
    // Slack or Generic rows that have pagerDutyRoutingKeyMissing=false.
    expect(
      screen.queryByTestId(
        `warning-purger-alert-pagerduty-routing-key-${SLACK_URL}`,
      ),
    ).toBeNull();
    expect(
      screen.queryByTestId(
        `warning-purger-alert-pagerduty-routing-key-${GENERIC_URL}`,
      ),
    ).toBeNull();

    // PagerDuty row also carries its own PagerDuty badge.
    const pdBadge = screen.getByTestId(
      `badge-purger-alert-webhook-provider-${PAGERDUTY_NO_KEY_URL}`,
    );
    expect(pdBadge.textContent).toBe("PagerDuty");
  });
});
