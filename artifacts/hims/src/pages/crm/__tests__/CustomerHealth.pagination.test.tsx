/**
 * Task #628 — confirm the Customer Health table's Prev/Next pager
 * actually works end-to-end.
 *
 * The existing CustomerHealth.delta.test.ts covers only the pure
 * sub-score helpers; nothing exercises the offset-driven pager that
 * was added when the dashboard moved off the historical hard-coded
 * `limit: 50`. This component test seeds 60 rows, asserts the pager
 * appears with the right "Showing X–Y of Z" summary, drives Next/Prev
 * to confirm the offset advances and rewinds, and verifies that
 * tweaking any of the search / risk / grade filters resets the offset
 * back to 0 (otherwise users land on an empty page after narrowing
 * the result set).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  cleanup,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Radix's Select uses Pointer Events APIs that jsdom doesn't ship.
// Polyfill the handful of element methods Radix touches so userEvent
// clicks on the SelectTrigger can open the listbox without throwing.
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

// usePermission reads from AuthContext; stub the context so the
// permission gate is open and the page renders the table instead of
// the EmptyState.
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    rbacAdmin: true,
    rbacPermissions: {},
    allowedBranchIds: null,
    allowedBranches: [],
    hasPermission: () => true,
    hasRole: () => true,
    canWriteModule: () => true,
  }),
}));

// authFetch wraps fetch with auth headers; in the test we stub fetch
// directly so authFetch can just delegate.
vi.mock("@/lib/authFetch", () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, init),
}));

import CrmCustomerHealth from "../CustomerHealth";

const TOTAL_ROWS = 60;
const PAGE_SIZE = 50;

interface Row {
  accountId: number;
  accountName: string;
  accountNumber: string;
  industry: string | null;
  branchId: number | null;
  ownerId: number | null;
  ownerName: string | null;
  snapshotId: number;
  compositeScore: number;
  scoreGrade: string;
  churnRisk: string;
  trend: string;
  upsellOpportunity: boolean;
  computedAt: string;
  usageScore: number;
  paymentScore: number;
  supportScore: number;
  engagementScore: number;
  npsScore: number;
  aiSummary: null;
  previousSnapshot: null;
  history: Array<{ score: number; computedAt: string }>;
  subScoreHistory: {
    usage: Array<{ value: number; computedAt: string }>;
    payment: Array<{ value: number; computedAt: string }>;
    support: Array<{ value: number; computedAt: string }>;
    engagement: Array<{ value: number; computedAt: string }>;
    nps: Array<{ value: number; computedAt: string }>;
  };
}

function makeRow(i: number): Row {
  return {
    accountId: i,
    accountName: `Account ${String(i).padStart(3, "0")}`,
    accountNumber: `ACC-${String(i).padStart(4, "0")}`,
    industry: "Healthcare",
    branchId: null,
    ownerId: null,
    ownerName: null,
    snapshotId: i,
    compositeScore: 60 + (i % 30),
    scoreGrade: "B",
    churnRisk: "low",
    trend: "stable",
    upsellOpportunity: false,
    computedAt: "2026-04-25T00:00:00.000Z",
    usageScore: 70,
    paymentScore: 70,
    supportScore: 70,
    engagementScore: 70,
    npsScore: 70,
    aiSummary: null,
    previousSnapshot: null,
    history: [],
    subScoreHistory: {
      usage: [],
      payment: [],
      support: [],
      engagement: [],
      nps: [],
    },
  };
}

const ALL_ROWS: Row[] = Array.from({ length: TOTAL_ROWS }, (_, idx) =>
  makeRow(idx + 1),
);

// All customer-health calls observed by the mock fetch. Each entry
// captures the parsed query params so the assertions can pin down
// exactly which (limit, offset, search, risk, grade) tuple the page
// requested. The history is reset between tests in beforeEach.
let healthCalls: Array<{
  limit: number;
  offset: number;
  search: string | null;
  risk: string | null;
  grade: string | null;
}> = [];

function parseHealthQuery(url: string) {
  const u = new URL(url, "http://localhost");
  return {
    limit: Number(u.searchParams.get("limit") ?? PAGE_SIZE),
    offset: Number(u.searchParams.get("offset") ?? 0),
    search: u.searchParams.get("search"),
    risk: u.searchParams.get("risk"),
    grade: u.searchParams.get("grade"),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Reset `window.location` to a clean root URL. CustomerHealth persists
 * its search / risk / grade / page state in the URL via wouter's
 * navigate(), and jsdom keeps a single window.location for the whole
 * test file. Without an explicit reset, the URL the previous test left
 * behind (e.g. ?q=Account+003 from the search spec, or a risk/grade
 * chip from the filter specs) would seed the next test's initial
 * render — silently filtering out the rows the helper is waiting for
 * and tripping the 4s timeout in a way that looks like flake. This
 * mirrors the helper in CustomerHealth.urlState.test.tsx so both
 * suites scrub URL state the same way before and after each case.
 */
function setSearch(qs: string) {
  const target = qs ? `/?${qs.replace(/^\?/, "")}` : "/";
  window.history.replaceState({}, "", target);
}

beforeEach(() => {
  healthCalls = [];
  setSearch("");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url.includes("/api/crm/customer-health")) {
        const q = parseHealthQuery(url);
        healthCalls.push(q);
        let pool = ALL_ROWS;
        if (q.search) {
          const needle = q.search.toLowerCase();
          pool = pool.filter(
            (r) =>
              r.accountName.toLowerCase().includes(needle) ||
              r.accountNumber.toLowerCase().includes(needle),
          );
        }
        if (q.risk && q.risk !== "any") {
          pool = pool.filter((r) => r.churnRisk === q.risk);
        }
        if (q.grade && q.grade !== "any") {
          pool = pool.filter((r) => r.scoreGrade === q.grade);
        }
        const slice = pool.slice(q.offset, q.offset + q.limit);
        return jsonResponse({ rows: slice, total: pool.length });
      }

      if (url.includes("/api/crm/tasks/my-followups")) {
        return jsonResponse({ rows: [], total: 0 });
      }

      // Default fall-through so unrelated calls (if any) don't blow up.
      return jsonResponse({});
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setSearch("");
});

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, gcTime: 0 },
    },
  });
  return render(
    <QueryClientProvider client={qc}>
      <CrmCustomerHealth />
    </QueryClientProvider>,
  );
}

async function waitForFirstPage() {
  await waitFor(
    () => {
      const rows = screen.getAllByTestId(/^health-row-/);
      expect(rows).toHaveLength(PAGE_SIZE);
    },
    { timeout: 4000 },
  );
}

describe("Task #628: Customer Health pagination", () => {
  it("renders the pager and the right Showing X–Y of Z summary for >50 rows", async () => {
    renderPage();

    await waitForFirstPage();

    const pager = await screen.findByTestId("health-pagination");
    const summary = within(pager).getByTestId("health-pagination-summary");
    expect(summary).toHaveTextContent(/Showing\s+1[–-]50\s+of\s+60\s+accounts/);

    // Sanity: only 50 rows on the first page (account ids 1..50).
    expect(screen.getByTestId("health-row-1")).toBeInTheDocument();
    expect(screen.getByTestId("health-row-50")).toBeInTheDocument();
    expect(screen.queryByTestId("health-row-51")).not.toBeInTheDocument();

    // Prev should be disabled on the first page; Next should be live.
    expect(screen.getByTestId("button-health-prev")).toBeDisabled();
    expect(screen.getByTestId("button-health-next")).not.toBeDisabled();

    // Page indicator: "Page 1 of 2".
    expect(screen.getByTestId("health-page-total")).toHaveTextContent("of 2");
  });

  it("Next advances the offset and Prev rewinds it", async () => {
    const user = userEvent.setup();
    renderPage();

    await waitForFirstPage();

    // Step forward to page 2.
    await user.click(screen.getByTestId("button-health-next"));

    // Page 2 only has 10 rows (accounts 51–60). Wait for one of them.
    await screen.findByTestId("health-row-60");
    expect(screen.queryByTestId("health-row-1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("health-row-50")).not.toBeInTheDocument();

    const pager = screen.getByTestId("health-pagination");
    expect(within(pager).getByTestId("health-pagination-summary")).toHaveTextContent(
      /Showing\s+51[–-]60\s+of\s+60\s+accounts/,
    );

    // On the last page, Next is disabled and Prev becomes available.
    expect(screen.getByTestId("button-health-next")).toBeDisabled();
    expect(screen.getByTestId("button-health-prev")).not.toBeDisabled();

    // Verify the network actually saw offset=50 for the second page.
    const offsets = healthCalls.map((c) => c.offset);
    expect(offsets).toContain(50);

    // Step back to page 1.
    await user.click(screen.getByTestId("button-health-prev"));
    await screen.findByTestId("health-row-1");
    expect(screen.queryByTestId("health-row-60")).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("health-pagination")).getByTestId(
        "health-pagination-summary",
      ),
    ).toHaveTextContent(/Showing\s+1[–-]50\s+of\s+60\s+accounts/);
  });

  it("typing in search resets the offset back to page 1", async () => {
    const user = userEvent.setup();
    renderPage();

    await waitForFirstPage();

    // Move to page 2 first so we have a non-zero offset to reset.
    await user.click(screen.getByTestId("button-health-next"));
    await screen.findByTestId("health-row-60");

    // Sanity: we *did* request offset=50 for the second page.
    expect(healthCalls.some((c) => c.offset === 50)).toBe(true);

    // Now type a search term. Use a single account id so the result
    // set is small enough to reason about.
    const search = screen.getByTestId("input-search-health");
    await user.type(search, "Account 003");

    // Once the new search-driven request lands, only matching rows
    // should be visible and the offset must have reset to 0.
    await waitFor(() => {
      expect(screen.getByTestId("health-row-3")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("health-row-1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("health-row-60")).not.toBeInTheDocument();

    // Every search-bearing request must carry offset=0 — not just
    // the final "Account 003" request, but every intermediate keystroke
    // too. The user moved to page 2 before searching, so a regression
    // where any keystroke fired with the stale offset would surface
    // here as offset=50.
    const searchCalls = healthCalls.filter((c) => c.search === "Account 003");
    expect(searchCalls.length).toBeGreaterThan(0);
    for (const call of searchCalls) {
      expect(call.offset).toBe(0);
    }
    const anySearchCalls = healthCalls.filter(
      (c) => c.search !== null && c.search !== "",
    );
    for (const call of anySearchCalls) {
      expect(call.offset).toBe(0);
    }

    // The pager should be hidden now (only 1 row matches, < page size).
    expect(screen.queryByTestId("health-pagination")).not.toBeInTheDocument();
  });

  it("changing the risk filter resets the offset back to page 1", async () => {
    const user = userEvent.setup();
    renderPage();

    await waitForFirstPage();

    // Advance to page 2 so the offset is non-zero before the filter
    // change. If the reset effect regresses, the next request will
    // carry offset=50 and the assertion below will fail.
    await user.click(screen.getByTestId("button-health-next"));
    await screen.findByTestId("health-row-60");
    expect(healthCalls.some((c) => c.offset === 50)).toBe(true);

    // Open the risk select and pick "Critical" — no rows match the
    // critical filter in our fixture, so the empty-state appears and
    // the offset must have reset to 0 in the request.
    await user.click(screen.getByTestId("select-risk"));
    const criticalOption = await screen.findByRole("option", { name: "Critical" });
    await user.click(criticalOption);

    // Wait for the filter-change request to land. The page must NOT
    // fire a stale (offset=50) request first — both the new risk
    // filter and the offset reset must hit the API in a single
    // request, otherwise we waste an API call (and an entry in any
    // per-user rate limit) every time a CSM changes a filter from
    // a non-first page.
    await waitFor(() => {
      const riskCalls = healthCalls.filter((c) => c.risk === "critical");
      expect(riskCalls.some((c) => c.offset === 0)).toBe(true);
    });
    const riskCalls = healthCalls.filter((c) => c.risk === "critical");
    for (const call of riskCalls) {
      expect(call.offset).toBe(0);
    }
    // Exactly one request — the filter change should batch with the
    // offset reset into a single fetch, not a stale+fresh pair.
    expect(riskCalls).toHaveLength(1);
    // After the offset reset, the pager — which only renders when
    // total > page size — disappears because no rows match the
    // critical filter, confirming the user landed back on page 1.
    await waitFor(() => {
      expect(screen.queryByTestId("health-pagination")).not.toBeInTheDocument();
    });
  });

  it("changing the grade filter resets the offset back to page 1", async () => {
    const user = userEvent.setup();
    renderPage();

    await waitForFirstPage();

    await user.click(screen.getByTestId("button-health-next"));
    await screen.findByTestId("health-row-60");
    expect(healthCalls.some((c) => c.offset === 50)).toBe(true);

    await user.click(screen.getByTestId("select-grade"));
    // Pick a grade that no fixture row uses so we exercise the reset
    // even when the filtered result set collapses to empty.
    const aOption = await screen.findByRole("option", { name: "A" });
    await user.click(aOption);

    await waitFor(() => {
      const gradeCalls = healthCalls.filter((c) => c.grade === "A");
      expect(gradeCalls.some((c) => c.offset === 0)).toBe(true);
    });
    // No grade=A request must carry the stale offset=50 — the offset
    // reset must hit the API in the same request as the new filter,
    // not a follow-up one.
    const gradeCalls = healthCalls.filter((c) => c.grade === "A");
    for (const call of gradeCalls) {
      expect(call.offset).toBe(0);
    }
    await waitFor(() => {
      expect(screen.queryByTestId("health-pagination")).not.toBeInTheDocument();
    });
  });
});
