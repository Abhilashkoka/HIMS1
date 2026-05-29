import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Stub the auth context so the page can render without wiring the
// full AuthProvider (which talks to the network on mount).
let mockHasRole = (..._roles: string[]) => true;
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasRole: (...roles: string[]) => mockHasRole(...roles) }),
}));

// authFetch just delegates to fetch in tests; we stub fetch globally below.
vi.mock("@/lib/authFetch", () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
}));

// The page embeds <ApiReplicaUptime /> as a chrome element. The
// component is exercised by its own dedicated test file; here we stub
// it out so this test focuses on the system-status page's own
// rendering and is not coupled to the badge's network behaviour.
vi.mock("@/components/ApiReplicaUptime", () => ({
  ApiReplicaUptime: () => <div data-testid="stub-api-replica-uptime" />,
}));

import SystemStatus from "../SystemStatus";

const NOW = new Date("2026-04-25T12:00:00Z").getTime();

interface FakeInfo {
  nodeEnv: string;
  packageVersion: string | null;
  gitSha: string | null;
  buildTime: string | null;
  nodeVersion: string;
  platform: string;
  pid: number;
  startedAt: string;
  replicaId: string | null;
}
interface FakeHealth {
  ok: boolean;
  db: { ok: boolean; latencyMs: number; error?: string };
  cache: { ok: boolean; latencyMs: number; kind: "memory" | "redis"; configured: boolean; error?: string };
  aiService: { ok: boolean; latencyMs: number; configured: boolean; url?: string; error?: string };
}

interface FakeRecentErrors {
  last5mCount: number;
  last15mCount: number;
  windowShortMs: number;
  windowLongMs: number;
  perMinuteBuckets: number[];
  bucketSizeMs: number;
  alertThreshold: number;
  observedSinceMs: number;
  capacityReached: boolean;
  replicaId: string | null;
  topRoutesLong: { route: string; count: number }[];
  routeCapacityReached: boolean;
}

interface FakePresenceStats {
  fastPath: number;
  ttlSweep: number;
  total: number;
  sweeperShare: number;
  since: string;
}

let info: FakeInfo | null;
let infoStatus = 200;
let health: FakeHealth | null;
let healthStatus = 200;
let recentErrors: FakeRecentErrors | null;
let presenceStats: FakePresenceStats | null;
let presenceCallCount = 0;
let infoCallCount = 0;
let healthCallCount = 0;

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  mockHasRole = () => true;
  infoStatus = 200;
  healthStatus = 200;
  infoCallCount = 0;
  healthCallCount = 0;
  presenceCallCount = 0;
  presenceStats = {
    fastPath: 950,
    ttlSweep: 50,
    total: 1000,
    sweeperShare: 0.05,
    since: new Date(NOW - 60 * 60 * 1000).toISOString(),
  };
  info = {
    nodeEnv: "production",
    packageVersion: "1.4.2",
    gitSha: "abc1234deadbeef",
    buildTime: "2026-04-25T10:00:00.000Z",
    nodeVersion: "v22.11.0",
    platform: "linux",
    pid: 4242,
    startedAt: new Date(NOW - 5 * 60 * 1000).toISOString(),
    replicaId: "api-pod-7",
  };
  health = {
    ok: true,
    db: { ok: true, latencyMs: 7 },
    cache: { ok: true, latencyMs: 1, kind: "memory", configured: false },
    aiService: { ok: true, latencyMs: 0, configured: false },
  };
  recentErrors = {
    last5mCount: 0,
    last15mCount: 0,
    windowShortMs: 5 * 60_000,
    windowLongMs: 15 * 60_000,
    perMinuteBuckets: new Array(15).fill(0),
    bucketSizeMs: 60_000,
    alertThreshold: 5,
    observedSinceMs: 60_000,
    capacityReached: false,
    replicaId: "api-pod-7",
    topRoutesLong: [],
    routeCapacityReached: false,
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/public-api/system/info")) {
      infoCallCount += 1;
      if (infoStatus !== 200 || info === null) {
        return new Response(JSON.stringify({ error: "boom" }), { status: infoStatus });
      }
      return new Response(JSON.stringify(info), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/public-api/system/health")) {
      healthCallCount += 1;
      if (healthStatus !== 200 || health === null) {
        return new Response(JSON.stringify({ error: "boom" }), { status: healthStatus });
      }
      return new Response(JSON.stringify(health), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/public-api/system/recent-errors")) {
      if (recentErrors === null) {
        return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
      }
      return new Response(JSON.stringify(recentErrors), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/public-api/system/presence-release-stats")) {
      presenceCallCount += 1;
      if (presenceStats === null) {
        return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
      }
      return new Response(JSON.stringify(presenceStats), {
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

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <SystemStatus />
    </QueryClientProvider>,
  );
}

describe("Task #541: <SystemStatus /> page", () => {
  it("renders the build/version card with values from the /system/info payload", async () => {
    renderPage();
    expect(await screen.findByTestId("grid-system-info")).toBeInTheDocument();
    expect(screen.getByTestId("badge-node-env")).toHaveTextContent("production");
    expect(screen.getByTestId("text-package-version")).toHaveTextContent("1.4.2");
    expect(screen.getByTestId("text-git-sha")).toHaveTextContent("abc1234deadbeef");
    expect(screen.getByTestId("text-replica-id")).toHaveTextContent("api-pod-7");
    expect(screen.getByTestId("text-node-version")).toHaveTextContent("v22.11.0");
    expect(screen.getByTestId("text-platform")).toHaveTextContent("linux");
    expect(screen.getByTestId("text-platform")).toHaveTextContent("4242");
  });

  it("shows an em-dash placeholder for missing build metadata (gitSha, buildTime, version)", async () => {
    info = {
      ...info!,
      gitSha: null,
      buildTime: null,
      packageVersion: null,
    };
    renderPage();
    await screen.findByTestId("grid-system-info");
    expect(screen.getByTestId("text-git-sha")).toHaveTextContent("—");
    expect(screen.getByTestId("text-build-time")).toHaveTextContent("—");
    expect(screen.getByTestId("text-package-version")).toHaveTextContent("—");
  });

  it("renders all three dependency rows from /system/health and labels each one's state", async () => {
    renderPage();
    await screen.findByTestId("list-checks");
    expect(screen.getByTestId("check-db-status")).toHaveTextContent(/reachable/i);
    expect(screen.getByTestId("check-db-latency")).toHaveTextContent("7ms");
    expect(screen.getByTestId("check-cache-status")).toHaveTextContent(/reachable/i);
    // AI service is "skipped" when not configured — must not show a
    // red Unreachable badge that would scare an admin into thinking
    // their AI is broken.
    expect(screen.getByTestId("check-ai-service-status")).toHaveTextContent(/not configured/i);
    expect(screen.queryByTestId("check-ai-service-error")).toBeNull();
  });

  it("flips the aggregate badge to Degraded and shows the per-dep error when DB is down", async () => {
    health = {
      ok: false,
      db: { ok: false, latencyMs: 5_001, error: "timeout" },
      cache: { ok: true, latencyMs: 1, kind: "memory", configured: false },
      aiService: { ok: true, latencyMs: 0, configured: false },
    };
    renderPage();
    await screen.findByTestId("list-checks");
    expect(screen.getByTestId("badge-aggregate-status")).toHaveTextContent(/degraded/i);
    expect(screen.getByTestId("check-db-status")).toHaveTextContent(/unreachable/i);
    expect(screen.getByTestId("check-db-error")).toHaveTextContent("timeout");
  });

  it("flips the aggregate badge to Degraded when recent-errors hits the alert threshold, even if dependency probes are green", async () => {
    recentErrors = {
      last5mCount: 7,
      last15mCount: 9,
      windowShortMs: 5 * 60_000,
      windowLongMs: 15 * 60_000,
      perMinuteBuckets: new Array(15).fill(0),
      bucketSizeMs: 60_000,
      alertThreshold: 5,
      observedSinceMs: 60_000,
      capacityReached: false,
      replicaId: "api-pod-7",
      topRoutesLong: [],
      routeCapacityReached: false,
    };
    renderPage();
    await screen.findByTestId("list-checks");
    await waitFor(() => {
      expect(screen.getByTestId("badge-aggregate-status")).toHaveTextContent(/degraded/i);
    });
    // Dependency probes are still healthy in this scenario — confirm
    // the Degraded verdict was driven by the recent-errors signal.
    expect(screen.getByTestId("check-db-status")).toHaveTextContent(/reachable/i);
    const trigger = screen.getByTestId("badge-aggregate-status").parentElement!;
    expect(trigger).toHaveAttribute("aria-label", expect.stringMatching(/recent 5xx errors/i));
  });

  it("keeps the aggregate badge green when recent-errors are present but below the threshold", async () => {
    recentErrors = {
      last5mCount: 2,
      last15mCount: 3,
      windowShortMs: 5 * 60_000,
      windowLongMs: 15 * 60_000,
      perMinuteBuckets: new Array(15).fill(0),
      bucketSizeMs: 60_000,
      alertThreshold: 5,
      observedSinceMs: 60_000,
      capacityReached: false,
      replicaId: "api-pod-7",
      topRoutesLong: [],
      routeCapacityReached: false,
    };
    renderPage();
    await screen.findByTestId("list-checks");
    await waitFor(() => {
      expect(screen.getByTestId("badge-aggregate-status")).toHaveTextContent(/all systems normal/i);
    });
  });

  it("relabels the cache row when REDIS is the active backend", async () => {
    health = {
      ...health!,
      cache: { ok: true, latencyMs: 3, kind: "redis", configured: true },
    };
    renderPage();
    const row = await screen.findByTestId("check-cache");
    expect(row).toHaveTextContent(/cache \(redis\)/i);
    expect(screen.getByTestId("check-cache-meta")).toHaveTextContent(/redis backend/i);
  });

  it("formats the AI service probe URL when configured and surfaces probe errors", async () => {
    health = {
      ok: false,
      db: { ok: true, latencyMs: 7 },
      cache: { ok: true, latencyMs: 1, kind: "memory", configured: false },
      aiService: { ok: false, latencyMs: 1500, configured: true, url: "http://ai.example", error: "HTTP 503" },
    };
    renderPage();
    await screen.findByTestId("list-checks");
    expect(screen.getByTestId("check-ai-service-status")).toHaveTextContent(/unreachable/i);
    expect(screen.getByTestId("check-ai-service-meta")).toHaveTextContent("http://ai.example/health");
    expect(screen.getByTestId("check-ai-service-error")).toHaveTextContent("HTTP 503");
    expect(screen.getByTestId("check-ai-service-latency")).toHaveTextContent("1.50s");
  });

  it("triggers a single refetch of both endpoints when the Refresh button is clicked", async () => {
    renderPage();
    await screen.findByTestId("list-checks");
    const initialInfo = infoCallCount;
    const initialHealth = healthCallCount;
    fireEvent.click(screen.getByTestId("button-refresh-system-status"));
    await waitFor(() => {
      expect(infoCallCount).toBe(initialInfo + 1);
      expect(healthCallCount).toBe(initialHealth + 1);
    });
  });

  it("renders an explicit not-authorised card and never queries the endpoints when the user is not an admin", async () => {
    mockHasRole = () => false;
    renderPage();
    expect(
      await screen.findByText(/don't have permission/i),
    ).toBeInTheDocument();
    // Give react-query a tick — it must NOT fire either request.
    await new Promise((r) => setTimeout(r, 30));
    expect(infoCallCount).toBe(0);
    expect(healthCallCount).toBe(0);
    expect(presenceCallCount).toBe(0);
  });
});

// Task #706 — chart of fast-path vs safety-net presence releases over
// time. Verifies the rolling sweeper-share readout, the warning
// banner that fires when the rolling share crosses the >5% canary,
// and the lifetime/fast-path/ttl breakdown columns.
describe("Task #706: presence-release chart", () => {
  it("renders the rolling sweeper share, lifetime counters, and the canary threshold legend", async () => {
    presenceStats = {
      fastPath: 980,
      ttlSweep: 20,
      total: 1000,
      sweeperShare: 0.02,
      since: new Date(NOW - 60 * 60 * 1000).toISOString(),
    };
    renderPage();
    await screen.findByTestId("card-presence-release");
    // First fetch hasn't produced two snapshots yet, so the rolling
    // share falls back to the lifetime value (2%) — well below 5%.
    await waitFor(() => {
      expect(screen.getByTestId("text-presence-rolling-share")).toHaveTextContent("2.0%");
    });
    expect(screen.getByTestId("text-presence-fast-path")).toHaveTextContent("980");
    expect(screen.getByTestId("text-presence-ttl-sweep")).toHaveTextContent("20");
    expect(screen.getByTestId("badge-presence-share-status")).toHaveTextContent(/healthy/i);
    expect(screen.queryByTestId("banner-presence-canary")).toBeNull();
    expect(screen.getByTestId("text-presence-canary-threshold")).toHaveTextContent("5%");
    // Sparkline needs ≥2 polls to draw any points; in the meantime
    // the warm-up hint explains the empty state instead of leaving
    // the card looking broken.
    expect(screen.getByTestId("text-presence-warmup")).toBeInTheDocument();
  });

  it("raises the >5% canary banner and flips the share badge when the lifetime share is already above the threshold", async () => {
    presenceStats = {
      fastPath: 200,
      ttlSweep: 800,
      total: 1000,
      sweeperShare: 0.8,
      since: new Date(NOW - 60 * 60 * 1000).toISOString(),
    };
    renderPage();
    await screen.findByTestId("card-presence-release");
    await waitFor(() => {
      expect(screen.getByTestId("banner-presence-canary")).toBeInTheDocument();
    });
    expect(screen.getByTestId("text-presence-canary-share")).toHaveTextContent("80.0%");
    expect(screen.getByTestId("badge-presence-share-status")).toHaveTextContent(/above canary/i);
  });

  it("surfaces a load error without crashing when the presence-release endpoint fails", async () => {
    presenceStats = null;
    renderPage();
    // react-query retries once with backoff before flipping isError,
    // so give findByTestId a longer-than-default budget.
    expect(
      await screen.findByTestId("text-presence-release-error", undefined, { timeout: 5000 }),
    ).toHaveTextContent(/failed to load presence release counters/i);
    // The presence-release card failure must not knock the rest of
    // the page out — dependency probes still render.
    expect(screen.getByTestId("list-checks")).toBeInTheDocument();
  });

  it("Refresh triggers a fresh fetch of the presence-release stats too", async () => {
    renderPage();
    await screen.findByTestId("card-presence-release");
    await waitFor(() => expect(presenceCallCount).toBeGreaterThanOrEqual(1));
    const initial = presenceCallCount;
    fireEvent.click(screen.getByTestId("button-refresh-system-status"));
    await waitFor(() => {
      expect(presenceCallCount).toBe(initial + 1);
    });
  });
});
