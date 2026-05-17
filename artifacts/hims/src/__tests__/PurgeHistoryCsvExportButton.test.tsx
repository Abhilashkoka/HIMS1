import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  cleanup,
  waitFor,
  fireEvent,
  act,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Task #1331 — pin the "≈ N ticks" preview auto-refresh wiring landed in
// Task #1294. The popover subscribes (with `enabled: false`) to the same
// trend-chart query key its parent uses, so when a fresh purger tick
// lands and the trend query refetches, the popover invalidates its own
// count cache and re-fetches the count from the server. A future refactor
// of the trend query key (or removal of the invalidation effect) would
// silently break the auto-update — this test guards against that.

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

// AuthContext / api-client-react are imported transitively by the page
// module. Keep them lightweight so the import is cheap and side-effect
// free in jsdom.
vi.mock("@/contexts/AuthContext", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: null }),
}));
vi.mock("@workspace/api-client-react", () => ({
  setAuthTokenGetter: () => {},
}));

import { PurgeHistoryCsvExportButton } from "../pages/admin/WebhookSubscriptions";

type PurgerEndpoint =
  | "purge-history.csv"
  | "shared-view-events/purge-history.csv";

type Variant = {
  label: string;
  endpoint: PurgerEndpoint;
  trendKey: readonly [string];
  countPath: string;
};

const VARIANTS: ReadonlyArray<Variant> = [
  {
    label: "delivery-body purger",
    endpoint: "purge-history.csv",
    trendKey: ["public-api-webhook-purge-history"] as const,
    countPath: "/public-api/webhooks/purge-history.count",
  },
  {
    label: "shared-view-events purger",
    endpoint: "shared-view-events/purge-history.csv",
    trendKey: ["public-api-shared-view-events-purge-history"] as const,
    countPath:
      "/public-api/webhooks/shared-view-events/purge-history.count",
  },
];

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });
}

function mountButton(qc: QueryClient, endpoint: PurgerEndpoint) {
  return render(
    <QueryClientProvider client={qc}>
      <PurgeHistoryCsvExportButton
        endpoint={endpoint}
        filenamePrefix="purge-history"
        testIdPrefix="purger"
      />
    </QueryClientProvider>,
  );
}

type FetchCall = { url: string };

function installFetchStub() {
  const calls: FetchCall[] = [];
  // Per-URL queue of responses so the same endpoint can return different
  // counts across successive ticks.
  const queues: Record<string, Array<{ count: number; cap: number }>> = {};
  const lastByKey: Record<string, { count: number; cap: number }> = {};
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url });
    // Find the first registered key the URL contains. We match on
    // pathname+search (without origin) so callers can register simply
    // as "/public-api/webhooks/purge-history.count".
    const key = Object.keys(queues).find((k) => url.includes(k));
    let next: { count: number; cap: number };
    if (key && queues[key].length > 0) {
      next = queues[key].shift()!;
      lastByKey[key] = next;
    } else if (key && lastByKey[key]) {
      next = lastByKey[key];
    } else {
      next = { count: 0, cap: 1000 };
    }
    return new Response(JSON.stringify(next), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  // Cast through unknown to satisfy TS — vitest's fetch typing is strict.
  (globalThis as unknown as { fetch: typeof fetch }).fetch =
    fetchMock as unknown as typeof fetch;
  return {
    calls,
    fetchMock,
    enqueue(pathFragment: string, payload: { count: number; cap: number }) {
      (queues[pathFragment] ||= []).push(payload);
    },
    countCalls(pathFragment: string) {
      return calls.filter((c) => c.url.includes(pathFragment)).length;
    },
  };
}

// Task #1331 / Task #1356 — pin the auto-refresh wiring for BOTH
// PurgeHistoryCsvExportButton mounts. The component is rendered with
// `endpoint="purge-history.csv"` (delivery-body purger, trend key
// `public-api-webhook-purge-history`) and
// `endpoint="shared-view-events/purge-history.csv"` (shared-view-events
// purger, trend key `public-api-shared-view-events-purge-history`). A
// rename of either trend key — or a missed branch in the
// endpoint→count-route map — would silently break the popover's
// "≈ N ticks" auto-refresh, so we run the same suite against both
// variants.
describe.each(VARIANTS)(
  "Task #1331 — purger CSV export count auto-updates on a new tick ($label)",
  ({ endpoint, trendKey, countPath }) => {
    let originalFetch: typeof fetch;

    beforeEach(() => {
      originalFetch = globalThis.fetch;
      // Avoid stale localStorage across tests.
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
      vi.useRealTimers();
    });

    it("re-fetches the count when a fresh tick appears in the trend-chart query cache", async () => {
      const qc = makeClient();
      // Seed the trend-chart cache with an initial tick so the popover's
      // baseline ref starts at this timestamp on open.
      qc.setQueryData(trendKey, {
        runs: [{ ranAt: "2026-01-01T00:00:00.000Z" }],
      });

      const stub = installFetchStub();
      stub.enqueue(countPath, { count: 5, cap: 1000 });

      const { getByTestId, findByTestId } = mountButton(qc, endpoint);

      // Open the popover — this enables the count query.
      fireEvent.click(getByTestId("button-purger-export-csv"));

      // Initial preview reflects the first response.
      await waitFor(() => {
        expect(getByTestId("text-purger-export-count").textContent).toMatch(
          /≈ 5 ticks/,
        );
      });
      const initialCalls = stub.countCalls(countPath);
      expect(initialCalls).toBeGreaterThanOrEqual(1);

      // Queue the post-tick response and simulate a new tick landing in
      // the trend cache (this is exactly what the parent's refetchInterval
      // would do when a fresh purger run is observed).
      stub.enqueue(countPath, { count: 7, cap: 1000 });
      act(() => {
        qc.setQueryData(trendKey, {
          runs: [
            { ranAt: "2026-01-02T00:00:00.000Z" },
            { ranAt: "2026-01-01T00:00:00.000Z" },
          ],
        });
      });

      // The effect must invalidate the count cache and trigger a refetch.
      await waitFor(() => {
        expect(stub.countCalls(countPath)).toBeGreaterThan(initialCalls);
      });
      await findByTestId("text-purger-export-count");
      await waitFor(() => {
        expect(getByTestId("text-purger-export-count").textContent).toMatch(
          /≈ 7 ticks/,
        );
      });
    });

    it("does not re-fetch when the trend cache updates with the same latest tick", async () => {
      const qc = makeClient();
      qc.setQueryData(trendKey, {
        runs: [{ ranAt: "2026-01-01T00:00:00.000Z" }],
      });
      const stub = installFetchStub();
      stub.enqueue(countPath, { count: 3, cap: 1000 });

      const { getByTestId } = mountButton(qc, endpoint);
      fireEvent.click(getByTestId("button-purger-export-csv"));

      await waitFor(() => {
        expect(getByTestId("text-purger-export-count").textContent).toMatch(
          /≈ 3 ticks/,
        );
      });
      const before = stub.countCalls(countPath);

      // Same `ranAt` — should be a no-op for the count subscription.
      act(() => {
        qc.setQueryData(trendKey, {
          runs: [{ ranAt: "2026-01-01T00:00:00.000Z" }],
        });
      });

      // Give react-query a tick to propagate; we expect no additional
      // fetch since the latest tick hasn't moved.
      await new Promise((r) => setTimeout(r, 50));
      expect(stub.countCalls(countPath)).toBe(before);
    });

    it("still debounces custom-range typing (no fetch storm per keystroke)", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const qc = makeClient();
      qc.setQueryData(trendKey, {
        runs: [{ ranAt: "2026-01-01T00:00:00.000Z" }],
      });
      const stub = installFetchStub();
      stub.enqueue(countPath, { count: 1, cap: 1000 });

      const { getByTestId } = mountButton(qc, endpoint);
      fireEvent.click(getByTestId("button-purger-export-csv"));

      await waitFor(() => {
        expect(getByTestId("text-purger-export-count").textContent).toMatch(
          /≈ 1 tick/,
        );
      });
      const baseline = stub.countCalls(countPath);

      // Type three custom-range "from" dates rapid-fire. Without the 250ms
      // debounce, each keystroke would re-key the count query and fire a
      // fresh request. With it, only the final value should fetch.
      const fromInput = getByTestId("input-purger-from") as HTMLInputElement;
      fireEvent.change(fromInput, { target: { value: "2025-12-01" } });
      fireEvent.change(fromInput, { target: { value: "2025-12-15" } });
      fireEvent.change(fromInput, { target: { value: "2025-12-31" } });

      // Less than the 250ms debounce — still no extra fetch.
      await act(async () => {
        vi.advanceTimersByTime(100);
      });
      expect(stub.countCalls(countPath)).toBe(baseline);

      // Past the debounce — exactly one additional fetch (for the final
      // value), not three.
      stub.enqueue(countPath, { count: 9, cap: 1000 });
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      await waitFor(() => {
        expect(stub.countCalls(countPath)).toBe(baseline + 1);
      });
    });
  },
);
