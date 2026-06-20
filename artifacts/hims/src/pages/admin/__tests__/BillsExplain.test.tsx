import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Stub the auth context so the page can render without wiring up the
// full AuthProvider (which makes its own network calls on mount).
let mockHasRole: (...roles: string[]) => boolean = () => true;
let mockUser = { branchId: 7, branchName: "North Wing" };
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: mockUser,
    hasRole: (...roles: string[]) => mockHasRole(...roles),
  }),
}));

// authFetch just delegates to fetch in tests; we stub fetch globally below.
vi.mock("@/lib/authFetch", () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
}));

import BillsExplain from "../BillsExplain";

interface ExplainResponse {
  orgId: number;
  branchId: number | null;
  filters: {
    from: string | null;
    to: string | null;
    category: string | null;
    cancelled: boolean;
    limit: number;
  };
  summary: {
    topNodeType: string | null;
    indexesUsed: string[];
    totalRows: number | null;
    planningTimeMs: number | null;
    executionTimeMs: number | null;
    usesBillsDateRangeIndex: boolean;
  };
  plan: unknown;
}

let explainResponse: ExplainResponse | null;
let explainStatus = 200;
let explainErrorBody: unknown = null;
let lastExplainUrl = "";
let branchesResponse: Array<{ id: number; name: string }> = [];

beforeEach(() => {
  mockHasRole = () => true;
  mockUser = { branchId: 7, branchName: "North Wing" };
  explainStatus = 200;
  explainErrorBody = null;
  lastExplainUrl = "";
  branchesResponse = [
    { id: 1, name: "Main" },
    { id: 2, name: "South" },
  ];
  explainResponse = {
    orgId: 42,
    branchId: null,
    filters: {
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-01-31T23:59:59.999Z",
      category: null,
      cancelled: false,
      limit: 50,
    },
    summary: {
      topNodeType: "Limit",
      indexesUsed: ["patient_bills_org_effective_date_idx", "patient_bills_pkey"],
      totalRows: 50,
      planningTimeMs: 1.234,
      executionTimeMs: 9.876,
      usesBillsDateRangeIndex: true,
    },
    plan: [{ Plan: { "Node Type": "Limit", Plans: [] }, "Planning Time": 1.234, "Execution Time": 9.876 }],
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/admin/branches")) {
      return new Response(JSON.stringify(branchesResponse), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/public-api/bills/explain")) {
      lastExplainUrl = url;
      if (explainStatus !== 200) {
        return new Response(JSON.stringify(explainErrorBody ?? { error: "boom" }), {
          status: explainStatus,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(explainResponse), {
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
      <BillsExplain />
    </QueryClientProvider>,
  );
}

describe("BillsExplain admin page", () => {
  it("shows a permission notice for non-admins", () => {
    mockHasRole = () => false;
    renderPage();
    expect(
      screen.getByText(/don't have permission to view the bills query plan/i),
    ).toBeTruthy();
  });

  it("fires the explain endpoint with the chosen filters and renders the summary", async () => {
    const user = userEvent.setup();
    renderPage();

    // Override the default 30-day window with a known one so the URL we
    // assert on is deterministic across run dates.
    fireEvent.change(screen.getByTestId("input-from"), { target: { value: "2026-01-01" } });
    fireEvent.change(screen.getByTestId("input-to"), { target: { value: "2026-01-31" } });
    fireEvent.change(screen.getByTestId("input-limit"), { target: { value: "75" } });

    await user.click(screen.getByTestId("button-run-explain"));

    await waitFor(() => {
      expect(screen.getByTestId("card-explain-summary")).toBeTruthy();
    });

    // URL has from/to/limit; no branch / category filter when "any" is selected.
    expect(lastExplainUrl).toContain("from=2026-01-01");
    expect(lastExplainUrl).toContain("to=2026-01-31");
    expect(lastExplainUrl).toContain("limit=75");
    expect(lastExplainUrl).not.toContain("branchId=");
    expect(lastExplainUrl).not.toContain("category=");

    // Summary stats are rendered.
    expect(within(screen.getByTestId("current-stat-top-node")).getByText("Limit")).toBeTruthy();
    expect(within(screen.getByTestId("current-stat-planning-time")).getByText(/1\.23 ms/)).toBeTruthy();
    expect(within(screen.getByTestId("current-stat-execution-time")).getByText(/9\.88 ms/)).toBeTruthy();
    expect(within(screen.getByTestId("current-stat-total-rows")).getByText("50")).toBeTruthy();

    // Index chips render once per index.
    expect(screen.getByTestId("current-chip-index-patient_bills_org_effective_date_idx")).toBeTruthy();
    expect(screen.getByTestId("current-chip-index-patient_bills_pkey")).toBeTruthy();
  });

  it("renders the green badge when the date-range index is used", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByTestId("button-run-explain"));
    await waitFor(() => {
      expect(screen.getByTestId("current-badge-uses-date-range-index")).toBeTruthy();
    });
    const badge = screen.getByTestId("current-badge-uses-date-range-index");
    expect(badge.textContent).toMatch(/uses bills date-range index/i);
    expect(badge.className).toMatch(/emerald/);
  });

  it("renders the red badge when the date-range index is NOT used", async () => {
    explainResponse = {
      ...explainResponse!,
      summary: {
        ...explainResponse!.summary,
        indexesUsed: ["patient_bills_pkey"],
        usesBillsDateRangeIndex: false,
      },
    };
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByTestId("button-run-explain"));
    await waitFor(() => {
      expect(screen.getByTestId("current-badge-uses-date-range-index")).toBeTruthy();
    });
    const badge = screen.getByTestId("current-badge-uses-date-range-index");
    expect(badge.textContent).toMatch(/NOT used/i);
  });

  it("toggles the raw plan JSON via the show/hide button", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByTestId("button-run-explain"));
    await waitFor(() => {
      expect(screen.getByTestId("current-button-toggle-raw-plan")).toBeTruthy();
    });
    expect(screen.queryByTestId("current-pre-raw-plan")).toBeNull();
    await user.click(screen.getByTestId("current-button-toggle-raw-plan"));
    const pre = screen.getByTestId("current-pre-raw-plan");
    expect(pre).toBeTruthy();
    expect(pre.textContent).toContain('"Planning Time"');
    expect(pre.textContent).toContain("Limit");
    await user.click(screen.getByTestId("current-button-toggle-raw-plan"));
    expect(screen.queryByTestId("current-pre-raw-plan")).toBeNull();
  });

  it("surfaces the server error body when the explain call fails", async () => {
    explainStatus = 400;
    explainErrorBody = { error: "invalid 'from' date; expected ISO 8601" };
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByTestId("button-run-explain"));
    await waitFor(() => {
      expect(screen.getByTestId("text-explain-error")).toBeTruthy();
    });
    expect(screen.getByTestId("text-explain-error").textContent).toMatch(
      /invalid 'from' date/,
    );
    expect(screen.queryByTestId("card-explain-summary")).toBeNull();
  });

  it("renders an empty-state message when no indexes were used", async () => {
    explainResponse = {
      ...explainResponse!,
      summary: {
        ...explainResponse!.summary,
        indexesUsed: [],
        usesBillsDateRangeIndex: false,
      },
    };
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByTestId("button-run-explain"));
    await waitFor(() => {
      expect(screen.getByTestId("current-text-no-indexes")).toBeTruthy();
    });
  });

  it("hides the branch picker for branch admins (server pins to their branch)", () => {
    mockHasRole = (...roles: string[]) => roles.includes("branch_admin");
    mockUser = { branchId: 7, branchName: "North Wing" };
    renderPage();
    expect(screen.queryByTestId("select-branch")).toBeNull();
    const pinned = screen.getByTestId("input-branch-pinned") as HTMLInputElement;
    expect(pinned.value).toBe("North Wing");
    expect(pinned.disabled).toBe(true);
  });
});

describe("BillsExplain filter persistence", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });
  afterEach(() => {
    window.localStorage.clear();
  });

  it("persists From / To / Branch / Category / Row limit to localStorage on change", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("input-from")).toBeTruthy());

    fireEvent.change(screen.getByTestId("input-from"), { target: { value: "2026-02-01" } });
    fireEvent.change(screen.getByTestId("input-to"), { target: { value: "2026-02-28" } });
    fireEvent.change(screen.getByTestId("input-limit"), { target: { value: "120" } });

    await waitFor(() => {
      expect(window.localStorage.getItem("hims.billsExplain.from")).toBe("2026-02-01");
      expect(window.localStorage.getItem("hims.billsExplain.to")).toBe("2026-02-28");
      expect(window.localStorage.getItem("hims.billsExplain.limit")).toBe("120");
    });
  });

  it("rehydrates the persisted filters on next mount", async () => {
    window.localStorage.setItem("hims.billsExplain.from", "2026-03-01");
    window.localStorage.setItem("hims.billsExplain.to", "2026-03-15");
    window.localStorage.setItem("hims.billsExplain.branch", "2");
    window.localStorage.setItem("hims.billsExplain.category", "duplicate");
    window.localStorage.setItem("hims.billsExplain.limit", "90");

    renderPage();
    await waitFor(() => expect(screen.getByTestId("input-from")).toBeTruthy());

    expect((screen.getByTestId("input-from") as HTMLInputElement).value).toBe("2026-03-01");
    expect((screen.getByTestId("input-to") as HTMLInputElement).value).toBe("2026-03-15");
    expect((screen.getByTestId("input-limit") as HTMLInputElement).value).toBe("90");

    // The persisted branch + category flow through to the explain request.
    const user = userEvent.setup();
    await user.click(screen.getByTestId("button-run-explain"));
    await waitFor(() => expect(lastExplainUrl).toContain("from=2026-03-01"));
    expect(lastExplainUrl).toContain("branchId=2");
    expect(lastExplainUrl).toContain("category=duplicate");
  });

  it("ignores tampered/legacy persisted values and falls back to defaults", async () => {
    window.localStorage.setItem("hims.billsExplain.branch", "not-a-number");
    window.localStorage.setItem("hims.billsExplain.category", "bogus");
    window.localStorage.setItem("hims.billsExplain.limit", "-5");

    renderPage();
    await waitFor(() => expect(screen.getByTestId("input-limit")).toBeTruthy());

    expect((screen.getByTestId("input-limit") as HTMLInputElement).value).toBe("50");
    const user = userEvent.setup();
    await user.click(screen.getByTestId("button-run-explain"));
    await waitFor(() => expect(lastExplainUrl).toContain("/public-api/bills/explain"));
    expect(lastExplainUrl).not.toContain("branchId=");
    expect(lastExplainUrl).not.toContain("category=");
    expect(lastExplainUrl).toContain("limit=50");
  });

  it("Reset filters restores the 30-day defaults and clears persistence", async () => {
    window.localStorage.setItem("hims.billsExplain.from", "2026-03-01");
    window.localStorage.setItem("hims.billsExplain.to", "2026-03-15");
    window.localStorage.setItem("hims.billsExplain.branch", "2");
    window.localStorage.setItem("hims.billsExplain.category", "duplicate");
    window.localStorage.setItem("hims.billsExplain.limit", "90");

    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("button-reset-filters")).toBeTruthy());

    await user.click(screen.getByTestId("button-reset-filters"));

    await waitFor(() => {
      expect((screen.getByTestId("input-limit") as HTMLInputElement).value).toBe("50");
    });

    // Defaults are stored as null (removeItem), not the literal default.
    await waitFor(() => {
      expect(window.localStorage.getItem("hims.billsExplain.branch")).toBeNull();
      expect(window.localStorage.getItem("hims.billsExplain.category")).toBeNull();
      expect(window.localStorage.getItem("hims.billsExplain.limit")).toBeNull();
    });

    // From/To snap back to the rolling 30-day window (today and 30 days ago).
    const expectedTo = new Date().toISOString().slice(0, 10);
    const expectedFrom = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    expect((screen.getByTestId("input-to") as HTMLInputElement).value).toBe(expectedTo);
    expect((screen.getByTestId("input-from") as HTMLInputElement).value).toBe(expectedFrom);
  });
});
