import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  __resetScriptCacheForTests,
  buildReturnUrls,
  classifyStatus,
  createPaymentIntent,
  launchHostedCheckout,
  loadExternalScript,
  mountStripePaymentElement,
  openRazorpayCheckout,
  pollPaymentIntent,
  RAZORPAY_SCRIPT_URL,
  reconcilePaymentIntent,
  redirectToPhonePe,
  STRIPE_SCRIPT_URL,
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

/**
 * Task #872 — inline-checkout SDK loading.
 *
 * jsdom doesn't dispatch the script `load` event when we inject a
 * `<script>` tag (it can't actually fetch the URL), so we rig the test
 * to fire `load` ourselves AFTER intercepting the appended node. The
 * key invariants pinned here are:
 *
 *   1. `loadExternalScript` injects exactly one tag per src and caches
 *      the resulting promise.
 *   2. `loadExternalScript` rejects on `error` and drops the cache so a
 *      retry can succeed.
 *   3. `openRazorpayCheckout` reads `extra.razorpayOrderId` /
 *      `razorpayKeyId` / amount / currency and instantiates
 *      `window.Razorpay` with them.
 *   4. `mountStripePaymentElement` reads `extra.clientSecret` /
 *      `stripePublishableKey`, calls `Stripe(pk).elements({clientSecret})`,
 *      mounts the Element, and `handle.confirm()` calls
 *      `stripe.confirmPayment` with `redirect: "if_required"`.
 *   5. `launchHostedCheckout({onInlineMount})` fires the callback for
 *      Razorpay/Stripe and STILL returns `{kind: "inline"}`.
 */

/**
 * Replace `document.head.appendChild` so any `<script>` tag injected by
 * the helper immediately resolves with a synthetic `load` event. Returns
 * the list of injected nodes for assertions.
 */
function fakeScriptLoader(opts: { fail?: boolean } = {}): { nodes: HTMLScriptElement[] } {
  const nodes: HTMLScriptElement[] = [];
  const realAppend = document.head.appendChild.bind(document.head);
  vi.spyOn(document.head, "appendChild").mockImplementation((node: Node) => {
    const result = realAppend(node);
    if (node instanceof HTMLScriptElement) {
      nodes.push(node);
      // Defer to a microtask so the helper has a chance to attach its
      // listeners before we fire the synthetic event.
      queueMicrotask(() => {
        node.dispatchEvent(new Event(opts.fail ? "error" : "load"));
      });
    }
    return result;
  });
  return { nodes };
}

beforeEach(() => {
  __resetScriptCacheForTests();
  // Strip any global state previous tests may have left on `window`.
  delete (window as unknown as { Razorpay?: unknown }).Razorpay;
  delete (window as unknown as { Stripe?: unknown }).Stripe;
});

describe("loadExternalScript", () => {
  it("injects exactly one <script> tag per src and resolves on load", async () => {
    const { nodes } = fakeScriptLoader();
    await loadExternalScript("https://cdn.example/widget.js");
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.src).toBe("https://cdn.example/widget.js");
    expect(nodes[0]!.async).toBe(true);
  });

  it("returns the same promise on subsequent calls (no duplicate tags)", async () => {
    const { nodes } = fakeScriptLoader();
    const p1 = loadExternalScript("https://cdn.example/once.js");
    const p2 = loadExternalScript("https://cdn.example/once.js");
    expect(p1).toBe(p2);
    await Promise.all([p1, p2]);
    expect(nodes).toHaveLength(1);
  });

  it("rejects on the script's error event and clears the cache so a retry can succeed", async () => {
    const fail = fakeScriptLoader({ fail: true });
    await expect(loadExternalScript("https://cdn.example/broken.js")).rejects.toThrow(
      /Failed to load external script/,
    );
    fail.nodes.length = 0;
    vi.restoreAllMocks();
    const ok = fakeScriptLoader();
    await loadExternalScript("https://cdn.example/broken.js");
    expect(ok.nodes).toHaveLength(1);
  });
});

/**
 * Build a minimal CreateIntentResponse for a Razorpay or Stripe intent.
 * Pulled into a helper because every test below needs the same shape.
 */
function razorpayIntent(extra: Partial<CreateIntentResponse["extra"]> = {}): CreateIntentResponse {
  return {
    intentId: 123,
    gateway: "razorpay",
    gatewayOrderId: "order_R1",
    publicKeyId: "rzp_test_key",
    amount: 49900,
    currency: "INR",
    status: "created",
    extra: {
      razorpayOrderId: "order_R1",
      razorpayKeyId: "rzp_test_key",
      amount: 49900,
      currency: "INR",
      ...extra,
    },
  };
}

function stripeIntent(extra: Partial<CreateIntentResponse["extra"]> = {}): CreateIntentResponse {
  return {
    intentId: 456,
    gateway: "stripe",
    gatewayOrderId: "pi_S1",
    publicKeyId: "pk_test_key",
    amount: 2500,
    currency: "USD",
    status: "created",
    extra: {
      stripePaymentIntentId: "pi_S1",
      stripePublishableKey: "pk_test_key",
      clientSecret: "pi_S1_secret_abc",
      amount: 2500,
      currency: "USD",
      ...extra,
    },
  };
}

describe("openRazorpayCheckout", () => {
  it("loads the Razorpay SDK and instantiates window.Razorpay with order/key/amount", async () => {
    const { nodes } = fakeScriptLoader();
    const openSpy = vi.fn();
    const onSpy = vi.fn();
    const ctorSpy = vi.fn().mockImplementation(() => ({ open: openSpy, on: onSpy }));
    (window as unknown as { Razorpay: unknown }).Razorpay = ctorSpy;

    await openRazorpayCheckout(razorpayIntent(), {
      name: "Hospital A",
      description: "Bed advance",
      prefill: { name: "Anya", email: "a@x.com", contact: "+919999900000" },
      themeColor: "#0f172a",
    });

    expect(nodes[0]!.src).toBe(RAZORPAY_SCRIPT_URL);
    expect(ctorSpy).toHaveBeenCalledTimes(1);
    const passed = ctorSpy.mock.calls[0]![0] as Record<string, unknown>;
    expect(passed.key).toBe("rzp_test_key");
    expect(passed.order_id).toBe("order_R1");
    expect(passed.amount).toBe(49900);
    expect(passed.currency).toBe("INR");
    expect(passed.name).toBe("Hospital A");
    expect(passed.description).toBe("Bed advance");
    expect(passed.prefill).toEqual({ name: "Anya", email: "a@x.com", contact: "+919999900000" });
    expect((passed.theme as { color: string }).color).toBe("#0f172a");
    expect((passed.notes as { intentId: string }).intentId).toBe("123");
    expect(typeof passed.handler).toBe("function");
    expect(((passed.modal as { ondismiss: unknown }).ondismiss)).toBeTypeOf("function");
    expect(openSpy).toHaveBeenCalledTimes(1);
    // The `payment.failed` listener is attached via `.on(...)`.
    expect(onSpy).toHaveBeenCalledWith("payment.failed", expect.any(Function));
  });

  it("forwards the success/dismiss/error callbacks through to the Razorpay options", async () => {
    fakeScriptLoader();
    let capturedHandler!: (resp: unknown) => void;
    let capturedDismiss!: () => void;
    let failHandler!: (resp: { error?: unknown }) => void;
    const ctorSpy = vi.fn().mockImplementation((opts: Record<string, unknown>) => {
      capturedHandler = opts.handler as typeof capturedHandler;
      capturedDismiss = (opts.modal as { ondismiss: () => void }).ondismiss;
      return {
        open: () => undefined,
        on: (_event: string, h: typeof failHandler) => {
          failHandler = h;
        },
      };
    });
    (window as unknown as { Razorpay: unknown }).Razorpay = ctorSpy;

    const onSuccess = vi.fn();
    const onDismiss = vi.fn();
    const onError = vi.fn();
    await openRazorpayCheckout(razorpayIntent(), { onSuccess, onDismiss, onError });

    capturedHandler({
      razorpay_payment_id: "pay_X",
      razorpay_order_id: "order_R1",
      razorpay_signature: "sig",
    });
    expect(onSuccess).toHaveBeenCalledWith({
      razorpay_payment_id: "pay_X",
      razorpay_order_id: "order_R1",
      razorpay_signature: "sig",
    });

    capturedDismiss();
    expect(onDismiss).toHaveBeenCalledTimes(1);

    failHandler({ error: { code: "BAD_REQUEST_ERROR", description: "Card declined" } });
    expect(onError).toHaveBeenCalledWith({
      code: "BAD_REQUEST_ERROR",
      description: "Card declined",
    });
  });

  it("throws when the SDK loaded but window.Razorpay is missing (broken CDN)", async () => {
    fakeScriptLoader();
    // Don't set window.Razorpay — simulates a broken CDN response.
    await expect(openRazorpayCheckout(razorpayIntent())).rejects.toThrow(
      /window\.Razorpay was not defined/,
    );
  });

  it("throws when the intent is missing the order id (server-side bug guard)", async () => {
    fakeScriptLoader();
    await expect(
      openRazorpayCheckout({
        ...razorpayIntent(),
        gatewayOrderId: "",
        extra: {
          razorpayKeyId: "rzp_test_key",
          amount: 100,
          currency: "INR",
        },
      }),
    ).rejects.toThrow(/razorpayOrderId is missing/);
  });

  it("refuses to launch a non-Razorpay intent (caller bug guard)", async () => {
    await expect(
      openRazorpayCheckout({ ...razorpayIntent(), gateway: "stripe" }),
    ).rejects.toThrow(/expected "razorpay"/);
  });
});

describe("mountStripePaymentElement", () => {
  /**
   * Build a fake Stripe.js shape: `Stripe(pk)` returns an instance with
   * `.elements({clientSecret})` → factory with `.create('payment')` →
   * Element with `.mount(el)`. `confirmPayment` is a jest spy by default.
   */
  function installFakeStripe() {
    const elementMount = vi.fn();
    const elementUnmount = vi.fn();
    const elementCreate = vi.fn().mockReturnValue({
      mount: elementMount,
      unmount: elementUnmount,
    });
    const elementsFactory = vi.fn().mockReturnValue({ create: elementCreate });
    const confirmPayment = vi
      .fn()
      .mockResolvedValue({ paymentIntent: { status: "succeeded" } });
    const stripeFactory = vi.fn().mockImplementation((_pk: string) => ({
      elements: elementsFactory,
      confirmPayment,
    }));
    (window as unknown as { Stripe: unknown }).Stripe = stripeFactory;
    return { stripeFactory, elementsFactory, elementCreate, elementMount, elementUnmount, confirmPayment };
  }

  it("loads Stripe.js, builds Elements with the clientSecret, and mounts a payment Element", async () => {
    const { nodes } = fakeScriptLoader();
    const fake = installFakeStripe();
    const container = document.createElement("div");
    document.body.appendChild(container);

    const handle = await mountStripePaymentElement(stripeIntent(), { container });

    expect(nodes[0]!.src).toBe(STRIPE_SCRIPT_URL);
    expect(fake.stripeFactory).toHaveBeenCalledWith("pk_test_key");
    expect(fake.elementsFactory).toHaveBeenCalledWith({
      clientSecret: "pi_S1_secret_abc",
      appearance: undefined,
    });
    expect(fake.elementCreate).toHaveBeenCalledWith("payment");
    expect(fake.elementMount).toHaveBeenCalledWith(container);

    // confirm() forwards the elements + the redirect:if_required option.
    await handle.confirm();
    expect(fake.confirmPayment).toHaveBeenCalledTimes(1);
    const arg = fake.confirmPayment.mock.calls[0]![0];
    expect(arg.redirect).toBe("if_required");
    expect(arg.elements).toBeDefined();

    // unmount() tears the Element down.
    handle.unmount();
    expect(fake.elementUnmount).toHaveBeenCalledTimes(1);
  });

  it("forwards `appearance` overrides to elements()", async () => {
    fakeScriptLoader();
    const fake = installFakeStripe();
    const container = document.createElement("div");
    await mountStripePaymentElement(stripeIntent(), {
      container,
      appearance: { theme: "night" },
    });
    expect(fake.elementsFactory).toHaveBeenCalledWith({
      clientSecret: "pi_S1_secret_abc",
      appearance: { theme: "night" },
    });
  });

  it("rejects confirm() when Stripe surfaces an error (declined card, validation, …)", async () => {
    fakeScriptLoader();
    const fake = installFakeStripe();
    fake.confirmPayment.mockResolvedValueOnce({
      error: { message: "Your card was declined.", type: "card_error" },
    });
    const handle = await mountStripePaymentElement(stripeIntent(), {
      container: document.createElement("div"),
    });
    await expect(handle.confirm()).rejects.toThrow(/Your card was declined/);
  });

  it("rejects confirm() if Stripe returns an unexpected non-success status", async () => {
    fakeScriptLoader();
    const fake = installFakeStripe();
    fake.confirmPayment.mockResolvedValueOnce({
      paymentIntent: { status: "requires_action" },
    });
    const handle = await mountStripePaymentElement(stripeIntent(), {
      container: document.createElement("div"),
    });
    await expect(handle.confirm()).rejects.toThrow(/non-success status "requires_action"/);
  });

  it("throws when the SDK loaded but window.Stripe is missing (broken CDN)", async () => {
    fakeScriptLoader();
    // Don't set window.Stripe.
    await expect(
      mountStripePaymentElement(stripeIntent(), { container: document.createElement("div") }),
    ).rejects.toThrow(/window\.Stripe was not defined/);
  });

  it("throws when the intent is missing clientSecret (server-side bug guard)", async () => {
    fakeScriptLoader();
    installFakeStripe();
    await expect(
      mountStripePaymentElement(
        {
          ...stripeIntent(),
          extra: { stripePublishableKey: "pk_test_key" },
        },
        { container: document.createElement("div") },
      ),
    ).rejects.toThrow(/clientSecret is missing/);
  });

  it("refuses to launch a non-Stripe intent (caller bug guard)", async () => {
    await expect(
      mountStripePaymentElement(
        { ...stripeIntent(), gateway: "razorpay" },
        { container: document.createElement("div") },
      ),
    ).rejects.toThrow(/expected "stripe"/);
  });
});

describe("launchHostedCheckout — inline-mount callback", () => {
  it("fires onInlineMount for Razorpay and still returns {kind: 'inline'}", () => {
    const onInlineMount = vi.fn();
    const intent = razorpayIntent();
    const out = launchHostedCheckout(intent, { onInlineMount });
    expect(out).toEqual({ kind: "inline" });
    expect(onInlineMount).toHaveBeenCalledWith(intent);
  });

  it("fires onInlineMount for Stripe and still returns {kind: 'inline'}", () => {
    const onInlineMount = vi.fn();
    const intent = stripeIntent();
    const out = launchHostedCheckout(intent, { onInlineMount });
    expect(out).toEqual({ kind: "inline" });
    expect(onInlineMount).toHaveBeenCalledWith(intent);
  });

  it("does NOT fire onInlineMount for redirected gateways (PayU/PhonePe)", () => {
    vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => undefined);
    const onInlineMount = vi.fn();
    launchHostedCheckout(
      {
        intentId: 1,
        gateway: "payu",
        gatewayOrderId: "g",
        publicKeyId: "k",
        amount: 100,
        currency: "INR",
        status: "created",
        extra: { checkoutUrl: "https://payu.test", formFields: { key: "K" } },
      },
      { onInlineMount },
    );
    expect(onInlineMount).not.toHaveBeenCalled();
  });
});
