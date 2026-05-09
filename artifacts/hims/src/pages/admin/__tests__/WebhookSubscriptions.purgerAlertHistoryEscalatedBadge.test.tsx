import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/authFetch", () => ({
  authFetch: vi.fn(),
}));

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock, dismiss: vi.fn(), toasts: [] }),
}));

import { authFetch } from "@/lib/authFetch";
import { PurgerAlertHistoryPanel } from "../WebhookSubscriptions";

const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;

type Entry = {
  id: number;
  purgerKey: "shared_view_events" | "delivery_body" | "filter_rescue";
  label: string;
  eventType: "alerted" | "recovered";
  severity: "warning" | "critical" | null;
  streakCount: number;
  streakStartedAt: string | null;
  failureHoursElapsed: number | null;
  latestError: string | null;
  emailAttempted: boolean;
  emailSent: boolean;
  emailRecipientCount: number;
  slackAttempted: boolean;
  slackSent: boolean;
  webhookAttempted: boolean;
  webhookSent: boolean;
  occurredAt: string;
  escalated?: boolean;
};

function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }): Response {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    json: async () => body,
  } as unknown as Response;
}

function makeEntry(overrides: Partial<Entry> & { id: number }): Entry {
  return {
    purgerKey: "delivery_body",
    label: "Delivery body purger",
    eventType: "alerted",
    severity: "critical",
    streakCount: 5,
    streakStartedAt: "2026-04-22T08:00:00Z",
    failureHoursElapsed: 6.0,
    latestError: "timeout",
    emailAttempted: true,
    emailSent: true,
    emailRecipientCount: 3,
    slackAttempted: true,
    slackSent: true,
    webhookAttempted: false,
    webhookSent: false,
    occurredAt: "2026-04-22T14:00:00Z",
    ...overrides,
  };
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PurgerAlertHistoryPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  authFetchMock.mockReset();
  toastMock.mockReset();
});

afterEach(() => {
  cleanup();
});

// Task #1337 — Task #1291 added an "Escalated" badge to rows in the
// Past purger alerts history list when the backend re-paged on-call
// for a long-running open incident. The backend escalator already has
// unit coverage (see api-server/src/__tests__/webhook-purger-failure-alerts.test.ts)
// but the frontend marker had no test, so a refactor of the row could
// drop it silently. These tests pin the visual contract.
describe("PurgerAlertHistoryPanel — Escalated badge", () => {
  it("renders the red 'Escalated' badge for history rows where escalated=true", async () => {
    const entries: Entry[] = [
      makeEntry({ id: 4242, escalated: true }),
    ];
    authFetchMock.mockImplementation(async () => jsonResponse({ events: entries }));
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(screen.getByTestId("list-purger-alert-history")).toBeTruthy();
    });

    const row = screen.getByTestId("row-purger-alert-history-4242");
    const badge = within(row).getByTestId(
      "badge-purger-alert-history-escalated-4242",
    );
    expect(badge).toBeTruthy();
    expect(badge.textContent).toContain("Escalated");
    // The visual contract is a red badge — assert at least one of the
    // red Tailwind utilities is on the badge so a future refactor that
    // changes it to a neutral colour fails this test.
    expect(badge.className).toMatch(/\bbg-red-100\b/);
    expect(badge.className).toMatch(/\btext-red-800\b/);
  });

  it("omits the 'Escalated' badge when the history row's escalated flag is false", async () => {
    const entries: Entry[] = [
      makeEntry({ id: 4243, escalated: false }),
    ];
    authFetchMock.mockImplementation(async () => jsonResponse({ events: entries }));
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(screen.getByTestId("list-purger-alert-history")).toBeTruthy();
    });

    const row = screen.getByTestId("row-purger-alert-history-4243");
    expect(within(row).queryByTestId(
      "badge-purger-alert-history-escalated-4243",
    )).toBeNull();
    // Sanity: the row itself rendered, just without the escalated marker.
    expect(within(row).getByTestId("badge-purger-alert-history-event-4243"))
      .toBeTruthy();
  });
});
