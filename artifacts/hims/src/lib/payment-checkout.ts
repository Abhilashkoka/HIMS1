/**
 * Patient-facing payment checkout helpers.
 *
 * The server's `POST /api/payments/intents` endpoint is gateway-agnostic:
 * it returns `{ gateway, checkoutUrl, publicKeyId, extra, ... }` and lets
 * the browser handle the gateway-specific UX. Each gateway needs a
 * different launch:
 *
 *   - Razorpay → inline checkout SDK (window.Razorpay) — modal opened
 *                in-page via {@link openRazorpayCheckout}; webhook on the
 *                server captures `payment.captured` and updates the intent.
 *   - Stripe   → Payment Element mounted into a caller-provided container
 *                via {@link mountStripePaymentElement}; the returned handle
 *                exposes `confirm()` so the dialog can wire it to its own
 *                "Pay" button. Webhook ingests `payment_intent.succeeded`.
 *   - PayU     → POST a hidden HTML <form> to PayU's hosted checkout, with
 *                signed `extra.formFields`.
 *   - PhonePe  → redirect the browser to `extra.redirectUrl` returned by
 *                the adapter's pay-API call.
 *
 * The `surl`/`furl` (PayU) and `redirectUrl`/`callbackUrl` (PhonePe)
 * metadata is built by the caller via {@link buildReturnUrls} so that the
 * server can stamp them into the order. Both gateways drop the user back
 * on `/payments/return/success` or `/payments/return/failure` with the
 * intent id in the query string, where {@link pollPaymentIntent} polls
 * `/api/payments/intents/:id` until the intent reaches a terminal state.
 *
 * NOTE: this module deliberately does NO React-specific work — it's pure
 * DOM/window manipulation so it can be unit-tested with jsdom without
 * pulling in component frameworks. Razorpay's modal and Stripe's Payment
 * Element are both rendered by their own SDKs into a DOM container; React
 * is only ever the *caller* that supplies that container ref.
 */

import { authFetch } from "./authFetch";

export type PaymentGateway = "razorpay" | "stripe" | "payu" | "phonepe";

/**
 * Shape of the response from `POST /api/payments/intents`. Mirrors the
 * server-side route handler in `artifacts/api-server/src/routes/payments.ts`.
 * We keep `extra` loosely typed because it's gateway-specific — the launch
 * helpers below narrow it on demand.
 */
export interface CreateIntentResponse {
  intentId: number;
  gateway: PaymentGateway;
  gatewayOrderId: string;
  publicKeyId: string;
  checkoutUrl?: string;
  amount: number;
  currency: string;
  status: string;
  extra?: Record<string, unknown>;
}

export interface PaymentIntentSnapshot {
  id: number;
  status: string;
  amount: string | number;
  currency: string;
  gateway: PaymentGateway;
  gatewayOrderId: string | null;
  failureReason?: string | null;
}

export interface CreateIntentInput {
  amount: number;                     // integer minor units
  currency?: string;                  // defaults to "INR" server-side
  patientId?: number;
  description?: string;
  patient?: { id?: number; name?: string; email?: string; phone?: string };
  linkedEntity?: { type: string; id: number };
  metadata?: Record<string, unknown>;
  preferredGateway?: PaymentGateway;
}

const PAYMENTS_BASE = "/api/payments";

function authHeaders(): Record<string, string> {
  const token =
    typeof window !== "undefined"
      ? window.localStorage.getItem("hims_access_token") || ""
      : "";
  return { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
}

/**
 * Build absolute success/failure URLs the gateway should redirect the
 * browser back to after hosted checkout. PayU calls them `surl`/`furl`,
 * PhonePe collapses them into a single `redirectUrl` (always success
 * path — PhonePe relays the actual outcome via the polled intent
 * status).
 *
 * The URL is absolute (origin + path) because PayU and PhonePe will not
 * follow a relative redirect — they refuse to start checkout if the URL
 * doesn't carry a hostname.
 *
 * The intent id is appended server-side once the row has been inserted
 * (see `stampIntentIdIntoReturnUrls` in `payments/service.ts`), so we
 * leave it off here.
 */
export function buildReturnUrls(opts?: { origin?: string; basePath?: string }): {
  successUrl: string;
  failureUrl: string;
} {
  const origin =
    opts?.origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  const basePath = (opts?.basePath ?? "/").replace(/\/$/, "");
  return {
    successUrl: `${origin}${basePath}/payments/return/success`,
    failureUrl: `${origin}${basePath}/payments/return/failure`,
  };
}

/**
 * Create a payment intent on the server. Convenience wrapper around the
 * REST endpoint so callers don't have to repeat auth header / JSON
 * boilerplate. Throws on non-2xx.
 */
export async function createPaymentIntent(input: CreateIntentInput): Promise<CreateIntentResponse> {
  // Pre-populate the well-known *browser-return* URLs so the server can
  // stamp the intent id into them and pass them through to the gateway.
  // PayU's adapter reads `metadata.successUrl`/`metadata.failureUrl`,
  // PhonePe reads `metadata.redirectUrl` to bring the user back to this
  // origin. Razorpay/Stripe ignore them (their inline checkouts don't
  // redirect).
  //
  // We deliberately do NOT set `callbackUrl` here. PhonePe's `callbackUrl`
  // is a server-to-server callback (S2S, used to deliver transaction
  // status), not a browser redirect — pointing it at a frontend route
  // would silently break webhook ingestion. The server fills it in with
  // the canonical `/api/payments/webhooks/phonepe` URL based on its own
  // public origin.
  const urls = buildReturnUrls();
  const metadata = {
    ...input.metadata,
    successUrl: urls.successUrl,
    failureUrl: urls.failureUrl,
    redirectUrl: urls.successUrl,
  };

  const res = await authFetch(`${PAYMENTS_BASE}/intents`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      amount: input.amount,
      currency: input.currency ?? "INR",
      patientId: input.patientId,
      description: input.description,
      patient: input.patient,
      linkedEntity: input.linkedEntity,
      metadata,
      gateway: input.preferredGateway,
    }),
  });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new Error(j.error || `Failed to create payment intent (HTTP ${res.status})`);
  }
  return (await res.json()) as CreateIntentResponse;
}

/**
 * Build and submit a hidden HTML form that POSTs to PayU's hosted-checkout
 * endpoint. PayU does NOT have a JS SDK for the standard "PayU India" flow
 * — the integration is documented as a server-built form whose hash field
 * is signed with the merchant salt. Our PayU adapter has already computed
 * that hash, so the browser only has to render the fields and submit.
 *
 * We append the form to `document.body` rather than using a detached node
 * so that PayU's CSP doesn't refuse the navigation, and we use
 * `submitter.click()` rather than `form.submit()` so the browser fires
 * `submit` events listeners can observe in tests.
 */
export function submitPayuForm(checkoutUrl: string, formFields: Record<string, string>): HTMLFormElement {
  if (typeof document === "undefined") {
    throw new Error("submitPayuForm requires a DOM (window.document is unavailable).");
  }
  if (!checkoutUrl) throw new Error("submitPayuForm: checkoutUrl is empty.");
  const form = document.createElement("form");
  form.method = "POST";
  form.action = checkoutUrl;
  // PayU's hosted page is at a different origin; we want a top-level
  // navigation, not an iframe submission.
  form.target = "_self";
  // No-acceptCharset → browsers default to the page encoding; PayU expects
  // UTF-8 hashes, which jsdom + every modern browser provide. Set it
  // explicitly so older browsers don't transcode and corrupt the hash.
  form.acceptCharset = "UTF-8";

  for (const [k, v] of Object.entries(formFields)) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = k;
    input.value = v ?? "";
    form.appendChild(input);
  }

  // Append + submit. We keep the form attached so a redirect that ends up
  // back on the same page (rare but possible) finds an intact DOM.
  document.body.appendChild(form);
  form.submit();
  return form;
}

/**
 * PhonePe's hosted Pay Page is reached via a one-shot URL the server's
 * `phonepeAdapter.createOrder` returns in `extra.redirectUrl`. We do a
 * top-level navigation rather than `window.open` so the browser's
 * back-button stays useful and the success/failure redirect lands in the
 * same tab the user already has open.
 *
 * The `redirectMethod` field PhonePe sends is almost always "GET", but
 * the spec permits "POST" — in that case we forward via a short hidden
 * form, mirroring {@link submitPayuForm}.
 */
export function redirectToPhonePe(redirectUrl: string, opts?: { method?: string }): void {
  if (!redirectUrl) throw new Error("redirectToPhonePe: redirectUrl is empty.");
  const method = (opts?.method ?? "GET").toUpperCase();
  if (method === "POST") {
    // Empty body — PhonePe's POST redirect carries no parameters; the
    // session id is encoded into the URL itself. The form is just to
    // honour the documented HTTP verb.
    submitPayuForm(redirectUrl, {});
    return;
  }
  if (typeof window === "undefined") {
    throw new Error("redirectToPhonePe requires window (no DOM available).");
  }
  window.location.assign(redirectUrl);
}

export interface LaunchHostedCheckoutOptions {
  /**
   * Fired synchronously when the gateway is Razorpay or Stripe — i.e. the
   * caller has to mount an inline widget. The callback receives the same
   * intent that was passed in so it can pull the gateway-specific fields
   * out of `intent.extra` (clientSecret, razorpayOrderId, …) without
   * re-creating the order.
   *
   * The callback runs synchronously so the caller can open a sub-dialog
   * or trigger a state update on the same tick — this keeps the UX feel
   * consistent with the redirected flows where the navigation also
   * happens synchronously.
   */
  onInlineMount?: (intent: CreateIntentResponse) => void;
}

/**
 * Single entry point that branches on the gateway in the intent and
 * launches the right hosted-checkout flow.
 *
 * Returns a discriminator so the caller can decide what to render after
 * the launch (e.g. a "Redirecting…" placeholder while the browser
 * navigates away, or a sub-dialog for the Razorpay/Stripe inline widget).
 *
 * For Razorpay/Stripe — gateways with no top-level navigation — the
 * caller can pass {@link LaunchHostedCheckoutOptions.onInlineMount} to be
 * notified that it now needs to mount the SDK (via
 * {@link openRazorpayCheckout} or {@link mountStripePaymentElement}).
 * Returning `{ kind: "inline" }` gives the same signal back to callers
 * that prefer to branch on the gateway themselves.
 */
export function launchHostedCheckout(
  intent: CreateIntentResponse,
  opts: LaunchHostedCheckoutOptions = {},
): { kind: "redirected" | "inline" } {
  switch (intent.gateway) {
    case "payu": {
      const ff = (intent.extra?.formFields as Record<string, string> | undefined) ?? {};
      const url = (intent.extra?.checkoutUrl as string | undefined) ?? intent.checkoutUrl ?? "";
      submitPayuForm(url, ff);
      return { kind: "redirected" };
    }
    case "phonepe": {
      const url =
        (intent.extra?.redirectUrl as string | undefined) ??
        intent.checkoutUrl ??
        "";
      const method = (intent.extra?.redirectMethod as string | undefined) ?? "GET";
      redirectToPhonePe(url, { method });
      return { kind: "redirected" };
    }
    case "razorpay":
    case "stripe":
      // The Razorpay SDK and Stripe Payment Element each need React state
      // and a DOM container; the caller wires those up. Fire the
      // onInlineMount callback so the dialog can transition into its
      // gateway-specific UI on the same tick the click handler runs.
      opts.onInlineMount?.(intent);
      return { kind: "inline" };
    default:
      throw new Error(`launchHostedCheckout: unsupported gateway "${(intent as { gateway: string }).gateway}"`);
  }
}

/**
 * Cache of in-flight script loads, keyed by URL, so concurrent callers
 * (e.g. a user mashing the Pay button) don't end up with duplicate
 * `<script>` tags racing each other to attach `window.Razorpay`/
 * `window.Stripe`. The promise resolves once the script's `load` event
 * fires; if a previous load failed we drop the entry so the next caller
 * can retry.
 */
const scriptCache = new Map<string, Promise<void>>();

/**
 * Lazily inject a `<script src=…>` into the document head and resolve
 * once it has loaded. Idempotent — calling twice for the same URL
 * returns the same promise instead of re-fetching.
 *
 * Exported for tests; production code should call the gateway-specific
 * helpers below.
 */
export function loadExternalScript(src: string): Promise<void> {
  if (typeof document === "undefined") {
    return Promise.reject(new Error("loadExternalScript requires a DOM (document is unavailable)."));
  }
  const existing = scriptCache.get(src);
  if (existing) return existing;
  const promise = new Promise<void>((resolve, reject) => {
    // If a script with the same src already exists in the DOM (server-rendered
    // or injected by another module), trust it and resolve immediately.
    const prior = document.querySelector(`script[src="${src}"]`);
    if (prior && prior.getAttribute("data-loaded") === "true") {
      resolve();
      return;
    }
    const tag = document.createElement("script");
    tag.src = src;
    tag.async = true;
    tag.addEventListener(
      "load",
      () => {
        tag.setAttribute("data-loaded", "true");
        resolve();
      },
      { once: true },
    );
    tag.addEventListener(
      "error",
      () => {
        // Drop from cache so a retry can re-inject.
        scriptCache.delete(src);
        tag.remove();
        reject(new Error(`Failed to load external script: ${src}`));
      },
      { once: true },
    );
    document.head.appendChild(tag);
  });
  scriptCache.set(src, promise);
  return promise;
}

/**
 * Test-only: clear the script-load cache so `loadExternalScript` will
 * re-inject a tag on the next call. Production code never needs this.
 */
export function __resetScriptCacheForTests(): void {
  scriptCache.clear();
}

/** Razorpay Checkout SDK URL. Versioned `v1` is the only supported channel. */
export const RAZORPAY_SCRIPT_URL = "https://checkout.razorpay.com/v1/checkout.js";
/** Stripe.js loader URL — the SDK fingerprints the page so we MUST use this exact path. */
export const STRIPE_SCRIPT_URL = "https://js.stripe.com/v3/";

/**
 * Subset of the Razorpay handler-success payload we care about. Razorpay
 * also sends a `razorpay_signature` field; we forward it but never trust
 * it client-side — the webhook re-verifies the HMAC on the server before
 * marking the intent succeeded.
 */
export interface RazorpaySuccessPayload {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

export interface RazorpayLaunchOptions {
  /** Hospital/branch name shown in the modal header. Defaults to "Payment". */
  name?: string;
  /** Free-text description shown to the patient (e.g. "Bed advance — Room 304"). */
  description?: string;
  /** Pre-fill the contact form so the patient doesn't have to retype. */
  prefill?: { name?: string; email?: string; contact?: string };
  /** Razorpay-themed accent colour (hex), defaults to a neutral blue. */
  themeColor?: string;
  /**
   * Fired when Razorpay's modal reports a successful capture. The webhook
   * is the source of truth — callers should still poll the intent — but
   * this fires *before* the network webhook arrives, giving the UI a
   * chance to flip to "Confirming…" instead of leaving the user staring
   * at a closed modal.
   */
  onSuccess?: (payload: RazorpaySuccessPayload) => void;
  /** Fired when the patient closes the modal without paying. */
  onDismiss?: () => void;
  /**
   * Fired when Razorpay's `payment.failed` event fires inside the modal.
   * Payload mirrors Razorpay's `response.error.*` shape.
   */
  onError?: (err: { code?: string; description?: string; reason?: string }) => void;
}

/**
 * Minimal type for the constructor that Razorpay attaches to `window`.
 * We deliberately keep this narrow — we only call the methods we use.
 */
interface RazorpayWindowApi {
  new (options: Record<string, unknown>): {
    open: () => void;
    on: (event: string, handler: (resp: { error?: { code?: string; description?: string; reason?: string } }) => void) => void;
  };
}

/**
 * Open the Razorpay Checkout modal for the given intent.
 *
 * Pulls `razorpayOrderId`, `razorpayKeyId`, `amount` and `currency` out
 * of `intent.extra` (populated by `razorpayAdapter.createOrder` on the
 * server) and hands them to `new window.Razorpay({...}).open()`.
 *
 * The handler/dismiss callbacks are wired into Razorpay's options so the
 * caller doesn't have to manage event listeners directly.
 */
export async function openRazorpayCheckout(
  intent: CreateIntentResponse,
  opts: RazorpayLaunchOptions = {},
): Promise<void> {
  if (intent.gateway !== "razorpay") {
    throw new Error(`openRazorpayCheckout: intent gateway is "${intent.gateway}", expected "razorpay".`);
  }
  const orderId =
    (intent.extra?.razorpayOrderId as string | undefined) ?? intent.gatewayOrderId;
  const keyId =
    (intent.extra?.razorpayKeyId as string | undefined) ?? intent.publicKeyId;
  const amount =
    (intent.extra?.amount as number | undefined) ??
    (typeof intent.amount === "number" ? intent.amount : Number(intent.amount));
  const currency =
    (intent.extra?.currency as string | undefined) ?? intent.currency ?? "INR";

  if (!orderId) throw new Error("openRazorpayCheckout: razorpayOrderId is missing from intent.extra.");
  if (!keyId) throw new Error("openRazorpayCheckout: razorpayKeyId is missing from intent.extra.");

  await loadExternalScript(RAZORPAY_SCRIPT_URL);
  const RazorpayCtor = (window as unknown as { Razorpay?: RazorpayWindowApi }).Razorpay;
  if (!RazorpayCtor) {
    throw new Error("openRazorpayCheckout: window.Razorpay was not defined after the SDK loaded.");
  }

  const rzp = new RazorpayCtor({
    key: keyId,
    order_id: orderId,
    amount,
    currency: currency.toUpperCase(),
    name: opts.name ?? "Payment",
    description: opts.description,
    prefill: opts.prefill,
    theme: { color: opts.themeColor ?? "#2563eb" },
    // Razorpay's `handler` fires on a successful capture. The webhook
    // remains the source of truth, so the caller still polls the intent
    // — this just lets the dialog transition out of the loading state
    // immediately rather than waiting for the slow webhook fan-out.
    handler: (resp: RazorpaySuccessPayload) => opts.onSuccess?.(resp),
    modal: {
      ondismiss: () => opts.onDismiss?.(),
    },
    // Notes round-trip back into the webhook payload — useful for
    // support staff cross-referencing dashboards.
    notes: { intentId: String(intent.intentId) },
  });

  // `payment.failed` fires inside the modal when the gateway rejects the
  // attempt (declined card, OTP timeout, …). Attach a separate listener
  // so the dialog can show a precise reason instead of "Payment did not
  // complete".
  rzp.on("payment.failed", (resp) => {
    const err = resp?.error;
    if (err) opts.onError?.(err);
  });

  rzp.open();
}

/**
 * Caller-provided handle returned from {@link mountStripePaymentElement}.
 * The dialog wires `confirm()` to its "Pay" button and `unmount()` to
 * its close handler so the Element doesn't leak after the dialog is torn
 * down.
 */
export interface StripePaymentElementHandle {
  /**
   * Submit the Element's collected card data to Stripe and confirm the
   * PaymentIntent. Resolves on success, rejects with the Stripe error
   * message on validation/auth failure. Uses `redirect: "if_required"`
   * so 3DS challenges open in a popup instead of nuking the dialog.
   */
  confirm: () => Promise<void>;
  /** Tear down the Element + Elements group. Idempotent. */
  unmount: () => void;
}

export interface StripeMountOptions {
  /** DOM node the Payment Element is mounted into. Required. */
  container: HTMLElement;
  /** Optional `appearance` overrides forwarded to `stripe.elements({appearance})`. */
  appearance?: Record<string, unknown>;
}

/**
 * Minimal type for `window.Stripe` — narrow on purpose.
 */
interface StripeWindowApi {
  (publishableKey: string): StripeInstance;
}

interface StripeInstance {
  elements: (opts: { clientSecret: string; appearance?: Record<string, unknown> }) => StripeElements;
  confirmPayment: (opts: {
    elements: StripeElements;
    redirect?: "always" | "if_required";
    confirmParams?: Record<string, unknown>;
  }) => Promise<{ error?: { message?: string; type?: string }; paymentIntent?: { status?: string } }>;
}

interface StripeElements {
  create: (type: "payment", options?: Record<string, unknown>) => StripePaymentElement;
}

interface StripePaymentElement {
  mount: (containerOrSelector: HTMLElement | string) => void;
  unmount: () => void;
  destroy?: () => void;
}

/**
 * Load Stripe.js (cached) and mount a Payment Element bound to the
 * server-issued `clientSecret`. The returned handle's `confirm()` is
 * what the dialog's "Pay" button should call.
 */
export async function mountStripePaymentElement(
  intent: CreateIntentResponse,
  opts: StripeMountOptions,
): Promise<StripePaymentElementHandle> {
  if (intent.gateway !== "stripe") {
    throw new Error(`mountStripePaymentElement: intent gateway is "${intent.gateway}", expected "stripe".`);
  }
  const clientSecret = intent.extra?.clientSecret as string | undefined;
  const publishableKey =
    (intent.extra?.stripePublishableKey as string | undefined) ?? intent.publicKeyId;
  if (!clientSecret) {
    throw new Error("mountStripePaymentElement: clientSecret is missing from intent.extra.");
  }
  if (!publishableKey) {
    throw new Error("mountStripePaymentElement: publishableKey is missing from intent.extra.");
  }
  if (!opts.container) {
    throw new Error("mountStripePaymentElement: container element is required.");
  }

  await loadExternalScript(STRIPE_SCRIPT_URL);
  const StripeFactory = (window as unknown as { Stripe?: StripeWindowApi }).Stripe;
  if (!StripeFactory) {
    throw new Error("mountStripePaymentElement: window.Stripe was not defined after Stripe.js loaded.");
  }

  const stripe = StripeFactory(publishableKey);
  const elements = stripe.elements({ clientSecret, appearance: opts.appearance });
  const element = elements.create("payment");
  element.mount(opts.container);

  let mounted = true;

  return {
    async confirm(): Promise<void> {
      if (!mounted) {
        throw new Error("Stripe Payment Element has been unmounted; cannot confirm.");
      }
      // `redirect: "if_required"` keeps inline flows in-page; only 3DS
      // and similar challenges navigate away, in which case the user
      // returns through the success URL we built into the order's
      // metadata.
      const result = await stripe.confirmPayment({
        elements,
        redirect: "if_required",
      });
      if (result.error) {
        throw new Error(result.error.message ?? "Stripe declined the payment.");
      }
      // status = succeeded | processing | requires_action | …
      // `requires_action` should not happen with redirect:if_required —
      // Stripe handles 3DS internally — but we surface anything that
      // isn't success-like as an error so the caller's poll doesn't
      // hang waiting for a webhook that won't come.
      const status = result.paymentIntent?.status;
      if (status && status !== "succeeded" && status !== "processing") {
        throw new Error(`Stripe returned non-success status "${status}".`);
      }
    },
    unmount(): void {
      if (!mounted) return;
      mounted = false;
      try {
        // Some SDK versions expose `destroy()` instead of `unmount()`.
        if (element.destroy) element.destroy();
        else element.unmount();
      } catch {
        // The Element may already be detached if the dialog ripped its
        // container out of the DOM; swallow so the caller's cleanup
        // doesn't throw on unmount.
      }
    },
  };
}

export interface PollOptions {
  /** Total polling deadline in milliseconds. Default 90s. */
  timeoutMs?: number;
  /** Interval between poll attempts in milliseconds. Default 2s. */
  intervalMs?: number;
  /** Called every time the intent is fetched. Useful for live UI updates. */
  onUpdate?: (snapshot: PaymentIntentSnapshot) => void;
  /** AbortSignal — cancel polling early (e.g. component unmount). */
  signal?: AbortSignal;
}

/**
 * Statuses that mean "no point polling further". We treat `succeeded`,
 * `failed`, `expired`, `cancelled` as terminal. The webhook may still
 * arrive later, but the UI can confidently render an outcome without
 * waiting.
 */
const TERMINAL_STATUSES = new Set([
  "succeeded",
  "captured",
  "failed",
  "cancelled",
  "expired",
  "refunded",
]);

/**
 * Poll `GET /api/payments/intents/:id` until it reaches a terminal state
 * or the deadline elapses. The success/failure landing pages call this
 * to keep the UI honest even when the webhook is delayed.
 *
 * When the deadline elapses without a terminal status, instead of
 * throwing or returning a stale `requires_action` snapshot, this calls
 * `POST /api/payments/intents/:id/reconcile` once. The reconcile
 * endpoint re-queries the gateway directly (PayU verify_payment /
 * PhonePe status API) and either lands the intent on a terminal status
 * or confirms it really is still pending. The post-reconcile snapshot
 * is returned, so the caller can inspect `classifyStatus(snap.status)`
 * to render either the success/failure or the "still pending" UI.
 *
 * The function therefore never throws on timeout — only on network/HTTP
 * errors against the polling or reconcile endpoints, or on AbortSignal.
 */
export async function pollPaymentIntent(
  intentId: number,
  opts: PollOptions = {},
): Promise<PaymentIntentSnapshot> {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const intervalMs = opts.intervalMs ?? 2_000;
  const deadline = Date.now() + timeoutMs;

  let last: PaymentIntentSnapshot | null = null;
  // We always do at least one fetch — the gateway's redirect URL fires
  // before the webhook on a fast network, but it also sometimes fires
  // _after_ a slow webhook, in which case the very first poll already
  // sees the terminal status.
  while (Date.now() < deadline) {
    if (opts.signal?.aborted) {
      throw new DOMException("aborted", "AbortError");
    }
    const res = await authFetch(`${PAYMENTS_BASE}/intents/${intentId}`, {
      headers: authHeaders(),
      signal: opts.signal,
    });
    if (res.status === 404) {
      throw new Error(`Payment intent ${intentId} not found.`);
    }
    if (!res.ok) {
      throw new Error(`Failed to fetch intent ${intentId} (HTTP ${res.status})`);
    }
    const json = (await res.json()) as { intent: PaymentIntentSnapshot };
    last = json.intent;
    opts.onUpdate?.(last);
    if (TERMINAL_STATUSES.has(last.status)) return last;
    // Sleep, but break early if the abort fires mid-wait.
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, intervalMs);
      opts.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          reject(new DOMException("aborted", "AbortError"));
        },
        { once: true },
      );
    });
  }
  if (!last) throw new Error(`Payment intent ${intentId} could not be loaded.`);

  // Deadline elapsed with the intent still non-terminal. Ask the server
  // to re-query the gateway directly; either it lands us on a terminal
  // status or confirms the payment is genuinely still pending. We
  // intentionally swallow reconcile failures here — the caller already
  // has a `last` snapshot to render, and surfacing a 502 from reconcile
  // as a thrown error would regress to the same generic-error UX this
  // change is meant to replace. A failed reconcile is logged on the
  // server and surfaced through the periodic worker on its next tick.
  try {
    const reconciled = await reconcilePaymentIntent(intentId, { signal: opts.signal });
    last = reconciled;
    opts.onUpdate?.(last);
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    // Otherwise: fall through with the last polled snapshot.
  }
  return last;
}

/**
 * Trigger an out-of-band reconciliation of `intentId` and return the
 * resulting intent snapshot. Used internally by {@link pollPaymentIntent}
 * when its deadline elapses, and exposed for the "Check again" retry
 * button on the still-pending UI.
 *
 * The endpoint is idempotent server-side, so the retry button can be
 * tapped freely without risking duplicate gateway calls for already-
 * terminal intents.
 */
export async function reconcilePaymentIntent(
  intentId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<PaymentIntentSnapshot> {
  const res = await authFetch(`${PAYMENTS_BASE}/intents/${intentId}/reconcile`, {
    method: "POST",
    headers: authHeaders(),
    signal: opts.signal,
  });
  if (res.status === 404) {
    throw new Error(`Payment intent ${intentId} not found.`);
  }
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(j.error || `Reconcile failed (HTTP ${res.status})`);
  }
  const json = (await res.json()) as { intent: PaymentIntentSnapshot };
  return json.intent;
}

export async function findActiveIntent(params: {
  linkedEntityType: string;
  linkedEntityId: number;
  amount?: number;
}): Promise<CreateIntentResponse | null> {
  const qs = new URLSearchParams({
    linkedEntityType: params.linkedEntityType,
    linkedEntityId: String(params.linkedEntityId),
  });
  if (params.amount != null) qs.set("amount", String(params.amount));

  const res = await authFetch(`${PAYMENTS_BASE}/intents/active?${qs}`, {
    headers: authHeaders(),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { intent: CreateIntentResponse | null };
  return data.intent ?? null;
}

/** Map an intent status to a human-readable outcome bucket. */
export function classifyStatus(status: string): "pending" | "succeeded" | "failed" {
  if (status === "succeeded" || status === "captured") return "succeeded";
  if (status === "failed" || status === "cancelled" || status === "expired") return "failed";
  return "pending";
}
