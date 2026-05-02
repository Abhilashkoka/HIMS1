/**
 * PayU adapter — communicates with PayU's REST endpoints directly using
 * `fetch`, mirroring the Razorpay / Stripe adapter style.
 *
 * References:
 *   https://docs.payu.in/reference/initiate-payment-api-overview
 *   https://docs.payu.in/docs/response-parameters
 *   https://docs.payu.in/reference/cancel-refund-transaction-api
 *
 * Money convention:
 *   Internally we use integer minor units (paise/cents). PayU's REST API
 *   uses major units as a decimal string (e.g. "499.00" for ₹499.00). This
 *   adapter converts at the boundary — never let major-units leak into the
 *   rest of the codebase.
 *
 * Auth & secrets:
 *   - keyId       → PayU "Merchant Key" (non-secret, sent on every request).
 *   - keySecret   → PayU "Merchant Salt" (used to compute request hashes).
 *   - webhookSecret → secret used to verify inbound webhook hash. Per the
 *     payments-module secret contract this is stored in its own env var
 *     (`PAYU_WEBHOOK_SECRET`); on most PayU accounts this happens to be the
 *     same value as the merchant salt, but we still treat them independently
 *     so admins can rotate either without affecting the other.
 *
 * Event normalisation:
 *   The shared ingest layer in `service.ts` matches on suffixes like
 *   `.captured`, `.failed` and on the literals `refund.processed` /
 *   `refund.failed`. PayU posts a single response payload whose `status`
 *   field carries success/failure/refund — this adapter rewrites them to:
 *     status=success           → payment.captured
 *     status=failure / failed  → payment.failed
 *     status=refunded          → refund.processed
 *     status=refund_failed     → refund.failed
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

const PAYU_TEST_BASE = "https://test.payu.in";
const PAYU_LIVE_BASE = "https://secure.payu.in";

function payuBase(creds: GatewayCredentials): string {
  return creds.mode === "live" ? PAYU_LIVE_BASE : PAYU_TEST_BASE;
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

/** Convert minor units (e.g. 49900 paise) → PayU's expected major-units string ("499.00"). */
function toMajorUnitsString(minor: number): string {
  return (minor / 100).toFixed(2);
}

/**
 * Mint a stable, URL-safe transaction id we hand to PayU as `txnid`. PayU
 * caps `txnid` at ~25 chars; we use `int_<id>_<rand>` so support staff can
 * always trace back to our internal intent.
 */
function mintTxnId(intentId: number): string {
  const rand = crypto.randomBytes(4).toString("hex");
  return `int_${intentId}_${rand}`.slice(0, 25);
}

function sha512Hex(input: string): string {
  return crypto.createHash("sha512").update(input, "utf8").digest("hex");
}

/**
 * PayU request hash:
 *   sha512(key|txnid|amount|productinfo|firstname|email|udf1|udf2|udf3|udf4|udf5||||||salt)
 * Eleven trailing pipes between udf5 and salt — that's six empty udf6..udf10
 * placeholders (udf6 || udf7 || udf8 || udf9 || udf10 || ||) and an extra
 * empty slot, exactly as documented.
 */
function computeRequestHash(args: {
  key: string;
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  salt: string;
  udfs?: string[]; // up to 5 user-defined fields
}): string {
  const u = [0, 1, 2, 3, 4].map((i) => args.udfs?.[i] ?? "");
  const concat =
    `${args.key}|${args.txnid}|${args.amount}|${args.productinfo}|${args.firstname}|${args.email}` +
    `|${u[0]}|${u[1]}|${u[2]}|${u[3]}|${u[4]}|||||||${args.salt}`;
  return sha512Hex(concat);
}

/**
 * PayU response/webhook reverse hash:
 *   sha512(salt|status|udf10|udf9|udf8|udf7|udf6|udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)
 *
 * If `additionalCharges` is present in the response payload, PayU PREPENDS
 * it (followed by a `|`) to the reverse hash input — many merchants miss
 * this and it causes intermittent verify failures during EMI / surcharge
 * txns.
 */
function computeReverseHash(args: {
  key: string;
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  status: string;
  salt: string;
  udfs?: string[]; // udf1..udf5
  additionalCharges?: string;
}): string {
  const u = [0, 1, 2, 3, 4].map((i) => args.udfs?.[i] ?? "");
  let concat =
    `${args.salt}|${args.status}|||||` + // udf10..udf6 (always empty in our flow)
    `${u[4]}|${u[3]}|${u[2]}|${u[1]}|${u[0]}` +
    `|${args.email}|${args.firstname}|${args.productinfo}|${args.amount}|${args.txnid}|${args.key}`;
  if (args.additionalCharges) {
    concat = `${args.additionalCharges}|${concat}`;
  }
  return sha512Hex(concat);
}

/**
 * Hash for /merchant/postservice.php commands (verify_payment, cancel_refund_transaction):
 *   sha512(key|command|var1|salt)
 */
function computeCommandHash(key: string, command: string, var1: string, salt: string): string {
  return sha512Hex(`${key}|${command}|${var1}|${salt}`);
}

function encodeForm(input: Record<string, string>): string {
  return Object.entries(input)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
}

function timingSafeStringEq(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export const payuAdapter: GatewayAdapter = {
  gateway: "payu",

  async createOrder(input: CreateOrderInput, creds: GatewayCredentials): Promise<CreateOrderResult> {
    // Amount goes to PayU as a decimal-string in major units. We keep our
    // local intent.amount in integer minor units (DB convention).
    const minor = toIntegerMinorUnits(input.amount);
    const amountStr = toMajorUnitsString(minor);
    const txnid = mintTxnId(input.intentId);
    const productinfo = (input.description ?? `intent_${input.intentId}`).slice(0, 100);
    const firstname = (input.patient?.name ?? "Customer").slice(0, 60);
    const email = input.patient?.email ?? "noreply@example.invalid";

    const hash = computeRequestHash({
      key: creds.keyId,
      txnid,
      amount: amountStr,
      productinfo,
      firstname,
      email,
      salt: creds.keySecret,
    });

    // PayU's /_payment endpoint is a hosted-checkout POST target — the
    // browser POSTs the form fields and PayU renders the payment page.
    // We don't actually call the endpoint server-side; instead we return
    // the URL + the signed form fields and let the client redirect.
    // This mirrors how Razorpay's createOrder returns the order id and
    // lets the browser SDK handle the rest.
    const checkoutUrl = `${payuBase(creds)}/_payment`;
    const formFields: Record<string, string> = {
      key: creds.keyId,
      txnid,
      amount: amountStr,
      productinfo,
      firstname,
      email,
      phone: input.patient?.phone ?? "",
      surl: String(input.metadata?.successUrl ?? ""),
      furl: String(input.metadata?.failureUrl ?? ""),
      hash,
      udf1: String(input.intentId),
    };

    return {
      gatewayOrderId: txnid,
      publicKeyId: creds.keyId,
      checkoutUrl,
      extra: {
        payuMerchantKey: creds.keyId,
        payuTxnId: txnid,
        amount: minor,
        amountMajor: amountStr,
        currency: input.currency.toUpperCase(),
        formFields,
        // Browser uses the URL + formFields together: build a hidden HTML
        // <form action={checkoutUrl} method="POST"> and submit it.
        method: "POST_FORM",
      },
    };
  },

  verifyWebhookSignature({ rawBody, headers: _headers, creds }) {
    // PayU webhooks don't use a header signature. Instead, the POST body
    // includes a `hash` field which is the reverse hash defined above.
    // We parse the body (form-urlencoded OR JSON — PayU sends both
    // depending on integration) and recompute it.
    if (!creds.webhookSecret) return false;
    let payload: Record<string, string>;
    try {
      payload = parsePayuBody(rawBody);
    } catch {
      return false;
    }
    const sig = payload.hash;
    if (!sig) return false;

    const udfs = [1, 2, 3, 4, 5].map((i) => payload[`udf${i}`] ?? "");
    const expected = computeReverseHash({
      key: payload.key ?? creds.keyId,
      txnid: payload.txnid ?? "",
      amount: payload.amount ?? "",
      productinfo: payload.productinfo ?? "",
      firstname: payload.firstname ?? "",
      email: payload.email ?? "",
      status: payload.status ?? "",
      salt: creds.webhookSecret,
      udfs,
      additionalCharges: payload.additionalCharges,
    });
    return timingSafeStringEq(expected, sig.toLowerCase());
  },

  parseWebhookEvent(body) {
    // Body may already be a parsed object (when Express's urlencoded
    // middleware ran) or it may be the form-encoded string. Handle both.
    const b: Record<string, unknown> =
      typeof body === "string"
        ? Object.fromEntries(new URLSearchParams(body))
        : (body as Record<string, unknown>);
    const status = String(b.status ?? "").toLowerCase();
    const txnid = (b.txnid as string | undefined) ?? "";
    const mihpayid = (b.mihpayid as string | undefined) ?? (b.payuMoneyId as string | undefined);
    const refundId = (b.refund_id as string | undefined) ?? (b.request_id as string | undefined);
    const amountMajor = b.amount as string | number | undefined;
    const amountMinor =
      amountMajor != null && amountMajor !== ""
        ? Math.round(Number(amountMajor) * 100)
        : undefined;

    let eventType = `payu.${status || "unknown"}`;
    if (status === "success" || status === "captured") eventType = "payment.captured";
    else if (
      status === "failure" ||
      status === "failed" ||
      status === "userCancelled".toLowerCase() ||
      status === "cancel"
    ) {
      eventType = "payment.failed";
    } else if (status === "refunded" || status === "refund_success" || status === "refund_processed") {
      eventType = "refund.processed";
    } else if (status === "refund_failed" || status === "refund_failure") {
      eventType = "refund.failed";
    }

    // Use mihpayid+refundId as a stable event id when PayU doesn't supply
    // its own. Without an event id we'd lose dedup on retries.
    const eventId =
      (b.event_id as string | undefined) ??
      (refundId ? `payu_refund_${refundId}` : undefined) ??
      (mihpayid ? `payu_${mihpayid}_${status}` : undefined) ??
      `payu_${txnid}_${status}_${Date.now()}`;

    const result: ParsedWebhookEvent = {
      eventId,
      eventType,
      raw: b as Record<string, unknown>,
    };
    if (txnid) result.gatewayOrderId = txnid;
    if (mihpayid) result.gatewayTxnId = mihpayid;
    if (refundId) result.gatewayRefundId = refundId;
    if (amountMinor != null && Number.isFinite(amountMinor)) result.amount = amountMinor;
    if (b.mode) result.method = String(b.mode);
    if (b.error_Message || b.error_message) {
      result.failureReason = String(b.error_Message ?? b.error_message);
    }
    if (status) result.status = status;
    return result;
  },

  async refund(input, creds) {
    // PayU refunds reference the captured payment via `mihpayid`. The
    // shared service.ts stashes the captured txn id under
    // `metadata.razorpayPaymentId` for ALL gateways (legacy field name —
    // gateway-agnostic in practice). If the .captured webhook hasn't
    // landed yet we have nothing to refund against.
    const mihpayid = (input.intent.metadata as Record<string, unknown> | null)?.razorpayPaymentId as
      | string
      | undefined;
    if (!mihpayid) {
      throw new Error(
        "Cannot refund: no PayU mihpayid recorded for this intent. " +
          "Webhook for payment.captured may not have arrived yet.",
      );
    }

    // PayU's refund command runs through the postservice gateway. Amount
    // is sent in major units; if omitted PayU treats it as a full refund.
    const command = "cancel_refund_transaction";
    const tokenId = `rfd_${input.intent.id}_${crypto.randomBytes(3).toString("hex")}`;
    const amountMinor = input.amount != null ? toIntegerMinorUnits(input.amount) : null;
    const amountMajor = amountMinor != null ? toMajorUnitsString(amountMinor) : "";
    const hash = computeCommandHash(creds.keyId, command, mihpayid, creds.keySecret);

    const formBody = encodeForm({
      key: creds.keyId,
      command,
      var1: mihpayid,
      var2: tokenId,
      var3: amountMajor,
      hash,
    });

    const r = await fetch(`${payuBase(creds)}/merchant/postservice.php?form=2`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody,
    });
    const text = await r.text();
    if (!r.ok) {
      throw new Error(`PayU refund failed: ${r.status} ${text}`);
    }
    let json: { status?: number; msg?: string; request_id?: string | number };
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`PayU refund returned non-JSON response: ${text.slice(0, 200)}`);
    }
    if (json.status !== 1) {
      throw new Error(`PayU refund rejected: ${json.msg ?? text.slice(0, 200)}`);
    }
    return {
      gatewayRefundId: String(json.request_id ?? tokenId),
      status: "processing",
      raw: json as unknown as Record<string, unknown>,
    };
  },

  async reconcileOrder(input: ReconcileInput, creds: GatewayCredentials): Promise<ReconcileResult> {
    // PayU's verify_payment command takes a comma-separated list of `txnid`s
    // (the merchant-side id we minted in createOrder and stored on
    // `payment_intents.gateway_order_id`). On success the response carries a
    // `transaction_details` map keyed by txnid; on a never-attempted txnid
    // the same shape comes back with an empty inner object — treat that as
    // "unknown" rather than "failed" so we don't flip a still-pending intent.
    const txnid = input.intent.gatewayOrderId;
    if (!txnid) {
      return {
        status: "unknown",
        raw: { reason: "Intent has no gateway_order_id; nothing to reconcile." },
      };
    }
    const command = "verify_payment";
    const hash = computeCommandHash(creds.keyId, command, txnid, creds.keySecret);
    const formBody = encodeForm({ key: creds.keyId, command, var1: txnid, hash });
    const r = await fetch(`${payuBase(creds)}/merchant/postservice.php?form=2`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody,
    });
    const text = await r.text();
    if (!r.ok) {
      throw new Error(`PayU verify_payment failed: ${r.status} ${text.slice(0, 200)}`);
    }
    let json: {
      status?: number;
      msg?: string;
      transaction_details?: Record<string, Record<string, unknown>>;
    };
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`PayU verify_payment returned non-JSON: ${text.slice(0, 200)}`);
    }
    // status:0 with "Invalid Hash"/"Invalid Key" → credential issue, surface
    // as a thrown error so the caller's catch records it on the row.
    if (json.status !== 1) {
      const msg = (json.msg ?? "").toLowerCase();
      if (msg.includes("invalid hash") || msg.includes("invalid key") || msg.includes("invalid merchant")) {
        throw new Error(`PayU verify_payment rejected credentials: ${json.msg ?? text.slice(0, 200)}`);
      }
      // Other status:0 (e.g. "No transaction found for the txn id") simply
      // means PayU has no record yet — treat as pending rather than failed.
      return { status: "pending", raw: json as unknown as Record<string, unknown> };
    }
    const details = json.transaction_details?.[txnid] ?? {};
    const detailsKeys = Object.keys(details);
    if (detailsKeys.length === 0) {
      // PayU returned status:1 with an empty details object — order exists
      // but no transaction has been attempted yet (user hasn't completed
      // hosted checkout). Pending, no state change.
      return { status: "pending", raw: json as unknown as Record<string, unknown> };
    }
    const payuStatus = String(details.status ?? "").toLowerCase();
    const mihpayid = (details.mihpayid as string | undefined) ?? undefined;
    const amountMajor = details.amount as string | number | undefined;
    const amountMinor =
      amountMajor != null && amountMajor !== ""
        ? Math.round(Number(amountMajor) * 100)
        : undefined;
    const failureReason =
      (details.error_Message as string | undefined) ??
      (details.error_message as string | undefined) ??
      undefined;

    let normalised: ReconcileResult["status"];
    if (payuStatus === "success" || payuStatus === "captured") {
      normalised = "succeeded";
    } else if (
      payuStatus === "failure" ||
      payuStatus === "failed" ||
      payuStatus === "usercancelled" ||
      payuStatus === "cancel"
    ) {
      normalised = "failed";
    } else if (payuStatus === "pending" || payuStatus === "in progress" || payuStatus === "initiated" || payuStatus === "") {
      normalised = "pending";
    } else {
      // Any unrecognised status — including refund-related ones, which
      // shouldn't surface here because reconcile only fires on intents that
      // never reached a terminal state — pass through as unknown so we
      // don't accidentally rewrite the intent.
      normalised = "unknown";
    }

    const result: ReconcileResult = { status: normalised, raw: details };
    if (mihpayid) result.gatewayTxnId = mihpayid;
    if (amountMinor != null && Number.isFinite(amountMinor)) result.amount = amountMinor;
    if (details.mode) result.method = String(details.mode);
    if (failureReason && normalised === "failed") result.failureReason = failureReason;
    return result;
  },

  async verifyCredentials(creds): Promise<VerifyCredentialsResult> {
    // Cheap probe: verify_payment with a sentinel txnid. Valid keys with
    // an unknown txnid return JSON { status: 1, msg: "No transaction ..." }
    // (or status: 0 with a "Invalid Hash" / "Invalid key" message when
    // creds are wrong). Either way, parsing the JSON tells us the gateway
    // accepted the request.
    const command = "verify_payment";
    const sentinelTxnid = `creds_check_${Date.now()}`;
    const hash = computeCommandHash(creds.keyId, command, sentinelTxnid, creds.keySecret);
    const formBody = encodeForm({ key: creds.keyId, command, var1: sentinelTxnid, hash });
    try {
      const r = await fetch(`${payuBase(creds)}/merchant/postservice.php?form=2`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: formBody,
      });
      if (r.status === 401) return { ok: false, details: "PayU rejected the credentials (401)." };
      const text = await r.text();
      let json: { status?: number; msg?: string };
      try {
        json = JSON.parse(text);
      } catch {
        return { ok: false, details: `PayU returned non-JSON: ${text.slice(0, 200)}` };
      }
      // PayU returns status:1 when keys+hash are accepted (regardless of
      // whether the txnid exists). status:0 with "invalid Hash" or
      // "Invalid Key" means the salt or merchant key is wrong.
      if (json.status === 1) {
        return { ok: true, details: `Connected (mode: ${creds.mode}).` };
      }
      const msg = (json.msg ?? "").toLowerCase();
      if (msg.includes("invalid hash") || msg.includes("invalid key") || msg.includes("invalid merchant")) {
        return { ok: false, details: `PayU rejected the credentials: ${json.msg}` };
      }
      // status 0 with another message often means "no transaction found"
      // for some PayU sub-accounts — also a successful auth from our POV.
      return { ok: true, details: `Connected (mode: ${creds.mode}). PayU said: ${json.msg ?? "ok"}` };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, details: `Network error: ${msg}` };
    }
  },
};

/**
 * Parse a PayU webhook body into a flat Record<string,string>. PayU posts
 * `application/x-www-form-urlencoded` by default but a few merchant
 * configurations use JSON, so we sniff and handle both.
 */
function parsePayuBody(rawBody: Buffer): Record<string, string> {
  const text = rawBody.toString("utf8");
  if (text.trim().startsWith("{")) {
    const obj = JSON.parse(text) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = v == null ? "" : String(v);
    return out;
  }
  const params = new URLSearchParams(text);
  return Object.fromEntries(params);
}

// Exposed only for tests — never call from product code.
export const __testing = {
  computeRequestHash,
  computeReverseHash,
  computeCommandHash,
  parsePayuBody,
};
