import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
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

// Capture the toast spy so the "Download failed" assertion can inspect
// what the click handler raised. A single hoisted spy is shared across
// every useToast() caller in the rendered tree.
const { toastSpy } = vi.hoisted(() => ({ toastSpy: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy, dismiss: vi.fn(), toasts: [] }),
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

const TARGET_URL = "https://hooks.example.com/__pad1395__/incoming";
const EXPORT_CAP = 10_000;
const CSV_PATH = "/admin/webhook-purger-alert-deliveries.csv";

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

function csvResponse(text: string): Response {
  return {
    ok: true,
    status: 200,
    blob: async () => new Blob([text], { type: "text/csv" }),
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

// jsdom doesn't implement the Blob URL APIs the download handler relies
// on. Stub them and capture the created/revoked object URLs so the test
// can confirm the click→fetch→Blob→<a> lifecycle ran end to end.
let createObjectURLSpy: ReturnType<typeof vi.fn>;
let revokeObjectURLSpy: ReturnType<typeof vi.fn>;
let anchorClickSpy: ReturnType<typeof vi.spyOn>;
let capturedAnchor: HTMLAnchorElement | null;

beforeAll(() => {
  createObjectURLSpy = vi.fn(() => "blob:purger-csv-1395");
  revokeObjectURLSpy = vi.fn();
  (URL as unknown as { createObjectURL: unknown }).createObjectURL =
    createObjectURLSpy;
  (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL =
    revokeObjectURLSpy;
});

afterAll(() => {
  anchorClickSpy?.mockRestore();
});

// When the handler returns this for the CSV endpoint, the failure path
// runs instead of a successful download.
let csvShouldFail = false;

beforeEach(() => {
  authFetchMock.mockReset();
  toastSpy.mockReset();
  createObjectURLSpy.mockClear();
  revokeObjectURLSpy.mockClear();
  csvShouldFail = false;
  capturedAnchor = null;

  // Intercept the synthetic anchor click so jsdom doesn't try to follow
  // the blob: URL (which logs a "Not implemented: navigation" error) and
  // record the element so the filename can be asserted.
  anchorClickSpy = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      capturedAnchor = this;
    });

  authFetchMock.mockImplementation(async (input: string) => {
    // CSV export endpoint — the subject under test. Checked before the
    // shorter list prefix so the ".csv" route isn't swallowed by it.
    if (input.includes(CSV_PATH)) {
      if (csvShouldFail) {
        return jsonResponse(
          { error: "boom" },
          { ok: false, status: 500 },
        );
      }
      return csvResponse("id,url\n9001,x\n");
    }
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
    if (input.includes("/admin/webhook-purger-alert-deliveries/count")) {
      return jsonResponse({ count: 42, exportCap: EXPORT_CAP });
    }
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

function csvCalls(): string[] {
  return authFetchMock.mock.calls
    .map(([u]) => (typeof u === "string" ? u : ""))
    .filter((u) => u.includes(CSV_PATH));
}

describe("PurgerAlertDeliveriesTable — CSV download click (Task #1395)", () => {
  it("fetches the CSV endpoint with the active purger/outcome filters and downloads a date-stamped file", async () => {
    const user = userEvent.setup();
    renderTab();

    // Wait until the panel has rendered (CSV button present).
    const button = await screen.findByTestId(
      "button-purger-alert-deliveries-csv",
    );

    // Narrow both filters so the export must carry them in the query
    // string: Purger → Delivery-body, Outcome → Failed only.
    await user.click(
      screen.getByTestId("select-purger-alert-deliveries-purger"),
    );
    await user.click(
      await screen.findByRole("option", { name: "Delivery-body" }),
    );
    await user.click(
      screen.getByTestId("select-purger-alert-deliveries-success"),
    );
    await user.click(await screen.findByRole("option", { name: "Failed only" }));

    await user.click(button);

    // The click handler fetched the .csv endpoint exactly once, with the
    // active filters encoded in the query string.
    await waitFor(() => {
      expect(csvCalls().length).toBe(1);
    });
    const url = csvCalls()[0];
    expect(url).toContain("purger=delivery_body");
    expect(url).toContain("success=false");

    // The blob lifecycle ran: object URL minted, anchor clicked, URL
    // revoked.
    await waitFor(() => {
      expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    });
    expect(capturedAnchor).not.toBeNull();
    expect(revokeObjectURLSpy).toHaveBeenCalledWith("blob:purger-csv-1395");

    // No error toast on the happy path.
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it("names the downloaded file webhook-purger-alert-deliveries-YYYY-MM-DD.csv", async () => {
    const user = userEvent.setup();
    renderTab();

    const button = await screen.findByTestId(
      "button-purger-alert-deliveries-csv",
    );
    await user.click(button);

    await waitFor(() => {
      expect(capturedAnchor).not.toBeNull();
    });
    expect(capturedAnchor?.download).toMatch(
      /^webhook-purger-alert-deliveries-\d{4}-\d{2}-\d{2}\.csv$/,
    );

    // With both filters left at "all" the export URL carries no filter
    // params.
    const url = csvCalls()[0];
    expect(url).not.toContain("purger=");
    expect(url).not.toContain("success=");
  });

  it("raises the destructive 'Download failed' toast when the export request fails", async () => {
    csvShouldFail = true;
    const user = userEvent.setup();
    renderTab();

    const button = await screen.findByTestId(
      "button-purger-alert-deliveries-csv",
    );
    await user.click(button);

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Download failed",
          variant: "destructive",
        }),
      );
    });

    // The failure path must not attempt to create or click a download.
    expect(createObjectURLSpy).not.toHaveBeenCalled();
    expect(capturedAnchor).toBeNull();
  });
});
