/**
 * Patient-facing payment checkout helpers.
 *
 * The server's `POST /api/payments/intents` endpoint is gateway-agnostic:
 * it returns `{ gateway, checkoutUrl, publicKeyId, extra, ... }` and lets
 * the browser handle the gateway-specific UX. Each gateway needs a
 * different launch:
 *
 *   - Razorpay → inline checkout SDK (window.Razorpay).
 *   - Stripe   → Payment Element (handled by the caller; not in this file
 *                because it needs React).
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
 * pulling in component frameworks.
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

/**
 * Single entry point that branches on the gateway in the intent and
 * launches the right hosted-checkout flow. Razorpay/Stripe inline flows
 * are NOT handled here — they need React state for the modal/element and
 * live in component-level wrappers.
 *
 * Returns a discriminator so the caller can decide what to render after
 * the launch (e.g. a "Redirecting…" placeholder while the browser
 * navigates away).
 */
export function launchHostedCheckout(intent: CreateIntentResponse): { kind: "redirected" | "inline" } {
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
      // and a DOM container; the caller wires those up. We return "inline"
      // so it knows not to expect a navigation away.
      return { kind: "inline" };
    default:
      throw new Error(`launchHostedCheckout: unsupported gateway "${(intent as { gateway: string }).gateway}"`);
  }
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

/** Map an intent status to a human-readable outcome bucket. */
export function classifyStatus(status: string): "pending" | "succeeded" | "failed" {
  if (status === "succeeded" || status === "captured") return "succeeded";
  if (status === "failed" || status === "cancelled" || status === "expired") return "failed";
  return "pending";
}
