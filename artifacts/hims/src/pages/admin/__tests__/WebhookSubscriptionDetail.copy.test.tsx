import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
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

const DELIVERY_ROW = {
  id: 7,
  subscription_id: 42,
  event_id: "evt_abc",
  event_type: "bill.created",
  status: "delivered",
  attempts: 1,
  response_code: 200,
  last_error: null,
  next_attempt_at: null,
  delivered_at: "2026-04-30T10:00:01.000Z",
  created_at: "2026-04-30T10:00:00.000Z",
};

const REQUEST_BODY = '{"hello":"world","n":1}';
const RESPONSE_BODY = '{"ack":true}';

const DELIVERY_DETAIL = {
  row: {
    ...DELIVERY_ROW,
    payload: { ok: true },
    request_body: REQUEST_BODY,
    response_body: RESPONSE_BODY,
    response_headers: { "content-type": "application/json" },
  },
  requestHeaders: { "content-type": "application/json", "x-signature": "abc" },
  requestBody: REQUEST_BODY,
  replayable: true,
  signedAtTs: 1714471200,
};

function makeFetchMock(detail: typeof DELIVERY_DETAIL | null = DELIVERY_DETAIL) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/public-api/webhooks/deliveries/")) {
      if (detail == null) {
        return new Response(JSON.stringify({ error: "not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(detail), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/public-api/webhooks/42/deliveries")) {
      return new Response(
        JSON.stringify({
          subscription: SUBSCRIPTION,
          rows: [DELIVERY_ROW],
          nextCursor: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  });
}

beforeEach(() => {
  toastSpy.mockReset();
  vi.stubGlobal("fetch", makeFetchMock());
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

describe("WebhookSubscriptionDetail — copy payload/response", () => {
  it("copies the formatted outbound request body to the clipboard with a toast confirmation", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    renderPage();

    fireEvent.click(await screen.findByTestId("button-view-payload-7"));

    const copyBtn = await screen.findByTestId("button-copy-request-body-7");
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const written = writeText.mock.calls[0][0] as string;
    expect(written).toBe(JSON.stringify(JSON.parse(REQUEST_BODY), null, 2));
    expect(written).toContain("\n");

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Request body copied to clipboard" }),
      );
    });
  });

  it("copies the formatted response body to the clipboard with a toast confirmation", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    renderPage();

    fireEvent.click(await screen.findByTestId("button-view-payload-7"));

    const copyBtn = await screen.findByTestId("button-copy-response-7");
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(writeText.mock.calls[0][0]).toBe(
      JSON.stringify(JSON.parse(RESPONSE_BODY), null, 2),
    );

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Response body copied to clipboard" }),
      );
    });
  });

  it("surfaces a destructive toast when the clipboard API rejects the write", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("Permission denied"));
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    renderPage();

    fireEvent.click(await screen.findByTestId("button-view-payload-7"));
    fireEvent.click(await screen.findByTestId("button-copy-request-body-7"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Couldn't copy request body",
          variant: "destructive",
          description: "Permission denied",
        }),
      );
    });
  });

  it("disables the response Copy button when no response body was captured", async () => {
    const NO_RESP_DETAIL = {
      ...DELIVERY_DETAIL,
      row: {
        ...DELIVERY_DETAIL.row,
        id: 8,
        response_body: null,
        response_code: null,
        response_headers: null,
      },
    };
    const NO_RESP_ROW = { ...DELIVERY_ROW, id: 8, response_body: null, response_code: null };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/public-api/webhooks/deliveries/")) {
          return new Response(JSON.stringify(NO_RESP_DETAIL), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes("/public-api/webhooks/42/deliveries")) {
          return new Response(
            JSON.stringify({ subscription: SUBSCRIPTION, rows: [NO_RESP_ROW], nextCursor: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    renderPage();
    fireEvent.click(await screen.findByTestId("button-view-payload-8"));

    const copyResp = await screen.findByTestId("button-copy-response-8");
    expect(copyResp).toBeDisabled();
    expect(screen.getByTestId("button-copy-request-body-8")).not.toBeDisabled();
  });
});
