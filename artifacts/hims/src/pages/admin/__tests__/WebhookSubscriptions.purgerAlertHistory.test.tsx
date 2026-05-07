import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/authFetch", () => ({
  authFetch: vi.fn(),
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
    purgerKey: "shared_view_events",
    label: "Shared-view events purger",
    eventType: "alerted",
    severity: "warning",
    streakCount: 3,
    streakStartedAt: "2026-04-22T10:00:00Z",
    failureHoursElapsed: 2.5,
    latestError: "boom",
    emailAttempted: true,
    emailSent: true,
    emailRecipientCount: 2,
    slackAttempted: true,
    slackSent: false,
    webhookAttempted: false,
    webhookSent: false,
    occurredAt: "2026-04-22T12:30:00Z",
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

const matchingHistoryCalls = () =>
  authFetchMock.mock.calls.filter(([url]) =>
    typeof url === "string" && url.includes("/public-api/webhooks/purger-alert-history"),
  );

beforeEach(() => {
  authFetchMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("PurgerAlertHistoryPanel", () => {
  it("does not fetch the alert history while collapsed", async () => {
    authFetchMock.mockImplementation(async () => jsonResponse({ events: [] }));
    renderPanel();

    expect(screen.getByTestId("card-purger-alert-history")).toBeTruthy();
    // Body is hidden — toggle button is the only control rendered.
    expect(screen.queryByTestId("block-purger-alert-history-filters")).toBeNull();
    // Give React Query a tick — there should still be no network call.
    await Promise.resolve();
    expect(matchingHistoryCalls()).toHaveLength(0);
  });

  it("fetches with limit=200 (no purgerKey) when expanded and renders rows", async () => {
    const entries: Entry[] = [
      makeEntry({ id: 11, eventType: "alerted", severity: "critical" }),
      makeEntry({
        id: 12,
        eventType: "recovered",
        severity: null,
        latestError: null,
      }),
    ];
    authFetchMock.mockImplementation(async () => jsonResponse({ events: entries }));
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));

    await waitFor(() => {
      expect(screen.getByTestId("list-purger-alert-history")).toBeTruthy();
    });

    const calls = matchingHistoryCalls();
    expect(calls).toHaveLength(1);
    const url = calls[0][0] as string;
    expect(url).toContain("limit=200");
    expect(url).not.toContain("purgerKey=");

    const list = screen.getByTestId("list-purger-alert-history");
    expect(within(list).getByTestId("row-purger-alert-history-11")).toBeTruthy();
    expect(within(list).getByTestId("row-purger-alert-history-12")).toBeTruthy();
    expect(screen.getByTestId("text-purger-alert-history-summary").textContent)
      .toContain("2 events");
  });

  it("re-issues the query with purgerKey when a filter chip is clicked", async () => {
    authFetchMock.mockImplementation(async () => jsonResponse({ events: [] }));
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(matchingHistoryCalls()).toHaveLength(1);
    });

    await user.click(
      screen.getByTestId("btn-purger-alert-history-filter-delivery_body"),
    );
    await waitFor(() => {
      expect(matchingHistoryCalls()).toHaveLength(2);
    });
    const second = matchingHistoryCalls()[1][0] as string;
    expect(second).toContain("limit=200");
    expect(second).toContain("purgerKey=delivery_body");

    await user.click(
      screen.getByTestId("btn-purger-alert-history-filter-filter_rescue"),
    );
    await waitFor(() => {
      expect(matchingHistoryCalls()).toHaveLength(3);
    });
    const third = matchingHistoryCalls()[2][0] as string;
    expect(third).toContain("purgerKey=filter_rescue");

    // Going back to "All purgers" drops the purgerKey param entirely.
    await user.click(screen.getByTestId("btn-purger-alert-history-filter-all"));
    await waitFor(() => {
      expect(matchingHistoryCalls()).toHaveLength(4);
    });
    const fourth = matchingHistoryCalls()[3][0] as string;
    expect(fourth).toContain("limit=200");
    expect(fourth).not.toContain("purgerKey=");
  });

  it("shows the loading state while the request is in flight", async () => {
    let resolveFetch: ((value: Response) => void) | undefined;
    authFetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));

    await waitFor(() => {
      expect(screen.getByTestId("text-purger-alert-history-loading")).toBeTruthy();
    });
    expect(screen.queryByTestId("text-purger-alert-history-empty")).toBeNull();
    expect(screen.queryByTestId("list-purger-alert-history")).toBeNull();

    resolveFetch?.(jsonResponse({ events: [] }));
    await waitFor(() => {
      expect(screen.getByTestId("text-purger-alert-history-empty")).toBeTruthy();
    });
  });

  it("shows the empty state when the response carries no events", async () => {
    authFetchMock.mockImplementation(async () => jsonResponse({ events: [] }));
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));

    await waitFor(() => {
      expect(screen.getByTestId("text-purger-alert-history-empty")).toBeTruthy();
    });
    expect(screen.queryByTestId("list-purger-alert-history")).toBeNull();
    expect(screen.queryByTestId("text-purger-alert-history-error")).toBeNull();
  });

  it("shows the error state when the request fails", async () => {
    authFetchMock.mockImplementation(async () =>
      jsonResponse({ error: "nope" }, { ok: false, status: 500 }),
    );
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));

    await waitFor(() => {
      expect(screen.getByTestId("text-purger-alert-history-error")).toBeTruthy();
    });
    expect(screen.queryByTestId("list-purger-alert-history")).toBeNull();
    expect(screen.queryByTestId("text-purger-alert-history-empty")).toBeNull();
  });
});
