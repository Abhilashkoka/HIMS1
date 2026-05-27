import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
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

interface StateRow {
  purgerType: "delivery_body" | "shared_view_events" | "filter_rescue";
  state: "healthy" | "alerting";
  stateSince: string;
  lastKind: string | null;
  lastMessage: string | null;
  lastAlertSentAt: string | null;
  lastRecoverySentAt: string | null;
  updatedAt: string;
}

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as unknown as Response;
}

function buildSettings(opts: {
  state: StateRow[];
  filterRescueDisarmed?: boolean;
}) {
  return {
    alertEnabled: true,
    stallMinutes: 60,
    consecutiveFailures: 3,
    extraRecipients: [],
    webhookUrls: [],
    signingSecret: "x".repeat(32),
    deliveryRetentionDays: 30,
    smtpConfigured: true,
    state: opts.state,
    webhookDeliveries: [],
    filterRescueDisarmed: opts.filterRescueDisarmed ?? false,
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
  };
}

function installMock(state: StateRow[], filterRescueDisarmed = false) {
  authFetchMock.mockReset();
  authFetchMock.mockImplementation(async (input: string) => {
    if (
      input.includes("/admin/webhook-purger-alert-settings") &&
      !input.includes("/stall-count") &&
      !input.includes("/rotate-secret") &&
      !input.includes("/send-test")
    ) {
      return jsonResponse(buildSettings({ state, filterRescueDisarmed }));
    }
    return jsonResponse({ rows: [], hasMore: false, limit: 50, offset: 0 });
  });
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

const baseStateRows: StateRow[] = [
  {
    purgerType: "delivery_body",
    state: "healthy",
    stateSince: new Date(Date.now() - 30 * 60_000).toISOString(),
    lastKind: null,
    lastMessage: "Tick OK",
    lastAlertSentAt: null,
    lastRecoverySentAt: null,
    updatedAt: new Date().toISOString(),
  },
  {
    purgerType: "shared_view_events",
    state: "alerting",
    stateSince: new Date(Date.now() - 90 * 60_000).toISOString(),
    lastKind: "stall",
    lastMessage: "No success in 3h",
    lastAlertSentAt: new Date(Date.now() - 90 * 60_000).toISOString(),
    lastRecoverySentAt: null,
    updatedAt: new Date().toISOString(),
  },
  {
    purgerType: "filter_rescue",
    state: "healthy",
    stateSince: new Date(Date.now() - 10 * 60_000).toISOString(),
    lastKind: null,
    lastMessage: "Tick OK",
    lastAlertSentAt: null,
    lastRecoverySentAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

afterEach(() => {
  cleanup();
});

describe("PurgerAlertTab — filter-rescue card (Task #692)", () => {
  beforeEach(() => {
    installMock(baseStateRows);
  });

  it("renders one card per known purger (delivery_body, shared_view_events, filter_rescue)", async () => {
    renderTab();
    const table = await screen.findByTestId("table-purger-alert-state");
    const deliveryRow = await within(table).findByTestId(
      "row-purger-alert-state-delivery_body",
    );
    const sharedRow = within(table).getByTestId(
      "row-purger-alert-state-shared_view_events",
    );
    const filterRow = within(table).getByTestId(
      "row-purger-alert-state-filter_rescue",
    );
    expect(deliveryRow.textContent).toMatch(/Delivery-body purger/);
    expect(sharedRow.textContent).toMatch(/Shared-view-events purger/);
    expect(filterRow.textContent).toMatch(/Filter-rescue events purger/);
    // filter-rescue is healthy in this fixture and shows its recovery
    // timestamp (no disarmed banner).
    expect(filterRow.textContent).toMatch(/Healthy/);
    expect(
      within(filterRow).queryByTestId(
        "badge-purger-alert-state-disarmed-filter_rescue",
      ),
    ).toBeNull();
    expect(filterRow.textContent).toMatch(/Last recovery/);
  });

  it("shows the disarmed banner on the filter-rescue card when WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0", async () => {
    installMock(baseStateRows, true);
    renderTab();
    const filterRow = await screen.findByTestId(
      "row-purger-alert-state-filter_rescue",
    );
    expect(
      within(filterRow).getByTestId(
        "badge-purger-alert-state-disarmed-filter_rescue",
      ).textContent,
    ).toMatch(/Not watched/);
    expect(
      within(filterRow).getByTestId(
        "text-purger-alert-state-disarmed-filter_rescue",
      ).textContent,
    ).toMatch(/WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0/);
    // The disarmed row swaps out the green Healthy / red Alerting badge.
    expect(within(filterRow).queryByText("Healthy")).toBeNull();
    expect(within(filterRow).queryByText("Alerting")).toBeNull();

    // The other two purgers are unaffected by the disarm flag.
    const deliveryRow = screen.getByTestId(
      "row-purger-alert-state-delivery_body",
    );
    expect(
      within(deliveryRow).queryByTestId(
        "badge-purger-alert-state-disarmed-delivery_body",
      ),
    ).toBeNull();
    expect(deliveryRow.textContent).toMatch(/Healthy/);
  });
});
