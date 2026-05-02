import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  buildReturnUrls,
  classifyStatus,
  createPaymentIntent,
  launchHostedCheckout,
  pollPaymentIntent,
  reconcilePaymentIntent,
  redirectToPhonePe,
  submitPayuForm,
  type CreateIntentResponse,
} from "../payment-checkout";

/**
 * Task #860 contract tests.
 *
 * The patient-facing checkout helpers are pure DOM/window plumbing — no
 * React — so jsdom is enough. We pin three behaviours that downstream
 * code (PaymentReturn page, IpdAdvanceDeposits Pay dialog) depends on:
 *
 *   1. PayU launch builds a hidden form and POSTs to `extra.checkoutUrl`
 *      with every key in `extra.formFields` rendered as a hidden input.
 *   2. PhonePe launch performs a top-level navigation to
 *      `extra.redirectUrl`.
 *   3. `pollPaymentIntent` keeps fetching `/api/payments/intents/:id`
 *      until the status enters the terminal set, with onUpdate firing
 *      each tick.
 */

beforeEach(() => {
  document.body.innerHTML = "";
  window.localStorage.clear();
  window.localStorage.setItem("hims_access_token", "test-token");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("buildReturnUrls", () => {
  it("returns absolute success/failure URLs without intent id (server stamps it)", () => {
    const urls = buildReturnUrls({ origin: "https://hospital.example", basePath: "/" });
    expect(urls.successUrl).toBe("https://hospital.example/payments/return/success");
    expect(urls.failureUrl).toBe("https://hospital.example/payments/return/failure");
  });

  it("strips a trailing slash from basePath so URLs aren't doubled", () => {
    const urls = buildReturnUrls({ origin: "https://x", basePath: "/clinic/" });
    expect(urls.successUrl).toBe("https://x/clinic/payments/return/success");
  });
});

describe("submitPayuForm", () => {
  it("appends a POST form with one hidden input per field, and submits it", () => {
    // jsdom HTMLFormElement.submit() throws "not implemented" by default,
    // so we shadow it. The point of the test is that the form was
    // populated correctly and submit() was called — not that jsdom
    // navigates.
    const submitSpy = vi
      .spyOn(HTMLFormElement.prototype, "submit")
      .mockImplementation(() => undefined);

    const form = submitPayuForm("https://payu.example/_payment", {
      key: "MERCHANT_KEY",
      txnid: "txn-1",
      amount: "499.00",
      hash: "abc123",
    });

    expect(form.method.toLowerCase()).toBe("post");
    expect(form.action).toBe("https://payu.example/_payment");
    expect(form.target).toBe("_self");

    const inputs = Array.from(form.querySelectorAll("input"));
    expect(inputs).toHaveLength(4);
    const byName = Object.fromEntries(inputs.map((i) => [i.name, i.value]));
    expect(byName).toEqual({
      key: "MERCHANT_KEY",
      txnid: "txn-1",
      amount: "499.00",
      hash: "abc123",
    });
    expect(inputs.every((i) => i.type === "hidden")).toBe(true);

    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(document.body.contains(form)).toBe(true);
  });

  it("rejects an empty checkout URL — the gateway would silently drop it", () => {
    expect(() => submitPayuForm("", { a: "b" })).toThrow(/checkoutUrl is empty/);
  });
});

describe("redirectToPhonePe", () => {
  it("calls window.location.assign for the default GET method", () => {
    const assignSpy = vi.fn();
    // window.location is read-only in jsdom; redefine it for the test.
    const origLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...origLocation, assign: assignSpy, origin: origLocation.origin },
    });
    try {
      redirectToPhonePe("https://phonepe.example/pay/123");
      expect(assignSpy).toHaveBeenCalledWith("https://phonepe.example/pay/123");
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: origLocation });
    }
  });

  it("falls back to a hidden form POST when the gateway specifies POST", () => {
    const submitSpy = vi
      .spyOn(HTMLFormElement.prototype, "submit")
      .mockImplementation(() => undefined);
    redirectToPhonePe("https://phonepe.example/pay/abc", { method: "POST" });
    expect(submitSpy).toHaveBeenCalledTimes(1);
    const form = document.body.querySelector("form")!;
    expect(form.method.toLowerCase()).toBe("post");
    expect(form.action).toBe("https://phonepe.example/pay/abc");
  });
});

describe("launchHostedCheckout", () => {
  it("PayU: pulls checkoutUrl + formFields out of `extra` and submits", () => {
    const submitSpy = vi
      .spyOn(HTMLFormElement.prototype, "submit")
      .mockImplementation(() => undefined);

    const intent: CreateIntentResponse = {
      intentId: 7,
      gateway: "payu",
      gatewayOrderId: "txn-7",
      publicKeyId: "MK",
      amount: 49900,
      currency: "INR",
      status: "created",
      extra: {
        checkoutUrl: "https://payu.test/_payment",
        formFields: { key: "MK", txnid: "txn-7", hash: "h", amount: "499.00" },
      },
    };

    const out = launchHostedCheckout(intent);
    expect(out).toEqual({ kind: "redirected" });
    expect(submitSpy).toHaveBeenCalledTimes(1);
    const form = document.body.querySelector("form")!;
    expect(form.action).toBe("https://payu.test/_payment");
    expect(form.querySelector('input[name="hash"]')?.getAttribute("value")).toBe("h");
  });

  it("PhonePe: navigates to extra.redirectUrl", () => {
    const assignSpy = vi.fn();
    const origLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...origLocation, assign: assignSpy, origin: origLocation.origin },
    });
    try {
      const intent: CreateIntentResponse = {
        intentId: 9,
        gateway: "phonepe",
        gatewayOrderId: "ppx-9",
        publicKeyId: "MID",
        amount: 49900,
        currency: "INR",
        status: "created",
        extra: { redirectUrl: "https://phonepe.test/pay/9", redirectMethod: "GET" },
      };
      const out = launchHostedCheckout(intent);
      expect(out).toEqual({ kind: "redirected" });
      expect(assignSpy).toHaveBeenCalledWith("https://phonepe.test/pay/9");
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: origLocation });
    }
  });

  it("razorpay/stripe: returns inline so the caller renders its own UI", () => {
    expect(
      launchHostedCheckout({
        intentId: 1,
        gateway: "razorpay",
        gatewayOrderId: "o",
        publicKeyId: "k",
        amount: 100,
        currency: "INR",
        status: "created",
      }),
    ).toEqual({ kind: "inline" });
    expect(
      launchHostedCheckout({
        intentId: 2,
        gateway: "stripe",
        gatewayOrderId: "o",
        publicKeyId: "k",
        amount: 100,
        currency: "USD",
        status: "created",
      }),
    ).toEqual({ kind: "inline" });
  });
});

describe("createPaymentIntent", () => {
  it("POSTs to /api/payments/intents with computed return URLs and bearer auth", async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          intentId: 42,
          gateway: "payu",
          gatewayOrderId: "g",
          publicKeyId: "k",
          amount: 49900,
          currency: "INR",
          status: "created",
          extra: {},
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const result = await createPaymentIntent({
      amount: 49900,
      currency: "INR",
      patientId: 11,
      description: "advance",
    });

    expect(result.intentId).toBe(42);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toContain("/api/payments/intents");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.amount).toBe(49900);
    expect(body.metadata.successUrl).toMatch(/\/payments\/return\/success$/);
    expect(body.metadata.failureUrl).toMatch(/\/payments\/return\/failure$/);
    // PhonePe browser return is the same success URL — the adapter uses
    // metadata.redirectUrl, and we let the polled status decide outcome.
    expect(body.metadata.redirectUrl).toMatch(/\/payments\/return\/success$/);
    // CRITICAL: callbackUrl is a server-to-server URL for PhonePe and
    // must NOT be set by the client. The server overrides it with the
    // canonical /api/payments/webhooks/phonepe endpoint.
    expect(body.metadata.callbackUrl).toBeUndefined();

    // authFetch normalises headers into a Headers instance before
    // dispatching the underlying fetch.
    const headers = (init as RequestInit).headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer test-token");
  });

  it("throws a descriptive error for non-2xx responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "no gateway configured" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    await expect(createPaymentIntent({ amount: 100 })).rejects.toThrow(
      /no gateway configured/,
    );
  });
});

describe("pollPaymentIntent", () => {
  it("returns immediately when the first poll already shows a terminal status", async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          intent: { id: 1, status: "succeeded", amount: 100, currency: "INR", gateway: "payu", gatewayOrderId: "g" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const updates: string[] = [];
    const snap = await pollPaymentIntent(1, {
      intervalMs: 5,
      onUpdate: (s) => updates.push(s.status),
    });
    expect(snap.status).toBe("succeeded");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(updates).toEqual(["succeeded"]);
  });

  it("keeps polling while pending, then stops on a terminal tick", async () => {
    const sequence = ["created", "processing", "failed"];
    let i = 0;
    const fetchSpy = vi.fn(async () => {
      const status = sequence[Math.min(i, sequence.length - 1)]!;
      i += 1;
      return new Response(
        JSON.stringify({
          intent: { id: 2, status, amount: 100, currency: "INR", gateway: "phonepe", gatewayOrderId: "g" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchSpy);

    const seen: string[] = [];
    const snap = await pollPaymentIntent(2, {
      intervalMs: 1,
      timeoutMs: 5_000,
      onUpdate: (s) => seen.push(s.status),
    });
    expect(snap.status).toBe("failed");
    expect(seen).toEqual(["created", "processing", "failed"]);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("aborts mid-flight when the signal fires", async () => {
    // Always-pending response — without the abort, this would loop until
    // the deadline.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            intent: { id: 3, status: "processing", amount: 100, currency: "INR", gateway: "payu", gatewayOrderId: "g" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const ctl = new AbortController();
    const p = pollPaymentIntent(3, { intervalMs: 50, timeoutMs: 5_000, signal: ctl.signal });
    setTimeout(() => ctl.abort(), 20);
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });

  it("surfaces 404 with a clear message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "Not found" }), { status: 404 }),
      ),
    );
    await expect(pollPaymentIntent(99, { intervalMs: 1 })).rejects.toThrow(
      /not found/i,
    );
  });

  it("calls reconcile when the deadline elapses and returns the reconciled snapshot", async () => {
    // Task #873: instead of throwing on deadline, pollPaymentIntent
    // POSTs to /reconcile once and returns whatever that gives back.
    // Here the gateway's reconcile flips the intent to succeeded.
    const calls: Array<{ url: string; method: string }> = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method });
      if (method === "POST" && url.endsWith("/reconcile")) {
        return new Response(
          JSON.stringify({
            intent: {
              id: 7, status: "succeeded", amount: 100, currency: "INR",
              gateway: "payu", gatewayOrderId: "g7",
            },
            transactions: [], refunds: [],
            reconcile: { outcome: "succeeded", message: "ok" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          intent: {
            id: 7, status: "requires_action", amount: 100, currency: "INR",
            gateway: "payu", gatewayOrderId: "g7",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchSpy);

    // Tiny deadline + interval so the loop exits to reconcile fast.
    const snap = await pollPaymentIntent(7, { intervalMs: 5, timeoutMs: 12 });
    expect(snap.status).toBe("succeeded");
    // At least one GET poll, then exactly one POST reconcile.
    const reconcileCalls = calls.filter(
      (c) => c.method === "POST" && c.url.endsWith("/reconcile"),
    );
    expect(reconcileCalls).toHaveLength(1);
  });

  it("returns the still-pending snapshot if reconcile also reports pending", async () => {
    // Patient-facing: gateway hasn't resolved yet. We still want a
    // snapshot back (so the UI can render the still-pending card)
    // rather than a thrown error.
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      const body = {
        intent: {
          id: 8, status: "requires_action", amount: 100, currency: "INR",
          gateway: "phonepe", gatewayOrderId: "g8",
        },
      };
      if (method === "POST" && url.endsWith("/reconcile")) {
        return new Response(
          JSON.stringify({
            ...body,
            transactions: [], refunds: [],
            reconcile: { outcome: "pending", message: "Still pending" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(body), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const snap = await pollPaymentIntent(8, { intervalMs: 5, timeoutMs: 12 });
    // Status remains non-terminal — UI uses classifyStatus → "pending"
    // and renders the retry surface.
    expect(snap.status).toBe("requires_action");
    expect(classifyStatus(snap.status)).toBe("pending");
  });

  it("falls back to the last polled snapshot if reconcile errors", async () => {
    // Server-side reconcile may throw 502 if the gateway is hard down.
    // We swallow the error and return the last-polled snapshot rather
    // than regressing to a generic error UI.
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.endsWith("/reconcile")) {
        return new Response(
          JSON.stringify({ error: "gateway timeout", code: "RECONCILE_FAILED" }),
          { status: 502 },
        );
      }
      return new Response(
        JSON.stringify({
          intent: {
            id: 9, status: "requires_action", amount: 100, currency: "INR",
            gateway: "payu", gatewayOrderId: "g9",
          },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchSpy);

    const snap = await pollPaymentIntent(9, { intervalMs: 5, timeoutMs: 12 });
    expect(snap.status).toBe("requires_action");
  });
});

describe("reconcilePaymentIntent", () => {
  it("POSTs to /api/payments/intents/:id/reconcile with auth header", async () => {
    let captured: { url: string; init: RequestInit | undefined } | null = null;
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      captured = { url: typeof input === "string" ? input : input.toString(), init };
      return new Response(
        JSON.stringify({
          intent: {
            id: 11, status: "succeeded", amount: 100, currency: "INR",
            gateway: "phonepe", gatewayOrderId: "g11",
          },
          transactions: [], refunds: [],
          reconcile: { outcome: "succeeded", message: "ok" },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchSpy);
    const snap = await reconcilePaymentIntent(11);
    expect(snap.status).toBe("succeeded");
    expect(captured!.url).toMatch(/\/api\/payments\/intents\/11\/reconcile$/);
    expect((captured!.init?.method ?? "GET").toUpperCase()).toBe("POST");
    // authFetch merges its computed Authorization header into a Headers
    // instance — read it via Headers.get() rather than dotted property.
    const headers = captured!.init?.headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer test-token");
  });

  it("throws a friendly error on non-2xx", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "boom" }), { status: 502 }),
      ),
    );
    await expect(reconcilePaymentIntent(12)).rejects.toThrow(/boom/);
  });
});

describe("classifyStatus", () => {
  it("buckets statuses into pending / succeeded / failed", () => {
    expect(classifyStatus("succeeded")).toBe("succeeded");
    expect(classifyStatus("captured")).toBe("succeeded");
    expect(classifyStatus("failed")).toBe("failed");
    expect(classifyStatus("cancelled")).toBe("failed");
    expect(classifyStatus("expired")).toBe("failed");
    expect(classifyStatus("created")).toBe("pending");
    expect(classifyStatus("processing")).toBe("pending");
  });
});
