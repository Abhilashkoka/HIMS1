/**
 * Task #639 — cover the customer-health jump-to-page input.
 *
 * `CustomerHealth.pagination.test.tsx` already exercises Prev/Next and
 * the filter-resets-page-1 behaviour against a mocked `fetch`. This
 * suite zeroes in on the newer jump-to-page input that was bolted onto
 * the pager — none of its paths (Enter to submit, blur to submit,
 * out-of-range clamping, disabled-while-fetching) have any coverage
 * today. We mock `useCustomerHealth` directly so we can deterministically
 * flip `isFetching` on/off without racing the network, and partial-mock
 * the rest of the hooks module so the surrounding page still renders.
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
  within,
  fireEvent,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CrmCustomerHealthRow } from "@/lib/crm/api";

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

// Capture the params CustomerHealthTable passes into `useCustomerHealth`
// so we can assert page/offset transitions deterministically without
// going through fetch.
const customerHealthCalls: Array<Record<string, unknown>> = [];

// Mocked hook state — flipped by individual tests to drive isFetching
// and to vary the total row count for the clamp test.
let mockTotal = 200; // 4 pages at PAGE_SIZE=50
let mockIsFetching = false;

const PAGE_SIZE = 50;

function buildRow(i: number): CrmCustomerHealthRow {
  return {
    accountId: i,
    accountName: `Account ${String(i).padStart(3, "0")}`,
    accountNumber: `ACC-${String(i).padStart(4, "0")}`,
    industry: "Healthcare",
    branchId: null,
    ownerId: null,
    ownerName: null,
    snapshotId: i,
    compositeScore: 70,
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

vi.mock("@/lib/crm/hooks", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/crm/hooks")>(
      "@/lib/crm/hooks",
    );
  return {
    ...actual,
    useCustomerHealth: (params?: Record<string, unknown>) => {
      customerHealthCalls.push({ ...(params ?? {}) });
      const offset = Number(params?.offset ?? 0);
      const limit = Number(params?.limit ?? PAGE_SIZE);
      const startId = offset + 1;
      const endId = Math.min(mockTotal, offset + limit);
      const rows: CrmCustomerHealthRow[] = [];
      for (let i = startId; i <= endId; i += 1) rows.push(buildRow(i));
      return {
        data: { rows, total: mockTotal },
        isLoading: false,
        isError: false,
        isSuccess: true,
        isFetching: mockIsFetching,
        error: null,
        refetch: () => Promise.resolve(),
      } as unknown as ReturnType<
        typeof import("@/lib/crm/hooks").useCustomerHealth
      >;
    },
    useMyFollowups: () =>
      ({
        data: { rows: [], total: 0 },
        isLoading: false,
        isError: false,
        isFetching: false,
        error: null,
        refetch: () => Promise.resolve(),
      }) as unknown as ReturnType<
        typeof import("@/lib/crm/hooks").useMyFollowups
      >,
    useCompleteTask: () =>
      ({
        mutate: () => undefined,
        isPending: false,
      }) as unknown as ReturnType<
        typeof import("@/lib/crm/hooks").useCompleteTask
      >,
  };
});

import CrmCustomerHealth from "../CustomerHealth";

beforeEach(() => {
  customerHealthCalls.length = 0;
  mockTotal = 200;
  mockIsFetching = false;
  // CustomerHealth persists state in the URL via wouter; reset jsdom's
  // shared window.location so the previous test's URL doesn't leak in.
  window.history.replaceState(null, "", "/crm/customer-health");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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

async function getPageInput(): Promise<HTMLInputElement> {
  const pager = await screen.findByTestId("health-pagination");
  return within(pager).getByTestId("input-health-page") as HTMLInputElement;
}

function lastOffset(): number {
  const last = customerHealthCalls[customerHealthCalls.length - 1];
  return Number(last?.offset ?? 0);
}

describe("Task #639: Customer Health jump-to-page input", () => {
  it("typing a page number and pressing Enter jumps to that page", async () => {
    const user = userEvent.setup();
    renderPage();

    const input = await getPageInput();
    expect(input.value).toBe("1");

    await user.clear(input);
    await user.type(input, "3");
    fireEvent.submit(screen.getByTestId("health-pagination-jump"));

    // The page-derived hook param uses offset = (page - 1) * PAGE_SIZE,
    // so a jump to page 3 must produce a request with offset 100.
    await waitFor(() => {
      expect(lastOffset()).toBe((3 - 1) * PAGE_SIZE);
    });

    // The input re-syncs to the canonical current page after submit.
    const after = (await getPageInput()) as HTMLInputElement;
    expect(after.value).toBe("3");

    // The pager summary should now reflect page 3 (rows 101–150 of 200).
    const summary = within(
      screen.getByTestId("health-pagination"),
    ).getByTestId("health-pagination-summary");
    expect(summary).toHaveTextContent(/Showing\s+101[–-]150\s+of\s+200/);
  });

  it("typing a page number and blurring jumps to that page", async () => {
    const user = userEvent.setup();
    renderPage();

    const input = await getPageInput();
    await user.clear(input);
    await user.type(input, "2");
    // Tab away to fire the blur handler (no Enter).
    await user.tab();

    await waitFor(() => {
      expect(lastOffset()).toBe((2 - 1) * PAGE_SIZE);
    });
    const after = (await getPageInput()) as HTMLInputElement;
    expect(after.value).toBe("2");
  });

  it("clamps an out-of-range page above totalPages down to totalPages", async () => {
    const user = userEvent.setup();
    renderPage();

    // totalPages = ceil(200 / 50) = 4. Asking for 999 should snap to 4.
    const input = await getPageInput();
    await user.clear(input);
    await user.type(input, "999");
    fireEvent.submit(screen.getByTestId("health-pagination-jump"));

    await waitFor(() => {
      expect(lastOffset()).toBe((4 - 1) * PAGE_SIZE);
    });
    const after = (await getPageInput()) as HTMLInputElement;
    expect(after.value).toBe("4");
  });

  it("clamps a sub-1 page up to page 1", async () => {
    const user = userEvent.setup();
    // Start on page 3 so the clamp actually has somewhere to move from.
    window.history.replaceState(null, "", "/crm/customer-health?page=3");
    renderPage();

    // Sanity: we entered on page 3.
    const initial = await getPageInput();
    expect(initial.value).toBe("3");

    await user.clear(initial);
    await user.type(initial, "0");
    fireEvent.submit(screen.getByTestId("health-pagination-jump"));

    await waitFor(() => {
      expect(lastOffset()).toBe(0);
    });
    const after = (await getPageInput()) as HTMLInputElement;
    expect(after.value).toBe("1");
  });

  it("is disabled while useCustomerHealth is fetching", async () => {
    mockIsFetching = true;
    renderPage();

    const input = await getPageInput();
    expect(input).toBeDisabled();
    // Prev/Next share the same fetching-gate so they should be disabled
    // too — guards a regression where the gate gets removed in one place
    // but not the others.
    expect(screen.getByTestId("button-health-prev")).toBeDisabled();
    expect(screen.getByTestId("button-health-next")).toBeDisabled();
  });

  it("is enabled when not fetching and more than one page exists", async () => {
    mockIsFetching = false;
    renderPage();

    const input = await getPageInput();
    expect(input).not.toBeDisabled();
  });

  it("changing the search filter resets the page back to 1", async () => {
    const user = userEvent.setup();
    // Start on page 3 so the reset has a real effect to observe.
    window.history.replaceState(null, "", "/crm/customer-health?page=3");
    renderPage();

    // Sanity: first request reflects the page=3 deep link.
    await waitFor(() => {
      expect(lastOffset()).toBe((3 - 1) * PAGE_SIZE);
    });

    const searchInput = screen.getByTestId("input-search-health");
    await user.type(searchInput, "Account");

    // After typing, the new request must carry the search term *and*
    // offset 0 — anything else means the page-reset regressed and the
    // user would land on an out-of-range offset for the narrowed set.
    await waitFor(() => {
      const last = customerHealthCalls[customerHealthCalls.length - 1];
      expect(last?.search).toBe("Account");
      expect(Number(last?.offset ?? -1)).toBe(0);
    });
  });

  it("changing the risk filter resets the page back to 1", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/crm/customer-health?page=3");
    renderPage();

    await waitFor(() => {
      expect(lastOffset()).toBe((3 - 1) * PAGE_SIZE);
    });

    await user.click(screen.getByTestId("select-risk"));
    const critical = await screen.findByRole("option", { name: "Critical" });
    await user.click(critical);

    await waitFor(() => {
      const last = customerHealthCalls[customerHealthCalls.length - 1];
      expect(last?.risk).toBe("critical");
      expect(Number(last?.offset ?? -1)).toBe(0);
    });
  });

  it("changing the grade filter resets the page back to 1", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/crm/customer-health?page=3");
    renderPage();

    await waitFor(() => {
      expect(lastOffset()).toBe((3 - 1) * PAGE_SIZE);
    });

    await user.click(screen.getByTestId("select-grade"));
    const optionA = await screen.findByRole("option", { name: "A" });
    await user.click(optionA);

    await waitFor(() => {
      const last = customerHealthCalls[customerHealthCalls.length - 1];
      expect(last?.grade).toBe("A");
      expect(Number(last?.offset ?? -1)).toBe(0);
    });
  });
});
