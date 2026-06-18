import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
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

/**
 * Task #832 — verify the delivery drawer shows the payload-size note
 * with the CORRECT size AND cap, and disables replay, when an outbound
 * body was too large to store.
 *
 * Unlike the existing copy-payload harness (which leaves the
 * /retention-stats fetch un-stubbed, so the cap half never renders),
 * this test stubs retention-stats with a real cap so we can assert the
 * full "(87.9 KB, cap 64.0 KB)" note end-to-end through the rendered UI,
 * plus the disabled-replay affordances (no curl button, disabled Copy,
 * non-replayable body notice). The byte size flows from the server
 * `request_body_bytes` column (`requestBodyBytes`) and the cap from
 * `requestBodyMaxBytes`.
 */

const SUBSCRIPTION = {
  id: 42,
  url: "https://partner.example/webhook",
  branch_id: null,
  event_types: ["bill.created"],
  active: true,
  created_at: "2026-04-30T10:00:00.000Z",
};

const OVER_ROW = {
  id: 21,
  subscription_id: 42,
  event_id: "evt_big",
  event_type: "bill.created",
  status: "delivered",
  attempts: 1,
  response_code: 200,
  last_error: null,
  next_attempt_at: null,
  delivered_at: "2026-04-30T10:00:01.000Z",
  created_at: "2026-04-30T10:00:00.000Z",
};

const CAP_64KB = 64 * 1024;
const SIZE_87KB = 90_000; // ~87.9 KB

const OVER_DETAIL = {
  row: {
    ...OVER_ROW,
    payload: { ok: true },
    request_body: null,
    response_body: '{"ack":true}',
    response_headers: { "content-type": "application/json" },
  },
  requestHeaders: { "content-type": "application/json" },
  requestBody: "",
  replayable: false,
  requestBodyTooLarge: true,
  requestBodyBytes: SIZE_87KB,
  signedAtTs: null,
};

function makeFetchMock(detail: typeof OVER_DETAIL, cap: number | undefined = CAP_64KB) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (url.includes("/public-api/webhooks/retention-stats")) {
      return json(cap === undefined ? {} : { requestBodyMaxBytes: cap });
    }
    if (url.includes("/public-api/webhooks/deliveries/")) {
      return json(detail);
    }
    if (url.includes("/public-api/webhooks/42/deliveries")) {
      return json({ subscription: SUBSCRIPTION, rows: [OVER_ROW], nextCursor: null });
    }
    return json([]);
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

describe("WebhookSubscriptionDetail — over-cap payload note + disabled replay", () => {
  it("shows the formatted size AND cap in the headers note and the metadata strip", async () => {
    vi.stubGlobal("fetch", makeFetchMock(OVER_DETAIL));
    renderPage();
    fireEvent.click(await screen.findByTestId(`button-view-payload-${OVER_ROW.id}`));

    // Headers note carries the full "(87.9 KB, cap 64.0 KB)" comparison.
    const note = await screen.findByText(/Body too large to replay/i);
    expect(note.textContent).toContain("87.9 KB");
    expect(note.textContent).toContain("cap 64.0 KB");
    expect(note.textContent).toMatch(/exceeded the configured cap/i);

    // Metadata strip "Payload size" row calls out the over-cap size.
    const size = await screen.findByTestId(`text-payload-size-${OVER_ROW.id}`);
    expect(size.textContent).toMatch(/exceeded cap/i);
    expect(size.textContent).toContain("87.9 KB");
  });

  it("disables replay affordances for an over-cap row (no curl, disabled Copy, non-replayable body notice)", async () => {
    vi.stubGlobal("fetch", makeFetchMock(OVER_DETAIL));
    renderPage();
    fireEvent.click(await screen.findByTestId(`button-view-payload-${OVER_ROW.id}`));

    // The replay-the-original-bytes affordance (Copy as curl) is hidden
    // because the body was not stored.
    await screen.findByTestId(`button-copy-request-headers-${OVER_ROW.id}`);
    expect(screen.queryByTestId(`button-copy-as-curl-${OVER_ROW.id}`)).toBeNull();
    // Body Copy button is present but inert.
    expect(screen.getByTestId(`button-copy-request-body-${OVER_ROW.id}`)).toBeDisabled();
    // Explicit "exceeded the configured cap" notice instead of the body.
    const notice = await screen.findByTestId(`text-original-bytes-unavailable-${OVER_ROW.id}`);
    expect(notice.textContent).toMatch(/exceeded the configured cap/i);
    // The original body pre is not rendered.
    expect(screen.queryByTestId(`pre-request-body-${OVER_ROW.id}`)).toBeNull();
  });
});
