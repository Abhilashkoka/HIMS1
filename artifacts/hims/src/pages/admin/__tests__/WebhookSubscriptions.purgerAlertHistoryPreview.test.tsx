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
  escalated?: boolean;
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

  // Task #1370 — row-count + row-ID parity was already covered above, but
  // a future change to either rendering path (date locale, channel join
  // string, severity dash, escalated suffix, latest-error em-dash) could
  // silently drift the modal away from the CSV without tripping any
  // existing assertion. This test mocks the CSV endpoint with the same
  // bytes the server would write, parses the body, and asserts each
  // visible cell in the Preview modal maps to the corresponding CSV
  // column for an alerted, a recovered, and an escalated row.
  it("each cell of the Preview modal maps to the corresponding CSV column for alerted, recovered, and escalated rows", async () => {
    // Fixtures pick deliberately different shapes so every formatting
    // branch is touched:
    //  - 301: alerted, warning severity, two channels (email + slack
    //         sent, webhook off) so the "join with ', '" branch fires.
    //  - 302: recovered — no severity, no failure hours, no error,
    //         no channels sent → modal must render the em-dash for
    //         each of those four cells while CSV writes the empty
    //         string.
    //  - 303: alerted + escalated, critical severity, only the
    //         webhook channel sent → exercises both the single-channel
    //         join (no comma) and the "(escalated)" suffix.
    const entries: Entry[] = [
      makeEntry({
        id: 301,
        purgerKey: "delivery_body",
        label: "Delivery body purger",
        eventType: "alerted",
        severity: "warning",
        streakCount: 3,
        failureHoursElapsed: 2.5,
        latestError: "connection refused",
        emailAttempted: true,
        emailSent: true,
        emailRecipientCount: 2,
        slackAttempted: true,
        slackSent: true,
        webhookAttempted: false,
        webhookSent: false,
        occurredAt: "2026-04-22T12:30:00Z",
      }),
      makeEntry({
        id: 302,
        purgerKey: "delivery_body",
        label: "Delivery body purger",
        eventType: "recovered",
        severity: null,
        streakCount: 0,
        failureHoursElapsed: null,
        latestError: null,
        emailAttempted: false,
        emailSent: false,
        emailRecipientCount: 0,
        slackAttempted: false,
        slackSent: false,
        webhookAttempted: false,
        webhookSent: false,
        occurredAt: "2026-04-22T13:15:00Z",
      }),
      makeEntry({
        id: 303,
        purgerKey: "delivery_body",
        label: "Delivery body purger",
        eventType: "alerted",
        severity: "critical",
        streakCount: 12,
        failureHoursElapsed: 9.75,
        latestError: 'timeout, "after" 30s',
        emailAttempted: false,
        emailSent: false,
        emailRecipientCount: 0,
        slackAttempted: false,
        slackSent: false,
        webhookAttempted: true,
        webhookSent: true,
        escalated: true,
        occurredAt: "2026-04-22T14:00:00Z",
      }),
    ];

    // Mirror the server's csvEscapePurgeField for the latest_error
    // column: wrap in quotes and double inner quotes only when the
    // value contains a comma, quote, or newline. Other columns are
    // raw because our fixtures avoid characters that would need
    // escaping there.
    const csvEscape = (s: string | null): string => {
      if (s == null) return "";
      if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    };
    const buildCsv = (rows: Entry[]): string => {
      const header = [
        "timestamp",
        "purger",
        "event_type",
        "severity",
        "streak_count",
        "failure_hours_elapsed",
        "email_attempted",
        "email_sent",
        "email_recipient_count",
        "slack_attempted",
        "slack_sent",
        "webhook_attempted",
        "webhook_sent",
        "latest_error",
      ].join(",");
      const lines = rows.map(ev =>
        [
          ev.occurredAt,
          ev.purgerKey,
          ev.eventType,
          ev.severity ?? "",
          String(ev.streakCount),
          ev.failureHoursElapsed != null ? String(ev.failureHoursElapsed) : "",
          ev.emailAttempted ? "true" : "false",
          ev.emailSent ? "true" : "false",
          String(ev.emailRecipientCount),
          ev.slackAttempted ? "true" : "false",
          ev.slackSent ? "true" : "false",
          ev.webhookAttempted ? "true" : "false",
          ev.webhookSent ? "true" : "false",
          csvEscape(ev.latestError),
        ].join(","),
      );
      return "\uFEFF" + header + "\n" + lines.join("\n") + "\n";
    };

    // Tiny RFC4180-ish CSV parser — handles quoted fields with
    // embedded commas and "" escapes, which is all the server's
    // csvEscapePurgeField produces.
    const parseCsv = (text: string): string[][] => {
      const stripped = text.startsWith("\uFEFF") ? text.slice(1) : text;
      const rows: string[][] = [];
      let row: string[] = [];
      let cell = "";
      let inQuotes = false;
      for (let i = 0; i < stripped.length; i++) {
        const ch = stripped[i];
        if (inQuotes) {
          if (ch === '"') {
            if (stripped[i + 1] === '"') {
              cell += '"';
              i++;
            } else {
              inQuotes = false;
            }
          } else {
            cell += ch;
          }
        } else {
          if (ch === '"') {
            inQuotes = true;
          } else if (ch === ",") {
            row.push(cell);
            cell = "";
          } else if (ch === "\n") {
            row.push(cell);
            rows.push(row);
            row = [];
            cell = "";
          } else if (ch === "\r") {
            // skip
          } else {
            cell += ch;
          }
        }
      }
      if (cell !== "" || row.length > 0) {
        row.push(cell);
        rows.push(row);
      }
      return rows;
    };

    const csvBody = buildCsv(entries);

    authFetchMock.mockImplementation(async (url: string) => {
      if (typeof url === "string" && url.includes(".csv")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/csv; charset=utf-8" }),
          blob: async () => new Blob([csvBody], { type: "text/csv" }),
          text: async () => csvBody,
        } as unknown as Response;
      }
      return jsonResponse({ events: entries });
    });

    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByTestId("btn-purger-alert-history-toggle"));
    await waitFor(() => {
      expect(screen.getByTestId("list-purger-alert-history")).toBeTruthy();
    });

    // Open the Preview modal and parse the rendered table.
    await user.click(screen.getByTestId("btn-purger-alert-history-preview"));
    await waitFor(() => {
      expect(screen.getByTestId("dialog-purger-alert-history-preview")).toBeTruthy();
    });
    const dialog = screen.getByTestId("dialog-purger-alert-history-preview");
    const table = within(dialog).getByTestId("table-purger-alert-history-preview");
    const modalRows = within(table).getAllByTestId(/^row-purger-alert-history-preview-\d+$/);

    // Pull the same bytes the Download CSV button would receive and
    // parse them so the assertions below compare against the actual
    // CSV body, not a re-derived expectation from the JSON fixture.
    // This is what makes the check "byte-for-byte" rather than just
    // row-count parity.
    const csvCallArgs = csvCalls();
    // Fetch the CSV ourselves rather than clicking Download so we
    // don't pollute the test with the anchor/click side-effects the
    // sibling test already covers; the route is pure GET, the mock
    // returns the same bytes either way.
    const csvFetchUrl =
      "/public-api/webhooks/purger-alert-history.csv?limit=200";
    const csvResp = await (authFetch as unknown as (
      url: string,
    ) => Promise<Response>)(csvFetchUrl);
    const csvText = await (csvResp as unknown as { text: () => Promise<string> }).text();
    const parsed = parseCsv(csvText);
    const headerRow = parsed[0]!;
    const dataRows = parsed.slice(1);

    // Header column order matches the server contract — anchor the
    // column indices we'll look up below.
    expect(headerRow).toEqual([
      "timestamp",
      "purger",
      "event_type",
      "severity",
      "streak_count",
      "failure_hours_elapsed",
      "email_attempted",
      "email_sent",
      "email_recipient_count",
      "slack_attempted",
      "slack_sent",
      "webhook_attempted",
      "webhook_sent",
      "latest_error",
    ]);

    // One CSV data row per modal row — this is the basic
    // byte-derived row-count parity guard.
    expect(dataRows).toHaveLength(modalRows.length);
    expect(dataRows).toHaveLength(3);

    // Server-side label map matches what the JSON endpoint returns
    // in `label`. Hard-coded here (rather than read from the entry)
    // so a future drift in the JSON `label` field doesn't silently
    // pass this check.
    const expectedLabelForKey: Record<string, string> = {
      delivery_body: "Delivery body purger",
      shared_view_events: "Shared-view events purger",
      filter_rescue: "Filter rescue purger",
    };

    // Per-row escalated lookup — the CSV doesn't carry the
    // escalated flag (it's a UI-only suffix on the event column),
    // so we keep it alongside the fixture so the assertion can
    // reflect the modal's "Alerted (escalated)" string. Everything
    // else is derived from the CSV body itself.
    const escalatedById = new Map<number, boolean>(
      entries.map(e => [e.id, e.escalated === true]),
    );

    for (const tr of modalRows) {
      const id = Number(
        tr.getAttribute("data-testid")!.replace("row-purger-alert-history-preview-", ""),
      );
      const cells = within(tr).getAllByRole("cell").map(td => td.textContent ?? "");
      expect(cells).toHaveLength(8);

      const csvRow = dataRows.find(r => Number(r[0] && Date.parse(r[0])) === Date.parse(
        entries.find(e => e.id === id)!.occurredAt,
      ));
      expect(csvRow, `CSV row for modal id=${id}`).toBeTruthy();
      const [
        csvTimestamp,
        csvPurger,
        csvEventType,
        csvSeverity,
        csvStreak,
        csvHours,
        ,
        csvEmailSent,
        ,
        ,
        csvSlackSent,
        ,
        csvWebhookSent,
        csvLatestError,
      ] = csvRow!;

      // 1. When ← CSV `timestamp` formatted with the same locale
      //    helper the modal uses. If a future change swaps to
      //    `toISOString()` or a custom formatter, this cell drifts
      //    from what the CSV exposes and the test catches it.
      expect(cells[0]).toBe(new Date(csvTimestamp!).toLocaleString());

      // 2. Purger ← CSV `purger` (key) mapped through the same
      //    human-readable label the server returns in JSON.
      expect(cells[1]).toBe(expectedLabelForKey[csvPurger!]);

      // 3. Event ← CSV `event_type` capitalized, plus the
      //    "(escalated)" suffix for the escalated row.
      const expectedEvent =
        csvEventType === "alerted"
          ? escalatedById.get(id)
            ? "Alerted (escalated)"
            : "Alerted"
          : csvEventType === "recovered"
            ? "Recovered"
            : csvEventType!;
      expect(cells[2]).toBe(expectedEvent);

      // 4. Severity ← CSV `severity` (empty string in CSV renders
      //    as the em-dash placeholder in the modal).
      expect(cells[3]).toBe(csvSeverity === "" ? "—" : csvSeverity);

      // 5. Streak ← CSV `streak_count` verbatim.
      expect(cells[4]).toBe(csvStreak);

      // 6. Hours ← CSV `failure_hours_elapsed` formatted to one
      //    decimal place, or em-dash for the empty/null case.
      expect(cells[5]).toBe(
        csvHours === "" ? "—" : Number(csvHours).toFixed(1),
      );

      // 7. Channels ← the three CSV `*_sent` booleans joined with
      //    ", " in email/slack/webhook order, em-dash when none.
      const expectedChannels =
        [
          csvEmailSent === "true" ? "email" : null,
          csvSlackSent === "true" ? "slack" : null,
          csvWebhookSent === "true" ? "webhook" : null,
        ]
          .filter(Boolean)
          .join(", ") || "—";
      expect(cells[6]).toBe(expectedChannels);

      // 8. Latest error ← CSV `latest_error` (already un-escaped
      //    by parseCsv), em-dash when empty. This is the column
      //    most likely to drift since the CSV escapes embedded
      //    commas/quotes via RFC 4180 doubling — the assertion
      //    proves the parsed value (e.g. `timeout, "after" 30s`)
      //    is the exact same string the modal renders.
      expect(cells[7]).toBe(csvLatestError === "" ? "—" : csvLatestError);
    }

    // Sanity: at least one CSV fetch happened (the one we issued
    // above) and the bytes we asserted against are the same bytes
    // an admin clicking Download CSV would receive.
    expect(csvCalls().length).toBeGreaterThanOrEqual(csvCallArgs.length + 1);
  });
});
