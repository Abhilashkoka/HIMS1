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

// Task #1344 — these tests pin down the contract that the Preview
// modal and the Download CSV path stay in sync: the modal renders
// exactly the rows the JSON list contains for the active filter (which
// is the same filter the CSV download honours), and clicking Preview
// never triggers a CSV download.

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
    purgerKey: "delivery_body",
    label: "Delivery body purger",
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

const csvCalls = () =>
  authFetchMock.mock.calls.filter(([url]) =>
    typeof url === "string" && url.includes("/purger-alert-history.csv"),
  );

beforeEach(() => {
  authFetchMock.mockReset();
  toastMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("PurgerAlertHistoryPanel — Preview modal stays in sync with CSV", () => {
  it("renders the same rows the CSV would for the active 'Delivery body' filter, and matches the inline list count", async () => {
    // Two delivery_body rows live on the server; one shared_view row is
    // there too, but the filter chip narrows the JSON query so the
    // panel + modal only see the matching two. The CSV download honours
    // the exact same purgerKey query string, so "rows the CSV would
    // include" == events.length for the active filter.
    const allEntries: Entry[] = [
      makeEntry({ id: 101, purgerKey: "delivery_body", label: "Delivery body purger" }),
      makeEntry({
        id: 102,
        purgerKey: "delivery_body",
        label: "Delivery body purger",
        eventType: "recovered",
        severity: null,
        latestError: null,
      }),
      makeEntry({
        id: 103,
        purgerKey: "shared_view_events",
        label: "Shared-view events purger",
      }),
    ];
    authFetchMock.mockImplementation(async (url: string) => {
      // The panel always hits the JSON endpoint with limit + filter;
      // we honour the purgerKey filter exactly the same way the server
      // would so the test asserts the contract, not the mock.
      const params = new URL(`http://x${url.startsWith("/") ? url : "/" + url}`).searchParams;
      const key = params.get("purgerKey");
      const events = key ? allEntries.filter(e => e.purgerKey === key) : allEntries;
      return jsonResponse({ events });
    });

    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(matchingHistoryCalls().length).toBeGreaterThanOrEqual(1);
    });

    // Apply the Delivery body filter — both list and modal must agree.
    await user.click(
      screen.getByTestId("btn-purger-alert-history-filter-delivery_body"),
    );
    await waitFor(() => {
      const last = matchingHistoryCalls().slice(-1)[0]![0] as string;
      expect(last).toContain("purgerKey=delivery_body");
    });

    // Inline list should hold exactly the 2 delivery_body rows.
    await waitFor(() => {
      const list = screen.getByTestId("list-purger-alert-history");
      expect(within(list).getAllByTestId(/^row-purger-alert-history-\d+$/)).toHaveLength(2);
    });
    const list = screen.getByTestId("list-purger-alert-history");
    const inlineRowCount = within(list).getAllByTestId(/^row-purger-alert-history-\d+$/).length;

    // Open the Preview modal. The fetch count must NOT increase — the
    // modal reuses the same query data, so what the admin sees matches
    // what the CSV would export byte-for-byte.
    const callsBeforePreview = matchingHistoryCalls().length;
    await user.click(screen.getByTestId("btn-purger-alert-history-preview"));

    await waitFor(() => {
      expect(screen.getByTestId("dialog-purger-alert-history-preview")).toBeTruthy();
    });
    const dialog = screen.getByTestId("dialog-purger-alert-history-preview");
    const table = within(dialog).getByTestId("table-purger-alert-history-preview");
    const modalRows = within(table).getAllByTestId(/^row-purger-alert-history-preview-\d+$/);

    // Same row count in the modal as in the inline list — and that
    // count is the same N the CSV would contain for this filter.
    expect(modalRows).toHaveLength(inlineRowCount);
    expect(modalRows).toHaveLength(2);

    // Per-row IDs line up between inline list and preview modal — i.e.
    // the modal isn't just showing the right *count* but the right
    // *rows*, which is what the CSV would export.
    const inlineIds = within(list)
      .getAllByTestId(/^row-purger-alert-history-\d+$/)
      .map(el => el.getAttribute("data-testid")!.replace("row-purger-alert-history-", ""))
      .sort();
    const modalIds = modalRows
      .map(el =>
        el.getAttribute("data-testid")!.replace("row-purger-alert-history-preview-", ""),
      )
      .sort();
    expect(modalIds).toEqual(inlineIds);

    // The dialog description spells out the row count it's showing,
    // which matches the active filter label.
    expect(
      within(dialog).getByText(
        /Same 2 rows the CSV download would contain for filter: Delivery body\./i,
      ),
    ).toBeTruthy();

    // No new JSON fetch fired just to open the modal.
    expect(matchingHistoryCalls()).toHaveLength(callsBeforePreview);
  });

  it("shows the modal loading state while the underlying query is in flight", async () => {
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

    // Open the Preview before the request resolves.
    await waitFor(() => {
      expect(screen.getByTestId("text-purger-alert-history-loading")).toBeTruthy();
    });
    await user.click(screen.getByTestId("btn-purger-alert-history-preview"));

    await waitFor(() => {
      expect(
        screen.getByTestId("text-purger-alert-history-preview-loading"),
      ).toBeTruthy();
    });
    expect(
      screen.queryByTestId("table-purger-alert-history-preview"),
    ).toBeNull();
    expect(
      screen.queryByTestId("text-purger-alert-history-preview-empty"),
    ).toBeNull();
    expect(
      screen.queryByTestId("text-purger-alert-history-preview-error"),
    ).toBeNull();

    resolveFetch?.(jsonResponse({ events: [] }));
    await waitFor(() => {
      expect(
        screen.getByTestId("text-purger-alert-history-preview-empty"),
      ).toBeTruthy();
    });
  });

  it("shows the modal empty state when the active filter has no rows", async () => {
    authFetchMock.mockImplementation(async () => jsonResponse({ events: [] }));
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(screen.getByTestId("text-purger-alert-history-empty")).toBeTruthy();
    });

    await user.click(screen.getByTestId("btn-purger-alert-history-preview"));

    await waitFor(() => {
      expect(
        screen.getByTestId("text-purger-alert-history-preview-empty"),
      ).toBeTruthy();
    });
    expect(
      screen.queryByTestId("table-purger-alert-history-preview"),
    ).toBeNull();
    expect(
      screen.queryByTestId("text-purger-alert-history-preview-error"),
    ).toBeNull();
  });

  it("shows the modal error state when the underlying query fails", async () => {
    authFetchMock.mockImplementation(async () =>
      jsonResponse({ error: "nope" }, { ok: false, status: 500 }),
    );
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(screen.getByTestId("text-purger-alert-history-error")).toBeTruthy();
    });

    await user.click(screen.getByTestId("btn-purger-alert-history-preview"));

    await waitFor(() => {
      expect(
        screen.getByTestId("text-purger-alert-history-preview-error"),
      ).toBeTruthy();
    });
    expect(
      screen.queryByTestId("table-purger-alert-history-preview"),
    ).toBeNull();
    expect(
      screen.queryByTestId("text-purger-alert-history-preview-empty"),
    ).toBeNull();
  });

  it("clicking Preview does NOT trigger a CSV download, and Download CSV still works unchanged afterwards", async () => {
    const entries: Entry[] = [
      makeEntry({ id: 201, purgerKey: "delivery_body" }),
    ];
    authFetchMock.mockImplementation(async (url: string) => {
      if (url.includes(".csv")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/csv; charset=utf-8" }),
          blob: async () => new Blob(["\uFEFFheader\n"], { type: "text/csv" }),
        } as unknown as Response;
      }
      return jsonResponse({ events: entries });
    });

    // jsdom doesn't ship these — stub so the CSV programmatic-anchor
    // path doesn't throw when we actually do trigger a download.
    const createObjectURL = vi.fn(() => "blob:fake");
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });

    // Spy on programmatic anchor clicks: the CSV path materialises an
    // <a download> and calls .click() on it. If Preview accidentally
    // triggered the same flow we'd see an anchor click here.
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click");

    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(screen.getByTestId("list-purger-alert-history")).toBeTruthy();
    });

    // Click Preview — no CSV request, no anchor click, no createObjectURL.
    await user.click(screen.getByTestId("btn-purger-alert-history-preview"));
    await waitFor(() => {
      expect(screen.getByTestId("dialog-purger-alert-history-preview")).toBeTruthy();
    });
    expect(csvCalls()).toHaveLength(0);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(anchorClickSpy).not.toHaveBeenCalled();

    // Close the modal — still no CSV side-effects.
    await user.click(screen.getByTestId("btn-purger-alert-history-preview-close"));
    await waitFor(() => {
      expect(
        screen.queryByTestId("dialog-purger-alert-history-preview"),
      ).toBeNull();
    });
    expect(csvCalls()).toHaveLength(0);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(anchorClickSpy).not.toHaveBeenCalled();

    // Now click Download CSV — the existing path must still work
    // exactly as before: one CSV fetch, one createObjectURL, one anchor
    // click, no error toast.
    await user.click(screen.getByTestId("btn-purger-alert-history-download-csv"));
    await waitFor(() => {
      expect(csvCalls()).toHaveLength(1);
    });
    await waitFor(() => {
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    });
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    const errorToast = toastMock.mock.calls.find(([arg]) =>
      typeof arg === "object" && arg && "title" in arg && arg.title === "Could not download CSV",
    );
    expect(errorToast).toBeUndefined();

    anchorClickSpy.mockRestore();
  });
});
