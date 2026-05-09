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
import {
  PurgerAlertHistoryPanel,
  resolvePurgerAlertHistoryRange,
  defaultPurgerAlertHistoryFromInput,
  defaultPurgerAlertHistoryToInput,
  resolvePurgerAlertHistoryPresetInputs,
} from "../WebhookSubscriptions";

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
  toastMock.mockReset();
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
    // Task #1298 — the panel pre-populates a 30-day from/to window so
    // the visible pickers match the actual server query. The initial
    // request must include both range params.
    expect(url).toContain("from=");
    expect(url).toContain("to=");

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

  it("threads the active from/to range into both the JSON query and the CSV download URL", async () => {
    authFetchMock.mockImplementation(async (url) => {
      if (typeof url === "string" && url.includes(".csv")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/csv; charset=utf-8" }),
          blob: async () => new Blob(["x"], { type: "text/csv" }),
          json: async () => ({}),
        } as unknown as Response;
      }
      return jsonResponse({ events: [] });
    });
    // jsdom doesn't implement these — stub them so the CSV click path
    // doesn't throw on the programmatic anchor download.
    const createObjectURLMock = vi.fn(() => "blob:fake");
    const revokeObjectURLMock = vi.fn();
    (URL as unknown as { createObjectURL: typeof createObjectURLMock })
      .createObjectURL = createObjectURLMock;
    (URL as unknown as { revokeObjectURL: typeof revokeObjectURLMock })
      .revokeObjectURL = revokeObjectURLMock;

    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(matchingHistoryCalls()).toHaveLength(1);
    });

    // Type a tight Apr 12 → Apr 12 window. Clear first because the
    // panel pre-populates the pickers with a 30-day default range.
    const fromInput = screen.getByTestId("input-purger-alert-history-from") as HTMLInputElement;
    const toInput = screen.getByTestId("input-purger-alert-history-to") as HTMLInputElement;
    await user.clear(fromInput);
    await user.clear(toInput);
    await user.type(fromInput, "2026-04-12");
    await user.type(toInput, "2026-04-12");

    await waitFor(() => {
      const last = matchingHistoryCalls().slice(-1)[0]![0] as string;
      expect(last).toContain("from=");
      expect(last).toContain("to=");
    });
    const lastJson = matchingHistoryCalls().slice(-1)[0]![0] as string;
    // No range error visible.
    expect(screen.queryByTestId("text-purger-alert-history-range-error")).toBeNull();

    // Trigger CSV download — the URL must include the same window.
    await user.click(screen.getByTestId("btn-purger-alert-history-download-csv"));
    await waitFor(() => {
      const csvCall = authFetchMock.mock.calls.find(
        ([u]) => typeof u === "string" && u.includes("/purger-alert-history.csv"),
      );
      expect(csvCall).toBeTruthy();
      const csvUrl = csvCall![0] as string;
      expect(csvUrl).toContain("from=");
      expect(csvUrl).toContain("to=");
    });
    // Sanity: same encoded `from` value lands on both URLs.
    const fromMatch = lastJson.match(/from=([^&]+)/);
    expect(fromMatch).toBeTruthy();
    const csvCall = authFetchMock.mock.calls.find(
      ([u]) => typeof u === "string" && u.includes("/purger-alert-history.csv"),
    )!;
    expect(csvCall[0] as string).toContain(`from=${fromMatch![1]}`);
  });

  it("shows an inline range error and skips the request when 'to' precedes 'from'", async () => {
    authFetchMock.mockImplementation(async () => jsonResponse({ events: [] }));
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(matchingHistoryCalls()).toHaveLength(1);
    });

    const fromInput = screen.getByTestId("input-purger-alert-history-from") as HTMLInputElement;
    const toInput = screen.getByTestId("input-purger-alert-history-to") as HTMLInputElement;
    await user.clear(fromInput);
    await user.clear(toInput);
    await user.type(fromInput, "2026-04-20");
    await user.type(toInput, "2026-04-10");

    await waitFor(() => {
      expect(screen.getByTestId("text-purger-alert-history-range-error")).toBeTruthy();
    });
    // Download button is disabled while the picker is invalid so the
    // toast doesn't have to surface a 400 the inline error already
    // explains.
    const csvBtn = screen.getByTestId("btn-purger-alert-history-download-csv") as HTMLButtonElement;
    expect(csvBtn.disabled).toBe(true);
  });

  it("defaults the from/to pickers to a rolling 30-day local-day window", () => {
    const now = new Date(2026, 4, 8, 14, 30, 0); // 2026-05-08 14:30 local
    expect(defaultPurgerAlertHistoryToInput(now)).toBe("2026-05-08");
    expect(defaultPurgerAlertHistoryFromInput(now)).toBe("2026-04-08");
  });

  it("resolvePurgerAlertHistoryRange parses local-date inputs and detects bad ordering", () => {
    expect(resolvePurgerAlertHistoryRange("", "")).toEqual({
      fromIso: null,
      toIso: null,
      error: null,
    });
    const ok = resolvePurgerAlertHistoryRange("2026-04-12", "2026-04-12");
    expect(ok.error).toBeNull();
    expect(ok.fromIso).not.toBeNull();
    expect(ok.toIso).not.toBeNull();
    // Upper bound is exclusive (one day past `to`), so the window
    // covers every alert on Apr 12 in local time.
    expect(new Date(ok.toIso!).getTime()).toBeGreaterThan(
      new Date(ok.fromIso!).getTime(),
    );

    const bad = resolvePurgerAlertHistoryRange("2026-04-20", "2026-04-10");
    expect(bad.error).toBe("'to' must be on or after 'from'");
    expect(bad.fromIso).toBeNull();
    expect(bad.toIso).toBeNull();
  });

  // Task #1336 — when the CSV route signals it had to clip older rows,
  // the panel must surface a destructive "CSV truncated" toast so the
  // admin who downloaded the file isn't left drawing conclusions from a
  // silently-shortened export. We mock the JSON list call AND the CSV
  // call separately so the second response can carry the X-Purger-
  // Alert-History-Truncated header and a Blob body.
  it("warns the admin when the CSV download was clipped at the server cap", async () => {
    // Stub the createObjectURL / revokeObjectURL pair the panel uses
    // to materialise the Blob into a download link.
    const createObjectURL = vi.fn(() => "blob:mock");
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });

    authFetchMock.mockImplementation(async (url: string) => {
      if (url.includes(".csv")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({
            "content-type": "text/csv; charset=utf-8",
            "x-purger-alert-history-truncated": "true",
            "x-purger-alert-history-limit": "1000",
            "x-purger-alert-history-max": "1000",
          }),
          blob: async () => new Blob(["\uFEFFheader\n"], { type: "text/csv" }),
        } as unknown as Response;
      }
      return jsonResponse({ events: [] });
    });

    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(screen.getByTestId("text-purger-alert-history-empty")).toBeTruthy();
    });

    await user.click(
      screen.getByTestId("btn-purger-alert-history-download-csv"),
    );

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalled();
    });
    const truncatedCall = toastMock.mock.calls.find(([arg]) =>
      typeof arg === "object" && arg && "title" in arg && arg.title === "CSV truncated",
    );
    expect(truncatedCall).toBeTruthy();
    const description = String(truncatedCall![0].description);
    expect(description).toContain("1000");
    expect(description.toLowerCase()).toContain("clipped");
    expect(truncatedCall![0].variant).toBe("destructive");
  });

  // The matching negative: when the server reports no truncation, the
  // panel must NOT surface a "CSV truncated" toast — otherwise admins
  // would learn to ignore the warning the moment it loses signal.
  it("does not warn when the CSV header reports the export was complete", async () => {
    const createObjectURL = vi.fn(() => "blob:mock");
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });

    authFetchMock.mockImplementation(async (url: string) => {
      if (url.includes(".csv")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({
            "content-type": "text/csv; charset=utf-8",
            "x-purger-alert-history-truncated": "false",
            "x-purger-alert-history-limit": "200",
            "x-purger-alert-history-max": "1000",
          }),
          blob: async () => new Blob(["\uFEFFheader\n"], { type: "text/csv" }),
        } as unknown as Response;
      }
      return jsonResponse({ events: [] });
    });

    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(screen.getByTestId("text-purger-alert-history-empty")).toBeTruthy();
    });

    await user.click(
      screen.getByTestId("btn-purger-alert-history-download-csv"),
    );

    // Wait for the CSV request to land before asserting "no toast".
    await waitFor(() => {
      expect(
        authFetchMock.mock.calls.some(([u]) =>
          typeof u === "string" && u.includes(".csv"),
        ),
      ).toBe(true);
    });
    // Give the click handler a tick to settle (toast fires synchronously
    // after the blob resolves) before asserting nothing was raised.
    await Promise.resolve();
    const truncatedCall = toastMock.mock.calls.find(([arg]) =>
      typeof arg === "object" && arg && "title" in arg && arg.title === "CSV truncated",
    );
    expect(truncatedCall).toBeUndefined();
  });

  // Task #1338 — quick-pick presets row above the from/to inputs.
  it("resolvePurgerAlertHistoryPresetInputs maps each preset to a local-day window", () => {
    const now = new Date(2026, 4, 8, 14, 30, 0); // 2026-05-08 14:30 local
    expect(resolvePurgerAlertHistoryPresetInputs("24h", now)).toEqual({
      fromInput: "2026-05-08",
      toInput: "2026-05-08",
    });
    expect(resolvePurgerAlertHistoryPresetInputs("7d", now)).toEqual({
      fromInput: "2026-05-01",
      toInput: "2026-05-08",
    });
    expect(resolvePurgerAlertHistoryPresetInputs("30d", now)).toEqual({
      fromInput: "2026-04-08",
      toInput: "2026-05-08",
    });
  });

  it("clicking a preset populates the from/to inputs and refetches", async () => {
    authFetchMock.mockImplementation(async () => jsonResponse({ events: [] }));
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(matchingHistoryCalls()).toHaveLength(1);
    });

    const fromInput = screen.getByTestId("input-purger-alert-history-from") as HTMLInputElement;
    const toInput = screen.getByTestId("input-purger-alert-history-to") as HTMLInputElement;
    const initialFrom = fromInput.value;

    // The 30d preset is the default — click 24h to flip the window.
    await user.click(screen.getByTestId("btn-purger-alert-history-preset-24h"));

    await waitFor(() => {
      expect(fromInput.value).not.toBe(initialFrom);
    });
    // 24h collapses both pickers to today's local date.
    expect(fromInput.value).toBe(toInput.value);
    // The aria-pressed state moves to the clicked preset.
    expect(
      (screen.getByTestId("btn-purger-alert-history-preset-24h") as HTMLButtonElement)
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      (screen.getByTestId("btn-purger-alert-history-preset-30d") as HTMLButtonElement)
        .getAttribute("aria-pressed"),
    ).toBe("false");

    // The query refetched against the new window.
    await waitFor(() => {
      expect(matchingHistoryCalls().length).toBeGreaterThanOrEqual(2);
    });
    const last = matchingHistoryCalls().slice(-1)[0]![0] as string;
    expect(last).toContain("from=");
    expect(last).toContain("to=");
  });

  it("typing into a date input flips the active preset to Custom", async () => {
    authFetchMock.mockImplementation(async () => jsonResponse({ events: [] }));
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(matchingHistoryCalls()).toHaveLength(1);
    });

    // 30d preset is highlighted by default.
    expect(
      (screen.getByTestId("btn-purger-alert-history-preset-30d") as HTMLButtonElement)
        .getAttribute("aria-pressed"),
    ).toBe("true");

    const fromInput = screen.getByTestId("input-purger-alert-history-from") as HTMLInputElement;
    await user.clear(fromInput);
    await user.type(fromInput, "2026-04-12");

    await waitFor(() => {
      expect(
        (screen.getByTestId("btn-purger-alert-history-preset-custom") as HTMLButtonElement)
          .getAttribute("aria-pressed"),
      ).toBe("true");
    });
    expect(
      (screen.getByTestId("btn-purger-alert-history-preset-30d") as HTMLButtonElement)
        .getAttribute("aria-pressed"),
    ).toBe("false");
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
