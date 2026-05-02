/**
 * PhonePe adapter — communicates with PhonePe's Standard Checkout REST API
 * directly using `fetch`, mirroring the Razorpay / Stripe adapter style.
 *
 * References:
 *   https://developer.phonepe.com/v1/reference/pay-api
 *   https://developer.phonepe.com/v1/reference/server-to-server-callback
 *   https://developer.phonepe.com/v1/reference/refund-api
 *
 * Money convention:
 *   PhonePe's Pay API uses integer minor units (paise) — same as our DB
 *   convention — so this adapter does no unit conversion.
 *
 * Auth & secrets:
 *   - keyId            → PhonePe Merchant ID (non-secret).
 *   - keySecret        → PhonePe Salt Key (used to compute the X-VERIFY hash).
 *   - webhookSecret    → secret used to verify inbound S2S callbacks. Per
 *     the payments-module secret contract this is its own env var
 *     (`PHONEPE_WEBHOOK_SECRET`); on most PhonePe accounts it's the same
 *     value as the salt key, but we treat them independently so admins can
 *     rotate either one without affecting the other.
 *   - saltIndex        → small non-secret integer (typically "1") that
 *     PhonePe appends to the X-VERIFY header. PhonePe's auth scheme requires
 *     it on every call. We read it from a sibling env var derived from
 *     `secretRef`: e.g. `PHONEPE_SALT_KEY` → `PHONEPE_SALT_INDEX`,
 *     `PHONEPE_SALT_KEY_NORTH_WING` → `PHONEPE_SALT_INDEX_NORTH_WING`.
 *     Falls back to "1" when unset.
 *
 *   The salt index lookup intentionally does NOT live in `GatewayCredentials`
 *   — that interface is shared with all other adapters and adding a
 *   PhonePe-specific field would force every other adapter to ignore it.
 *   Reading from a derived env var keeps the per-adapter quirk contained.
 *
 * Event normalisation:
 *   PhonePe sends a single S2S callback whose `code` field carries the
 *   terminal state. We rewrite to:
 *     PAYMENT_SUCCESS   → payment.captured
 *     PAYMENT_ERROR     → payment.failed
 *     PAYMENT_DECLINED  → payment.failed
 *     REFUND_SUCCESS    → refund.processed
 *     REFUND_FAILED     → refund.failed
 *   PAYMENT_PENDING / unknown codes pass through with a `phonepe.<code>`
 *   eventType so they're stored idempotently but don't mutate the intent.
 */

import crypto from "crypto";
import type {
  CreateOrderInput,
  CreateOrderResult,
  GatewayAdapter,
  GatewayCredentials,
  ParsedWebhookEvent,
  ReconcileInput,
  ReconcileResult,
  VerifyCredentialsResult,
} from "./types";
import { readSecretOptional } from "./secret-store";

const PHONEPE_TEST_BASE = "https://api-preprod.phonepe.com/apis/pg-sandbox";
const PHONEPE_LIVE_BASE = "https://api.phonepe.com/apis/hermes";

const PAY_PATH = "/pg/v1/pay";
const REFUND_PATH = "/pg/v1/refund";
const STATUS_PATH = "/pg/v1/status";

function phonepeBase(creds: GatewayCredentials): string {
  return creds.mode === "live" ? PHONEPE_LIVE_BASE : PHONEPE_TEST_BASE;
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

function mintTxnId(intentId: number): string {
  // PhonePe caps merchantTransactionId at ~38 chars and accepts
  // [a-zA-Z0-9_-]. We keep it short so the same id can also be reused as
  // refund merchantTransactionId without overrun.
  const rand = crypto.randomBytes(4).toString("hex");
  return `int_${intentId}_${rand}`.slice(0, 32);
}

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Build PhonePe's X-VERIFY header value for a request:
 *   sha256(base64Payload + apiPath + saltKey) + "###" + saltIndex
 */
function xVerifyForRequest(base64Payload: string, apiPath: string, saltKey: string, saltIndex: string): string {
  return `${sha256Hex(base64Payload + apiPath + saltKey)}###${saltIndex}`;
}

/**
 * Build PhonePe's X-VERIFY header value for a callback (the path is omitted):
 *   sha256(base64Payload + saltKey) + "###" + saltIndex
 *
 * This is the documented webhook scheme. The two-arg variant (no api path)
 * applies ONLY to S2S callbacks — never to outbound requests.
 */
function xVerifyForCallback(base64Payload: string, saltKey: string, saltIndex: string): string {
  return `${sha256Hex(base64Payload + saltKey)}###${saltIndex}`;
}

function timingSafeStringEq(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

/**
 * Resolve the salt index env-var name from the salt-key env-var name.
 * `PHONEPE_SALT_KEY` → `PHONEPE_SALT_INDEX`,
 * `PHONEPE_SALT_KEY_NORTH_WING` → `PHONEPE_SALT_INDEX_NORTH_WING`.
 * Falls back to the bare `PHONEPE_SALT_INDEX`, then to "1".
 */
function resolveSaltIndex(secretRefHint?: string): string {
  if (secretRefHint) {
    const derived = secretRefHint.replace(/^PHONEPE_SALT_KEY/, "PHONEPE_SALT_INDEX");
    if (derived !== secretRefHint) {
      const v = readSecretOptional(derived);
      if (v) return v;
    }
  }
  const fallback = readSecretOptional("PHONEPE_SALT_INDEX");
  return fallback ?? "1";
}

/**
 * Pull the salt index from the env var matching the credentials we were
 * handed. `creds.secretRef` is populated by the gateway router from the
 * gateway settings row; for org-wide rows it'll be the bare
 * `PHONEPE_SALT_KEY` and for per-branch rows it'll be the branch-suffixed
 * variant (e.g. `PHONEPE_SALT_KEY_NORTH_WING`). When the field is missing
 * we fall back to the global `PHONEPE_SALT_INDEX` and finally to "1".
 */
function saltIndexFor(creds: GatewayCredentials): string {
  return resolveSaltIndex(creds.secretRef);
}

export const phonepeAdapter: GatewayAdapter = {
  gateway: "phonepe",

  async createOrder(input: CreateOrderInput, creds: GatewayCredentials): Promise<CreateOrderResult> {
    const minor = toIntegerMinorUnits(input.amount);
    const merchantTransactionId = mintTxnId(input.intentId);
    const merchantUserId = input.patient?.id != null ? `MUID_${input.patient.id}` : `MUID_anon`;

    const payload = {
      merchantId: creds.keyId,
      merchantTransactionId,
      merchantUserId,
      amount: minor,
      // The merchant is responsible for providing redirect/callback URLs at
      // checkout time. We pass through whatever was supplied in metadata so
      // the calling business module (billing, IPD advance, …) controls them.
      redirectUrl: String(input.metadata?.redirectUrl ?? ""),
      redirectMode: "REDIRECT" as const,
      callbackUrl: String(input.metadata?.callbackUrl ?? ""),
      mobileNumber: input.patient?.phone ?? undefined,
      paymentInstrument: { type: "PAY_PAGE" as const },
    };

    const base64Payload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
    const saltIndex = saltIndexFor(creds);
    const xVerify = xVerifyForRequest(base64Payload, PAY_PATH, creds.keySecret, saltIndex);

    const r = await fetch(`${phonepeBase(creds)}${PAY_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        accept: "application/json",
        "X-VERIFY": xVerify,
      },
      body: JSON.stringify({ request: base64Payload }),
    });
    const text = await r.text();
    if (!r.ok) {
      throw new Error(`PhonePe createOrder failed: ${r.status} ${text}`);
    }
    let json: {
      success?: boolean;
      code?: string;
      message?: string;
      data?: {
        merchantId?: string;
        merchantTransactionId?: string;
        instrumentResponse?: { redirectInfo?: { url?: string; method?: string } };
      };
    };
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`PhonePe createOrder returned non-JSON: ${text.slice(0, 200)}`);
    }
    if (!json.success) {
      throw new Error(`PhonePe createOrder rejected: ${json.code ?? ""} ${json.message ?? text.slice(0, 200)}`);
    }
    const checkoutUrl = json.data?.instrumentResponse?.redirectInfo?.url;
    return {
      gatewayOrderId: merchantTransactionId,
      publicKeyId: creds.keyId,
      checkoutUrl,
      extra: {
        phonepeMerchantId: creds.keyId,
        phonepeMerchantTransactionId: merchantTransactionId,
        amount: minor,
        currency: input.currency.toUpperCase(),
        redirectUrl: checkoutUrl,
        redirectMethod: json.data?.instrumentResponse?.redirectInfo?.method ?? "GET",
      },
    };
  },

  verifyWebhookSignature({ rawBody, headers, creds }) {
    const headerSig = headers["x-verify"] ?? headers["X-VERIFY"];
    const sigHeader = Array.isArray(headerSig) ? headerSig[0] : headerSig;
    if (!sigHeader || !creds.webhookSecret) return false;

    // PhonePe S2S body shape: `{ "response": "<base64-encoded-json>" }`.
    // The X-VERIFY HMAC is computed over the base64 string (NOT the
    // decoded JSON, NOT the outer wrapper), so we must extract the
    // base64Payload directly from the raw bytes and avoid a JSON
    // re-serialisation that could whitespace-shift it.
    let envelope: { response?: string };
    try {
      envelope = JSON.parse(rawBody.toString("utf8")) as { response?: string };
    } catch {
      return false;
    }
    const base64Payload = envelope.response;
    if (!base64Payload || typeof base64Payload !== "string") return false;

    // Header format: "<sha256hex>###<saltIndex>". We try every configured
    // salt index from the header rather than trusting a static one — this
    // lets PhonePe rotate keys with overlapping salts (the same way Stripe
    // can send multiple v1 signatures during rotation).
    const sep = sigHeader.indexOf("###");
    if (sep <= 0) return false;
    const headerHash = sigHeader.slice(0, sep);
    const headerSaltIndex = sigHeader.slice(sep + 3);

    const expected = sha256Hex(base64Payload + creds.webhookSecret);
    if (!timingSafeStringEq(expected, headerHash)) return false;
    // Also enforce the salt index matches what we have configured (or the
    // bare `PHONEPE_SALT_INDEX` fallback). Without this an attacker who
    // briefly held an old salt could forge calls with a stale index.
    const configured = saltIndexFor(creds);
    return headerSaltIndex === configured;
  },

  parseWebhookEvent(body) {
    // body is the parsed envelope { response: base64Json }. Decode it.
    const envelope = body as { response?: string };
    let inner: {
      success?: boolean;
      code?: string;
      message?: string;
      data?: {
        merchantId?: string;
        merchantTransactionId?: string;
        transactionId?: string;
        amount?: number;
        state?: string;
        responseCode?: string;
        paymentInstrument?: { type?: string; utr?: string };
        // refund webhook fields
        originalTransactionId?: string;
      };
    } = {};
    if (envelope?.response && typeof envelope.response === "string") {
      try {
        inner = JSON.parse(Buffer.from(envelope.response, "base64").toString("utf8"));
      } catch {
        // fall through with empty inner
      }
    } else if (typeof body === "object" && body !== null) {
      // Some integrations pre-decode and pass the inner object directly.
      inner = body as typeof inner;
    }

    const code = (inner.code ?? "UNKNOWN").toUpperCase();
    const data = inner.data ?? {};
    const merchantTxnId = data.merchantTransactionId;
    const phonepeTxnId = data.transactionId;
    const amount = typeof data.amount === "number" ? data.amount : undefined;
    const state = data.state;

    let eventType = `phonepe.${code.toLowerCase()}`;
    let gatewayRefundId: string | undefined;
    let gatewayOrderId: string | undefined = merchantTxnId;
    let gatewayTxnId: string | undefined = phonepeTxnId;

    if (code === "PAYMENT_SUCCESS") {
      eventType = "payment.captured";
    } else if (code === "PAYMENT_ERROR" || code === "PAYMENT_DECLINED" || code === "TIMED_OUT") {
      eventType = "payment.failed";
    } else if (code === "REFUND_SUCCESS" || code === "REFUND_PROCESSED") {
      eventType = "refund.processed";
      // For refund webhooks PhonePe puts the refund's merchantTransactionId
      // in `merchantTransactionId` and the original payment's id in
      // `originalTransactionId`. Map them to our schema accordingly.
      gatewayRefundId = merchantTxnId;
      gatewayOrderId = data.originalTransactionId ?? merchantTxnId;
      gatewayTxnId = phonepeTxnId;
    } else if (code === "REFUND_FAILED" || code === "REFUND_ERROR") {
      eventType = "refund.failed";
      gatewayRefundId = merchantTxnId;
      gatewayOrderId = data.originalTransactionId ?? merchantTxnId;
    }

    // Use phonepe txn id (or refund id) as a stable event id — PhonePe doesn't
    // expose its own envelope id and we MUST dedup on retries.
    const eventId =
      gatewayRefundId != null
        ? `phonepe_refund_${gatewayRefundId}_${code}`
        : gatewayTxnId
          ? `phonepe_${gatewayTxnId}_${code}`
          : merchantTxnId
            ? `phonepe_${merchantTxnId}_${code}`
            : `phonepe_${code}_${Date.now()}`;

    const result: ParsedWebhookEvent = {
      eventId,
      eventType,
      raw: (typeof body === "object" && body !== null ? body : { body }) as Record<string, unknown>,
    };
    if (gatewayOrderId) result.gatewayOrderId = gatewayOrderId;
    if (gatewayTxnId) result.gatewayTxnId = gatewayTxnId;
    if (gatewayRefundId) result.gatewayRefundId = gatewayRefundId;
    if (amount != null) result.amount = amount;
    if (data.paymentInstrument?.type) result.method = data.paymentInstrument.type;
    if (state) result.status = state;
    if (eventType === "payment.failed" || eventType === "refund.failed") {
      result.failureReason = inner.message ?? code;
    }
    return result;
  },

  async refund(input, creds) {
    // PhonePe refunds reference the original merchant transaction id.
    // We store our minted merchantTransactionId on
    // `payment_intents.gateway_order_id` so it's available right here.
    const originalTxnId = input.intent.gatewayOrderId;
    if (!originalTxnId) {
      throw new Error(
        "Cannot refund: no PhonePe merchantTransactionId recorded for this intent. " +
          "The order was likely never created.",
      );
    }
    const refundMerchantTxnId = `rfd_${input.intent.id}_${crypto.randomBytes(3).toString("hex")}`.slice(0, 32);
    const minor = input.amount != null ? toIntegerMinorUnits(input.amount) : Number(input.intent.amount);
    if (!Number.isInteger(minor) || minor <= 0) {
      throw new Error(`Invalid PhonePe refund amount: ${input.amount}`);
    }
    const payload = {
      merchantId: creds.keyId,
      merchantUserId: `MUID_${input.intent.patientId ?? "anon"}`,
      originalTransactionId: originalTxnId,
      merchantTransactionId: refundMerchantTxnId,
      amount: minor,
      callbackUrl: String((input.intent.metadata as Record<string, unknown> | null)?.callbackUrl ?? ""),
    };
    const base64Payload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
    const saltIndex = saltIndexFor(creds);
    const xVerify = xVerifyForRequest(base64Payload, REFUND_PATH, creds.keySecret, saltIndex);

    const r = await fetch(`${phonepeBase(creds)}${REFUND_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        accept: "application/json",
        "X-VERIFY": xVerify,
        "X-MERCHANT-ID": creds.keyId,
      },
      body: JSON.stringify({ request: base64Payload }),
    });
    const text = await r.text();
    if (!r.ok) {
      throw new Error(`PhonePe refund failed: ${r.status} ${text}`);
    }
    let json: { success?: boolean; code?: string; message?: string; data?: { state?: string; transactionId?: string } };
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`PhonePe refund returned non-JSON: ${text.slice(0, 200)}`);
    }
    if (!json.success) {
      throw new Error(`PhonePe refund rejected: ${json.code ?? ""} ${json.message ?? text.slice(0, 200)}`);
    }
    const code = (json.code ?? "").toUpperCase();
    return {
      gatewayRefundId: refundMerchantTxnId,
      status:
        code === "PAYMENT_SUCCESS" || code === "REFUND_SUCCESS"
          ? "succeeded"
          : code === "REFUND_FAILED" || code === "PAYMENT_ERROR"
            ? "failed"
            : "processing",
      raw: json as unknown as Record<string, unknown>,
    };
  },

  async reconcileOrder(input: ReconcileInput, creds: GatewayCredentials): Promise<ReconcileResult> {
    // PhonePe's status check: GET /pg/v1/status/{merchantId}/{merchantTxnId}
    // — exactly the same shape verifyCredentials probes, but with the real
    // merchantTransactionId we minted in createOrder (stored on
    // `payment_intents.gateway_order_id`). Auth uses the X-VERIFY scheme
    // computed over the api path + salt key.
    const merchantTxnId = input.intent.gatewayOrderId;
    if (!merchantTxnId) {
      return {
        status: "unknown",
        raw: { reason: "Intent has no gateway_order_id; nothing to reconcile." },
      };
    }
    const apiPath = `${STATUS_PATH}/${creds.keyId}/${merchantTxnId}`;
    const saltIndex = saltIndexFor(creds);
    const xVerify = `${sha256Hex(apiPath + creds.keySecret)}###${saltIndex}`;
    const r = await fetch(`${phonepeBase(creds)}${apiPath}`, {
      method: "GET",
      headers: {
        accept: "application/json",
        "X-VERIFY": xVerify,
        "X-MERCHANT-ID": creds.keyId,
      },
    });
    const text = await r.text();
    let json: {
      success?: boolean;
      code?: string;
      message?: string;
      data?: {
        merchantTransactionId?: string;
        transactionId?: string;
        amount?: number;
        state?: string;
        responseCode?: string;
        paymentInstrument?: { type?: string };
      };
    };
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`PhonePe status returned non-JSON: ${text.slice(0, 200)}`);
    }
    // 401 with BAD_REQUEST means our X-VERIFY is wrong — that's a credential
    // problem, throw so the caller marks it on the row instead of silently
    // flipping status.
    if (r.status === 401) {
      throw new Error(`PhonePe status rejected credentials (401): ${json.message ?? json.code ?? text.slice(0, 200)}`);
    }

    const code = (json.code ?? "").toUpperCase();
    const data = json.data ?? {};
    const phonepeTxnId = data.transactionId;
    const amount = typeof data.amount === "number" ? data.amount : undefined;

    let normalised: ReconcileResult["status"];
    if (code === "PAYMENT_SUCCESS") {
      normalised = "succeeded";
    } else if (code === "PAYMENT_ERROR" || code === "PAYMENT_DECLINED" || code === "TIMED_OUT") {
      normalised = "failed";
    } else if (code === "PAYMENT_PENDING") {
      normalised = "pending";
    } else if (code === "TRANSACTION_NOT_FOUND") {
      // Order id was never registered — likely the createOrder call
      // succeeded locally but PhonePe never accepted it. Treat as unknown
      // so we don't mistakenly flip the intent to failed.
      normalised = "unknown";
    } else {
      normalised = "unknown";
    }

    const result: ReconcileResult = { status: normalised, raw: data as Record<string, unknown> };
    if (phonepeTxnId) result.gatewayTxnId = phonepeTxnId;
    if (amount != null && Number.isFinite(amount)) result.amount = amount;
    if (data.paymentInstrument?.type) result.method = data.paymentInstrument.type;
    if (normalised === "failed") result.failureReason = json.message ?? code;
    return result;
  },

  async verifyCredentials(creds): Promise<VerifyCredentialsResult> {
    // Cheap probe: GET /pg/v1/status/{merchantId}/{sentinelTxnId}. Valid
    // creds with a non-existent txn id return code TRANSACTION_NOT_FOUND
    // with HTTP 200; invalid X-VERIFY returns 401 with code BAD_REQUEST.
    const sentinelTxnid = `creds_check_${Date.now()}`;
    const apiPath = `${STATUS_PATH}/${creds.keyId}/${sentinelTxnid}`;
    const saltIndex = saltIndexFor(creds);
    const xVerify = `${sha256Hex(apiPath + creds.keySecret)}###${saltIndex}`;
    try {
      const r = await fetch(`${phonepeBase(creds)}${apiPath}`, {
        method: "GET",
        headers: {
          accept: "application/json",
          "X-VERIFY": xVerify,
          "X-MERCHANT-ID": creds.keyId,
        },
      });
      const text = await r.text();
      let json: { success?: boolean; code?: string; message?: string };
      try {
        json = JSON.parse(text);
      } catch {
        return { ok: false, details: `PhonePe returned non-JSON: ${text.slice(0, 200)}` };
      }
      if (r.status === 401) {
        return { ok: false, details: `PhonePe rejected the credentials (401): ${json.message ?? json.code ?? ""}` };
      }
      // Acceptable "keys are good" responses on a sentinel txnid:
      //   - TRANSACTION_NOT_FOUND (HTTP 200/400 depending on env)
      //   - PAYMENT_PENDING / PAYMENT_SUCCESS (rare collision; still means auth ok)
      const code = (json.code ?? "").toUpperCase();
      const acceptable = new Set([
        "TRANSACTION_NOT_FOUND",
        "PAYMENT_PENDING",
        "PAYMENT_SUCCESS",
        "PAYMENT_ERROR",
        "PAYMENT_DECLINED",
      ]);
      if (acceptable.has(code)) {
        return { ok: true, details: `Connected (mode: ${creds.mode}). PhonePe said: ${code}` };
      }
      return { ok: false, details: `PhonePe rejected the credentials: ${json.code ?? ""} ${json.message ?? ""}`.trim() };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, details: `Network error: ${msg}` };
    }
  },
};

// Exposed only for tests — never call from product code.
export const __testing = {
  xVerifyForRequest,
  xVerifyForCallback,
  resolveSaltIndex,
};
