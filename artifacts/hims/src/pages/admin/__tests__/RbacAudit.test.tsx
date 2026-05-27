/**
 * Task #670 — UI coverage for the `RbacAudit` page's recompute preset.
 * Pins down: (a) clicking the preset re-fetches with
 * `moduleKey=crm_health`, (b) the recompute table renders the parsed
 * source/outcome/tally columns for representative summary strings
 * produced by the bulk-recompute audit writer.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  cleanup,
  waitFor,
  within,
  fireEvent,
} from "@testing-library/react";

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: () => {} }),
}));

import RbacAudit from "../RbacAudit";

interface FakeLog {
  id: number;
  userId: number | null;
  userName: string | null;
  roleIds: number[] | null;
  moduleKey: string | null;
  screenKey: string | null;
  tabKey: string | null;
  actionKey: string | null;
  result: "allowed" | "denied";
  denyReason: string | null;
  ipAddress: string | null;
  apiEndpoint: string | null;
  httpMethod: string | null;
  checkedAt: string;
}

const stub = (overrides: Partial<FakeLog>): FakeLog => ({
  id: 0,
  userId: 1,
  userName: "alice",
  roleIds: null,
  moduleKey: "crm_health",
  screenKey: null,
  tabKey: null,
  actionKey: "recompute_all",
  result: "allowed",
  denyReason: null,
  ipAddress: null,
  apiEndpoint: null,
  httpMethod: null,
  checkedAt: "2026-05-27T10:00:00.000Z",
  ...overrides,
});

const ALL_ROWS: FakeLog[] = [
  stub({
    id: 1,
    moduleKey: "billing",
    actionKey: "configure",
    result: "allowed",
    denyReason: null,
  }),
];

const RECOMPUTE_ROWS: FakeLog[] = [
  stub({
    id: 11,
    denyReason: "[manual] ok=12 failed=1 total=13",
    result: "allowed",
  }),
  stub({
    id: 12,
    userName: "system:crm-scheduler",
    userId: null,
    denyReason: "[scheduler] ok=4 failed=0 total=4",
    result: "allowed",
  }),
  stub({
    id: 13,
    denyReason: "[manual] rate_limited",
    result: "denied",
  }),
  stub({
    id: 14,
    denyReason: "[manual] error=AI down",
    result: "denied",
  }),
];

let fetchSpy: ReturnType<typeof vi.fn>;
let calls: string[] = [];

beforeEach(() => {
  calls = [];
  fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push(url);
    const rows = url.includes("moduleKey=crm_health") ? RECOMPUTE_ROWS : ALL_ROWS;
    return new Response(JSON.stringify({ logs: rows }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RbacAudit (Task #670)", () => {
  it("clicking the bulk-recompute preset re-fetches with moduleKey=crm_health", async () => {
    render(<RbacAudit />);

    // Initial load uses the "all entries" preset — no moduleKey filter.
    await waitFor(() => {
      expect(calls.length).toBeGreaterThanOrEqual(1);
    });
    expect(calls[0]).not.toContain("moduleKey=");

    const before = calls.length;
    fireEvent.click(screen.getByTestId("filter-preset-crm-health-recompute"));

    await waitFor(() => {
      expect(calls.length).toBeGreaterThan(before);
    });
    const recomputeCall = calls[calls.length - 1];
    expect(recomputeCall).toContain("moduleKey=crm_health");
    expect(recomputeCall).toContain("actionKey=recompute_all");
  });

  it("recompute table renders parsed source / outcome / tally columns for representative rows", async () => {
    render(<RbacAudit />);
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(1));

    fireEvent.click(screen.getByTestId("filter-preset-crm-health-recompute"));

    // Wait for the recompute view's rows to appear.
    await waitFor(() => {
      expect(screen.getByTestId("row-recompute-11")).toBeInTheDocument();
    });

    // [manual] ok=12 failed=1 total=13 → Manual / OK / 12 / 1 / 13
    const manualOkRow = screen.getByTestId("row-recompute-11");
    expect(within(manualOkRow).getByTestId("badge-source-manual")).toBeInTheDocument();
    expect(within(manualOkRow).getByTestId("badge-outcome-ok")).toBeInTheDocument();
    expect(within(manualOkRow).getByText("12 / 1 / 13")).toBeInTheDocument();

    // [scheduler] ok=4 failed=0 total=4 → Scheduled / OK / 4 / 0 / 4
    const schedulerOkRow = screen.getByTestId("row-recompute-12");
    expect(within(schedulerOkRow).getByTestId("badge-source-scheduler")).toBeInTheDocument();
    expect(within(schedulerOkRow).getByTestId("badge-outcome-ok")).toBeInTheDocument();
    expect(within(schedulerOkRow).getByText("4 / 0 / 4")).toBeInTheDocument();

    // [manual] rate_limited → Manual / Rate-limited / —
    const rateLimitedRow = screen.getByTestId("row-recompute-13");
    expect(within(rateLimitedRow).getByTestId("badge-source-manual")).toBeInTheDocument();
    expect(within(rateLimitedRow).getByTestId("badge-outcome-rate-limited")).toBeInTheDocument();
    expect(within(rateLimitedRow).getByText("Bounced by the per-org cooldown")).toBeInTheDocument();

    // [manual] error=AI down → Manual / Error / "AI down"
    const errorRow = screen.getByTestId("row-recompute-14");
    expect(within(errorRow).getByTestId("badge-source-manual")).toBeInTheDocument();
    expect(within(errorRow).getByTestId("badge-outcome-error")).toBeInTheDocument();
    expect(within(errorRow).getByText("AI down")).toBeInTheDocument();
  });
});
