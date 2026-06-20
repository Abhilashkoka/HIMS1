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

describe("PurgerAlertTab — webhook URL channel-format preview (Task #1330)", () => {
  it("shows Slack / Microsoft Teams / Generic JSON badges and updates live as the admin edits", async () => {
    const user = userEvent.setup();
    renderTab();

    const textarea = await screen.findByTestId(
      "textarea-purger-alert-webhook-urls",
    );

    // Initially the textarea is empty so no preview list renders.
    expect(
      screen.queryByTestId("list-purger-alert-webhook-preview"),
    ).toBeNull();

    // Type a Slack incoming-webhook URL — badge should resolve to Slack.
    await user.click(textarea);
    await user.type(
      textarea,
      "https://hooks.slack.com/services/T000/B000/abc",
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("list-purger-alert-webhook-preview"),
      ).toBeTruthy();
    });
    const row0 = screen.getByTestId("row-purger-alert-webhook-preview-0");
    expect(row0.textContent).toContain("Slack");
    expect(row0.querySelector("[data-provider='slack']")).toBeTruthy();

    // Add a Teams URL on a new line and verify both badges render.
    await user.type(
      textarea,
      "{Enter}https://acme.webhook.office.com/webhookb2/xxx",
    );

    await waitFor(() => {
      const row1 = screen.getByTestId("row-purger-alert-webhook-preview-1");
      expect(row1.textContent).toContain("Microsoft Teams");
      expect(row1.querySelector("[data-provider='teams']")).toBeTruthy();
    });

    // Unrelated URL — falls back to the Generic JSON badge.
    await user.type(
      textarea,
      "{Enter}https://example.com/webhook/incoming",
    );

    await waitFor(() => {
      const row2 = screen.getByTestId("row-purger-alert-webhook-preview-2");
      expect(row2.textContent).toContain("Generic JSON");
      expect(row2.querySelector("[data-provider='generic']")).toBeTruthy();
    });
  });
});
