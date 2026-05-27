import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Task #595 — smoke test for the mobile PWA shell's admin-only header
// chrome: the API uptime badge (Task #542) must mount for admin
// roles on both the home and sub-view headers, AND the underlying
// /public-api/system/uptime call must NOT fire for non-admin staff
// (mirrors the `enabled={false}` guard verified in
// `ApiReplicaUptime.test.tsx` — staff would otherwise eat a
// guaranteed 401/403 on every page load).

type Role =
  | "org_admin"
  | "super_admin"
  | "branch_admin"
  | "doctor"
  | "front_desk";

let currentRole: Role = "org_admin";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 1, name: "Test User", role: currentRole },
    isAuthenticated: true,
    hasRole: (...roles: string[]) => roles.includes(currentRole),
  }),
}));

vi.mock("@/lib/offlineQueue", () => ({
  getQueue: () => [],
  addToQueue: vi.fn(),
  syncQueue: vi.fn(async () => ({ synced: 0, failed: 0 })),
  isOnline: () => true,
}));

// BarcodeScanner pulls in @zxing/library which is heavy and irrelevant
// to the header smoke test — stub it out.
vi.mock("@/components/BarcodeScanner", () => ({
  BarcodeScanner: () => null,
}));

import Mobile from "../Mobile";

let uptimeCallCount = 0;

beforeEach(() => {
  currentRole = "org_admin";
  uptimeCallCount = 0;
  window.location.hash = "";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/public-api/system/uptime")) {
        uptimeCallCount += 1;
        return new Response(
          JSON.stringify({
            processUptimeMs: 5 * 60 * 1000,
            startedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
            replicaId: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("[]", {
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
  window.location.hash = "";
});

function renderMobile() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <Mobile />
    </QueryClientProvider>,
  );
}

describe("Task #595: <Mobile /> admin-only header chrome", () => {
  const ADMIN_ROLES: Role[] = ["org_admin", "super_admin", "branch_admin"];

  for (const role of ADMIN_ROLES) {
    it(`mounts the API uptime badge on the home header for ${role}`, async () => {
      currentRole = role;
      renderMobile();
      expect(await screen.findByTestId("badge-api-replica-uptime")).toBeInTheDocument();
      expect(uptimeCallCount).toBeGreaterThan(0);
    });

    it(`mounts the API uptime badge on a sub-view header for ${role}`, async () => {
      currentRole = role;
      window.location.hash = "#notifications";
      renderMobile();
      expect(await screen.findByTestId("badge-api-replica-uptime")).toBeInTheDocument();
      expect(uptimeCallCount).toBeGreaterThan(0);
    });
  }

  it("does NOT issue /public-api/system/uptime for non-admin staff on the home header", async () => {
    currentRole = "doctor";
    renderMobile();
    // Give react-query a tick to fire if it were going to.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(uptimeCallCount).toBe(0);
    expect(screen.queryByTestId("badge-api-replica-uptime")).toBeNull();
  });

  it("does NOT issue /public-api/system/uptime for non-admin staff on a sub-view header", async () => {
    currentRole = "front_desk";
    window.location.hash = "#notifications";
    renderMobile();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(uptimeCallCount).toBe(0);
    expect(screen.queryByTestId("badge-api-replica-uptime")).toBeNull();
  });
});

// Silence the unused-import warning for waitFor in environments where
// the test runner doesn't strip it — it's kept here for parity with
// the sibling ApiReplicaUptime suite and is handy when iterating.
void waitFor;
