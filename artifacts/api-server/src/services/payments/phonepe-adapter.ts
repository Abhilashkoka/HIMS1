/**
 * PhonePe (India) adapter — talks to PhonePe's Hermes / PG REST API.
 *
 * References:
 *   https://developer.phonepe.com/v1/reference/pay-api
 *   https://developer.phonepe.com/v1/reference/checkstatus-api
 *   https://developer.phonepe.com/v1/reference/refund-api
 *   https://developer.phonepe.com/v1/reference/server-to-server-callback
 *
 * Auth model:
 *   PhonePe doesn't use bearer tokens. Each request body is base64-encoded
 *   and the merchant signs `base64Payload + endpointPath + saltKey` with
 *   SHA-256, then sends the digest as `X-VERIFY: <sha256hex>###<saltIndex>`.
 *   Webhooks use the same scheme but the signed string is just
 *   `responseField + saltKey` (no endpoint).
 *
 * Credentials packing:
 *   GatewayCredentials only has keyId / keySecret / webhookSecret. PhonePe
 *   needs (merchantId, saltKey, saltIndex). We map:
 *     keyId          → merchantId        (e.g. "MERCHANTUAT")
 *     keySecret      → "<saltKey>:<saltIndex>"  (default index "1" if no colon)
 *     webhookSecret  → "<saltKey>:<saltIndex>"  (usually identical to keySecret)
 *
 *   The colon split is parsed in `parseSalt` below. Admins paste the bare
 *   salt key into the env var when there's only one (the common case);
 *   they append `:N` when rotating to a new index.
 *
 * Money convention:
 *   PhonePe uses **paise** (integer minor units) end-to-end, matching our
 *   internal convention. No conversion needed.
 */

import crypto from "crypto";
import type {
  CreateOrderInput,
  CreateOrderResult,
  GatewayAdapter,
  GatewayCredentials,
  ParsedWebhookEvent,
  RefundInput,
  RefundResult,
  VerifyCredentialsResult,
} from "./types";

const PHONEPE_API_LIVE = "https://api.phonepe.com/apis/hermes";
const PHONEPE_API_TEST = "https://api-preprod.phonepe.com/apis/pg-sandbox";

function apiBase(creds: GatewayCredentials): string {
  return creds.mode === "live" ? PHONEPE_API_LIVE : PHONEPE_API_TEST;
}

function toIntegerMinorUnits(amount: number | string): number {
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    throw new Error(
      `Invalid amount: ${amount}. Amounts must be a non-negative integer in the currency's minor unit (paise).`,
    );
  }
  return n;
}

interface ParsedSalt {
  saltKey: string;
  saltIndex: string;
}

/**
 * Split an env-var value into salt key + salt index.
 *
 * Default index = "1" when no colon is present (the overwhelming common
 * case — most merchants never rotate). When admins rotate, they append
 * `:N` to the env var: e.g. `<saltkey>:2`.
 *
 * The key may contain colons in theory, so we split on the *last* colon
 * and only treat the trailing segment as an index when it's all digits.
 */
function parseSalt(secret: string): ParsedSalt {
  const idx = secret.lastIndexOf(":");
  if (idx > 0 && idx < secret.length - 1) {
    const tail = secret.slice(idx + 1);
    if (/^\d+$/.test(tail)) {
      return { saltKey: secret.slice(0, idx), saltIndex: tail };
    }
  }
  return { saltKey: secret, saltIndex: "1" };
}

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function timingSafeStringEq(a: string, b: string): boolean {
  const aBuf = Buffer.from(a.toLowerCase(), "utf8");
  const bBuf = Buffer.from(b.toLowerCase(), "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

/**
 * Build the X-VERIFY header for an outbound API call.
 * Signature input = base64Payload + endpointPath + saltKey.
 */
function signRequest(base64Payload: string, endpointPath: string, salt: ParsedSalt): string {
  const digest = sha256Hex(base64Payload + endpointPath + salt.saltKey);
  return `${digest}###${salt.saltIndex}`;
}

/**
 * Build the X-VERIFY header for a status / GET call (no body).
 * Signature input = endpointPath + saltKey (PhonePe uses the empty payload
 * convention — the path includes the merchantId/transactionId tail).
 */
function signGetRequest(endpointPath: string, salt: ParsedSalt): string {
  const digest = sha256Hex(endpointPath + salt.saltKey);
  return `${digest}###${salt.saltIndex}`;
}

/**
 * Map PhonePe response codes to our internal event vocabulary.
 *   PAYMENT_SUCCESS         → payment.captured
 *   PAYMENT_PENDING         → payment.authorized  (intermediate, may settle later)
 *   PAYMENT_ERROR           → payment.failed
 *   PAYMENT_DECLINED        → payment.failed
 *   PAYMENT_CANCELLED       → payment.failed
 *   TIMED_OUT               → payment.failed
 *   BAD_REQUEST etc.        → keep `phonepe.<code>` so it's stored but not acted on
 */
function mapPhonePeCode(code: string): { eventType: string; status: string } {
  switch (code) {
    case "PAYMENT_SUCCESS":
      return { eventType: "payment.captured", status: "succeeded" };
    case "PAYMENT_PENDING":
      return { eventType: "payment.authorized", status: "processing" };
    case "PAYMENT_ERROR":
    case "PAYMENT_DECLINED":
    case "PAYMENT_CANCELLED":
    case "TIMED_OUT":
      return { eventType: "payment.failed", status: "failed" };
    default:
      return { eventType: `phonepe.${code.toLowerCase() || "unknown"}`, status: code.toLowerCase() || "unknown" };
  }
}

interface PhonePeStatusResponse {
  success: boolean;
  code: string;
  message?: string;
  data?: {
    merchantId?: string;
    merchantTransactionId?: string;
    transactionId?: string;
    amount?: number;
    state?: string;
    responseCode?: string;
    paymentInstrument?: { type?: string; utr?: string; cardNetwork?: string };
  };
}

export const phonepeAdapter: GatewayAdapter = {
  gateway: "phonepe",

  async createOrder(input: CreateOrderInput, creds: GatewayCredentials): Promise<CreateOrderResult> {
    if (input.currency.toUpperCase() !== "INR") {
      throw new Error(
        `PhonePe supports INR only; got ${input.currency}. Pick a different gateway for non-INR collections.`,
      );
    }
    const amountPaise = toIntegerMinorUnits(input.amount);
    const salt = parseSalt(creds.keySecret);

    // PhonePe limits merchantTransactionId to 35 chars, A-Za-z0-9_-.
    // `intent_<id>_<short-rand>` keeps it well under and unique-per-attempt.
    const merchantTransactionId = `intent_${input.intentId}_${crypto.randomBytes(4).toString("hex")}`;

    const payload = {
      merchantId: creds.keyId,
      merchantTransactionId,
      merchantUserId: input.patient?.id ? `user_${input.patient.id}` : `guest_${input.intentId}`,
      amount: amountPaise,
      // Caller supplies redirect/callback URLs out of band by setting them in
      // input.metadata; we forward them if present, else PhonePe falls back
      // to dashboard defaults. The browser is redirected to the URL returned
      // in `data.instrumentResponse.redirectInfo.url`.
      redirectUrl: (input.metadata?.redirectUrl as string | undefined) ?? "",
      redirectMode: "REDIRECT",
      callbackUrl: (input.metadata?.callbackUrl as string | undefined) ?? "",
      mobileNumber: input.patient?.phone ?? "",
      paymentInstrument: { type: "PAY_PAGE" },
    };
    const base64Payload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
    const endpoint = "/pg/v1/pay";
    const xVerify = signRequest(base64Payload, endpoint, salt);

    const r = await fetch(`${apiBase(creds)}${endpoint}`, {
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
      throw new Error(`PhonePe createOrder response was not JSON: ${text.slice(0, 200)}`);
    }
    if (!json.success) {
      throw new Error(`PhonePe createOrder rejected: ${json.code ?? "?"} ${json.message ?? ""}`);
    }
    const checkoutUrl = json.data?.instrumentResponse?.redirectInfo?.url;
    return {
      gatewayOrderId: merchantTransactionId,
      publicKeyId: creds.keyId,
      checkoutUrl,
      extra: {
        phonepeMerchantId: creds.keyId,
        phonepeMerchantTransactionId: merchantTransactionId,
        phonepeRedirectMethod: json.data?.instrumentResponse?.redirectInfo?.method ?? "GET",
      },
    };
  },

  verifyWebhookSignature({ rawBody, headers, creds }) {
    const headerSig = headers["x-verify"];
    const sigHeader = Array.isArray(headerSig) ? headerSig[0] : headerSig;
    if (!sigHeader || !creds.webhookSecret) return false;

    // Header format: <hex-sha256>###<salt-index>. Index check is informational
    // (we don't reject mismatches because rotations roll out gradually and a
    // header index can lag the env var briefly), but the digest must match.
    const hashHashHash = sigHeader.indexOf("###");
    if (hashHashHash < 0) return false;
    const providedDigest = sigHeader.slice(0, hashHashHash);

    // The webhook body is JSON of shape `{ response: "<base64-of-status-payload>" }`.
    // PhonePe signs `response + saltKey`. We pull `response` straight out of
    // the raw bytes using a JSON parse — equivalent to what express.json()
    // already gave us on req.body, but parsing here keeps verification
    // self-contained and lets us run without an upstream parser.
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return false;
    }
    const response = (parsed as { response?: unknown } | null)?.response;
    if (typeof response !== "string" || !response) return false;

    const salt = parseSalt(creds.webhookSecret);
    const expected = sha256Hex(response + salt.saltKey);
    if (!timingSafeStringEq(expected, providedDigest)) return false;

    // Bind acceptance to the configured merchantId. Webhook-router code can't
    // tell which gateway row a webhook belongs to until *some* adapter says
    // it owns the signature. Without this check, two PhonePe rows that share
    // a salt key (e.g. test + live, or accidental env-var reuse) would both
    // accept the same webhook and the first row in iteration order would win.
    // Decoding the response here adds one cheap base64+JSON parse but
    // guarantees the row that consumes the event is the one PhonePe actually
    // addressed it to.
    try {
      const decoded = JSON.parse(
        Buffer.from(response, "base64").toString("utf8"),
      ) as { data?: { merchantId?: unknown } } | null;
      const decodedMerchant = decoded?.data?.merchantId;
      if (typeof decodedMerchant === "string" && decodedMerchant && decodedMerchant !== creds.keyId) {
        return false;
      }
    } catch {
      // A malformed inner payload is suspicious — fail closed rather than
      // letting a digest-only match through.
      return false;
    }
    return true;
  },

  parseWebhookEvent(body) {
    const b = (body ?? {}) as { response?: unknown };
    const response = typeof b.response === "string" ? b.response : "";
    let inner: PhonePeStatusResponse | null = null;
    if (response) {
      try {
        inner = JSON.parse(Buffer.from(response, "base64").toString("utf8")) as PhonePeStatusResponse;
      } catch {
        inner = null;
      }
    }
    const code = inner?.code ?? "UNKNOWN";
    const data = inner?.data ?? {};
    const mapped = mapPhonePeCode(code);

    const merchantTxn = data.merchantTransactionId ?? "";
    const phonepeTxn = data.transactionId ?? "";
    // PhonePe doesn't ship an event id of its own. (merchantTxn + state +
    // phonepeTxn) lets re-deliveries collapse to one row but a real status
    // transition still gets a fresh row — same idea as the PayU adapter.
    const eventId = `phonepe:${merchantTxn || "unknown"}:${phonepeTxn || "n/a"}:${data.state ?? code}`;

    const result: ParsedWebhookEvent = {
      eventId,
      eventType: mapped.eventType,
      raw: { ...(b as Record<string, unknown>), decoded: inner ?? undefined },
      status: mapped.status,
    };
    if (merchantTxn) result.gatewayOrderId = merchantTxn;
    if (phonepeTxn) result.gatewayTxnId = phonepeTxn;
    result.currency = "INR";
    if (typeof data.amount === "number" && Number.isFinite(data.amount)) {
      result.amount = Math.round(data.amount); // already in paise
    }
    const instrumentType = data.paymentInstrument?.type;
    if (instrumentType) {
      const t = instrumentType.toUpperCase();
      result.method =
        t === "UPI" ? "upi"
        : t === "CARD" ? "card"
        : t === "NETBANKING" ? "netbanking"
        : t === "ACCOUNT" ? "netbanking"
        : t.toLowerCase();
    }
    if (mapped.status === "failed") {
      result.failureReason = inner?.message ?? data.responseCode ?? code;
    }
    return result;
  },

  async refund(input: RefundInput, creds: GatewayCredentials): Promise<RefundResult> {
    const merchantTxn = input.intent.gatewayOrderId;
    if (!merchantTxn) {
      throw new Error(
        "Cannot refund: no PhonePe merchantTransactionId recorded for this intent. " +
          "The order was likely never confirmed.",
      );
    }
    // Prefer the original capture amount if not overridden — but we don't
    // store it on the intent in paise alone (intent.amount IS paise). Use it
    // when caller didn't pass one.
    const amountPaise = input.amount != null ? toIntegerMinorUnits(input.amount) : input.intent.amount;
    if (typeof amountPaise !== "number" || amountPaise <= 0) {
      throw new Error("Cannot refund: amount must be a positive integer in paise.");
    }

    const merchantRefundTxn = `refund_${input.intent.id}_${crypto.randomBytes(4).toString("hex")}`;
    const payload = {
      merchantId: creds.keyId,
      merchantUserId: `intent_${input.intent.id}`,
      originalTransactionId: merchantTxn,
      merchantTransactionId: merchantRefundTxn,
      amount: amountPaise,
      callbackUrl: "",
    };
    const base64Payload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
    const endpoint = "/pg/v1/refund";
    const salt = parseSalt(creds.keySecret);
    const xVerify = signRequest(base64Payload, endpoint, salt);

    const r = await fetch(`${apiBase(creds)}${endpoint}`, {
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
    let json: { success?: boolean; code?: string; message?: string; data?: { transactionId?: string; state?: string } };
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`PhonePe refund response was not JSON: ${text.slice(0, 200)}`);
    }
    // Refund flow:
    //   PAYMENT_PENDING → "processing" — final state arrives via webhook.
    //   PAYMENT_SUCCESS → "succeeded".
    //   PAYMENT_ERROR / PAYMENT_DECLINED → "failed".
    const code = json.code ?? "PAYMENT_PENDING";
    const status =
      code === "PAYMENT_SUCCESS"
        ? ("succeeded" as const)
        : code === "PAYMENT_PENDING"
          ? ("processing" as const)
          : code === "PAYMENT_ERROR" || code === "PAYMENT_DECLINED"
            ? ("failed" as const)
            : ("requested" as const);
    return {
      gatewayRefundId: json.data?.transactionId ?? merchantRefundTxn,
      status,
      raw: json as unknown as Record<string, unknown>,
    };
  },

  async verifyCredentials(creds): Promise<VerifyCredentialsResult> {
    // Cheapest meaningful probe: GET /pg/v1/status/<merchantId>/<dummyTxn>.
    // Wrong salt → header X-VERIFY mismatch → PhonePe returns 401 + code
    // "BAD_REQUEST" / "AUTHORIZATION_FAILED". Right salt + non-existent txn
    // → 200 + code "TRANSACTION_NOT_FOUND" (or similar). Either way, the
    // *absence* of an auth-failure code means the credentials work.
    const salt = parseSalt(creds.keySecret);
    const dummyTxn = "credverify_probe";
    const endpoint = `/pg/v1/status/${encodeURIComponent(creds.keyId)}/${encodeURIComponent(dummyTxn)}`;
    const xVerify = signGetRequest(endpoint, salt);
    try {
      const r = await fetch(`${apiBase(creds)}${endpoint}`, {
        method: "GET",
        headers: {
          accept: "application/json",
          "X-VERIFY": xVerify,
          "X-MERCHANT-ID": creds.keyId,
        },
      });
      const text = await r.text();
      let json: { success?: boolean; code?: string; message?: string } = {};
      try {
        json = JSON.parse(text);
      } catch {
        // Non-JSON body is suspicious — gateway should always JSON.
        return { ok: false, details: `Unexpected response ${r.status}: ${text.slice(0, 200)}` };
      }
      const code = json.code ?? "";
      if (code === "AUTHORIZATION_FAILED" || r.status === 401) {
        return { ok: false, details: "PhonePe rejected the credentials (X-VERIFY mismatch)." };
      }
      if (code === "BAD_REQUEST" && /merchant/i.test(json.message ?? "")) {
        return { ok: false, details: `PhonePe rejected the merchant id: ${json.message}` };
      }
      // Anything else — TRANSACTION_NOT_FOUND, PAYMENT_PENDING, etc — means
      // the salt/merchantId pair was accepted.
      return { ok: true, details: `Connected (mode: ${creds.mode}).` };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, details: `Network error: ${msg}` };
    }
  },
};
