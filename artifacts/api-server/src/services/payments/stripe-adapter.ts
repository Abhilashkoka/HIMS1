/**
 * Stripe adapter — communicates with Stripe's REST API directly using
 * `fetch` (no SDK dependency), mirroring the Razorpay adapter style.
 *
 * References:
 *   https://stripe.com/docs/api/payment_intents/create
 *   https://stripe.com/docs/webhooks/signatures
 *
 * Money convention:
 *   Stripe's REST API uses integer minor units (cents/paise), same as our
 *   internal convention, so this adapter does no unit conversion.
 *
 * Auth:
 *   HTTP Bearer with the secret key (sk_test_… / sk_live_…). The publishable
 *   key (pk_test_… / pk_live_…) is what the admin pastes into "Key ID" and
 *   what we return as `publicKeyId` for the browser SDK.
 *
 * Body encoding:
 *   Stripe accepts only `application/x-www-form-urlencoded` bodies (NOT JSON).
 *   Nested fields use bracket notation, e.g. `metadata[intentId]=42`.
 *
 * Event normalisation:
 *   The shared ingest layer in `service.ts` is gateway-agnostic and matches
 *   on suffixes like `.captured`, `.authorized`, `.failed` and on the
 *   literals `refund.processed` / `refund.failed`. Stripe's native event
 *   names don't match those conventions, so this adapter rewrites them:
 *     payment_intent.succeeded                   → payment.captured
 *     payment_intent.amount_capturable_updated   → payment.authorized
 *     payment_intent.payment_failed / canceled   → payment.failed
 *     charge.refunded (settled)                  → refund.processed
 *     charge.refund.updated (status=succeeded)   → refund.processed
 *     charge.refund.updated (status=failed)      → refund.failed
 *     charge.refund.updated (status=pending)     → refund.updated  (in-flight)
 *
 *   Unrecognised event types pass through with their original Stripe name —
 *   they're stored idempotently in `payment_webhook_events` but don't mutate
 *   any intent rows.
 */

import crypto from "crypto";
import type {
  CreateOrderInput,
  CreateOrderResult,
  GatewayAdapter,
  GatewayCredentials,
  ParsedWebhookEvent,
  VerifyCredentialsResult,
} from "./types";

const STRIPE_API = "https://api.stripe.com/v1";

/** Stripe's signature freshness window — matches the official SDK default. */
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

function bearerAuth(creds: GatewayCredentials): string {
  return `Bearer ${creds.keySecret}`;
}

function toIntegerMinorUnits(amount: number | string): number {
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    throw new Error(
      `Invalid amount: ${amount}. Amounts must be a non-negative integer in the currency's minor unit (paise/cents).`,
    );
  }
  return n;
}

/**
 * Encode a (possibly nested) object as Stripe-style form-url-encoded bytes.
 * Nested objects expand to bracketed keys (`metadata[intentId]=42`); arrays
 * to indexed keys (`payment_method_types[0]=card`).
 */
function encodeForm(input: Record<string, unknown>, prefix = ""): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    if (v == null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (item == null) return;
        parts.push(
          `${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(item))}`,
        );
      });
    } else if (typeof v === "object") {
      const nested = encodeForm(v as Record<string, unknown>, key);
      if (nested) parts.push(nested);
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
    }
  }
  return parts.join("&");
}

/**
 * Parse the `Stripe-Signature` header into its `t` and `v1` components.
 * Header format: `t=1614556800,v1=hex,v1=hex_legacy[,v0=...]`.
 * Returns timestamp=0 / empty v1 if the header is unparseable — caller treats
 * that as a signature failure.
 */
function parseStripeSignatureHeader(header: string): { timestamp: number; v1: string[] } {
  const v1: string[] = [];
  let timestamp = 0;
  for (const segment of header.split(",")) {
    const idx = segment.indexOf("=");
    if (idx < 0) continue;
    const key = segment.slice(0, idx).trim();
    const value = segment.slice(idx + 1).trim();
    if (key === "t") timestamp = Number(value) || 0;
    else if (key === "v1") v1.push(value);
  }
  return { timestamp, v1 };
}

function timingSafeStringEq(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

/**
 * Pull the most-recent expanded charge object (if present) out of a
 * PaymentIntent payload. Used to extract the payment-method type for storing
 * on `payment_transactions.method`. Note: callers MUST prefer the top-level
 * `pi.latest_charge` string id over `pickCharge(...)?.id` when picking a
 * stable txn id — see `selectChargeId` below.
 */
function pickExpandedCharge(pi: Record<string, unknown>): Record<string, unknown> | undefined {
  const charges = pi.charges as { data?: Record<string, unknown>[] } | undefined;
  if (charges?.data && charges.data.length > 0) return charges.data[0];
  return undefined;
}

/**
 * Pick a stable, unique-per-PaymentIntent charge id for the
 * (gateway, gatewayTxnId) unique index on payment_transactions.
 *
 * Preference order:
 *   1. `pi.latest_charge` — Stripe guarantees this is the id of the most
 *      recent charge attempt; stable across event re-deliveries.
 *   2. The expanded `pi.charges.data[0].id` — only used if `latest_charge`
 *      is absent (older API versions). On a PI with multiple charge attempts
 *      the array order is *not* documented, so this is a last-resort
 *      fallback.
 *   3. The PI id itself — guarantees the unique index always has a value;
 *      means re-deliveries collapse to a single row, which is what we want.
 */
function selectChargeId(pi: Record<string, unknown>, expanded: Record<string, unknown> | undefined): string | undefined {
  const latestCharge = pi.latest_charge;
  if (typeof latestCharge === "string" && latestCharge) return latestCharge;
  // Some webhook payloads inline `latest_charge` as an object instead of an id.
  if (latestCharge && typeof latestCharge === "object" && typeof (latestCharge as { id?: unknown }).id === "string") {
    return (latestCharge as { id: string }).id;
  }
  const expandedId = expanded?.id;
  if (typeof expandedId === "string" && expandedId) return expandedId;
  const piId = pi.id;
  return typeof piId === "string" ? piId : undefined;
}

export const stripeAdapter: GatewayAdapter = {
  gateway: "stripe",

  async createOrder(input: CreateOrderInput, creds: GatewayCredentials): Promise<CreateOrderResult> {
    const formBody = encodeForm({
      amount: toIntegerMinorUnits(input.amount),
      currency: input.currency.toLowerCase(),
      description: input.description,
      // Stripe metadata values must be strings, ≤500 chars each, ≤50 keys.
      // We mirror Razorpay's `notes` convention so support staff can find
      // the local intent from the gateway dashboard.
      metadata: {
        intentId: String(input.intentId),
        ...(input.patient?.id ? { patientId: String(input.patient.id) } : {}),
      },
      ...(input.patient?.email ? { receipt_email: input.patient.email } : {}),
      // Let the merchant's Dashboard payment-method config drive what the
      // browser sees (cards, Apple Pay, Google Pay, ACH, SEPA, …) instead of
      // hard-coding `payment_method_types`. This is Stripe's recommended
      // modern flow for hosted-element checkout.
      automatic_payment_methods: { enabled: "true" },
    });
    const r = await fetch(`${STRIPE_API}/payment_intents`, {
      method: "POST",
      headers: {
        Authorization: bearerAuth(creds),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: formBody,
    });
    const text = await r.text();
    if (!r.ok) {
      throw new Error(`Stripe createPaymentIntent failed: ${r.status} ${text}`);
    }
    const json = JSON.parse(text) as { id: string; client_secret: string; amount?: number; currency?: string };
    return {
      gatewayOrderId: json.id, // pi_xxx — used for webhook lookup AND refund
      publicKeyId: creds.keyId, // publishable key (pk_xxx) safe to ship to browser
      extra: {
        stripePaymentIntentId: json.id,
        stripePublishableKey: creds.keyId,
        // The browser confirms the PaymentIntent using this client_secret;
        // it's not a long-term secret, it's scoped to this single intent.
        clientSecret: json.client_secret,
        amount: json.amount,
        currency: json.currency?.toUpperCase(),
      },
    };
  },

  verifyWebhookSignature({ rawBody, headers, creds }) {
    const headerSig = headers["stripe-signature"];
    const sigHeader = Array.isArray(headerSig) ? headerSig[0] : headerSig;
    if (!sigHeader || !creds.webhookSecret) return false;
    const { timestamp, v1 } = parseStripeSignatureHeader(sigHeader);
    if (!timestamp || v1.length === 0) return false;
    // Replay protection: reject only signatures that are *older* than the
    // tolerance window. We deliberately do NOT reject future-dated
    // timestamps — small forward clock drift between Stripe's edge and our
    // server (or normal network latency on the gateway side) would produce
    // false negatives that masquerade as bad signatures, with no security
    // benefit. Stripe's own SDKs (stripe-node, stripe-python, stripe-java)
    // all use this asymmetric check.
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec - timestamp > SIGNATURE_TOLERANCE_SECONDS) return false;
    // HMAC input must be the *exact bytes* the gateway signed. Razorpay's
    // adapter does the same — passes Buffer straight to .update() without
    // re-encoding. Going through `.toString("utf8")` would re-encode the
    // bytes and silently corrupt the HMAC for any non-UTF-8 sequence (today
    // Stripe always sends valid UTF-8 JSON, but we shouldn't depend on that).
    const expected = crypto
      .createHmac("sha256", creds.webhookSecret)
      .update(Buffer.concat([Buffer.from(`${timestamp}.`, "utf8"), rawBody]))
      .digest("hex");
    // Constant-time compare against every v1 signature *without* short-
    // circuiting — Stripe rotates secrets by sending two signatures during
    // the overlap window, and we don't want a timing oracle that leaks
    // which v1 entry was the matching one. Bitwise OR forces every
    // comparison to execute.
    let matched = 0;
    for (const sig of v1) {
      matched |= timingSafeStringEq(expected, sig) ? 1 : 0;
    }
    return matched === 1;
  },

  parseWebhookEvent(body) {
    const b = body as {
      id?: string;
      type?: string;
      created?: number;
      data?: { object?: Record<string, unknown> };
    };
    const obj: Record<string, unknown> = b.data?.object ?? {};
    const type = b.type ?? "unknown";
    const result: ParsedWebhookEvent = {
      eventId: b.id ?? `unknown_${Date.now()}`,
      eventType: type, // overwritten below for the events we normalise
      raw: b as Record<string, unknown>,
    };

    // ----- PaymentIntent terminal states -------------------------------------
    if (type === "payment_intent.succeeded" || type === "payment_intent.amount_capturable_updated") {
      const piId = obj.id as string | undefined;
      const amount = (obj.amount_received ?? obj.amount) as number | undefined;
      const currency = obj.currency as string | undefined;
      const expandedCharge = pickExpandedCharge(obj);
      // Stable-across-deliveries: prefer pi.latest_charge over the array.
      const chargeId = selectChargeId(obj, expandedCharge);
      const method = (expandedCharge?.payment_method_details as { type?: string } | undefined)?.type;
      result.eventType = type === "payment_intent.succeeded" ? "payment.captured" : "payment.authorized";
      if (piId) result.gatewayOrderId = piId;
      if (chargeId) result.gatewayTxnId = chargeId;
      if (amount != null) result.amount = amount;
      if (currency) result.currency = currency.toUpperCase();
      if (method) result.method = method;
      result.status = "succeeded";
      return result;
    }

    if (type === "payment_intent.payment_failed" || type === "payment_intent.canceled") {
      const piId = obj.id as string | undefined;
      const lastErr = (obj.last_payment_error as { message?: string } | undefined)?.message;
      const cancelReason = obj.cancellation_reason as string | undefined;
      result.eventType = "payment.failed";
      if (piId) result.gatewayOrderId = piId;
      result.failureReason = lastErr ?? cancelReason ?? `Stripe reported ${type}`;
      result.status = "failed";
      return result;
    }

    // ----- Refund webhooks ---------------------------------------------------
    // `charge.refunded` arrives once per refund (full or partial). data.object
    // is the Charge with a refunds.data[] array (most recent first). Treat as
    // settled — Stripe only fires this when a refund actually completes.
    if (type === "charge.refunded") {
      const charge = obj;
      const piId = charge.payment_intent as string | undefined;
      const refunds = (charge.refunds as { data?: Record<string, unknown>[] } | undefined)?.data ?? [];
      const latest = refunds[0];
      const refundId = latest?.id as string | undefined;
      const amount = (latest?.amount as number | undefined) ?? (charge.amount_refunded as number | undefined);
      const currency = (latest?.currency as string | undefined) ?? (charge.currency as string | undefined);
      result.eventType = "refund.processed";
      if (piId) result.gatewayOrderId = piId;
      if (refundId) result.gatewayRefundId = refundId;
      if (amount != null) result.amount = amount;
      if (currency) result.currency = currency.toUpperCase();
      result.status = "succeeded";
      return result;
    }

    // `charge.refund.updated` (and the newer `refund.*` family) — data.object
    // IS a Refund. Map its status field to our internal vocabulary.
    if (
      type === "charge.refund.updated" ||
      type === "refund.created" ||
      type === "refund.updated" ||
      type === "refund.failed"
    ) {
      const refund = obj;
      const refundId = refund.id as string | undefined;
      const status = refund.status as string | undefined; // succeeded | pending | failed | requires_action | canceled
      const amount = refund.amount as number | undefined;
      const currency = refund.currency as string | undefined;
      const piId = refund.payment_intent as string | undefined;
      const failureReason = refund.failure_reason as string | undefined;
      result.eventType =
        status === "succeeded"
          ? "refund.processed"
          : status === "failed" || status === "canceled"
            ? "refund.failed"
            : "refund.updated";
      if (piId) result.gatewayOrderId = piId;
      if (refundId) result.gatewayRefundId = refundId;
      if (amount != null) result.amount = amount;
      if (currency) result.currency = currency.toUpperCase();
      if (failureReason) result.failureReason = failureReason;
      if (status) result.status = status;
      return result;
    }

    // Unknown event type — preserve the original Stripe event name. The
    // ingest layer will store it idempotently in payment_webhook_events
    // but won't try to mutate any intent rows because no `.captured` /
    // `.failed` / `refund.*` suffix matches.
    return result;
  },

  async refund(input, creds) {
    // Stripe lets you refund a PaymentIntent directly — the gateway figures
    // out which charge to refund. We always have the PI id stored on
    // `payment_intents.gateway_order_id`, so no metadata lookup is needed
    // (unlike Razorpay, which refunds by payment_id and needs a captured-
    // payment id we record from a webhook).
    const piId = input.intent.gatewayOrderId;
    if (!piId) {
      throw new Error(
        "Cannot refund: no Stripe payment_intent id recorded for this intent. " +
          "The order was likely never confirmed.",
      );
    }
    const formBody: Record<string, unknown> = { payment_intent: piId };
    if (input.amount != null) {
      formBody.amount = toIntegerMinorUnits(input.amount);
    }
    if (input.reason) {
      // Stripe's enum `reason` only accepts duplicate / fraudulent /
      // requested_by_customer. We always pick the safe default and stash the
      // free-text explanation in `metadata.reason` so it shows up in the
      // gateway dashboard for support staff.
      formBody.reason = "requested_by_customer";
      formBody.metadata = { reason: input.reason };
    }
    const r = await fetch(`${STRIPE_API}/refunds`, {
      method: "POST",
      headers: {
        Authorization: bearerAuth(creds),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: encodeForm(formBody),
    });
    const text = await r.text();
    if (!r.ok) {
      throw new Error(`Stripe refund failed: ${r.status} ${text}`);
    }
    const json = JSON.parse(text) as { id: string; status: string };
    return {
      gatewayRefundId: json.id,
      status:
        json.status === "succeeded"
          ? "succeeded"
          : json.status === "failed" || json.status === "canceled"
            ? "failed"
            : json.status === "pending"
              ? "processing"
              : "requested",
      raw: json as unknown as Record<string, unknown>,
    };
  },

  async verifyCredentials(creds): Promise<VerifyCredentialsResult> {
    // GET /v1/payment_intents?limit=1 is the right cheap probe here:
    //   - it's the same scope this adapter actually USES at runtime, so a
    //     200 here gives a strong signal the keys will work for createOrder
    //     and refund;
    //   - it works for restricted keys (rk_*) provisioned with only the
    //     `payment_intents:read` scope — using GET /v1/balance instead
    //     would falsely report "bad keys" for legitimately-scoped
    //     restricted keys, since balance requires a different scope;
    //   - on a fresh account it returns 200 with an empty `data: []`.
    try {
      const r = await fetch(`${STRIPE_API}/payment_intents?limit=1`, {
        method: "GET",
        headers: { Authorization: bearerAuth(creds) },
      });
      if (r.status === 200) return { ok: true, details: `Connected (mode: ${creds.mode}).` };
      if (r.status === 401) return { ok: false, details: "Stripe rejected the credentials (401)." };
      if (r.status === 403) {
        return {
          ok: false,
          details: "Stripe accepted the key but the scope doesn't include payment_intents:read (403). Check your restricted-key permissions.",
        };
      }
      const text = await r.text();
      return { ok: false, details: `Unexpected response ${r.status}: ${text.slice(0, 200)}` };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, details: `Network error: ${msg}` };
    }
  },
};
