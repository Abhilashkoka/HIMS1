import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import {
  render,
  screen,
  cleanup,
  waitFor,
  fireEvent,
} from "@testing-library/react";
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

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasRole: () => true }),
}));

vi.mock("@/lib/authFetch", () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, init),
}));

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

import CancellationMappings from "../CancellationMappings";

let usageRequests: string[] = [];

beforeEach(() => {
  toastSpy.mockReset();
  usageRequests = [];
  // Reset URL + storage so each test starts on the default window.
  window.history.replaceState({}, "", "/admin/cancellation-mappings");
  try {
    window.localStorage.removeItem("hims.cancellationMappings.usageDays");
  } catch {
    /* ignore */
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/public-api/cancellation-mappings/usage")) {
        usageRequests.push(url);
        const m = url.match(/[?&]days=(\d+)/);
        const days = m ? Number(m[1]) : 30;
        return new Response(JSON.stringify({ rows: [], days }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/public-api/cancellation-mappings/unmapped")) {
        return new Response(
          JSON.stringify({ rows: [], days: 30, limit: 20 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/public-api/cancellation-mappings")) {
        // At least one mapping so the Active mappings table (and its
        // "Usage (Nd)" column header) actually renders — the empty
        // state message would otherwise hide the header we assert on.
        return new Response(
          JSON.stringify({
            rows: [
              {
                id: 1,
                org_id: 1,
                phrase: "re-billed",
                category: "re_billed",
                created_by: null,
                created_at: "2025-01-01T00:00:00Z",
                updated_at: "2025-01-01T00:00:00Z",
              },
            ],
            builtinCategories: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <CancellationMappings />
    </QueryClientProvider>,
  );
}

describe("Task #879: usage-window dropdown", () => {
  it("defaults to 30 days and fetches /usage?days=30", async () => {
    renderPage();
    await waitFor(() =>
      expect(usageRequests.some((u) => /[?&]days=30\b/.test(u))).toBe(true),
    );
    expect(await screen.findByText(/Usage \(30d\)/)).toBeTruthy();
  });

  it("re-fetches with the chosen window and updates the column header", async () => {
    renderPage();
    await waitFor(() =>
      expect(usageRequests.some((u) => /[?&]days=30\b/.test(u))).toBe(true),
    );
    // Open the Radix Select and pick "Last 7 days". Radix renders the
    // option list in a portal; clicking the trigger surfaces the items.
    const trigger = await screen.findByTestId("select-usage-window");
    fireEvent.keyDown(trigger, { key: "Enter" });
    const opt7 = await screen.findByTestId("select-usage-window-option-7");
    fireEvent.click(opt7);

    await waitFor(() =>
      expect(usageRequests.some((u) => /[?&]days=7\b/.test(u))).toBe(true),
    );
    expect(await screen.findByText(/Usage \(7d\)/)).toBeTruthy();
    // URL should reflect the non-default selection.
    expect(window.location.search).toContain("usageDays=7");
    // localStorage mirrors it for next visit.
    expect(window.localStorage.getItem("hims.cancellationMappings.usageDays"))
      .toBe("7");
  });

  it("hydrates initial window from the URL query string", async () => {
    window.history.replaceState({}, "", "/admin/cancellation-mappings?usageDays=90");
    renderPage();
    await waitFor(() =>
      expect(usageRequests.some((u) => /[?&]days=90\b/.test(u))).toBe(true),
    );
    expect(await screen.findByText(/Usage \(90d\)/)).toBeTruthy();
  });

  it("falls back to localStorage when the URL has no usageDays param", async () => {
    window.localStorage.setItem("hims.cancellationMappings.usageDays", "90");
    renderPage();
    await waitFor(() =>
      expect(usageRequests.some((u) => /[?&]days=90\b/.test(u))).toBe(true),
    );
    expect(await screen.findByText(/Usage \(90d\)/)).toBeTruthy();
  });

  it("clears the URL param when the admin returns to the default window", async () => {
    window.history.replaceState({}, "", "/admin/cancellation-mappings?usageDays=7");
    renderPage();
    await waitFor(() =>
      expect(usageRequests.some((u) => /[?&]days=7\b/.test(u))).toBe(true),
    );
    const trigger = await screen.findByTestId("select-usage-window");
    fireEvent.keyDown(trigger, { key: "Enter" });
    const opt30 = await screen.findByTestId("select-usage-window-option-30");
    fireEvent.click(opt30);
    await waitFor(() =>
      expect(usageRequests.some((u) => /[?&]days=30\b/.test(u))).toBe(true),
    );
    expect(window.location.search).not.toContain("usageDays");
  });
});
