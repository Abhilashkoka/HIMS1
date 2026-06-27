import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  beforeAll,
  vi,
} from "vitest";
import {
  render,
  cleanup,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Task #1400 — lock in the per-admin persistence of the webhook delivery
// history "Window" selector (Last 20/50/100) that Task #1382 added. The
// choice is stored in localStorage keyed by the signed-in admin's user id,
// so it must (a) survive an unmount/remount of PurgerAlertTab and (b) stay
// scoped to the admin who set it — a different admin on the same browser
// gets the 20-default, not the previous admin's value. A future refactor
// of PurgerAlertTab that drops the storage read (or the user-id key) would
// silently regress this; these tests guard against that.

// The signed-in admin is read via useAuth(); make it mutable so each test
// can simulate a different admin (or the same one across a remount).
let mockUser: { id: number } | null = { id: 1 };
vi.mock("@/contexts/AuthContext", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: mockUser }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

// Imported transitively by the page module; keep it side-effect free.
vi.mock("@workspace/api-client-react", () => ({
  setAuthTokenGetter: () => {},
}));

import { PurgerAlertTab } from "../pages/Administration";

const TEST_URL = "https://hooks.example.com/alert";

// A fully-populated settings payload so PurgerAlertTab renders its loaded
// state (the Window selector lives inside the per-URL history dialog, which
// only mounts once a configured webhook URL is present).
function settingsPayload() {
  return {
    alertEnabled: true,
    stallMinutes: 30,
    consecutiveFailures: 3,
    extraRecipients: [],
    webhookUrls: [TEST_URL],
    signingSecret: "shhh",
    deliveryRetentionDays: 30,
    historyRetentionDays: 365,
    historyMaxRows: 5000,
    smtpConfigured: true,
    state: [],
    webhookDeliveries: [
      {
        url: TEST_URL,
        lastSuccessAt: "2026-01-01T00:00:00.000Z",
        lastSuccessStatusCode: 200,
        lastErrorAt: null,
        lastErrorStatusCode: null,
        lastErrorMessage: null,
        lastAttemptAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    stallCountAlert: {
      alertEnabled: false,
      threshold: 100,
      windowHours: 24,
      state: {
        state: "healthy" as const,
        stateSince: "2026-01-01T00:00:00.000Z",
        lastCount: 0,
        lastThreshold: 100,
        lastWindowHours: 24,
        lastAlertSentAt: null,
        lastRecoverySentAt: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
    filterRescueDisarmed: false,
  };
}

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
}

// Render with a freshly-seeded query cache so the settings query resolves
// from cache (no network) and the loaded UI renders synchronously.
function mountTab() {
  const qc = makeClient();
  qc.setQueryData(["admin-purger-alert-settings"], settingsPayload());
  const utils = render(
    <QueryClientProvider client={qc}>
      <PurgerAlertTab />
    </QueryClientProvider>,
  );
  return { qc, ...utils };
}

// Open the per-URL delivery-history dialog (where the Window selector
// lives) and return its scoped query helpers.
async function openHistoryDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByTestId(
      "button-purger-alert-webhook-history-" + TEST_URL,
    ),
  );
  return screen.findByTestId("dialog-purger-alert-webhook-history");
}

// Read the trailing-window selector's displayed value (the trigger renders
// the selected item's label, e.g. "Last 100").
function windowSelectorText() {
  return screen.getByTestId(
    "select-purger-alert-webhook-history-limit",
  ).textContent;
}

describe("Task #1400 — webhook history Window selection persists per admin", () => {
  let originalFetch: typeof fetch;

  beforeAll(() => {
    // jsdom lacks the Pointer Events / scrollIntoView / ResizeObserver
    // APIs Radix's Select relies on when opening its listbox.
    const proto = Element.prototype as unknown as Record<string, unknown>;
    if (typeof proto.hasPointerCapture !== "function") {
      proto.hasPointerCapture = () => false;
    }
    if (typeof proto.releasePointerCapture !== "function") {
      proto.releasePointerCapture = () => {};
    }
    if (typeof proto.scrollIntoView !== "function") {
      proto.scrollIntoView = () => {};
    }
    if (
      typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver ===
      "undefined"
    ) {
      (globalThis as { ResizeObserver: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  beforeEach(() => {
    mockUser = { id: 1 };
    originalFetch = globalThis.fetch;
    // The history dialog fires a delivery-history fetch on open; answer it
    // with an empty trailing window so nothing throws.
    (globalThis as unknown as { fetch: typeof fetch }).fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ url: TEST_URL, rows: [], limit: 20 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ) as unknown as typeof fetch;
    try {
      window.localStorage.clear();
    } catch {
      /* ignore */
    }
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("survives an unmount/remount: choosing Last 100 comes back after remounting", async () => {
    const user = userEvent.setup();
    const first = mountTab();

    await openHistoryDialog(user);
    // Defaults to Last 20 before any choice is made.
    expect(windowSelectorText()).toMatch(/Last 20/);

    // Change the Window to 100.
    await user.click(
      screen.getByTestId("select-purger-alert-webhook-history-limit"),
    );
    const listbox = await screen.findByRole("listbox");
    await user.click(within(listbox).getByText("Last 100"));

    await waitFor(() => {
      expect(windowSelectorText()).toMatch(/Last 100/);
    });
    // It was persisted under this admin's user-id-scoped key.
    expect(
      window.localStorage.getItem("hims:purger-alert:history-limit:1"),
    ).toBe("100");

    // Remount the tab from scratch (simulates a reload / re-navigation).
    first.unmount();
    cleanup();
    mountTab();

    await openHistoryDialog(user);
    // The remembered value comes back without re-selecting it.
    await waitFor(() => {
      expect(windowSelectorText()).toMatch(/Last 100/);
    });
  });

  it("is scoped per admin: a different user id gets the 20-default, not the previous admin's value", async () => {
    const user = userEvent.setup();

    // Admin #1 stores Last 100.
    const first = mountTab();
    await openHistoryDialog(user);
    await user.click(
      screen.getByTestId("select-purger-alert-webhook-history-limit"),
    );
    const listbox = await screen.findByRole("listbox");
    await user.click(within(listbox).getByText("Last 100"));
    await waitFor(() => {
      expect(windowSelectorText()).toMatch(/Last 100/);
    });
    first.unmount();
    cleanup();

    // A different admin (#2) on the same browser mounts the tab.
    mockUser = { id: 2 };
    mountTab();
    await openHistoryDialog(user);

    // Admin #2 sees the default, not admin #1's stored 100.
    await waitFor(() => {
      expect(windowSelectorText()).toMatch(/Last 20/);
    });
    // Admin #1's stored preference is untouched and stays separate.
    expect(
      window.localStorage.getItem("hims:purger-alert:history-limit:1"),
    ).toBe("100");
    expect(
      window.localStorage.getItem("hims:purger-alert:history-limit:2"),
    ).toBeNull();
  });
});
