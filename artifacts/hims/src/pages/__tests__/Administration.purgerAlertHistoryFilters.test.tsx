import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, within } from "@testing-library/react";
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

interface HistRow {
  id: number;
  purgerType: "delivery_body" | "shared_view_events" | "filter_rescue";
  kind: "stall" | "consecutive_failures" | "recovery";
  message: string;
  recipientsCount: number;
  sentAt: string;
}

// Full unfiltered set the route would return when no purgerType/from/to
// is supplied — one per purger type so we can prove filtering narrows it.
// Dates are relative to "now" so the last-7-days preset keeps row 1 in range.
const now = Date.now();
const ALL_ROWS: HistRow[] = [
  {
    id: 1,
    purgerType: "delivery_body",
    kind: "stall",
    message: "delivery body stalled",
    recipientsCount: 1,
    sentAt: new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString(),
  },
  {
    id: 2,
    purgerType: "shared_view_events",
    kind: "consecutive_failures",
    message: "shared view failures",
    recipientsCount: 2,
    sentAt: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString(),
  },
  {
    id: 3,
    purgerType: "filter_rescue",
    kind: "recovery",
    message: "filter rescue recovered",
    recipientsCount: 1,
    sentAt: new Date(now - 200 * 24 * 60 * 60 * 1000).toISOString(),
  },
];

// The exact query strings the history table issued, in order.
let historyQueries: string[] = [];

beforeEach(() => {
  // jsdom doesn't implement the Pointer Events APIs Radix's Select
  // primitive relies on. Without these polyfills clicking the trigger
  // throws an unhandled error even though the test would otherwise pass.
  const protoAny = Element.prototype as unknown as Record<string, unknown>;
  if (typeof protoAny.hasPointerCapture !== "function") {
    protoAny.hasPointerCapture = () => false;
  }
  if (typeof protoAny.releasePointerCapture !== "function") {
    protoAny.releasePointerCapture = () => {};
  }
  if (typeof protoAny.setPointerCapture !== "function") {
    protoAny.setPointerCapture = () => {};
  }
  if (
    typeof (
      Element.prototype as unknown as { scrollIntoView?: unknown }
    ).scrollIntoView !== "function"
  ) {
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView =
      () => {};
  }

  historyQueries = [];
  authFetchMock.mockReset();
  authFetchMock.mockImplementation(async (input: string) => {
    if (input.includes("/admin/webhook-purger-alert-history")) {
      const qs = input.split("?")[1] ?? "";
      historyQueries.push(qs);
      const params = new URLSearchParams(qs);
      const purgerType = params.get("purgerType");
      const from = params.get("from");
      const to = params.get("to");

      // Emulate the real route: narrow by purger and inclusive window.
      let rows = ALL_ROWS;
      if (purgerType) {
        rows = rows.filter((r) => r.purgerType === purgerType);
      }
      if (from) {
        const f = new Date(from).getTime();
        rows = rows.filter((r) => new Date(r.sentAt).getTime() >= f);
      }
      if (to) {
        const t = new Date(to).getTime();
        rows = rows.filter((r) => new Date(r.sentAt).getTime() <= t);
      }
      return jsonResponse({ rows, hasMore: false, limit: 50, offset: 0 });
    }
    if (input.includes("/admin/webhook-purger-alert-deliveries")) {
      return jsonResponse({ rows: [], hasMore: false, limit: 50, offset: 0 });
    }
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
    return jsonResponse({ rows: [], hasMore: false, limit: 50, offset: 0 });
  });
});

afterEach(() => {
  cleanup();
});

function historyRowIds(): number[] {
  const table = screen.queryByTestId("table-purger-alert-history");
  if (!table) return [];
  return within(table)
    .getAllByTestId(/^row-purger-alert-history-/)
    .map((el) => Number(el.getAttribute("data-testid")!.split("-").pop()));
}

describe("PurgerAlertHistoryTable — purger + date-range filters (Task #1319)", () => {
  it("selecting a purger and the Last 7 days preset re-issues the request and narrows the rows", async () => {
    const user = userEvent.setup();
    renderTab();

    // Initial unfiltered load shows all three purger rows.
    await waitFor(() => {
      expect(screen.getByTestId("table-purger-alert-history")).toBeTruthy();
    });
    await waitFor(() => {
      expect(historyRowIds().sort()).toEqual([1, 2, 3]);
    });
    // The first request carried no purgerType/from/to.
    expect(historyQueries[0]).not.toContain("purgerType=");
    expect(historyQueries[0]).not.toContain("from=");
    expect(historyQueries[0]).not.toContain("to=");

    // Pick the Delivery-body purger from the dropdown.
    const trigger = screen.getByTestId("select-purger-alert-history-purger");
    await user.click(trigger);
    const option = await screen.findByRole("option", { name: "Delivery-body" });
    await user.click(option);

    // Apply the "Last 7 days" preset (sets from + to to a 7-day window).
    await user.click(
      screen.getByTestId("button-purger-alert-history-preset-7d"),
    );

    // A new request fires carrying purgerType=delivery_body plus a
    // from/to window, and only the delivery-body row (id 1, dated within
    // the window) renders.
    await waitFor(() => {
      expect(historyRowIds()).toEqual([1]);
    });

    const last = historyQueries[historyQueries.length - 1];
    const params = new URLSearchParams(last);
    expect(params.get("purgerType")).toBe("delivery_body");
    expect(params.get("from")).toBeTruthy();
    expect(params.get("to")).toBeTruthy();
    // The window spans 7 days (±a day of slack for local-time rounding).
    const spanDays =
      (new Date(params.get("to")!).getTime() -
        new Date(params.get("from")!).getTime()) /
      (24 * 60 * 60 * 1000);
    expect(spanDays).toBeGreaterThan(6);
    expect(spanDays).toBeLessThan(9);
  });

  it("clearing the filters restores the full list", async () => {
    const user = userEvent.setup();
    renderTab();

    await waitFor(() => {
      expect(screen.getByTestId("table-purger-alert-history")).toBeTruthy();
    });

    // Narrow to the shared-view-events purger first.
    const trigger = screen.getByTestId("select-purger-alert-history-purger");
    await user.click(trigger);
    const option = await screen.findByRole("option", {
      name: "Shared-view-events",
    });
    await user.click(option);

    await waitFor(() => {
      expect(historyRowIds()).toEqual([2]);
    });

    // Hit Clear — purger resets to "all" and the dates empty out.
    await user.click(screen.getByTestId("button-purger-alert-history-clear"));

    await waitFor(() => {
      expect(historyRowIds().sort()).toEqual([1, 2, 3]);
    });

    const last = historyQueries[historyQueries.length - 1];
    expect(last).not.toContain("purgerType=");
    expect(last).not.toContain("from=");
    expect(last).not.toContain("to=");
  });
});
