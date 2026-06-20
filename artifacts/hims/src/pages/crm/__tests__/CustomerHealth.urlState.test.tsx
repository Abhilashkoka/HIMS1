/**
 * Task #680 — confirm the Customer Health table remembers a CSM's
 * chosen biggest-drop sort, sort direction, and "Drops of >= N pts"
 * filter chip across reloads / shared deep links.
 *
 * The URL is the single source of truth: `?sort=biggestDrop`,
 * `?order=asc|desc`, and `?minDrop=N` survive a refresh, ride along
 * in a Slack link, and get rehydrated into the page state on first
 * render. This test seeds `window.location.search` before mount and
 * asserts both the visible UI and the network request the page issues.
 *
 * All the existing search/grade/risk URL persistence is covered by
 * CustomerHealth.pagination.test.tsx; this file focuses on the three
 * keys called out in Task #680 so that future refactors can't quietly
 * regress them.
 */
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

const ROWS: Row[] = Array.from({ length: 3 }, (_, idx) => makeRow(idx + 1));

interface HealthCall {
  sort: string | null;
  order: string | null;
  minDrop: string | null;
  search: string | null;
  offset: number;
}

let healthCalls: HealthCall[] = [];

function parseHealthQuery(url: string): HealthCall {
  const u = new URL(url, "http://localhost");
  return {
    sort: u.searchParams.get("sort"),
    order: u.searchParams.get("order"),
    minDrop: u.searchParams.get("minDrop"),
    search: u.searchParams.get("search"),
    offset: Number(u.searchParams.get("offset") ?? 0),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Set `window.location.search` (and the matching history entry) so
 * wouter's `useSearch` rehydrates from the deep link the way it would
 * after a real refresh / shared link click. Tests must call this
 * inside their own block so a previous test's URL never leaks in.
 */
function setSearch(qs: string) {
  const target = qs ? `/?${qs.replace(/^\?/, "")}` : "/";
  window.history.replaceState({}, "", target);
}

beforeEach(() => {
  healthCalls = [];
  // Always start each test from a clean root URL so URL state from a
  // prior test can't leak in via window.location.
  setSearch("");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();

      // The SavedViewsMenu fires its own GET on mount. Its URL also
      // contains "customer-health", so it must be matched BEFORE the
      // list endpoint below — otherwise it would be miscounted as a
      // (param-less) health-list call and trip the strict "every request
      // carries the URL params" assertions.
      if (url.includes("/api/crm/customer-health/saved-views")) {
        return jsonResponse({ rows: [], limits: { maxPerUser: 20, maxNameLen: 80 } });
      }

      if (url.includes("/api/crm/customer-health")) {
        healthCalls.push(parseHealthQuery(url));
        return jsonResponse({ rows: ROWS, total: ROWS.length });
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

async function waitForFirstFetch() {
  // Every test renders the table the same way (3 fixture rows) and we
  // want to wait until the data has actually landed before asserting
  // either on the rendered UI or on the captured fetch calls. Waiting on
  // the full set of rows (rather than a single specific row element) keeps
  // this resilient under CI pressure.
  await waitFor(
    () => {
      const rows = screen.getAllByTestId(/^health-row-/);
      expect(rows).toHaveLength(3);
    },
    { timeout: 4000 },
  );
}

describe("Task #680: CustomerHealth URL persistence — sort + drop filter", () => {
  it("rehydrates `sort=biggestDrop` from the URL on first render (default desc)", async () => {
    setSearch("sort=biggestDrop");
    renderPage();
    await waitForFirstFetch();

    // Every customer-health request the page fires must already carry
    // the URL-derived sort. If a default unfiltered request slipped
    // through before hydration applied, we'd see a call with
    // sort=null here — exactly the flicker/stale-fetch regression the
    // reviewer asked us to guard against.
    expect(healthCalls.length).toBeGreaterThan(0);
    for (const call of healthCalls) {
      expect(call.sort).toBe("biggestDrop");
      // `desc` is the default; the URL omitted `order` so the request
      // must default to desc, not asc.
      expect(call.order).toBe("desc");
    }

    // The header sort toggle should reflect the active state with an
    // ascending/descending aria-sort instead of "none".
    const toggle = screen.getByTestId("health-sort-biggest-drop");
    expect(toggle).toHaveAttribute("aria-sort", "descending");
  });

  it("rehydrates `sort=biggestDrop&order=asc` (ascending direction is preserved)", async () => {
    setSearch("sort=biggestDrop&order=asc");
    renderPage();
    await waitForFirstFetch();

    expect(healthCalls.length).toBeGreaterThan(0);
    for (const call of healthCalls) {
      expect(call.sort).toBe("biggestDrop");
      expect(call.order).toBe("asc");
    }

    const toggle = screen.getByTestId("health-sort-biggest-drop");
    expect(toggle).toHaveAttribute("aria-sort", "ascending");
  });

  it("rehydrates `minDrop=10` — chip is visible with the seeded value", async () => {
    setSearch("minDrop=10");
    renderPage();
    await waitForFirstFetch();

    // The chip should be open (not the "Filter by big drops" CTA).
    expect(screen.getByTestId("health-drop-filter-chip")).toBeInTheDocument();
    expect(
      screen.queryByTestId("button-enable-drop-filter"),
    ).not.toBeInTheDocument();

    // Input shows the seeded value.
    const input = screen.getByTestId("input-min-drop") as HTMLInputElement;
    expect(input.value).toBe("10");

    // Every request carries minDrop=10 — no default unfiltered call
    // sneaks through before the URL parser runs.
    expect(healthCalls.length).toBeGreaterThan(0);
    for (const call of healthCalls) {
      expect(call.minDrop).toBe("10");
    }
  });

  it("ignores garbage `minDrop` values and keeps the chip off", async () => {
    // Negative / NaN / zero must not flip the chip on, otherwise a
    // bookmarked broken link would pin the table to an empty result
    // every time the CSM opened it.
    setSearch("minDrop=-5");
    renderPage();
    await waitForFirstFetch();

    expect(
      screen.getByTestId("button-enable-drop-filter"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("health-drop-filter-chip"),
    ).not.toBeInTheDocument();
    for (const call of healthCalls) {
      expect(call.minDrop).toBeNull();
    }
  });

  it("clamps oversized `minDrop` to 100 on rehydration", async () => {
    // The server contract caps minDrop at 100; the URL parser must
    // clamp instead of forwarding a 999 that would be quietly rejected.
    setSearch("minDrop=999");
    renderPage();
    await waitForFirstFetch();

    const input = screen.getByTestId("input-min-drop") as HTMLInputElement;
    expect(input.value).toBe("100");
    const clampedCalls = healthCalls.filter((c) => c.minDrop === "100");
    expect(clampedCalls.length).toBeGreaterThan(0);
  });

  it("clicking the sort header writes `sort=biggestDrop` into window.location", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForFirstFetch();

    // Baseline: URL is empty and the header reads aria-sort="none".
    expect(window.location.search).toBe("");
    const toggle = screen.getByTestId("health-sort-biggest-drop");
    expect(toggle).toHaveAttribute("aria-sort", "none");

    await user.click(toggle);

    await waitFor(() => {
      const params = new URLSearchParams(window.location.search);
      expect(params.get("sort")).toBe("biggestDrop");
    });
    // `desc` is the default for the first click and must NOT be
    // serialised so shared links stay tidy.
    expect(new URLSearchParams(window.location.search).get("order")).toBeNull();
  });

  it("cycles sort off → desc → asc → off and clears params on the way out", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForFirstFetch();

    // Re-query the toggle on every assertion: the button re-renders
    // with a different lucide icon when the sort state flips, and the
    // previous DOM reference is detached after each click.
    const getToggle = () => screen.getByTestId("health-sort-biggest-drop");

    // 1) off → desc.
    await user.click(getToggle());
    await waitFor(() => {
      expect(getToggle()).toHaveAttribute("aria-sort", "descending");
    });

    // 2) desc → asc; URL gains `order=asc`.
    await user.click(getToggle());
    await waitFor(() => {
      expect(getToggle()).toHaveAttribute("aria-sort", "ascending");
    });
    expect(new URLSearchParams(window.location.search).get("order")).toBe(
      "asc",
    );

    // 3) asc → off; URL drops both `sort` and `order` so a reload
    // returns to the default unsorted view.
    await user.click(getToggle());
    await waitFor(() => {
      expect(getToggle()).toHaveAttribute("aria-sort", "none");
    });
    const params = new URLSearchParams(window.location.search);
    expect(params.get("sort")).toBeNull();
    expect(params.get("order")).toBeNull();
  });

  it("enabling the drop filter chip writes `minDrop` into the URL with the default value", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForFirstFetch();

    expect(window.location.search).toBe("");

    await user.click(screen.getByTestId("button-enable-drop-filter"));

    await waitFor(() => {
      expect(
        screen.getByTestId("health-drop-filter-chip"),
      ).toBeInTheDocument();
    });
    // The chip seeds the default (5 pts); that default must be written
    // back to the URL so the chip survives a refresh.
    expect(new URLSearchParams(window.location.search).get("minDrop")).toBe(
      "5",
    );
  });

  it("editing the chip value persists the new threshold to the URL on blur", async () => {
    const user = userEvent.setup();
    setSearch("minDrop=5");
    renderPage();
    await waitForFirstFetch();

    const input = screen.getByTestId("input-min-drop") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "20");
    // The chip commits on blur (and on Enter); tab away to trigger.
    await user.tab();

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get("minDrop")).toBe(
        "20",
      );
    });
    expect(input.value).toBe("20");
  });

  it("clearing the chip removes `minDrop` from the URL entirely", async () => {
    const user = userEvent.setup();
    setSearch("minDrop=15");
    renderPage();
    await waitForFirstFetch();

    expect(new URLSearchParams(window.location.search).get("minDrop")).toBe(
      "15",
    );

    await user.click(screen.getByTestId("button-clear-drop-filter"));

    await waitFor(() => {
      expect(
        screen.getByTestId("button-enable-drop-filter"),
      ).toBeInTheDocument();
    });
    expect(new URLSearchParams(window.location.search).get("minDrop")).toBeNull();
  });

  it("rehydrates sort + order + minDrop together from a single shared link", async () => {
    // The Slack-deep-link scenario in the task description: open one
    // URL, get the same view back, with all three keys honoured.
    setSearch("sort=biggestDrop&order=asc&minDrop=12");
    renderPage();
    await waitForFirstFetch();

    const toggle = screen.getByTestId("health-sort-biggest-drop");
    expect(toggle).toHaveAttribute("aria-sort", "ascending");

    const input = screen.getByTestId("input-min-drop") as HTMLInputElement;
    expect(input.value).toBe("12");

    // Every request carries all three URL-derived params — including
    // the very first one, so a Slack link never flickers through an
    // unfiltered/default fetch on its way to the intended view.
    expect(healthCalls.length).toBeGreaterThan(0);
    for (const call of healthCalls) {
      expect(call.sort).toBe("biggestDrop");
      expect(call.order).toBe("asc");
      expect(call.minDrop).toBe("12");
    }
  });
});
