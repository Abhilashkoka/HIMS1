/**
 * Razorpay adapter — communicates with Razorpay's REST API directly using
 * `fetch` and HTTP-Basic auth (no SDK dependency).
 *
 * References:
 *   https://razorpay.com/docs/api/orders/create
 *   https://razorpay.com/docs/webhooks/validate-test/
 *
 * Money convention:
 *   The whole module — DB, types, this adapter — uses integer minor units
 *   (paise for INR, cents for USD). Razorpay's REST API also expects/returns
 *   integer minor units, so this adapter does *no* unit conversion. Callers
 *   pass an integer amount in; integers come out.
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

const RAZORPAY_API = "https://api.razorpay.com/v1";

function basicAuth(creds: GatewayCredentials): string {
  return "Basic " + Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString("base64");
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

export const razorpayAdapter: GatewayAdapter = {
  gateway: "razorpay",

  async createOrder(input: CreateOrderInput, creds: GatewayCredentials): Promise<CreateOrderResult> {
    const body = {
      amount: toIntegerMinorUnits(input.amount),
      currency: input.currency.toUpperCase(),
      // Razorpay's `receipt` is free-text up to 40 chars; we use our internal
      // intent id so support staff can find the row instantly from the
      // gateway dashboard.
      receipt: `intent_${input.intentId}`,
      notes: {
        intentId: String(input.intentId),
        ...(input.patient?.id ? { patientId: String(input.patient.id) } : {}),
        ...(input.metadata ?? {}),
      },
    };
    const r = await fetch(`${RAZORPAY_API}/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuth(creds),
      },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    if (!r.ok) {
      throw new Error(`Razorpay createOrder failed: ${r.status} ${text}`);
    }
    const json = JSON.parse(text) as { id: string; status: string };
    return {
      gatewayOrderId: json.id,
      publicKeyId: creds.keyId,
      extra: {
        razorpayOrderId: json.id,
        razorpayKeyId: creds.keyId,
        amount: body.amount,
        currency: body.currency,
      },
    };
  },

  verifyWebhookSignature({ rawBody, headers, creds }) {
    const headerSig = headers["x-razorpay-signature"];
    const sigHeader = Array.isArray(headerSig) ? headerSig[0] : headerSig;
    if (!sigHeader) return false;
    if (!creds.webhookSecret) return false;
    const expected = crypto
      .createHmac("sha256", creds.webhookSecret)
      .update(rawBody)
      .digest("hex");
    // timingSafeEqual requires equal length — guard before comparing.
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(sigHeader, "utf8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  },

  parseWebhookEvent(body) {
    const b = body as {
      id?: string;
      event?: string;
      created_at?: number;
      payload?: {
        payment?: { entity?: Record<string, unknown> };
        order?: { entity?: Record<string, unknown> };
        refund?: { entity?: Record<string, unknown> };
      };
    };
    const payment = b.payload?.payment?.entity as Record<string, unknown> | undefined;
    const order = b.payload?.order?.entity as Record<string, unknown> | undefined;
    const refund = b.payload?.refund?.entity as Record<string, unknown> | undefined;

    const currency = (payment?.currency as string) ?? (order?.currency as string) ?? "INR";
    const eventId =
      b.id ??
      (refund?.id as string | undefined) ??
      (payment?.id as string | undefined) ??
      (order?.id as string | undefined) ??
      `unknown_${Date.now()}`;

    const result: ParsedWebhookEvent = {
      eventId,
      eventType: b.event ?? "unknown",
      raw: b as Record<string, unknown>,
    };
    if (order?.id) result.gatewayOrderId = order.id as string;
    if (payment?.order_id) result.gatewayOrderId = payment.order_id as string;
    if (payment?.id) result.gatewayTxnId = payment.id as string;
    if (refund?.id) result.gatewayRefundId = refund.id as string;
    const amt = (refund?.amount ?? payment?.amount ?? order?.amount) as number | string | undefined;
    if (amt != null) {
      const n = typeof amt === "string" ? Number(amt) : amt;
      if (Number.isFinite(n)) result.amount = Math.round(n);
    }
    result.currency = currency;
    if (payment?.status) result.status = payment.status as string;
    if (payment?.method) result.method = payment.method as string;
    if (payment?.error_description) result.failureReason = payment.error_description as string;
    return result;
  },

  async refund(input, creds) {
    const paymentTxnId = (input.intent.metadata as Record<string, unknown> | null)?.razorpayPaymentId as
      | string
      | undefined;
    if (!paymentTxnId) {
      throw new Error(
        "Cannot refund: no Razorpay payment id recorded for this intent. " +
          "Webhook for payment.captured may not have arrived yet.",
      );
    }
    const body: Record<string, unknown> = {};
    if (input.amount != null) {
      body.amount = toIntegerMinorUnits(input.amount);
    }
    if (input.reason) body.notes = { reason: input.reason };

    const r = await fetch(`${RAZORPAY_API}/payments/${encodeURIComponent(paymentTxnId)}/refund`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuth(creds),
      },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    if (!r.ok) {
      throw new Error(`Razorpay refund failed: ${r.status} ${text}`);
    }
    const json = JSON.parse(text) as { id: string; status: string };
    return {
      gatewayRefundId: json.id,
      status:
        json.status === "processed"
          ? "succeeded"
          : json.status === "failed"
            ? "failed"
            : json.status === "pending"
              ? "processing"
              : "requested",
      raw: json as unknown as Record<string, unknown>,
    };
  },

  async verifyCredentials(creds): Promise<VerifyCredentialsResult> {
    // Cheapest authenticated endpoint: list 1 payment. Returns 200 with an
    // empty items array on a fresh account. 401 → bad keys.
    try {
      const r = await fetch(`${RAZORPAY_API}/payments?count=1`, {
        method: "GET",
        headers: { Authorization: basicAuth(creds) },
      });
      if (r.status === 200) return { ok: true, details: `Connected (mode: ${creds.mode}).` };
      if (r.status === 401) return { ok: false, details: "Razorpay rejected the credentials (401)." };
      const text = await r.text();
      return { ok: false, details: `Unexpected response ${r.status}: ${text.slice(0, 200)}` };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, details: `Network error: ${msg}` };
    }
  },
};
