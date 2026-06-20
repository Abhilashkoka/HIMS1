import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Radix's Select uses Pointer Events APIs that jsdom doesn't ship.
// Polyfill the handful of element methods Radix touches so clicks on
// the SelectTrigger can open the listbox without throwing.
beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  if (typeof proto.hasPointerCapture !== "function") {
    proto.hasPointerCapture = () => false;
  }
  if (typeof proto.releasePointerCapture !== "function") {
    proto.releasePointerCapture = () => undefined;
  }
  if (typeof proto.setPointerCapture !== "function") {
    proto.setPointerCapture = () => undefined;
  }
  if (typeof proto.scrollIntoView !== "function") {
    proto.scrollIntoView = () => undefined;
  }
});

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

const TARGET_URL = "https://hooks.example.com/__pad1385__/incoming";
const EXPORT_CAP = 10_000;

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

// Maps the filter combination encoded in the count URL to the count we
// want the server to return for that filter combo. Lets the test drive
// the badge through filter changes by editing this table.
const countByFilter = new Map<string, number>();

function filterKey(qs: string): string {
  // Normalize to "<purger>|<success>" so the test can register
  // expectations regardless of param order.
  const params = new URLSearchParams(qs);
  const purger = params.get("purger") ?? "all";
  const success = params.get("success") ?? "all";
  return `${purger}|${success}`;
}

beforeEach(() => {
  authFetchMock.mockReset();
  countByFilter.clear();

  authFetchMock.mockImplementation(async (input: string) => {
    // Per-URL history dialog endpoint — not exercised by this test, but
    // PurgerAlertTab calls it lazily so a defensive fallback is fine.
    if (input.includes("/admin/webhook-purger-alert-deliveries?url=")) {
      return jsonResponse({
        url: TARGET_URL,
        rows: [],
        limit: 20,
        offset: 0,
        hasMore: false,
        windowAttempts: 0,
        windowFailures: 0,
      });
    }
    // Count endpoint — the badge's source of truth.
    if (input.includes("/admin/webhook-purger-alert-deliveries/count")) {
      const qIndex = input.indexOf("?");
      const qs = qIndex >= 0 ? input.slice(qIndex + 1) : "";
      const key = filterKey(qs);
      const count = countByFilter.get(key) ?? 0;
      return jsonResponse({ count, exportCap: EXPORT_CAP });
    }
    // Preview list — the panel needs a non-empty list to render the
    // CSV button + badge area.
    if (input.includes("/admin/webhook-purger-alert-deliveries")) {
      return jsonResponse({
        rows: [
          {
            id: 9001,
            url: TARGET_URL,
            purger: "delivery_body",
            kind: "stall",
            success: false,
            statusCode: 500,
            error: "HTTP 500",
            sentAt: new Date().toISOString(),
          },
        ],
        limit: 50,
        offset: 0,
        hasMore: false,
      });
    }
    if (input.includes("/admin/webhook-purger-alert-settings")) {
      return jsonResponse({
        alertEnabled: true,
        stallMinutes: 60,
        consecutiveFailures: 3,
        extraRecipients: [],
        webhookUrls: [TARGET_URL],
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
    return jsonResponse({});
  });
});

afterEach(() => {
  cleanup();
});

describe("PurgerAlertDeliveriesTable — CSV row count badge (Task #1385)", () => {
  it("updates the badge and cap warning when the purger and outcome filters change", async () => {
    // Seed counts: unfiltered = 42 (under cap), delivery_body alone =
    // 15_000 (over cap → warning), delivery_body + failed = 25
    // (warning gone again).
    countByFilter.set("all|all", 42);
    countByFilter.set("delivery_body|all", 15_000);
    countByFilter.set("delivery_body|false", 25);

    const user = userEvent.setup();
    renderTab();

    // Initial render: badge reads "(42 rows)" and the cap warning is
    // absent because 42 ≤ 10_000.
    const badge = await screen.findByTestId(
      "text-purger-alert-deliveries-csv-count",
    );
    await waitFor(() => {
      expect(badge.textContent?.trim()).toBe("(42 rows)");
    });
    expect(
      screen.queryByTestId("text-purger-alert-deliveries-csv-cap-warning"),
    ).toBeNull();

    // Switch the Purger filter to "Delivery-body" — count jumps to
    // 15_000 and the amber cap warning appears.
    const purgerSelect = screen.getByTestId(
      "select-purger-alert-deliveries-purger",
    );
    await user.click(purgerSelect);
    await user.click(await screen.findByRole("option", { name: "Delivery-body" }));

    await waitFor(() => {
      const updated = screen.getByTestId(
        "text-purger-alert-deliveries-csv-count",
      );
      expect(updated.textContent?.trim()).toBe("(15,000 rows)");
    });
    const warning = await screen.findByTestId(
      "text-purger-alert-deliveries-csv-cap-warning",
    );
    expect(warning.textContent ?? "").toContain("10,000");
    expect(warning.textContent ?? "").toContain("15,000");

    // Now also narrow by outcome → "Failed only". Count drops to 25
    // and the cap warning must disappear again.
    const successSelect = screen.getByTestId(
      "select-purger-alert-deliveries-success",
    );
    await user.click(successSelect);
    await user.click(await screen.findByRole("option", { name: "Failed only" }));

    await waitFor(() => {
      const updated = screen.getByTestId(
        "text-purger-alert-deliveries-csv-count",
      );
      expect(updated.textContent?.trim()).toBe("(25 rows)");
    });
    expect(
      screen.queryByTestId("text-purger-alert-deliveries-csv-cap-warning"),
    ).toBeNull();

    // Sanity: the count endpoint was called with the matching filter
    // params for each of the three states above (not just the list
    // endpoint).
    const countCalls = authFetchMock.mock.calls
      .map(([u]) => (typeof u === "string" ? u : ""))
      .filter((u) => u.includes("/admin/webhook-purger-alert-deliveries/count"));
    expect(countCalls.some((u) => !u.includes("purger="))).toBe(true);
    expect(
      countCalls.some(
        (u) => u.includes("purger=delivery_body") && !u.includes("success="),
      ),
    ).toBe(true);
    expect(
      countCalls.some(
        (u) =>
          u.includes("purger=delivery_body") && u.includes("success=false"),
      ),
    ).toBe(true);
  });

  it("renders the singular '(1 row)' wording and no cap warning when exactly one row matches", async () => {
    countByFilter.set("all|all", 1);

    renderTab();

    const badge = await screen.findByTestId(
      "text-purger-alert-deliveries-csv-count",
    );
    await waitFor(() => {
      expect(badge.textContent?.trim()).toBe("(1 row)");
    });
    expect(
      screen.queryByTestId("text-purger-alert-deliveries-csv-cap-warning"),
    ).toBeNull();
  });
});
