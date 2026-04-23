import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const NOW = new Date("2026-04-23T12:00:00Z").getTime();

interface RetentionStats {
  retentionDays: number;
  lastPurgeAt: string | null;
  lastPurgeCleared: number;
  purgeIntervalMs: number;
  purgedCount: number;
  totalDeliveries: number;
}

let retentionStats: RetentionStats;

vi.mock("@/lib/authFetch", () => ({
  authFetch: vi.fn(async (url: string) => {
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    if (url.includes("/retention-stats")) return json(retentionStats);
    if (url.includes("/deliveries")) return json({ rows: [], total: 0, limit: 50, offset: 0 });
    if (/\/public-api\/webhooks$/.test(url)) return json({ rows: [] });
    if (url.includes("/admin/branches")) return json([]);
    return json({});
  }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: {
      id: 1,
      username: "branchadmin",
      fullName: "Branch Admin",
      email: null,
      role: "branch_admin",
      branchId: 1,
      branchName: "Main Branch",
      permissions: [],
    },
    hasRole: (..._roles: string[]) => false,
    hasPermission: () => true,
    isAuthenticated: true,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn(), dismiss: vi.fn(), toasts: [] }),
}));

import WebhookSubscriptions from "../WebhookSubscriptions";

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <WebhookSubscriptions />
    </QueryClientProvider>,
  );
}

describe("WebhookSubscriptions retention staleness", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("shows a relative time alongside the absolute timestamp when the purger is healthy", async () => {
    const lastPurge = new Date(NOW - 5 * 60_000); // 5 minutes ago
    retentionStats = {
      retentionDays: 30,
      lastPurgeAt: lastPurge.toISOString(),
      lastPurgeCleared: 12,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 100,
      totalDeliveries: 500,
    };

    renderPage();

    const relative = await screen.findByTestId("text-retention-last-purge-relative");
    expect(relative).toHaveTextContent("5 minutes ago");

    const absolute = screen.getByTestId("text-retention-last-purge");
    expect(absolute).toHaveTextContent(lastPurge.toLocaleString());

    expect(screen.queryByTestId("text-retention-stale-warning")).not.toBeInTheDocument();
  });

  it("renders the amber staleness warning when the last tick is older than 2× the interval", async () => {
    retentionStats = {
      retentionDays: 30,
      // 90 minutes ago, with a 30 minute interval (threshold = 60 minutes).
      lastPurgeAt: new Date(NOW - 90 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 100,
      totalDeliveries: 500,
    };

    renderPage();

    const warning = await screen.findByTestId("text-retention-stale-warning");
    expect(warning).toHaveTextContent("more than 2\u00d7 the configured interval");
    expect(warning).toHaveTextContent("(30 minutes)");
    // 90 minutes rolls up to "1 hour ago" via the relative-time formatter.
    expect(warning).toHaveTextContent("1 hour ago");
    expect(warning).toHaveAttribute("role", "status");
  });

  it("hides the staleness warning when the tick is well within the interval", async () => {
    retentionStats = {
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 10 * 60_000).toISOString(), // 10 min ago, well under 60 min threshold
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 100,
      totalDeliveries: 500,
    };

    renderPage();

    // Wait for the card to render the relative-time line, then assert no warning row.
    await screen.findByTestId("text-retention-last-purge-relative");
    expect(screen.queryByTestId("text-retention-stale-warning")).not.toBeInTheDocument();
  });
});
