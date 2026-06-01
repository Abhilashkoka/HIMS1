import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { branchId: null, branchName: null },
    hasRole: () => true,
  }),
}));

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

vi.mock("@/lib/authFetch", () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
}));

vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useParams: () => ({ id: "42" }),
    Link: ({ href, children }: { href?: string; children: React.ReactNode }) =>
      <a href={href}>{children}</a>,
  };
});

import WebhookSubscriptionDetail from "../WebhookSubscriptionDetail";

const SUBSCRIPTION = {
  id: 42,
  url: "https://partner.example/webhook",
  branch_id: null,
  event_types: ["bill.created"],
  active: true,
  created_at: "2026-04-30T10:00:00.000Z",
};

const AUDIT_ROW = {
  id: 5,
  action: "updated",
  previous_url: "https://old.example/webhook",
  new_url: "https://partner.example/webhook",
  previous_event_types: ["bill.created"],
  new_event_types: ["bill.created", "bill.cancelled"],
  previous_active: false,
  new_active: true,
  actor_user_id: 3,
  actor_name: "Dr. Admin",
  created_at: "2026-05-01T09:30:00.000Z",
};

function makeFetchMock(opts: {
  auditRows?: unknown[];
  auditStatus?: number;
} = {}) {
  const { auditRows = [AUDIT_ROW], auditStatus = 200 } = opts;
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/public-api/webhooks/42/audit")) {
      if (auditStatus !== 200) {
        return new Response(JSON.stringify({ error: "not_found" }), {
          status: auditStatus,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ rows: auditRows }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/public-api/webhooks/42/deliveries")) {
      return new Response(
        JSON.stringify({ subscription: SUBSCRIPTION, rows: [], nextCursor: null }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  });
}

beforeEach(() => {
  toastSpy.mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <WebhookSubscriptionDetail />
    </QueryClientProvider>,
  );
}

describe("WebhookSubscriptionDetail — inline edit history", () => {
  it("renders the actor and before/after diff for each saved edit", async () => {
    vi.stubGlobal("fetch", makeFetchMock());
    renderPage();

    // The actor who made the change.
    const actor = await screen.findByTestId("text-subscription-history-actor-5");
    expect(actor.textContent).toBe("Dr. Admin");

    // URL diff shows both the previous and new URL.
    const urlDiff = screen.getByTestId("row-subscription-history-url-5");
    expect(urlDiff.textContent).toContain("https://old.example/webhook");
    expect(urlDiff.textContent).toContain("https://partner.example/webhook");

    // Event-type diff shows the newly-added event.
    const eventsDiff = screen.getByTestId("row-subscription-history-events-5");
    expect(eventsDiff.textContent).toContain("bill.cancelled");

    // Active diff shows the false → true flip.
    const activeDiff = screen.getByTestId("row-subscription-history-active-5");
    expect(activeDiff.textContent).toContain("false");
    expect(activeDiff.textContent).toContain("true");
  });

  it("falls back to a user id label when the actor name is unknown", async () => {
    vi.stubGlobal(
      "fetch",
      makeFetchMock({
        auditRows: [{ ...AUDIT_ROW, id: 6, actor_name: null, actor_user_id: 17 }],
      }),
    );
    renderPage();

    const actor = await screen.findByTestId("text-subscription-history-actor-6");
    expect(actor.textContent).toBe("User #17");
  });

  it("shows an empty state when no edits have been recorded", async () => {
    vi.stubGlobal("fetch", makeFetchMock({ auditRows: [] }));
    renderPage();

    const empty = await screen.findByTestId("text-subscription-history-empty");
    expect(empty.textContent).toMatch(/no edits recorded/i);
  });

  it("surfaces an error message when the audit endpoint fails", async () => {
    vi.stubGlobal("fetch", makeFetchMock({ auditStatus: 404 }));
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId("text-subscription-history-error")).toBeTruthy();
    });
  });
});
