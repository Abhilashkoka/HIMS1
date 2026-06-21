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
  requestBodyBytes: REQUEST_BODY.length,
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

  it("copies a curl command that reproduces the original request when replayable", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    renderPage();
    fireEvent.click(await screen.findByTestId("button-view-payload-7"));

    const curlBtn = await screen.findByTestId("button-copy-as-curl-7");
    fireEvent.click(curlBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const written = writeText.mock.calls[0][0] as string;
    // Hits the partner URL from the subscription
    expect(written).toContain("curl -X POST 'https://partner.example/webhook'");
    // Includes both original headers, with the signature header
    expect(written).toContain("-H 'content-type: application/json'");
    expect(written).toContain("-H 'x-signature: abc'");
    // Sends the original request bytes byte-for-byte (raw, not pretty)
    expect(written).toContain(`--data-binary '${REQUEST_BODY}'`);
    // Multi-line with backslash continuations so the command is readable
    expect(written).toContain(" \\\n");

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: "curl command copied to clipboard" }),
      );
    });
  });

  it("copies a curl command from the latest attempt's as-sent headers when one exists", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const LATEST_BODY = '{"hello":"world","n":2}';
    const WITH_ATTEMPT = {
      ...DELIVERY_DETAIL,
      latestAttempt: {
        request_headers: {
          "content-type": "application/json",
          "x-signature": "t=1714999999,v1=fresh",
        },
        request_body: LATEST_BODY,
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/public-api/webhooks/deliveries/")) {
          return new Response(JSON.stringify(WITH_ATTEMPT), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes("/public-api/webhooks/42/deliveries")) {
          return new Response(
            JSON.stringify({ subscription: SUBSCRIPTION, rows: [DELIVERY_ROW], nextCursor: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    renderPage();
    fireEvent.click(await screen.findByTestId("button-view-payload-7"));

    // Both curl buttons are present
    expect(await screen.findByTestId("button-copy-as-curl-7")).toBeInTheDocument();
    const latestBtn = await screen.findByTestId("button-copy-as-curl-latest-attempt-7");
    fireEvent.click(latestBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const written = writeText.mock.calls[0][0] as string;
    expect(written).toContain("curl -X POST 'https://partner.example/webhook'");
    // Uses the re-signed signature from the latest attempt, not the original
    expect(written).toContain("-H 'x-signature: t=1714999999,v1=fresh'");
    expect(written).not.toContain("-H 'x-signature: abc'");
    // Sends the latest attempt's body bytes
    expect(written).toContain(`--data-binary '${LATEST_BODY}'`);

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: "curl command copied to clipboard" }),
      );
    });
  });

  it("hides the latest-attempt curl button when no attempt row exists", async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId("button-view-payload-7"));

    // Original curl button is present, latest-attempt one is not
    expect(await screen.findByTestId("button-copy-as-curl-7")).toBeInTheDocument();
    expect(screen.queryByTestId("button-copy-as-curl-latest-attempt-7")).toBeNull();
  });

  it("shows a clear notice and hides curl/body affordances for legacy non-replayable rows", async () => {
    const LEGACY_DETAIL = {
      ...DELIVERY_DETAIL,
      row: {
        ...DELIVERY_DETAIL.row,
        id: 9,
        request_body: null,
      },
      requestBody: "",
      replayable: false,
      signedAtTs: null,
    };
    const LEGACY_ROW = { ...DELIVERY_ROW, id: 9 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/public-api/webhooks/deliveries/")) {
          return new Response(JSON.stringify(LEGACY_DETAIL), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes("/public-api/webhooks/42/deliveries")) {
          return new Response(
            JSON.stringify({ subscription: SUBSCRIPTION, rows: [LEGACY_ROW], nextCursor: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    renderPage();
    fireEvent.click(await screen.findByTestId("button-view-payload-9"));

    // Explicit "original bytes not available" notice in place of the body
    const notice = await screen.findByTestId("text-original-bytes-unavailable-9");
    expect(notice.textContent).toMatch(/original request bytes not available/i);
    expect(notice.textContent).toMatch(/legacy delivery/i);
    // No body pre / no curl button on legacy rows
    expect(screen.queryByTestId("pre-request-body-9")).toBeNull();
    expect(screen.queryByTestId("button-copy-as-curl-9")).toBeNull();
    // Body Copy button is rendered but disabled (so the affordance is
    // visible but clearly inert)
    expect(screen.getByTestId("button-copy-request-body-9")).toBeDisabled();
  });

  it("treats a replayable delivery with an empty original body as 'available' (not legacy)", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const EMPTY_DETAIL = {
      ...DELIVERY_DETAIL,
      row: {
        ...DELIVERY_DETAIL.row,
        id: 11,
        request_body: "",
      },
      requestBody: "",
      replayable: true,
      signedAtTs: 1714471200,
    };
    const EMPTY_ROW = { ...DELIVERY_ROW, id: 11 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/public-api/webhooks/deliveries/")) {
          return new Response(JSON.stringify(EMPTY_DETAIL), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes("/public-api/webhooks/42/deliveries")) {
          return new Response(
            JSON.stringify({ subscription: SUBSCRIPTION, rows: [EMPTY_ROW], nextCursor: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    renderPage();
    fireEvent.click(await screen.findByTestId("button-view-payload-11"));

    // Explicit "captured but empty" state — NOT the legacy notice.
    const note = await screen.findByTestId("text-empty-request-body-11");
    expect(note.textContent).toMatch(/captured but empty/i);
    expect(screen.queryByTestId("text-original-bytes-unavailable-11")).toBeNull();

    // Curl button is still available; copies a command with no --data-binary.
    const curlBtn = screen.getByTestId("button-copy-as-curl-11");
    fireEvent.click(curlBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const written = writeText.mock.calls[0][0] as string;
    expect(written).toContain("curl -X POST 'https://partner.example/webhook'");
    expect(written).toContain("-H 'x-signature: abc'");
    expect(written).not.toContain("--data-binary");
  });

  it("explains oversize-body deliveries differently from generic legacy ones", async () => {
    const OVERSIZE_DETAIL = {
      ...DELIVERY_DETAIL,
      row: {
        ...DELIVERY_DETAIL.row,
        id: 10,
        request_body: null,
      },
      requestBody: "",
      replayable: false,
      requestBodyTooLarge: true,
      signedAtTs: null,
    };
    const OVERSIZE_ROW = { ...DELIVERY_ROW, id: 10 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/public-api/webhooks/deliveries/")) {
          return new Response(JSON.stringify(OVERSIZE_DETAIL), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes("/public-api/webhooks/42/deliveries")) {
          return new Response(
            JSON.stringify({ subscription: SUBSCRIPTION, rows: [OVERSIZE_ROW], nextCursor: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    renderPage();
    fireEvent.click(await screen.findByTestId("button-view-payload-10"));

    const notice = await screen.findByTestId("text-original-bytes-unavailable-10");
    expect(notice.textContent).toMatch(/exceeded the configured cap/i);
    expect(screen.queryByTestId("button-copy-as-curl-10")).toBeNull();
  });

  it("shows the signing timestamp (UTC + epoch) and payload size in the metadata strip", async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId("button-view-payload-7"));

    const signedAt = await screen.findByTestId("text-signed-at-7");
    // UTC ISO rendering of t=1714471200
    expect(signedAt.textContent).toContain("2024-04-30T10:00:00.000Z");
    // Raw epoch seconds alongside it
    expect(signedAt.textContent).toContain("t=1714471200");

    const size = screen.getByTestId("text-payload-size-7");
    // 23-byte body renders as "23 B"
    expect(size.textContent).toBe(`${REQUEST_BODY.length} B`);
  });

  it("renders 'Not recorded' / 'Not stored' when the signing ts and body are absent", async () => {
    const BARE_DETAIL = {
      ...DELIVERY_DETAIL,
      row: { ...DELIVERY_DETAIL.row, id: 13, request_body: null },
      requestBody: "",
      replayable: false,
      signedAtTs: null,
      requestBodyBytes: null,
    };
    const BARE_ROW = { ...DELIVERY_ROW, id: 13 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/public-api/webhooks/deliveries/")) {
          return new Response(JSON.stringify(BARE_DETAIL), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes("/public-api/webhooks/42/deliveries")) {
          return new Response(
            JSON.stringify({ subscription: SUBSCRIPTION, rows: [BARE_ROW], nextCursor: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    renderPage();
    fireEvent.click(await screen.findByTestId("button-view-payload-13"));

    expect((await screen.findByTestId("text-signed-at-13")).textContent).toMatch(/not recorded/i);
    expect(screen.getByTestId("text-payload-size-13").textContent).toMatch(/not stored/i);
  });

  it("flags an over-cap payload size in the metadata strip", async () => {
    const OVER_DETAIL = {
      ...DELIVERY_DETAIL,
      row: { ...DELIVERY_DETAIL.row, id: 14, request_body: null },
      requestBody: "",
      replayable: false,
      requestBodyTooLarge: true,
      requestBodyBytes: 90_000,
      signedAtTs: null,
    };
    const OVER_ROW = { ...DELIVERY_ROW, id: 14 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/public-api/webhooks/deliveries/")) {
          return new Response(JSON.stringify(OVER_DETAIL), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes("/public-api/webhooks/42/deliveries")) {
          return new Response(
            JSON.stringify({ subscription: SUBSCRIPTION, rows: [OVER_ROW], nextCursor: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    renderPage();
    fireEvent.click(await screen.findByTestId("button-view-payload-14"));

    const size = await screen.findByTestId("text-payload-size-14");
    expect(size.textContent).toMatch(/exceeded cap/i);
    expect(size.textContent).toMatch(/87\.9 KB|87 KB|88 KB/);
  });

  it("prepends signed-at and payload-size comments to the copy-curl and copy-headers output", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    renderPage();
    fireEvent.click(await screen.findByTestId("button-view-payload-7"));

    fireEvent.click(await screen.findByTestId("button-copy-as-curl-7"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const curl = writeText.mock.calls[0][0] as string;
    expect(curl).toContain("# Signed at: 2024-04-30T10:00:00.000Z (t=1714471200)");
    expect(curl).toContain(`# Payload size: ${REQUEST_BODY.length} B`);
    expect(curl).toContain("curl -X POST 'https://partner.example/webhook'");

    fireEvent.click(screen.getByTestId("button-copy-request-headers-7"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    const headers = writeText.mock.calls[1][0] as string;
    expect(headers).toContain("# Signed at: 2024-04-30T10:00:00.000Z (t=1714471200)");
    expect(headers).toContain(`# Payload size: ${REQUEST_BODY.length} B`);
    expect(headers).toContain("content-type: application/json");
  });

  it("renders the formatted payload-size column for each delivery row", async () => {
    const ROWS = [
      { ...DELIVERY_ROW, id: 7, request_body_bytes: 23 },
      { ...DELIVERY_ROW, id: 8, request_body_bytes: 2048 },
      { ...DELIVERY_ROW, id: 9, request_body_bytes: 153_600 },
      { ...DELIVERY_ROW, id: 10, request_body_bytes: null },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/public-api/webhooks/42/deliveries") && url.includes("limit=")) {
          return new Response(
            JSON.stringify({ subscription: SUBSCRIPTION, rows: ROWS, nextCursor: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    renderPage();

    // Column header is present
    expect(await screen.findByTestId("th-payload-size")).toHaveTextContent("Payload size");

    // Each row shows the 1024-based human-readable byte value
    expect((await screen.findByTestId("cell-payload-size-7")).textContent).toBe("23 B");
    expect(screen.getByTestId("cell-payload-size-8").textContent).toBe("2.00 KB");
    expect(screen.getByTestId("cell-payload-size-9").textContent).toBe("150 KB");
    // A row with no recorded byte count falls back to "0 B"
    expect(screen.getByTestId("cell-payload-size-10").textContent).toBe("0 B");
  });

  it("cycles the sort icon and sends sort=size_desc / size_asc on header clicks", async () => {
    const listUrls: string[] = [];
    const ROWS = [
      { ...DELIVERY_ROW, id: 7, request_body_bytes: 23 },
      { ...DELIVERY_ROW, id: 8, request_body_bytes: 2048 },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/public-api/webhooks/42/deliveries") && url.includes("limit=")) {
          listUrls.push(url);
          return new Response(
            JSON.stringify({ subscription: SUBSCRIPTION, rows: ROWS, nextCursor: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    renderPage();

    const header = await screen.findByTestId("th-payload-size");

    // Unsorted: neutral up/down icon, no sort param on the initial list query
    await waitFor(() => expect(listUrls.length).toBeGreaterThan(0));
    expect(header.querySelector(".lucide-arrow-up-down")).not.toBeNull();
    expect(header.querySelector(".lucide-arrow-down")).toBeNull();
    expect(header.querySelector(".lucide-arrow-up")).toBeNull();
    expect(listUrls.every((u) => !u.includes("sort="))).toBe(true);

    // First click → descending: down arrow + sort=size_desc
    fireEvent.click(header);
    await waitFor(() => {
      expect(header.querySelector(".lucide-arrow-down")).not.toBeNull();
    });
    expect(header.querySelector(".lucide-arrow-up-down")).toBeNull();
    await waitFor(() => {
      expect(listUrls.some((u) => u.includes("sort=size_desc"))).toBe(true);
    });

    // Second click → ascending: up arrow + sort=size_asc
    fireEvent.click(header);
    await waitFor(() => {
      expect(header.querySelector(".lucide-arrow-up")).not.toBeNull();
    });
    expect(header.querySelector(".lucide-arrow-down")).toBeNull();
    await waitFor(() => {
      expect(listUrls.some((u) => u.includes("sort=size_asc"))).toBe(true);
    });

    // Third click → back to unsorted: neutral icon, latest query drops sort
    fireEvent.click(header);
    await waitFor(() => {
      expect(header.querySelector(".lucide-arrow-up-down")).not.toBeNull();
    });
    expect(header.querySelector(".lucide-arrow-up")).toBeNull();
    await waitFor(() => {
      expect(listUrls[listUrls.length - 1].includes("sort=")).toBe(false);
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
