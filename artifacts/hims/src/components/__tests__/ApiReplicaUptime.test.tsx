import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiReplicaUptime } from "../ApiReplicaUptime";

const NOW = new Date("2026-04-25T12:00:00Z").getTime();

let uptimePayload: { processUptimeMs: number; startedAt: string; replicaId: string | null } | null;
let uptimeStatus = 200;
let uptimeCallCount = 0;

beforeEach(() => {
  // Pin Date.now() so the relative-time formatter is deterministic,
  // but DON'T fake setTimeout/Promise scheduling — react-query relies
  // on real microtask flushing to resolve the query.
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  uptimeCallCount = 0;
  uptimeStatus = 200;
  uptimePayload = {
    processUptimeMs: 5 * 60 * 1000, // 5 minutes
    startedAt: new Date(NOW - 5 * 60 * 1000).toISOString(),
    replicaId: null,
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/public-api/system/uptime")) {
      uptimeCallCount += 1;
      if (uptimeStatus !== 200 || uptimePayload === null) {
        return new Response(JSON.stringify({ error: "boom" }), { status: uptimeStatus });
      }
      return new Response(JSON.stringify(uptimePayload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderBadge(props: { enabled?: boolean } = {}) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <ApiReplicaUptime enabled={props.enabled ?? true} />
    </QueryClientProvider>,
  );
}

describe("Task #493: <ApiReplicaUptime />", () => {
  it("renders the relative uptime badge once the endpoint replies", async () => {
    renderBadge();
    const badge = await screen.findByTestId("badge-api-replica-uptime");
    expect(badge).toHaveTextContent(/API replica started/i);
    expect(screen.getByTestId("text-api-replica-uptime")).toHaveTextContent("5 minutes ago");
  });

  it("includes the absolute startedAt timestamp + replica-scope disclaimer in the hover tooltip", async () => {
    renderBadge();
    const badge = await screen.findByTestId("badge-api-replica-uptime");
    const title = badge.getAttribute("title") || "";
    const expected = new Date(NOW - 5 * 60 * 1000).toLocaleString();
    expect(title).toContain(`API replica started ${expected}`);
    // Tooltip explicitly tells admins this is the single replica that
    // handled their request, not the cluster as a whole — so they
    // don't read it as "platform uptime".
    expect(title).toContain("single API replica");
    expect(title).toContain("not the cluster as a whole");
  });

  it("renders nothing while the endpoint is still pending (no flash of empty badge)", () => {
    renderBadge();
    expect(screen.queryByTestId("badge-api-replica-uptime")).toBeNull();
  });

  it("hides the badge entirely when the endpoint errors out (best-effort, never blocks chrome)", async () => {
    uptimeStatus = 500;
    uptimePayload = null;
    renderBadge();
    await waitFor(() => {
      expect(uptimeCallCount).toBeGreaterThan(0);
    });
    // Settle: give react-query a tick to register the failure.
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("badge-api-replica-uptime")).toBeNull();
  });

  it("does not query the endpoint at all when `enabled={false}` (skip for non-admin staff)", async () => {
    renderBadge({ enabled: false });
    // Give react-query a chance to fire if it were going to.
    await new Promise((r) => setTimeout(r, 50));
    expect(uptimeCallCount).toBe(0);
    expect(screen.queryByTestId("badge-api-replica-uptime")).toBeNull();
  });

  it("surfaces the replica id in the badge + tooltip when the server returns one", async () => {
    uptimePayload = {
      processUptimeMs: 90 * 60 * 1000, // 1h 30m
      startedAt: new Date(NOW - 90 * 60 * 1000).toISOString(),
      replicaId: "api-pod-7",
    };
    renderBadge();
    const badge = await screen.findByTestId("badge-api-replica-uptime");
    expect(screen.getByTestId("text-api-replica-uptime")).toHaveTextContent("1 hour ago");
    expect(screen.getByTestId("text-api-replica-id")).toHaveTextContent("api-pod-7");
    expect(badge.getAttribute("title")).toContain("(replica api-pod-7)");
    expect(badge.getAttribute("aria-label")).toContain("(replica api-pod-7)");
  });

  it("formats sub-minute uptime as seconds (e.g. just-restarted replica)", async () => {
    uptimePayload = {
      processUptimeMs: 12_000,
      startedAt: new Date(NOW - 12_000).toISOString(),
      replicaId: null,
    };
    renderBadge();
    expect(await screen.findByTestId("text-api-replica-uptime")).toHaveTextContent("12s ago");
  });
});
